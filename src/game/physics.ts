import * as THREE from 'three';
import { ActiveWeather, CarInput, TrackSample } from './types';
import { WorldHandle } from './worldBuilder';

const BEST_LAP_STORAGE_KEY = 'fuji_touge_m4_best_lap_ms';

export interface CarPhysicsEvents {
  impactIntensity: number; // 0..1 when hitting guardrail
  impactPoint: THREE.Vector3;
  justShiftedUp: boolean;
  justShiftedDown: boolean;
  blowOffTriggered: boolean;
  overrunPop: boolean;
  lapCompleted: boolean;
}

export class CarPhysics {
  // Position & motion (world space, Y up)
  public position = new THREE.Vector3();
  public velocity = new THREE.Vector3();
  public heading = Math.PI; // yaw in radians (+Z forward when heading = 0)
  public angularVel = 0;

  // Derived road alignment
  public roadNormal = new THREE.Vector3(0, 1, 0);
  public pitch = 0;
  public roll = 0;
  public speed = 0; // m/s signed forward speed
  public absSpeed = 0;
  public lateralSpeed = 0;
  public driftAngleRad = 0;
  public surface: 'asphalt' | 'curb' | 'gravel' = 'asphalt';

  // Powertrain (BMW M4 Competition S58 3.0L Twin-Turbo I6)
  public rpm = 850;
  public readonly idleRpm = 850;
  public readonly redlineRpm = 7200;
  public gear = 1; // -1=R, 0=N, 1..8
  public readonly gearRatios = [-3.4, 0, 5.0, 3.2, 2.14, 1.72, 1.31, 1.0, 0.82, 0.64];
  private readonly finalDrive = 3.15;
  private readonly wheelRadius = 0.345;
  public boost = 0; // 0..1
  private prevThrottle = 0;
  private shiftCooldown = 0;
  private exhaustPopTimer = 0;
  public exhaustFlameIntensity = 0;

  // Suspension visuals
  public suspPitch = 0;
  public suspRoll = 0;
  public suspHeave = 0;
  private suspPitchVel = 0;
  private suspRollVel = 0;
  private suspHeaveVel = 0;
  // Exact per-wheel vertical suspension offsets keeping all 4 tires locked to road/curb/bank surface
  public wheelGroundOffsets = { fl: 0, fr: 0, rl: 0, rr: 0 };

  // Wheel animation
  public steerAngle = 0;
  public wheelSpin = 0;
  public brakeHeat = 0;
  public slipIntensity = 0;
  public absActive = false;
  public tcsActive = false;
  public isBraking = false;
  public throttleApplied = 0;
  public brakeApplied = 0;

  // Track progress & lap timing
  public closestSample: TrackSample;
  public trackS = 0;
  private lastTrackS = 0;
  private maxSectorReached = 0; // 0, 1, 2, 3 (anti-cheat lap crossing)
  public lap = 1;
  public lapTimeMs = 0;
  public lastLapMs: number | null = null;
  public bestLapMs: number | null = null;
  public topSpeedKmh = 0;
  private timerStarted = false;

  // Per-frame events accumulator
  public events: CarPhysicsEvents = {
    impactIntensity: 0,
    impactPoint: new THREE.Vector3(),
    justShiftedUp: false,
    justShiftedDown: false,
    blowOffTriggered: false,
    overrunPop: false,
    lapCompleted: false,
  };

  private world: WorldHandle;
  private _forward = new THREE.Vector3();
  private _right = new THREE.Vector3();

  constructor(world: WorldHandle) {
    this.world = world;
    this.closestSample = world.trackSamples[0];
    this.loadBestLap();
    this.reset(false);
  }

  private loadBestLap() {
    try {
      const saved = window.localStorage.getItem(BEST_LAP_STORAGE_KEY);
      if (saved) {
        const parsed = parseInt(saved, 10);
        if (Number.isFinite(parsed) && parsed > 10000) {
          this.bestLapMs = parsed;
        }
      }
    } catch {
      // ignore storage failure
    }
  }

  private saveBestLap(ms: number) {
    try {
      window.localStorage.setItem(BEST_LAP_STORAGE_KEY, String(Math.round(ms)));
    } catch {
      // ignore storage failure
    }
  }

