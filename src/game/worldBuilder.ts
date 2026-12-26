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
  sampleTrackAtDistance: (s: number) => TrackSample;
  findClosestTrackPoint: (x: number, z: number, hintS?: number) => {
    sample: TrackSample;
    lateralOffset: number;
    distanceSq: number;
  };
  terrainHeightAt: (x: number, z: number) => number;
  setRoadWetness: (wet: number) => void;
  setNightFactor: (night: number) => void;
  updateAtmosphere: (elapsed: number, fogColor: THREE.Color, nightFactor: number) => void;
  dispose: () => void;
}

// Fast deterministic value noise + ridged multifractal fBM for realistic Japanese mountain terrain
function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function valueNoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const a = hash2(ix, iy);
  const b = hash2(ix + 1, iy);
  const c = hash2(ix, iy + 1);
  const d = hash2(ix + 1, iy + 1);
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
    n = n * n;
    n *= weight;
    weight = Math.min(1, Math.max(0.15, n * 1.65));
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
      bumpMap: textures.asphaltBump,
      bumpScale: 0.042,
      roughness: 0.82,
      metalness: 0.06,
      clearcoat: 0.0,
      clearcoatRoughness: 0.18,
      envMapIntensity: 0.85,
      polygonOffset: true,
      polygonOffsetFactor: -1,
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
  const bedHalfW = halfRoadWidth + shoulderW + 1.4;
  const vergeW = bedHalfW + 8.5;
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const s = trackSamples[i % SAMPLE_COUNT];
    const b = Math.sin(s.bank) * halfRoadWidth;
    const vU = (i / SAMPLE_COUNT) * 65;
    bedPositions.push(
      s.x - s.rx * bedHalfW, s.y - 0.14 - b, s.z - s.rz * bedHalfW,
      s.x + s.rx * bedHalfW, s.y - 0.14 + b, s.z + s.rz * bedHalfW,
      s.x - s.rx * vergeW, s.y - 3.8, s.z - s.rz * vergeW,
      s.x + s.rx * vergeW, s.y - 3.8, s.z + s.rz * vergeW,
    );
    bedUVs.push(0, vU, 1, vU, -0.8, vU, 1.8, vU);
    // Gravel shoulders -> mossy earthy green-brown slopes
    bedColors.push(
      0.34, 0.34, 0.31,
      0.34, 0.34, 0.31,
      0.19, 0.25, 0.13,
      0.19, 0.25, 0.13,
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
      bumpMap: textures.groundDetailBump,
      bumpScale: 0.18,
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
      color: 0xbac0c8,
      metalness: 0.72,
      roughness: 0.38,
      side: THREE.DoubleSide,
    }),
  );
  const railMesh = new THREE.Mesh(railGeo, railMat);
  railMesh.castShadow = true;
  railMesh.receiveShadow = true;
  group.add(railMesh);

  // Guardrail posts & amber reflectors
  const postStep = 4;
  const postCount = Math.floor(SAMPLE_COUNT / postStep) * 2;
  const postGeo = regGeo(new THREE.BoxGeometry(0.14, 1.05, 0.14));
  const postMat = regMat(
    new THREE.MeshStandardMaterial({ color: 0x5c636e, metalness: 0.55, roughness: 0.55 }),
  );
  const postInst = new THREE.InstancedMesh(postGeo, postMat, postCount);

  const reflectorGeo = regGeo(new THREE.BoxGeometry(0.12, 0.16, 0.06));
  const reflectorMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffaa00,
      emissive: new THREE.Color(0xff8800),
      emissiveIntensity: 0.9,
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
      dummy.position.set(s.x + s.rx * side * dist, s.y + b + 0.42, s.z + s.rz * side * dist);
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

  const terrainHeightAt = (x: number, z: number): number => {
    let h = rawTerrainHeight(x, z);
    const gx = Math.floor(x / CELL);
    const gz = Math.floor(z / CELL);
    let minD = 9999;
    let roadY = 0;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -1; dz <= 1; dz++) {
        const list = roadSpatialGrid.get(`${gx + dx},${gz + dz}`);
        if (!list) continue;
        for (let k = 0; k < list.length; k++) {
          const s = list[k];
          const d = Math.hypot(x - s.x, z - s.z);
          if (d < minD) {
            minD = d;
            roadY = s.y;
          }
        }
      }
    }
    if (minD < 38) {
      const blend = 1 - smoothstep(11.8, 38, minD);
      h = THREE.MathUtils.lerp(h, roadY - 0.56, blend);
    }
    return h;
  };

  // === 4. High-Detail Inner Valley Terrain (Slope + Elevation + AO Biome Shading) ===
  const terrainSize = 2600;
  const terrainSegs = isSoftwareGl ? 116 : 164;
  const tGeo = regGeo(new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs));
  tGeo.rotateX(-Math.PI / 2);
  const tPos = tGeo.attributes.position as THREE.BufferAttribute;

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vz = tPos.getZ(i) - 60;
    const vy = terrainHeightAt(vx, vz);
    tPos.setXYZ(i, vx, vy, vz);
  }
  tGeo.computeVertexNormals();

  const tNorm = tGeo.attributes.normal as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vy = tPos.getY(i);
    const vz = tPos.getZ(i);
    const ny = Math.max(0, tNorm.getY(i));
    const slope = 1 - ny; // 0 flat, >0.25 steep cliff

    const patch = fbm(vx * 0.0085 + 2.4, vz * 0.0085 - 1.1, 3);
    const n = hash2(vx * 0.13, vz * 0.13) * 0.05 - 0.025;

    // Base meadow/forest vegetation palette (authentic muted Japanese cedar-mountain greens)
    if (vy < -0.6) {
      tmpColor.setRGB(0.24 + n, 0.23 + n, 0.21 + n); // wet dark volcanic pebble shoreline
    } else if (vy < 18) {
      const grassMix = smoothstep(0.32, 0.72, patch);
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.16, 0.25, grassMix) + n,
        THREE.MathUtils.lerp(0.24, 0.28, grassMix) + n,
        THREE.MathUtils.lerp(0.11, 0.14, grassMix) + n,
      );
    } else if (vy < 62) {
      const t = (vy - 18) / 44;
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.15, 0.24, t) + n,
        THREE.MathUtils.lerp(0.22, 0.23, t) + n,
        THREE.MathUtils.lerp(0.11, 0.18, t) + n,
      );
    } else {
      const t = Math.min(1, (vy - 62) / 58);
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.24, 0.56, t) + n,
        THREE.MathUtils.lerp(0.23, 0.58, t) + n,
        THREE.MathUtils.lerp(0.21, 0.65, t) + n,
      );
    }

    // Steep slope reveals dark basalt rock strata & soil
    const rockBlend = smoothstep(0.14, 0.38, slope);
    if (rockBlend > 0.001) {
      const rShade = 0.21 + patch * 0.10 + n;
      tmpColor.r = THREE.MathUtils.lerp(tmpColor.r, rShade + 0.02, rockBlend);
      tmpColor.g = THREE.MathUtils.lerp(tmpColor.g, rShade, rockBlend);
      tmpColor.b = THREE.MathUtils.lerp(tmpColor.b, rShade - 0.01, rockBlend);
    }

    // Soft valley ambient occlusion darkening in low creases near steeper terrain
    const ao = THREE.MathUtils.clamp(0.76 + (vy + 4) * 0.008 + ny * 0.22, 0.68, 1.0);
    tColors[i * 3] = THREE.MathUtils.clamp(tmpColor.r * ao, 0, 1);
    tColors[i * 3 + 1] = THREE.MathUtils.clamp(tmpColor.g * ao, 0, 1);
    tColors[i * 3 + 2] = THREE.MathUtils.clamp(tmpColor.b * ao, 0, 1);
  }
  tGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));

  const terrainMat = regMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.groundDetailMap,
      bumpMap: textures.groundDetailBump,
      bumpScale: 0.35,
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

      // Authentic atmospheric indigo-slate mountain range coloring (deepens with distance!)
      const distFactor = smoothstep(0.1, 0.9, t);
      const highDust = smoothstep(145, 225, h) * 0.42;
      let cr = THREE.MathUtils.lerp(0.19, 0.34, distFactor);
      let cg = THREE.MathUtils.lerp(0.24, 0.39, distFactor);
      let cb = THREE.MathUtils.lerp(0.24, 0.56, distFactor);
      cr = THREE.MathUtils.lerp(cr, 0.72, highDust);
      cg = THREE.MathUtils.lerp(cg, 0.76, highDust);
      cb = THREE.MathUtils.lerp(cb, 0.88, highDust);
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
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );
  const outerMountains = new THREE.Mesh(outerGeo, outerMat);
  group.add(outerMountains);

  // === 5. Massive Photorealistic 3D Mount Fuji Stratovolcano (160×96 + 2048×1024 PBR!) ===
  const buildFujiTextures = () => {
    const w = isSoftwareGl ? 1024 : 2048;
    const h = isSoftwareGl ? 512 : 1024;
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
    const data = img.data;
    const bData = bImg.data;

    for (let iy = 0; iy < h; iy++) {
      // v = 0 broad flaring base, v = 1 summit crater rim
      const v = 1 - iy / (h - 1);
      for (let ix = 0; ix < w; ix++) {
        const u = ix / w;
        const ang = u * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);

        // Multi-scale radial volcanic gullies (dramatic Osawa striations visible in the attached photo!)
        const g1 = ridgedFBM(ca * 5.8 + 1.4, sa * 5.8 + v * 0.85, 5);
        const g2 = ridgedFBM(ca * 16.5 - 2.3, sa * 16.5 + v * 1.9, 4);
        const g3 = ridgedFBM(ca * 36.0 + 4.1, sa * 36.0 + v * 3.8, 3);
        const fine = valueNoise(ca * 54.0 + 7.1, sa * 54.0 + v * 18.0);
        const gully = g1 * 0.50 + g2 * 0.30 + g3 * 0.14 + fine * 0.06;

        // Sharp snow-line tongue fingers reaching deep into vertical ravines just like the real photo!
        const fingerWaves =
          Math.sin(ang * 8.0 + 0.3) * 0.055 +
          Math.sin(ang * 15.0 - 0.9) * 0.045 +
          Math.cos(ang * 25.0 + 2.1) * 0.032 +
          Math.sin(ang * 39.0 - 1.4) * 0.018;
        const snowLine = 0.51 + fingerWaves + (0.53 - gully) * 0.28;
        const snowMask = smoothstep(snowLine - 0.018, snowLine + 0.022, v);

        // Extra dark vertical rock ribs peeking through the snow cap on steeper ridges (exact photo signature!)
        const ribExposure =
          smoothstep(0.64, 0.86, g2) *
          smoothstep(0.55, 0.82, g1) *
          (1 - smoothstep(0.84, 0.99, v)) *
          0.78;
        const finalSnow = Math.max(0, snowMask * (1 - ribExposure * 0.82));

        // Subtle dark evergreen cedar foothills fading into slate-indigo basalt rock (photo accurate!)
        const forestMask = 1 - smoothstep(0.06, 0.25 + Math.sin(ang * 9) * 0.025, v);
        const rockWarm = valueNoise(ca * 10.0 + 3.0, sa * 10.0 + v * 5.2);

        // Atmospheric indigo-slate charcoal volcanic rock
        let r = 74 + gully * 34 + rockWarm * 14;
        let g = 80 + gully * 36 + rockWarm * 9;
        let b = 112 + gully * 42 + rockWarm * 8;

        // Subtle blue-green forested lower apron
        r = THREE.MathUtils.lerp(r, 42 + fine * 14, forestMask);
        g = THREE.MathUtils.lerp(g, 58 + fine * 16, forestMask);
        b = THREE.MathUtils.lerp(b, 68 + fine * 16, forestMask);

        // Crisp sunlit snow vs cool alpine blue shadows in deep ravines
        const shadowCrease = 1 - gully;
        const sr = 246 - shadowCrease * 95;
        const sg = 249 - shadowCrease * 78;
        const sb = 255 - shadowCrease * 34;

        r = THREE.MathUtils.lerp(r, sr, finalSnow);
        g = THREE.MathUtils.lerp(g, sg, finalSnow);
        b = THREE.MathUtils.lerp(b, sb, finalSnow);

        // Gully depth shading
        const creaseShade = 0.78 + gully * 0.34;
        r = Math.min(255, Math.max(0, r * creaseShade));
        g = Math.min(255, Math.max(0, g * creaseShade));
        b = Math.min(255, Math.max(0, b * creaseShade));

        const idx = (iy * w + ix) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;

        const bv = Math.min(255, Math.max(0, Math.floor(gully * 255)));
        bData[idx] = bv;
        bData[idx + 1] = bv;
        bData[idx + 2] = bv;
        bData[idx + 3] = 255;
      }
    }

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

  const { colTex: fujiMap, bumpTex: fujiBump } = buildFujiTextures();

  const fujiPeakPos = new THREE.Vector3(-40, 496, -1420);
  const fujiGroup = new THREE.Group();
  fujiGroup.position.set(fujiPeakPos.x, -24, fujiPeakPos.z);

  const fujiSegsR = isSoftwareGl ? 112 : 160;
  const fujiSegsH = isSoftwareGl ? 64 : 96;
  const fujiRadius = 1180;
  const fujiHeight = 520;
  const fujiGeo = regGeo(new THREE.BufferGeometry());
  const fVerts: number[] = [];
  const fUvs: number[] = [];
  const fIndices: number[] = [];

  for (let ih = 0; ih <= fujiSegsH; ih++) {
    const t = ih / fujiSegsH;
    // Iconic wide sweeping concave logarithmic catenary curve of real Mount Fuji!
    const radiusBase = 56 + (fujiRadius - 56) * Math.pow(1 - t, 1.98);
    const yBase = t * fujiHeight;

    for (let ir = 0; ir <= fujiSegsR; ir++) {
      const u = ir / fujiSegsR;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      // Sharp radial erosion gullies carved directly into 3D mesh silhouette!
      const g1 = ridgedFBM(ca * 5.8 + 1.4, sa * 5.8 + t * 0.85, 4);
      const g2 = ridgedFBM(ca * 16.5 - 2.3, sa * 16.5 + t * 1.9, 3);
      const disp = ((g1 - 0.5) * 42 + (g2 - 0.5) * 14) * Math.sin(t * Math.PI * 0.90);

      // Authentic Hōei flank bulge on the southeast face + slight lateral sweep east/west
      const hoeiBulge =
        Math.exp(-(((ang - 0.65) ** 2) * 9)) *
        Math.exp(-(((t - 0.42) ** 2) * 24)) *
        68;

      const r = Math.max(48, radiusBase + disp + hoeiBulge);
      const x = ca * r;
      const z = sa * r;

      // Iconic tilted notched crater crown (Kengamine high point on west rim!)
      const craterNotch =
        t > 0.90
          ? smoothstep(0.90, 1.0, t) * (Math.cos(ang + 2.65) * 11.5 + Math.sin(ang * 4.0) * 4.5)
          : 0;
      const y = yBase + craterNotch;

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
      bumpScale: 7.5,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
      emissive: new THREE.Color(0x0d172b),
      emissiveIntensity: 0.02,
    }),
  );
  const fujiMesh = new THREE.Mesh(fujiGeo, snowCapMat);
  fujiGroup.add(fujiMesh);

  // Dark crater rim floor
  const craterCap = new THREE.Mesh(
    regGeo(new THREE.CircleGeometry(56, 36)),
    regMat(
      new THREE.MeshStandardMaterial({
        color: 0x3b3d4a,
        roughness: 1.0,
        metalness: 0.0,
        envMapIntensity: 0.01,
      }),
    ),
  );
  craterCap.rotation.x = -Math.PI / 2;
  craterCap.position.y = fujiHeight - 9.5;
  fujiGroup.add(craterCap);

  // Soft low-altitude atmospheric valley mist band hugging Mount Fuji's lower skirt (exact photo effect!)
  const mistMat = regMat(
    new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      uniforms: {
        uColor: { value: new THREE.Color(0xdce6f5) },
        uTime: { value: 0 },
        uOpacity: { value: 0.56 },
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
          float vert = smoothstep(0.0, 0.32, vUv.y) * smoothstep(1.0, 0.38, vUv.y);
          float drift = 0.85 + 0.15 * sin(vUv.x * 18.84 + uTime * 0.18);
          float a = vert * drift * uOpacity;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    }),
  );
  const mistBand = new THREE.Mesh(
    regGeo(new THREE.CylinderGeometry(890, 1280, 165, 64, 1, true)),
    mistMat,
  );
  mistBand.position.y = 78;
  fujiGroup.add(mistBand);

  group.add(fujiGroup);

  // === 6. Glassy Mirror-Reflective Lake Kawaguchiko + Subtle Ripples ===
  const lakeGeo = regGeo(new THREE.CircleGeometry(lakeWidth * 0.49, 64));
  lakeGeo.scale(1, lakeDepth / lakeWidth, 1);
  if (!isSoftwareGl) {
    const reflector = new Reflector(lakeGeo, {
      clipBias: 0.004,
      textureWidth: 1024,
      textureHeight: 1024,
      color: 0x7a96bc,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.copy(lakeCenter);
    group.add(reflector);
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
  const houseWindowMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffd290,
      emissive: new THREE.Color(0xffb45c),
      emissiveIntensity: 0.15,
      roughness: 0.4,
    }),
  );
  const houseBodies = new THREE.InstancedMesh(houseBodyGeo, houseBodyMat, HOUSE_COUNT);
  const houseRoofs = new THREE.InstancedMesh(houseRoofGeo, houseRoofMat, HOUSE_COUNT);
  const houseWins = new THREE.InstancedMesh(regGeo(new THREE.BoxGeometry(0.28, 0.22, 1.04)), houseWindowMat, HOUSE_COUNT);
  let hPlaced = 0;
  for (let i = 0; i < HOUSE_COUNT; i++) {
    const hx = -680 + (i / HOUSE_COUNT) * 1340 + (hash2(i, 3.1) - 0.5) * 26;
    const hz = -898 + (hash2(i, 5.7) - 0.5) * 38;
    const hy = rawTerrainHeight(hx, hz);
    if (hy < -1.0) continue;
    const hw = 7 + hash2(i, 1.2) * 14;
    const hh = 5 + hash2(i, 2.3) * 6.5;
    const hd = 6 + hash2(i, 4.4) * 10;
    const yaw = (hash2(i, 6.6) - 0.5) * 0.5;
    dummy.position.set(hx, hy + hh * 0.5 - 0.5, hz);
    dummy.rotation.set(0, yaw, 0);
    dummy.scale.set(hw, hh, hd);
    dummy.updateMatrix();
    houseBodies.setMatrixAt(hPlaced, dummy.matrix);

    dummy.position.set(hx, hy + hh + hh * 0.24 - 0.5, hz);
    dummy.rotation.set(0, yaw + Math.PI / 4, 0);
    dummy.scale.set(hw * 0.95, hh * 0.65, hd * 0.95);
    dummy.updateMatrix();
    houseRoofs.setMatrixAt(hPlaced, dummy.matrix);

    dummy.position.set(hx, hy + hh * 0.55 - 0.5, hz);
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

  // === 7. Japanese Landmarks: Start/Finish Gantry, Red Torii Gates, Lamps & Stone Lanterns ===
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

  const lampLights: THREE.PointLight[] = [];
  const lampStep = 32;
  const lampPoleCount = Math.floor(SAMPLE_COUNT / lampStep);
  const lampPoleGeo = regGeo(new THREE.CylinderGeometry(0.11, 0.16, 7.6, 8));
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
    const py = s.y;
    const pz = s.z + s.rz * side * dist;
    const yaw = Math.atan2(s.tx, s.tz);

    dummy.position.set(px, py + 3.8, pz);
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
    new THREE.MeshStandardMaterial({ color: 0x767871, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.02 }),
  );
  const lanternPostInst = new THREE.InstancedMesh(regGeo(new THREE.BoxGeometry(0.45, 1.85, 0.45)), stoneMat, lanternCount);
  const lanternCapInst = new THREE.InstancedMesh(regGeo(new THREE.ConeGeometry(0.75, 0.55, 4)), stoneMat, lanternCount);
  const lanternBulbInst = new THREE.InstancedMesh(regGeo(new THREE.BoxGeometry(0.42, 0.42, 0.42)), lanternGlowMat, lanternCount);
  let lIdx = 0;
  for (let i = 0; i < lanternCount; i++) {
    const s = sampleTrackAtDistance((i / lanternCount) * trackLength);
    const side = i % 2 === 0 ? 1 : -1;
    const lx = s.x + s.rx * side * (halfRoadWidth + shoulderW + 2.5);
    const lz = s.z + s.rz * side * (halfRoadWidth + shoulderW + 2.5);
    const ly = s.y - 0.1;
    const yaw = Math.atan2(s.tx, s.tz);

    dummy.position.set(lx, ly + 0.9, lz);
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
    im.instanceMatrix.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  // === 8. AAA Instanced Realistic 3D Forests (Zero Toy Cones!) ===
  const trunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.barkMap,
      bumpMap: textures.barkBump,
      bumpScale: 0.22,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );

  // 8a. Japanese Cedar (Sugi) Forest: tapered bark trunk + 3 crossed feathered needle-bough planes!
  const CEDAR_COUNT = isSoftwareGl ? 360 : 680;
  const cedarTrunkGeo = regGeo(new THREE.CylinderGeometry(0.14, 0.42, 11.5, 7));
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

  const cedarTrunks = new THREE.InstancedMesh(cedarTrunkGeo, trunkMat, CEDAR_COUNT);
  const cedarCardsA = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, CEDAR_COUNT);
  const cedarCardsB = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, CEDAR_COUNT);
  const cedarCardsC = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, CEDAR_COUNT);
  if (!isSoftwareGl) {
    cedarTrunks.castShadow = true;
    cedarCardsA.castShadow = true;
  }

  let cedarPlaced = 0;
  for (let i = 0; i < 2200 && cedarPlaced < CEDAR_COUNT; i++) {
    const rx = (hash2(i * 1.73, 3.31) - 0.5) * 1650;
    const rz = (hash2(i * 2.37, 7.13) - 0.5) * 1450 + 40;
    // Keep lake water & panoramic sightline clear
    if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 720) continue;
    const y = rawTerrainHeight(rx, rz);
    if (y < 0.0 || y > 82) continue;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + 7.2) continue;

    // Natural clumping using fBM forest density
    const density = fbm(rx * 0.008, rz * 0.008, 2);
    if (density < 0.30 && hash2(i, 4.9) > 0.35) continue;

    const sc = 0.72 + hash2(i, 9.9) * 1.25;
    const scW = sc * (0.85 + hash2(i, 3.4) * 0.32);
    const rot = hash2(i, 5.2) * Math.PI * 2;
    const leanX = (hash2(i, 6.1) - 0.5) * 0.06;
    const leanZ = (hash2(i, 7.8) - 0.5) * 0.06;
    const tint = new THREE.Color().setHSL(
      0.27 + (hash2(i, 1.4) - 0.5) * 0.06,
      0.28 + hash2(i, 2.1) * 0.14,
      0.66 + hash2(i, 2.8) * 0.28,
    );

    dummy.position.set(rx, y + 5.2 * sc, rz);
    dummy.rotation.set(leanX, rot, leanZ);
    dummy.scale.set(sc * 0.92, sc, sc * 0.92);
    dummy.updateMatrix();
    cedarTrunks.setMatrixAt(cedarPlaced, dummy.matrix);

    const cy = y + 8.6 * sc;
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

  // 8b. Japanese Red/Black Pine (Matsu) — tiered horizontal needle sprays for diverse forest silhouettes!
  const PINE_COUNT = isSoftwareGl ? 130 : 240;
  const pineTrunkGeo = regGeo(new THREE.CylinderGeometry(0.18, 0.38, 7.6, 6));
  const pinePadGeo = regGeo(new THREE.PlaneGeometry(7.2, 7.2));
  const pinePadMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.pineBoughMap,
      alphaTest: 0.36,
      side: THREE.DoubleSide,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );

  const pineTrunks = new THREE.InstancedMesh(pineTrunkGeo, trunkMat, PINE_COUNT);
  const pinePad1 = new THREE.InstancedMesh(pinePadGeo, pinePadMat, PINE_COUNT);
  const pinePad2 = new THREE.InstancedMesh(pinePadGeo, pinePadMat, PINE_COUNT);
  const pinePad3 = new THREE.InstancedMesh(pinePadGeo, pinePadMat, PINE_COUNT);

  let pinePlaced = 0;
  for (let i = 0; i < 950 && pinePlaced < PINE_COUNT; i++) {
    const rx = (hash2(i * 2.13, 8.1) - 0.5) * 1450;
    const rz = (hash2(i * 1.49, 4.7) - 0.5) * 1250 + 80;
    if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
    const y = rawTerrainHeight(rx, rz);
    if (y < -0.1 || y > 68) continue;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + 6.5) continue;

    const sc = 0.72 + hash2(i, 7.7) * 0.92;
    const yaw = hash2(i, 3.9) * Math.PI * 2;
    const lean = (hash2(i, 2.5) - 0.5) * 0.16;
    const tint = new THREE.Color().setHSL(
      0.30 + (hash2(i, 8.2) - 0.5) * 0.05,
      0.24 + hash2(i, 5.1) * 0.12,
      0.70 + hash2(i, 6.4) * 0.24,
    );

    dummy.position.set(rx, y + 3.5 * sc, rz);
    dummy.rotation.set(lean * 0.6, yaw, lean);
    dummy.scale.set(sc, sc, sc);
    dummy.updateMatrix();
    pineTrunks.setMatrixAt(pinePlaced, dummy.matrix);

    // 3 organic offset horizontal needle tiers
    dummy.position.set(rx + Math.cos(yaw) * 0.7 * sc, y + 4.9 * sc, rz + Math.sin(yaw) * 0.7 * sc);
    dummy.rotation.set(-Math.PI / 2 + 0.08, yaw, 0.08);
    dummy.scale.set(sc * 1.15, sc * 1.0, 1);
    dummy.updateMatrix();
    pinePad1.setMatrixAt(pinePlaced, dummy.matrix);
    pinePad1.setColorAt(pinePlaced, tint);

    dummy.position.set(rx - Math.cos(yaw) * 0.55 * sc, y + 6.5 * sc, rz - Math.sin(yaw) * 0.55 * sc);
    dummy.rotation.set(-Math.PI / 2 - 0.06, yaw + 1.1, -0.06);
    dummy.scale.set(sc * 0.92, sc * 0.88, 1);
    dummy.updateMatrix();
    pinePad2.setMatrixAt(pinePlaced, dummy.matrix);
    pinePad2.setColorAt(pinePlaced, tint);

    dummy.position.set(rx + Math.sin(yaw) * 0.35 * sc, y + 7.9 * sc, rz + Math.cos(yaw) * 0.35 * sc);
    dummy.rotation.set(-Math.PI / 2 + 0.04, yaw + 2.2, 0.04);
    dummy.scale.set(sc * 0.66, sc * 0.66, 1);
    dummy.updateMatrix();
    pinePad3.setMatrixAt(pinePlaced, dummy.matrix);
    pinePad3.setColorAt(pinePlaced, tint);

    pinePlaced++;
  }
  for (const im of [pineTrunks, pinePad1, pinePad2, pinePad3]) {
    im.count = pinePlaced;
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

  // 8c. Natural Far-Shore Cypress / Cedar Treeline along Lake Kawaguchiko (matching photo shoreline!)
  const SHORE_TREES = 180;
  const shoreCards = new THREE.InstancedMesh(cedarCardGeo, cedarCardMat, SHORE_TREES);
  let sPlaced = 0;
  for (let i = 0; i < SHORE_TREES; i++) {
    const tx = -740 + (i / SHORE_TREES) * 1480 + (hash2(i, 9.1) - 0.5) * 16;
    const tz = -888 + (hash2(i, 4.3) - 0.5) * 34;
    const ty = rawTerrainHeight(tx, tz);
    if (ty < -1.0) continue;
    const sc = 0.9 + hash2(i, 2.7) * 1.4;
    dummy.position.set(tx, ty + 7.2 * sc, tz);
    dummy.rotation.set(0, hash2(i, 1.8) * Math.PI, 0);
    dummy.scale.set(sc * 1.1, sc, 1);
    dummy.updateMatrix();
    shoreCards.setMatrixAt(sPlaced, dummy.matrix);
    shoreCards.setColorAt(sPlaced, new THREE.Color(0.28, 0.34, 0.34));
    sPlaced++;
  }
  shoreCards.count = sPlaced;
  shoreCards.instanceMatrix.needsUpdate = true;
  if (shoreCards.instanceColor) shoreCards.instanceColor.needsUpdate = true;
  shoreCards.computeBoundingSphere();
  group.add(shoreCards);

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
    const dist = halfRoadWidth + 6.4 + hash2(i, 4.1) * 9.5;
    const sx = s.x + s.rx * side * dist;
    const sz = s.z + s.rz * side * dist;
    const sy = s.y - 0.45;
    const sc = 0.80 + hash2(i, 8.7) * 0.50;
    const yaw = hash2(i, 1.9) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.95 + (hash2(i, 6.2) - 0.5) * 0.02, 0.10, 0.90);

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
    im.instanceMatrix.needsUpdate = true;
    if (im.instanceColor) im.instanceColor.needsUpdate = true;
    im.computeBoundingSphere();
    group.add(im);
  }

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
    const dist = halfRoadWidth + shoulderW + 0.6 + hash2(i, 3.7) * 9.0;
    const gx = s.x + s.rx * side * dist;
    const gz = s.z + s.rz * side * dist;
    const gy = terrainHeightAt(gx, gz);
    const sc = 0.72 + hash2(i, 5.9) * 1.15;
    const yaw = hash2(i, 7.2) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.22 + (hash2(i, 4.4) - 0.5) * 0.08, 0.25, 0.72 + hash2(i, 2.2) * 0.24);

    dummy.position.set(gx, gy + 0.52 * sc, gz);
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

  // 8f. Moss-Dusted Volcanic Rock Formations & Roadside Boulders
  const ROCK_COUNT = 260;
  const rockGeo = regGeo(new THREE.DodecahedronGeometry(1.4, 2));
  const rockPosAttr = rockGeo.attributes.position as THREE.BufferAttribute;
  for (let i = 0; i < rockPosAttr.count; i++) {
    const vx = rockPosAttr.getX(i);
    const vy = rockPosAttr.getY(i);
    const vz = rockPosAttr.getZ(i);
    const n = 0.78 + valueNoise(vx * 1.9 + 3.1, vz * 1.9 + vy * 1.3) * 0.42;
    rockPosAttr.setXYZ(i, vx * n, vy * n * 0.78, vz * n);
  }
  rockGeo.computeVertexNormals();
  const rockMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.rockMap,
      bumpMap: textures.rockBump,
      bumpScale: 0.25,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.02,
      color: 0x626564,
    }),
  );
  const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, ROCK_COUNT);
  let rockPlaced = 0;
  for (let i = 0; i < 620 && rockPlaced < ROCK_COUNT; i++) {
    const rx = (hash2(i * 3.1, 1.2) - 0.5) * 1050;
    const rz = (hash2(i * 1.9, 5.4) - 0.5) * 950 + 60;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + 5.2) continue;
    const y = rawTerrainHeight(rx, rz);
    if (y < -1.0) continue;
    const sc = 0.55 + hash2(i, 6.7) * 2.8;
    dummy.position.set(rx, y + sc * 0.28, rz);
    dummy.rotation.set(hash2(i, 2.1), hash2(i, 3.2), hash2(i, 4.3));
    dummy.scale.set(sc * 1.25, sc * 0.72, sc);
    dummy.updateMatrix();
    rockInst.setMatrixAt(rockPlaced, dummy.matrix);
    rockPlaced++;
  }
  rockInst.count = rockPlaced;
  rockInst.instanceMatrix.needsUpdate = true;
  rockInst.computeBoundingSphere();
  group.add(rockInst);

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
    sampleTrackAtDistance,
    findClosestTrackPoint,
    terrainHeightAt,
    setRoadWetness: (wet: number) => {
      const w = Math.max(0, Math.min(1, wet));
      asphaltMat.roughness = 0.84 - w * 0.56;
      asphaltMat.clearcoat = w * 0.88;
      asphaltMat.clearcoatRoughness = 0.24 - w * 0.16;
      asphaltMat.envMapIntensity = 0.85 + w * 1.15;
    },
    setNightFactor: (night: number) => {
      const n = Math.max(0, Math.min(1, night));
      lampBulbMat.emissiveIntensity = 0.2 + n * 3.4;
      lanternGlowMat.emissiveIntensity = 0.25 + n * 3.0;
      houseWindowMat.emissiveIntensity = 0.1 + n * 2.4;
      for (const pl of lampLights) {
        pl.intensity = n * 48;
      }
      snowCapMat.emissiveIntensity = 0.015 + n * 0.09;
      bannerMat.emissiveIntensity = 0.22 + n * 0.65;
      reflectorMat.emissiveIntensity = 0.7 + n * 1.9;
    },
    updateAtmosphere: (elapsed: number, fogColor: THREE.Color, nightFactor: number) => {
      mistMat.uniforms.uColor.value.copy(fogColor);
      mistMat.uniforms.uTime.value = elapsed;
      mistMat.uniforms.uOpacity.value = THREE.MathUtils.lerp(0.54, 0.26, nightFactor);
      textures.waterRippleMap.offset.x = (elapsed * 0.012) % 1;
      textures.waterRippleMap.offset.y = (elapsed * 0.004) % 1;
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
