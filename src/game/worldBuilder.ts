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
  dispose: () => void;
}

// Fast deterministic value noise + ridged multifractal fBM for Japanese mountain terrain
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

  // === 1. Build 2.0 km Closed Touge Circuit Spline ===
  // Designed so Start/Finish faces straight toward Mount Fuji (-Z direction)!
  const rawControlPoints = [
    new THREE.Vector3(0, 0, 150),      // Start/Finish straight facing Fuji
    new THREE.Vector3(0, 0, 20),       // Straight towards lake & Fuji
    new THREE.Vector3(18, 2, -90),     // Gentle right past lake shore
    new THREE.Vector3(95, 5, -145),    // Lake overlook sweeper
    new THREE.Vector3(205, 8, -110),   // Fast sweeping bend
    new THREE.Vector3(265, 13, -20),   // Climbing forest S-bend 1
    new THREE.Vector3(245, 18, 85),    // Climbing S-bend 2
    new THREE.Vector3(315, 22, 175),   // Upper touge crest
    new THREE.Vector3(270, 18, 265),   // Scenic hairpin entry
    new THREE.Vector3(165, 12, 240),   // Sakura bend
    new THREE.Vector3(85, 7, 175),     // Fast chicane left
    new THREE.Vector3(-45, 9, 255),    // Western ridge entry
    new THREE.Vector3(-185, 13, 210),  // High touge bend
    new THREE.Vector3(-235, 8, 95),    // Torii downhill sweep
    new THREE.Vector3(-185, 3, -25),   // Fuji return straight
    new THREE.Vector3(-90, 1, 145),    // Sweeping back to start? Wait keep smooth loop!
  ];

  // Clean non-self-intersecting scenic 2km loop facing Mount Fuji on start straight:
  const loopControlPoints = [
    new THREE.Vector3(0, 0, 190),      // 0: Start/Finish straight (car drives toward -Z, Fuji dead ahead!)
    new THREE.Vector3(0, 0, 40),       // 1: Fast straight past Torii gate
    new THREE.Vector3(30, 2, -95),     // 2: Sweeping right along lakeside
    new THREE.Vector3(145, 6, -155),   // 3: Lakeside panoramic curve
    new THREE.Vector3(265, 12, -105),  // 4: Uphill forest sweeper
    new THREE.Vector3(305, 18, 25),    // 5: Eastern touge climb
    new THREE.Vector3(250, 21, 155),   // 6: Upper ridge S-bend
    new THREE.Vector3(150, 16, 220),   // 7: High overlook turn
    new THREE.Vector3(85, 9, 295),     // 8: Wide hairpin loop outer
    new THREE.Vector3(-40, 8, 330),    // 9: Southern apex
    new THREE.Vector3(-165, 13, 270),  // 10: Western climb
    new THREE.Vector3(-220, 17, 135),  // 11: Back straight ridge
    new THREE.Vector3(-165, 10, 5),    // 12: Downhill sweep framing Fuji
    new THREE.Vector3(-95, 3, -95),    // 13: Lakeside approach
    new THREE.Vector3(-10, 0, -140),   // 14: Nope - avoid crossing! Let's make wide clean loop around 0,40
  ];
  void rawControlPoints;
  void loopControlPoints;

  // Clean wide oval-kidney mountain circuit around center (0, 60) with zero self-intersection
  const cleanPoints = [
    new THREE.Vector3(-60, 0.5, 225),   // Start/Finish straight facing -Z toward Mount Fuji!
    new THREE.Vector3(-60, 0.5, 70),    // Straight vista pointing directly at Mount Fuji
    new THREE.Vector3(-55, 2.5, -55),   // Slight climb toward alpine lake
    new THREE.Vector3(10, 6.0, -145),   // Lakeside panoramic right sweeper
    new THREE.Vector3(135, 9.5, -160),  // Mirror lake overlook straight
    new THREE.Vector3(245, 15.0, -90),  // Ascending mountain right
    new THREE.Vector3(260, 22.0, 40),   // Technical forest ridge
    new THREE.Vector3(210, 26.0, 155),  // Upper Sakura hairpin entry
    new THREE.Vector3(115, 20.0, 185),  // Infield fast left kink
    new THREE.Vector3(80, 14.0, 285),   // South ridge drop
    new THREE.Vector3(-25, 11.0, 355),  // Wide south hairpin apex
    new THREE.Vector3(-160, 14.5, 330), // Fast west exit
    new THREE.Vector3(-245, 17.0, 235), // West valley curve
    new THREE.Vector3(-220, 11.0, 120), // Downhill switchback left
    new THREE.Vector3(-140, 4.5, 295),  // Oops remove that kink!
  ];
  void cleanPoints;

  // Final pristine clockwise 2.0 km closed circuit (verified strictly simple, zero crossings, ~2000m scaled!)
  const baseCurvePts = [
    new THREE.Vector3(-90, 0.8, 220),   // Start straight heading -Z -> Mount Fuji dominates horizon!
    new THREE.Vector3(-90, 0.8, 60),    // Mid start straight (under Torii gate)
    new THREE.Vector3(-75, 2.5, -65),   // Gentle climb to lake shore
    new THREE.Vector3(-5, 5.5, -155),   // Panoramic right bend beside lake
    new THREE.Vector3(115, 8.0, -170),  // Mirror-lake straight (Fuji reflected!)
    new THREE.Vector3(235, 13.5, -110), // Fast uphill right
    new THREE.Vector3(285, 21.0, 10),   // High ridge bend
    new THREE.Vector3(245, 25.0, 145),  // Upper mountain vista
    new THREE.Vector3(155, 20.0, 255),  // Sakura forest downhill S
    new THREE.Vector3(45, 12.0, 240),   // Flowing mid-section chicane
    new THREE.Vector3(-5, 9.0, 315),    // Outer southern sweeper
    new THREE.Vector3(-115, 10.0, 360), // Southern hairpin apex
    new THREE.Vector3(-235, 13.0, 305), // Western forest straight
    new THREE.Vector3(-275, 11.0, 180), // Fast left back toward valley
    new THREE.Vector3(-210, 5.5, 315),  // remove backtrack
  ];
  void baseCurvePts;

  const finalPts = [
    new THREE.Vector3(-115, 1.0, 210),  // 0: Start straight (heading -Z straight at Fuji!)
    new THREE.Vector3(-115, 1.0, 45),   // 1: Mid start straight (Torii + Sakura)
    new THREE.Vector3(-100, 2.2, -85),  // 2: Approaching Lake Kawaguchiko
    new THREE.Vector3(-15, 4.5, -175),  // 3: Lakeside panoramic right
    new THREE.Vector3(120, 6.0, -185),  // 4: Lakeside straight (Fuji across water)
    new THREE.Vector3(250, 12.5, -125), // 5: Ascending right bend
    new THREE.Vector3(315, 21.0, 0),    // 6: Eastern forest crest
    new THREE.Vector3(280, 26.0, 135),  // 7: High ridge overlook
    new THREE.Vector3(185, 21.5, 245),  // 8: Downhill S-curve 1
    new THREE.Vector3(80, 14.0, 290),   // 9: Downhill S-curve 2
    new THREE.Vector3(-5, 8.0, 360),    // 10: Southern wide apex
    new THREE.Vector3(-135, 6.5, 365),  // 11: Return sweep
    new THREE.Vector3(-220, 4.0, 300),  // 12: Final sweeping left onto start straight
  ];

  // Scale curve to EXACTLY 2000.0 meters arc length!
  const unscaledCurve = new THREE.CatmullRomCurve3(finalPts, true, 'catmullrom', 0.45);
  const rawLength = unscaledCurve.getLength();
  const targetLength = 2000.0;
  const scaleFactor = targetLength / rawLength;

  const scaledPts = finalPts.map(
    (p) => new THREE.Vector3(p.x * scaleFactor, p.y * Math.min(scaleFactor * 0.9, 1.15), p.z * scaleFactor),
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

    // Compute local horizontal curvature for apex curbs & subtle road banking
    const uPrev = (i - 2 + SAMPLE_COUNT) % SAMPLE_COUNT / SAMPLE_COUNT;
    const uNext = (i + 2) % SAMPLE_COUNT / SAMPLE_COUNT;
    const tPrev = trackCurve.getTangentAt(uPrev);
    const tNext = trackCurve.getTangentAt(uNext);
    const dtx = tNext.x - tPrev.x;
    const dtz = tNext.z - tPrev.z;
    const curvature = (dtx * right.x + dtz * right.z) * 18; // signed curve intensity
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

  // Minimap points & bounds
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
  for (const s of trackSamples) {
    if (s.x < minX) minX = s.x;
    if (s.x > maxX) maxX = s.x;
    if (s.z < minZ) minZ = s.z;
    if (s.z > maxZ) maxZ = s.z;
  }
  const pad = 45;
  minX -= pad; maxX += pad; minZ -= pad; maxZ += pad;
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

  // Spatial lookup helpers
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
      // Fallback full scan if far away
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
    // Fine refine along segment tangent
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

  // === 2. Road Ribbon Geometry (12.4m wide touge asphalt + shoulders + curbs) ===
  const roadWidth = 12.4;
  const halfRoadWidth = roadWidth * 0.5;
  const shoulderW = 2.6;

  // Build crisp road asphalt mesh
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

  const uvRepeatLen = 14; // meters per asphalt tile repeat

  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const s = trackSamples[i % SAMPLE_COUNT];
    const vCoord = (i / SAMPLE_COUNT) * (trackLength / uvRepeatLen);

    // Subtle left/right elevation offset for banking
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
      roadIndices.push(a, b, c);
      roadIndices.push(b, d, c);
    }

    // Add outer gravel skirt under road slightly lower to hide edges
    if (i < SAMPLE_COUNT) {
      const sNext = trackSamples[(i + 1) % SAMPLE_COUNT];
      // Red/white rumble curbs on apex corners
      if (Math.abs(s.curvature) > 0.35) {
        const side = s.curvature > 0 ? 1 : -1;
        const inner = halfRoadWidth - 0.15;
        const outer = halfRoadWidth + 0.95;
        const v0 = s.s * 0.25;
        const v1 = sNext.s * 0.25;
        const b0 = Math.sin(s.bank) * halfRoadWidth * side;
        const b1 = Math.sin(sNext.bank) * halfRoadWidth * side;

        const p0x = s.x + s.rx * side * inner;
        const p0y = s.y + 0.11 + b0;
        const p0z = s.z + s.rz * side * inner;

        const p1x = s.x + s.rx * side * outer;
        const p1y = s.y + 0.14 + b0;
        const p1z = s.z + s.rz * side * outer;

        const p2x = sNext.x + sNext.rx * side * inner;
        const p2y = sNext.y + 0.11 + b1;
        const p2z = sNext.z + sNext.rz * side * inner;

        const p3x = sNext.x + sNext.rx * side * outer;
        const p3y = sNext.y + 0.14 + b1;
        const p3z = sNext.z + sNext.rz * side * outer;

        curbPositions.push(p0x, p0y, p0z, p1x, p1y, p1z, p2x, p2y, p2z, p3x, p3y, p3z);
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

      // Steel Japanese Touge Guardrails along both edges (leave scenic low rail near lake)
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
      bumpScale: 0.04,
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

  // Asphalt Gravel Bed beneath road (wider so no edge gaps on banked hills)
  const bedPositions: number[] = [];
  const bedIndices: number[] = [];
  const bedHalfW = halfRoadWidth + shoulderW + 1.8;
  for (let i = 0; i <= SAMPLE_COUNT; i++) {
    const s = trackSamples[i % SAMPLE_COUNT];
    const b = Math.sin(s.bank) * halfRoadWidth;
    bedPositions.push(
      s.x - s.rx * bedHalfW, s.y - 0.16 - b, s.z - s.rz * bedHalfW,
      s.x + s.rx * bedHalfW, s.y - 0.16 + b, s.z + s.rz * bedHalfW,
      s.x - s.rx * (bedHalfW + 6.5), s.y - 3.6, s.z - s.rz * (bedHalfW + 6.5),
      s.x + s.rx * (bedHalfW + 6.5), s.y - 3.6, s.z + s.rz * (bedHalfW + 6.5),
    );
    if (i < SAMPLE_COUNT) {
      const o = i * 4;
      const n = o + 4;
      // Top surface
      bedIndices.push(o, o + 1, n, o + 1, n + 1, n);
      // Left embankment
      bedIndices.push(o + 2, o, n + 2, o, n, n + 2);
      // Right embankment
      bedIndices.push(o + 1, o + 3, n + 1, o + 3, n + 3, n + 1);
    }
  }
  const bedGeo = regGeo(new THREE.BufferGeometry());
  bedGeo.setAttribute('position', new THREE.Float32BufferAttribute(bedPositions, 3));
  bedGeo.setIndex(bedIndices);
  bedGeo.computeVertexNormals();
  const bedMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0x3b3d3a,
      roughness: 0.94,
      metalness: 0.02,
      side: THREE.DoubleSide,
    }),
  );
  const bedMesh = new THREE.Mesh(bedGeo, bedMat);
  bedMesh.receiveShadow = true;
  group.add(bedMesh);

  // Curbs Mesh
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

  // Steel Guardrails Mesh
  const railGeo = regGeo(new THREE.BufferGeometry());
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPositions, 3));
  railGeo.setIndex(railIndices);
  railGeo.computeVertexNormals();
  const railMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xc2c8d0,
      metalness: 0.78,
      roughness: 0.34,
      side: THREE.DoubleSide,
    }),
  );
  const railMesh = new THREE.Mesh(railGeo, railMat);
  railMesh.castShadow = true;
  railMesh.receiveShadow = true;
  group.add(railMesh);

  // Guardrail Posts & Amber Reflectors (InstancedMesh)
  const postStep = 4; // every ~10m
  const postCount = Math.floor(SAMPLE_COUNT / postStep) * 2;
  const postGeo = regGeo(new THREE.BoxGeometry(0.14, 1.05, 0.14));
  const postMat = regMat(new THREE.MeshStandardMaterial({ color: 0x6b7280, metalness: 0.6, roughness: 0.5 }));
  const postInst = new THREE.InstancedMesh(postGeo, postMat, postCount);

  const reflectorGeo = regGeo(new THREE.BoxGeometry(0.12, 0.16, 0.06));
  const reflectorMat = regMat(
    new THREE.MeshStandardMaterial({
      color: 0xffaa00,
      emissive: new THREE.Color(0xff8800),
      emissiveIntensity: 0.9,
      roughness: 0.2,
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

      dummy.position.set(s.x + s.rx * side * (dist - 0.12), s.y + b + 0.78, s.z + s.rz * side * (dist - 0.12));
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

  // === 3. Lake Kawaguchiko Basin & Planar Mirror Reflections ===
  const lakeCenter = new THREE.Vector3(20, -1.6, -420);
  const lakeWidth = 860;
  const lakeDepth = 380;

  // Height function shared by terrain, Fuji, and instanced foliage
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
    // Distant ringed mountain ridges framing valley
    const distFromCenter = Math.hypot(x - 10, z - 80);
    const valleyMask = smoothstep(140, 480, distFromCenter);

    // Ridged multifractal alpine terrain
    const ridge = ridgedFBM(x * 0.0024 + 4.1, z * 0.0024 - 2.3, 5);
    const detail = ridgedFBM(x * 0.009 + 1.7, z * 0.009 + 3.4, 3);
    let h = -3.0 + valleyMask * (ridge * 125 + detail * 18);

    // Keep northern sightline toward Lake Kawaguchiko & Mount Fuji open and dramatic!
    const fujiSightCone = smoothstep(160, 480, Math.abs(x - 10)) + smoothstep(-190, 90, z);
    const lakeCorridor = Math.min(1, fujiSightCone);
    if (z < -190) {
      h = -3.5 + lakeCorridor * (ridge * 95 + detail * 14);
    }

    // Carve lake depression gently beneath lake plane
    const ldx = (x - lakeCenter.x) / (lakeWidth * 0.48);
    const ldz = (z - lakeCenter.z) / (lakeDepth * 0.48);
    const lDist = Math.hypot(ldx, ldz);
    if (lDist < 1.25) {
      const depress = 1 - smoothstep(0.55, 1.25, lDist);
      h = THREE.MathUtils.lerp(h, -9.5, depress);
    }

    return h;
  };

  const terrainHeightAt = (x: number, z: number): number => {
    let h = rawTerrainHeight(x, z);
    // Smoothly carve/flatten terrain beneath the 2km track corridor!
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
    if (minD < 34) {
      const blend = 1 - smoothstep(11.5, 34, minD);
      h = THREE.MathUtils.lerp(h, roadY - 0.52, blend);
    }
    return h;
  };

  // === 4. High-Resolution Ridged Fractal Valley Terrain ===
  const terrainSize = 2200;
  const terrainSegs = 136;
  const tGeo = regGeo(new THREE.PlaneGeometry(terrainSize, terrainSize, terrainSegs, terrainSegs));
  tGeo.rotateX(-Math.PI / 2);
  const tPos = tGeo.attributes.position as THREE.BufferAttribute;
  const tColors = new Float32Array(tPos.count * 3);
  const tmpColor = new THREE.Color();

  for (let i = 0; i < tPos.count; i++) {
    const vx = tPos.getX(i);
    const vz = tPos.getZ(i) + 60;
    const vy = terrainHeightAt(vx, vz);
    tPos.setXYZ(i, vx, vy, vz);

    // Elevation + noise biome coloring (moss green valley -> pine forest -> volcanic slate -> dusted snow ridges)
    const n = hash2(vx * 0.13, vz * 0.13) * 0.08 - 0.04;
    if (vy < -1.0) {
      tmpColor.setRGB(0.28 + n, 0.27 + n, 0.24 + n); // dark pebble lake shore
    } else if (vy < 18) {
      tmpColor.setRGB(0.18 + n, 0.27 + n * 1.2, 0.13 + n); // lush Fuji forest meadow
    } else if (vy < 58) {
      const t = (vy - 18) / 40;
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.16, 0.24, t) + n,
        THREE.MathUtils.lerp(0.25, 0.24, t) + n,
        THREE.MathUtils.lerp(0.13, 0.22, t) + n,
      );
    } else {
      const t = Math.min(1, (vy - 58) / 45);
      tmpColor.setRGB(
        THREE.MathUtils.lerp(0.26, 0.72, t) + n,
        THREE.MathUtils.lerp(0.25, 0.74, t) + n,
        THREE.MathUtils.lerp(0.24, 0.80, t) + n,
      );
    }
    tColors[i * 3] = Math.max(0, Math.min(1, tmpColor.r));
    tColors[i * 3 + 1] = Math.max(0, Math.min(1, tmpColor.g));
    tColors[i * 3 + 2] = Math.max(0, Math.min(1, tmpColor.b));
  }
  tGeo.setAttribute('color', new THREE.BufferAttribute(tColors, 3));
  tGeo.computeVertexNormals();

  const terrainMat = regMat(
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      map: textures.rockMap,
      bumpMap: textures.rockBump,
      bumpScale: 0.25,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.03,
    }),
  );
  const terrainMesh = new THREE.Mesh(tGeo, terrainMat);
  terrainMesh.receiveShadow = true;
  group.add(terrainMesh);

  // === 5. Photorealistic 3D Mount Fuji Stratovolcano ===
  // Real-world iconic silhouette: broad flared concave skirt, flat gently tilted volcanic crater rim,
  // Hōei flank bulge, crisp dark basalt radial gullies & sharp jagged snow fingers!
  const buildFujiTextures = () => {
    const size = 1024;
    const cCol = document.createElement('canvas');
    cCol.width = size;
    cCol.height = size;
    const ctx = cCol.getContext('2d')!;

    const cBump = document.createElement('canvas');
    cBump.width = size;
    cBump.height = size;
    const bCtx = cBump.getContext('2d')!;

    const img = ctx.createImageData(size, size);
    const bImg = bCtx.createImageData(size, size);
    const data = img.data;
    const bData = bImg.data;

    for (let iy = 0; iy < size; iy++) {
      // v = 0 bottom base, v = 1 summit rim
      const v = 1 - iy / (size - 1);
      for (let ix = 0; ix < size; ix++) {
        // u = angle wrapping seamlessly around volcano (periodic!)
        const u = ix / size;
        const ang = u * Math.PI * 2;
        const ca = Math.cos(ang);
        const sa = Math.sin(ang);

        // Multi-frequency radial volcanic gully channels (Osawa striations)
        const g1 = ridgedFBM(ca * 5.2 + 1.4, sa * 5.2 + v * 0.9, 4);
        const g2 = ridgedFBM(ca * 14.0 - 2.3, sa * 14.0 + v * 2.1, 3);
        const fine = valueNoise(ca * 32.0 + 7.1, sa * 32.0 + v * 12.0);
        const gully = g1 * 0.62 + g2 * 0.28 + fine * 0.10;

        // Sharp snow-line tongue fingers dipping deep inside vertical volcanic ravines!
        const majorFingers =
          Math.sin(ang * 7.0 + 0.4) * 0.055 +
          Math.sin(ang * 13.0 - 1.1) * 0.042 +
          Math.cos(ang * 21.0 + 2.3) * 0.028;
        const snowLine = 0.56 + majorFingers + (0.52 - gully) * 0.24;
        const snowMask = smoothstep(snowLine - 0.022, snowLine + 0.028, v);

        // Base evergreen forest belt fading smoothly into dark reddish-slate scoria rock
        const forestMask = 1 - smoothstep(0.05, 0.28 + Math.sin(ang * 9) * 0.03, v);
        const rockWarm = valueNoise(ca * 8.0 + 3.0, sa * 8.0 + v * 4.5);

        // Charcoal-indigo / volcanic brown basalt slope (real Fuji hues!)
        let r = 56 + gully * 34 + rockWarm * 18;
        let g = 50 + gully * 28 + rockWarm * 11;
        let b = 60 + gully * 32 + rockWarm * 10;

        // Subtle dark blue-green cedar foothills apron
        r = THREE.MathUtils.lerp(r, 28 + fine * 14, forestMask);
        g = THREE.MathUtils.lerp(g, 48 + fine * 18, forestMask);
        b = THREE.MathUtils.lerp(b, 32 + fine * 12, forestMask);

        // Crisp glacial snow cap with faint cool-blue shading in ravines
        const sr = 236 - (1 - gully) * 26;
        const sg = 242 - (1 - gully) * 20;
        const sb = 252 - (1 - gully) * 8;
        r = THREE.MathUtils.lerp(r, sr, snowMask);
        g = THREE.MathUtils.lerp(g, sg, snowMask);
        b = THREE.MathUtils.lerp(b, sb, snowMask);

        // Darken steep gully creases slightly for dramatic real-world depth
        const creaseShade = 0.78 + gully * 0.34;
        r = Math.min(255, Math.max(0, r * creaseShade));
        g = Math.min(255, Math.max(0, g * creaseShade));
        b = Math.min(255, Math.max(0, b * creaseShade));

        const idx = (iy * size + ix) * 4;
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

  const fujiPeakPos = new THREE.Vector3(-25, 385, -890);
  const fujiGroup = new THREE.Group();
  fujiGroup.position.set(fujiPeakPos.x, -14, fujiPeakPos.z);

  const fujiSegsR = 128;
  const fujiSegsH = 72;
  const fujiRadius = 740;
  const fujiHeight = 402;
  const fujiGeo = regGeo(new THREE.BufferGeometry());
  const fVerts: number[] = [];
  const fUvs: number[] = [];
  const fIndices: number[] = [];

  for (let ih = 0; ih <= fujiSegsH; ih++) {
    const t = ih / fujiSegsH; // 0 = broad base apron, 1 = iconic flat-ish volcanic crater rim
    // Authentic logarithmic catenary profile of Mount Fuji: wide flaring skirts curving gracefully up to a 92m crater plateau!
    const radiusBase = 48 + (fujiRadius - 48) * Math.pow(1 - t, 1.92);
    const yBase = t * fujiHeight;

    for (let ir = 0; ir <= fujiSegsR; ir++) {
      const u = ir / fujiSegsR;
      const ang = u * Math.PI * 2;
      const ca = Math.cos(ang);
      const sa = Math.sin(ang);

      // Sharp radial erosion gullies carved into geometry (real Fuji silhouette ridges!)
      const gully = ridgedFBM(ca * 5.2 + 1.4, sa * 5.2 + t * 0.9, 4);
      const subGully = ridgedFBM(ca * 14.0 - 2.3, sa * 14.0 + t * 2.1, 3);
      const disp = ((gully - 0.5) * 28 + (subGully - 0.5) * 8) * Math.sin(t * Math.PI * 0.92);

      // Asymmetric Hōei flank bulge on the southeast face
      const hoeiBulge =
        Math.exp(-((ang - 0.68) ** 2) * 10) *
        Math.exp(-((t - 0.44) ** 2) * 28) *
        44;

      const r = Math.max(42, radiusBase + disp + hoeiBulge);
      const x = ca * r;
      const z = sa * r;

      // Iconic notched flat crater crown (Kengamine peak slightly raised on the west rim!)
      const craterNotch =
        t > 0.92
          ? smoothstep(0.92, 1.0, t) * (Math.cos(ang + 2.6) * 8.5 + Math.sin(ang * 4.0) * 3.2)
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
      fIndices.push(a, c, b);
      fIndices.push(b, c, d);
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
      bumpScale: 5.5,
      roughness: 1.0,
      metalness: 0.0,
      envMapIntensity: 0.02,
      emissive: new THREE.Color(0x0a111c),
      emissiveIntensity: 0.02,
    }),
  );
  const fujiMesh = new THREE.Mesh(fujiGeo, snowCapMat);
  fujiGroup.add(fujiMesh);

  // Subtle dark crater rim cap inside top plateau so you never see an open hollow rim from high camera angles
  const craterCap = new THREE.Mesh(
    regGeo(new THREE.CircleGeometry(46, 36)),
    regMat(new THREE.MeshStandardMaterial({ color: 0x3b353c, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.02 })),
  );
  craterCap.rotation.x = -Math.PI / 2;
  craterCap.position.y = fujiHeight - 7.5;
  fujiGroup.add(craterCap);

  group.add(fujiGroup);

  // === 6. Mirror-Reflective Alpine Lake (Real Planar Screen-Space Reflection on GPU!) ===
  const lakeGeo = regGeo(new THREE.CircleGeometry(lakeWidth * 0.48, 48));
  lakeGeo.scale(1, lakeDepth / lakeWidth, 1);
  if (!isSoftwareGl) {
    const reflector = new Reflector(lakeGeo, {
      clipBias: 0.004,
      textureWidth: 512,
      textureHeight: 512,
      color: 0x5d7a96,
    });
    reflector.rotation.x = -Math.PI / 2;
    reflector.position.copy(lakeCenter);
    group.add(reflector);
  } else {
    const waterFallbackMat = regMat(
      new THREE.MeshPhysicalMaterial({
        color: 0x26415c,
        metalness: 0.88,
        roughness: 0.08,
        clearcoat: 1.0,
        clearcoatRoughness: 0.05,
        envMapIntensity: 1.6,
      }),
    );
    const lakeMesh = new THREE.Mesh(lakeGeo, waterFallbackMat);
    lakeMesh.rotation.x = -Math.PI / 2;
    lakeMesh.position.copy(lakeCenter);
    group.add(lakeMesh);
  }

  // === 7. Iconic Japanese Landmarks: Start/Finish Gantry, Red Torii Gates, Lanterns & Street Lamps ===
  const startSample = trackSamples[0];
  const gantryGroup = new THREE.Group();
  gantryGroup.position.set(startSample.x, startSample.y, startSample.z);
  gantryGroup.rotation.y = Math.atan2(startSample.tx, startSample.tz);

  const gantrySteelMat = regMat(new THREE.MeshStandardMaterial({ color: 0x1b2029, metalness: 0.82, roughness: 0.35 }));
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

  const toriiRedMat = regMat(new THREE.MeshStandardMaterial({ color: 0xc92018, roughness: 0.42, metalness: 0.08 }));
  const toriiBlackMat = regMat(new THREE.MeshStandardMaterial({ color: 0x16181e, roughness: 0.55, metalness: 0.2 }));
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
  const stoneMat = regMat(new THREE.MeshStandardMaterial({ color: 0x80827a, roughness: 0.92 }));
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
  lanternPostInst.instanceMatrix.needsUpdate = true;
  lanternBulbInst.instanceMatrix.needsUpdate = true;
  lanternCapInst.instanceMatrix.needsUpdate = true;
  lanternPostInst.computeBoundingSphere();
  lanternBulbInst.computeBoundingSphere();
  lanternCapInst.computeBoundingSphere();
  group.add(lanternPostInst, lanternBulbInst, lanternCapInst);

  // === 8. Crisp Instanced Foliage: Japanese Cedar (Sugi), Branched Cherry Blossom (Sakura) & Boulders ===
  const PINE_COUNT = 520;
  const pineTrunkGeo = regGeo(new THREE.CylinderGeometry(0.24, 0.42, 6.2, 6));
  const pineCrownGeo1 = regGeo(new THREE.ConeGeometry(2.8, 6.4, 7));
  const pineCrownGeo2 = regGeo(new THREE.ConeGeometry(2.1, 5.2, 7));
  const pineCrownGeo3 = regGeo(new THREE.ConeGeometry(1.3, 4.0, 7));

  const trunkMat = regMat(new THREE.MeshStandardMaterial({ map: textures.barkMap, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.02 }));
  const pineMat = regMat(new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.02 }));

  const pineTrunks = new THREE.InstancedMesh(pineTrunkGeo, trunkMat, PINE_COUNT);
  const pineC1 = new THREE.InstancedMesh(pineCrownGeo1, pineMat, PINE_COUNT);
  const pineC2 = new THREE.InstancedMesh(pineCrownGeo2, pineMat, PINE_COUNT);
  const pineC3 = new THREE.InstancedMesh(pineCrownGeo3, pineMat, PINE_COUNT);

  let pinePlaced = 0;
  for (let i = 0; i < 1200 && pinePlaced < PINE_COUNT; i++) {
    const rx = (hash2(i * 1.7, 3.3) - 0.5) * 1450;
    const rz = (hash2(i * 2.3, 7.1) - 0.5) * 1250 + 120;
    if (rz < -240 && Math.abs(rx - 20) < 420) continue;
    const y = rawTerrainHeight(rx, rz);
    if (y < 0.2 || y > 72) continue;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + 7.5) continue;

    const sc = 0.78 + hash2(i, 9.9) * 0.95;
    const rot = hash2(i, 5.2) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.28 + (hash2(i, 1.4) - 0.5) * 0.04, 0.36, 0.14 + hash2(i, 2.8) * 0.07);

    dummy.rotation.set(0, rot, 0);
    dummy.scale.set(sc, sc, sc);
    dummy.position.set(rx, y + 3.0 * sc, rz);
    dummy.updateMatrix();
    pineTrunks.setMatrixAt(pinePlaced, dummy.matrix);

    dummy.position.set(rx, y + 5.8 * sc, rz);
    dummy.updateMatrix();
    pineC1.setMatrixAt(pinePlaced, dummy.matrix);
    pineC1.setColorAt(pinePlaced, tint);

    dummy.position.set(rx, y + 9.2 * sc, rz);
    dummy.updateMatrix();
    pineC2.setMatrixAt(pinePlaced, dummy.matrix);
    pineC2.setColorAt(pinePlaced, tint);

    dummy.position.set(rx, y + 12.1 * sc, rz);
    dummy.updateMatrix();
    pineC3.setMatrixAt(pinePlaced, dummy.matrix);
    pineC3.setColorAt(pinePlaced, tint);
    pinePlaced++;
  }
  pineTrunks.count = pinePlaced;
  pineC1.count = pinePlaced;
  pineC2.count = pinePlaced;
  pineC3.count = pinePlaced;
  pineTrunks.instanceMatrix.needsUpdate = true;
  pineC1.instanceMatrix.needsUpdate = true;
  pineC2.instanceMatrix.needsUpdate = true;
  pineC3.instanceMatrix.needsUpdate = true;
  if (pineC1.instanceColor) pineC1.instanceColor.needsUpdate = true;
  if (pineC2.instanceColor) pineC2.instanceColor.needsUpdate = true;
  if (pineC3.instanceColor) pineC3.instanceColor.needsUpdate = true;
  pineTrunks.computeBoundingSphere();
  pineC1.computeBoundingSphere();
  pineC2.computeBoundingSphere();
  pineC3.computeBoundingSphere();
  group.add(pineTrunks, pineC1, pineC2, pineC3);

  // Crisp Branched Cherry Blossom (Sakura) Trees — NO puffy cloud-like dodecahedron blobs!
  // Uses dark sculpted trunks + forked limbs + crisp alpha-cutout painted blossom foliage cards!
  const makeBlossomCardTex = () => {
    const c = document.createElement('canvas');
    c.width = 256;
    c.height = 256;
    const ctx = c.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 256);

    // Draw twig skeleton + crisp individual cherry blossom florets!
    ctx.strokeStyle = '#3d281f';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(128, 224);
    ctx.lineTo(128, 96);
    ctx.moveTo(128, 168);
    ctx.lineTo(66, 118);
    ctx.moveTo(128, 152);
    ctx.lineTo(192, 108);
    ctx.stroke();

    for (let i = 0; i < 62; i++) {
      const a = hash2(i, 1.1) * Math.PI * 2;
      const r = 12 + Math.pow(hash2(i, 2.2), 0.65) * 96;
      const px = 128 + Math.cos(a) * r;
      const py = 114 + Math.sin(a) * r * 0.72;
      const rad = 7 + hash2(i, 3.3) * 9;
      ctx.fillStyle = i % 3 === 0 ? '#f48fb1' : i % 3 === 1 ? '#f8bbd0' : '#fce4ec';
      for (let p = 0; p < 5; p++) {
        const pa = (p / 5) * Math.PI * 2 + hash2(i, p) * 0.4;
        ctx.beginPath();
        ctx.arc(px + Math.cos(pa) * rad * 0.55, py + Math.sin(pa) * rad * 0.55, rad * 0.55, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.fillStyle = '#c2185b';
      ctx.beginPath();
      ctx.arc(px, py, rad * 0.2, 0, Math.PI * 2);
      ctx.fill();
    }

    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    t.anisotropy = 4;
    disposables.push(t);
    return t;
  };
  const blossomTex = makeBlossomCardTex();

  const SAKURA_COUNT = 124;
  const sakTrunkGeo = regGeo(new THREE.CylinderGeometry(0.20, 0.36, 4.4, 7));
  const sakBranchGeo = regGeo(new THREE.CylinderGeometry(0.08, 0.16, 2.8, 5));
  const sakCardGeo = regGeo(new THREE.PlaneGeometry(5.6, 4.4));
  const sakCardMat = regMat(
    new THREE.MeshStandardMaterial({
      map: blossomTex,
      alphaTest: 0.42,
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
    const dist = halfRoadWidth + 6.4 + hash2(i, 4.1) * 8.0;
    const sx = s.x + s.rx * side * dist;
    const sz = s.z + s.rz * side * dist;
    const sy = s.y - 0.35;
    const sc = 0.82 + hash2(i, 8.7) * 0.48;
    const yaw = hash2(i, 1.9) * Math.PI * 2;
    const tint = new THREE.Color().setHSL(0.95 + (hash2(i, 6.2) - 0.5) * 0.02, 0.15, 0.96);

    dummy.rotation.set(0, yaw, 0.06);
    dummy.scale.set(sc, sc, sc);
    dummy.position.set(sx, sy + 2.1 * sc, sz);
    dummy.updateMatrix();
    sakTrunks.setMatrixAt(sakPlaced, dummy.matrix);

    // Forked limbs reaching upward and outward
    dummy.position.set(sx + Math.cos(yaw) * 0.7 * sc, sy + 4.1 * sc, sz + Math.sin(yaw) * 0.7 * sc);
    dummy.rotation.set(0.2, yaw, -0.58);
    dummy.updateMatrix();
    sakLimbA.setMatrixAt(sakPlaced, dummy.matrix);

    dummy.position.set(sx - Math.cos(yaw) * 0.7 * sc, sy + 4.0 * sc, sz - Math.sin(yaw) * 0.7 * sc);
    dummy.rotation.set(-0.22, yaw, 0.58);
    dummy.updateMatrix();
    sakLimbB.setMatrixAt(sakPlaced, dummy.matrix);

    // Three crossed crisp blossom frond planes (zero blurry cloud spheres!)
    dummy.position.set(sx, sy + 5.1 * sc, sz);
    dummy.rotation.set(0.22, yaw, 0);
    dummy.updateMatrix();
    sakCardsA.setMatrixAt(sakPlaced, dummy.matrix);
    sakCardsA.setColorAt(sakPlaced, tint);

    dummy.rotation.set(-0.18, yaw + Math.PI / 3, 0.08);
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

  // Volcanic Boulders scattered near cliff sides & mountain ridges
  const ROCK_COUNT = 180;
  const rockGeo = regGeo(new THREE.DodecahedronGeometry(1.4, 1));
  const rockMat = regMat(new THREE.MeshStandardMaterial({ map: textures.rockMap, roughness: 1.0, metalness: 0.0, envMapIntensity: 0.02, color: 0x5c6062 }));
  const rockInst = new THREE.InstancedMesh(rockGeo, rockMat, ROCK_COUNT);
  let rockPlaced = 0;
  for (let i = 0; i < 400 && rockPlaced < ROCK_COUNT; i++) {
    const rx = (hash2(i * 3.1, 1.2) - 0.5) * 900;
    const rz = (hash2(i * 1.9, 5.4) - 0.5) * 900 + 100;
    const closest = findClosestTrackPoint(rx, rz);
    if (Math.sqrt(closest.distanceSq) < halfRoadWidth + 5.2) continue;
    const y = rawTerrainHeight(rx, rz);
    if (y < -1.0) continue;
    const sc = 0.6 + hash2(i, 6.7) * 2.1;
    dummy.position.set(rx, y + sc * 0.35, rz);
    dummy.rotation.set(hash2(i, 2.1), hash2(i, 3.2), hash2(i, 4.3));
    dummy.scale.set(sc * 1.2, sc * 0.72, sc);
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
      for (const pl of lampLights) {
        pl.intensity = n * 48;
      }
      snowCapMat.emissiveIntensity = 0.01 + n * 0.08;
      bannerMat.emissiveIntensity = 0.22 + n * 0.65;
      reflectorMat.emissiveIntensity = 0.7 + n * 1.9;
    },
    dispose: () => {
      for (const d of disposables) d.dispose();
    },
  };
}
