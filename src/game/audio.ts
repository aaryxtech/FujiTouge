import { ActiveWeather, CameraMode } from './types';

function makeWarmExhaustCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 44100;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  // Asymmetric warm tube/exhaust soft-saturation (rich even+odd harmonics, zero harsh buzz)
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    const asym = x + 0.09 * x * x;
    curve[i] = Math.tanh(asym * drive) / Math.tanh(drive);
  }
  return curve;
}

/**
 * Band-limited Fourier combustion-pulse wavetables modeling a BMW M4 G82 S58 3.0L Twin-Turbo Inline-6:
 * - Zero raw sawtooth/square oscillator harshness
 * - Authentic 3-firing-events/rev harmonic spectrum with smooth low, mid, and high-RPM voices
 */
function buildCombustionWave(ctx: AudioContext, weights: number[]): PeriodicWave {
  const real = new Float32Array(weights.length + 1);
  const imag = new Float32Array(weights.length + 1);
  for (let i = 0; i < weights.length; i++) {
    imag[i + 1] = weights[i];
  }
  return ctx.createPeriodicWave(real, imag, { disableNormalization: false });
}

export interface AudioUpdateParams {
  rpm: number;
  throttle: number;
  boost: number;
  speedMps: number;
  slip: number;
  brake?: number;
  isBraking?: boolean;
  gear?: number;
  surface?: 'asphalt' | 'curb' | 'gravel';
  cameraMode?: CameraMode;
  weather: ActiveWeather;
  isPaused: boolean;
}

/**
 * Multi-layered procedural vehicle audio engine:
 * 1. Engine (3 crossfaded RPM zones: Low idle/growl, Mid I6 torque bark, High M-pipe scream + intake induction + organic idle flutter)
 * 2. Exhaust & Transmission (DCT upshift ignition-cut bark, downshift rev-match blip, restrained overrun burble, filtered twin-turbo spool & BOV)
 * 3. Tyre & Braking (dual-band real-slip tyre squeal + progressive brake rotor friction)
 * 4. Road & Environment (speed-scaled asphalt rolling rumble, v^2 wind rush, weather ambience)
 * Zero per-frame node allocations in update(), peak-limited master mix, seamless mobile/pause handling.
 */
