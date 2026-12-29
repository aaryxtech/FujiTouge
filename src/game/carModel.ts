import * as THREE from 'three';
import { ProceduralTextureSet } from './textures';

export interface WheelAssembly {
  steerPivot: THREE.Group;
  spinGroup: THREE.Group;
  brakeDiscMat: THREE.MeshStandardMaterial;
  worldAnchor: THREE.Object3D;
}

export interface CarModelHandle {
  root: THREE.Group;
  chassis: THREE.Group;
  steeringWheel: THREE.Group;
  wheels: {
    fl: WheelAssembly;
    fr: WheelAssembly;
    rl: WheelAssembly;
    rr: WheelAssembly;
  };
  exhaustPositions: THREE.Object3D[];
  exhaustFlames: THREE.Mesh[];
  brakeLightMat: THREE.MeshStandardMaterial;
  tailLightMat: THREE.MeshStandardMaterial;
  reverseLightMat: THREE.MeshStandardMaterial;
  headlightBeamLeft: THREE.SpotLight;
  headlightBeamRight: THREE.SpotLight;
  headlightLensMat: THREE.MeshStandardMaterial;
  headlightDrlMat: THREE.MeshStandardMaterial;
  paintMaterials: THREE.MeshPhysicalMaterial[];
  glassMaterial: THREE.MeshPhysicalMaterial;
  windshieldMaterial: THREE.MeshPhysicalMaterial;
  carbonMaterial: THREE.MeshPhysicalMaterial;
  contactShadowMesh: THREE.Mesh;
  wheelRadius: number;
  setHeadlights: (on: boolean) => void;
  setBraking: (braking: number) => void;
  setReversing: (reversing: boolean) => void;
  setBrakeHeat: (heat: number) => void;
  setExhaustFlame: (intensity: number) => void;
  setWetness: (wet: number) => void;
  dispose: () => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// === Shared G82 BMW M4 Competition Coupe Proportions (4.76m L × 1.91m W × 1.38m H, 2.86m WB) ===
const WHEEL_RADIUS = 0.345;
const ARCH_RADIUS = 0.394;
const AXLE_F_Z = 1.43;
const AXLE_R_Z = -1.43;
const Z_MIN = -2.36;
const Z_MAX = 2.44;
// Corner-wrap transition stations where the straight side flanks blend C1-smoothly into front/rear bumpers
const Z_SIDE_F = 1.92;
const Z_SIDE_R = -1.92;

// Ensure every PBR geometry carries uv1 (channel 1 for aoMap in Three.js r151+) and safe tangents
function preparePbrGeo<T extends THREE.BufferGeometry>(geo: T, needTangents = false): T {
  const uv = geo.getAttribute('uv');
  if (uv && !geo.getAttribute('uv1')) {
    geo.setAttribute('uv1', uv);
  }
  if (needTangents && geo.index && uv && geo.getAttribute('normal')) {
    try {
      geo.computeTangents();
    } catch {
      // Skip degenerate tangent frames safely
    }
  }
  return geo;
}

// === Single-Source-of-Truth Body Envelope Functions ===
function bodyHalfWidthAt(z: number): number {
  const base = 0.896;
  const frontFlare = Math.exp(-(((z - AXLE_F_Z) / 0.64) ** 2)) * 0.046;
  const rearFlare = Math.exp(-(((z - AXLE_R_Z) / 0.72) ** 2)) * 0.064;
  const waist = Math.exp(-((z / 0.52) ** 2)) * 0.026;
  // Gentle planform taper toward nose and tail while keeping full wheel-arch coverage
  const fT = smoothstep(1.78, Z_SIDE_F, z) * 0.020;
  const rT = smoothstep(-1.74, Z_SIDE_R, z) * 0.020;
  return Math.max(0.70, base + frontFlare + rearFlare - waist - fT - rT);
}

function bodyBeltYAt(z: number): number {
  if (z >= 0.72) {
    const t = smoothstep(0.72, 2.42, z);
    return 0.888 - t * 0.092 - Math.pow(t, 2.15) * 0.078;
  }
  if (z <= -1.02) {
    const kick = Math.exp(-(((z + 1.48) / 0.66) ** 2)) * 0.068;
    const tailDrop = smoothstep(-1.52, Z_MIN, z) * 0.082;
    return 0.896 + kick - tailDrop;
  }
  return 0.888 + smoothstep(0.72, -1.02, z) * 0.008;
}

function bodyBottomYAt(z: number): number {
  let y = 0.128;
  const dF = Math.abs(z - AXLE_F_Z);
  const dR = Math.abs(z - AXLE_R_Z);
  if (dF < ARCH_RADIUS) {
    y = Math.max(y, WHEEL_RADIUS + Math.sqrt(Math.max(0, ARCH_RADIUS * ARCH_RADIUS - dF * dF)) * 0.992);
  }
  if (dR < ARCH_RADIUS) {
    y = Math.max(y, WHEEL_RADIUS + Math.sqrt(Math.max(0, ARCH_RADIUS * ARCH_RADIUS - dR * dR)) * 0.992);
  }
  if (z > 1.72) {
    y = Math.max(y, 0.244 + smoothstep(1.72, Z_MAX, z) * 0.006);
  }
  if (z < -1.86) {
    y = Math.max(y, 0.168 + smoothstep(-1.86, Z_MIN, z) * 0.082);
  }
  return y;
}

// Vertical section shaping: crown, progressive shoulder tumblehome, lower rocker undercut & muscular wheel-arch lips
function sideSectionOffset(z: number, v: number): number {
  const frontZone = smoothstep(0.72, 1.24, z);
  const rearZone = smoothstep(-0.82, -1.32, z);
  const crown = Math.sin(v * Math.PI * 0.88) * (0.032 - frontZone * 0.012);
  // Keep full coupe tumblehome mid-door while preserving sculpted M4 fender haunches over front & rear arches
  const shoulderAmt = lerp(0.100, 0.048, frontZone) - rearZone * 0.036;
  const shoulderIn = v > 0.68 ? Math.pow((v - 0.68) / 0.32, 1.75) * shoulderAmt : 0;

  const inMid = smoothstep(-1.32, -0.92, z) * (1 - smoothstep(0.92, 1.32, z));
  // Lower rocker undercut stays strictly inside the mid-door sill zone so wheel-arch lips remain planted
  const lowerUndercut = (v < 0.28 ? Math.pow((0.28 - v) / 0.28, 1.50) * 0.034 : 0) * inMid;
  const crease = Math.exp(-(((v - 0.56) / 0.075) ** 2)) * 0.015 * inMid;
  const lowerScoop = Math.exp(-(((v - 0.22) / 0.07) ** 2)) * -0.012 * inMid;

  const fLip = Math.exp(-(((z - AXLE_F_Z) / 0.56) ** 2)) * smoothstep(0.0, 0.34, 1 - v) * 0.018;
  const rLip = Math.exp(-(((z - AXLE_R_Z) / 0.62) ** 2)) * smoothstep(0.0, 0.34, 1 - v) * 0.032;
  return crown + crease + lowerScoop + fLip + rLip - shoulderIn - lowerUndercut;
}

function sideSurfaceX(z: number, y: number): number {
  const zClamped = clamp(z, Z_SIDE_R, Z_SIDE_F);
  const halfW = bodyHalfWidthAt(zClamped);
  const beltY = bodyBeltYAt(zClamped);
  const botY = bodyBottomYAt(zClamped);
  const v = clamp((y - botY) / Math.max(0.06, beltY - botY), 0, 1);
  return Math.max(0.05, halfW + sideSectionOffset(zClamped, v));
}

function sideSurfaceSlope(z: number, y: number) {
  const eps = 0.02;
  const dxDz = (sideSurfaceX(z + eps, y) - sideSurfaceX(z - eps, y)) / (2 * eps);
  const dxDy = (sideSurfaceX(z, y + eps) - sideSurfaceX(z, y - eps)) / (2 * eps);
  return { dxDz, dxDy };
}

function headlightBandAt(absX: number) {
  const hlU = clamp((absX - 0.365) / (0.802 - 0.365), 0, 1);
  const midY = lerp(0.632, 0.702, Math.pow(hlU, 0.9));
  const halfH = lerp(0.036, 0.050, Math.sin(hlU * Math.PI * 0.82)) + (hlU > 0.72 ? (1 - hlU) * 0.018 : 0);
  return { hlU, midY, halfH };
}

// Base outer G82 M4 front bumper contour (before molded recesses for grilles, headlights & intakes)
function frontCornerPlan(side: 1 | -1, t: number, v: number, withRecesses = false): { x: number; z: number } {
  const wEdge = bodyHalfWidthAt(Z_SIDE_F) + sideSectionOffset(Z_SIDE_F, v);
  const ang = t * (Math.PI * 0.5);
  const sa = Math.sin(ang);
  const ca = Math.cos(ang);
  // Planted wide G82 M4 front track & sculpted outward-projecting corner planform
  const xMag = wEdge * Math.pow(sa, 0.74);
  const topY = lerp(bodyBeltYAt(Z_MAX) + 0.006, bodyBeltYAt(Z_SIDE_F), Math.pow(t, 1.35));
  const botY = lerp(0.250, bodyBottomYAt(Z_SIDE_F), Math.pow(t, 1.4));
  const yApprox = lerp(botY, topY, v);

  // Confident outward-projecting G82 front profile: proud shark-nose prow & clean lower splitter lip
  const chinForward = (1 - v) * 0.024 * (1 - t * t * 0.40);
  const upperSweep = v > 0.68 ? Math.pow((v - 0.68) / 0.32, 1.35) * 0.018 : 0;
  const centerSpine = Math.exp(-((xMag / 0.14) ** 2)) * smoothstep(0.15, 0.90, v) * 0.036;
  // Muscular sculpted G82 bumper cheeks supporting outer corners cleanly behind the leading center apex
  const cheekFlare =
    Math.exp(-(((xMag - 0.44) / 0.12) ** 2)) *
    Math.exp(-(((yApprox - 0.50) / 0.15) ** 2)) *
    0.016;
  const zNose = Z_MAX + chinForward + centerSpine - upperSweep + cheekFlare * (1 - t * t * 0.4);
  let z = Z_SIDE_F + (zNose - Z_SIDE_F) * Math.pow(ca, 0.80);
  let x = side * xMag;

  if (withRecesses && t < 0.96) {
    // 1. Twin Vertical M4 Kidney Grille Pockets (leaving solid forward-projecting center nose bridge |x| < 0.047)
    const kX = smoothstep(0.047, 0.068, xMag) * (1 - smoothstep(0.322, 0.350, xMag));
    const kTopY = 0.684 - Math.abs(xMag - 0.194) * 0.08;
    const kY = smoothstep(0.358, 0.380, yApprox) * (1 - smoothstep(kTopY - 0.022, kTopY, yApprox));
    const kidneyPocket = kX * kY * 0.064;

    // 2. Wrap-Around BMW Laserlight Headlight Pockets (matched 1:1 with headlightBandAt so ZERO green clips lens!)
    const { midY: hlMidY, halfH: hlHalfH } = headlightBandAt(xMag);
    const hlInSpan = smoothstep(0.342, 0.365, xMag) * (1 - smoothstep(0.808, 0.836, xMag));
    const hlDistY = Math.abs(yApprox - hlMidY);
    const hlYMask = 1 - smoothstep(hlHalfH * 1.02, hlHalfH + 0.024, hlDistY);
    const headlightPocket = hlInSpan * hlYMask * 0.072;

    // 3. Outer Corner Vertical/Trapezoidal Brake Air-Curtain Intake Pockets
    const sX = smoothstep(0.455, 0.486, xMag) * (1 - smoothstep(0.735, 0.768, xMag));
    const sY = smoothstep(0.286, 0.308, yApprox) * (1 - smoothstep(0.464, 0.486, yApprox));
    const sidePocket = sX * sY * 0.056;

    // 4. Lower Center Radiator / Intercooler Chin Opening
    const lX = 1 - smoothstep(0.275, 0.310, xMag);
    const lY = smoothstep(0.254, 0.268, yApprox) * (1 - smoothstep(0.310, 0.326, yApprox));
    const lowerPocket = lX * lY * 0.056;

    const totalRecess = Math.max(kidneyPocket, headlightPocket, sidePocket, lowerPocket);
    if (totalRecess > 0) {
      // Push along outward surface direction around curved corners so pockets recess cleanly behind inserted parts
      const nxOut = Math.sin(ang) * 0.48;
      const nzOut = Math.cos(ang);
      const nLen = Math.hypot(nxOut, nzOut) || 1;
      x -= side * (nxOut / nLen) * totalRecess;
      z -= (nzOut / nLen) * totalRecess;
    }
  }

  return { x, z };
}

function rearCornerPlan(side: 1 | -1, t: number, v: number): { x: number; z: number } {
  const wEdge = bodyHalfWidthAt(Z_SIDE_R) + sideSectionOffset(Z_SIDE_R, v);
  const ang = t * (Math.PI * 0.5);
  const sa = Math.sin(ang);
  const ca = Math.cos(ang);
  const xMag = wEdge * Math.pow(sa, 0.74);
  const verticalBow = Math.sin(v * Math.PI) * 0.028 - v * v * 0.024;
  const zTail = Z_MIN - verticalBow * (1 - t * t * 0.65);
  const z = Z_SIDE_R + (zTail - Z_SIDE_R) * Math.pow(ca, 0.68);
  const topTuck = v > 0.72 ? Math.pow((v - 0.72) / 0.28, 1.5) * 0.020 * (1 - Math.pow(t, 2.2)) : 0;
  return { x: side * xMag, z: z + topTuck };
}

// Lookup outer un-recessed fascia surface position & outward normal at given (isFront, x, y)
function fasciaSurfaceAt(isFront: boolean, x: number, y: number): { x: number; y: number; z: number; yaw: number } {
  const side: 1 | -1 = x >= 0 ? 1 : -1;
  const absX = Math.abs(x);
  const zRef = isFront ? Z_SIDE_F : Z_SIDE_R;
  const wRough = Math.max(0.01, bodyHalfWidthAt(zRef) + sideSectionOffset(zRef, 0.5));
  const exp = 0.74;
  const tApprox = Math.asin(clamp(Math.pow(clamp(absX / wRough, 0, 0.999), 1 / exp), 0, 1)) / (Math.PI * 0.5);
  const topY = isFront
    ? lerp(bodyBeltYAt(Z_MAX) + 0.006, bodyBeltYAt(Z_SIDE_F), Math.pow(tApprox, 1.35))
    : lerp(bodyBeltYAt(Z_MIN) + 0.020, bodyBeltYAt(Z_SIDE_R), Math.pow(tApprox, 1.25));
  const botY = isFront
    ? lerp(0.250, bodyBottomYAt(Z_SIDE_F), Math.pow(tApprox, 1.4))
    : lerp(0.175, bodyBottomYAt(Z_SIDE_R), Math.pow(tApprox, 1.4));
  const v = clamp((y - botY) / Math.max(0.05, topY - botY), 0, 1);
  const wEdge = bodyHalfWidthAt(zRef) + sideSectionOffset(zRef, v);
  const ratio = clamp(absX / Math.max(0.01, wEdge), 0, 0.999);
  const sa = Math.pow(ratio, 1 / exp);
  const t = Math.asin(clamp(sa, 0, 1)) / (Math.PI * 0.5);
  const p = isFront ? frontCornerPlan(side, t, v, false) : rearCornerPlan(side, t, v);

  const eps = 0.02;
  const t2 = clamp(t + eps, 0, 1);
  const t1 = clamp(t - eps, 0, 1);
  const p2 = isFront ? frontCornerPlan(side, t2, v, false) : rearCornerPlan(side, t2, v);
  const p1 = isFront ? frontCornerPlan(side, t1, v, false) : rearCornerPlan(side, t1, v);
  const dx = p2.x - p1.x;
  const dz = p2.z - p1.z;
  const outX = isFront ? side * -dz : side * dz;
  const outZ = isFront ? side * dx : -side * dx;
  const yaw = Math.atan2(outX, outZ);
  return { x: p.x, y, z: p.z, yaw };
}

// === Single-Source-of-Truth Greenhouse & Roof Curves (C1 Continuous, Zero Gaps!) ===
const ROOF_Z_FRONT = 0.27;
const ROOF_Z_REAR = -1.08;
const WS_Z_BOT = 0.76;
const RG_Z_BOT = -1.49;

// Curved front/rear header Z plans shared 1:1 by roof, headliner, gaskets & both windshields
function frontHeaderZAt(nx: number): number {
  return ROOF_Z_FRONT + (1 - nx * nx) * 0.048;
}

function rearHeaderZAt(nx: number): number {
  return ROOF_Z_REAR - (1 - nx * nx) * 0.042;
}

function roofZAt(u: number, nx: number): number {
  return lerp(frontHeaderZAt(nx), rearHeaderZAt(nx), u);
}

function roofHalfWAt(u: number): number {
  // Smooth coupe tumblehome planform: slightly wider mid-cabin, tapering cleanly front & rear
  return 0.626 - u * 0.022 + Math.sin(u * Math.PI) * 0.036;
}

// Smooth aerodynamic sports-coupe roof crown (continuous fastback arc, subtle sculpted ribs, zero slab flatness!)
function roofHeightAt(u: number, absNx: number): number {
  // Asymmetric aerodynamic arch peaking gracefully around u = 0.36 and flowing tangentially into rear glass
  const crownLong =
    1.368 -
    Math.pow(u - 0.36, 2) * 0.255 -
    Math.pow(u, 2.3) * 0.018 -
    Math.pow(1 - u, 2.6) * 0.008;
  // Smooth rounded shoulder drop crosswise so highlights roll seamlessly into pillars
  const archCross = -Math.pow(absNx, 2.15) * 0.056;
  // Subtle sculpted twin roof aero contours flanking shallow central channel
  const bubble = Math.exp(-(((absNx - 0.38) / 0.23) ** 2)) * 0.006 * Math.sin(u * Math.PI * 0.90 + 0.12);
  const centerChannel =
    -Math.exp(-((absNx / 0.17) ** 2)) * 0.004 * smoothstep(0.12, 0.32, u) * (1 - smoothstep(0.72, 0.92, u));
  return crownLong + archCross + bubble + centerChannel;
}

function greenhouseTopY(z: number): number {
  const u = clamp((frontHeaderZAt(1) - z) / (frontHeaderZAt(1) - rearHeaderZAt(1)), 0, 1);
  return roofHeightAt(u, 0.98) - 0.014;
}

function greenhouseTopX(z: number): number {
  const u = clamp((frontHeaderZAt(1) - z) / (frontHeaderZAt(1) - rearHeaderZAt(1)), 0, 1);
  return roofHalfWAt(u);
}

// Shared compound-curved side glass outer contour (matches A/B/C pillars & beltline 1:1!)
function sideGlassFrontZAt(v: number): number {
  return lerp(WS_Z_BOT - 0.025, frontHeaderZAt(0.98) + 0.005, Math.pow(v, 0.97));
}

function sideGlassRearZAt(v: number): number {
  // Authentic G82 Hofmeister kink sweeping cleanly inside sculpted fastback C-pillar sail
  const kink = Math.sin(v * Math.PI) * 0.072;
  return lerp(-1.20, rearHeaderZAt(0.98) - 0.015, Math.pow(v, 0.94)) - kink;
}

function sideGlassPointAt(side: 1 | -1, u: number, v: number, push = 0): { x: number; y: number; z: number } {
  const zFront = sideGlassFrontZAt(v);
  const zRear = sideGlassRearZAt(v);
  const z = lerp(zRear, zFront, u);
  const botY = bodyBeltYAt(z) + 0.014 + smoothstep(-0.90, -1.24, z) * 0.048;
  const topY = Math.max(botY + 0.012, greenhouseTopY(z) - 0.002);
  const y = lerp(botY, topY, v);

  const botX = bodyHalfWidthAt(z) - 0.114;
  const topX = greenhouseTopX(z) - 0.010;
  // Genuine convex automotive tumblehome glass bow outward
  const bow = Math.sin(v * Math.PI) * 0.019;
  const x = side * (lerp(botX, topX, Math.pow(v, 0.91)) + bow + push);
  return { x, y, z };
}

// Smooth parametric loft builder with consistent UV density & tangents
function buildSurface(
  segsU: number,
  segsV: number,
  pointFn: (u: number, v: number) => { x: number; y: number; z: number },
  flip = false,
  uvScaleU = 1,
  uvScaleV = 1,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      const p = pointFn(u, v);
      positions.push(p.x, p.y, p.z);
      uvs.push(v * uvScaleV, (1 - u) * uvScaleU);
    }
  }

  const row = segsV + 1;
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = iu * row + iv;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (flip) {
        indices.push(a, b, c, b, d, c);
      } else {
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return preparePbrGeo(geo, true);
}

