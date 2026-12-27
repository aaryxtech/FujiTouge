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
  carbonMaterial: THREE.MeshPhysicalMaterial;
  contactShadowMesh: THREE.Mesh;
  wheelRadius: number;
  setHeadlights: (on: boolean) => void;
  setBraking: (braking: number) => void;
  setReversing: (reversing: boolean) => void;
  setBrakeHeat: (heat: number) => void;
  setExhaustFlame: (intensity: number) => void;
  setWetness: (wet: number) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// === Shared G82 BMW M4 Competition Coupe Proportions (4.79m L × 1.89m W × 1.39m H, 2.86m WB) ===
const WHEEL_RADIUS = 0.345;
const ARCH_RADIUS = 0.394;
const AXLE_F_Z = 1.43;
const AXLE_R_Z = -1.43;
const Z_MIN = -2.36;
const Z_MAX = 2.40;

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

function bodyHalfWidthAt(z: number): number {
  const base = 0.905;
  const frontFlare = Math.exp(-(((z - AXLE_F_Z) / 0.54) ** 2)) * 0.088;
  const rearFlare = Math.exp(-(((z - AXLE_R_Z) / 0.62) ** 2)) * 0.132;
  const waist = Math.exp(-((z / 0.72) ** 2)) * 0.044;

  const fT = smoothstep(1.66, Z_MAX, z);
  const frontRound = fT * fT * 0.28 + Math.pow(fT, 4.5) * 0.22;

  const rT = smoothstep(-1.70, Z_MIN, z);
  const rearRound = rT * rT * 0.24 + Math.pow(rT, 4.5) * 0.19;

  return Math.max(0.38, base + frontFlare + rearFlare - waist - frontRound - rearRound);
}

function bodyBeltYAt(z: number): number {
  if (z >= 0.72) {
    const t = smoothstep(0.72, 2.38, z);
    return 0.885 - t * 0.145 - Math.pow(t, 2.45) * 0.145;
  }
  if (z <= -1.02) {
    const kick = Math.exp(-(((z + 1.48) / 0.66) ** 2)) * 0.072;
    const tailDrop = smoothstep(-1.54, Z_MIN, z) * 0.082;
    return 0.895 + kick - tailDrop;
  }
  return 0.885 + smoothstep(0.72, -1.02, z) * 0.01;
}

function bodyBottomYAt(z: number): number {
  let y = 0.128;
  const dF = Math.abs(z - AXLE_F_Z);
  const dR = Math.abs(z - AXLE_R_Z);
  if (dF < ARCH_RADIUS) {
    y = Math.max(y, WHEEL_RADIUS + Math.sqrt(Math.max(0, ARCH_RADIUS * ARCH_RADIUS - dF * dF)) * 0.99);
  }
  if (dR < ARCH_RADIUS) {
    y = Math.max(y, WHEEL_RADIUS + Math.sqrt(Math.max(0, ARCH_RADIUS * ARCH_RADIUS - dR * dR)) * 0.99);
  }
  if (z < -1.94) {
    y = Math.max(y, 0.175 + smoothstep(-1.94, Z_MIN, z) * 0.105);
  }
  return y;
}

function sideSurfaceX(z: number, y: number): number {
  const halfW = bodyHalfWidthAt(z);
  const beltY = bodyBeltYAt(z);
  const botY = bodyBottomYAt(z);
  const v = clamp((y - botY) / Math.max(0.06, beltY - botY), 0, 1);

  const crown = Math.sin(v * Math.PI * 0.86) * 0.068;
  const shoulderIn = v > 0.70 ? Math.pow((v - 0.70) / 0.30, 1.75) * 0.138 : 0;
  const lowerUndercut = v < 0.28 ? Math.pow((0.28 - v) / 0.28, 1.55) * 0.052 : 0;

  const inMid = smoothstep(-1.72, -1.16, z) * (1 - smoothstep(1.12, 1.72, z));
  const crease = Math.exp(-(((v - 0.56) / 0.075) ** 2)) * 0.025 * inMid;
  const lowerScoop = Math.exp(-(((v - 0.22) / 0.07) ** 2)) * -0.018 * inMid;

  const fLip = Math.exp(-(((z - AXLE_F_Z) / 0.42) ** 2)) * smoothstep(0.0, 0.28, 1 - v) * 0.032;
  const rLip = Math.exp(-(((z - AXLE_R_Z) / 0.46) ** 2)) * smoothstep(0.0, 0.28, 1 - v) * 0.042;

  const noseCurve = smoothstep(2.04, Z_MAX, z) * (1 - v) * 0.02;
  const tailCurve = smoothstep(-2.02, Z_MIN, z) * (1 - v) * 0.018;

  return Math.max(
    0.02,
    halfW + crown + crease + lowerScoop + fLip + rLip - shoulderIn - lowerUndercut - noseCurve - tailCurve,
  );
}

// Compute outward surface tilt (for flush mounting handles, gills & badges along curved flanks)
function sideSurfaceSlope(z: number, y: number) {
  const eps = 0.02;
  const dxDz = (sideSurfaceX(z + eps, y) - sideSurfaceX(z - eps, y)) / (2 * eps);
  const dxDy = (sideSurfaceX(z, y + eps) - sideSurfaceX(z, y - eps)) / (2 * eps);
  return { dxDz, dxDy };
}

// Single-source-of-truth front & rear fascia surface boundary and depth function
function fasciaTopY(isFront: boolean, absNx: number): number {
  return isFront
    ? bodyBeltYAt(Z_MAX) + 0.008 - absNx * absNx * 0.048
    : bodyBeltYAt(Z_MIN) + 0.024 - absNx * absNx * 0.038;
}

function fasciaBotY(isFront: boolean, absNx: number): number {
  return isFront
    ? 0.132 + absNx * absNx * 0.010
    : 0.188 + absNx * absNx * 0.056;
}

