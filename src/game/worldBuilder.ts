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
    opts: { soilBias?: number; rockSlopeStart?: number; rockSlopeEnd?: number; scale?: number } = {},
  ) => {
    const soilBias = opts.soilBias ?? 0.0;
    const rockSlopeStart = opts.rockSlopeStart ?? 0.16;
    const rockSlopeEnd = opts.rockSlopeEnd ?? 0.42;
    const texScale = opts.scale ?? 0.048;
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
            return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453123);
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
          // Dual-scale rotated world-space UVs eliminate repetitive tiling at every distance
          vec2 uvNear = vWbWorldPos.xz * uTexScale;
          vec2 uvMacro = mat2(0.8, -0.6, 0.6, 0.8) * (vWbWorldPos.xz * (uTexScale * 0.27));
          vec3 grassNear = texture2D(uGrassMap, uvNear).rgb;
          vec3 grassMacro = texture2D(uGrassMap, uvMacro).rgb;
          vec3 grassCol = mix(grassNear, grassMacro, 0.42);

          vec3 soilNear = texture2D(uSoilMap, uvNear * 1.15).rgb;
          vec3 soilMacro = texture2D(uSoilMap, uvMacro * 1.25).rgb;
          vec3 soilCol = mix(soilNear, soilMacro, 0.40);

          // Triplanar-friendly rock projection using dominant steep wall axis + top XZ so cliffs never stretch!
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

          float slope = 1.0 - clamp(vWbWorldNorm.y, 0.0, 1.0);
          float patchN = wbNoise(vWbWorldPos.xz * 0.032) * 0.65 + wbNoise(vWbWorldPos.xz * 0.11) * 0.35;
          float soilMask = clamp(uSoilBias + smoothstep(0.08, 0.24, slope) * 0.65 + (patchN - 0.52) * 0.45, 0.0, 0.85);
          float rockMask = smoothstep(uRockSlopeStart, uRockSlopeEnd, slope + (patchN - 0.5) * 0.08);
          // High alpine volcanic rock exposure above 58m
          float alpineMask = smoothstep(52.0, 105.0, vWbWorldPos.y) * 0.58;
          rockMask = clamp(max(rockMask, alpineMask * (0.45 + 0.55 * patchN)), 0.0, 1.0);

          vec3 splatCol = mix(grassCol, soilCol, soilMask);
          splatCol = mix(splatCol, rockCol * 1.18, rockMask);
          diffuseColor.rgb *= splatCol * 1.95;

          float wbSplatRock = rockMask;
          float wbSplatSoil = soilMask;
          float wbSplatBump = mix(
            dot(soilCol, vec3(0.299, 0.587, 0.114)) * 0.45,
            dot(rockCol, vec3(0.299, 0.587, 0.114)),
            rockMask
          );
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
          /* glsl */ `
          #include <normal_fragment_maps>
          {
            vec3 wbPosDx = dFdx(-vViewPosition);
            vec3 wbPosDy = dFdy(-vViewPosition);
            vec3 wbR1 = cross(wbPosDy, normal);
            vec3 wbR2 = cross(normal, wbPosDx);
            float wbDet = dot(wbPosDx, wbR1);
            if (abs(wbDet) > 1e-6) {
              float wbDhx = dFdx(wbSplatBump);
              float wbDhy = dFdy(wbSplatBump);
              vec3 wbSurfGrad = sign(wbDet) * (wbDhx * wbR1 + wbDhy * wbR2);
              normal = normalize(abs(wbDet) * normal - (0.32 + 0.90 * wbSplatRock) * wbSurfGrad);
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
  applyTerrainWorldSplat(outerMat, 'outer-mountain-splat-v1', { soilBias: 0.12, rockSlopeStart: 0.12, rockSlopeEnd: 0.30, scale: 0.022 });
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
    colTex.anisotropy = 8;

    const normTex = new THREE.CanvasTexture(cNorm);
    normTex.wrapS = THREE.RepeatWrapping;
    normTex.wrapT = THREE.ClampToEdgeWrapping;
    normTex.anisotropy = 8;

    const roughTex = new THREE.CanvasTexture(cRough);
    roughTex.wrapS = THREE.RepeatWrapping;
    roughTex.wrapT = THREE.ClampToEdgeWrapping;
    roughTex.anisotropy = 8;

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
        float mHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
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

  const trunkMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.barkMap,
      normalMap: textures.barkNormal,
      normalScale: new THREE.Vector2(1.55, 1.55),
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.01,
    }),
  );

  // Volumetric Japanese Cedar canopy geometry (3 intersecting vertical bough planes + 2 horizontal whorl rings merged into 1 draw call!)
  const cedarCardParts: THREE.BufferGeometry[] = [];
  for (let k = 0; k < 3; k++) {
    const p = new THREE.PlaneGeometry(8.8, 13.8);
    p.rotateY((k * Math.PI) / 3);
    p.translate(0, 7.8, 0);
    cedarCardParts.push(p);
  }
  for (const [whorlY, whorlScale, rotOff] of [
    [5.2, 7.4, 0.2],
    [8.4, 5.4, 1.1],
    [11.2, 3.4, 2.2],
  ]) {
    const wp = new THREE.PlaneGeometry(whorlScale, whorlScale);
    wp.rotateX(-Math.PI * 0.5 + 0.14);
    wp.rotateY(rotOff);
    wp.translate(0, whorlY, 0);
    cedarCardParts.push(wp);
  }
  const cedarVolGeo = mergeGeos(cedarCardParts);
  for (const cg of cedarCardParts) cg.dispose();

  const cedarCardGeo = regGeo(new THREE.PlaneGeometry(8.8, 13.8));
  const cedarCardMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.cedarBoughMap,
      alphaTest: 0.36,
      side: THREE.DoubleSide,
      roughness: 0.95,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
  );

  const buildCedarForest = () => {
    // 8a. Japanese Cedar (Sugi) Forest: tapered bark trunk + volumetric multi-whorl conifer canopy!
    const CEDAR_COUNT = isSoftwareGl ? 380 : 720;
    const cedarTrunkGeo = regGeo(new THREE.CylinderGeometry(0.14, 0.46, 12.6, 7));

    const cedarTrunks = new THREE.InstancedMesh(cedarTrunkGeo, trunkMat, CEDAR_COUNT);
    const cedarCanopies = new THREE.InstancedMesh(cedarVolGeo, cedarCardMat, CEDAR_COUNT);
    if (!isSoftwareGl) {
      cedarTrunks.castShadow = true;
    }

    let cedarPlaced = 0;
    for (let i = 0; i < 2400 && cedarPlaced < CEDAR_COUNT; i++) {
      const rx = (hash2(i * 1.73, 3.31) - 0.5) * 1650;
      const rz = (hash2(i * 2.37, 7.13) - 0.5) * 1450 + 40;
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 720) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 4.8) continue;
      const y = sampleMinTerrainY(rx, rz, 0.85);
      if (y < 0.25 || y > 84) continue;

      const density = fbm(rx * 0.008, rz * 0.008, 2);
      if (density < 0.28 && hash2(i, 4.9) > 0.35) continue;

      const sc = 0.75 + hash2(i, 9.9) * 1.28;
      const scW = sc * (0.86 + hash2(i, 3.4) * 0.32);
      const rot = hash2(i, 5.2) * Math.PI * 2;
      const leanX = (hash2(i, 6.1) - 0.5) * 0.07;
      const leanZ = (hash2(i, 7.8) - 0.5) * 0.07;
      const tint = new THREE.Color().setHSL(
        0.26 + (hash2(i, 1.4) - 0.5) * 0.06,
        0.20 + hash2(i, 2.1) * 0.14,
        0.60 + hash2(i, 2.8) * 0.26,
      );

      // Trunk seated 1.4m below min footprint height so zero trunks ever float
      dummy.position.set(rx, y + 4.9 * sc, rz);
      dummy.rotation.set(leanX, rot, leanZ);
      dummy.scale.set(sc * 0.92, sc, sc * 0.92);
      dummy.updateMatrix();
      cedarTrunks.setMatrixAt(cedarPlaced, dummy.matrix);

      dummy.position.set(rx, y - 0.25 * sc, rz);
      dummy.scale.set(scW, sc, scW);
      dummy.updateMatrix();
      cedarCanopies.setMatrixAt(cedarPlaced, dummy.matrix);
      cedarCanopies.setColorAt(cedarPlaced, tint);

      cedarPlaced++;
    }
    for (const im of [cedarTrunks, cedarCanopies]) {
      im.count = cedarPlaced;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      group.add(im);
    }
  }; // end buildCedarForest

  const buildPineAndSakura = () => {
    // 8b. Japanese Pine (Akamatsu / Kuromatsu) — Gnarled 3D Curved Limbs + Multi-Layer Needle Fan Pads!
    const PINE_COUNT = isSoftwareGl ? 140 : 280;
    const pineLimbParts: THREE.BufferGeometry[] = [];
    const mainTrunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(0.20, 2.5, -0.10),
      new THREE.Vector3(-0.14, 5.2, 0.16),
      new THREE.Vector3(0.06, 8.3, -0.04),
    ]);
    pineLimbParts.push(new THREE.TubeGeometry(mainTrunkCurve, 8, 0.29, 7, false));
    const pineTips: THREE.Vector3[] = [];
    const branchSpecs = [
      { h: 4.0, ang: 0.2, reach: 2.9, rise: 0.65, r: 0.13 },
      { h: 4.8, ang: 2.1, reach: 2.6, rise: 0.78, r: 0.12 },
      { h: 5.7, ang: 3.9, reach: 2.3, rise: 0.85, r: 0.11 },
      { h: 6.6, ang: 5.2, reach: 1.95, rise: 0.92, r: 0.095 },
      { h: 7.5, ang: 1.1, reach: 1.45, rise: 0.85, r: 0.085 },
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

    const needleFanParts: THREE.BufferGeometry[] = [];
    const fanGeoBase = new THREE.PlaneGeometry(3.6, 3.6);
    for (const tip of [...pineTips, new THREE.Vector3(0.06, 8.7, -0.04)]) {
      for (let k = 0; k < 3; k++) {
        const f = fanGeoBase.clone();
        f.rotateX(-Math.PI * 0.44 + (k === 0 ? 0.18 : k === 1 ? -0.18 : 0.0));
        f.rotateY(k * (Math.PI / 3) + tip.x * 0.7);
        f.translate(tip.x, tip.y + 0.12 + k * 0.22, tip.z);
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
        roughness: 0.96,
        metalness: 0.0,
        envMapIntensity: 0.0,
      }),
    );

    const pineWoodInst = new THREE.InstancedMesh(pineTreeWoodGeo, trunkMat, PINE_COUNT);
    const pineCanopyInst = new THREE.InstancedMesh(pineCanopyGeo, pineCanopyMat, PINE_COUNT);
    if (!isSoftwareGl) {
      pineWoodInst.castShadow = true;
    }

    let pinePlaced = 0;
    for (let i = 0; i < 1050 && pinePlaced < PINE_COUNT; i++) {
      const rx = (hash2(i * 2.13, 8.1) - 0.5) * 1450;
      const rz = (hash2(i * 1.49, 4.7) - 0.5) * 1250 + 80;
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 4.4) continue;
      const y = sampleMinTerrainY(rx, rz, 0.8);
      if (y < 0.25 || y > 72) continue;

      const sc = 0.78 + hash2(i, 7.7) * 0.96;
      const yaw = hash2(i, 3.9) * Math.PI * 2;
      const lean = (hash2(i, 2.5) - 0.5) * 0.14;
      const tint = new THREE.Color().setHSL(
        0.26 + (hash2(i, 8.2) - 0.5) * 0.06,
        0.22 + hash2(i, 5.1) * 0.12,
        0.64 + hash2(i, 6.4) * 0.22,
      );

      dummy.position.set(rx, y - 0.95 * sc, rz);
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

  const buildBroadleafAndShrubs = () => {
    // 8b2. Deciduous Mountain Broadleaf Trees (Japanese Maple / Beech / Oak) + Mountain Shrubs
    const DEC_COUNT = isSoftwareGl ? 110 : 230;
    const decWoodParts: THREE.BufferGeometry[] = [];
    const decTrunkCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(-0.12, 1.8, 0.08),
      new THREE.Vector3(0.08, 3.6, -0.06),
    ]);
    decWoodParts.push(new THREE.TubeGeometry(decTrunkCurve, 6, 0.26, 6, false));
    const crownAnchors: THREE.Vector3[] = [new THREE.Vector3(0, 5.4, 0)];
    for (let b = 0; b < 4; b++) {
      const ang = (b / 4) * Math.PI * 2 + 0.35;
      const cx = Math.cos(ang);
      const cz = Math.sin(ang);
      const reach = 2.0 + (b % 2) * 0.45;
      const topH = 4.6 + (b % 2) * 0.65;
      const fork = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.04, 2.7, -0.02),
        new THREE.Vector3(cx * reach * 0.52, 3.7, cz * reach * 0.52),
        new THREE.Vector3(cx * reach, topH, cz * reach),
      ]);
      decWoodParts.push(new THREE.TubeGeometry(fork, 5, 0.11, 5, false));
      crownAnchors.push(new THREE.Vector3(cx * reach * 0.9, topH + 0.55, cz * reach * 0.9));
    }
    const decWoodGeo = mergeGeos(decWoodParts);
    for (const dg of decWoodParts) dg.dispose();

    const decCrownParts: THREE.BufferGeometry[] = [];
    const leafCardBase = new THREE.PlaneGeometry(4.2, 4.0);
    for (let c = 0; c < crownAnchors.length; c++) {
      const a = crownAnchors[c];
      for (let k = 0; k < 2; k++) {
        const lc = leafCardBase.clone();
        lc.rotateX((k === 0 ? 0.16 : -0.20));
        lc.rotateY(c * 1.15 + k * Math.PI * 0.48);
        lc.translate(a.x, a.y, a.z);
        decCrownParts.push(lc);
      }
    }
    leafCardBase.dispose();
    const decCrownGeo = mergeGeos(decCrownParts);
    for (const dg of decCrownParts) dg.dispose();

    const decMat = regMat(
      new THREE.MeshStandardMaterial({
        map: textures.deciduousLeafMap,
        alphaTest: 0.36,
        side: THREE.DoubleSide,
        roughness: 0.94,
        metalness: 0.0,
        envMapIntensity: 0.0,
      }),
    );

    const decWoodInst = new THREE.InstancedMesh(decWoodGeo, trunkMat, DEC_COUNT);
    const decCrownInst = new THREE.InstancedMesh(decCrownGeo, decMat, DEC_COUNT);
    if (!isSoftwareGl) decWoodInst.castShadow = true;

    let decPlaced = 0;
    for (let i = 0; i < 900 && decPlaced < DEC_COUNT; i++) {
      const rx = (hash2(i * 3.17, 2.91) - 0.5) * 1450;
      const rz = (hash2(i * 1.83, 6.41) - 0.5) * 1250 + 60;
      if (rz < -245 && rz > -820 && Math.abs(rx + 25) < 700) continue;
      const closest = findClosestTrackPoint(rx, rz);
      if (Math.sqrt(closest.distanceSq) < halfRoadWidth + shoulderW + 5.2) continue;
      const y = sampleMinTerrainY(rx, rz, 0.9);
      if (y < 0.25 || y > 62) continue;

      const sc = 0.78 + hash2(i, 4.3) * 0.72;
      const yaw = hash2(i, 8.8) * Math.PI * 2;
      // Rich natural palette: spring/summer forest green + occasional muted autumn bronze-olive
      const warmAccent = hash2(i, 1.7) > 0.80;
      const tint = warmAccent
        ? new THREE.Color().setHSL(0.08 + hash2(i, 3.2) * 0.05, 0.38, 0.56 + hash2(i, 5.5) * 0.14)
        : new THREE.Color().setHSL(0.24 + (hash2(i, 3.2) - 0.5) * 0.07, 0.24 + hash2(i, 6.6) * 0.12, 0.62 + hash2(i, 5.5) * 0.22);

      dummy.position.set(rx, y - 0.9 * sc, rz);
      dummy.rotation.set((hash2(i, 2.2) - 0.5) * 0.06, yaw, (hash2(i, 7.1) - 0.5) * 0.06);
      dummy.scale.set(sc, sc, sc);
      dummy.updateMatrix();
      decWoodInst.setMatrixAt(decPlaced, dummy.matrix);
      decCrownInst.setMatrixAt(decPlaced, dummy.matrix);
      decCrownInst.setColorAt(decPlaced, tint);
      decPlaced++;
    }
    for (const im of [decWoodInst, decCrownInst]) {
      im.count = decPlaced;
      im.instanceMatrix.needsUpdate = true;
      if (im.instanceColor) im.instanceColor.needsUpdate = true;
      im.computeBoundingSphere();
      group.add(im);
    }

    // Dense Mountain Shrub & Underbrush Clumps along forest margins & roadsides
    const SHRUB_COUNT = isSoftwareGl ? 220 : 480;
    const shrubParts: THREE.BufferGeometry[] = [];
    for (let k = 0; k < 3; k++) {
      const sp = new THREE.PlaneGeometry(2.8, 2.1);
      sp.rotateX(k === 0 ? 0.12 : -0.10);
      sp.rotateY((k * Math.PI) / 3);
      sp.translate(0, 0.85, 0);
      shrubParts.push(sp);
    }
    const shrubGeo = mergeGeos(shrubParts);
    for (const sg of shrubParts) sg.dispose();
    const shrubMat = regMat(
      new THREE.MeshStandardMaterial({
        map: textures.bushFoliageMap,
        alphaTest: 0.36,
        side: THREE.DoubleSide,
        roughness: 0.96,
        metalness: 0.0,
        envMapIntensity: 0.0,
      }),
    );
    const shrubInst = new THREE.InstancedMesh(shrubGeo, shrubMat, SHRUB_COUNT);
    let shPlaced = 0;
    for (let i = 0; i < SHRUB_COUNT; i++) {
      let sx: number;
      let sz: number;
      if (i % 2 === 0) {
        // Roadside verge shrubs cleanly outside guardrails
        const u = i / SHRUB_COUNT + (hash2(i, 4.1) - 0.5) * 0.004;
        const s = sampleTrackAtDistance(u * trackLength);
        const side = i % 4 === 0 ? 1 : -1;
        const dist = halfRoadWidth + shoulderW + 2.8 + hash2(i, 5.9) * 11.5;
        sx = s.x + s.rx * side * dist;
        sz = s.z + s.rz * side * dist;
      } else {
        sx = (hash2(i * 2.41, 1.8) - 0.5) * 1200;
        sz = (hash2(i * 1.97, 7.3) - 0.5) * 1050 + 60;
        if (sz < -245 && sz > -820 && Math.abs(sx + 25) < 700) continue;
        if (Math.sqrt(findClosestTrackPoint(sx, sz).distanceSq) < halfRoadWidth + shoulderW + 3.0) continue;
      }
      const sy = sampleMinTerrainY(sx, sz, 0.7);
      if (sy < 0.05 || sy > 76) continue;
      const sc = 0.68 + hash2(i, 9.2) * 0.85;
      dummy.position.set(sx, sy - 0.18 * sc, sz);
      dummy.rotation.set(0, hash2(i, 3.3) * Math.PI * 2, 0);
      dummy.scale.set(sc * (0.9 + hash2(i, 1.2) * 0.35), sc, sc);
      dummy.updateMatrix();
      shrubInst.setMatrixAt(shPlaced, dummy.matrix);
      shrubInst.setColorAt(
        shPlaced,
        new THREE.Color().setHSL(0.24 + (hash2(i, 6.4) - 0.5) * 0.07, 0.24, 0.58 + hash2(i, 8.1) * 0.26),
      );
      shPlaced++;
    }
    shrubInst.count = shPlaced;
    shrubInst.instanceMatrix.needsUpdate = true;
    if (shrubInst.instanceColor) shrubInst.instanceColor.needsUpdate = true;
    shrubInst.computeBoundingSphere();
    group.add(shrubInst);
  }; // end buildBroadleafAndShrubs

  const buildShorelineTrees = () => {
  // 8c. Natural Far-Shore Cypress / Cedar Treeline along Lake Kawaguchiko (matching photo shoreline!)
  const SHORE_TREES = 200;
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
  // 8e. Dense Japanese Roadside Wild Grass, Susuki Plumes & Underbrush
  const GRASS_COUNT = isSoftwareGl ? 420 : 1100;
  const grassGeo = regGeo(new THREE.PlaneGeometry(1.9, 1.35));
  const grassMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.grassTuftMap,
      alphaTest: 0.34,
      side: THREE.DoubleSide,
      roughness: 0.96,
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
    const dist = halfRoadWidth + shoulderW + 1.8 + hash2(i, 3.7) * 10.5;
    const gx = s.x + s.rx * side * dist;
    const gz = s.z + s.rz * side * dist;
    const gy = sampleRenderedTerrainY(gx, gz);
    if (gy < -0.2) continue;
    const sc = 0.72 + hash2(i, 5.9) * 1.18;
    const yaw = hash2(i, 7.2) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.22 + (hash2(i, 4.4) - 0.5) * 0.07, 0.21, 0.64 + hash2(i, 2.2) * 0.24);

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
    im.computeBoundingSphere();
    group.add(im);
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
  const fernClumpGeo = mergeGeos(frondGeos);
  for (const fg of frondGeos) fg.dispose();
  const fernMat = regMat(
    new THREE.MeshStandardMaterial({
      map: textures.fernFrondMap,
      alphaTest: 0.32,
      side: THREE.DoubleSide,
      roughness: 0.96,
      metalness: 0.0,
      envMapIntensity: 0.0,
    }),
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
    const fullW = isSoftwareGl ? 512 : 1280;
    const fullH = isSoftwareGl ? 256 : 640;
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
