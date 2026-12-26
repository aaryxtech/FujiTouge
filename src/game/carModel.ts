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
  setBrakeHeat: (heat: number) => void;
  setExhaustFlame: (intensity: number) => void;
  setWetness: (wet: number) => void;
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));
const smoothstep = (e0: number, e1: number, x: number) => {
  const t = clamp((x - e0) / (e1 - e0), 0, 1);
  return t * t * (3 - 2 * t);
};

// Shared M4 G82 coupe width & height profile functions so every panel joins seamlessly!
function bodyHalfWidthAt(z: number): number {
  // Smooth plan-view silhouette matching the attached top-down photo:
  // Rounded nose (z=+2.40), flared front fenders (+1.43), pinched waist (0), wide muscular rear haunches (-1.43), tapered tail (-2.36)
  const base = 0.895;
  const frontFlare = Math.exp(-(((z - 1.43) / 0.56) ** 2)) * 0.088;
  const rearFlare = Math.exp(-(((z + 1.43) / 0.64) ** 2)) * 0.118;
  const waist = Math.exp(-((z / 0.72) ** 2)) * 0.038;

  // Rounded front bumper corners
  const fT = smoothstep(1.62, 2.40, z);
  const frontRound = fT * fT * 0.30 + Math.pow(fT, 5) * 0.24;

  // Rounded rear bumper corners
  const rT = smoothstep(-1.68, -2.36, z);
  const rearRound = rT * rT * 0.24 + Math.pow(rT, 5) * 0.20;

  return Math.max(0.32, base + frontFlare + rearFlare - waist - frontRound - rearRound);
}

function bodyBeltYAt(z: number): number {
  // Flowing beltline: low nose -> rising sculpted hood -> flat window sill -> muscular kicked-up rear haunch -> deck edge
  if (z >= 0.74) {
    const t = smoothstep(0.74, 2.38, z);
    return 0.885 - t * 0.145 - Math.pow(t, 2.6) * 0.145;
  }
  if (z <= -1.05) {
    const kick = Math.exp(-(((z + 1.48) / 0.68) ** 2)) * 0.068;
    const tailDrop = smoothstep(-1.52, -2.36, z) * 0.085;
    return 0.895 + kick - tailDrop;
  }
  return 0.885 + smoothstep(0.74, -1.05, z) * 0.01;
}

function bodyBottomYAt(z: number): number {
  let y = 0.145;
  // Tightly sculpted circular wheel arch cutouts centered over axles
  const dF = Math.abs(z - 1.43);
  const dR = Math.abs(z + 1.43);
  const archR = 0.405;
  const hubY = 0.345;
  if (dF < archR) {
    y = Math.max(y, hubY + Math.sqrt(Math.max(0, archR * archR - dF * dF)) * 0.99);
  }
  if (dR < archR) {
    y = Math.max(y, hubY + Math.sqrt(Math.max(0, archR * archR - dR * dR)) * 0.99);
  }
  // Slight rear bumper diffuser clearance
  if (z < -1.92) {
    y = Math.max(y, 0.18 + smoothstep(-1.92, -2.36, z) * 0.11);
  }
  return y;
}

// Smooth surface builder with explicit winding orientation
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

// Seamless sculpted side shell wrapping all the way around front nose & rear bumper corners
function buildWrapSideShell(side: 1 | -1): THREE.BufferGeometry {
  const segsZ = 68;
  const segsY = 16;
  const zMin = -2.36;
  const zMax = 2.40;

  return buildSurface(
    segsZ,
    segsY,
    (u, v) => {
      const z = zMin + u * (zMax - zMin);
      const halfW = bodyHalfWidthAt(z);
      const beltY = bodyBeltYAt(z);
      const botY = bodyBottomYAt(z);
      const y = botY + v * Math.max(0.06, beltY - botY);

      // Authentic automotive tumblehome curve + subtle fender shoulder ridge + sculpted lower door undercut
      const crown = Math.sin(v * Math.PI * 0.85) * 0.068;
      const shoulderIn = v > 0.72 ? Math.pow((v - 0.72) / 0.28, 1.8) * 0.135 : 0;
      const lowerUndercut = v < 0.28 ? Math.pow((0.28 - v) / 0.28, 1.6) * 0.048 : 0;

      // Crisp M4 side character blade crease running from front gill to rear haunch
      const inMid = smoothstep(-1.75, -1.2, z) * (1 - smoothstep(1.15, 1.75, z));
      const crease = Math.exp(-(((v - 0.56) / 0.085) ** 2)) * 0.022 * inMid;

      // Extra muscular flare bulge right along upper wheel-arch lip
      const fLip = Math.exp(-(((z - 1.43) / 0.44) ** 2)) * smoothstep(0.0, 0.25, 1 - v) * 0.028;
      const rLip = Math.exp(-(((z + 1.43) / 0.48) ** 2)) * smoothstep(0.0, 0.25, 1 - v) * 0.036;

      // Soft longitudinal nose/tail wrap curvature
      const noseCurve = smoothstep(2.05, 2.40, z) * (1 - v) * 0.025;
      const tailCurve = smoothstep(-2.02, -2.36, z) * (1 - v) * 0.02;

      const x = side * Math.max(0.02, halfW + crown + crease + fLip + rLip - shoulderIn - lowerUndercut - noseCurve - tailCurve);
      return { x, y, z };
    },
    side === 1,
  );
}

