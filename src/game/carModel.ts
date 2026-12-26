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
const ARCH_RADIUS = 0.392; // Tight aggressive planted stance hugging the forged 826M wheels!
const AXLE_F_Z = 1.43;
const AXLE_R_Z = -1.43;
const Z_MIN = -2.36;
const Z_MAX = 2.40;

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
  let y = 0.128; // Planted aggressive M4 ground clearance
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

  // Signature razor-sharp M4 lower door blade & upper shoulder crease
  const inMid = smoothstep(-1.72, -1.16, z) * (1 - smoothstep(1.12, 1.72, z));
  const crease = Math.exp(-(((v - 0.56) / 0.075) ** 2)) * 0.025 * inMid;
  const lowerScoop = Math.exp(-(((v - 0.22) / 0.07) ** 2)) * -0.018 * inMid;

  // Muscular flared wheel-arch lips hugging both axles
  const fLip = Math.exp(-(((z - AXLE_F_Z) / 0.42) ** 2)) * smoothstep(0.0, 0.28, 1 - v) * 0.032;
  const rLip = Math.exp(-(((z - AXLE_R_Z) / 0.46) ** 2)) * smoothstep(0.0, 0.28, 1 - v) * 0.042;

  const noseCurve = smoothstep(2.04, Z_MAX, z) * (1 - v) * 0.02;
  const tailCurve = smoothstep(-2.02, Z_MIN, z) * (1 - v) * 0.018;

  return Math.max(
    0.02,
    halfW + crown + crease + lowerScoop + fLip + rLip - shoulderIn - lowerUndercut - noseCurve - tailCurve,
  );
}

// Smooth parametric loft builder
function buildSurface(
  segsU: number,
  segsV: number,
  pointFn: (u: number, v: number) => { x: number; y: number; z: number },
  flip = false,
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
      uvs.push(v, 1 - u);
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
  return geo;
}

// Seamless sculpted side shell from rear bumper corner around flanks to front bumper corner
function buildWrapSideShell(side: 1 | -1): THREE.BufferGeometry {
  return buildSurface(
    80,
    20,
    (u, v) => {
      const z = Z_MIN + u * (Z_MAX - Z_MIN);
      const beltY = bodyBeltYAt(z);
      const botY = bodyBottomYAt(z);
      const y = botY + v * Math.max(0.06, beltY - botY);
      return { x: side * sideSurfaceX(z, y), y, z };
    },
    side === 1,
  );
}

// Front/rear fascia sharing exact boundary curves with side shell so corners flow continuously!
function buildEndFascia(isFront: boolean): THREE.BufferGeometry {
  const baseZ = isFront ? Z_MAX : Z_MIN;
  const refZ = isFront ? Z_MAX - 0.14 : Z_MIN + 0.14;
  const dir = isFront ? 1 : -1;

  return buildSurface(
    18,
    40,
    (u, v) => {
      const nx = (v - 0.5) * 2;
      const absX = Math.abs(nx);
      const topY = isFront
        ? bodyBeltYAt(Z_MAX) + 0.015 - absX * absX * 0.055
        : bodyBeltYAt(Z_MIN) + 0.045 - absX * absX * 0.045;
      const botY = isFront ? 0.132 + absX * absX * 0.012 : 0.24 + absX * absX * 0.036;
      const y = botY + u * (topY - botY);

      const maxX = sideSurfaceX(refZ, y) * 1.015;
      const x = nx * maxX;

      const wrapBack = Math.pow(absX, 2.2) * (isFront ? 0.28 : 0.21);
      const verticalCurve = Math.sin(u * Math.PI) * (isFront ? 0.044 : 0.03) - u * u * (isFront ? 0.046 : 0.022);
      const z = baseZ + dir * (verticalCurve - wrapBack);
      return { x, y, z };
    },
    isFront,
  );
}

// Lofted flat stamped automotive pillar ribbon (replaces artificial round tubes!)
function buildRibbonPillar(
  spine: THREE.CatmullRomCurve3,
  halfWidthStart: number,
  halfWidthEnd: number,
  outNormal: THREE.Vector3,
  segs = 14,
): THREE.BufferGeometry {
  const p0 = new THREE.Vector3();
  const tang = new THREE.Vector3();
  const across = new THREE.Vector3();
  const norm = outNormal.clone().normalize();
  return buildSurface(
    segs,
    3,
    (u, v) => {
      spine.getPointAt(u, p0);
      spine.getTangentAt(u, tang).normalize();
      across.crossVectors(tang, norm).normalize();
      const hw = THREE.MathUtils.lerp(halfWidthStart, halfWidthEnd, u);
      const off = (v - 0.5) * 2 * hw;
      const arch = Math.sin(v * Math.PI) * 0.016;
      return {
        x: p0.x + across.x * off + norm.x * arch,
        y: p0.y + across.y * off + norm.y * arch,
        z: p0.z + across.z * off + norm.z * arch,
      };
    },
    true,
  );
}

