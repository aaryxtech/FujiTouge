import * as THREE from 'three';
import { ActiveWeather, TimeMode, WeatherMode } from './types';

export interface EnvironmentState {
  timeOfDay: number; // 0..1
  nightFactor: number; // 0 = day, 1 = night
  wetness: number; // 0..1
  activeWeather: ActiveWeather;
  lightningFlash: number;
}

export class DynamicEnvironment {
  public skyMesh: THREE.Mesh;
  public skyMat: THREE.ShaderMaterial;
  public sunLight: THREE.DirectionalLight;
  public hemiLight: THREE.HemisphereLight;
  public rimLight: THREE.DirectionalLight;
  public fog: THREE.FogExp2;

  public state: EnvironmentState = {
    timeOfDay: 0.56, // Crisp clear Japanese mountain daylight showcasing true colors!
    nightFactor: 0.0,
    wetness: 0.0,
    activeWeather: 'clear',
    lightningFlash: 0.0,
  };

  private autoWeatherTimer = 0;
  private autoWeatherSequence: ActiveWeather[] = ['clear', 'mist', 'rain', 'storm', 'snow'];
  private autoWeatherIdx = 0;
  private nextLightningTimer = 4;

  private _sunDir = new THREE.Vector3();
  private _zenithDay = new THREE.Color(0x2660bd);
  private _horizonDay = new THREE.Color(0xd6e1ee);
  private _zenithSunset = new THREE.Color(0x1d3b82);
  private _horizonSunset = new THREE.Color(0xf4cda2);
  private _zenithDawn = new THREE.Color(0x2862d4);
  private _horizonDawn = new THREE.Color(0xf7ead6);
  private _zenithNight = new THREE.Color(0x050914);
  private _horizonNight = new THREE.Color(0x121d36);

  private _curZenith = new THREE.Color();
  private _curHorizon = new THREE.Color();
  private _stormTint = new THREE.Color(0x2c3442);
  private _snowTint = new THREE.Color(0xa6b6c9);
  private _fogColor = new THREE.Color();
  private _sunColor = new THREE.Color();
  private _goldenColor = new THREE.Color(0xff9a52);
  private _nightMoonColor = new THREE.Color(0x9cb9f0);
  private _dayFogTint = new THREE.Color(0xa6bad9);
  private _lightDir = new THREE.Vector3();
  private _sunRight = new THREE.Vector3();
  private _sunUp = new THREE.Vector3();
  private _worldUp = new THREE.Vector3(0, 1, 0);
  private _worldAlt = new THREE.Vector3(0, 0, 1);
  private _snappedTarget = new THREE.Vector3();
  private shadowTexelSize = 0.0371;