// Sculpted front and rear curved bumper fascia closing the body shell seamlessly
function buildEndFascia(isFront: boolean): THREE.BufferGeometry {
  const segsY = 14;
  const segsX = 32;
  const baseZ = isFront ? 2.40 : -2.36;
  const dir = isFront ? 1 : -1;

  return buildSurface(
    segsY,
    segsX,
    (u, v) => {
      // u: bottom -> top, v: left (-1) -> right (+1)
      const nx = (v - 0.5) * 2;
      const absX = Math.abs(nx);
      const topY = isFront ? 0.61 - absX * absX * 0.055 : 0.855 - absX * absX * 0.055;
      const botY = isFront ? 0.145 + absX * absX * 0.015 : 0.24 + absX * absX * 0.04;
      const y = botY + u * (topY - botY);

      const widthRefZ = isFront ? 2.28 : -2.26;
      const maxX = bodyHalfWidthAt(widthRefZ) * 1.02 + 0.08 * (1 - Math.abs(u - 0.45));
      const x = nx * maxX;

      // Smooth wraparound curvature in Z so corners merge right into wrapSideShell!
      const wrapBack = Math.pow(absX, 2.15) * (isFront ? 0.28 : 0.22);
      // Slight sculpted forward chin & upper nose tuck
      const verticalCurve = Math.sin(u * Math.PI) * (isFront ? 0.045 : 0.032) - u * u * (isFront ? 0.048 : 0.025);
      const z = baseZ + dir * (verticalCurve - wrapBack);
      return { x, y, z };
    },
    isFront,
  );
}

// Forged BMW M 826M Y-spoke wheel assembly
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

  const rimR = radius * 0.685;
  const hw = width * 0.5;
  const profile = [
    new THREE.Vector2(rimR - 0.01, -hw + 0.018),
    new THREE.Vector2(rimR + 0.014, -hw),
    new THREE.Vector2(radius - 0.026, -hw),
    new THREE.Vector2(radius, -hw + 0.034),
    new THREE.Vector2(radius, hw - 0.034),
    new THREE.Vector2(radius - 0.026, hw),
    new THREE.Vector2(rimR + 0.014, hw),
    new THREE.Vector2(rimR - 0.01, hw - 0.018),
  ];
  const tireGeo = new THREE.LatheGeometry(profile, 40);
  tireGeo.rotateZ(Math.PI / 2);
  const tireMat = new THREE.MeshStandardMaterial({
    color: 0x15171b,
    roughness: 0.84,
    metalness: 0.04,
  });
  const tireMesh = new THREE.Mesh(tireGeo, tireMat);
  tireMesh.castShadow = true;
  tireMesh.receiveShadow = true;
  spinGroup.add(tireMesh);

  const barrelMat = new THREE.MeshStandardMaterial({
    color: 0x12151a,
    roughness: 0.18,
    metalness: 0.94,
  });
  const lipGeo = new THREE.TorusGeometry(rimR, 0.017, 12, 40);
  lipGeo.rotateY(Math.PI / 2);
  const outerLip = new THREE.Mesh(lipGeo, barrelMat);
  outerLip.position.x = side * (hw - 0.022);
  spinGroup.add(outerLip);

  const innerBarrelGeo = new THREE.CylinderGeometry(rimR - 0.008, rimR - 0.008, width * 0.84, 32, 1, true);
  innerBarrelGeo.rotateZ(Math.PI / 2);
  const innerBarrel = new THREE.Mesh(
    innerBarrelGeo,
    new THREE.MeshStandardMaterial({
      color: 0x0e1015,
      roughness: 0.28,
      metalness: 0.9,
      side: THREE.DoubleSide,
    }),
  );
  spinGroup.add(innerBarrel);

  // Crisp 5-split Y-spokes with diamond-cut silver edge
  const spokeMat = new THREE.MeshStandardMaterial({ color: 0x1a1e26, roughness: 0.18, metalness: 0.94 });
  const edgeMat = new THREE.MeshStandardMaterial({ color: 0xb6c0cf, roughness: 0.16, metalness: 0.96 });
  for (let i = 0; i < 5; i++) {
    const baseAngle = (i / 5) * Math.PI * 2;
    for (const fork of [-1, 1]) {
      const a1 = baseAngle + fork * 0.115;
      const midR = rimR * 0.54;
      const spoke = new THREE.Mesh(new THREE.BoxGeometry(0.025, rimR * 0.94, 0.022), spokeMat);
      spoke.position.set(side * (hw - 0.052), Math.cos(a1) * midR, Math.sin(a1) * midR);
      spoke.rotation.x = -(a1 + fork * 0.24);
      spoke.rotation.z = side * 0.09;
      spinGroup.add(spoke);

      const accent = new THREE.Mesh(new THREE.BoxGeometry(0.005, rimR * 0.82, 0.008), edgeMat);
      accent.position.set(side * (hw - 0.038), Math.cos(a1) * midR, Math.sin(a1) * midR);
      accent.rotation.x = -(a1 + fork * 0.24);
      accent.rotation.z = side * 0.09;
      spinGroup.add(accent);
    }
  }

  const hub = new THREE.Mesh(new THREE.CylinderGeometry(0.068, 0.074, 0.055, 24), spokeMat);
  hub.rotation.z = Math.PI / 2;
  hub.position.x = side * (hw - 0.05);
  spinGroup.add(hub);

  const capGeo = new THREE.CircleGeometry(0.038, 24);
  capGeo.rotateY(side > 0 ? Math.PI / 2 : -Math.PI / 2);
  const cap = new THREE.Mesh(
    capGeo,
    new THREE.MeshStandardMaterial({ map: textures.bmwRoundel, roughness: 0.22, metalness: 0.35 }),
  );
  cap.position.x = side * (hw - 0.021);
  spinGroup.add(cap);

  const brakeDiscMat = new THREE.MeshStandardMaterial({
    map: textures.brakeDiscMap,
    bumpMap: textures.brakeDiscBump,
    bumpScale: 0.008,
    roughness: 0.34,
    metalness: 0.88,
    emissive: new THREE.Color(0xff4400),
    emissiveIntensity: 0,
  });
  const discGeo = new THREE.CylinderGeometry(rimR * 0.82, rimR * 0.82, 0.028, 32);
  discGeo.rotateZ(Math.PI / 2);
  const disc = new THREE.Mesh(discGeo, brakeDiscMat);
  disc.position.x = side * (hw - 0.115);
  spinGroup.add(disc);

  // Crimson 6-piston M brake caliper
  const caliper = new THREE.Mesh(
    new THREE.BoxGeometry(0.076, 0.16, 0.098),
    new THREE.MeshPhysicalMaterial({
      color: 0xd61822,
      roughness: 0.2,
      metalness: 0.45,
      clearcoat: 0.9,
      clearcoatRoughness: 0.08,
    }),
  );
  caliper.position.set(side * (hw - 0.104), 0.04, -rimR * 0.65);
  caliper.rotation.x = 0.22;
  steerPivot.add(caliper);

  return { steerPivot, spinGroup, brakeDiscMat, worldAnchor };
}