  public reset(keepBestLap = true) {
    const start = this.world.sampleTrackAtDistance(8); // Right under the Fuji start gantry
    this.position.set(start.x, start.y + 0.08, start.z);
    this.heading = Math.atan2(start.tx, start.tz);
    this.velocity.set(0, 0, 0);
    this.angularVel = 0;
    this.speed = 0;
    this.absSpeed = 0;
    this.lateralSpeed = 0;
    this.driftAngleRad = 0;
    this.steerAngle = 0;
    this.rpm = this.idleRpm;
    this.gear = 1;
    this.boost = 0;
    this.suspPitch = 0;
    this.suspRoll = 0;
    this.suspHeave = 0;
    this.suspPitchVel = 0;
    this.suspRollVel = 0;
    this.suspHeaveVel = 0;
    this.brakeHeat = 0;
    this.slipIntensity = 0;
    this.exhaustFlameIntensity = 0;
    this.closestSample = start;
    this.trackS = start.s;
    this.lastTrackS = start.s;
    this.maxSectorReached = 0;
    this.lap = 1;
    this.lapTimeMs = 0;
    this.timerStarted = false;
    this.topSpeedKmh = 0;
    if (!keepBestLap) {
      this.lastLapMs = null;
    }
    this.alignToRoadSurface(true, 0);
  }

  public resetToNearestRoad() {
    const s = this.closestSample;
    this.position.set(s.x, s.y + 0.08, s.z);
    this.heading = Math.atan2(s.tx, s.tz);
    this.velocity.set(0, 0, 0);
    this.angularVel = 0;
    this.speed = 0;
    this.lateralSpeed = 0;
    this.driftAngleRad = 0;
    this.gear = 1;
    this.rpm = this.idleRpm;
    this.suspPitch = 0;
    this.suspRoll = 0;
    this.suspHeave = 0;
    this.suspPitchVel = 0;
    this.suspRollVel = 0;
    this.suspHeaveVel = 0;
    this.alignToRoadSurface(true, 0);
  }

