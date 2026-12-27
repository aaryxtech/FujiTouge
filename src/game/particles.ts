import * as THREE from 'three';
import { ProceduralTextureSet } from './textures';
import { ActiveWeather } from './types';

interface PooledParticle {
  alive: boolean;
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  age: number;
  maxAge: number;
  size: number;
}

interface SkidSegmentMeta {
  active: boolean;
  age: number;
  maxAge: number;
  alphaPrev: number;
  alphaCurr: number;
}

interface WheelSkidTracker {
  hasPrev: boolean;
  prevX: number;
  prevZ: number;
  prevLx: number;
  prevLy: number;
  prevLz: number;
  prevRx: number;
  prevRy: number;
  prevRz: number;
  prevAlpha: number;
}

/**
 * High-performance zero-GC pooled particle & tyre skid-mark manager:
 * - Continuous dual rear-wheel rubber skid-mark ribbons locked to road surface
 * - Tire drift smoke / wet water spray
 * - Guardrail collision sparks
 * - Camera-relative dynamic weather particles (Rain streaks, Snowflakes, Sakura petals)
 */
export class ParticleSystem {
  public group = new THREE.Group();

  // Rear Tyre Skid Marks (continuous curved ribbon quads with RGBA vertex alpha fade)
  private readonly SKID_MAX = 1200;
  private skidCursor = 0;
  private activeSkidCount = 0;
  private skidPositions: Float32Array;
  private skidColors: Float32Array;
  private skidGeo: THREE.BufferGeometry;
  private skidMat: THREE.MeshBasicMaterial;
  private skidMeta: SkidSegmentMeta[] = [];
  private skidPosDirtyMin = Infinity;
  private skidPosDirtyMax = -1;
  private skidColDirtyMin = Infinity;
  private skidColDirtyMax = -1;
  private wheelTrackers: [WheelSkidTracker, WheelSkidTracker] = [
    { hasPrev: false, prevX: 0, prevZ: 0, prevLx: 0, prevLy: 0, prevLz: 0, prevRx: 0, prevRy: 0, prevRz: 0, prevAlpha: 0 },
    { hasPrev: false, prevX: 0, prevZ: 0, prevLx: 0, prevLy: 0, prevLz: 0, prevRx: 0, prevRy: 0, prevRz: 0, prevAlpha: 0 },
  ];

  // Smoke & Spray pool
  private readonly SMOKE_MAX = 220;
  private smokePool: PooledParticle[] = [];
  private smokeCursor = 0;
  private activeSmokeCount = 0;
  private smokePositions: Float32Array;
  private smokeGeo: THREE.BufferGeometry;
  private smokeMat: THREE.PointsMaterial;
  private smokeDirtyMin = Infinity;
  private smokeDirtyMax = -1;

  // Sparks pool
  private readonly SPARK_MAX = 110;
  private sparkPool: PooledParticle[] = [];
  private sparkCursor = 0;
  private activeSparkCount = 0;
  private sparkPositions: Float32Array;
  private sparkGeo: THREE.BufferGeometry;
  private sparkMat: THREE.PointsMaterial;
  private sparkDirtyMin = Infinity;
  private sparkDirtyMax = -1;

  private flushAttrRange(attr: THREE.BufferAttribute, minIdx: number, maxIdx: number) {
    if (maxIdx <= minIdx) return;
    attr.clearUpdateRanges();
    attr.addUpdateRange(minIdx, maxIdx - minIdx);
    attr.needsUpdate = true;
  }

  // Weather volume (follows car/camera seamlessly)
  private readonly RAIN_COUNT = 850;
  private rainPositions: Float32Array;
  private rainGeo: THREE.BufferGeometry;
  private rainMat: THREE.PointsMaterial;
  private rainPoints: THREE.Points;

  private readonly SNOW_COUNT = 520;
  private snowPositions: Float32Array;
  private snowGeo: THREE.BufferGeometry;
  private snowMat: THREE.PointsMaterial;
  private snowPoints: THREE.Points;