// Unified seamless closed-loop body shell: continuous front bumper -> left flank -> rear bumper -> right flank -> front bumper!
function buildContinuousBodyShell(): THREE.BufferGeometry {
  interface Station {
    x: number;
    y: number;
    z: number;
    u: number;
  }
  const nCornerF = 60; // Dense front bumper sampling for crisp symmetric kidney/headlight/intake recesses
  const nCornerR = 24;
  const nSide = 68;
  const totalU = nCornerF * 2 + nCornerR * 2 + nSide * 2;
  const segsV = 30;
  // Cluster samples smoothly near t=0 so center nose bridge & inner kidney edges have fine symmetric resolution
  const mapCornerF = (f: number) => Math.pow(clamp(f, 0, 1), 1.42);

  const frontTopY = (t: number) =>
    lerp(bodyBeltYAt(Z_MAX) + 0.006, bodyBeltYAt(Z_SIDE_F), Math.pow(t, 1.35));
  const frontBotY = (t: number) => lerp(0.250, bodyBottomYAt(Z_SIDE_F), Math.pow(t, 1.4));
  const rearTopY = (t: number) =>
    lerp(bodyBeltYAt(Z_MIN) + 0.020, bodyBeltYAt(Z_SIDE_R), Math.pow(t, 1.25));
  const rearBotY = (t: number) => lerp(0.175, bodyBottomYAt(Z_SIDE_R), Math.pow(t, 1.4));

  const ringSample = (iu: number, v: number): Station => {
    const idx = iu % totalU;
    let cursor = 0;

    // 1. Front-Left corner (center x=0 -> left seam x=+w, z=Z_SIDE_F)
    if (idx < nCornerF) {
      const t = mapCornerF(idx / nCornerF);
      const p = frontCornerPlan(1, t, v, true);
      const y = lerp(frontBotY(t), frontTopY(t), v);
      return { x: p.x, y, z: p.z, u: idx / totalU };
    }
    cursor += nCornerF;

    // 2. Left flank (z = Z_SIDE_F -> Z_SIDE_R)
    if (idx < cursor + nSide) {
      const f = (idx - cursor) / nSide;
      const z = lerp(Z_SIDE_F, Z_SIDE_R, f);
      const botY = bodyBottomYAt(z);
      const topY = bodyBeltYAt(z);
      const y = lerp(botY, topY, v);
      const x = bodyHalfWidthAt(z) + sideSectionOffset(z, v);
      return { x, y, z, u: idx / totalU };
    }
    cursor += nSide;

    // 3. Rear-Left corner (left seam -> rear center x=0)
    if (idx < cursor + nCornerR) {
      const t = 1 - (idx - cursor) / nCornerR;
      const p = rearCornerPlan(1, t, v);
      const y = lerp(rearBotY(t), rearTopY(t), v);
      return { x: p.x, y, z: p.z, u: idx / totalU };
    }
    cursor += nCornerR;

    // 4. Rear-Right corner (rear center x=0 -> right seam x=-w)
    if (idx < cursor + nCornerR) {
      const t = (idx - cursor) / nCornerR;
      const p = rearCornerPlan(-1, t, v);
      const y = lerp(rearBotY(t), rearTopY(t), v);
      return { x: p.x, y, z: p.z, u: idx / totalU };
    }
    cursor += nCornerR;

    // 5. Right flank (z = Z_SIDE_R -> Z_SIDE_F)
    if (idx < cursor + nSide) {
      const f = (idx - cursor) / nSide;
      const z = lerp(Z_SIDE_R, Z_SIDE_F, f);
      const botY = bodyBottomYAt(z);
      const topY = bodyBeltYAt(z);
      const y = lerp(botY, topY, v);
      const x = -(bodyHalfWidthAt(z) + sideSectionOffset(z, v));
      return { x, y, z, u: idx / totalU };
    }
    cursor += nSide;

    // 6. Front-Right corner (right seam -> front center x=0)
    const t = mapCornerF(1 - (idx - cursor) / nCornerF);
    const p = frontCornerPlan(-1, t, v, true);
    const y = lerp(frontBotY(t), frontTopY(t), v);
    return { x: p.x, y, z: p.z, u: idx / totalU };
  };

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= totalU; iu++) {
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      const s = ringSample(iu, v);
      positions.push(s.x, s.y, s.z);
      uvs.push(s.u * 4.2, v * 0.9);
    }
  }

  const row = segsV + 1;
  const mirrorSplitStart = totalU - nCornerF;
  const rearMirrorStart = nCornerF + nSide + nCornerR;
  const rearMirrorEnd = rearMirrorStart + nCornerR;
  for (let iu = 0; iu < totalU; iu++) {
    const mirrorDiag = iu >= mirrorSplitStart || (iu >= rearMirrorStart && iu < rearMirrorEnd);
    for (let iv = 0; iv < segsV; iv++) {
      const a = iu * row + iv;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      // Outward winding: (dP/du) × (dP/dv) points outward! Mirror diagonal on right corners for exact L/R symmetry.
      if (mirrorDiag) {
        indices.push(a, c, d, a, d, b);
      } else {
        indices.push(a, c, b, b, c, d);
      }
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  // Weld seam vertex normals across iu = 0 and iu = totalU so front nose center has ZERO shading line!
  const norm = geo.getAttribute('normal') as THREE.BufferAttribute;
  for (let iv = 0; iv <= segsV; iv++) {
    const i0 = iv;
    const i1 = totalU * row + iv;
    const nx = norm.getX(i0) + norm.getX(i1);
    const ny = norm.getY(i0) + norm.getY(i1);
    const nz = norm.getZ(i0) + norm.getZ(i1);
    const len = Math.hypot(nx, ny, nz) || 1;
    norm.setXYZ(i0, nx / len, ny / len, nz / len);
    norm.setXYZ(i1, nx / len, ny / len, nz / len);
  }
  norm.needsUpdate = true;
  return preparePbrGeo(geo, true);
}

// Rolled inward structural wheel-arch flange (gives fenders genuine 5.6cm sheet-metal thickness!)
function buildArchReturnLip(wz: number, side: 1 | -1): THREE.BufferGeometry {
  const segsU = 34;
  const segsV = 3;
  const lipDepth = 0.056;
  return buildSurface(
    segsU,
    segsV,
    (u, v) => {
      const ang = lerp(Math.PI, 0, u);
      const z = wz + Math.cos(ang) * ARCH_RADIUS;
      const outerY = WHEEL_RADIUS + Math.sin(ang) * ARCH_RADIUS * 0.992;
      const outerX = sideSurfaceX(z, outerY);
      // Slight rounded roll inward and slightly down into the dark arch liner
      const x = side * (outerX - v * lipDepth);
      const y = outerY - Math.sin(v * Math.PI * 0.5) * 0.008;
      return { x, y, z };
    },
    side === -1,
    0.8,
    0.15,
  );
}

// True volumetric solid pillar / frame loft (closed 4-sided rounded-chamfer cross-section with end caps!)
function buildSolidLoftPillar(
  spine: THREE.CatmullRomCurve3,
  halfWidthStart: number,
  halfWidthEnd: number,
  halfDepthStart: number,
  halfDepthEnd: number,
  outNormal: THREE.Vector3,
  segs = 18,
): THREE.BufferGeometry {
  // 8-point chamfered rectangular cross-section ring (outer crown, smooth corners, solid inner wall)
  const profile: [number, number][] = [
    [-1.0, 0.35],
    [-0.82, 0.92],
    [0.0, 1.08],
    [0.82, 0.92],
    [1.0, 0.35],
    [0.92, -0.78],
    [0.0, -1.0],
    [-0.92, -0.78],
  ];
  const nP = profile.length;
  const p0 = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const across = new THREE.Vector3();
  const nrm = new THREE.Vector3();
  const refOut = outNormal.clone().normalize();

  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let i = 0; i <= segs; i++) {
    const u = i / segs;
    spine.getPointAt(u, p0);
    spine.getTangentAt(u, tang).normalize();
    across.crossVectors(tang, refOut).normalize();
    nrm.crossVectors(across, tang).normalize();
    // Ensure nrm agrees with desired outward normal
    if (nrm.dot(refOut) < 0) nrm.negate();

    const hw = lerp(halfWidthStart, halfWidthEnd, u);
    const hd = lerp(halfDepthStart, halfDepthEnd, u);
    for (let j = 0; j <= nP; j++) {
      const [px, py] = profile[j % nP];
      positions.push(
        p0.x + across.x * (px * hw) + nrm.x * (py * hd),
        p0.y + across.y * (px * hw) + nrm.y * (py * hd),
        p0.z + across.z * (px * hw) + nrm.z * (py * hd),
      );
      uvs.push(j / nP, u);
    }
  }

  const row = nP + 1;
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < nP; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, c, b, b, c, d);
    }
  }

  // Cap both ends cleanly so pillars are 100% manifold solid volumes
  const startCenterIdx = positions.length / 3;
  spine.getPointAt(0, p0);
  positions.push(p0.x, p0.y, p0.z);
  uvs.push(0.5, 0);
  for (let j = 0; j < nP; j++) {
    indices.push(startCenterIdx, j, j + 1);
  }
  const endCenterIdx = positions.length / 3;
  spine.getPointAt(1, p0);
  positions.push(p0.x, p0.y, p0.z);
  uvs.push(0.5, 1);
  const lastBase = segs * row;
  for (let j = 0; j < nP; j++) {
    indices.push(endCenterIdx, lastBase + j + 1, lastBase + j);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return preparePbrGeo(geo, true);
}

// Solid closed panel (top skin + bottom return + 4 perimeter edge walls) for roof, spoiler, splitter!
function buildThickLoftPanel(
  segsU: number,
  segsV: number,
  topPointFn: (u: number, v: number) => { x: number; y: number; z: number },
  thickness: number,
  uvScaleU = 1,
  uvScaleV = 1,
  bottomOffsetFn?: (u: number, v: number) => number,
): THREE.BufferGeometry {
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const row = segsV + 1;
  const gridCount = (segsU + 1) * row;

  // Top vertices (0 .. gridCount - 1)
  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      const p = topPointFn(u, v);
      positions.push(p.x, p.y, p.z);
      uvs.push(v * uvScaleV, (1 - u) * uvScaleU);
    }
  }
  // Bottom vertices (gridCount .. 2*gridCount - 1)
  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU;
    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      const p = topPointFn(u, v);
      const t = bottomOffsetFn ? bottomOffsetFn(u, v) : thickness;
      positions.push(p.x, p.y - t, p.z);
      uvs.push(v * uvScaleV, (1 - u) * uvScaleU);
    }
  }

  // Top faces (upward normal) & Bottom faces (downward normal)
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = iu * row + iv;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);

      const ab = a + gridCount;
      const bb = b + gridCount;
      const cb = c + gridCount;
      const db = d + gridCount;
      indices.push(ab, cb, bb, bb, cb, db);
    }
  }

  // Stitch all 4 perimeter thickness walls
  const addQuad = (t0: number, t1: number) => {
    const b0 = t0 + gridCount;
    const b1 = t1 + gridCount;
    indices.push(t0, b0, t1, t1, b0, b1);
  };
  // iu = 0 edge
  for (let iv = 0; iv < segsV; iv++) addQuad(iv + 1, iv);
  // iu = segsU edge
  for (let iv = 0; iv < segsV; iv++) addQuad(segsU * row + iv, segsU * row + iv + 1);
  // iv = 0 edge
  for (let iu = 0; iu < segsU; iu++) addQuad(iu * row, (iu + 1) * row);
  // iv = segsV edge
  for (let iu = 0; iu < segsU; iu++) addQuad((iu + 1) * row + segsV, iu * row + segsV);

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return preparePbrGeo(geo, true);
}

// Smooth double-curved compound aerodynamic BMW G82 M Carbon mirror housing shell (zero negative scale!)
function buildMirrorHousingGeo(side: 1 | -1): THREE.BufferGeometry {
  const segsU = 18; // spanwise from inner neck (0) to outer tip (1)
  const segsV = 22; // around cross-section from top -> forward nose -> bottom -> rear bezel rim
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];

  for (let iu = 0; iu <= segsU; iu++) {
    const u = iu / segsU; // 0 = inner (car side), 1 = outer tip
    const span = lerp(0.0, 0.195, u) * side;
    // Slight backward sweep toward outer tip
    const sweepZ = -Math.pow(u, 1.35) * 0.044;
    // Characteristic M4 upward outer taper + slight inner upper horn winglet
    const hornLift = Math.exp(-(((u - 0.16) / 0.16) ** 2)) * 0.022;
    const hHalf = lerp(0.056, 0.042, Math.pow(u, 1.45)) * (1 - smoothstep(0.88, 1.0, u) * 0.28);
    const midY = lerp(-0.004, 0.012, u) + hornLift * 0.45;
    const depthFwd = lerp(0.095, 0.052, Math.pow(u, 1.55));
    const rearRimZ = -0.042;

    for (let iv = 0; iv <= segsV; iv++) {
      const v = iv / segsV;
      // Parameterize cross-section around front wind-splitting teardrop closing cleanly at rear bezel
      const ang = v * Math.PI * 2;
      const sa = Math.sin(ang); // +1 top, -1 bottom
      const ca = Math.cos(ang); // +1 front aero nose, -1 rear mirror lip

      let py = midY + sa * (hHalf + (sa > 0 ? hornLift * 0.7 : 0));
      let pz: number;
      if (ca >= 0) {
        // Aerodynamic curved front shell dome
        pz = sweepZ + rearRimZ + 0.036 + Math.pow(ca, 0.72) * depthFwd;
      } else {
        // Clean flat rear rim closing neatly behind the recessed mirror bezel
        pz = sweepZ + rearRimZ;
        // Tuck inner rim slightly to avoid sharp edge
        py = midY + sa * hHalf * 0.94;
      }
      // Smooth rounded outer tip cap closing shell smoothly
      const tipRound = smoothstep(0.82, 1.0, u);
      const px = span + side * tipRound * 0.008;
      if (tipRound > 0) {
        py = lerp(py, midY + 0.004, tipRound * 0.55);
        pz = lerp(pz, sweepZ + rearRimZ + 0.018, tipRound * 0.65);
      }

      positions.push(px, py, pz);
      uvs.push(u, v);
    }
  }

  const row = segsV + 1;
  for (let iu = 0; iu < segsU; iu++) {
    for (let iv = 0; iv < segsV; iv++) {
      const a = iu * row + iv;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      if (side === 1) {
        indices.push(a, c, b, b, c, d);
      } else {
        indices.push(a, b, c, b, d, c);
      }
    }
  }

  // Cap inner (iu=0) and outer (iu=segsU) faces cleanly
  const capInner = positions.length / 3;
  positions.push(0, 0, -0.010);
  uvs.push(0, 0.5);
  for (let iv = 0; iv < segsV; iv++) {
    if (side === 1) indices.push(capInner, iv, iv + 1);
    else indices.push(capInner, iv + 1, iv);
  }
  const capOuter = positions.length / 3;
  positions.push(side * 0.203, 0.016, -0.068);
  uvs.push(1, 0.5);
  const lastBase = segsU * row;
  for (let iv = 0; iv < segsV; iv++) {
    if (side === 1) indices.push(capOuter, lastBase + iv + 1, lastBase + iv);
    else indices.push(capOuter, lastBase + iv, lastBase + iv + 1);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return preparePbrGeo(geo, true);
}