  // Exact 4-wheel road/curb/bank contact alignment matching carModel wheel pivots 1:1
  private alignToRoadSurface(instant: boolean, dt: number) {
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    // Exact local wheel coordinates matching carModel.ts (FL=+X,+Z, FR=-X,+Z, RL=+X,-Z, RR=-X,-Z)
    const wheelLocal = [
      { key: 'fl' as const, lx: 0.828, lz: 1.43 },
      { key: 'fr' as const, lx: -0.828, lz: 1.43 },
      { key: 'rl' as const, lx: 0.855, lz: -1.43 },
      { key: 'rr' as const, lx: -0.855, lz: -1.43 },
    ];

    const yW = [0, 0, 0, 0];
    let onAnyCurb = false;
    for (let i = 0; i < 4; i++) {
      const wl = wheelLocal[i];
      // World XZ footprint for wheel center using heading (horizontal projection)
      const wx = this.position.x + wl.lx * cosH + wl.lz * sinH;
      const wz = this.position.z - wl.lx * sinH + wl.lz * cosH;
      const sample = this.world.sampleRoadSurface(wx, wz, this.trackS);
      yW[i] = sample.y;
      if (sample.onCurb) onAnyCurb = true;
    }

    const frontY = (yW[0] + yW[1]) * 0.5;
    const rearY = (yW[2] + yW[3]) * 0.5;
    const leftY = (yW[0] + yW[2]) * 0.5;
    const rightY = (yW[1] + yW[3]) * 0.5;
    const meanY = (yW[0] + yW[1] + yW[2] + yW[3]) * 0.25;

    // Three.js Euler('YXZ'):
    //   +pitch tilts +Z (nose) DOWN => pitch = atan2(rearY - frontY, wheelbase)
    //   +roll  lifts +X (left) UP   => roll  = atan2(leftY - rightY, trackWidth)
    const wheelBase = 2.86;
    const avgTrackW = 1.683;
    const targetPitch = Math.atan2(rearY - frontY, wheelBase);
    const targetRoll = Math.atan2(leftY - rightY, avgTrackW);

    if (instant) {
      this.pitch = targetPitch;
      this.roll = targetRoll;
      this.position.y = meanY;
    } else {
      this.pitch = THREE.MathUtils.damp(this.pitch, targetPitch, 22, dt);
      this.roll = THREE.MathUtils.damp(this.roll, targetRoll, 22, dt);
      // Never lag downward into the road! Follow slopes tightly upward & downward
      const dampedY = THREE.MathUtils.damp(this.position.y, meanY, 36, dt);
      this.position.y = Math.max(dampedY, meanY - 0.004);
    }

    // Solve exact residual per-wheel vertical offset along car-up axis using exact Euler('YXZ') math
    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const cosR = Math.cos(this.roll);
    const sinR = Math.sin(this.roll);
    const upYScale = Math.max(0.85, cosP * cosR);

    let maxExcess = 0;
    const rawOffsets = [0, 0, 0, 0];
    for (let i = 0; i < 4; i++) {
      const wl = wheelLocal[i];
      // Exact vertical offset of (wl.lx, 0, wl.lz) under Rx(pitch) * Rz(roll)
      const y1 = wl.lx * sinR;
      const y2 = y1 * cosP - wl.lz * sinP;
      const planeY = this.position.y + y2;
      const off = (yW[i] - planeY) / upYScale;
      rawOffsets[i] = off;
      if (off > maxExcess) maxExcess = off;
    }

    // If any concave dip/curb exceeds max upward suspension travel, lift root immediately so ZERO tire penetration occurs
    const maxTravelUp = 0.055;
    if (maxExcess > maxTravelUp) {
      const lift = (maxExcess - maxTravelUp) * upYScale;
      this.position.y += lift;
      for (let i = 0; i < 4; i++) {
        rawOffsets[i] -= lift / upYScale;
      }
    }

    this.wheelGroundOffsets.fl = THREE.MathUtils.clamp(rawOffsets[0], -0.05, 0.055);
    this.wheelGroundOffsets.fr = THREE.MathUtils.clamp(rawOffsets[1], -0.05, 0.055);
    this.wheelGroundOffsets.rl = THREE.MathUtils.clamp(rawOffsets[2], -0.05, 0.055);
    this.wheelGroundOffsets.rr = THREE.MathUtils.clamp(rawOffsets[3], -0.05, 0.055);

    if (onAnyCurb && this.surface === 'asphalt') {
      this.surface = 'curb';
    }
  }

  private getEngineTorqueNm(rpm: number): number {
    // BMW S58 3.0L Twin-Turbo I6 characteristic flat meaty torque plateau (650 Nm peak)
    const r = THREE.MathUtils.clamp(rpm, this.idleRpm, this.redlineRpm + 250);
    if (r < 2600) {
      return 340 + ((r - this.idleRpm) / (2600 - this.idleRpm)) * 310;
    }
    if (r <= 5600) {
      return 650;
    }
    // Slight taper to 503 hp peak at 6250, soft cut near 7200
    const t = (r - 5600) / (this.redlineRpm - 5600);
    return THREE.MathUtils.lerp(650, 495, Math.min(1, t));
  }

  private getWeatherGripMultiplier(weather: ActiveWeather): number {
    switch (weather) {
      case 'clear':
        return 1.0;
      case 'mist':
        return 0.90;
      case 'rain':
        return 0.77;
      case 'storm':
        return 0.68;
      case 'snow':
        return 0.60;
    }
  }

  public clearEvents() {
    this.events.impactIntensity = 0;
    this.events.justShiftedUp = false;
    this.events.justShiftedDown = false;
    this.events.blowOffTriggered = false;
    this.events.overrunPop = false;
    this.events.lapCompleted = false;
  }

  public step(dt: number, input: CarInput, weather: ActiveWeather, manualShift: boolean) {
    const SUBSTEPS = 3;
    const h = dt / SUBSTEPS;
    for (let i = 0; i < SUBSTEPS; i++) {
      this.substep(h, input, weather, manualShift);
    }
  }