// Authentic forged BMW M 826M concave 10-fork Y-spoke mesh wheel + low-profile Michelin tread + bronze ceramic caliper
function buildWheel(
  radius: number,
  width: number,
  side: 1 | -1,
  textures: ProceduralTextureSet,
): WheelAssembly {
  const steerPivot = new THREE.Group();
  const spinGroup = new THREE.Group();
  const worldAnchor = new THREE.Object3D();
  worldAnchor.position.set(0, -radius + 0.02, 0);
  steerPivot.add(worldAnchor);
  steerPivot.add(spinGroup);

  const rimR = radius * 0.72; // Forged 19"/20" low-profile M Competition stance!
  const hw = width * 0.5;
  const profile = [
    new THREE.Vector2(rimR - 0.012, -hw + 0.016),
    new THREE.Vector2(rimR + 0.016, -hw),
    new THREE.Vector2(radius - 0.022, -hw),
    new THREE.Vector2(radius, -hw + 0.028),
    new THREE.Vector2(radius, hw - 0.028),
    new THREE.Vector2(radius - 0.022, hw),
    new THREE.Vector2(rimR + 0.016, hw),
    new THREE.Vector2(rimR - 0.012, hw - 0.016),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 48);
  tireGeo.rotateZ(Math.PI / 2);
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x1e2126,
    map: textures.tireTreadMap,
    normalMap: textures.tireTreadNormal,
    normalScale: new THREE.Vector2(1.3, 1.3),
    roughness: 0.84,
    metalness: 0.05,
  });
  const tireMesh = new THREE.Mesh(tireGeo, tireMat);
  tireMesh.castShadow = true;
  tireMesh.receiveShadow = true;
  spinGroup.add(tireMesh);

  const barrelMat = new THREE.MeshStandardMaterial({
    color: 0x0e1116,
    roughness: 0.14,
    metalness: 0.96,
  });
  const lipGeo = new THREE.TorusGeometry(rimR, 0.015, 14, 48);
  lipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(lipGeo, barrelMat);
  outerLip.position.x = side * (hw - 0.018);
  spinGroup.add(outerLip);

  const innerBarrelGeo = new THREE.CylinderGeometry(rimR - 0.008, rimR - 0.008, width * 0.86, 36, 1, true);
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

  // Authentic forged 826M concave woven Y-spoke mesh (5 primary pairs splitting into 20 angled delicate tips!)
  const spokeMat = new THREE.MeshStandardMaterial({ color: 0x111419, roughness: 0.18, metalness: 0.95 });
  const sheenMat = new THREE.MeshStandardMaterial({ color: 0x7e8896, roughness: 0.18, metalness: 0.96 });
  const lugMat = new THREE.MeshStandardMaterial({ color: 0xc8d0dc, roughness: 0.22, metalness: 0.96 });

  const makeSpokeBar = (r0: number, a0: number, r1: number, a1: number, x0: number, x1: number, thick: number, edge = false) => {
    const pStart = new THREE.Vector3(x0, Math.cos(a0) * r0, Math.sin(a0) * r0);
    const pEnd = new THREE.Vector3(x1, Math.cos(a1) * r1, Math.sin(a1) * r1);
    const dir = new THREE.Vector3().subVectors(pEnd, pStart);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(pStart, pEnd).multiplyScalar(0.5);
    const mesh = new THREE.Mesh(new THREE.BoxGeometry(thick * 1.15, len, thick), spokeMat);
    mesh.position.copy(mid);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.normalize());
    spinGroup.add(mesh);

    if (edge) {
      const gleam = new THREE.Mesh(new THREE.BoxGeometry(thick * 0.35, len * 0.94, thick * 0.45), sheenMat);
      gleam.position.copy(mid);
      gleam.position.x += side * thick * 0.56;
      gleam.quaternion.copy(mesh.quaternion);
      spinGroup.add(gleam);
    }
  };

  for (let i = 0; i < 5; i++) {
    const baseAngle = (i / 5) * Math.PI * 2;
    const xHub = side * (hw - 0.072);
    const xMid = side * (hw - 0.044);
    const xRim = side * (hw - 0.022);
    for (const sideFork of [-1, 1]) {
      const aRoot = baseAngle + sideFork * 0.14;
      const aSplit = baseAngle + sideFork * 0.25;
      // Primary concave stem sweeping out from hub
      makeSpokeBar(0.056, aRoot, rimR * 0.58, aSplit, xHub, xMid, 0.015, true);
      // Secondary outer Y-branches creating iconic interlaced 826M mesh!
      makeSpokeBar(rimR * 0.56, aSplit, rimR - 0.01, aSplit + 0.17, xMid, xRim, 0.012, false);
      makeSpokeBar(rimR * 0.56, aSplit, rimR - 0.01, aSplit - 0.17, xMid, xRim, 0.012, true);
    }

    // 5 recessed lug bolts
    const lugAngle = baseAngle + Math.PI / 5;
    const lug = new THREE.Mesh(new THREE.CylinderGeometry(0.008, 0.008, 0.02, 8), lugMat);
    lug.rotation.z = Math.PI / 2;
    lug.position.set(side * (hw - 0.058), Math.cos(lugAngle) * 0.048, Math.sin(lugAngle) * 0.048);
    spinGroup.add(lug);
  }

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.076, 0.058, 24), spokeMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.x = side * (hw - 0.07);
  spinGroup.add(hub);

  const capGeo = new THREE.CircleGeometry(0.032, 24);
  capGeo.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
  const cap = new THREE.Mesh(
    capGeo,
    new THREE.MeshStandardMaterial({ map: textures.bmwRoundel, roughness: 0.18, metalness: 0.35 }),
  );
  cap.position.x = side * (hw - 0.04);
  spinGroup.add(cap);

  // Massive Cross-Drilled M Compound Brake Disc
  const brakeDiscMat = new THREE.MeshStandardMaterial({
    map: textures.brakeDiscMap,
    bumpMap: textures.brakeDiscBump,
    bumpScale: 0.009,
    roughness: 0.32,
    metalness: 0.9,
    emissive: new THREE.Color(0xff4400),
    emissiveIntensity: 0,
  });
  const discGeo = new THREE.CylinderGeometry(rimR * 0.84, rimR * 0.84, 0.028, 36);
  discGeo.rotateZ(Math.PI / 2);
  const disc = new THREE.Mesh(discGeo, brakeDiscMat);
  disc.position.x = side * (hw - 0.125);
  spinGroup.add(disc);

  // Sculpted M Carbon-Ceramic Gold/Bronze 6-Piston Caliper
  const caliperMat = new THREE.MeshPhysicalMaterial({
    color: 0xdca428,
    roughness: 0.2,
    metalness: 0.72,
    clearcoat: 0.95,
    clearcoatRoughness: 0.08,
  });
  const calShape = new THREE.Shape();
  calShape.moveTo(-0.046, -0.078);
  calShape.quadraticCurveTo(0.056, -0.072, 0.064, 0);
  calShape.quadraticCurveTo(0.056, 0.072, -0.046, 0.078);
  calShape.quadraticCurveTo(-0.058, 0, -0.046, -0.078);
  const calGeo = new THREE.ExtrudeGeometry(calShape, {
    depth: 0.064,
    bevelEnabled: true,
    bevelSize: 0.009,
    bevelThickness: 0.009,
    bevelSegments: 2,
  });
  calGeo.rotateY(Math.PI / 2);
  calGeo.translate(-0.032, 0, 0);
  const caliper = new THREE.Mesh(calGeo, caliperMat);
  caliper.position.set(side * (hw - 0.112), 0.036, -rimR * 0.64);
  caliper.rotation.x = 0.30;
  steerPivot.add(caliper);

  return { steerPivot, spinGroup, brakeDiscMat, worldAnchor };
}

