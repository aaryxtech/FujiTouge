import * as THREE from 'three';
import { Reflector } from 'three/addons/objects/Reflector.js';
import { ProceduralTextureSet } from './textures';
import { MinimapPoint, TrackSample } from './types';

export interface WorldHandle {
  group: THREE.Group;
  trackSamples: TrackSample[];
  trackLength: number;
  roadWidth: number;
  halfRoadWidth: number;
  minimapPoints: MinimapPoint[];
  minimapBounds: { minX: number; maxX: number; minZ: number; maxZ: number };
  asphaltMat: THREE.MeshPhysicalMaterial;
  snowCapMat: THREE.MeshStandardMaterial;
  fujiPeakPos: THREE.Vector3;
  lampBulbMat: THREE.MeshStandardMaterial;
  lanternGlowMat: THREE.MeshStandardMaterial;
  lampLights: THREE.PointLight[];
  reflectorObject: THREE.Object3D | null;
  smallDetailObjects: THREE.Object3D[];
  lakeCenter: THREE.Vector3;
  sampleTrackAtDistance: (s: number, out?: TrackSample) => TrackSample;
  findClosestTrackPoint: (x: number, z: number, hintS?: number) => {
    sample: TrackSample;
    lateralOffset: number;
    distanceSq: number;
  };
  terrainHeightAt: (x: number, z: number) => number;
  sampleRoadSurface: (x: number, z: number, hintS?: number) => {
    y: number;
    sample: TrackSample;
    lateralOffset: number;
    onCurb: boolean;
    onShoulder: boolean;
  };
  updateShadowChunks: (carPos: THREE.Vector3, force?: boolean) => void;
  setRoadWetness: (wet: number) => void;
  setNightFactor: (night: number) => void;
  updateAtmosphere: (elapsed: number, fogColor: THREE.Color, nightFactor: number) => void;
  getProgressiveTasks: () => { label: string; run: () => void }[];
  startProgressiveLoading: (onComplete?: () => void) => void;
  dispose: () => void;
}