  private substep(dt: number, input: CarInput, weather: ActiveWeather, manualShift: boolean) {
    const mass = 1725; // kg (BMW M4 Competition G82)
    const g = 9.81;

    // Progressive speed-sensitive steering (smooth, planted & controllable on mountain curves!)
    const speedKmh = this.absSpeed * 3.6;
    const maxSteer =
      speedKmh < 35
        ? 0.44
        : THREE.MathUtils.clamp(0.44 - ((speedKmh - 35) / 165) * 0.30, 0.13, 0.44);
    const targetSteer = -input.steer * maxSteer;
    this.steerAngle = THREE.MathUtils.damp(
      this.steerAngle,
      targetSteer,
      input.steer !== 0 ? 7.5 : 10.5,
      dt,
    );

    // Local basis vectors on horizontal plane (+Z forward when heading=0)
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    this._forward.set(sinH, 0, cosH);
    this._right.set(cosH, 0, -sinH);

    let vLong = this.velocity.x * this._forward.x + this.velocity.z * this._forward.z;
    let vLat = this.velocity.x * this._right.x + this.velocity.z * this._right.z;

    // Smooth throttle/brake pedal damping (no harsh twitchy launch spikes!)
    const isReversingInput = input.brake > 0.1 && vLong < 1.2 && this.gear <= 1;
    let targetThrottle = input.throttle;
    let brake = input.brake;

    if (this.gear === -1 && input.brake > 0.1) {
      targetThrottle = input.brake;
      brake = input.throttle;
    }
    const throttle = THREE.MathUtils.damp(this.throttleApplied, targetThrottle, 6.5, dt);

    // Start lap timer on first throttle press
    if (!this.timerStarted && (throttle > 0.15 || this.absSpeed > 1.5)) {
      this.timerStarted = true;
    }
    if (this.timerStarted) {
      this.lapTimeMs += dt * 1000;
    }

    // Shift handling
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);
    const gearRatio = this.gearRatios[this.gear + 1] ?? 0;

    if (input.shiftUp && this.shiftCooldown <= 0 && this.gear < 8) {
      this.gear = this.gear === -1 ? 1 : this.gear + 1;
      this.shiftCooldown = 0.24;
      this.events.justShiftedUp = true;
      if (this.rpm > 4500) this.exhaustFlameIntensity = 0.85;
    }
    if (input.shiftDown && this.shiftCooldown <= 0 && this.gear > -1) {
      if (this.gear === 1 && vLong < 2.0) {
        this.gear = -1;
      } else if (this.gear > 1) {
        this.gear -= 1;
      }
      this.shiftCooldown = 0.24;
      this.events.justShiftedDown = true;
      if (this.rpm > 3500) this.exhaustFlameIntensity = 0.9;
    }

    // Smooth Automatic transmission switching
    if (!manualShift && this.shiftCooldown <= 0) {
      if (isReversingInput && vLong < 0.8) {
        this.gear = -1;
      } else if (this.gear === -1 && input.throttle > 0.1 && vLong > -1.0) {
        this.gear = 1;
      } else if (this.gear >= 1) {
        if (this.rpm > 6500 && this.gear < 8 && throttle > 0.25) {
          this.gear += 1;
          this.shiftCooldown = 0.28;
          this.events.justShiftedUp = true;
          this.exhaustFlameIntensity = throttle > 0.7 ? 0.85 : 0.4;
        } else if (this.rpm < 2300 && this.gear > 1) {
          this.gear -= 1;
          this.shiftCooldown = 0.30;
          this.events.justShiftedDown = true;
        }
      }
    }

    // Calculate RPM from wheel speed + realistic clutch slip off the line
    const currentRatio = this.gearRatios[this.gear + 1] ?? 0;
    const wheelOmega = Math.abs(vLong) / this.wheelRadius;
    const coupledRpm = (wheelOmega * Math.abs(currentRatio) * this.finalDrive * 60) / (Math.PI * 2);
    const launchSlipRpm = this.gear === 1 || this.gear === -1 ? throttle * 2050 : 0;
    const targetRpm = Math.max(this.idleRpm, Math.max(coupledRpm, launchSlipRpm));
    this.rpm = THREE.MathUtils.damp(this.rpm, Math.min(this.redlineRpm + 100, targetRpm), 10, dt);