export function createBMWM4Model(textures: ProceduralTextureSet): CarModelHandle {
  const root = new THREE.Group();
  const chassis = new THREE.Group();
  root.add(chassis);

  // === Showroom PBR Materials ===
  const bodyRedMat = new THREE.MeshPhysicalMaterial({
    color: 0xc80b17,
    metalness: 0.72,
    roughness: 0.17,
    clearcoat: 1.0,
    clearcoatRoughness: 0.035,
    envMapIntensity: 1.45,
  });

  const hoodPaintMat = new THREE.MeshPhysicalMaterial({
    map: textures.hoodStripeMap,
    metalness: 0.65,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.45,
  });

  const trunkPaintMat = new THREE.MeshPhysicalMaterial({
    map: textures.trunkStripeMap,
    metalness: 0.65,
    roughness: 0.18,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.45,
  });

  const carbonMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x1e2026,
    map: textures.carbonMap,
    roughnessMap: textures.carbonRoughnessMap,
    bumpMap: textures.carbonBumpMap,
    bumpScale: 0.004,
    metalness: 0.34,
    roughness: 0.22,
    clearcoat: 1.0,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.1,
  });

  const matteBlackMat = new THREE.MeshStandardMaterial({
    color: 0x0d0f13,
    roughness: 0.68,
    metalness: 0.22,
  });

  const glossBlackMat = new THREE.MeshPhysicalMaterial({
    color: 0x0a0c10,
    roughness: 0.11,
    metalness: 0.78,
    clearcoat: 0.95,
    clearcoatRoughness: 0.04,
    envMapIntensity: 1.35,
  });

  const glassMaterial = new THREE.MeshPhysicalMaterial({
    color: 0x0c121a,
    metalness: 0.12,
    roughness: 0.04,
    clearcoat: 1.0,
    clearcoatRoughness: 0.02,
    transparent: true,
    opacity: 0.78,
    envMapIntensity: 1.65,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const exhaustChromeMat = new THREE.MeshStandardMaterial({
    color: 0x454b54,
    metalness: 0.96,
    roughness: 0.16,
  });

  const paintMaterials = [bodyRedMat, hoodPaintMat, trunkPaintMat];

  // === 1. Sealed Underbody, Dark Wheel Arch Liners & Carbon Side Skirts ===
  const floorPan = new THREE.Mesh(new THREE.BoxGeometry(1.68, 0.08, 4.30), matteBlackMat);
  floorPan.position.set(0, 0.155, 0.0);
  floorPan.castShadow = true;
  floorPan.receiveShadow = true;
  chassis.add(floorPan);

  // Dark inner chassis tub so zero light ever leaks between panels
  const innerTub = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.56, 3.85), new THREE.MeshStandardMaterial({ color: 0x0b0c10, roughness: 0.9 }));
  innerTub.position.set(0, 0.48, 0.0);
  chassis.add(innerTub);

  for (const wz of [1.43, -1.43]) {
    for (const side of [-1, 1]) {
      const liner = new THREE.Mesh(
        new THREE.CylinderGeometry(0.402, 0.402, 0.40, 28, 1, false, 0, Math.PI),
        new THREE.MeshStandardMaterial({ color: 0x08090c, roughness: 0.95, side: THREE.BackSide }),
      );
      liner.rotation.z = Math.PI / 2;
      liner.position.set(side * 0.72, 0.345, wz);
      chassis.add(liner);

      const backWall = new THREE.Mesh(
        new THREE.CircleGeometry(0.402, 22),
        new THREE.MeshStandardMaterial({ color: 0x07080a, roughness: 0.96 }),
      );
      backWall.rotation.y = side > 0 ? Math.PI / 2 : -Math.PI / 2;
      backWall.position.set(side * 0.54, 0.345, wz);
      chassis.add(backWall);
    }
  }

  for (const side of [-1, 1]) {
    const skirt = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.048, 1.98), carbonMaterial);
    skirt.position.set(side * 0.89, 0.14, 0);
    skirt.castShadow = true;
    chassis.add(skirt);
    const blade = new THREE.Mesh(new THREE.BoxGeometry(0.055, 0.022, 2.02), glossBlackMat);
    blade.position.set(side * 0.945, 0.125, 0);
    chassis.add(blade);
  }

  // === 2. Unified Sculpted Coupe Body Shell (Left/Right Wrap Shells + Curved Front/Rear Fascias) ===
  const leftShell = new THREE.Mesh(buildWrapSideShell(1), bodyRedMat);
  leftShell.castShadow = true;
  leftShell.receiveShadow = true;
  chassis.add(leftShell);

  const rightShell = new THREE.Mesh(buildWrapSideShell(-1), bodyRedMat);
  rightShell.castShadow = true;
  rightShell.receiveShadow = true;
  chassis.add(rightShell);

  const frontFascia = new THREE.Mesh(buildEndFascia(true), bodyRedMat);
  frontFascia.castShadow = true;
  frontFascia.receiveShadow = true;
  chassis.add(frontFascia);

  const rearFascia = new THREE.Mesh(buildEndFascia(false), bodyRedMat);
  rearFascia.castShadow = true;
  rearFascia.receiveShadow = true;
  chassis.add(rearFascia);

  // Seamless shoulder deck strips connecting top of side shells smoothly into hood, cabin & trunk
  for (const side of [-1, 1]) {
    const fenderTop = buildSurface(
      48,
      8,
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
    const ftMesh = new THREE.Mesh(fenderTop, bodyRedMat);
    ftMesh.castShadow = true;
    ftMesh.receiveShadow = true;
    chassis.add(ftMesh);
  }

  // === 3. Signature Sculpted Hood (Red + Twin Matte Black Racing Stripes + Power Dome & Dual Vents) ===
  const hoodGeo = buildSurface(32, 32, (u, v) => {
    const z = 0.70 + u * (2.36 - 0.70);
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const halfW = bodyHalfWidthAt(z) - 0.058 * (1 - smoothstep(1.9, 2.36, z) * 0.45);
    const x = nx * halfW;

    let y = bodyBeltYAt(z) + 0.014 - absX * absX * 0.052;
    // Signature M4 power dome rising gracefully behind the twin kidneys
    const domeW = 0.44 - u * 0.08;
    if (absX < domeW) {
      const d = Math.cos((absX / domeW) * Math.PI * 0.5);
      y += d * 0.044 * (1 - u * 0.28);
    }
    // Deep recessed dual hood extractor vents directly inside the twin black stripes!
    if (u > 0.36 && u < 0.76 && absX > 0.13 && absX < 0.35) {
      const vz = Math.sin(((u - 0.36) / 0.40) * Math.PI);
      const vx = Math.sin(((absX - 0.13) / 0.22) * Math.PI);
      y -= vz * vx * 0.030;
    }
    // Slight front brow curve dipping cleanly over kidney grille top
    y -= smoothstep(0.86, 1.0, u) * 0.025;
    return { x, y, z };
  }, false);
  const hoodMesh = new THREE.Mesh(hoodGeo, hoodPaintMat);
  hoodMesh.castShadow = true;
  hoodMesh.receiveShadow = true;
  chassis.add(hoodMesh);

  // === 4. Sculpted Rear Trunk Deck (with matching Twin Black Racing Stripes!) ===
  const trunkGeo = buildSurface(20, 28, (u, v) => {
    const z = -1.32 - u * (2.34 - 1.32);
    const nx = (v - 0.5) * 2;
    const halfW = bodyHalfWidthAt(z) - 0.065;
    const x = nx * halfW;
    // Gentle fastback slope into crisp integrated ducktail kick right at the spoiler!
    const ducktail = smoothstep(0.76, 1.0, u) * 0.038;
    const y = 0.96 - u * 0.075 - nx * nx * 0.042 + ducktail;
    return { x, y, z };
  }, true);
  const trunkMesh = new THREE.Mesh(trunkGeo, trunkPaintMat);
  trunkMesh.castShadow = true;
  trunkMesh.receiveShadow = true;
  chassis.add(trunkMesh);

  // === 5. Glossy Carbon-Fiber Ribbed Fastback Roof + Shark-Fin Antenna ===
  const roofGeo = buildSurface(26, 26, (u, v) => {
    const z = 0.28 - u * 1.34;
    const nx = (v - 0.5) * 2;
    const absX = Math.abs(nx);
    const halfW = 0.625 - u * 0.022 + Math.sin(u * Math.PI) * 0.026;
    const x = nx * halfW;
    let y = 1.358 - Math.pow(u - 0.34, 2) * 0.22 - absX * absX * 0.046;
    // Twin signature longitudinal aero roof channels matching the photo
    if (absX > 0.27 && absX < 0.43) {
      y -= 0.016;
    }
    return { x, y, z };
  }, true);
  const roofMesh = new THREE.Mesh(roofGeo, carbonMaterial);
  roofMesh.castShadow = true;
  roofMesh.receiveShadow = true;
  chassis.add(roofMesh);

  for (const side of [-1, 1]) {
    const rail = new THREE.Mesh(new THREE.BoxGeometry(0.034, 0.022, 1.32), glossBlackMat);
    rail.position.set(side * 0.605, 1.298, -0.38);
    rail.rotation.x = 0.05;
    chassis.add(rail);
  }

  // Shark-fin antenna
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

  // === 6. Smooth Wraparound Coupe Greenhouse (Curved Windshield, Fastback Glass, Swept Side Windows) ===
  const windshieldGeo = buildSurface(12, 22, (u, v) => {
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

  const rearGlassGeo = buildSurface(12, 22, (u, v) => {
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

  // Smoothly curved wraparound side windows (matching A-pillar, roof arch & C-pillar Hofmeister kink!)
  for (const side of [-1, 1]) {
    const sideGlassGeo = buildSurface(
      20,
      8,
      (u, v) => {
        const z = -1.24 + u * (0.72 - -1.24);
        // Bottom sill follows beltline
        const botY = bodyBeltYAt(z) + 0.015;
        // Top curve hugs roof arch & sweeps down A/C pillars
        let topY = 1.305 - Math.pow((z + 0.32) / 0.92, 2) * 0.065;
        if (z > 0.28) {
          topY = THREE.MathUtils.lerp(1.295, botY + 0.01, smoothstep(0.28, 0.72, z));
        } else if (z < -0.92) {
          topY = THREE.MathUtils.lerp(1.26, botY + 0.01, smoothstep(-0.92, -1.24, z));
        }
        const y = botY + v * Math.max(0.01, topY - botY);
        // Smooth tumblehome inward slope from beltline (0.78) to roof edge (0.61)
        const baseX = bodyHalfWidthAt(z) - 0.105;
        const x = side * THREE.MathUtils.lerp(baseX, 0.615, v * 0.92);
        return { x, y, z };
      },
      side === 1,
    );
    const sideWin = new THREE.Mesh(sideGlassGeo, glassMaterial);
    sideWin.renderOrder = 2;
    chassis.add(sideWin);

    // Sculpted red A-pillar
    const aCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.745, 0.895, 0.74),
      new THREE.Vector3(side * 0.68, 1.12, 0.50),
      new THREE.Vector3(side * 0.615, 1.305, 0.26),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(aCurve, 12, 0.036, 8, false), bodyRedMat));

    // Sculpted red C-pillar fastback arch
    const cCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.608, 1.275, -0.96),
      new THREE.Vector3(side * 0.688, 1.11, -1.22),
      new THREE.Vector3(side * 0.755, 0.955, -1.48),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(cCurve, 12, 0.058, 8, false), bodyRedMat));

    // Continuous red roof arch
    const archCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.615, 1.305, 0.26),
      new THREE.Vector3(side * 0.635, 1.335, -0.35),
      new THREE.Vector3(side * 0.608, 1.275, -0.96),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(archCurve, 14, 0.038, 8, false), bodyRedMat));

    // Gloss black B-pillar trim
    const bPillar = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.36, 0.058), glossBlackMat);
    bPillar.position.set(side * 0.70, 1.10, -0.24);
    bPillar.rotation.z = side * 0.36;
    chassis.add(bPillar);
  }

  // Windshield wipers
  for (const wx of [-0.26, 0.16]) {
    const wiper = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.014, 0.018), matteBlackMat);
    wiper.position.set(wx, 0.915, 0.77);
    wiper.rotation.y = 0.12;
    chassis.add(wiper);
  }

  // === 7. Detailed Interior Cockpit ===
  const interiorMat = new THREE.MeshStandardMaterial({ color: 0x15171d, roughness: 0.86, metalness: 0.05 });
  const dash = new THREE.Mesh(new THREE.BoxGeometry(1.36, 0.28, 0.56), interiorMat);
  dash.position.set(0, 0.78, 0.44);
  chassis.add(dash);

  const screenMesh = new THREE.Mesh(
    new THREE.BoxGeometry(0.56, 0.125, 0.02),
    new THREE.MeshStandardMaterial({
      map: textures.gaugeScreen,
      emissive: new THREE.Color(0xffffff),
      emissiveMap: textures.gaugeScreen,
      emissiveIntensity: 0.8,
      roughness: 0.16,
    }),
  );
  screenMesh.position.set(-0.22, 0.91, 0.34);
  screenMesh.rotation.x = -0.18;
  chassis.add(screenMesh);

  const consoleBox = new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.24, 1.25), interiorMat);
  consoleBox.position.set(0, 0.56, -0.18);
  chassis.add(consoleBox);

  const seatRedMat = new THREE.MeshStandardMaterial({ color: 0xb81a24, roughness: 0.72 });
  for (const sx of [-0.36, 0.36]) {
    const cushion = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.12, 0.48), interiorMat);
    cushion.position.set(sx, 0.46, -0.12);
    chassis.add(cushion);
    const backrest = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.62, 0.12), interiorMat);
    backrest.position.set(sx, 0.77, -0.36);
    backrest.rotation.x = -0.22;
    chassis.add(backrest);
    const headrest = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.18, 0.10), interiorMat);
    headrest.position.set(sx, 1.12, -0.45);
    headrest.rotation.x = -0.14;
    chassis.add(headrest);
    const insert = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.08, 0.125), seatRedMat);
    insert.position.set(sx, 0.92, -0.40);
    insert.rotation.x = -0.22;
    chassis.add(insert);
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
  const topMarker = new THREE.Mesh(new THREE.BoxGeometry(0.018, 0.042, 0.042), new THREE.MeshStandardMaterial({ color: 0xee1c25 }));
  topMarker.position.y = 0.155;
  steeringWheel.add(topMarker);
  chassis.add(steeringWheel);

  // === 8. M-Winged Side Mirrors (Carbon fiber caps) ===
  for (const side of [-1, 1]) {
    const stalk = new THREE.Mesh(new THREE.BoxGeometry(0.15, 0.042, 0.06), glossBlackMat);
    stalk.position.set(side * 0.86, 0.90, 0.50);
    stalk.rotation.z = side * 0.18;
    chassis.add(stalk);

    const cap = new THREE.Mesh(new THREE.BoxGeometry(0.165, 0.092, 0.125), carbonMaterial);
    cap.position.set(side * 0.96, 0.93, 0.47);
    cap.rotation.y = side * -0.18;
    cap.castShadow = true;
    chassis.add(cap);

    const mirrorWing = new THREE.Mesh(new THREE.BoxGeometry(0.048, 0.028, 0.08), glossBlackMat);
    mirrorWing.position.set(side * 0.885, 0.98, 0.47);
    chassis.add(mirrorWing);

    const mirrorGlass = new THREE.Mesh(
      new THREE.PlaneGeometry(0.14, 0.076),
      new THREE.MeshStandardMaterial({ color: 0xaabbd4, metalness: 0.98, roughness: 0.05 }),
    );
    mirrorGlass.rotation.y = Math.PI + side * 0.18;
    mirrorGlass.position.set(side * 0.96, 0.93, 0.405);
    chassis.add(mirrorGlass);
  }

  // === 9. Aggressive Front Splitter, Air Intakes, Tall Twin Kidney Grilles & BMW Roundel ===
  const splitterShape = new THREE.Shape();
  splitterShape.moveTo(-0.88, -0.16);
  splitterShape.quadraticCurveTo(-0.62, 0.24, 0, 0.29);
  splitterShape.quadraticCurveTo(0.62, 0.24, 0.88, -0.16);
  splitterShape.lineTo(0.84, -0.22);
  splitterShape.lineTo(-0.84, -0.22);
  splitterShape.closePath();
  const splitterGeo = new THREE.ExtrudeGeometry(splitterShape, {
    depth: 0.036,
    bevelEnabled: true,
    bevelSize: 0.008,
    bevelThickness: 0.008,
    bevelSegments: 2,
  });
  splitterGeo.rotateX(Math.PI / 2);
  const splitter = new THREE.Mesh(splitterGeo, carbonMaterial);
  splitter.position.set(0, 0.165, 2.21);
  splitter.castShadow = true;
  chassis.add(splitter);

  for (const side of [-1, 1]) {
    // Wraparound side aero corner flicks
    const flick = new THREE.Mesh(new THREE.BoxGeometry(0.22, 0.095, 0.22), carbonMaterial);
    flick.position.set(side * 0.78, 0.185, 2.22);
    flick.rotation.y = side * -0.45;
    chassis.add(flick);

    // Sculpted side bumper intakes
    const intake = new THREE.Mesh(new THREE.BoxGeometry(0.32, 0.22, 0.12), matteBlackMat);
    intake.position.set(side * 0.57, 0.31, 2.31);
    intake.rotation.y = side * -0.34;
    chassis.add(intake);

    const iFin = new THREE.Mesh(new THREE.BoxGeometry(0.024, 0.23, 0.14), glossBlackMat);
    iFin.position.set(side * 0.59, 0.31, 2.325);
    iFin.rotation.z = side * 0.38;
    iFin.rotation.y = side * -0.34;
    chassis.add(iFin);
  }

  // Lower center radiator grille
  const lowerIntake = new THREE.Mesh(new THREE.BoxGeometry(0.72, 0.14, 0.10), matteBlackMat);
  lowerIntake.position.set(0, 0.22, 2.36);
  chassis.add(lowerIntake);

  // Iconic Tall Vertical Twin Kidney Grilles
  for (const side of [-1, 1]) {
    const kGroup = new THREE.Group();
    kGroup.position.set(side * 0.205, 0.375, 2.40);
    kGroup.rotation.x = -0.15;
    kGroup.rotation.y = side * -0.09;

    const frameShape = new THREE.Shape();
    frameShape.moveTo(-0.165, 0.195);
    frameShape.quadraticCurveTo(0, 0.23, 0.165, 0.19);
    frameShape.lineTo(0.175, -0.135);
    frameShape.quadraticCurveTo(0.105, -0.20, 0, -0.21);
    frameShape.quadraticCurveTo(-0.11, -0.195, -0.172, -0.115);
    frameShape.closePath();

    const holePath = new THREE.Path();
    holePath.moveTo(-0.138, 0.165);
    holePath.quadraticCurveTo(0, 0.195, 0.138, 0.16);
    holePath.lineTo(0.145, -0.115);
    holePath.quadraticCurveTo(0.085, -0.17, 0, -0.18);
    holePath.quadraticCurveTo(-0.088, -0.17, -0.142, -0.095);
    holePath.closePath();
    frameShape.holes.push(holePath);

    const kFrame = new THREE.Mesh(
      new THREE.ExtrudeGeometry(frameShape, { depth: 0.048, bevelEnabled: true, bevelSize: 0.01, bevelThickness: 0.01, bevelSegments: 2 }),
      glossBlackMat,
    );
    kFrame.position.z = -0.025;
    kGroup.add(kFrame);

    const backing = new THREE.Mesh(new THREE.ShapeGeometry(new THREE.Shape(holePath.getPoints())), matteBlackMat);
    backing.position.z = -0.015;
    kGroup.add(backing);

    for (let s = 0; s < 6; s++) {
      const sy = -0.13 + s * 0.056;
      const sw = 0.26 - (s === 0 ? 0.04 : 0);
      const slat = new THREE.Mesh(new THREE.BoxGeometry(sw, 0.016, 0.036), glossBlackMat);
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

  // Red nose spine between kidneys
  const noseDivider = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.42, 0.075), bodyRedMat);
  noseDivider.position.set(0, 0.375, 2.398);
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
  roundelMesh.position.set(0, 0.615, 2.34);
  roundelMesh.rotation.x = -Math.PI * 0.37;
  chassis.add(roundelMesh);

  // === 10. Signature Ice-White Dual-L LED Headlights + Real Dynamic SpotLights ===
  const headlightDrlMat = new THREE.MeshStandardMaterial({
    color: 0xeef6ff,
    emissive: new THREE.Color(0xcce8ff),
    emissiveIntensity: 2.2,
    roughness: 0.1,
  });
  const headlightLensMat = new THREE.MeshStandardMaterial({
    color: 0xffffff,
    emissive: new THREE.Color(0xdbeafe),
    emissiveIntensity: 1.6,
    roughness: 0.1,
  });
  const blueLaserMat = new THREE.MeshStandardMaterial({
    color: 0x1d4ed8,
    emissive: new THREE.Color(0x3b82f6),
    emissiveIntensity: 1.35,
  });

  for (const side of [-1, 1]) {
    const hlGroup = new THREE.Group();
    hlGroup.position.set(side * 0.59, 0.56, 2.16);
    hlGroup.rotation.y = side * 0.44;
    hlGroup.rotation.x = -0.18;

    hlGroup.add(new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.102, 0.16), glossBlackMat));

    for (const offset of [-0.095, 0.085]) {
      const drlCurve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(offset - 0.055, 0.026, 0.088),
        new THREE.Vector3(offset - 0.048, -0.026, 0.092),
        new THREE.Vector3(offset + 0.052, -0.026, 0.092),
        new THREE.Vector3(offset + 0.062, 0.02, 0.088),
      ]);
      hlGroup.add(new THREE.Mesh(new THREE.TubeGeometry(drlCurve, 12, 0.009, 6, false), headlightDrlMat));

      const laser = new THREE.Mesh(new THREE.BoxGeometry(0.062, 0.012, 0.016), blueLaserMat);
      laser.position.set(offset + 0.004, 0.002, 0.082);
      hlGroup.add(laser);

      const proj = new THREE.Mesh(new THREE.SphereGeometry(0.019, 10, 10), headlightLensMat);
      proj.position.set(offset + 0.005, 0.005, 0.076);
      hlGroup.add(proj);
    }

    const lens = new THREE.Mesh(
      new THREE.BoxGeometry(0.43, 0.108, 0.024),
      new THREE.MeshPhysicalMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.22,
        roughness: 0.04,
        clearcoat: 1.0,
        depthWrite: false,
      }),
    );
    lens.position.z = 0.092;
    hlGroup.add(lens);

    chassis.add(hlGroup);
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

  // === 11. Sculpted Rear: Curved Carbon Lip Spoiler, OLED Taillights, Diffuser & Quad Exhaust ===
  const spoilerShape = new THREE.Shape();
  spoilerShape.moveTo(-0.78, -0.02);
  spoilerShape.quadraticCurveTo(0, 0.075, 0.78, -0.02);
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
  rearSpoiler.position.set(0, 0.915, -2.26);
  rearSpoiler.castShadow = true;
  chassis.add(rearSpoiler);

  // Rear BMW Roundel
  const rearRoundel = new THREE.Mesh(
    new THREE.CircleGeometry(0.048, 22),
    new THREE.MeshStandardMaterial({ map: textures.bmwRoundel, roughness: 0.2, metalness: 0.35 }),
  );
  rearRoundel.rotation.y = Math.PI;
  rearRoundel.position.set(0, 0.77, -2.378);
  chassis.add(rearRoundel);

  // Japanese Plate
  const plateMesh = new THREE.Mesh(
    new THREE.PlaneGeometry(0.34, 0.17),
    new THREE.MeshStandardMaterial({ map: textures.licensePlate, roughness: 0.35, metalness: 0.15 }),
  );
  plateMesh.rotation.y = Math.PI;
  plateMesh.position.set(0, 0.56, -2.378);
  chassis.add(plateMesh);

  // Smoked OLED L-shaped Taillights
  const tailLightMat = new THREE.MeshStandardMaterial({
    color: 0xcc1118,
    emissive: new THREE.Color(0xff111b),
    emissiveIntensity: 1.0,
    roughness: 0.14,
  });
  const brakeLightMat = new THREE.MeshStandardMaterial({
    color: 0xff2222,
    emissive: new THREE.Color(0xff0a12),
    emissiveIntensity: 0.5,
    roughness: 0.1,
  });

  for (const side of [-1, 1]) {
    const tlHouse = new THREE.Mesh(new THREE.BoxGeometry(0.54, 0.102, 0.11), glossBlackMat);
    tlHouse.position.set(side * 0.56, 0.74, -2.28);
    tlHouse.rotation.y = side * -0.24;
    chassis.add(tlHouse);

    const ribbonCurve = new THREE.CatmullRomCurve3([
      new THREE.Vector3(side * 0.32, 0.74, -2.372),
      new THREE.Vector3(side * 0.56, 0.71, -2.345),
      new THREE.Vector3(side * 0.80, 0.76, -2.22),
    ]);
    chassis.add(new THREE.Mesh(new THREE.TubeGeometry(ribbonCurve, 12, 0.014, 6, false), tailLightMat));

    const brakeBar = new THREE.Mesh(new THREE.BoxGeometry(0.40, 0.026, 0.024), brakeLightMat);
    brakeBar.position.set(side * 0.56, 0.77, -2.325);
    brakeBar.rotation.y = side * -0.24;
    chassis.add(brakeBar);
  }

  // Carbon-Fiber Rear Diffuser + Fins
  const diffuser = new THREE.Mesh(new THREE.BoxGeometry(1.42, 0.19, 0.22), carbonMaterial);
  diffuser.position.set(0, 0.26, -2.26);
  chassis.add(diffuser);
  for (const fx of [-0.40, -0.14, 0.14, 0.40]) {
    const fin = new THREE.Mesh(new THREE.BoxGeometry(0.022, 0.16, 0.18), glossBlackMat);
    fin.position.set(fx, 0.23, -2.32);
    chassis.add(fin);
  }

  // Quad M-Sport Exhaust Tips + Backfire Flame Cones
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
    const pipe = new THREE.Mesh(new THREE.CylinderGeometry(0.045, 0.045, 0.16, 20, 1, true), exhaustChromeMat);
    pipe.rotation.x = Math.PI / 2;
    pipe.position.set(ex, 0.235, -2.36);
    chassis.add(pipe);

    const hole = new THREE.Mesh(new THREE.CircleGeometry(0.042, 16), new THREE.MeshBasicMaterial({ color: 0x050608 }));
    hole.rotation.y = Math.PI;
    hole.position.set(ex, 0.235, -2.39);
    chassis.add(hole);

    const anchor = new THREE.Object3D();
    anchor.position.set(ex, 0.235, -2.44);
    chassis.add(anchor);
    exhaustPositions.push(anchor);

    const flame = new THREE.Mesh(flameGeo, flameMat);
    flame.position.set(ex, 0.235, -2.60);
    chassis.add(flame);
    exhaustFlames.push(flame);
  }

  // === 12. Staggered Forged M Wheels ===
  const wheelRadius = 0.345;
  const fl = buildWheel(wheelRadius, 0.265, 1, textures);
  fl.steerPivot.position.set(0.84, wheelRadius, 1.43);
  root.add(fl.steerPivot);

  const fr = buildWheel(wheelRadius, 0.265, -1, textures);
  fr.steerPivot.position.set(-0.84, wheelRadius, 1.43);
  root.add(fr.steerPivot);

  const rl = buildWheel(wheelRadius, 0.295, 1, textures);
  rl.steerPivot.position.set(0.86, wheelRadius, -1.43);
  root.add(rl.steerPivot);

  const rr = buildWheel(wheelRadius, 0.295, -1, textures);
  rr.steerPivot.position.set(-0.86, wheelRadius, -1.43);
  root.add(rr.steerPivot);

  const shadowGeo = new THREE.PlaneGeometry(2.62, 5.55);
  shadowGeo.rotateX(-Math.PI / 2);
  const contactShadowMesh = new THREE.Mesh(
    shadowGeo,
    new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.72,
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
    headlightBeamLeft,
    headlightBeamRight,
    headlightLensMat,
    headlightDrlMat,
    paintMaterials,
    glassMaterial,
    carbonMaterial,
    contactShadowMesh,
    wheelRadius,
    setHeadlights: (on: boolean) => {
      if (currentHeadlightsOn === on) return;
      currentHeadlightsOn = on;
      headlightBeamLeft.intensity = on ? 68 : 0;
      headlightBeamRight.intensity = on ? 68 : 0;
      headlightDrlMat.emissiveIntensity = on ? 4.0 : 2.1;
      headlightLensMat.emissiveIntensity = on ? 3.8 : 1.0;
      tailLightMat.emissiveIntensity = on ? 2.4 : 1.0;
    },
    setBraking: (braking: number) => {
      brakeLightMat.emissiveIntensity = (currentHeadlightsOn ? 1.0 : 0.45) + braking * 4.2;
      tailLightMat.emissiveIntensity = (currentHeadlightsOn ? 2.4 : 1.0) + braking * 2.2;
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
        m.clearcoatRoughness = 0.04 - w * 0.022;
        m.envMapIntensity = 1.45 + w * 0.45;
      }
      carbonMaterial.clearcoatRoughness = 0.055 - w * 0.025;
    },
  };
}
