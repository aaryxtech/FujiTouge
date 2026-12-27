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

  // Steering & wheel animation
  public steerInput = 0; // smoothed -1..+1 driver steering wheel command
  public steerAngle = 0;
  public wheelSpin = 0;
  public brakeHeat = 0;
  public slipIntensity = 0;
  public rearSlipIntensity = 0;
  public driftState = 0; // 0 = full grip, 1 = active rear drift
  public absActive = false;
  public tcsActive = false;
  public isBraking = false;
  public throttleApplied = 0;
  public brakeApplied = 0;
  private stopBrakeReleased = true;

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
  // Exact local wheel coordinates matching carModel.ts (FL=+X,+Z, FR=-X,+Z, RL=+X,-Z, RR=-X,-Z)
  private readonly _wheelLocal = [
    { lx: 0.746, lz: 1.43 },
    { lx: -0.746, lz: 1.43 },
    { lx: 0.776, lz: -1.43 },
    { lx: -0.776, lz: -1.43 },
  ];
  private _yW = [0, 0, 0, 0];
  private _rawOffsets = [0, 0, 0, 0];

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
    this.steerInput = 0;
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
    this.rearSlipIntensity = 0;
    this.driftState = 0;
    this.throttleApplied = 0;
    this.brakeApplied = 0;
    this.isBraking = false;
    this.absActive = false;
    this.tcsActive = false;
    this.stopBrakeReleased = true;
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
    this.absSpeed = 0;
    this.lateralSpeed = 0;
    this.driftAngleRad = 0;
    this.steerInput = 0;
    this.steerAngle = 0;
    this.driftState = 0;
    this.slipIntensity = 0;
    this.rearSlipIntensity = 0;
    this.throttleApplied = 0;
    this.brakeApplied = 0;
    this.isBraking = false;
    this.stopBrakeReleased = true;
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
    const wheelLocal = this._wheelLocal;
    const yW = this._yW;
    let onAnyCurb = false;
    for (let i = 0; i < 4; i++) {
      const wl = wheelLocal[i];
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

    const wheelBase = 2.86;
    const avgTrackW = 1.522;
    const targetPitch = Math.atan2(rearY - frontY, wheelBase);
    const targetRoll = Math.atan2(leftY - rightY, avgTrackW);

    if (instant) {
      this.pitch = targetPitch;
      this.roll = targetRoll;
      this.position.y = meanY;
    } else {
      this.pitch = THREE.MathUtils.damp(this.pitch, targetPitch, 22, dt);
      this.roll = THREE.MathUtils.damp(this.roll, targetRoll, 22, dt);
      const dampedY = THREE.MathUtils.damp(this.position.y, meanY, 36, dt);
      this.position.y = Math.max(dampedY, meanY - 0.004);
    }

    const cosP = Math.cos(this.pitch);
    const sinP = Math.sin(this.pitch);
    const cosR = Math.cos(this.roll);
    const sinR = Math.sin(this.roll);
    const upYScale = Math.max(0.85, cosP * cosR);

    let maxExcess = 0;
    const rawOffsets = this._rawOffsets;
    for (let i = 0; i < 4; i++) {
      const wl = wheelLocal[i];
      const y1 = wl.lx * sinR;
      const y2 = y1 * cosP - wl.lz * sinP;
      const planeY = this.position.y + y2;
      const off = (yW[i] - planeY) / upYScale;
      rawOffsets[i] = off;
      if (off > maxExcess) maxExcess = off;
    }

    const maxTravelUp = 0.048;
    if (maxExcess > maxTravelUp) {
      const lift = (maxExcess - maxTravelUp) * upYScale;
      this.position.y += lift;
      for (let i = 0; i < 4; i++) {
        rawOffsets[i] -= lift / upYScale;
      }
    }

    this.wheelGroundOffsets.fl = THREE.MathUtils.clamp(rawOffsets[0], -0.048, 0.048);
    this.wheelGroundOffsets.fr = THREE.MathUtils.clamp(rawOffsets[1], -0.048, 0.048);
    this.wheelGroundOffsets.rl = THREE.MathUtils.clamp(rawOffsets[2], -0.048, 0.048);
    this.wheelGroundOffsets.rr = THREE.MathUtils.clamp(rawOffsets[3], -0.048, 0.048);

    if (onAnyCurb && this.surface === 'asphalt') {
      this.surface = 'curb';
    }
  }

  private getEngineTorqueNm(rpm: number): number {
    // BMW S58 3.0L Twin-Turbo I6 progressive torque curve (650 Nm peak plateau)
    const r = THREE.MathUtils.clamp(rpm, this.idleRpm, this.redlineRpm + 250);
    if (r < 2600) {
      return 320 + ((r - this.idleRpm) / (2600 - this.idleRpm)) * 330;
    }
    if (r <= 5600) {
      return 650;
    }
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
        return 0.78;
      case 'storm':
        return 0.69;
      case 'snow':
        return 0.62;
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
    const safeDt = Math.min(Math.max(dt, 0.0005), 0.05);
    const SUBSTEPS = 4;
    const h = safeDt / SUBSTEPS;
    for (let i = 0; i < SUBSTEPS; i++) {
      this.substep(h, input, weather, manualShift);
    }
  }

  private substep(dt: number, input: CarInput, weather: ActiveWeather, manualShift: boolean) {
    const mass = 1725; // kg (BMW M4 Competition G82)
    const g = 9.81;

    // 1. Progressive Speed-Sensitive Steering (smooth, symmetrical, high-speed stable)
    const rawSteerCmd = THREE.MathUtils.clamp(input.steer, -1, 1);
    const steerRate = rawSteerCmd !== 0 ? 3.8 : 6.2;
    if (Math.abs(rawSteerCmd - this.steerInput) <= steerRate * dt) {
      this.steerInput = rawSteerCmd;
    } else {
      this.steerInput += Math.sign(rawSteerCmd - this.steerInput) * steerRate * dt;
    }

    const speedKmh = this.absSpeed * 3.6;
    // Progressive speed-sensitive steering: 22 deg low-speed maneuvering -> ~8.2 deg crisp high-speed authority
    const speedT = THREE.MathUtils.clamp((speedKmh - 16) / 195, 0, 1);
    const maxSteer = THREE.MathUtils.lerp(0.385, 0.142, Math.pow(speedT, 0.90));
    // Smooth steering curve: fine center precision, responsive turn-in on sustained hold
    const curvedSteer = Math.sign(this.steerInput) * Math.pow(Math.abs(this.steerInput), 1.18);
    const targetSteerAngle = -curvedSteer * maxSteer;
    this.steerAngle = THREE.MathUtils.damp(
      this.steerAngle,
      targetSteerAngle,
      rawSteerCmd !== 0 ? 12.0 : 14.5,
      dt,
    );

    // Local basis vectors on horizontal plane (+Z forward when heading = 0)
    const sinH = Math.sin(this.heading);
    const cosH = Math.cos(this.heading);
    this._forward.set(sinH, 0, cosH);
    this._right.set(cosH, 0, -sinH);

    let vLong = this.velocity.x * this._forward.x + this.velocity.z * this._forward.z;
    const vLat = this.velocity.x * this._right.x + this.velocity.z * this._right.z;

    // 2. Conflict-Free Throttle, Braking & Safe Reverse State Machine
    const rawThrottleIn = THREE.MathUtils.clamp(input.throttle, 0, 1);
    const rawBrakeIn = THREE.MathUtils.clamp(input.brake, 0, 1);

    // Track whether the player has released brake after coming to a stop before allowing auto-reverse
    if (rawBrakeIn < 0.05 && Math.abs(vLong) < 0.45) {
      this.stopBrakeReleased = true;
    } else if (vLong > 1.2) {
      this.stopBrakeReleased = false;
    }

    let wantsReverse = false;
    let targetThrottle = rawThrottleIn;
    let targetBrake = rawBrakeIn;

    if (this.gear === -1) {
      // Currently in Reverse gear: Brake/S reverses, Gas/W brakes forward or exits reverse
      if (rawThrottleIn > 0.08) {
        if (vLong < -0.5) {
          targetThrottle = 0;
          targetBrake = rawThrottleIn;
        } else {
          wantsReverse = false;
          targetThrottle = rawThrottleIn;
          targetBrake = 0;
        }
      } else {
        wantsReverse = true;
        targetThrottle = rawBrakeIn;
        targetBrake = 0;
      }
    } else {
      // Forward gears: never accidentally reverse while braking to a stop!
      if (rawBrakeIn > 0.08) {
        // Simultaneous throttle + brake prioritizes clean braking
        targetThrottle = 0;
        targetBrake = rawBrakeIn;
        if (!manualShift && rawThrottleIn < 0.08 && vLong <= 0.15 && this.stopBrakeReleased) {
          wantsReverse = true;
          targetThrottle = rawBrakeIn;
          targetBrake = 0;
        }
      }
    }

    const throttle = THREE.MathUtils.damp(
      this.throttleApplied,
      targetThrottle,
      targetThrottle > this.throttleApplied ? 5.2 : 9.5,
      dt,
    );
    const brake = THREE.MathUtils.damp(
      this.brakeApplied,
      targetBrake,
      targetBrake > this.brakeApplied ? 9.0 : 12.0,
      dt,
    );

    // Start lap timer on first intentional forward launch
    if (!this.timerStarted && (throttle > 0.15 || this.absSpeed > 1.5)) {
      this.timerStarted = true;
    }
    if (this.timerStarted) {
      this.lapTimeMs += dt * 1000;
    }

    // 3. Gearbox & Shift Handling
    this.shiftCooldown = Math.max(0, this.shiftCooldown - dt);

    if (input.shiftUp && this.shiftCooldown <= 0 && this.gear < 8) {
      this.gear = this.gear === -1 ? 1 : this.gear + 1;
      this.shiftCooldown = 0.24;
      this.events.justShiftedUp = true;
      if (this.rpm > 4500) this.exhaustFlameIntensity = 0.85;
    }
    if (input.shiftDown && this.shiftCooldown <= 0 && this.gear > -1) {
      if (this.gear === 1 && vLong < 1.5) {
        this.gear = -1;
      } else if (this.gear > 1) {
        this.gear -= 1;
      }
      this.shiftCooldown = 0.24;
      this.events.justShiftedDown = true;
      if (this.rpm > 3500) this.exhaustFlameIntensity = 0.9;
    }

    if (!manualShift && this.shiftCooldown <= 0) {
      if (wantsReverse && vLong < 0.35 && this.gear !== -1) {
        this.gear = -1;
        this.shiftCooldown = 0.22;
      } else if (this.gear === -1 && rawThrottleIn > 0.1 && vLong > -0.6) {
        this.gear = 1;
        this.shiftCooldown = 0.22;
        this.stopBrakeReleased = false;
      } else if (this.gear >= 1) {
        if (this.rpm > 6550 && this.gear < 8 && throttle > 0.25 && vLong > 6) {
          this.gear += 1;
          this.shiftCooldown = 0.28;
          this.events.justShiftedUp = true;
          this.exhaustFlameIntensity = throttle > 0.7 ? 0.85 : 0.4;
        } else if (this.rpm < 2250 && this.gear > 1) {
          this.gear -= 1;
          this.shiftCooldown = 0.30;
          this.events.justShiftedDown = true;
        }
      }
    }

    // 4. Engine RPM, Turbo Spool & Exhaust Overrun
    const currentRatio = this.gearRatios[this.gear + 1] ?? 0;
    const wheelOmega = Math.abs(vLong) / this.wheelRadius;
    const coupledRpm = (wheelOmega * Math.abs(currentRatio) * this.finalDrive * 60) / (Math.PI * 2);
    const launchSlipRpm = (this.gear === 1 || this.gear === -1) && Math.abs(vLong) < 10 ? 1050 + throttle * 2350 : 0;
    const targetRpm = Math.max(this.idleRpm, Math.max(coupledRpm, launchSlipRpm));
    this.rpm = THREE.MathUtils.damp(this.rpm, Math.min(this.redlineRpm + 100, targetRpm), 10, dt);

    const targetBoost = throttle > 0.22 ? throttle * THREE.MathUtils.clamp((this.rpm - 1800) / 3600, 0, 1) : 0;
    if (this.prevThrottle > 0.55 && throttle < 0.18 && this.boost > 0.45) {
      this.events.blowOffTriggered = true;
      if (this.rpm > 4200) {
        this.exhaustPopTimer = 0.26;
        this.exhaustFlameIntensity = 0.9;
        this.events.overrunPop = true;
      }
    }
    this.boost = THREE.MathUtils.damp(this.boost, targetBoost, targetBoost > this.boost ? 3.0 : 6.2, dt);
    this.prevThrottle = throttle;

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

    // 5. Longitudinal Forces (Progressive Acceleration Curve, Aero Drag, Rolling Resistance, Hydraulic Braking)
    const weatherGrip = this.getWeatherGripMultiplier(weather);
    const surfaceGrip = this.surface === 'asphalt' ? 1.0 : this.surface === 'curb' ? 0.94 : 0.72;
    const totalGrip = weatherGrip * surfaceGrip;

    const aeroDrag = 0.5 * 1.225 * 0.34 * 2.22 * vLong * Math.abs(vLong);
    const downforce = 0.5 * 1.225 * 0.45 * 2.22 * vLong * vLong;
    const normalLoad = mass * g + downforce;

    // Speed-progressive wheel drive force (smooth low-end pull, natural high-speed taper near ~235 km/h)
    let driveForce = 0;
    const absRatio = Math.abs(currentRatio);
    if (absRatio > 0 && this.rpm < this.redlineRpm + 80) {
      const torque = this.getEngineTorqueNm(this.rpm) * (0.72 + this.boost * 0.28);
      const revSign = this.gear === -1 ? -1 : 1;
      const effRatio = THREE.MathUtils.clamp(absRatio, 0.72, 3.85);
      // Smooth high-speed power taper so acceleration eases gradually near top speed
      const highSpeedTaper = this.gear === -1
        ? THREE.MathUtils.clamp(1 - Math.max(0, -vLong - 7.0) / 3.0, 0, 1)
        : THREE.MathUtils.clamp(1 - Math.max(0, vLong - 52.0) / 18.0, 0, 1);
      driveForce = (torque * effRatio * this.finalDrive * 0.88 * throttle * revSign * highSpeedTaper) / this.wheelRadius;
    }

    const maxLongTireForce = normalLoad * 1.02 * totalGrip;
    this.tcsActive = false;
    if (!input.handbrake && Math.abs(driveForce) > maxLongTireForce) {
      driveForce = Math.sign(driveForce) * maxLongTireForce;
      this.tcsActive = true;
    }

    // Progressive, reassuring hydraulic brakes + ABS
    let brakeForce = 0;
    this.isBraking = brake > 0.06;
    this.absActive = false;
    if (brake > 0.01 && Math.abs(vLong) > 0.08) {
      const rawBrake = brake * 17800;
      const clampedBrake = Math.min(rawBrake, maxLongTireForce * 1.22);
      if (rawBrake > maxLongTireForce * 1.10) this.absActive = true;
      brakeForce = -Math.sign(vLong) * clampedBrake;
      this.brakeHeat = Math.min(1, this.brakeHeat + dt * brake * (this.absSpeed / 34) * 0.65);
    } else {
      this.brakeHeat = Math.max(0, this.brakeHeat - dt * 0.24);
    }

    // Handbrake slows rear axle cleanly without stalling off-throttle corner drifts
    const effectiveSteerMag = Math.max(Math.abs(this.steerInput), Math.abs(rawSteerCmd));
    const activeDriftingCmd =
      input.handbrake &&
      this.absSpeed > 3.8 &&
      (effectiveSteerMag > 0.08 || this.driftState > 0.15 || Math.abs(vLat) > 0.9);
    const hbForce = input.handbrake && Math.abs(vLong) > 0.4 ? (activeDriftingCmd ? 2000 : 4400) * totalGrip : 0;
    if (hbForce > 0) {
      brakeForce += -Math.sign(vLong) * hbForce;
    }

    // Natural rolling resistance & engine braking when off throttle
    const engineBrake = throttle < 0.04 ? -vLong * 38 : 0;
    const rollingRes = -vLong * 24 - Math.sign(vLong) * (Math.abs(vLong) > 0.06 ? 240 : 0);
    const slopeGravity = -mass * g * Math.sin(this.pitch) * 0.55;

    const totalLongForce = driveForce + brakeForce - aeroDrag + rollingRes + engineBrake + slopeGravity;
    const accelLong = totalLongForce / mass;
    vLong += accelLong * dt;

    // Clean zero-crossing stop under braking or coasting (zero jitter or accidental rollback)
    if (brake > 0.05 && Math.abs(vLong) < 0.25 && this.gear !== -1) {
      vLong = 0;
    }
    if (throttle < 0.01 && brake < 0.02 && Math.abs(vLong) < 0.12) {
      vLong = 0;
    }

    // 6. Controlled Drift State, Brake-Induced Slide & Cornering Grip Physics
    const canHandbrakeDrift = activeDriftingCmd;

    // Progressive brake-induced rear sliding: requires strong braking + meaningful steering + speed (never triggers on straight braking!)
    const brakeIntensity = THREE.MathUtils.clamp((brake - 0.56) / 0.44, 0, 1);
    const brakeSlideSpeed = THREE.MathUtils.clamp((this.absSpeed - 10.5) / 14.0, 0, 1);
    const brakeSlideSteer = THREE.MathUtils.clamp((effectiveSteerMag - 0.42) / 0.48, 0, 1);
    const lowGripSlideBias = THREE.MathUtils.clamp(1.22 - totalGrip * 0.30, 0.85, 1.25);
    const brakeSlideTarget = !input.handbrake
      ? brakeIntensity * brakeSlideSpeed * brakeSlideSteer * 0.78 * lowGripSlideBias
      : 0;

    const powerOversteer =
      !input.handbrake &&
      throttle > 0.55 &&
      effectiveSteerMag > 0.35 &&
      this.absSpeed > 7.5 &&
      this.driftState > 0.20;

    const targetDrift = canHandbrakeDrift
      ? 1.0
      : Math.max(brakeSlideTarget, powerOversteer ? 0.78 : 0.0);
    // Crisp initiation on drift/trail-brake, smooth progressive grip recovery on release
    const driftRate = targetDrift > this.driftState ? (canHandbrakeDrift ? 10.5 : 6.8) : 4.2;
    this.driftState = THREE.MathUtils.damp(this.driftState, targetDrift, driftRate, dt);

    // Aerodynamic downforce increases normal load & high-speed cornering grip naturally
    const loadFactor = normalLoad / (mass * g);
    const driftGripMult = THREE.MathUtils.lerp(1.0, 0.20, this.driftState);
    const latGripStrength = (22.0 + totalGrip * 9.0) * driftGripMult;
    const maxLatAccel = g * 1.56 * loadFactor * totalGrip * THREE.MathUtils.lerp(1.0, 0.50, this.driftState);

    // Responsive bicycle-model yaw rate + intentional/trail-brake rear breakaway impulse
    const wheelbase = 2.86;
    const speedSteerScale = THREE.MathUtils.clamp(Math.abs(vLong) / 3.0, 0, 1);
    let desiredYawRate = (vLong / wheelbase) * Math.tan(this.steerAngle) * speedSteerScale;
    const maxPhysicalYaw = maxLatAccel / Math.max(4.5, Math.abs(vLong));
    const gripTurnLimit = maxPhysicalYaw * 1.16;
    const driftYawCeiling = Math.max(maxPhysicalYaw * 2.35, 1.32);
    const gripYawLimit = THREE.MathUtils.lerp(gripTurnLimit, driftYawCeiling, this.driftState);

    if (this.driftState > 0.02 && vLong > 2.5) {
      const driftSteer = Math.abs(rawSteerCmd) > 0.08 ? rawSteerCmd : this.steerInput;
      const speedNorm = THREE.MathUtils.clamp((this.absSpeed - 3.8) / 14.0, 0.32, 1.0);
      const entryKick = input.handbrake ? 0.72 : brakeSlideTarget > 0.15 ? 0.52 : 0.34;
      desiredYawRate += -THREE.MathUtils.clamp(driftSteer, -1, 1) * this.driftState * entryKick * speedNorm;
    }

    desiredYawRate = THREE.MathUtils.clamp(desiredYawRate, -gripYawLimit, gripYawLimit);
    desiredYawRate = THREE.MathUtils.clamp(desiredYawRate, -1.38, 1.38);

    // Natural drift yaw-stability damping: keeps slide angle controlled around 14-29 deg without spinning 360
    const currentSlipAngle = this.absSpeed > 3.5 ? Math.atan2(vLat, Math.max(1.0, Math.abs(vLong))) : 0;
    const absSlip = Math.abs(currentSlipAngle);
    if (this.driftState > 0.05 && absSlip > 0.28) {
      const excess = absSlip - 0.28;
      const counterAssist = Math.sign(currentSlipAngle) * (excess * 3.8 + excess * excess * 5.2);
      desiredYawRate += counterAssist;
    }

    const yawDampRate = this.driftState > 0.1 ? 11.5 : 14.5;
    this.angularVel = THREE.MathUtils.damp(this.angularVel, desiredYawRate, yawDampRate, dt);
    this.heading += this.angularVel * dt;

    const sinH2 = Math.sin(this.heading);
    const cosH2 = Math.cos(this.heading);
    const fX = sinH2, fZ = cosH2;
    const rX = cosH2, rZ = -sinH2;

    const targetPlanarSpeed = Math.hypot(vLong, vLat);
    const newVx = this._forward.x * vLong + this._right.x * vLat;
    const newVz = this._forward.z * vLong + this._right.z * vLat;

    let projLong = newVx * fX + newVz * fZ;
    let projLat = newVx * rX + newVz * rZ;

    // Lateral tire force aligns velocity smoothly toward steered path
    const latAccel = THREE.MathUtils.clamp(-projLat * latGripStrength, -maxLatAccel, maxLatAccel);
    projLat += latAccel * dt;

    // Preserve rolling cornering momentum during high-speed grip turns (only realistic induced scrub applies!)
    const postLatSpeed = Math.hypot(projLong, projLat);
    if (postLatSpeed > 1.2 && targetPlanarSpeed > 1.2 && projLong > 2.5) {
      const inducedScrub =
        Math.abs(latAccel) * (Math.abs(Math.sin(this.steerAngle)) * 0.28 + this.driftState * 0.52) * dt;
      const desiredSpeed = Math.max(0, targetPlanarSpeed - inducedScrub);
      const conserveBlend = 1 - THREE.MathUtils.clamp(this.driftState * 1.35, 0, 1);
      const finalSpeed = THREE.MathUtils.lerp(postLatSpeed, desiredSpeed, conserveBlend);
      const scale = finalSpeed / postLatSpeed;
      projLong *= scale;
      projLat *= scale;
    }

    // Extra clean lateral scrub decay when not drifting so car drives straight & planted
    if (this.driftState < 0.08 && Math.abs(rawSteerCmd) < 0.05) {
      projLat *= Math.exp(-dt * 8.5);
    }

    this.velocity.x = fX * projLong + rX * projLat;
    this.velocity.z = fZ * projLong + rZ * projLat;

    this.position.x += this.velocity.x * dt;
    this.position.z += this.velocity.z * dt;

    this.speed = projLong;
    this.absSpeed = Math.hypot(this.velocity.x, this.velocity.z);
    this.lateralSpeed = projLat;
    this.driftAngleRad = this.absSpeed > 3.5 ? Math.atan2(projLat, Math.max(1.0, Math.abs(projLong))) : 0;

    // True rear-axle tyre slip from kinematic wheel velocity at rear contact patch (never fake button-only marks!)
    const vRearLat = projLat - this.angularVel * 1.43;
    const rearSlipAngle = this.absSpeed > 3.2 ? Math.atan2(Math.abs(vRearLat), Math.max(1.5, Math.abs(projLong))) : 0;
    const lateralSlipNorm = THREE.MathUtils.clamp((rearSlipAngle - 0.125) / 0.34, 0, 1);
    // Genuine longitudinal rear-tire saturation under heavy non-ABS handbrake lock on lower-grip surfaces / high speed
    const rearTireCap = maxLongTireForce * 0.52;
    const longSlipNorm =
      hbForce > 0 && this.absSpeed > 4.8
        ? THREE.MathUtils.clamp((hbForce / Math.max(400, rearTireCap * 0.62) - 0.85) * 0.85, 0, 0.72)
        : 0;
    const gravelSlip =
      this.surface === 'gravel' && this.absSpeed > 8
        ? THREE.MathUtils.clamp(lateralSlipNorm * 0.7 + (throttle > 0.6 ? 0.25 : 0), 0, 0.85)
        : 0;
    this.rearSlipIntensity = Math.max(lateralSlipNorm, longSlipNorm, gravelSlip);
    this.slipIntensity = this.rearSlipIntensity;

    const corneringLatG = THREE.MathUtils.lerp(latAccel, this.angularVel * projLong, 0.55);

    const kmh = this.absSpeed * 3.6;
    if (kmh > this.topSpeedKmh) this.topSpeedKmh = kmh;

    // Accurate rolling wheel spin strictly proportional to forward/reverse speed (0 when stationary)
    this.wheelSpin += (this.speed / this.wheelRadius) * dt;
    this.throttleApplied = throttle;
    this.brakeApplied = brake;

    // 7. Track Surface Alignment & Guardrail Collision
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

    const railLimit = hw + 1.48;
    if (Math.abs(lat) > railLimit) {
      const sign = Math.sign(lat);
      const pushDist = Math.abs(lat) - railLimit;
      this.position.x -= s.rx * sign * pushDist;
      this.position.z -= s.rz * sign * pushDist;

      const vn = this.velocity.x * (s.rx * sign) + this.velocity.z * (s.rz * sign);
      if (vn > 0.15) {
        const impact = Math.min(1, vn / 11);
        this.velocity.x -= s.rx * sign * vn * 1.08;
        this.velocity.z -= s.rz * sign * vn * 1.08;
        const friction = Math.max(0.42, 0.86 - impact * 0.34);
        this.velocity.x *= friction;
        this.velocity.z *= friction;
        this.angularVel *= 0.3;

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

    // 8. 4-Wheel Ground Contact + Dynamic Body Suspension Spring-Damper (zero tyre-fender clipping)
    this.alignToRoadSurface(false, dt);

    const targetSuspPitch = THREE.MathUtils.clamp(-accelLong * 0.0034, -0.036, 0.032);
    const targetSuspRoll = THREE.MathUtils.clamp(corneringLatG * 0.0034, -0.044, 0.044);
    const curbRumble = this.surface === 'curb' ? Math.sin(this.wheelSpin * 2.4) * 0.014 * Math.min(1, this.absSpeed / 12) : 0;

    const kSpring = 74;
    const kDamp = 10.6;
    this.suspPitchVel += ((targetSuspPitch - this.suspPitch) * kSpring - this.suspPitchVel * kDamp) * dt;
    this.suspPitch += this.suspPitchVel * dt;
    this.suspRollVel += ((targetSuspRoll - this.suspRoll) * kSpring - this.suspRollVel * kDamp) * dt;
    this.suspRoll += this.suspRollVel * dt;
    this.suspHeaveVel += ((curbRumble - this.suspHeave) * 145 - this.suspHeaveVel * 15) * dt;
    this.suspHeave += this.suspHeaveVel * dt;

    // 9. Lap & Sector Tracking
    const progress = this.trackS / this.world.trackLength;
    if (progress > 0.2 && progress < 0.45 && this.maxSectorReached === 0) this.maxSectorReached = 1;
    if (progress >= 0.45 && progress < 0.72 && this.maxSectorReached === 1) this.maxSectorReached = 2;
    if (progress >= 0.72 && this.maxSectorReached === 2) this.maxSectorReached = 3;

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
  }
}