    // Turbo boost spool & Blow-Off Valve trigger
    const targetBoost = throttle > 0.25 ? throttle * THREE.MathUtils.clamp((this.rpm - 1800) / 3800, 0, 1) : 0;
    if (this.prevThrottle > 0.55 && throttle < 0.18 && this.boost > 0.45) {
      this.events.blowOffTriggered = true;
      if (this.rpm > 4200) {
        this.exhaustPopTimer = 0.26;
        this.exhaustFlameIntensity = 0.9;
        this.events.overrunPop = true;
      }
    }
    this.boost = THREE.MathUtils.damp(this.boost, targetBoost, targetBoost > this.boost ? 3.2 : 6.0, dt);
    this.prevThrottle = throttle;

    // Overrun exhaust burbles
    if (this.exhaustPopTimer > 0) {
      this.exhaustPopTimer -= dt;
      if (Math.random() < dt * 11) {
        this.events.overrunPop = true;
        this.exhaustFlameIntensity = 0.45 + Math.random() * 0.45;
      }
    } else if (throttle < 0.08 && this.rpm > 4400 && vLong > 15 && Math.random() < dt * 2.8) {
      this.events.overrunPop = true;
      this.exhaustFlameIntensity = 0.4 + Math.random() * 0.4;
    }
    this.exhaustFlameIntensity = Math.max(0, this.exhaustFlameIntensity - dt * 5.8);

    // Weather & surface grip multiplier
    const weatherGrip = this.getWeatherGripMultiplier(weather);
    const surfaceGrip = this.surface === 'asphalt' ? 1.0 : this.surface === 'curb' ? 0.94 : 0.72;
    const totalGrip = weatherGrip * surfaceGrip;

    // Aerodynamics: tuned drag & downforce for realistic highway & touge top speed (~190 km/h controllable peak)
    const aeroDrag = 0.5 * 1.225 * 0.52 * 2.24 * vLong * Math.abs(vLong);
    const downforce = 0.5 * 1.225 * 0.55 * 2.24 * vLong * vLong;
    const normalLoad = mass * g + downforce;

    // Drive force (tuned to authentic smooth 0-100 km/h ~4.6s, never rocket-twitchy!)
    let driveForce = 0;
    const effRatio = Math.min(Math.abs(currentRatio), 3.35);
    if (effRatio > 0 && this.rpm < this.redlineRpm + 80) {
      const torque = this.getEngineTorqueNm(this.rpm) * (0.62 + this.boost * 0.25);
      const revSign = this.gear === -1 ? -1 : 1;
      driveForce = (torque * effRatio * 2.05 * 0.88 * throttle * revSign) / this.wheelRadius;
      // Smooth realistic touge speed limiter (~192 km/h = 53.3 m/s forward, ~28 km/h reverse)
      if (this.gear === -1 && vLong < -7.5) driveForce *= 0;
      if (vLong > 47.0) driveForce *= Math.max(0, 1 - (vLong - 47.0) / 7.0);
    }

    // Smooth stability traction control (prevents snap wheelspin unless drifting with Space)
    const maxLongTireForce = normalLoad * 1.02 * totalGrip;
    this.tcsActive = false;
    if (!input.handbrake && Math.abs(driveForce) > maxLongTireForce) {
      driveForce = Math.sign(driveForce) * maxLongTireForce;
      this.tcsActive = true;
    }

    // Braking force & ABS (strong, reassuring mountain brakes)
    let brakeForce = 0;
    this.isBraking = brake > 0.08 && !isReversingInput;
    this.absActive = false;
    if (brake > 0.01 && Math.abs(vLong) > 0.25) {
      const rawBrake = brake * 16500;
      const clampedBrake = Math.min(rawBrake, maxLongTireForce * 1.24);
      if (rawBrake > maxLongTireForce * 1.12) this.absActive = true;
      brakeForce = -Math.sign(vLong) * clampedBrake;
      this.brakeHeat = Math.min(1, this.brakeHeat + dt * brake * (this.absSpeed / 34) * 0.65);
    } else {
      this.brakeHeat = Math.max(0, this.brakeHeat - dt * 0.24);
    }

    if (input.handbrake && Math.abs(vLong) > 0.4) {
      brakeForce += -Math.sign(vLong) * 5800 * totalGrip;
    }

