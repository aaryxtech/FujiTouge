import { ActiveWeather } from './types';

function makeDistortionCurve(amount: number): Float32Array<ArrayBuffer> {
  const k = amount;
  const n = 44100;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  const deg = Math.PI / 180;
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    curve[i] = ((3 + k) * x * 20 * deg) / (Math.PI + k * Math.abs(x));
  }
  return curve;
}

/**
 * Ultra-realistic procedural Web Audio synthesizer modeling the BMW M4 Competition (S58 3.0L Twin-Turbo I6):
 * - Multi-harmonic firing-order oscillator bank (3 firing events/rev = silky inline-6 growl + rasp)
 * - Throttle-modulated exhaust waveshaper & resonant formant filter
 * - Twin-turbocharger spool whistle + blow-off valve flutter hiss on lift
 * - Exhaust crackles / pops (burbles) & sharp DCT/ZF upshift bark
 * - Slip-angle modulated tire screech (changes character when wet!)
 * - Speed-scaled wind rush & dynamic rain/thunder ambience
 */
export class CarAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private muted = false;
  private initialized = false;

  // Engine oscillator bank
  private engGain: GainNode | null = null;
  private engFilter: BiquadFilterNode | null = null;
  private engFormant: BiquadFilterNode | null = null;
  private oscFund: OscillatorNode | null = null;
  private oscH2: OscillatorNode | null = null;
  private oscH3: OscillatorNode | null = null;
  private oscSub: OscillatorNode | null = null;
  private oscRasp: OscillatorNode | null = null;

  // Twin-Turbo Whistle
  private turboOsc: OscillatorNode | null = null;
  private turboGain: GainNode | null = null;

  // Tire Screech & Brake Friction
  private tireFilter: BiquadFilterNode | null = null;
  private tireGain: GainNode | null = null;
  private brakeFilter: BiquadFilterNode | null = null;
  private brakeGain: GainNode | null = null;

  // Wind & Rain
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;
  private rainGain: GainNode | null = null;
  private rainFilter: BiquadFilterNode | null = null;

  private noiseBuffer: AudioBuffer | null = null;

  public unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.48;
      master.connect(ctx.destination);
      this.masterGain = master;

      // Shared white noise buffer for wind, tires, rain, pops & BOV
      const sampleRate = ctx.sampleRate;
      const buf = ctx.createBuffer(1, sampleRate * 2, sampleRate);
      const data = buf.getChannelData(0);
      for (let i = 0; i < data.length; i++) {
        data[i] = Math.random() * 2 - 1;
      }
      this.noiseBuffer = buf;

      // === Inline-6 Exhaust Engine Synth ===
      const engGain = ctx.createGain();
      engGain.gain.value = 0.0;
      const shaper = ctx.createWaveShaper();
      shaper.curve = makeDistortionCurve(18);
      shaper.oversample = '2x';

      const engFilter = ctx.createBiquadFilter();
      engFilter.type = 'lowpass';
      engFilter.frequency.value = 500;
      engFilter.Q.value = 2.4;

      const engFormant = ctx.createBiquadFilter();
      engFormant.type = 'peaking';
      engFormant.frequency.value = 340;
      engFormant.Q.value = 1.6;
      engFormant.gain.value = 5.5;

      // Slight exhaust harmonic compression for punchy realism
      const comp = ctx.createDynamicsCompressor();
      comp.threshold.value = -16;
      comp.ratio.value = 4;

      engGain.connect(shaper);
      shaper.connect(engFormant);
      engFormant.connect(engFilter);
      engFilter.connect(comp);
      comp.connect(master);

      this.engGain = engGain;
      this.engFilter = engFilter;
      this.engFormant = engFormant;

      const makeOsc = (type: OscillatorType, gainVal: number) => {
        const osc = ctx.createOscillator();
        osc.type = type;
        const g = ctx.createGain();
        g.gain.value = gainVal;
        osc.connect(g);
        g.connect(engGain);
        osc.start();
        return osc;
      };

      // Fundamental + harmonics tuned specifically for BMW S58 Inline-6 firing signature
      this.oscSub = makeOsc('triangle', 0.34);  // 0.5x deep bass pulse
      this.oscFund = makeOsc('sawtooth', 0.36); // 1.0x firing fundamental (3x crank)
      this.oscH2 = makeOsc('sawtooth', 0.16);   // 2.0x rich midrange growl
      this.oscH3 = makeOsc('triangle', 0.12);   // 1.5x smooth inline-6 overtone
      this.oscRasp = makeOsc('square', 0.04);   // 3.0x metallic M-pipe upper-RPM rasp

      // === Twin-Turbo Spool Whistle ===
      const turboOsc = ctx.createOscillator();
      turboOsc.type = 'sine';
      turboOsc.frequency.value = 1400;
      const turboGain = ctx.createGain();
      turboGain.gain.value = 0;
      turboOsc.connect(turboGain);
      turboGain.connect(master);
      turboOsc.start();
      this.turboOsc = turboOsc;
      this.turboGain = turboGain;

      // === Tire Screech / Wet Scrub ===
      const tireNoise = ctx.createBufferSource();
      tireNoise.buffer = buf;
      tireNoise.loop = true;
      const tireFilter = ctx.createBiquadFilter();
      tireFilter.type = 'bandpass';
      tireFilter.frequency.value = 1650;
      tireFilter.Q.value = 4.2;
      const tireGain = ctx.createGain();
      tireGain.gain.value = 0;
      tireNoise.connect(tireFilter);
      tireFilter.connect(tireGain);
      tireGain.connect(master);
      tireNoise.start();
      this.tireFilter = tireFilter;
      this.tireGain = tireGain;

      // === Subtle Hydraulic Brake Pad / Rotor Scrub ===
      const brakeNoise = ctx.createBufferSource();
      brakeNoise.buffer = buf;
      brakeNoise.loop = true;
      const brakeFilter = ctx.createBiquadFilter();
      brakeFilter.type = 'bandpass';
      brakeFilter.frequency.value = 620;
      brakeFilter.Q.value = 1.6;
      const brakeGain = ctx.createGain();
      brakeGain.gain.value = 0;
      brakeNoise.connect(brakeFilter);
      brakeFilter.connect(brakeGain);
      brakeGain.connect(master);
      brakeNoise.start();
      this.brakeFilter = brakeFilter;
      this.brakeGain = brakeGain;

      // === Aerodynamic Wind Rush ===
      const windNoise = ctx.createBufferSource();
      windNoise.buffer = buf;
      windNoise.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 380;
      windFilter.Q.value = 0.9;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windNoise.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(master);
      windNoise.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // === Rain / Weather Ambience ===
      const rainNoise = ctx.createBufferSource();
      rainNoise.buffer = buf;
      rainNoise.loop = true;
      const rainFilter = ctx.createBiquadFilter();
      rainFilter.type = 'highpass';
      rainFilter.frequency.value = 950;
      const rainGain = ctx.createGain();
      rainGain.gain.value = 0;
      rainNoise.connect(rainFilter);
      rainFilter.connect(rainGain);
      rainGain.connect(master);
      rainNoise.start();
      this.rainFilter = rainFilter;
      this.rainGain = rainGain;

      this.initialized = true;
    } catch {
      // gracefully ignore audio creation failure
    }
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.48, this.ctx.currentTime, 0.05);
    }
  }

  public update(params: {
    rpm: number;
    throttle: number;
    boost: number;
    speedMps: number;
    slip: number;
    isBraking?: boolean;
    weather: ActiveWeather;
    isPaused: boolean;
  }) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (params.isPaused || this.muted) {
      this.engGain?.gain.setTargetAtTime(0, now, 0.08);
      this.turboGain?.gain.setTargetAtTime(0, now, 0.08);
      this.tireGain?.gain.setTargetAtTime(0, now, 0.08);
      this.brakeGain?.gain.setTargetAtTime(0, now, 0.08);
      this.windGain?.gain.setTargetAtTime(0, now, 0.08);
      this.rainGain?.gain.setTargetAtTime(0, now, 0.1);
      return;
    }

    // Inline-6 firing frequency: (RPM / 60) * 3 pulses per revolution
    const f = Math.max(36, (params.rpm / 60) * 3.0);
    this.oscSub?.frequency.setTargetAtTime(f * 0.5, now, 0.025);
    this.oscFund?.frequency.setTargetAtTime(f, now, 0.025);
    this.oscH2?.frequency.setTargetAtTime(f * 2.0, now, 0.025);
    this.oscH3?.frequency.setTargetAtTime(f * 1.5, now, 0.025);
    this.oscRasp?.frequency.setTargetAtTime(f * 3.0, now, 0.025);

    const rpmNorm = Math.max(0, Math.min(1, (params.rpm - 850) / 6350));
    const load = 0.25 + params.throttle * 0.75;

    // Engine volume & metallic rasp opening up above 4000 RPM
    const engVol = 0.095 + rpmNorm * 0.16 * load + params.throttle * 0.055;
    this.engGain?.gain.setTargetAtTime(engVol, now, 0.04);
    this.engFilter?.frequency.setTargetAtTime(380 + rpmNorm * 2250 * (0.55 + params.throttle * 0.6), now, 0.05);
    this.engFormant?.frequency.setTargetAtTime(280 + rpmNorm * 520, now, 0.05);

    // Twin-turbo spool whine
    const turboVol = Math.max(0, params.boost - 0.12) * 0.048 * (0.4 + rpmNorm * 0.6);
    this.turboOsc?.frequency.setTargetAtTime(1450 + params.boost * 2400 + rpmNorm * 950, now, 0.06);
    this.turboGain?.gain.setTargetAtTime(turboVol, now, 0.05);

    // Tire screech (only activates when tyres genuinely slip beyond 0.22; shifts lower/hissier on wet roads)
    const isWet = params.weather === 'rain' || params.weather === 'storm';
    const screechTarget = params.slip > 0.22 && params.speedMps > 4 ? Math.min(1, (params.slip - 0.2) * 1.25) * 0.16 : 0;
    this.tireFilter?.frequency.setTargetAtTime(isWet ? 980 : 1720 + params.slip * 340, now, 0.06);
    this.tireFilter?.Q.setTargetAtTime(isWet ? 1.2 : 5.2, now, 0.06);
    this.tireGain?.gain.setTargetAtTime(screechTarget, now, 0.05);

    // Subtle brake pad/rotor friction sound while braking in motion
    const brakeVol = params.isBraking && params.speedMps > 2.5 ? Math.min(0.042, 0.014 + (params.speedMps / 45) * 0.028) : 0;
    this.brakeFilter?.frequency.setTargetAtTime(520 + Math.min(360, params.speedMps * 8), now, 0.06);
    this.brakeGain?.gain.setTargetAtTime(brakeVol, now, 0.05);

    // Wind rush scaling with speed²
    const spdNorm = Math.min(1, params.speedMps / 75);
    this.windFilter?.frequency.setTargetAtTime(260 + spdNorm * 820, now, 0.08);
    this.windGain?.gain.setTargetAtTime(spdNorm * spdNorm * 0.16, now, 0.08);

    // Weather rain/storm hiss
    const rainTarget = params.weather === 'storm' ? 0.15 : params.weather === 'rain' ? 0.095 : params.weather === 'mist' ? 0.015 : 0;
    this.rainFilter?.frequency.setTargetAtTime(params.weather === 'storm' ? 700 : 1200, now, 0.2);
    this.rainGain?.gain.setTargetAtTime(rainTarget, now, 0.25);
  }

  public playBlowOff() {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(3400, now);
    filter.frequency.exponentialRampToValueAtTime(1400, now + 0.32);
    filter.Q.value = 3.2;
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.11, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.36);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.38);
  }

  public playExhaustPop(loudness = 0.7) {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(1150, now);
    filter.frequency.exponentialRampToValueAtTime(180, now + 0.14);
    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.24 * loudness, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.16);
  }

  public playShiftBark() {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    // Iconic quick ZF/DCT upshift "BRAP!"
    const osc = this.ctx.createOscillator();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(160, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.11);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.22, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.14);
    this.playExhaustPop(0.5);
  }

  public playImpact(intensity: number) {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(1, intensity) * 0.42;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(120, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.22);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(g);
    g.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.26);

    // Metallic rail crunch
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 1800;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.65, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.masterGain);
    src.start(now);
    src.stop(now + 0.2);
  }

  public playThunder() {
    if (!this.initialized || !this.ctx || !this.noiseBuffer || !this.masterGain || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.noiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(190, now);
    filt.frequency.exponentialRampToValueAtTime(55, now + 2.8);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.32, now + 0.18);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.0);
    src.connect(filt);
    filt.connect(g);
    g.connect(this.masterGain);
    src.start(now);
    src.stop(now + 3.1);
  }

  public dispose() {
    try {
      this.ctx?.close();
    } catch {
      // ignore
    }
    this.ctx = null;
    this.initialized = false;
  }
}
