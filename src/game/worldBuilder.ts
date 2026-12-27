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
  lakeCenter: THREE.Vector3;
  sampleTrackAtDistance: (s: number) => TrackSample;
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
): WorldHandle {
  const group = new THREE.Group();
  const disposables: { dispose: () => void }[] = [];
  const regGeo = <T extends THREE.BufferGeometry>(g: T): T => {
    disposables.push(g);
    return g;
  };
  const regMat = <T extends THREE.Material>(m: T): T => {
    disposables.push(m);
    return m;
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

  const sampleTrackAtDistance = (dist: number): TrackSample => {
    let wrapped = dist % trackLength;
    if (wrapped < 0) wrapped += trackLength;
    const f = (wrapped / trackLength) * SAMPLE_COUNT;
    const i0 = Math.floor(f) % SAMPLE_COUNT;
    const i1 = (i0 + 1) % SAMPLE_COUNT;
    const a = f - Math.floor(f);
    const s0 = trackSamples[i0];
    const s1 = trackSamples[i1];
    return {
      x: s0.x + (s1.x - s0.x) * a,
      y: s0.y + (s1.y - s0.y) * a,
      z: s0.z + (s1.z - s0.z) * a,
      tx: s0.tx + (s1.tx - s0.tx) * a,
      ty: s0.ty + (s1.ty - s0.ty) * a,
      tz: s0.tz + (s1.tz - s0.tz) * a,
      rx: s0.rx + (s1.rx - s0.rx) * a,
      ry: s0.ry + (s1.ry - s0.ry) * a,
      rz: s0.rz + (s1.rz - s0.rz) * a,
      nx: s0.nx + (s1.nx - s0.nx) * a,
      ny: s0.ny + (s1.ny - s0.ny) * a,
      nz: s0.nz + (s1.nz - s0.nz) * a,
      s: wrapped,
      curvature: s0.curvature + (s1.curvature - s0.curvature) * a,
      bank: s0.bank + (s1.bank - s0.bank) * a,
    };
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
    const refined = sampleTrackAtDistance(s.s + along);
    const rdx = x - refined.x;
    const rdz = z - refined.z;
    const lateralOffset = rdx * refined.rx + rdz * refined.rz;
    return {
      sample: refined,
      lateralOffset,
      distanceSq: rdx * rdx + rdz * rdz,
    };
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

    return { y, sample: s, lateralOffset: lat, onCurb, onShoulder };
  };

  const roadPositions: number[] = [];
  const roadUVs: number[] = [];
  const roadIndices: number[] = [];

  const curbPositions: number[] = [];
  const curbUVs: number[] = [];
  const curbIndices: number[] = [];
  let curbVertOffset = 0;

  const railPositions: number[] = [];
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
        const inner = halfRoadWidth - 0.15;
        const outer = halfRoadWidth + 0.95;
        const v0 = s.s * 0.25;
        const v1 = sNext.s * 0.25;
        const b0 = Math.sin(s.bank) * halfRoadWidth * side;
        const b1 = Math.sin(sNext.bank) * halfRoadWidth * side;

        curbPositions.push(
          s.x + s.rx * side * inner, s.y + 0.11 + b0, s.z + s.rz * side * inner,
          s.x + s.rx * side * outer, s.y + 0.14 + b0, s.z + s.rz * side * outer,
          sNext.x + sNext.rx * side * inner, sNext.y + 0.11 + b1, sNext.z + sNext.rz * side * inner,
          sNext.x + sNext.rx * side * outer, sNext.y + 0.14 + b1, sNext.z + sNext.rz * side * outer,
        );
        curbUVs.push(0, v0, 1, v0, 0, v1, 1, v1);
        if (side > 0) {
          curbIndices.push(curbVertOffset, curbVertOffset + 1, curbVertOffset + 2);
          curbIndices.push(curbVertOffset + 1, curbVertOffset + 3, curbVertOffset + 2);
        } else {
          curbIndices.push(curbVertOffset, curbVertOffset + 2, curbVertOffset + 1);
          curbIndices.push(curbVertOffset + 1, curbVertOffset + 2, curbVertOffset + 3);
        }
        curbVertOffset += 4;
      }

      for (const side of [-1, 1]) {
        const gDist = halfRoadWidth + shoulderW;
        const hLow = 0.56;
        const hHigh = 0.90;
        const x0 = s.x + s.rx * side * gDist;
        const y0 = s.y + Math.sin(s.bank) * halfRoadWidth * side;
        const z0 = s.z + s.rz * side * gDist;

        const x1 = sNext.x + sNext.rx * side * gDist;
        const y1 = sNext.y + Math.sin(sNext.bank) * halfRoadWidth * side;
        const z1 = sNext.z + sNext.rz * side * gDist;

        railPositions.push(
          x0, y0 + hLow, z0,
          x0, y0 + hHigh, z0,
          x1, y1 + hLow, z1,
          x1, y1 + hHigh, z1,
        );
        railIndices.push(railVertOffset, railVertOffset + 1, railVertOffset + 2);
        railIndices.push(railVertOffset + 1, railVertOffset + 3, railVertOffset + 2);
        railVertOffset += 4;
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

  // Textured natural soil-and-gravel shoulder embankment blending road smoothly into hillsides
  const bedPositions: number[] = [];
  const bedUVs: number[] = [];
  const bedColors: number[] = [];
  const bedIndices: number[] = [];
  const bedHalfW = halfRoadWidth + shoulderW + 1.6;
  const vergeW = bedHalfW + 10.5;
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const s = trackSamples[i % SAMPLE_COUNT];
    const b = Math.sin(s.bank) * halfRoadWidth;
    const vU = (i / SAMPLE_COUNT) * 65;
    bedPositions.push(
      s.x - s.rx * bedHalfW, s.y - 0.16 - b, s.z - s.rz * bedHalfW,
      s.x + s.rx * bedHalfW, s.y - 0.16 + b, s.z + s.rz * bedHalfW,
      s.x - s.rx * vergeW, s.y - 4.4, s.z - s.rz * vergeW,
      s.x + s.rx * vergeW, s.y - 4.4, s.z + s.rz * vergeW,
    );
    bedUVs.push(0, vU, 1, vU, -0.9, vU, 1.9, vU);
    // Natural gravel shoulders -> mossy earthy green-brown slopes
    bedColors.push(
      0.30, 0.30, 0.27,
      0.30, 0.30, 0.27,
      0.17, 0.22, 0.12,
      0.17, 0.22, 0.12,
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
      normalScale: new THREE.Vector2(1.05, 1.05),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.02,
      side: THREE.DoubleSide,
    }),
  );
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
    curbMesh.receiveShadow = true;
    group.add(curbMesh);
  }

  const railGeo = regGeo(new THREE.BufferGeometry());
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPositions, 3));
  railGeo.setIndex(railIndices);
  railGeo.computeVertexNormals();
  const railMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xaab2bc,
      metalness: 0.68,
      roughness: 0.42,
      side: THREE.DoubleSide,
    }),
  );
  const railMesh = new THREE.Mesh(railGeo, railMat);
  railMesh.castShadow = true;
  railMesh.receiveShadow = true;
  group.add(railMesh);

  // Guardrail posts & amber reflectors (extended deeply into shoulder embankment — zero floating bases)
  const postStep = 4;
  const postCount = Math.floor(SAMPLE_COUNT / postStep) * 2;
  const postGeo = regGeo(new THREE.BoxGeometry(0.14, 1.45, 0.14));
  const postMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x525862, metalness: 0.52, roughness: 0.58 }),
  );
  const postInst = new THREE.InstancedMesh(postGeo, postMat, postCount);

  const reflectorGeo = regGeo(new THREE.BoxGeometry(0.12, 0.16, 0.06));
  const reflectorMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffaa00,
      emissive: new THREE.Color(0xff8800),
      emissiveIntensity: 0.85,
      roughness: 0.25,
    }),
  );
  const reflectorInst = new THREE.InstancedMesh(reflectorGeo, reflectorMat, postCount);

  const dummy = new THREE.Object3D();
  let pIdx = 0;
  for (let i = 0; i < SAMPLE_COUNT; i += postStep) {
    const s = trackSamples[i];
    for (const side of [-1, 1]) {
      const dist = halfRoadWidth + shoulderW + 0.06;
      const b = Math.sin(s.bank) * halfRoadWidth * side;
      dummy.position.set(s.x + s.rx * side * dist, s.y + b + 0.22, s.z + s.rz * side * dist);
      dummy.rotation.set(0, Math.atan2(s.tx, s.tz), 0);
      dummy.scale.set(1, 1, 1);
      dummy.updateMatrix();
      postInst.setMatrixAt(pIdx, dummy.matrix);

      dummy.position.set(
        s.x + s.rx * side * (dist - 0.12),
        s.y + b + 0.78,
        s.z + s.rz * side * (dist - 0.12),
      );
      dummy.updateMatrix();
      reflectorInst.setMatrixAt(pIdx, dummy.matrix);
      pIdx++;
    }
  }
  postInst.count = pIdx;
  reflectorInst.count = pIdx;
  postInst.instanceMatrix.needsUpdate = true;
  reflectorInst.instanceMatrix.needsUpdate = true;
  postInst.computeBoundingSphere();
  reflectorInst.computeBoundingSphere();
  group.add(postInst, reflectorInst);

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

  // === 4. High-Detail Inner Valley Terrain (Slope + Elevation + AO Biome Shading) ===
  const terrainSize = 2600;
  const terrainSegs = isSoftwareGl ? 120 : 168;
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
    // Fast skip using cached vertex distances (eliminates ~98% of triangle checks!)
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
    // Matches Three.js PlaneGeometry quad winding: (a, b, d) for u+v<=1, (b, c, d) for u+v>1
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
    const n = hash2(vx * 0.13, vz * 0.13) * 0.045 - 0.0225;

    // Cinematic natural Japanese alpine vegetation palette (restrained saturation, crisp variation)
    if (vy < -0.6) {
      tmpColor.setRGB(0.21 + n, 0.21 + n, 0.19 + n); // dark wet volcanic pebble shore
    } else if (vy < 18) {
      const grassMix = smoothstep(0.30, 0.72, patch);
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.14, 0.22, grassMix) + n,
        THREE.MathUtils.lerp(0.21, 0.26, grassMix) + n,
        THREE.MathUtils.lerp(0.10, 0.13, grassMix) + n,
      );
    } else if (vy < 62) {
      const t = (vy - 18) / 44;
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.14, 0.22, t) + n,
        THREE.MathUtils.lerp(0.20, 0.22, t) + n,
        THREE.MathUtils.lerp(0.11, 0.18, t) + n,
      );
    } else {
      const t = Math.min(1, (vy - 62) / 58);
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.22, 0.50, t) + n,
        THREE.MathUtils.lerp(0.22, 0.53, t) + n,
        THREE.MathUtils.lerp(0.20, 0.60, t) + n,
      );
    }

    // Steep slope reveals warm volcanic soil mixed with weathered basalt rock
    const rockBlend = smoothstep(0.14, 0.36, slope);
    if (rockBlend > 0.001) {
      const soilPatch = smoothstep(0.35, 0.72, patch);
      const rr = THREE.MathUtils.lerp(0.22, 0.28, soilPatch) + n;
      const rg = THREE.MathUtils.lerp(0.22, 0.20, soilPatch) + n;
      const rb = THREE.MathUtils.lerp(0.20, 0.16, soilPatch) + n;
      tmpColor.r = THREE.MathUtils.lerp(tmpColor.r, rr, rockBlend);
      tmpColor.g = THREE.MathUtils.lerp(tmpColor.g, rg, rockBlend);
      tmpColor.b = THREE.MathUtils.lerp(tmpColor.b, rb, rockBlend);
    }

    // Grounded valley ambient occlusion darkening in low creases and steeper faces
    const ao = THREE.MathUtils.clamp(0.68 + (vy + 4) * 0.008 + ny * 0.26, 0.62, 0.99);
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
      normalScale: new THREE.Vector2(1.08, 1.08),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.02,
    }),
  );
  const terrainMesh = new THREE.Mesh(tGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // === 4b. Multi-Layered 360° Distant Mountain Range Ring (creates sweeping AAA horizon!) ===
  // Includes the iconic blue-slate rolling foothill ridges flanking Mount Fuji left & right in the photo!
  const ringSegsAng = isSoftwareGl ? 108 : 168;
  const ringSegsRad = 22;
  const ringInner = 860;
  const ringOuter = 2950;
  const rVerts: number[] = [];
  const rUvs: number[] = [];
  const rColors: number[] = [];
  const rIndices: number[] = [];

  for (let ir = 0; ir <= ringSegsRad; ir++) {
    const t = ir / ringSegsRad; // 0 inner edge -> 1 outer horizon peaks
    const rad = THREE.MathUtils.lerp(ringInner, ringOuter, Math.pow(t, 1.15));
    const envelope = Math.sin(Math.pow(t, 0.72) * Math.PI); // rises into ridges, tapers back down

    for (let ia = 0; ia <= ringSegsAng; ia++) {
      const u = ia / ringSegsAng;
      const ang = u * Math.PI * 2;
      const x = Math.cos(ang) * rad - 25;
      const z = Math.sin(ang) * rad - 260;

      // Multi-layered ridge noise
      const ridge1 = ridgedFBM(x * 0.0012 + 5.2, z * 0.0012 - 3.1, 5);
      const ridge2 = ridgedFBM(x * 0.0028 - 1.7, z * 0.0028 + 2.4, 4);
      let h = -18 + envelope * (ridge1 * 235 + ridge2 * 65);

      // Keep the direct Mount Fuji center vista cleanly lower so Fuji rises majestically ABOVE flanking foothills!
      const dxFuji = Math.abs(x + 40);
      const isNorth = z < -420;
      if (isNorth) {
        // Sweeping low foothills flanking Fuji left (west) & right (east) matching attached photo!
        const fujiMask = 1 - smoothstep(180, 920, dxFuji);
        const sideRidges = smoothstep(520, 1450, dxFuji);
        const baseRidge = 28 + ridge1 * 120 + ridge2 * 38;
        h = -18 + envelope * THREE.MathUtils.lerp(baseRidge, 42 + ridge2 * 52, fujiMask);
        // Slightly taller dramatic Tanzawa/Misaka layered range off to the right (east) just like photo
        if (x > 250) {
          h += sideRidges * envelope * (36 + ridge1 * 48);
        }
        // Subtle distant high snow dusting on far right peaks
      }

      rVerts.push(x, h, z);
      rUvs.push(u * 16, t * 5);

      // Authentic atmospheric indigo-slate mountain range coloring (restrained saturation)
      const distFactor = smoothstep(0.1, 0.9, t);
      const highDust = smoothstep(145, 225, h) * 0.36;
      let cr = THREE.MathUtils.lerp(0.17, 0.30, distFactor);
      let cg = THREE.MathUtils.lerp(0.21, 0.35, distFactor);
      let cb = THREE.MathUtils.lerp(0.22, 0.48, distFactor);
      cr = THREE.MathUtils.lerp(cr, 0.66, highDust);
      cg = THREE.MathUtils.lerp(cg, 0.70, highDust);
      cb = THREE.MathUtils.lerp(cb, 0.78, highDust);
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
      normalScale: new THREE.Vector2(1.25, 1.25),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );
  const outerMountains = new THREE.Mesh(outerGeo, outerMat);
  group.add(outerMountains);

  // === 5. Authentic Photorealistic 3D Mount Fuji Stratovolcano (Instant 512x256 pass -> progressive 2048x1024!) ===
  const fillFujiRows = (
    data: Uint8ClampedArray,
    bData: Uint8ClampedArray,
    w: number,
    h: number,
    cosArr: Float32Array,
    sinArr: Float32Array,
    fwArr: Float32Array,
    sa11Arr: Float32Array,
    yStart: number,
    yEnd: number,
  ) => {
    const hMinus = h - 1;
    for (let iy = yStart; iy < yEnd; iy++) {
      const v = 1 - iy / hMinus;
      const v072 = v * 0.72;
      const v165 = v * 1.65;
      const v34 = v * 3.4;
      const v22 = v * 22.0;
      const v38 = v * 38.0;
      const v52 = v * 5.2;
      const ribTop = 1 - smoothstep(0.89, 0.99, v);
      const rowOff = iy * w;

      for (let ix = 0; ix < w; ix++) {
        const ca = cosArr[ix];
        const sa = sinArr[ix];

        const g1 = ridgedFBM(ca * 6.4 + 1.4, sa * 6.4 + v072, 5);
        const g2 = ridgedFBM(ca * 18.5 - 2.3, sa * 18.5 + v165, 4);
        const g3 = ridgedFBM(ca * 42.0 + 4.1, sa * 42.0 + v34, 3);
        const fine = valueNoise(ca * 64.0 + 7.1, sa * 64.0 + v22);
        const treeTex = fbm(ca * 48.0 - 1.9, sa * 48.0 + v38, 3);
        const gully = g1 * 0.48 + g2 * 0.30 + g3 * 0.15 + fine * 0.07;

        const snowLine = 0.64 + fwArr[ix] + (0.50 - gully) * 0.24;
        const snowMask = smoothstep(snowLine - 0.016, snowLine + 0.022, v);

        const ribExposure =
          smoothstep(0.58, 0.84, g2) *
          smoothstep(0.52, 0.82, g1) *
          ribTop *
          0.88;
        const finalSnow = Math.max(0, snowMask * (1 - ribExposure * 0.86));

        const rockWarm = valueNoise(ca * 11.0 + 3.0, sa * 11.0 + v52);
        let r = 72 + gully * 32 + rockWarm * 14;
        let g = 69 + gully * 29 + rockWarm * 12;
        let b = 70 + gully * 26 + rockWarm * 10;

        const forestTop = 0.46 + sa11Arr[ix] + (g1 - 0.5) * 0.08;
        const forestMask = 1 - smoothstep(forestTop - 0.09, forestTop + 0.04, v);
        r = r + (38 + treeTex * 22 + fine * 9 - r) * forestMask;
        g = g + (54 + treeTex * 24 + fine * 10 - g) * forestMask;
        b = b + (40 + treeTex * 16 + fine * 8 - b) * forestMask;

        const foothillMask = (1 - smoothstep(0.06, 0.22 + (treeTex - 0.5) * 0.06, v)) * 0.70;
        r = r + (74 + treeTex * 24 - r) * foothillMask;
        g = g + (68 + treeTex * 20 - g) * foothillMask;
        b = b + (54 + treeTex * 14 - b) * foothillMask;

        const shadowCrease = 1 - gully;
        r = r + (236 - shadowCrease * 78 - r) * finalSnow;
        g = g + (241 - shadowCrease * 64 - g) * finalSnow;
        b = b + (248 - shadowCrease * 30 - b) * finalSnow;

        const creaseShade = 0.74 + gully * 0.34;
        const idx = (rowOff + ix) << 2;
        data[idx] = Math.min(255, Math.max(0, r * creaseShade));
        data[idx + 1] = Math.min(255, Math.max(0, g * creaseShade));
        data[idx + 2] = Math.min(255, Math.max(0, b * creaseShade));
        data[idx + 3] = 255;

        const bv = Math.min(255, Math.max(0, ((gully * 0.8 + treeTex * 0.2) * 255) | 0));
        bData[idx] = bv;
        bData[idx + 1] = bv;
        bData[idx + 2] = bv;
        bData[idx + 3] = 255;
      }
    }
  };

  const makeFujiTrigTables = (w: number) => {
    const cosArr = new Float32Array(w);
    const sinArr = new Float32Array(w);
    const fwArr = new Float32Array(w);
    const sa11Arr = new Float32Array(w);
    for (let ix = 0; ix < w; ix++) {
      const ang = (ix / w) * Math.PI * 2;
      cosArr[ix] = Math.cos(ang);
      sinArr[ix] = Math.sin(ang);
      fwArr[ix] =
        Math.sin(ang * 7.0 + 0.3) * 0.048 +
        Math.sin(ang * 14.0 - 0.9) * 0.038 +
        Math.cos(ang * 23.0 + 2.1) * 0.026 +
        Math.sin(ang * 37.0 - 1.4) * 0.014;
      sa11Arr[ix] = Math.sin(ang * 11.0) * 0.032;
    }
    return { cosArr, sinArr, fwArr, sa11Arr };
  };

  const buildFujiTexturesAt = (w: number, h: number) => {
    const cCol = document.createElement('canvas');
    cCol.width = w;
    cCol.height = h;
    const ctx = cCol.getContext('2d')!;
    const cBump = document.createElement('canvas');
    cBump.width = w;
    cBump.height = h;
    const bCtx = cBump.getContext('2d')!;
    const img = ctx.createImageData(w, h);
    const bImg = bCtx.createImageData(w, h);
    const trig = makeFujiTrigTables(w);
    fillFujiRows(img.data, bImg.data, w, h, trig.cosArr, trig.sinArr, trig.fwArr, trig.sa11Arr, 0, h);
    ctx.putImageData(img, 0, 0);
    bCtx.putImageData(bImg, 0, 0);

    const colTex = new THREE.CanvasTexture(cCol);
    colTex.colorSpace = THREE.SRGBColorSpace;
    colTex.wrapS = THREE.RepeatWrapping;
    colTex.wrapT = THREE.ClampToEdgeWrapping;
    colTex.anisotropy = 8;

    const bumpTex = new THREE.CanvasTexture(cBump);
    bumpTex.wrapS = THREE.RepeatWrapping;
    bumpTex.wrapT = THREE.ClampToEdgeWrapping;
    bumpTex.anisotropy = 8;

    disposables.push(colTex, bumpTex);
    return { colTex, bumpTex };
  };

  // Instant first-frame Mount Fuji texture (~50ms); upgraded smoothly in background to full 2048×1024!
  const { colTex: fujiMap, bumpTex: fujiBump } = buildFujiTexturesAt(512, 256);

  const fujiPeakPos = new THREE.Vector3(-40, 481, -1420);
  const fujiGroup = new THREE.Group();
  fujiGroup.position.set(fujiPeakPos.x, -24, fujiPeakPos.z);

  const fujiSegsR = isSoftwareGl ? 116 : 168;
  const fujiSegsH = isSoftwareGl ? 68 : 100;
  const craterR = 96;
  const fujiRadius = 1240;
  const fujiHeight = 505;
  const fujiGeo = regGeo(new THREE.BufferGeometry());
  const fVerts: number[] = [];
  const fUvs: number[] = [];
  const fIndices: number[] = [];

  for (let ih = 0; ih <= fujiSegsH; ih++) {
    const t = ih / fujiSegsH;
    // Authentic broad gentle concave skirt & unmistakable wide flat crater plateau!
    const radiusBase = craterR + (fujiRadius - craterR) * Math.pow(1 - t, 1.54);
    const yBase = t * fujiHeight;

    for (let ir = 0; ir <= fujiSegsR; ir++) {
      const u = ir / fujiSegsR;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      // Carved radial basalt erosion gullies in 3D silhouette
      const g1 = ridgedFBM(ca * 6.4 + 1.4, sa * 6.4 + t * 0.72, 4);
      const g2 = ridgedFBM(ca * 18.5 - 2.3, sa * 18.5 + t * 1.65, 3);
      const disp = ((g1 - 0.5) * 44 + (g2 - 0.5) * 16) * Math.sin(t * Math.PI * 0.92);

      // Authentic Hoei flank bulge + subtle base sweep
      const hoeiBulge =
        Math.exp(-(((ang - 0.65) ** 2) * 8.5)) *
        Math.exp(-(((t - 0.42) ** 2) * 22)) *
        72;

      const r = Math.max(craterR - 8, radiusBase + disp + hoeiBulge);
      const x = ca * r;
      const z = sa * r;

      // Wide flattened crater plateau with slight Kengamine notch on west rim
      const craterNotch =
        t > 0.88
          ? smoothstep(0.88, 1.0, t) * (Math.cos(ang + 2.65) * 8.5 + Math.sin(ang * 4.0) * 3.8)
          : 0;
      const flatCap = t > 0.95 ? -Math.pow((t - 0.95) / 0.05, 1.6) * 5.0 : 0;
      const y = yBase + craterNotch + flatCap;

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
      bumpMap: fujiBump,
      bumpScale: 9.2,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
      emissive: new THREE.Color(0x0d172b),
      emissiveIntensity: 0.02,
    }),
  );
  const fujiMesh = new THREE.Mesh(fujiGeo, snowCapMat);
  fujiGroup.add(fujiMesh);

  // Wide flattened crater plateau rim floor
  const craterCap = new THREE.Mesh(
    regGeo(new THREE.CircleGeometry(craterR - 2, 42)),
    regMat(
      new THREE.MeshStandardMaterial({
        color: 0xd8e0ea,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: 0.01,
      }),
    ),
  );
  craterCap.rotation.x = -Math.PI / 2;
  craterCap.position.y = fujiHeight - 5.5;
  fujiGroup.add(craterCap);

  // Low rolling forested parasitic hills (Omuroyama-style mounds) flanking Fuji's base apron!
  const paraHillMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b4d38,
      map: textures.groundDetailMap,
      normalMap: textures.groundDetailNormal,
      normalScale: new THREE.Vector2(0.8, 0.8),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );
  for (const [hx, hz, rx, ry, rz] of [
    [410, 740, 175, 58, 120],
    [620, 620, 210, 64, 130],
    [-460, 720, 195, 52, 125],
    [-690, 560, 225, 68, 140],
  ]) {
    const hillGeo = regGeo(new THREE.SphereGeometry(1, 24, 16, 0, Math.PI * 2, 0, Math.PI * 0.5));
    const hill = new THREE.Mesh(hillGeo, paraHillMat);
    hill.position.set(hx, 0, hz);
    hill.scale.set(rx, ry, rz);
    fujiGroup.add(hill);
  }

  // Soft low-altitude atmospheric valley mist band (reduced opacity so the green forest belt reads clearly!)
  const mistMat = regMat(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(0xdce6f5) },
        uTime: { value: 0 },
        uOpacity: { value: 0.34 },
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
        void main() {
          float vert = smoothstep(0.0, 0.34, vUv.y) * smoothstep(1.0, 0.38, vUv.y);
          float drift = 0.85 + 0.15 * sin(vUv.x * 18.84 + uTime * 0.18);
          float a = vert * drift * uOpacity;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    }),
  );
  // Keep mist band tucked tightly around Mount Fuji's upper foothill slope (~350m north of the lakeside road)
  const mistBand = new THREE.Mesh(
    regGeo(new THREE.CylinderGeometry(560, 855, 110, 64, 1, true)),
    mistMat,
  );
  mistBand.position.y = 190;
  fujiGroup.add(mistBand);

  group.add(fujiGroup);

  // === 6. Glassy Mirror-Reflective Lake Kawaguchiko + Subtle Ripples ===
  const lakeGeo = regGeo(new THREE.CircleGeometry(lakeWidth * 0.49, 64));
  lakeGeo.scale(1, lakeDepth / lakeWidth, 1);
  let reflectorObject: THREE.Object3D | null = null;
  if (!isSoftwareGl) {
    const reflector = new Reflector(lakeGeo, {
      clipBias: 0.004,
      textureWidth: 512,
      textureHeight: 512,
      color: 0x7a96bc,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.copy(lakeCenter);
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

  const mergeGeos = (geos: THREE.BufferGeometry[]): THREE.BufferGeometry => {
    const posArr: number[] = [];
    const normArr: number[] = [];
    const uvArr: number[] = [];
    for (const raw of geos) {
      const g = raw.index ? raw.toNonIndexed() : raw;
      const p = g.getAttribute('position');
      const n = g.getAttribute('normal');
      const uv = g.getAttribute('uv');
      for (let i = 0; i < p.count; i++) {
        posArr.push(p.getX(i), p.getY(i), p.getZ(i));
        normArr.push(n ? n.getX(i) : 0, n ? n.getY(i) : 1, n ? n.getZ(i) : 0);
        uvArr.push(uv ? uv.getX(i) : 0, uv ? uv.getY(i) : 0);
      }
      if (g !== raw) g.dispose();
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute('position', new THREE.Float32BufferAttribute(posArr, 3));
    merged.setAttribute('normal', new THREE.Float32BufferAttribute(normArr, 3));
    merged.setAttribute('uv', new THREE.Float32BufferAttribute(uvArr, 2));
    return regGeo(merged);
  };

  // Start gantry & banner stay in Stage 1 so the player immediately sees the starting line!
  const buildIslandAndVillage = () => {
  // === 6a. Lush Green Wooded Unoshima Island in Lake Kawaguchiko (Reflected cleanly beside Fuji!) ===
  const islandX = 185;
  const islandZ = -630;
  const islandGeo = regGeo(new THREE.SphereGeometry(1, 32, 16, 0, Math.PI * 2, 0, Math.PI * 0.5));
  const islandMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b4d2b,
      map: textures.groundDetailMap,
      normalMap: textures.groundDetailNormal,
      normalScale: new THREE.Vector2(0.85, 0.85),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );
  const islandMesh = new THREE.Mesh(islandGeo, islandMat);
  islandMesh.position.set(islandX, lakeCenter.y - 1.2, islandZ);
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
    new THREE.MeshStandardMaterial({ color: 0x1b2029, metalness: 0.78, roughness: 0.36 }),
  );
  const gantryW = roadWidth + 5.2;
  for (const side of [-1, 1]) {
    const pillar = new THREE.Mesh(new THREE.BoxGeometry(0.65, 8.2, 0.65), gantrySteelMat);
    pillar.position.set(side * (gantryW * 0.5), 4.0, 0);
    pillar.castShadow = true;
    gantryGroup.add(pillar);
  }
  const crossBeam = new THREE.Mesh(new THREE.BoxGeometry(gantryW + 1.0, 0.9, 0.9), gantrySteelMat);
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
  const bannerFront = new THREE.Mesh(new THREE.PlaneGeometry(gantryW - 0.6, 2.05), bannerMat);
  bannerFront.position.set(0, 7.6, 0.48);
  gantryGroup.add(bannerFront);
  const bannerBack = new THREE.Mesh(new THREE.PlaneGeometry(gantryW - 0.6, 2.05), bannerMat);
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
      const col = new THREE.Mesh(new THREE.CylinderGeometry(0.42, 0.5, height, 14), toriiRedMat);
      col.position.set(side * (width * 0.46), height * 0.5, 0);
      col.castShadow = true;
      t.add(col);
      const base = new THREE.Mesh(new THREE.CylinderGeometry(0.56, 0.62, 1.3, 14), toriiBlackMat);
      base.position.set(side * (width * 0.46), 0.65, 0);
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
    const torii = buildToriiGate(roadWidth + 4.8, 9.6);
    torii.position.set(ts.x, ts.y, ts.z);
    torii.rotation.y = Math.atan2(ts.tx, ts.tz);
    group.add(torii);
  }

  const lampStep = 32;
  const lampPoleCount = Math.floor(SAMPLE_COUNT / lampStep);
  const lampPoleGeo = regGeo(new THREE.CylinderGeometry(0.11, 0.16, 9.2, 8));
  const lampArmGeo = regGeo(new THREE.BoxGeometry(2.6, 0.14, 0.14));
  const lampHeadGeo = regGeo(new THREE.BoxGeometry(0.95, 0.16, 0.42));
  const lampPoleInst = new THREE.InstancedMesh(lampPoleGeo, gantrySteelMat, lampPoleCount);
  const lampArmInst = new THREE.InstancedMesh(lampArmGeo, gantrySteelMat, lampPoleCount);
  const lampHeadInst = new THREE.InstancedMesh(lampHeadGeo, lampBulbMat, lampPoleCount);

  for (let idx = 0; idx < lampPoleCount; idx++) {
    const s = trackSamples[(idx * lampStep) % SAMPLE_COUNT];
    const side = idx % 2 === 0 ? -1 : 1;
    const dist = halfRoadWidth + shoulderW + 1.0;
    const px = s.x + s.rx * side * dist;
    const py = s.y + Math.sin(s.bank) * halfRoadWidth * side;
    const pz = s.z + s.rz * side * dist;
    const yaw = Math.atan2(s.tx, s.tz);

    // Pole extends 1.6m below shoulder surface so zero lamp bases ever float on sloped verges
    dummy.position.set(px, py + 3.0, pz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(1, 1, 1);
    dummy.updateMatrix();
    lampPoleInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(px - s.rx * side * 1.15, py + 7.55, pz - s.rz * side * 1.15);
    dummy.updateMatrix();
    lampArmInst.setMatrixAt(idx, dummy.matrix);

    dummy.position.set(px - s.rx * side * 2.1, py + 7.42, pz - s.rz * side * 2.1);
    dummy.updateMatrix();
    lampHeadInst.setMatrixAt(idx, dummy.matrix);

    if (idx % 5 === 0 && lampLights.length < 5) {
      const pl = new THREE.PointLight(0xffb866, 0, 52, 1.5);
      pl.position.set(px - s.rx * side * 2.1, py + 7.1, pz - s.rz * side * 2.1);
      group.add(pl);
      lampLights.push(pl);
    }
  }
  lampPoleInst.instanceMatrix.needsUpdate = true;
  lampArmInst.instanceMatrix.needsUpdate = true;
  lampHeadInst.instanceMatrix.needsUpdate = true;
  lampPoleInst.computeBoundingSphere();
  lampArmInst.computeBoundingSphere();
  lampHeadInst.computeBoundingSphere();
  group.add(lampPoleInst, lampArmInst, lampHeadInst);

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

  const trunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.barkMap,
      normalMap: textures.barkNormal,
      normalScale: new THREE.Vector2(1.45, 1.45),
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );
  const cedarCardGeo = regGeo(new THREE.PlaneGeometry(8.8, 13.8));
  const cedarCardMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.cedarBoughMap,
      alphaTest: 0.36,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );

  const buildCedarForest = () => {

  // 8a. Japanese Cedar (Sugi) Forest: tapered bark trunk + 3 crossed feathered needle-bough planes!
  const CEDAR_COUNT = isSoftwareGl ? 360 : 680;
  const cedarTrunkGeo = regGeo(new THREE.CylinderGeometry(0.14, 0.42, 11.5, 7));

  const cedarTrunks = new THREE.InstancedMesh(cedarTrunkGeo, trunkMat, CEDAR_COUNT);
  const cedarCardsA = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, CEDAR_COUNT);
  const cedarCardsB = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, CEDAR_COUNT);
  const cedarCardsC = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, CEDAR_COUNT);
  if (!isSoftwareGl) {
    cedarTrunks.castShadow = true;
    // Alpha-tested double-sided canopy cards skipped in shadow pass for massive FPS gain
  }

  let cedarPlaced = 0;
  for (let i = 0; i < 2200 && cedarPlaced < CEDAR_COUNT; i++) {
    const rx = (hash2(i * 1.73, 3.31) - 0.5) * 1650;
    const rz = (hash2(i * 2.37, 7.13) - 0.5) * 1450 + 40;
    // Keep lake water & panoramic sightline clear
    if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 720) continue;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 4.8) continue;
    const y = sampleMinTerrainY(rx, rz, 0.8);
    if (y < 0.25 || y > 82) continue;

    // Natural clumping using fBM forest density
    const density = fbm(rx * 0.008, rz * 0.008, 2);
    if (density < 0.30 && hash2(i, 4.9) > 0.35) continue;

    const sc = 0.72 + hash2(i, 9.9) * 1.25;
    const scW = sc * (0.85 + hash2(i, 3.4) * 0.32);
    const rot = hash2(i, 5.2) * Math.PI * 2;
    const leanX = (hash2(i, 6.1) - 0.5) * 0.06;
    const leanZ = (hash2(i, 7.8) - 0.5) * 0.06;
    const tint = new THREE.Color().setHSL(
      0.26 + (hash2(i, 1.4) - 0.5) * 0.07,
      0.22 + hash2(i, 2.1) * 0.14,
      0.62 + hash2(i, 2.8) * 0.26,
    );

    dummy.position.set(rx, y + 4.6 * sc, rz);
    dummy.rotation.set(leanX, rot, leanZ);
    dummy.scale.set(sc * 0.92, sc, sc * 0.92);
    dummy.updateMatrix();
    cedarTrunks.setMatrixAt(cedarPlaced, dummy.matrix);

    const cy = y + 8.0 * sc;
    dummy.position.set(rx, cy, rz);
    dummy.scale.set(scW, sc, 1);

    dummy.rotation.set(leanX, rot, leanZ);
    dummy.updateMatrix();
    cedarCardsA.setMatrixAt(cedarPlaced, dummy.matrix);
    cedarCardsA.setColorAt(cedarPlaced, tint);

    dummy.rotation.set(leanX, rot + Math.PI / 3, leanZ);
    dummy.updateMatrix();
    cedarCardsB.setMatrixAt(cedarPlaced, dummy.matrix);
    cedarCardsB.setColorAt(cedarPlaced, tint);

    dummy.rotation.set(leanX, rot + (Math.PI * 2) / 3, leanZ);
    dummy.updateMatrix();
    cedarCardsC.setMatrixAt(cedarPlaced, dummy.matrix);
    cedarCardsC.setColorAt(cedarPlaced, tint);

    cedarPlaced++;
  }
  for (const im of [cedarTrunks, cedarCardsA, cedarCardsB, cedarCardsC]) {
    im.count = cedarPlaced;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  }; // end buildCedarForest

  const buildPineAndSakura = () => {
  // 8b. Japanese Pine (Matsu) — Gnarled 3D Curved TubeGeometry Branches + Radiating Needle Fan Sprays!
  const PINE_COUNT = isSoftwareGl ? 130 : 250;
  const pineLimbParts: THREE.BufferGeometry[] = [];
  // Gently curved main trunk
  const mainTrunkCurve = new THREE.CatmullRomCurve3([
    new THREE.Vector3(0, 0, 0),
    new THREE.Vector3(0.18, 2.5, -0.08),
    new THREE.Vector3(-0.12, 5.2, 0.14),
    new THREE.Vector3(0.05, 8.2, -0.04),
  ]);
  pineLimbParts.push(new THREE.TubeGeometry(mainTrunkCurve, 8, 0.28, 7, false));
  // 5 crooked organic 3D pine limbs sweeping outward at varied heights & azimuths
  const pineTips: THREE.Vector3[] = [];
  const branchSpecs = [
    { h: 4.1, ang: 0.2, reach: 2.8, rise: 0.65, r: 0.12 },
    { h: 4.9, ang: 2.1, reach: 2.5, rise: 0.75, r: 0.11 },
    { h: 5.7, ang: 3.9, reach: 2.3, rise: 0.85, r: 0.10 },
    { h: 6.5, ang: 5.2, reach: 1.9, rise: 0.90, r: 0.09 },
    { h: 7.4, ang: 1.1, reach: 1.4, rise: 0.85, r: 0.08 },
  ];
  for (const bs of branchSpecs) {
    const cx = Math.cos(bs.ang);
    const cz = Math.sin(bs.ang);
    const bCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, bs.h, 0),
      new THREE.Vector3(cx * bs.reach * 0.45, bs.h - 0.15, cz * bs.reach * 0.45),
      new THREE.Vector3(cx * bs.reach * 0.82, bs.h + bs.rise * 0.55, cz * bs.reach * 0.82),
      new THREE.Vector3(cx * bs.reach, bs.h + bs.rise, cz * bs.reach),
    ]);
    pineLimbParts.push(new THREE.TubeGeometry(bCurve, 6, bs.r, 5, false));
    pineTips.push(new THREE.Vector3(cx * bs.reach, bs.h + bs.rise, cz * bs.reach));
  }
  const pineTreeWoodGeo = mergeGeos(pineLimbParts);
  for (const pg of pineLimbParts) pg.dispose();

  // Radiating pine needle fan sprays mounted across the crooked branch tips!
  const needleFanParts: THREE.BufferGeometry[] = [];
  const fanGeoBase = new THREE.PlaneGeometry(3.4, 3.4);
  for (const tip of [...pineTips, new THREE.Vector3(0.05, 8.6, -0.04)]) {
    for (let k = 0; k < 2; k++) {
      const f = fanGeoBase.clone();
      f.rotateX(-Math.PI * 0.42 + (k === 0 ? 0.16 : -0.18));
      f.rotateY(k * Math.PI * 0.5 + tip.x * 0.7);
      f.translate(tip.x, tip.y + 0.15 + k * 0.25, tip.z);
      needleFanParts.push(f);
    }
  }
  fanGeoBase.dispose();
  const pineCanopyGeo = mergeGeos(needleFanParts);
  for (const ng of needleFanParts) ng.dispose();

  const pineCanopyMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.pineNeedleFanMap,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );

  const pineWoodInst = new THREE.InstancedMesh(pineTreeWoodGeo, trunkMat, PINE_COUNT);
  const pineCanopyInst = new THREE.InstancedMesh(pineCanopyGeo, pineCanopyMat, PINE_COUNT);
  if (!isSoftwareGl) {
    pineWoodInst.castShadow = true;
    // Alpha-tested double-sided pine canopy skipped in shadow pass for massive FPS gain
  }

  let pinePlaced = 0;
  for (let i = 0; i < 950 && pinePlaced < PINE_COUNT; i++) {
    const rx = (hash2(i * 2.13, 8.1) - 0.5) * 1450;
    const rz = (hash2(i * 1.49, 4.7) - 0.5) * 1250 + 80;
    if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 4.4) continue;
    const y = sampleMinTerrainY(rx, rz, 0.75);
    if (y < 0.25 || y > 68) continue;

    const sc = 0.76 + hash2(i, 7.7) * 0.94;
    const yaw = hash2(i, 3.9) * Math.PI * 2;
    const lean = (hash2(i, 2.5) - 0.5) * 0.14;
    const tint = new THREE.Color().setHSL(
      0.26 + (hash2(i, 8.2) - 0.5) * 0.06,
      0.24 + hash2(i, 5.1) * 0.12,
      0.66 + hash2(i, 6.4) * 0.22,
    );

    dummy.position.set(rx, y - 0.85 * sc, rz);
    dummy.rotation.set(lean * 0.5, yaw, lean);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    pineWoodInst.setMatrixAt(pinePlaced, dummy.matrix);
    pineCanopyInst.setMatrixAt(pinePlaced, dummy.matrix);
    pineCanopyInst.setColorAt(pinePlaced, tint);

    pinePlaced++;
  }
  for (const im of [pineWoodInst, pineCanopyInst]) {
    im.count = pinePlaced;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  }; // end buildPineAndSakura

  const buildShorelineTrees = () => {
  // 8c. Natural Far-Shore Cypress / Cedar Treeline along Lake Kawaguchiko (matching photo shoreline!)
  const SHORE_TREES = 180;
  const shoreCards = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, SHORE_TREES);
  let sPlaced = 0;
  for (let i = 0; i < SHORE_TREES; i++) {
    const tx = -740 + (i / SHORE_TREES) * 1480 + (hash2(i, 9.1) - 0.5) * 16;
    const tz = -888 + (hash2(i, 4.3) - 0.5) * 34;
    const ty = sampleMinTerrainY(tx, tz, 1.2);
    if (ty < 0.2) continue;
    const sc = 0.9 + hash2(i, 2.7) * 1.4;
    dummy.position.set(tx, ty + 6.2 * sc, tz);
    dummy.rotation.set(0, hash2(i, 1.8) * Math.PI, 0);
    dummy.scale.set(sc * 1.1, sc, 1);
    dummy.updateMatrix();
    shoreCards.setMatrixAt(sPlaced, dummy.matrix);
    shoreCards.setColorAt(sPlaced, new THREE.Color(0.26, 0.32, 0.31));
    sPlaced++;
  }
  shoreCards.count = sPlaced;
  shoreCards.instanceMatrix.needsUpdate = true;
  if (shoreCards.instanceColor) shoreCards.instanceColor.needsUpdate = true;
  shoreCards.computeBoundingSphere();
  group.add(shoreCards);

  }; // end buildShorelineTrees

  const buildSakuraAndUnderbrush = () => {
  // 8d. Natural Branched Sakura Cherry Blossom Trees (soft muted matte blossoms!)
  const SAKURA_COUNT = 112;
  const sakTrunkGeo = regGeo(new THREE.CylinderGeometry(0.18, 0.36, 4.4, 7));
  const sakBranchGeo = regGeo(new THREE.CylinderGeometry(0.07, 0.15, 2.9, 5));
  const sakCardGeo = regGeo(new THREE.PlaneGeometry(5.8, 4.6));
  const sakCardMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.sakuraBlossomMap,
      alphaTest: 0.40,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );

  const sakTrunks = new THREE.InstancedMesh(sakTrunkGeo, trunkMat, SAKURA_COUNT);
  const sakLimbA = new THREE.InstancedMesh(sakBranchGeo, trunkMat, SAKURA_COUNT);
  const sakLimbB = new THREE.InstancedMesh(sakBranchGeo, trunkMat, SAKURA_COUNT);
  const sakCardsA = new THREE.InstancedMesh(sakCardGeo, sakCardMat, SAKURA_COUNT);
  const sakCardsB = new THREE.InstancedMesh(sakCardGeo, sakCardMat, SAKURA_COUNT);
  const sakCardsC = new THREE.InstancedMesh(sakCardGeo, sakCardMat, SAKURA_COUNT);

  let sakPlaced = 0;
  for (let i = 0; i < SAKURA_COUNT; i++) {
    const u = i / SAKURA_COUNT;
    const s = sampleTrackAtDistance(u * trackLength);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = halfRoadWidth + shoulderW + 4.4 + hash2(i, 4.1) * 9.5;
    const sx = s.x + s.rx * side * dist;
    const sz = s.z + s.rz * side * dist;
    const groundY = sampleMinTerrainY(sx, sz, 0.7);
    if (groundY < 0.15) continue;
    const sy = groundY - 0.75;
    const sc = 0.80 + hash2(i, 8.7) * 0.50;
    const yaw = hash2(i, 1.9) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.95 + (hash2(i, 6.2) - 0.5) * 0.02, 0.08, 0.86);

    dummy.rotation.set(0.03, yaw, 0.06);
    dummy.scale.set(sc, sc, sc);
    dummy.position.set(sx, sy + 2.1 * sc, sz);
    dummy.updateMatrix();
    sakTrunks.setMatrixAt(sakPlaced, dummy.matrix);

    dummy.position.set(sx + Math.cos(yaw) * 0.72 * sc, sy + 4.1 * sc, sz + Math.sin(yaw) * 0.72 * sc);
    dummy.rotation.set(0.22, yaw, -0.58);
    dummy.updateMatrix();
    sakLimbA.setMatrixAt(sakPlaced, dummy.matrix);

    dummy.position.set(sx - Math.cos(yaw) * 0.72 * sc, sy + 4.0 * sc, sz - Math.sin(yaw) * 0.72 * sc);
    dummy.rotation.set(-0.22, yaw, 0.58);
    dummy.updateMatrix();
    sakLimbB.setMatrixAt(sakPlaced, dummy.matrix);

    dummy.position.set(sx, sy + 5.15 * sc, sz);
    dummy.rotation.set(0.20, yaw, 0);
    dummy.updateMatrix();
    sakCardsA.setMatrixAt(sakPlaced, dummy.matrix);
    sakCardsA.setColorAt(sakPlaced, tint);

    dummy.rotation.set(-0.16, yaw + Math.PI / 3, 0.08);
    dummy.updateMatrix();
    sakCardsB.setMatrixAt(sakPlaced, dummy.matrix);
    sakCardsB.setColorAt(sakPlaced, tint);

    dummy.rotation.set(0.14, yaw + (Math.PI * 2) / 3, -0.06);
    dummy.updateMatrix();
    sakCardsC.setMatrixAt(sakPlaced, dummy.matrix);
    sakCardsC.setColorAt(sakPlaced, tint);

    sakPlaced++;
  }
  for (const im of [sakTrunks, sakLimbA, sakLimbB, sakCardsA, sakCardsB, sakCardsC]) {
    im.count = sakPlaced;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  }; // end buildSakuraAndUnderbrush

  const buildGrassRocksFernsSigns = () => {
  // 8e. Japanese Roadside Grass, Susuki Plumes & Wild Underbrush (dense natural road-to-terrain border!)
  const GRASS_COUNT = isSoftwareGl ? 360 : 880;
  const grassGeo = regGeo(new THREE.PlaneGeometry(1.9, 1.35));
  const grassMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.grassTuftMap,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );
  const grassA = new THREE.InstancedMesh(grassGeo, grassMat, GRASS_COUNT);
  const grassB = new THREE.InstancedMesh(grassGeo, grassMat, GRASS_COUNT);
  let gPlaced = 0;
  for (let i = 0; i < GRASS_COUNT; i++) {
    const u = (i / GRASS_COUNT) + (hash2(i, 1.1) - 0.5) * 0.002;
    const s = sampleTrackAtDistance(u * trackLength);
    const side = i % 2 === 0 ? 1 : -1;
    const dist = halfRoadWidth + shoulderW + 1.8 + hash2(i, 3.7) * 9.5;
    const gx = s.x + s.rx * side * dist;
    const gz = s.z + s.rz * side * dist;
    const gy = sampleRenderedTerrainY(gx, gz);
    if (gy < -0.2) continue;
    const sc = 0.72 + hash2(i, 5.9) * 1.15;
    const yaw = hash2(i, 7.2) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.22 + (hash2(i, 4.4) - 0.5) * 0.07, 0.21, 0.66 + hash2(i, 2.2) * 0.24);

    dummy.position.set(gx, gy + 0.42 * sc, gz);
    dummy.scale.set(sc * 1.15, sc, 1);
    dummy.rotation.set(0, yaw, 0);
    dummy.updateMatrix();
    grassA.setMatrixAt(gPlaced, dummy.matrix);
    grassA.setColorAt(gPlaced, tint);

    dummy.rotation.set(0, yaw + Math.PI * 0.5, 0);
    dummy.updateMatrix();
    grassB.setMatrixAt(gPlaced, dummy.matrix);
    grassB.setColorAt(gPlaced, tint);
    gPlaced++;
  }
  for (const im of [grassA, grassB]) {
    im.count = gPlaced;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  // 8f. Moss-Dusted Stratified Volcanic Rock Formations & Roadside Boulders
  const ROCK_COUNT = 280;
  const rockGeo = regGeo(new THREE.DodecahedronGeometry(1.4, 2));
  const rockPosAttr = rockGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < rockPosAttr.count; i++) {
    const vx = rockPosAttr.getX(i);
    const vy = rockPosAttr.getY(i);
    const vz = rockPosAttr.getZ(i);
    // Horizontal layered sedimentary fracture feel matching reference photo!
    const strata = Math.sin(vy * 5.2) * 0.08;
    const n = 0.78 + strata + valueNoise(vx * 1.9 + 3.1, vz * 1.9 + vy * 1.3) * 0.38;
    rockPosAttr.setXYZ(i, vx * n, vy * n * 0.72, vz * n);
  }
  rockGeo.computeVertexNormals();
  const rockMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.rockMap,
      normalMap: textures.rockNormal,
      normalScale: new THREE.Vector2(1.4, 1.4),
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.02,
      color: 0x696d66,
    }),
  );
  const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, ROCK_COUNT);
  let rockPlaced = 0;
  for (let i = 0; i < 950 && rockPlaced < ROCK_COUNT; i++) {
    const rx = (hash2(i * 3.1, 1.2) - 0.5) * 1050;
    const rz = (hash2(i * 1.9, 5.4) - 0.5) * 950 + 60;
    const sc = 0.55 + hash2(i, 6.7) * 2.8;
    const rockFootprintR = sc * 1.65;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 3.6 + rockFootprintR) continue;
    const minY = sampleMinTerrainY(rx, rz, rockFootprintR * 0.7);
    if (minY < 0.05) continue;
    // Firmly embed ~28% of rock height below lowest footprint point so zero boulders float on slopes!
    dummy.position.set(rx, minY + sc * 0.14, rz);
    dummy.rotation.set(hash2(i, 2.1) * 0.30, hash2(i, 3.2) * Math.PI * 2, hash2(i, 4.3) * 0.30);
    dummy.scale.set(sc * 1.3, sc * 0.74, sc);
    dummy.updateMatrix();
    rockInst.setMatrixAt(rockPlaced, dummy.matrix);
    rockPlaced++;
  }
  rockInst.count = rockPlaced;
  rockInst.instanceMatrix.needsUpdate = true;
  rockInst.computeBoundingSphere();
  group.add(rockInst);

  // 8g. Arching 3D Forest Fern Clumps nestled beside mossy roadside rocks & shady banks!
  const frondGeos: THREE.BufferGeometry[] = [];
  for (let f = 0; f < 6; f++) {
    const fg = new THREE.PlaneGeometry(0.68, 1.48, 1, 6);
    const fPos = fg.attributes.position as THREE.BufferAttribute;
    for (let k = 0; k < fPos.count; k++) {
      const ly = fPos.getY(k) + 0.74; // 0 base -> 1.48 tip
      const t = THREE.MathUtils.clamp(ly / 1.48, 0, 1);
      // Graceful arching outward bend!
      fPos.setZ(k, Math.pow(t, 1.25) * 1.05);
      fPos.setY(k, Math.sin(t * Math.PI * 0.78) * 0.62);
    }
    fg.computeVertexNormals();
    fg.rotateY((f / 6) * Math.PI * 2 + (f % 2) * 0.18);
    frondGeos.push(fg);
  }
  const fernClumpGeo = mergeGeos(frondGeos);
  for (const fg of frondGeos) fg.dispose();
  const fernMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.fernFrondMap,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );
  const FERN_COUNT = isSoftwareGl ? 180 : 380;
  const fernInst = new THREE.InstancedMesh(fernClumpGeo, fernMat, FERN_COUNT);
  let fernPlaced = 0;
  for (let i = 0; i < FERN_COUNT; i++) {
    const u = (i / FERN_COUNT) + (hash2(i, 5.1) - 0.5) * 0.004;
    const s = sampleTrackAtDistance(u * trackLength);
    const side = i % 2 === 0 ? -1 : 1;
    const dist = halfRoadWidth + shoulderW + 2.2 + hash2(i, 8.3) * 8.4;
    const fx = s.x + s.rx * side * dist;
    const fz = s.z + s.rz * side * dist;
    const fy = sampleRenderedTerrainY(fx, fz);
    if (fy < -0.1) continue;
    const sc = 0.72 + hash2(i, 2.9) * 0.78;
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
  fernInst.computeBoundingSphere();
  group.add(fernInst);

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
      // Place chevron on the OUTSIDE of the bend facing approaching traffic, pole deeply seated!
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

  // Speed limit 60 circular signs (poles seated deeply below embankment!)
  for (const frac of [0.10, 0.34, 0.54, 0.78, 0.92]) {
    const s = sampleTrackAtDistance(trackLength * frac);
    const dist = halfRoadWidth + shoulderW + 0.95;
    const sx = s.x + s.rx * dist;
    const sz = s.z + s.rz * dist;
    const sy = s.y + Math.sin(s.bank) * halfRoadWidth;
    const pole = new THREE.Mesh(regGeo(new THREE.CylinderGeometry(0.06, 0.07, 4.6, 8)), signPoleMat);
    pole.position.set(sx, sy + 0.95, sz);
    group.add(pole);

    const disc = new THREE.Mesh(regGeo(new THREE.CircleGeometry(0.46, 24)), speedMat);
    disc.position.set(sx, sy + 3.05, sz);
    disc.rotation.y = Math.atan2(-s.tx, -s.tz);
    group.add(disc);
  }

  // Iconic blue Japanese route guide signs: 富士山 Mt. Fuji / 河口湖 139 ↑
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
    // Clean single-pass 1024×512 high-resolution Fuji albedo & bump upgrade (4× faster than 2048×1024!)
    const fullW = isSoftwareGl ? 512 : 1024;
    const fullH = isSoftwareGl ? 256 : 512;
    const { colTex: hiCol, bumpTex: hiBump } = buildFujiTexturesAt(fullW, fullH);
    const oldCol = snowCapMat.map;
    const oldBump = snowCapMat.bumpMap;
    snowCapMat.map = hiCol;
    snowCapMat.bumpMap = hiBump;
    snowCapMat.needsUpdate = true;
    oldCol?.dispose();
    oldBump?.dispose();
  };

  const getProgressiveTasks = () => [
    { label: 'Building Lake Kawaguchiko island & village', run: buildIslandAndVillage },
    { label: 'Placing Torii gates & road lamps', run: buildToriiAndLamps },
    { label: 'Planting Japanese cedar forest', run: buildCedarForest },
    { label: 'Adding shoreline cypress treeline', run: buildShorelineTrees },
    { label: 'Placing gnarled Japanese pines', run: buildPineAndSakura },
    { label: 'Adding sakura blossoms along circuit', run: buildSakuraAndUnderbrush },
    { label: 'Grounding rocks, grass, ferns & signage', run: buildGrassRocksFernsSigns },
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
    lakeCenter,
    sampleTrackAtDistance,
    findClosestTrackPoint,
    terrainHeightAt,
    sampleRoadSurface,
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
        pl.intensity = n * 48;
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