    // Natural engine braking + rolling resistance + subtle slope gravity
    const engineBrake = throttle < 0.05 ? -vLong * 26 : 0;
    const rollingRes = -vLong * 32 - Math.sign(vLong) * (Math.abs(vLong) > 0.1 ? 260 : 0);
    const slopeGravity = -mass * g * Math.sin(this.pitch) * 0.55;

    const totalLongForce = driveForce + brakeForce - aeroDrag + rollingRes + engineBrake + slopeGravity;
    const accelLong = totalLongForce / mass;
    vLong += accelLong * dt;

    if (throttle < 0.02 && brake > 0.05 && Math.abs(vLong) < 0.45 && this.gear !== -1) {
      vLong = 0;
    }
    if (throttle < 0.01 && brake < 0.01 && Math.abs(vLong) < 0.14) {
      vLong = 0;
    }

    // === Planted High-Stability Lateral Grip & Controlled Drift Physics ===
    const driftFactor = input.handbrake ? 0.38 : 1.0;
    const latGripStrength = (11.5 + totalGrip * 7.2) * driftFactor;
    const maxLatAccel = g * 1.48 * totalGrip * (input.handbrake ? 0.78 : 1.0);

    const wheelbase = 2.86;
    const speedSteerScale = THREE.MathUtils.clamp(Math.abs(vLong) / 4.2, 0, 1);
    let desiredYawRate = (vLong / wheelbase) * Math.tan(this.steerAngle) * speedSteerScale * 0.92;
    if (input.handbrake && Math.abs(vLong) > 6) {
      desiredYawRate *= 1.38;
    }
    // Gentle electronic stability yaw limit so car never snaps around unexpectedly
    desiredYawRate = THREE.MathUtils.clamp(desiredYawRate, -1.65, 1.65);

    this.angularVel = THREE.MathUtils.damp(this.angularVel, desiredYawRate, input.handbrake ? 6.0 : 12.0, dt);
    this.heading += this.angularVel * dt;

    const sinH2 = Math.sin(this.heading);
    const cosH2 = Math.cos(this.heading);
    const fX = sinH2, fZ = cosH2;
    const rX = cosH2, rZ = -sinH2;

    const newVx = this._forward.x * vLong + this._right.x * vLat;
    const newVz = this._forward.z * vLong + this._right.z * vLat;

    const projLong = newVx * fX + newVz * fZ;
    let projLat = newVx * rX + newVz * rZ;

    const latAccel = THREE.MathUtils.clamp(-projLat * latGripStrength, -maxLatAccel, maxLatAccel);
    projLat += latAccel * dt;

    this.velocity.x = fX * projLong + rX * projLat;
    this.velocity.z = fZ * projLong + rZ * projLat;

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    this.speed = projLong;
    this.absSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    this.lateralSpeed = projLat;
    this.driftAngleRad = this.absSpeed > 3.0 ? Math.atan2(projLat, Math.max(0.8, Math.abs(projLong))) : 0;
    const slipFromAngle = Math.min(1, Math.max(0, (Math.abs(this.driftAngleRad) - 0.14) / 0.48));
    const slipFromHandbrake = input.handbrake && this.absSpeed > 5 ? 0.85 : 0;
    this.slipIntensity = Math.max(slipFromAngle, slipFromHandbrake);

    const kmh = this.absSpeed * 3.6;
    if (kmh > this.topSpeedKmh) this.topSpeedKmh = kmh;

    this.wheelSpin += (this.speed / this.wheelRadius) * dt;
    this.throttleApplied = throttle;
    this.brakeApplied = brake;

    // === Track Surface Alignment & Realistic Guardrail Crash Absorption ===
    const closest = this.world.findClosestTrackPoint(this.position.x, this.position.z, this.trackS);
    const s = closest.sample;
    const lat = closest.lateralOffset;
    this.closestSample = s;
    this.trackS = s.s;

    const hw = this.world.halfRoadWidth;
    if (Math.abs(lat) <= hw - 0.2) {
      this.surface = 'asphalt';
    } else if (Math.abs(lat) <= hw + 0.95) {
      this.surface = 'curb';
    } else {
      this.surface = 'gravel';
    }