// Fast zero-trig deterministic hash (preserves fractional keys for scatter placement)
function hash2(x: number, y: number): number {
  let h = (Math.imul(Math.round(x * 1009) | 0, 374761393) + Math.imul(Math.round(y * 1013) | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

// Precomputed 256×256 Float32Array wrapping noise table (~5x faster than trig hash in fBM loops)
const NOISE_LUT = new Float32Array(256 * 256);
for (let i = 0; i < NOISE_LUT.length; i++) {
  let h = Math.imul(i + 1, 374761393);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  NOISE_LUT[i] = ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

function valueNoise(x: number, y: number): number {
  const ix = x >= 0 ? x | 0 : (x | 0) - 1;
  const iy = y >= 0 ? y | 0 : (y | 0) - 1;
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const x0 = ix & 255;
  const x1 = (ix + 1) & 255;
  const y0 = (iy & 255) << 8;
  const y1 = ((iy + 1) & 255) << 8;
  const a = NOISE_LUT[y0 | x0];
  const b = NOISE_LUT[y0 | x1];
  const c = NOISE_LUT[y1 | x0];
  const d = NOISE_LUT[y1 | x1];
  return a + (b - a) * ux + (c - a) * uy + (a - b - c + d) * ux * uy;
}

function fbm(x: number, z: number, octaves = 4): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    sum += valueNoise(x * freq, z * freq) * amp;
    freq *= 2.02;
    amp *= 0.5;
  }
  return sum;
}

function ridgedFBM(x: number, z: number, octaves = 5): number {
  let sum = 0;
  let amp = 0.55;
  let freq = 1;
  let weight = 1;
  for (let i = 0; i < octaves; i++) {
    let n = 1 - Math.abs(valueNoise(x * freq, z * freq) * 2 - 1);
    n = n * n * weight;
    weight = n < 0.0909 ? 0.15 : n > 0.606 ? 1 : n * 1.65;
    sum += n * amp;
    freq *= 2.04;
    amp *= 0.48;
  }
  return sum;
}

function smoothstep(e0: number, e1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

export function buildFujiWorld(
  textures: ProceduralTextureSet,
  isSoftwareGl: boolean,
  maxAnisotropy = 8,
  isMobile = false,
): WorldHandle {
  const group = new THREE.Group();
  const worldAniso = Math.min(Math.max(maxAnisotropy, 1), isMobile ? 8 : 16);
  const disposables: { dispose: () => void }[] = [];
  const smallDetailObjects: THREE.Object3D[] = [];
  const shadowChunks: { mesh: THREE.InstancedMesh; minX: number; maxX: number; minZ: number; maxZ: number }[] = [];
  let lastShadowCheckX = Infinity;
  let lastShadowCheckZ = Infinity;

  const regGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const regMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
  };

  // Spatial chunker for InstancedMesh: enables real frustum culling + tight shadow-frustum gating
  // without removing a single tree, shrub, rock, blade of grass, or visual detail!
  const addChunkedInstanced = (
    srcInst: THREE.InstancedMesh,
    cellSize: number,
    allowShadow: boolean,
    isSmallDetail = false,
  ) => {
    const count = srcInst.count;
    if (count <= 0) return;
    const matArr = srcInst.instanceMatrix.array as Float32Array;
    const colArr = srcInst.instanceColor ? (srcInst.instanceColor.array as Float32Array) : null;
    const buckets = new Map<string, number[]>();

    for (let i = 0; i < count; i++) {
      const mOff = i * 16;
      const x = matArr[mOff + 12];
      const z = matArr[mOff + 14];
      const key = `${Math.floor(x / cellSize)},${Math.floor(z / cellSize)}`;
      let list = buckets.get(key);
      if (!list) {
        list = [];
        buckets.set(key, list);
      }
      list.push(i);
    }

    const tmpMat = new THREE.Matrix4();
    const tmpCol = new THREE.Color();
    // Estimate horizontal instance extent from geometry bounding box so shadow AABBs cover canopies accurately
    if (!srcInst.geometry.boundingBox) srcInst.geometry.computeBoundingBox();
    const gBox = srcInst.geometry.boundingBox;
    const basePadXZ = gBox
      ? Math.max(Math.abs(gBox.min.x), Math.abs(gBox.max.x), Math.abs(gBox.min.z), Math.abs(gBox.max.z))
      : 4;

    for (const indices of buckets.values()) {
      const n = indices.length;
      const chunk = new THREE.InstancedMesh(srcInst.geometry, srcInst.material, n);
      chunk.receiveShadow = srcInst.receiveShadow;
      chunk.castShadow = false; // Enabled dynamically only when overlapping sun shadow frustum
      chunk.matrixAutoUpdate = false;
      chunk.updateMatrix();
      if (allowShadow && srcInst.customDepthMaterial) {
        chunk.customDepthMaterial = srcInst.customDepthMaterial;
      }
      let minX = Infinity;
      let maxX = -Infinity;
      let minZ = Infinity;
      let maxZ = -Infinity;
      for (let j = 0; j < n; j++) {
        const srcIdx = indices[j];
        const mOff = srcIdx * 16;
        tmpMat.fromArray(matArr, mOff);
        chunk.setMatrixAt(j, tmpMat);
        if (allowShadow) {
          const x = matArr[mOff + 12];
          const z = matArr[mOff + 14];
          const sx = Math.hypot(matArr[mOff], matArr[mOff + 1], matArr[mOff + 2]);
          const sz = Math.hypot(matArr[mOff + 8], matArr[mOff + 9], matArr[mOff + 10]);
          const pad = Math.min(14, basePadXZ * Math.max(sx, sz));
          if (x - pad < minX) minX = x - pad;
          if (x + pad > maxX) maxX = x + pad;
          if (z - pad < minZ) minZ = z - pad;
          if (z + pad > maxZ) maxZ = z + pad;
        }
        if (colArr) {
          tmpCol.setRGB(colArr[srcIdx * 3], colArr[srcIdx * 3 + 1], colArr[srcIdx * 3 + 2]);
          chunk.setColorAt(j, tmpCol);
        }
      }
      chunk.instanceMatrix.needsUpdate = true;
      if (chunk.instanceColor) chunk.instanceColor.needsUpdate = true;
      chunk.computeBoundingSphere();
      group.add(chunk);
      disposables.push(chunk);
      if (isSmallDetail) smallDetailObjects.push(chunk);
      if (allowShadow) {
        shadowChunks.push({ mesh: chunk, minX, maxX, minZ, maxZ });
      }
    }
    lastShadowCheckX = Infinity;
  };

  const updateShadowChunks = (carPos: THREE.Vector3, force = false) => {
    if (isSoftwareGl || shadowChunks.length === 0) return;
    const mdx = carPos.x - lastShadowCheckX;
    const mdz = carPos.z - lastShadowCheckZ;
    if (!force && mdx * mdx + mdz * mdz < 16) return; // Re-evaluate every ~4m moved
    lastShadowCheckX = carPos.x;
    lastShadowCheckZ = carPos.z;
    // Matches the ±38m sun shadow frustum plus headroom for long low-angle mountain shadows
    const shadowPad = isMobile ? 52 : 50;
    const qMinX = carPos.x - shadowPad;
    const qMaxX = carPos.x + shadowPad;
    const qMinZ = carPos.z - shadowPad;
    const qMaxZ = carPos.z + shadowPad;
    for (let i = 0; i < shadowChunks.length; i++) {
      const c = shadowChunks[i];
      c.mesh.castShadow = qMaxX >= c.minX && qMinX <= c.maxX && qMaxZ >= c.minZ && qMinZ <= c.maxZ;
    }
  };

  // === 1. Exact 2.0 km Closed Touge Circuit Spline (unchanged layout & physics) ===
  const finalPts = [
    new THREE.Vector3(-115, 1.0, 210),  // 0: Start straight (heading -Z straight at Fuji!)
    new THREE.Vector3(-115, 1.0, 45),   // 1: Mid start straight (Torii + Sakura)
    new THREE.Vector3(-100, 2.2, -85),  // 2: Approaching Lake Kawaguchiko
    new THREE.Vector3(-15, 4.5, -175),  // 3: Lakeside panoramic right
    new THREE.Vector3(120, 6.0, -185),  // 4: Lakeside straight (Fuji reflected across lake!)
    new THREE.Vector3(250, 12.5, -125), // 5: Ascending right bend
    new THREE.Vector3(315, 21.0, 0),    // 6: Eastern forest crest
    new THREE.Vector3(280, 26.0, 135),  // 7: High ridge overlook
    new THREE.Vector3(185, 21.5, 245),  // 8: Downhill S-curve 1
    new THREE.Vector3(80, 14.0, 290),   // 9: Downhill S-curve 2
    new THREE.Vector3(-5, 8.0, 360),    // 10: Southern wide apex
    new THREE.Vector3(-135, 6.5, 365),  // 11: Return sweep
    new THREE.Vector3(-220, 4.0, 300),  // 12: Final sweeping left onto start straight
  ];

  const unscaledCurve = new THREE.CatmullRomCurve3(finalPts, true, 'catmullrom', 0.45);
  const rawLength = unscaledCurve.getLength();
  const targetLength = 2000.0;
  const scaleFactor = targetLength / rawLength;

  const scaledPts = finalPts.map(
    (p) =>
      new THREE.Vector3(
        p.x * scaleFactor,
        p.y * Math.min(scaleFactor * 0.9, 1.15),
        p.z * scaleFactor,
      ),
  );
  const trackCurve = new THREE.CatmullRomCurve3(scaledPts, true, 'catmullrom', 0.45);
  const trackLength = trackCurve.getLength();

  const SAMPLE_COUNT = 800;
  const trackSamples: TrackSample[] = [];
  const upVec = new THREE.Vector3(0, 1, 0);

  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const u = i / SAMPLE_COUNT;
    const p = trackCurve.getPointAt(u);
    const t = trackCurve.getTangentAt(u).normalize();
    const right = new THREE.Vector3().crossVectors(t, upVec).normalize();
    const normal = new THREE.Vector3().crossVectors(right, t).normalize();

    const uPrev = ((i - 2 + SAMPLE_COUNT) % SAMPLE_COUNT) / SAMPLE_COUNT;
    const uNext = ((i + 2) % SAMPLE_COUNT) / SAMPLE_COUNT;
    const tPrev = trackCurve.getTangentAt(uPrev);
    const tNext = trackCurve.getTangentAt(uNext);
    const dtx = tNext.x - tPrev.x;
    const dtz = tNext.z - tPrev.z;
    const curvature = (dtx * right.x + dtz * right.z) * 18;
    const bank = THREE.MathUtils.clamp(curvature * 0.015, -0.065, 0.065);

    trackSamples.push({
      x: p.x,
      y: p.y,
      z: p.z,
      tx: t.x,
      ty: t.y,
      tz: t.z,
      rx: right.x,
      ry: right.y,
      rz: right.z,
      nx: normal.x,
      ny: normal.y,
      nz: normal.z,
      s: u * trackLength,
      curvature,
      bank,
    });
  }

  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const s of trackSamples) {
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.z < minZ) minZ = s.z;
    if (s.z > maxZ) maxZ = s.z;
  }
  const pad = 45;
  minX -= pad;
  maxX += pad;
  minZ -= pad;
  maxZ += pad;
  const span = Math.max(maxX - minX, maxZ - minZ);
  const cx = (minX + maxX) * 0.5;
  const cz = (minZ + maxZ) * 0.5;
  const minimapBounds = {
    minX: cx - span * 0.5,
    maxX: cx + span * 0.5,
    minZ: cz - span * 0.5,
    maxZ: cz + span * 0.5,
  };
  const minimapPoints: MinimapPoint[] = [];
  for (let i = 0; i < SAMPLE_COUNT; i += 6) {
    const s = trackSamples[i];
    minimapPoints.push({
      x: (s.x - minimapBounds.minX) / span,
      y: (s.z - minimapBounds.minZ) / span,
    });
  }

  const _scratchSample: TrackSample = {
    x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1, rx: 1, ry: 0, rz: 0, nx: 0, ny: 1, nz: 0, s: 0, curvature: 0, bank: 0,
  };
  const _closestResult = { sample: _scratchSample, lateralOffset: 0, distanceSq: 0 };
  const _roadSurfaceResult = { y: 0, sample: _scratchSample, lateralOffset: 0, onCurb: false, onShoulder: false };

  const sampleTrackAtDistance = (dist: number, out?: TrackSample): TrackSample => {
    let wrapped = dist % trackLength;
    if (wrapped < 0) wrapped += trackLength;
    const f = (wrapped / trackLength) * SAMPLE_COUNT;
    const i0 = Math.floor(f) % SAMPLE_COUNT;
    const i1 = (i0 + 1) % SAMPLE_COUNT;
    const a = f - Math.floor(f);
    const s0 = trackSamples[i0];
    const s1 = trackSamples[i1];
    const dst: TrackSample = out ?? {
      x: 0, y: 0, z: 0, tx: 0, ty: 0, tz: 1, rx: 1, ry: 0, rz: 0, nx: 0, ny: 1, nz: 0, s: 0, curvature: 0, bank: 0,
    };
    dst.x = s0.x + (s1.x - s0.x) * a;
    dst.y = s0.y + (s1.y - s0.y) * a;
    dst.z = s0.z + (s1.z - s0.z) * a;
    dst.tx = s0.tx + (s1.tx - s0.tx) * a;
    dst.ty = s0.ty + (s1.ty - s0.ty) * a;
    dst.tz = s0.tz + (s1.tz - s0.tz) * a;
    dst.rx = s0.rx + (s1.rx - s0.rx) * a;
    dst.ry = s0.ry + (s1.ry - s0.ry) * a;
    dst.rz = s0.rz + (s1.rz - s0.rz) * a;
    dst.nx = s0.nx + (s1.nx - s0.nx) * a;
    dst.ny = s0.ny + (s1.ny - s0.ny) * a;
    dst.nz = s0.nz + (s1.nz - s0.nz) * a;
    dst.s = wrapped;
    dst.curvature = s0.curvature + (s1.curvature - s0.curvature) * a;
    dst.bank = s0.bank + (s1.bank - s0.bank) * a;
    return dst;
  };

  const findClosestTrackPoint = (x: number, z: number, hintS?: number) => {
    let bestIdx = 0;
    let bestDistSq = Infinity;
    if (hintS !== undefined) {
      let ws = hintS % trackLength;
      if (ws < 0) ws += trackLength;
      const centerIdx = Math.floor((ws / trackLength) * SAMPLE_COUNT);
      for (let off = -40; off <= 40; off++) {
        const i = (centerIdx + off + SAMPLE_COUNT) % SAMPLE_COUNT;
        const s = trackSamples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
      if (bestDistSq > 45 * 45) {
        for (let i = 0; i < SAMPLE_COUNT; i += 2) {
          const s = trackSamples[i];
          const dx = x - s.x;
          const dz = z - s.z;
          const dSq = dx * dx + dz * dz;
          if (dSq < bestDistSq) {
            bestDistSq = dSq;
            bestIdx = i;
          }
        }
      }
    } else {
      for (let i = 0; i < SAMPLE_COUNT; i += 2) {
        const s = trackSamples[i];
        const dx = x - s.x;
        const dz = z - s.z;
        const dSq = dx * dx + dz * dz;
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          bestIdx = i;
        }
      }
    }

    const s = trackSamples[bestIdx];
    const dx = x - s.x;
    const dz = z - s.z;
    const along = dx * s.tx + dz * s.tz;
    const refined = sampleTrackAtDistance(s.s + along, _scratchSample);
    const rdx = x - refined.x;
    const rdz = z - refined.z;
    const lateralOffset = rdx * refined.rx + rdz * refined.rz;
    _closestResult.sample = refined;
    _closestResult.lateralOffset = lateralOffset;
    _closestResult.distanceSq = rdx * rdx + rdz * rdz;
    return _closestResult;
  };

  // === 2. Road Ribbon Geometry (12.4m wide touge asphalt + shoulders + curbs + guardrails) ===
  const roadWidth = 12.4;
  const halfRoadWidth = roadWidth * 0.5;
  const shoulderW = 2.6;

  // Exact road + curb + shoulder surface sampler matching rendered ribbon geometry 1:1
  const sampleRoadSurface = (x: number, z: number, hintS?: number) => {
    const closest = findClosestTrackPoint(x, z, hintS);
    const s = closest.sample;
    const lat = closest.lateralOffset;
    const absLat = Math.abs(lat);
    const bankSlope = Math.sin(s.bank);
    const clampedRoadLat = Math.max(-halfRoadWidth, Math.min(halfRoadWidth, lat));

    let y = s.y + 0.08 + bankSlope * clampedRoadLat;
    let onCurb = false;
    let onShoulder = false;

    const curbSide = s.curvature > 0 ? 1 : -1;
    const onCurbZone =
      Math.abs(s.curvature) > 0.35 &&
      Math.sign(lat) === curbSide &&
      absLat >= halfRoadWidth - 0.15 &&
      absLat <= halfRoadWidth + 0.95;

    if (onCurbZone) {
      const curbT = THREE.MathUtils.clamp((absLat - (halfRoadWidth - 0.15)) / 1.1, 0, 1);
      y = s.y + 0.11 + curbT * 0.03 + bankSlope * halfRoadWidth * curbSide;
      onCurb = true;
    } else if (absLat > halfRoadWidth) {
      // Matches shoulder embankment (0.08 at asphalt edge sloping smoothly to -0.02 at bed outer edge)
      const shT = THREE.MathUtils.clamp((absLat - halfRoadWidth) / (shoulderW + 1.4), 0, 1);
      const edgeY = s.y + 0.08 + bankSlope * clampedRoadLat;
      const bedY = s.y - 0.02 + bankSlope * clampedRoadLat;
      y = THREE.MathUtils.lerp(edgeY, bedY, shT);
      onShoulder = true;
    }

    _roadSurfaceResult.y = y;
    _roadSurfaceResult.sample = s;
    _roadSurfaceResult.lateralOffset = lat;
    _roadSurfaceResult.onCurb = onCurb;
    _roadSurfaceResult.onShoulder = onShoulder;
    return _roadSurfaceResult;
  };

  const roadPositions: number[] = [];
  const roadUVs: number[] = [];
  const roadIndices: number[] = [];

  const curbPositions: number[] = [];
  const curbUVs: number[] = [];
  const curbIndices: number[] = [];
  let curbVertOffset = 0;

  const railPositions: number[] = [];
  const railUVs: number[] = [];
  const railIndices: number[] = [];
  let railVertOffset = 0;

  const uvRepeatLen = 14;

  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const s = trackSamples[i % SAMPLE_COUNT];
    const vCoord = (i / SAMPLE_COUNT) * (trackLength / uvRepeatLen);

    const bankOff = Math.sin(s.bank) * halfRoadWidth;
    const lx = s.x - s.rx * halfRoadWidth;
    const ly = s.y + 0.08 - bankOff;
    const lz = s.z - s.rz * halfRoadWidth;

    const rx = s.x + s.rx * halfRoadWidth;
    const ry = s.y + 0.08 + bankOff;
    const rz = s.z + s.rz * halfRoadWidth;

    roadPositions.push(lx, ly, lz, rx, ry, rz);
    roadUVs.push(0, vCoord, 1, vCoord);

    if (i < SAMPLE_COUNT) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      roadIndices.push(a, b, c, b, d, c);

      const sNext = trackSamples[(i + 1) % SAMPLE_COUNT];
      if (Math.abs(s.curvature) > 0.35) {
        const side = s.curvature > 0 ? 1 : -1;
        const innerLip = halfRoadWidth - 0.15;
        const innerTop = halfRoadWidth + 0.08;
        const outerTop = halfRoadWidth + 0.92;
        const outerFoot = halfRoadWidth + 0.98;
        const v0 = s.s * 0.25;
        const v1 = sNext.s * 0.25;
        const b0 = Math.sin(s.bank) * halfRoadWidth * side;
        const b1 = Math.sin(sNext.bank) * halfRoadWidth * side;

        curbPositions.push(
          s.x + s.rx * side * innerLip, s.y + 0.085 + b0, s.z + s.rz * side * innerLip,
          s.x + s.rx * side * innerTop, s.y + 0.135 + b0, s.z + s.rz * side * innerTop,
          s.x + s.rx * side * outerTop, s.y + 0.150 + b0, s.z + s.rz * side * outerTop,
          s.x + s.rx * side * outerFoot, s.y - 0.060 + b0, s.z + s.rz * side * outerFoot,
          sNext.x + sNext.rx * side * innerLip, sNext.y + 0.085 + b1, sNext.z + sNext.rz * side * innerLip,
          sNext.x + sNext.rx * side * innerTop, sNext.y + 0.135 + b1, sNext.z + sNext.rz * side * innerTop,
          sNext.x + sNext.rx * side * outerTop, sNext.y + 0.150 + b1, sNext.z + sNext.rz * side * outerTop,
          sNext.x + sNext.rx * side * outerFoot, sNext.y - 0.060 + b1, sNext.z + sNext.rz * side * outerFoot,
        );
        curbUVs.push(
          0.0, v0, 0.22, v0, 0.94, v0, 1.0, v0,
          0.0, v1, 0.22, v1, 0.94, v1, 1.0, v1,
        );
        for (let k = 0; k < 3; k++) {
          if (side > 0) {
            curbIndices.push(curbVertOffset + k, curbVertOffset + k + 1, curbVertOffset + k + 4);
            curbIndices.push(curbVertOffset + k + 1, curbVertOffset + k + 5, curbVertOffset + k + 4);
          } else {
            curbIndices.push(curbVertOffset + k, curbVertOffset + k + 4, curbVertOffset + k + 1);
            curbIndices.push(curbVertOffset + k + 1, curbVertOffset + k + 4, curbVertOffset + k + 5);
          }
        }
        curbVertOffset += 8;
      }

      // 3D Corrugated W-Beam Guardrail cross-section (5 profile vertices -> 4 beveled quads per segment)
      const wProfile: Array<[number, number]> = [
        [-0.02, 0.52],  // bottom return lip
        [0.075, 0.56],  // lower ridge facing road
        [-0.005, 0.695], // center corrugated trough
        [0.075, 0.83],  // upper ridge facing road
        [-0.02, 0.87],  // top return lip
      ];
      for (const side of [-1, 1]) {
        const gDist = halfRoadWidth + shoulderW;
        const y0 = s.y + Math.sin(s.bank) * halfRoadWidth * side;
        const y1 = sNext.y + Math.sin(sNext.bank) * halfRoadWidth * side;
        const u0 = s.s * 0.25;
        const u1 = sNext.s * 0.25;

        for (let k = 0; k < 5; k++) {
          const [inOff, hOff] = wProfile[k];
          const d = gDist - inOff;
          railPositions.push(
            s.x + s.rx * side * d, y0 + hOff, s.z + s.rz * side * d,
          );
          railUVs.push(u0, k * 0.25);
        }
        for (let k = 0; k < 5; k++) {
          const [inOff, hOff] = wProfile[k];
          const d = gDist - inOff;
          railPositions.push(
            sNext.x + sNext.rx * side * d, y1 + hOff, sNext.z + sNext.rz * side * d,
          );
          railUVs.push(u1, k * 0.25);
        }
        for (let k = 0; k < 4; k++) {
          const a = railVertOffset + k;
          const b = a + 1;
          const c = a + 5;
          const d = b + 5;
          if (side < 0) {
            railIndices.push(a, b, c, b, d, c);
          } else {
            railIndices.push(a, c, b, b, c, d);
          }
        }
        railVertOffset += 10;
      }
    }
  }

  const roadGeo = regGeo(new THREE.BufferGeometry());
  roadGeo.setAttribute('position', new THREE.Float32BufferAttribute(roadPositions, 3));
  roadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(roadUVs, 2));
  roadGeo.setIndex(roadIndices);
  roadGeo.computeVertexNormals();

  const asphaltMat = regMat(
    new THREE.MeshPhysicalMaterial({
      map: textures.asphaltMap,
      roughnessMap: textures.asphaltRoughness,
      normalMap: textures.asphaltNormal,
      normalScale: new THREE.Vector2(1.22, 1.22),
      roughness: 0.80,
      metalness: 0.06,
      clearcoat: 0.0,
      clearcoatRoughness: 0.16,
      envMapIntensity: 0.78,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  const roadMesh = new THREE.Mesh(roadGeo, asphaltMat);
  roadMesh.receiveShadow = true;
  group.add(roadMesh);

  // Shared World-Space Multi-Biome Terrain Splatting Shader (grass, volcanic soil, fractured basalt cliffs — zero UV stretching!)
  const applyTerrainWorldSplat = (
    mat: THREE.MeshStandardMaterial,
    key: string,
    opts: { soilBias?: number; rockSlopeStart?: number; rockSlopeEnd?: number; scale?: number; isFarOuter?: boolean } = {},
  ) => {
    const soilBias = opts.soilBias ?? 0.0;
    const rockSlopeStart = opts.rockSlopeStart ?? 0.16;
    const rockSlopeEnd = opts.rockSlopeEnd ?? 0.42;
    const texScale = opts.scale ?? 0.048;
    const isFarOuter = opts.isFarOuter ?? false;
    mat.customProgramCacheKey = () => key;
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uGrassMap = { value: textures.groundDetailMap };
      shader.uniforms.uSoilMap = { value: textures.soilMap };
      shader.uniforms.uRockMap = { value: textures.rockMap };
      shader.uniforms.uSoilBias = { value: soilBias };
      shader.uniforms.uRockSlopeStart = { value: rockSlopeStart };
      shader.uniforms.uRockSlopeEnd = { value: rockSlopeEnd };
      shader.uniforms.uTexScale = { value: texScale };

      shader.vertexShader = shader.vertexShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          varying vec3 vWbWorldPos;
          varying vec3 vWbWorldNorm;
          `,
        )
        .replace(
          '#include <begin_vertex>',
          /* glsl */ `
          #include <begin_vertex>
          vec4 wbWp = modelMatrix * vec4(transformed, 1.0);
          vWbWorldPos = wbWp.xyz;
          vWbWorldNorm = normalize(mat3(modelMatrix) * objectNormal);
          `,
        );

      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          /* glsl */ `
          #include <common>
          uniform sampler2D uGrassMap;
          uniform sampler2D uSoilMap;
          uniform sampler2D uRockMap;
          uniform float uSoilBias;
          uniform float uRockSlopeStart;
          uniform float uRockSlopeEnd;
          uniform float uTexScale;
          varying vec3 vWbWorldPos;
          varying vec3 vWbWorldNorm;

          float wbHash(vec2 p) {
            p = fract(p * vec2(123.34, 456.21));
            p += dot(p, p + 45.32);
            return fract(p.x * p.y);
          }
          float wbNoise(vec2 p) {
            vec2 i = floor(p);
            vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(
              mix(wbHash(i), wbHash(i + vec2(1.0, 0.0)), u.x),
              mix(wbHash(i + vec2(0.0, 1.0)), wbHash(i + vec2(1.0, 1.0)), u.x),
              u.y
            );
          }
          `,
        )
        .replace(
          '#include <map_fragment>',
          /* glsl */ `
          float slope = 1.0 - clamp(vWbWorldNorm.y, 0.0, 1.0);
          float patchN = wbNoise(vWbWorldPos.xz * 0.032) * 0.65 + wbNoise(vWbWorldPos.xz * 0.11) * 0.35;
          float soilMask = clamp(uSoilBias + smoothstep(0.08, 0.24, slope) * 0.65 + (patchN - 0.52) * 0.45, 0.0, 0.85);
          float rockMask = smoothstep(uRockSlopeStart, uRockSlopeEnd, slope + (patchN - 0.5) * 0.08);
          float alpineMask = smoothstep(52.0, 105.0, vWbWorldPos.y) * 0.58;
          rockMask = clamp(max(rockMask, alpineMask * (0.45 + 0.55 * patchN)), 0.0, 1.0);

          vec2 uvNear = vWbWorldPos.xz * uTexScale;
          vec2 uvMacro = mat2(0.8, -0.6, 0.6, 0.8) * (vWbWorldPos.xz * (uTexScale * 0.27));
          vec3 grassCol = ${
            isFarOuter
              ? 'texture2D(uGrassMap, uvMacro).rgb;'
              : 'mix(texture2D(uGrassMap, uvNear).rgb, texture2D(uGrassMap, uvMacro).rgb, 0.42);'
          }

          vec3 splatCol = grassCol;
          float wbSplatBump = 0.0;
          vec3 soilCol = vec3(0.0);
          if (soilMask > 0.006 && rockMask < 0.994) {
            soilCol = ${
              isFarOuter
                ? 'texture2D(uSoilMap, uvMacro * 1.25).rgb;'
                : 'mix(texture2D(uSoilMap, uvNear * 1.15).rgb, texture2D(uSoilMap, uvMacro * 1.25).rgb, 0.40);'
            }
            splatCol = mix(splatCol, soilCol, soilMask);
            wbSplatBump = dot(soilCol, vec3(0.299, 0.587, 0.114)) * 0.45;
          }

          if (rockMask > 0.006) {
            vec3 wn = abs(normalize(vWbWorldNorm));
            vec2 uvRockX = vWbWorldPos.zy * (uTexScale * 0.55);
            vec2 uvRockZ = vWbWorldPos.xy * (uTexScale * 0.55);
            vec2 uvRockY = vWbWorldPos.xz * (uTexScale * 0.45);
            vec3 wBlend = pow(wn, vec3(3.0));
            wBlend /= max(wBlend.x + wBlend.y + wBlend.z, 0.0001);
            vec3 rockCol =
              texture2D(uRockMap, uvRockX).rgb * wBlend.x +
              texture2D(uRockMap, uvRockY).rgb * wBlend.y +
              texture2D(uRockMap, uvRockZ).rgb * wBlend.z;
            splatCol = mix(splatCol, rockCol * 1.18, rockMask);
            wbSplatBump = mix(wbSplatBump, dot(rockCol, vec3(0.299, 0.587, 0.114)), rockMask);
          }
          diffuseColor.rgb *= splatCol * 1.95;

          float wbSplatRock = rockMask;
          float wbSplatSoil = soilMask;
          `,
        )
        .replace(
          '#include <roughnessmap_fragment>',
          /* glsl */ `
          #include <roughnessmap_fragment>
          roughnessFactor = clamp(mix(mix(0.95, 0.91, wbSplatSoil), 0.84, wbSplatRock), 0.78, 0.98);
          `,
        )
        .replace(
          '#include <normal_fragment_maps>',
          isFarOuter
            ? '#include <normal_fragment_maps>'
            : /* glsl */ `
          #include <normal_fragment_maps>
          float wbDistFade = smoothstep(520.0, 120.0, length(vViewPosition));
          if (wbDistFade > 0.004) {
            vec3 wbPosDx = dFdx(-vViewPosition);
            vec3 wbPosDy = dFdy(-vViewPosition);
            vec3 wbR1 = cross(wbPosDy, normal);
            vec3 wbR2 = cross(normal, wbPosDx);
            float wbDet = dot(wbPosDx, wbR1);
            if (abs(wbDet) > 1e-6) {
              float wbDhx = dFdx(wbSplatBump);
              float wbDhy = dFdy(wbSplatBump);
              vec3 wbSurfGrad = sign(wbDet) * (wbDhx * wbR1 + wbDhy * wbR2);
              normal = normalize(abs(wbDet) * normal - (0.32 + 0.90 * wbSplatRock) * wbDistFade * wbSurfGrad);
            }
          }
          `,
        );
    };
  };

  // Textured natural soil-and-gravel shoulder embankment blending road smoothly into hillsides
  const bedPositions: number[] = [];
  const bedUVs: number[] = [];
  const bedColors: number[] = [];
  const bedIndices: number[] = [];
  const bedHalfW = halfRoadWidth + shoulderW + 1.6;
  const vergeW = bedHalfW + 12.5;
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const s = trackSamples[i % SAMPLE_COUNT];
    const b = Math.sin(s.bank) * halfRoadWidth;
    const vU = (i / SAMPLE_COUNT) * 65;
    const edgeWaveL = (fbm(s.x * 0.03 + 1.2, s.z * 0.03 - 0.8, 2) - 0.5) * 2.4;
    const edgeWaveR = (fbm(s.x * 0.03 - 2.1, s.z * 0.03 + 1.7, 2) - 0.5) * 2.4;
    bedPositions.push(
      s.x - s.rx * bedHalfW, s.y - 0.16 - b, s.z - s.rz * bedHalfW,
      s.x + s.rx * bedHalfW, s.y - 0.16 + b, s.z + s.rz * bedHalfW,
      s.x - s.rx * (vergeW + edgeWaveL), s.y - 4.8, s.z - s.rz * (vergeW + edgeWaveL),
      s.x + s.rx * (vergeW + edgeWaveR), s.y - 4.8, s.z + s.rz * (vergeW + edgeWaveR),
    );
    bedUVs.push(0, vU, 1, vU, -0.9, vU, 1.9, vU);
    // Natural gravel shoulders -> rich organic roadside green-earth slopes
    bedColors.push(
      0.34, 0.32, 0.28,
      0.34, 0.32, 0.28,
      0.20, 0.25, 0.14,
      0.20, 0.25, 0.14,
    );
    if (i < SAMPLE_COUNT) {
      const o = i * 4;
      const n = o + 4;
      bedIndices.push(o, o + 1, n, o + 1, n + 1, n);
      bedIndices.push(o + 2, o, n + 2, o, n, n + 2);
      bedIndices.push(o + 1, o + 3, n + 1, o + 3, n + 3, n + 1);
    }
  }
  const bedGeo = regGeo(new THREE.BufferGeometry());
  bedGeo.setAttribute('position', new THREE.Float32BufferAttribute(bedPositions, 3));
  bedGeo.setAttribute('uv', new THREE.Float32BufferAttribute(bedUVs, 2));
  bedGeo.setAttribute('color', new THREE.Float32BufferAttribute(bedColors, 3));
  bedGeo.setIndex(bedIndices);
  bedGeo.computeVertexNormals();
  const bedMat = regMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.groundDetailMap,
      normalMap: textures.groundDetailNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: textures.groundDetailRoughness,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.02,
      side: THREE.DoubleSide,
    }),
  );
  applyTerrainWorldSplat(bedMat, 'bed-splat-v1', { soilBias: 0.38, rockSlopeStart: 0.22, rockSlopeEnd: 0.48, scale: 0.065 });
  const bedMesh = new THREE.Mesh(bedGeo, bedMat);
  bedMesh.receiveShadow = true;
  group.add(bedMesh);

  if (curbPositions.length > 0) {
    const curbGeo = regGeo(new THREE.BufferGeometry());
    curbGeo.setAttribute('position', new THREE.Float32BufferAttribute(curbPositions, 3));
    curbGeo.setAttribute('uv', new THREE.Float32BufferAttribute(curbUVs, 2));
    curbGeo.setIndex(curbIndices);
    curbGeo.computeVertexNormals();
    const curbMat = regMat(
      new THREE.MeshStandardMaterial({
        map: textures.curbMap,
        roughness: 0.72,
        metalness: 0.05,
        polygonOffset: true,
        polygonOffsetFactor: -2,
      }),
    );
    const curbMesh = new THREE.Mesh(curbGeo, curbMat);
    curbMesh.castShadow = true;
    curbMesh.receiveShadow = true;
    group.add(curbMesh);
  }

  const railGeo = regGeo(new THREE.BufferGeometry());
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPositions, 3));
  railGeo.setAttribute('uv', new THREE.Float32BufferAttribute(railUVs, 2));
  railGeo.setIndex(railIndices);
  railGeo.computeVertexNormals();
  const railMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xb7c0ca,
      map: textures.brushedMetalMap,
      normalMap: textures.brushedMetalNormal,
      normalScale: new THREE.Vector2(0.45, 0.45),
      roughnessMap: textures.brushedMetalRoughness,
      metalness: 0.76,
      roughness: 0.44,
      envMapIntensity: 0.52,
      side: THREE.DoubleSide,
    }),
  );
  const railMesh = new THREE.Mesh(railGeo, railMat);
  railMesh.castShadow = true;
  railMesh.receiveShadow = true;
  group.add(railMesh);

  // Guardrail H-beam posts, stand-off spacer blocks & top-mounted amber reflectors (zero rail clipping)
  const postStep = 4;
  const postCount = Math.floor(SAMPLE_COUNT / postStep) * 2;
  const postGeo = regGeo(new THREE.BoxGeometry(0.11, 1.55, 0.12));
  const spacerGeo = regGeo(new THREE.BoxGeometry(0.10, 0.24, 0.10));
  const postMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x525862, metalness: 0.58, roughness: 0.54, envMapIntensity: 0.35 }),
  );
  const postInst = new THREE.InstancedMesh(postGeo, postMat, postCount);
  const spacerInst = new THREE.InstancedMesh(spacerGeo, postMat, postCount);

  const reflectorGeo = regGeo(new THREE.BoxGeometry(0.08, 0.12, 0.05));
  const reflectorMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffaa00,
      emissive: new THREE.Color(0xff8800),
      emissiveIntensity: 0.90,
      roughness: 0.22,
    }),
  );
  const reflectorInst = new THREE.InstancedMesh(reflectorGeo, reflectorMat, postCount);

  const dummy = new THREE.Object3D();
  let pIdx = 0;
  for (let i = 0; i < SAMPLE_COUNT; i += postStep) {
    const s = trackSamples[i];
    for (const side of [-1, 1]) {
      const dist = halfRoadWidth + shoulderW + 0.11;
      const b = Math.sin(s.bank) * halfRoadWidth * side;
      const yaw = Math.atan2(s.tx, s.tz);
      dummy.position.set(s.x + s.rx * side * dist, s.y + b + 0.18, s.z + s.rz * side * dist);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postInst.setMatrixAt(pIdx, dummy.matrix);

      dummy.position.set(s.x + s.rx * side * (dist - 0.07), s.y + b + 0.70, s.z + s.rz * side * (dist - 0.07));
      dummy.updateMatrix();
      spacerInst.setMatrixAt(pIdx, dummy.matrix);

      dummy.position.set(
        s.x + s.rx * side * (dist - 0.05),
        s.y + b + 0.95,
        s.z + s.rz * side * (dist - 0.05),
      );
      dummy.updateMatrix();
      reflectorInst.setMatrixAt(pIdx, dummy.matrix);
      pIdx++;
    }
  }
  postInst.count = pIdx;
  spacerInst.count = pIdx;
  reflectorInst.count = pIdx;
  postInst.instanceMatrix.needsUpdate = true;
  spacerInst.instanceMatrix.needsUpdate = true;
  reflectorInst.instanceMatrix.needsUpdate = true;
  postInst.computeBoundingSphere();
  spacerInst.computeBoundingSphere();
  reflectorInst.computeBoundingSphere();
  group.add(postInst, spacerInst, reflectorInst);

  // === 3. Lake Kawaguchiko Basin (Expanded panoramic mirror lake reflecting Mount Fuji!) ===
  const lakeCenter = new THREE.Vector3(-25, -1.6, -575);
  const lakeWidth = 1520;
  const lakeDepth = 610;

  const roadSpatialGrid: Map<string, TrackSample[]> = new Map();
  const CELL = 48;
  for (let i = 0; i < SAMPLE_COUNT; i++) {
    const s = trackSamples[i];
    const gx = Math.floor(s.x / CELL);
    const gz = Math.floor(s.z / CELL);
    const key = `${gx},${gz}`;
    if (!roadSpatialGrid.has(key)) roadSpatialGrid.set(key, []);
    roadSpatialGrid.get(key)!.push(s);
  }

  const rawTerrainHeight = (x: number, z: number): number => {
    const distFromCenter = Math.hypot(x - 10, z - 80);
    const valleyMask = smoothstep(145, 520, distFromCenter);

    // Rich multi-scale ridged alpine terrain with realistic valleys and strata
    const macro = ridgedFBM(x * 0.0017 + 3.2, z * 0.0017 - 1.9, 5);
    const mid = ridgedFBM(x * 0.0058 + 1.4, z * 0.0058 + 4.1, 4);
    const fine = fbm(x * 0.018 + 7.3, z * 0.018 - 2.6, 3);
    let h = -2.2 + valleyMask * (macro * 142 + mid * 34 + (fine - 0.5) * 9);

    // Keep northern sightline toward Lake Kawaguchiko & Mount Fuji majestically open!
    const fujiCorridorX = smoothstep(380, 820, Math.abs(x + 25));
    const lakeZone = smoothstep(-215, -360, z);
    if (z < -215) {
      const openScale = THREE.MathUtils.lerp(1.0, 0.14 + fujiCorridorX * 0.86, lakeZone);
      h = -2.8 + openScale * (macro * 135 + mid * 28 + (fine - 0.5) * 8);
    }

    // Smoothly carve lake basin beneath Lake Kawaguchiko water plane
    const ldx = (x - lakeCenter.x) / (lakeWidth * 0.49);
    const ldz = (z - lakeCenter.z) / (lakeDepth * 0.48);
    const lDist = Math.hypot(ldx, ldz);
    if (lDist < 1.16) {
      const depress = 1 - smoothstep(0.64, 1.16, lDist);
      h = THREE.MathUtils.lerp(h, -11.0, depress);
    }

    // Ensure a crisp, dry wooded far-shore ridge sits right along the northern edge separating lake & Fuji mist
    if (z < -835 && z > -1090) {
      const shoreBelt = Math.exp(-(((z + 915) / 68) ** 2));
      const shoreRoll = 6.5 + fbm(x * 0.0042 + 2.1, z * 0.0042, 3) * 18;
      const sideLift = smoothstep(320, 760, Math.abs(x + 25)) * 26;
      const targetShore = shoreRoll + sideLift;
      h = THREE.MathUtils.lerp(h, Math.max(h, targetShore), smoothstep(-835, -885, z));
    }

    return h;
  };

  const queryClosestRoad = (x: number, z: number) => {
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    let minD = 9999;
    let roadY = 0;
    let roadBank = 0;
    for (let dx = -2; dx <= 2; dx++) {
      for (let dz = -2; dz <= 2; dz++) {
        const list = roadSpatialGrid.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const s = list[k];
          const d = Math.hypot(x - s.x, z - s.z);
          if (d < minD) {
            minD = d;
            roadY = s.y;
            roadBank = Math.abs(Math.sin(s.bank) * halfRoadWidth);
          }
        }
      }
    }
    return { minD, roadY, roadBank };
  };

  const terrainHeightAt = (x: number, z: number): number => {
    let h = rawTerrainHeight(x, z);
    const { minD, roadY, roadBank } = queryClosestRoad(x, z);
    if (minD < 52) {
      const floorY = roadY - 0.92 - roadBank;
      const blend = 1 - smoothstep(15.2, 52, minD);
      h = THREE.MathUtils.lerp(h, floorY, blend);
    }
    return h;
  };

  // === 4. High-Detail Inner Valley Terrain (Multi-Biome Splatting + AO + Sharp Relief) ===
  const terrainSize = 2600;
  const terrainSegs = isSoftwareGl ? 128 : 224;
  const terrainZOffset = -60;
  const terrainHalf = terrainSize * 0.5;
  const terrainCell = terrainSize / terrainSegs;
  const tRow = terrainSegs + 1;
  const tGeo = regGeo(new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs));
  tGeo.rotateX(-Math.PI / 2);
  const tPos = tGeo.attributes.position as THREE.BufferAttribute;

  // Cache road distance per vertex so the post-mesh triangle safety pass skips ~98% of lookups!
  const vMinD = new Float32Array(tPos.count);
  const vRoadY = new Float32Array(tPos.count);
  const vRoadBank = new Float32Array(tPos.count);

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vz = tPos.getZ(i) + terrainZOffset;
    const { minD, roadY, roadBank } = queryClosestRoad(vx, vz);
    vMinD[i] = minD;
    vRoadY[i] = roadY;
    vRoadBank[i] = roadBank;
    let vy = rawTerrainHeight(vx, vz);
    if (minD < 52) {
      const floorY = roadY - 0.92 - roadBank;
      const blend = 1 - smoothstep(15.2, 52, minD);
      vy = THREE.MathUtils.lerp(vy, floorY, blend);
    }
    tPos.setXYZ(i, vx, vy, vz);
  }

  // Exact post-mesh triangle-level road corridor safety pass (fast cached lookup!):
  // guarantees ZERO terrain triangles ever poke above asphalt or shoulder anywhere around the 2.0 km loop!
  const tIdxAttr = tGeo.getIndex()!;
  const safeClearance = halfRoadWidth + shoulderW + 2.2;
  const nearThresh = safeClearance + terrainCell * 1.45;
  const vSafe = (vi: number) => {
    if (vMinD[vi] < nearThresh) {
      const maxAllowed = vRoadY[vi] - 0.52 - vRoadBank[vi];
      if (tPos.getY(vi) > maxAllowed) {
        tPos.setY(vi, maxAllowed);
      }
    }
  };
  for (let k = 0; k < tIdxAttr.count; k += 3) {
    const ia = tIdxAttr.getX(k);
    const ib = tIdxAttr.getX(k + 1);
    const ic = tIdxAttr.getX(k + 2);
    if (vMinD[ia] > nearThresh && vMinD[ib] > nearThresh && vMinD[ic] > nearThresh) continue;
    const ax = tPos.getX(ia), az = tPos.getZ(ia);
    const bx = tPos.getX(ib), bz = tPos.getZ(ib);
    const cx = tPos.getX(ic), cz = tPos.getZ(ic);
    const midX = (ax + bx + cx) / 3;
    const midZ = (az + bz + cz) / 3;
    const roadY = Math.min(vRoadY[ia], vRoadY[ib], vRoadY[ic]);
    const roadBank = Math.max(vRoadBank[ia], vRoadBank[ib], vRoadBank[ic]);
    const maxY = Math.max(tPos.getY(ia), tPos.getY(ib), tPos.getY(ic));
    if (maxY <= roadY - 0.52 - roadBank) continue;
    const pts = [
      [ax, az],
      [bx, bz],
      [cx, cz],
      [(ax + bx) * 0.5, (az + bz) * 0.5],
      [(bx + cx) * 0.5, (bz + cz) * 0.5],
      [(cx + ax) * 0.5, (cz + az) * 0.5],
      [midX, midZ],
    ];
    for (const [px, pz] of pts) {
      if (queryClosestRoad(px, pz).minD < safeClearance) {
        vSafe(ia);
        vSafe(ib);
        vSafe(ic);
        break;
      }
    }
  }
  tGeo.computeVertexNormals();

  // Exact barycentric height sampler reading straight from finalized rendered terrain triangles (matches GPU 1:1!)
  const sampleRenderedTerrainY = (x: number, z: number): number => {
    const fx = (x + terrainHalf) / terrainCell;
    const fz = (z - terrainZOffset + terrainHalf) / terrainCell;
    if (fx < 0 || fx >= terrainSegs || fz < 0 || fz >= terrainSegs) {
      return rawTerrainHeight(x, z);
    }
    const ix = Math.floor(fx);
    const iz = Math.floor(fz);
    const u = fx - ix;
    const v = fz - iz;
    const ia = iz * tRow + ix;
    const ib = (iz + 1) * tRow + ix;
    const ic = (iz + 1) * tRow + ix + 1;
    const id = iz * tRow + ix + 1;
    const ya = tPos.getY(ia);
    const yb = tPos.getY(ib);
    const yc = tPos.getY(ic);
    const yd = tPos.getY(id);
    if (u + v <= 1) {
      return ya + (yd - ya) * u + (yb - ya) * v;
    }
    return yc + (yb - yc) * (1 - u) + (yd - yc) * (1 - v);
  };

  // Slope-aware minimum height across a circular object footprint (guarantees zero downhill floating!)
  const sampleMinTerrainY = (x: number, z: number, radius: number): number => {
    let minY = sampleRenderedTerrainY(x, z);
    const r = Math.max(0.25, radius);
    for (let k = 0; k < 4; k++) {
      const ang = k * Math.PI * 0.5;
      const py = sampleRenderedTerrainY(x + Math.cos(ang) * r, z + Math.sin(ang) * r);
      if (py < minY) minY = py;
    }
    return minY;
  };

  const tNorm = tGeo.attributes.normal as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vy = tPos.getY(i);
    const vz = tPos.getZ(i);
    const ny = Math.max(0, tNorm.getY(i));
    const slope = 1 - ny;

    const patch = fbm(vx * 0.0085 + 2.4, vz * 0.0085 - 1.1, 3);
    const dryM = smoothstep(0.42, 0.78, fbm(vx * 0.015 - 3.1, vz * 0.015 + 2.2, 2));
    const n = hash2(vx * 0.13, vz * 0.13) * 0.04 - 0.02;

    if (vy < -0.6) {
      tmpColor.setRGB(0.23 + n, 0.22 + n, 0.20 + n); // dark volcanic gravel lakeshore
    } else if (vy < 20) {
      const grassMix = smoothstep(0.28, 0.72, patch);
      let cr = THREE.MathUtils.lerp(0.15, 0.23, grassMix) + dryM * 0.05 + n;
      let cg = THREE.MathUtils.lerp(0.22, 0.27, grassMix) + dryM * 0.01 + n;
      let cb = THREE.MathUtils.lerp(0.10, 0.13, grassMix) - dryM * 0.01 + n;
      tmpColor.setRGB(cr, cg, cb);
    } else if (vy < 64) {
      const t = (vy - 20) / 44;
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.16, 0.26, t) + n,
        THREE.MathUtils.lerp(0.22, 0.26, t) + n,
        THREE.MathUtils.lerp(0.11, 0.21, t) + n,
      );
    } else {
      const t = Math.min(1, (vy - 64) / 56);
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.26, 0.44, t) + n,
        THREE.MathUtils.lerp(0.26, 0.45, t) + n,
        THREE.MathUtils.lerp(0.23, 0.47, t) + n,
      );
    }

    // Steep slope reveals basalt & volcanic soil neutral tones (so world-space rock texture shines cleanly)
    const rockBlend = smoothstep(0.15, 0.38, slope);
    if (rockBlend > 0.001) {
      const soilPatch = smoothstep(0.35, 0.72, patch);
      const rr = THREE.MathUtils.lerp(0.27, 0.32, soilPatch) + n;
      const rg = THREE.MathUtils.lerp(0.26, 0.27, soilPatch) + n;
      const rb = THREE.MathUtils.lerp(0.25, 0.24, soilPatch) + n;
      tmpColor.r = THREE.MathUtils.lerp(tmpColor.r, rr, rockBlend);
      tmpColor.g = THREE.MathUtils.lerp(tmpColor.g, rg, rockBlend);
      tmpColor.b = THREE.MathUtils.lerp(tmpColor.b, rb, rockBlend);
    }

    const ao = THREE.MathUtils.clamp(0.70 + (vy + 4) * 0.007 + ny * 0.24, 0.64, 0.99);
    tColors[i * 3] = THREE.MathUtils.clamp(tmpColor.r * ao, 0, 1);
    tColors[i * 3 + 1] = THREE.MathUtils.clamp(tmpColor.g * ao, 0, 1);
    tColors[i * 3 + 2] = THREE.MathUtils.clamp(tmpColor.b * ao, 0, 1);
  }
  tGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));

  const terrainMat = regMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.groundDetailMap,
      normalMap: textures.groundDetailNormal,
      normalScale: new THREE.Vector2(1.22, 1.22),
      roughnessMap: textures.groundDetailRoughness,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.02,
    }),
  );
  applyTerrainWorldSplat(terrainMat, 'terrain-splat-v1', { soilBias: 0.08, rockSlopeStart: 0.16, rockSlopeEnd: 0.40, scale: 0.048 });
  const terrainMesh = new THREE.Mesh(tGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // === 4b. High-Resolution Multi-Layered 360° Distant Mountain Ranges (craggy ridges, valleys & alpine horizons) ===
  const ringSegsAng = isSoftwareGl ? 128 : 220;
  const ringSegsRad = isSoftwareGl ? 22 : 36;
  const ringInner = 840;
  const ringOuter = 2980;
  const rVerts: number[] = [];
  const rUvs: number[] = [];
  const rColors: number[] = [];
  const rIndices: number[] = [];

  for (let ir = 0; ir <= ringSegsRad; ir++) {
    const t = ir / ringSegsRad;
    const rad = THREE.MathUtils.lerp(ringInner, ringOuter, Math.pow(t, 1.18));
    const envelope = Math.sin(Math.pow(t, 0.72) * Math.PI);

    for (let ia = 0; ia <= ringSegsAng; ia++) {
      const u = ia / ringSegsAng;
      const ang = u * Math.PI * 2;
      const x = Math.cos(ang) * rad - 25;
      const z = Math.sin(ang) * rad - 260;

      // Domain-warped multi-octave ridgeline + erosion gullies + valley saddles
      const wx = x + (fbm(x * 0.0011 + 1.3, z * 0.0011 - 2.2, 3) - 0.5) * 190;
      const wz = z + (fbm(x * 0.0011 - 2.7, z * 0.0011 + 1.6, 3) - 0.5) * 190;
      const ridge1 = ridgedFBM(wx * 0.00115 + 5.2, wz * 0.00115 - 3.1, 5);
      const ridge2 = ridgedFBM(wx * 0.0029 - 1.7, wz * 0.0029 + 2.4, 4);
      const gully = ridgedFBM(wx * 0.0072 + 0.9, wz * 0.0072 - 1.4, 3);
      let h = -20 + envelope * (ridge1 * 245 + ridge2 * 76 + (gully - 0.5) * 26);

      // Keep Mount Fuji sightline majestically framed by Misaka & Tanzawa foothill ridges
      const dxFuji = Math.abs(x + 40);
      const isNorth = z < -420;
      if (isNorth) {
        const fujiMask = 1 - smoothstep(180, 920, dxFuji);
        const sideRidges = smoothstep(520, 1450, dxFuji);
        const baseRidge = 30 + ridge1 * 126 + ridge2 * 44 + (gully - 0.5) * 18;
        h = -20 + envelope * THREE.MathUtils.lerp(baseRidge, 40 + ridge2 * 56, fujiMask);
        if (x > 250) {
          h += sideRidges * envelope * (42 + ridge1 * 54);
        }
      }

      rVerts.push(x, h, z);
      rUvs.push(u * 20, t * 6);

      // Natural forested foothill green -> exposed craggy basalt -> atmospheric alpine slate & high snow dust
      const distFactor = smoothstep(0.08, 0.92, t);
      const forestMask = 1 - smoothstep(46, 125, h);
      const highDust = smoothstep(155, 245, h) * 0.42;
      let cr = THREE.MathUtils.lerp(0.22, 0.34, distFactor);
      let cg = THREE.MathUtils.lerp(0.25, 0.38, distFactor);
      let cb = THREE.MathUtils.lerp(0.24, 0.47, distFactor);
      // Lower slopes carry deep cedar-forest tones
      cr = THREE.MathUtils.lerp(cr, 0.14, forestMask * 0.72);
      cg = THREE.MathUtils.lerp(cg, 0.21, forestMask * 0.72);
      cb = THREE.MathUtils.lerp(cb, 0.14, forestMask * 0.72);
      // Subtle high ridge frost/snow dusting on distant tallest alps
      cr = THREE.MathUtils.lerp(cr, 0.68, highDust);
      cg = THREE.MathUtils.lerp(cg, 0.72, highDust);
      cb = THREE.MathUtils.lerp(cb, 0.79, highDust);
      rColors.push(cr, cg, cb);
    }
  }

  const rRow = ringSegsAng + 1;
  for (let ir = 0; ir < ringSegsRad; ir++) {
    for (let ia = 0; ia < ringSegsAng; ia++) {
      const a = ir * rRow + ia;
      const b = a + 1;
      const c = a + rRow;
      const d = c + 1;
      rIndices.push(a, b, c, b, d, c);
    }
  }
  const outerGeo = regGeo(new THREE.BufferGeometry());
  outerGeo.setAttribute('position', new THREE.Float32BufferAttribute(rVerts, 3));
  outerGeo.setAttribute('uv', new THREE.Float32BufferAttribute(rUvs, 2));
  outerGeo.setAttribute('color', new THREE.Float32BufferAttribute(rColors, 3));
  outerGeo.setIndex(rIndices);
  outerGeo.computeVertexNormals();

  const outerMat = regMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.rockMap,
      normalMap: textures.rockNormal,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: textures.rockRoughness,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );
  applyTerrainWorldSplat(outerMat, 'outer-mountain-splat-v2', { soilBias: 0.12, rockSlopeStart: 0.12, rockSlopeEnd: 0.30, scale: 0.022, isFarOuter: true });
  const outerMountains = new THREE.Mesh(outerGeo, outerMat);
  group.add(outerMountains);

  // === 5. Photorealistic Remodeled Mount Fuji Stratovolcano (3D Caldera Rim, Erosion Gullies & Natural Wind-Drifted Snow) ===
  const fillFujiRows = (
    data: Uint8ClampedArray,
    nData: Uint8ClampedArray,
    rData: Uint8ClampedArray,
    w: number,
    h: number,
    cosArr: Float32Array,
    sinArr: Float32Array,
    yStart: number,
    yEnd: number,
  ) => {
    const hMinus = h - 1;
    // Height grid row cache for crisp Sobel normal calculation across adjacent pixels
    const rowH = new Float32Array(w);
    const prevRowH = new Float32Array(w);

    for (let iy = yStart; iy < yEnd; iy++) {
      const v = 1 - iy / hMinus; // 0 = base skirt, ~0.955 = crater rim, 1.0 = caldera bowl floor
      const isCaldera = smoothstep(0.955, 0.995, v);
      const ribTop = 1 - smoothstep(0.91, 0.97, v);
      const rowOff = iy * w;

      for (let ix = 0; ix < w; ix++) {
        const ca = cosArr[ix];
        const sa = sinArr[ix];

        // Domain-warped 3D cylindrical noise — zero periodic sin() stripes!
        const warpX = (fbm(ca * 2.2 + 0.7, sa * 2.2 - 1.1 + v * 1.4, 3) - 0.5) * 0.42;
        const warpY = (fbm(ca * 2.2 - 1.9, sa * 2.2 + 2.3 + v * 1.4, 3) - 0.5) * 0.42;
        const wca = ca + warpX;
        const wsa = sa + warpY;

        // Multi-scale volcanic erosion gullies & sharp basalt ribs descending down slopes
        const g1 = ridgedFBM(wca * 5.8 + 1.4, wsa * 5.8 + v * 0.65, 5);
        const g2 = ridgedFBM(wca * 16.5 - 2.3, wsa * 16.5 + v * 1.45, 4);
        const g3 = ridgedFBM(wca * 38.0 + 4.1, wsa * 38.0 + v * 3.1, 3);
        const fine = valueNoise(ca * 58.0 + 7.1, sa * 58.0 + v * 20.0);
        const canopyTex = fbm(ca * 44.0 - 1.9, sa * 44.0 + v * 34.0, 3);
        const gully = g1 * 0.46 + g2 * 0.32 + g3 * 0.15 + fine * 0.07;

        // Natural non-periodic snow-line modulation (wind-driven leeward bias + deep gully snow tongues)
        const snowMacro = fbm(ca * 2.4 + 3.1, sa * 2.4 - 1.8, 3);
        const snowMedium = fbm(wca * 7.2 - 0.6, wsa * 7.2 + 2.4, 3);
        const windDrift = (ca * 0.035 - sa * 0.025); // gentle prevailing NW wind snow drift
        // Convex ribs shed snow higher (~0.76); concave erosion gullies trap snow tongues lower (~0.56)
        const gullyDepression = (0.50 - gully) * 0.28;
        const snowLine = 0.64 + windDrift + (snowMacro - 0.5) * 0.13 + (snowMedium - 0.5) * 0.08 + gullyDepression;
        const snowMask = smoothstep(snowLine - 0.022, snowLine + 0.028, v);

        // Exposed sharp volcanic basalt ridges poking through upper snowpack
        const ribExposure =
          smoothstep(0.56, 0.84, g2) *
          smoothstep(0.50, 0.80, g1) *
          ribTop *
          0.90;
        const dustMask = smoothstep(snowLine - 0.08, snowLine + 0.01, v) * (1 - gully) * 0.38;
        const finalSnow = Math.max(0, Math.min(1, snowMask * (1 - ribExposure * 0.84) + dustMask * (1 - snowMask)));

        // Barren volcanic scoria & weathered basalt cone rock (charcoal, warm rust-ochre, grey ash)
        const rockWarm = valueNoise(wca * 9.0 + 3.0, wsa * 9.0 + v * 4.8);
        const scoria = fbm(wca * 14.0 - 2.0, wsa * 14.0 + v * 8.0, 2);
        let r = 64 + gully * 30 + rockWarm * 18 + scoria * 14;
        let g = 58 + gully * 26 + rockWarm * 13 + scoria * 10;
        let b = 57 + gully * 24 + rockWarm * 10 + scoria * 9;

        // Ragged organic treeline forest belt (Aokigahara / base conifer canopy breaking up into scoria!)
        const forestEdge = 0.42 + (snowMacro - 0.5) * 0.09 + (g1 - 0.5) * 0.09 + (canopyTex - 0.5) * 0.04;
        const forestMask = 1 - smoothstep(forestEdge - 0.10, forestEdge + 0.04, v);
        r = r + (36 + canopyTex * 20 + fine * 8 - r) * forestMask;
        g = g + (52 + canopyTex * 23 + fine * 9 - g) * forestMask;
        b = b + (36 + canopyTex * 14 + fine * 7 - b) * forestMask;

        // Subtle dry alpine shrub / volcanic talus skirt right at base
        const foothillMask = (1 - smoothstep(0.05, 0.20 + (canopyTex - 0.5) * 0.06, v)) * 0.55;
        r = r + (66 + canopyTex * 22 - r) * foothillMask;
        g = g + (62 + canopyTex * 19 - g) * foothillMask;
        b = b + (48 + canopyTex * 13 - b) * foothillMask;

        // Natural snow lighting & cool blue crevice ambient occlusion (never flat bright white paint)
        const creaseAO = 1 - gully;
        const snowR = 232 - creaseAO * 64 - fine * 10;
        const snowG = 237 - creaseAO * 52 - fine * 8;
        const snowB = 244 - creaseAO * 24 - fine * 4;
        r = r + (snowR - r) * finalSnow;
        g = g + (snowG - g) * finalSnow;
        b = b + (snowB - b) * finalSnow;

        // Darken inner caldera bowl realistically as depth increases
        const calderaShade = 1.0 - isCaldera * 0.42;
        const creaseShade = (0.76 + gully * 0.32) * calderaShade;

        const idx = (rowOff + ix) << 2;
        data[idx] = Math.min(255, Math.max(0, r * creaseShade));
        data[idx + 1] = Math.min(255, Math.max(0, g * creaseShade));
        data[idx + 2] = Math.min(255, Math.max(0, b * creaseShade));
        data[idx + 3] = 255;

        // Roughness map: snow is matte-satiny (~202), scoria/rock & forest ultra-matte (~244)
        const roughByte = Math.min(250, Math.max(185, (244 - finalSnow * 42 + creaseAO * 12) | 0));
        rData[idx] = roughByte;
        rData[idx + 1] = roughByte;
        rData[idx + 2] = roughByte;
        rData[idx + 3] = 255;

        // Height value for real tangent-space normal generation
        rowH[ix] = gully * 0.78 + canopyTex * forestMask * 0.22;
      }

      // Compute clean normal vectors for row iy
      if (iy === yStart) prevRowH.set(rowH);
      for (let ix = 0; ix < w; ix++) {
        const ixL = ix === 0 ? w - 1 : ix - 1;
        const ixR = ix === w - 1 ? 0 : ix + 1;
        const dX = (rowH[ixR] - rowH[ixL]) * 6.4;
        const dY = (rowH[ix] - prevRowH[ix]) * 6.4;
        const inv = 1 / Math.hypot(dX, dY, 1.0);
        const idx = (rowOff + ix) << 2;
        nData[idx] = Math.min(255, Math.max(0, ((-dX * inv) * 0.5 + 0.5) * 255)) | 0;
        nData[idx + 1] = Math.min(255, Math.max(0, ((-dY * inv) * 0.5 + 0.5) * 255)) | 0;
        nData[idx + 2] = Math.min(255, Math.max(0, ((inv) * 0.5 + 0.5) * 255)) | 0;
        nData[idx + 3] = 255;
      }
      prevRowH.set(rowH);
    }
  };

  const makeFujiTrigTables = (w: number) => {
    const cosArr = new Float32Array(w);
    const sinArr = new Float32Array(w);
    for (let ix = 0; ix < w; ix++) {
      const ang = (ix / w) * Math.PI * 2;
      cosArr[ix] = Math.cos(ang);
      sinArr[ix] = Math.sin(ang);
    }
    return { cosArr, sinArr };
  };

  const buildFujiTexturesAt = (w: number, h: number) => {
    const cCol = document.createElement('canvas');
    cCol.width = w;
    cCol.height = h;
    const ctx = cCol.getContext('2d')!;
    const cNorm = document.createElement('canvas');
    cNorm.width = w;
    cNorm.height = h;
    const nCtx = cNorm.getContext('2d')!;
    const cRough = document.createElement('canvas');
    cRough.width = w;
    cRough.height = h;
    const rCtx = cRough.getContext('2d')!;

    const img = ctx.createImageData(w, h);
    const nImg = nCtx.createImageData(w, h);
    const rImg = rCtx.createImageData(w, h);
    const trig = makeFujiTrigTables(w);
    fillFujiRows(img.data, nImg.data, rImg.data, w, h, trig.cosArr, trig.sinArr, 0, h);
    ctx.putImageData(img, 0, 0);
    nCtx.putImageData(nImg, 0, 0);
    rCtx.putImageData(rImg, 0, 0);

    const colTex = new THREE.CanvasTexture(cCol);
    colTex.colorSpace = THREE.SRGBColorSpace;
    colTex.wrapS = THREE.RepeatWrapping;
    colTex.wrapT = THREE.ClampToEdgeWrapping;
    colTex.anisotropy = worldAniso;

    const normTex = new THREE.CanvasTexture(cNorm);
    normTex.wrapS = THREE.RepeatWrapping;
    normTex.wrapT = THREE.ClampToEdgeWrapping;
    normTex.anisotropy = worldAniso;

    const roughTex = new THREE.CanvasTexture(cRough);
    roughTex.wrapS = THREE.RepeatWrapping;
    roughTex.wrapT = THREE.ClampToEdgeWrapping;
    roughTex.anisotropy = worldAniso;

    disposables.push(colTex, normTex, roughTex);
    return { colTex, normTex, roughTex };
  };

  // Instant first-frame Mount Fuji texture (~50ms); upgraded smoothly in background to full 1024×512/2048×1024!
  const { colTex: fujiMap, normTex: fujiNorm, roughTex: fujiRough } = buildFujiTexturesAt(512, 256);

  const fujiPeakPos = new THREE.Vector3(-40, 481, -1420);
  const fujiGroup = new THREE.Group();
  fujiGroup.position.set(fujiPeakPos.x, -24, fujiPeakPos.z);

  const fujiSegsR = isSoftwareGl ? 128 : 204;
  const fujiSegsH = isSoftwareGl ? 76 : 124;
  const craterR = 94;
  const fujiRadius = 1260;
  const fujiHeight = 508;
  const fujiGeo = regGeo(new THREE.BufferGeometry());
  const fVerts: number[] = [];
  const fUvs: number[] = [];
  const fIndices: number[] = [];

  for (let ih = 0; ih <= fujiSegsH; ih++) {
    const t = ih / fujiSegsH; // 0..0.955 exterior slope -> 0.955..1.000 sculpted 3D caldera bowl!
    const slopeT = Math.min(1.0, t / 0.955);
    const bowlT = t > 0.955 ? (t - 0.955) / 0.045 : 0;

    // Authentic broad concave stratovolcano skirt flaring naturally into valley floor
    const radiusBase =
      t <= 0.955
        ? craterR + (fujiRadius - craterR) * Math.pow(1 - slopeT, 1.58)
        : THREE.MathUtils.lerp(craterR, 8, Math.pow(bowlT, 0.85));

    const yBase =
      t <= 0.955
        ? slopeT * fujiHeight
        : fujiHeight - Math.sin(bowlT * Math.PI * 0.5) * 34;

    for (let ir = 0; ir <= fujiSegsR; ir++) {
      const u = ir / fujiSegsR;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      // Subtle natural asymmetry + carved radial basalt gullies & ridges (matching Fuji texture!)
      const asym = (fbm(ca * 1.4 + 0.8, sa * 1.4 - 0.5, 3) - 0.5) * 46 * (1 - slopeT * 0.72);
      const g1 = ridgedFBM(ca * 5.8 + 1.4, sa * 5.8 + slopeT * 0.65, 4);
      const g2 = ridgedFBM(ca * 16.5 - 2.3, sa * 16.5 + slopeT * 1.45, 3);
      const disp = ((g1 - 0.5) * 46 + (g2 - 0.5) * 18) * Math.sin(slopeT * Math.PI * 0.92) * (1 - bowlT);

      // Authentic Hoei flank eruption ridge & subtle crater scar on SE shoulder
      const hoeiBulge =
        Math.exp(-(((ang - 0.65) ** 2) * 8.0)) *
        Math.exp(-(((slopeT - 0.42) ** 2) * 20)) *
        76 *
        (1 - bowlT);

      const r = t <= 0.955 ? Math.max(craterR - 6, radiusBase + asym + disp + hoeiBulge) : radiusBase;
      const x = ca * r;
      const z = sa * r;

      // Natural uneven Kengamine summit rim peaks & jagged crater edge
      const rimNoise = fbm(ca * 3.2 + 1.1, sa * 3.2 - 0.7, 3) - 0.5;
      const craterRim =
        slopeT > 0.86
          ? smoothstep(0.86, 1.0, slopeT) *
            (Math.cos(ang + 2.65) * 9.5 + rimNoise * 14.0) *
            (1 - bowlT * 0.82)
          : 0;
      const y = yBase + craterRim;

      fVerts.push(x, y, z);
      fUvs.push(u, t);
    }
  }

  const fRow = fujiSegsR + 1;
  for (let ih = 0; ih < fujiSegsH; ih++) {
    for (let ir = 0; ir < fujiSegsR; ir++) {
      const a = ih * fRow + ir;
      const b = a + 1;
      const c = a + fRow;
      const d = c + 1;
      fIndices.push(a, c, b, b, c, d);
    }
  }
  fujiGeo.setAttribute('position', new THREE.Float32BufferAttribute(fVerts, 3));
  fujiGeo.setAttribute('uv', new THREE.Float32BufferAttribute(fUvs, 2));
  fujiGeo.setIndex(fIndices);
  fujiGeo.computeVertexNormals();

  const snowCapMat = regMat(
    new THREE.MeshStandardMaterial({
      map: fujiMap,
      normalMap: fujiNorm,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughnessMap: fujiRough,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.03,
      emissive: new THREE.Color(0x0b1526),
      emissiveIntensity: 0.015,
    }),
  );
  const fujiMesh = new THREE.Mesh(fujiGeo, snowCapMat);
  fujiGroup.add(fujiMesh);

  // Sculpted Volcanic Foothill Cinder Cones & Forested Ridges flanking Fuji's base apron (replaces smooth spheres!)
  const foothillSpecs: Array<[number, number, number, number, number, number]> = [
    [410, 740, 210, 62, 145, 1.3],
    [630, 610, 240, 68, 155, 2.7],
    [-460, 720, 225, 56, 150, 4.1],
    [-700, 560, 255, 74, 165, 5.4],
  ];
  for (const [hx, hz, rx, ry, rz, seed] of foothillSpecs) {
    const fSegR = isSoftwareGl ? 28 : 42;
    const fSegH = isSoftwareGl ? 14 : 22;
    const hVerts: number[] = [];
    const hUvs: number[] = [];
    const hColors: number[] = [];
    const hIndices: number[] = [];
    for (let ir = 0; ir <= fSegH; ir++) {
      const t = ir / fSegH; // 0 = base perimeter, 1 = ridge crest
      const radFrac = 1 - Math.pow(t, 0.92);
      for (let ia = 0; ia <= fSegR; ia++) {
        const u = ia / fSegR;
        const ang = u * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);
        const rid = ridgedFBM(ca * 3.4 + seed, sa * 3.4 - seed * 0.7 + t * 1.2, 4);
        const n2 = fbm(ca * 6.2 - seed, sa * 6.2 + seed, 3);
        const px = ca * rx * radFrac * (0.85 + rid * 0.30);
        const pz = sa * rz * radFrac * (0.85 + rid * 0.30);
        const py = Math.pow(Math.sin(t * Math.PI * 0.5), 1.15) * ry * (0.76 + rid * 0.38) + (n2 - 0.5) * 8 * Math.sin(t * Math.PI);
        hVerts.push(px, py, pz);
        hUvs.push(u * 4, t * 2);
        const crestRocky = smoothstep(0.65, 0.95, rid) * smoothstep(0.4, 0.9, t);
        hColors.push(
          THREE.MathUtils.lerp(0.15, 0.27, crestRocky),
          THREE.MathUtils.lerp(0.22, 0.27, crestRocky),
          THREE.MathUtils.lerp(0.14, 0.24, crestRocky),
        );
      }
    }
    const hRow = fSegR + 1;
    for (let ir = 0; ir < fSegH; ir++) {
      for (let ia = 0; ia < fSegR; ia++) {
        const a = ir * hRow + ia;
        const b = a + 1;
        const c = a + hRow;
        const d = c + 1;
        hIndices.push(a, c, b, b, c, d);
      }
    }
    const hillGeo = regGeo(new THREE.BufferGeometry());
    hillGeo.setAttribute('position', new THREE.Float32BufferAttribute(hVerts, 3));
    hillGeo.setAttribute('uv', new THREE.Float32BufferAttribute(hUvs, 2));
    hillGeo.setAttribute('color', new THREE.Float32BufferAttribute(hColors, 3));
    hillGeo.setIndex(hIndices);
    hillGeo.computeVertexNormals();
    const hill = new THREE.Mesh(hillGeo, terrainMat);
    hill.position.set(hx, -4, hz);
    fujiGroup.add(hill);
  }

  // Soft low-altitude atmospheric valley mist band using organic fBM cloud wisps (zero sin stripes!)
  const mistMat = regMat(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(0xdce6f5) },
        uTime: { value: 0 },
        uOpacity: { value: 0.28 },
      },
      vertexShader: /* glsl */ `
        varying vec2 vUv;
        void main() {
          vUv = uv;
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        uniform float uTime;
        uniform float uOpacity;
        varying vec2 vUv;
        float mHash(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float mNoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          vec2 u = f * f * (3.0 - 2.0 * f);
          return mix(
            mix(mHash(i), mHash(i + vec2(1.0, 0.0)), u.x),
            mix(mHash(i + vec2(0.0, 1.0)), mHash(i + vec2(1.0, 1.0)), u.x),
            u.y
          );
        }
        void main() {
          float ang = vUv.x * 6.2831853;
          vec2 p = vec2(cos(ang), sin(ang)) * 3.2 + vec2(uTime * 0.015, vUv.y * 4.0);
          float wisp = mNoise(p) * 0.65 + mNoise(p * 2.3) * 0.35;
          float vert = smoothstep(0.0, 0.36, vUv.y) * smoothstep(1.0, 0.35, vUv.y);
          float a = vert * smoothstep(0.28, 0.82, wisp) * uOpacity;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    }),
  );
  const mistBand = new THREE.Mesh(
    regGeo(new THREE.CylinderGeometry(565, 865, 118, 72, 1, true)),
    mistMat,
  );
  mistBand.position.y = 192;
  fujiGroup.add(mistBand);

  group.add(fujiGroup);

  // === 6. Glassy Mirror-Reflective Lake Kawaguchiko + Subtle Ripples ===
  const lakeGeo = regGeo(new THREE.CircleGeometry(lakeWidth * 0.49, 64));
  lakeGeo.scale(1, lakeDepth / lakeWidth, 1);
  let reflectorObject: THREE.Object3D | null = null;
  if (!isSoftwareGl) {
    const reflector = new Reflector(lakeGeo, {
      clipBias: 0.004,
      textureWidth: isMobile ? 384 : 512,
      textureHeight: isMobile ? 384 : 512,
      color: 0x7a96bc,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.copy(lakeCenter);
    const origReflectorRender = reflector.onBeforeRender;
    let reflFrame = 0;
    let reflReady = false;
    reflector.onBeforeRender = function (renderer, scene, camera, geometry, material, groupArg) {
      // Reuse crisp reflection texture on alternating frames (smooth 30Hz water reflection, 50% less GPU work!)
      reflFrame++;
      if (reflReady && (reflFrame & 1) === 1) return;
      reflReady = true;
      const prevShadowAuto = renderer.shadowMap.autoUpdate;
      renderer.shadowMap.autoUpdate = false;
      const len = smallDetailObjects.length;
      for (let i = 0; i < len; i++) smallDetailObjects[i].visible = false;
      origReflectorRender.call(this, renderer, scene, camera, geometry, material, groupArg);
      for (let i = 0; i < len; i++) smallDetailObjects[i].visible = true;
      renderer.shadowMap.autoUpdate = prevShadowAuto;
    };
    disposables.push({
      dispose: () => {
        reflector.dispose?.();
      },
    });
    group.add(reflector);
    reflectorObject = reflector;
  } else {
    const waterFallbackMat = regMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x2d4a6e,
        metalness: 0.85,
        roughness: 0.10,
        clearcoat: 1.0,
        clearcoatRoughness: 0.06,
        envMapIntensity: 1.35,
      }),
    );
    const lakeMesh = new THREE.Mesh(lakeGeo, waterFallbackMat);
    lakeMesh.rotation.x = -Math.PI / 2;
    lakeMesh.position.copy(lakeCenter);
    group.add(lakeMesh);
  }

  // Ultra-subtle animated water ripple sheen overlaid just above reflector for realistic water shimmer
  const rippleMat = regMat(
    new THREE.MeshBasicMaterial({
      map: textures.waterRippleMap,
      transparent: true,
      opacity: 0.18,
      depthWrite: false,
      color: 0xd8e8ff,
    }),
  );
  const rippleOverlay = new THREE.Mesh(lakeGeo, rippleMat);
  rippleOverlay.rotation.x = -Math.PI / 2;
  rippleOverlay.position.set(lakeCenter.x, lakeCenter.y + 0.08, lakeCenter.z);
  group.add(rippleOverlay);

  // === 6a. Progressive Scenery State (Island, Village, Torii, Lamps, Forests, Grass, Rocks, Ferns, Signs) ===
  // Stage 1 (sync) above renders Frame 1 instantly with full road, mountains, Fuji, lake & car.
  // Stage 2 below mounts all surrounding scenery & upgrades Fuji texture to full 2048×1024 across idle slices!
  const lampBulbMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffe4b5,
      emissive: new THREE.Color(0xffb85c),
      emissiveIntensity: 0.25,
      roughness: 0.2,
    }),
  );
  const lanternGlowMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd2a0,
      emissive: new THREE.Color(0xff8033),
      emissiveIntensity: 0.25,
      roughness: 0.3,
    }),
  );
  const houseWindowMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd290,
      emissive: new THREE.Color(0xffb45c),
      emissiveIntensity: 0.15,
      roughness: 0.4,
    }),
  );
  const lampLights: THREE.PointLight[] = [];
  let bannerMatRef: THREE.MeshStandardMaterial | null = null;
  let progressiveStarted = false;
  let worldDisposed = false;
  let progressiveTimer = 0;

  // Start gantry & banner stay in Stage 1 so the player immediately sees the starting line!
  const buildIslandAndVillage = () => {
  // === 6a. Lush Green Wooded Unoshima Island in Lake Kawaguchiko (Reflected cleanly beside Fuji!) ===
  const islandX = 185;
  const islandZ = -630;
  const islandGeo = regGeo(new THREE.SphereGeometry(1, 36, 18, 0, Math.PI * 2, 0, Math.PI * 0.5));
  const iPos = islandGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < iPos.count; i++) {
    const ix = iPos.getX(i);
    const iy = iPos.getY(i);
    const iz = iPos.getZ(i);
    const crag = 0.84 + ridgedFBM(ix * 2.6 + 1.1, iz * 2.6 - 0.7, 3) * 0.34;
    iPos.setXYZ(i, ix * crag, iy * (0.78 + crag * 0.28), iz * crag);
  }
  islandGeo.computeVertexNormals();
  const islandMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x2f3e24,
      map: textures.groundDetailMap,
      normalMap: textures.groundDetailNormal,
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughnessMap: textures.groundDetailRoughness,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.02,
    }),
  );
  const islandMesh = new THREE.Mesh(islandGeo, islandMat);
  islandMesh.position.set(islandX, lakeCenter.y - 1.5, islandZ);
  islandMesh.scale.set(92, 16, 62);
  group.add(islandMesh);

  // Sunlit golden-olive island canopy tree clusters reflected cleanly in Lake Kawaguchiko
  const ISLE_TREES = 85;
  const isleTreeGeo = regGeo(new THREE.PlaneGeometry(24, 24));
  const isleTreeMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.cedarBoughMap,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );
  const isleTreesInst = new THREE.InstancedMesh(isleTreeGeo, isleTreeMat, ISLE_TREES);
  for (let i = 0; i < ISLE_TREES; i++) {
    const a = hash2(i, 2.3) * Math.PI * 2;
    const rad = Math.sqrt(hash2(i, 7.1)) * 0.88;
    const tx = islandX + Math.cos(a) * rad * 88;
    const tz = islandZ + Math.sin(a) * rad * 58;
    const domeY = Math.sqrt(Math.max(0, 1 - rad * rad)) * 16;
    const sc = 0.72 + hash2(i, 4.9) * 0.88;
    dummy.position.set(tx, lakeCenter.y + domeY + 6.5 * sc, tz);
    dummy.rotation.set(0, hash2(i, 1.4) * Math.PI, 0);
    dummy.scale.set(sc * 1.15, sc * 0.92, 1);
    dummy.updateMatrix();
    isleTreesInst.setMatrixAt(i, dummy.matrix);
    isleTreesInst.setColorAt(
      i,
      new THREE.Color().setHSL(0.22 + (hash2(i, 6.2) - 0.5) * 0.06, 0.52, 0.42 + hash2(i, 3.8) * 0.16),
    );
  }
  isleTreesInst.instanceMatrix.needsUpdate = true;
  if (isleTreesInst.instanceColor) isleTreesInst.instanceColor.needsUpdate = true;
  isleTreesInst.computeBoundingSphere();
  group.add(isleTreesInst);

  // === 6b. Distant Kawaguchiko Far-Shore Village & Cypress Silhouette (anchors lake horizon!) ===
  const HOUSE_COUNT = 110;
  const houseBodyGeo = regGeo(new THREE.BoxGeometry(1, 1, 1));
  const houseRoofGeo = regGeo(new THREE.ConeGeometry(0.85, 0.72, 4));
  const houseBodyMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x282b34, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.01 }),
  );
  const houseRoofMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x1c202a, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.01 }),
  );
  const houseRoofs = new THREE.InstancedMesh(houseRoofGeo, houseRoofMat, HOUSE_COUNT);
  const houseBodies = new THREE.InstancedMesh(houseBodyGeo, houseBodyMat, HOUSE_COUNT);
  const houseWins = new THREE.InstancedMesh(regGeo(new THREE.BoxGeometry(0.28, 0.22, 1.04)), houseWindowMat, HOUSE_COUNT);
  let hPlaced = 0;
  for (let i = 0; i < HOUSE_COUNT; i++) {
    const hx = -680 + (i / HOUSE_COUNT) * 1340 + (hash2(i, 3.1) - 0.5) * 26;
    const hz = -898 + (hash2(i, 5.7) - 0.5) * 38;
    const hw = 7 + hash2(i, 1.2) * 14;
    const hh = 5 + hash2(i, 2.3) * 6.5;
    const hd = 6 + hash2(i, 4.4) * 10;
    const hy = sampleMinTerrainY(hx, hz, Math.max(hw, hd) * 0.55);
    if (hy < 0.2) continue;
    const foundH = hh + 2.6;
    const yaw = (hash2(i, 6.6) - 0.5) * 0.5;
    dummy.position.set(hx, hy + foundH * 0.5 - 2.6, hz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(hw, foundH, hd);
    dummy.updateMatrix();
    houseBodies.setMatrixAt(hPlaced, dummy.matrix);

    dummy.position.set(hx, hy + hh + hh * 0.24 - 0.1, hz);
    dummy.rotation.set(0, yaw + Math.PI / 4, 0);
    dummy.scale.set(hw * 0.95, hh * 0.65, hd * 0.95);
    dummy.updateMatrix();
    houseRoofs.setMatrixAt(hPlaced, dummy.matrix);

    dummy.position.set(hx, hy + hh * 0.55, hz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(hw * 0.6, hh * 0.4, hd);
    dummy.updateMatrix();
    houseWins.setMatrixAt(hPlaced, dummy.matrix);
    hPlaced++;
  }
  for (const im of [houseBodies, houseRoofs, houseWins]) {
    im.count = hPlaced;
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  }; // end buildIslandAndVillage

  // === 7. Japanese Landmarks: Start/Finish Gantry (Stage 1 immediate!) ===
  const startSample = trackSamples[0];
  const gantryGroup = new THREE.Group();
  gantryGroup.position.set(startSample.x, startSample.y, startSample.z);
  gantryGroup.rotation.y = Math.atan2(startSample.tx, startSample.tz);

  const gantrySteelMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x1b2029, metalness: 0.78, roughness: 0.36, envMapIntensity: 0.45 }),
  );
  const gantryW = roadWidth + shoulderW * 2 + 2.4;
  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(regGeo(new THREE.BoxGeometry(0.62, 9.0, 0.62)), gantrySteelMat);
    pillar.position.set(side * (gantryW * 0.5), 3.6, 0);
    pillar.castShadow = true;
    gantryGroup.add(pillar);
    const footing = new THREE.Mesh(regGeo(new THREE.BoxGeometry(0.96, 1.3, 0.96)), gantrySteelMat);
    footing.position.set(side * (gantryW * 0.5), -0.35, 0);
    gantryGroup.add(footing);
  }
  const crossBeam = new THREE.Mesh(regGeo(new THREE.BoxGeometry(gantryW + 1.0, 0.9, 0.9)), gantrySteelMat);
  crossBeam.position.set(0, 7.6, 0);
  crossBeam.castShadow = true;
  gantryGroup.add(crossBeam);

  const bannerMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.gantryBanner,
      roughness: 0.4,
      metalness: 0.1,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: textures.gantryBanner,
      emissiveIntensity: 0.35,
    }),
  );
  bannerMatRef = bannerMat;
  const bannerFront = new THREE.Mesh(new THREE.PlaneGeometry(gantryW - 0.8, 2.05), bannerMat);
  bannerFront.position.set(0, 7.6, 0.48);
  gantryGroup.add(bannerFront);
  const bannerBack = new THREE.Mesh(new THREE.PlaneGeometry(gantryW - 0.8, 2.05), bannerMat);
  bannerBack.rotation.y = Math.PI;
  bannerBack.position.set(0, 7.6, -0.48);
  gantryGroup.add(bannerBack);

  const startLineMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xf4f6f8,
      roughness: 0.72,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    }),
  );
  const startLine = new THREE.Mesh(new THREE.PlaneGeometry(roadWidth - 0.4, 1.3), startLineMat);
  startLine.rotation.x = -Math.PI / 2;
  startLine.position.set(0, 0.115, 0);
  gantryGroup.add(startLine);
  group.add(gantryGroup);

  const buildToriiAndLamps = () => {

  const toriiRedMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0xb92219, roughness: 0.52, metalness: 0.05 }),
  );
  const toriiBlackMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x16181e, roughness: 0.62, metalness: 0.15 }),
  );
  const buildToriiGate = (width: number, height: number) => {
    const t = new THREE.Group();
    for (const side of [-1, 1]) {
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, height + 0.6, 14), toriiRedMat);
      col.position.set(side * (width * 0.46), height * 0.5 - 0.25, 0);
      col.castShadow = true;
      t.add(col);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.64, 2.0, 14), toriiBlackMat);
      base.position.set(side * (width * 0.46), 0.25, 0);
      t.add(base);
    }
    const kasagi = new THREE.Mesh(new THREE.BoxGeometry(width + 4.0, 0.85, 1.1), toriiRedMat);
    kasagi.position.set(0, height + 0.35, 0);
    kasagi.castShadow = true;
    t.add(kasagi);
    const kasagiCap = new THREE.Mesh(new THREE.BoxGeometry(width + 4.4, 0.35, 1.25), toriiBlackMat);
    kasagiCap.position.set(0, height + 0.88, 0);
    t.add(kasagiCap);
    const nuki = new THREE.Mesh(new THREE.BoxGeometry(width + 2.0, 0.58, 0.72), toriiRedMat);
    nuki.position.set(0, height - 1.55, 0);
    t.add(nuki);
    const tablet = new THREE.Mesh(new THREE.BoxGeometry(1.1, 1.55, 0.4), toriiBlackMat);
    tablet.position.set(0, height - 0.55, 0);
    t.add(tablet);
    return t;
  };

  for (const distFrac of [0.06, 0.25, 0.62]) {
    const ts = sampleTrackAtDistance(trackLength * distFrac);
    const torii = buildToriiGate(roadWidth + shoulderW * 2 + 2.6, 9.6);
    torii.position.set(ts.x, ts.y, ts.z);
    torii.rotation.y = Math.atan2(ts.tx, ts.tz);
    group.add(torii);
  }

  const lampStep = 32;
  const lampPoleCount = Math.floor(SAMPLE_COUNT / lampStep);
  const lampPoleGeo = regGeo(new THREE.CylinderGeometry(0.095, 0.16, 7.9, 10));
  const swanCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0.0, 0.0, 0),
    new THREE.Vector3(0.28, 0.88, 0),
    new THREE.Vector3(1.15, 1.48, 0),
    new THREE.Vector3(2.15, 1.56, 0),
  ]);
  const lampArmGeo = regGeo(new THREE.TubeGeometry(swanCurve, 12, 0.065, 8, false));
  const lampCasingGeo = regGeo(new THREE.BoxGeometry(0.86, 0.11, 0.36));
  const lampHeadGeo = regGeo(new THREE.BoxGeometry(0.68, 0.05, 0.26));
  const lampPoleInst = new THREE.InstancedMesh(lampPoleGeo, gantrySteelMat, lampPoleCount);
  const lampArmInst = new THREE.InstancedMesh(lampArmGeo, gantrySteelMat, lampPoleCount);
  const lampCasingInst = new THREE.InstancedMesh(lampCasingGeo, gantrySteelMat, lampPoleCount);
  const lampHeadInst = new THREE.InstancedMesh(lampHeadGeo, lampBulbMat, lampPoleCount);

  for (let idx = 0; idx < lampPoleCount; idx++) {
    const s = trackSamples[(idx * lampStep) % SAMPLE_COUNT];
    const side = idx % 2 === 0 ? -1 : 1;
    const dist = halfRoadWidth + shoulderW + 1.0;
    const px = s.x + s.rx * side * dist;
    const py = s.y + Math.sin(s.bank) * halfRoadWidth * side;
    const pz = s.z + s.rz * side * dist;
    const yaw = Math.atan2(s.tx, s.tz);
    const armYaw = yaw + (side < 0 ? Math.PI : 0);

    // Pole extends 1.6m below shoulder surface so zero lamp bases ever float on sloped verges
    dummy.position.set(px, py + 2.35, pz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    lampPoleInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(px, py + 6.22, pz);
    dummy.rotation.set(0, armYaw, 0);
    dummy.updateMatrix();
    lampArmInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(px - s.rx * side * 2.15, py + 7.78, pz - s.rz * side * 2.15);
    dummy.rotation.set(0, armYaw, 0);
    dummy.updateMatrix();
    lampCasingInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(px - s.rx * side * 2.15, py + 7.72, pz - s.rz * side * 2.15);
    dummy.updateMatrix();
    lampHeadInst.setMatrixAt(idx, dummy.matrix);

    if (idx % 5 === 0 && lampLights.length < 5) {
      const pl = new THREE.PointLight(0xffb866, 0, 52, 1.5);
      pl.visible = false;
      pl.position.set(px - s.rx * side * 2.15, py + 7.35, pz - s.rz * side * 2.15);
      group.add(pl);
      lampLights.push(pl);
    }
  }
  lampPoleInst.instanceMatrix.needsUpdate = true;
  lampArmInst.instanceMatrix.needsUpdate = true;
  lampCasingInst.instanceMatrix.needsUpdate = true;
  lampHeadInst.instanceMatrix.needsUpdate = true;
  lampPoleInst.computeBoundingSphere();
  lampArmInst.computeBoundingSphere();
  lampCasingInst.computeBoundingSphere();
  lampHeadInst.computeBoundingSphere();
  group.add(lampPoleInst, lampArmInst, lampCasingInst, lampHeadInst);

  const lanternCount = 34;
  const stoneMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x6f726b, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.02 }),
  );
  const lanternPostInst = new THREE.InstancedMesh(regGeo(new THREE.BoxGeometry(0.45, 2.8, 0.45)), stoneMat, lanternCount);
  const lanternCapInst = new THREE.InstancedMesh(regGeo(new THREE.ConeGeometry(0.75, 0.55, 4)), stoneMat, lanternCount);
  const lanternBulbInst = new THREE.InstancedMesh(regGeo(new THREE.BoxGeometry(0.42, 0.42, 0.42)), lanternGlowMat, lanternCount);
  let lIdx = 0;
  for (let i = 0; i < lanternCount; i++) {
    const s = sampleTrackAtDistance((i / lanternCount) * trackLength);
    const side = i % 2 === 0 ? 1 : -1;
    const lx = s.x + s.rx * side * (halfRoadWidth + shoulderW + 2.5);
    const lz = s.z + s.rz * side * (halfRoadWidth + shoulderW + 2.5);
    const groundY = Math.min(s.y - 0.1, sampleMinTerrainY(lx, lz, 0.35));
    const ly = Math.max(groundY, s.y - 0.95);
    const yaw = Math.atan2(s.tx, s.tz);

    // Pedestal base extends cleanly down beneath groundY
    dummy.position.set(lx, ly + 0.45, lz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    lanternPostInst.setMatrixAt(lIdx, dummy.matrix);

    dummy.position.set(lx, ly + 2.02, lz);
    dummy.updateMatrix();
    lanternBulbInst.setMatrixAt(lIdx, dummy.matrix);

    dummy.position.set(lx, ly + 2.48, lz);
    dummy.rotation.set(0, yaw + Math.PI / 4, 0);
    dummy.updateMatrix();
    lanternCapInst.setMatrixAt(lIdx, dummy.matrix);
    lIdx++;
  }
  for (const im of [lanternPostInst, lanternBulbInst, lanternCapInst]) {
    im.count = lIdx;
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  }; // end buildToriiAndLamps

  // === 8. AAA Realistic Japanese Mountain Forest & Vegetation System ===
  const windTimeUniforms: { value: number }[] = [];

  // Shared indexed vertex-color-preserving geometry merger (keeps GPU vertex sharing & cuts VRAM ~2.5x!)
  const mergeGeosColor = (geos: THREE.BufferGeometry[]): THREE.BufferGeometry => {
    let totalVerts = 0;
    let totalIndices = 0;
    for (const g of geos) {
      const p = g.getAttribute('position');
      if (!p) continue;
      totalVerts += p.count;
      totalIndices += g.index ? g.index.count : p.count;
    }

    const posArr = new Float32Array(totalVerts * 3);
    const normArr = new Float32Array(totalVerts * 3);
    const uvArr = new Float32Array(totalVerts * 2);
    const colArr = new Float32Array(totalVerts * 3);
    const idxArr = totalVerts > 65535 ? new Uint32Array(totalIndices) : new Uint16Array(totalIndices);

    let vOff = 0;
    let iOff = 0;
    for (const g of geos) {
      const p = g.getAttribute('position');
      if (!p) continue;
      const n = g.getAttribute('normal');
      const uv = g.getAttribute('uv');
      const c = g.getAttribute('color');
      const vCount = p.count;

      for (let i = 0; i < vCount; i++) {
        const dst3 = (vOff + i) * 3;
        const dst2 = (vOff + i) * 2;
        posArr[dst3] = p.getX(i);
        posArr[dst3 + 1] = p.getY(i);
        posArr[dst3 + 2] = p.getZ(i);
        if (n) {
          normArr[dst3] = n.getX(i);
          normArr[dst3 + 1] = n.getY(i);
          normArr[dst3 + 2] = n.getZ(i);
        } else {
          normArr[dst3 + 1] = 1;
        }
        if (uv) {
          uvArr[dst2] = uv.getX(i);
          uvArr[dst2 + 1] = uv.getY(i);
        }
        if (c) {
          colArr[dst3] = c.getX(i);
          colArr[dst3 + 1] = c.getY(i);
          colArr[dst3 + 2] = c.getZ(i);
        } else {
          colArr[dst3] = 1;
          colArr[dst3 + 1] = 1;
          colArr[dst3 + 2] = 1;
        }
      }

      if (g.index) {
        const srcIdx = g.index;
        for (let k = 0; k < srcIdx.count; k++) {
          idxArr[iOff++] = srcIdx.getX(k) + vOff;
        }
      } else {
        for (let k = 0; k < vCount; k++) {
          idxArr[iOff++] = vOff + k;
        }
      }
      vOff += vCount;
    }

    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.BufferAttribute(posArr, 3));
    merged.setAttribute('normal', new THREE.BufferAttribute(normArr, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uvArr, 2));
    merged.setAttribute('color', new THREE.BufferAttribute(colArr, 3));
    merged.setIndex(new THREE.BufferAttribute(idxArr, 1));
    return regGeo(merged);
  };

  // Builds a genuinely tapered organic wood trunk or branch along a 3D CatmullRomCurve3
  // Includes flared root buttresses at soil contact, subtle bark gnarl, continuous UVs & baked AO
  const buildTaperedTube = (
    curve: THREE.CatmullRomCurve3,
    rStart: number,
    rEnd: number,
    tubularSegs: number,
    radialSegs: number,
    opts: {
      rootFlare?: number;
      rootLobes?: number;
      gnarl?: number;
      seed?: number;
      uvU?: number;
      uvVScale?: number;
      colorStart?: [number, number, number];
      colorEnd?: [number, number, number];
    } = {},
  ): THREE.BufferGeometry => {
    const rootFlare = opts.rootFlare ?? 0;
    const rootLobes = opts.rootLobes ?? 5;
    const gnarl = opts.gnarl ?? 0.06;
    const seed = opts.seed ?? 0;
    const uvU = opts.uvU ?? 1;
    const uvVScale = opts.uvVScale ?? 0.35;
    const cStart = opts.colorStart ?? [0.58, 0.56, 0.52];
    const cEnd = opts.colorEnd ?? [1.0, 0.98, 0.95];

    const frames = curve.computeFrenetFrames(tubularSegs, false);
    const arcLen = curve.getLength();
    const pos: number[] = [];
    const uv: number[] = [];
    const col: number[] = [];
    const idx: number[] = [];
    const pt = new THREE.Vector3();
    const vtx = new THREE.Vector3();

    for (let i = 0; i <= tubularSegs; i++) {
      const t = THREE.MathUtils.clamp(i / tubularSegs, 0, 1);
      curve.getPointAt(t, pt);
      const N = frames.normals[i];
      const B = frames.binormals[i];
      const baseR = rEnd + (rStart - rEnd) * Math.pow(Math.max(0, 1 - t), 0.92);
      const flareEnv = rootFlare > 0 && t < 0.24 ? Math.pow(Math.max(0, 1 - t / 0.24), 2.0) : 0;

      const cBlend = Math.pow(t, 0.55);
      const cr = cStart[0] + (cEnd[0] - cStart[0]) * cBlend;
      const cg = cStart[1] + (cEnd[1] - cStart[1]) * cBlend;
      const cb = cStart[2] + (cEnd[2] - cStart[2]) * cBlend;

      for (let j = 0; j <= radialSegs; j++) {
        const u = j / radialSegs;
        const theta = u * Math.PI * 2;
        const lobe = flareEnv > 0
          ? 0.55 + 0.45 * Math.sin(theta * rootLobes + seed * 3.1 + Math.sin(theta * 2.0 + seed) * 0.6)
          : 0;
        const barkWobble =
          1 +
          gnarl * (Math.sin(theta * 3 + t * 9.0 + seed) * 0.6 + Math.cos(theta * 5 - t * 6.5 + seed * 1.7) * 0.4);
        const r = baseR * barkWobble + rootFlare * flareEnv * lobe;

        const cosT = Math.cos(theta);
        const sinT = Math.sin(theta);
        vtx.copy(pt).addScaledVector(N, cosT * r).addScaledVector(B, sinT * r);
        pos.push(vtx.x, vtx.y, vtx.z);
        uv.push(u * uvU, t * arcLen * uvVScale);

        // Darken root valleys, undersides of limbs, and apply faint mossy dampness at soil collar
        const valleyAo = flareEnv > 0 ? 0.72 + 0.28 * lobe : 1.0;
        const sideAo = 0.88 + 0.12 * (0.5 + 0.5 * (N.y * cosT + B.y * sinT));
        const collarMoss = rootFlare > 0 && t < 0.26 ? Math.pow(Math.max(0, 1 - t / 0.26), 1.6) * 0.26 : 0;
        const m = valleyAo * sideAo * (1 - collarMoss * 0.32);
        col.push(
          cr * m * (1 - collarMoss * 0.18),
          cg * m * (1 + collarMoss * 0.16),
          cb * m * (1 - collarMoss * 0.24),
        );
      }
    }

    const row = radialSegs + 1;
    for (let i = 0; i < tubularSegs; i++) {
      for (let j = 0; j < radialSegs; j++) {
        const a = i * row + j;
        const b = (i + 1) * row + j;
        const c = (i + 1) * row + (j + 1);
        const d = i * row + (j + 1);
        idx.push(a, b, d, b, c, d);
      }
    }

    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  };

  // Builds a gently arched/cupped 3D foliage spray pad (never a rigid flat billboard!)
  // Stem base sits at (0, 0, 0) extending along +Z (forward), curving softly down/up & cupping sideways
  const buildCurvedSpray = (
    width: number,
    length: number,
    opts: {
      droop?: number;
      cup?: number;
      twist?: number;
      segX?: number;
      segY?: number;
      centered?: boolean;
      innerAo?: number;
      outerAo?: number;
    } = {},
  ): THREE.BufferGeometry => {
    const segX = opts.segX ?? 2;
    const segY = opts.segY ?? 3;
    const droop = opts.droop ?? -0.22;
    const cup = opts.cup ?? 0.22;
    const twist = opts.twist ?? 0;
    const centered = opts.centered ?? false;
    const innerAo = opts.innerAo ?? 0.56;
    const outerAo = opts.outerAo ?? 1.04;

    const g = new THREE.PlaneGeometry(width, length, segX, segY);
    const p = g.attributes.position as THREE.BufferAttribute;
    const n = g.attributes.normal as THREE.BufferAttribute;
    const cols = new Float32Array(p.count * 3);

    for (let i = 0; i < p.count; i++) {
      const lx = p.getX(i); // -width/2 .. +width/2
      const ly = p.getY(i); // -length/2 .. +length/2 (UV y=0 bottom stem, UV y=1 tip)
      const uNorm = THREE.MathUtils.clamp((lx / Math.max(0.001, width)) * 2, -1, 1); // -1..1
      const vNorm = THREE.MathUtils.clamp(ly / Math.max(0.001, length) + 0.5, 0, 1); // 0 (stem) -> 1 (tip)

      const forward = centered ? ly : vNorm * length;
      const sideArch = -uNorm * uNorm * cup;
      const longCurve = Math.sin(vNorm * Math.PI * 0.85) * Math.abs(droop) * 0.35 + Math.pow(vNorm, 1.75) * droop;
      const tw = twist * vNorm;
      const cosT = Math.cos(tw);
      const sinT = Math.sin(tw);
      const rawY = longCurve + sideArch;
      const rx = lx * cosT - rawY * sinT;
      const ry = lx * sinT + rawY * cosT;
      p.setXYZ(i, rx, ry, forward);

      // Soft outward-domed normal so foliage catches sky light volumetrically instead of sharp plane cuts!
      const nx = uNorm * 0.36;
      const ny = 0.86;
      const nz = (vNorm - 0.35) * 0.34;
      const invL = 1 / Math.hypot(nx, ny, nz);
      n.setXYZ(i, nx * invL, ny * invL, nz * invL);

      const radial = THREE.MathUtils.clamp(centered ? Math.min(1, Math.hypot(uNorm, (vNorm - 0.5) * 2)) : vNorm, 0, 1);
      const ao = innerAo + (outerAo - innerAo) * Math.pow(radial, 0.72) * (0.94 + 0.06 * (1 - Math.abs(uNorm) * 0.4));
      cols[i * 3] = ao;
      cols[i * 3 + 1] = ao;
      cols[i * 3 + 2] = ao * 0.98;
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    return g;
  };

  // Attaches subtle vertex wind sway + soft warm leaf translucency to PBR foliage materials
  const enhanceFoliageMaterial = (
    mat: THREE.MeshStandardMaterial,
    windAmp: number,
    windFreq: number,
    swayBaseY: number,
    swayHeight: number,
    translucency = 0.22,
  ): THREE.MeshStandardMaterial => {
    const uTime = { value: 0 };
    windTimeUniforms.push(uTime);
    mat.customProgramCacheKey = () => 'foliage-sway-v1';
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = uTime;
      shader.uniforms.uWindAmp = { value: windAmp };
      shader.uniforms.uWindFreq = { value: windFreq };
      shader.uniforms.uSwayBase = { value: swayBaseY };
      shader.uniforms.uSwayInvH = { value: 1 / Math.max(0.5, swayHeight) };
      shader.uniforms.uTranslucency = { value: translucency };
      shader.vertexShader =
        `uniform float uWindTime;\nuniform float uWindAmp;\nuniform float uWindFreq;\nuniform float uSwayBase;\nuniform float uSwayInvH;\nvarying float vLeafHeight;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float wH = clamp((position.y - uSwayBase) * uSwayInvH, 0.0, 1.0);
          vLeafHeight = wH;
          #ifdef USE_INSTANCING
            float instPhase = instanceMatrix[3][0] * 0.11 + instanceMatrix[3][2] * 0.13;
          #else
            float instPhase = 0.0;
          #endif
          float sway = sin(uWindTime * uWindFreq + instPhase + position.x * 0.45 + position.y * 0.22) * uWindAmp * wH * wH;
          float flutter = cos(uWindTime * (uWindFreq * 1.9) + instPhase * 1.7 + position.z * 0.8) * (uWindAmp * 0.28) * wH;
          transformed.x += sway;
          transformed.z += flutter;`,
        );
      shader.fragmentShader =
        `uniform float uTranslucency;\nvarying float vLeafHeight;\n` +
        shader.fragmentShader.replace(
          '#include <opaque_fragment>',
          `// Gentle crown sky-fill lift & subtle backlit leaf warmth applied in linear space before fog & tonemapping
          float crownLift = mix(0.90, 1.12, vLeafHeight);
          outgoingLight *= crownLift;
          outgoingLight += outgoingLight * (uTranslucency * vLeafHeight * 0.42);
          #include <opaque_fragment>`,
        );
    };
    return mat;
  };

  // Alpha-tested depth material so GPU tree shadows cast real dappled needle/leaf silhouettes!
  const makeAlphaDepthMat = (map: THREE.Texture, alphaTest: number): THREE.MeshDepthMaterial => {
    const dm = new THREE.MeshDepthMaterial({
      depthPacking: THREE.RGBADepthPacking,
      map,
      alphaTest,
      side: THREE.DoubleSide,
    });
    disposables.push(dm);
    return dm;
  };

  // Shared volumetric crown shading helper: blends foliage normals radially from crown center & layers canopy AO
  // Turns curved alpha sprays into coherent, soft sunlit 3D tree volumes from every viewing angle!
  const applyCrownNormals = (
    geo: THREE.BufferGeometry,
    centerY: number,
    blend: number,
    minY: number,
    maxY: number,
    aoInner = 0.54,
    aoOuter = 1.06,
  ): void => {
    const pos = geo.attributes.position as THREE.BufferAttribute;
    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const col = geo.attributes.color as THREE.BufferAttribute | undefined;
    const spanY = Math.max(1.0, maxY - minY);
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const dx = x;
      const dy = (y - centerY) * 0.85 + 1.2;
      const dz = z;
      const len = Math.hypot(dx, dy, dz) || 1;
      const rnx = dx / len;
      const rny = dy / len;
      const rnz = dz / len;
      const onx = norm.getX(i);
      const ony = norm.getY(i);
      const onz = norm.getZ(i);
      const nx = onx * (1 - blend) + rnx * blend;
      const ny = ony * (1 - blend) + rny * blend;
      const nz = onz * (1 - blend) + rnz * blend;
      const nl = Math.hypot(nx, ny, nz) || 1;
      norm.setXYZ(i, nx / nl, ny / nl, nz / nl);
      if (col) {
        const hNorm = THREE.MathUtils.clamp((y - minY) / spanY, 0, 1);
        const rHoriz = Math.hypot(x, z);
        const radialBoost = THREE.MathUtils.clamp(rHoriz / 4.2, 0, 1);
        const crownAo = aoInner + (aoOuter - aoInner) * (0.58 * hNorm + 0.42 * radialBoost);
        col.setXYZ(
          i,
          Math.min(1.18, col.getX(i) * crownAo),
          Math.min(1.18, col.getY(i) * crownAo),
          Math.min(1.14, col.getZ(i) * crownAo),
        );
      }
    }
    norm.needsUpdate = true;
    if (col) col.needsUpdate = true;
  };

  // Ecological forest height stratification: grove age clustering + bell-curved sapling-to-giant mix + timberline taper
  const computeForestScale = (
    seedIdx: number,
    rx: number,
    rz: number,
    y: number,
    minScale: number,
    maxScale: number,
    timberlineStart = 30,
  ): { scale: number; ageNorm: number } => {
    const groveAge = fbm(rx * 0.0085 + 3.1, rz * 0.0085 - 1.7, 3);
    const individual = Math.pow(Math.max(0, hash2(seedIdx, 9.9)), 1.35);
    const giantBoost = hash2(seedIdx * 3.7, 14.3) > 0.87 ? 0.24 : 0;
    const rawAge = THREE.MathUtils.clamp(groveAge * 0.50 + individual * 0.48 + giantBoost, 0, 1);
    const timberline = y > timberlineStart
      ? THREE.MathUtils.clamp(1.0 - (y - timberlineStart) / 68, 0.56, 1.0)
      : 1.0;
    const scale = (minScale + (maxScale - minScale) * rawAge) * timberline;
    return { scale, ageNorm: rawAge };
  };

  // Shared bark & foliage PBR materials (full albedo + normal + linear roughness maps for tactile depth!)
  const trunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.barkMap,
      normalMap: textures.barkNormal,
      normalScale: new THREE.Vector2(1.85, 1.85),
      roughnessMap: textures.barkRoughness,
      roughness: 1.0,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.09,
    }),
  );

  const pineTrunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.pineBarkMap,
      normalMap: textures.pineBarkNormal,
      normalScale: new THREE.Vector2(1.75, 1.75),
      roughnessMap: textures.pineBarkRoughness,
      roughness: 1.0,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.10,
    }),
  );

  const broadleafTrunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.broadleafBarkMap,
      normalMap: textures.broadleafBarkNormal,
      normalScale: new THREE.Vector2(1.55, 1.55),
      roughnessMap: textures.broadleafBarkRoughness,
      roughness: 1.0,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.11,
    }),
  );

  const oakTrunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.oakBarkMap,
      normalMap: textures.oakBarkNormal,
      normalScale: new THREE.Vector2(1.90, 1.90),
      roughnessMap: textures.oakBarkRoughness,
      roughness: 1.0,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.09,
    }),
  );

  const cherryTrunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.cherryBarkMap,
      normalMap: textures.cherryBarkNormal,
      normalScale: new THREE.Vector2(1.65, 1.65),
      roughnessMap: textures.cherryBarkRoughness,
      roughness: 1.0,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.13,
    }),
  );

  const cedarCardMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.cedarBoughMap,
        alphaTest: 0.34,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.90,
        metalness: 0.0,
        envMapIntensity: 0.09,
      }),
    ),
    0.16, 1.05, 1.8, 12.0, 0.24,
  );
  const cedarDepthMat = makeAlphaDepthMat(textures.cedarBoughMap, 0.34);

  const pineCanopyMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.pineNeedleFanMap,
        alphaTest: 0.30,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.90,
        metalness: 0.0,
        envMapIntensity: 0.09,
      }),
    ),
    0.14, 1.15, 2.2, 9.5, 0.22,
  );
  const pineDepthMat = makeAlphaDepthMat(textures.pineNeedleFanMap, 0.30);

  const decMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.deciduousLeafMap,
        alphaTest: 0.32,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.88,
        metalness: 0.0,
        envMapIntensity: 0.11,
      }),
    ),
    0.20, 1.25, 2.0, 8.0, 0.30,
  );
  const decDepthMat = makeAlphaDepthMat(textures.deciduousLeafMap, 0.32);

  const sakCardMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.sakuraBlossomMap,
        alphaTest: 0.34,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.12,
      }),
    ),
    0.18, 1.32, 2.0, 6.5, 0.28,
  );
  const sakDepthMat = makeAlphaDepthMat(textures.sakuraBlossomMap, 0.34);

  const shrubMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.bushFoliageMap,
        alphaTest: 0.32,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.08,
      }),
    ),
    0.09, 1.55, 0.0, 2.2, 0.24,
  );

  // Build reusable cedar variant factory (true tapered trunk + spiral wooden branches + drooping curved bough sprays)
  const buildCedarVariant = (
    variantIdx: number,
    isNearHero: boolean,
  ): { wood: THREE.BufferGeometry; canopy: THREE.BufferGeometry } => {
    const seed = variantIdx * 17.3 + 4.1;
    const height = variantIdx === 0 ? 15.8 : variantIdx === 1 ? 13.8 : 14.9;
    const baseR = variantIdx === 0 ? 0.44 : variantIdx === 1 ? 0.50 : 0.42;
    const topBendX = variantIdx === 2 ? 0.72 : variantIdx === 1 ? -0.34 : 0.16;
    const topBendZ = variantIdx === 2 ? 0.38 : variantIdx === 1 ? 0.22 : -0.14;

    const woodParts: THREE.BufferGeometry[] = [];
    const foliageParts: THREE.BufferGeometry[] = [];

    // Trunk extends deeply below origin (-1.6m) with flared buttress roots so nothing ever floats on slopes!
    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.6, 0),
      new THREE.Vector3(topBendX * 0.14, 1.8, topBendZ * 0.12),
      new THREE.Vector3(topBendX * 0.32 + Math.sin(seed) * 0.18, height * 0.38, topBendZ * 0.28),
      new THREE.Vector3(topBendX * 0.65 - Math.cos(seed) * 0.14, height * 0.72, topBendZ * 0.62),
      new THREE.Vector3(topBendX, height, topBendZ),
    ]);
    woodParts.push(
      buildTaperedTube(trunkCurve, baseR, 0.065, isNearHero ? 11 : 7, isNearHero ? 9 : 6, {
        rootFlare: 0.28,
        rootLobes: 5,
        gnarl: 0.08,
        seed,
        uvU: 2.0,
        uvVScale: 0.28,
        colorStart: [0.48, 0.45, 0.42],
        colorEnd: [0.96, 0.90, 0.85],
      }),
    );

    const boughCount = isNearHero ? (variantIdx === 1 ? 18 : 16) : 10;
    const startFrac = variantIdx === 1 ? 0.24 : 0.28;
    const pt = new THREE.Vector3();
    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');

    for (let b = 0; b < boughCount; b++) {
      const f = b / (boughCount - 1);
      const frac = startFrac + f * (0.95 - startFrac);
      trunkCurve.getPointAt(frac, pt);

      // Golden-angle spiral distribution so branches never form artificial stacked rings
      const yaw = b * 2.39996 + seed + (hash2(b, variantIdx + 1) - 0.5) * 0.45;
      const env = Math.pow(1 - f, 0.76) * (variantIdx === 1 ? 1.18 : 0.96);
      const reach = (1.15 + env * 3.15) * (0.82 + hash2(b * 3, variantIdx + 7) * 0.34);
      const droopDip = (1 - f) * 0.58 - f * 0.14;
      const dx = Math.sin(yaw);
      const dz = Math.cos(yaw);

      const p0 = pt.clone();
      const p1 = new THREE.Vector3(pt.x + dx * reach * 0.46, pt.y - droopDip * 0.55, pt.z + dz * reach * 0.46);
      const p2 = new THREE.Vector3(pt.x + dx * reach, pt.y - droopDip * 0.22 + 0.18, pt.z + dz * reach);
      const bCurve = new THREE.CatmullRomCurve3([p0, p1, p2]);

      const brR = (0.045 + (1 - f) * 0.085) * (isNearHero ? 1.0 : 1.05);
      woodParts.push(
        buildTaperedTube(bCurve, brR, 0.018, isNearHero ? 4 : 3, isNearHero ? 5 : 4, {
          gnarl: 0.04,
          seed: seed + b * 2.3,
          colorStart: [0.58, 0.54, 0.50],
          colorEnd: [0.85, 0.80, 0.74],
        }),
      );

      // Attach curved 3D feathered bough sprays draped organically along each wooden branch
      const sprayCount = isNearHero ? (f < 0.72 ? 3 : 2) : 2;
      for (let s = 0; s < sprayCount; s++) {
        const st = 0.22 + (s / (sprayCount - 1)) * 0.65;
        const spOrigin = bCurve.getPointAt(st);
        const sYawOff = (s === 0 ? -0.34 : s === 1 ? 0.34 : 0.0) + (hash2(b * 7 + s, variantIdx) - 0.5) * 0.25;
        const sPitch = (0.20 + (1 - f) * 0.26 - f * 0.12) + (hash2(s, b + variantIdx) - 0.5) * 0.14;
        const sRoll = (hash2(b + s * 5, variantIdx + 3) - 0.5) * 0.28;
        const sWid = (1.85 + env * 1.65) * (s === sprayCount - 1 ? 0.92 : 1.05);
        const sLen = (2.15 + env * 1.95) * (0.88 + hash2(b * 11, s + 2) * 0.22);

        const spray = buildCurvedSpray(sWid, sLen, {
          droop: -0.38 - (1 - f) * 0.28,
          cup: 0.28,
          twist: (hash2(b, s * 9) - 0.5) * 0.24,
          segX: 2,
          segY: isNearHero ? 3 : 2,
          innerAo: 0.44 + f * 0.24,
          outerAo: 0.92 + f * 0.16,
        });
        tmpE.set(sPitch, yaw + sYawOff, sRoll);
        tmpQ.setFromEuler(tmpE);
        tmpM.compose(spOrigin, tmpQ, new THREE.Vector3(1, 1, 1));
        spray.applyMatrix4(tmpM);
        foliageParts.push(spray);

        // Angled secondary volume winglet on near-hero cedar boughs so foliage reads thick from eye level!
        if (isNearHero && s < 2 && f < 0.80) {
          const wing = buildCurvedSpray(sWid * 0.72, sLen * 0.68, {
            droop: -0.22 - (1 - f) * 0.18,
            cup: 0.34,
            segX: 2,
            segY: 2,
            innerAo: 0.38 + f * 0.22,
            outerAo: 0.88 + f * 0.14,
          });
          tmpE.set(
            sPitch - 0.32 + (s === 0 ? 0.18 : -0.14),
            yaw + sYawOff + (s === 0 ? 0.42 : -0.42),
            (s === 0 ? 0.56 : -0.56),
          );
          tmpQ.setFromEuler(tmpE);
          tmpM.compose(spOrigin, tmpQ, new THREE.Vector3(1, 1, 1));
          wing.applyMatrix4(tmpM);
          foliageParts.push(wing);
        }
      }
    }

    // Feathered crown leader tip (4 tilted overlapping curved sprays forming a natural tapering apex)
    const apex = trunkCurve.getPointAt(0.96);
    for (let k = 0; k < 4; k++) {
      const tipSpray = buildCurvedSpray(1.80, 2.85, {
        droop: -0.14,
        cup: 0.26,
        segX: 2,
        segY: 2,
        innerAo: 0.72,
        outerAo: 1.08,
      });
      tmpE.set(-1.10, seed + k * (Math.PI * 0.5), ((k % 2) - 0.5) * 0.22);
      tmpQ.setFromEuler(tmpE);
      tmpM.compose(apex, tmpQ, new THREE.Vector3(1, 1, 1));
      tipSpray.applyMatrix4(tmpM);
      foliageParts.push(tipSpray);
    }

    const wood = mergeGeosColor(woodParts);
    const canopy = mergeGeosColor(foliageParts);
    applyCrownNormals(canopy, height * 0.58, 0.48, height * startFrac - 1.0, height + 1.8, 0.68, 1.08);
    for (const g of woodParts) g.dispose();
    for (const g of foliageParts) g.dispose();
    return { wood, canopy };
  };

  // Pre-build 2 lighter far-slope conifer silhouettes shared by mid/far hills AND Lake Kawaguchiko far shore
  const farCedarVars = [buildCedarVariant(0, false), buildCedarVariant(1, false)];

  const buildCedarForest = () => {
    // 8a. Japanese Cedar (Sugi) Forest: 3 Near-Track Hero 3D Variants + 2 Matched Distance Variants
    const heroVars = [buildCedarVariant(0, true), buildCedarVariant(1, true), buildCedarVariant(2, true)];
    const NEAR_DIST = 98;
    const HERO_PER_VAR = isSoftwareGl ? 52 : 115;
    const FAR_PER_VAR = isSoftwareGl ? 115 : 225;

    const heroWoodInsts = heroVars.map((v) => {
      const im = new THREE.InstancedMesh(v.wood, trunkMat, HERO_PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
      }
      return im;
    });
    const heroCanInsts = heroVars.map((v) => {
      const im = new THREE.InstancedMesh(v.canopy, cedarCardMat, HERO_PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
        im.customDepthMaterial = cedarDepthMat;
      }
      return im;
    });
    const farWoodInsts = farCedarVars.map((v) => new THREE.InstancedMesh(v.wood, trunkMat, FAR_PER_VAR));
    const farCanInsts = farCedarVars.map((v) => new THREE.InstancedMesh(v.canopy, cedarCardMat, FAR_PER_VAR));

    const heroCounts = [0, 0, 0];
    const farCounts = [0, 0];

    // Pass 1: Carefully framed dense roadside & scenic forest groves around circuit (strict sightline clearance!)
    const nearTarget = HERO_PER_VAR * 3;
    for (let i = 0; i < nearTarget * 3 && heroCounts[0] + heroCounts[1] + heroCounts[2] < nearTarget; i++) {
      const u = (i * 0.61803398875 + hash2(i, 2.3) * 0.04) % 1.0;
      const s = sampleTrackAtDistance(u * trackLength);
      const side = i % 2 === 0 ? 1 : -1;
      const dist = halfRoadWidth + shoulderW + 6.4 + Math.pow(hash2(i * 1.37, 8.2), 0.78) * 78;
      const rx = s.x + s.rx * side * dist + (hash2(i, 3.1) - 0.5) * 6;
      const rz = s.z + s.rz * side * dist + (hash2(i, 5.7) - 0.5) * 6;
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 710) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 5.8) continue;
      const y = sampleMinTerrainY(rx, rz, 0.9);
      if (y < 0.25 || y > 86) continue;
      // Natural grove openings rather than uniform hedge
      if (fbm(rx * 0.015, rz * 0.015, 2) < 0.26 && hash2(i, 9.1) > 0.22) continue;

      const v = i % 3;
      if (heroCounts[v] >= HERO_PER_VAR) continue;

      const { scale: sc, ageNorm } = computeForestScale(i, rx, rz, y, 0.56, 2.02, 28);
      const scW = sc * (0.82 + ageNorm * 0.26 + hash2(i, 3.4) * 0.14);
      const rot = hash2(i, 5.2) * Math.PI * 2;
      const leanX = (hash2(i, 6.1) - 0.5) * 0.068;
      const leanZ = (hash2(i, 7.8) - 0.5) * 0.068;
      // Young saplings lean fresher yellow-green; towering old-growth giants wear deeper mountain shadow-green
      const tint = new THREE.Color().setHSL(
        0.255 + (hash2(i, 1.4) - 0.5) * 0.055 + ageNorm * 0.018,
        0.18 + hash2(i, 2.1) * 0.14,
        0.88 - ageNorm * 0.20 + (hash2(i, 2.8) - 0.5) * 0.14,
      );

      dummy.position.set(rx, y + 0.18, rz);
      dummy.rotation.set(leanX, rot, leanZ);
      dummy.scale.set(scW, sc, scW);
      dummy.updateMatrix();
      const idx = heroCounts[v]++;
      heroWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      heroCanInsts[v].setMatrixAt(idx, dummy.matrix);
      heroCanInsts[v].setColorAt(idx, tint);
    }

    // Pass 2: Rolling mountain slope forests beyond near band (zero overlap with hero band!)
    const farTarget = FAR_PER_VAR * 2;
    for (let i = 0; i < 2400 && farCounts[0] + farCounts[1] < farTarget; i++) {
      const rx = (hash2(i * 1.73, 3.31) - 0.5) * 1650;
      const rz = (hash2(i * 2.37, 7.13) - 0.5) * 1450 + 40;
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 720) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < NEAR_DIST * 0.72) continue;
      const y = sampleMinTerrainY(rx, rz, 0.95);
      if (y < 0.25 || y > 92) continue;
      const density = fbm(rx * 0.008, rz * 0.008, 2);
      if (density < 0.26 && hash2(i, 4.9) > 0.32) continue;

      const v = i % 2;
      if (farCounts[v] >= FAR_PER_VAR) continue;

      const { scale: sc, ageNorm } = computeForestScale(i + 5000, rx, rz, y, 0.58, 2.28, 30);
      const scW = sc * (0.84 + ageNorm * 0.26 + hash2(i, 3.4) * 0.16);
      const rot = hash2(i, 5.2) * Math.PI * 2;
      const tint = new THREE.Color().setHSL(
        0.265 + (hash2(i, 1.4) - 0.5) * 0.06 + ageNorm * 0.015,
        0.18 + hash2(i, 2.1) * 0.13,
        0.82 - ageNorm * 0.20 + (hash2(i, 2.8) - 0.5) * 0.14,
      );

      dummy.position.set(rx, y + 0.15, rz);
      dummy.rotation.set((hash2(i, 6.1) - 0.5) * 0.06, rot, (hash2(i, 7.8) - 0.5) * 0.06);
      dummy.scale.set(scW, sc, scW);
      dummy.updateMatrix();
      const idx = farCounts[v]++;
      farWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      farCanInsts[v].setMatrixAt(idx, dummy.matrix);
      farCanInsts[v].setColorAt(idx, tint);
    }

    for (let v = 0; v < heroVars.length; v++) {
      for (const im of [heroWoodInsts[v], heroCanInsts[v]]) {
        im.count = heroCounts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 220, !isSoftwareGl);
      }
    }
    for (let v = 0; v < farCedarVars.length; v++) {
      for (const im of [farWoodInsts[v], farCanInsts[v]]) {
        im.count = farCounts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 520, false);
      }
    }
  }; // end buildCedarForest

  // 8b. Gnarled Japanese Pine (Akamatsu / Kuromatsu) — 4 Unique High-Detail Organic Variants
  const buildPineVariant = (variantIdx: number): { wood: THREE.BufferGeometry; canopy: THREE.BufferGeometry } => {
    const seed = variantIdx * 23.7 + 9.4;
    const sweepX = variantIdx === 0 ? 1.45 : variantIdx === 1 ? -1.15 : variantIdx === 2 ? 0.85 : -1.58;
    const sweepZ = variantIdx === 0 ? -0.55 : variantIdx === 1 ? 0.72 : variantIdx === 2 ? 1.05 : -0.68;
    const height = variantIdx === 0 ? 9.8 : variantIdx === 1 ? 11.4 : variantIdx === 2 ? 8.8 : 12.6;

    const woodParts: THREE.BufferGeometry[] = [];
    const canopyParts: THREE.BufferGeometry[] = [];

    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.45, 0),
      new THREE.Vector3(sweepX * 0.25, 1.8, sweepZ * 0.22),
      new THREE.Vector3(sweepX * 0.92, height * 0.48, sweepZ * 0.78),
      new THREE.Vector3(sweepX * 0.56, height * 0.78, sweepZ * 0.52),
      new THREE.Vector3(sweepX * 0.82, height, sweepZ * 0.68),
    ]);
    woodParts.push(
      buildTaperedTube(trunkCurve, variantIdx === 3 ? 0.40 : 0.36, 0.085, 12, 8, {
        rootFlare: 0.28,
        rootLobes: 5,
        gnarl: 0.11,
        seed,
        uvU: 1.8,
        uvVScale: 0.36,
        // Warm cinnamon-ochre upper trunk characteristic of Japanese Akamatsu red pine
        colorStart: [0.52, 0.46, 0.42],
        colorEnd: [1.10, 0.86, 0.70],
      }),
    );

    // 3 gnarled exposed surface root spurs anchoring pine into rocky mountain slopes
    for (let r = 0; r < 3; r++) {
      const ra = (r / 3) * Math.PI * 2 + seed * 0.7 + (hash2(r, variantIdx) - 0.5) * 0.45;
      const rLen = 1.05 + hash2(r * 3, variantIdx + 2) * 0.55;
      const rootCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(Math.cos(ra) * 0.18, 0.38, Math.sin(ra) * 0.18),
        new THREE.Vector3(Math.cos(ra) * rLen * 0.58, -0.04, Math.sin(ra) * rLen * 0.58),
        new THREE.Vector3(Math.cos(ra) * rLen, -0.68, Math.sin(ra) * rLen),
      ]);
      woodParts.push(
        buildTaperedTube(rootCurve, 0.145, 0.045, 4, 5, {
          gnarl: 0.08,
          seed: seed + r * 5.2,
          colorStart: [0.46, 0.43, 0.38],
          colorEnd: [0.58, 0.52, 0.45],
        }),
      );
    }

    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
    const pt = new THREE.Vector3();

    const addPinePad = (center: THREE.Vector3, scale: number, padSeed: number) => {
      // 5-layer volumetric Japanese pine cloud pad (shaded under-skirt + 3 mid layers + sunlit domed crest)
      for (let k = 0; k < 5; k++) {
        const isLower = k === 0;
        const isTop = k === 4;
        const layerScale = isLower ? 0.96 : isTop ? 0.72 : 1.0;
        const spray = buildCurvedSpray(2.95 * scale * layerScale, 2.85 * scale * layerScale, {
          droop: isLower ? -0.34 : isTop ? -0.18 : -0.26,
          cup: isTop ? 0.32 : 0.24,
          twist: (k - 2) * 0.12,
          segX: 2,
          segY: 2,
          centered: true,
          innerAo: isLower ? 0.42 : isTop ? 0.68 : 0.54,
          outerAo: isLower ? 0.82 : isTop ? 1.12 : 1.04,
        });
        tmpE.set(
          (isLower ? -0.16 : isTop ? 0.04 : (k % 2 === 0 ? 0.18 : -0.10)) + (hash2(padSeed, k) - 0.5) * 0.14,
          padSeed * 1.1 + k * (Math.PI * 0.4),
          (hash2(k, padSeed) - 0.5) * 0.20,
        );
        tmpQ.setFromEuler(tmpE);
        tmpM.compose(
          new THREE.Vector3(
            center.x + (isTop ? 0 : Math.sin(k * 2.1 + padSeed) * 0.34 * scale),
            center.y + (isLower ? -0.14 : isTop ? 0.48 : 0.08 + (k - 1) * 0.13) * scale,
            center.z + (isTop ? 0 : Math.cos(k * 2.1 + padSeed) * 0.30 * scale),
          ),
          tmpQ,
          new THREE.Vector3(1, 1, 1),
        );
        spray.applyMatrix4(tmpM);
        canopyParts.push(spray);
      }
    };

    // Authentic lower weathered deadwood stub branch on mature mountain pines
    const stubPt = trunkCurve.getPointAt(0.36);
    const stubAng = seed + 1.8;
    woodParts.push(
      buildTaperedTube(
        new THREE.CatmullRomCurve3([
          stubPt.clone(),
          new THREE.Vector3(stubPt.x + Math.sin(stubAng) * 0.72, stubPt.y - 0.22, stubPt.z + Math.cos(stubAng) * 0.72),
          new THREE.Vector3(stubPt.x + Math.sin(stubAng) * 1.18, stubPt.y + 0.06, stubPt.z + Math.cos(stubAng) * 1.18),
        ]),
        0.085,
        0.024,
        4,
        5,
        { gnarl: 0.09, seed: seed + 44, colorStart: [0.58, 0.53, 0.48], colorEnd: [0.78, 0.74, 0.68] },
      ),
    );

    const limbCount = variantIdx === 1 || variantIdx === 3 ? 6 : 5;
    const crownStart = variantIdx === 3 ? 0.54 : 0.46;
    for (let b = 0; b < limbCount; b++) {
      const f = b / (limbCount - 1);
      const frac = crownStart + f * (0.94 - crownStart);
      trunkCurve.getPointAt(frac, pt);
      const yaw = b * 2.22 + seed + (hash2(b, variantIdx) - 0.5) * 0.45;
      const reach = (2.15 + (1 - f) * 2.15) * (0.85 + hash2(b * 5, variantIdx) * 0.32);
      const dx = Math.sin(yaw);
      const dz = Math.cos(yaw);
      const limbCurve = new THREE.CatmullRomCurve3([
        pt.clone(),
        new THREE.Vector3(pt.x + dx * reach * 0.42, pt.y - 0.28 + f * 0.18, pt.z + dz * reach * 0.42),
        new THREE.Vector3(pt.x + dx * reach * 0.80, pt.y + 0.28 + f * 0.24, pt.z + dz * reach * 0.80),
        new THREE.Vector3(pt.x + dx * reach, pt.y + 0.55 + f * 0.30, pt.z + dz * reach),
      ]);
      woodParts.push(
        buildTaperedTube(limbCurve, 0.145 - f * 0.04, 0.032, 6, 6, {
          gnarl: 0.08,
          seed: seed + b * 3.7,
          colorStart: [0.64, 0.56, 0.48],
          colorEnd: [0.98, 0.82, 0.70],
        }),
      );
      addPinePad(limbCurve.getPointAt(1.0), 0.94 + (1 - f) * 0.26, seed + b * 11);

      // Crooked secondary sub-branch for authentic Japanese layered silhouette
      const subYaw = yaw + (b % 2 === 0 ? 0.68 : -0.68);
      const sOrigin = limbCurve.getPointAt(0.54);
      const sReach = reach * 0.54;
      const sEnd = new THREE.Vector3(
        sOrigin.x + Math.sin(subYaw) * sReach,
        sOrigin.y + 0.38,
        sOrigin.z + Math.cos(subYaw) * sReach,
      );
      const subCurve = new THREE.CatmullRomCurve3([
        sOrigin,
        sOrigin.clone().lerp(sEnd, 0.5).add(new THREE.Vector3(0, -0.14, 0)),
        sEnd,
      ]);
      woodParts.push(buildTaperedTube(subCurve, 0.075, 0.022, 4, 5, { gnarl: 0.06, seed: seed + b * 9.1 }));
      addPinePad(sEnd, 0.78 + (1 - f) * 0.18, seed + b * 19 + 3);

      // Tertiary outer fork twig on lower broader limbs for rich silhouette breakup
      if (f < 0.65) {
        const tertYaw = yaw + (b % 2 === 0 ? -0.58 : 0.58);
        const tOrigin = limbCurve.getPointAt(0.76);
        const tEnd = new THREE.Vector3(
          tOrigin.x + Math.sin(tertYaw) * (reach * 0.36),
          tOrigin.y + 0.42,
          tOrigin.z + Math.cos(tertYaw) * (reach * 0.36),
        );
        woodParts.push(
          buildTaperedTube(
            new THREE.CatmullRomCurve3([tOrigin, tOrigin.clone().lerp(tEnd, 0.5), tEnd]),
            0.048,
            0.018,
            3,
            4,
            { gnarl: 0.05, seed: seed + b * 13.7 },
          ),
        );
        addPinePad(tEnd, 0.62, seed + b * 29 + 7);
      }
    }

    // Crown apex pad
    addPinePad(trunkCurve.getPointAt(0.98).add(new THREE.Vector3(0, 0.35, 0)), 1.08, seed + 99);

    const wood = mergeGeosColor(woodParts);
    const canopy = mergeGeosColor(canopyParts);
    applyCrownNormals(canopy, height * 0.68, 0.46, height * 0.35, height + 2.4, 0.66, 1.08);
    for (const g of woodParts) g.dispose();
    for (const g of canopyParts) g.dispose();
    return { wood, canopy };
  };

  const buildPineAndSakura = () => {
    const pineVars = [buildPineVariant(0), buildPineVariant(1), buildPineVariant(2), buildPineVariant(3)];
    const PER_VAR = isSoftwareGl ? 44 : 108;
    const pineWoodInsts = pineVars.map((v) => {
      const im = new THREE.InstancedMesh(v.wood, pineTrunkMat, PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
      }
      return im;
    });
    const pineCanInsts = pineVars.map((v) => {
      const im = new THREE.InstancedMesh(v.canopy, pineCanopyMat, PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
        im.customDepthMaterial = pineDepthMat;
      }
      return im;
    });
    const counts = [0, 0, 0, 0];

    for (let i = 0; i < 1600 && counts[0] + counts[1] + counts[2] + counts[3] < PER_VAR * 4; i++) {
      let rx: number;
      let rz: number;
      if (i % 2 === 0) {
        // Feature scenic pines framing mountain curves cleanly outside sightlines
        const u = (i * 0.381966 + hash2(i, 6.2) * 0.05) % 1.0;
        const s = sampleTrackAtDistance(u * trackLength);
        const side = i % 4 === 0 ? 1 : -1;
        const dist = halfRoadWidth + shoulderW + 6.6 + hash2(i, 4.7) * 62;
        rx = s.x + s.rx * side * dist;
        rz = s.z + s.rz * side * dist;
      } else {
        rx = (hash2(i * 2.13, 8.1) - 0.5) * 1480;
        rz = (hash2(i * 1.49, 4.7) - 0.5) * 1280 + 75;
      }
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 5.6) continue;
      const y = sampleMinTerrainY(rx, rz, 0.85);
      if (y < 0.25 || y > 80) continue;

      const v = i % 4;
      if (counts[v] >= PER_VAR) continue;

      const { scale: sc, ageNorm } = computeForestScale(i + 9000, rx, rz, y, 0.54, 2.02, 30);
      const yaw = hash2(i, 3.9) * Math.PI * 2;
      const lean = (hash2(i, 2.5) - 0.5) * 0.14;
      const tint = new THREE.Color().setHSL(
        0.26 + (hash2(i, 8.2) - 0.5) * 0.06,
        0.20 + hash2(i, 5.1) * 0.12,
        0.88 - ageNorm * 0.19 + (hash2(i, 6.4) - 0.5) * 0.12,
      );

      dummy.position.set(rx, y + 0.12, rz);
      dummy.rotation.set(lean * 0.45, yaw, lean);
      dummy.scale.set(sc * (0.85 + ageNorm * 0.20 + hash2(i, 1.5) * 0.16), sc, sc);
      dummy.updateMatrix();
      const idx = counts[v]++;
      pineWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      pineCanInsts[v].setMatrixAt(idx, dummy.matrix);
      pineCanInsts[v].setColorAt(idx, tint);
    }

    for (let v = 0; v < pineVars.length; v++) {
      for (const im of [pineWoodInsts[v], pineCanInsts[v]]) {
        im.count = counts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 220, !isSoftwareGl);
      }
    }
  }; // end buildPineAndSakura

  // 8b2. Deciduous Mountain Broadleaf Trees (Beech / Oak / Maple / Keyaki Zelkova) — 4 Asymmetric Variants
  const buildBroadleafVariant = (variantIdx: number): { wood: THREE.BufferGeometry; canopy: THREE.BufferGeometry } => {
    const seed = variantIdx * 31.1 + 5.7;
    const isZelkova = variantIdx === 3;
    const height = variantIdx === 0 ? 7.8 : variantIdx === 1 ? 9.0 : variantIdx === 2 ? 7.0 : 10.6;
    const woodParts: THREE.BufferGeometry[] = [];
    const canopyParts: THREE.BufferGeometry[] = [];

    const leanX = variantIdx === 1 ? -0.35 : variantIdx === 2 ? 0.42 : variantIdx === 3 ? -0.22 : 0.18;
    const leanZ = variantIdx === 1 ? 0.28 : variantIdx === 2 ? -0.22 : variantIdx === 3 ? 0.16 : -0.14;
    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.4, 0),
      new THREE.Vector3(leanX * 0.35, 1.25, leanZ * 0.35),
      new THREE.Vector3(leanX * 0.85, height * (isZelkova ? 0.48 : 0.44), leanZ * 0.85),
    ]);
    woodParts.push(
      buildTaperedTube(trunkCurve, isZelkova ? 0.38 : 0.34, isZelkova ? 0.18 : 0.16, 9, 8, {
        rootFlare: 0.28,
        rootLobes: 5,
        gnarl: 0.08,
        seed,
        uvU: 1.6,
        uvVScale: 0.4,
        colorStart: [0.54, 0.52, 0.48],
        colorEnd: [0.94, 0.90, 0.85],
      }),
    );

    // 4 flared root buttress spurs visually gripping the mountain slope
    for (let r = 0; r < 4; r++) {
      const ra = (r / 4) * Math.PI * 2 + seed * 0.5 + (hash2(r, variantIdx + 4) - 0.5) * 0.40;
      const rLen = 1.05 + hash2(r * 5, variantIdx) * 0.48;
      woodParts.push(
        buildTaperedTube(
          new THREE.CatmullRomCurve3([
            new THREE.Vector3(Math.cos(ra) * 0.18, 0.42, Math.sin(ra) * 0.18),
            new THREE.Vector3(Math.cos(ra) * rLen * 0.56, -0.02, Math.sin(ra) * rLen * 0.56),
            new THREE.Vector3(Math.cos(ra) * rLen, -0.68, Math.sin(ra) * rLen),
          ]),
          0.14,
          0.042,
          4,
          5,
          { gnarl: 0.07, seed: seed + r * 3.8, colorStart: [0.46, 0.45, 0.40], colorEnd: [0.60, 0.57, 0.51] },
        ),
      );
    }

    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');

    const addLeafCluster = (center: THREE.Vector3, scale: number, clSeed: number, count = 4) => {
      for (let k = 0; k < count; k++) {
        const yaw = clSeed * 1.3 + (k / count) * Math.PI * 2 + (hash2(clSeed, k) - 0.5) * 0.5;
        const pitch = -0.38 + (k % 2) * 0.48 + (hash2(k, clSeed) - 0.5) * 0.30;
        const roll = (hash2(k * 7, clSeed) - 0.5) * 0.38;
        const spray = buildCurvedSpray(2.85 * scale, 2.75 * scale, {
          droop: -0.24,
          cup: 0.30,
          segX: 2,
          segY: 2,
          centered: true,
          innerAo: 0.48 + (k % 2) * 0.12,
          outerAo: 1.06,
        });
        tmpE.set(pitch, yaw, roll);
        tmpQ.setFromEuler(tmpE);
        tmpM.compose(
          new THREE.Vector3(
            center.x + Math.sin(yaw) * 0.45 * scale,
            center.y + (k % 2 === 0 ? 0.28 : -0.18) * scale,
            center.z + Math.cos(yaw) * 0.45 * scale,
          ),
          tmpQ,
          new THREE.Vector3(1, 1, 1),
        );
        spray.applyMatrix4(tmpM);
        canopyParts.push(spray);
      }
    };

    const forkBase = trunkCurve.getPointAt(0.92);
    const primaryCount = isZelkova ? 7 : variantIdx === 1 ? 6 : 5;
    for (let b = 0; b < primaryCount; b++) {
      const ang = (b / primaryCount) * Math.PI * 2 + seed + (hash2(b, variantIdx + 2) - 0.5) * 0.46;
      const reach = (isZelkova ? 2.6 : 2.15 + hash2(b * 3, variantIdx + 4) * 1.48) * (variantIdx === 1 ? 1.08 : 0.96);
      const topH = height * ((isZelkova ? 0.88 : 0.76) + hash2(b, variantIdx + 8) * 0.24);
      const pMid = new THREE.Vector3(
        forkBase.x + Math.cos(ang) * reach * (isZelkova ? 0.44 : 0.52),
        forkBase.y + (topH - forkBase.y) * (isZelkova ? 0.62 : 0.56),
        forkBase.z + Math.sin(ang) * reach * (isZelkova ? 0.44 : 0.52),
      );
      const pEnd = new THREE.Vector3(
        forkBase.x + Math.cos(ang) * reach,
        topH,
        forkBase.z + Math.sin(ang) * reach,
      );
      const limbCurve = new THREE.CatmullRomCurve3([forkBase.clone(), pMid, pEnd]);
      woodParts.push(
        buildTaperedTube(limbCurve, isZelkova ? 0.145 : 0.135, 0.036, 5, 6, {
          gnarl: 0.07,
          seed: seed + b * 4.1,
          colorStart: [0.68, 0.66, 0.62],
          colorEnd: [0.95, 0.92, 0.88],
        }),
      );
      addLeafCluster(pEnd, 1.06 + hash2(b, seed) * 0.22, seed + b * 17, 5);

      // Secondary asymmetric fork twig
      const subAng = ang + (b % 2 === 0 ? 0.58 : -0.58);
      const subStart = limbCurve.getPointAt(0.55);
      const subEnd = new THREE.Vector3(
        subStart.x + Math.cos(subAng) * reach * 0.58,
        subStart.y + 1.15 + hash2(b * 9, variantIdx) * 0.65,
        subStart.z + Math.sin(subAng) * reach * 0.58,
      );
      woodParts.push(
        buildTaperedTube(
          new THREE.CatmullRomCurve3([subStart, subStart.clone().lerp(subEnd, 0.5), subEnd]),
          0.075,
          0.024,
          4,
          5,
          { gnarl: 0.05, seed: seed + b * 7.3 },
        ),
      );
      addLeafCluster(subEnd, 0.90, seed + b * 23 + 5, 4);

      // Fine outer tertiary fork twig for airy irregular broadleaf silhouette
      if (b % 2 === 0 || isZelkova) {
        const tertAng = ang + (b % 2 === 0 ? -0.46 : 0.46);
        const tStart = limbCurve.getPointAt(0.76);
        const tEnd = new THREE.Vector3(
          tStart.x + Math.cos(tertAng) * reach * 0.42,
          tStart.y + 0.95 + hash2(b, seed + 5) * 0.48,
          tStart.z + Math.sin(tertAng) * reach * 0.42,
        );
        woodParts.push(
          buildTaperedTube(
            new THREE.CatmullRomCurve3([tStart, tStart.clone().lerp(tEnd, 0.5), tEnd]),
            0.048,
            0.018,
            3,
            4,
            { gnarl: 0.04, seed: seed + b * 11.4 },
          ),
        );
        addLeafCluster(tEnd, 0.72, seed + b * 31 + 2, 3);
      }
    }

    // Lush interior + central crown dome cluster for full billowing silhouette
    addLeafCluster(new THREE.Vector3(forkBase.x, height * 0.72, forkBase.z), 0.94, seed + 67, 4);
    addLeafCluster(new THREE.Vector3(forkBase.x, height + 0.38, forkBase.z), isZelkova ? 1.28 : 1.20, seed + 101, 5);

    const wood = mergeGeosColor(woodParts);
    const canopy = mergeGeosColor(canopyParts);
    applyCrownNormals(canopy, height * 0.74, 0.58, height * 0.36, height + 2.4, 0.62, 1.08);
    for (const g of woodParts) g.dispose();
    for (const g of canopyParts) g.dispose();
    return { wood, canopy };
  };

  // Volumetric multi-spray shrub clump (never 3 flat intersecting X planes!)
  const buildShrubVariant = (variantIdx: number): THREE.BufferGeometry => {
    const seed = variantIdx * 13.7 + 2.5;
    const parts: THREE.BufferGeometry[] = [];
    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
    const rays = variantIdx === 0 ? 8 : 7;
    for (let k = 0; k < rays; k++) {
      const yaw = (k / rays) * Math.PI * 2 + seed + (hash2(k, variantIdx) - 0.5) * 0.35;
      const tilt = -0.35 - hash2(k, variantIdx + 3) * 0.38;
      const sc = 0.82 + hash2(k * 5, variantIdx) * 0.42;
      const s = buildCurvedSpray(1.75 * sc, 1.85 * sc, {
        droop: -0.28,
        cup: 0.32,
        segX: 2,
        segY: 2,
        innerAo: 0.45,
        outerAo: 1.02,
      });
      tmpE.set(tilt, yaw, (hash2(k, seed) - 0.5) * 0.25);
      tmpQ.setFromEuler(tmpE);
      tmpM.compose(
        new THREE.Vector3(Math.sin(yaw) * 0.22, -0.05, Math.cos(yaw) * 0.22),
        tmpQ,
        new THREE.Vector3(1, 1, 1),
      );
      s.applyMatrix4(tmpM);
      parts.push(s);
    }
    const merged = mergeGeosColor(parts);
    for (const p of parts) p.dispose();
    return merged;
  };

  const buildBroadleafAndShrubs = () => {
    const decVars = [buildBroadleafVariant(0), buildBroadleafVariant(1), buildBroadleafVariant(2), buildBroadleafVariant(3)];
    const PER_VAR = isSoftwareGl ? 36 : 92;
    const decWoodInsts = decVars.map((v) => {
      const im = new THREE.InstancedMesh(v.wood, broadleafTrunkMat, PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
      }
      return im;
    });
    const decCanInsts = decVars.map((v) => {
      const im = new THREE.InstancedMesh(v.canopy, decMat, PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
        im.customDepthMaterial = decDepthMat;
      }
      return im;
    });
    const counts = [0, 0, 0, 0];

    for (let i = 0; i < 1500 && counts[0] + counts[1] + counts[2] + counts[3] < PER_VAR * 4; i++) {
      let rx: number;
      let rz: number;
      if (i % 2 === 0) {
        const u = (i * 0.754877 + hash2(i, 3.8) * 0.04) % 1.0;
        const s = sampleTrackAtDistance(u * trackLength);
        const side = i % 4 === 0 ? -1 : 1;
        const dist = halfRoadWidth + shoulderW + 6.6 + hash2(i, 2.9) * 65;
        rx = s.x + s.rx * side * dist;
        rz = s.z + s.rz * side * dist;
      } else {
        rx = (hash2(i * 3.17, 2.91) - 0.5) * 1480;
        rz = (hash2(i * 1.83, 6.41) - 0.5) * 1280 + 60;
      }
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 5.8) continue;
      const y = sampleMinTerrainY(rx, rz, 0.9);
      if (y < 0.25 || y > 70) continue;

      const v = i % 4;
      if (counts[v] >= PER_VAR) continue;

      const { scale: sc, ageNorm } = computeForestScale(i + 13000, rx, rz, y, 0.54, 1.88, 26);
      const yaw = hash2(i, 8.8) * Math.PI * 2;
      // Rich Japanese mountain palette: deep olive/forest beech greens + subtle early-autumn amber-russet maples
      const seasonal = hash2(i, 1.7);
      const tint =
        seasonal > 0.88
          ? new THREE.Color().setHSL(0.04 + hash2(i, 3.2) * 0.05, 0.48, 0.60 + hash2(i, 5.5) * 0.14)
          : seasonal > 0.79
          ? new THREE.Color().setHSL(0.11 + hash2(i, 3.2) * 0.04, 0.40, 0.68 + hash2(i, 5.5) * 0.14)
          : new THREE.Color().setHSL(0.24 + (hash2(i, 3.2) - 0.5) * 0.07, 0.22 + hash2(i, 6.6) * 0.12, 0.88 - ageNorm * 0.19 + (hash2(i, 5.5) - 0.5) * 0.12);

      dummy.position.set(rx, y + 0.12, rz);
      dummy.rotation.set((hash2(i, 2.2) - 0.5) * 0.065, yaw, (hash2(i, 7.1) - 0.5) * 0.065);
      dummy.scale.set(sc * (0.86 + ageNorm * 0.19 + hash2(i, 5.9) * 0.16), sc, sc * (0.86 + ageNorm * 0.19 + hash2(i, 6.3) * 0.16));
      dummy.updateMatrix();
      const idx = counts[v]++;
      decWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      decCanInsts[v].setMatrixAt(idx, dummy.matrix);
      decCanInsts[v].setColorAt(idx, tint);
    }

    for (let v = 0; v < decVars.length; v++) {
      for (const im of [decWoodInsts[v], decCanInsts[v]]) {
        im.count = counts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 220, !isSoftwareGl);
      }
    }

    // Stately Japanese Mountain Oak (Mizunara) — 3 Dedicated Broad-Crowned Hero Variants with Oak Bark PBR
    const buildOakVariant = (variantIdx: number): { wood: THREE.BufferGeometry; canopy: THREE.BufferGeometry } => {
      const seed = variantIdx * 41.7 + 12.3;
      const height = variantIdx === 0 ? 10.2 : variantIdx === 1 ? 11.6 : 9.4;
      const woodParts: THREE.BufferGeometry[] = [];
      const canopyParts: THREE.BufferGeometry[] = [];
      const lx = variantIdx === 1 ? 0.34 : variantIdx === 2 ? -0.44 : 0.12;
      const lz = variantIdx === 1 ? -0.24 : variantIdx === 2 ? 0.18 : 0.28;

      const trunkCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, -1.5, 0),
        new THREE.Vector3(lx * 0.3, 1.5, lz * 0.3),
        new THREE.Vector3(lx, height * 0.42, lz),
      ]);
      woodParts.push(
        buildTaperedTube(trunkCurve, variantIdx === 1 ? 0.48 : 0.44, 0.22, 10, 9, {
          rootFlare: 0.34,
          rootLobes: 6,
          gnarl: 0.09,
          seed,
          uvU: 1.8,
          uvVScale: 0.38,
          colorStart: [0.50, 0.48, 0.44],
          colorEnd: [0.92, 0.88, 0.82],
        }),
      );

      // 5 muscular exposed oak buttress roots anchoring firmly into mountain soil
      for (let r = 0; r < 5; r++) {
        const ra = (r / 5) * Math.PI * 2 + seed * 0.6 + (hash2(r, variantIdx + 7) - 0.5) * 0.35;
        const rLen = 1.25 + hash2(r * 7, variantIdx) * 0.55;
        woodParts.push(
          buildTaperedTube(
            new THREE.CatmullRomCurve3([
              new THREE.Vector3(Math.cos(ra) * 0.22, 0.52, Math.sin(ra) * 0.22),
              new THREE.Vector3(Math.cos(ra) * rLen * 0.58, 0.02, Math.sin(ra) * rLen * 0.58),
              new THREE.Vector3(Math.cos(ra) * rLen, -0.74, Math.sin(ra) * rLen),
            ]),
            0.165,
            0.048,
            4,
            5,
            { gnarl: 0.08, seed: seed + r * 4.3, colorStart: [0.44, 0.43, 0.38], colorEnd: [0.58, 0.55, 0.49] },
          ),
        );
      }

      const tmpM = new THREE.Matrix4();
      const tmpQ = new THREE.Quaternion();
      const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');
      const addOakCluster = (center: THREE.Vector3, scale: number, cSeed: number, count = 5) => {
        for (let k = 0; k < count; k++) {
          const yaw = cSeed * 1.1 + (k / count) * Math.PI * 2 + (hash2(cSeed, k) - 0.5) * 0.45;
          const pitch = -0.34 + (k % 2) * 0.42 + (hash2(k, cSeed) - 0.5) * 0.28;
          const s = buildCurvedSpray(3.05 * scale, 2.95 * scale, {
            droop: -0.26,
            cup: 0.32,
            segX: 2,
            segY: 2,
            centered: true,
            innerAo: 0.44 + (k % 2) * 0.14,
            outerAo: 1.06,
          });
          tmpE.set(pitch, yaw, (hash2(k * 5, cSeed) - 0.5) * 0.34);
          tmpQ.setFromEuler(tmpE);
          tmpM.compose(
            new THREE.Vector3(
              center.x + Math.sin(yaw) * 0.48 * scale,
              center.y + (k % 2 === 0 ? 0.32 : -0.18) * scale,
              center.z + Math.cos(yaw) * 0.48 * scale,
            ),
            tmpQ,
            new THREE.Vector3(1, 1, 1),
          );
          s.applyMatrix4(tmpM);
          canopyParts.push(s);
        }
      };

      const fork = trunkCurve.getPointAt(0.92);
      const bCount = variantIdx === 1 ? 6 : 5;
      for (let b = 0; b < bCount; b++) {
        const ang = (b / bCount) * Math.PI * 2 + seed + (hash2(b, variantIdx) - 0.5) * 0.44;
        const reach = (3.2 + hash2(b * 3, variantIdx + 2) * 1.65) * (variantIdx === 2 ? 0.94 : 1.04);
        const topH = height * (0.72 + hash2(b, variantIdx + 5) * 0.26);
        const pMid = new THREE.Vector3(fork.x + Math.cos(ang) * reach * 0.52, fork.y + (topH - fork.y) * 0.42, fork.z + Math.sin(ang) * reach * 0.52);
        const pEnd = new THREE.Vector3(fork.x + Math.cos(ang) * reach, topH, fork.z + Math.sin(ang) * reach);
        const limb = new THREE.CatmullRomCurve3([fork.clone(), pMid, pEnd]);
        woodParts.push(
          buildTaperedTube(limb, 0.18, 0.044, 6, 6, {
            gnarl: 0.09,
            seed: seed + b * 4.7,
            colorStart: [0.64, 0.61, 0.56],
            colorEnd: [0.92, 0.88, 0.82],
          }),
        );
        addOakCluster(pEnd, 1.16, seed + b * 17, 5);

        const sAng = ang + (b % 2 === 0 ? 0.62 : -0.62);
        const sOrig = limb.getPointAt(0.52);
        const sEnd = new THREE.Vector3(
          sOrig.x + Math.cos(sAng) * reach * 0.56,
          sOrig.y + 1.25 + hash2(b * 7, variantIdx) * 0.72,
          sOrig.z + Math.sin(sAng) * reach * 0.56,
        );
        woodParts.push(buildTaperedTube(new THREE.CatmullRomCurve3([sOrig, sOrig.clone().lerp(sEnd, 0.5), sEnd]), 0.095, 0.028, 4, 5, { gnarl: 0.07, seed: seed + b * 9.3 }));
        addOakCluster(sEnd, 0.96, seed + b * 23, 4);

        const tAng = ang + (b % 2 === 0 ? -0.48 : 0.48);
        const tOrig = limb.getPointAt(0.76);
        const tEnd = new THREE.Vector3(
          tOrig.x + Math.cos(tAng) * reach * 0.40,
          tOrig.y + 0.92,
          tOrig.z + Math.sin(tAng) * reach * 0.40,
        );
        woodParts.push(buildTaperedTube(new THREE.CatmullRomCurve3([tOrig, tOrig.clone().lerp(tEnd, 0.5), tEnd]), 0.056, 0.020, 3, 4, { gnarl: 0.06, seed: seed + b * 13.1 }));
        addOakCluster(tEnd, 0.78, seed + b * 31, 3);
      }
      addOakCluster(new THREE.Vector3(fork.x, height * 0.70, fork.z), 1.04, seed + 71, 4);
      addOakCluster(new THREE.Vector3(fork.x, height + 0.55, fork.z), 1.32, seed + 109, 5);

      const wood = mergeGeosColor(woodParts);
      const canopy = mergeGeosColor(canopyParts);
      applyCrownNormals(canopy, height * 0.70, 0.58, height * 0.34, height + 2.8, 0.60, 1.08);
      for (const g of woodParts) g.dispose();
      for (const g of canopyParts) g.dispose();
      return { wood, canopy };
    };

    const oakVars = [buildOakVariant(0), buildOakVariant(1), buildOakVariant(2)];
    const OAK_PER_VAR = isSoftwareGl ? 24 : 58;
    const oakWoodInsts = oakVars.map((v) => {
      const im = new THREE.InstancedMesh(v.wood, oakTrunkMat, OAK_PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
      }
      return im;
    });
    const oakCanInsts = oakVars.map((v) => {
      const im = new THREE.InstancedMesh(v.canopy, decMat, OAK_PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
        im.customDepthMaterial = decDepthMat;
      }
      return im;
    });
    const oakCounts = [0, 0, 0];
    for (let i = 0; i < 950 && oakCounts[0] + oakCounts[1] + oakCounts[2] < OAK_PER_VAR * 3; i++) {
      let rx: number;
      let rz: number;
      if (i % 2 === 0) {
        const u = (i * 0.618033 + hash2(i, 7.1) * 0.05) % 1.0;
        const s = sampleTrackAtDistance(u * trackLength);
        const side = i % 4 === 0 ? 1 : -1;
        const dist = halfRoadWidth + shoulderW + 7.2 + hash2(i, 4.9) * 58;
        rx = s.x + s.rx * side * dist;
        rz = s.z + s.rz * side * dist;
      } else {
        rx = (hash2(i * 2.71, 5.13) - 0.5) * 1440;
        rz = (hash2(i * 1.93, 3.81) - 0.5) * 1240 + 60;
      }
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
      if (Math.sqrt(findClosestTrackPoint(rx, rz).distanceSq) < halfRoadWidth + shoulderW + 6.0) continue;
      const y = sampleMinTerrainY(rx, rz, 1.0);
      if (y < 0.25 || y > 68) continue;
      const v = i % 3;
      if (oakCounts[v] >= OAK_PER_VAR) continue;
      const { scale: sc, ageNorm } = computeForestScale(i + 17000, rx, rz, y, 0.58, 1.94, 28);
      const seasonal = hash2(i, 9.4);
      const tint =
        seasonal > 0.85
          ? new THREE.Color().setHSL(0.10 + hash2(i, 2.3) * 0.04, 0.36, 0.68 + hash2(i, 4.1) * 0.14)
          : new THREE.Color().setHSL(0.25 + (hash2(i, 2.3) - 0.5) * 0.06, 0.22 + hash2(i, 6.1) * 0.12, 0.84 - ageNorm * 0.18 + (hash2(i, 4.1) - 0.5) * 0.12);
      dummy.position.set(rx, y + 0.14, rz);
      dummy.rotation.set((hash2(i, 3.1) - 0.5) * 0.055, hash2(i, 8.2) * Math.PI * 2, (hash2(i, 5.4) - 0.5) * 0.055);
      dummy.scale.set(sc * (0.90 + ageNorm * 0.20), sc, sc * (0.90 + ageNorm * 0.20));
      dummy.updateMatrix();
      const idx = oakCounts[v]++;
      oakWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      oakCanInsts[v].setMatrixAt(idx, dummy.matrix);
      oakCanInsts[v].setColorAt(idx, tint);
    }
    for (let v = 0; v < oakVars.length; v++) {
      for (const im of [oakWoodInsts[v], oakCanInsts[v]]) {
        im.count = oakCounts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 220, !isSoftwareGl);
      }
    }

    // Lush Volumetric Mountain Shrubs & Forest-Edge Bushes (2 variants)
    const shrubVars = [buildShrubVariant(0), buildShrubVariant(1)];
    const SHRUB_PER_VAR = isSoftwareGl ? 130 : 280;
    const shrubInsts = shrubVars.map((sg) => {
      const im = new THREE.InstancedMesh(sg, shrubMat, SHRUB_PER_VAR);
      if (!isSoftwareGl) im.receiveShadow = true;
      return im;
    });
    const shCounts = [0, 0];
    const totalShrubs = SHRUB_PER_VAR * 2;
    for (let i = 0; i < totalShrubs; i++) {
      let sx: number;
      let sz: number;
      if (i % 3 !== 2) {
        // Organic verge shrubs tucked outside guardrails softening forest-to-road transition
        const u = (i / totalShrubs + (hash2(i, 4.1) - 0.5) * 0.006 + 1) % 1;
        const s = sampleTrackAtDistance(u * trackLength);
        const side = i % 2 === 0 ? 1 : -1;
        const dist = halfRoadWidth + shoulderW + 2.5 + Math.pow(hash2(i, 5.9), 0.72) * 14.5;
        sx = s.x + s.rx * side * dist;
        sz = s.z + s.rz * side * dist;
      } else {
        sx = (hash2(i * 2.41, 1.8) - 0.5) * 1200;
        sz = (hash2(i * 1.97, 7.3) - 0.5) * 1050 + 60;
        if (sz < -245 && sz > -820 && Math.abs(sx + 25) < 700) continue;
        if (Math.sqrt(findClosestTrackPoint(sx, sz).distanceSq) < halfRoadWidth + shoulderW + 3.0) continue;
      }
      const sy = sampleMinTerrainY(sx, sz, 0.75);
      if (sy < 0.05 || sy > 78) continue;
      const v = i % 2;
      if (shCounts[v] >= SHRUB_PER_VAR) continue;
      const sc = 0.68 + hash2(i, 9.2) * 0.88;
      dummy.position.set(sx, sy - 0.14 * sc, sz);
      dummy.rotation.set(0, hash2(i, 3.3) * Math.PI * 2, 0);
      dummy.scale.set(sc * (0.9 + hash2(i, 1.2) * 0.35), sc * (0.78 + hash2(i, 4.8) * 0.38), sc);
      dummy.updateMatrix();
      const idx = shCounts[v]++;
      shrubInsts[v].setMatrixAt(idx, dummy.matrix);
      shrubInsts[v].setColorAt(
        idx,
        new THREE.Color().setHSL(0.24 + (hash2(i, 6.4) - 0.5) * 0.07, 0.22 + hash2(i, 2.7) * 0.10, 0.68 + hash2(i, 8.1) * 0.26),
      );
    }
    for (let v = 0; v < shrubVars.length; v++) {
      const im = shrubInsts[v];
      im.count = shCounts[v];
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      addChunkedInstanced(im, 380, false, true);
    }
  }; // end buildBroadleafAndShrubs

  const buildShorelineTrees = () => {
    // 8c. Far-Shore Lake Kawaguchiko Conifer Treeline using real 3D cedar silhouettes (reflected cleanly in lake!)
    const SHORE_PER_VAR = isSoftwareGl ? 60 : 105;
    const shoreWoodInsts = farCedarVars.map((v) => new THREE.InstancedMesh(v.wood, trunkMat, SHORE_PER_VAR));
    const shoreCanInsts = farCedarVars.map((v) => new THREE.InstancedMesh(v.canopy, cedarCardMat, SHORE_PER_VAR));
    const counts = [0, 0];
    const total = SHORE_PER_VAR * 2;
    for (let i = 0; i < total; i++) {
      const tx = -740 + (i / total) * 1480 + (hash2(i, 9.1) - 0.5) * 18;
      const tz = -888 + (hash2(i, 4.3) - 0.5) * 38;
      const ty = sampleMinTerrainY(tx, tz, 1.2);
      if (ty < 0.2) continue;
      const v = i % 2;
      if (counts[v] >= SHORE_PER_VAR) continue;
      const sc = 0.95 + hash2(i, 2.7) * 1.35;
      dummy.position.set(tx, ty + 0.1, tz);
      dummy.rotation.set(0, hash2(i, 1.8) * Math.PI * 2, 0);
      dummy.scale.set(sc * 1.08, sc, sc * 1.08);
      dummy.updateMatrix();
      const idx = counts[v]++;
      shoreWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      shoreCanInsts[v].setMatrixAt(idx, dummy.matrix);
      shoreCanInsts[v].setColorAt(
        idx,
        new THREE.Color().setHSL(0.32 + (hash2(i, 5.1) - 0.5) * 0.05, 0.16, 0.44 + hash2(i, 6.2) * 0.16),
      );
    }
    for (let v = 0; v < farCedarVars.length; v++) {
      for (const im of [shoreWoodInsts[v], shoreCanInsts[v]]) {
        im.count = counts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 520, false);
      }
    }
  }; // end buildShorelineTrees

  // 8d. High-Detail Japanese Cherry Blossom (Sakura / Yamazakura) — 4 Spreading Organic Variants
  const buildSakuraVariant = (variantIdx: number): { wood: THREE.BufferGeometry; canopy: THREE.BufferGeometry } => {
    const seed = variantIdx * 19.3 + 3.1;
    const isTallMountain = variantIdx === 2;
    const isCascading = variantIdx === 3;
    const forkH = variantIdx === 0 ? 3.3 : variantIdx === 1 ? 2.9 : isTallMountain ? 4.4 : 3.6;
    const woodParts: THREE.BufferGeometry[] = [];
    const canopyParts: THREE.BufferGeometry[] = [];
    const leanX = variantIdx === 0 ? 0.48 : variantIdx === 1 ? -0.44 : variantIdx === 2 ? 0.22 : -0.62;
    const leanZ = variantIdx === 0 ? -0.22 : variantIdx === 1 ? 0.34 : variantIdx === 2 ? -0.18 : 0.28;

    const trunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, -1.35, 0),
      new THREE.Vector3(leanX * 0.4, forkH * 0.44, leanZ * 0.35),
      new THREE.Vector3(leanX, forkH, leanZ),
    ]);
    woodParts.push(
      buildTaperedTube(trunkCurve, isCascading ? 0.42 : 0.37, 0.17, 9, 8, {
        rootFlare: 0.29,
        rootLobes: 5,
        gnarl: 0.10,
        seed,
        uvU: 1.6,
        uvVScale: 0.42,
        colorStart: [0.46, 0.40, 0.38],
        colorEnd: [0.84, 0.74, 0.70],
      }),
    );

    // 4 gnarled exposed sakura surface root spurs gripping the roadside slope
    for (let r = 0; r < 4; r++) {
      const ra = (r / 4) * Math.PI * 2 + seed * 0.6 + (hash2(r, variantIdx + 3) - 0.5) * 0.42;
      const rLen = 1.05 + hash2(r * 5, variantIdx) * 0.48;
      woodParts.push(
        buildTaperedTube(
          new THREE.CatmullRomCurve3([
            new THREE.Vector3(Math.cos(ra) * 0.18, 0.42, Math.sin(ra) * 0.18),
            new THREE.Vector3(Math.cos(ra) * rLen * 0.56, -0.04, Math.sin(ra) * rLen * 0.56),
            new THREE.Vector3(Math.cos(ra) * rLen, -0.68, Math.sin(ra) * rLen),
          ]),
          0.135,
          0.042,
          4,
          5,
          { gnarl: 0.08, seed: seed + r * 3.9, colorStart: [0.44, 0.39, 0.37], colorEnd: [0.62, 0.54, 0.51] },
        ),
      );
    }

    const tmpM = new THREE.Matrix4();
    const tmpQ = new THREE.Quaternion();
    const tmpE = new THREE.Euler(0, 0, 0, 'YXZ');

    const addBlossomCloud = (center: THREE.Vector3, scale: number, bSeed: number) => {
      // 5-layer luminous blossom cloud (shaded rose underside + airy sunlit outer puffs + domed crown)
      for (let k = 0; k < 5; k++) {
        const yaw = bSeed + (k / 5) * Math.PI * 2;
        const isLower = k === 0;
        const isCrown = k === 4;
        const sScale = isCrown ? 0.80 : isLower ? 0.94 : 1.0;
        const s = buildCurvedSpray(3.2 * scale * sScale, 3.0 * scale * sScale, {
          droop: isLower ? -0.40 : isCrown ? -0.18 : -0.32,
          cup: 0.30,
          segX: 2,
          segY: 2,
          centered: true,
          innerAo: isLower ? 0.56 : isCrown ? 0.80 : 0.66,
          outerAo: isLower ? 0.90 : 1.08,
        });
        tmpE.set(isCrown ? 0.02 : isLower ? -0.16 : 0.16 - (k % 2) * 0.14, yaw, (k - 2) * 0.14);
        tmpQ.setFromEuler(tmpE);
        tmpM.compose(
          new THREE.Vector3(
            center.x + (isCrown ? 0 : Math.sin(yaw) * 0.38 * scale),
            center.y + (isLower ? -0.14 : isCrown ? 0.48 : (k - 1) * 0.12) * scale,
            center.z + (isCrown ? 0 : Math.cos(yaw) * 0.38 * scale),
          ),
          tmpQ,
          new THREE.Vector3(1, 1, 1),
        );
        s.applyMatrix4(tmpM);
        canopyParts.push(s);
      }
    };

    const forkPt = trunkCurve.getPointAt(0.92);
    const limbs = isCascading ? 6 : 5;
    for (let b = 0; b < limbs; b++) {
      const ang = (b / limbs) * Math.PI * 2 + seed + (hash2(b, variantIdx) - 0.5) * 0.44;
      const reach = (isCascading ? 2.85 : 2.45) + hash2(b * 3, variantIdx + 5) * 1.18;
      const pMid = new THREE.Vector3(forkPt.x + Math.cos(ang) * reach * 0.52, forkPt.y + (isTallMountain ? 1.35 : 1.05), forkPt.z + Math.sin(ang) * reach * 0.52);
      const pEnd = new THREE.Vector3(forkPt.x + Math.cos(ang) * reach, forkPt.y + (isCascading ? 1.45 : 1.85) + hash2(b, variantIdx) * 0.70, forkPt.z + Math.sin(ang) * reach);
      const lCurve = new THREE.CatmullRomCurve3([forkPt.clone(), pMid, pEnd]);
      woodParts.push(
        buildTaperedTube(lCurve, 0.14, 0.036, 6, 6, {
          gnarl: 0.08,
          seed: seed + b * 3.1,
          colorStart: [0.58, 0.52, 0.49],
          colorEnd: [0.84, 0.74, 0.70],
        }),
      );
      addBlossomCloud(pEnd, 0.96 + hash2(b, seed) * 0.22, seed + b * 7);

      // Crooked secondary sakura limb fork showing graceful dark cherry bark beneath blossoms
      const subAng = ang + (b % 2 === 0 ? 0.62 : -0.62);
      const subStart = lCurve.getPointAt(0.55);
      const subEnd = new THREE.Vector3(
        subStart.x + Math.cos(subAng) * reach * 0.56,
        subStart.y + (isCascading ? 0.92 : 1.18),
        subStart.z + Math.sin(subAng) * reach * 0.56,
      );
      woodParts.push(
        buildTaperedTube(new THREE.CatmullRomCurve3([subStart, subStart.clone().lerp(subEnd, 0.5), subEnd]), 0.075, 0.024, 4, 5, { gnarl: 0.06, seed: seed + b * 8.1 }),
      );
      addBlossomCloud(subEnd, 0.80, seed + b * 19 + 3);

      // Delicate tertiary blossom branchlet on outer sweeping limbs
      if (b % 2 === 0 || isCascading) {
        const tAng = ang + (b % 2 === 0 ? -0.45 : 0.45);
        const tOrig = lCurve.getPointAt(0.78);
        const tEnd = new THREE.Vector3(
          tOrig.x + Math.cos(tAng) * reach * 0.36,
          tOrig.y + (isCascading ? 0.22 : 0.76),
          tOrig.z + Math.sin(tAng) * reach * 0.36,
        );
        woodParts.push(buildTaperedTube(new THREE.CatmullRomCurve3([tOrig, tOrig.clone().lerp(tEnd, 0.5), tEnd]), 0.044, 0.018, 3, 4, { gnarl: 0.05, seed: seed + b * 11.7 }));
        addBlossomCloud(tEnd, 0.62, seed + b * 27);
      }
    }
    addBlossomCloud(new THREE.Vector3(forkPt.x, forkPt.y + (isTallMountain ? 2.75 : 2.35), forkPt.z), 1.14, seed + 41);

    const wood = mergeGeosColor(woodParts);
    const canopy = mergeGeosColor(canopyParts);
    applyCrownNormals(canopy, forkPt.y + 1.5, 0.54, forkPt.y - 0.2, forkPt.y + 4.8, 0.70, 1.07);
    for (const g of woodParts) g.dispose();
    for (const g of canopyParts) g.dispose();
    return { wood, canopy };
  };

  const buildSakuraAndUnderbrush = () => {
    const sakVars = [buildSakuraVariant(0), buildSakuraVariant(1), buildSakuraVariant(2), buildSakuraVariant(3)];
    const PER_VAR = isSoftwareGl ? 24 : 52;
    const sakWoodInsts = sakVars.map((v) => {
      const im = new THREE.InstancedMesh(v.wood, cherryTrunkMat, PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
      }
      return im;
    });
    const sakCanInsts = sakVars.map((v) => {
      const im = new THREE.InstancedMesh(v.canopy, sakCardMat, PER_VAR);
      if (!isSoftwareGl) {
        im.castShadow = true;
        im.receiveShadow = true;
        im.customDepthMaterial = sakDepthMat;
      }
      return im;
    });
    const counts = [0, 0, 0, 0];
    const total = PER_VAR * 4;
    for (let i = 0; i < total * 2 && counts[0] + counts[1] + counts[2] + counts[3] < total; i++) {
      let sx: number;
      let sz: number;
      if (i % 3 !== 2) {
        // Scenic sakura framing along the mountain touge circuit
        const u = (i * 0.618033 + hash2(i, 4.1) * 0.04) % 1.0;
        const s = sampleTrackAtDistance(u * trackLength);
        const side = i % 2 === 0 ? 1 : -1;
        const dist = halfRoadWidth + shoulderW + 5.6 + hash2(i, 6.9) * 14.5;
        sx = s.x + s.rx * side * dist;
        sz = s.z + s.rz * side * dist;
      } else {
        // Natural wild mountain cherry (Yamazakura) groves dotting lower green slopes
        sx = (hash2(i * 2.29, 3.17) - 0.5) * 1180;
        sz = (hash2(i * 1.71, 6.83) - 0.5) * 1020 + 60;
        if (sz < -245 && sz > -820 && Math.abs(sx + 25) < 700) continue;
        if (Math.sqrt(findClosestTrackPoint(sx, sz).distanceSq) < halfRoadWidth + shoulderW + 5.8) continue;
      }
      const groundY = sampleMinTerrainY(sx, sz, 0.85);
      if (groundY < 0.15 || groundY > 56) continue;
      const v = i % 4;
      if (counts[v] >= PER_VAR) continue;
      const { scale: sc, ageNorm } = computeForestScale(i + 21000, sx, sz, groundY, 0.58, 1.76, 26);
      const yaw = hash2(i, 1.9) * Math.PI * 2;
      // Subtle natural blossom variation from pearl blush white to warm rose-pink
      const tint = new THREE.Color().setHSL(0.955 + (hash2(i, 6.2) - 0.5) * 0.03, 0.08 + hash2(i, 4.4) * 0.08, 0.94 - ageNorm * 0.06 + (hash2(i, 3.1) - 0.5) * 0.06);

      dummy.position.set(sx, groundY + 0.08, sz);
      dummy.rotation.set((hash2(i, 5.2) - 0.5) * 0.065, yaw, (hash2(i, 6.7) - 0.5) * 0.065);
      dummy.scale.set(sc * (0.88 + ageNorm * 0.18), sc, sc * (0.88 + ageNorm * 0.18));
      dummy.updateMatrix();
      const idx = counts[v]++;
      sakWoodInsts[v].setMatrixAt(idx, dummy.matrix);
      sakCanInsts[v].setMatrixAt(idx, dummy.matrix);
      sakCanInsts[v].setColorAt(idx, tint);
    }
    for (let v = 0; v < sakVars.length; v++) {
      for (const im of [sakWoodInsts[v], sakCanInsts[v]]) {
        im.count = counts[v];
        im.instanceMatrix.needsUpdate = true;
        if (im.instanceColor) im.instanceColor.needsUpdate = true;
        addChunkedInstanced(im, 220, !isSoftwareGl);
      }
    }
  }; // end buildSakuraAndUnderbrush

  const buildGrassRocksFernsSigns = () => {
  // 8e. Dense Curved 3D Japanese Roadside Wild Grass / Susuki Clumps (zero flat X-quads!)
  const GRASS_COUNT = isSoftwareGl ? 460 : 1200;
  const gClumpParts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const gp = new THREE.PlaneGeometry(1.75, 1.25, 1, 3);
    const gpPos = gp.attributes.position as THREE.BufferAttribute;
    const gpCols = new Float32Array(gpPos.count * 3);
    for (let v = 0; v < gpPos.count; v++) {
      const ly = gpPos.getY(v) + 0.625; // 0..1.25
      const t = THREE.MathUtils.clamp(ly / 1.25, 0, 1);
      gpPos.setY(v, ly);
      gpPos.setZ(v, Math.pow(t, 1.65) * 0.34);
      const ao = 0.55 + t * 0.50;
      gpCols[v * 3] = ao;
      gpCols[v * 3 + 1] = ao;
      gpCols[v * 3 + 2] = ao;
    }
    gp.setAttribute('color', new THREE.BufferAttribute(gpCols, 3));
    gp.computeVertexNormals();
    gp.rotateY((k * Math.PI * 2) / 3);
    gClumpParts.push(gp);
  }
  const grassClumpGeo = mergeGeosColor(gClumpParts);
  for (const gp of gClumpParts) gp.dispose();

  const grassMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.grassTuftMap,
        alphaTest: 0.30,
        side: THREE.DoubleSide,
        vertexColors: true,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.08,
      }),
    ),
    0.10, 1.85, 0.0, 1.25, 0.24,
  );
  const grassInst = new THREE.InstancedMesh(grassClumpGeo, grassMat, GRASS_COUNT);
  let gPlaced = 0;
  for (let i = 0; i < GRASS_COUNT; i++) {
    const u = (i / GRASS_COUNT + (hash2(i, 1.1) - 0.5) * 0.002 + 1) % 1;
    const s = sampleTrackAtDistance(u * trackLength);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = halfRoadWidth + shoulderW + 1.6 + Math.pow(hash2(i, 3.7), 0.78) * 12.5;
    const gx = s.x + s.rx * side * dist;
    const gz = s.z + s.rz * side * dist;
    const gy = sampleRenderedTerrainY(gx, gz);
    if (gy < -0.2) continue;
    const sc = 0.68 + hash2(i, 5.9) * 1.15;
    const yaw = hash2(i, 7.2) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.22 + (hash2(i, 4.4) - 0.5) * 0.07, 0.20, 0.70 + hash2(i, 2.2) * 0.26);

    dummy.position.set(gx, gy - 0.08 * sc, gz);
    dummy.scale.set(sc * (0.95 + hash2(i, 6.1) * 0.30), sc, sc);
    dummy.rotation.set(0, yaw, 0);
    dummy.updateMatrix();
    grassInst.setMatrixAt(gPlaced, dummy.matrix);
    grassInst.setColorAt(gPlaced, tint);
    gPlaced++;
  }
  grassInst.count = gPlaced;
  grassInst.instanceMatrix.needsUpdate = true;
  if (grassInst.instanceColor) grassInst.instanceColor.needsUpdate = true;
  addChunkedInstanced(grassInst, 380, false, true);

  // 8f. Multi-Variant Weathered Basalt / Granite Rock Outcrops & Geological Talus Clusters
  const makeSculptedRockGeo = (seed: number, stretchY: number, flatLedge: number): THREE.BufferGeometry => {
    const g = regGeo(new THREE.IcosahedronGeometry(1.42, 2));
    const pAttr = g.attributes.position as THREE.BufferAttribute;
    const cols = new Float32Array(pAttr.count * 3);
    for (let i = 0; i < pAttr.count; i++) {
      const vx = pAttr.getX(i);
      const vy = pAttr.getY(i);
      const vz = pAttr.getZ(i);
      // Directional volcanic cleavage planes + stepped rock fractures
      const cleave = Math.abs(Math.sin(vy * 3.1 + vx * 1.4 + seed)) * flatLedge;
      const r1 = ridgedFBM(vx * 1.2 + seed, vz * 1.2 + vy * 0.9 - seed, 3);
      const n = 0.72 + cleave + r1 * 0.42;
      const nx = vx * n;
      const ny = vy * n * stretchY;
      const nz = vz * n;
      pAttr.setXYZ(i, nx, ny, nz);

      // Base AO darkening + subtle mossy top patina
      const ao = THREE.MathUtils.clamp(0.66 + ny * 0.22, 0.52, 0.98);
      const mossTop = ny > 0.35 ? smoothstep(0.35, 1.0, ny) * 0.22 : 0;
      cols[i * 3] = ao * (1 - mossTop * 0.18);
      cols[i * 3 + 1] = ao * (1 + mossTop * 0.14);
      cols[i * 3 + 2] = ao * (1 - mossTop * 0.28);
    }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    g.computeVertexNormals();
    return g;
  };

  const rockGeos = [
    makeSculptedRockGeo(1.7, 0.70, 0.14), // Broad stratified boulder
    makeSculptedRockGeo(4.3, 1.08, 0.18), // Angular outcrop pinnacle
    makeSculptedRockGeo(8.9, 0.56, 0.12), // Low shelf talus block
  ];
  const rockMat = regMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.rockMap,
      normalMap: textures.rockNormal,
      normalScale: new THREE.Vector2(1.55, 1.55),
      roughnessMap: textures.rockRoughness,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.02,
      color: 0x80837b,
    }),
  );

  const CLUSTER_COUNT = isSoftwareGl ? 65 : 130;
  const MAX_PER_VARIANT = CLUSTER_COUNT * 2;
  const rockInsts = rockGeos.map((rg) => new THREE.InstancedMesh(rg, rockMat, MAX_PER_VARIANT));
  const rockVariantCounts = [0, 0, 0];

  for (let i = 0; i < 420 && rockVariantCounts[0] < CLUSTER_COUNT; i++) {
    const cx = (hash2(i * 3.1, 1.2) - 0.5) * 1100;
    const cz = (hash2(i * 1.9, 5.4) - 0.5) * 980 + 60;
    if (cz < -245 && cz > -820 && Math.abs(cx + 25) < 700) continue;
    const scAnchor = 0.85 + hash2(i, 6.7) * 2.9;
    const anchorFootR = scAnchor * 1.75;
    if (Math.sqrt(findClosestTrackPoint(cx, cz).distanceSq) < halfRoadWidth + shoulderW + 3.8 + anchorFootR) continue;
    const minY = sampleMinTerrainY(cx, cz, anchorFootR * 0.72);
    if (minY < 0.05) continue;

    // Place anchor boulder deeply embedded (~32% below minY so zero floating!)
    const v0 = i % 3;
    if (rockVariantCounts[v0] < MAX_PER_VARIANT) {
      dummy.position.set(cx, minY + scAnchor * 0.12, cz);
      dummy.rotation.set(hash2(i, 2.1) * 0.25, hash2(i, 3.2) * Math.PI * 2, hash2(i, 4.3) * 0.25);
      dummy.scale.set(scAnchor * 1.28, scAnchor * 0.82, scAnchor);
      dummy.updateMatrix();
      rockInsts[v0].setMatrixAt(rockVariantCounts[v0]++, dummy.matrix);
    }

    // Place 1-2 smaller talus rocks clustered naturally around anchor
    const sats = 1 + (i % 2);
    for (let sIdx = 0; sIdx < sats; sIdx++) {
      const ang = hash2(i + sIdx * 13, 5.1) * Math.PI * 2;
      const distR = anchorFootR + 0.6 + hash2(i + sIdx * 7, 2.9) * 3.8;
      const sx = cx + Math.cos(ang) * distR;
      const sz = cz + Math.sin(ang) * distR;
      const scSat = scAnchor * (0.35 + hash2(i, sIdx + 3.4) * 0.42);
      const satR = scSat * 1.6;
      if (Math.sqrt(findClosestTrackPoint(sx, sz).distanceSq) < halfRoadWidth + shoulderW + 3.6 + satR) continue;
      const satY = sampleMinTerrainY(sx, sz, satR * 0.7);
      if (satY < 0.05) continue;
      const vS = (i + sIdx + 1) % 3;
      if (rockVariantCounts[vS] < MAX_PER_VARIANT) {
        dummy.position.set(sx, satY + scSat * 0.10, sz);
        dummy.rotation.set(hash2(i + sIdx, 7.1) * 0.35, hash2(i + sIdx, 8.2) * Math.PI * 2, hash2(i + sIdx, 9.3) * 0.35);
        dummy.scale.set(scSat * 1.2, scSat * 0.75, scSat);
        dummy.updateMatrix();
        rockInsts[vS].setMatrixAt(rockVariantCounts[vS]++, dummy.matrix);
      }
    }
  }
  for (let v = 0; v < rockInsts.length; v++) {
    const im = rockInsts[v];
    im.count = rockVariantCounts[v];
    im.instanceMatrix.needsUpdate = true;
    addChunkedInstanced(im, 520, false);
  }

  // 8g. Arching 3D Forest Fern Clumps nestled beside mossy roadside rocks & shady banks!
  const frondGeos: THREE.BufferGeometry[] = [];
  for (let f = 0; f < 6; f++) {
    const fg = new THREE.PlaneGeometry(0.68, 1.48, 1, 6);
    const fPos = fg.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < fPos.count; k++) {
      const ly = fPos.getY(k) + 0.74;
      const t = THREE.MathUtils.clamp(ly / 1.48, 0, 1);
      fPos.setZ(k, Math.pow(t, 1.25) * 1.05);
      fPos.setY(k, Math.sin(t * Math.PI * 0.78) * 0.62);
    }
    fg.computeVertexNormals();
    fg.rotateY((f / 6) * Math.PI * 2 + (f % 2) * 0.18);
    frondGeos.push(fg);
  }
  const fernClumpGeo = mergeGeosColor(frondGeos);
  for (const fg of frondGeos) fg.dispose();
  const fernMat = enhanceFoliageMaterial(
    regMat(
      new THREE.MeshStandardMaterial({
        map: textures.fernFrondMap,
        alphaTest: 0.30,
        side: THREE.DoubleSide,
        roughness: 0.92,
        metalness: 0.0,
        envMapIntensity: 0.09,
      }),
    ),
    0.08, 1.45, 0.0, 0.75, 0.26,
  );
  const FERN_COUNT = isSoftwareGl ? 190 : 420;
  const fernInst = new THREE.InstancedMesh(fernClumpGeo, fernMat, FERN_COUNT);
  let fernPlaced = 0;
  for (let i = 0; i < FERN_COUNT; i++) {
    const u = (i / FERN_COUNT) + (hash2(i, 5.1) - 0.5) * 0.004;
    const s = sampleTrackAtDistance(u * trackLength);
    const side = i % 2 === 0 ? -1 : 1;
    const dist = halfRoadWidth + shoulderW + 2.2 + hash2(i, 8.3) * 9.2;
    const fx = s.x + s.rx * side * dist;
    const fz = s.z + s.rz * side * dist;
    const fy = sampleRenderedTerrainY(fx, fz);
    if (fy < -0.1) continue;
    const sc = 0.72 + hash2(i, 2.9) * 0.80;
    dummy.position.set(fx, fy - 0.14, fz);
    dummy.rotation.set(0, hash2(i, 9.7) * Math.PI * 2, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    fernInst.setMatrixAt(fernPlaced, dummy.matrix);
    fernInst.setColorAt(
      fernPlaced,
      new THREE.Color().setHSL(0.24 + (hash2(i, 3.3) - 0.5) * 0.05, 0.29, 0.64 + hash2(i, 7.2) * 0.22),
    );
    fernPlaced++;
  }
  fernInst.count = fernPlaced;
  fernInst.instanceMatrix.needsUpdate = true;
  if (fernInst.instanceColor) fernInst.instanceColor.needsUpdate = true;
  addChunkedInstanced(fernInst, 380, false, true);

  // 8h. Authentic Japanese Roadside Signage (Curve Chevrons, Speed 60 Discs & Route 139 Mt. Fuji Signs!)
  const signPoleMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x7b838e, metalness: 0.72, roughness: 0.38 }),
  );
  const chevronMat = regMat(
    new THREE.MeshStandardMaterial({ map: textures.signCurveChevron, roughness: 0.36, metalness: 0.12 }),
  );
  const speedMat = regMat(
    new THREE.MeshStandardMaterial({ map: textures.signSpeed60, roughness: 0.34, metalness: 0.12 }),
  );
  const routeMat = regMat(
    new THREE.MeshStandardMaterial({ map: textures.signRouteBadge, roughness: 0.38, metalness: 0.14 }),
  );

  const chevPoleGeo = regGeo(new THREE.CylinderGeometry(0.055, 0.065, 3.4, 8));
  const chevBoardGeo = regGeo(new THREE.BoxGeometry(0.95, 0.62, 0.05));
  const chevSamples = trackSamples.filter((s, idx) => idx % 10 === 0 && Math.abs(s.curvature) > 0.52);
  if (chevSamples.length > 0) {
    const chevPoles = new THREE.InstancedMesh(chevPoleGeo, signPoleMat, chevSamples.length);
    const chevBoards = new THREE.InstancedMesh(chevBoardGeo, chevronMat, chevSamples.length);
    chevSamples.forEach((s, idx) => {
      const side = s.curvature > 0 ? -1 : 1;
      const dist = halfRoadWidth + shoulderW + 0.75;
      const sx = s.x + s.rx * side * dist;
      const sz = s.z + s.rz * side * dist;
      const sy = s.y + Math.sin(s.bank) * halfRoadWidth * side;
      const yaw = Math.atan2(-s.tx, -s.tz);

      dummy.position.set(sx, sy + 0.38, sz);
      dummy.rotation.set(0, yaw, 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      chevPoles.setMatrixAt(idx, dummy.matrix);

      dummy.position.set(sx, sy + 1.92, sz);
      dummy.rotation.set(0, yaw + (s.curvature > 0 ? 0.25 : -0.25), 0);
      dummy.scale.set(s.curvature > 0 ? 1 : -1, 1, 1);
      dummy.updateMatrix();
      chevBoards.setMatrixAt(idx, dummy.matrix);
    });
    chevPoles.instanceMatrix.needsUpdate = true;
    chevBoards.instanceMatrix.needsUpdate = true;
    chevPoles.computeBoundingSphere();
    chevBoards.computeBoundingSphere();
    group.add(chevPoles, chevBoards);
  }

  const speedBackGeo = regGeo(new THREE.CylinderGeometry(0.47, 0.47, 0.036, 24));
  speedBackGeo.rotateX(Math.PI / 2);
  const speedFaceGeo = regGeo(new THREE.CircleGeometry(0.45, 24));
  for (const frac of [0.10, 0.34, 0.54, 0.78, 0.92]) {
    const s = sampleTrackAtDistance(trackLength * frac);
    const dist = halfRoadWidth + shoulderW + 0.95;
    const sx = s.x + s.rx * dist;
    const sz = s.z + s.rz * dist;
    const sy = s.y + Math.sin(s.bank) * halfRoadWidth;
    const signYaw = Math.atan2(-s.tx, -s.tz);
    const pole = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(0.06, 0.07, 4.6, 8)), signPoleMat);
    pole.position.set(sx, sy + 0.95, sz);
    group.add(pole);

    const signGrp = new THREE.Group();
    signGrp.position.set(sx, sy + 3.05, sz);
    signGrp.rotation.y = signYaw;
    const backPlate = new THREE.Mesh(speedBackGeo, signPoleMat);
    const disc = new THREE.Mesh(speedFaceGeo, speedMat);
    disc.position.z = 0.022;
    signGrp.add(backPlate, disc);
    group.add(signGrp);
  }

  for (const frac of [0.03, 0.22, 0.68]) {
    const s = sampleTrackAtDistance(trackLength * frac);
    const dist = halfRoadWidth + shoulderW + 1.25;
    const sx = s.x + s.rx * dist;
    const sz = s.z + s.rz * dist;
    const sy = s.y + Math.sin(s.bank) * halfRoadWidth;
    const yaw = Math.atan2(-s.tx, -s.tz);

    const rPole = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(0.09, 0.11, 6.2, 8)), signPoleMat);
    rPole.position.set(sx, sy + 1.75, sz);
    group.add(rPole);

    const board = new THREE.Mesh(regGeo(new THREE.BoxGeometry(2.6, 1.45, 0.08)), routeMat);
    board.position.set(sx - s.rx * 0.95, sy + 4.35, sz - s.rz * 0.95);
    board.rotation.y = yaw;
    group.add(board);

    const arm = new THREE.Mesh(regGeo(new THREE.BoxGeometry(1.15, 0.11, 0.11)), signPoleMat);
    arm.position.set(sx - s.rx * 0.55, sy + 4.35, sz - s.rz * 0.55);
    arm.rotation.y = yaw;
    group.add(arm);
  }

  }; // end buildGrassRocksFernsSigns

  const buildFujiHighRes = () => {
    // Power-of-two crisp Mount Fuji maps for proper GPU mipmapping & sharp volcanic ridges/snow gullies
    const fullW = isSoftwareGl ? 512 : isMobile ? 1024 : 2048;
    const fullH = isSoftwareGl ? 256 : isMobile ? 512 : 1024;
    const { colTex: hiCol, normTex: hiNorm, roughTex: hiRough } = buildFujiTexturesAt(fullW, fullH);
    const oldCol = snowCapMat.map;
    const oldNorm = snowCapMat.normalMap;
    const oldRough = snowCapMat.roughnessMap;
    snowCapMat.map = hiCol;
    snowCapMat.normalMap = hiNorm;
    snowCapMat.roughnessMap = hiRough;
    snowCapMat.needsUpdate = true;
    oldCol?.dispose();
    oldNorm?.dispose();
    oldRough?.dispose();
  };

  const getProgressiveTasks = () => [
    { label: 'Building Lake Kawaguchiko island & village', run: buildIslandAndVillage },
    { label: 'Placing Torii gates & road lamps', run: buildToriiAndLamps },
    { label: 'Planting Japanese cedar forest', run: buildCedarForest },
    { label: 'Adding shoreline cypress treeline', run: buildShorelineTrees },
    { label: 'Placing gnarled Japanese pines', run: buildPineAndSakura },
    { label: 'Planting broadleaf trees & mountain shrubs', run: buildBroadleafAndShrubs },
    { label: 'Adding sakura blossoms along circuit', run: buildSakuraAndUnderbrush },
    { label: 'Grounding rock clusters, grass, ferns & signage', run: buildGrassRocksFernsSigns },
    { label: 'Refining Mount Fuji snow & volcanic ridges', run: buildFujiHighRes },
  ];

  // Progressive non-blocking background loader (fallback if called directly)
  const startProgressiveLoading = (onComplete?: () => void) => {
    if (progressiveStarted || worldDisposed) return;
    progressiveStarted = true;
    const tasks = getProgressiveTasks();
    let ti = 0;
    const runNext = () => {
      if (worldDisposed) return;
      if (ti < tasks.length) {
        tasks[ti++].run();
        progressiveTimer = window.setTimeout(runNext, 12);
      } else {
        onComplete?.();
      }
    };
    progressiveTimer = window.setTimeout(runNext, 12);
  };

  let lastWet = -1;
  let lastNight = -1;

  return {
    group,
    trackSamples,
    trackLength,
    roadWidth,
    halfRoadWidth,
    minimapPoints,
    minimapBounds,
    asphaltMat,
    snowCapMat,
    fujiPeakPos,
    lampBulbMat,
    lanternGlowMat,
    lampLights,
    reflectorObject,
    smallDetailObjects,
    lakeCenter,
    sampleTrackAtDistance,
    findClosestTrackPoint,
    terrainHeightAt,
    sampleRoadSurface,
    updateShadowChunks,
    setRoadWetness: (wet: number) => {
      const w = Math.max(0, Math.min(1, wet));
      if (Math.abs(w - lastWet) < 0.005) return;
      lastWet = w;
      asphaltMat.roughness = 0.80 - w * 0.54;
      asphaltMat.clearcoat = w * 0.88;
      asphaltMat.clearcoatRoughness = 0.22 - w * 0.14;
      asphaltMat.envMapIntensity = 0.78 + w * 1.15;
    },
    setNightFactor: (night: number) => {
      const n = Math.max(0, Math.min(1, night));
      if (Math.abs(n - lastNight) < 0.005) return;
      lastNight = n;
      lampBulbMat.emissiveIntensity = 0.2 + n * 3.4;
      lanternGlowMat.emissiveIntensity = 0.25 + n * 3.0;
      houseWindowMat.emissiveIntensity = 0.1 + n * 2.4;
      for (const pl of lampLights) {
        const intensity = n * 48;
        pl.intensity = intensity;
        pl.visible = intensity > 0.25;
      }
      snowCapMat.emissiveIntensity = 0.015 + n * 0.09;
      if (bannerMatRef) bannerMatRef.emissiveIntensity = 0.22 + n * 0.65;
      reflectorMat.emissiveIntensity = 0.7 + n * 1.9;
    },
    updateAtmosphere: (elapsed: number, fogColor: THREE.Color, nightFactor: number) => {
      mistMat.uniforms.uColor.value.copy(fogColor);
      mistMat.uniforms.uTime.value = elapsed;
      mistMat.uniforms.uOpacity.value = THREE.MathUtils.lerp(0.32, 0.16, nightFactor);
      textures.waterRippleMap.offset.x = (elapsed * 0.012) % 1;
      textures.waterRippleMap.offset.y = (elapsed * 0.004) % 1;
      for (const u of windTimeUniforms) {
        u.value = elapsed;
      }
    },
    getProgressiveTasks,
    startProgressiveLoading,
    dispose: () => {
      worldDisposed = true;
      window.clearTimeout(progressiveTimer);
      for (const d of disposables) d.dispose();
    },
  };
}