  constructor(scene: THREE.Scene, isSoftwareGl: boolean) {
    // 1. Custom GLSL Atmospheric Sky Dome with Sun, Moon, Stars & Animated Clouds
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthWrite: false,
      fog: false,
      uniforms: {
        uTime: { value: 0 },
        uSunDir: { value: new THREE.Vector3(0.3, 0.2, -0.9).normalize() },
        uZenithColor: { value: new THREE.Color(0x2a69c4) },
        uHorizonColor: { value: new THREE.Color(0xf28749) },
        uNightFactor: { value: 0.0 },
        uCloudCover: { value: 0.35 },
        uLightning: { value: 0.0 },
      },
      vertexShader: /* glsl */ `
        varying vec3 vWorldDir;
        void main() {
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vWorldDir = normalize(position);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform vec3 uSunDir;
        uniform vec3 uZenithColor;
        uniform vec3 uHorizonColor;
        uniform float uNightFactor;
        uniform float uCloudCover;
        uniform float uLightning;
        varying vec3 vWorldDir;

        float hash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float noise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(hash(i + vec2(0.0, 0.0)), hash(i + vec2(1.0, 0.0)), u.x),
            mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        float fbm(vec2 p) {
          float v = 0.0;
          float a = 0.5;
          for (int i = 0; i < 4; i++) {
            v += a * noise(p);
            p *= 2.05;
            a *= 0.5;
          }
          return v;
        }

        void main() {
          vec3 dir = normalize(vWorldDir);
          float h = clamp(dir.y, 0.0, 1.0);
          float grad = pow(h, 0.44);
          vec3 col = mix(uHorizonColor, uZenithColor, grad);

          // Crisp sunlit horizon glow band (matches alpine Fuji morning/sunset photos)
          float sunDot = max(dot(dir, normalize(uSunDir)), 0.0);
          float horizonBand = exp(-h * 8.5) * (0.35 + 0.55 * pow(sunDot, 2.0)) * (1.0 - uNightFactor * 0.85);
          col += vec3(1.0, 0.89, 0.72) * horizonBand * 0.36;

          // Subtle Rayleigh + Mie solar aureole (controlled HDR luminance prevents blown-out clearcoat spots)
          float mie = pow(sunDot, 12.0) * 0.24 * (1.0 - uNightFactor * 0.88);
          float sunDisc = smoothstep(0.9986, 0.9995, sunDot) * (1.0 - uNightFactor * 0.92);
          col += vec3(1.0, 0.86, 0.66) * (mie + sunDisc * 1.15);

          // Soft lavender/periwinkle mist skirt right near 0° horizon
          float skirt = smoothstep(0.09, -0.02, dir.y);
          vec3 mistCol = mix(vec3(0.76, 0.81, 0.92), vec3(0.05, 0.08, 0.16), uNightFactor);
          col = mix(col, mistCol, skirt * 0.48);

          // Moon opposite sun at night
          vec3 moonDir = -normalize(uSunDir);
          float moonDot = max(dot(dir, moonDir), 0.0);
          float moonDisc = smoothstep(0.9985, 0.9993, moonDot) * uNightFactor;
          float moonGlow = pow(moonDot, 18.0) * 0.22 * uNightFactor;
          col += vec3(0.75, 0.86, 1.0) * (moonGlow + moonDisc * 1.6);

          // Crisp twinkling stars at night
          if (uNightFactor > 0.05 && dir.y > 0.05) {
            vec2 starUv = dir.xz / (dir.y + 0.22) * 52.0;
            vec2 cell = floor(starUv);
            float rnd = hash(cell);
            if (rnd > 0.972) {
              vec2 f = fract(starUv) - 0.5;
              float d = length(f);
              float twinkle = 0.65 + 0.35 * sin(uTime * 2.2 + rnd * 120.0);
              float star = smoothstep(0.18, 0.02, d) * twinkle * smoothstep(0.05, 0.35, dir.y);
              col += vec3(0.86, 0.92, 1.0) * star * uNightFactor * 1.35;
            }
          }

          // Subtle high-altitude cirrus streaks framing Fuji summit cleanly
          if (dir.y > 0.11) {
            vec2 cirrusUv = dir.xz / (dir.y + 0.22) * vec2(0.45, 2.15) + vec2(uTime * 0.004, 0.0);
            float cir = fbm(cirrusUv * 1.9);
            float cirAlpha = smoothstep(0.62, 0.88, cir) * smoothstep(0.11, 0.28, dir.y) * smoothstep(0.82, 0.22, dir.y);
            vec3 cirCol = mix(vec3(0.98, 0.97, 0.95), vec3(0.14, 0.18, 0.28), uNightFactor);
            col = mix(col, cirCol, cirAlpha * (1.0 - uCloudCover * 0.6) * 0.34);
          }

          // Layered volumetric cumulus clouds with sunlit upper ridges & cool shadow bases
          if (dir.y > 0.20) {
            vec2 cloudUv = dir.xz / (dir.y + 0.16) * 1.05 + vec2(uTime * 0.0055, uTime * 0.0022);
            float cover = mix(0.62, 0.27, uCloudCover);
            float cBase = fbm(cloudUv * 1.48);
            // Skip detail & lighting FBM fetches for open blue sky pixels
            if (cBase > cover - 0.16) {
              float cDetail = fbm(cloudUv * 3.25 + vec2(1.7, -0.9));
              float c = cBase * 0.72 + cDetail * 0.28;
              float cloudAlpha = smoothstep(cover, cover + 0.24, c) * smoothstep(0.20, 0.42, dir.y);
              if (cloudAlpha > 0.004) {
                float cSunShift = fbm((cloudUv + normalize(uSunDir).xz * 0.032) * 1.48) * 0.72 + cDetail * 0.28;
                float ridgeLight = clamp((c - cSunShift) * 3.8 + 0.52, 0.0, 1.0);
                vec3 cloudBaseDay = mix(vec3(0.66, 0.73, 0.84), vec3(0.76, 0.71, 0.75), pow(sunDot, 2.0) * 0.5);
                vec3 cloudTopDay = mix(vec3(0.97, 0.98, 1.0), vec3(1.0, 0.86, 0.70), pow(sunDot, 2.4) * 0.65);
                vec3 cloudColDay = mix(cloudBaseDay, cloudTopDay, ridgeLight);
                vec3 cloudColNight = mix(vec3(0.06, 0.09, 0.16), vec3(0.12, 0.17, 0.28), ridgeLight);
                vec3 cloudCol = mix(cloudColDay, cloudColNight, uNightFactor);
                cloudCol = mix(cloudCol, vec3(0.22, 0.26, 0.34), max(0.0, uCloudCover - 0.52) * 1.25);
                col = mix(col, cloudCol, cloudAlpha * 0.78);
              }
            }
          }

          // Storm lightning sky flash
          col += vec3(0.75, 0.85, 1.0) * uLightning * 0.9;

          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });

    const skyGeo = new THREE.SphereGeometry(3600, 40, 24);
    this.skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    scene.add(this.skyMesh);

    // 2. Natural Outdoor AAA Lighting Rig (Key Shadow Caster + Sky/Ground Bounce + Atmospheric Rim)
    const isMobileEnv = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || Math.min(window.innerWidth, window.innerHeight) < 640;
    const shadowRes = isSoftwareGl || isMobileEnv ? 1024 : 2048;
    this.sunLight = new THREE.DirectionalLight(0xfff2dc, 1.64);
    this.sunLight.castShadow = !isSoftwareGl;
    this.sunLight.shadow.mapSize.width = shadowRes;
    this.sunLight.shadow.mapSize.height = shadowRes;
    this.sunLight.shadow.camera.near = 6;
    this.sunLight.shadow.camera.far = 260;
    const d = isMobileEnv ? 42 : 38;
    this.shadowTexelSize = (d * 2) / shadowRes;
    this.sunLight.shadow.camera.left = -d;
    this.sunLight.shadow.camera.right = d;
    this.sunLight.shadow.camera.top = d;
    this.sunLight.shadow.camera.bottom = -d;
    this.sunLight.shadow.bias = -0.00025;
    this.sunLight.shadow.normalBias = 0.022;
    this.sunLight.shadow.radius = 1.6;
    scene.add(this.sunLight);
    scene.add(this.sunLight.target);

    this.hemiLight = new THREE.HemisphereLight(0xa6c4ee, 0x564f43, 1.06);
    scene.add(this.hemiLight);

    this.rimLight = new THREE.DirectionalLight(0x82ace3, 0.26);
    this.rimLight.position.set(110, 75, 150);
    scene.add(this.rimLight);

    // 3. Subtle Aerial Perspective Exponential Fog (crisp natural depth without haze wash)
    this.fog = new THREE.FogExp2(0xcad7ea, 0.00021);
    scene.fog = this.fog;
    scene.background = this.fog.color;
  }

  public update(
    dt: number,
    elapsed: number,
    timeMode: TimeMode,
    weatherMode: WeatherMode,
    carPos: THREE.Vector3,
    onThunder: () => void,
  ) {
    // Update time of day
    if (timeMode === 'cycle') {
      this.state.timeOfDay = (this.state.timeOfDay + dt * 0.0055) % 1.0; // full cycle ~3 minutes
    } else {
      const target =
        timeMode === 'dawn' ? 0.26 :
        timeMode === 'day' ? 0.50 :
        timeMode === 'sunset' ? 0.74 :
        0.02;
      // Shortest circular interpolation
      let diff = target - this.state.timeOfDay;
      if (diff > 0.5) diff -= 1;
      if (diff < -0.5) diff += 1;
      this.state.timeOfDay = (this.state.timeOfDay + diff * (1 - Math.exp(-dt * 2.5)) + 1) % 1;
    }

    // Update weather mode
    if (weatherMode === 'auto') {
      this.autoWeatherTimer += dt;
      if (this.autoWeatherTimer > 28) {
        this.autoWeatherTimer = 0;
        this.autoWeatherIdx = (this.autoWeatherIdx + 1) % this.autoWeatherSequence.length;
      }
      this.state.activeWeather = this.autoWeatherSequence[this.autoWeatherIdx];
    } else {
      this.state.activeWeather = weatherMode;
    }

    const w = this.state.activeWeather;
    const targetWet = w === 'storm' ? 1.0 : w === 'rain' ? 0.85 : w === 'mist' ? 0.28 : w === 'snow' ? 0.35 : 0.0;
    this.state.wetness = THREE.MathUtils.damp(this.state.wetness, targetWet, 0.8, dt);

    // Storm lightning flashes
    if (w === 'storm') {
      this.nextLightningTimer -= dt;
      if (this.nextLightningTimer <= 0) {
        this.state.lightningFlash = 1.0;
        this.nextLightningTimer = 5.5 + Math.random() * 8.5;
        onThunder();
      }
    }
    this.state.lightningFlash = Math.max(0, this.state.lightningFlash - dt * 3.4);

    // Compute Sun orbital direction (rises east, sweeps across south/Fuji, sets west)
    const t = this.state.timeOfDay;
    const sunAngle = (t - 0.25) * Math.PI * 2; // 0 at dawn (0.25), pi/2 at noon (0.5), pi at sunset (0.75)
    const elev = Math.sin(sunAngle);
    this._sunDir.set(Math.cos(sunAngle) * 0.88, elev, -0.58 + Math.cos(sunAngle) * 0.15).normalize();

    // Smooth blend between Night, Dawn, Day, Sunset palettes
    const nightF = THREE.MathUtils.smoothstep(-elev, -0.1, 0.25);
    this.state.nightFactor = nightF;

    if (t >= 0.2 && t < 0.38) {
      const k = THREE.MathUtils.smoothstep(t, 0.22, 0.36);
      this._curZenith.copy(this._zenithDawn).lerp(this._zenithDay, k);
      this._curHorizon.copy(this._horizonDawn).lerp(this._horizonDay, k);
    } else if (t >= 0.38 && t < 0.64) {
      this._curZenith.copy(this._zenithDay);
      this._curHorizon.copy(this._horizonDay);
    } else if (t >= 0.64 && t < 0.82) {
      const k = THREE.MathUtils.smoothstep(t, 0.64, 0.78);
      this._curZenith.copy(this._zenithDay).lerp(this._zenithSunset, k);
      this._curHorizon.copy(this._horizonDay).lerp(this._horizonSunset, k);
    } else {
      const k = t >= 0.82 ? THREE.MathUtils.smoothstep(t, 0.82, 0.94) : 1 - THREE.MathUtils.smoothstep(t, 0.08, 0.22);
      this._curZenith.copy(this._zenithSunset).lerp(this._zenithNight, k);
      this._curHorizon.copy(this._horizonSunset).lerp(this._horizonNight, k);
      if (t < 0.2) {
        const kd = THREE.MathUtils.smoothstep(t, 0.08, 0.20);
        this._curZenith.copy(this._zenithNight).lerp(this._zenithDawn, kd);
        this._curHorizon.copy(this._horizonNight).lerp(this._horizonDawn, kd);
      }
    }

    // Weather atmosphere tint (kept crisp around trees & massive Fuji!)
    let cloudCover = 0.22;
    let fogDensity = 0.00021;
    if (w === 'mist') {
      cloudCover = 0.42;
      fogDensity = 0.00058;
      this._curHorizon.lerp(this._snowTint, 0.22);
    } else if (w === 'rain') {
      cloudCover = 0.72;
      fogDensity = 0.00088;
      this._curZenith.lerp(this._stormTint, 0.55);
      this._curHorizon.lerp(this._stormTint, 0.50);
    } else if (w === 'storm') {
      cloudCover = 0.88;
      fogDensity = 0.00125;
      this._curZenith.lerp(this._stormTint, 0.75);
      this._curHorizon.lerp(this._stormTint, 0.68);
    } else if (w === 'snow') {
      cloudCover = 0.68;
      fogDensity = 0.00105;
      this._curZenith.lerp(this._snowTint, 0.5);
      this._curHorizon.lerp(this._snowTint, 0.58);
    }

    // Apply sky uniforms & keep centered on car
    this.skyMesh.position.copy(carPos);
    this.skyMat.uniforms.uTime.value = elapsed;
    this.skyMat.uniforms.uSunDir.value.copy(this._sunDir);
    this.skyMat.uniforms.uZenithColor.value.copy(this._curZenith);
    this.skyMat.uniforms.uHorizonColor.value.copy(this._curHorizon);
    this.skyMat.uniforms.uNightFactor.value = nightF;
    this.skyMat.uniforms.uCloudCover.value = cloudCover;
    this.skyMat.uniforms.uLightning.value = this.state.lightningFlash;

    // Update Sun / Moon Light with light-space texel snapping so shadows never swim while driving!
    if (elev > -0.05) {
      this._lightDir.copy(this._sunDir);
    } else {
      this._lightDir.copy(this._sunDir).negate();
    }
    const dirY = Math.max(18 / 75, this._lightDir.y);
    this._lightDir.set(this._lightDir.x, dirY, this._lightDir.z).normalize();

    // Orthonormal light basis to snap target coordinates to exact shadow-map texel grid
    const refUp = Math.abs(this._lightDir.y) > 0.98 ? this._worldAlt : this._worldUp;
    this._sunRight.crossVectors(refUp, this._lightDir).normalize();
    this._sunUp.crossVectors(this._lightDir, this._sunRight).normalize();

    const tex = this.shadowTexelSize;
    const rx = Math.round(carPos.dot(this._sunRight) / tex) * tex;
    const ry = Math.round(carPos.dot(this._sunUp) / tex) * tex;
    const rz = carPos.dot(this._lightDir);
    this._snappedTarget
      .set(0, 0, 0)
      .addScaledVector(this._sunRight, rx)
      .addScaledVector(this._sunUp, ry)
      .addScaledVector(this._lightDir, rz);

    this.sunLight.target.position.copy(this._snappedTarget);
    this.sunLight.position.copy(this._snappedTarget).addScaledVector(this._lightDir, 75);
    this.sunLight.target.updateMatrixWorld();

    // Color temperature shifts warm at sunrise/sunset, cool blue moonlight at night
    const goldenFactor = Math.exp(-((elev - 0.14) ** 2) * 18) * (1 - nightF);
    this._sunColor.setHex(0xfff4df).lerp(this._goldenColor, goldenFactor);
    if (nightF > 0.5) {
      this._sunColor.lerp(this._nightMoonColor, (nightF - 0.5) * 2);
    }
    this.sunLight.color.copy(this._sunColor);
    const weatherDim = w === 'storm' ? 0.35 : w === 'rain' ? 0.55 : w === 'snow' ? 0.65 : 1.0;
    const baseIntensity = THREE.MathUtils.lerp(1.64, 0.58, nightF) * weatherDim;
    this.sunLight.intensity = baseIntensity + this.state.lightningFlash * 3.8;

    this.hemiLight.color.copy(this._curZenith).lerp(this._curHorizon, 0.55);
    this.hemiLight.groundColor.setHex(nightF > 0.5 ? 0x10141c : 0x564f43);
    this.hemiLight.intensity = THREE.MathUtils.lerp(1.06, 0.44, nightF) + this.state.lightningFlash * 1.4;

    this.rimLight.color.setHex(nightF > 0.5 ? 0x5278b8 : 0x82ace3);
    this.rimLight.intensity = THREE.MathUtils.lerp(0.26, 0.20, nightF);

    // Clean aerial perspective fog preserving mid-ground mountain depth & Fuji clarity
    this._fogColor.copy(this._curHorizon);
    if (nightF < 0.35 && w === 'clear') {
      this._fogColor.lerp(this._dayFogTint, 0.22);
    }
    this._fogColor.offsetHSL(0, 0, this.state.lightningFlash * 0.25);
    this.fog.color.copy(this._fogColor);
    this.fog.density = fogDensity;
  }

  public dispose() {
    this.skyMesh.geometry.dispose();
    this.skyMat.dispose();
  }
}