export function createBMWM4Model(textures: ProceduralTextureSet): CarModelHandle {
  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);

  // === Hero Studio-Grade PBR Paint: Isle of Man Green Metallic (Teal-Emerald Physical Flip!) ===
  const bodyGreenMat = new THREE.MeshPhysicalMaterial({
    color: 0x0d714f,
    metalness: 0.80,
    roughness: 0.15,
    clearcoat: 1.0,
    clearcoatRoughness: 0.024,
    iridescence: 0.22,
    iridescenceIOR: 1.32,
    iridescenceThicknessRange: [120, 320],
    envMapIntensity: 1.65,
  });

  const carbonMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x1b1e25,
    map: textures.carbonMap,
    roughnessMap: textures.carbonRoughnessMap,
    bumpMap: textures.carbonBumpMap,
    bumpScale: 0.0045,
    metalness: 0.38,
    roughness: 0.2,
    clearcoat: 1.0,
    clearcoatRoughness: 0.032,
    envMapIntensity: 1.2,
  });

  const matteBlackMat = new THREE.MeshStandardMaterial({
    color: 0x0b0d11,
    roughness: 0.72,
    metalness: 0.18,
  });

  const honeycombMat = new THREE.MeshStandardMaterial({
    map: textures.honeycombMap,
    normalMap: textures.honeycombNormal,
    normalScale: new THREE.Vector2(1.5, 1.5),
    color: 0x262a32,
    roughness: 0.54,
    metalness: 0.35,
  });

  const glossBlackMat = new THREE.MeshPhysicalMaterial({
    color: 0x090b0f,
    roughness: 0.09,
    metalness: 0.82,
    clearcoat: 0.98,
    clearcoatRoughness: 0.03,
    envMapIntensity: 1.48,
  });

  const seamMat = new THREE.MeshStandardMaterial({
    color: 0x030c08,
    roughness: 0.92,
    metalness: 0.08,
  });

  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x0e181e,
    metalness: 0.08,
    roughness: 0.03,
    clearcoat: 1.0,
    clearcoatRoughness: 0.018,
    transparent: true,
    opacity: 0.48,
    envMapIntensity: 1.85,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const exhaustChromeMat = new THREE.MeshStandardMaterial({
    color: 0x67707e,
    metalness: 0.96,
    roughness: 0.14,
  });

  const paintMaterials = [bodyGreenMat];

  // === 1. Sealed Underbody, Dark Wheel Arch Liners & Sculpted Gloss-Black M Side Rocker Skirts ===
  const floorPan = new THREE.Mesh(new THREE.BoxGeometry(1.70, 0.08, 4.30), matteBlackMat);
  floorPan.position.set(0, 0.142, 0.0);
  floorPan.castShadow = true;
  floorPan.receiveShadow = true;
  chassis.add(floorPan);

  const innerTub = new THREE.Mesh(
    new THREE.BoxGeometry(1.42, 0.54, 3.82),
    new THREE.MeshStandardMaterial({ color: 0x090b0e, roughness: 0.94 }),
  );
  innerTub.position.set(0, 0.45, 0.0);
  chassis.add(innerTub);

  for (const wz of [AXLE_F_Z, AXLE_R_Z]) {
    for (const side of [-1, 1]) {
      const liner = new THREE.Mesh(
        new THREE.CylinderGeometry(ARCH_RADIUS - 0.004, ARCH_RADIUS - 0.004, 0.40, 32, 1, false, 0, Math.PI),
        new THREE.MeshStandardMaterial({ color: 0x07080b, roughness: 0.96, side: THREE.BackSide }),
      );
      liner.rotation.z = Math.PI / 2;
      liner.position.set(side * 0.72, WHEEL_RADIUS, wz);
      chassis.add(liner);

      const backWall = new THREE.Mesh(
        new THREE.CircleGeometry(ARCH_RADIUS - 0.004, 24),
        new THREE.MeshStandardMaterial({ color: 0x060709, roughness: 0.98 }),
      );
      backWall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      backWall.position.set(side * 0.53, WHEEL_RADIUS, wz);
      chassis.add(backWall);
    }
  }

  // Sculpted sweeping gloss-black side rocker extensions matching the green M4 studio photo
  for (const side of [-1, 1]) {
    const skShape = new THREE.Shape();
    skShape.moveTo(-1.02, 0);
    skShape.lineTo(1.02, 0);
    skShape.lineTo(1.02, 0.052);
    skShape.quadraticCurveTo(0.45, 0.036, -0.78, 0.048);
    skShape.lineTo(-1.02, 0.092); // Rear winglet kick-up ahead of rear wheel!
    skShape.closePath();
    const skGeo = new THREE.ExtrudeGeometry(skShape, { depth: 0.095, bevelEnabled: true, bevelSize: 0.008, bevelThickness: 0.008, bevelSegments: 2 });
    skGeo.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
    const skirt = new THREE.Mesh(skGeo, glossBlackMat);
    skirt.position.set(side * 0.91, 0.118, 0);
    skirt.castShadow = true;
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

  for (const side of [-1, 1]) {
    const fenderTop = buildSurface(
      48,
      10,
      (u, v) => {
        const z = -2.32 + u * (2.36 - -2.32);
        const outerX = bodyHalfWidthAt(z) - 0.068;
        const innerX = z > 0.72
          ? Math.min(outerX - 0.04, 0.74 - smoothstep(0.72, 2.34, z) * 0.24)
          : z < -1.25
          ? Math.min(outerX - 0.04, 0.72 - smoothstep(-1.25, -2.32, z) * 0.14)
          : outerX - 0.14;
        const x = side * THREE.MathUtils.lerp(outerX, innerX, v);
        const y = bodyBeltYAt(z) + Math.sin(v * Math.PI * 0.65) * 0.022;
        return { x, y, z };
      },
      side === 1,
    );
    const ftMesh = new THREE.Mesh(fenderTop, bodyGreenMat);
    ftMesh.castShadow = true;
    ftMesh.receiveShadow = true;
    chassis.add(ftMesh);

    // Subtle crisp panel gap seams
    const frontSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(0.76, 0.20) + 0.004), 0.20, 0.76),
      new THREE.Vector3(side * (sideSurfaceX(0.78, 0.56) + 0.004), 0.56, 0.78),
      new THREE.Vector3(side * (sideSurfaceX(0.74, 0.87) + 0.004), 0.87, 0.74),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(frontSeam, 12, 0.0038, 4, false), seamMat));

    const rearSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(-0.78, 0.20) + 0.004), 0.20, -0.78),
      new THREE.Vector3(side * (sideSurfaceX(-0.84, 0.56) + 0.004), 0.56, -0.84),
      new THREE.Vector3(side * (sideSurfaceX(-0.72, 0.88) + 0.004), 0.88, -0.72),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(rearSeam, 12, 0.0038, 4, false), seamMat));

    const botSeam = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * (sideSurfaceX(0.76, 0.20) + 0.004), 0.20, 0.76),
      new THREE.Vector3(side * (sideSurfaceX(0.0, 0.195) + 0.004), 0.195, 0.0),
      new THREE.Vector3(side * (sideSurfaceX(-0.78, 0.20) + 0.004), 0.20, -0.78),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(botSeam, 12, 0.0038, 4, false), seamMat));

    // Sculpted oval pull door handle nestled inside curved recess (matches photo!)
    const hX = side * (sideSurfaceX(-0.42, 0.79) + 0.006);
    const pocket = new THREE.Mesh(new THREE.SphereGeometry(0.068, 14, 10), seamMat);
    pocket.scale.set(0.18, 0.44, 1.32);
    pocket.position.set(hX - side * 0.004, 0.79, -0.42);
    chassis.add(pocket);

    const handleCup = new THREE.Mesh(new THREE.CapsuleGeometry(0.015, 0.115, 6, 12), bodyGreenMat);
    handleCup.rotation.x = Math.PI / 2;
    handleCup.position.set(hX + side * 0.012, 0.79, -0.42);
    chassis.add(handleCup);

    // Iconic G82 M4 vertical gloss-black side fender gill (breather) behind front wheel arch
    const gillZ = 0.90;
    const gillX = side * (sideSurfaceX(gillZ, 0.60) + 0.006);
    const gillBlade = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.26, 0.068), glossBlackMat);
    gillBlade.position.set(gillX, 0.60, gillZ);
    gillBlade.rotation.x = 0.22;
    chassis.add(gillBlade);
    const gillTrim = new THREE.Mesh(new THREE.BoxGeometry(0.026, 0.014, 0.048), exhaustChromeMat);
    gillTrim.position.set(gillX + side * 0.004, 0.675, gillZ - 0.016);
    gillTrim.rotation.x = 0.22;
    chassis.add(gillTrim);

    // Front bumper outer vertical air-curtain intake slot (matches studio photo corner vents!)
    const curtainSlot = new THREE.Mesh(new THREE.BoxGeometry(0.042, 0.18, 0.065), glossBlackMat);
    curtainSlot.position.set(side * 0.80, 0.34, 2.13);
    curtainSlot.rotation.y = side * -0.58;
    curtainSlot.rotation.z = side * -0.14;
    chassis.add(curtainSlot);

    // Fuel filler flap outline on right rear quarter
    if (side === -1) {
      const capOutline = new THREE.Mesh(new THREE.RingGeometry(0.074, 0.08, 24), seamMat);
      capOutline.rotation.y = -Math.PI / 2;
      capOutline.position.set(-sideSurfaceX(-1.38, 0.80) - 0.005, 0.80, -1.38);
      chassis.add(capOutline);
    }
  }

  // === 3. Long Sculpted Isle of Man Green Hood (Twin Raised Power Domes + Extractor Vents) ===
  const hoodGeo = buildSurface(38, 38, (u, v) => {
    const z = 0.70 + u * (2.37 - 0.70);
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const halfW = bodyHalfWidthAt(z) - 0.056 * (1 - smoothstep(1.9, 2.36, z) * 0.45);
    const x = nx * halfW;

    let y = bodyBeltYAt(z) + 0.016 - absX * absX * 0.052;
    // Signature sculpted G82 twin power domes flowing smoothly into the twin kidney brow lines!
    const dome = Math.exp(-((((absX - 0.25) / 0.15) ** 2))) * smoothstep(0.06, 0.90, u) * 0.042;
    const centerGroove = Math.exp(-((absX / 0.075) ** 2)) * 0.015 * smoothstep(0.32, 0.96, u);
    const shoulderCrease = Math.exp(-((((absX - 0.68) / 0.08) ** 2))) * 0.016 * (1 - u * 0.32);
    y += dome + shoulderCrease - centerGroove;

    if (u > 0.40 && u < 0.78 && absX > 0.16 && absX < 0.32) {
      const vz = Math.sin(((u - 0.40) / 0.38) * Math.PI);
      const vx = Math.sin(((absX - 0.16) / 0.16) * Math.PI);
      y -= vz * vx * 0.024;
    }
    y -= smoothstep(0.86, 1.0, u) * 0.028;
    return { x, y, z };
  }, false);
  const hoodMesh = new THREE.Mesh(hoodGeo, bodyGreenMat);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  chassis.add(hoodMesh);

  // Subtle hood shutline seam
  const hoodSeamPts: THREE.Vector3[] = [];
  for (let i = -10; i <= 10; i++) {
    const nx = i / 10;
    hoodSeamPts.push(new THREE.Vector3(nx * 0.68, bodyBeltYAt(0.73) + 0.017 - nx * nx * 0.04, 0.72));
  }
  chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(hoodSeamPts), 20, 0.0038, 4, false), seamMat));

  // === 4. Sculpted Rear Trunk Deck ===
  const trunkGeo = buildSurface(22, 28, (u, v) => {
    const z = -1.32 - u * (2.34 - 1.32);
    const nx = (v - 0.5) * 2;
    const halfW = bodyHalfWidthAt(z) - 0.064;
    const x = nx * halfW;
    const ducktail = smoothstep(0.76, 1.0, u) * 0.044;
    const y = 0.962 - u * 0.075 - nx * nx * 0.042 + ducktail;
    return { x, y, z };
  }, true);
  const trunkMesh = new THREE.Mesh(trunkGeo, bodyGreenMat);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  chassis.add(trunkMesh);

  // === 5. Glossy Carbon-Fiber Double-Bubble Fastback Roof + Shark-Fin Antenna ===
  const roofGeo = buildSurface(28, 28, (u, v) => {
    const z = 0.28 - u * 1.34;
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const halfW = 0.625 - u * 0.022 + Math.sin(u * Math.PI) * 0.026;
    const x = nx * halfW;
    let y = 1.358 - Math.pow(u - 0.34, 2) * 0.22 - absX * absX * 0.046;
    if (absX > 0.27 && absX < 0.43) y -= 0.017;
    return { x, y, z };
  }, true);
  const roofMesh = new THREE.Mesh(roofGeo, carbonMaterial);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  chassis.add(roofMesh);

  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.02, 1.32), glossBlackMat);
    rail.position.set(side * 0.605, 1.298, -0.38);
    rail.rotation.x = 0.05;
    chassis.add(rail);
  }

  const finShape = new THREE.Shape();
  finShape.moveTo(-0.088, 0);
  finShape.lineTo(0.082, 0);
  finShape.quadraticCurveTo(0.01, 0.05, -0.055, 0.072);
  finShape.lineTo(-0.088, 0);
  const finGeo = new THREE.ExtrudeGeometry(finShape, {
    depth: 0.024,
    bevelEnabled: true,
    bevelSize: 0.004,
    bevelThickness: 0.004,
    bevelSegments: 2,
  });
  finGeo.rotateY(Math.PI / 2);
  finGeo.translate(-0.012, 0, 0);
  const sharkFin = new THREE.Mesh(finGeo, glossBlackMat);
  sharkFin.position.set(0, 1.318, -0.82);
  chassis.add(sharkFin);

  // === 6. Seamless Wraparound Glass + Flat Stamped Automotive Pillars & Hofmeister Kink ===
  const windshieldGeo = buildSurface(14, 24, (u, v) => {
    const nx = (v - 0.5) * 2;
    const z = 0.28 + u * 0.48 + (1 - nx * nx) * 0.055;
    const halfW = 0.625 + u * 0.115;
    const x = nx * halfW;
    const y = 1.315 - u * 0.415 - nx * nx * 0.028;
    return { x, y, z };
  }, false);
  const windshield = new THREE.Mesh(windshieldGeo, glassMaterial);
  windshield.renderOrder = 2;
  chassis.add(windshield);

  const rearGlassGeo = buildSurface(14, 24, (u, v) => {
    const nx = (v - 0.5) * 2;
    const z = -1.04 - u * 0.36 - (1 - nx * nx) * 0.045;
    const halfW = 0.60 + u * 0.115;
    const x = nx * halfW;
    const y = 1.268 - u * 0.305 - nx * nx * 0.025;
    return { x, y, z };
  }, true);
  const rearGlass = new THREE.Mesh(rearGlassGeo, glassMaterial);
  rearGlass.renderOrder = 2;
  chassis.add(rearGlass);

  for (const side of [-1, 1]) {
    const sideGlassGeo = buildSurface(
      22,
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
        const x = side * THREE.MathUtils.lerp(baseX, 0.615, v * 0.92);
        return { x, y, z };
      },
      side === 1,
    );
    const sideWin = new THREE.Mesh(sideGlassGeo, glassMaterial);
    sideWin.renderOrder = 2;
    chassis.add(sideWin);

    // Flat stamped body-color A-pillar ribbon (sleek automotive geometry, NOT a pipe!)
    const aCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.742, 0.892, 0.74),
      new THREE.Vector3(side * 0.682, 1.115, 0.50),
      new THREE.Vector3(side * 0.616, 1.305, 0.26),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(aCurve, 0.044, 0.036, new THREE.Vector3(side * 0.72, 0.55, 0.42)),
        bodyGreenMat,
      ),
    );

    // Wide muscular fastback C-pillar ribbon blending seamlessly into rear haunches!
    const cCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.608, 1.275, -0.96),
      new THREE.Vector3(side * 0.688, 1.11, -1.22),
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
      new THREE.Vector3(side * 0.616, 1.305, 0.26),
      new THREE.Vector3(side * 0.638, 1.335, -0.35),
      new THREE.Vector3(side * 0.608, 1.275, -0.96),
    ]);
    chassis.add(
      new THREE.Mesh(
        buildRibbonPillar(archCurve, 0.036, 0.038, new THREE.Vector3(side * 0.72, 0.68, 0)),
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
        buildRibbonPillar(trimCurve, 0.015, 0.018, new THREE.Vector3(side * 0.95, 0.28, 0), 20),
        glossBlackMat,
      ),
    );

    // Flush gloss-black B-pillar
    const bPillar = new THREE.Mesh(new THREE.BoxGeometry(0.02, 0.36, 0.062), glossBlackMat);
    bPillar.position.set(side * 0.70, 1.10, -0.24);
    bPillar.rotation.z = side * 0.36;
    chassis.add(bPillar);
  }

  for (const wx of [-0.26, 0.16]) {
    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.012, 0.016), matteBlackMat);
    wiper.position.set(wx, 0.916, 0.77);
    wiper.rotation.y = 0.12;
    chassis.add(wiper);
  }

  // === 7. Detailed Cockpit with Iconic Yas Marina Blue & Yellow M Carbon Bucket Seats! ===
  const interiorMat = new THREE.MeshStandardMaterial({ color: 0x12151a, roughness: 0.84, metalness: 0.06 });
  const bucketBlueMat = new THREE.MeshStandardMaterial({ color: 0x1e69b0, roughness: 0.58, metalness: 0.08 });
  const bucketYellowMat = new THREE.MeshStandardMaterial({ color: 0xe6d429, roughness: 0.48, metalness: 0.05 });

  const dash = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.28, 0.56), interiorMat);
  dash.position.set(0, 0.78, 0.44);
  chassis.add(dash);

  const screenMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.58, 0.128, 0.02),
    new THREE.MeshStandardMaterial({
      map: textures.gaugeScreen,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: textures.gaugeScreen,
      emissiveIntensity: 0.88,
      roughness: 0.15,
    }),
  );
  screenMesh.position.set(-0.22, 0.91, 0.34);
  screenMesh.rotation.x = -0.18;
  chassis.add(screenMesh);

  const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 1.25), interiorMat);
  consoleBox.position.set(0, 0.56, -0.18);
  chassis.add(consoleBox);

  for (const sx of [-0.36, 0.36]) {
    const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.11, 0.48), bucketBlueMat);
    cushion.position.set(sx, 0.46, -0.12);
    chassis.add(cushion);

    const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.62, 0.11), bucketBlueMat);
    backrest.position.set(sx, 0.77, -0.36);
    backrest.rotation.x = -0.22;
    chassis.add(backrest);

    for (const bx of [-0.19, 0.19]) {
      const bolster = new THREE.Mesh(new THREE.BoxGeometry(0.068, 0.56, 0.155), bucketYellowMat);
      bolster.position.set(sx + bx, 0.78, -0.33);
      bolster.rotation.x = -0.22;
      chassis.add(bolster);
    }

    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.20, 0.10), bucketBlueMat);
    headrest.position.set(sx, 1.13, -0.45);
    headrest.rotation.x = -0.14;
    chassis.add(headrest);
    const yellowBand = new THREE.Mesh(new THREE.BoxGeometry(0.245, 0.055, 0.112), bucketYellowMat);
    yellowBand.position.set(sx, 1.07, -0.435);
    yellowBand.rotation.x = -0.18;
    chassis.add(yellowBand);
  }

  const steeringWheel = new THREE.Group();
  steeringWheel.position.set(-0.36, 0.85, 0.18);
  steeringWheel.rotation.x = -0.32;
  steeringWheel.add(new THREE.Mesh(new THREE.TorusGeometry(0.155, 0.02, 10, 28), interiorMat));
  const wheelHub = new THREE.Mesh(new THREE.CylinderGeometry(0.058, 0.058, 0.04, 16), interiorMat);
  wheelHub.rotation.x = Math.PI / 2;
  steeringWheel.add(wheelHub);
  steeringWheel.add(new THREE.Mesh(new THREE.BoxGeometry(0.29, 0.028, 0.024), exhaustChromeMat));
  const spokeV = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.14, 0.024), exhaustChromeMat);
  spokeV.position.y = -0.075;
  steeringWheel.add(spokeV);
  const topMarker = new THREE.Mesh(
    new THREE.BoxGeometry(0.018, 0.042, 0.042),
    new THREE.MeshStandardMaterial({ color: 0xe31e24 }),
  );
  topMarker.position.y = 0.155;
  steeringWheel.add(topMarker);
  chassis.add(steeringWheel);

  // === 8. Razor-Sharp M Twin-Stalk Aerodynamic Wing Mirrors (Sleek Beveled Carbon Blade!) ===
  for (const side of [-1, 1]) {
    const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.16, 0.028, 0.055), glossBlackMat);
    stalk.position.set(side * 0.86, 0.905, 0.50);
    stalk.rotation.z = side * 0.16;
    chassis.add(stalk);

    const bladeShape = new THREE.Shape();
    bladeShape.moveTo(-0.085, -0.032);
    bladeShape.quadraticCurveTo(0, -0.044, 0.085, -0.024);
    bladeShape.lineTo(0.092, 0.024);
    bladeShape.quadraticCurveTo(0, 0.048, -0.085, 0.032);
    bladeShape.closePath();
    const bladeGeo = new THREE.ExtrudeGeometry(bladeShape, {
      depth: 0.085,
      bevelEnabled: true,
      bevelSize: 0.012,
      bevelThickness: 0.012,
      bevelSegments: 2,
    });
    bladeGeo.translate(0, 0, -0.042);
    const mMirror = new THREE.Mesh(bladeGeo, carbonMaterial);
    mMirror.position.set(side * 0.96, 0.935, 0.47);
    mMirror.rotation.y = side * -0.22;
    mMirror.scale.set(side, 1, 1);
    mMirror.castShadow = true;
    chassis.add(mMirror);

    const mirrorGlass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.145, 0.064),
      new THREE.MeshStandardMaterial({ color: 0xb4cae4, metalness: 0.98, roughness: 0.04 }),
    );
    mirrorGlass.rotation.y = Math.PI + side * 0.22;
    mirrorGlass.position.set(side * 0.96, 0.935, 0.408);
    chassis.add(mirrorGlass);
  }

  // === 9. Aggressive G82 Front Splitter, 3 Recessed Angled Honeycomb Intakes & Tall Twin Kidneys ===
  const splitterShape = new THREE.Shape();
  splitterShape.moveTo(-0.88, -0.16);
  splitterShape.quadraticCurveTo(-0.62, 0.24, 0, 0.295);
  splitterShape.quadraticCurveTo(0.62, 0.24, 0.88, -0.16);
  splitterShape.lineTo(0.84, -0.22);
  splitterShape.lineTo(-0.84, -0.22);
  splitterShape.closePath();
  const splitterGeo = new THREE.ExtrudeGeometry(splitterShape, {
    depth: 0.032,
    bevelEnabled: true,
    bevelSize: 0.008,
    bevelThickness: 0.008,
    bevelSegments: 2,
  });
  splitterGeo.rotateX(Math.PI / 2);
  const splitter = new THREE.Mesh(splitterGeo, glossBlackMat);
  splitter.position.set(0, 0.155, 2.21);
  splitter.castShadow = true;
  chassis.add(splitter);

  for (const side of [-1, 1]) {
    // Sleek gloss-black corner aero splitter winglet
    const flick = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.088, 0.21), glossBlackMat);
    flick.position.set(side * 0.78, 0.175, 2.20);
    flick.rotation.y = side * -0.45;
    chassis.add(flick);

    // Sculpted trapezoidal outer bumper honeycomb air intakes (matching the green M4 studio photo!)
    const trapShape = new THREE.Shape();
    trapShape.moveTo(-0.18, -0.095);
    trapShape.lineTo(0.16, -0.095);
    trapShape.lineTo(0.21, 0.085);
    trapShape.lineTo(-0.15, 0.098);
    trapShape.closePath();

    const trapBezel = new THREE.Mesh(
      new THREE.ExtrudeGeometry(trapShape, { depth: 0.045, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.01, bevelSegments: 2 }),
      glossBlackMat,
    );
    trapBezel.position.set(side * 0.56, 0.285, 2.265);
    trapBezel.rotation.y = side * -0.34;
    trapBezel.scale.set(side, 1, 1);
    chassis.add(trapBezel);

    const trapHoney = new THREE.Mesh(new THREE.ShapeGeometry(trapShape), honeycombMat);
    trapHoney.position.set(side * 0.578, 0.285, 2.318);
    trapHoney.rotation.y = side * -0.34;
    trapHoney.scale.set(side * 0.90, 0.88, 1);
    chassis.add(trapHoney);
  }

  // Lower center radiator honeycomb intake framed by gloss-black lip
  const lowerFrame = new THREE.Mesh(new THREE.BoxGeometry(0.76, 0.135, 0.065), glossBlackMat);
  lowerFrame.position.set(0, 0.215, 2.355);
  chassis.add(lowerFrame);
  const lowerHoneycomb = new THREE.Mesh(new THREE.PlaneGeometry(0.72, 0.115), honeycombMat);
  lowerHoneycomb.position.set(0, 0.215, 2.392);
  chassis.add(lowerHoneycomb);

  // Iconic Tall Vertical Twin Kidney Grilles (Frameless Hexagonal Top Brow + Horizontal Slats!)
  for (const side of [-1, 1]) {
    const kGroup = new THREE.Group();
    kGroup.position.set(side * 0.205, 0.375, 2.405);
    kGroup.rotation.x = -0.15;
    kGroup.rotation.y = side * -0.09;

    const frameShape = new THREE.Shape();
    frameShape.moveTo(-0.165, 0.195);
    frameShape.quadraticCurveTo(0, 0.232, 0.165, 0.19);
    frameShape.lineTo(0.175, -0.138);
    frameShape.quadraticCurveTo(0.105, -0.205, 0, -0.215);
    frameShape.quadraticCurveTo(-0.11, -0.20, -0.172, -0.118);
    frameShape.closePath();

    const holePath = new THREE.Path();
    holePath.moveTo(-0.138, 0.165);
    holePath.quadraticCurveTo(0, 0.196, 0.138, 0.16);
    holePath.lineTo(0.145, -0.116);
    holePath.quadraticCurveTo(0.085, -0.172, 0, -0.182);
    holePath.quadraticCurveTo(-0.088, -0.172, -0.142, -0.096);
    holePath.closePath();
    frameShape.holes.push(holePath);

    const kFrame = new THREE.Mesh(
      new THREE.ExtrudeGeometry(frameShape, {
        depth: 0.048,
        bevelEnabled: true,
        bevelSize: 0.01,
        bevelThickness: 0.01,
        bevelSegments: 2,
      }),
      glossBlackMat,
    );
    kFrame.position.z = -0.025;
    kGroup.add(kFrame);

    const backing = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(holePath.getPoints())), matteBlackMat);
    backing.position.z = -0.015;
    kGroup.add(backing);

    for (let s = 0; s < 6; s++) {
      const sy = -0.13 + s * 0.056;
      const sw = 0.265 - (s === 0 ? 0.04 : 0);
      const slat = new THREE.Mesh(new THREE.BoxGeometry(sw, 0.015, 0.038), glossBlackMat);
      slat.position.set(0, sy, 0.012);
      kGroup.add(slat);
    }

    if (side === -1) {
      const badge = new THREE.Mesh(
        new THREE.PlaneGeometry(0.105, 0.034),
        new THREE.MeshStandardMaterial({ map: textures.m4Badge, roughness: 0.24, metalness: 0.5 }),
      );
      badge.position.set(0.036, 0.11, 0.036);
      kGroup.add(badge);
    }

    chassis.add(kGroup);
  }

  // Sculpted green nose divider between tall twin kidneys
  const noseDivider = new THREE.Mesh(new THREE.BoxGeometry(0.058, 0.425, 0.075), bodyGreenMat);
  noseDivider.position.set(0, 0.375, 2.404);
  noseDivider.rotation.x = -0.15;
  chassis.add(noseDivider);

  // BMW Roundel Emblem
  const roundelMesh = new THREE.Mesh(
    new THREE.CircleGeometry(0.052, 24),
    new THREE.MeshStandardMaterial({
      map: textures.bmwRoundel,
      roughness: 0.16,
      metalness: 0.35,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  roundelMesh.position.set(0, 0.618, 2.345);
  roundelMesh.rotation.x = -Math.PI * 0.37;
  chassis.add(roundelMesh);

  // Flush Front License Plate
  const frontPlate = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.135),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.35, metalness: 0.12 }),
  );
  frontPlate.position.set(0, 0.378, 2.454);
  frontPlate.rotation.x = -0.14;
  chassis.add(frontPlate);

  // === 10. Sleek Wrap-Around Almond BMW Laserlight Headlights (Conforming to Curved Fender Nose!) ===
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
  const clearLensGlass = new THREE.MeshPhysicalMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.24,
    roughness: 0.028,
    clearcoat: 1.0,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const headlightPointAt = (side: 1 | -1, u: number, v: number, push = 0) => {
    // u: 0 (narrow inner kidney tip) -> 1 (wide swept fender arch tip)
    // v: 0 (bottom) -> 1 (top)
    const x = side * THREE.MathUtils.lerp(0.36, 0.84, u);
    const z = THREE.MathUtils.lerp(2.35, 1.98, Math.pow(u, 1.12)) + push;
    const midY = THREE.MathUtils.lerp(0.54, 0.625, Math.pow(u, 0.9));
    const halfH = THREE.MathUtils.lerp(0.036, 0.052, Math.sin(u * Math.PI * 0.82)) + (u > 0.72 ? (1 - u) * 0.02 : 0);
    const y = midY + (v - 0.5) * 2 * halfH;
    return { x: x + side * push * 0.48, y, z };
  };

  for (const side of [-1, 1] as const) {
    // Curved dark Laserlight inner housing swept seamlessly into the nose/fender!
    const housingGeo = buildSurface(14, 4, (u, v) => headlightPointAt(side, u, v, -0.015), side === -1);
    chassis.add(new THREE.Mesh(housingGeo, glossBlackMat));

    // Curved crystal outer polycarbonate lens cover
    const outerCoverGeo = buildSurface(14, 4, (u, v) => headlightPointAt(side, u, v, 0.022), side === -1);
    chassis.add(new THREE.Mesh(outerCoverGeo, clearLensGlass));

    // Twin iconic ice-white hexagonal U-blade DRLs + glowing vivid blue Laserlight accents!
    for (const [u0, u1] of [[0.14, 0.48], [0.52, 0.86]]) {
      const drlPts = [
        headlightPointAt(side, u0, 0.82, 0.01),
        headlightPointAt(side, u0 + 0.03, 0.20, 0.012),
        headlightPointAt(side, u1 - 0.03, 0.20, 0.012),
        headlightPointAt(side, u1, 0.80, 0.01),
      ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
      chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(drlPts), 14, 0.0085, 6, false), headlightDrlMat));

      const pLaser = headlightPointAt(side, (u0 + u1) * 0.5, 0.52, 0.008);
      const laser = new THREE.Mesh(new THREE.SphereGeometry(0.016, 10, 10), blueLaserMat);
      laser.scale.set(1.5, 0.45, 0.9);
      laser.position.set(pLaser.x, pLaser.y, pLaser.z);
      laser.rotation.y = side * 0.42;
      chassis.add(laser);

      const proj = new THREE.Mesh(new THREE.SphereGeometry(0.018, 10, 10), headlightLensMat);
      proj.position.set(pLaser.x - side * 0.004, pLaser.y + 0.004, pLaser.z - 0.006);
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

  // === 11. Sleek Wrap-Around Smoked OLED L-Blade Taillights, Reverse Lights, Diffuser & Quad Exhaust ===
  const spoilerShape = new THREE.Shape();
  spoilerShape.moveTo(-0.78, -0.02);
  spoilerShape.quadraticCurveTo(0, 0.078, 0.78, -0.02);
  spoilerShape.lineTo(0.75, -0.10);
  spoilerShape.quadraticCurveTo(0, -0.02, -0.75, -0.10);
  spoilerShape.closePath();
  const spoilerGeo = new THREE.ExtrudeGeometry(spoilerShape, {
    depth: 0.048,
    bevelEnabled: true,
    bevelSize: 0.01,
    bevelThickness: 0.01,
    bevelSegments: 2,
  });
  spoilerGeo.rotateX(Math.PI / 2 - 0.22);
  const rearSpoiler = new THREE.Mesh(spoilerGeo, carbonMaterial);
  rearSpoiler.position.set(0, 0.916, -2.26);
  rearSpoiler.castShadow = true;
  chassis.add(rearSpoiler);

  const rearRoundel = new THREE.Mesh(
    new THREE.CircleGeometry(0.048, 22),
    new THREE.MeshStandardMaterial({ map: textures.bmwRoundel, roughness: 0.2, metalness: 0.35 }),
  );
  rearRoundel.rotation.y = Math.PI;
  rearRoundel.position.set(0, 0.77, -2.378);
  chassis.add(rearRoundel);

  const plateMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.17),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.35, metalness: 0.15 }),
  );
  plateMesh.rotation.y = Math.PI;
  plateMesh.position.set(0, 0.56, -2.378);
  chassis.add(plateMesh);

  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0xcc1118,
    emissive: new THREE.Color(0xff111b),
    emissiveIntensity: 1.0,
    roughness: 0.14,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: new THREE.Color(0xff0a12),
    emissiveIntensity: 0.45,
    roughness: 0.1,
  });
  const reverseLightMat = new THREE.MeshStandardMaterial({
    color: 0xeef4ff,
    emissive: new THREE.Color(0xffffff),
    emissiveIntensity: 0.0,
    roughness: 0.12,
  });

  const taillightPointAt = (side: 1 | -1, u: number, v: number, push = 0) => {
    const x = side * THREE.MathUtils.lerp(0.28, 0.87, u);
    const z = THREE.MathUtils.lerp(-2.375, -2.14, Math.pow(u, 1.35)) - push;
    const midY = THREE.MathUtils.lerp(0.75, 0.775, u);
    const halfH = THREE.MathUtils.lerp(0.036, 0.056, Math.pow(u, 0.85));
    return { x: x + side * push * 0.45, y: midY + (v - 0.5) * 2 * halfH, z };
  };

  for (const side of [-1, 1] as const) {
    // Sleek smoked wrap-around housing hugging the rear quarter curve
    const tlHouseGeo = buildSurface(12, 4, (u, v) => taillightPointAt(side, u, v, 0.008), side === 1);
    chassis.add(new THREE.Mesh(tlHouseGeo, glossBlackMat));

    const ribbonPts = [
      taillightPointAt(side, 0.06, 0.55, 0.018),
      taillightPointAt(side, 0.35, 0.25, 0.018),
      taillightPointAt(side, 0.72, 0.28, 0.018),
      taillightPointAt(side, 0.94, 0.72, 0.018),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(ribbonPts), 14, 0.013, 6, false), tailLightMat));

    const brakePts = [
      taillightPointAt(side, 0.22, 0.72, 0.018),
      taillightPointAt(side, 0.84, 0.74, 0.018),
    ].map((p) => new THREE.Vector3(p.x, p.y, p.z));
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(brakePts), 8, 0.011, 6, false), brakeLightMat));

    // White LED Reverse light blade
    const revPos = taillightPointAt(side, 0.16, 0.42, 0.018);
    const revBar = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.02, 0.018), reverseLightMat);
    revBar.position.set(revPos.x, revPos.y, revPos.z);
    revBar.rotation.y = side * -0.14;
    chassis.add(revBar);
  }

  // Sculpted Curved Carbon-Fiber Rear Diffuser + Aero Fins
  const diffShape = new THREE.Shape();
  diffShape.moveTo(-0.74, 0);
  diffShape.quadraticCurveTo(0, 0.045, 0.74, 0);
  diffShape.lineTo(0.70, 0.19);
  diffShape.quadraticCurveTo(0, 0.23, -0.70, 0.19);
  diffShape.closePath();
  const diffuser = new THREE.Mesh(
    new THREE.ExtrudeGeometry(diffShape, { depth: 0.18, bevelEnabled: true, bevelSize: 0.012, bevelThickness: 0.012, bevelSegments: 2 }),
    carbonMaterial,
  );
  diffuser.position.set(0, 0.165, -2.37);
  chassis.add(diffuser);
  for (const fx of [-0.30, -0.10, 0.10, 0.30]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.165, 0.19), glossBlackMat);
    fin.position.set(fx, 0.23, -2.325);
    chassis.add(fin);
  }

  // Quad M-Sport Chamfered Exhaust Tips + Backfire Flame Cones
  const exhaustPositions: THREE.Object3D[] = [];
  const exhaustFlames: THREE.Mesh[] = [];
  const flameMat = new THREE.MeshBasicMaterial({
    color: 0xffaa33,
    transparent: true,
    opacity: 0,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
  const flameGeo = new THREE.ConeGeometry(0.046, 0.34, 8);
  flameGeo.rotateX(-Math.PI / 2);

  for (const ex of [-0.55, -0.42, 0.42, 0.55]) {
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.046, 0.046, 0.17, 22, 1, true), exhaustChromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(ex, 0.235, -2.365);
    chassis.add(pipe);

    const lip = new THREE.Mesh(new THREE.TorusGeometry(0.046, 0.005, 8, 22), exhaustChromeMat);
    lip.position.set(ex, 0.235, -2.448);
    chassis.add(lip);

    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.042, 16), new THREE.MeshBasicMaterial({ color: 0x050608 }));
    hole.rotation.y = Math.PI;
    hole.position.set(ex, 0.235, -2.39);
    chassis.add(hole);

    const anchor = new THREE.Object3D();
    anchor.position.set(ex, 0.235, -2.45);
    chassis.add(anchor);
    exhaustPositions.push(anchor);

    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(ex, 0.235, -2.60);
    chassis.add(flame);
    exhaustFlames.push(flame);
  }

  // === 12. Tight Staggered Forged 826M Mesh Wheels ===
  const fl = buildWheel(WHEEL_RADIUS, 0.275, 1, textures);
  fl.steerPivot.position.set(0.845, WHEEL_RADIUS, AXLE_F_Z);
  root.add(fl.steerPivot);

  const fr = buildWheel(WHEEL_RADIUS, 0.275, -1, textures);
  fr.steerPivot.position.set(-0.845, WHEEL_RADIUS, AXLE_F_Z);
  root.add(fr.steerPivot);

  const rl = buildWheel(WHEEL_RADIUS, 0.305, 1, textures);
  rl.steerPivot.position.set(0.87, WHEEL_RADIUS, AXLE_R_Z);
  root.add(rl.steerPivot);

  const rr = buildWheel(WHEEL_RADIUS, 0.305, -1, textures);
  rr.steerPivot.position.set(-0.87, WHEEL_RADIUS, AXLE_R_Z);
  root.add(rr.steerPivot);

  const shadowGeo = new THREE.PlaneGeometry(2.65, 5.58);
  shadowGeo.rotateX(-Math.PI / 2);
  const contactShadowMesh = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.74,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -1,
    }),
  );
  contactShadowMesh.position.set(0, 0.025, 0);
  root.add(contactShadowMesh);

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
        m.clearcoatRoughness = 0.024 - w * 0.014;
        m.envMapIntensity = 1.65 + w * 0.45;
      }
      carbonMaterial.clearcoatRoughness = 0.032 - w * 0.016;
    },
  };
}