function fasciaZAt(isFront: boolean, nx: number, y: number): number {
  const baseZ = isFront ? Z_MAX : Z_MIN;
  const dir = isFront ? 1 : -1;
  const absX = Math.abs(nx);
  const topY = fasciaTopY(isFront, absX);
  const botY = fasciaBotY(isFront, absX);
  const u = clamp((y - botY) / Math.max(0.05, topY - botY), 0, 1);
  const wrapBack = Math.pow(absX, 2.2) * (isFront ? 0.28 : 0.21);
  const verticalCurve = Math.sin(u * Math.PI) * (isFront ? 0.042 : 0.028) - u * u * (isFront ? 0.044 : 0.020);
  return baseZ + dir * (verticalCurve - wrapBack);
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

// Seamless sculpted side shell matching front & rear corner curves exactly
function buildWrapSideShell(side: 1 | -1): THREE.BufferGeometry {
  return buildSurface(
    84,
    22,
    (u, v) => {
      const z = Z_MIN + u * (Z_MAX - Z_MIN);
      const beltY = bodyBeltYAt(z);
      const botY = bodyBottomYAt(z);
      const y = botY + v * Math.max(0.06, beltY - botY);
      return { x: side * sideSurfaceX(z, y), y, z };
    },
    side === 1,
    1.8,
    0.85,
  );
}

// Front/rear fascia matching sideShell boundary edges cleanly (zero protruding lips!)
function buildEndFascia(isFront: boolean): THREE.BufferGeometry {
  const refZ = isFront ? Z_MAX - 0.04 : Z_MIN + 0.04;
  return buildSurface(
    20,
    44,
    (u, v) => {
      const nx = (v - 0.5) * 2;
      const absX = Math.abs(nx);
      const topY = fasciaTopY(isFront, absX);
      const botY = fasciaBotY(isFront, absX);
      const y = botY + u * (topY - botY);
      const maxX = sideSurfaceX(refZ, y) * 1.001;
      const x = nx * maxX;
      const z = fasciaZAt(isFront, nx, y);
      return { x, y, z };
    },
    isFront,
    0.6,
    1.0,
  );
}

// Lofted flat stamped automotive pillar / trim ribbon
function buildRibbonPillar(
  spine: THREE.CatmullRomCurve3,
  halfWidthStart: number,
  halfWidthEnd: number,
  outNormal: THREE.Vector3,
  segs = 16,
  archHeight = 0.014,
): THREE.BufferGeometry {
  const p0 = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const across = new THREE.Vector3();
  const norm = outNormal.clone().normalize();
  return buildSurface(
    segs,
    4,
    (u, v) => {
      spine.getPointAt(u, p0);
      spine.getTangentAt(u, tang).normalize();
      across.crossVectors(tang, norm).normalize();
      const hw = THREE.MathUtils.lerp(halfWidthStart, halfWidthEnd, u);
      const off = (v - 0.5) * 2 * hw;
      const arch = Math.sin(v * Math.PI) * archHeight;
      return {
        x: p0.x + across.x * off + norm.x * arch,
        y: p0.y + across.y * off + norm.y * arch,
        z: p0.z + across.z * off + norm.z * arch,
      };
    },
    true,
    0.6,
    0.25,
  );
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

  // 1. Tire Tread Crown Band (open-ended cylinder with crown bulge so tread UVs wrap cleanly around circumference!)
  const treadSegsRadial = 56;
  const treadSegsW = 6;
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
      const x = THREE.MathUtils.lerp(-hw, hw, v);
      // Realistic rounded shoulder transition meeting sidewall ring flush at r = radius - 0.018
      const sNorm = Math.abs(v - 0.5) * 2;
      const shoulderDrop = Math.pow(sNorm, 3.8) * 0.022;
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
  preparePbrGeo(treadGeo, true);
  const treadMesh = new THREE.Mesh(treadGeo, tireTreadMat);
  treadMesh.castShadow = true;
  treadMesh.receiveShadow = true;
  spinGroup.add(treadMesh);

  // 2. Sculpted Outer & Inner Tire Sidewall Rings with embossed MICHELIN PILOT SPORT 4S lettering!
  const buildSidewallRing = (xSign: 1 | -1) => {
    const innerR = rimR - 0.008;
    const outerR = radius - 0.022;
    const ringGeo = new THREE.RingGeometry(innerR, outerR, 56, 3);
    // Bulge sidewall gently outward for realistic pneumatic tire profile
    const pos = ringGeo.getAttribute('position');
    const uv = ringGeo.getAttribute('uv');
    for (let k = 0; k < pos.count; k++) {
      const px = pos.getX(k);
      const py = pos.getY(k);
      const r = Math.hypot(px, py);
      const t = clamp((r - innerR) / (outerR - innerR), 0, 1);
      const bulge = Math.sin(t * Math.PI) * 0.011;
      pos.setZ(k, bulge);
      // Map normalized disc coordinates cleanly to 0..1 sidewall texture
      const maxD = radius;
      uv.setXY(k, 0.5 + (px / (maxD * 2)), 0.5 + (py / (maxD * 2)));
    }
    ringGeo.rotateY(xSign > 0 ? Math.PI / 2 : -Math.PI / 2);
    ringGeo.computeVertexNormals();
    preparePbrGeo(ringGeo, true);
    const mesh = new THREE.Mesh(ringGeo, tireSidewallMat);
    mesh.position.x = xSign * hw;
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  };
  spinGroup.add(buildSidewallRing(1));
  spinGroup.add(buildSidewallRing(-1));

  // 3. Forged Outer Rim Lip, Bead Seat & Deep Inner Barrel
  const lipGeo = new THREE.TorusGeometry(rimR, 0.013, 14, 52);
  lipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(lipGeo, spokeMat);
  outerLip.position.x = side * (hw - 0.012);
  spinGroup.add(outerLip);

  const innerLip = new THREE.Mesh(lipGeo, spokeMat);
  innerLip.position.x = -side * (hw - 0.014);
  spinGroup.add(innerLip);

  const innerBarrelGeo = new THREE.CylinderGeometry(rimR - 0.008, rimR - 0.008, width * 0.90, 44, 1, true);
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

  // 4. Forged 826M Concave Woven Y-Spoke Mesh (5 primary pairs splitting into 20 angled tips)
  const makeSpokeBar = (
    r0: number,
    a0: number,
    r1: number,
    a1: number,
    x0: number,
    x1: number,
    thick: number,
    edge = false,
  ) => {
    const pStart = new THREE.Vector3(x0, Math.cos(a0) * r0, Math.sin(a0) * r0);
    const pEnd = new THREE.Vector3(x1, Math.cos(a1) * r1, Math.sin(a1) * r1);
    const dir = new THREE.Vector3().subVectors(pEnd, pStart);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(thick * 1.15, len, thick), spokeMat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    mesh.castShadow = true;
    spinGroup.add(mesh);

    if (edge) {
      const gleam = new THREE.Mesh(new THREE.BoxGeometry(thick * 0.32, len * 0.94, thick * 0.44), sheenMat);
      gleam.position.copy(mid);
      gleam.position.x += side * thick * 0.54;
      gleam.quaternion.copy(mesh.quaternion);
      spinGroup.add(gleam);
    }
  };

  for (let i = 0; i < 5; i++) {
    const baseAngle = (i / 5) * Math.PI * 2;
    const xHub = side * (hw - 0.068);
    const xMid = side * (hw - 0.042);
    const xRim = side * (hw - 0.018);
    for (const sideFork of [-1, 1]) {
      const aRoot = baseAngle + sideFork * 0.14;
      const aSplit = baseAngle + sideFork * 0.25;
      makeSpokeBar(0.056, aRoot, rimR * 0.58, aSplit, xHub, xMid, 0.0145, true);
      makeSpokeBar(rimR * 0.56, aSplit, rimR - 0.01, aSplit + 0.165, xMid, xRim, 0.0115, false);
      makeSpokeBar(rimR * 0.56, aSplit, rimR - 0.01, aSplit - 0.165, xMid, xRim, 0.0115, true);
    }

    // 5 recessed lug bolts
    const lugAngle = baseAngle + Math.PI / 5;
    const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.0085, 0.0085, 0.022, 8), lugMat);
    lug.rotation.z = Math.PI / 2;
    lug.position.set(side * (hw - 0.056), Math.cos(lugAngle) * 0.048, Math.sin(lugAngle) * 0.048);
    spinGroup.add(lug);
  }

  // Center hub & BMW roundel center cap centered cleanly flush on the concave hub
  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.076, 0.058, 28), spokeMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.x = side * (hw - 0.068);
  spinGroup.add(hub);

  const capGeo = new THREE.CircleGeometry(0.032, 28);
  capGeo.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
  const cap = new THREE.Mesh(
    capGeo,
    new THREE.MeshStandardMaterial({ map: textures.bmwRoundel, roughness: 0.16, metalness: 0.40 }),
  );
  cap.position.x = side * (hw - 0.038);
  spinGroup.add(cap);

  // Valve stem detail on rim edge
  const valve = new THREE.Mesh(new THREE.CylinderGeometry(0.003, 0.003, 0.016, 8), lugMat);
  valve.position.set(side * (hw - 0.022), rimR - 0.02, 0);
  spinGroup.add(valve);

  // 5. Cross-Drilled M Compound Carbon-Ceramic Brake Rotor (with normal & roughness maps!)
  const brakeDiscMat = new THREE.MeshStandardMaterial({
    map: textures.brakeDiscMap,
    normalMap: textures.brakeDiscNormal,
    normalScale: new THREE.Vector2(1.1, 1.1),
    roughnessMap: textures.brakeDiscRoughness,
    bumpMap: textures.brakeDiscBump,
    bumpScale: 0.007,
    roughness: 0.36,
    metalness: 0.90,
    emissive: new THREE.Color(0xff4400),
    emissiveIntensity: 0,
  });
  const discGeo = new THREE.CylinderGeometry(rimR * 0.84, rimR * 0.84, 0.028, 40);
  discGeo.rotateZ(Math.PI / 2);
  const disc = new THREE.Mesh(discGeo, brakeDiscMat);
  disc.position.x = side * (hw - 0.118);
  spinGroup.add(disc);

  // Inner rotor hat mounting cleanly behind disc
  const hatGeo = new THREE.CylinderGeometry(0.095, 0.102, 0.068, 24);
  hatGeo.rotateZ(Math.PI / 2);
  const hat = new THREE.Mesh(
    hatGeo,
    new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.42, metalness: 0.85 }),
  );
  hat.position.x = side * (hw - 0.138);
  spinGroup.add(hat);

  // 6. Sculpted M Carbon-Ceramic Gold/Bronze 6-Piston Caliper hugging outer rotor edge with zero clipping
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

  // 7. Visible Steering Knuckle & Control Arm Linkage (connects hub back into arch wall!)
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

  // === Hero Studio-Grade Multi-Map PBR Paint: Isle of Man Green Metallic (4K Flake Albedo + Clearcoat Normal!) ===
  const bodyGreenMat = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: textures.paintAlbedoMap,
    normalMap: textures.paintNormalMap,
    normalScale: new THREE.Vector2(0.18, 0.18),
    clearcoatNormalMap: textures.paintClearcoatNormalMap,
    clearcoatNormalScale: new THREE.Vector2(0.09, 0.09),
    roughnessMap: textures.paintRoughnessMap,
    metalnessMap: textures.paintMetalnessMap,
    aoMap: textures.paintAoMap,
    aoMapIntensity: 0.52,
    metalness: 0.88,
    roughness: 0.88, // Multiplied by paintRoughnessMap (~0.18 -> ~0.16 effective)
    clearcoat: 1.0,
    clearcoatRoughness: 0.032,
    iridescence: 0.16,
    iridescenceIOR: 1.32,
    iridescenceThicknessMinimum: 120,
    iridescenceThicknessMaximum: 320,
    envMapIntensity: 1.48,
  });

  // === High-Res 2×2 Twill Carbon Fiber PBR ===
  const carbonMaterial = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    map: textures.carbonMap,
    normalMap: textures.carbonNormalMap,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: textures.carbonRoughnessMap,
    aoMap: textures.carbonAoMap,
    aoMapIntensity: 0.68,
    bumpMap: textures.carbonBumpMap,
    bumpScale: 0.003,
    metalness: 0.34,
    roughness: 0.72,
    clearcoat: 1.0,
    clearcoatRoughness: 0.032,
    envMapIntensity: 1.18,
  });

  const matteBlackMat = new THREE.MeshStandardMaterial({
    color: 0x0b0e12,
    roughness: 0.76,
    metalness: 0.16,
  });

  const honeycombMat = new THREE.MeshStandardMaterial({
    map: textures.honeycombMap,
    normalMap: textures.honeycombNormal,
    normalScale: new THREE.Vector2(1.6, 1.6),
    roughnessMap: textures.honeycombRoughness,
    color: 0xffffff,
    roughness: 0.85,
    metalness: 0.32,
  });

  const glossBlackMat = new THREE.MeshPhysicalMaterial({
    color: 0x090b0f,
    roughness: 0.09,
    metalness: 0.82,
    clearcoat: 1.0,
    clearcoatRoughness: 0.028,
    envMapIntensity: 1.32,
  });

  const seamMat = new THREE.MeshStandardMaterial({
    color: 0x040b08,
    roughness: 0.94,
    metalness: 0.06,
  });

  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x0d171e,
    metalness: 0.08,
    roughness: 0.028,
    ior: 1.52,
    clearcoat: 1.0,
    clearcoatRoughness: 0.018,
    transparent: true,
    opacity: 0.42,
    envMapIntensity: 1.72,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const exhaustChromeMat = new THREE.MeshPhysicalMaterial({
    color: 0x8a94a3,
    map: textures.brushedMetalMap,
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.28, 0.28),
    roughnessMap: textures.brushedMetalRoughness,
    metalness: 0.96,
    roughness: 0.55,
    anisotropy: 0.65,
    envMapIntensity: 1.38,
  });

  // Shared forged wheel materials (zero duplicate materials across 4 wheels!)
  const wheelSpokeMat = new THREE.MeshPhysicalMaterial({
    color: 0x151920,
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.18, 0.18),
    roughnessMap: textures.brushedMetalRoughness,
    roughness: 0.52,
    metalness: 0.94,
    clearcoat: 0.4,
    clearcoatRoughness: 0.20,
    envMapIntensity: 1.25,
  });
  const wheelSheenMat = new THREE.MeshPhysicalMaterial({
    color: 0x929ca9,
    map: textures.brushedMetalMap,
    normalMap: textures.brushedMetalNormal,
    normalScale: new THREE.Vector2(0.22, 0.22),
    roughness: 0.20,
    metalness: 0.95,
    anisotropy: 0.7,
    envMapIntensity: 1.38,
  });
  const lugMat = new THREE.MeshStandardMaterial({ color: 0xc2cad6, roughness: 0.24, metalness: 0.95 });
  const tireTreadMat = new THREE.MeshStandardMaterial({
    color: 0xd4d8de,
    map: textures.tireTreadMap,
    normalMap: textures.tireTreadNormal,
    normalScale: new THREE.Vector2(1.4, 1.4),
    roughnessMap: textures.tireTreadRoughness,
    roughness: 0.95,
    metalness: 0.03,
  });
  const tireSidewallMat = new THREE.MeshStandardMaterial({
    color: 0xd0d4da,
    map: textures.tireSidewallMap,
    normalMap: textures.tireSidewallNormal,
    normalScale: new THREE.Vector2(1.15, 1.15),
    roughness: 0.88,
    metalness: 0.03,
  });
  const caliperMat = new THREE.MeshPhysicalMaterial({
    color: 0xdca428,
    roughness: 0.19,
    metalness: 0.74,
    clearcoat: 0.96,
    clearcoatRoughness: 0.07,
  });

  const paintMaterials = [bodyGreenMat];

  // === 1. Sealed Underbody, Full-Width Wheel Arch Liners & Symmetric Gloss-Black Side Skirts ===
  const floorPan = new THREE.Mesh(new THREE.BoxGeometry(1.66, 0.08, 4.24), matteBlackMat);
  floorPan.position.set(0, 0.145, 0.0);
  floorPan.castShadow = true;
  floorPan.receiveShadow = true;
  chassis.add(floorPan);

  const innerTub = new THREE.Mesh(
    new THREE.BoxGeometry(1.38, 0.52, 3.76),
    new THREE.MeshStandardMaterial({ color: 0x090b0e, roughness: 0.94 }),
  );
  innerTub.position.set(0, 0.44, 0.0);
  chassis.add(innerTub);

  // Full-depth wheel-arch liners sealing from inner tub wall right out to outer fender lip!
  for (const [wz, innerX, outerX] of [
    [AXLE_F_Z, 0.52, 0.99],
    [AXLE_R_Z, 0.52, 1.035],
  ] as const) {
    const linerLen = outerX - innerX;
    const midX = (innerX + outerX) * 0.5;
    const linerGeo = new THREE.CylinderGeometry(
      ARCH_RADIUS - 0.005,
      ARCH_RADIUS - 0.005,
      linerLen,
      36,
      1,
      true,
      0,
      Math.PI,
    );
    linerGeo.rotateZ(Math.PI / 2);
    const linerMat = new THREE.MeshStandardMaterial({
      color: 0x07080b,
      roughness: 0.96,
      side: THREE.BackSide,
    });
    const backWallGeo = new THREE.CircleGeometry(ARCH_RADIUS - 0.004, 28, 0, Math.PI);
    const backWallMat = new THREE.MeshStandardMaterial({ color: 0x060709, roughness: 0.98 });
    const lowerBackGeo = new THREE.PlaneGeometry((ARCH_RADIUS - 0.004) * 2, WHEEL_RADIUS - 0.148);

    for (const side of [-1, 1] as const) {
      const liner = new THREE.Mesh(linerGeo, linerMat);
      liner.position.set(side * midX, WHEEL_RADIUS, wz);
      chassis.add(liner);

      const backWall = new THREE.Mesh(backWallGeo, backWallMat);
      backWall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      backWall.position.set(side * innerX, WHEEL_RADIUS, wz);
      chassis.add(backWall);

      // Seal lower half of inner wheel well down to floor pan without protruding under car!
      const lowerBack = new THREE.Mesh(lowerBackGeo, backWallMat);
      lowerBack.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      lowerBack.position.set(side * innerX, (WHEEL_RADIUS + 0.148) * 0.5, wz);
      chassis.add(lowerBack);
    }
  }

  // Symmetric gloss-black side rocker extensions — rear winglet kick-up is at REAR (z = -1.01) on BOTH sides!
  for (const side of [-1, 1] as const) {
    const skShape = new THREE.Shape();
    // Shape X maps to world Z after rotateY(-Math.PI/2) -> +X goes to +Z (front!), -X goes to -Z (rear!)
    skShape.moveTo(-1.01, 0);
    skShape.lineTo(1.01, 0);
    skShape.lineTo(1.01, 0.048);
    skShape.quadraticCurveTo(0.45, 0.032, -0.78, 0.044);
    skShape.lineTo(-1.01, 0.088); // Always rear kick-up ahead of rear wheel!
    skShape.closePath();

    const skGeo = new THREE.ExtrudeGeometry(skShape, {
      depth: 0.082,
      bevelEnabled: true,
      bevelSize: 0.007,
      bevelThickness: 0.007,
      bevelSegments: 2,
    });
    // Align X so +Z is forward for BOTH left & right sides (no negative scale!)
    skGeo.rotateY(-Math.PI / 2);
    // After rotateY(-Math.PI/2), extrude depth runs along -X, so translate so outer face aligns cleanly
    const outerTargetX = side * (sideSurfaceX(0.0, 0.145) + 0.012);
    const skirt = new THREE.Mesh(skGeo, glossBlackMat);
    skirt.position.set(side > 0 ? outerTargetX : outerTargetX + 0.082, 0.118, 0);
    skirt.castShadow = true;
    skirt.receiveShadow = true;
    chassis.add(skirt);
  }

  // === 2. Unified Sculpted Coupe Body Shell (Seamless Wraparound Panels) ===
  const leftShell = new THREE.Mesh(buildWrapSideShell(1), bodyGreenMat);
  leftShell.castShadow = true;
  leftShell.receiveShadow = true;
  chassis.add(leftShell);

  const rightShell = new THREE.Mesh(buildWrapSideShell(-1), bodyGreenMat);
  rightShell.castShadow = true;
  rightShell.receiveShadow = true;
  chassis.add(rightShell);

  const frontFascia = new THREE.Mesh(buildEndFascia(true), bodyGreenMat);
  frontFascia.castShadow = true;
  frontFascia.receiveShadow = true;
  chassis.add(frontFascia);

  const rearFascia = new THREE.Mesh(buildEndFascia(false), bodyGreenMat);
  rearFascia.castShadow = true;
  rearFascia.receiveShadow = true;
  chassis.add(rearFascia);

  // Seamless upper fender shoulders meeting hood/trunk/glass cleanly
  for (const side of [-1, 1] as const) {
    const fenderTop = buildSurface(
      52,
      10,
      (u, v) => {
        const z = -2.32 + u * (2.36 - -2.32);
        const outerX = sideSurfaceX(z, bodyBeltYAt(z));
        const innerX = z > 0.72
          ? Math.min(outerX - 0.03, 0.74 - smoothstep(0.72, 2.34, z) * 0.24)
          : z < -1.25
          ? Math.min(outerX - 0.03, 0.72 - smoothstep(-1.25, -2.32, z) * 0.14)
          : outerX - 0.135;
        const x = side * THREE.MathUtils.lerp(outerX, innerX, v);
        const y = bodyBeltYAt(z) + Math.sin(v * Math.PI * 0.65) * 0.020;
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

    // Subtle crisp door shutline seams glued tightly to sideSurfaceX
    const frontSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(0.76, 0.20) + 0.002), 0.20, 0.76),
      new THREE.Vector3(side * (sideSurfaceX(0.78, 0.56) + 0.002), 0.56, 0.78),
      new THREE.Vector3(side * (sideSurfaceX(0.74, 0.87) + 0.002), 0.87, 0.74),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(frontSeam, 14, 0.003, 4, false), seamMat));

    const rearSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(-0.78, 0.20) + 0.002), 0.20, -0.78),
      new THREE.Vector3(side * (sideSurfaceX(-0.84, 0.56) + 0.002), 0.56, -0.84),
      new THREE.Vector3(side * (sideSurfaceX(-0.72, 0.88) + 0.002), 0.88, -0.72),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(rearSeam, 14, 0.003, 4, false), seamMat));

    const botSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(0.76, 0.20) + 0.002), 0.20, 0.76),
      new THREE.Vector3(side * (sideSurfaceX(0.0, 0.195) + 0.002), 0.195, 0.0),
      new THREE.Vector3(side * (sideSurfaceX(-0.78, 0.20) + 0.002), 0.20, -0.78),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(botSeam, 14, 0.003, 4, false), seamMat));

    // Flush sculpted oval pull door handle aligned to door surface normal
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

    const handleBar = new THREE.Mesh(new THREE.CapsuleGeometry(0.012, 0.112, 6, 12), bodyGreenMat);
    handleBar.rotation.x = Math.PI / 2;
    handleBar.position.set(side * 0.012, 0, 0);
    handleGroup.add(handleBar);
    chassis.add(handleGroup);

    // G82 M4 vertical gloss-black side fender breather angled cleanly to exact fender curvature
    const gZ = 0.90;
    const gY = 0.59;
    const gSlope = sideSurfaceSlope(gZ, gY);
    const gGroup = new THREE.Group();
    gGroup.position.set(side * (sideSurfaceX(gZ, gY) + 0.002), gY, gZ);
    gGroup.rotation.y = side * -Math.atan(gSlope.dxDz);
    gGroup.rotation.z = side * Math.atan(gSlope.dxDy);
    gGroup.rotation.x = 0.20;

    const gillBlade = new THREE.Mesh(new THREE.BoxGeometry(0.014, 0.24, 0.062), glossBlackMat);
    gGroup.add(gillBlade);
    const gillTrim = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.014, 0.044), exhaustChromeMat);
    gillTrim.position.set(side * 0.003, 0.068, -0.012);
    gGroup.add(gillTrim);
    chassis.add(gGroup);

    // Flush outer front bumper vertical air-curtain intake slot conforming to fascia corner curve
    const csX = side * 0.72;
    const csY = 0.34;
    const csRefX = sideSurfaceX(Z_MAX - 0.04, csY);
    const csNx = csX / csRefX;
    const csZ = fasciaZAt(true, csNx, csY);
    const csNxNext = clamp(csNx + 0.08, -1, 1);
    const csZNext = fasciaZAt(true, csNxNext, csY);
    const csYaw = -Math.atan2(csZNext - csZ, (csNxNext - csNx) * csRefX);
    const curtainSlot = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.165, 0.022), glossBlackMat);
    curtainSlot.position.set(csX, csY, csZ + 0.001);
    curtainSlot.rotation.y = csYaw;
    curtainSlot.rotation.z = side * -0.10;
    chassis.add(curtainSlot);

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

  // === 3. Long Sculpted Isle of Man Green Hood (Twin Raised Power Domes + Extractor Vents) ===
  const hoodGeo = buildSurface(
    40,
    40,
    (u, v) => {
      const z = 0.70 + u * (2.37 - 0.70);
      const nx = (v - 0.5) * 2;
      const absX = Math.abs(nx);
      const halfW = bodyHalfWidthAt(z) - 0.056 * (1 - smoothstep(1.9, 2.36, z) * 0.45);
      const x = nx * halfW;

      let y = bodyBeltYAt(z) + 0.014 - absX * absX * 0.048;
      const dome = Math.exp(-(((absX - 0.25) / 0.15) ** 2)) * smoothstep(0.06, 0.90, u) * 0.042;
      const centerGroove = Math.exp(-((absX / 0.075) ** 2)) * 0.015 * smoothstep(0.32, 0.96, u);
      const shoulderCrease = Math.exp(-(((absX - 0.68) / 0.08) ** 2)) * 0.016 * (1 - u * 0.32);
      y += dome + shoulderCrease - centerGroove;

      if (u > 0.40 && u < 0.78 && absX > 0.16 && absX < 0.32) {
        const vz = Math.sin(((u - 0.40) / 0.38) * Math.PI);
        const vx = Math.sin(((absX - 0.16) / 0.16) * Math.PI);
        y -= vz * vx * 0.024;
      }
      y -= smoothstep(0.86, 1.0, u) * 0.026;
      return { x, y, z };
    },
    false,
    0.85,
    0.85,
  );
  const hoodMesh = new THREE.Mesh(hoodGeo, bodyGreenMat);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  chassis.add(hoodMesh);

  // Subtle hood shutline seam flush on cowl
  const hoodSeamPts: THREE.Vector3[] = [];
  for (let i = -10; i <= 10; i++) {
    const nx = i / 10;
    hoodSeamPts.push(new THREE.Vector3(nx * 0.68, bodyBeltYAt(0.72) + 0.015 - nx * nx * 0.044, 0.715));
  }
  chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hoodSeamPts), 20, 0.0032, 4, false), seamMat));

  // === 4. Sculpted Rear Trunk Deck ===
  const trunkGeo = buildSurface(
    24,
    30,
    (u, v) => {
      const z = -1.32 - u * (2.34 - 1.32);
      const nx = (v - 0.5) * 2;
      const halfW = bodyHalfWidthAt(z) - 0.062;
      const x = nx * halfW;
      const ducktail = smoothstep(0.76, 1.0, u) * 0.040;
      const y = 0.960 - u * 0.075 - nx * nx * 0.040 + ducktail;
      return { x, y, z };
    },
    true,
    0.6,
    0.85,
  );
  const trunkMesh = new THREE.Mesh(trunkGeo, bodyGreenMat);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  chassis.add(trunkMesh);

  // === 5. Glossy 2×2 Twill Carbon-Fiber Double-Bubble Fastback Roof + Curved Drip Rails & Shark Fin ===
  const roofHeightAt = (u: number, absNx: number) => {
    let y = 1.358 - Math.pow(u - 0.34, 2) * 0.22 - absNx * absNx * 0.046;
    if (absNx > 0.27 && absNx < 0.43) y -= 0.017;
    return y;
  };
  const roofHalfWAt = (u: number) => 0.625 - u * 0.022 + Math.sin(u * Math.PI) * 0.026;

  const roofGeo = buildSurface(
    30,
    30,
    (u, v) => {
      const z = 0.28 - u * 1.34;
      const nx = (v - 0.5) * 2;
      const absX = Math.abs(nx);
      const x = nx * roofHalfWAt(u);
      const y = roofHeightAt(u, absX);
      return { x, y, z };
    },
    true,
    1.0,
    1.0,
  );
  const roofMesh = new THREE.Mesh(roofGeo, carbonMaterial);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  chassis.add(roofMesh);

  // Curved gloss-black drip-channel roof rails hugging exact roof contour (replaces straight floating boxes!)
  for (const side of [-1, 1] as const) {
    const railPts: THREE.Vector3[] = [];
    for (let i = 0; i <= 12; i++) {
      const u = i / 12;
      const z = 0.28 - u * 1.34;
      const x = side * (roofHalfWAt(u) - 0.018);
      const y = roofHeightAt(u, 0.96) + 0.004;
      railPts.push(new THREE.Vector3(x, y, z));
    }
    chassis.add(
      new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(railPts), 16, 0.010, 6, false), glossBlackMat),
    );
  }

  const finShape = new THREE.Shape();
  finShape.moveTo(-0.088, 0);
  finShape.lineTo(0.082, 0);
  finShape.quadraticCurveTo(0.01, 0.048, -0.055, 0.068);
  finShape.lineTo(-0.088, 0);
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.022,
    bevelEnabled: true,
    bevelSize: 0.004,
    bevelThickness: 0.004,
    bevelSegments: 2,
  });
  finGeo.rotateY(Math.PI / 2);
  finGeo.translate(-0.011, 0, 0);
  const sharkFin = new THREE.Mesh(finGeo, glossBlackMat);
  sharkFin.position.set(0, roofHeightAt(0.82, 0) - 0.006, 0.28 - 0.82 * 1.34);
  chassis.add(sharkFin);

  // === 6. Seamless Wraparound Glass + Flat Stamped Automotive Pillars & Flush B-Pillar ===
  const windshieldGeo = buildSurface(16, 26, (u, v) => {
    const nx = (v - 0.5) * 2;
    const z = 0.28 + u * 0.45 + (1 - nx * nx) * 0.05;
    const halfW = 0.625 + u * 0.112;
    const x = nx * halfW;
    const y = roofHeightAt(0, Math.abs(nx)) - 0.012 - u * 0.405 - nx * nx * 0.014;
    return { x, y, z };
  }, false);
  const windshield = new THREE.Mesh(windshieldGeo, glassMaterial);
  windshield.renderOrder = 2;
  chassis.add(windshield);

  const rearGlassGeo = buildSurface(16, 26, (u, v) => {
    const nx = (v - 0.5) * 2;
    const z = -1.04 - u * 0.34 - (1 - nx * nx) * 0.04;
    const halfW = 0.60 + u * 0.112;
    const x = nx * halfW;
    const y = roofHeightAt(1.0, Math.abs(nx)) - 0.008 - u * 0.295 - nx * nx * 0.012;
    return { x, y, z };
  }, true);
  const rearGlass = new THREE.Mesh(rearGlassGeo, glassMaterial);
  rearGlass.renderOrder = 2;
  chassis.add(rearGlass);

  for (const side of [-1, 1] as const) {
    const sideGlassGeo = buildSurface(
      24,
      8,
      (u, v) => {
        const z = -1.24 + u * (0.72 - -1.24);
        const botY = bodyBeltYAt(z) + 0.015;
        let topY = 1.305 - Math.pow((z + 0.32) / 0.92, 2) * 0.065;
        if (z > 0.28) {
          topY = THREE.MathUtils.lerp(1.295, botY + 0.01, smoothstep(0.28, 0.72, z));
        } else if (z < -0.92) {
          topY = THREE.MathUtils.lerp(1.26, botY + 0.01, smoothstep(-0.92, -1.24, z));
        }
        const y = botY + v * Math.max(0.01, topY - botY);
        const baseX = bodyHalfWidthAt(z) - 0.105;
        const x = side * THREE.MathUtils.lerp(baseX, 0.612, v * 0.92);
        return { x, y, z };
      },
      side === 1,
    );
    const sideWin = new THREE.Mesh(sideGlassGeo, glassMaterial);
    sideWin.renderOrder = 2;
    chassis.add(sideWin);

    // Flat stamped body-color A-pillar ribbon
    const aCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.742, 0.892, 0.74),
      new THREE.Vector3(side * 0.680, 1.112, 0.50),
      new THREE.Vector3(side * 0.616, 1.302, 0.26),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(aCurve, 0.044, 0.036, new THREE.Vector3(side * 0.72, 0.55, 0.42)),
        bodyGreenMat,
      ),
    );

    // Wide muscular fastback C-pillar ribbon blending seamlessly into rear haunches
    const cCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.606, 1.272, -0.96),
      new THREE.Vector3(side * 0.688, 1.108, -1.22),
      new THREE.Vector3(side * 0.758, 0.955, -1.48),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(cCurve, 0.046, 0.095, new THREE.Vector3(side * 0.75, 0.58, -0.32)),
        bodyGreenMat,
      ),
    );

    // Flat stamped roofline arch connecting A & C pillars cleanly around carbon roof
    const archCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.616, 1.302, 0.26),
      new THREE.Vector3(side * 0.634, 1.332, -0.35),
      new THREE.Vector3(side * 0.606, 1.272, -0.96),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(archCurve, 0.036, 0.036, new THREE.Vector3(side * 0.72, 0.68, 0)),
        bodyGreenMat,
      ),
    );

    // Crisp Shadowline gloss-black lower belt trim & sharp Hofmeister kink
    const trimCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.772, 0.895, 0.71),
      new THREE.Vector3(side * 0.772, 0.905, -0.15),
      new THREE.Vector3(side * 0.76, 0.915, -0.94),
      new THREE.Vector3(side * 0.725, 0.958, -1.21),
      new THREE.Vector3(side * 0.685, 1.072, -1.16),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(trimCurve, 0.015, 0.018, new THREE.Vector3(side * 0.95, 0.28, 0), 20, 0.008),
        glossBlackMat,
      ),
    );

    // Flush curved gloss-black B-pillar seated cleanly between belt trim & roofline
    const bCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (bodyHalfWidthAt(-0.24) - 0.10), bodyBeltYAt(-0.24) + 0.02, -0.24),
      new THREE.Vector3(side * 0.688, 1.11, -0.25),
      new THREE.Vector3(side * 0.625, 1.295, -0.26),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(bCurve, 0.032, 0.028, new THREE.Vector3(side * 0.95, 0.28, 0), 8, 0.005),
        glossBlackMat,
      ),
    );
  }

  // Windshield wipers seated tightly against lower glass cowl
  for (const wx of [-0.26, 0.16]) {
    const wy = bodyBeltYAt(0.73) + 0.018 - (wx / 0.72) ** 2 * 0.022;
    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.010, 0.014), matteBlackMat);
    wiper.position.set(wx, wy, 0.735);
    wiper.rotation.y = 0.11;
    wiper.rotation.z = -0.02;
    chassis.add(wiper);
  }

  // === 7. Detailed Cockpit with Perforated Merino Leather Yas Marina Blue & Yellow Carbon Bucket Seats ===
  const interiorMat = new THREE.MeshStandardMaterial({
    color: 0x1a1e25,
    map: textures.leatherMap,
    normalMap: textures.leatherNormal,
    normalScale: new THREE.Vector2(0.55, 0.55),
    roughnessMap: textures.leatherRoughness,
    aoMap: textures.leatherAo,
    aoMapIntensity: 0.55,
    roughness: 0.88,
    metalness: 0.06,
  });
  const bucketBlueMat = new THREE.MeshStandardMaterial({
    color: 0x2274bf,
    map: textures.leatherMap,
    normalMap: textures.leatherNormal,
    normalScale: new THREE.Vector2(0.7, 0.7),
    roughnessMap: textures.leatherRoughness,
    aoMap: textures.leatherAo,
    aoMapIntensity: 0.65,
    roughness: 0.78,
    metalness: 0.06,
  });
  const bucketYellowMat = new THREE.MeshStandardMaterial({
    color: 0xe6d429,
    map: textures.leatherMap,
    normalMap: textures.leatherNormal,
    normalScale: new THREE.Vector2(0.65, 0.65),
    roughnessMap: textures.leatherRoughness,
    roughness: 0.68,
    metalness: 0.05,
  });

  const dash = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(1.34, 0.26, 0.52)), interiorMat);
  dash.position.set(0, 0.77, 0.42);
  chassis.add(dash);

  const dashCarbonTrim = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(1.26, 0.032, 0.024)), carbonMaterial);
  dashCarbonTrim.position.set(0, 0.80, 0.165);
  chassis.add(dashCarbonTrim);

  const screenMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.58, 0.128, 0.02),
    new THREE.MeshStandardMaterial({
      map: textures.gaugeScreen,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: textures.gaugeScreen,
      emissiveIntensity: 0.90,
      roughness: 0.14,
      metalness: 0.1,
    }),
  );
  screenMesh.position.set(-0.22, 0.905, 0.34);
  screenMesh.rotation.x = -0.18;
  chassis.add(screenMesh);

  const consoleBox = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.24, 0.24, 1.24)), interiorMat);
  consoleBox.position.set(0, 0.55, -0.18);
  chassis.add(consoleBox);

  const consoleCarbon = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.20, 0.015, 0.68)), carbonMaterial);
  consoleCarbon.position.set(0, 0.675, -0.02);
  chassis.add(consoleCarbon);

  for (const sx of [-0.36, 0.36]) {
    const cushion = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.42, 0.11, 0.48)), bucketBlueMat);
    cushion.position.set(sx, 0.46, -0.12);
    chassis.add(cushion);

    const backrest = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.40, 0.62, 0.11)), bucketBlueMat);
    backrest.position.set(sx, 0.77, -0.36);
    backrest.rotation.x = -0.22;
    chassis.add(backrest);

    for (const bx of [-0.19, 0.19]) {
      const bolster = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.068, 0.56, 0.155)), bucketYellowMat);
      bolster.position.set(sx + bx, 0.78, -0.33);
      bolster.rotation.x = -0.22;
      chassis.add(bolster);
    }

    const headrest = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.24, 0.20, 0.10)), bucketBlueMat);
    headrest.position.set(sx, 1.13, -0.45);
    headrest.rotation.x = -0.14;
    chassis.add(headrest);
    const yellowBand = new THREE.Mesh(preparePbrGeo(new THREE.BoxGeometry(0.245, 0.055, 0.112)), bucketYellowMat);
    yellowBand.position.set(sx, 1.07, -0.435);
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
  chassis.add(steeringWheel);

  // === 8. Symmetric Normal-Safe M Twin-Stalk Aerodynamic Carbon Wing Mirrors ===
  for (const side of [-1, 1] as const) {
    const mBaseX = side * (sideSurfaceX(0.50, 0.895) - 0.012);
    const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.026, 0.052), glossBlackMat);
    stalk.position.set(mBaseX + side * 0.068, 0.905, 0.50);
    stalk.rotation.z = side * 0.16;
    chassis.add(stalk);

    // Build blade shape explicitly mirrored without negative scale.x so normals stay outward!
    const bladeShape = new THREE.Shape();
    if (side === 1) {
      bladeShape.moveTo(-0.082, -0.030);
      bladeShape.quadraticCurveTo(0, -0.042, 0.082, -0.022);
      bladeShape.lineTo(0.090, 0.024);
      bladeShape.quadraticCurveTo(0, 0.046, -0.082, 0.030);
    } else {
      bladeShape.moveTo(0.082, -0.030);
      bladeShape.quadraticCurveTo(0, -0.042, -0.082, -0.022);
      bladeShape.lineTo(-0.090, 0.024);
      bladeShape.quadraticCurveTo(0, 0.046, 0.082, 0.030);
    }
    bladeShape.closePath();

    const bladeGeo = preparePbrGeo(
      new THREE.ExtrudeGeometry(bladeShape, {
        depth: 0.078,
        bevelEnabled: true,
        bevelSize: 0.010,
        bevelThickness: 0.010,
        bevelSegments: 2,
      }),
    );
    bladeGeo.translate(0, 0, -0.039);

    const mirrorGroup = new THREE.Group();
    mirrorGroup.position.set(mBaseX + side * 0.165, 0.935, 0.47);
    mirrorGroup.rotation.y = side * -0.20;

    const mMirror = new THREE.Mesh(bladeGeo, carbonMaterial);
    mMirror.castShadow = true;
    mirrorGroup.add(mMirror);

    const mirrorGlass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.136, 0.056),
      new THREE.MeshStandardMaterial({ color: 0xb8cee6, metalness: 0.98, roughness: 0.03 }),
    );
    mirrorGlass.rotation.y = Math.PI;
    mirrorGlass.position.set(0, 0, -0.049);
    mirrorGroup.add(mirrorGlass);
    chassis.add(mirrorGroup);
  }

  // === 9. Flush Front Splitter, Recessed Angled Honeycomb Intakes & Tall Twin Kidney Grilles ===
  const splitterShape = new THREE.Shape();
  splitterShape.moveTo(-0.88, -0.15);
  splitterShape.quadraticCurveTo(-0.62, 0.22, 0, 0.275);
  splitterShape.quadraticCurveTo(0.62, 0.22, 0.88, -0.15);
  splitterShape.lineTo(0.84, -0.21);
  splitterShape.lineTo(-0.84, -0.21);
  splitterShape.closePath();
  const splitterGeo = new THREE.ExtrudeGeometry(splitterShape, {
    depth: 0.028,
    bevelEnabled: true,
    bevelSize: 0.006,
    bevelThickness: 0.006,
    bevelSegments: 2,
  });
  splitterGeo.rotateX(Math.PI / 2);
  const splitter = new THREE.Mesh(splitterGeo, glossBlackMat);
  splitter.position.set(0, 0.148, 2.205);
  splitter.castShadow = true;
  chassis.add(splitter);

  for (const side of [-1, 1] as const) {
    // Low-profile flush corner aero splitter flick hugging bottom bumper lip
    const flick = new THREE.Mesh(new THREE.BoxGeometry(0.19, 0.052, 0.13), glossBlackMat);
    flick.position.set(side * 0.76, 0.158, 2.185);
    flick.rotation.y = side * -0.46;
    chassis.add(flick);

    // Sculpted trapezoidal outer bumper honeycomb intake built without negative scale.x!
    const tCenterX = side * 0.56;
    const tCenterY = 0.282;
    const tRefX = sideSurfaceX(Z_MAX - 0.04, tCenterY);
    const tNx = tCenterX / tRefX;
    const tZ = fasciaZAt(true, tNx, tCenterY);
    const tNxNext = clamp(tNx + 0.08, -1, 1);
    const tZNext = fasciaZAt(true, tNxNext, tCenterY);
    const tYaw = -Math.atan2(tZNext - tZ, (tNxNext - tNx) * tRefX);

    const trapShape = new THREE.Shape();
    if (side === 1) {
      trapShape.moveTo(-0.165, -0.088);
      trapShape.lineTo(0.15, -0.088);
      trapShape.lineTo(0.195, 0.078);
      trapShape.lineTo(-0.135, 0.090);
    } else {
      trapShape.moveTo(0.165, -0.088);
      trapShape.lineTo(-0.15, -0.088);
      trapShape.lineTo(-0.195, 0.078);
      trapShape.lineTo(0.135, 0.090);
    }
    trapShape.closePath();

    const intakeGroup = new THREE.Group();
    intakeGroup.position.set(tCenterX, tCenterY, tZ - 0.012);
    intakeGroup.rotation.y = tYaw;

    const trapBezel = new THREE.Mesh(
      new THREE.ExtrudeGeometry(trapShape, {
        depth: 0.032,
        bevelEnabled: true,
        bevelSize: 0.008,
        bevelThickness: 0.008,
        bevelSegments: 2,
      }),
      glossBlackMat,
    );
    intakeGroup.add(trapBezel);

    const trapHoney = new THREE.Mesh(preparePbrGeo(new THREE.ShapeGeometry(trapShape)), honeycombMat);
    trapHoney.position.z = 0.041;
    trapHoney.scale.set(0.88, 0.86, 1);
    intakeGroup.add(trapHoney);
    chassis.add(intakeGroup);
  }

  // Lower center radiator honeycomb intake flush inside bumper chin
  const lcZ = fasciaZAt(true, 0, 0.215);
  const lowerFrame = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.125, 0.036), glossBlackMat);
  lowerFrame.position.set(0, 0.215, lcZ - 0.006);
  chassis.add(lowerFrame);
  const lowerHoneycomb = new THREE.Mesh(preparePbrGeo(new THREE.PlaneGeometry(0.68, 0.105)), honeycombMat);
  lowerHoneycomb.position.set(0, 0.215, lcZ + 0.014);
  chassis.add(lowerHoneycomb);

  // Iconic Tall Vertical Twin Kidney Grilles mounted flush on fasciaZAt
  for (const side of [-1, 1] as const) {
    const kX = side * 0.205;
    const kY = 0.375;
    const kRefX = sideSurfaceX(Z_MAX - 0.04, kY);
    const kZ = fasciaZAt(true, kX / kRefX, kY);

    const kGroup = new THREE.Group();
    kGroup.position.set(kX, kY, kZ - 0.008);
    kGroup.rotation.x = -0.14;
    kGroup.rotation.y = side * -0.08;

    const frameShape = new THREE.Shape();
    frameShape.moveTo(-0.162, 0.188);
    frameShape.quadraticCurveTo(0, 0.224, 0.162, 0.184);
    frameShape.lineTo(0.172, -0.135);
    frameShape.quadraticCurveTo(0.102, -0.198, 0, -0.208);
    frameShape.quadraticCurveTo(-0.108, -0.194, -0.168, -0.114);
    frameShape.closePath();

    const holePath = new THREE.Path();
    holePath.moveTo(-0.136, 0.160);
    holePath.quadraticCurveTo(0, 0.190, 0.136, 0.155);
    holePath.lineTo(0.142, -0.114);
    holePath.quadraticCurveTo(0.082, -0.168, 0, -0.176);
    holePath.quadraticCurveTo(-0.085, -0.168, -0.140, -0.094);
    holePath.closePath();
    frameShape.holes.push(holePath);

    const kFrame = new THREE.Mesh(
      new THREE.ExtrudeGeometry(frameShape, {
        depth: 0.036,
        bevelEnabled: true,
        bevelSize: 0.008,
        bevelThickness: 0.008,
        bevelSegments: 2,
      }),
      glossBlackMat,
    );
    kFrame.position.z = -0.018;
    kGroup.add(kFrame);

    const backing = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(holePath.getPoints())), matteBlackMat);
    backing.position.z = -0.008;
    kGroup.add(backing);

    for (let s = 0; s < 6; s++) {
      const sy = -0.125 + s * 0.054;
      const sw = 0.258 - (s === 0 ? 0.038 : 0);
      const slat = new THREE.Mesh(new THREE.BoxGeometry(sw, 0.014, 0.030), glossBlackMat);
      slat.position.set(0, sy, 0.010);
      kGroup.add(slat);
    }

    if (side === -1) {
      const badge = new THREE.Mesh(
        new THREE.PlaneGeometry(0.102, 0.032),
        new THREE.MeshStandardMaterial({ map: textures.m4Badge, roughness: 0.22, metalness: 0.55 }),
      );
      badge.position.set(0.034, 0.106, 0.028);
      kGroup.add(badge);
    }
    chassis.add(kGroup);
  }

  // Sculpted green nose divider seamlessly bridging twin kidneys without poking through plate
  const noseDivider = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.405, 0.034), bodyGreenMat);
  noseDivider.position.set(0, 0.375, fasciaZAt(true, 0, 0.375) - 0.012);
  noseDivider.rotation.x = -0.14;
  chassis.add(noseDivider);

  // BMW Roundel Emblem flush on hood leading edge
  const roundelMesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.050, 28),
    new THREE.MeshStandardMaterial({
      map: textures.bmwRoundel,
      roughness: 0.16,
      metalness: 0.38,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  roundelMesh.position.set(0, 0.614, 2.342);
  roundelMesh.rotation.x = -Math.PI * 0.37;
  chassis.add(roundelMesh);

  // Front License Plate Plinth & Plate mounted flush against center nose divider (zero clipping!)
  const plateZ = fasciaZAt(true, 0, 0.372) + 0.036;
  const plateHolder = new THREE.Mesh(new THREE.BoxGeometry(0.352, 0.145, 0.018), glossBlackMat);
  plateHolder.position.set(0, 0.372, plateZ - 0.008);
  plateHolder.rotation.x = -0.14;
  chassis.add(plateHolder);

  const frontPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.336, 0.132),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.36, metalness: 0.14 }),
  );
  frontPlate.position.set(0, 0.372, plateZ + 0.003);
  frontPlate.rotation.x = -0.14;
  chassis.add(frontPlate);

  // === 10. Sleek Wrap-Around Almond BMW Laserlight Headlights (Optical Reflector Housing + Sealed Lens!) ===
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
    roughness: 0.22,
    metalness: 0.65,
  });
  const clearLensGlass = new THREE.MeshPhysicalMaterial({
    color: 0xf8fbff,
    transparent: true,
    opacity: 0.22,
    roughness: 0.024,
    ior: 1.50,
    clearcoat: 1.0,
    clearcoatRoughness: 0.015,
    envMapIntensity: 1.85,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const headlightPointAt = (side: 1 | -1, u: number, v: number, push = 0) => {
    const x = side * THREE.MathUtils.lerp(0.365, 0.835, u);
    const z = THREE.MathUtils.lerp(2.345, 1.985, Math.pow(u, 1.12)) + push;
    const midY = THREE.MathUtils.lerp(0.542, 0.620, Math.pow(u, 0.9));
    const halfH = THREE.MathUtils.lerp(0.036, 0.050, Math.sin(u * Math.PI * 0.82)) + (u > 0.72 ? (1 - u) * 0.018 : 0);
    const y = midY + (v - 0.5) * 2 * halfH;
    return { x: x + side * push * 0.48, y, z };
  };

  for (const side of [-1, 1] as const) {
    const housingGeo = buildSurface(16, 4, (u, v) => headlightPointAt(side, u, v, -0.010), side === -1);
    chassis.add(new THREE.Mesh(housingGeo, headlightOpticsMat));

    const outerCoverGeo = buildSurface(16, 4, (u, v) => headlightPointAt(side, u, v, 0.018), side === -1);
    const coverMesh = new THREE.Mesh(outerCoverGeo, clearLensGlass);
    coverMesh.renderOrder = 3;
    chassis.add(coverMesh);

    for (const [u0, u1] of [[0.14, 0.48], [0.52, 0.86]]) {
      const drlPts = [
        headlightPointAt(side, u0, 0.82, 0.008),
        headlightPointAt(side, u0 + 0.03, 0.20, 0.010),
        headlightPointAt(side, u1 - 0.03, 0.20, 0.010),
        headlightPointAt(side, u1, 0.80, 0.008),
      ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
      chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(drlPts), 14, 0.008, 6, false), headlightDrlMat));

      const pLaser = headlightPointAt(side, (u0 + u1) * 0.5, 0.52, 0.005);
      const laser = new THREE.Mesh(new THREE.SphereGeometry(0.014, 10, 10), blueLaserMat);
      laser.scale.set(1.4, 0.42, 0.85);
      laser.position.set(pLaser.x, pLaser.y, pLaser.z);
      laser.rotation.y = side * 0.42;
      chassis.add(laser);

      const proj = new THREE.Mesh(new THREE.SphereGeometry(0.016, 12, 12), headlightLensMat);
      proj.position.set(pLaser.x - side * 0.004, pLaser.y + 0.003, pLaser.z - 0.005);
      chassis.add(proj);
    }
  }

  const makeHeadlightBeam = (x: number) => {
    const spot = new THREE.SpotLight(0xedf4ff, 0, 105, Math.PI * 0.21, 0.55, 1.3);
    spot.position.set(x, 0.58, 2.38);
    spot.target.position.set(x * 0.35, 0.02, 28);
    chassis.add(spot);
    chassis.add(spot.target);
    return spot;
  };
  const headlightBeamLeft = makeHeadlightBeam(0.60);
  const headlightBeamRight = makeHeadlightBeam(-0.60);

  // === 11. Flush Rear Carbon Lip Spoiler, Smoked OLED L-Blade Taillights, Diffuser & Quad Exhaust ===
  // Build carbon lip spoiler curved directly along trunk ducktail edge (zero gap!)
  const spoilerGeo = buildSurface(
    6,
    24,
    (u, v) => {
      const nx = (v - 0.5) * 2;
      const x = nx * 0.74;
      const z = -2.23 - u * 0.11 + nx * nx * 0.055;
      const baseTrunkY = 0.892 - nx * nx * 0.040;
      const lipRise = Math.pow(u, 1.45) * 0.048 * (1 - nx * nx * 0.25);
      return { x, y: baseTrunkY + lipRise, z };
    },
    true,
    0.35,
    1.2,
  );
  const rearSpoiler = new THREE.Mesh(spoilerGeo, carbonMaterial);
  rearSpoiler.castShadow = true;
  chassis.add(rearSpoiler);

  // Rear BMW Roundel & License Plate positioned accurately proud of fasciaZAt(false, ...)
  const rrZ = fasciaZAt(false, 0, 0.765);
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
  rearRoundel.position.set(0, 0.765, rrZ - 0.008);
  chassis.add(rearRoundel);

  const rpZ = fasciaZAt(false, 0, 0.555);
  const rearPlateHolder = new THREE.Mesh(new THREE.BoxGeometry(0.356, 0.182, 0.014), glossBlackMat);
  rearPlateHolder.position.set(0, 0.555, rpZ - 0.006);
  chassis.add(rearPlateHolder);
  const plateMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.168),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.36, metalness: 0.14 }),
  );
  plateMesh.rotation.y = Math.PI;
  plateMesh.position.set(0, 0.555, rpZ - 0.015);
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
    color: 0x3b080b,
    transparent: true,
    opacity: 0.32,
    roughness: 0.03,
    clearcoat: 1.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const taillightPointAt = (side: 1 | -1, u: number, v: number, push = 0) => {
    const x = side * THREE.MathUtils.lerp(0.28, 0.855, u);
    const refX = sideSurfaceX(Z_MIN + 0.04, 0.755);
    const midY = THREE.MathUtils.lerp(0.748, 0.772, u);
    const halfH = THREE.MathUtils.lerp(0.034, 0.052, Math.pow(u, 0.85));
    const y = midY + (v - 0.5) * 2 * halfH;
    const z = fasciaZAt(false, x / refX, y) - push;
    return { x: x + side * push * 0.32, y, z };
  };

  for (const side of [-1, 1] as const) {
    const tlHouseGeo = buildSurface(14, 4, (u, v) => taillightPointAt(side, u, v, 0.002), side === 1);
    chassis.add(new THREE.Mesh(tlHouseGeo, taillightHousingMat));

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

    const brakePts = [
      taillightPointAt(side, 0.22, 0.72, 0.011),
      taillightPointAt(side, 0.84, 0.74, 0.011),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(brakePts), 8, 0.010, 6, false), brakeLightMat));

    const revPos = taillightPointAt(side, 0.16, 0.42, 0.011);
    const revBar = new THREE.Mesh(new THREE.BoxGeometry(0.135, 0.018, 0.012), reverseLightMat);
    revBar.position.set(revPos.x, revPos.y, revPos.z);
    revBar.rotation.y = side * -0.14;
    chassis.add(revBar);
  }

  // Sculpted Curved Carbon-Fiber Rear Diffuser tightly hugging rear fascia bottom edge
  const diffZ = fasciaZAt(false, 0, 0.24);
  const diffShape = new THREE.Shape();
  diffShape.moveTo(-0.72, 0);
  diffShape.quadraticCurveTo(0, 0.042, 0.72, 0);
  diffShape.lineTo(0.68, 0.175);
  diffShape.quadraticCurveTo(0, 0.215, -0.68, 0.175);
  diffShape.closePath();
  const diffuserGeo = preparePbrGeo(
    new THREE.ExtrudeGeometry(diffShape, {
      depth: 0.14,
      bevelEnabled: true,
      bevelSize: 0.010,
      bevelThickness: 0.010,
      bevelSegments: 2,
    }),
  );
  const diffuser = new THREE.Mesh(diffuserGeo, carbonMaterial);
  diffuser.position.set(0, 0.178, diffZ + 0.012);
  chassis.add(diffuser);
  for (const fx of [-0.28, -0.095, 0.095, 0.28]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.020, 0.148, 0.13), glossBlackMat);
    fin.position.set(fx, 0.245, diffZ + 0.028);
    chassis.add(fin);
  }

  // Quad M-Sport Chamfered Brushed Exhaust Tips + Backfire Flame Cones
  const exhaustPositions: THREE.Object3D[] = [];
  const exhaustFlames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffaa33,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const flameGeo = new THREE.ConeGeometry(0.044, 0.34, 8);
  flameGeo.rotateX(-Math.PI / 2);

  for (const ex of [-0.54, -0.415, 0.415, 0.54]) {
    const exZ = fasciaZAt(false, ex / 0.85, 0.245);
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.044, 0.044, 0.14, 24, 1, true), exhaustChromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(ex, 0.245, exZ - 0.012);
    chassis.add(pipe);

    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.044, 0.005, 8, 24), exhaustChromeMat);
    lip.position.set(ex, 0.245, exZ - 0.082);
    chassis.add(lip);

    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.040, 18), new THREE.MeshBasicMaterial({ color: 0x050608 }));
    hole.rotation.y = Math.PI;
    hole.position.set(ex, 0.245, exZ - 0.032);
    chassis.add(hole);

    const anchor = new THREE.Object3D();
    anchor.position.set(ex, 0.245, exZ - 0.088);
    chassis.add(anchor);
    exhaustPositions.push(anchor);

    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(ex, 0.245, exZ - 0.24);
    chassis.add(flame);
    exhaustFlames.push(flame);
  }

  // === 12. Precision-Aligned Staggered Forged 826M Mesh Wheels (Flush Inside Fender Lips!) ===
  const fl = buildWheel(WHEEL_RADIUS, 0.275, 1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  fl.steerPivot.position.set(0.828, WHEEL_RADIUS, AXLE_F_Z);
  root.add(fl.steerPivot);

  const fr = buildWheel(WHEEL_RADIUS, 0.275, -1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  fr.steerPivot.position.set(-0.828, WHEEL_RADIUS, AXLE_F_Z);
  root.add(fr.steerPivot);

  const rl = buildWheel(WHEEL_RADIUS, 0.305, 1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  rl.steerPivot.position.set(0.855, WHEEL_RADIUS, AXLE_R_Z);
  root.add(rl.steerPivot);

  const rr = buildWheel(WHEEL_RADIUS, 0.305, -1, textures, wheelSpokeMat, wheelSheenMat, lugMat, tireTreadMat, tireSidewallMat, caliperMat);
  rr.steerPivot.position.set(-0.855, WHEEL_RADIUS, AXLE_R_Z);
  root.add(rr.steerPivot);

  // Soft Grounded Contact Shadow directly beneath tires & rocker skirts
  const shadowGeo = new THREE.PlaneGeometry(2.62, 5.48);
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
  const tireAoGeo = new THREE.PlaneGeometry(0.46, 0.74);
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
  // Merges static meshes sharing the exact same (material, castShadow, receiveShadow) inside each
  // rigid pivot container, slashing ~448 draw calls down to ~60 across main pass, shadow pass,
  // CubeCamera reflections, and lake Reflector while keeping all animated pivots & materials live.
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
        geos: THREE.BufferGeometry[];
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
                geos: [],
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
    const tmpV = new THREE.Vector3();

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
        // Apply world-relative transform cleanly to positions & normals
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
      // Silence unused helper warning
      void tmpV;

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
    carbonMaterial,
    contactShadowMesh,
    wheelRadius: WHEEL_RADIUS,
    setHeadlights: (on: boolean) => {
      if (currentHeadlightsOn === on) return;
      currentHeadlightsOn = on;
      headlightBeamLeft.intensity = on ? 68 : 0;
      headlightBeamRight.intensity = on ? 68 : 0;
      headlightDrlMat.emissiveIntensity = on ? 4.0 : 2.2;
      headlightLensMat.emissiveIntensity = on ? 3.8 : 1.0;
      tailLightMat.emissiveIntensity = on ? 2.4 : 1.0;
    },
    setBraking: (braking: number) => {
      brakeLightMat.emissiveIntensity = (currentHeadlightsOn ? 1.0 : 0.45) + braking * 4.2;
      tailLightMat.emissiveIntensity = (currentHeadlightsOn ? 2.4 : 1.0) + braking * 2.2;
    },
    setReversing: (reversing: boolean) => {
      reverseLightMat.emissiveIntensity = reversing ? 3.6 : 0.0;
    },
    setBrakeHeat: (heat: number) => {
      const clamped = clamp(heat, 0, 1);
      const intensity = clamped * 2.6;
      fl.brakeDiscMat.emissiveIntensity = intensity;
      fr.brakeDiscMat.emissiveIntensity = intensity;
      rl.brakeDiscMat.emissiveIntensity = intensity * 0.7;
      rr.brakeDiscMat.emissiveIntensity = intensity * 0.7;
    },
    setExhaustFlame: (intensity: number) => {
      flameMat.opacity = intensity;
      const scale = 0.6 + intensity * 1.1;
      for (const f of exhaustFlames) {
        f.scale.set(0.8 + intensity * 0.4, 0.8 + intensity * 0.4, scale);
      }
    },
    setWetness: (wet: number) => {
      const w = clamp(wet, 0, 1);
      for (const m of paintMaterials) {
        m.clearcoatRoughness = 0.032 - w * 0.016;
        m.envMapIntensity = 1.48 + w * 0.42;
      }
      carbonMaterial.clearcoatRoughness = 0.032 - w * 0.014;
    },
  };
}