// Authentic forged BMW M 826M concave 10-fork Y-spoke mesh wheel
// + UV-corrected Michelin Pilot Sport 4S tread + embossed outer/inner sidewalls
// + Cross-drilled M Carbon-Ceramic rotor + gold 6-piston caliper
function buildWheel(
  radius: number,
  width: number,
  side: 1 | -1,
  textures: ProceduralTextureSet,
  spokeMat: THREE.MeshPhysicalMaterial,
  sheenMat: THREE.MeshPhysicalMaterial,
  lugMat: THREE.MeshStandardMaterial,
  tireTreadMat: THREE.MeshStandardMaterial,
  tireSidewallMat: THREE.MeshStandardMaterial,
  caliperMat: THREE.MeshPhysicalMaterial,
): WheelAssembly {
  const steerPivot = new THREE.Group();
  const spinGroup = new THREE.Group();
  const worldAnchor = new THREE.Object3D();
  worldAnchor.position.set(0, -radius + 0.02, 0);
  steerPivot.add(worldAnchor);
  steerPivot.add(spinGroup);

  const rimR = radius * 0.72; // 19"/20" staggered forged M Competition proportions
  const hw = width * 0.5;

  // 1. Tire Tread Crown Band
  const treadSegsRadial = 64;
  const treadSegsW = 8;
  const treadPositions: number[] = [];
  const treadUvs: number[] = [];
  const treadIndices: number[] = [];
  for (let i = 0; i <= treadSegsRadial; i++) {
    const u = i / treadSegsRadial;
    const ang = u * Math.PI * 2;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    for (let j = 0; j <= treadSegsW; j++) {
      const v = j / treadSegsW;
      const x = lerp(-hw, hw, v);
      const sNorm = Math.abs(v - 0.5) * 2;
      const shoulderDrop = Math.pow(sNorm, 3.6) * 0.022;
      const r = radius - shoulderDrop;
      treadPositions.push(x, ca * r, sa * r);
      treadUvs.push(u, v);
    }
  }
  const row = treadSegsW + 1;
  for (let i = 0; i < treadSegsRadial; i++) {
    for (let j = 0; j < treadSegsW; j++) {
      const a = i * row + j;
      const b = a + 1;
      const c = a + row;
      const d = c + 1;
      treadIndices.push(a, c, b, b, c, d);
    }
  }
  const treadGeo = new THREE.BufferGeometry();
  treadGeo.setAttribute('position', new THREE.Float32BufferAttribute(treadPositions, 3));
  treadGeo.setAttribute('uv', new THREE.Float32BufferAttribute(treadUvs, 2));
  treadGeo.setIndex(treadIndices);
  treadGeo.computeVertexNormals();
  // Stitch radial seam normals (i = 0 vs i = treadSegsRadial) for seamless tyre lighting
  const tNorm = treadGeo.getAttribute('normal');
  const seamBase = treadSegsRadial * row;
  for (let j = 0; j < row; j++) {
    const nx = (tNorm.getX(j) + tNorm.getX(seamBase + j)) * 0.5;
    const ny = (tNorm.getY(j) + tNorm.getY(seamBase + j)) * 0.5;
    const nz = (tNorm.getZ(j) + tNorm.getZ(seamBase + j)) * 0.5;
    const nLen = Math.hypot(nx, ny, nz) || 1;
    tNorm.setXYZ(j, nx / nLen, ny / nLen, nz / nLen);
    tNorm.setXYZ(seamBase + j, nx / nLen, ny / nLen, nz / nLen);
  }
  tNorm.needsUpdate = true;
  preparePbrGeo(treadGeo, false);
  const treadMesh = new THREE.Mesh(treadGeo, tireTreadMat);
  treadMesh.castShadow = true;
  treadMesh.receiveShadow = true;
  spinGroup.add(treadMesh);

  // 2. Sculpted Outer & Inner Tire Sidewall Rings (exact flush shoulder tuck into tread edge)
  const buildSidewallRing = (xSign: 1 | -1) => {
    const innerR = rimR - 0.010;
    const outerR = radius - 0.022;
    const ringGeo = new THREE.RingGeometry(innerR, outerR, 64, 4);
    const pos = ringGeo.getAttribute('position');
    const uv = ringGeo.getAttribute('uv');
    for (let k = 0; k < pos.count; k++) {
      const px = pos.getX(k);
      const py = pos.getY(k);
      const r = Math.hypot(px, py);
      const t = clamp((r - innerR) / (outerR - innerR), 0, 1);
      // Realistic radial ply bulge + subtle rim protector lip
      const rimProtector = Math.exp(-((t / 0.14) ** 2)) * 0.003;
      const bulge = Math.sin(t * Math.PI) * 0.0075 + rimProtector;
      pos.setZ(k, bulge);
      const maxD = radius;
      uv.setXY(k, 0.5 + px / (maxD * 2), 0.5 + py / (maxD * 2));
    }
    ringGeo.rotateY(xSign > 0 ? Math.PI / 2 : -Math.PI / 2);
    ringGeo.computeVertexNormals();
    preparePbrGeo(ringGeo, false);
    const mesh = new THREE.Mesh(ringGeo, tireSidewallMat);
    mesh.position.x = xSign * (hw - 0.002);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  };
  spinGroup.add(buildSidewallRing(1));
  spinGroup.add(buildSidewallRing(-1));

  // 3. Forged Stepped Outer Rim Lip, Bead Flange & Deep Inner Barrel (zero coplanar torus overlap)
  const lipGeo = new THREE.TorusGeometry(rimR, 0.0105, 16, 56);
  lipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(lipGeo, spokeMat);
  outerLip.position.x = side * (hw - 0.013);
  spinGroup.add(outerLip);

  const diamondLipGeo = new THREE.TorusGeometry(rimR - 0.003, 0.0032, 12, 56);
  diamondLipGeo.rotateY(Math.PI / 2);
  const diamondLip = new THREE.Mesh(diamondLipGeo, sheenMat);
  diamondLip.position.x = side * (hw - 0.002);
  spinGroup.add(diamondLip);

  const innerLip = new THREE.Mesh(lipGeo, spokeMat);
  innerLip.position.x = -side * (hw - 0.014);
  spinGroup.add(innerLip);

  const innerBarrelGeo = new THREE.CylinderGeometry(rimR - 0.008, rimR - 0.008, width * 0.90, 48, 1, true);
  innerBarrelGeo.rotateZ(Math.PI / 2);
  const innerBarrel = new THREE.Mesh(
    innerBarrelGeo,
    new THREE.MeshStandardMaterial({
      color: 0x090b0f,
      roughness: 0.24,
      metalness: 0.92,
      side: THREE.DoubleSide,
    }),
  );
  spinGroup.add(innerBarrel);

  // 4. CNC-Sculpted Forged 826M Concave Woven Y-Spoke Mesh (clean uniform spoke shading)
  const makeSpokeBar = (
    r0: number,
    a0: number,
    r1: number,
    a1: number,
    x0: number,
    x1: number,
    thickRoot: number,
    thickTip: number,
  ) => {
    const pStart = new THREE.Vector3(x0, Math.cos(a0) * r0, Math.sin(a0) * r0);
    const pEnd = new THREE.Vector3(x1, Math.cos(a1) * r1, Math.sin(a1) * r1);
    const dir = new THREE.Vector3().subVectors(pEnd, pStart);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
    const spokeGeo = new THREE.CylinderGeometry(thickTip * 0.62, thickRoot * 0.68, len, 8, 1);
    spokeGeo.scale(1.18, 1, 0.86);
    const mesh = new THREE.Mesh(spokeGeo, spokeMat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.castShadow = true;
    spinGroup.add(mesh);
  };

  for (let i = 0; i < 5; i++) {
    const baseAngle = (i / 5) * Math.PI * 2;
    const xHub = side * (hw - 0.068);
    const xMid = side * (hw - 0.042);
    const xRim = side * (hw - 0.017);
    for (const sideFork of [-1, 1]) {
      const aRoot = baseAngle + sideFork * 0.14;
      const aSplit = baseAngle + sideFork * 0.25;
      makeSpokeBar(0.056, aRoot, rimR * 0.58, aSplit, xHub, xMid, 0.016, 0.013);
      makeSpokeBar(rimR * 0.56, aSplit, rimR - 0.008, aSplit + 0.165, xMid, xRim, 0.0125, 0.010);
      makeSpokeBar(rimR * 0.56, aSplit, rimR - 0.008, aSplit - 0.165, xMid, xRim, 0.0125, 0.010);
    }

    const lugAngle = baseAngle + Math.PI / 5;
    const lx = Math.cos(lugAngle) * 0.048;
    const lz = Math.sin(lugAngle) * 0.048;
    const lugPocket = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.011, 0.014, 12), new THREE.MeshStandardMaterial({ color: 0x050608, roughness: 0.7 }));
    lugPocket.rotation.z = Math.PI / 2;
    lugPocket.position.set(side * (hw - 0.048), lx, lz);
    spinGroup.add(lugPocket);

    const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.0078, 0.0078, 0.022, 6), lugMat);
    lug.rotation.z = Math.PI / 2;
    lug.position.set(side * (hw - 0.052), lx, lz);
    spinGroup.add(lug);
  }

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.066, 0.076, 0.058, 32), spokeMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.x = side * (hw - 0.066);
  spinGroup.add(hub);

  const capRing = new THREE.Mesh(new THREE.TorusGeometry(0.033, 0.0025, 8, 28), sheenMat);
  capRing.rotation.y = Math.PI / 2;
  capRing.position.x = side * (hw - 0.038);
  spinGroup.add(capRing);

  const capGeo = new THREE.CircleGeometry(0.032, 28);
  capGeo.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
  const cap = new THREE.Mesh(
    capGeo,
    new THREE.MeshStandardMaterial({ map: textures.bmwRoundel, roughness: 0.16, metalness: 0.40 }),
  );
  cap.position.x = side * (hw - 0.037);
  spinGroup.add(cap);

  const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.016, 8), lugMat);
  valve.position.set(side * (hw - 0.022), rimR - 0.02, 0);
  spinGroup.add(valve);

  // 5. Cross-Drilled M Carbon-Ceramic Brake Rotor
  const brakeDiscMat = new THREE.MeshStandardMaterial({
    color: 0x8b9199,
    map: textures.brakeDiscMap,
    normalMap: textures.brakeDiscNormal,
    normalScale: new THREE.Vector2(0.75, 0.75),
    roughnessMap: textures.brakeDiscRoughness,
    bumpMap: textures.brakeDiscBump,
    bumpScale: 0.005,
    roughness: 0.48,
    metalness: 0.74,
    envMapIntensity: 0.32,
    emissive: new THREE.Color(0xff4400),
    emissiveIntensity: 0,
  });
  const discGeo = new THREE.CylinderGeometry(rimR * 0.84, rimR * 0.84, 0.028, 40);
  discGeo.rotateZ(Math.PI / 2);
  const disc = new THREE.Mesh(discGeo, brakeDiscMat);
  disc.position.x = side * (hw - 0.118);
  spinGroup.add(disc);

  const hatGeo = new THREE.CylinderGeometry(0.095, 0.102, 0.068, 24);
  hatGeo.rotateZ(Math.PI / 2);
  const hat = new THREE.Mesh(
    hatGeo,
    new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.42, metalness: 0.85 }),
  );
  hat.position.x = side * (hw - 0.138);
  spinGroup.add(hat);

  // 6. Sculpted Gold/Bronze 6-Piston Caliper
  const calShape = new THREE.Shape();
  calShape.moveTo(-0.044, -0.074);
  calShape.quadraticCurveTo(0.052, -0.068, 0.060, 0);
  calShape.quadraticCurveTo(0.052, 0.068, -0.044, 0.074);
  calShape.quadraticCurveTo(-0.056, 0, -0.044, -0.074);
  const calGeo = new THREE.ExtrudeGeometry(calShape, {
    depth: 0.062,
    bevelEnabled: true,
    bevelSize: 0.008,
    bevelThickness: 0.008,
    bevelSegments: 2,
  });
  calGeo.rotateY(Math.PI / 2);
  calGeo.translate(-0.031, 0, 0);
  const caliper = new THREE.Mesh(calGeo, caliperMat);
  caliper.position.set(side * (hw - 0.118), 0.038, -rimR * 0.68);
  caliper.rotation.x = 0.28;
  steerPivot.add(caliper);

  // 7. Visible Steering Knuckle & Control Arm
  const suspMat = new THREE.MeshStandardMaterial({ color: 0x1c2028, roughness: 0.52, metalness: 0.72 });
  const arm = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.028, 0.048), suspMat);
  arm.position.set(-side * 0.18, -0.095, 0);
  steerPivot.add(arm);

  const strut = new THREE.Mesh(new THREE.CylinderGeometry(0.024, 0.024, 0.34, 12), suspMat);
  strut.position.set(-side * 0.135, 0.155, 0);
  strut.rotation.z = side * 0.18;
  steerPivot.add(strut);

  return { steerPivot, spinGroup, brakeDiscMat, worldAnchor };
}

