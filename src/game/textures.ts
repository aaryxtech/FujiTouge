import * as THREE from 'three';

function hash2D(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function makeCanvas(w: number, h: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;
  return [canvas, ctx];
}

function configureTexture(
  tex: THREE.CanvasTexture,
  anisotropy: number,
  isColor: boolean,
  repeatX = 1,
  repeatY = 1,
  wrap: THREE.Wrapping = THREE.RepeatWrapping,
): THREE.CanvasTexture {
  tex.colorSpace = isColor ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.wrapS = wrap;
  tex.wrapT = wrap;
  tex.repeat.set(repeatX, repeatY);
  tex.anisotropy = anisotropy;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.needsUpdate = true;
  return tex;
}

export interface ProceduralTextureSet {
  // Car
  carbonMap: THREE.CanvasTexture;
  carbonRoughnessMap: THREE.CanvasTexture;
  carbonBumpMap: THREE.CanvasTexture;
  bmwRoundel: THREE.CanvasTexture;
  m4Badge: THREE.CanvasTexture;
  licensePlate: THREE.CanvasTexture;
  brakeDiscMap: THREE.CanvasTexture;
  brakeDiscBump: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  gaugeScreen: THREE.CanvasTexture;
  hoodStripeMap: THREE.CanvasTexture;
  trunkStripeMap: THREE.CanvasTexture;

  // Road & Track
  asphaltMap: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  curbMap: THREE.CanvasTexture;
  gantryBanner: THREE.CanvasTexture;

  // Terrain & Nature
  rockMap: THREE.CanvasTexture;
  rockBump: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;

  // Particles
  smokeSprite: THREE.CanvasTexture;
  sakuraPetal: THREE.CanvasTexture;
  sparkSprite: THREE.CanvasTexture;
  softGlow: THREE.CanvasTexture;
  rainStreak: THREE.CanvasTexture;

  disposeAll: () => void;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTextureSet {
  const all: THREE.Texture[] = [];
  const reg = (t: THREE.CanvasTexture) => {
    all.push(t);
    return t;
  };
  const aniso = Math.min(Math.max(maxAnisotropy, 1), 16);

  // 1. Carbon Fiber 2x2 Twill Weave (Color, Roughness, Bump)
  const [cColor, ccCtx] = makeCanvas(256, 256);
  const [cRough, crCtx] = makeCanvas(256, 256);
  const [cBump, cbCtx] = makeCanvas(256, 256);
  const cell = 16;
  for (let y = 0; y < 256; y += cell) {
    for (let x = 0; x < 256; x += cell) {
      const ix = (x / cell) | 0;
      const iy = (y / cell) | 0;
      const diag = (ix + iy) % 4 < 2;
      if (diag) {
        const g = ccCtx.createLinearGradient(x, y, x + cell, y);
        g.addColorStop(0, '#0a0b0e');
        g.addColorStop(0.5, '#252830');
        g.addColorStop(1, '#0d0f13');
        ccCtx.fillStyle = g;
        crCtx.fillStyle = '#383838';
        cbCtx.fillStyle = '#d0d0d0';
      } else {
        const g = ccCtx.createLinearGradient(x, y, x, y + cell);
        g.addColorStop(0, '#08090b');
        g.addColorStop(0.5, '#1a1d24');
        g.addColorStop(1, '#0a0c10');
        ccCtx.fillStyle = g;
        crCtx.fillStyle = '#585858';
        cbCtx.fillStyle = '#606060';
      }
      ccCtx.fillRect(x, y, cell, cell);
      crCtx.fillRect(x, y, cell, cell);
      cbCtx.fillRect(x, y, cell, cell);
      ccCtx.strokeStyle = 'rgba(0,0,0,0.45)';
      ccCtx.lineWidth = 1;
      ccCtx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
    }
  }
  const carbonMap = reg(configureTexture(new THREE.CanvasTexture(cColor), aniso, true, 6, 6));
  const carbonRoughnessMap = reg(configureTexture(new THREE.CanvasTexture(cRough), aniso, false, 6, 6));
  const carbonBumpMap = reg(configureTexture(new THREE.CanvasTexture(cBump), aniso, false, 6, 6));

  // 2. BMW Roundel Emblem
  const [rC, rCtx] = makeCanvas(256, 256);
  rCtx.clearRect(0, 0, 256, 256);
  rCtx.beginPath();
  rCtx.arc(128, 128, 122, 0, Math.PI * 2);
  rCtx.fillStyle = '#dce2ea';
  rCtx.fill();
  rCtx.beginPath();
  rCtx.arc(128, 128, 112, 0, Math.PI * 2);
  rCtx.fillStyle = '#0c0e12';
  rCtx.fill();
  rCtx.beginPath();
  rCtx.arc(128, 128, 72, 0, Math.PI * 2);
  rCtx.fillStyle = '#ffffff';
  rCtx.fill();
  // Quadrants
  rCtx.save();
  rCtx.beginPath();
  rCtx.arc(128, 128, 66, 0, Math.PI * 2);
  rCtx.clip();
  rCtx.fillStyle = '#0072c6';
  rCtx.fillRect(0, 0, 128, 128);
  rCtx.fillRect(128, 128, 128, 128);
  rCtx.fillStyle = '#f8fafc';
  rCtx.fillRect(128, 0, 128, 128);
  rCtx.fillRect(0, 128, 128, 128);
  rCtx.restore();
  // Subtle cross lines & specular
  rCtx.strokeStyle = '#c8d0dc';
  rCtx.lineWidth = 4;
  rCtx.beginPath();
  rCtx.moveTo(62, 128);
  rCtx.lineTo(194, 128);
  rCtx.moveTo(128, 62);
  rCtx.lineTo(128, 194);
  rCtx.stroke();
  rCtx.fillStyle = '#e8edf4';
  rCtx.font = 'bold 28px Arial, sans-serif';
  rCtx.textAlign = 'center';
  rCtx.textBaseline = 'middle';
  rCtx.save();
  rCtx.translate(128, 128);
  rCtx.rotate(-0.6);
  rCtx.fillText('B', 0, -91);
  rCtx.rotate(0.6);
  rCtx.fillText('M', 0, -91);
  rCtx.rotate(0.6);
  rCtx.fillText('W', 0, -91);
  rCtx.restore();
  const bmwRoundel = reg(
    configureTexture(new THREE.CanvasTexture(rC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 3. M4 Grille Badge
  const [mC, mCtx] = makeCanvas(256, 80);
  mCtx.fillStyle = '#111318';
  mCtx.fillRect(0, 0, 256, 80);
  // M stripes
  const drawStripe = (ox: number, col: string) => {
    mCtx.fillStyle = col;
    mCtx.beginPath();
    mCtx.moveTo(ox + 18, 14);
    mCtx.lineTo(ox + 42, 14);
    mCtx.lineTo(ox + 22, 66);
    mCtx.lineTo(ox - 2, 66);
    mCtx.closePath();
    mCtx.fill();
  };
  drawStripe(18, '#009ad9');
  drawStripe(44, '#1b3f94');
  drawStripe(70, '#e3212a');
  mCtx.fillStyle = '#f2f5f9';
  mCtx.font = 'italic bold 56px Arial, sans-serif';
  mCtx.textBaseline = 'middle';
  mCtx.fillText('M4', 118, 43);
  const m4Badge = reg(
    configureTexture(new THREE.CanvasTexture(mC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 4. Japanese Touge License Plate
  const [pC, pCtx] = makeCanvas(512, 256);
  pCtx.fillStyle = '#f2f5f0';
  pCtx.fillRect(0, 0, 512, 256);
  pCtx.strokeStyle = '#1b5e36';
  pCtx.lineWidth = 10;
  pCtx.strokeRect(8, 8, 496, 240);
  pCtx.fillStyle = '#144d2a';
  pCtx.font = 'bold 42px sans-serif';
  pCtx.textAlign = 'center';
  pCtx.fillText('富士山  302', 256, 68);
  pCtx.font = 'bold 118px monospace';
  pCtx.fillText('84-04', 290, 190);
  pCtx.font = 'bold 58px sans-serif';
  pCtx.fillText('も', 88, 178);
  const licensePlate = reg(
    configureTexture(new THREE.CanvasTexture(pC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 5. Drilled Ceramic Brake Rotor
  const [bdC, bdCtx] = makeCanvas(512, 512);
  const [bdB, bdbCtx] = makeCanvas(512, 512);
  bdCtx.fillStyle = '#484d55';
  bdCtx.fillRect(0, 0, 512, 512);
  bdbCtx.fillStyle = '#909090';
  bdbCtx.fillRect(0, 0, 512, 512);
  // Radial brushed rings
  for (let r = 80; r < 252; r += 2) {
    const shade = 115 + Math.sin(r * 0.7) * 18 + (hash2D(r, 3) - 0.5) * 14;
    bdCtx.strokeStyle = `rgb(${shade},${shade + 2},${shade + 6})`;
    bdCtx.lineWidth = 1.6;
    bdCtx.beginPath();
    bdCtx.arc(256, 256, r, 0, Math.PI * 2);
    bdCtx.stroke();
  }
  // Cross-drilled holes
  for (let a = 0; a < 18; a++) {
    const baseAngle = (a / 18) * Math.PI * 2;
    for (let k = 0; k < 4; k++) {
      const r = 132 + k * 28;
      const ang = baseAngle + k * 0.085;
      const hx = 256 + Math.cos(ang) * r;
      const hy = 256 + Math.sin(ang) * r;
      bdCtx.fillStyle = '#181a1e';
      bdCtx.beginPath();
      bdCtx.arc(hx, hy, 5.5, 0, Math.PI * 2);
      bdCtx.fill();
      bdbCtx.fillStyle = '#101010';
      bdbCtx.beginPath();
      bdbCtx.arc(hx, hy, 6, 0, Math.PI * 2);
      bdbCtx.fill();
    }
  }
  // Hat center
  bdCtx.fillStyle = '#252830';
  bdCtx.beginPath();
  bdCtx.arc(256, 256, 108, 0, Math.PI * 2);
  bdCtx.fill();
  const brakeDiscMap = reg(
    configureTexture(new THREE.CanvasTexture(bdC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );
  const brakeDiscBump = reg(
    configureTexture(new THREE.CanvasTexture(bdB), aniso, false, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 6. Soft Contact Shadow Under Car
  const [csC, csCtx] = makeCanvas(512, 512);
  csCtx.clearRect(0, 0, 512, 512);
  const csG = csCtx.createRadialGradient(256, 256, 40, 256, 256, 240);
  csG.addColorStop(0, 'rgba(0,0,0,0.88)');
  csG.addColorStop(0.55, 'rgba(0,0,0,0.62)');
  csG.addColorStop(0.82, 'rgba(0,0,0,0.22)');
  csG.addColorStop(1, 'rgba(0,0,0,0)');
  csCtx.fillStyle = csG;
  csCtx.fillRect(0, 0, 512, 512);
  const contactShadow = reg(
    configureTexture(new THREE.CanvasTexture(csC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 7. Interior Digital Gauge Screen
  const [gC, gCtx] = makeCanvas(512, 160);
  gCtx.fillStyle = '#070b12';
  gCtx.fillRect(0, 0, 512, 160);
  // M accent stripes
  gCtx.fillStyle = '#0091e2';
  gCtx.fillRect(10, 12, 80, 6);
  gCtx.fillStyle = '#253f8f';
  gCtx.fillRect(92, 12, 80, 6);
  gCtx.fillStyle = '#e31d2b';
  gCtx.fillRect(174, 12, 80, 6);
  // Tacho arc left & right
  gCtx.strokeStyle = '#ff3040';
  gCtx.lineWidth = 10;
  gCtx.beginPath();
  gCtx.arc(110, 118, 60, Math.PI, Math.PI * 1.65);
  gCtx.stroke();
  gCtx.strokeStyle = '#38bdf8';
  gCtx.lineWidth = 10;
  gCtx.beginPath();
  gCtx.arc(402, 118, 60, Math.PI * 1.35, Math.PI * 2);
  gCtx.stroke();
  gCtx.fillStyle = '#e2e8f0';
  gCtx.font = 'bold 42px monospace';
  gCtx.textAlign = 'center';
  gCtx.fillText('M4', 256, 86);
  gCtx.font = '18px monospace';
  gCtx.fillStyle = '#94a3b8';
  gCtx.fillText('SPORT+', 256, 118);
  const gaugeScreen = reg(
    configureTexture(new THREE.CanvasTexture(gC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 8. Hood & Trunk Paint Stripe Texture (Exact 1024px match to attached BMW M4 photo)
  const paintHood = (hasVents: boolean) => {
    const S = 1024;
    const [hc, hctx] = makeCanvas(S, S);
    // Deep metallic Toronto Red crimson base matching photo lighting
    const baseG = hctx.createLinearGradient(0, 0, S, 0);
    baseG.addColorStop(0, '#9d0710');
    baseG.addColorStop(0.16, '#c80c17');
    baseG.addColorStop(0.5, '#df131f');
    baseG.addColorStop(0.84, '#c80c17');
    baseG.addColorStop(1, '#9d0710');
    hctx.fillStyle = baseG;
    hctx.fillRect(0, 0, S, S);

    // Fine metallic pearl sheen
    for (let i = 0; i < 3200; i++) {
      const px = hash2D(i, 1) * S;
      const py = hash2D(i, 2) * S;
      hctx.fillStyle = i % 2 === 0 ? 'rgba(255,150,150,0.045)' : 'rgba(55,0,0,0.05)';
      hctx.fillRect(px, py, 2, 2);
    }

    // Exact twin wide matte/satin black racing stripes flanking narrow center red strip
    // Center x = 512. Center red gap = 76px (474..550). Each stripe = 162px wide!
    hctx.fillStyle = '#0e0f13';
    hctx.fillRect(312, 0, 162, S);
    hctx.fillRect(550, 0, 162, S);

    // Crisp subtle satin edge highlight along outer border of stripes
    hctx.fillStyle = 'rgba(255,255,255,0.04)';
    hctx.fillRect(312, 0, 4, S);
    hctx.fillRect(708, 0, 4, S);

    if (hasVents) {
      // Sculpted twin recessed hood extractor vents directly inside the twin black stripes
      const drawVent = (vx: number, flip: boolean) => {
        const vw = 122;
        const vy = 490;
        const vh = 325;
        const vg = hctx.createLinearGradient(vx, vy, vx + vw, vy);
        if (!flip) {
          vg.addColorStop(0, 'rgba(0,0,0,0.68)');
          vg.addColorStop(0.65, 'rgba(30,32,38,0.22)');
          vg.addColorStop(1, 'rgba(0,0,0,0.52)');
        } else {
          vg.addColorStop(0, 'rgba(0,0,0,0.52)');
          vg.addColorStop(0.35, 'rgba(30,32,38,0.22)');
          vg.addColorStop(1, 'rgba(0,0,0,0.68)');
        }
        hctx.fillStyle = vg;
        hctx.beginPath();
        hctx.roundRect(vx, vy, vw, vh, 12);
        hctx.fill();

        // Crisp subtle bevel rim matching the hood vent cutouts in the photo
        hctx.strokeStyle = 'rgba(205,22,30,0.42)';
        hctx.lineWidth = 4;
        hctx.beginPath();
        hctx.moveTo(vx + 6, vy + vh - 6);
        hctx.lineTo(vx + vw - 6, vy + vh - 6);
        hctx.stroke();

        hctx.strokeStyle = 'rgba(0,0,0,0.75)';
        hctx.lineWidth = 3;
        hctx.beginPath();
        hctx.roundRect(vx + 4, vy + 4, vw - 8, vh - 8, 10);
        hctx.stroke();
      };
      drawVent(332, false);
      drawVent(570, true);

      // Sleek outer hood power-bulge character lines
      hctx.strokeStyle = 'rgba(255,155,155,0.22)';
      hctx.lineWidth = 6;
      hctx.beginPath();
      hctx.moveTo(212, S);
      hctx.quadraticCurveTo(185, 512, 138, 40);
      hctx.moveTo(812, S);
      hctx.quadraticCurveTo(839, 512, 886, 40);
      hctx.stroke();

      hctx.strokeStyle = 'rgba(70,0,0,0.28)';
      hctx.lineWidth = 4;
      hctx.beginPath();
      hctx.moveTo(220, S);
      hctx.quadraticCurveTo(193, 512, 146, 40);
      hctx.moveTo(804, S);
      hctx.quadraticCurveTo(831, 512, 878, 40);
      hctx.stroke();
    }

    return reg(
      configureTexture(new THREE.CanvasTexture(hc), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
    );
  };
  const hoodStripeMap = paintHood(true);
  const trunkStripeMap = paintHood(false);

  // 9. Japanese Touge Asphalt (Albedo, Roughness with subtle puddles, Bump)
  const [aC, aCtx] = makeCanvas(512, 512);
  const [aR, arCtx] = makeCanvas(512, 512);
  const [aB, abCtx] = makeCanvas(512, 512);
  aCtx.fillStyle = '#25282e';
  aCtx.fillRect(0, 0, 512, 512);
  arCtx.fillStyle = '#c8c8c8'; // rough dry baseline
  arCtx.fillRect(0, 0, 512, 512);
  abCtx.fillStyle = '#808080';
  abCtx.fillRect(0, 0, 512, 512);

  // Aggregate mineral grain
  for (let i = 0; i < 24000; i++) {
    const x = hash2D(i * 1.13, 0.7) * 512;
    const y = hash2D(i * 0.77, 2.3) * 512;
    const v = 26 + Math.floor(hash2D(i, 9.1) * 34);
    const sz = hash2D(i, 4.4) > 0.85 ? 2 : 1.2;
    aCtx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    aCtx.fillRect(x, y, sz, sz);

    const bv = 90 + Math.floor(hash2D(i, 12.7) * 75);
    abCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    abCtx.fillRect(x, y, sz, sz);
  }
  // Darker tire-worn wheel tracks
  const drawTrack = (cx: number) => {
    const tg = aCtx.createLinearGradient(cx - 56, 0, cx + 56, 0);
    tg.addColorStop(0, 'rgba(0,0,0,0)');
    tg.addColorStop(0.5, 'rgba(10,12,16,0.34)');
    tg.addColorStop(1, 'rgba(0,0,0,0)');
    aCtx.fillStyle = tg;
    aCtx.fillRect(cx - 56, 0, 112, 512);

    const rg = arCtx.createLinearGradient(cx - 56, 0, cx + 56, 0);
    rg.addColorStop(0, 'rgba(200,200,200,0)');
    rg.addColorStop(0.5, 'rgba(90,90,90,0.45)');
    rg.addColorStop(1, 'rgba(200,200,200,0)');
    arCtx.fillStyle = rg;
    arCtx.fillRect(cx - 56, 0, 112, 512);
  };
  drawTrack(158);
  drawTrack(354);

  // Subtle puddle roughness variation patches for gorgeous wet sheen
  for (let p = 0; p < 16; p++) {
    const px = hash2D(p, 5.5) * 512;
    const py = hash2D(p, 7.1) * 512;
    const rad = 28 + hash2D(p, 8.2) * 44;
    const pg = arCtx.createRadialGradient(px, py, 2, px, py, rad);
    pg.addColorStop(0, 'rgba(30,30,30,0.5)');
    pg.addColorStop(1, 'rgba(200,200,200,0)');
    arCtx.fillStyle = pg;
    arCtx.beginPath();
    arCtx.arc(px, py, rad, 0, Math.PI * 2);
    arCtx.fill();
  }

  // Crisp Japanese road markings: white outer shoulders
  aCtx.fillStyle = 'rgba(232,236,240,0.88)';
  aCtx.fillRect(20, 0, 10, 512);
  aCtx.fillRect(482, 0, 10, 512);
  // Subtle red-white shoulder edge strips
  aCtx.fillStyle = 'rgba(220,224,230,0.22)';
  aCtx.fillRect(36, 0, 4, 512);
  aCtx.fillRect(472, 0, 4, 512);

  // Center dashed white + subtle amber touge median
  aCtx.fillStyle = 'rgba(245,180,45,0.88)';
  for (let y = 0; y < 512; y += 128) {
    aCtx.fillRect(250, y + 12, 4, 82);
    aCtx.fillRect(258, y + 12, 4, 82);
  }
  const asphaltMap = reg(configureTexture(new THREE.CanvasTexture(aC), aniso, true, 1, 1));
  const asphaltRoughness = reg(configureTexture(new THREE.CanvasTexture(aR), aniso, false, 1, 1));
  const asphaltBump = reg(configureTexture(new THREE.CanvasTexture(aB), aniso, false, 1, 1));

  // 10. Red & White Apex Rumble Curb
  const [cuC, cuCtx] = makeCanvas(256, 256);
  for (let y = 0; y < 256; y += 64) {
    cuCtx.fillStyle = (y / 64) % 2 === 0 ? '#d92626' : '#e8eaed';
    cuCtx.fillRect(0, y, 256, 64);
    cuCtx.fillStyle = 'rgba(0,0,0,0.16)';
    cuCtx.fillRect(0, y + 58, 256, 6);
  }
  const curbMap = reg(configureTexture(new THREE.CanvasTexture(cuC), aniso, true, 1, 1));

  // 11. Overhead Start/Finish Japanese Gantry Banner
  const [gbC, gbCtx] = makeCanvas(1024, 160);
  gbCtx.fillStyle = '#0f131a';
  gbCtx.fillRect(0, 0, 1024, 160);
  // M accent stripes along left/right
  gbCtx.fillStyle = '#0072c6';
  gbCtx.fillRect(0, 0, 32, 160);
  gbCtx.fillStyle = '#1b3f94';
  gbCtx.fillRect(32, 0, 24, 160);
  gbCtx.fillStyle = '#d91c2b';
  gbCtx.fillRect(56, 0, 28, 160);
  gbCtx.fillStyle = '#d91c2b';
  gbCtx.fillRect(940, 0, 28, 160);
  gbCtx.fillStyle = '#1b3f94';
  gbCtx.fillRect(968, 0, 24, 160);
  gbCtx.fillStyle = '#0072c6';
  gbCtx.fillRect(992, 0, 32, 160);
  // Checkered subtle top/bottom edge
  for (let x = 84; x < 940; x += 24) {
    gbCtx.fillStyle = ((x / 24) | 0) % 2 === 0 ? '#e5e7eb' : '#181c24';
    gbCtx.fillRect(x, 0, 24, 14);
    gbCtx.fillRect(x, 146, 24, 14);
  }
  gbCtx.fillStyle = '#f8fafc';
  gbCtx.font = 'bold 58px sans-serif';
  gbCtx.textAlign = 'center';
  gbCtx.textBaseline = 'middle';
  gbCtx.fillText('富士峠   FUJI TOUGE   2.0 KM', 512, 82);
  const gantryBanner = reg(
    configureTexture(new THREE.CanvasTexture(gbC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 12. Volcanic Rock Texture (for Terrain & Fuji)
  const [rkC, rkCtx] = makeCanvas(256, 256);
  const [rkB, rkbCtx] = makeCanvas(256, 256);
  rkCtx.fillStyle = '#5c5f58';
  rkCtx.fillRect(0, 0, 256, 256);
  rkbCtx.fillStyle = '#808080';
  rkbCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6000; i++) {
    const x = hash2D(i * 0.61, 3.1) * 256;
    const y = hash2D(i * 0.89, 1.7) * 256;
    const w = 2 + hash2D(i, 6.2) * 8;
    const h = 2 + hash2D(i, 7.8) * 6;
    const d = Math.floor(hash2D(i, 2.2) * 55) - 27;
    rkCtx.fillStyle = `rgb(${115 + d},${116 + d},${112 + d})`;
    rkCtx.fillRect(x, y, w, h);
    rkbCtx.fillStyle = `rgb(${128 + d * 2},${128 + d * 2},${128 + d * 2})`;
    rkbCtx.fillRect(x, y, w, h);
  }
  const rockMap = reg(configureTexture(new THREE.CanvasTexture(rkC), aniso, true, 16, 16));
  const rockBump = reg(configureTexture(new THREE.CanvasTexture(rkB), aniso, false, 16, 16));

  // 13. Tree Bark
  const [bkC, bkCtx] = makeCanvas(128, 256);
  bkCtx.fillStyle = '#3a2a1e';
  bkCtx.fillRect(0, 0, 128, 256);
  for (let i = 0; i < 180; i++) {
    const x = hash2D(i, 1.3) * 128;
    const shade = 38 + Math.floor(hash2D(i, 2.9) * 38);
    bkCtx.fillStyle = `rgb(${shade + 12},${shade},${shade - 10})`;
    bkCtx.fillRect(x, 0, 2 + hash2D(i, 4.1) * 4, 256);
  }
  const barkMap = reg(configureTexture(new THREE.CanvasTexture(bkC), aniso, true, 1, 2));

  // 14. Soft Smoke / Spray Sprite
  const [smC, smCtx] = makeCanvas(128, 128);
  const smG = smCtx.createRadialGradient(64, 64, 4, 64, 64, 62);
  smG.addColorStop(0, 'rgba(255,255,255,0.75)');
  smG.addColorStop(0.4, 'rgba(240,244,248,0.42)');
  smG.addColorStop(0.75, 'rgba(220,226,232,0.12)');
  smG.addColorStop(1, 'rgba(255,255,255,0)');
  smCtx.fillStyle = smG;
  smCtx.fillRect(0, 0, 128, 128);
  const smokeSprite = reg(
    configureTexture(new THREE.CanvasTexture(smC), 1, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 15. Sakura Petal Sprite
  const [skC, skCtx] = makeCanvas(64, 64);
  skCtx.clearRect(0, 0, 64, 64);
  skCtx.fillStyle = '#ffc4d6';
  skCtx.beginPath();
  skCtx.moveTo(32, 54);
  skCtx.bezierCurveTo(6, 36, 10, 8, 28, 12);
  skCtx.lineTo(32, 20);
  skCtx.lineTo(36, 12);
  skCtx.bezierCurveTo(54, 8, 58, 36, 32, 54);
  skCtx.fill();
  const sakuraPetal = reg(
    configureTexture(new THREE.CanvasTexture(skC), 1, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 16. Spark Sprite
  const [spC, spCtx] = makeCanvas(64, 64);
  const spG = spCtx.createRadialGradient(32, 32, 1, 32, 32, 28);
  spG.addColorStop(0, 'rgba(255,255,230,1)');
  spG.addColorStop(0.3, 'rgba(255,180,60,0.9)');
  spG.addColorStop(1, 'rgba(255,80,0,0)');
  spCtx.fillStyle = spG;
  spCtx.fillRect(0, 0, 64, 64);
  const sparkSprite = reg(
    configureTexture(new THREE.CanvasTexture(spC), 1, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 17. Soft Glow Sprite (Lanterns / Headlight halos)
  const [glC, glCtx] = makeCanvas(128, 128);
  const glG = glCtx.createRadialGradient(64, 64, 2, 64, 64, 62);
  glG.addColorStop(0, 'rgba(255,255,255,1)');
  glG.addColorStop(0.25, 'rgba(255,244,210,0.55)');
  glG.addColorStop(0.6, 'rgba(255,200,120,0.12)');
  glG.addColorStop(1, 'rgba(255,180,80,0)');
  glCtx.fillStyle = glG;
  glCtx.fillRect(0, 0, 128, 128);
  const softGlow = reg(
    configureTexture(new THREE.CanvasTexture(glC), 1, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 18. Rain Streak Sprite
  const [rnC, rnCtx] = makeCanvas(16, 128);
  const rnG = rnCtx.createLinearGradient(8, 0, 8, 128);
  rnG.addColorStop(0, 'rgba(220,235,255,0)');
  rnG.addColorStop(0.35, 'rgba(225,240,255,0.65)');
  rnG.addColorStop(0.85, 'rgba(235,245,255,0.85)');
  rnG.addColorStop(1, 'rgba(255,255,255,0)');
  rnCtx.fillStyle = rnG;
  rnCtx.fillRect(5, 0, 6, 128);
  const rainStreak = reg(
    configureTexture(new THREE.CanvasTexture(rnC), 1, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  return {
    carbonMap,
    carbonRoughnessMap,
    carbonBumpMap,
    bmwRoundel,
    m4Badge,
    licensePlate,
    brakeDiscMap,
    brakeDiscBump,
    contactShadow,
    gaugeScreen,
    hoodStripeMap,
    trunkStripeMap,
    asphaltMap,
    asphaltRoughness,
    asphaltBump,
    curbMap,
    gantryBanner,
    rockMap,
    rockBump,
    barkMap,
    smokeSprite,
    sakuraPetal,
    sparkSprite,
    softGlow,
    rainStreak,
    disposeAll: () => {
      for (const t of all) t.dispose();
    },
  };
}
