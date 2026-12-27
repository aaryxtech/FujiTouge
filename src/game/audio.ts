import { ActiveWeather, CameraMode } from './types';

function makeWarmExhaustCurve(drive: number): Float32Array<ArrayBuffer> {
  const n = 44100;
  const curve = new Float32Array(new ArrayBuffer(n * 4));
  // Subtle asymmetric soft-saturation for warm even harmonics without harsh fizz
  for (let i = 0; i < n; i++) {
    const x = (i * 2) / n - 1;
    const asym = x + 0.05 * x * x;
    curve[i] = Math.tanh(asym * drive) / Math.tanh(drive);
  }
  return curve;
}

/**
 * Band-limited Fourier combustion-pulse wavetables modeling a refined BMW M4 G82 S58 Inline-6:
 * - Warm fundamental and controlled lower harmonics (no piercing upper partials)
 * - Smooth crossfaded voices for Idle/Low, Mid I6 torque, and High performance revs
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
 * Smooth, comfortable, accelerator-driven procedural vehicle audio engine:
 * 1. Engine: warm sine crank foundation + 3 crossfaded RPM zones + throttle-gated induction air, dual-stage lowpass warmth
 * 2. Transmission & Exhaust: non-conflicting DCT upshift dip/breath, subtle downshift rev-match, restrained overrun & BOV
 * 3. Braking & Grip: soft progressive pad friction while moving + real-slip-only warm rubber tyre squeal
 * 4. Ambience: balanced road rolling & v^2 aerodynamic wind sitting cleanly behind the engine
 */