    // Realistic heavy guardrail scrape & absorption (no pinball bounce!)
    const railLimit = hw + 1.48;
    if (Math.abs(lat) > railLimit) {
      const sign = Math.sign(lat);
      const pushDist = Math.abs(lat) - railLimit;
      this.position.x -= s.rx * sign * pushDist;
      this.position.z -= s.rz * sign * pushDist;

      const vn = this.velocity.x * (s.rx * sign) + this.velocity.z * (s.rz * sign);
      if (vn > 0.15) {
        const impact = Math.min(1, vn / 11);
        // Absorb outward velocity cleanly with gentle nudge inward (no violent rebound!)
        this.velocity.x -= s.rx * sign * vn * 1.08;
        this.velocity.z -= s.rz * sign * vn * 1.08;
        // Realistic metal-on-rail friction loss proportional to impact severity
        const friction = Math.max(0.42, 0.86 - impact * 0.34);
        this.velocity.x *= friction;
        this.velocity.z *= friction;
        this.angularVel *= 0.3;

        // Gently guide nose back parallel to track direction so scraping doesn't spin car backward
        const trackYaw = Math.atan2(s.tx, s.tz);
        let diffYaw = trackYaw - this.heading;
        while (diffYaw > Math.PI) diffYaw -= Math.PI * 2;
        while (diffYaw < -Math.PI) diffYaw += Math.PI * 2;
        if (Math.abs(diffYaw) < Math.PI * 0.65) {
          this.heading += diffYaw * (0.14 + impact * 0.2);
        }

        if (impact > this.events.impactIntensity) {
          this.events.impactIntensity = impact;
          this.events.impactPoint.set(
            this.position.x + s.rx * sign * 0.95,
            this.position.y + 0.55,
            this.position.z + s.rz * sign * 0.95,
          );
        }
      }
    }

    // Exact 4-wheel road/curb/bank elevation, pitch, roll & per-wheel suspension lock
    this.alignToRoadSurface(false, dt);

    // === Dynamic Suspension Spring-Damper (Squat, Dive, Body Roll, Curb Rumble) ===
    const targetSuspPitch = THREE.MathUtils.clamp(-accelLong * 0.0042, -0.055, 0.045);
    const targetSuspRoll = THREE.MathUtils.clamp(latAccel * 0.0045, -0.068, 0.068);
    const curbRumble = this.surface === 'curb' ? Math.sin(this.wheelSpin * 2.4) * 0.018 * Math.min(1, this.absSpeed / 12) : 0;

    const kSpring = 68;
    const kDamp = 9.8;
    this.suspPitchVel += ((targetSuspPitch - this.suspPitch) * kSpring - this.suspPitchVel * kDamp) * dt;
    this.suspPitch += this.suspPitchVel * dt;
    this.suspRollVel += ((targetSuspRoll - this.suspRoll) * kSpring - this.suspRollVel * kDamp) * dt;
    this.suspRoll += this.suspRollVel * dt;
    this.suspHeaveVel += ((curbRumble - this.suspHeave) * 140 - this.suspHeaveVel * 14) * dt;
    this.suspHeave += this.suspHeaveVel * dt;

    // === Lap & Sector Tracking (Exact 2.0 km circuit) ===
    const progress = this.trackS / this.world.trackLength;
    if (progress > 0.2 && progress < 0.45 && this.maxSectorReached === 0) this.maxSectorReached = 1;
    if (progress >= 0.45 && progress < 0.72 && this.maxSectorReached === 1) this.maxSectorReached = 2;
    if (progress >= 0.72 && this.maxSectorReached === 2) this.maxSectorReached = 3;

    // Detect crossing start/finish line forward (from ~1900m..2000m -> 0m..100m)
    if (this.lastTrackS > this.world.trackLength * 0.85 && this.trackS < this.world.trackLength * 0.15) {
      if (this.maxSectorReached >= 3 && this.lapTimeMs > 15000) {
        this.lastLapMs = this.lapTimeMs;
        if (this.bestLapMs === null || this.lapTimeMs < this.bestLapMs) {
          this.bestLapMs = this.lapTimeMs;
          this.saveBestLap(this.lapTimeMs);
        }
        this.lap += 1;
        this.lapTimeMs = 0;
        this.maxSectorReached = 0;
        this.events.lapCompleted = true;
      }
    }
    this.lastTrackS = this.trackS;

    // Prevent unused var lint warning
    void gearRatio;
  }
}
