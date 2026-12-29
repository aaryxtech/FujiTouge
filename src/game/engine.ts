import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';

import { createProceduralTextures, ProceduralTextureSet } from './textures';
import { createBMWM4Model, CarModelHandle } from './carModel';
import { buildFujiWorld, WorldHandle } from './worldBuilder';
import { CarPhysics } from './physics';
import { CarAudioEngine } from './audio';
import { ParticleSystem } from './particles';
import { DynamicEnvironment } from './environment';
import { CameraMode, CarInput, GameConfig, GamePhase, HudSnapshot, MinimapPoint } from './types';

function detectSoftwareWebGL(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

export interface EngineCallbacks {
  onHudUpdate: (snapshot: HudSnapshot) => void;
  onPhaseChange: (phase: GamePhase) => void;
  onConfigChange: (config: Partial<GameConfig>) => void;
  onWorldReady: (minimapPoints: MinimapPoint[], trackLengthM: number) => void;
  onLoadProgress?: (percent: number, stage: string) => void;
}

const nextTick = () =>
  new Promise<void>((resolve) => {
    window.setTimeout(resolve, 16);
  });

export class FujiGameEngine {
  private container: HTMLElement;
  private callbacks: EngineCallbacks;
  private isSoftwareGl: boolean;
  private isMobileEnv: boolean;

  private renderer: THREE.WebGLRenderer;
  private scene: THREE.Scene;
  private camera: THREE.PerspectiveCamera;

  private textures!: ProceduralTextureSet;
  private world!: WorldHandle;
  private carModel!: CarModelHandle;
  private physics!: CarPhysics;
  private audio!: CarAudioEngine;
  private particles!: ParticleSystem;
  private env!: DynamicEnvironment;

  // Dynamic CubeCamera + PMREMGenerator for crisp GGX outdoor reflections of Mount Fuji & sky
  private cubeRenderTarget: THREE.WebGLCubeRenderTarget | null = null;
  private cubeCamera: THREE.CubeCamera | null = null;
  private pmremGenerator: THREE.PMREMGenerator | null = null;
  private envRenderTarget: THREE.WebGLRenderTarget | null = null;
  private lastProbeTimeOfDay = -1;
  private lastProbeWeather = '';
  private ready = false;
  private _frustum = new THREE.Frustum();
  private _projScreenMatrix = new THREE.Matrix4();
  private _lakeBox = new THREE.Box3();
  private _shX = Infinity;
  private _shY = Infinity;
  private _shZ = Infinity;
  private _shH = Infinity;
  private _shS = Infinity;
  private _shTod = -1;
  private _shWindTick = -1;
  private _input: CarInput = { throttle: 0, brake: 0, steer: 0, handbrake: false, shiftUp: false, shiftDown: false };
  private _sampleSkidY = (x: number, z: number) => this.world.sampleRoadSurface(x, z, this.physics.trackS).y;

  // Fixed crisp native pixel ratio (never reallocated mid-drive to prevent GPU framebuffer stalls)
  private maxDpr = 1.5;
  private lastHudKey = '';

  private phase: GamePhase = 'title';
  private config: GameConfig = {
    weatherMode: 'clear',
    timeMode: 'day',
    cameraMode: 'orbit',
    headlightsAuto: true,
    headlightsManualOn: true,
    muted: false,
    manualShift: false,
    hudCollapsed: false,
    showHandControls: true,
  };

  // Input state
  private keys = new Set<string>();
  private shiftUpPending = false;
  private shiftDownPending = false;
  private touchInput: Partial<CarInput> = {};

  // Orbit photo camera state (opens on classic front 3/4 BMW M4 showcase angle!)
  private orbitYaw = Math.PI * 0.21;
  private orbitPitch = 0.16;
  private orbitDist = 6.0;
  private isDragging = false;
  private lastPointerX = 0;
  private lastPointerY = 0;

  // Camera smoothing & shake
  private camPos = new THREE.Vector3();
  private camLook = new THREE.Vector3();
  private camShake = 0;
  private hitstopTimer = 0;

  // Reusable math helpers (zero GC inside render loop)
  private _vecA = new THREE.Vector3();
  private _vecB = new THREE.Vector3();
  private _vecC = new THREE.Vector3();
  private _quatBody = new THREE.Quaternion();
  private _eulerBody = new THREE.Euler(0, 0, 0, 'YXZ');

  private rafId = 0;
  private disposed = false;
  private lastTime = 0;
  private elapsed = 0;
  private hudEmitTimer = 0;
  private resizeObserver: ResizeObserver | null = null;

  constructor(container: HTMLElement, callbacks: EngineCallbacks) {
    this.container = container;
    this.callbacks = callbacks;
    this.isSoftwareGl = detectSoftwareWebGL();
    this.isMobileEnv =
      /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) ||
      Math.min(window.innerWidth, window.innerHeight) < 640;

    // 1. Crisp Native WebGL2 Renderer (hardware MSAA + full HiDPI sharpness up to 2x desktop / 1.5x mobile!)
    this.renderer = new THREE.WebGLRenderer({
      antialias: !this.isSoftwareGl,
      powerPreference: 'high-performance',
    });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.13;
    this.maxDpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, this.isMobileEnv ? 1.5 : 2.0);
    this.renderer.setPixelRatio(this.maxDpr);
    this.renderer.shadowMap.enabled = !this.isSoftwareGl;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.shadowMap.autoUpdate = false;

    const width = container.clientWidth || window.innerWidth;
    const height = container.clientHeight || window.innerHeight;
    this.renderer.setSize(width, height);
    container.appendChild(this.renderer.domElement);

    // 2. Scene & Camera
    this.scene = new THREE.Scene();
    this.camera = new THREE.PerspectiveCamera(58, width / height, 0.15, 5400);

    this.callbacks.onLoadProgress?.(6, 'Initializing 3D engine');
    void this.initAsync(width, height);
  }

  private async initAsync(width: number, height: number) {
    await nextTick();
    if (this.disposed) return;

    // Step 1: Environment Reflection Generator (outdoor Mount Fuji PMREM baked right after world assembly)
    this.pmremGenerator = new THREE.PMREMGenerator(this.renderer);
    this.pmremGenerator.compileCubemapShader();
    if (this.isSoftwareGl) {
      this.envRenderTarget = this.pmremGenerator.fromScene(new RoomEnvironment(), 0.04);
      this.scene.environment = this.envRenderTarget.texture;
      this.scene.environmentIntensity = 0.33;
    }
    this.callbacks.onLoadProgress?.(14, 'Generating automotive & world textures');
    await nextTick();
    if (this.disposed) return;

    // Step 2: Fast Adaptive Procedural Textures
    const maxTextureSize = this.renderer.capabilities.maxTextureSize || 4096;
    this.textures = createProceduralTextures(this.renderer.capabilities.getMaxAnisotropy(), {
      isSoftwareGl: this.isSoftwareGl,
      isMobile: this.isMobileEnv,
      maxTextureSize,
    });
    this.callbacks.onLoadProgress?.(34, 'Sculpting Mount Fuji & 2.0 km circuit');
    await nextTick();
    if (this.disposed) return;

    // Step 3: Sky, Lighting & Mount Fuji Terrain + Road
    const maxAniso = this.renderer.capabilities.getMaxAnisotropy();
    this.env = new DynamicEnvironment(this.scene, this.isSoftwareGl);
    this.world = buildFujiWorld(this.textures, this.isSoftwareGl, maxAniso, this.isMobileEnv);
    const lc = this.world.lakeCenter;
    this._lakeBox.min.set(lc.x - 750, lc.y - 6, lc.z - 300);
    this._lakeBox.max.set(lc.x + 750, lc.y + 8, lc.z + 300);
    this.scene.add(this.world.group);
    this.callbacks.onLoadProgress?.(50, 'Assembling BMW M4 Competition');
    await nextTick();
    if (this.disposed) return;

    // Step 4: Car Model, Physics, Audio & Particles
    this.carModel = createBMWM4Model(this.textures);
    this.scene.add(this.carModel.root);
    this.physics = new CarPhysics(this.world);
    this.audio = new CarAudioEngine();
    this.particles = new ParticleSystem(this.textures);
    this.scene.add(this.particles.group);

    // Step 5: Build all scenery (island, village, Torii, forests, rocks, signs, Fuji detail) before 100%
    const tasks = this.world.getProgressiveTasks();
    for (let i = 0; i < tasks.length; i++) {
      const pct = Math.round(54 + ((i + 1) / tasks.length) * 32);
      this.callbacks.onLoadProgress?.(pct, tasks[i].label);
      await nextTick();
      if (this.disposed) return;
      tasks[i].run();
    }

    // Step 6: Post-processing & single clean reflection probe bake (zero runtime stutter!)
    this.callbacks.onLoadProgress?.(90, 'Baking reflections & lighting');
    await nextTick();
    if (this.disposed) return;

    if (!this.isSoftwareGl) {
      const cubeRes = this.isMobileEnv ? 128 : 256;
      this.cubeRenderTarget = new THREE.WebGLCubeRenderTarget(cubeRes, {
        generateMipmaps: true,
        minFilter: THREE.LinearMipmapLinearFilter,
        type: THREE.HalfFloatType,
      });
      this.cubeCamera = new THREE.CubeCamera(1.2, 4600, this.cubeRenderTarget);
      this.scene.add(this.cubeCamera);
    }

    this.syncCarTransform();
    this.env.update(0.016, 0, this.config.timeMode, this.config.weatherMode, this.physics.position, () => {});
    this.world.updateShadowChunks(this.physics.position, true);
    this.positionCameraInstant();

    if (!this.isSoftwareGl) {
      this.renderer.compile(this.scene, this.camera);
      this.updateDynamicReflectionProbe();
    }

    this.callbacks.onLoadProgress?.(96, 'Rendering home screen');
    await nextTick();
    if (this.disposed) return;

    // Render first complete crisp frame directly behind splash so reveal is instant & glitch-free!
    if (!this.isSoftwareGl) this.renderer.shadowMap.needsUpdate = true;
    this.renderer.render(this.scene, this.camera);

    this.callbacks.onWorldReady(this.world.minimapPoints, Math.round(this.world.trackLength));
    this.emitHud();
    this.attachEvents();
    this.ready = true;
    this.lastTime = performance.now();
    this.tick();

    this.callbacks.onLoadProgress?.(100, 'Ready');
  }

  private updateDynamicReflectionProbe() {
    if (!this.cubeCamera || !this.cubeRenderTarget || !this.pmremGenerator || !this.carModel || !this.world) return;
    const reflector = this.world.reflectorObject;
    const prevReflVis = reflector ? reflector.visible : false;
    const smallDetails = this.world.smallDetailObjects;
    this.carModel.root.visible = false;
    if (reflector) reflector.visible = false;
    for (let i = 0; i < smallDetails.length; i++) smallDetails[i].visible = false;
    this.cubeCamera.position.set(this.physics.position.x, this.physics.position.y + 1.15, this.physics.position.z);
    this.cubeCamera.update(this.renderer, this.scene);
    this.carModel.root.visible = true;
    if (reflector) reflector.visible = prevReflVis;
    for (let i = 0; i < smallDetails.length; i++) smallDetails[i].visible = true;

    const prevEnvRt = this.envRenderTarget;
    this.envRenderTarget = this.pmremGenerator.fromCubemap(this.cubeRenderTarget.texture);
    this.scene.environment = this.envRenderTarget.texture;
    this.scene.environmentIntensity = THREE.MathUtils.lerp(0.75, 0.46, this.env.state.nightFactor);
    prevEnvRt?.dispose();
    for (const pm of this.carModel.paintMaterials) {
      pm.envMap = null;
    }
    this.carModel.glassMaterial.envMap = null;
    this.carModel.carbonMaterial.envMap = null;

    this.lastProbeTimeOfDay = this.env.state.timeOfDay;
    this.lastProbeWeather = this.env.state.activeWeather;
  }

  private attachEvents() {
    window.addEventListener('keydown', this.handleKeyDown, { passive: false });
    window.addEventListener('keyup', this.handleKeyUp);
    window.addEventListener('blur', this.handleWindowBlur);
    document.addEventListener('visibilitychange', this.handleVisibilityChange);
    const canvas = this.renderer.domElement;
    window.addEventListener('pointerdown', this.handleGlobalPointerDown, { passive: true });
    canvas.addEventListener('pointerdown', this.handlePointerDown);
    window.addEventListener('pointermove', this.handlePointerMove);
    window.addEventListener('pointerup', this.handlePointerUp);
    canvas.addEventListener('wheel', this.handleWheel, { passive: true });

    this.resizeObserver = new ResizeObserver(() => this.handleResize());
    this.resizeObserver.observe(this.container);
  }

  private handleResize() {
    if (this.disposed) return;
    const width = this.container.clientWidth || window.innerWidth;
    const height = this.container.clientHeight || window.innerHeight;
    if (width <= 0 || height <= 0) return;
    this.maxDpr = this.isSoftwareGl ? 1 : Math.min(window.devicePixelRatio || 1, this.isMobileEnv ? 1.5 : 2.0);
    this.renderer.setPixelRatio(this.maxDpr);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    this.renderer.setSize(width, height);
  }

  private clearAllInputs() {
    this.keys.clear();
    this.touchInput = {};
    this.shiftUpPending = false;
    this.shiftDownPending = false;
    this.isDragging = false;
  }

  private handleWindowBlur = () => {
    this.clearAllInputs();
  };

  private handleVisibilityChange = () => {
    if (document.hidden) {
      this.clearAllInputs();
      this.audio.setPaused(true);
    } else {
      this.lastTime = performance.now();
      if (this.phase === 'playing') {
        this.audio.setPaused(false);
      }
    }
  };

  private handleKeyDown = (e: KeyboardEvent) => {
    const code = e.code;
    if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(code)) {
      e.preventDefault();
    }

    // Unlock audio on first user gesture
    this.audio.unlock();

    if (this.phase === 'title') {
      if (!this.ready) return;
      if (code === 'Enter' || code === 'Space') {
        this.startGame();
      }
      return;
    }

    if (code === 'Escape') {
      if (this.phase === 'playing') this.setPhase('paused');
      else if (this.phase === 'paused') this.setPhase('playing');
      return;
    }

    if (code === 'KeyM' && !e.repeat) {
      const nextMuted = !this.config.muted;
      this.updateConfig({ muted: nextMuted });
      this.callbacks.onConfigChange({ muted: nextMuted });
      return;
    }

    if (code === 'KeyH' && !e.repeat) {
      const next = !this.config.hudCollapsed;
      this.updateConfig({ hudCollapsed: next });
      this.callbacks.onConfigChange({ hudCollapsed: next });
      return;
    }

    if (this.phase !== 'playing') return;

    if (code === 'KeyC' && !e.repeat) {
      const modes: CameraMode[] = ['chase', 'low', 'hood', 'cockpit', 'orbit'];
      const next = modes[(modes.indexOf(this.config.cameraMode) + 1) % modes.length];
      this.updateConfig({ cameraMode: next });
      this.callbacks.onConfigChange({ cameraMode: next });
      return;
    }

    if (code === 'KeyL' && !e.repeat) {
      const curOn = this.areHeadlightsOn();
      this.updateConfig({ headlightsAuto: false, headlightsManualOn: !curOn });
      this.callbacks.onConfigChange({ headlightsAuto: false, headlightsManualOn: !curOn });
      return;
    }

    if (code === 'KeyR' && !e.repeat) {
      this.resetToTrack();
      return;
    }

    if (code === 'KeyG' && !e.repeat) {
      const next = !this.config.manualShift;
      this.updateConfig({ manualShift: next });
      this.callbacks.onConfigChange({ manualShift: next });
      return;
    }

    if ((code === 'KeyE' || code === 'ShiftLeft' || code === 'ShiftRight') && !e.repeat) {
      this.shiftUpPending = true;
    }
    if ((code === 'KeyQ' || code === 'ControlLeft' || code === 'ControlRight') && !e.repeat) {
      this.shiftDownPending = true;
    }

    // Ensure driving controls (especially Space handbrake) never trigger a previously focused HUD button
    const activeEl = document.activeElement as HTMLElement | null;
    if (activeEl && activeEl.tagName === 'BUTTON') {
      activeEl.blur();
    }

    this.keys.add(code);
  };

  private handleKeyUp = (e: KeyboardEvent) => {
    if (e.code === 'Space') {
      e.preventDefault();
    }
    this.keys.delete(e.code);
  };

  private handleGlobalPointerDown = () => {
    this.audio.unlock();
  };

  private handlePointerDown = (e: PointerEvent) => {
    this.audio.unlock();
    if (this.config.cameraMode === 'orbit' || this.phase === 'title') {
      this.isDragging = true;
      this.lastPointerX = e.clientX;
      this.lastPointerY = e.clientY;
    }
  };

  private handlePointerMove = (e: PointerEvent) => {
    if (!this.isDragging) return;
    const dx = e.clientX - this.lastPointerX;
    const dy = e.clientY - this.lastPointerY;
    this.lastPointerX = e.clientX;
    this.lastPointerY = e.clientY;
    this.orbitYaw -= dx * 0.007;
    this.orbitPitch = THREE.MathUtils.clamp(this.orbitPitch + dy * 0.006, 0.04, 1.38);
  };

  private handlePointerUp = () => {
    this.isDragging = false;
  };

  private handleWheel = (e: WheelEvent) => {
    if (this.config.cameraMode === 'orbit') {
      this.orbitDist = THREE.MathUtils.clamp(this.orbitDist + e.deltaY * 0.004, 3.6, 15.0);
    }
  };

  public startGame() {
    if (!this.ready) return;
    this.audio.unlock();
    this.setPhase('playing');
  }

  public setPhase(phase: GamePhase) {
    this.phase = phase;
    this.callbacks.onPhaseChange(phase);
    if (phase !== 'playing') {
      this.clearAllInputs();
      this.audio.setPaused(true);
    } else {
      this.lastTime = performance.now();
      this.audio.setPaused(false);
    }
  }

  public restartRun() {
    this.audio.unlock();
    this.audio.reset();
    this.particles.breakSkidTracks();
    this.physics.reset(true);
    this.syncCarTransform();
    this.positionCameraInstant();
    this.setPhase('playing');
  }

  public resetToTrack() {
    this.particles.breakSkidTracks();
    this.physics.resetToNearestRoad();
  }

  public setTouchInput(partial: Partial<CarInput>) {
    this.audio.unlock();
    this.touchInput = { ...this.touchInput, ...partial };
  }

  public updateConfig(partial: Partial<GameConfig>) {
    this.config = { ...this.config, ...partial };
    this.audio.setMuted(this.config.muted);
  }

  private areHeadlightsOn(): boolean {
    if (!this.config.headlightsAuto) return this.config.headlightsManualOn;
    const w = this.env.state.activeWeather;
    return this.env.state.nightFactor > 0.25 || w === 'rain' || w === 'storm' || w === 'mist' || w === 'snow';
  }

  private readInput(): CarInput {
    const throttleKey = this.keys.has('KeyW') || this.keys.has('ArrowUp') ? 1 : 0;
    const brakeKey = this.keys.has('KeyS') || this.keys.has('ArrowDown') ? 1 : 0;
    const leftKey = this.keys.has('KeyA') || this.keys.has('ArrowLeft') ? 1 : 0;
    const rightKey = this.keys.has('KeyD') || this.keys.has('ArrowRight') ? 1 : 0;
    const handbrake = this.keys.has('Space') || !!this.touchInput.handbrake;

    const shiftUp = this.shiftUpPending;
    const shiftDown = this.shiftDownPending;
    this.shiftUpPending = false;
    this.shiftDownPending = false;

    const inp = this._input;
    inp.throttle = Math.max(throttleKey, this.touchInput.throttle ?? 0);
    inp.brake = Math.max(brakeKey, this.touchInput.brake ?? 0);
    inp.steer = THREE.MathUtils.clamp((rightKey - leftKey) + (this.touchInput.steer ?? 0), -1, 1);
    inp.handbrake = handbrake;
    inp.shiftUp = shiftUp;
    inp.shiftDown = shiftDown;
    return inp;
  }

  private syncCarTransform() {
    const p = this.physics;
    this.carModel.root.position.copy(p.position);
    this._eulerBody.set(p.pitch, p.heading, p.roll, 'YXZ');
    this._quatBody.setFromEuler(this._eulerBody);
    this.carModel.root.quaternion.copy(this._quatBody);

    // Suspension squat / dive / body roll on chassis independently of wheels
    this.carModel.chassis.position.y = p.suspHeave;
    this.carModel.chassis.rotation.set(p.suspPitch, 0, p.suspRoll);

    // Steering wheel rotation (driver cabin visual)
    this.carModel.steeringWheel.rotation.z = p.steerAngle * 3.8;

    // Wheel steering, rolling spin & exact per-wheel ground contact suspension travel
    const { fl, fr, rl, rr } = this.carModel.wheels;
    const wR = this.carModel.wheelRadius;
    fl.steerPivot.position.y = wR + p.wheelGroundOffsets.fl;
    fr.steerPivot.position.y = wR + p.wheelGroundOffsets.fr;
    rl.steerPivot.position.y = wR + p.wheelGroundOffsets.rl;
    rr.steerPivot.position.y = wR + p.wheelGroundOffsets.rr;
    fl.steerPivot.rotation.y = p.steerAngle;
    fr.steerPivot.rotation.y = p.steerAngle;
    fl.spinGroup.rotation.x = p.wheelSpin;
    fr.spinGroup.rotation.x = p.wheelSpin;
    rl.spinGroup.rotation.x = p.wheelSpin;
    rr.spinGroup.rotation.x = p.wheelSpin;

    // Active lights, brake glow, reverse lights & exhaust flame flash
    this.carModel.setHeadlights(this.areHeadlightsOn());
    this.carModel.setBraking(p.isBraking ? Math.min(1, 0.5 + p.brakeApplied * 0.5) : 0);
    this.carModel.setReversing(p.gear === -1);
    this.carModel.setBrakeHeat(p.brakeHeat);
    this.carModel.setExhaustFlame(p.exhaustFlameIntensity);
    this.carModel.setWetness(this.env.state.wetness);
  }

  private positionCameraInstant() {
    const p = this.physics;
    if (this.config.cameraMode === 'orbit') {
      const cx = p.position.x + Math.sin(this.orbitYaw + p.heading) * Math.cos(this.orbitPitch) * this.orbitDist;
      const cy = p.position.y + Math.sin(this.orbitPitch) * this.orbitDist + 0.6;
      const cz = p.position.z + Math.cos(this.orbitYaw + p.heading) * Math.cos(this.orbitPitch) * this.orbitDist;
      this.camPos.set(cx, cy, cz);
      this.camLook.set(p.position.x, p.position.y + 0.8, p.position.z);
    } else {
      const sinH = Math.sin(p.heading);
      const cosH = Math.cos(p.heading);
      this.camPos.set(
        p.position.x - sinH * 6.4,
        p.position.y + 2.35,
        p.position.z - cosH * 6.4,
      );
      this.camLook.set(
        p.position.x + sinH * 8,
        p.position.y + 1.0,
        p.position.z + cosH * 8,
      );
    }
    this.camera.position.copy(this.camPos);
    this.camera.lookAt(this.camLook);
  }

  private updateCamera(dt: number) {
    const p = this.physics;
    const sinH = Math.sin(p.heading);
    const cosH = Math.cos(p.heading);

    if (this.phase === 'title') {
      // Classic front three-quarter automotive showcase orbit highlighting the Isle of Man Green M4!
      if (!this.isDragging) {
        this.orbitYaw = Math.PI * 0.21 + Math.sin(this.elapsed * 0.14) * 0.34;
        this.orbitPitch = 0.16 + Math.sin(this.elapsed * 0.11) * 0.03;
      }
      const dist = 5.75;
      const cx = p.position.x + Math.sin(this.orbitYaw + p.heading) * Math.cos(this.orbitPitch) * dist;
      const cy = p.position.y + Math.sin(this.orbitPitch) * dist + 0.56;
      const cz = p.position.z + Math.cos(this.orbitYaw + p.heading) * Math.cos(this.orbitPitch) * dist;
      this.camPos.set(cx, cy, cz);
      this.camLook.set(p.position.x, p.position.y + 0.72, p.position.z);
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, 44, 5, dt);
      this.camera.updateProjectionMatrix();
      this.camera.position.copy(this.camPos);
      this.camera.lookAt(this.camLook);
      return;
    }

    const mode = this.config.cameraMode;
    let targetFov = 58;

    if (mode === 'orbit') {
      const cx = p.position.x + Math.sin(this.orbitYaw + p.heading) * Math.cos(this.orbitPitch) * this.orbitDist;
      const cy = p.position.y + Math.sin(this.orbitPitch) * this.orbitDist + 0.6;
      const cz = p.position.z + Math.cos(this.orbitYaw + p.heading) * Math.cos(this.orbitPitch) * this.orbitDist;
      this._vecA.set(cx, cy, cz);
      this._vecB.set(p.position.x, p.position.y + 0.8, p.position.z);
      this.camPos.lerp(this._vecA, 1 - Math.exp(-dt * 12));
      this.camLook.lerp(this._vecB, 1 - Math.exp(-dt * 14));
      targetFov = 50;
    } else if (mode === 'hood') {
      // Crisp hood view showcasing the iconic red hood & twin black racing stripes!
      this._vecA.set(p.position.x + sinH * 0.28, p.position.y + 1.18, p.position.z + cosH * 0.28);
      this._vecB.set(p.position.x + sinH * 28, p.position.y + 0.95 - Math.sin(p.pitch) * 18, p.position.z + cosH * 28);
      this.camPos.copy(this._vecA);
      this.camLook.copy(this._vecB);
      targetFov = 66 + (p.absSpeed / 78) * 10;
    } else if (mode === 'cockpit') {
      // Driver seat view over M-sport steering wheel & glowing gauge cluster
      const rx = cosH, rz = -sinH;
      this._vecA.set(
        p.position.x - rx * 0.36 - sinH * 0.14,
        p.position.y + 1.12,
        p.position.z - rz * 0.36 - cosH * 0.14,
      );
      this._vecB.set(
        this._vecA.x + sinH * 24,
        this._vecA.y - 0.14 - Math.sin(p.pitch) * 15,
        this._vecA.z + cosH * 24,
      );
      this.camPos.copy(this._vecA);
      this.camLook.copy(this._vecB);
      targetFov = 68;
    } else if (mode === 'low') {
      // Dramatic low rear-quarter Gran Turismo chase cam
      const driftSwing = THREE.MathUtils.clamp(-p.driftAngleRad * 0.6, -0.35, 0.35);
      const ang = p.heading + driftSwing;
      const sA = Math.sin(ang);
      const cA = Math.cos(ang);
      this._vecA.set(p.position.x - sA * 5.2, p.position.y + 1.48, p.position.z - cA * 5.2);
      this._vecB.set(p.position.x + sinH * 10, p.position.y + 0.95, p.position.z + cosH * 10);
      this.camPos.lerp(this._vecA, 1 - Math.exp(-dt * 9.5));
      this.camLook.lerp(this._vecB, 1 - Math.exp(-dt * 12));
      targetFov = 60 + (p.absSpeed / 78) * 14;
    } else {
      // Dynamic default Chase Cam with drift swing, subtle apex look-ahead & smooth speed FOV
      const driftSwing = THREE.MathUtils.clamp(-p.driftAngleRad * 0.58, -0.38, 0.38);
      const ang = p.heading + driftSwing;
      const sA = Math.sin(ang);
      const cA = Math.cos(ang);
      const lookAng = p.heading + THREE.MathUtils.clamp(p.steerAngle * 0.24 - p.driftAngleRad * 0.18, -0.22, 0.22);
      const sL = Math.sin(lookAng);
      const cL = Math.cos(lookAng);
      const accelPull = p.throttleApplied * 0.32 - (p.isBraking ? 0.26 : 0);
      const dist = 6.20 + (p.absSpeed / 78) * 1.0 + accelPull;
      this._vecA.set(p.position.x - sA * dist, p.position.y + 2.26, p.position.z - cA * dist);
      this._vecB.set(p.position.x + sL * 9.8, p.position.y + 1.02, p.position.z + cL * 9.8);
      this.camPos.lerp(this._vecA, 1 - Math.exp(-dt * 8.4));
      this.camLook.lerp(this._vecB, 1 - Math.exp(-dt * 11.4));
      targetFov = 57 + (p.absSpeed / 78) * 11;
    }

    // Apply decaying camera shake (impacts + gentle rumble + gravel)
    const gravelShake = p.surface === 'gravel' && p.absSpeed > 6 ? 0.03 : 0;
    const speedShake = p.absSpeed > 52 ? ((p.absSpeed - 52) / 30) * 0.012 : 0;
    const totalShake = this.camShake + gravelShake + speedShake;
    if (totalShake > 0.002) {
      this._vecC.set(
        (Math.random() - 0.5) * totalShake,
        (Math.random() - 0.5) * totalShake,
        (Math.random() - 0.5) * totalShake,
      );
      this.camera.position.copy(this.camPos).add(this._vecC);
    } else {
      this.camera.position.copy(this.camPos);
    }
    this.camShake = Math.max(0, this.camShake - dt * 2.4);

    if (Math.abs(this.camera.fov - targetFov) > 0.1) {
      this.camera.fov = THREE.MathUtils.damp(this.camera.fov, targetFov, 7, dt);
      this.camera.updateProjectionMatrix();
    }
    this.camera.lookAt(this.camLook);
  }

  private emitHud() {
    const p = this.physics;
    const b = this.world.minimapBounds;
    const span = b.maxX - b.minX;
    const speedKmh = Math.round(p.absSpeed * 3.6);
    const rpm = Math.round(p.rpm);
    const driftAngleDeg = Math.round(THREE.MathUtils.radToDeg(Math.abs(p.driftAngleRad)));
    const isDrifting = p.rearSlipIntensity > 0.18 && p.absSpeed > 3.8;
    const distanceM = Math.round(p.trackS);
    const topSpeedKmh = Math.round(p.topSpeedKmh);
    const carNormX = (p.position.x - b.minX) / span;
    const carNormY = (p.position.z - b.minZ) / span;
    const headlightsOn = this.areHeadlightsOn();
    const hudKey = `${speedKmh}|${rpm}|${p.gear}|${Math.round(p.throttleApplied * 20)}|${Math.round(p.brakeApplied * 20)}|${Math.round(p.boost * 50)}|${driftAngleDeg}|${isDrifting ? 1 : 0}|${p.isBraking ? 1 : 0}|${p.surface}|${distanceM}|${p.lap}|${Math.round(p.lapTimeMs / 50)}|${p.lastLapMs ?? -1}|${p.bestLapMs ?? -1}|${topSpeedKmh}|${Math.round(carNormX * 500)}|${Math.round(carNormY * 500)}|${Math.round(p.heading * 100)}|${this.env.state.activeWeather}|${Math.round(this.env.state.timeOfDay * 600)}|${headlightsOn ? 1 : 0}|${p.absActive ? 1 : 0}|${p.tcsActive ? 1 : 0}|${this.config.manualShift ? 1 : 0}`;
    if (hudKey === this.lastHudKey) return;
    this.lastHudKey = hudKey;

    this.callbacks.onHudUpdate({
      speedKmh,
      rpm,
      redlineRpm: p.redlineRpm,
      gear: p.gear,
      throttle: p.throttleApplied,
      brake: p.brakeApplied,
      boost: p.boost,
      driftAngleDeg,
      isDrifting,
      isBraking: p.isBraking,
      isManual: this.config.manualShift,
      surface: p.surface,
      distanceM,
      trackLengthM: Math.round(this.world.trackLength),
      lap: p.lap,
      lapTimeMs: p.lapTimeMs,
      lastLapMs: p.lastLapMs,
      bestLapMs: p.bestLapMs,
      topSpeedKmh,
      carNormX,
      carNormY,
      carHeadingRad: p.heading,
      activeWeather: this.env.state.activeWeather,
      timeOfDay: this.env.state.timeOfDay,
      headlightsOn,
      absActive: p.absActive,
      tcsActive: p.tcsActive,
    });
  }

  private afterDraw(cb: () => void) {
    const gl = this.renderer.getContext() as WebGL2RenderingContext;
    const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
    gl.flush();
    const poll = () => {
      if (this.disposed) {
        if (sync) gl.deleteSync(sync);
        return;
      }
      const state = sync && gl.getSyncParameter(sync, gl.SYNC_STATUS);
      if (state === gl.UNSIGNALED) {
        this.rafId = window.setTimeout(poll, 5);
      } else {
        if (sync) gl.deleteSync(sync);
        this.rafId = window.setTimeout(cb, 80);
      }
    };
    this.rafId = window.setTimeout(poll, 5);
  }

  private tick = () => {
    if (this.disposed) return;

    const now = performance.now();
    const rawDt = Math.max(0.001, (now - this.lastTime) / 1000);
    this.lastTime = now;
    const dt = Math.min(rawDt, 0.05);

    if (this.phase !== 'paused') {
      this.elapsed += dt;

      // Dynamic Sky, Day-Night Cycle, Weather & Lightning
      this.env.update(
        dt,
        this.elapsed,
        this.config.timeMode,
        this.config.weatherMode,
        this.physics.position,
        () => this.audio.playThunder(),
      );
      this.world.setRoadWetness(this.env.state.wetness);
      this.world.setNightFactor(this.env.state.nightFactor);
      this.world.updateAtmosphere(this.elapsed, this.env.fog.color, this.env.state.nightFactor);

      // Handle brief hitstop on heavy rail impacts
      if (this.hitstopTimer > 0) {
        this.hitstopTimer -= dt;
      } else if (this.phase === 'playing') {
        const input = this.readInput();
        this.physics.clearEvents();
        this.physics.step(dt, input, this.env.state.activeWeather, this.config.manualShift);

        const ev = this.physics.events;
        if (ev.impactIntensity > 0.1) {
          this.camShake = Math.max(this.camShake, ev.impactIntensity * 0.42);
          this.audio.playImpact(ev.impactIntensity);
          this.particles.spawnSparkBurst(
            ev.impactPoint.x,
            ev.impactPoint.y,
            ev.impactPoint.z,
            Math.round(8 + ev.impactIntensity * 18),
            this.physics.velocity.x,
            this.physics.velocity.z,
          );
          if (ev.impactIntensity > 0.55) {
            this.hitstopTimer = 0.035;
          }
        }
        if (ev.justShiftedUp) this.audio.playShiftBark();
        if (ev.justShiftedDown) this.audio.playShiftDown();
        if (ev.blowOffTriggered) this.audio.playBlowOff();
        if (ev.overrunPop) this.audio.playExhaustPop(0.65);

        this.syncCarTransform();
        this.carModel.root.updateMatrixWorld(true);

        // Emit continuous rear tyre skid marks & restrained drift smoke / wet spray
        const { rl, rr } = this.carModel.wheels;
        rl.worldAnchor.getWorldPosition(this._vecA);
        rr.worldAnchor.getWorldPosition(this._vecB);
        const perpX = Math.cos(this.physics.heading);
        const perpZ = -Math.sin(this.physics.heading);
        const isGravel = this.physics.surface === 'gravel';
        this.particles.recordSkidSegment(0, this._vecA.x, this._vecA.z, perpX, perpZ, this.physics.rearSlipIntensity, isGravel, this._sampleSkidY);
        this.particles.recordSkidSegment(1, this._vecB.x, this._vecB.z, perpX, perpZ, this.physics.rearSlipIntensity, isGravel, this._sampleSkidY);

        const wet = this.env.state.activeWeather === 'rain' || this.env.state.activeWeather === 'storm';
        if (this.physics.rearSlipIntensity > 0.20 || (wet && this.physics.absSpeed > 13)) {
          const spawnChance = Math.min(
            0.85,
            Math.max(0, this.physics.rearSlipIntensity - 0.16) * 1.15 + (wet && this.physics.absSpeed > 13 ? 0.35 : 0),
          );
          if (Math.random() < spawnChance) {
            this.particles.spawnSmoke(this._vecA.x, this._vecA.y, this._vecA.z, -this.physics.velocity.x * 0.14, 0.25, -this.physics.velocity.z * 0.14);
            this.particles.spawnSmoke(this._vecB.x, this._vecB.y, this._vecB.z, -this.physics.velocity.x * 0.14, 0.25, -this.physics.velocity.z * 0.14);
          }
        }
      } else {
        this.syncCarTransform();
      }

      // Sync audio engine
      this.audio.update({
        rpm: this.physics.rpm,
        throttle: this.phase === 'title' ? 0 : this.physics.throttleApplied,
        boost: this.physics.boost,
        speedMps: this.physics.absSpeed,
        slip: this.physics.rearSlipIntensity,
        brake: this.phase === 'playing' ? this.physics.brakeApplied : 0,
        isBraking: this.phase === 'playing' && this.physics.isBraking,
        gear: this.physics.gear,
        surface: this.physics.surface,
        cameraMode: this.config.cameraMode,
        weather: this.env.state.activeWeather,
        isPaused: this.phase !== 'playing',
      });

      this.particles.update(dt, this.elapsed, this.physics.position, this.env.state.activeWeather, this.physics.surface);

      // Update spatial tree shadow frustum gating (only re-evaluates every ~5m moved!)
      this.world.updateShadowChunks(this.physics.position);

      // Re-bake reflection probe only when weather genuinely changes or slow time-of-day shifts (zero driving stutter!)
      if (this.cubeCamera) {
        const weatherChanged = this.lastProbeWeather !== this.env.state.activeWeather;
        const todDiff = Math.abs(this.env.state.timeOfDay - this.lastProbeTimeOfDay);
        if (weatherChanged || (this.config.timeMode === 'cycle' && todDiff > 0.14 && this.physics.absSpeed < 22)) {
          this.updateDynamicReflectionProbe();
        }
      }
    }

    this.updateCamera(dt);

    // Exact tight Box3 frustum culling for Lake Kawaguchiko Reflector (zero wasted reflection pass off-screen/behind hills!)
    if (this.world.reflectorObject) {
      this.camera.updateMatrixWorld();
      this._projScreenMatrix.multiplyMatrices(this.camera.projectionMatrix, this.camera.matrixWorldInverse);
      this._frustum.setFromProjectionMatrix(this._projScreenMatrix);
      this.world.reflectorObject.visible = this._frustum.intersectsBox(this._lakeBox);
    }

    // Emit HUD snapshot ~20Hz to keep React crisp and overhead near zero
    this.hudEmitTimer += dt;
    if (this.hudEmitTimer >= 0.05) {
      this.hudEmitTimer = 0;
      this.emitHud();
    }

    // Update shadow map once per frame ONLY when car, steering, wind slice, or sun actually moved (zero GC!)
    if (!this.isSoftwareGl) {
      const p = this.physics;
      const todKey = Math.round(this.env.state.timeOfDay * 600);
      const windTick = Math.floor(this.elapsed * 2);
      const sunMoved = todKey !== this._shTod;
      const carMoved =
        this.phase === 'playing' &&
        (Math.abs(p.position.x - this._shX) > 0.04 ||
          Math.abs(p.position.y - this._shY) > 0.04 ||
          Math.abs(p.position.z - this._shZ) > 0.04 ||
          Math.abs(p.heading - this._shH) > 0.01 ||
          Math.abs(p.steerAngle - this._shS) > 0.016 ||
          windTick !== this._shWindTick);
      if (this._shTod === -1 || sunMoved || carMoved) {
        this._shX = p.position.x;
        this._shY = p.position.y;
        this._shZ = p.position.z;
        this._shH = p.heading;
        this._shS = p.steerAngle;
        this._shTod = todKey;
        this._shWindTick = windTick;
        this.renderer.shadowMap.needsUpdate = true;
      }
    }

    // Render crisp native frame directly (zero composer/bloom blur!)
    this.renderer.render(this.scene, this.camera);

    if (this.isSoftwareGl) {
      this.afterDraw(this.tick);
    } else {
      this.rafId = requestAnimationFrame(this.tick);
    }
  };

  public dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.rafId);
    window.clearTimeout(this.rafId);
    this.resizeObserver?.disconnect();
    window.removeEventListener('keydown', this.handleKeyDown);
    window.removeEventListener('keyup', this.handleKeyUp);
    window.removeEventListener('blur', this.handleWindowBlur);
    document.removeEventListener('visibilitychange', this.handleVisibilityChange);
    const canvas = this.renderer.domElement;
    window.removeEventListener('pointerdown', this.handleGlobalPointerDown);
    canvas.removeEventListener('pointerdown', this.handlePointerDown);
    window.removeEventListener('pointermove', this.handlePointerMove);
    window.removeEventListener('pointerup', this.handlePointerUp);
    canvas.removeEventListener('wheel', this.handleWheel);

    this.audio?.dispose();
    this.particles?.dispose();
    this.carModel?.dispose();
    this.env?.dispose();
    this.world?.dispose();
    this.textures?.disposeAll();
    this.envRenderTarget?.dispose();
    this.pmremGenerator?.dispose();
    this.cubeRenderTarget?.dispose();
    this.renderer.dispose();
    if (canvas.parentNode === this.container) {
      this.container.removeChild(canvas);
    }
  }
}
