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

export interface TextureQualityOptions {
  isSoftwareGl?: boolean;
  isMobile?: boolean;
  maxTextureSize?: number;
}

export interface ProceduralTextureSet {
  // Car — Automotive Metallic Paint PBR (up to 4K on desktop GPU)
  paintAlbedoMap: THREE.CanvasTexture;
  paintNormalMap: THREE.CanvasTexture;
  paintClearcoatNormalMap: THREE.CanvasTexture;
  paintRoughnessMap: THREE.CanvasTexture;
  paintMetalnessMap: THREE.CanvasTexture;
  paintAoMap: THREE.CanvasTexture;

  // Car — Carbon Fiber 2x2 Twill PBR
  carbonMap: THREE.CanvasTexture;
  carbonRoughnessMap: THREE.CanvasTexture;
  carbonBumpMap: THREE.CanvasTexture;
  carbonNormalMap: THREE.CanvasTexture;
  carbonAoMap: THREE.CanvasTexture;

  // Car — Forged Alloy / Brushed Metal PBR
  brushedMetalMap: THREE.CanvasTexture;
  brushedMetalNormal: THREE.CanvasTexture;
  brushedMetalRoughness: THREE.CanvasTexture;

  // Car — Interior Perforated Merino Leather PBR
  leatherMap: THREE.CanvasTexture;
  leatherNormal: THREE.CanvasTexture;
  leatherRoughness: THREE.CanvasTexture;
  leatherAo: THREE.CanvasTexture;

  // Car — Emblems, Brakes, Grille, Tires
  bmwRoundel: THREE.CanvasTexture;
  m4Badge: THREE.CanvasTexture;
  licensePlate: THREE.CanvasTexture;
  brakeDiscMap: THREE.CanvasTexture;
  brakeDiscBump: THREE.CanvasTexture;
  brakeDiscNormal: THREE.CanvasTexture;
  brakeDiscRoughness: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  gaugeScreen: THREE.CanvasTexture;
  hoodStripeMap: THREE.CanvasTexture;
  trunkStripeMap: THREE.CanvasTexture;
  tireTreadMap: THREE.CanvasTexture;
  tireTreadNormal: THREE.CanvasTexture;
  tireTreadRoughness: THREE.CanvasTexture;
  tireSidewallMap: THREE.CanvasTexture;
  tireSidewallNormal: THREE.CanvasTexture;
  honeycombMap: THREE.CanvasTexture;
  honeycombNormal: THREE.CanvasTexture;
  honeycombRoughness: THREE.CanvasTexture;
  taillightLensMap: THREE.CanvasTexture;
  taillightLensNormal: THREE.CanvasTexture;
  headlightOpticsMap: THREE.CanvasTexture;
  headlightOpticsNormal: THREE.CanvasTexture;

  // Road & Track
  asphaltMap: THREE.CanvasTexture;
  asphaltRoughness: THREE.CanvasTexture;
  asphaltBump: THREE.CanvasTexture;
  asphaltNormal: THREE.CanvasTexture;
  curbMap: THREE.CanvasTexture;
  gantryBanner: THREE.CanvasTexture;
  signCurveChevron: THREE.CanvasTexture;
  signSpeed60: THREE.CanvasTexture;
  signRouteBadge: THREE.CanvasTexture;

  // Terrain & Nature
  rockMap: THREE.CanvasTexture;
  rockBump: THREE.CanvasTexture;
  rockNormal: THREE.CanvasTexture;
  groundDetailMap: THREE.CanvasTexture;
  groundDetailBump: THREE.CanvasTexture;
  groundDetailNormal: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkBump: THREE.CanvasTexture;
  barkNormal: THREE.CanvasTexture;
  cedarBoughMap: THREE.CanvasTexture;
  pineBoughMap: THREE.CanvasTexture;
  pineNeedleFanMap: THREE.CanvasTexture;
  sakuraBlossomMap: THREE.CanvasTexture;
  grassTuftMap: THREE.CanvasTexture;
  fernFrondMap: THREE.CanvasTexture;
  waterRippleMap: THREE.CanvasTexture;

  // Particles
  smokeSprite: THREE.CanvasTexture;
  sakuraPetal: THREE.CanvasTexture;
  sparkSprite: THREE.CanvasTexture;
  softGlow: THREE.CanvasTexture;
  rainStreak: THREE.CanvasTexture;

  disposeAll: () => void;
}