export function createBMWM4Model(textures: ProceduralTextureSet): CarModelHandle {
  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);

  // === Hero Solid Automotive Metallic Paint: Isle of Man Green Metallic ===
  // Calibrated for rich emerald depth, subtle metallic flake sparkle & smooth factory clearcoat highlights
  const bodyGreenMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: textures.paintAlbedoMap,
    normalMap: textures.paintNormalMap,
    normalScale: new THREE.Vector2(0.035, 0.035),
    clearcoatNormalMap: textures.paintClearcoatNormalMap,
    clearcoatNormalScale: new THREE.Vector2(0.008, 0.008),
    roughnessMap: textures.paintRoughnessMap,
    metalnessMap: textures.paintMetalnessMap,
    aoMap: textures.paintAoMap,
    aoMapIntensity: 0.45,
    metalness: 0.72,
    roughness: 1.0, // multiplied by paintRoughnessMap (~0.20..0.30)
    ior: 1.5,
    reflectivity: 0.85,
    clearcoat: 1.0,
    clearcoatRoughness: 0.055,
    iridescence: 0.0,
    envMapIntensity: 0.78,
  });

  // === High-Res 2×2 Twill Carbon Fiber PBR ===
  const carbonMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: textures.carbonMap,
    normalMap: textures.carbonNormalMap,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: textures.carbonRoughnessMap,
    aoMap: textures.carbonAoMap,
    aoMapIntensity: 0.76,
    bumpMap: textures.carbonBumpMap,
    bumpScale: 0.0022,
    metalness: 0.24,
    roughness: 0.76,
    clearcoat: 0.78,
    clearcoatRoughness: 0.12,
    envMapIntensity: 0.58,
  });

  const matteBlackMat = new THREE.MeshStandardMaterial({
    color: 0x0a0d11,
    roughness: 0.86,
    metalness: 0.08,
  });

  const headlinerMat = new THREE.MeshStandardMaterial({
    color: 0x090b0e,
    roughness: 0.95,
    metalness: 0.04,
  });

  const fritMat = new THREE.MeshStandardMaterial({
    color: 0x040608,
    roughness: 0.42,
    metalness: 0.10,
  });

  const honeycombMat = new THREE.MeshStandardMaterial({
    map: textures.honeycombMap,
    normalMap: textures.honeycombNormal,
    normalScale: new THREE.Vector2(1.5, 1.5),
    roughnessMap: textures.honeycombRoughness,
    color: 0xffffff,
    roughness: 0.86,
    metalness: 0.24,
  });

  const glossBlackMat = new THREE.MeshPhysicalMaterial({
    color: 0x06080c,
    roughness: 0.18,
    metalness: 0.34,
    clearcoat: 0.74,
    clearcoatRoughness: 0.10,
    envMapIntensity: 0.58,
  });

  const seamMat = new THREE.MeshStandardMaterial({
    color: 0x030705,
    roughness: 0.92,
    metalness: 0.05,
  });

  // === Premium Smoke-Tinted Automotive Glass (Dielectric IOR 1.52, Natural Sky Reflection + Interior Readability) ===
  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x0a1118,
    metalness: 0.0,
    roughness: 0.045,
    ior: 1.52,
    reflectivity: 0.92,
    clearcoat: 0.92,
    clearcoatRoughness: 0.04,
    transparent: true,
    opacity: 0.68,
    envMapIntensity: 0.72,
    depthWrite: true,
  });

  const windshieldMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x0d161f,
    metalness: 0.0,
    roughness: 0.04,
    ior: 1.52,
    reflectivity: 0.90,
    clearcoat: 0.94,
    clearcoatRoughness: 0.035,
    transparent: true,
    opacity: 0.54,
    envMapIntensity: 0.70,
    depthWrite: true,
  });

  // Realistic dark silvered automotive wing-mirror glass
  const mirrorGlassMat = new THREE.MeshPhysicalMaterial({
    color: 0x18232f,
    metalness: 0.92,
    roughness: 0.08,
    clearcoat: 0.75,
    clearcoatRoughness: 0.06,
    envMapIntensity: 0.78,
  });

  const exhaustChromeMat = new THREE.MeshPhysicalMaterial({
    color: 0x9aa4b2,
    metalness: 0.84,
    roughness: 0.32,
    envMapIntensity: 0.45,
  });

  // Satin Dark-Titanium M-Sport exhaust tip finish (zero noisy brushed anisotropy streaks)
  const exhaustTipMat = new THREE.MeshStandardMaterial({
    color: 0x565d68,
    metalness: 0.78,
    roughness: 0.44,
    envMapIntensity: 0.34,
  });

  const wheelSpokeMat = new THREE.MeshPhysicalMaterial({
    color: 0x181c24,
    roughness: 0.38,
    metalness: 0.80,
    clearcoat: 0.16,
    clearcoatRoughness: 0.28,
    envMapIntensity: 0.36,
  });
  const wheelSheenMat = new THREE.MeshPhysicalMaterial({
    color: 0x6f7782,
    roughness: 0.36,
    metalness: 0.82,
    envMapIntensity: 0.38,
  });
  const lugMat = new THREE.MeshStandardMaterial({ color: 0x9ca4b0, roughness: 0.34, metalness: 0.85, envMapIntensity: 0.40 });
  const tireTreadMat = new THREE.MeshStandardMaterial({
    color: 0x5c6068,
    map: textures.tireTreadMap,
    normalMap: textures.tireTreadNormal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: textures.tireTreadRoughness,
    roughness: 0.92,
    metalness: 0.0,
    envMapIntensity: 0.05,
  });
  const tireSidewallMat = new THREE.MeshStandardMaterial({
    color: 0x5c6068,
    map: textures.tireSidewallMap,
    normalMap: textures.tireSidewallNormal,
    normalScale: new THREE.Vector2(0.45, 0.45),
    roughness: 0.90,
    metalness: 0.0,
    envMapIntensity: 0.05,
  });
  const caliperMat = new THREE.MeshPhysicalMaterial({
    color: 0xe2a824,
    roughness: 0.24,
    metalness: 0.72,
    clearcoat: 0.62,
    clearcoatRoughness: 0.14,
    envMapIntensity: 0.62,
  });

  const paintMaterials = [bodyGreenMat];

  // === 1. Sealed Underbody Structural Chassis, Full Wheel-Arch Liners & Rolled Fender Lips ===
  // Raised structural underbody tucked cleanly above front splitter & inside arch back-walls
  const floorPan = new THREE.Mesh(new THREE.BoxGeometry(1.02, 0.040, 3.40), matteBlackMat);
  floorPan.position.set(0, 0.246, -0.08);
  floorPan.castShadow = true;
  floorPan.receiveShadow = true;
  chassis.add(floorPan);

  // Solid dark inner structural tub filling engine bay, cabin sills & rear trunk cavity with full front-steer clearance
  const innerTub = new THREE.Mesh(new THREE.BoxGeometry(0.90, 0.38, 3.40), headlinerMat);
  innerTub.position.set(0, 0.44, -0.02);
  chassis.add(innerTub);

  // Under-hood & front bumper internal radiator dark backing core + sealed lower front undertray
  const frontBulkhead = new THREE.Mesh(new THREE.BoxGeometry(0.88, 0.30, 0.92), headlinerMat);
  frontBulkhead.position.set(0, 0.44, 1.50);
  chassis.add(frontBulkhead);

  const radiatorCore = new THREE.Mesh(new THREE.BoxGeometry(0.98, 0.34, 0.24), matteBlackMat);
  radiatorCore.position.set(0, 0.46, 2.12);
  chassis.add(radiatorCore);

  const frontUndertray = new THREE.Mesh(new THREE.BoxGeometry(0.96, 0.022, 0.48), matteBlackMat);
  frontUndertray.position.set(0, 0.244, 2.09);
  chassis.add(frontUndertray);

  const rearBulkhead = new THREE.Mesh(new THREE.BoxGeometry(1.06, 0.40, 0.72), headlinerMat);
  rearBulkhead.position.set(0, 0.48, -1.48);
  chassis.add(rearBulkhead);

  // Solid dark rear parcel shelf & upper cabin privacy backing sealing rear glass cavity
  const parcelShelf = new THREE.Mesh(new THREE.BoxGeometry(1.24, 0.08, 0.56), headlinerMat);
  parcelShelf.position.set(0, 0.88, -1.06);
  chassis.add(parcelShelf);

  const rearSeatBack = new THREE.Mesh(new THREE.BoxGeometry(1.20, 0.46, 0.12), headlinerMat);
  rearSeatBack.position.set(0, 0.70, -0.78);
  rearSeatBack.rotation.x = -0.26;
  chassis.add(rearSeatBack);

  // Solid dark inner door cards tucked safely inside lower cabin flanks (zero waist protrusion)
  for (const side of [-1, 1] as const) {
    const doorCard = new THREE.Mesh(new THREE.BoxGeometry(0.08, 0.42, 1.72), headlinerMat);
    doorCard.position.set(side * 0.67, 0.57, -0.06);
    chassis.add(doorCard);
  }

  // Full-depth wheel-arch liners sealing from inner tub out behind rolled fender return lips
  for (const [wz, innerX, outerX] of [
    [AXLE_F_Z, 0.46, 0.916],
    [AXLE_R_Z, 0.52, 0.950],
  ] as const) {
    const linerLen = outerX - innerX;
    const midX = (innerX + outerX) * 0.5;
    const linerGeo = new THREE.CylinderGeometry(
      ARCH_RADIUS - 0.004,
      ARCH_RADIUS - 0.004,
      linerLen,
      36,
      1,
      true,
      0,
      Math.PI,
    );
    linerGeo.rotateZ(Math.PI / 2);
    const linerMat = new THREE.MeshStandardMaterial({
      color: 0x06070a,
      roughness: 0.96,
      side: THREE.BackSide,
    });
    const backWallGeo = new THREE.CircleGeometry(ARCH_RADIUS - 0.003, 28, 0, Math.PI);
    const backWallMat = new THREE.MeshStandardMaterial({ color: 0x050608, roughness: 0.98 });
    const lowerBackGeo = new THREE.PlaneGeometry((ARCH_RADIUS - 0.003) * 2, WHEEL_RADIUS - 0.215);

    for (const side of [-1, 1] as const) {
      const liner = new THREE.Mesh(linerGeo, linerMat);
      liner.position.set(side * midX, WHEEL_RADIUS, wz);
      chassis.add(liner);

      const backWall = new THREE.Mesh(backWallGeo, backWallMat);
      backWall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      backWall.position.set(side * innerX, WHEEL_RADIUS, wz);
      chassis.add(backWall);

      const lowerBack = new THREE.Mesh(lowerBackGeo, backWallMat);
      lowerBack.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      lowerBack.position.set(side * innerX, (WHEEL_RADIUS + 0.215) * 0.5, wz);
      chassis.add(lowerBack);

      // Rolled solid painted inward wheel-arch return lip (kills razor-thin sheet metal look!)
      const lipMesh = new THREE.Mesh(buildArchReturnLip(wz, side), bodyGreenMat);
      lipMesh.receiveShadow = true;
      chassis.add(lipMesh);
    }
  }

  // Symmetric gloss-black side rocker extensions with rear vertical aero winglet kick-up
  for (const side of [-1, 1] as const) {
    const skShape = new THREE.Shape();
    skShape.moveTo(-1.02, 0);
    skShape.lineTo(1.02, 0);
    skShape.lineTo(1.02, 0.048);
    skShape.quadraticCurveTo(0.45, 0.034, -0.78, 0.046);
    skShape.lineTo(-1.02, 0.090);
    skShape.closePath();

    const skGeo = new THREE.ExtrudeGeometry(skShape, {
      depth: 0.115,
      bevelEnabled: true,
      bevelSize: 0.006,
      bevelThickness: 0.006,
      bevelSegments: 2,
    });
    skGeo.rotateY(-Math.PI / 2);
    const outerTargetX = side * (sideSurfaceX(0.0, 0.145) + 0.014);
    const skirt = new THREE.Mesh(skGeo, glossBlackMat);
    skirt.position.set(side > 0 ? outerTargetX : outerTargetX + 0.115, 0.136, 0);
    skirt.castShadow = true;
    skirt.receiveShadow = true;
    chassis.add(skirt);
  }

  // === 2. Unified Continuous Seamless Wraparound Body Shell (Zero Corner Gaps!) ===
  const bodyShell = new THREE.Mesh(buildContinuousBodyShell(), bodyGreenMat);
  bodyShell.castShadow = true;
  bodyShell.receiveShadow = true;
  chassis.add(bodyShell);

  const hoodHalfWAtZ = (zVal: number) => {
    const f = clamp((zVal - 0.71) / (Z_SIDE_F - 0.71), 0, 1);
    return 0.712 + Math.sin(f * Math.PI) * 0.020 - smoothstep(1.45, Z_SIDE_F, zVal) * 0.016;
  };

  // Seamless upper fender shoulder decks flanking the sleek bonnet without overlap or shelf steps
  for (const side of [-1, 1] as const) {
    const fenderTop = buildSurface(
      56,
      10,
      (u, v) => {
        const z = lerp(-2.06, Z_SIDE_F, u);
        const outerX = sideSurfaceX(z, bodyBeltYAt(z));
        const frontBlend = smoothstep(0.66, 0.78, z);
        const rearInner = z < -1.16
          ? Math.min(outerX - 0.025, 0.71 - smoothstep(-1.16, -2.06, z) * 0.11)
          : outerX - 0.145;
        const frontInner = Math.min(outerX - 0.025, hoodHalfWAtZ(z) - 0.008);
        const innerX = lerp(rearInner, frontInner, frontBlend);
        const x = side * lerp(outerX, innerX, v);
        const y = bodyBeltYAt(z) + Math.sin(v * Math.PI * 0.72) * 0.014;
        return { x, y, z };
      },
      side === 1,
      1.6,
      0.28,
    );
    const ftMesh = new THREE.Mesh(fenderTop, bodyGreenMat);
    ftMesh.castShadow = true;
    ftMesh.receiveShadow = true;
    chassis.add(ftMesh);

    // Sculpted upper front bumper fascia crown blending smoothly from fenderTop at Z_SIDE_F into the hood nose brow
    const frontBrowCrown = buildSurface(
      32,
      6,
      (u, v) => {
        const t = u;
        const outer = frontCornerPlan(side, t, 1.0, false);
        const outerY = lerp(bodyBeltYAt(Z_MAX) + 0.006, bodyBeltYAt(Z_SIDE_F), Math.pow(t, 1.35));
        const cornerWrap = smoothstep(0.42, 1.0, t);
        const targetInnerX = hoodHalfWAtZ(Z_SIDE_F) - 0.008;
        const noseInnerX = Math.max(0, Math.abs(outer.x) - 0.095 * Math.sin(t * Math.PI * 0.5));
        const x = side * lerp(Math.abs(outer.x), lerp(noseInnerX, targetInnerX, cornerWrap), v);
        const targetInnerZ = lerp(outer.z - 0.042 * (1 - t * 0.35), Z_SIDE_F, smoothstep(0.60, 1.0, t));
        const z = lerp(outer.z, targetInnerZ, v);
        const fenderBlendY = Math.sin(v * Math.PI * 0.72) * 0.014 * Math.pow(t, 1.8);
        const noseUnderY = -v * 0.010 * (1 - Math.pow(t, 1.8));
        const y = outerY + fenderBlendY + noseUnderY;
        return { x, y, z };
      },
      side === -1,
      0.8,
      0.2,
    );
    const fbMesh = new THREE.Mesh(frontBrowCrown, bodyGreenMat);
    fbMesh.castShadow = true;
    fbMesh.receiveShadow = true;
    chassis.add(fbMesh);

    // Subtle crisp door shutline seams glued tightly right against body curvature
    const frontSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(0.76, 0.21) + 0.0018), 0.21, 0.76),
      new THREE.Vector3(side * (sideSurfaceX(0.78, 0.56) + 0.0018), 0.56, 0.78),
      new THREE.Vector3(side * (sideSurfaceX(0.74, 0.87) + 0.0018), 0.87, 0.74),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(frontSeam, 14, 0.0028, 4, false), seamMat));

    const rearSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(-0.78, 0.21) + 0.0018), 0.21, -0.78),
      new THREE.Vector3(side * (sideSurfaceX(-0.84, 0.56) + 0.0018), 0.56, -0.84),
      new THREE.Vector3(side * (sideSurfaceX(-0.72, 0.88) + 0.0018), 0.88, -0.72),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(rearSeam, 14, 0.0028, 4, false), seamMat));

    const botSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(0.76, 0.21) + 0.0018), 0.21, 0.76),
      new THREE.Vector3(side * (sideSurfaceX(0.0, 0.20) + 0.0018), 0.20, 0.0),
      new THREE.Vector3(side * (sideSurfaceX(-0.78, 0.21) + 0.0018), 0.21, -0.78),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(botSeam, 14, 0.0028, 4, false), seamMat));

    // Flush sculpted oval pull door handle aligned to exact door surface normal
    const hZ = -0.42;
    const hY = 0.785;
    const hSlope = sideSurfaceSlope(hZ, hY);
    const hX = side * sideSurfaceX(hZ, hY);
    const handleGroup = new THREE.Group();
    handleGroup.position.set(hX, hY, hZ);
    handleGroup.rotation.y = side * -Math.atan(hSlope.dxDz);
    handleGroup.rotation.z = side * Math.atan(hSlope.dxDy);

    const pocket = new THREE.Mesh(new THREE.SphereGeometry(0.056, 14, 10), seamMat);
    pocket.scale.set(0.14, 0.42, 1.38);
    pocket.position.set(-side * 0.001, 0, 0);
    handleGroup.add(pocket);

    const handleBar = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.114, 6, 12), bodyGreenMat);
    handleBar.rotation.x = Math.PI / 2;
    handleBar.position.set(side * 0.012, 0, 0);
    handleGroup.add(handleBar);
    chassis.add(handleGroup);

    // G82 M4 vertical gloss-black side fender breather angled cleanly to fender curvature
    const gZ = 0.90;
    const gY = 0.59;
    const gSlope = sideSurfaceSlope(gZ, gY);
    const gGroup = new THREE.Group();
    gGroup.position.set(side * (sideSurfaceX(gZ, gY) + 0.002), gY, gZ);
    gGroup.rotation.y = side * -Math.atan(gSlope.dxDz);
    gGroup.rotation.z = side * Math.atan(gSlope.dxDy);
    gGroup.rotation.x = 0.20;

    const gillBlade = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.245, 0.064), glossBlackMat);
    gGroup.add(gillBlade);
    const gillTrim = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.014, 0.046), exhaustChromeMat);
    gillTrim.position.set(side * 0.003, 0.070, -0.012);
    gGroup.add(gillTrim);
    chassis.add(gGroup);

    // Fuel filler flap outline on right rear quarter aligned flush to curvature
    if (side === -1) {
      const fZ = -1.38;
      const fY = 0.79;
      const fSlope = sideSurfaceSlope(fZ, fY);
      const capOutline = new THREE.Mesh(new THREE.RingGeometry(0.068, 0.073, 24), seamMat);
      capOutline.position.set(-sideSurfaceX(fZ, fY) - 0.002, fY, fZ);
      capOutline.rotation.y = -Math.PI / 2 + Math.atan(fSlope.dxDz);
      chassis.add(capOutline);
    }
  }

  // === 3. Solid Sculpted Isle of Man Green Hood (Sleek Proportions, Twin Power Domes & Fender Shutline) ===
  const hoodTopAt = (u: number, v: number) => {
    // v runs +X -> -X so (+u = +Z) x (+v = -X) gives outward +Y normals in buildThickLoftPanel
    const nx = (0.5 - v) * 2;
    const absX = Math.abs(nx);
    const side: 1 | -1 = nx >= 0 ? 1 : -1;
    // Span leading edge cleanly across kidney grilles & inner-to-mid headlights so front fenders flank the bonnet symmetrically
    const tFront = clamp(absX * 0.54, 0, 0.54);
    const fpFront = frontCornerPlan(side, tFront, 1.0, false);
    const zFrontEdge = fpFront.z - 0.006;
    const z = lerp(0.71, zFrontEdge, u);
    let x: number;
    if (z <= Z_SIDE_F) {
      x = nx * hoodHalfWAtZ(z);
    } else {
      const fBlend = clamp((z - Z_SIDE_F) / Math.max(0.02, zFrontEdge - Z_SIDE_F), 0, 1);
      const sideW = hoodHalfWAtZ(Z_SIDE_F);
      x = nx * lerp(sideW, Math.max(0.01, Math.abs(fpFront.x) / Math.max(0.01, absX)), fBlend);
    }
    const baseBeltY = bodyBeltYAt(z);
    const bumperEdgeY = lerp(bodyBeltYAt(Z_MAX) + 0.006, bodyBeltYAt(Z_SIDE_F) + 0.008, Math.pow(tFront, 1.35));
    // Flush side edge alignment with fenderTop (baseBeltY + 0.011) all along the bonnet-to-fender shutline
    const flushSideY = baseBeltY + 0.011;
    const centerCrown = (1 - absX * absX) * 0.024 * (1 - smoothstep(0.70, 1.0, u) * 0.75);
    const noseBlend = smoothstep(0.76, 1.0, u);
    const noseRamp = smoothstep(0.86, 1.0, u) * 0.010 * (1 - absX * 0.55);
    let y = lerp(flushSideY + centerCrown, bumperEdgeY - absX * absX * 0.004, noseBlend) - noseRamp * 0.65;
    const dome = Math.exp(-(((absX - 0.28) / 0.16) ** 2)) * smoothstep(0.06, 0.85, u) * (1 - smoothstep(0.84, 1.0, u)) * 0.024;
    const centerGroove = Math.exp(-((absX / 0.08) ** 2)) * 0.009 * smoothstep(0.28, 0.70, u) * (1 - smoothstep(0.74, 0.88, u));
    const shoulderCrease = Math.exp(-(((absX - 0.72) / 0.09) ** 2)) * 0.007 * (1 - u * 0.35);
    y += dome + shoulderCrease - centerGroove;

    if (u > 0.38 && u < 0.76 && absX > 0.18 && absX < 0.34) {
      const vz = Math.sin(((u - 0.38) / 0.38) * Math.PI);
      const vx = Math.sin(((absX - 0.18) / 0.16) * Math.PI);
      y -= vz * vx * 0.015;
    }
    return { x, y, z };
  };
  const hoodGeo = buildThickLoftPanel(44, 44, hoodTopAt, 0.024, 0.85, 0.85);
  const hoodMesh = new THREE.Mesh(hoodGeo, bodyGreenMat);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  chassis.add(hoodMesh);

  // Subtle flush hood extractor vent creases tucked cleanly inside the sculpted channels
  for (const side of [-1, 1] as const) {
    const ventPts: THREE.Vector3[] = [];
    for (let k = 0; k <= 6; k++) {
      const u = lerp(0.45, 0.73, k / 6);
      const p = hoodTopAt(u, 0.5 + side * 0.13);
      ventPts.push(new THREE.Vector3(p.x, p.y - 0.004, p.z));
    }
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ventPts), 10, 0.0045, 5, false), seamMat));
  }

  // Subtle hood shutline seam flush on cowl
  const hoodSeamPts: THREE.Vector3[] = [];
  for (let i = -10; i <= 10; i++) {
    const nx = i / 10;
    hoodSeamPts.push(new THREE.Vector3(nx * 0.70, bodyBeltYAt(0.72) + 0.015 - nx * nx * 0.028, 0.718));
  }
  chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hoodSeamPts), 20, 0.003, 4, false), seamMat));

  // === 4. Solid Sculpted Rear Trunk Deck (Front edge aligned 1:1 with curved rear glass bottom!) ===
  const trunkTopAt = (u: number, v: number) => {
    const nx = (v - 0.5) * 2;
    const zStart = RG_Z_BOT + 0.03 - (1 - nx * nx) * 0.042;
    const z = lerp(zStart, -2.31, u);
    let halfW: number;
    if (z >= Z_SIDE_R) {
      halfW = bodyHalfWidthAt(z) - 0.086;
    } else {
      const rT = clamp((Z_SIDE_R - z) / (Z_SIDE_R - Z_MIN), 0, 1);
      const ang = Math.acos(clamp(Math.pow(rT, 1 / 0.68), 0, 1));
      const baseCornerW = bodyHalfWidthAt(Z_SIDE_R) + sideSectionOffset(Z_SIDE_R, 1);
      halfW = Math.max(0.42, baseCornerW * Math.pow(Math.sin(ang), 0.74));
    }
    const x = nx * halfW;
    const ducktail = smoothstep(0.72, 1.0, u) * 0.042;
    const y = 0.948 - u * 0.060 - nx * nx * 0.034 + ducktail;
    return { x, y, z };
  };
  const trunkMesh = new THREE.Mesh(buildThickLoftPanel(26, 32, trunkTopAt, 0.030, 0.6, 0.85), bodyGreenMat);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  chassis.add(trunkMesh);

  // === 5. Solid Aerodynamic Sculpted Green Coupe Roof (Smooth Rolled Edges, Seamless Headers!) ===
  const roofTopAt = (u: number, v: number) => {
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const z = roofZAt(u, nx);
    const x = nx * roofHalfWAt(u);
    // Smooth organic edge roll tucking flush into front/rear headers & side cantilever rails (zero slab lip!)
    const rollFront = smoothstep(0.0, 0.10, u);
    const rollRear = smoothstep(1.0, 0.90, u);
    const rollU = rollFront * rollRear;
    const rollV = 1 - Math.pow(absX, 4.5) * 0.45;
    const y = roofHeightAt(u, absX) - (1 - rollU) * 0.011 - (1 - rollV) * 0.013;
    return { x, y, z };
  };
  const roofGeo = buildThickLoftPanel(
    40,
    40,
    roofTopAt,
    0.026,
    0.9,
    0.9,
    (u, v) => {
      const eU = Math.min(u, 1 - u);
      const eV = Math.min(v, 1 - v);
      const edgeT = clamp(Math.min(eU, eV) / 0.14, 0, 1);
      return lerp(0.012, 0.028, smoothstep(0, 1, edgeT));
    },
  );
  const roofMesh = new THREE.Mesh(roofGeo, bodyGreenMat);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  chassis.add(roofMesh);

  // Dark acoustic headliner underside sealing entire roof cavity cleanly
  const headlinerGeo = buildSurface(
    20,
    20,
    (u, v) => {
      const nx = (v - 0.5) * 2;
      const z = lerp(frontHeaderZAt(nx) - 0.028, rearHeaderZAt(nx) + 0.028, u);
      const x = nx * (roofHalfWAt(u) - 0.030);
      const y = roofHeightAt(u, Math.abs(nx)) - 0.034;
      return { x, y, z };
    },
    false,
  );
  chassis.add(new THREE.Mesh(headlinerGeo, headlinerMat));

  // Slim flush gloss-black roof drip-channel moldings following exact curved roof sides
  for (const side of [-1, 1] as const) {
    const railPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 18; i++) {
      const u = i / 18;
      const z = roofZAt(u, side * 0.96);
      const x = side * (roofHalfWAt(u) - 0.018);
      const y = roofHeightAt(u, 0.96) - 0.008;
      railPts.push(new THREE.Vector3(x, y, z));
    }
    chassis.add(
      new THREE.Mesh(
        buildSolidLoftPillar(
          new THREE.CatmullRomCurve3(railPts),
          0.009,
          0.009,
          0.006,
          0.006,
          new THREE.Vector3(side * 0.35, 0.93, 0),
          20,
        ),
        glossBlackMat,
      ),
    );
  }

  // Sculpted gloss-black aerodynamic shark-fin antenna seated cleanly on curved rear roof crown
  const finShape = new THREE.Shape();
  finShape.moveTo(-0.088, 0);
  finShape.lineTo(0.084, 0);
  finShape.quadraticCurveTo(0.012, 0.044, -0.056, 0.062);
  finShape.lineTo(-0.088, 0);
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.020,
    bevelEnabled: true,
    bevelSize: 0.0045,
    bevelThickness: 0.0045,
    bevelSegments: 2,
  });
  finGeo.rotateY(Math.PI / 2);
  finGeo.translate(-0.010, 0, 0);
  const sharkFin = new THREE.Mesh(finGeo, glossBlackMat);
  sharkFin.position.set(0, roofHeightAt(0.80, 0) - 0.010, roofZAt(0.80, 0));
  sharkFin.castShadow = true;
  chassis.add(sharkFin);

  // === 6. Seamless Compound-Curved Dark Smoke Glass, Continuous A-Roof-C Arch & Fastback Sail ===
  // Front Windshield (double-curved dome matched C1 to curved roof header, hood cowl & A-pillars!)
  const windshieldPt = (u: number, v: number, push = 0) => {
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const zTop = frontHeaderZAt(nx) - 0.008;
    const zBot = WS_Z_BOT + (1 - nx * nx) * 0.068;
    const yTop = roofHeightAt(0, absX) - 0.013;
    const yBot = bodyBeltYAt(WS_Z_BOT) + 0.012 - nx * nx * 0.014;
    // Authentic compound convex dome so glass flows organically into roof instead of flat plank!
    const bowCenter = Math.sin(u * Math.PI) * (1 - nx * nx * 0.36);
    const z = lerp(zTop, zBot, u) + bowCenter * 0.032 + push;
    const y = lerp(yTop, yBot, u) + bowCenter * 0.024 + push * 0.65;
    const hwTop = roofHalfWAt(0) - 0.020;
    const hwBot = 0.720;
    const x = nx * lerp(hwTop, hwBot, Math.pow(u, 0.96));
    return { x, y, z };
  };

  // Perimeter-only recessed ceramic frit border bands around glass (zero stepped outer black frame!)
  const buildBorderStrip = (
    samplePt: (u: number, v: number) => { x: number; y: number; z: number },
    u0: number,
    u1: number,
    v0: number,
    v1: number,
    segsU: number,
    segsV: number,
    flip: boolean,
  ) => buildSurface(segsU, segsV, (su, sv) => samplePt(lerp(u0, u1, su), lerp(v0, v1, sv)), flip);

  for (const [u0, u1, v0, v1, su, sv] of [
    [0.0, 0.065, 0.0, 1.0, 2, 26],
    [0.925, 1.0, 0.0, 1.0, 2, 26],
    [0.0, 1.0, 0.0, 0.055, 18, 2],
    [0.0, 1.0, 0.945, 1.0, 18, 2],
  ] as const) {
    chassis.add(
      new THREE.Mesh(
        buildBorderStrip((u, v) => windshieldPt(u, v, -0.004), u0, u1, v0, v1, su, sv, false),
        fritMat,
      ),
    );
  }

  const windshield = new THREE.Mesh(
    buildSurface(28, 36, (u, v) => windshieldPt(u, v, 0.0), false),
    windshieldMaterial,
  );
  windshield.renderOrder = 2;
  chassis.add(windshield);

  // Rear Windshield (compound-curved fastback glass, matched C1 to curved rear roof header & trunk deck!)
  const rearGlassPt = (u: number, v: number, push = 0) => {
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const zTop = rearHeaderZAt(nx) + 0.008;
    const zBot = RG_Z_BOT + 0.024 - (1 - nx * nx) * 0.044;
    const yTop = roofHeightAt(1, absX) - 0.013;
    const yBot = 0.946 - nx * nx * 0.032;
    // Smooth convex compound curvature matching coupe fastback roof tangent seamlessly
    const bowCenter = Math.sin(u * Math.PI) * (1 - nx * nx * 0.40);
    const z = lerp(zTop, zBot, u) - bowCenter * 0.028 - push;
    const y = lerp(yTop, yBot, u) + bowCenter * 0.022 + push * 0.55;
    const hwTop = roofHalfWAt(1) - 0.020;
    const hwBot = 0.714;
    const x = nx * lerp(hwTop, hwBot, Math.pow(u, 0.96));
    return { x, y, z };
  };

  // Perimeter-only recessed ceramic frit border bands around rear windshield
  for (const [u0, u1, v0, v1, su, sv] of [
    [0.0, 0.075, 0.0, 1.0, 2, 26],
    [0.925, 1.0, 0.0, 1.0, 2, 26],
    [0.0, 1.0, 0.0, 0.06, 18, 2],
    [0.0, 1.0, 0.94, 1.0, 18, 2],
  ] as const) {
    chassis.add(
      new THREE.Mesh(
        buildBorderStrip((u, v) => rearGlassPt(u, v, -0.004), u0, u1, v0, v1, su, sv, true),
        fritMat,
      ),
    );
  }

  const rearGlass = new THREE.Mesh(
    buildSurface(28, 36, (u, v) => rearGlassPt(u, v, 0.0), true),
    glassMaterial,
  );
  rearGlass.renderOrder = 2;
  chassis.add(rearGlass);

  // Flush matte-black rubber weather-strip seals along curved front & rear roof headers
  for (const isFront of [true, false]) {
    const hPts: THREE.Vector3[] = [];
    for (let i = -12; i <= 12; i++) {
      const nx = i / 12;
      const hw = isFront ? roofHalfWAt(0) - 0.014 : roofHalfWAt(1) - 0.014;
      const z = isFront ? frontHeaderZAt(nx) : rearHeaderZAt(nx);
      const y = roofHeightAt(isFront ? 0 : 1, Math.abs(nx)) - 0.013;
      hPts.push(new THREE.Vector3(nx * hw, y, z));
    }
    chassis.add(
      new THREE.Mesh(
        buildSolidLoftPillar(
          new THREE.CatmullRomCurve3(hPts),
          0.010,
          0.010,
          0.007,
          0.007,
          new THREE.Vector3(0, 0.85, isFront ? 0.52 : -0.52),
          22,
        ),
        fritMat,
      ),
    );
  }

  // Flush rubber seal along curved rear glass bottom junction with trunk deck
  const rearBotSealPts: THREE.Vector3[] = [];
  for (let i = -12; i <= 12; i++) {
    const v = (i + 12) / 24;
    const p = rearGlassPt(1, v, 0.002);
    rearBotSealPts.push(new THREE.Vector3(p.x, p.y, p.z));
  }
  chassis.add(
    new THREE.Mesh(
      buildSolidLoftPillar(
        new THREE.CatmullRomCurve3(rearBotSealPts),
        0.010,
        0.010,
        0.007,
        0.007,
        new THREE.Vector3(0, 0.90, -0.42),
        22,
      ),
      fritMat,
    ),
  );

  // Flush matte-black front cowl plenum trim bridging hood trailing edge seamlessly to windshield bottom
  const cowlPts: THREE.Vector3[] = [];
  for (let i = -12; i <= 12; i++) {
    const v = (i + 12) / 24;
    const p = windshieldPt(1, v, 0.002);
    cowlPts.push(new THREE.Vector3(p.x, p.y - 0.002, p.z + 0.002));
  }
  chassis.add(
    new THREE.Mesh(
      buildSolidLoftPillar(
        new THREE.CatmullRomCurve3(cowlPts),
        0.014,
        0.014,
        0.009,
        0.009,
        new THREE.Vector3(0, 0.88, 0.45),
        22,
      ),
      matteBlackMat,
    ),
  );

  // Unified Continuous Variable-Section Arch Loft (A-Pillar -> Roof Cantilever Rail -> Fastback C-Pillar!)
  // Eliminates ALL elbow seams, corner notches & miter gaps between pillars!
  const buildContinuousGreenhouseArch = (side: 1 | -1): THREE.BufferGeometry => {
    const archSamples: THREE.Vector3[] = [];
    // 1. A-pillar ascending cleanly along exact front windshield boundary
    for (let i = 0; i <= 9; i++) {
      const f = i / 9;
      const ws = windshieldPt(1 - f, side === 1 ? 1.0 : 0.0, -0.002);
      const flare = lerp(0.022, 0.014, f);
      archSamples.push(new THREE.Vector3(ws.x + side * flare, ws.y - 0.003, ws.z - 0.006));
    }
    // 2. Smooth roof cantilever rail (skip i=0 so zero duplicate point at A-pillar junction)
    for (let i = 1; i <= 14; i++) {
      const u = i / 14;
      const z = roofZAt(u, side * 0.98);
      archSamples.push(new THREE.Vector3(side * (roofHalfWAt(u) - 0.004), roofHeightAt(u, 0.98) - 0.014, z));
    }
    // 3. Sweeping muscular fastback C-pillar descending seamlessly along rear glass edge into rear quarter
    for (let i = 1; i <= 9; i++) {
      const f = i / 9;
      const rg = rearGlassPt(f, side === 1 ? 1.0 : 0.0, -0.002);
      const flare = lerp(0.016, 0.056, Math.pow(f, 1.15));
      archSamples.push(new THREE.Vector3(rg.x + side * flare, rg.y - 0.003, rg.z - 0.012));
    }

    const spine = new THREE.CatmullRomCurve3(archSamples, false, 'centripetal', 0.4);
    const segs = 56;
    const profile: [number, number][] = [
      [-1.0, 0.30],
      [-0.84, 0.90],
      [0.0, 1.08],
      [0.84, 0.90],
      [1.0, 0.30],
      [0.92, -0.80],
      [0.0, -1.0],
      [-0.92, -0.80],
    ];
    const nP = profile.length;
    const p0 = new THREE.Vector3();
    const tang = new THREE.Vector3();
    const across = new THREE.Vector3();
    const nrm = new THREE.Vector3();
    const refOut = new THREE.Vector3();
    const positions: number[] = [];
    const uvs: number[] = [];
    const indices: number[] = [];

    for (let i = 0; i <= segs; i++) {
      const u = i / segs;
      spine.getPointAt(u, p0);
      spine.getTangentAt(u, tang).normalize();
      // Smoothly rotate outward normal from front-side A-pillar -> top-side roof rail -> rear-side C-pillar
      const frontW = 1 - smoothstep(0.08, 0.38, u);
      const rearW = smoothstep(0.62, 0.92, u);
      const topW = Math.max(0.28, 1 - frontW * 0.32 - rearW * 0.25);
      refOut.set(side * 0.78, topW * 0.62, frontW * 0.42 - rearW * 0.36).normalize();
      across.crossVectors(tang, refOut).normalize();
      nrm.crossVectors(across, tang).normalize();
      if (nrm.dot(refOut) < 0) nrm.negate();

      // Taper cross-section smoothly: crisp A-pillar -> slim roof rail -> muscular broad C-pillar haunch
      const cFlare = smoothstep(0.66, 1.0, u);
      const hw = 0.036 - Math.sin(clamp(u, 0, 0.68) * Math.PI * 1.4) * 0.004 + cFlare * 0.056;
      const hd = 0.025 + cFlare * 0.020;

      for (let j = 0; j <= nP; j++) {
        const [px, py] = profile[j % nP];
        positions.push(
          p0.x + across.x * (px * hw) + nrm.x * (py * hd),
          p0.y + across.y * (px * hw) + nrm.y * (py * hd),
          p0.z + across.z * (px * hw) + nrm.z * (py * hd),
        );
        uvs.push(j / nP, u * 3.0);
      }
    }

    const row = nP + 1;
    for (let i = 0; i < segs; i++) {
      for (let j = 0; j < nP; j++) {
        const a = i * row + j;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        indices.push(a, c, b, b, c, d);
      }
    }
    const startCenter = positions.length / 3;
    spine.getPointAt(0, p0);
    positions.push(p0.x, p0.y, p0.z);
    uvs.push(0.5, 0);
    for (let j = 0; j < nP; j++) indices.push(startCenter, j, j + 1);

    const endCenter = positions.length / 3;
    spine.getPointAt(1, p0);
    positions.push(p0.x, p0.y, p0.z);
    uvs.push(0.5, 1);
    const lastBase = segs * row;
    for (let j = 0; j < nP; j++) indices.push(endCenter, lastBase + j + 1, lastBase + j);

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    return preparePbrGeo(geo, true);
  };

  for (const side of [-1, 1] as const) {
    // Compound-curved dark smoke-tinted coupe side glass (matched 1:1 to unified arch & beltline!)
    const sideGlassGeo = buildSurface(
      36,
      16,
      (u, v) => sideGlassPointAt(side, u, v, 0.0),
      side === 1,
    );
    const sideWin = new THREE.Mesh(sideGlassGeo, glassMaterial);
    sideWin.renderOrder = 2;
    chassis.add(sideWin);

    // Continuous seamless painted A-pillar -> Roof Cantilever -> C-pillar arch
    const archMesh = new THREE.Mesh(buildContinuousGreenhouseArch(side), bodyGreenMat);
    archMesh.castShadow = true;
    archMesh.receiveShadow = true;
    chassis.add(archMesh);

    // Sculpted C-Pillar Sail Fairing bridging seamlessly from Hofmeister kink back to rear glass C-pillar & fender shoulder!
    const sailGeo = buildThickLoftPanel(
      14,
      10,
      (u, v) => {
        const frontEdge = sideGlassPointAt(side, 0.0, v, 0.002);
        const rg = rearGlassPt(1 - v, side === 1 ? 1.0 : 0.0, -0.002);
        const rearX = rg.x + side * lerp(0.056, 0.016, v);
        const rearY = rg.y - 0.002;
        const rearZ = rg.z - 0.010;
        const bulge = Math.sin(u * Math.PI) * 0.014 * (1 - v * 0.35);
        return {
          x: lerp(frontEdge.x, rearX, u) + side * bulge,
          y: lerp(frontEdge.y, rearY, u) + bulge * 0.25,
          z: lerp(frontEdge.z, rearZ, u),
        };
      },
      0.032,
      0.5,
      0.5,
    );
    const sailMesh = new THREE.Mesh(sailGeo, bodyGreenMat);
    sailMesh.castShadow = true;
    sailMesh.receiveShadow = true;
    chassis.add(sailMesh);

    // One Continuous Closed-Loop Gloss-Black Shadowline Rubber Frame around entire side glass opening!
    const frameLoopPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 16; i++) {
      const p = sideGlassPointAt(side, i / 16, 0.0, 0.004);
      frameLoopPts.push(new THREE.Vector3(p.x, p.y - 0.002, p.z));
    }
    for (let i = 1; i <= 8; i++) {
      const p = sideGlassPointAt(side, 1.0, i / 8, 0.004);
      frameLoopPts.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    for (let i = 1; i <= 16; i++) {
      const p = sideGlassPointAt(side, 1 - i / 16, 1.0, 0.004);
      frameLoopPts.push(new THREE.Vector3(p.x, p.y + 0.001, p.z));
    }
    for (let i = 1; i < 8; i++) {
      const p = sideGlassPointAt(side, 0.0, 1 - i / 8, 0.004);
      frameLoopPts.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    chassis.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(new THREE.CatmullRomCurve3(frameLoopPts, true, 'centripetal', 0.4), 68, 0.0115, 8, true),
        glossBlackMat,
      ),
    );

    // Flush Solid Gloss-Black B-Pillar Divider conforming cleanly to convex side glass tumblehome
    const bPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 8; i++) {
      const p = sideGlassPointAt(side, 0.47, i / 8, 0.0045);
      bPts.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    chassis.add(
      new THREE.Mesh(
        buildSolidLoftPillar(
          new THREE.CatmullRomCurve3(bPts),
          0.038,
          0.034,
          0.010,
          0.010,
          new THREE.Vector3(side * 0.94, 0.34, 0),
          12,
        ),
        glossBlackMat,
      ),
    );
  }

  // Windshield wipers seated tightly against lower glass cowl + interior ADAS rearview mirror
  for (const wx of [-0.26, 0.16]) {
    const wy = bodyBeltYAt(WS_Z_BOT) + 0.018 - (wx / 0.72) ** 2 * 0.020;
    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.44, 0.010, 0.014), matteBlackMat);
    wiper.position.set(wx, wy, WS_Z_BOT + 0.022);
    wiper.rotation.y = 0.11;
    wiper.rotation.z = -0.02;
    chassis.add(wiper);
  }
  const adasShroud = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.068, 0.08), fritMat);
  adasShroud.position.set(0, 1.29, 0.34);
  chassis.add(adasShroud);
  const rvStalk = new THREE.Mesh(new THREE.CylinderGeometry(0.012, 0.012, 0.055, 8), matteBlackMat);
  rvStalk.position.set(0, 1.245, 0.32);
  rvStalk.rotation.x = 0.45;
  chassis.add(rvStalk);
  const rvMirror = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.048, 0.024), matteBlackMat);
  rvMirror.position.set(0, 1.22, 0.295);
  chassis.add(rvMirror);

  // Rear glass subtle horizontal defroster grid lines
  const defrosterMat = new THREE.MeshBasicMaterial({ color: 0x2a1a12, transparent: true, opacity: 0.38 });
  for (let dIdx = 0; dIdx < 9; dIdx++) {
    const du = lerp(0.16, 0.84, dIdx / 8);
    const dPts: THREE.Vector3[] = [];
    for (let s = 0; s <= 10; s++) {
      const p = rearGlassPt(du, lerp(0.12, 0.88, s / 10), -0.0025);
      dPts.push(new THREE.Vector3(p.x, p.y, p.z));
    }
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(dPts), 10, 0.0014, 3, false), defrosterMat));
  }

  // === 7. Detailed Sculpted Cockpit with Perforated Merino Leather Yas Marina Blue & Yellow M Carbon Bucket Seats ===
  const interiorMat = new THREE.MeshStandardMaterial({
    color: 0x171b22,
    map: textures.leatherMap,
    normalMap: textures.leatherNormal,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: textures.leatherRoughness,
    aoMap: textures.leatherAo,
    aoMapIntensity: 0.55,
    roughness: 0.86,
    metalness: 0.06,
  });
  const bucketBlueMat = new THREE.MeshStandardMaterial({
    color: 0x174470,
    map: textures.leatherMap,
    normalMap: textures.leatherNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: textures.leatherRoughness,
    aoMap: textures.leatherAo,
    aoMapIntensity: 0.65,
    roughness: 0.76,
    metalness: 0.06,
  });
  const bucketYellowMat = new THREE.MeshStandardMaterial({
    color: 0xdfd028,
    map: textures.leatherMap,
    normalMap: textures.leatherNormal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: textures.leatherRoughness,
    roughness: 0.68,
    metalness: 0.05,
  });

  // Sculpted upper & lower cockpit dashboard + curved iDrive 8 panoramic display
  const dashShape = new THREE.Shape();
  dashShape.moveTo(-0.68, 0);
  dashShape.quadraticCurveTo(0, 0.04, 0.68, 0);
  dashShape.lineTo(0.65, 0.24);
  dashShape.quadraticCurveTo(-0.22, 0.30, -0.65, 0.24);
  dashShape.closePath();
  const dash = new THREE.Mesh(
    preparePbrGeo(new THREE.ExtrudeGeometry(dashShape, { depth: 0.44, bevelEnabled: true, bevelSize: 0.018, bevelThickness: 0.018, bevelSegments: 2 })),
    interiorMat,
  );
  dash.position.set(0, 0.66, 0.16);
  chassis.add(dash);

  const dashCarbonTrim = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(1.26, 0.036, 0.026)), carbonMaterial);
  dashCarbonTrim.position.set(0, 0.80, 0.155);
  chassis.add(dashCarbonTrim);

  // Curved iDrive 8 dual-screen panoramic housing + backlit cluster
  const screenBezel = new THREE.Mesh(new THREE.BoxGeometry(0.62, 0.145, 0.022), glossBlackMat);
  screenBezel.position.set(-0.20, 0.915, 0.31);
  screenBezel.rotation.x = -0.16;
  screenBezel.rotation.y = 0.08;
  chassis.add(screenBezel);

  const screenMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.59, 0.128, 0.022),
    new THREE.MeshStandardMaterial({
      map: textures.gaugeScreen,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: textures.gaugeScreen,
      emissiveIntensity: 0.92,
      roughness: 0.12,
      metalness: 0.1,
    }),
  );
  screenMesh.position.set(-0.20, 0.915, 0.307);
  screenMesh.rotation.x = -0.16;
  screenMesh.rotation.y = 0.08;
  chassis.add(screenMesh);

  const consoleBox = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.24, 0.24, 1.24)), interiorMat);
  consoleBox.position.set(0, 0.55, -0.18);
  chassis.add(consoleBox);

  const consoleCarbon = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.20, 0.015, 0.68)), carbonMaterial);
  consoleCarbon.position.set(0, 0.675, -0.02);
  chassis.add(consoleCarbon);

  // Gear selector stalk, iDrive rotary controller & iconic red Start/Stop button
  const shiftStalk = new THREE.Mesh(new THREE.CylinderGeometry(0.018, 0.012, 0.085, 12), interiorMat);
  shiftStalk.position.set(-0.02, 0.72, 0.02);
  shiftStalk.rotation.x = 0.18;
  chassis.add(shiftStalk);
  const shiftTop = new THREE.Mesh(new THREE.BoxGeometry(0.044, 0.022, 0.056), carbonMaterial);
  shiftTop.position.set(-0.02, 0.76, 0.03);
  chassis.add(shiftTop);
  const idriveDial = new THREE.Mesh(new THREE.CylinderGeometry(0.028, 0.030, 0.016, 18), exhaustChromeMat);
  idriveDial.position.set(0.035, 0.688, -0.12);
  chassis.add(idriveDial);
  const startBtn = new THREE.Mesh(
    new THREE.CylinderGeometry(0.011, 0.011, 0.010, 14),
    new THREE.MeshStandardMaterial({ color: 0xe11d24, roughness: 0.35 }),
  );
  startBtn.position.set(-0.045, 0.686, 0.11);
  chassis.add(startBtn);

  // Contoured Beveled M Carbon Bucket Seats (driver + passenger)
  const seatBackShape = new THREE.Shape();
  seatBackShape.moveTo(-0.18, -0.28);
  seatBackShape.lineTo(0.18, -0.28);
  seatBackShape.quadraticCurveTo(0.22, 0.02, 0.18, 0.28);
  seatBackShape.quadraticCurveTo(0.12, 0.34, 0, 0.34);
  seatBackShape.quadraticCurveTo(-0.12, 0.34, -0.18, 0.28);
  seatBackShape.quadraticCurveTo(-0.22, 0.02, -0.18, -0.28);
  seatBackShape.closePath();
  const seatBackGeo = preparePbrGeo(
    new THREE.ExtrudeGeometry(seatBackShape, { depth: 0.09, bevelEnabled: true, bevelSize: 0.016, bevelThickness: 0.016, bevelSegments: 2 }),
  );

  for (const sx of [-0.36, 0.36]) {
    const cushion = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.42, 0.11, 0.48)), bucketBlueMat);
    cushion.position.set(sx, 0.46, -0.12);
    chassis.add(cushion);

    const backrest = new THREE.Mesh(seatBackGeo, bucketBlueMat);
    backrest.position.set(sx, 0.77, -0.40);
    backrest.rotation.x = -0.22;
    chassis.add(backrest);

    const backCarbonShell = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.36, 0.56, 0.028)), carbonMaterial);
    backCarbonShell.position.set(sx, 0.78, -0.43);
    backCarbonShell.rotation.x = -0.22;
    chassis.add(backCarbonShell);

    for (const bx of [-0.19, 0.19]) {
      const bolster = new THREE.Mesh(preparePbrGeo(new THREE.CapsuleGeometry(0.036, 0.46, 5, 10)), bucketYellowMat);
      bolster.position.set(sx + bx, 0.77, -0.32);
      bolster.rotation.x = -0.22;
      chassis.add(bolster);
    }

    const headrest = new THREE.Mesh(preparePbrGeo(new THREE.CapsuleGeometry(0.082, 0.08, 6, 12)), bucketBlueMat);
    headrest.rotation.z = Math.PI / 2;
    headrest.scale.set(1.1, 1.0, 0.65);
    headrest.position.set(sx, 1.13, -0.44);
    headrest.rotation.x = -0.14;
    chassis.add(headrest);

    const yellowBand = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.245, 0.050, 0.112)), bucketYellowMat);
    yellowBand.position.set(sx, 1.06, -0.43);
    yellowBand.rotation.x = -0.18;
    chassis.add(yellowBand);
  }

  const steeringWheel = new THREE.Group();
  steeringWheel.position.set(-0.36, 0.85, 0.18);
  steeringWheel.rotation.x = -0.32;
  steeringWheel.add(new THREE.Mesh(preparePbrGeo(new THREE.TorusGeometry(0.155, 0.02, 12, 32)), interiorMat));
  const wheelHub = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.04, 18), interiorMat);
  wheelHub.rotation.x = Math.PI / 2;
  steeringWheel.add(wheelHub);
  steeringWheel.add(new THREE.Mesh(new THREE.BoxGeometry(0.29, 0.028, 0.024), exhaustChromeMat));
  const spokeV = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.14, 0.024), exhaustChromeMat);
  spokeV.position.y = -0.075;
  steeringWheel.add(spokeV);
  const topMarker = new THREE.Mesh(
    new THREE.BoxGeometry(0.018, 0.042, 0.042),
    new THREE.MeshStandardMaterial({ color: 0xe31e24, roughness: 0.45 }),
  );
  topMarker.position.y = 0.155;
  steeringWheel.add(topMarker);
  // Iconic red M1/M2 steering thumb paddles
  for (const mSide of [-1, 1]) {
    const mBtn = new THREE.Mesh(
      new THREE.BoxGeometry(0.022, 0.018, 0.016),
      new THREE.MeshStandardMaterial({ color: 0xe11d24, roughness: 0.35 }),
    );
    mBtn.position.set(mSide * 0.075, 0.025, 0.012);
    steeringWheel.add(mBtn);
  }
  chassis.add(steeringWheel);

  // === 8. Factory-OEM Remodeled G82 M Carbon Wing Mirrors (Flush Sail + Twin Aero Stalks + Recessed Dark Glass!) ===
  const turnSignalMat = new THREE.MeshStandardMaterial({
    color: 0xdbe5ef,
    emissive: new THREE.Color(0xffb454),
    emissiveIntensity: 0.25,
    roughness: 0.15,
    metalness: 0.3,
  });

  for (const side of [-1, 1] as const) {
    // 8a. Solid parametric mirror sail base molded 1:1 to the exact side-window A-pillar corner,
    //     convex tumblehome glass curve, and lower door shoulder beltline (zero gaps from any angle!)
    const V_TOP = 0.31;
    const sailSegsU = 10;
    const sailSegsV = 12;
    const sailPt = (su: number, sv: number, isOuter: boolean) => {
      const v = sv * V_TOP;
      // Front edge rides right inside the A-pillar/Shadowline seal (u = 1.0 + tiny forward tuck)
      const uFront = 1.0;
      // Rear edge curves smoothly forward as it climbs to meet the A-pillar apex cleanly
      const uRear = lerp(0.892, 0.992, Math.pow(sv, 0.85));
      const u = lerp(uRear, uFront, su);
      // Taper gently toward the glass along rear edge & apex, prouder at stalk mounting face
      const edgeTaper = smoothstep(0.0, 0.32, su) * (1 - smoothstep(0.72, 1.0, sv) * 0.65);
      const bulge = isOuter ? 0.011 + edgeTaper * 0.008 : -0.011;
      const p = sideGlassPointAt(side, u, v, bulge);
      let x = p.x;
      let y = p.y;
      let z = p.z + (su > 0.85 ? (su - 0.85) * 0.06 : 0);
      // Extend bottom skirt slightly downward onto the curved door shoulder so zero crack appears below the sail
      if (sv < 0.22) {
        const sk = 1 - sv / 0.22;
        const dropY = sk * 0.022;
        y -= dropY;
        const shoulderX = sideSurfaceX(z, y);
        if (isOuter) {
          x = side * Math.max(Math.abs(x), shoulderX - 0.002);
        } else {
          x = side * Math.min(Math.abs(x), shoulderX - 0.024);
        }
      }
      return { x, y, z };
    };

    const sailPos: number[] = [];
    const sailUvs: number[] = [];
    const sailIdx: number[] = [];
    const row = sailSegsU + 1;
    const gridN = (sailSegsV + 1) * row;

    for (let iv = 0; iv <= sailSegsV; iv++) {
      const sv = iv / sailSegsV;
      for (let iu = 0; iu <= sailSegsU; iu++) {
        const su = iu / sailSegsU;
        const p = sailPt(su, sv, true);
        sailPos.push(p.x, p.y, p.z);
        sailUvs.push(su, sv);
      }
    }
    for (let iv = 0; iv <= sailSegsV; iv++) {
      const sv = iv / sailSegsV;
      for (let iu = 0; iu <= sailSegsU; iu++) {
        const su = iu / sailSegsU;
        const p = sailPt(su, sv, false);
        sailPos.push(p.x, p.y, p.z);
        sailUvs.push(su, sv);
      }
    }

    for (let iv = 0; iv < sailSegsV; iv++) {
      for (let iu = 0; iu < sailSegsU; iu++) {
        const a = iv * row + iu;
        const b = a + 1;
        const c = a + row;
        const d = c + 1;
        const ai = a + gridN;
        const bi = b + gridN;
        const ci = c + gridN;
        const di = d + gridN;
        if (side === 1) {
          sailIdx.push(a, b, c, b, d, c);
          sailIdx.push(ai, ci, bi, bi, ci, di);
        } else {
          sailIdx.push(a, c, b, b, c, d);
          sailIdx.push(ai, bi, ci, bi, di, ci);
        }
      }
    }
    const addSailWall = (o0: number, o1: number) => {
      const i0 = o0 + gridN;
      const i1 = o1 + gridN;
      if (side === 1) sailIdx.push(o0, i0, o1, o1, i0, i1);
      else sailIdx.push(o0, o1, i0, o1, i1, i0);
    };
    for (let iu = 0; iu < sailSegsU; iu++) addSailWall(iu + 1, iu);
    for (let iu = 0; iu < sailSegsU; iu++) addSailWall(sailSegsV * row + iu, sailSegsV * row + iu + 1);
    for (let iv = 0; iv < sailSegsV; iv++) addSailWall(iv * row, (iv + 1) * row);
    for (let iv = 0; iv < sailSegsV; iv++) addSailWall((iv + 1) * row + sailSegsU, iv * row + sailSegsU);

    const sailGeo = new THREE.BufferGeometry();
    sailGeo.setAttribute('position', new THREE.Float32BufferAttribute(sailPos, 3));
    sailGeo.setAttribute('uv', new THREE.Float32BufferAttribute(sailUvs, 2));
    sailGeo.setIndex(sailIdx);
    sailGeo.computeVertexNormals();
    const sailMesh = new THREE.Mesh(preparePbrGeo(sailGeo, true), glossBlackMat);
    sailMesh.castShadow = true;
    sailMesh.receiveShadow = true;
    chassis.add(sailMesh);

    // Compute exact anchor points right on the molded sail surface
    const sailLowAnchor = sailPt(0.58, 0.20, true);
    const sailHighAnchor = sailPt(0.68, 0.60, true);
    const mirrorAssembly = new THREE.Group();
    mirrorAssembly.position.set(sailLowAnchor.x, sailLowAnchor.y, sailLowAnchor.z);

    // Local housing offset aligned tightly to the forward A-pillar sail corner
    const hOffX = side * 0.068;
    const hOffY = 0.036;
    const hOffZ = -0.022;

    // 8b. Sculpted twin-arm M aerodynamic stalk connecting deep inside sail seamlessly into mirror housing
    const lowerArmCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(-side * 0.012, 0.002, 0.004),
      new THREE.Vector3(hOffX * 0.55, 0.010, hOffZ * 0.55),
      new THREE.Vector3(hOffX + side * 0.022, hOffY - 0.014, hOffZ - 0.004),
    ]);
    const lowerArm = new THREE.Mesh(
      buildSolidLoftPillar(lowerArmCurve, 0.024, 0.019, 0.014, 0.013, new THREE.Vector3(0, 1, 0), 10),
      glossBlackMat,
    );
    lowerArm.castShadow = true;
    mirrorAssembly.add(lowerArm);

    const hiLx = sailHighAnchor.x - sailLowAnchor.x;
    const hiLy = sailHighAnchor.y - sailLowAnchor.y;
    const hiLz = sailHighAnchor.z - sailLowAnchor.z;
    const upperHornCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(hiLx - side * 0.012, hiLy, hiLz + 0.002),
      new THREE.Vector3(lerp(hiLx, hOffX + side * 0.018, 0.52), lerp(hiLy, hOffY + 0.026, 0.55), lerp(hiLz, hOffZ - 0.010, 0.55)),
      new THREE.Vector3(hOffX + side * 0.022, hOffY + 0.022, hOffZ - 0.014),
    ]);
    const upperHorn = new THREE.Mesh(
      buildSolidLoftPillar(upperHornCurve, 0.014, 0.012, 0.009, 0.009, new THREE.Vector3(0, 1, 0), 10),
      carbonMaterial,
    );
    mirrorAssembly.add(upperHorn);

    // 8c. Smooth compound-curved aerodynamic carbon wing-mirror housing
    const housingGroup = new THREE.Group();
    housingGroup.position.set(hOffX, hOffY, hOffZ);
    housingGroup.rotation.y = side * -0.14;

    const housing = new THREE.Mesh(buildMirrorHousingGeo(side), carbonMaterial);
    housing.castShadow = true;
    housing.receiveShadow = true;
    housingGroup.add(housing);

    // 8d. Gloss-black recessed bezel surround framing the dark reflective mirror glass
    const bezelShape = new THREE.Shape();
    bezelShape.moveTo(0, -0.038);
    bezelShape.lineTo(0.165, -0.028);
    bezelShape.quadraticCurveTo(0.180, 0.006, 0.162, 0.036);
    bezelShape.lineTo(0.010, 0.044);
    bezelShape.quadraticCurveTo(-0.008, 0.012, 0, -0.038);
    bezelShape.closePath();

    const bezelHole = new THREE.Path();
    bezelHole.moveTo(0.009, -0.030);
    bezelHole.lineTo(0.156, -0.022);
    bezelHole.quadraticCurveTo(0.169, 0.006, 0.153, 0.029);
    bezelHole.lineTo(0.016, 0.036);
    bezelHole.quadraticCurveTo(0.004, 0.010, 0.009, -0.030);
    bezelHole.closePath();
    bezelShape.holes.push(bezelHole);

    const bezelGeo = new THREE.ExtrudeGeometry(bezelShape, {
      depth: 0.014,
      bevelEnabled: true,
      bevelSize: 0.0025,
      bevelThickness: 0.0025,
      bevelSegments: 2,
    });
    if (side === -1) {
      // Mirror cleanly along X using explicit vertex flip + triangle winding reversal (zero negative scale!)
      const p = bezelGeo.getAttribute('position') as THREE.BufferAttribute;
      for (let i = 0; i < p.count; i++) p.setX(i, -p.getX(i));
      for (let i = 0; i < p.count; i += 3) {
        const x1 = p.getX(i + 1), y1 = p.getY(i + 1), z1 = p.getZ(i + 1);
        p.setXYZ(i + 1, p.getX(i + 2), p.getY(i + 2), p.getZ(i + 2));
        p.setXYZ(i + 2, x1, y1, z1);
      }
      bezelGeo.computeVertexNormals();
    }
    const bezel = new THREE.Mesh(preparePbrGeo(bezelGeo), glossBlackMat);
    bezel.position.set(side * 0.008, 0.004, -0.052);
    bezel.rotation.y = side * 0.22;
    housingGroup.add(bezel);

    // 8e. Dark silvered convex automotive mirror glass recessed cleanly inside bezel
    const mGlassShape = new THREE.Shape(bezelHole.getPoints());
    const mGlassGeo = new THREE.ShapeGeometry(mGlassShape);
    const mgPos = mGlassGeo.getAttribute('position') as THREE.BufferAttribute;
    const mgIdx = mGlassGeo.index!;
    if (side === -1) {
      // Negating X naturally flips default +Z winding to -Z (facing driver!) — do NOT double-flip!
      for (let i = 0; i < mgPos.count; i++) mgPos.setX(i, -mgPos.getX(i));
    } else {
      // Flip default +Z winding to -Z (facing driver!)
      for (let i = 0; i < mgIdx.count; i += 3) {
        const b = mgIdx.getX(i + 1);
        mgIdx.setX(i + 1, mgIdx.getX(i + 2));
        mgIdx.setX(i + 2, b);
      }
    }
    mGlassGeo.computeVertexNormals();
    const mirrorGlass = new THREE.Mesh(preparePbrGeo(mGlassGeo), mirrorGlassMat);
    mirrorGlass.position.set(side * 0.008, 0.004, -0.051);
    mirrorGlass.rotation.y = side * 0.22;
    housingGroup.add(mirrorGlass);

    // 8f. Subtle inlaid LED side-turn indicator strip along outer front curve of housing
    const ledCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.058, 0.002, 0.068),
      new THREE.Vector3(side * 0.125, 0.006, 0.036),
      new THREE.Vector3(side * 0.175, 0.011, -0.012),
    ]);
    housingGroup.add(new THREE.Mesh(new THREE.TubeGeometry(ledCurve, 10, 0.0038, 5, false), turnSignalMat));

    mirrorAssembly.add(housingGroup);
    chassis.add(mirrorAssembly);
  }

  // === 9. Integrated 3D Carbon M-Performance Splitter, Molded Air Intakes & Twin M4 Kidney Grilles ===
  const splitterShape = new THREE.Shape();
  splitterShape.moveTo(-0.88, -0.14);
  splitterShape.quadraticCurveTo(-0.65, 0.21, 0, 0.275);
  splitterShape.quadraticCurveTo(0.65, 0.21, 0.88, -0.14);
  splitterShape.lineTo(0.84, -0.24);
  splitterShape.lineTo(-0.84, -0.24);
  splitterShape.closePath();
  const splitterGeo = preparePbrGeo(
    new THREE.ExtrudeGeometry(splitterShape, {
      depth: 0.020,
      bevelEnabled: true,
      bevelSize: 0.004,
      bevelThickness: 0.004,
      bevelSegments: 2,
    }),
  );
  splitterGeo.rotateX(Math.PI / 2);
  const splitter = new THREE.Mesh(splitterGeo, carbonMaterial);
  splitter.position.set(0, 0.248, 2.210);
  splitter.castShadow = true;
  chassis.add(splitter);

  for (const side of [-1, 1] as const) {
    // Sculpted aerodynamic carbon corner endplate / canard fin hugging curved corner edge
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, 0);
    wingShape.lineTo(0.14, 0);
    wingShape.quadraticCurveTo(0.13, 0.056, 0.04, 0.068);
    wingShape.lineTo(0, 0.014);
    wingShape.closePath();
    const wingGeo = preparePbrGeo(
      new THREE.ExtrudeGeometry(wingShape, { depth: 0.012, bevelEnabled: true, bevelSize: 0.0025, bevelThickness: 0.0025, bevelSegments: 2 }),
    );
    wingGeo.rotateY(Math.PI / 2);
    const flick = new THREE.Mesh(wingGeo, carbonMaterial);
    flick.position.set(side * 0.845, 0.238, 2.02);
    flick.rotation.y = side * 0.22;
    chassis.add(flick);

    // Outer corner brake-cooling air intake recessed & framed flush along outward-sculpted bumper cheek
    const tPos = fasciaSurfaceAt(true, side * 0.60, 0.386);
    const outerPts: [number, number][] = [
      [-0.135, -0.092],
      [0.120, -0.088],
      [0.142, 0.086],
      [-0.112, 0.092],
    ].map(([px, py]) => [side * px, py]);
    if (side === -1) outerPts.reverse();

    const holePts: [number, number][] = [
      [-0.116, -0.075],
      [0.102, -0.072],
      [0.122, 0.068],
      [-0.095, 0.075],
    ].map(([px, py]) => [side * px, py]);
    if (side === -1) holePts.reverse();

    const trapShape = new THREE.Shape();
    trapShape.moveTo(outerPts[0][0], outerPts[0][1]);
    for (let i = 1; i < outerPts.length; i++) trapShape.lineTo(outerPts[i][0], outerPts[i][1]);
    trapShape.closePath();

    const holeTrap = new THREE.Path();
    holeTrap.moveTo(holePts[0][0], holePts[0][1]);
    for (let i = 1; i < holePts.length; i++) holeTrap.lineTo(holePts[i][0], holePts[i][1]);
    holeTrap.closePath();
    trapShape.holes.push(holeTrap);

    const intakeGroup = new THREE.Group();
    intakeGroup.position.set(tPos.x, tPos.y, tPos.z - 0.024);
    intakeGroup.rotation.y = tPos.yaw;

    // Gloss-black molded intake surround frame bridging into recessed bumper wall
    const trapFrame = new THREE.Mesh(
      new THREE.ExtrudeGeometry(trapShape, {
        depth: 0.042,
        bevelEnabled: true,
        bevelSize: 0.006,
        bevelThickness: 0.006,
        bevelSegments: 2,
      }),
      glossBlackMat,
    );
    trapFrame.position.z = -0.008;
    intakeGroup.add(trapFrame);

    const trapHoneyShape = new THREE.Shape();
    trapHoneyShape.moveTo(holePts[0][0], holePts[0][1]);
    for (let i = 1; i < holePts.length; i++) trapHoneyShape.lineTo(holePts[i][0], holePts[i][1]);
    trapHoneyShape.closePath();
    const trapHoney = new THREE.Mesh(
      preparePbrGeo(new THREE.ShapeGeometry(trapHoneyShape)),
      honeycombMat,
    );
    trapHoney.position.z = 0.004;
    intakeGroup.add(trapHoney);

    // Dual sculpted aero splitter vanes inside outer duct (authentic G82 air-curtain look!)
    for (const vy of [-0.028, 0.024]) {
      const vane = new THREE.Mesh(new THREE.BoxGeometry(0.21, 0.013, 0.028), glossBlackMat);
      vane.position.set(0, vy, 0.022);
      intakeGroup.add(vane);
    }
    const vertStrut = new THREE.Mesh(new THREE.BoxGeometry(0.016, 0.140, 0.030), glossBlackMat);
    vertStrut.position.set(side * -0.02, 0, 0.022);
    vertStrut.rotation.z = side * -0.18;
    intakeGroup.add(vertStrut);
    chassis.add(intakeGroup);
  }

  // Recessed Lower Center Radiator Dam neatly seated inside elevated lower bumper aperture above splitter
  const lcPos = fasciaSurfaceAt(true, 0, 0.286);
  const lowerCavity = new THREE.Mesh(new THREE.BoxGeometry(0.50, 0.052, 0.032), matteBlackMat);
  lowerCavity.position.set(0, 0.286, lcPos.z - 0.034);
  chassis.add(lowerCavity);
  const lowerHoneycomb = new THREE.Mesh(preparePbrGeo(new THREE.PlaneGeometry(0.48, 0.048)), honeycombMat);
  lowerHoneycomb.position.set(0, 0.286, lcPos.z - 0.016);
  chassis.add(lowerHoneycomb);
  for (const sx of [-0.16, 0, 0.16]) {
    const strut = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.052, 0.024), glossBlackMat);
    strut.position.set(sx, 0.286, lcPos.z - 0.010);
    chassis.add(strut);
  }

  // === Iconic Tall Vertical Twin Kidney Grilles Integrated & Curvature-Aligned Inside Molded Bumper Pockets ===
  for (const side of [-1, 1] as const) {
    const kPos = fasciaSurfaceAt(true, side * 0.194, 0.520);
    const kGroup = new THREE.Group();
    // Use exact tangent yaw (kPos.yaw) and proud seating so kidneys project confidently with the front prow
    kGroup.position.set(kPos.x, kPos.y, kPos.z - 0.026);
    kGroup.rotation.order = 'YXZ';
    kGroup.rotation.y = kPos.yaw;
    kGroup.rotation.x = -0.07;

    const frameShape = new THREE.Shape();
    frameShape.moveTo(-0.128, 0.146);
    frameShape.quadraticCurveTo(0, 0.168, 0.128, 0.146);
    frameShape.lineTo(0.134, -0.110);
    frameShape.quadraticCurveTo(0.088, -0.152, 0, -0.158);
    frameShape.quadraticCurveTo(-0.088, -0.152, -0.134, -0.110);
    frameShape.closePath();

    const holePath = new THREE.Path();
    holePath.moveTo(-0.108, 0.126);
    holePath.quadraticCurveTo(0, 0.144, 0.108, 0.126);
    holePath.lineTo(0.114, -0.092);
    holePath.quadraticCurveTo(0.072, -0.128, 0, -0.134);
    holePath.quadraticCurveTo(-0.072, -0.128, -0.114, -0.092);
    holePath.closePath();
    frameShape.holes.push(holePath);

    // Sculpted deep gloss-black kidney surround bridging cavity cleanly to bumper skin
    const kFrame = new THREE.Mesh(
      new THREE.ExtrudeGeometry(frameShape, {
        depth: 0.052,
        bevelEnabled: true,
        bevelSize: 0.006,
        bevelThickness: 0.006,
        bevelSegments: 2,
      }),
      glossBlackMat,
    );
    kFrame.position.z = -0.018;
    kGroup.add(kFrame);

    // Explicit CCW backing shape so +Z face points outward on both left & right kidneys
    const backShape = new THREE.Shape();
    backShape.moveTo(0, -0.134);
    backShape.quadraticCurveTo(0.072, -0.128, 0.114, -0.092);
    backShape.lineTo(0.108, 0.126);
    backShape.quadraticCurveTo(0, 0.144, -0.108, 0.126);
    backShape.lineTo(-0.114, -0.092);
    backShape.quadraticCurveTo(-0.072, -0.128, 0, -0.134);
    backShape.closePath();
    const backing = new THREE.Mesh(
      preparePbrGeo(new THREE.ShapeGeometry(backShape)),
      honeycombMat,
    );
    backing.position.z = -0.008;
    kGroup.add(backing);

    // Recessed structural horizontal carrier bars behind vertical slats
    for (const hy of [-0.044, 0.044]) {
      const hBar = new THREE.Mesh(new THREE.BoxGeometry(0.214, 0.013, 0.016), matteBlackMat);
      hBar.position.set(0, hy, 0.006);
      kGroup.add(hBar);
    }

    // Properly modelled beveled vertical sculpted kidney grille slats with dual chamfered aero blades
    for (let vIdx = 0; vIdx < 7; vIdx++) {
      const uSlat = (vIdx - 3) / 3; // -1 .. +1
      const sx = uSlat * 0.090;
      const archFactor = 1 - uSlat * uSlat * 0.24;
      const slatH = 0.208 + archFactor * 0.048;
      const slatZ = 0.018 + archFactor * 0.008;
      const slat = new THREE.Mesh(new THREE.CylinderGeometry(0.006, 0.006, slatH, 6, 1), glossBlackMat);
      slat.scale.set(0.85, 1, 2.4);
      slat.position.set(sx, 0.002, slatZ);
      kGroup.add(slat);
    }

    // Subtle recessed outer front bumper parking sensor (PDC) dot beside kidney
    const pdcPos = fasciaSurfaceAt(true, side * 0.39, 0.48);
    const pdcRing = new THREE.Mesh(new THREE.CylinderGeometry(0.010, 0.010, 0.006, 12), seamMat);
    pdcRing.rotation.x = Math.PI / 2;
    pdcRing.rotation.y = pdcPos.yaw;
    pdcRing.position.set(pdcPos.x, pdcPos.y, pdcPos.z + 0.001);
    chassis.add(pdcRing);

    if (side === -1) {
      const badge = new THREE.Mesh(
        new THREE.PlaneGeometry(0.084, 0.024),
        new THREE.MeshStandardMaterial({ map: textures.m4Badge, roughness: 0.24, metalness: 0.50 }),
      );
      badge.position.set(0.032, 0.078, 0.036);
      kGroup.add(badge);
    }
    chassis.add(kGroup);
  }

  // Compact recessed center license plate below the twin kidneys so kidneys & center bridge stay cleanly framed
  const platePos = fasciaSurfaceAt(true, 0, 0.340);
  const plateHolder = new THREE.Mesh(new THREE.BoxGeometry(0.264, 0.048, 0.012), glossBlackMat);
  plateHolder.position.set(0, 0.340, platePos.z + 0.002);
  plateHolder.rotation.x = -0.05;
  chassis.add(plateHolder);

  const frontPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.250, 0.040),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.38, metalness: 0.12 }),
  );
  frontPlate.position.set(0, 0.340, platePos.z + 0.009);
  frontPlate.rotation.x = -0.05;
  chassis.add(frontPlate);

  // Front Circular Motorsport Emblem Seated Flush & Framed on Sloped Hood Nose Crest (dark gasket + chrome bezel)
  const rU = 0.964;
  const rCenter = hoodTopAt(rU, 0.5);
  const rAhead = hoodTopAt(Math.min(1, rU + 0.03), 0.5);
  const rBehind = hoodTopAt(rU - 0.03, 0.5);
  const hoodSlopeVec = new THREE.Vector3(
    0,
    rAhead.y - rBehind.y,
    rAhead.z - rBehind.z,
  ).normalize();
  const hoodNormal = new THREE.Vector3(0, hoodSlopeVec.z, -hoodSlopeVec.y).normalize();

  const roundelGroup = new THREE.Group();
  roundelGroup.position.set(
    0,
    rCenter.y + hoodNormal.y * 0.0032,
    rCenter.z + hoodNormal.z * 0.0032,
  );
  roundelGroup.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), hoodNormal);

  const roundelGasket = new THREE.Mesh(
    new THREE.CylinderGeometry(0.054, 0.056, 0.0035, 36),
    matteBlackMat,
  );
  roundelGasket.rotation.x = Math.PI / 2;
  roundelGasket.position.z = -0.0015;
  roundelGroup.add(roundelGasket);

  const roundelBezel = new THREE.Mesh(
    new THREE.CylinderGeometry(0.050, 0.053, 0.0065, 36),
    exhaustChromeMat,
  );
  roundelBezel.rotation.x = Math.PI / 2;
  roundelGroup.add(roundelBezel);

  const roundelMesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.047, 36),
    new THREE.MeshStandardMaterial({
      map: textures.bmwRoundel,
      roughness: 0.20,
      metalness: 0.24,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  roundelMesh.position.z = 0.0044;
  roundelGroup.add(roundelMesh);
  chassis.add(roundelGroup);

  // === 10. Recessed Wrap-Around BMW Laserlight Headlights (Zero Green Bumper Poke-Through!) ===
  const headlightDrlMat = new THREE.MeshStandardMaterial({
    color: 0xf2f8ff,
    emissive: new THREE.Color(0xd2ebff),
    emissiveIntensity: 2.3,
    roughness: 0.08,
  });
  const headlightLensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(0xe0efff),
    emissiveIntensity: 1.7,
    roughness: 0.08,
  });
  const blueLaserMat = new THREE.MeshStandardMaterial({
    color: 0x1d4ed8,
    emissive: new THREE.Color(0x3b82f6),
    emissiveIntensity: 2.1,
  });
  const headlightOpticsMat = new THREE.MeshStandardMaterial({
    map: textures.headlightOpticsMap,
    normalMap: textures.headlightOpticsNormal,
    normalScale: new THREE.Vector2(1.0, 1.0),
    roughness: 0.24,
    metalness: 0.62,
  });
  const clearLensGlass = new THREE.MeshPhysicalMaterial({
    color: 0xf0f6ff,
    transparent: true,
    opacity: 0.22,
    roughness: 0.04,
    ior: 1.50,
    clearcoat: 0.80,
    clearcoatRoughness: 0.05,
    envMapIntensity: 0.72,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const headlightPointAt = (side: 1 | -1, u: number, v: number, push = 0) => {
    const xBase = side * lerp(0.365, 0.802, u);
    const { midY, halfH } = headlightBandAt(Math.abs(xBase));
    const y = midY + (v - 0.5) * 2 * halfH;
    const fp = fasciaSurfaceAt(true, xBase, y);
    return {
      x: fp.x,
      y,
      z: fp.z + push,
    };
  };

  const amberMarkerMat = new THREE.MeshStandardMaterial({
    color: 0xff8a14,
    emissive: new THREE.Color(0xff7700),
    emissiveIntensity: 1.4,
    roughness: 0.16,
  });

  const shroudMat = glossBlackMat.clone();
  shroudMat.side = THREE.DoubleSide;

  // Closed 3D perimeter shroud wall bridging recessed optics housing to outer glass lens (zero body gap!)
  const buildPerimeterShroud = (
    ptFn: (u: number, v: number, push: number) => { x: number; y: number; z: number },
    segsU: number,
    segsV: number,
    pushBack: number,
    pushFront: number,
    flipSides: boolean,
  ) => {
    const parts = [
      buildSurface(segsU, 2, (u, t) => ptFn(u, 0, lerp(pushBack, pushFront, t)), !flipSides),
      buildSurface(segsU, 2, (u, t) => ptFn(u, 1, lerp(pushBack, pushFront, t)), flipSides),
      buildSurface(segsV, 2, (v, t) => ptFn(0, v, lerp(pushBack, pushFront, t)), flipSides),
      buildSurface(segsV, 2, (v, t) => ptFn(1, v, lerp(pushBack, pushFront, t)), !flipSides),
    ];
    for (const pg of parts) {
      chassis.add(new THREE.Mesh(pg, shroudMat));
    }
  };

  for (const side of [-1, 1] as const) {
    // Dark recessed optics backing + sealed 3D perimeter housing bezel (zero green bleed at any angle!)
    const housingGeo = buildSurface(20, 8, (u, v) => headlightPointAt(side, u, v, -0.024), side === -1);
    chassis.add(new THREE.Mesh(housingGeo, headlightOpticsMat));
    buildPerimeterShroud((u, v, push) => headlightPointAt(side, u, v, push), 20, 8, -0.024, 0.004, side === -1);

    // Flush outer clear polycarbonate cover aligned cleanly with the surrounding fender/bumper surface
    const outerCoverGeo = buildSurface(20, 8, (u, v) => headlightPointAt(side, u, v, 0.004), side === -1);
    const coverMesh = new THREE.Mesh(outerCoverGeo, clearLensGlass);
    coverMesh.renderOrder = 3;
    chassis.add(coverMesh);

    // Outer corner US/JDM-spec amber LED sidemarker accent inside lens
    const amberPts = [
      headlightPointAt(side, 0.88, 0.25, -0.010),
      headlightPointAt(side, 0.96, 0.72, -0.010),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(amberPts), 6, 0.0055, 5, false), amberMarkerMat));

    for (const [u0, u1] of [[0.14, 0.48], [0.52, 0.86]]) {
      const drlPts = [
        headlightPointAt(side, u0, 0.82, -0.014),
        headlightPointAt(side, u0 + 0.03, 0.20, -0.010),
        headlightPointAt(side, u1 - 0.03, 0.20, -0.010),
        headlightPointAt(side, u1, 0.80, -0.014),
      ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
      chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(drlPts), 14, 0.008, 6, false), headlightDrlMat));

      const pLaser = headlightPointAt(side, (u0 + u1) * 0.5, 0.52, -0.018);
      const laser = new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 10), blueLaserMat);
      laser.scale.set(1.4, 0.42, 0.85);
      laser.position.set(pLaser.x, pLaser.y, pLaser.z);
      laser.rotation.y = side * 0.42;
      chassis.add(laser);

      const proj = new THREE.Mesh(new THREE.SphereGeometry(0.017, 12, 12), headlightLensMat);
      proj.position.set(pLaser.x - side * 0.004, pLaser.y + 0.003, pLaser.z - 0.006);
      chassis.add(proj);
    }
  }

  const makeHeadlightBeam = (x: number) => {
    const spot = new THREE.SpotLight(0xedf4ff, 0, 105, Math.PI * 0.21, 0.55, 1.3);
    spot.visible = false;
    spot.position.set(x, 0.65, 2.42);
    spot.target.position.set(x * 0.35, 0.02, 28);
    chassis.add(spot);
    chassis.add(spot.target);
    return spot;
  };
  const headlightBeamLeft = makeHeadlightBeam(0.60);
  const headlightBeamRight = makeHeadlightBeam(-0.60);

  // === 11. Solid Rear Carbon Lip Spoiler, Smoked OLED L-Blade Taillights, Diffuser & Double-Wall Quad Exhaust ===
  const spoilerGeo = buildThickLoftPanel(
    8,
    26,
    (u, v) => {
      const nx = (v - 0.5) * 2;
      const x = nx * 0.74;
      const z = -2.21 - u * 0.12 + nx * nx * 0.058;
      const baseTrunkY = 0.902 - nx * nx * 0.036;
      const lipRise = Math.pow(u, 1.40) * 0.048 * (1 - nx * nx * 0.24);
      return { x, y: baseTrunkY + lipRise, z };
    },
    0.018,
    0.35,
    1.2,
    (u) => lerp(0.016, 0.012, u),
  );
  const rearSpoiler = new THREE.Mesh(spoilerGeo, carbonMaterial);
  rearSpoiler.castShadow = true;
  chassis.add(rearSpoiler);

  const rrPos = fasciaSurfaceAt(false, 0, 0.765);
  const rearRoundel = new THREE.Mesh(
    new THREE.CircleGeometry(0.046, 26),
    new THREE.MeshStandardMaterial({
      map: textures.bmwRoundel,
      roughness: 0.18,
      metalness: 0.38,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  rearRoundel.rotation.y = Math.PI;
  rearRoundel.position.set(0, 0.765, rrPos.z - 0.008);
  chassis.add(rearRoundel);

  const rpPos = fasciaSurfaceAt(false, 0, 0.555);
  const rearPlateHolder = new THREE.Mesh(new THREE.BoxGeometry(0.356, 0.182, 0.016), glossBlackMat);
  rearPlateHolder.position.set(0, 0.555, rpPos.z - 0.006);
  chassis.add(rearPlateHolder);
  const plateMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.168),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.36, metalness: 0.14 }),
  );
  plateMesh.rotation.y = Math.PI;
  plateMesh.position.set(0, 0.555, rpPos.z - 0.016);
  chassis.add(plateMesh);

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0xcc1118,
    emissive: new THREE.Color(0xff111b),
    emissiveIntensity: 1.0,
    roughness: 0.12,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: new THREE.Color(0xff0a12),
    emissiveIntensity: 0.45,
    roughness: 0.10,
  });
  const reverseLightMat = new THREE.MeshStandardMaterial({
    color: 0xeef4ff,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.0,
    roughness: 0.12,
  });
  const taillightHousingMat = new THREE.MeshPhysicalMaterial({
    map: textures.taillightLensMap,
    normalMap: textures.taillightLensNormal,
    normalScale: new THREE.Vector2(0.85, 0.85),
    roughness: 0.16,
    metalness: 0.25,
    clearcoat: 1.0,
    clearcoatRoughness: 0.03,
  });
  const smokedLensGlass = new THREE.MeshPhysicalMaterial({
    color: 0x2a0508,
    transparent: true,
    opacity: 0.36,
    roughness: 0.028,
    clearcoat: 1.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const taillightPointAt = (side: 1 | -1, u: number, v: number, push = 0) => {
    const xBase = side * lerp(0.28, 0.84, u);
    const midY = lerp(0.752, 0.778, u);
    const halfH = lerp(0.034, 0.052, Math.pow(u, 0.85));
    const y = midY + (v - 0.5) * 2 * halfH;
    const rp = fasciaSurfaceAt(false, xBase, y);
    return { x: rp.x + side * push * 0.32, y, z: rp.z - push };
  };

  const rearReflectorMat = new THREE.MeshStandardMaterial({
    color: 0xb8141c,
    emissive: new THREE.Color(0x550408),
    emissiveIntensity: 0.45,
    roughness: 0.22,
    metalness: 0.25,
  });

  for (const side of [-1, 1] as const) {
    const tlHouseGeo = buildSurface(14, 4, (u, v) => taillightPointAt(side, u, v, 0.002), side === 1);
    chassis.add(new THREE.Mesh(tlHouseGeo, taillightHousingMat));
    buildPerimeterShroud((u, v, push) => taillightPointAt(side, u, v, push), 14, 4, 0.002, 0.020, side === 1);

    const tlLensGeo = buildSurface(14, 4, (u, v) => taillightPointAt(side, u, v, 0.020), side === 1);
    const tlLens = new THREE.Mesh(tlLensGeo, smokedLensGlass);
    tlLens.renderOrder = 3;
    chassis.add(tlLens);

    const ribbonPts = [
      taillightPointAt(side, 0.06, 0.55, 0.011),
      taillightPointAt(side, 0.35, 0.25, 0.011),
      taillightPointAt(side, 0.72, 0.28, 0.011),
      taillightPointAt(side, 0.94, 0.72, 0.011),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ribbonPts), 14, 0.012, 6, false), tailLightMat));

    // Secondary floating CSL-inspired laser-OLED fin inside upper taillight cavity
    const innerOledPts = [
      taillightPointAt(side, 0.14, 0.68, 0.013),
      taillightPointAt(side, 0.52, 0.50, 0.013),
      taillightPointAt(side, 0.88, 0.56, 0.013),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(innerOledPts), 10, 0.006, 5, false), tailLightMat));

    const brakePts = [
      taillightPointAt(side, 0.22, 0.78, 0.011),
      taillightPointAt(side, 0.84, 0.80, 0.011),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(brakePts), 8, 0.009, 6, false), brakeLightMat));

    const revPos = taillightPointAt(side, 0.16, 0.42, 0.011);
    const revBar = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.018, 0.012), reverseLightMat);
    revBar.position.set(revPos.x, revPos.y, revPos.z);
    revBar.rotation.y = side * -0.14;
    chassis.add(revBar);

    // Lower rear bumper vertical aero outlet + slim red safety reflector
    const rVentPos = fasciaSurfaceAt(false, side * 0.78, 0.42);
    const rVent = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.145, 0.016), glossBlackMat);
    rVent.position.set(rVentPos.x, rVentPos.y, rVentPos.z - 0.002);
    rVent.rotation.y = rVentPos.yaw;
    chassis.add(rVent);

    const refPos = fasciaSurfaceAt(false, side * 0.68, 0.30);
    const redReflector = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.018, 0.010), rearReflectorMat);
    redReflector.position.set(refPos.x, refPos.y, refPos.z - 0.003);
    redReflector.rotation.y = refPos.yaw;
    chassis.add(redReflector);
  }

  // Solid sculpted carbon rear diffuser tightly hugging lower rear fascia
  const diffZ = fasciaSurfaceAt(false, 0, 0.24).z;
  const diffShape = new THREE.Shape();
  diffShape.moveTo(-0.74, 0);
  diffShape.quadraticCurveTo(0, 0.044, 0.74, 0);
  diffShape.lineTo(0.70, 0.178);
  diffShape.quadraticCurveTo(0, 0.218, -0.70, 0.178);
  diffShape.closePath();
  const diffuserGeo = preparePbrGeo(
    new THREE.ExtrudeGeometry(diffShape, {
      depth: 0.16,
      bevelEnabled: true,
      bevelSize: 0.010,
      bevelThickness: 0.010,
      bevelSegments: 2,
    }),
  );
  const diffuser = new THREE.Mesh(diffuserGeo, carbonMaterial);
  diffuser.position.set(0, 0.176, diffZ + 0.018);
  chassis.add(diffuser);
  for (const fx of [-0.28, -0.095, 0.095, 0.28]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.150, 0.135), glossBlackMat);
    fin.position.set(fx, 0.244, diffZ + 0.032);
    chassis.add(fin);
  }

  // Seamless double-walled rolled M-Sport quad exhaust tips (normal-welded LatheGeometry, zero Z-fighting!) + soft flame plumes
  const exhaustPositions: THREE.Object3D[] = [];
  const exhaustFlames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.FrontSide,
  });

  // Soft 20-segment tapered exhaust flame plume with smooth RGBA fade (no harsh 8-sided cone!)
  const flameSegsR = 20;
  const flameProfile = [
    new THREE.Vector2(0.002, 0.0),
    new THREE.Vector2(0.026, 0.04),
    new THREE.Vector2(0.032, 0.10),
    new THREE.Vector2(0.022, 0.19),
    new THREE.Vector2(0.008, 0.27),
    new THREE.Vector2(0.0, 0.32),
  ];
  const flameGeo = new THREE.LatheGeometry(flameProfile, flameSegsR);
  flameGeo.rotateX(-Math.PI / 2);
  {
    const fPos = flameGeo.getAttribute('position');
    const fColors = new Float32Array(fPos.count * 4);
    for (let i = 0; i < fPos.count; i++) {
      const z = -fPos.getZ(i); // 0 at pipe exit -> 0.32 at plume tail
      const t = clamp(z / 0.32, 0, 1);
      const alpha = Math.sin(clamp(t * 1.15, 0, 1) * Math.PI * 0.5) * Math.pow(1 - t, 1.85);
      fColors[i * 4] = 1.0;
      fColors[i * 4 + 1] = lerp(0.76, 0.32, t);
      fColors[i * 4 + 2] = lerp(0.32, 0.06, t);
      fColors[i * 4 + 3] = alpha;
    }
    flameGeo.setAttribute('color', new THREE.BufferAttribute(fColors, 4));
  }

  // Seamless one-piece rolled-lip double-walled exhaust tip (Lathe axis Y -> rotated to -Z)
  const tipSegsR = 40;
  const tipProfile = [
    new THREE.Vector2(0.045, -0.062), // inner rear start tucked cleanly inside diffuser
    new THREE.Vector2(0.045, 0.068),  // outer cylindrical barrel
    new THREE.Vector2(0.0445, 0.075), // smooth rolled outer chamfer start
    new THREE.Vector2(0.0418, 0.079), // rounded tip apex
    new THREE.Vector2(0.0385, 0.075), // inner rolled bevel return
    new THREE.Vector2(0.0378, 0.018), // recessed inner wall
  ];
  const tipGeo = new THREE.LatheGeometry(tipProfile, tipSegsR);
  tipGeo.rotateX(-Math.PI / 2);
  tipGeo.computeVertexNormals();
  // Weld radial seam normals (i = 0 vs i = tipSegsR) for spotless uniform specular wrap
  {
    const nAttr = tipGeo.getAttribute('normal');
    const pStride = tipProfile.length;
    const seamOff = tipSegsR * pStride;
    for (let k = 0; k < pStride; k++) {
      const nx = nAttr.getX(k) + nAttr.getX(seamOff + k);
      const ny = nAttr.getY(k) + nAttr.getY(seamOff + k);
      const nz = nAttr.getZ(k) + nAttr.getZ(seamOff + k);
      const nLen = Math.hypot(nx, ny, nz) || 1;
      nAttr.setXYZ(k, nx / nLen, ny / nLen, nz / nLen);
      nAttr.setXYZ(seamOff + k, nx / nLen, ny / nLen, nz / nLen);
    }
    nAttr.needsUpdate = true;
  }
  preparePbrGeo(tipGeo, false);

  const exhaustInnerSootMat = new THREE.MeshStandardMaterial({
    color: 0x050608,
    roughness: 0.95,
    metalness: 0.0,
    envMapIntensity: 0.05,
  });

  for (const ex of [-0.54, -0.415, 0.415, 0.54]) {
    const exZ = fasciaSurfaceAt(false, ex, 0.245).z;

    const tipMesh = new THREE.Mesh(tipGeo, exhaustTipMat);
    tipMesh.position.set(ex, 0.245, exZ - 0.008);
    chassis.add(tipMesh);

    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.038, 28), exhaustInnerSootMat);
    hole.rotation.y = Math.PI;
    hole.position.set(ex, 0.245, exZ - 0.032);
    chassis.add(hole);

    const anchor = new THREE.Object3D();
    anchor.position.set(ex, 0.245, exZ - 0.088);
    chassis.add(anchor);
    exhaustPositions.push(anchor);

    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(ex, 0.245, exZ - 0.064);
    flame.visible = false;
    chassis.add(flame);
    exhaustFlames.push(flame);
  }

  // === 12. Precision-Aligned Staggered Forged 826M Mesh Wheels (Flush G82 Arch Fitment!) ===
  const fl = buildWheel(WHEEL_RADIUS, 0.264, 1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  fl.steerPivot.position.set(0.746, WHEEL_RADIUS, AXLE_F_Z);
  root.add(fl.steerPivot);

  const fr = buildWheel(WHEEL_RADIUS, 0.264, -1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  fr.steerPivot.position.set(-0.746, WHEEL_RADIUS, AXLE_F_Z);
  root.add(fr.steerPivot);

  const rl = buildWheel(WHEEL_RADIUS, 0.300, 1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  rl.steerPivot.position.set(0.776, WHEEL_RADIUS, AXLE_R_Z);
  root.add(rl.steerPivot);

  const rr = buildWheel(WHEEL_RADIUS, 0.300, -1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  rr.steerPivot.position.set(-0.776, WHEEL_RADIUS, AXLE_R_Z);
  root.add(rr.steerPivot);

  // Soft Grounded Contact Shadow directly beneath tires & rocker skirts
  const shadowGeo = new THREE.PlaneGeometry(2.58, 5.48);
  shadowGeo.rotateX(-Math.PI / 2);
  const contactShadowMesh = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.84,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
    }),
  );
  contactShadowMesh.position.set(0, 0.014, 0);
  root.add(contactShadowMesh);

  // Localized per-wheel contact AO ovals hugging each tire contact patch on asphalt
  const tireAoGeo = new THREE.PlaneGeometry(0.34, 0.70);
  tireAoGeo.rotateX(-Math.PI / 2);
  const tireAoMat = new THREE.MeshBasicMaterial({
    map: textures.contactShadow,
    transparent: true,
    opacity: 0.78,
    depthWrite: false,
    polygonOffset: true,
    polygonOffsetFactor: -3,
  });
  const tireAoDiscs: THREE.Object3D[] = [];
  for (const w of [fl, fr, rl, rr]) {
    const aoDisc = new THREE.Mesh(tireAoGeo, tireAoMat);
    aoDisc.position.set(0, -WHEEL_RADIUS + 0.008, 0);
    w.steerPivot.add(aoDisc);
    tireAoDiscs.push(aoDisc);
  }

  // === 13. Zero-Visual-Change Static Draw-Call Batching ===
  const excludedSet = new Set<THREE.Object3D>([steeringWheel, ...exhaustFlames, ...tireAoDiscs]);
  const isExcludedOrDescendant = (obj: THREE.Object3D): boolean => {
    let cur: THREE.Object3D | null = obj;
    while (cur) {
      if (excludedSet.has(cur)) return true;
      cur = cur.parent;
    }
    return false;
  };

  const batchStaticContainer = (container: THREE.Object3D, skipChildren?: Set<THREE.Object3D>) => {
    container.updateMatrixWorld(true);
    const invRoot = new THREE.Matrix4().copy(container.matrixWorld).invert();
    const groups = new Map<
      string,
      {
        material: THREE.Material;
        castShadow: boolean;
        receiveShadow: boolean;
        meshes: THREE.Mesh[];
      }
    >();

    const collect = (node: THREE.Object3D) => {
      if (node !== container) {
        if (skipChildren?.has(node) || excludedSet.has(node)) return;
        if ((node as THREE.Mesh).isMesh) {
          const mesh = node as THREE.Mesh;
          if (!Array.isArray(mesh.material) && mesh.geometry) {
            const key = `${mesh.material.uuid}|${mesh.castShadow ? 1 : 0}|${mesh.receiveShadow ? 1 : 0}`;
            let bucket = groups.get(key);
            if (!bucket) {
              bucket = {
                material: mesh.material,
                castShadow: mesh.castShadow,
                receiveShadow: mesh.receiveShadow,
                meshes: [],
              };
              groups.set(key, bucket);
            }
            bucket.meshes.push(mesh);
          }
          return;
        }
      }
      for (const ch of [...node.children]) collect(ch);
    };
    collect(container);

    const relMat = new THREE.Matrix4();
    const normMat = new THREE.Matrix3();

    for (const bucket of groups.values()) {
      if (bucket.meshes.length < 2) continue;

      let totalVerts = 0;
      let hasTangent = true;
      let hasUv1 = true;
      const prepped: THREE.BufferGeometry[] = [];

      for (const mesh of bucket.meshes) {
        const g = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
        const pos = g.getAttribute('position') as THREE.BufferAttribute;
        if (!pos) {
          g.dispose();
          continue;
        }
        relMat.multiplyMatrices(invRoot, mesh.matrixWorld);
        normMat.getNormalMatrix(relMat);
        g.applyMatrix4(relMat);
        if (!g.getAttribute('normal')) g.computeVertexNormals();
        if (!g.getAttribute('uv')) {
          g.setAttribute('uv', new THREE.Float32BufferAttribute(new Float32Array(pos.count * 2), 2));
        }
        if (!g.getAttribute('tangent')) hasTangent = false;
        if (!g.getAttribute('uv1')) hasUv1 = false;
        totalVerts += pos.count;
        prepped.push(g);
      }

      if (prepped.length < 2 || totalVerts === 0) {
        for (const g of prepped) g.dispose();
        continue;
      }

      const positions = new Float32Array(totalVerts * 3);
      const normals = new Float32Array(totalVerts * 3);
      const uvs = new Float32Array(totalVerts * 2);
      const uv1s = hasUv1 ? new Float32Array(totalVerts * 2) : null;
      const tangents = hasTangent ? new Float32Array(totalVerts * 4) : null;

      let vOff = 0;
      for (const g of prepped) {
        const p = g.getAttribute('position') as THREE.BufferAttribute;
        const n = g.getAttribute('normal') as THREE.BufferAttribute;
        const u = g.getAttribute('uv') as THREE.BufferAttribute;
        const count = p.count;
        positions.set(p.array as Float32Array, vOff * 3);
        normals.set(n.array as Float32Array, vOff * 3);
        uvs.set(u.array as Float32Array, vOff * 2);
        if (uv1s) {
          const u1 = g.getAttribute('uv1') as THREE.BufferAttribute;
          uv1s.set(u1.array as Float32Array, vOff * 2);
        }
        if (tangents) {
          const t = g.getAttribute('tangent') as THREE.BufferAttribute;
          tangents.set(t.array as Float32Array, vOff * 4);
        }
        vOff += count;
        g.dispose();
      }

      const merged = new THREE.BufferGeometry();
      merged.setAttribute('position', new THREE.BufferAttribute(positions, 3));
      merged.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
      merged.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      if (uv1s) merged.setAttribute('uv1', new THREE.BufferAttribute(uv1s, 2));
      if (tangents) merged.setAttribute('tangent', new THREE.BufferAttribute(tangents, 4));
      merged.computeBoundingSphere();
      merged.computeBoundingBox();

      const mergedMesh = new THREE.Mesh(merged, bucket.material);
      mergedMesh.castShadow = bucket.castShadow;
      mergedMesh.receiveShadow = bucket.receiveShadow;
      container.add(mergedMesh);

      for (const oldMesh of bucket.meshes) {
        if (!isExcludedOrDescendant(oldMesh)) {
          oldMesh.parent?.remove(oldMesh);
        }
      }
    }
  };

  for (const w of [fl, fr, rl, rr]) {
    batchStaticContainer(w.spinGroup);
    batchStaticContainer(w.steerPivot, new Set([w.spinGroup, w.worldAnchor]));
  }
  batchStaticContainer(chassis);

  let currentHeadlightsOn = false;
  let lastBraking = -1;
  let lastReversing: boolean | null = null;
  let lastBrakeHeat = -1;
  let lastExhaustFlame = -1;
  let lastWet = -1;

  return {
    root,
    chassis,
    steeringWheel,
    wheels: { fl, fr, rl, rr },
    exhaustPositions,
    exhaustFlames,
    brakeLightMat,
    tailLightMat,
    reverseLightMat,
    headlightBeamLeft,
    headlightBeamRight,
    headlightLensMat,
    headlightDrlMat,
    paintMaterials,
    glassMaterial,
    windshieldMaterial,
    carbonMaterial,
    contactShadowMesh,
    wheelRadius: WHEEL_RADIUS,
    setHeadlights: (on: boolean) => {
      if (currentHeadlightsOn === on) return;
      currentHeadlightsOn = on;
      lastBraking = -1;
      headlightBeamLeft.visible = on;
      headlightBeamRight.visible = on;
      headlightBeamLeft.intensity = on ? 68 : 0;
      headlightBeamRight.intensity = on ? 68 : 0;
      headlightDrlMat.emissiveIntensity = on ? 4.0 : 2.2;
      headlightLensMat.emissiveIntensity = on ? 3.8 : 1.0;
      tailLightMat.emissiveIntensity = on ? 2.4 : 1.0;
    },
    setBraking: (braking: number) => {
      if (Math.abs(braking - lastBraking) <= 0.005) return;
      lastBraking = braking;
      brakeLightMat.emissiveIntensity = (currentHeadlightsOn ? 1.0 : 0.45) + braking * 4.2;
      tailLightMat.emissiveIntensity = (currentHeadlightsOn ? 2.4 : 1.0) + braking * 2.2;
    },
    setReversing: (reversing: boolean) => {
      if (lastReversing === reversing) return;
      lastReversing = reversing;
      reverseLightMat.emissiveIntensity = reversing ? 3.6 : 0.0;
    },
    setBrakeHeat: (heat: number) => {
      const clamped = clamp(heat, 0, 1);
      if (Math.abs(clamped - lastBrakeHeat) <= 0.005) return;
      lastBrakeHeat = clamped;
      const intensity = clamped * 2.6;
      fl.brakeDiscMat.emissiveIntensity = intensity;
      fr.brakeDiscMat.emissiveIntensity = intensity;
      rl.brakeDiscMat.emissiveIntensity = intensity * 0.7;
      rr.brakeDiscMat.emissiveIntensity = intensity * 0.7;
    },
    setExhaustFlame: (intensity: number) => {
      const clamped = clamp(intensity, 0, 1);
      if (Math.abs(clamped - lastExhaustFlame) <= 0.005) return;
      lastExhaustFlame = clamped;
      flameMat.opacity = clamped * 0.62;
      const show = clamped > 0.02;
      const scale = 0.55 + clamped * 0.95;
      for (const f of exhaustFlames) {
        f.visible = show;
        f.scale.set(0.82 + clamped * 0.28, 0.82 + clamped * 0.28, scale);
      }
    },
    setWetness: (wet: number) => {
      const w = clamp(wet, 0, 1);
      if (Math.abs(w - lastWet) <= 0.005) return;
      lastWet = w;
      for (const m of paintMaterials) {
        m.clearcoatRoughness = 0.055 - w * 0.032;
        m.envMapIntensity = 0.78 + w * 0.20;
      }
      carbonMaterial.clearcoatRoughness = 0.12 - w * 0.06;
    },
    dispose: () => {
      const geos = new Set<THREE.BufferGeometry>();
      const mats = new Set<THREE.Material>();
      root.traverse((obj) => {
        if ((obj as THREE.Mesh).isMesh) {
          const m = obj as THREE.Mesh;
          if (m.geometry) geos.add(m.geometry);
          if (Array.isArray(m.material)) {
            for (const mat of m.material) mats.add(mat);
          } else if (m.material) {
            mats.add(m.material);
          }
        }
      });
      for (const g of geos) g.dispose();
      for (const mat of mats) mat.dispose();
    },
  };
}