export class CarAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private muted = false;
  private initialized = false;
  private lastPaused = true;

  // Shared seamless noise buffers (allocated once at unlock)
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private shapedNoiseBuffer: AudioBuffer | null = null;

  // Engine master pre-gain (supports 55ms DCT ignition-cut dip) & exhaust resonator chain
  private engPreGain: GainNode | null = null;
  private engFormantLow: BiquadFilterNode | null = null;
  private engFormantMid: BiquadFilterNode | null = null;
  private engLowpass: BiquadFilterNode | null = null;

  // 3 Crossfaded RPM Engine Layers + Sub-crank pulse + Organic Idle LFO
  private oscCrankSub: OscillatorNode | null = null;
  private gainCrankSub: GainNode | null = null;

  private oscLowCore: OscillatorNode | null = null;
  private oscLowHarm: OscillatorNode | null = null;
  private layerLowGain: GainNode | null = null;

  private oscMidCore: OscillatorNode | null = null;
  private oscMidInterval: OscillatorNode | null = null;
  private oscMidUpper: OscillatorNode | null = null;
  private layerMidGain: GainNode | null = null;

  private oscHighCore: OscillatorNode | null = null;
  private oscHighOct: OscillatorNode | null = null;
  private oscHighHarm: OscillatorNode | null = null;
  private layerHighGain: GainNode | null = null;

  private idleFlutterLfo: OscillatorNode | null = null;
  private idleFlutterDepth: GainNode | null = null;

  // Intake air induction roar
  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  // Twin-turbo turbine air spool (bandpassed aerodynamic flow + subtle harmonic)
  private turboAirFilter: BiquadFilterNode | null = null;
  private turboAirGain: GainNode | null = null;
  private turboToneOsc: OscillatorNode | null = null;
  private turboToneGain: GainNode | null = null;

  // Dual-band tire slip squeal (carcass scrub + tread howl)
  private tireScrubFilter: BiquadFilterNode | null = null;
  private tireScrubGain: GainNode | null = null;
  private tireSquealFilter: BiquadFilterNode | null = null;
  private tireSquealGain: GainNode | null = null;

  // Progressive brake rotor/pad friction
  private brakeFilter: BiquadFilterNode | null = null;
  private brakeGain: GainNode | null = null;

  // Asphalt road tyre-rolling noise & aerodynamic wind
  private roadFilter: BiquadFilterNode | null = null;
  private roadGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private windGain: GainNode | null = null;

  // Weather ambience
  private rainFilter: BiquadFilterNode | null = null;
  private rainGain: GainNode | null = null;

  // One-shot event cooldown timestamps (ms via performance.now)
  private lastShiftUpMs = -1000;
  private lastShiftDownMs = -1000;
  private lastPopMs = -1000;
  private lastBovMs = -1000;

  public unlock() {
    if (this.initialized) {
      if (this.ctx && this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      return;
    }

    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;

    try {
      const ctx = new AudioCtx();
      this.ctx = ctx;
      if (ctx.state === 'suspended') {
        ctx.resume().catch(() => {});
      }

      // Master safety compressor + output gain
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -13;
      compressor.knee.value = 12;
      compressor.ratio.value = 4.5;
      compressor.attack.value = 0.004;
      compressor.release.value = 0.14;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.56;
      compressor.connect(master);
      master.connect(ctx.destination);
      this.compressor = compressor;
      this.masterGain = master;

      // Build seamless crossfaded white & pink/brown-weighted noise buffers (4s)
      const sr = ctx.sampleRate;
      const len = sr * 4;
      const whiteBuf = ctx.createBuffer(1, len, sr);
      const shapedBuf = ctx.createBuffer(1, len, sr);
      const wd = whiteBuf.getChannelData(0);
      const sd = shapedBuf.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const w = Math.random() * 2 - 1;
        wd[i] = w;
        // Paul Kellet pink-noise approximation for warm aerodynamic/road/exhaust textures
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        sd[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11));
        b6 = w * 0.115926;
      }
      // Seamless boundary crossfade (first/last 2048 samples)
      const fadeN = Math.min(2048, Math.floor(len * 0.05));
      for (let i = 0; i < fadeN; i++) {
        const t = i / fadeN;
        const tailIdx = len - fadeN + i;
        wd[i] = wd[i] * t + wd[tailIdx] * (1 - t);
        sd[i] = sd[i] * t + sd[tailIdx] * (1 - t);
      }
      this.whiteNoiseBuffer = whiteBuf;
      this.shapedNoiseBuffer = shapedBuf;

      // === 1. ENGINE & EXHAUST RESONANCE BUS ===
      const engPreGain = ctx.createGain();
      engPreGain.gain.value = 0;

      const exhaustShaper = ctx.createWaveShaper();
      exhaustShaper.curve = makeWarmExhaustCurve(2.2);
      exhaustShaper.oversample = '2x';

      // Muffler chamber low chest resonance (~155-230 Hz)
      const engFormantLow = ctx.createBiquadFilter();
      engFormantLow.type = 'peaking';
      engFormantLow.frequency.value = 165;
      engFormantLow.Q.value = 1.4;
      engFormantLow.gain.value = 4.5;

      // Equal-length inline-6 mid-pipe singing formant (~380-780 Hz)
      const engFormantMid = ctx.createBiquadFilter();
      engFormantMid.type = 'peaking';
      engFormantMid.frequency.value = 420;
      engFormantMid.Q.value = 1.3;
      engFormantMid.gain.value = 3.8;

      const engLowpass = ctx.createBiquadFilter();
      engLowpass.type = 'lowpass';
      engLowpass.frequency.value = 420;
      engLowpass.Q.value = 0.85;

      engPreGain.connect(exhaustShaper);
      exhaustShaper.connect(engFormantLow);
      engFormantLow.connect(engFormantMid);
      engFormantMid.connect(engLowpass);
      engLowpass.connect(compressor);

      this.engPreGain = engPreGain;
      this.engFormantLow = engFormantLow;
      this.engFormantMid = engFormantMid;
      this.engLowpass = engLowpass;

      // Custom band-limited combustion waves
      const waveLow = buildCombustionWave(ctx, [1.0, 0.56, 0.30, 0.16, 0.08, 0.04, 0.02]);
      const waveMid = buildCombustionWave(ctx, [1.0, 0.72, 0.48, 0.28, 0.16, 0.10, 0.06, 0.03]);
      const waveHigh = buildCombustionWave(ctx, [0.92, 0.82, 0.62, 0.42, 0.28, 0.19, 0.12, 0.08, 0.05, 0.03]);

      const spawnEngineOsc = (wave: PeriodicWave | OscillatorType, ratioGain: number, target: GainNode) => {
        const osc = ctx.createOscillator();
        if (typeof wave === 'string') osc.type = wave as OscillatorType;
        else osc.setPeriodicWave(wave);
        const g = ctx.createGain();
        g.gain.value = ratioGain;
        osc.connect(g);
        g.connect(target);
        osc.start();
        return osc;
      };

      // Organic idle combustion micro-flutter LFO
      const lfo = ctx.createOscillator();
      lfo.type = 'sine';
      lfo.frequency.value = 11.5;
      const lfoDepth = ctx.createGain();
      lfoDepth.gain.value = 1.4;
      lfo.connect(lfoDepth);
      lfo.start();
      this.idleFlutterLfo = lfo;
      this.idleFlutterDepth = lfoDepth;

      // Sub-crank deep foundation (0.5x firing = 1.5x crank, warm cylinder throb)
      const gainCrankSub = ctx.createGain();
      gainCrankSub.gain.value = 0.26;
      gainCrankSub.connect(engPreGain);
      this.oscCrankSub = spawnEngineOsc('triangle', 1.0, gainCrankSub);
      this.gainCrankSub = gainCrankSub;

      // Layer A: Low-RPM Idle & Torque Growl (850 - 3400 RPM)
      const layerLowGain = ctx.createGain();
      layerLowGain.gain.value = 0;
      layerLowGain.connect(engPreGain);
      this.oscLowCore = spawnEngineOsc(waveLow, 0.62, layerLowGain);
      this.oscLowHarm = spawnEngineOsc(waveLow, 0.28, layerLowGain);
      lfoDepth.connect(this.oscLowCore.frequency);
      this.layerLowGain = layerLowGain;

      // Layer B: Mid-RPM Inline-6 Mechanical Bark (2000 - 5600 RPM)
      const layerMidGain = ctx.createGain();
      layerMidGain.gain.value = 0;
      layerMidGain.connect(engPreGain);
      this.oscMidCore = spawnEngineOsc(waveMid, 0.52, layerMidGain);
      this.oscMidInterval = spawnEngineOsc(waveLow, 0.24, layerMidGain); // 1.5x firing harmonic texture
      this.oscMidUpper = spawnEngineOsc(waveMid, 0.24, layerMidGain);
      lfoDepth.connect(this.oscMidCore.frequency);
      this.layerMidGain = layerMidGain;

      // Layer C: High-RPM Performance Howl (4000 - 7300 RPM)
      const layerHighGain = ctx.createGain();
      layerHighGain.gain.value = 0;
      layerHighGain.connect(engPreGain);
      this.oscHighCore = spawnEngineOsc(waveHigh, 0.48, layerHighGain);
      this.oscHighOct = spawnEngineOsc(waveHigh, 0.34, layerHighGain);
      this.oscHighHarm = spawnEngineOsc(waveLow, 0.16, layerHighGain); // 3.0x top-end sing
      this.layerHighGain = layerHighGain;

      // Induction / Intake Air Roar (fed into engLowpass before compressor for cohesive engine feel)
      const intakeSrc = ctx.createBufferSource();
      intakeSrc.buffer = shapedBuf;
      intakeSrc.loop = true;
      const intakeFilter = ctx.createBiquadFilter();
      intakeFilter.type = 'bandpass';
      intakeFilter.frequency.value = 320;
      intakeFilter.Q.value = 1.4;
      const intakeGain = ctx.createGain();
      intakeGain.gain.value = 0;
      intakeSrc.connect(intakeFilter);
      intakeFilter.connect(intakeGain);
      intakeGain.connect(engLowpass);
      intakeSrc.start();
      this.intakeFilter = intakeFilter;
      this.intakeGain = intakeGain;

      // === 2. TWIN-TURBO AERODYNAMIC SPOOL ===
      const turboSrc = ctx.createBufferSource();
      turboSrc.buffer = whiteBuf;
      turboSrc.loop = true;
      const turboAirFilter = ctx.createBiquadFilter();
      turboAirFilter.type = 'bandpass';
      turboAirFilter.frequency.value = 2100;
      turboAirFilter.Q.value = 5.5;
      const turboAirGain = ctx.createGain();
      turboAirGain.gain.value = 0;
      turboSrc.connect(turboAirFilter);
      turboAirFilter.connect(turboAirGain);
      turboAirGain.connect(compressor);
      turboSrc.start();
      this.turboAirFilter = turboAirFilter;
      this.turboAirGain = turboAirGain;

      const turboToneOsc = ctx.createOscillator();
      turboToneOsc.type = 'sine';
      turboToneOsc.frequency.value = 2100;
      const turboToneGain = ctx.createGain();
      turboToneGain.gain.value = 0;
      turboToneOsc.connect(turboToneGain);
      turboToneGain.connect(compressor);
      turboToneOsc.start();
      this.turboToneOsc = turboToneOsc;
      this.turboToneGain = turboToneGain;

      // === 3. DUAL-BAND REAL-SLIP TYRE SQUEAL ===
      const tireScrubSrc = ctx.createBufferSource();
      tireScrubSrc.buffer = shapedBuf;
      tireScrubSrc.loop = true;
      const tireScrubFilter = ctx.createBiquadFilter();
      tireScrubFilter.type = 'bandpass';
      tireScrubFilter.frequency.value = 520;
      tireScrubFilter.Q.value = 1.6;
      const tireScrubGain = ctx.createGain();
      tireScrubGain.gain.value = 0;
      tireScrubSrc.connect(tireScrubFilter);
      tireScrubFilter.connect(tireScrubGain);
      tireScrubGain.connect(compressor);
      tireScrubSrc.start();
      this.tireScrubFilter = tireScrubFilter;
      this.tireScrubGain = tireScrubGain;

      const tireSquealSrc = ctx.createBufferSource();
      tireSquealSrc.buffer = whiteBuf;
      tireSquealSrc.loop = true;
      const tireSquealFilter = ctx.createBiquadFilter();
      tireSquealFilter.type = 'bandpass';
      tireSquealFilter.frequency.value = 1680;
      tireSquealFilter.Q.value = 5.4;
      const tireSquealGain = ctx.createGain();
      tireSquealGain.gain.value = 0;
      tireSquealSrc.connect(tireSquealFilter);
      tireSquealFilter.connect(tireSquealGain);
      tireSquealGain.connect(compressor);
      tireSquealSrc.start();
      this.tireSquealFilter = tireSquealFilter;
      this.tireSquealGain = tireSquealGain;

      // === 4. PROGRESSIVE BRAKE PAD / ROTOR FRICTION ===
      const brakeSrc = ctx.createBufferSource();
      brakeSrc.buffer = shapedBuf;
      brakeSrc.loop = true;
      const brakeFilter = ctx.createBiquadFilter();
      brakeFilter.type = 'bandpass';
      brakeFilter.frequency.value = 560;
      brakeFilter.Q.value = 1.7;
      const brakeGain = ctx.createGain();
      brakeGain.gain.value = 0;
      brakeSrc.connect(brakeFilter);
      brakeFilter.connect(brakeGain);
      brakeGain.connect(compressor);
      brakeSrc.start();
      this.brakeFilter = brakeFilter;
      this.brakeGain = brakeGain;

      // === 5. ASPHALT ROAD TYRE ROLLING NOISE ===
      const roadSrc = ctx.createBufferSource();
      roadSrc.buffer = shapedBuf;
      roadSrc.loop = true;
      const roadFilter = ctx.createBiquadFilter();
      roadFilter.type = 'lowpass';
      roadFilter.frequency.value = 260;
      roadFilter.Q.value = 0.7;
      const roadGain = ctx.createGain();
      roadGain.gain.value = 0;
      roadSrc.connect(roadFilter);
      roadFilter.connect(roadGain);
      roadGain.connect(compressor);
      roadSrc.start();
      this.roadFilter = roadFilter;
      this.roadGain = roadGain;

      // === 6. AERODYNAMIC WIND RUSH ===
      const windSrc = ctx.createBufferSource();
      windSrc.buffer = shapedBuf;
      windSrc.loop = true;
      const windFilter = ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.85;
      const windGain = ctx.createGain();
      windGain.gain.value = 0;
      windSrc.connect(windFilter);
      windFilter.connect(windGain);
      windGain.connect(compressor);
      windSrc.start();
      this.windFilter = windFilter;
      this.windGain = windGain;

      // === 7. WEATHER AMBIENCE ===
      const rainSrc = ctx.createBufferSource();
      rainSrc.buffer = whiteBuf;
      rainSrc.loop = true;
      const rainFilter = ctx.createBiquadFilter();
      rainFilter.type = 'bandpass';
      rainFilter.frequency.value = 1100;
      rainFilter.Q.value = 0.7;
      const rainGain = ctx.createGain();
      rainGain.gain.value = 0;
      rainSrc.connect(rainFilter);
      rainFilter.connect(rainGain);
      rainGain.connect(compressor);
      rainSrc.start();
      this.rainFilter = rainFilter;
      this.rainGain = rainGain;

      this.initialized = true;
    } catch {
      // Gracefully ignore if browser blocks or lacks Web Audio
    }
  }

  public setMuted(muted: boolean) {
    this.muted = muted;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.56, this.ctx.currentTime, 0.05);
    }
  }

  private silenceLoops(now: number) {
    this.engPreGain?.gain.setTargetAtTime(0, now, 0.05);
    this.intakeGain?.gain.setTargetAtTime(0, now, 0.04);
    this.turboAirGain?.gain.setTargetAtTime(0, now, 0.04);
    this.turboToneGain?.gain.setTargetAtTime(0, now, 0.04);
    this.tireScrubGain?.gain.setTargetAtTime(0, now, 0.04);
    this.tireSquealGain?.gain.setTargetAtTime(0, now, 0.04);
    this.brakeGain?.gain.setTargetAtTime(0, now, 0.04);
    this.roadGain?.gain.setTargetAtTime(0, now, 0.05);
    this.windGain?.gain.setTargetAtTime(0, now, 0.05);
    this.rainGain?.gain.setTargetAtTime(0, now, 0.07);
  }

  public setPaused(paused: boolean) {
    if (!this.initialized || !this.ctx) {
      this.lastPaused = paused;
      return;
    }
    const now = this.ctx.currentTime;
    if (paused) {
      this.silenceLoops(now);
      this.lastPaused = true;
    } else {
      if (this.ctx.state === 'suspended') {
        this.ctx.resume().catch(() => {});
      }
      this.lastPaused = false;
    }
  }

  public reset() {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;
    this.tireScrubGain?.gain.setTargetAtTime(0, now, 0.03);
    this.tireSquealGain?.gain.setTargetAtTime(0, now, 0.03);
    this.brakeGain?.gain.setTargetAtTime(0, now, 0.03);
    this.roadGain?.gain.setTargetAtTime(0, now, 0.04);
    this.windGain?.gain.setTargetAtTime(0, now, 0.04);
    this.turboAirGain?.gain.setTargetAtTime(0, now, 0.04);
    this.turboToneGain?.gain.setTargetAtTime(0, now, 0.04);
  }

  public update(params: AudioUpdateParams) {
    if (!this.initialized || !this.ctx) return;
    const now = this.ctx.currentTime;

    if (params.isPaused || this.muted) {
      if (!this.lastPaused || this.muted) {
        this.silenceLoops(now);
      }
      this.lastPaused = true;
      return;
    }

    if (this.lastPaused && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    this.lastPaused = false;

    const rpm = Math.max(780, Math.min(7600, params.rpm));
    const throttle = Math.max(0, Math.min(1, params.throttle));
    const boost = Math.max(0, Math.min(1, params.boost));
    const speedMps = Math.max(0, params.speedMps);
    const slip = Math.max(0, Math.min(1, params.slip));
    const brakeAmt = Math.max(0, Math.min(1, params.brake ?? (params.isBraking ? 0.75 : 0)));
    const camMode = params.cameraMode ?? 'chase';

    // === 1. ENGINE RPM & LAYERED CROSSFADE ===
    // 4-stroke inline-6 firing fundamental: (RPM / 60) * 3 pulses/rev
    const fFire = Math.max(38, (rpm / 60) * 3.0);
    const rpmNorm = Math.max(0, Math.min(1, (rpm - 850) / 6350));

    // Set frequencies smoothly with natural inertia
    this.oscCrankSub?.frequency.setTargetAtTime(fFire * 0.5, now, 0.022);
    this.oscLowCore?.frequency.setTargetAtTime(fFire, now, 0.022);
    this.oscLowHarm?.frequency.setTargetAtTime(fFire * 2.0, now, 0.022);

    this.oscMidCore?.frequency.setTargetAtTime(fFire, now, 0.022);
    this.oscMidInterval?.frequency.setTargetAtTime(fFire * 1.5, now, 0.022);
    this.oscMidUpper?.frequency.setTargetAtTime(fFire * 2.0, now, 0.022);

    this.oscHighCore?.frequency.setTargetAtTime(fFire, now, 0.022);
    this.oscHighOct?.frequency.setTargetAtTime(fFire * 2.0, now, 0.022);
    this.oscHighHarm?.frequency.setTargetAtTime(fFire * 3.0, now, 0.022);

    // Subtle organic idle cylinder vibration (calms down smoothly as revs build)
    const idleFactor = Math.max(0, 1 - (rpm - 850) / 1400);
    this.idleFlutterLfo?.frequency.setTargetAtTime(10.5 + rpmNorm * 8.0, now, 0.08);
    this.idleFlutterDepth?.gain.setTargetAtTime(0.35 + idleFactor * 1.35, now, 0.08);

    // Smooth crossfading weights across Low / Mid / High RPM zones
    const lowW = Math.max(0.08, 1 - Math.max(0, Math.min(1, (rpm - 2100) / 2400)));
    const midRise = Math.max(0, Math.min(1, (rpm - 1600) / 1600));
    const midFall = 1 - Math.max(0, Math.min(1, (rpm - 5100) / 2100));
    const midW = midRise * (0.28 + 0.72 * midFall);
    const highW = Math.max(0, Math.min(1, (rpm - 3500) / 2300));

    this.layerLowGain?.gain.setTargetAtTime(lowW * (0.52 + throttle * 0.14), now, 0.04);
    this.layerMidGain?.gain.setTargetAtTime(midW * (0.48 + throttle * 0.24), now, 0.04);
    this.layerHighGain?.gain.setTargetAtTime(highW * (0.44 + throttle * 0.34), now, 0.04);
    this.gainCrankSub?.gain.setTargetAtTime(0.24 + idleFactor * 0.08 + throttle * 0.08, now, 0.04);

    // Overall engine load & camera-aware exhaust/cabin timbre
    const isCockpit = camMode === 'cockpit';
    const isHood = camMode === 'hood';
    const camEngScale = isCockpit ? 0.78 : isHood ? 0.88 : camMode === 'low' ? 1.08 : 1.0;
    const engMaster =
      (0.145 + rpmNorm * 0.145 * (0.40 + throttle * 0.60) + throttle * 0.065) * camEngScale;
    this.engPreGain?.gain.setTargetAtTime(engMaster, now, 0.035);

    const cutoffBase = isCockpit ? 340 : 420;
    const cutoffSpan = isCockpit ? 1850 : 2850;
    const engCutoff = cutoffBase + rpmNorm * cutoffSpan * (0.46 + throttle * 0.62);
    this.engLowpass?.frequency.setTargetAtTime(engCutoff, now, 0.04);
    this.engFormantLow?.frequency.setTargetAtTime(155 + rpmNorm * 85, now, 0.05);
    this.engFormantMid?.frequency.setTargetAtTime(340 + rpmNorm * 440, now, 0.05);

    // Intake air induction roar (responds directly to throttle & airflow!)
    const intakeVol = (0.012 + throttle * (0.048 + rpmNorm * 0.065)) * (isHood ? 1.25 : isCockpit ? 1.10 : 0.88);
    this.intakeFilter?.frequency.setTargetAtTime(240 + rpmNorm * 950 + throttle * 260, now, 0.04);
    this.intakeGain?.gain.setTargetAtTime(intakeVol, now, 0.04);

    // Twin-turbo turbine air flow + ultra-subtle harmonic shimmer (zero mosquito whine!)
    const spool = Math.max(0, boost - 0.10);
    const turboAirVol = spool * (0.032 + rpmNorm * 0.038) * (isHood ? 1.2 : isCockpit ? 0.85 : 1.0);
    this.turboAirFilter?.frequency.setTargetAtTime(1850 + boost * 2200 + rpmNorm * 700, now, 0.06);
    this.turboAirGain?.gain.setTargetAtTime(turboAirVol, now, 0.05);
    this.turboToneOsc?.frequency.setTargetAtTime(1950 + boost * 2100 + rpmNorm * 650, now, 0.06);
    this.turboToneGain?.gain.setTargetAtTime(spool * 0.0085 * (0.4 + rpmNorm * 0.6), now, 0.05);

    // === 2. REAL-SLIP TYRE SQUEAL ===
    const isWet = params.weather === 'rain' || params.weather === 'storm';
    const isGravel = params.surface === 'gravel';
    const slipActive = slip > 0.18 && speedMps > 3.5;
    const slipStrength = slipActive ? Math.min(1, (slip - 0.18) / 0.72) : 0;
    const speedFactor = Math.min(1, speedMps / 18);

    const scrubVol = slipStrength * (0.055 + speedFactor * 0.055) * (isGravel ? 1.25 : 1.0);
    const squealVol =
      slipStrength *
      (0.065 + speedFactor * 0.085) *
      (isGravel ? 0.20 : isWet ? 0.45 : 1.0) *
      (isCockpit ? 0.74 : 1.0);

    this.tireScrubFilter?.frequency.setTargetAtTime(
      isGravel ? 380 + slip * 180 : 480 + speedFactor * 220,
      now,
      0.06,
    );
    this.tireScrubGain?.gain.setTargetAtTime(scrubVol, now, slipActive ? 0.06 : 0.09);

    this.tireSquealFilter?.frequency.setTargetAtTime(
      isWet ? 1050 : 1520 + slip * 380 + speedFactor * 220,
      now,
      0.06,
    );
    this.tireSquealFilter?.Q.setTargetAtTime(isWet ? 1.5 : 5.4, now, 0.06);
    this.tireSquealGain?.gain.setTargetAtTime(squealVol, now, slipActive ? 0.06 : 0.09);

    // === 3. PROGRESSIVE BRAKE ROTOR / PAD FRICTION ===
    const brakingMoving = (params.isBraking || brakeAmt > 0.08) && speedMps > 2.2;
    const brakeVol = brakingMoving
      ? Math.min(0.062, brakeAmt * (0.012 + Math.min(1, speedMps / 42) * 0.044)) * (isCockpit ? 0.72 : 1.0)
      : 0;
    this.brakeFilter?.frequency.setTargetAtTime(420 + Math.min(540, speedMps * 12) + brakeAmt * 180, now, 0.05);
    this.brakeGain?.gain.setTargetAtTime(brakeVol, now, brakingMoving ? 0.04 : 0.07);

    // === 4. ASPHALT ROAD TYRE ROLLING & AERODYNAMIC WIND ===
    const spdNorm = Math.min(1, speedMps / 75);
    const surfaceMult = params.surface === 'gravel' ? 1.55 : params.surface === 'curb' ? 1.32 : 1.0;
    const roadVol =
      speedMps > 1.2
        ? Math.min(0.095, (0.014 + spdNorm * 0.062) * surfaceMult) * (isCockpit ? 0.80 : 1.0)
        : 0;
    this.roadFilter?.frequency.setTargetAtTime(
      (params.surface === 'curb' ? 380 : params.surface === 'gravel' ? 520 : 210) + spdNorm * 240,
      now,
      0.08,
    );
    this.roadGain?.gain.setTargetAtTime(roadVol, now, 0.08);

    // Wind noise scales cleanly with v^2, subtle at low speed, clear rush above 120 km/h
    const windVol = spdNorm * spdNorm * 0.125 * (isCockpit ? 0.65 : isHood ? 1.12 : 1.0);
    this.windFilter?.frequency.setTargetAtTime(240 + spdNorm * 760, now, 0.08);
    this.windGain?.gain.setTargetAtTime(windVol, now, 0.08);

    // === 5. WEATHER AMBIENCE ===
    const rainTarget =
      params.weather === 'storm' ? 0.12 : params.weather === 'rain' ? 0.075 : params.weather === 'mist' ? 0.012 : 0;
    this.rainFilter?.frequency.setTargetAtTime(params.weather === 'storm' ? 740 : 1220, now, 0.2);
    this.rainGain?.gain.setTargetAtTime(rainTarget * (isCockpit ? 0.72 : 1.0), now, 0.25);
  }

  public playBlowOff() {
    if (!this.initialized || !this.ctx || !this.whiteNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastBovMs < 460) return;
    this.lastBovMs = nowMs;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(2900, now);
    filter.frequency.exponentialRampToValueAtTime(1250, now + 0.28);
    filter.Q.value = 3.6;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.068, now + 0.028);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.30);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + 0.32);
  }

  public playExhaustPop(loudness = 0.65) {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    // Cooldown-gate overrun burbles so they never machine-gun or fire rapidly
    if (nowMs - this.lastPopMs < 145) return;
    this.lastPopMs = nowMs;

    const now = this.ctx.currentTime;
    const level = Math.max(0.15, Math.min(1, loudness));

    // Warm muffler-chamber thump (75-260 Hz, restrained and organic)
    const src = this.ctx.createBufferSource();
    src.buffer = this.shapedNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(420, now);
    filter.frequency.exponentialRampToValueAtTime(115, now + 0.13);
    filter.Q.value = 2.2;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.15 * level, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + 0.16);
  }

  public playShiftBark() {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastShiftUpMs < 180) return;
    this.lastShiftUpMs = nowMs;

    const now = this.ctx.currentTime;

    // Brief 55ms DCT/ZF ignition-cut dip on engine bus so upshift transition feels genuinely mechanical!
    if (this.engPreGain) {
      const cur = this.engPreGain.gain.value;
      if (cur > 0.02) {
        this.engPreGain.gain.cancelScheduledValues(now);
        this.engPreGain.gain.setValueAtTime(cur, now);
        this.engPreGain.gain.linearRampToValueAtTime(cur * 0.42, now + 0.022);
        this.engPreGain.gain.linearRampToValueAtTime(cur, now + 0.085);
      }
    }

    // Tight exhaust upshift bark + subtle drivetrain engagement thud
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(132, now);
    osc.frequency.exponentialRampToValueAtTime(68, now + 0.085);
    const og = this.ctx.createGain();
    og.gain.setValueAtTime(0.001, now);
    og.gain.linearRampToValueAtTime(0.14, now + 0.012);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.095);
    osc.connect(og);
    og.connect(this.compressor);
    osc.onended = () => {
      osc.disconnect();
      og.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.11);

    const src = this.ctx.createBufferSource();
    src.buffer = this.shapedNoiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.setValueAtTime(340, now);
    filt.Q.value = 1.8;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.11, now + 0.014);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filt.disconnect();
      ng.disconnect();
    };
    src.start(now);
    src.stop(now + 0.11);
  }

  public playShiftDown() {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastShiftDownMs < 180) return;
    this.lastShiftDownMs = nowMs;

    const now = this.ctx.currentTime;
    // Crisp M-DCT rev-match throttle blip
    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(98, now);
    osc.frequency.exponentialRampToValueAtTime(168, now + 0.075);
    osc.frequency.exponentialRampToValueAtTime(125, now + 0.14);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.11, now + 0.025);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.15);
    osc.connect(g);
    g.connect(this.compressor);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.16);
  }

  public playImpact(intensity: number) {
    if (!this.initialized || !this.ctx || !this.whiteNoiseBuffer || !this.compressor || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(1, intensity) * 0.36;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(115, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.22);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(vol, now);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.25);
    osc.connect(g);
    g.connect(this.compressor);
    osc.onended = () => {
      osc.disconnect();
      g.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.26);

    const src = this.ctx.createBufferSource();
    src.buffer = this.whiteNoiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'bandpass';
    filt.frequency.value = 1650;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.55, now);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.18);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filt.disconnect();
      ng.disconnect();
    };
    src.start(now);
    src.stop(now + 0.20);
  }

  public playThunder() {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted) return;
    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.shapedNoiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(185, now);
    filt.frequency.exponentialRampToValueAtTime(52, now + 2.8);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.28, now + 0.18);
    g.gain.exponentialRampToValueAtTime(0.001, now + 3.0);
    src.connect(filt);
    filt.connect(g);
    g.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filt.disconnect();
      g.disconnect();
    };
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