export class CarAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private compressor: DynamicsCompressorNode | null = null;
  private muted = false;
  private initialized = false;
  private lastPaused = true;

  // Seamless crossfaded pink-weighted & white noise buffers (allocated once at unlock)
  private whiteNoiseBuffer: AudioBuffer | null = null;
  private shapedNoiseBuffer: AudioBuffer | null = null;

  // Engine bus: pre-gain (throttle/RPM load) -> dedicated shiftModGain -> warm shaper -> formants -> dual lowpass
  private engPreGain: GainNode | null = null;
  private shiftModGain: GainNode | null = null;
  private engFormantLow: BiquadFilterNode | null = null;
  private engFormantMid: BiquadFilterNode | null = null;
  private engLowpass: BiquadFilterNode | null = null;
  private engWarmFilter: BiquadFilterNode | null = null;

  // Smooth sine sub-crank foundation + 3 crossfaded RPM engine layers
  private oscCrankSub: OscillatorNode | null = null;
  private gainCrankSub: GainNode | null = null;

  private oscLowCore: OscillatorNode | null = null;
  private layerLowGain: GainNode | null = null;

  private oscMidCore: OscillatorNode | null = null;
  private oscMidBody: OscillatorNode | null = null;
  private layerMidGain: GainNode | null = null;

  private oscHighCore: OscillatorNode | null = null;
  private layerHighGain: GainNode | null = null;

  // Intake air induction breath (strictly responds to throttle & RPM)
  private intakeFilter: BiquadFilterNode | null = null;
  private intakeGain: GainNode | null = null;

  // Twin-turbo aerodynamic air spool (pure filtered airflow, zero high-pitched whine)
  private turboAirFilter: BiquadFilterNode | null = null;
  private turboAirGain: GainNode | null = null;

  // Dual-band real-slip tyre squeal (warm carcass scrub + filtered rubber howl)
  private tireScrubFilter: BiquadFilterNode | null = null;
  private tireScrubGain: GainNode | null = null;
  private tireSquealFilter: BiquadFilterNode | null = null;
  private tireSquealGain: GainNode | null = null;

  // Progressive brake pad / rotor friction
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

  // Internal smoothed state for click-free accelerator/deceleration transitions
  private smoothThrottle = 0;
  private lastAudioUpdateMs = 0;
  // Cached target values per AudioParam (NaN forces reschedule after init/pause/reset)
  private pCache = new Float64Array(32).fill(NaN);

  // Cooldown timestamps (ms via performance.now)
  private lastShiftUpMs = -1000;
  private lastShiftDownMs = -1000;
  private lastPopMs = -1000;
  private lastBovMs = -1000;

  private setParam(
    param: AudioParam | undefined,
    id: number,
    value: number,
    now: number,
    tc: number,
    eps: number,
  ) {
    if (!param) return;
    if (Math.abs(value - this.pCache[id]) <= eps) return;
    this.pCache[id] = value;
    param.setTargetAtTime(value, now, tc);
  }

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

      // Transparent protective peak limiter (preserves quiet idle vs full-throttle dynamic range without pumping)
      const compressor = ctx.createDynamicsCompressor();
      compressor.threshold.value = -5;
      compressor.knee.value = 18;
      compressor.ratio.value = 2.2;
      compressor.attack.value = 0.008;
      compressor.release.value = 0.22;

      const master = ctx.createGain();
      master.gain.value = this.muted ? 0 : 0.52;
      compressor.connect(master);
      master.connect(ctx.destination);
      this.compressor = compressor;
      this.masterGain = master;

      // Build seamless crossfaded white & pink/warm noise buffers (4s, zero loop click)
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
        b0 = 0.99886 * b0 + w * 0.0555179;
        b1 = 0.99332 * b1 + w * 0.0750759;
        b2 = 0.96900 * b2 + w * 0.1538520;
        b3 = 0.86650 * b3 + w * 0.3104856;
        b4 = 0.55000 * b4 + w * 0.5329522;
        b5 = -0.7616 * b5 - w * 0.0168980;
        sd[i] = Math.max(-1, Math.min(1, (b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362) * 0.11));
        b6 = w * 0.115926;
      }
      const fadeN = Math.min(2048, Math.floor(len * 0.05));
      for (let i = 0; i < fadeN; i++) {
        const t = i / fadeN;
        const tailIdx = len - fadeN + i;
        wd[i] = wd[i] * t + wd[tailIdx] * (1 - t);
        sd[i] = sd[i] * t + sd[tailIdx] * (1 - t);
      }
      this.whiteNoiseBuffer = whiteBuf;
      this.shapedNoiseBuffer = shapedBuf;

      // === 1. WARM ENGINE & EXHAUST RESONANCE BUS ===
      const engPreGain = ctx.createGain();
      engPreGain.gain.value = 0;

      // Dedicated shift modulation gain (avoids automation conflicts with engPreGain)
      const shiftModGain = ctx.createGain();
      shiftModGain.gain.value = 1.0;

      const exhaustShaper = ctx.createWaveShaper();
      exhaustShaper.curve = makeWarmExhaustCurve(1.35);
      exhaustShaper.oversample = '2x';

      // Smooth muffler chamber warmth (~145-210 Hz)
      const engFormantLow = ctx.createBiquadFilter();
      engFormantLow.type = 'peaking';
      engFormantLow.frequency.value = 148;
      engFormantLow.Q.value = 1.0;
      engFormantLow.gain.value = 3.0;

      // Inline-6 mid body (~340-620 Hz)
      const engFormantMid = ctx.createBiquadFilter();
      engFormantMid.type = 'peaking';
      engFormantMid.frequency.value = 340;
      engFormantMid.Q.value = 0.9;
      engFormantMid.gain.value = 1.8;

      // Primary dynamic lowpass tracking RPM & throttle smoothly
      const engLowpass = ctx.createBiquadFilter();
      engLowpass.type = 'lowpass';
      engLowpass.frequency.value = 210;
      engLowpass.Q.value = 0.62;

      // Permanent silky upper-frequency guard preventing metallic/piercing harmonics
      const engWarmFilter = ctx.createBiquadFilter();
      engWarmFilter.type = 'lowpass';
      engWarmFilter.frequency.value = 2100;
      engWarmFilter.Q.value = 0.5;

      engPreGain.connect(shiftModGain);
      shiftModGain.connect(exhaustShaper);
      exhaustShaper.connect(engFormantLow);
      engFormantLow.connect(engFormantMid);
      engFormantMid.connect(engLowpass);
      engLowpass.connect(engWarmFilter);
      engWarmFilter.connect(compressor);

      this.engPreGain = engPreGain;
      this.shiftModGain = shiftModGain;
      this.engFormantLow = engFormantLow;
      this.engFormantMid = engFormantMid;
      this.engLowpass = engLowpass;
      this.engWarmFilter = engWarmFilter;

      // Warm, non-fatiguing band-limited combustion spectra (no overlapping 2x/3x saw buzz)
      const waveLow = buildCombustionWave(ctx, [1.0, 0.34, 0.11, 0.03]);
      const waveMid = buildCombustionWave(ctx, [0.88, 0.54, 0.26, 0.11, 0.04, 0.015]);
      const waveHigh = buildCombustionWave(ctx, [0.74, 0.52, 0.30, 0.15, 0.065, 0.025]);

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

      // Smooth pure-sine crank sub-pulse (0.5x firing frequency = warm chest foundation)
      const gainCrankSub = ctx.createGain();
      gainCrankSub.gain.value = 0.28;
      gainCrankSub.connect(engPreGain);
      this.oscCrankSub = spawnEngineOsc('sine', 1.0, gainCrankSub);
      this.gainCrankSub = gainCrankSub;

      // Layer A: Subtle Low Idle & Roll-on Purr (850 - 3200 RPM)
      const layerLowGain = ctx.createGain();
      layerLowGain.gain.value = 0;
      layerLowGain.connect(engPreGain);
      this.oscLowCore = spawnEngineOsc(waveLow, 0.85, layerLowGain);
      this.layerLowGain = layerLowGain;

      // Layer B: Creamy Inline-6 Midrange Torque (1800 - 5400 RPM)
      const layerMidGain = ctx.createGain();
      layerMidGain.gain.value = 0;
      layerMidGain.connect(engPreGain);
      this.oscMidCore = spawnEngineOsc(waveMid, 0.78, layerMidGain);
      this.oscMidBody = spawnEngineOsc('sine', 0.14, layerMidGain); // subtle 1.5x I6 warmth without harshness
      this.layerMidGain = layerMidGain;

      // Layer C: Smooth High-RPM Performance Voice (3600 - 7200 RPM)
      const layerHighGain = ctx.createGain();
      layerHighGain.gain.value = 0;
      layerHighGain.connect(engPreGain);
      this.oscHighCore = spawnEngineOsc(waveHigh, 0.82, layerHighGain);
      this.layerHighGain = layerHighGain;

      // Intake air induction breath (strictly gated by throttle, routed through warm lowpass)
      const intakeSrc = ctx.createBufferSource();
      intakeSrc.buffer = shapedBuf;
      intakeSrc.loop = true;
      const intakeFilter = ctx.createBiquadFilter();
      intakeFilter.type = 'bandpass';
      intakeFilter.frequency.value = 280;
      intakeFilter.Q.value = 1.1;
      const intakeGain = ctx.createGain();
      intakeGain.gain.value = 0;
      intakeSrc.connect(intakeFilter);
      intakeFilter.connect(intakeGain);
      intakeGain.connect(engWarmFilter);
      intakeSrc.start();
      this.intakeFilter = intakeFilter;
      this.intakeGain = intakeGain;

      // === 2. SOFT TWIN-TURBO AERODYNAMIC SPOOL ===
      const turboSrc = ctx.createBufferSource();
      turboSrc.buffer = shapedBuf;
      turboSrc.loop = true;
      const turboAirFilter = ctx.createBiquadFilter();
      turboAirFilter.type = 'bandpass';
      turboAirFilter.frequency.value = 1450;
      turboAirFilter.Q.value = 2.0;
      const turboAirGain = ctx.createGain();
      turboAirGain.gain.value = 0;
      turboSrc.connect(turboAirFilter);
      turboAirFilter.connect(turboAirGain);
      turboAirGain.connect(compressor);
      turboSrc.start();
      this.turboAirFilter = turboAirFilter;
      this.turboAirGain = turboAirGain;

      // === 3. DUAL-BAND REAL-SLIP TYRE SQUEAL ===
      const tireScrubSrc = ctx.createBufferSource();
      tireScrubSrc.buffer = shapedBuf;
      tireScrubSrc.loop = true;
      const tireScrubFilter = ctx.createBiquadFilter();
      tireScrubFilter.type = 'bandpass';
      tireScrubFilter.frequency.value = 460;
      tireScrubFilter.Q.value = 1.5;
      const tireScrubGain = ctx.createGain();
      tireScrubGain.gain.value = 0;
      tireScrubSrc.connect(tireScrubFilter);
      tireScrubFilter.connect(tireScrubGain);
      tireScrubGain.connect(compressor);
      tireScrubSrc.start();
      this.tireScrubFilter = tireScrubFilter;
      this.tireScrubGain = tireScrubGain;

      const tireSquealSrc = ctx.createBufferSource();
      tireSquealSrc.buffer = shapedBuf;
      tireSquealSrc.loop = true;
      const tireSquealFilter = ctx.createBiquadFilter();
      tireSquealFilter.type = 'bandpass';
      tireSquealFilter.frequency.value = 1320;
      tireSquealFilter.Q.value = 3.8;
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
      brakeFilter.frequency.value = 420;
      brakeFilter.Q.value = 1.4;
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
      roadFilter.frequency.value = 210;
      roadFilter.Q.value = 0.65;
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
      windFilter.frequency.value = 260;
      windFilter.Q.value = 0.75;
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
      rainSrc.buffer = shapedBuf;
      rainSrc.loop = true;
      const rainFilter = ctx.createBiquadFilter();
      rainFilter.type = 'bandpass';
      rainFilter.frequency.value = 920;
      rainFilter.Q.value = 0.65;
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
      this.masterGain.gain.setTargetAtTime(muted ? 0 : 0.52, this.ctx.currentTime, 0.06);
    }
  }

  private silenceLoops(now: number) {
    this.smoothThrottle = 0;
    this.engPreGain?.gain.setTargetAtTime(0, now, 0.06);
    this.shiftModGain?.gain.cancelScheduledValues(now);
    this.shiftModGain?.gain.setTargetAtTime(1, now, 0.04);
    this.intakeGain?.gain.setTargetAtTime(0, now, 0.05);
    this.turboAirGain?.gain.setTargetAtTime(0, now, 0.05);
    this.tireScrubGain?.gain.setTargetAtTime(0, now, 0.05);
    this.tireSquealGain?.gain.setTargetAtTime(0, now, 0.05);
    this.brakeGain?.gain.setTargetAtTime(0, now, 0.05);
    this.roadGain?.gain.setTargetAtTime(0, now, 0.06);
    this.windGain?.gain.setTargetAtTime(0, now, 0.06);
    this.rainGain?.gain.setTargetAtTime(0, now, 0.08);
    this.pCache.fill(NaN);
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
    this.smoothThrottle = 0;
    this.shiftModGain?.gain.cancelScheduledValues(now);
    this.shiftModGain?.gain.setTargetAtTime(1, now, 0.03);
    this.intakeGain?.gain.setTargetAtTime(0, now, 0.04);
    this.tireScrubGain?.gain.setTargetAtTime(0, now, 0.04);
    this.tireSquealGain?.gain.setTargetAtTime(0, now, 0.04);
    this.brakeGain?.gain.setTargetAtTime(0, now, 0.04);
    this.roadGain?.gain.setTargetAtTime(0, now, 0.04);
    this.windGain?.gain.setTargetAtTime(0, now, 0.04);
    this.turboAirGain?.gain.setTargetAtTime(0, now, 0.04);
    this.pCache.fill(NaN);
    this.lastAudioUpdateMs = 0;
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
    const wasPaused = this.lastPaused;
    this.lastPaused = false;

    const nowMs = performance.now();
    if (!wasPaused && nowMs - this.lastAudioUpdateMs < 32) return;
    const elapsedDt = wasPaused || this.lastAudioUpdateMs === 0 ? 1 / 60 : Math.min(0.1, (nowMs - this.lastAudioUpdateMs) / 1000);
    this.lastAudioUpdateMs = nowMs;

    const rpm = Math.max(780, Math.min(7600, params.rpm));
    const rawThrottle = Math.max(0, Math.min(1, params.throttle));
    // Smooth dt-independent throttle envelope so partial/full press & release feel organic at any refresh rate
    const throttleRate = rawThrottle > this.smoothThrottle ? 16.5 : 12.0;
    this.smoothThrottle += (rawThrottle - this.smoothThrottle) * (1 - Math.exp(-throttleRate * elapsedDt));
    const throttle = this.smoothThrottle;

    const boost = Math.max(0, Math.min(1, params.boost));
    const speedMps = Math.max(0, params.speedMps);
    const slip = Math.max(0, Math.min(1, params.slip));
    const brakeAmt = Math.max(0, Math.min(1, params.brake ?? (params.isBraking ? 0.75 : 0)));
    const camMode = params.cameraMode ?? 'chase';

    // === 1. ENGINE RPM & LAYERED CROSSFADE ===
    // 4-stroke inline-6 firing fundamental: (RPM / 60) * 3 pulses/rev
    const fFire = Math.max(38, (rpm / 60) * 3.0);
    const rpmNorm = Math.max(0, Math.min(1, (rpm - 850) / 6350));

    // Silky frequency inertia (zero stepped/zipper artifacts) with delta-gated scheduling
    this.setParam(this.oscCrankSub?.frequency, 0, fFire * 0.5, now, 0.032, 0.35);
    this.setParam(this.oscLowCore?.frequency, 1, fFire, now, 0.032, 0.5);
    this.setParam(this.oscMidCore?.frequency, 2, fFire, now, 0.032, 0.5);
    this.setParam(this.oscMidBody?.frequency, 3, fFire * 1.5, now, 0.032, 0.5);
    this.setParam(this.oscHighCore?.frequency, 4, fFire, now, 0.032, 0.5);

    // Smooth overlapping RPM zone crossfades
    const lowW = Math.max(0.06, 1 - Math.max(0, Math.min(1, (rpm - 2000) / 2400)));
    const midRise = Math.max(0, Math.min(1, (rpm - 1450) / 1650));
    const midFall = 1 - Math.max(0, Math.min(1, (rpm - 5000) / 2200));
    const midW = midRise * (0.28 + 0.72 * midFall);
    const highW = Math.max(0, Math.min(1, (rpm - 3400) / 2400));

    const loadWarmth = 0.72 + throttle * 0.28;
    this.setParam(this.layerLowGain?.gain, 5, lowW * 0.62 * loadWarmth, now, 0.055, 0.002);
    this.setParam(this.layerMidGain?.gain, 6, midW * (0.50 + throttle * 0.22), now, 0.055, 0.002);
    this.setParam(this.layerHighGain?.gain, 7, highW * (0.44 + throttle * 0.30), now, 0.055, 0.002);
    this.setParam(this.gainCrankSub?.gain, 8, 0.26 + throttle * 0.07, now, 0.055, 0.002);

    // Accelerator-driven dynamic range:
    // Soft quiet idle (~0.046) -> light cruise (~0.09-0.14) -> energetic redline (~0.235)
    const isCockpit = camMode === 'cockpit';
    const isHood = camMode === 'hood';
    const camEngScale = isCockpit ? 0.76 : isHood ? 0.88 : camMode === 'low' ? 1.04 : 1.0;
    const brakeDuck = 1 - brakeAmt * 0.22;
    const rpmEnergy = Math.pow(rpmNorm, 0.85) * (0.36 + throttle * 0.64);
    const engMaster = (0.046 + rpmEnergy * 0.125 + throttle * 0.068) * brakeDuck * camEngScale;
    this.setParam(this.engPreGain?.gain, 9, engMaster, now, throttle > 0.05 ? 0.06 : 0.10, 0.0015);

    // Controlled low-to-mid tonal filter (warm ~210 Hz at idle, up to smooth ~1480 Hz at full redline)
    const cutoffBase = isCockpit ? 185 : 210;
    const cutoffSpan = isCockpit ? 980 : 1270;
    const engCutoff = cutoffBase + Math.pow(rpmNorm, 0.9) * cutoffSpan * (0.38 + throttle * 0.62);
    this.setParam(this.engLowpass?.frequency, 10, engCutoff, now, throttle > 0.05 ? 0.06 : 0.10, 2.0);
    this.setParam(this.engWarmFilter?.frequency, 11, isCockpit ? 1650 : 2100, now, 0.08, 2.0);
    this.setParam(this.engFormantLow?.frequency, 12, 145 + rpmNorm * 65, now, 0.07, 1.0);
    this.setParam(this.engFormantMid?.frequency, 13, 320 + rpmNorm * 300, now, 0.07, 1.5);

    // Throttle-gated intake air breath (silent at stationary idle, smooth swell on acceleration)
    const intakeGate = throttle > 0.03 ? (throttle - 0.03) / 0.97 : 0;
    const intakeVol = intakeGate * (0.014 + rpmNorm * 0.022) * (isHood ? 1.2 : isCockpit ? 1.05 : 0.85);
    this.setParam(this.intakeFilter?.frequency, 14, 240 + rpmNorm * 620 + throttle * 180, now, 0.06, 2.0);
    this.setParam(this.intakeGain?.gain, 15, intakeVol, now, 0.07, 0.0008);

    // Subtle aerodynamic twin-turbo airflow (only on boost > 0.15, zero high-pitched whine)
    const spool = Math.max(0, boost - 0.15) * (throttle > 0.1 ? 1 : 0.35);
    const turboAirVol = spool * (0.011 + rpmNorm * 0.008) * (isHood ? 1.15 : isCockpit ? 0.8 : 1.0);
    this.setParam(this.turboAirFilter?.frequency, 16, 1180 + boost * 780 + rpmNorm * 260, now, 0.08, 3.0);
    this.setParam(this.turboAirGain?.gain, 17, turboAirVol, now, 0.08, 0.0006);

    // === 2. REAL-SLIP TYRE SQUEAL (GATED TO ACTUAL SLIP ONLY) ===
    const isWet = params.weather === 'rain' || params.weather === 'storm';
    const isGravel = params.surface === 'gravel';
    const slipActive = slip > 0.18 && speedMps > 3.5;
    const slipStrength = slipActive ? Math.min(1, (slip - 0.18) / 0.72) : 0;
    const speedFactor = Math.min(1, speedMps / 18);

    const scrubVol = slipStrength * (0.032 + speedFactor * 0.036) * (isGravel ? 1.2 : 1.0);
    const squealVol =
      slipStrength *
      (0.034 + speedFactor * 0.044) *
      (isGravel ? 0.18 : isWet ? 0.42 : 1.0) *
      (isCockpit ? 0.72 : 1.0);

    this.setParam(
      this.tireScrubFilter?.frequency,
      18,
      isGravel ? 360 + slip * 150 : 440 + speedFactor * 160,
      now,
      0.07,
      2.0,
    );
    this.setParam(this.tireScrubGain?.gain, 19, scrubVol, now, slipActive ? 0.06 : 0.09, 0.001);

    this.setParam(
      this.tireSquealFilter?.frequency,
      20,
      isWet ? 920 : 1240 + slip * 260 + speedFactor * 140,
      now,
      0.07,
      3.0,
    );
    this.setParam(this.tireSquealFilter?.Q, 21, isWet ? 1.5 : 3.8, now, 0.07, 0.05);
    this.setParam(this.tireSquealGain?.gain, 22, squealVol, now, slipActive ? 0.06 : 0.09, 0.001);

    // === 3. PROGRESSIVE BRAKE PAD / ROTOR FRICTION ===
    const brakingMoving = (params.isBraking || brakeAmt > 0.08) && speedMps > 2.2;
    const brakeVol = brakingMoving
      ? Math.min(0.026, brakeAmt * (0.006 + Math.min(1, speedMps / 42) * 0.020)) * (isCockpit ? 0.7 : 1.0)
      : 0;
    this.setParam(this.brakeFilter?.frequency, 23, 360 + Math.min(280, speedMps * 6) + brakeAmt * 100, now, 0.06, 2.0);
    this.setParam(this.brakeGain?.gain, 24, brakeVol, now, brakingMoving ? 0.05 : 0.08, 0.0008);

    // === 4. BALANCED ASPHALT ROAD ROLLING & AERODYNAMIC WIND ===
    const spdNorm = Math.min(1, speedMps / 75);
    const surfaceMult = params.surface === 'gravel' ? 1.45 : params.surface === 'curb' ? 1.25 : 1.0;
    const roadVol =
      speedMps > 1.2
        ? Math.min(0.052, (0.006 + spdNorm * 0.036) * surfaceMult) * (isCockpit ? 0.78 : 1.0)
        : 0;
    this.setParam(
      this.roadFilter?.frequency,
      25,
      (params.surface === 'curb' ? 320 : params.surface === 'gravel' ? 420 : 185) + spdNorm * 175,
      now,
      0.09,
      1.5,
    );
    this.setParam(this.roadGain?.gain, 26, roadVol, now, 0.09, 0.001);

    // Wind scales gently with v^2, remaining cleanly underneath the engine
    const windVol = spdNorm * spdNorm * 0.068 * (isCockpit ? 0.62 : isHood ? 1.08 : 1.0);
    this.setParam(this.windFilter?.frequency, 27, 220 + spdNorm * 460, now, 0.09, 2.0);
    this.setParam(this.windGain?.gain, 28, windVol, now, 0.09, 0.001);

    // === 5. WEATHER AMBIENCE ===
    const rainTarget =
      params.weather === 'storm' ? 0.068 : params.weather === 'rain' ? 0.042 : params.weather === 'mist' ? 0.006 : 0;
    this.setParam(this.rainFilter?.frequency, 29, params.weather === 'storm' ? 680 : 960, now, 0.25, 2.0);
    this.setParam(this.rainGain?.gain, 30, rainTarget * (isCockpit ? 0.7 : 1.0), now, 0.25, 0.001);
  }

  public playBlowOff() {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastBovMs < 550) return;
    this.lastBovMs = nowMs;

    const now = this.ctx.currentTime;
    const src = this.ctx.createBufferSource();
    src.buffer = this.shapedNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.setValueAtTime(1550, now);
    filter.frequency.exponentialRampToValueAtTime(800, now + 0.24);
    filter.Q.value = 2.0;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.025, now + 0.03);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.26);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + 0.28);
  }

  public playExhaustPop(loudness = 0.65) {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastPopMs < 240) return;
    this.lastPopMs = nowMs;

    const now = this.ctx.currentTime;
    const level = Math.max(0.15, Math.min(1, loudness));

    // Restrained warm muffler burble (no sudden loud cracks)
    const src = this.ctx.createBufferSource();
    src.buffer = this.shapedNoiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.frequency.setValueAtTime(210, now);
    filter.frequency.exponentialRampToValueAtTime(85, now + 0.14);
    filter.Q.value = 1.4;

    const gain = this.ctx.createGain();
    gain.gain.setValueAtTime(0.001, now);
    gain.gain.linearRampToValueAtTime(0.045 * level, now + 0.018);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.15);

    src.connect(filter);
    filter.connect(gain);
    gain.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filter.disconnect();
      gain.disconnect();
    };
    src.start(now);
    src.stop(now + 0.17);
  }

  public playShiftBark() {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastShiftUpMs < 200) return;
    this.lastShiftUpMs = nowMs;

    const now = this.ctx.currentTime;

    // Gentle, click-free DCT torque dip via dedicated shiftModGain
    if (this.shiftModGain) {
      this.shiftModGain.gain.cancelScheduledValues(now);
      this.shiftModGain.gain.setTargetAtTime(0.76, now, 0.015);
      this.shiftModGain.gain.setTargetAtTime(1.0, now + 0.045, 0.032);
    }

    // Subtle warm exhaust shift breath (zero harsh pop or metallic thud)
    const src = this.ctx.createBufferSource();
    src.buffer = this.shapedNoiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.setValueAtTime(190, now);
    filt.frequency.exponentialRampToValueAtTime(115, now + 0.09);
    filt.Q.value = 1.2;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(0.001, now);
    ng.gain.linearRampToValueAtTime(0.042, now + 0.018);
    ng.gain.exponentialRampToValueAtTime(0.001, now + 0.10);
    src.connect(filt);
    filt.connect(ng);
    ng.connect(this.compressor);
    src.onended = () => {
      src.disconnect();
      filt.disconnect();
      ng.disconnect();
    };
    src.start(now);
    src.stop(now + 0.12);
  }

  public playShiftDown() {
    if (!this.initialized || !this.ctx || !this.shapedNoiseBuffer || !this.compressor || this.muted || this.lastPaused) return;
    const nowMs = performance.now();
    if (nowMs - this.lastShiftDownMs < 200) return;
    this.lastShiftDownMs = nowMs;

    const now = this.ctx.currentTime;
    // Soft low-passed rev-match warmth blending smoothly into natural RPM climb
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(92, now);
    osc.frequency.exponentialRampToValueAtTime(142, now + 0.08);
    osc.frequency.exponentialRampToValueAtTime(110, now + 0.15);

    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 340;

    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.036, now + 0.03);
    g.gain.exponentialRampToValueAtTime(0.001, now + 0.16);
    osc.connect(filt);
    filt.connect(g);
    g.connect(this.compressor);
    osc.onended = () => {
      osc.disconnect();
      filt.disconnect();
      g.disconnect();
    };
    osc.start(now);
    osc.stop(now + 0.18);
  }

  public playImpact(intensity: number) {
    if (!this.initialized || !this.ctx || !this.whiteNoiseBuffer || !this.compressor || this.muted) return;
    const now = this.ctx.currentTime;
    const vol = Math.min(1, intensity) * 0.28;

    const osc = this.ctx.createOscillator();
    osc.type = 'triangle';
    osc.frequency.setValueAtTime(105, now);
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
    src.buffer = this.shapedNoiseBuffer ?? this.whiteNoiseBuffer;
    const filt = this.ctx.createBiquadFilter();
    filt.type = 'lowpass';
    filt.frequency.value = 950;
    const ng = this.ctx.createGain();
    ng.gain.setValueAtTime(vol * 0.5, now);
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
    filt.frequency.setValueAtTime(175, now);
    filt.frequency.exponentialRampToValueAtTime(50, now + 2.8);
    const g = this.ctx.createGain();
    g.gain.setValueAtTime(0.001, now);
    g.gain.linearRampToValueAtTime(0.22, now + 0.20);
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