  private readonly SAKURA_COUNT = 160;
  private sakuraPositions: Float32Array;
  private sakuraSeeds: Float32Array;
  private sakuraGeo: THREE.BufferGeometry;
  private sakuraMat: THREE.PointsMaterial;
  private sakuraPoints: THREE.Points;

  private disposables: { dispose: () => void }[] = [];

  constructor(textures: ProceduralTextureSet) {
    // 0. Rear Tyre Skid Mark Ribbons
    this.skidPositions = new Float32Array(this.SKID_MAX * 4 * 3);
    this.skidColors = new Float32Array(this.SKID_MAX * 4 * 4);
    const skidIndices = new Uint16Array(this.SKID_MAX * 6);
    for (let i = 0; i < this.SKID_MAX; i++) {
      this.skidMeta.push({ active: false, age: 0, maxAge: 10, alphaPrev: 0, alphaCurr: 0 });
      const vBase = i * 4;
      for (let v = 0; v < 4; v++) {
        this.skidPositions[(vBase + v) * 3 + 1] = -999;
        this.skidColors[(vBase + v) * 4 + 3] = 0;
      }
      const iBase = i * 6;
      skidIndices[iBase] = vBase;
      skidIndices[iBase + 1] = vBase + 1;
      skidIndices[iBase + 2] = vBase + 2;
      skidIndices[iBase + 3] = vBase + 1;
      skidIndices[iBase + 4] = vBase + 3;
      skidIndices[iBase + 5] = vBase + 2;
    }
    this.skidGeo = new THREE.BufferGeometry();
    this.skidGeo.setAttribute('position', new THREE.BufferAttribute(this.skidPositions, 3));
    this.skidGeo.setAttribute('color', new THREE.BufferAttribute(this.skidColors, 4));
    this.skidGeo.setIndex(new THREE.BufferAttribute(skidIndices, 1));
    this.skidMat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
      side: THREE.DoubleSide,
    });
    const skidMesh = new THREE.Mesh(this.skidGeo, this.skidMat);
    skidMesh.frustumCulled = false;
    skidMesh.renderOrder = 2;
    this.group.add(skidMesh);
    this.disposables.push(this.skidGeo, this.skidMat);

    // 1. Tire Smoke / Water Spray
    this.smokePositions = new Float32Array(this.SMOKE_MAX * 3);
    for (let i = 0; i < this.SMOKE_MAX; i++) {
      this.smokePool.push({ alive: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, age: 0, maxAge: 1, size: 1 });
      this.smokePositions[i * 3 + 1] = -999;
    }
    this.smokeGeo = new THREE.BufferGeometry();
    this.smokeGeo.setAttribute('position', new THREE.BufferAttribute(this.smokePositions, 3));
    this.smokeMat = new THREE.PointsMaterial({
      map: textures.smokeSprite,
      color: 0xe6eaf0,
      size: 1.95,
      transparent: true,
      opacity: 0.30,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const smokePoints = new THREE.Points(this.smokeGeo, this.smokeMat);
    smokePoints.frustumCulled = false;
    this.group.add(smokePoints);
    this.disposables.push(this.smokeGeo, this.smokeMat);

    // 2. Guardrail Sparks
    this.sparkPositions = new Float32Array(this.SPARK_MAX * 3);
    for (let i = 0; i < this.SPARK_MAX; i++) {
      this.sparkPool.push({ alive: false, x: 0, y: -999, z: 0, vx: 0, vy: 0, vz: 0, age: 0, maxAge: 0.4, size: 0.4 });
      this.sparkPositions[i * 3 + 1] = -999;
    }
    this.sparkGeo = new THREE.BufferGeometry();
    this.sparkGeo.setAttribute('position', new THREE.BufferAttribute(this.sparkPositions, 3));
    this.sparkMat = new THREE.PointsMaterial({
      map: textures.sparkSprite,
      color: 0xffc864,
      size: 0.72,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      sizeAttenuation: true,
    });
    const sparkPoints = new THREE.Points(this.sparkGeo, this.sparkMat);
    sparkPoints.frustumCulled = false;
    this.group.add(sparkPoints);
    this.disposables.push(this.sparkGeo, this.sparkMat);

    // 3. Rain Volume
    this.rainPositions = new Float32Array(this.RAIN_COUNT * 3);
    for (let i = 0; i < this.RAIN_COUNT; i++) {
      this.rainPositions[i * 3] = (Math.random() - 0.5) * 84;
      this.rainPositions[i * 3 + 1] = Math.random() * 44;
      this.rainPositions[i * 3 + 2] = (Math.random() - 0.5) * 84;
    }
    this.rainGeo = new THREE.BufferGeometry();
    this.rainGeo.setAttribute('position', new THREE.BufferAttribute(this.rainPositions, 3));
    this.rainMat = new THREE.PointsMaterial({
      map: textures.rainStreak,
      color: 0xcbe0ff,
      size: 1.55,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.rainPoints = new THREE.Points(this.rainGeo, this.rainMat);
    this.rainPoints.frustumCulled = false;
    this.rainPoints.visible = false;
    this.group.add(this.rainPoints);
    this.disposables.push(this.rainGeo, this.rainMat);

    // 4. Snow Volume
    this.snowPositions = new Float32Array(this.SNOW_COUNT * 3);
    for (let i = 0; i < this.SNOW_COUNT; i++) {
      this.snowPositions[i * 3] = (Math.random() - 0.5) * 76;
      this.snowPositions[i * 3 + 1] = Math.random() * 34;
      this.snowPositions[i * 3 + 2] = (Math.random() - 0.5) * 76;
    }
    this.snowGeo = new THREE.BufferGeometry();
    this.snowGeo.setAttribute('position', new THREE.BufferAttribute(this.snowPositions, 3));
    this.snowMat = new THREE.PointsMaterial({
      map: textures.smokeSprite,
      color: 0xf4f8ff,
      size: 0.42,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.snowPoints = new THREE.Points(this.snowGeo, this.snowMat);
    this.snowPoints.frustumCulled = false;
    this.snowPoints.visible = false;
    this.group.add(this.snowPoints);
    this.disposables.push(this.snowGeo, this.snowMat);

    // 5. Drifting Sakura Petals (iconic Mount Fuji spring vibe!)
    this.sakuraPositions = new Float32Array(this.SAKURA_COUNT * 3);
    this.sakuraSeeds = new Float32Array(this.SAKURA_COUNT);
    for (let i = 0; i < this.SAKURA_COUNT; i++) {
      this.sakuraPositions[i * 3] = (Math.random() - 0.5) * 68;
      this.sakuraPositions[i * 3 + 1] = Math.random() * 24;
      this.sakuraPositions[i * 3 + 2] = (Math.random() - 0.5) * 68;
      this.sakuraSeeds[i] = Math.random() * Math.PI * 2;
    }
    this.sakuraGeo = new THREE.BufferGeometry();
    this.sakuraGeo.setAttribute('position', new THREE.BufferAttribute(this.sakuraPositions, 3));
    this.sakuraMat = new THREE.PointsMaterial({
      map: textures.sakuraPetal,
      color: 0xffd1e0,
      size: 0.46,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
      sizeAttenuation: true,
    });
    this.sakuraPoints = new THREE.Points(this.sakuraGeo, this.sakuraMat);
    this.sakuraPoints.frustumCulled = false;
    this.group.add(this.sakuraPoints);
    this.disposables.push(this.sakuraGeo, this.sakuraMat);
  }

  public breakSkidTracks() {
    this.wheelTrackers[0].hasPrev = false;
    this.wheelTrackers[1].hasPrev = false;
  }

  public recordSkidSegment(
    wheelIndex: 0 | 1,
    wx: number,
    wz: number,
    perpX: number,
    perpZ: number,
    slipIntensity: number,
    isGravel: boolean,
    sampleSurfaceY: (x: number, z: number) => number,
  ) {
    const tracker = this.wheelTrackers[wheelIndex];
    if (slipIntensity <= 0.18) {
      tracker.hasPrev = false;
      return;
    }

    const halfWidth = 0.145;
    const lx = wx - perpX * halfWidth;
    const lz = wz - perpZ * halfWidth;
    const rx = wx + perpX * halfWidth;
    const rz = wz + perpZ * halfWidth;
    const ly = sampleSurfaceY(lx, lz) + 0.014;
    const ry = sampleSurfaceY(rx, rz) + 0.014;
    const currAlpha = Math.min(0.58, 0.16 + slipIntensity * 0.44);

    if (!tracker.hasPrev) {
      tracker.hasPrev = true;
      tracker.prevX = wx;
      tracker.prevZ = wz;
      tracker.prevLx = lx;
      tracker.prevLy = ly;
      tracker.prevLz = lz;
      tracker.prevRx = rx;
      tracker.prevRy = ry;
      tracker.prevRz = rz;
      tracker.prevAlpha = 0.0; // feather start smoothly onto asphalt
      return;
    }

    const stepDist = Math.hypot(wx - tracker.prevX, wz - tracker.prevZ);
    if (stepDist < 0.20) return;
    if (stepDist > 3.0) {
      // Teleport / reset discontinuity — start fresh cleanly
      tracker.prevX = wx;
      tracker.prevZ = wz;
      tracker.prevLx = lx;
      tracker.prevLy = ly;
      tracker.prevLz = lz;
      tracker.prevRx = rx;
      tracker.prevRy = ry;
      tracker.prevRz = rz;
      tracker.prevAlpha = 0.0;
      return;
    }

    const idx = this.skidCursor;
    this.skidCursor = (this.skidCursor + 1) % this.SKID_MAX;
    const meta = this.skidMeta[idx];
    if (!meta.active) this.activeSkidCount++;
    meta.active = true;
    meta.age = 0;
    meta.maxAge = 14.0;
    meta.alphaPrev = tracker.prevAlpha;
    meta.alphaCurr = currAlpha;

    const vBase = idx * 4;
    const pos = this.skidPositions;
    // v0: prevL, v1: prevR, v2: currL, v3: currR
    pos[vBase * 3] = tracker.prevLx;
    pos[vBase * 3 + 1] = tracker.prevLy;
    pos[vBase * 3 + 2] = tracker.prevLz;

    pos[(vBase + 1) * 3] = tracker.prevRx;
    pos[(vBase + 1) * 3 + 1] = tracker.prevRy;
    pos[(vBase + 1) * 3 + 2] = tracker.prevRz;

    pos[(vBase + 2) * 3] = lx;
    pos[(vBase + 2) * 3 + 1] = ly;
    pos[(vBase + 2) * 3 + 2] = lz;

    pos[(vBase + 3) * 3] = rx;
    pos[(vBase + 3) * 3 + 1] = ry;
    pos[(vBase + 3) * 3 + 2] = rz;

    const rCol = isGravel ? 0.19 : 0.04;
    const gCol = isGravel ? 0.16 : 0.043;
    const bCol = isGravel ? 0.13 : 0.048;
    const col = this.skidColors;
    for (let v = 0; v < 4; v++) {
      const cOff = (vBase + v) * 4;
      col[cOff] = rCol;
      col[cOff + 1] = gCol;
      col[cOff + 2] = bCol;
      col[cOff + 3] = v < 2 ? meta.alphaPrev : meta.alphaCurr;
    }

    const pStart = vBase * 3;
    const pEnd = (vBase + 4) * 3;
    if (pStart < this.skidPosDirtyMin) this.skidPosDirtyMin = pStart;
    if (pEnd > this.skidPosDirtyMax) this.skidPosDirtyMax = pEnd;

    const cStart = vBase * 4;
    const cEnd = (vBase + 4) * 4;
    if (cStart < this.skidColDirtyMin) this.skidColDirtyMin = cStart;
    if (cEnd > this.skidColDirtyMax) this.skidColDirtyMax = cEnd;

    tracker.prevX = wx;
    tracker.prevZ = wz;
    tracker.prevLx = lx;
    tracker.prevLy = ly;
    tracker.prevLz = lz;
    tracker.prevRx = rx;
    tracker.prevRy = ry;
    tracker.prevRz = rz;
    tracker.prevAlpha = currAlpha;
  }

  public spawnSmoke(x: number, y: number, z: number, vx: number, vy: number, vz: number, maxAge = 0.85) {
    const p = this.smokePool[this.smokeCursor];
    this.smokeCursor = (this.smokeCursor + 1) % this.SMOKE_MAX;
    if (!p.alive) this.activeSmokeCount++;
    p.alive = true;
    p.x = x + (Math.random() - 0.5) * 0.24;
    p.y = y + 0.08;
    p.z = z + (Math.random() - 0.5) * 0.24;
    p.vx = vx + (Math.random() - 0.5) * 1.1;
    p.vy = vy + 0.55 + Math.random() * 0.65;
    p.vz = vz + (Math.random() - 0.5) * 1.1;
    p.age = 0;
    p.maxAge = maxAge;
  }

  public spawnSparkBurst(x: number, y: number, z: number, count: number, carVx: number, carVz: number) {
    for (let i = 0; i < count; i++) {
      const p = this.sparkPool[this.sparkCursor];
      this.sparkCursor = (this.sparkCursor + 1) % this.SPARK_MAX;
      if (!p.alive) this.activeSparkCount++;
      p.alive = true;
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = carVx * 0.4 + (Math.random() - 0.5) * 12;
      p.vy = 2.0 + Math.random() * 6.0;
      p.vz = carVz * 0.4 + (Math.random() - 0.5) * 12;
      p.age = 0;
      p.maxAge = 0.22 + Math.random() * 0.26;
    }
  }

  public update(dt: number, elapsed: number, focusPos: THREE.Vector3, weather: ActiveWeather, surface: 'asphalt' | 'curb' | 'gravel' = 'asphalt') {
    // Update & fade Skid Marks (skip scan completely when none are active)
    if (this.activeSkidCount > 0) {
      for (let i = 0; i < this.SKID_MAX; i++) {
        const meta = this.skidMeta[i];
        if (!meta.active) continue;
        meta.age += dt;
        const vBase = i * 4;
        if (meta.age >= meta.maxAge) {
          meta.active = false;
          this.activeSkidCount--;
          for (let v = 0; v < 4; v++) {
            this.skidPositions[(vBase + v) * 3 + 1] = -999;
            this.skidColors[(vBase + v) * 4 + 3] = 0;
          }
          const pStart = vBase * 3;
          const pEnd = (vBase + 4) * 3;
          if (pStart < this.skidPosDirtyMin) this.skidPosDirtyMin = pStart;
          if (pEnd > this.skidPosDirtyMax) this.skidPosDirtyMax = pEnd;
          const cStart = vBase * 4;
          const cEnd = (vBase + 4) * 4;
          if (cStart < this.skidColDirtyMin) this.skidColDirtyMin = cStart;
          if (cEnd > this.skidColDirtyMax) this.skidColDirtyMax = cEnd;
        } else if (meta.age > meta.maxAge * 0.55) {
          const t = (meta.age - meta.maxAge * 0.55) / (meta.maxAge * 0.45);
          const fade = Math.max(0, 1 - t);
          this.skidColors[vBase * 4 + 3] = meta.alphaPrev * fade;
          this.skidColors[(vBase + 1) * 4 + 3] = meta.alphaPrev * fade;
          this.skidColors[(vBase + 2) * 4 + 3] = meta.alphaCurr * fade;
          this.skidColors[(vBase + 3) * 4 + 3] = meta.alphaCurr * fade;
          const cStart = vBase * 4;
          const cEnd = (vBase + 4) * 4;
          if (cStart < this.skidColDirtyMin) this.skidColDirtyMin = cStart;
          if (cEnd > this.skidColDirtyMax) this.skidColDirtyMax = cEnd;
        }
      }
    }
    if (this.skidPosDirtyMax > this.skidPosDirtyMin) {
      this.flushAttrRange(
        this.skidGeo.attributes.position as THREE.BufferAttribute,
        this.skidPosDirtyMin,
        this.skidPosDirtyMax,
      );
      this.skidPosDirtyMin = Infinity;
      this.skidPosDirtyMax = -1;
    }
    if (this.skidColDirtyMax > this.skidColDirtyMin) {
      this.flushAttrRange(
        this.skidGeo.attributes.color as THREE.BufferAttribute,
        this.skidColDirtyMin,
        this.skidColDirtyMax,
      );
      this.skidColDirtyMin = Infinity;
      this.skidColDirtyMax = -1;
    }

    // Update Smoke & Dust (skip scan when pool is empty)
    if (this.activeSmokeCount > 0) {
      const isWet = weather === 'rain' || weather === 'storm';
      if (surface === 'gravel' && !isWet) {
        this.smokeMat.color.setHex(0xb8a890);
        this.smokeMat.opacity = 0.28;
      } else {
        this.smokeMat.color.setHex(isWet ? 0xd2e4f5 : 0xeef1f6);
        this.smokeMat.opacity = isWet ? 0.24 : 0.30;
      }
      for (let i = 0; i < this.SMOKE_MAX; i++) {
        const p = this.smokePool[i];
        if (!p.alive) continue;
        const pOff = i * 3;
        if (pOff < this.smokeDirtyMin) this.smokeDirtyMin = pOff;
        if (pOff + 3 > this.smokeDirtyMax) this.smokeDirtyMax = pOff + 3;
        p.age += dt;
        if (p.age >= p.maxAge) {
          p.alive = false;
          this.activeSmokeCount--;
          this.smokePositions[pOff + 1] = -999;
          continue;
        }
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        p.vx *= 1 - dt * 1.4;
        p.vz *= 1 - dt * 1.4;
        this.smokePositions[pOff] = p.x;
        this.smokePositions[pOff + 1] = p.y;
        this.smokePositions[pOff + 2] = p.z;
      }
      if (this.smokeDirtyMax > this.smokeDirtyMin) {
        this.flushAttrRange(
          this.smokeGeo.attributes.position as THREE.BufferAttribute,
          this.smokeDirtyMin,
          this.smokeDirtyMax,
        );
        this.smokeDirtyMin = Infinity;
        this.smokeDirtyMax = -1;
      }
    }

    // Update Sparks (skip scan when pool is empty)
    if (this.activeSparkCount > 0) {
      for (let i = 0; i < this.SPARK_MAX; i++) {
        const p = this.sparkPool[i];
        if (!p.alive) continue;
        const pOff = i * 3;
        if (pOff < this.sparkDirtyMin) this.sparkDirtyMin = pOff;
        if (pOff + 3 > this.sparkDirtyMax) this.sparkDirtyMax = pOff + 3;
        p.age += dt;
        if (p.age >= p.maxAge) {
          p.alive = false;
          this.activeSparkCount--;
          this.sparkPositions[pOff + 1] = -999;
          continue;
        }
        p.vy -= 18 * dt;
        p.x += p.vx * dt;
        p.y += p.vy * dt;
        p.z += p.vz * dt;
        this.sparkPositions[pOff] = p.x;
        this.sparkPositions[pOff + 1] = p.y;
        this.sparkPositions[pOff + 2] = p.z;
      }
      if (this.sparkDirtyMax > this.sparkDirtyMin) {
        this.flushAttrRange(
          this.sparkGeo.attributes.position as THREE.BufferAttribute,
          this.sparkDirtyMin,
          this.sparkDirtyMax,
        );
        this.sparkDirtyMin = Infinity;
        this.sparkDirtyMax = -1;
      }
    }

    // Weather wrap helper (infinite local box centered on focusPos)
    const showRain = weather === 'rain' || weather === 'storm';
    this.rainPoints.visible = showRain;
    if (showRain) {
      const speedY = weather === 'storm' ? 42 : 30;
      const windX = weather === 'storm' ? 6.5 : 1.5;
      this.rainMat.opacity = weather === 'storm' ? 0.68 : 0.45;
      this.rainPoints.position.set(focusPos.x, focusPos.y, focusPos.z);
      for (let i = 0; i < this.RAIN_COUNT; i++) {
        let rx = this.rainPositions[i * 3] + windX * dt;
        let ry = this.rainPositions[i * 3 + 1] - speedY * dt;
        let rz = this.rainPositions[i * 3 + 2];
        if (ry < -4) {
          ry += 44;
          rx = (Math.random() - 0.5) * 84;
          rz = (Math.random() - 0.5) * 84;
        }
        if (rx > 42) rx -= 84;
        this.rainPositions[i * 3] = rx;
        this.rainPositions[i * 3 + 1] = ry;
        this.rainPositions[i * 3 + 2] = rz;
      }
      (this.rainGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    const showSnow = weather === 'snow';
    this.snowPoints.visible = showSnow;
    if (showSnow) {
      this.snowPoints.position.set(focusPos.x, focusPos.y, focusPos.z);
      for (let i = 0; i < this.SNOW_COUNT; i++) {
        let sx = this.snowPositions[i * 3] + Math.sin(elapsed * 0.9 + i) * 1.1 * dt;
        let sy = this.snowPositions[i * 3 + 1] - 4.2 * dt;
        let sz = this.snowPositions[i * 3 + 2] + Math.cos(elapsed * 0.7 + i) * 0.9 * dt;
        if (sy < -4) {
          sy += 34;
          sx = (Math.random() - 0.5) * 76;
          sz = (Math.random() - 0.5) * 76;
        }
        this.snowPositions[i * 3] = sx;
        this.snowPositions[i * 3 + 1] = sy;
        this.snowPositions[i * 3 + 2] = sz;
      }
      (this.snowGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }

    // Sakura petals drift beautifully in Clear and Mist modes!
    const showSakura = weather === 'clear' || weather === 'mist';
    this.sakuraPoints.visible = showSakura;
    if (showSakura) {
      this.sakuraMat.opacity = weather === 'mist' ? 0.92 : 0.76;
      this.sakuraPoints.position.set(focusPos.x, focusPos.y, focusPos.z);
      for (let i = 0; i < this.SAKURA_COUNT; i++) {
        const seed = this.sakuraSeeds[i];
        let kx = this.sakuraPositions[i * 3] + (1.4 + Math.sin(elapsed * 1.1 + seed) * 1.8) * dt;
        let ky = this.sakuraPositions[i * 3 + 1] - (1.4 + Math.sin(elapsed * 2.0 + seed) * 0.4) * dt;
        let kz = this.sakuraPositions[i * 3 + 2] + Math.cos(elapsed * 0.8 + seed) * 1.5 * dt;
        if (ky < -2) {
          ky += 24;
          kx = (Math.random() - 0.5) * 68;
          kz = (Math.random() - 0.5) * 68;
        }
        if (kx > 34) kx -= 68;
        this.sakuraPositions[i * 3] = kx;
        this.sakuraPositions[i * 3 + 1] = ky;
        this.sakuraPositions[i * 3 + 2] = kz;
      }
      (this.sakuraGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  public dispose() {
    for (const d of this.disposables) d.dispose();
  }
}