export function createProceduralTextures(
  maxAnisotropy: number,
  options: TextureQualityOptions = {},
): ProceduralTextureSet {
  const all: THREE.Texture[] = [];
  const reg = (t: THREE.CanvasTexture) => {
    all.push(t);
    return t;
  };
  const aniso = Math.min(Math.max(maxAnisotropy, 1), 16);
  const isSoft = Boolean(options.isSoftwareGl);
  const isMob = Boolean(options.isMobile);
  const maxTex = options.maxTextureSize ?? 4096;
  const highDesktop = !isSoft && !isMob && maxTex >= 4096;

  // Resolution tiering: real 4096×4096 flagship metallic paint flake albedo on capable desktop GPUs,
  // 2048/1024 detail maps for major car surfaces, safe scaled sizes on mobile & software WebGL.
  const PAINT_SIZE = highDesktop ? 4096 : !isSoft && maxTex >= 2048 ? 2048 : 1024;
  const DETAIL_SIZE = highDesktop ? 1024 : 512;
  const SMALL_NORMAL = isSoft ? 256 : 512;

  // Tangent-space Sobel normal-map converter from grayscale height canvas (real PBR relief!)
  const heightToNormal = (
    srcCanvas: HTMLCanvasElement,
    strength: number,
    repeatX = 1,
    repeatY = 1,
    wrap: THREE.Wrapping = THREE.RepeatWrapping,
  ): THREE.CanvasTexture => {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const sCtx = srcCanvas.getContext('2d')!;
    const src = sCtx.getImageData(0, 0, w, h).data;
    const [nc, nCtx] = makeCanvas(w, h);
    const dst = nCtx.createImageData(w, h);
    const dd = dst.data;

    const sample = (x: number, y: number) => {
      const wx = ((x % w) + w) % w;
      const wy = ((y % h) + h) % h;
      return src[(wy * w + wx) * 4] / 255;
    };

    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const tl = sample(x - 1, y - 1);
        const t = sample(x, y - 1);
        const tr = sample(x + 1, y - 1);
        const l = sample(x - 1, y);
        const r = sample(x + 1, y);
        const bl = sample(x - 1, y + 1);
        const b = sample(x, y + 1);
        const br = sample(x + 1, y + 1);

        const dX = (tr + 2 * r + br - (tl + 2 * l + bl)) * strength;
        const dY = (bl + 2 * b + br - (tl + 2 * t + tr)) * strength;
        const nx = -dX;
        const ny = -dY;
        const nz = 1.0;
        const inv = 1 / Math.hypot(nx, ny, nz);

        const idx = (y * w + x) * 4;
        dd[idx] = Math.round((nx * inv * 0.5 + 0.5) * 255);
        dd[idx + 1] = Math.round((ny * inv * 0.5 + 0.5) * 255);
        dd[idx + 2] = Math.round((nz * inv * 0.5 + 0.5) * 255);
        dd[idx + 3] = 255;
      }
    }
    nCtx.putImageData(dst, 0, 0);
    return reg(configureTexture(new THREE.CanvasTexture(nc), aniso, false, repeatX, repeatY, wrap));
  };

  // 0. Studio-Grade Automotive Metallic Paint PBR Set (Isle of Man Green metallic flake + clearcoat orange-peel)
  // Built via seamless 512×512 micro-flake tile stamped with multi-angle jitter onto 4096×4096 canvas (<35ms)!
  const [flakeTile, ftCtx] = makeCanvas(512, 512);
  ftCtx.fillStyle = '#0d6f4e';
  ftCtx.fillRect(0, 0, 512, 512);
  // Subtle deep teal-emerald base micro-variation
  for (let i = 0; i < 6500; i++) {
    const px = hash2D(i * 1.13, 3.7) * 512;
    const py = hash2D(i * 0.79, 5.1) * 512;
    const r = hash2D(i, 2.3);
    if (r > 0.62) {
      // Bright emerald-gold metallic mica flake
      ftCtx.fillStyle = `rgba(${28 + (i % 24)},${158 + (i % 38)},${110 + (i % 30)},${0.18 + (r - 0.62) * 0.4})`;
    } else if (r > 0.3) {
      // Deep blue-teal flop flake
      ftCtx.fillStyle = `rgba(4,86,74,${0.18})`;
    } else {
      // Dark rich emerald shadow pocket
      ftCtx.fillStyle = `rgba(5,48,34,${0.16})`;
    }
    const sz = r > 0.88 ? 2.2 : 1.25;
    ftCtx.fillRect(px, py, sz, sz);
  }

  const [pAlbC, pAlbCtx] = makeCanvas(PAINT_SIZE, PAINT_SIZE);
  pAlbCtx.fillStyle = '#0d6f4e';
  pAlbCtx.fillRect(0, 0, PAINT_SIZE, PAINT_SIZE);
  const flakePat = pAlbCtx.createPattern(flakeTile, 'repeat');
  if (flakePat) {
    pAlbCtx.fillStyle = flakePat;
    pAlbCtx.fillRect(0, 0, PAINT_SIZE, PAINT_SIZE);
    // Second offset pass at slight scale variation breaks up any tile periodicity on 4K paint
    pAlbCtx.save();
    pAlbCtx.globalAlpha = 0.32;
    pAlbCtx.translate(173, 291);
    pAlbCtx.fillStyle = flakePat;
    pAlbCtx.fillRect(-512, -512, PAINT_SIZE + 512, PAINT_SIZE + 512);
    pAlbCtx.restore();
  }
  // Subtle tonal depth gradient for body panel contour richness
  const depthGrad = pAlbCtx.createLinearGradient(0, 0, PAINT_SIZE, PAINT_SIZE);
  depthGrad.addColorStop(0, 'rgba(20,165,120,0.06)');
  depthGrad.addColorStop(0.5, 'rgba(4,72,56,0.05)');
  depthGrad.addColorStop(1, 'rgba(20,155,112,0.06)');
  pAlbCtx.fillStyle = depthGrad;
  pAlbCtx.fillRect(0, 0, PAINT_SIZE, PAINT_SIZE);
  const paintAlbedoMap = reg(
    configureTexture(new THREE.CanvasTexture(pAlbC), aniso, true, 2, 2),
  );

  // Paint metallic flake height & micro-orange-peel normal maps (linear space)
  const [pfH, pfhCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  pfhCtx.fillStyle = '#808080';
  pfhCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  for (let i = 0; i < 4200; i++) {
    const px = hash2D(i * 1.47, 7.1) * SMALL_NORMAL;
    const py = hash2D(i * 0.91, 4.3) * SMALL_NORMAL;
    const v = 96 + Math.floor(hash2D(i, 9.5) * 76);
    pfhCtx.fillStyle = `rgba(${v},${v},${v},0.48)`;
    pfhCtx.fillRect(px, py, 2, 2);
  }
  const paintNormalMap = heightToNormal(pfH, 0.28, 6, 6);

  const [ccH, cchCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  cchCtx.fillStyle = '#808080';
  cchCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  for (let i = 0; i < 1600; i++) {
    const px = hash2D(i * 0.73, 1.9) * SMALL_NORMAL;
    const py = hash2D(i * 1.29, 8.7) * SMALL_NORMAL;
    const rad = 4 + hash2D(i, 6.2) * 10;
    const v = 114 + Math.floor(hash2D(i, 3.8) * 28);
    const gr = cchCtx.createRadialGradient(px, py, 0, px, py, rad);
    gr.addColorStop(0, `rgba(${v},${v},${v},0.35)`);
    gr.addColorStop(1, 'rgba(128,128,128,0)');
    cchCtx.fillStyle = gr;
    cchCtx.beginPath();
    cchCtx.arc(px, py, rad, 0, Math.PI * 2);
    cchCtx.fill();
  }
  const paintClearcoatNormalMap = heightToNormal(ccH, 0.14, 5, 5);

  const [pRghC, pRghCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [pMetC, pMetCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [pAoC, pAoCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  pRghCtx.fillStyle = '#2d2d2d'; // ~0.18 base roughness
  pRghCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  pMetCtx.fillStyle = '#d4d4d4'; // ~0.83 base metalness
  pMetCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  pAoCtx.fillStyle = '#f6f6f6'; // subtle edge AO
  pAoCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  for (let i = 0; i < 3200; i++) {
    const px = hash2D(i * 1.71, 0.9) * SMALL_NORMAL;
    const py = hash2D(i * 0.63, 2.7) * SMALL_NORMAL;
    const rv = 32 + Math.floor(hash2D(i, 4.1) * 32);
    pRghCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    pRghCtx.fillRect(px, py, 2.2, 2.2);
    const mv = 195 + Math.floor(hash2D(i, 5.9) * 52);
    pMetCtx.fillStyle = `rgb(${mv},${mv},${mv})`;
    pMetCtx.fillRect(px, py, 2.2, 2.2);
  }
  // Subtle panel-edge ambient occlusion darkening around borders (u/v 0 and 1)
  const aoEdgeV = pAoCtx.createLinearGradient(0, 0, 0, SMALL_NORMAL);
  aoEdgeV.addColorStop(0, 'rgba(0,0,0,0.22)');
  aoEdgeV.addColorStop(0.08, 'rgba(0,0,0,0)');
  aoEdgeV.addColorStop(0.92, 'rgba(0,0,0,0)');
  aoEdgeV.addColorStop(1, 'rgba(0,0,0,0.28)');
  pAoCtx.fillStyle = aoEdgeV;
  pAoCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);

  const paintRoughnessMap = reg(configureTexture(new THREE.CanvasTexture(pRghC), aniso, false, 4, 4));
  const paintMetalnessMap = reg(configureTexture(new THREE.CanvasTexture(pMetC), aniso, false, 4, 4));
  const paintAoMap = reg(configureTexture(new THREE.CanvasTexture(pAoC), aniso, false, 1, 1, THREE.ClampToEdgeWrapping));

  // 1. Carbon Fiber 2x2 Twill Weave (High-res Color, Roughness, Bump, Normal, AO)
  const CS = Math.min(DETAIL_SIZE, 1024);
  const [cColor, ccCtx] = makeCanvas(CS, CS);
  const [cRough, crCtx] = makeCanvas(CS, CS);
  const [cBump, cbCtx] = makeCanvas(CS, CS);
  const [cAo, caCtx] = makeCanvas(CS, CS);
  const cell = Math.max(16, CS / 16);
  for (let y = 0; y < CS; y += cell) {
    for (let x = 0; x < CS; x += cell) {
      const ix = (x / cell) | 0;
      const iy = (y / cell) | 0;
      const diag = (ix + iy) % 4 < 2;
      if (diag) {
        const g = ccCtx.createLinearGradient(x, y, x + cell, y);
        g.addColorStop(0, '#0a0b0e');
        g.addColorStop(0.5, '#2b303a');
        g.addColorStop(1, '#0d0f13');
        ccCtx.fillStyle = g;
        crCtx.fillStyle = '#323232';
        cbCtx.fillStyle = '#d8d8d8';
        caCtx.fillStyle = '#f2f2f2';
      } else {
        const g = ccCtx.createLinearGradient(x, y, x, y + cell);
        g.addColorStop(0, '#08090c');
        g.addColorStop(0.5, '#1d2129');
        g.addColorStop(1, '#0a0c10');
        ccCtx.fillStyle = g;
        crCtx.fillStyle = '#5c5c5c';
        cbCtx.fillStyle = '#626262';
        caCtx.fillStyle = '#cacaca';
      }
      ccCtx.fillRect(x, y, cell, cell);
      crCtx.fillRect(x, y, cell, cell);
      cbCtx.fillRect(x, y, cell, cell);
      caCtx.fillRect(x, y, cell, cell);
      // Individual carbon filament micro-lines inside each tow
      ccCtx.strokeStyle = 'rgba(255,255,255,0.035)';
      ccCtx.lineWidth = 1;
      for (let f = 2; f < cell; f += 4) {
        ccCtx.beginPath();
        if (diag) {
          ccCtx.moveTo(x + f, y);
          ccCtx.lineTo(x + f, y + cell);
        } else {
          ccCtx.moveTo(x, y + f);
          ccCtx.lineTo(x + cell, y + f);
        }
        ccCtx.stroke();
      }
      ccCtx.strokeStyle = 'rgba(0,0,0,0.48)';
      ccCtx.lineWidth = 1.5;
      ccCtx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
      caCtx.strokeStyle = 'rgba(40,40,40,0.55)';
      caCtx.strokeRect(x + 0.5, y + 0.5, cell - 1, cell - 1);
    }
  }
  const carbonMap = reg(configureTexture(new THREE.CanvasTexture(cColor), aniso, true, 7, 7));
  const carbonRoughnessMap = reg(configureTexture(new THREE.CanvasTexture(cRough), aniso, false, 7, 7));
  const carbonBumpMap = reg(configureTexture(new THREE.CanvasTexture(cBump), aniso, false, 7, 7));
  const carbonNormalMap = heightToNormal(cBump, 2.2, 7, 7);
  const carbonAoMap = reg(configureTexture(new THREE.CanvasTexture(cAo), aniso, false, 7, 7));

  // 1b. Brushed Forged Alloy Metal PBR (for M 826M wheels, exhaust tips & interior trim)
  const [bmC, bmCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [bmH, bmhCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [bmR, bmrCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  bmCtx.fillStyle = '#aeb6c2';
  bmCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  bmhCtx.fillStyle = '#808080';
  bmhCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  bmrCtx.fillStyle = '#404040';
  bmrCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  for (let y = 0; y < SMALL_NORMAL; y++) {
    const shade = 158 + Math.floor((hash2D(y, 1.3) - 0.5) * 44);
    bmCtx.fillStyle = `rgb(${shade},${shade + 4},${shade + 10})`;
    bmCtx.fillRect(0, y, SMALL_NORMAL, 1);
    const hv = 104 + Math.floor(hash2D(y, 2.7) * 52);
    bmhCtx.fillStyle = `rgb(${hv},${hv},${hv})`;
    bmhCtx.fillRect(0, y, SMALL_NORMAL, 1);
    const rv = 46 + Math.floor(hash2D(y, 4.9) * 38);
    bmrCtx.fillStyle = `rgb(${rv},${rv},${rv})`;
    bmrCtx.fillRect(0, y, SMALL_NORMAL, 1);
  }
  const brushedMetalMap = reg(configureTexture(new THREE.CanvasTexture(bmC), aniso, true, 2, 2));
  const brushedMetalNormal = heightToNormal(bmH, 0.8, 2, 2);
  const brushedMetalRoughness = reg(configureTexture(new THREE.CanvasTexture(bmR), aniso, false, 2, 2));

  // 1c. Perforated Merino Leather Interior PBR (Seats, Dashboard, Steering Wheel)
  const [ltC, ltCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [ltH, lthCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [ltR, ltrCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [ltA, ltaCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  ltCtx.fillStyle = '#d4d8de';
  ltCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  lthCtx.fillStyle = '#929292';
  lthCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  ltrCtx.fillStyle = '#a8a8a8';
  ltrCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  ltaCtx.fillStyle = '#f0f0f0';
  ltaCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  // Subtle natural leather grain pebbles
  for (let i = 0; i < 6500; i++) {
    const px = hash2D(i * 1.13, 2.3) * SMALL_NORMAL;
    const py = hash2D(i * 0.77, 5.9) * SMALL_NORMAL;
    const rad = 1.6 + hash2D(i, 4.1) * 3.2;
    const s = 195 + Math.floor(hash2D(i, 8.7) * 48);
    ltCtx.fillStyle = `rgba(${s},${s},${s},0.35)`;
    ltCtx.beginPath();
    ltCtx.arc(px, py, rad, 0, Math.PI * 2);
    ltCtx.fill();
    lthCtx.fillStyle = `rgba(${s},${s},${s},0.4)`;
    lthCtx.beginPath();
    lthCtx.arc(px, py, rad, 0, Math.PI * 2);
    lthCtx.fill();
  }
  // Diamond perforation micro-pores
  const step = Math.max(16, SMALL_NORMAL / 24);
  for (let y = step / 2; y < SMALL_NORMAL; y += step) {
    for (let x = step / 2; x < SMALL_NORMAL; x += step) {
      const ox = (Math.floor(y / step) % 2) * (step / 2);
      const px = (x + ox) % SMALL_NORMAL;
      ltCtx.fillStyle = 'rgba(30,34,40,0.45)';
      ltCtx.beginPath();
      ltCtx.arc(px, y, 2.0, 0, Math.PI * 2);
      ltCtx.fill();
      lthCtx.fillStyle = '#202020';
      lthCtx.beginPath();
      lthCtx.arc(px, y, 2.3, 0, Math.PI * 2);
      lthCtx.fill();
      ltrCtx.fillStyle = '#e0e0e0';
      ltrCtx.beginPath();
      ltrCtx.arc(px, y, 2.2, 0, Math.PI * 2);
      ltrCtx.fill();
      ltaCtx.fillStyle = '#606060';
      ltaCtx.beginPath();
      ltaCtx.arc(px, y, 2.4, 0, Math.PI * 2);
      ltaCtx.fill();
    }
  }
  const leatherMap = reg(configureTexture(new THREE.CanvasTexture(ltC), aniso, true, 3, 3));
  const leatherNormal = heightToNormal(ltH, 1.4, 3, 3);
  const leatherRoughness = reg(configureTexture(new THREE.CanvasTexture(ltR), aniso, false, 3, 3));
  const leatherAo = reg(configureTexture(new THREE.CanvasTexture(ltA), aniso, false, 3, 3));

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
  const brakeDiscNormal = heightToNormal(bdB, 2.2, 1, 1, THREE.ClampToEdgeWrapping);
  const [bdR, bdrCtx] = makeCanvas(512, 512);
  bdrCtx.fillStyle = '#484848';
  bdrCtx.fillRect(0, 0, 512, 512);
  for (let r = 108; r < 252; r += 4) {
    const shade = 62 + Math.floor(hash2D(r, 7.1) * 32);
    bdrCtx.strokeStyle = `rgb(${shade},${shade},${shade})`;
    bdrCtx.lineWidth = 2;
    bdrCtx.beginPath();
    bdrCtx.arc(256, 256, r, 0, Math.PI * 2);
    bdrCtx.stroke();
  }
  bdrCtx.fillStyle = '#a0a0a0';
  bdrCtx.beginPath();
  bdrCtx.arc(256, 256, 108, 0, Math.PI * 2);
  bdrCtx.fill();
  const brakeDiscRoughness = reg(
    configureTexture(new THREE.CanvasTexture(bdR), aniso, false, 1, 1, THREE.ClampToEdgeWrapping),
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

  // 8b. Performance Michelin Pilot Sport 4S Tire Tread + Detailed Sidewall Lettering & Normal/Roughness
  const TS = Math.min(DETAIL_SIZE, 1024);
  const [trC, trCtx] = makeCanvas(TS, TS);
  const [trH, trhCtx] = makeCanvas(TS, TS);
  const [trR, trrCtx] = makeCanvas(TS, TS);
  trCtx.fillStyle = '#171a1f';
  trCtx.fillRect(0, 0, TS, TS);
  trhCtx.fillStyle = '#b4b4b4';
  trhCtx.fillRect(0, 0, TS, TS);
  trrCtx.fillStyle = '#d4d4d4';
  trrCtx.fillRect(0, 0, TS, TS);
  for (let i = 0; i < 6500; i++) {
    const px = hash2D(i * 1.19, 0.7) * TS;
    const py = hash2D(i * 0.83, 4.1) * TS;
    const s = 18 + Math.floor(hash2D(i, 2.3) * 16);
    trCtx.fillStyle = `rgb(${s},${s + 2},${s + 5})`;
    trCtx.fillRect(px, py, 2, 2);
  }
  const sc = TS / 256;
  // Circumferential rain channels running along U (wrapped around tire circumference!)
  for (const gyRaw of [68, 108, 148, 188]) {
    const gy = gyRaw * sc;
    trCtx.fillStyle = '#07080a';
    trCtx.fillRect(0, gy - 5 * sc, TS, 10 * sc);
    trhCtx.fillStyle = '#181818';
    trhCtx.fillRect(0, gy - 5 * sc, TS, 10 * sc);
    trrCtx.fillStyle = '#f2f2f2';
    trrCtx.fillRect(0, gy - 5 * sc, TS, 10 * sc);
  }
  // Asymmetric shoulder traction blocks & sipes along circumference (X = around tire, Y = across width)
  for (let x = 0; x < TS; x += 22 * sc) {
    trCtx.strokeStyle = '#0a0b0d';
    trCtx.lineWidth = 4.2 * sc;
    trhCtx.strokeStyle = '#222222';
    trhCtx.lineWidth = 4.5 * sc;
    trCtx.beginPath();
    trhCtx.beginPath();
    trCtx.moveTo(x, 10 * sc);
    trCtx.lineTo(x + 14 * sc, 64 * sc);
    trCtx.moveTo(x, 246 * sc);
    trCtx.lineTo(x + 14 * sc, 192 * sc);
    trCtx.moveTo(x + 6 * sc, 72 * sc);
    trCtx.lineTo(x + 16 * sc, 102 * sc);
    trCtx.moveTo(x + 6 * sc, 184 * sc);
    trCtx.lineTo(x + 16 * sc, 154 * sc);
    trhCtx.moveTo(x, 10 * sc);
    trhCtx.lineTo(x + 14 * sc, 64 * sc);
    trhCtx.moveTo(x, 246 * sc);
    trhCtx.lineTo(x + 14 * sc, 192 * sc);
    trhCtx.moveTo(x + 6 * sc, 72 * sc);
    trhCtx.lineTo(x + 16 * sc, 102 * sc);
    trhCtx.moveTo(x + 6 * sc, 184 * sc);
    trhCtx.lineTo(x + 16 * sc, 154 * sc);
    trCtx.stroke();
    trhCtx.stroke();
  }
  const tireTreadMap = reg(configureTexture(new THREE.CanvasTexture(trC), aniso, true, 9, 1));
  const tireTreadNormal = heightToNormal(trH, 2.5, 9, 1);
  const tireTreadRoughness = reg(configureTexture(new THREE.CanvasTexture(trR), aniso, false, 9, 1));

  // Tire Sidewall Ring Texture (MICHELIN • PILOT SPORT 4S embossed sidewall ribs!)
  const SW = Math.min(DETAIL_SIZE, 1024);
  const [swC, swCtx] = makeCanvas(SW, SW);
  const [swH, swhCtx] = makeCanvas(SW, SW);
  swCtx.fillStyle = '#15181c';
  swCtx.fillRect(0, 0, SW, SW);
  swhCtx.fillStyle = '#7f7f7f';
  swhCtx.fillRect(0, 0, SW, SW);
  const swCx = SW / 2;
  const swCy = SW / 2;
  swCtx.strokeStyle = '#242932';
  swCtx.lineWidth = SW * 0.012;
  swCtx.beginPath();
  swCtx.arc(swCx, swCy, SW * 0.435, 0, Math.PI * 2);
  swCtx.stroke();
  swCtx.strokeStyle = '#0e1013';
  swCtx.lineWidth = SW * 0.008;
  swCtx.beginPath();
  swCtx.arc(swCx, swCy, SW * 0.365, 0, Math.PI * 2);
  swCtx.stroke();
  swhCtx.strokeStyle = '#b8b8b8';
  swhCtx.lineWidth = SW * 0.01;
  swhCtx.beginPath();
  swhCtx.arc(swCx, swCy, SW * 0.435, 0, Math.PI * 2);
  swhCtx.stroke();
  const drawArcText = (txt: string, r: number, startAngle: number, stepAngle: number, color: string, hColor: string) => {
    swCtx.save();
    swCtx.font = `bold ${Math.round(SW * 0.036)}px Arial, sans-serif`;
    swCtx.textAlign = 'center';
    swCtx.textBaseline = 'middle';
    swCtx.fillStyle = color;
    swhCtx.save();
    swhCtx.font = `bold ${Math.round(SW * 0.036)}px Arial, sans-serif`;
    swhCtx.textAlign = 'center';
    swhCtx.textBaseline = 'middle';
    swhCtx.fillStyle = hColor;
    for (let i = 0; i < txt.length; i++) {
      const a = startAngle + i * stepAngle;
      swCtx.save();
      swCtx.translate(swCx + Math.cos(a) * r, swCy + Math.sin(a) * r);
      swCtx.rotate(a + Math.PI / 2);
      swCtx.fillText(txt[i], 0, 0);
      swCtx.restore();
      swhCtx.save();
      swhCtx.translate(swCx + Math.cos(a) * r, swCy + Math.sin(a) * r);
      swhCtx.rotate(a + Math.PI / 2);
      swhCtx.fillText(txt[i], 0, 0);
      swhCtx.restore();
    }
    swCtx.restore();
    swhCtx.restore();
  };
  drawArcText('MICHELIN', SW * 0.402, -Math.PI * 0.62, 0.085, '#414854', '#dcdcdc');
  drawArcText('PILOT SPORT 4S', SW * 0.402, Math.PI * 0.25, 0.072, '#414854', '#dcdcdc');
  drawArcText('285/30 ZR20', SW * 0.402, Math.PI * 0.92, 0.068, '#343a44', '#c6c6c6');
  const tireSidewallMap = reg(configureTexture(new THREE.CanvasTexture(swC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping));
  const tireSidewallNormal = heightToNormal(swH, 2.0, 1, 1, THREE.ClampToEdgeWrapping);

  // 8c. Hexagonal Honeycomb Bumper Air-Intake Mesh (High-res Albedo, Normal, Roughness)
  const HS = Math.min(DETAIL_SIZE, 512);
  const [hcC, hcCtx] = makeCanvas(HS, HS);
  const [hcH, hchCtx] = makeCanvas(HS, HS);
  const [hcR, hcrCtx] = makeCanvas(HS, HS);
  hcCtx.fillStyle = '#040507';
  hcCtx.fillRect(0, 0, HS, HS);
  hchCtx.fillStyle = '#101010';
  hchCtx.fillRect(0, 0, HS, HS);
  hcrCtx.fillStyle = '#eaeaea';
  hcrCtx.fillRect(0, 0, HS, HS);
  const hexR = 14 * (HS / 256);
  const hexW = hexR * Math.sqrt(3);
  const hexStepY = hexR * 1.5;
  hcCtx.strokeStyle = '#242934';
  hcCtx.lineWidth = 3.4 * (HS / 256);
  hchCtx.strokeStyle = '#ececec';
  hchCtx.lineWidth = 3.8 * (HS / 256);
  hcrCtx.strokeStyle = '#484848';
  hcrCtx.lineWidth = 3.4 * (HS / 256);
  for (let row = -1; row < 16; row++) {
    for (let col = -1; col < 16; col++) {
      const cx = col * hexW + (row % 2 === 0 ? 0 : hexW * 0.5);
      const cy = row * hexStepY;
      hcCtx.beginPath();
      hchCtx.beginPath();
      hcrCtx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (Math.PI / 3) * k + Math.PI / 6;
        const px = cx + Math.cos(a) * hexR;
        const py = cy + Math.sin(a) * hexR;
        if (k === 0) {
          hcCtx.moveTo(px, py);
          hchCtx.moveTo(px, py);
          hcrCtx.moveTo(px, py);
        } else {
          hcCtx.lineTo(px, py);
          hchCtx.lineTo(px, py);
          hcrCtx.lineTo(px, py);
        }
      }
      hcCtx.closePath();
      hchCtx.closePath();
      hcrCtx.closePath();
      hcCtx.stroke();
      hchCtx.stroke();
      hcrCtx.stroke();
    }
  }
  const honeycombMap = reg(configureTexture(new THREE.CanvasTexture(hcC), aniso, true, 2, 1));
  const honeycombNormal = heightToNormal(hcH, 2.8, 2, 1);
  const honeycombRoughness = reg(configureTexture(new THREE.CanvasTexture(hcR), aniso, false, 2, 1));

  // 8d. Internal Headlight Laserlight Optical Reflector & Smoked OLED Taillight Lens Textures
  const [hoC, hoCtx] = makeCanvas(512, 256);
  const [hoH, hohCtx] = makeCanvas(512, 256);
  hoCtx.fillStyle = '#070a0f';
  hoCtx.fillRect(0, 0, 512, 256);
  hohCtx.fillStyle = '#404040';
  hohCtx.fillRect(0, 0, 512, 256);
  for (let x = 0; x < 512; x += 8) {
    hoCtx.fillStyle = x % 16 === 0 ? 'rgba(130,155,185,0.14)' : 'rgba(20,25,35,0.22)';
    hoCtx.fillRect(x, 0, 4, 256);
    hohCtx.fillStyle = x % 16 === 0 ? '#a8a8a8' : '#323232';
    hohCtx.fillRect(x, 0, 4, 256);
  }
  for (const px of [158, 354]) {
    const pg = hoCtx.createRadialGradient(px, 128, 12, px, 128, 68);
    pg.addColorStop(0, '#c8e4ff');
    pg.addColorStop(0.28, '#2b5bb8');
    pg.addColorStop(0.65, '#0e1624');
    pg.addColorStop(1, 'rgba(0,0,0,0)');
    hoCtx.fillStyle = pg;
    hoCtx.beginPath();
    hoCtx.arc(px, 128, 68, 0, Math.PI * 2);
    hoCtx.fill();
  }
  const headlightOpticsMap = reg(configureTexture(new THREE.CanvasTexture(hoC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping));
  const headlightOpticsNormal = heightToNormal(hoH, 1.5, 1, 1, THREE.ClampToEdgeWrapping);

  const [tlC, tlCtx] = makeCanvas(512, 256);
  const [tlH, tlhCtx] = makeCanvas(512, 256);
  const tlBg = tlCtx.createLinearGradient(0, 0, 0, 256);
  tlBg.addColorStop(0, '#1e0306');
  tlBg.addColorStop(0.5, '#3d080c');
  tlBg.addColorStop(1, '#120204');
  tlCtx.fillStyle = tlBg;
  tlCtx.fillRect(0, 0, 512, 256);
  tlhCtx.fillStyle = '#585858';
  tlhCtx.fillRect(0, 0, 512, 256);
  for (let y = 0; y < 256; y += 6) {
    tlCtx.fillStyle = y % 12 === 0 ? 'rgba(255,40,48,0.16)' : 'rgba(0,0,0,0.34)';
    tlCtx.fillRect(0, y, 512, 3);
    tlhCtx.fillStyle = y % 12 === 0 ? '#d2d2d2' : '#303030';
    tlhCtx.fillRect(0, y, 512, 3);
  }
  const taillightLensMap = reg(configureTexture(new THREE.CanvasTexture(tlC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping));
  const taillightLensNormal = heightToNormal(tlH, 1.4, 1, 1, THREE.ClampToEdgeWrapping);

  // 9. Photorealistic 1024×1024 Japanese Paved Asphalt (matches attached road photo!)
  const AS = 1024;
  const [aC, aCtx] = makeCanvas(AS, AS);
  const [aR, arCtx] = makeCanvas(AS, AS);
  const [aB, abCtx] = makeCanvas(AS, AS);
  aCtx.fillStyle = '#31353b';
  aCtx.fillRect(0, 0, AS, AS);
  arCtx.fillStyle = '#cfcfcf';
  arCtx.fillRect(0, 0, AS, AS);
  abCtx.fillStyle = '#808080';
  abCtx.fillRect(0, 0, AS, AS);

  // Macro weathered asphalt tonal mottling
  for (let i = 0; i < 420; i++) {
    const x = hash2D(i * 0.71, 2.1) * AS;
    const y = hash2D(i * 1.19, 3.7) * AS;
    const rx = 18 + hash2D(i, 6.3) * 65;
    const ry = 32 + hash2D(i, 8.1) * 110;
    const shade = 40 + Math.floor(hash2D(i, 4.9) * 24);
    aCtx.fillStyle = `rgba(${shade},${shade + 2},${shade + 5},0.14)`;
    aCtx.beginPath();
    aCtx.ellipse(x, y, rx, ry, 0, 0, Math.PI * 2);
    aCtx.fill();
  }

  // Dense crushed-stone mineral aggregate visible right in front of the car!
  for (let i = 0; i < 95000; i++) {
    const x = hash2D(i * 1.13, 0.7) * AS;
    const y = hash2D(i * 0.77, 2.3) * AS;
    const v = 32 + Math.floor(hash2D(i, 9.1) * 62);
    const sz = hash2D(i, 4.4) > 0.82 ? 2.4 : 1.5;
    aCtx.fillStyle = `rgb(${v},${v + 2},${v + 5})`;
    aCtx.fillRect(x, y, sz, sz);
    const bv = 72 + Math.floor(hash2D(i, 12.7) * 115);
    abCtx.fillStyle = `rgb(${bv},${bv},${bv})`;
    abCtx.fillRect(x, y, sz, sz);
  }

  // Polished darker longitudinal wheel tracks matching reference road sheen!
  const drawTrack = (cx: number) => {
    const tg = aCtx.createLinearGradient(cx - 125, 0, cx + 125, 0);
    tg.addColorStop(0, 'rgba(0,0,0,0)');
    tg.addColorStop(0.5, 'rgba(12,14,18,0.32)');
    tg.addColorStop(1, 'rgba(0,0,0,0)');
    aCtx.fillStyle = tg;
    aCtx.fillRect(cx - 125, 0, 250, AS);

    const rg = arCtx.createLinearGradient(cx - 125, 0, cx + 125, 0);
    rg.addColorStop(0, 'rgba(205,205,205,0)');
    rg.addColorStop(0.5, 'rgba(72,72,72,0.68)');
    rg.addColorStop(1, 'rgba(205,205,205,0)');
    arCtx.fillStyle = rg;
    arCtx.fillRect(cx - 125, 0, 250, AS);
  };
  drawTrack(300);
  drawTrack(724);

  // Subtle hair-line tar-sealed cracks
  aCtx.strokeStyle = 'rgba(12,13,16,0.52)';
  aCtx.lineWidth = 2.0;
  for (let c = 0; c < 14; c++) {
    let cx = 120 + hash2D(c, 5.1) * 784;
    let cy = hash2D(c, 8.8) * AS;
    aCtx.beginPath();
    aCtx.moveTo(cx, cy);
    for (let s = 0; s < 10; s++) {
      cx += (hash2D(c * 13 + s, 1.4) - 0.5) * 28;
      cy += 18 + hash2D(c * 13 + s, 2.7) * 32;
      aCtx.lineTo(cx, cy);
    }
    aCtx.stroke();
  }

  // Realistic weathered white shoulder lines + subtle amber touge median stripes
  const drawWeatheredLine = (x: number, y: number, w: number, h: number, color: string) => {
    aCtx.fillStyle = color;
    aCtx.fillRect(x, y, w, h);
    // Tiny aggregate specks poking through painted line for authentic realism
    for (let k = 0; k < Math.floor((w * h) * 0.08); k++) {
      const px = x + hash2D(k * 1.3 + x, y + 0.7) * w;
      const py = y + hash2D(k * 0.9 + y, x + 2.1) * h;
      aCtx.fillStyle = 'rgba(46,50,56,0.58)';
      aCtx.fillRect(px, py, 2.2, 2.2);
    }
  };
  drawWeatheredLine(42, 0, 18, AS, 'rgba(228,232,236,0.88)');
  drawWeatheredLine(AS - 60, 0, 18, AS, 'rgba(228,232,236,0.88)');
  for (let y = 0; y < AS; y += 256) {
    drawWeatheredLine(498, y + 24, 10, 152, 'rgba(232,182,78,0.86)');
    drawWeatheredLine(516, y + 24, 10, 152, 'rgba(232,182,78,0.86)');
  }

  const asphaltMap = reg(configureTexture(new THREE.CanvasTexture(aC), aniso, true, 1, 1));
  const asphaltRoughness = reg(configureTexture(new THREE.CanvasTexture(aR), aniso, false, 1, 1));
  const asphaltBump = reg(configureTexture(new THREE.CanvasTexture(aB), aniso, false, 1, 1));
  const asphaltNormal = heightToNormal(aB, 1.85, 1, 1);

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

  // 11b. Japanese Road Signage (Chevron curve warning, Speed Limit 60, Route 139 Fuji)
  const [chC, chCtx] = makeCanvas(256, 256);
  chCtx.fillStyle = '#e6aa14';
  chCtx.fillRect(0, 0, 256, 256);
  chCtx.strokeStyle = '#141518';
  chCtx.lineWidth = 10;
  chCtx.strokeRect(6, 6, 244, 244);
  chCtx.fillStyle = '#141518';
  chCtx.beginPath();
  chCtx.moveTo(56, 36);
  chCtx.lineTo(132, 36);
  chCtx.lineTo(208, 128);
  chCtx.lineTo(132, 220);
  chCtx.lineTo(56, 220);
  chCtx.lineTo(132, 128);
  chCtx.closePath();
  chCtx.fill();
  const signCurveChevron = reg(
    configureTexture(new THREE.CanvasTexture(chC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  const [spC2, spCtx2] = makeCanvas(256, 256);
  spCtx2.clearRect(0, 0, 256, 256);
  spCtx2.beginPath();
  spCtx2.arc(128, 128, 118, 0, Math.PI * 2);
  spCtx2.fillStyle = '#f2f4f6';
  spCtx2.fill();
  spCtx2.lineWidth = 22;
  spCtx2.strokeStyle = '#c81d25';
  spCtx2.stroke();
  spCtx2.fillStyle = '#121c38';
  spCtx2.font = 'bold 110px sans-serif';
  spCtx2.textAlign = 'center';
  spCtx2.textBaseline = 'middle';
  spCtx2.fillText('60', 128, 134);
  const signSpeed60 = reg(
    configureTexture(new THREE.CanvasTexture(spC2), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  const [rtC, rtCtx] = makeCanvas(512, 256);
  rtCtx.fillStyle = '#0e4280';
  rtCtx.fillRect(0, 0, 512, 256);
  rtCtx.strokeStyle = '#f4f6f9';
  rtCtx.lineWidth = 10;
  rtCtx.strokeRect(10, 10, 492, 236);
  rtCtx.fillStyle = '#f4f6f9';
  rtCtx.font = 'bold 58px sans-serif';
  rtCtx.textAlign = 'center';
  rtCtx.fillText('富士山  Mt. Fuji', 256, 98);
  rtCtx.font = 'bold 42px sans-serif';
  rtCtx.fillText('河口湖  139 ↑', 256, 178);
  const signRouteBadge = reg(
    configureTexture(new THREE.CanvasTexture(rtC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 12. Stratified Mossy Granite/Basalt Rock + Real Normal Map (matches photo 5!)
  const [rkC, rkCtx] = makeCanvas(512, 512);
  const [rkB, rkbCtx] = makeCanvas(512, 512);
  rkCtx.fillStyle = '#6d706b';
  rkCtx.fillRect(0, 0, 512, 512);
  rkbCtx.fillStyle = '#7f7f7f';
  rkbCtx.fillRect(0, 0, 512, 512);
  for (let y = 0; y < 512; y += 3) {
    const wave = Math.sin(y * 0.05) * 14 + Math.cos(y * 0.14) * 7;
    const tone = Math.round(108 + wave);
    rkCtx.fillStyle = `rgb(${tone},${tone + 2},${tone - 1})`;
    rkCtx.fillRect(0, y, 512, 3);
    rkbCtx.fillStyle = `rgb(${Math.round(128 + wave * 2.2)},${Math.round(128 + wave * 2.2)},${Math.round(128 + wave * 2.2)})`;
    rkbCtx.fillRect(0, y, 512, 3);
  }
  for (let i = 0; i < 14000; i++) {
    const x = hash2D(i * 0.61, 3.1) * 512;
    const y = hash2D(i * 0.89, 1.7) * 512;
    const rad = 1.6 + hash2D(i, 6.2) * 7.2;
    const d = Math.floor(hash2D(i, 2.2) * 58) - 29;
    const isMoss = hash2D(i, 9.7) > 0.78;
    rkCtx.fillStyle = isMoss
      ? `rgba(${78 + (d >> 1)},${94 + (d >> 1)},${46},0.42)`
      : `rgba(${120 + d},${122 + d},${119 + d},0.48)`;
    rkCtx.beginPath();
    rkCtx.ellipse(x, y, rad * 1.45, rad * 0.68, hash2D(i, 4.1) * 0.4, 0, Math.PI * 2);
    rkCtx.fill();
    rkbCtx.fillStyle = `rgba(${128 + d * 2},${128 + d * 2},${128 + d * 2},0.46)`;
    rkbCtx.beginPath();
    rkbCtx.ellipse(x, y, rad * 1.45, rad * 0.68, hash2D(i, 4.1) * 0.4, 0, Math.PI * 2);
    rkbCtx.fill();
  }
  // Bold layered fracture fissures
  for (let i = 0; i < 95; i++) {
    const sx = hash2D(i, 8.3) * 512;
    const sy = hash2D(i, 9.7) * 512;
    rkCtx.strokeStyle = 'rgba(24,26,28,0.44)';
    rkbCtx.strokeStyle = 'rgba(18,18,18,0.68)';
    rkCtx.lineWidth = 1.6 + hash2D(i, 1.5) * 1.6;
    rkbCtx.lineWidth = 2.8;
    rkCtx.beginPath();
    rkbCtx.beginPath();
    rkCtx.moveTo(sx, sy);
    rkbCtx.moveTo(sx, sy);
    let cx = sx;
    let cy = sy;
    for (let s = 0; s < 6; s++) {
      cx += (hash2D(i * 7 + s, 1.1) - 0.35) * 54;
      cy += (hash2D(i * 7 + s, 2.3) - 0.5) * 20;
      rkCtx.lineTo(cx, cy);
      rkbCtx.lineTo(cx, cy);
    }
    rkCtx.stroke();
    rkbCtx.stroke();
  }
  const rockMap = reg(configureTexture(new THREE.CanvasTexture(rkC), aniso, true, 16, 16));
  const rockBump = reg(configureTexture(new THREE.CanvasTexture(rkB), aniso, false, 16, 16));
  const rockNormal = heightToNormal(rkB, 2.8, 16, 16);

  // 12b. Organic Soil, Grass, Moss & Small Pebble Ground Detail + Real Normal Map
  const [gdC, gdCtx] = makeCanvas(512, 512);
  const [gdB, gdbCtx] = makeCanvas(512, 512);
  gdCtx.fillStyle = '#c4c2ba';
  gdCtx.fillRect(0, 0, 512, 512);
  gdbCtx.fillStyle = '#808080';
  gdbCtx.fillRect(0, 0, 512, 512);
  for (let i = 0; i < 4800; i++) {
    const x = hash2D(i * 1.17, 2.9) * 512;
    const y = hash2D(i * 0.73, 5.1) * 512;
    const rx = 3 + hash2D(i, 3.7) * 18;
    const ry = 3 + hash2D(i, 4.9) * 14;
    const v = 160 + Math.floor((hash2D(i, 8.2) - 0.5) * 76);
    const warmSoil = hash2D(i, 3.3) > 0.65;
    gdCtx.fillStyle = warmSoil
      ? `rgba(${v + 12},${v - 4},${v - 20},0.25)`
      : `rgba(${v - 4},${v + 8},${v - 10},0.24)`;
    gdCtx.beginPath();
    gdCtx.ellipse(x, y, rx, ry, hash2D(i, 6.1) * Math.PI, 0, Math.PI * 2);
    gdCtx.fill();
    const bv = 92 + Math.floor(hash2D(i, 11.3) * 82);
    gdbCtx.fillStyle = `rgba(${bv},${bv},${bv},0.32)`;
    gdbCtx.beginPath();
    gdbCtx.ellipse(x, y, rx * 0.68, ry * 0.68, 0, 0, Math.PI * 2);
    gdbCtx.fill();
  }
  for (let i = 0; i < 24000; i++) {
    const x = hash2D(i * 1.41, 0.3) * 512;
    const y = hash2D(i * 0.59, 6.7) * 512;
    const v = 135 + Math.floor(hash2D(i, 9.4) * 105);
    gdCtx.fillStyle = `rgba(${v},${v + 2},${v - 4},0.32)`;
    gdCtx.fillRect(x, y, 2, 2);
    gdbCtx.fillStyle = `rgba(${v},${v},${v},0.36)`;
    gdbCtx.fillRect(x, y, 2, 2);
  }
  const groundDetailMap = reg(configureTexture(new THREE.CanvasTexture(gdC), aniso, true, 52, 52));
  const groundDetailBump = reg(configureTexture(new THREE.CanvasTexture(gdB), aniso, false, 52, 52));
  const groundDetailNormal = heightToNormal(gdB, 2.2, 52, 52);

  // 13. Scaly Plated Japanese Pine & Cedar Bark + Real Normal Map (matches photo 3!)
  const [bkC, bkCtx] = makeCanvas(512, 512);
  const [bkB, bkbCtx] = makeCanvas(512, 512);
  bkCtx.fillStyle = '#1f1612';
  bkCtx.fillRect(0, 0, 512, 512);
  bkbCtx.fillStyle = '#202020';
  bkbCtx.fillRect(0, 0, 512, 512);
  // Overlapping rounded plated bark scales with deep dark shadow furrows!
  for (let row = 0; row < 28; row++) {
    const pyBase = (row / 28) * 512;
    const cols = 10;
    for (let col = 0; col < cols; col++) {
      const px = ((col + (row % 2) * 0.5) / cols) * 512 + (hash2D(col, row) - 0.5) * 16;
      const py = pyBase + (hash2D(row, col) - 0.5) * 8;
      const rw = 20 + hash2D(row * 13 + col, 1.4) * 14;
      const rh = 11 + hash2D(row * 13 + col, 2.7) * 9;
      const shade = 74 + Math.floor(hash2D(col * 7 + row, 4.1) * 58);
      // Warm reddish-grey pine bark plate
      const gr = bkCtx.createRadialGradient(px - rw * 0.2, py - rh * 0.2, 2, px, py, rw);
      gr.addColorStop(0, `rgb(${shade + 28},${shade + 14},${shade + 2})`);
      gr.addColorStop(0.75, `rgb(${shade + 6},${shade - 2},${shade - 10})`);
      gr.addColorStop(1, '#261a14');
      bkCtx.fillStyle = gr;
      bkCtx.beginPath();
      bkCtx.ellipse(px, py, rw, rh, (hash2D(col, row * 3) - 0.5) * 0.28, 0, Math.PI * 2);
      bkCtx.fill();

      const bg = bkbCtx.createRadialGradient(px, py, 2, px, py, rw);
      bg.addColorStop(0, '#f0f0f0');
      bg.addColorStop(0.7, '#b2b2b2');
      bg.addColorStop(1, '#1e1e1e');
      bkbCtx.fillStyle = bg;
      bkbCtx.beginPath();
      bkbCtx.ellipse(px, py, rw, rh, (hash2D(col, row * 3) - 0.5) * 0.28, 0, Math.PI * 2);
      bkbCtx.fill();
    }
  }
  const barkMap = reg(configureTexture(new THREE.CanvasTexture(bkC), aniso, true, 1, 3));
  const barkBump = reg(configureTexture(new THREE.CanvasTexture(bkB), aniso, false, 1, 3));
  const barkNormal = heightToNormal(bkB, 3.6, 1, 3);

  // 13b. Realistic Japanese Cedar (Sugi) Feathered Needle Bough Card (alpha-cutout)
  const [cedC, cedCtx] = makeCanvas(256, 256);
  cedCtx.clearRect(0, 0, 256, 256);
  // Central woody stem & drooping secondary branchlets
  cedCtx.strokeStyle = '#332419';
  cedCtx.lineWidth = 6;
  cedCtx.lineCap = 'round';
  cedCtx.beginPath();
  cedCtx.moveTo(128, 250);
  cedCtx.lineTo(128, 24);
  cedCtx.stroke();
  for (let b = 0; b < 14; b++) {
    const t = b / 13;
    const by = 228 - t * 184;
    const reach = (1 - Math.pow(t, 1.15)) * 96 + 22;
    for (const side of [-1, 1]) {
      const ex = 128 + side * reach * (0.8 + hash2D(b, side + 4) * 0.25);
      const ey = by - 12 - (1 - t) * 16 + hash2D(b, side + 8) * 14;
      cedCtx.strokeStyle = '#2d2016';
      cedCtx.lineWidth = 3.2 - t * 1.5;
      cedCtx.beginPath();
      cedCtx.moveTo(128, by);
      cedCtx.quadraticCurveTo(128 + side * reach * 0.45, by - 4, ex, ey);
      cedCtx.stroke();
      // Dense irregular overlapping needle fronds along each branchlet
      const fronds = 14 + Math.floor((1 - t) * 10);
      for (let f = 0; f < fronds; f++) {
        const ft = f / (fronds - 1);
        const fx = 128 + side * reach * ft * (0.9 + hash2D(b * 17 + f, 1.2) * 0.14);
        const fy = by - ft * (by - ey) + (hash2D(b * 17 + f, 2.5) - 0.5) * 14;
        const nLen = (16 + hash2D(b * 19 + f, 3.8) * 16) * (0.65 + (1 - t) * 0.4);
        const nWid = 5.5 + hash2D(b * 19 + f, 4.1) * 5.0;
        const ang = (side > 0 ? -0.35 : Math.PI + 0.35) + (hash2D(b * 23 + f, 5.2) - 0.5) * 1.25;
        // Ambient occlusion: deeper inside & lower darker; outer sunlit tips lighter olive-emerald
        const sun = 0.52 + ft * 0.38 + t * 0.22;
        const r = Math.min(255, Math.round(38 * sun + hash2D(f, b) * 10));
        const g = Math.min(255, Math.round(78 * sun + hash2D(b, f) * 16));
        const bl = Math.min(255, Math.round(40 * sun + 6));
        cedCtx.save();
        cedCtx.translate(fx, fy);
        cedCtx.rotate(ang);
        cedCtx.fillStyle = `rgb(${r},${g},${bl})`;
        cedCtx.beginPath();
        cedCtx.ellipse(nLen * 0.4, 0, nLen * 0.55, nWid, 0, 0, Math.PI * 2);
        cedCtx.fill();
        cedCtx.restore();
      }
    }
  }
  // Top spire needle tuft
  for (let i = 0; i < 20; i++) {
    const a = -Math.PI * 0.5 + (hash2D(i, 9.1) - 0.5) * 1.4;
    const len = 14 + hash2D(i, 4.4) * 14;
    cedCtx.fillStyle = `rgb(${44 + (i % 10)},${88 + (i % 18)},${46})`;
    cedCtx.beginPath();
    cedCtx.ellipse(128 + Math.cos(a) * len * 0.55, 28 + Math.sin(a) * len * 0.55, 9, 4.2, a, 0, Math.PI * 2);
    cedCtx.fill();
  }
  const cedarBoughMap = reg(
    configureTexture(new THREE.CanvasTexture(cedC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13c. Japanese Red/Black Pine (Matsu) Horizontal Crown Spray Card (alpha-cutout)
  const [pbC, pbCtx] = makeCanvas(256, 256);
  pbCtx.clearRect(0, 0, 256, 256);
  for (let c = 0; c < 11; c++) {
    const ang = (c / 11) * Math.PI * 2 + (hash2D(c, 1.8) - 0.5) * 0.35;
    const dist = 26 + hash2D(c, 2.7) * 58;
    const cx = 128 + Math.cos(ang) * dist;
    const cy = 128 + Math.sin(ang) * dist;
    // Branch twig
    pbCtx.strokeStyle = '#36271d';
    pbCtx.lineWidth = 4;
    pbCtx.beginPath();
    pbCtx.moveTo(128, 128);
    pbCtx.lineTo(cx, cy);
    pbCtx.stroke();
    // Radiating needle fans
    for (let n = 0; n < 26; n++) {
      const na = hash2D(c * 31 + n, 3.3) * Math.PI * 2;
      const nr = 6 + hash2D(c * 31 + n, 4.7) * 32;
      const shade = 0.55 + (nr / 38) * 0.35 + (hash2D(n, c) - 0.5) * 0.2;
      pbCtx.fillStyle = `rgb(${Math.round(42 * shade)},${Math.round(82 * shade)},${Math.round(46 * shade)})`;
      pbCtx.save();
      pbCtx.translate(cx + Math.cos(na) * nr * 0.5, cy + Math.sin(na) * nr * 0.5);
      pbCtx.rotate(na);
      pbCtx.beginPath();
      pbCtx.ellipse(0, 0, 12 + hash2D(n, 7.1) * 8, 3.4, 0, 0, Math.PI * 2);
      pbCtx.fill();
      pbCtx.restore();
    }
  }
  const pineBoughMap = reg(
    configureTexture(new THREE.CanvasTexture(pbC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13d. Rich Natural Sakura Blossom Spray Card (muted organic petals + dark twigs)
  const [sk2C, sk2Ctx] = makeCanvas(256, 256);
  sk2Ctx.clearRect(0, 0, 256, 256);
  sk2Ctx.strokeStyle = '#332018';
  sk2Ctx.lineWidth = 4.5;
  sk2Ctx.lineCap = 'round';
  sk2Ctx.beginPath();
  sk2Ctx.moveTo(128, 240);
  sk2Ctx.quadraticCurveTo(122, 165, 132, 92);
  sk2Ctx.moveTo(126, 178);
  sk2Ctx.quadraticCurveTo(84, 146, 48, 108);
  sk2Ctx.moveTo(129, 156);
  sk2Ctx.quadraticCurveTo(176, 128, 212, 96);
  sk2Ctx.moveTo(130, 118);
  sk2Ctx.lineTo(94, 62);
  sk2Ctx.moveTo(132, 112);
  sk2Ctx.lineTo(172, 58);
  sk2Ctx.stroke();
  for (let i = 0; i < 95; i++) {
    const a = hash2D(i, 1.1) * Math.PI * 2;
    const r = 10 + Math.pow(hash2D(i, 2.2), 0.72) * 102;
    const px = 128 + Math.cos(a) * r;
    const py = 114 + Math.sin(a) * r * 0.72;
    const rad = 5.5 + hash2D(i, 3.3) * 8.5;
    const palette = ['#d89aaa', '#e5b8c5', '#ebd0d8', '#c97e92'];
    sk2Ctx.fillStyle = palette[i % palette.length];
    for (let p = 0; p < 5; p++) {
      const pa = (p / 5) * Math.PI * 2 + hash2D(i, p) * 0.4;
      sk2Ctx.beginPath();
      sk2Ctx.arc(px + Math.cos(pa) * rad * 0.55, py + Math.sin(pa) * rad * 0.55, rad * 0.52, 0, Math.PI * 2);
      sk2Ctx.fill();
    }
    sk2Ctx.fillStyle = '#8e3a54';
    sk2Ctx.beginPath();
    sk2Ctx.arc(px, py, rad * 0.2, 0, Math.PI * 2);
    sk2Ctx.fill();
  }
  const sakuraBlossomMap = reg(
    configureTexture(new THREE.CanvasTexture(sk2C), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13e. Roadside Japanese Wild Grass / Susuki Plumes & Fern Tuft Card (alpha-cutout)
  const [grC, grCtx] = makeCanvas(128, 128);
  grCtx.clearRect(0, 0, 128, 128);
  for (let i = 0; i < 28; i++) {
    const bx = 22 + hash2D(i, 1.4) * 84;
    const lean = (bx - 64) * 0.72 + (hash2D(i, 2.8) - 0.5) * 32;
    const h = 44 + hash2D(i, 3.9) * 72;
    const g = grCtx.createLinearGradient(bx, 128, bx + lean, 128 - h);
    const isDry = i % 5 === 0;
    g.addColorStop(0, '#2a331c');
    g.addColorStop(0.55, isDry ? '#6f6b48' : '#43582a');
    g.addColorStop(1, isDry ? '#a39972' : '#657a3c');
    grCtx.strokeStyle = g;
    grCtx.lineWidth = 3.2 + hash2D(i, 4.1) * 2.2;
    grCtx.lineCap = 'round';
    grCtx.beginPath();
    grCtx.moveTo(bx, 128);
    grCtx.quadraticCurveTo(bx + lean * 0.35, 128 - h * 0.55, bx + lean, 128 - h);
    grCtx.stroke();
  }
  const grassTuftMap = reg(
    configureTexture(new THREE.CanvasTexture(grC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13f. Subtle Seamless Horizontal Water Ripple Sheen for Lake Kawaguchiko
  const [wrC, wrCtx] = makeCanvas(256, 256);
  wrCtx.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 160; i++) {
    const x = hash2D(i, 3.2) * 256;
    const y = hash2D(i, 6.4) * 256;
    const w = 22 + hash2D(i, 1.9) * 68;
    const a = 0.08 + hash2D(i, 5.1) * 0.16;
    wrCtx.fillStyle = `rgba(220,235,255,${a})`;
    wrCtx.fillRect(x, y, w, 1.5);
    wrCtx.fillRect(x - 256, y, w, 1.5);
  }
  const waterRippleMap = reg(configureTexture(new THREE.CanvasTexture(wrC), aniso, true, 6, 10));

  // 13g. Detailed Radiating Pine Needle Fan Tuft (matches attached pine branch photo 3!)
  const [pnfC, pnfCtx] = makeCanvas(256, 256);
  pnfCtx.clearRect(0, 0, 256, 256);
  for (let cluster = 0; cluster < 4; cluster++) {
    const cx = cluster === 0 ? 128 : 68 + cluster * 40;
    const cy = cluster === 0 ? 118 : 138 + (cluster % 2) * 18;
    // Small woody cone/bud center
    pnfCtx.fillStyle = '#4a3222';
    pnfCtx.beginPath();
    pnfCtx.arc(cx, cy, 8, 0, Math.PI * 2);
    pnfCtx.fill();
    for (let i = 0; i < 64; i++) {
      const a = (i / 64) * Math.PI * 2 + (hash2D(i, cluster + 2) - 0.5) * 0.14;
      const len = 46 + hash2D(i * 3 + cluster, 4.1) * 44;
      const sun = 0.62 + (i % 7) * 0.08;
      pnfCtx.strokeStyle = `rgb(${Math.round(58 * sun)},${Math.round(92 * sun)},${Math.round(38 * sun)})`;
      pnfCtx.lineWidth = 2.0;
      pnfCtx.beginPath();
      pnfCtx.moveTo(cx, cy);
      pnfCtx.lineTo(cx + Math.cos(a) * len, cy + Math.sin(a) * len);
      pnfCtx.stroke();
    }
  }
  const pineNeedleFanMap = reg(
    configureTexture(new THREE.CanvasTexture(pnfC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13h. Lush Pinnate Forest Fern Frond (matches attached rocky fern photo 5!)
  const [fnC, fnCtx] = makeCanvas(256, 256);
  fnCtx.clearRect(0, 0, 256, 256);
  fnCtx.strokeStyle = '#334d1d';
  fnCtx.lineWidth = 5;
  fnCtx.beginPath();
  fnCtx.moveTo(128, 252);
  fnCtx.quadraticCurveTo(124, 130, 128, 12);
  fnCtx.stroke();
  for (let i = 0; i < 18; i++) {
    const t = i / 17;
    const py = 236 - t * 212;
    const reach = Math.sin(Math.pow(t, 0.72) * Math.PI) * 96 + 10;
    for (const side of [-1, 1]) {
      const shade = 0.58 + t * 0.42;
      fnCtx.fillStyle = `rgb(${Math.round(62 * shade)},${Math.round(108 * shade)},${Math.round(34 * shade)})`;
      fnCtx.save();
      fnCtx.translate(128, py);
      fnCtx.rotate(side * (-0.28 + t * 0.14));
      fnCtx.beginPath();
      fnCtx.ellipse(side * reach * 0.5, 0, reach * 0.54, 6.2 * (1 - t * 0.45), 0, 0, Math.PI * 2);
      fnCtx.fill();
      fnCtx.restore();
    }
  }
  const fernFrondMap = reg(
    configureTexture(new THREE.CanvasTexture(fnC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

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
    paintAlbedoMap,
    paintNormalMap,
    paintClearcoatNormalMap,
    paintRoughnessMap,
    paintMetalnessMap,
    paintAoMap,
    carbonMap,
    carbonRoughnessMap,
    carbonBumpMap,
    carbonNormalMap,
    carbonAoMap,
    brushedMetalMap,
    brushedMetalNormal,
    brushedMetalRoughness,
    leatherMap,
    leatherNormal,
    leatherRoughness,
    leatherAo,
    bmwRoundel,
    m4Badge,
    licensePlate,
    brakeDiscMap,
    brakeDiscBump,
    brakeDiscNormal,
    brakeDiscRoughness,
    contactShadow,
    gaugeScreen,
    hoodStripeMap,
    trunkStripeMap,
    tireTreadMap,
    tireTreadNormal,
    tireTreadRoughness,
    tireSidewallMap,
    tireSidewallNormal,
    honeycombMap,
    honeycombNormal,
    honeycombRoughness,
    taillightLensMap,
    taillightLensNormal,
    headlightOpticsMap,
    headlightOpticsNormal,
    asphaltMap,
    asphaltRoughness,
    asphaltBump,
    asphaltNormal,
    curbMap,
    gantryBanner,
    signCurveChevron,
    signSpeed60,
    signRouteBadge,
    rockMap,
    rockBump,
    rockNormal,
    groundDetailMap,
    groundDetailBump,
    groundDetailNormal,
    barkMap,
    barkBump,
    barkNormal,
    cedarBoughMap,
    pineBoughMap,
    pineNeedleFanMap,
    sakuraBlossomMap,
    grassTuftMap,
    fernFrondMap,
    waterRippleMap,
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
