import * as THREE from 'three';

// Fast zero-trig deterministic hash (5-10x faster than Math.sin in tight pixel loops)
function hash2D(x: number, y: number): number {
  let h = (Math.imul(Math.round(x * 1009) | 0, 374761393) + Math.imul(Math.round(y * 1013) | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

// Fast inlineable seeded PRNG for dense procedural pixel scattering
function makeRng(seed: number): () => number {
  let s = seed | 0 || 1;
  return () => {
    s ^= s << 13;
    s ^= s >>> 17;
    s ^= s << 5;
    return (s >>> 0) * 2.3283064365386963e-10;
  };
}

function hashGrid(ix: number, iy: number, period: number, seed = 0): number {
  const wx = ((ix % period) + period) % period;
  const wy = ((iy % period) + period) % period;
  let h = (Math.imul(wx + 19, 374761393) + Math.imul(wy + 37, 668265263) + Math.imul(seed, 1442695041)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) * 2.3283064365386963e-10;
}

function tileNoise(u: number, v: number, period: number, seed = 0): number {
  const x = u * period;
  const y = v * period;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const fx = x - ix;
  const fy = y - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hashGrid(ix, iy, period, seed);
  const b = hashGrid(ix + 1, iy, period, seed);
  const c = hashGrid(ix, iy + 1, period, seed);
  const d = hashGrid(ix + 1, iy + 1, period, seed);
  return a + (b - a) * sx + (c - a) * sy + (a - b - c + d) * sx * sy;
}

function tileFbm(u: number, v: number, basePeriod: number, octaves: number, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    sum += tileNoise(u, v, p, seed + i * 17) * amp;
    norm += amp;
    p *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

function tileRidged(u: number, v: number, basePeriod: number, octaves: number, seed = 0): number {
  let sum = 0;
  let amp = 0.5;
  let norm = 0;
  let p = basePeriod;
  for (let i = 0; i < octaves; i++) {
    const n = 1 - Math.abs(tileNoise(u, v, p, seed + i * 31) * 2 - 1);
    sum += n * n * amp;
    norm += amp;
    p *= 2;
    amp *= 0.5;
  }
  return sum / norm;
}

function tileVoronoi(u: number, v: number, cells: number, seed = 0): { d1: number; edge: number; cellId: number } {
  const x = u * cells;
  const y = v * cells;
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  let d1 = 9;
  let d2 = 9;
  let cid = 0;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const cx = ix + dx;
      const cy = iy + dy;
      const px = cx + 0.16 + 0.68 * hashGrid(cx, cy, cells, seed);
      const py = cy + 0.16 + 0.68 * hashGrid(cx, cy, cells, seed + 101);
      const dist = Math.hypot(x - px, y - py);
      if (dist < d1) {
        d2 = d1;
        d1 = dist;
        cid = hashGrid(cx, cy, cells, seed + 211);
      } else if (dist < d2) {
        d2 = dist;
      }
    }
  }
  return { d1, edge: d2 - d1, cellId: cid };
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
  asphaltNormal: THREE.CanvasTexture;
  curbMap: THREE.CanvasTexture;
  gantryBanner: THREE.CanvasTexture;
  signCurveChevron: THREE.CanvasTexture;
  signSpeed60: THREE.CanvasTexture;
  signRouteBadge: THREE.CanvasTexture;

  // Terrain & Nature
  rockMap: THREE.CanvasTexture;
  rockNormal: THREE.CanvasTexture;
  rockRoughness: THREE.CanvasTexture;
  groundDetailMap: THREE.CanvasTexture;
  groundDetailNormal: THREE.CanvasTexture;
  groundDetailRoughness: THREE.CanvasTexture;
  soilMap: THREE.CanvasTexture;
  soilNormal: THREE.CanvasTexture;
  barkMap: THREE.CanvasTexture;
  barkNormal: THREE.CanvasTexture;
  barkRoughness: THREE.CanvasTexture;
  pineBarkMap: THREE.CanvasTexture;
  pineBarkNormal: THREE.CanvasTexture;
  pineBarkRoughness: THREE.CanvasTexture;
  broadleafBarkMap: THREE.CanvasTexture;
  broadleafBarkNormal: THREE.CanvasTexture;
  broadleafBarkRoughness: THREE.CanvasTexture;
  oakBarkMap: THREE.CanvasTexture;
  oakBarkNormal: THREE.CanvasTexture;
  oakBarkRoughness: THREE.CanvasTexture;
  cherryBarkMap: THREE.CanvasTexture;
  cherryBarkNormal: THREE.CanvasTexture;
  cherryBarkRoughness: THREE.CanvasTexture;
  cedarBoughMap: THREE.CanvasTexture;
  pineNeedleFanMap: THREE.CanvasTexture;
  deciduousLeafMap: THREE.CanvasTexture;
  bushFoliageMap: THREE.CanvasTexture;
  sakuraBlossomMap: THREE.CanvasTexture;
  grassTuftMap: THREE.CanvasTexture;
  fernFrondMap: THREE.CanvasTexture;
  waterRippleMap: THREE.CanvasTexture;

  // Particles
  smokeSprite: THREE.CanvasTexture;
  sakuraPetal: THREE.CanvasTexture;
  sparkSprite: THREE.CanvasTexture;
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
  const isSoft = Boolean(options.isSoftwareGl);
  const isMob = Boolean(options.isMobile);
  const maxTex = options.maxTextureSize ?? 4096;
  const highDesktop = !isSoft && !isMob && maxTex >= 4096;
  // Full crisp anisotropic filtering at grazing road/mountain angles (up to 16x desktop, 8x mobile)
  const aniso = Math.min(Math.max(maxAnisotropy, 1), isMob ? 8 : 16);

  // Balanced resolution tiering: crisp tiled PBR detail with lower VRAM on mobile/software WebGL
  const PAINT_SIZE = highDesktop ? 1024 : 512;
  const DETAIL_SIZE = isSoft ? 256 : 512;
  const SMALL_NORMAL = isSoft ? 256 : 512;

  // Fast tangent-space Sobel normal-map converter operating on raw RGBA bytes (no modulo in interior loop!)
  const rgbaToNormal = (
    src: Uint8ClampedArray,
    w: number,
    h: number,
    strength: number,
    repeatX = 1,
    repeatY = 1,
    wrap: THREE.Wrapping = THREE.RepeatWrapping,
  ): THREE.CanvasTexture => {
    const [nc, nCtx] = makeCanvas(w, h);
    const dst = nCtx.createImageData(w, h);
    const dd = dst.data;
    const inv255 = strength / 255;
    const w4 = w << 2;

    for (let y = 0; y < h; y++) {
      const yUp = y === 0 ? (h - 1) * w4 : (y - 1) * w4;
      const yMid = y * w4;
      const yDn = y === h - 1 ? 0 : (y + 1) * w4;
      for (let x = 0; x < w; x++) {
        const xL = x === 0 ? (w - 1) << 2 : (x - 1) << 2;
        const xM = x << 2;
        const xR = x === w - 1 ? 0 : (x + 1) << 2;

        const tl = src[yUp + xL];
        const t = src[yUp + xM];
        const tr = src[yUp + xR];
        const l = src[yMid + xL];
        const r = src[yMid + xR];
        const bl = src[yDn + xL];
        const b = src[yDn + xM];
        const br = src[yDn + xR];

        const nx = -((tr + (r << 1) + br - (tl + (l << 1) + bl)) * inv255);
        const ny = -((bl + (b << 1) + br - (tl + (t << 1) + tr)) * inv255);
        const inv = 127.5 / Math.sqrt(nx * nx + ny * ny + 1);

        const idx = yMid + xM;
        dd[idx] = (nx * inv + 127.5) | 0;
        dd[idx + 1] = (ny * inv + 127.5) | 0;
        dd[idx + 2] = (inv + 127.5) | 0;
        dd[idx + 3] = 255;
      }
    }
    nCtx.putImageData(dst, 0, 0);
    return reg(configureTexture(new THREE.CanvasTexture(nc), aniso, false, repeatX, repeatY, wrap));
  };

  const heightToNormal = (
    srcCanvas: HTMLCanvasElement,
    strength: number,
    repeatX = 1,
    repeatY = 1,
    wrap: THREE.Wrapping = THREE.RepeatWrapping,
  ): THREE.CanvasTexture => {
    const w = srcCanvas.width;
    const h = srcCanvas.height;
    const src = srcCanvas.getContext('2d')!.getImageData(0, 0, w, h).data;
    return rgbaToNormal(src, w, h, strength, repeatX, repeatY, wrap);
  };

  // 0. Studio-Grade Automotive Metallic Paint PBR Set (Vibrant Isle of Man Green Metallic + Silky Clearcoat)
  // Built via direct ImageData pixel scatter onto seamless 512x512 tile stamped onto high-res canvas
  const rng = makeRng(0x82604);
  const [flakeTile, ftCtx] = makeCanvas(512, 512);
  const ftImg = ftCtx.createImageData(512, 512);
  const ftd = ftImg.data;
  for (let i = 0; i < ftd.length; i += 4) {
    ftd[i] = 12;
    ftd[i + 1] = 128;
    ftd[i + 2] = 82;
    ftd[i + 3] = 255;
  }
  for (let i = 0; i < 8200; i++) {
    const px = (rng() * 511) | 0;
    const py = (rng() * 511) | 0;
    const r = rng();
    const big = r > 0.91 ? 2 : 1;
    let rr: number, gg: number, bb: number, a: number;
    if (r > 0.66) {
      // Bright emerald-teal metallic aluminium micro-flake highlights
      rr = 26 + (i % 16);
      gg = 178 + (i % 26);
      bb = 112 + (i % 20);
      a = 0.14 + (r - 0.66) * 0.30;
    } else if (r > 0.32) {
      // Mid emerald metallic pigment carrier
      rr = 10;
      gg = 112;
      bb = 74;
      a = 0.16;
    } else {
      // Deep racing-green flop undertone (zero muddy brown/grey)
      rr = 5;
      gg = 78;
      bb = 50;
      a = 0.16;
    }
    const ia = 1 - a;
    for (let dy = 0; dy < big; dy++) {
      for (let dx = 0; dx < big; dx++) {
        const idx = (((py + dy) & 511) * 512 + ((px + dx) & 511)) << 2;
        ftd[idx] = ftd[idx] * ia + rr * a;
        ftd[idx + 1] = ftd[idx + 1] * ia + gg * a;
        ftd[idx + 2] = ftd[idx + 2] * ia + bb * a;
      }
    }
  }
  ftCtx.putImageData(ftImg, 0, 0);

  const [pAlbC, pAlbCtx] = makeCanvas(PAINT_SIZE, PAINT_SIZE);
  pAlbCtx.fillStyle = '#0c8052';
  pAlbCtx.fillRect(0, 0, PAINT_SIZE, PAINT_SIZE);
  const flakePat = pAlbCtx.createPattern(flakeTile, 'repeat');
  if (flakePat) {
    pAlbCtx.fillStyle = flakePat;
    pAlbCtx.fillRect(0, 0, PAINT_SIZE, PAINT_SIZE);
    pAlbCtx.save();
    pAlbCtx.globalAlpha = 0.28;
    pAlbCtx.translate(173, 291);
    pAlbCtx.fillStyle = flakePat;
    pAlbCtx.fillRect(-512, -512, PAINT_SIZE + 512, PAINT_SIZE + 512);
    pAlbCtx.restore();
  }
  const depthGrad = pAlbCtx.createLinearGradient(0, 0, PAINT_SIZE, PAINT_SIZE);
  depthGrad.addColorStop(0, 'rgba(22,162,100,0.06)');
  depthGrad.addColorStop(0.5, 'rgba(4,72,46,0.05)');
  depthGrad.addColorStop(1, 'rgba(18,148,92,0.06)');
  pAlbCtx.fillStyle = depthGrad;
  pAlbCtx.fillRect(0, 0, PAINT_SIZE, PAINT_SIZE);
  const paintAlbedoMap = reg(
    configureTexture(new THREE.CanvasTexture(pAlbC), aniso, true, highDesktop ? 8 : 4, highDesktop ? 8 : 4),
  );

  // Subtle metallic flake normal for authentic sun sparkle without grainy noise
  const pfData = new Uint8ClampedArray(SMALL_NORMAL * SMALL_NORMAL * 4);
  pfData.fill(128);
  for (let i = 0; i < 4200; i++) {
    const px = (rng() * SMALL_NORMAL) | 0;
    const py = (rng() * SMALL_NORMAL) | 0;
    const v = 104 + ((rng() * 52) | 0);
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const idx = (((py + dy) % SMALL_NORMAL) * SMALL_NORMAL + ((px + dx) % SMALL_NORMAL)) << 2;
        pfData[idx] = (pfData[idx] * 0.58 + v * 0.42) | 0;
      }
    }
  }
  const paintNormalMap = rgbaToNormal(pfData, SMALL_NORMAL, SMALL_NORMAL, 0.18, 6, 6);

  // Ultra-fine factory-leveled automotive clearcoat normal
  const ccData = new Uint8ClampedArray(SMALL_NORMAL * SMALL_NORMAL * 4);
  const ccFreq1 = (Math.PI * 2 * 14) / SMALL_NORMAL;
  const ccFreq2 = (Math.PI * 2 * 23) / SMALL_NORMAL;
  for (let y = 0; y < SMALL_NORMAL; y++) {
    const sy1 = Math.sin(y * ccFreq1);
    const cy2 = Math.cos(y * ccFreq2);
    const row = y * SMALL_NORMAL;
    for (let x = 0; x < SMALL_NORMAL; x++) {
      const w =
        Math.sin(x * ccFreq1 + sy1 * 0.9) * 0.35 +
        Math.cos(x * ccFreq2 - cy2 * 1.1) * 0.25 +
        Math.sin((x + y) * ccFreq1 * 1.5) * 0.2;
      const v = (128 + w * 18) | 0;
      ccData[(row + x) << 2] = v;
    }
  }
  const paintClearcoatNormalMap = rgbaToNormal(ccData, SMALL_NORMAL, SMALL_NORMAL, 0.06, 5, 5);

  const [pRghC, pRghCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [pMetC, pMetCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [pAoC, pAoCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const pRghImg = pRghCtx.createImageData(SMALL_NORMAL, SMALL_NORMAL);
  const pMetImg = pMetCtx.createImageData(SMALL_NORMAL, SMALL_NORMAL);
  const prd = pRghImg.data;
  const pmd = pMetImg.data;
  for (let i = 0; i < prd.length; i += 4) {
    prd[i] = prd[i + 1] = prd[i + 2] = 62; // ~0.24 silky metallic basecoat roughness
    prd[i + 3] = 255;
    pmd[i] = pmd[i + 1] = pmd[i + 2] = 204; // ~0.80 metallic carrier
    pmd[i + 3] = 255;
  }
  for (let i = 0; i < 4000; i++) {
    const px = (rng() * SMALL_NORMAL) | 0;
    const py = (rng() * SMALL_NORMAL) | 0;
    const rv = 52 + ((rng() * 26) | 0);
    const mv = 186 + ((rng() * 52) | 0);
    for (let dy = 0; dy < 2; dy++) {
      for (let dx = 0; dx < 2; dx++) {
        const idx = (((py + dy) % SMALL_NORMAL) * SMALL_NORMAL + ((px + dx) % SMALL_NORMAL)) << 2;
        prd[idx] = prd[idx + 1] = prd[idx + 2] = rv;
        pmd[idx] = pmd[idx + 1] = pmd[idx + 2] = mv;
      }
    }
  }
  pRghCtx.putImageData(pRghImg, 0, 0);
  pMetCtx.putImageData(pMetImg, 0, 0);

  pAoCtx.fillStyle = '#fafafa';
  pAoCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  const aoEdgeV = pAoCtx.createLinearGradient(0, 0, 0, SMALL_NORMAL);
  aoEdgeV.addColorStop(0, 'rgba(0,0,0,0.14)');
  aoEdgeV.addColorStop(0.08, 'rgba(0,0,0,0)');
  aoEdgeV.addColorStop(0.92, 'rgba(0,0,0,0)');
  aoEdgeV.addColorStop(1, 'rgba(0,0,0,0.18)');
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

  // 1c. Perforated Merino Leather Interior PBR (direct ImageData pebbles + crisp pores)
  const [ltC, ltCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [ltH, lthCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [ltR, ltrCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const [ltA, ltaCtx] = makeCanvas(SMALL_NORMAL, SMALL_NORMAL);
  const ltImg = ltCtx.createImageData(SMALL_NORMAL, SMALL_NORMAL);
  const lthImg = lthCtx.createImageData(SMALL_NORMAL, SMALL_NORMAL);
  const ltd = ltImg.data;
  const lthd = lthImg.data;
  for (let y = 0; y < SMALL_NORMAL; y++) {
    const sy = Math.sin(y * 0.42);
    const row = y * SMALL_NORMAL;
    for (let x = 0; x < SMALL_NORMAL; x++) {
      const pebble = (Math.sin(x * 0.45 + sy * 1.4) + Math.cos(y * 0.51 - x * 0.23)) * 12;
      const g = Math.min(244, Math.max(168, (212 + pebble + (rng() - 0.5) * 18) | 0));
      const h = Math.min(220, Math.max(110, (152 + pebble * 1.4 + (rng() - 0.5) * 16) | 0));
      const idx = (row + x) << 2;
      ltd[idx] = g;
      ltd[idx + 1] = g + 2;
      ltd[idx + 2] = g + 6;
      ltd[idx + 3] = 255;
      lthd[idx] = h;
      lthd[idx + 1] = h;
      lthd[idx + 2] = h;
      lthd[idx + 3] = 255;
    }
  }
  ltCtx.putImageData(ltImg, 0, 0);
  lthCtx.putImageData(lthImg, 0, 0);
  ltrCtx.fillStyle = '#a8a8a8';
  ltrCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
  ltaCtx.fillStyle = '#f0f0f0';
  ltaCtx.fillRect(0, 0, SMALL_NORMAL, SMALL_NORMAL);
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

  // 2. High-Resolution Circular Motorsport Emblem (Crisp Metallic Ring + Quadrant Core)
  const [rC, rCtx] = makeCanvas(512, 512);
  rCtx.clearRect(0, 0, 512, 512);
  // Outer machined chrome ring
  const ringGrad = rCtx.createLinearGradient(0, 0, 512, 512);
  ringGrad.addColorStop(0, '#eef3f9');
  ringGrad.addColorStop(0.5, '#b9c4d2');
  ringGrad.addColorStop(1, '#e6ecf4');
  rCtx.beginPath();
  rCtx.arc(256, 256, 246, 0, Math.PI * 2);
  rCtx.fillStyle = ringGrad;
  rCtx.fill();

  // Outer bevel shadow
  rCtx.beginPath();
  rCtx.arc(256, 256, 232, 0, Math.PI * 2);
  rCtx.fillStyle = '#0a0c10';
  rCtx.fill();

  // Subtle radial motorsport ticks inside black ring
  rCtx.save();
  rCtx.translate(256, 256);
  for (let i = 0; i < 24; i++) {
    rCtx.rotate((Math.PI * 2) / 24);
    rCtx.fillStyle = i % 6 === 0 ? 'rgba(226,232,240,0.45)' : 'rgba(148,163,184,0.16)';
    rCtx.fillRect(-2, -218, 4, i % 6 === 0 ? 18 : 10);
  }
  rCtx.restore();

  // Inner metallic separator ring
  rCtx.beginPath();
  rCtx.arc(256, 256, 152, 0, Math.PI * 2);
  rCtx.fillStyle = '#d8e0ea';
  rCtx.fill();

  // Quadrant core
  rCtx.save();
  rCtx.beginPath();
  rCtx.arc(256, 256, 140, 0, Math.PI * 2);
  rCtx.clip();
  rCtx.fillStyle = '#0074cc';
  rCtx.fillRect(0, 0, 256, 256);
  rCtx.fillRect(256, 256, 256, 256);
  rCtx.fillStyle = '#f8fafc';
  rCtx.fillRect(256, 0, 256, 256);
  rCtx.fillRect(0, 256, 256, 256);

  // Crisp metallic cross divider
  rCtx.strokeStyle = '#cbd5e1';
  rCtx.lineWidth = 7;
  rCtx.beginPath();
  rCtx.moveTo(116, 256);
  rCtx.lineTo(396, 256);
  rCtx.moveTo(256, 116);
  rCtx.lineTo(256, 396);
  rCtx.stroke();

  // Subtle top-left glass enamel sheen
  const sheenGrad = rCtx.createLinearGradient(116, 116, 396, 396);
  sheenGrad.addColorStop(0, 'rgba(255,255,255,0.18)');
  sheenGrad.addColorStop(0.45, 'rgba(255,255,255,0.03)');
  sheenGrad.addColorStop(1, 'rgba(0,0,0,0.08)');
  rCtx.fillStyle = sheenGrad;
  rCtx.fillRect(116, 116, 280, 280);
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

  // 8. Performance Michelin Pilot Sport 4S Tire Tread + Detailed Sidewall Lettering & Normal/Roughness
  const TS = Math.min(DETAIL_SIZE, 1024);
  const [trC, trCtx] = makeCanvas(TS, TS);
  const [trH, trhCtx] = makeCanvas(TS, TS);
  const [trR, trrCtx] = makeCanvas(TS, TS);
  const trImg = trCtx.createImageData(TS, TS);
  const trd = trImg.data;
  for (let i = 0; i < trd.length; i += 4) {
    const grain = (rng() * 16 - 4) | 0;
    const s = 23 + grain;
    trd[i] = s;
    trd[i + 1] = s + 2;
    trd[i + 2] = s + 5;
    trd[i + 3] = 255;
  }
  trCtx.putImageData(trImg, 0, 0);
  trhCtx.fillStyle = '#b4b4b4';
  trhCtx.fillRect(0, 0, TS, TS);
  trrCtx.fillStyle = '#d4d4d4';
  trrCtx.fillRect(0, 0, TS, TS);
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

  // 9. Photorealistic Japanese Touge Asphalt (Crushed-basalt aggregate, centered dual-amber median, polished wheel tracks)
  const AS = isSoft ? 512 : 1024;
  const asMask = AS - 1;
  const aSc = AS / 1024;
  const [aC, aCtx] = makeCanvas(AS, AS);
  const [aR, arCtx] = makeCanvas(AS, AS);
  const [aB, abCtx] = makeCanvas(AS, AS);
  const aImg = aCtx.createImageData(AS, AS);
  const abImg = abCtx.createImageData(AS, AS);
  const arImg = arCtx.createImageData(AS, AS);
  const ad = aImg.data;
  const abd = abImg.data;
  const ard = arImg.data;
  for (let y = 0; y < AS; y++) {
    const row = y * AS;
    const mY = Math.sin(y * (0.012 / aSc));
    for (let x = 0; x < AS; x++) {
      const mottle = (Math.sin(x * (0.018 / aSc) + mY * 1.4) + Math.cos(x * (0.041 / aSc) - y * (0.019 / aSc))) * 6;
      const g = (rng() * 32 - 16) | 0;
      const v = Math.min(104, Math.max(24, (49 + mottle + g) | 0));
      const bv = Math.min(240, Math.max(40, (128 + g * 3 + ((rng() * 32 - 16) | 0)) | 0));
      const rv = Math.min(238, Math.max(178, (210 - g * 1.2) | 0));
      const idx = (row + x) << 2;
      ad[idx] = v;
      ad[idx + 1] = v + 2;
      ad[idx + 2] = v + 4;
      ad[idx + 3] = 255;
      abd[idx] = bv;
      abd[idx + 1] = bv;
      abd[idx + 2] = bv;
      abd[idx + 3] = 255;
      ard[idx] = rv;
      ard[idx + 1] = rv;
      ard[idx + 2] = rv;
      ard[idx + 3] = 255;
    }
  }
  // Crisp volcanic basalt mineral aggregate flecks scattered cleanly inside [0..AS-1]
  const fleckCount = Math.round(48000 * aSc * aSc);
  for (let i = 0; i < fleckCount; i++) {
    const x = (rng() * AS) | 0;
    const y = (rng() * AS) | 0;
    const v = 34 + ((rng() * 68) | 0);
    const bv = 78 + ((rng() * 124) | 0);
    const rv = 170 + ((rng() * 64) | 0);
    const sz = rng() > 0.72 ? 2 : 1;
    for (let dy = 0; dy < sz; dy++) {
      const rOff = ((y + dy) & asMask) * AS;
      for (let dx = 0; dx < sz; dx++) {
        const idx = (rOff + ((x + dx) & asMask)) << 2;
        ad[idx] = v;
        ad[idx + 1] = v + 2;
        ad[idx + 2] = v + 4;
        abd[idx] = bv;
        abd[idx + 1] = bv;
        abd[idx + 2] = bv;
        ard[idx] = rv;
        ard[idx + 1] = rv;
        ard[idx + 2] = rv;
      }
    }
  }
  aCtx.putImageData(aImg, 0, 0);
  abCtx.putImageData(abImg, 0, 0);
  arCtx.putImageData(arImg, 0, 0);

  // Polished darker longitudinal wheel tracks centered in left & right driving lanes
  const drawTrack = (cx: number) => {
    const halfSpan = 128 * aSc;
    const tg = aCtx.createLinearGradient(cx - halfSpan, 0, cx + halfSpan, 0);
    tg.addColorStop(0, 'rgba(0,0,0,0)');
    tg.addColorStop(0.5, 'rgba(10,12,16,0.34)');
    tg.addColorStop(1, 'rgba(0,0,0,0)');
    aCtx.fillStyle = tg;
    aCtx.fillRect(cx - halfSpan, 0, halfSpan * 2, AS);

    const rg = arCtx.createLinearGradient(cx - halfSpan, 0, cx + halfSpan, 0);
    rg.addColorStop(0, 'rgba(205,205,205,0)');
    rg.addColorStop(0.5, 'rgba(84,84,84,0.62)');
    rg.addColorStop(1, 'rgba(205,205,205,0)');
    arCtx.fillStyle = rg;
    arCtx.fillRect(cx - halfSpan, 0, halfSpan * 2, AS);
  };
  drawTrack(AS * 0.285);
  drawTrack(AS * 0.715);

  // Subtle hair-line tar-sealed road repair seams
  aCtx.strokeStyle = 'rgba(12,13,16,0.52)';
  aCtx.lineWidth = Math.max(1.2, 2.0 * aSc);
  for (let c = 0; c < 14; c++) {
    let cx = AS * (0.1 + rng() * 0.8);
    let cy = rng() * AS;
    aCtx.beginPath();
    aCtx.moveTo(cx, cy);
    for (let s = 0; s < 10; s++) {
      cx += (rng() - 0.5) * 28 * aSc;
      cy += (18 + rng() * 32) * aSc;
      aCtx.lineTo(cx, cy);
    }
    aCtx.stroke();
  }

  // Crisp weathered white outer shoulder edge lines + centered double-amber touge centerline
  const drawWeatheredLine = (x: number, y: number, w: number, h: number, color: string) => {
    aCtx.fillStyle = color;
    aCtx.fillRect(x, y, w, h);
    aCtx.fillStyle = 'rgba(42,46,52,0.54)';
    const n = Math.floor(w * h * 0.045);
    for (let k = 0; k < n; k++) {
      aCtx.fillRect(x + rng() * w, y + rng() * h, Math.max(1.2, 2 * aSc), Math.max(1.2, 2 * aSc));
    }
  };
  const edgeW = Math.round(18 * aSc);
  const edgePad = Math.round(42 * aSc);
  drawWeatheredLine(edgePad, 0, edgeW, AS, 'rgba(232,236,240,0.90)');
  drawWeatheredLine(AS - edgePad - edgeW, 0, edgeW, AS, 'rgba(232,236,240,0.90)');

  const centerMid = AS * 0.5;
  const lineW = Math.round(10 * aSc);
  const gapHalf = Math.round(6 * aSc);
  const dashStep = Math.round(256 * aSc);
  for (let y = 0; y < AS; y += dashStep) {
    drawWeatheredLine(centerMid - gapHalf - lineW, y + 24 * aSc, lineW, 152 * aSc, 'rgba(236,184,72,0.90)');
    drawWeatheredLine(centerMid + gapHalf, y + 24 * aSc, lineW, 152 * aSc, 'rgba(236,184,72,0.90)');
  }

  const asphaltMap = reg(configureTexture(new THREE.CanvasTexture(aC), aniso, true, 1, 1));
  const asphaltRoughness = reg(configureTexture(new THREE.CanvasTexture(aR), aniso, false, 1, 1));
  const asphaltNormal = rgbaToNormal(abd, AS, AS, 1.95, 1, 1);

  // 10. Detailed 3D Red & White Concrete Apex Rumble Curb (concrete aggregate, expansion seams, tire scuffs)
  const CSZ = isSoft ? 256 : 512;
  const [cuC, cuCtx] = makeCanvas(CSZ, CSZ);
  const blockH = CSZ / 4;
  for (let bIdx = 0; bIdx < 4; bIdx++) {
    const y0 = bIdx * blockH;
    const isRed = bIdx % 2 === 0;
    cuCtx.fillStyle = isRed ? '#c82323' : '#dfe3e8';
    cuCtx.fillRect(0, y0, CSZ, blockH);

    // Subtle concrete & brushed paint grain across block
    for (let k = 0; k < 420; k++) {
      const gx = rng() * CSZ;
      const gy = y0 + rng() * (blockH - 4);
      cuCtx.fillStyle = rng() > 0.5 ? 'rgba(0,0,0,0.09)' : 'rgba(255,255,255,0.07)';
      cuCtx.fillRect(gx, gy, 2 + rng() * 3, 2);
    }

    // Tire rubber scuff along inner apex slope (left side = road edge)
    const scuffGrad = cuCtx.createLinearGradient(0, 0, CSZ * 0.45, 0);
    scuffGrad.addColorStop(0, 'rgba(18,20,24,0.28)');
    scuffGrad.addColorStop(0.5, 'rgba(18,20,24,0.08)');
    scuffGrad.addColorStop(1, 'rgba(18,20,24,0)');
    cuCtx.fillStyle = scuffGrad;
    cuCtx.fillRect(0, y0, CSZ * 0.45, blockH);

    // Recessed concrete expansion joint line between blocks
    cuCtx.fillStyle = 'rgba(0,0,0,0.34)';
    cuCtx.fillRect(0, y0 + blockH - Math.max(4, CSZ * 0.02), CSZ, Math.max(4, CSZ * 0.02));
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

  // 12. Photorealistic Seamless Fractured Basalt / Granite Rock PBR (Albedo + Normal + Roughness)
  const ENV_SZ = isSoft ? 256 : highDesktop ? 1024 : 512;
  const [rkC, rkCtx] = makeCanvas(ENV_SZ, ENV_SZ);
  const rkImg = rkCtx.createImageData(ENV_SZ, ENV_SZ);
  const rkd = rkImg.data;
  const rkbd = new Uint8ClampedArray(ENV_SZ * ENV_SZ * 4);
  const [rkR, rkrCtx] = makeCanvas(ENV_SZ, ENV_SZ);
  const rkRImg = rkrCtx.createImageData(ENV_SZ, ENV_SZ);
  const rkr = rkRImg.data;

  for (let y = 0; y < ENV_SZ; y++) {
    const v = y / ENV_SZ;
    const row = y * ENV_SZ;
    for (let x = 0; x < ENV_SZ; x++) {
      const u = x / ENV_SZ;
      // Domain warp breaks any geometric repetition
      const wu = u + (tileFbm(u, v, 4, 3, 11) - 0.5) * 0.14;
      const wv = v + (tileFbm(u, v, 4, 3, 29) - 0.5) * 0.14;
      const vor1 = tileVoronoi(wu, wv, 6, 3);
      const vor2 = tileVoronoi(wu, wv, 14, 71);
      const ridge = tileRidged(wu, wv, 6, 4, 19);
      const grain = tileFbm(u, v, 24, 3, 53);

      // Sharp crack occlusion at Voronoi boundaries + micro fractures
      const crack1 = Math.min(1, vor1.edge / 0.14);
      const crack2 = Math.min(1, vor2.edge / 0.18);
      const fissure = Math.pow(crack1, 0.55) * (0.65 + 0.35 * Math.pow(crack2, 0.6));
      const plateShade = (vor1.cellId - 0.5) * 26;
      const baseH = 0.22 + fissure * 0.52 + ridge * 0.22 + (grain - 0.5) * 0.12;

      // Natural weathered dark basalt / granite tones with subtle warm mineral & crevice moss
      const lichen = Math.max(0, tileFbm(u, v, 5, 3, 89) - 0.62) * 2.5 * crack1;
      const tone = 72 + baseH * 88 + plateShade;
      let r = tone + 3 + (grain - 0.5) * 14;
      let g = tone + 4 + (grain - 0.5) * 12;
      let b = tone + 2 + (grain - 0.5) * 10;
      if (lichen > 0.05) {
        const lm = Math.min(0.65, lichen);
        r = r + (66 - r) * lm;
        g = g + (84 - g) * lm;
        b = b + (48 - b) * lm;
      }
      const ao = 0.52 + 0.48 * fissure;
      const idx = (row + x) << 2;
      rkd[idx] = Math.min(255, Math.max(16, (r * ao) | 0));
      rkd[idx + 1] = Math.min(255, Math.max(16, (g * ao) | 0));
      rkd[idx + 2] = Math.min(255, Math.max(16, (b * ao) | 0));
      rkd[idx + 3] = 255;

      const bh = Math.min(250, Math.max(6, (baseH * 255) | 0));
      rkbd[idx] = bh;

      // Cracks are ultra-matte (245), exposed fracture faces slightly less rough (198-235)
      const rv = Math.min(252, Math.max(185, (244 - fissure * 34 - grain * 18) | 0));
      rkr[idx] = rv;
      rkr[idx + 1] = rv;
      rkr[idx + 2] = rv;
      rkr[idx + 3] = 255;
    }
  }
  rkCtx.putImageData(rkImg, 0, 0);
  rkrCtx.putImageData(rkRImg, 0, 0);
  const rockMap = reg(configureTexture(new THREE.CanvasTexture(rkC), aniso, true, 16, 16));
  const rockNormal = rgbaToNormal(rkbd, ENV_SZ, ENV_SZ, 3.8, 16, 16);
  const rockRoughness = reg(configureTexture(new THREE.CanvasTexture(rkR), aniso, false, 16, 16));

  // 12b. Seamless Natural Mountain Meadow Turf & Moss PBR (Albedo + Normal + Roughness)
  const [gdC, gdCtx] = makeCanvas(ENV_SZ, ENV_SZ);
  const gdImg = gdCtx.createImageData(ENV_SZ, ENV_SZ);
  const gdd = gdImg.data;
  const gdbd = new Uint8ClampedArray(ENV_SZ * ENV_SZ * 4);
  const [gdR, gdrCtx] = makeCanvas(ENV_SZ, ENV_SZ);
  const gdRImg = gdrCtx.createImageData(ENV_SZ, ENV_SZ);
  const gdr = gdRImg.data;

  for (let y = 0; y < ENV_SZ; y++) {
    const v = y / ENV_SZ;
    const row = y * ENV_SZ;
    for (let x = 0; x < ENV_SZ; x++) {
      const u = x / ENV_SZ;
      const macro = tileFbm(u, v, 4, 3, 7);
      const blade = tileFbm(u * 1.4, v * 0.45, 24, 3, 41); // anisotropic grass thatch grain
      const micro = tileNoise(u, v, 64, 93);
      const h = 0.25 + macro * 0.30 + blade * 0.30 + micro * 0.15;

      // Neutral-natural luminance base so terrain shader & vertex tints retain rich depth (no washed-out 186 pastel!)
      const dryPatch = Math.max(0, (macro - 0.54) * 2.2);
      const lush = 0.72 + blade * 0.36 + (micro - 0.5) * 0.16;
      const r = (128 + dryPatch * 32) * lush;
      const g = (146 + dryPatch * 8) * lush;
      const b = (112 - dryPatch * 10) * lush;

      const idx = (row + x) << 2;
      gdd[idx] = Math.min(240, Math.max(30, r | 0));
      gdd[idx + 1] = Math.min(240, Math.max(34, g | 0));
      gdd[idx + 2] = Math.min(240, Math.max(24, b | 0));
      gdd[idx + 3] = 255;

      gdbd[idx] = Math.min(248, Math.max(12, (h * 255) | 0));
      const rv = Math.min(250, Math.max(198, (238 - blade * 24 - micro * 12) | 0));
      gdr[idx] = rv;
      gdr[idx + 1] = rv;
      gdr[idx + 2] = rv;
      gdr[idx + 3] = 255;
    }
  }
  gdCtx.putImageData(gdImg, 0, 0);
  // Crisp organic grass-blade directional texture overlay (wraps cleanly across tile edges)
  for (let i = 0; i < (isSoft ? 900 : 2200); i++) {
    const bx = rng() * ENV_SZ;
    const by = rng() * ENV_SZ;
    const len = 4 + rng() * 9;
    const ang = -Math.PI * 0.5 + (rng() - 0.5) * 1.1;
    const isDry = rng() > 0.78;
    gdCtx.strokeStyle = isDry
      ? `rgba(${164 + ((rng() * 24) | 0)},${150 + ((rng() * 20) | 0)},${102 + ((rng() * 14) | 0)},0.42)`
      : `rgba(${88 + ((rng() * 28) | 0)},${116 + ((rng() * 34) | 0)},${64 + ((rng() * 20) | 0)},0.44)`;
    gdCtx.lineWidth = 1.1 + rng() * 1.1;
    for (const ox of [-ENV_SZ, 0, ENV_SZ]) {
      if (bx + ox < -14 || bx + ox > ENV_SZ + 14) continue;
      for (const oy of [-ENV_SZ, 0, ENV_SZ]) {
        if (by + oy < -14 || by + oy > ENV_SZ + 14) continue;
        gdCtx.beginPath();
        gdCtx.moveTo(bx + ox, by + oy);
        gdCtx.lineTo(bx + ox + Math.cos(ang) * len, by + oy + Math.sin(ang) * len);
        gdCtx.stroke();
      }
    }
  }
  gdrCtx.putImageData(gdRImg, 0, 0);
  const groundDetailMap = reg(configureTexture(new THREE.CanvasTexture(gdC), aniso, true, 52, 52));
  const groundDetailNormal = rgbaToNormal(gdbd, ENV_SZ, ENV_SZ, 2.8, 52, 52);
  const groundDetailRoughness = reg(configureTexture(new THREE.CanvasTexture(gdR), aniso, false, 52, 52));

  // 12c. Seamless Volcanic Soil, Loam & Pebbles PBR (for steep banks, road shoulders & forest floor)
  const [slC, slCtx] = makeCanvas(ENV_SZ, ENV_SZ);
  const slImg = slCtx.createImageData(ENV_SZ, ENV_SZ);
  const sld = slImg.data;
  const slbd = new Uint8ClampedArray(ENV_SZ * ENV_SZ * 4);
  for (let y = 0; y < ENV_SZ; y++) {
    const v = y / ENV_SZ;
    const row = y * ENV_SZ;
    for (let x = 0; x < ENV_SZ; x++) {
      const u = x / ENV_SZ;
      const soil = tileFbm(u, v, 6, 4, 61);
      const grit = tileNoise(u, v, 48, 79);
      const pebbles = tileVoronoi(u, v, 20, 113);
      const peb = pebbles.d1 < 0.24 ? (0.24 - pebbles.d1) * 4.1 : 0;
      const h = 0.2 + soil * 0.45 + grit * 0.18 + peb * 0.35;
      const shade = 0.72 + soil * 0.38 + (grit - 0.5) * 0.18;
      const idx = (row + x) << 2;
      sld[idx] = Math.min(220, Math.max(20, ((94 + peb * 38) * shade) | 0));
      sld[idx + 1] = Math.min(220, Math.max(18, ((84 + peb * 36) * shade) | 0));
      sld[idx + 2] = Math.min(220, Math.max(16, ((70 + peb * 34) * shade) | 0));
      sld[idx + 3] = 255;
      slbd[idx] = Math.min(248, Math.max(10, (h * 255) | 0));
    }
  }
  slCtx.putImageData(slImg, 0, 0);
  const soilMap = reg(configureTexture(new THREE.CanvasTexture(slC), aniso, true, 16, 16));
  const soilNormal = rgbaToNormal(slbd, ENV_SZ, ENV_SZ, 3.2, 16, 16);

  // 13. Deeply Vertically Furrowed Japanese Cedar (Sugi) & Red Pine Bark + Matching Normal Map
  const smoothstep = (e0: number, e1: number, x: number): number => {
    const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  const BK_SZ = isSoft ? 256 : 512;
  const [bkC, bkCtx] = makeCanvas(BK_SZ, BK_SZ);
  const bkImg = bkCtx.createImageData(BK_SZ, BK_SZ);
  const bkd = bkImg.data;
  const bkBump = new Uint8ClampedArray(BK_SZ * BK_SZ * 4);
  const [bkRC, bkRCtx] = makeCanvas(BK_SZ, BK_SZ);
  const bkRImg = bkRCtx.createImageData(BK_SZ, BK_SZ);
  const bkRd = bkRImg.data;
  for (let y = 0; y < BK_SZ; y++) {
    const v = y / BK_SZ;
    const row = y * BK_SZ;
    for (let x = 0; x < BK_SZ; x++) {
      const u = x / BK_SZ;
      // Domain-warped vertical fibrous ridges (zero polka dots!)
      const warp = tileFbm(u * 2.0, v * 1.0, 6, 3, 211) * 0.088;
      const uW = (u + warp + 1.0) % 1.0;
      const ridgeBroad = tileFbm(uW * 3.0, v * 0.36, 12, 4, 307);
      const ridgeFine = tileFbm(uW * 6.0, v * 0.85, 24, 3, 419);
      const fiber = tileNoise(uW * 5.0, v * 0.45, 48, 521);
      // Carve deep dark vertical furrows between shredded cedar bark strips
      const furrowRaw = Math.sin(uW * Math.PI * 2 * 14 + ridgeBroad * 5.4);
      const strip = Math.pow(Math.max(0, 0.5 + 0.5 * furrowRaw), 0.72);
      const peelEdge = smoothstep(0.54, 0.86, strip) * (0.75 + 0.25 * fiber);
      const crossCrack = smoothstep(0.60, 0.85, tileFbm(u * 2.5, v * 3.8, 10, 3, 613));
      const height = Math.max(0, Math.min(1, strip * 0.56 + ridgeBroad * 0.22 + ridgeFine * 0.14 + fiber * 0.09 + peelEdge * 0.08 - crossCrack * 0.26));
      // Subtle mossy/lichen tint inside damp crevices
      const mossPatch = smoothstep(0.58, 0.80, tileFbm(u, v, 5, 3, 709)) * (1.0 - strip * 0.62);

      const creviceAo = 0.24 + height * 0.90;
      const warmth = 0.86 + ridgeBroad * 0.24;
      let r = (108 * warmth + ridgeFine * 20 + peelEdge * 14) * creviceAo;
      let g = (76 * warmth + ridgeFine * 13 + peelEdge * 9) * creviceAo;
      let b = (55 * (0.88 + ridgeFine * 0.18)) * creviceAo;
      // Blend earthy olive-moss flecks into damp crevices
      r = r * (1 - mossPatch * 0.48) + 48 * mossPatch * 0.48;
      g = g * (1 - mossPatch * 0.48) + 64 * mossPatch * 0.48;
      b = b * (1 - mossPatch * 0.48) + 34 * mossPatch * 0.48;

      const idx = (row + x) << 2;
      bkd[idx] = Math.min(255, Math.max(10, r | 0));
      bkd[idx + 1] = Math.min(255, Math.max(8, g | 0));
      bkd[idx + 2] = Math.min(255, Math.max(7, b | 0));
      bkd[idx + 3] = 255;
      bkBump[idx] = Math.min(255, Math.max(0, (height * 255) | 0));

      // Roughness: deep crevices & moss are velvety matte (0.98), weathered outer bark ridges slightly crisper (0.74)
      const roughVal = Math.max(0.70, Math.min(0.99, 0.97 - peelEdge * 0.21 - height * 0.06 + mossPatch * 0.12));
      const rv = (roughVal * 255) | 0;
      bkRd[idx] = rv;
      bkRd[idx + 1] = rv;
      bkRd[idx + 2] = rv;
      bkRd[idx + 3] = 255;
    }
  }
  bkCtx.putImageData(bkImg, 0, 0);
  bkRCtx.putImageData(bkRImg, 0, 0);
  const barkMap = reg(configureTexture(new THREE.CanvasTexture(bkC), aniso, true, 1, 2.6));
  const barkNormal = rgbaToNormal(bkBump, BK_SZ, BK_SZ, 5.4, 1, 2.6);
  const barkRoughness = reg(configureTexture(new THREE.CanvasTexture(bkRC), aniso, false, 1, 2.6));

  // 13a1. Distinct Japanese Red Pine (Akamatsu) Flaky Plated Bark + Normal + Roughness
  const [pbC, pbCtx] = makeCanvas(BK_SZ, BK_SZ);
  const pbImg = pbCtx.createImageData(BK_SZ, BK_SZ);
  const pbd = pbImg.data;
  const pbBump = new Uint8ClampedArray(BK_SZ * BK_SZ * 4);
  const [pbRC, pbRCtx] = makeCanvas(BK_SZ, BK_SZ);
  const pbRImg = pbRCtx.createImageData(BK_SZ, BK_SZ);
  const pbRd = pbRImg.data;
  for (let y = 0; y < BK_SZ; y++) {
    const v = y / BK_SZ;
    const row = y * BK_SZ;
    for (let x = 0; x < BK_SZ; x++) {
      const u = x / BK_SZ;
      const wX = tileFbm(u * 2.0, v * 1.5, 6, 3, 1217) * 0.075;
      const wY = tileFbm(u * 1.5, v * 2.0, 6, 3, 1279) * 0.065;
      const uu = (u + wX + 1.0) % 1.0;
      const vv = (v + wY + 1.0) % 1.0;
      // Elongated irregular scaly bark plates separated by deep dark fissures
      const plateV = Math.abs(Math.sin(uu * Math.PI * 2 * 6.5 + tileFbm(uu, vv, 5, 2, 1301) * 3.8));
      const plateH = Math.abs(Math.sin(vv * Math.PI * 2 * 4.0 + tileFbm(uu * 2.0, vv, 6, 2, 1361) * 2.6));
      const plateMask = smoothstep(0.14, 0.36, plateV) * smoothstep(0.12, 0.34, plateH);
      const grain = tileFbm(uu * 5.0, vv * 1.2, 22, 3, 1427);
      const flake = tileNoise(uu * 3.0, vv * 2.0, 32, 1493);
      const height = Math.max(0, Math.min(1, plateMask * (0.58 + grain * 0.26 + flake * 0.14) + 0.08 * grain));
      // Reddish-cinnamon outer plates vs dark charcoal-umber fissures
      const redTone = smoothstep(0.28, 0.82, tileFbm(u, v * 1.4, 5, 3, 1559));
      const flakeHighlight = smoothstep(0.60, 0.90, plateMask * (0.6 + flake * 0.4));
      const ao = 0.18 + height * 0.94;
      const baseR = (112 + redTone * 44 + flakeHighlight * 18 + grain * 16) * ao;
      const baseG = (70 + redTone * 16 + flakeHighlight * 8 + grain * 11) * ao;
      const baseB = (50 + flake * 8 + flakeHighlight * 4) * ao;
      const idx = (row + x) << 2;
      pbd[idx] = Math.min(255, Math.max(10, baseR | 0));
      pbd[idx + 1] = Math.min(255, Math.max(8, baseG | 0));
      pbd[idx + 2] = Math.min(255, Math.max(6, baseB | 0));
      pbd[idx + 3] = 255;
      pbBump[idx] = Math.min(255, Math.max(0, (height * 255) | 0));

      const roughVal = Math.max(0.65, Math.min(0.99, 0.98 - plateMask * 0.24 - flakeHighlight * 0.08));
      const rv = (roughVal * 255) | 0;
      pbRd[idx] = rv;
      pbRd[idx + 1] = rv;
      pbRd[idx + 2] = rv;
      pbRd[idx + 3] = 255;
    }
  }
  pbCtx.putImageData(pbImg, 0, 0);
  pbRCtx.putImageData(pbRImg, 0, 0);
  const pineBarkMap = reg(configureTexture(new THREE.CanvasTexture(pbC), aniso, true, 1, 2.4));
  const pineBarkNormal = rgbaToNormal(pbBump, BK_SZ, BK_SZ, 5.2, 1, 2.4);
  const pineBarkRoughness = reg(configureTexture(new THREE.CanvasTexture(pbRC), aniso, false, 1, 2.4));

  // 13a2. Broadleaf / Sakura Grey-Brown Bark with Subtle Horizontal Lenticels + Roughness
  const [bbC, bbCtx] = makeCanvas(BK_SZ, BK_SZ);
  const bbImg = bbCtx.createImageData(BK_SZ, BK_SZ);
  const bbd = bbImg.data;
  const bbBump = new Uint8ClampedArray(BK_SZ * BK_SZ * 4);
  const [bbRC, bbRCtx] = makeCanvas(BK_SZ, BK_SZ);
  const bbRImg = bbRCtx.createImageData(BK_SZ, BK_SZ);
  const bbRd = bbRImg.data;
  for (let y = 0; y < BK_SZ; y++) {
    const v = y / BK_SZ;
    const row = y * BK_SZ;
    for (let x = 0; x < BK_SZ; x++) {
      const u = x / BK_SZ;
      const mottle = tileFbm(u * 2.0, v * 2.0, 8, 4, 809);
      const fine = tileFbm(u * 4.0, v * 1.4, 24, 3, 883);
      const vCrack = Math.pow(tileFbm(u * 3.0, v * 0.6, 16, 3, 947), 2.1);
      const lenticel = Math.pow(Math.max(0, Math.sin(v * Math.PI * 2 * 26 + mottle * 3.2)), 11.0)
        * smoothstep(0.42, 0.72, tileNoise(u * 2.0, v * 6.0, 12, 991));
      const lichen = smoothstep(0.64, 0.84, tileFbm(u * 1.5, v * 1.5, 6, 3, 1021));
      const h = Math.max(0, Math.min(1, 0.56 + mottle * 0.24 + fine * 0.14 - vCrack * 0.40 + lenticel * 0.24));
      const ao = 0.38 + h * 0.72;
      let r = (94 + lenticel * 26 + mottle * 18) * ao;
      let g = (84 + lenticel * 20 + mottle * 16) * ao;
      let b = (74 + lenticel * 14 + mottle * 12) * ao;
      r = r * (1 - lichen * 0.46) + 112 * lichen * 0.46;
      g = g * (1 - lichen * 0.46) + 118 * lichen * 0.46;
      b = b * (1 - lichen * 0.46) + 92 * lichen * 0.46;
      const idx = (row + x) << 2;
      bbd[idx] = Math.min(255, Math.max(14, r | 0));
      bbd[idx + 1] = Math.min(255, Math.max(12, g | 0));
      bbd[idx + 2] = Math.min(255, Math.max(10, b | 0));
      bbd[idx + 3] = 255;
      bbBump[idx] = Math.min(255, Math.max(0, (h * 255) | 0));

      // Smooth grey beech/sakura bark bands slightly lower roughness than cracks & pale lichen
      const roughVal = Math.max(0.68, Math.min(0.99, 0.86 + vCrack * 0.14 + lichen * 0.10 - lenticel * 0.12 - mottle * 0.06));
      const rv = (roughVal * 255) | 0;
      bbRd[idx] = rv;
      bbRd[idx + 1] = rv;
      bbRd[idx + 2] = rv;
      bbRd[idx + 3] = 255;
    }
  }
  bbCtx.putImageData(bbImg, 0, 0);
  bbRCtx.putImageData(bbRImg, 0, 0);
  const broadleafBarkMap = reg(configureTexture(new THREE.CanvasTexture(bbC), aniso, true, 1, 2.2));
  const broadleafBarkNormal = rgbaToNormal(bbBump, BK_SZ, BK_SZ, 3.8, 1, 2.2);
  const broadleafBarkRoughness = reg(configureTexture(new THREE.CanvasTexture(bbRC), aniso, false, 1, 2.2));

  // 13a3. Deeply Blocky Diamond-Furrowed Japanese Mountain Oak (Mizunara) Bark + Normal + Roughness
  const [obC, obCtx] = makeCanvas(BK_SZ, BK_SZ);
  const obImg = obCtx.createImageData(BK_SZ, BK_SZ);
  const obd = obImg.data;
  const obBump = new Uint8ClampedArray(BK_SZ * BK_SZ * 4);
  const [obRC, obRCtx] = makeCanvas(BK_SZ, BK_SZ);
  const obRImg = obRCtx.createImageData(BK_SZ, BK_SZ);
  const obRd = obRImg.data;
  for (let y = 0; y < BK_SZ; y++) {
    const v = y / BK_SZ;
    const row = y * BK_SZ;
    for (let x = 0; x < BK_SZ; x++) {
      const u = x / BK_SZ;
      const warp = tileFbm(u * 2.0, v * 1.5, 6, 3, 1607) * 0.08;
      const uW = (u + warp + 1.0) % 1.0;
      const d1 = Math.abs(Math.sin((uW * 7.0 + v * 3.0) * Math.PI * 2 + tileFbm(u, v, 6, 2, 1663) * 2.8));
      const d2 = Math.abs(Math.sin((uW * 7.0 - v * 3.0) * Math.PI * 2 + tileFbm(u, v, 6, 2, 1721) * 2.8));
      const ridge = smoothstep(0.10, 0.50, d1 * 0.62 + d2 * 0.48);
      const grain = tileFbm(uW * 5.0, v * 0.85, 22, 3, 1787);
      const micro = tileNoise(uW * 4.0, v * 2.0, 40, 1823);
      const moss = smoothstep(0.60, 0.82, tileFbm(u, v, 5, 3, 1871)) * (1.0 - ridge * 0.65);
      const h = Math.max(0, Math.min(1, ridge * (0.58 + grain * 0.28 + micro * 0.14)));
      const ao = 0.20 + h * 0.92;
      let r = (92 + ridge * 24 + grain * 18) * ao;
      let g = (80 + ridge * 19 + grain * 15) * ao;
      let b = (66 + ridge * 14 + grain * 12) * ao;
      r = r * (1 - moss * 0.45) + 64 * moss * 0.45;
      g = g * (1 - moss * 0.45) + 78 * moss * 0.45;
      b = b * (1 - moss * 0.45) + 44 * moss * 0.45;
      const idx = (row + x) << 2;
      obd[idx] = Math.min(255, Math.max(10, r | 0));
      obd[idx + 1] = Math.min(255, Math.max(9, g | 0));
      obd[idx + 2] = Math.min(255, Math.max(8, b | 0));
      obd[idx + 3] = 255;
      obBump[idx] = Math.min(255, Math.max(0, (h * 255) | 0));
      const roughVal = Math.max(0.70, Math.min(0.99, 0.98 - ridge * 0.20 - micro * 0.05 + moss * 0.10));
      const rv = (roughVal * 255) | 0;
      obRd[idx] = rv; obRd[idx + 1] = rv; obRd[idx + 2] = rv; obRd[idx + 3] = 255;
    }
  }
  obCtx.putImageData(obImg, 0, 0);
  obRCtx.putImageData(obRImg, 0, 0);
  const oakBarkMap = reg(configureTexture(new THREE.CanvasTexture(obC), aniso, true, 1, 2.5));
  const oakBarkNormal = rgbaToNormal(obBump, BK_SZ, BK_SZ, 5.6, 1, 2.5);
  const oakBarkRoughness = reg(configureTexture(new THREE.CanvasTexture(obRC), aniso, false, 1, 2.5));

  // 13a4. Smooth Glossy Dark Mahogany Cherry Blossom (Sakura) Bark with Crisp Horizontal Lenticel Bands
  const [sakBkC, sakBkCtx] = makeCanvas(BK_SZ, BK_SZ);
  const sakBkImg = sakBkCtx.createImageData(BK_SZ, BK_SZ);
  const sakBkd = sakBkImg.data;
  const sakBkBump = new Uint8ClampedArray(BK_SZ * BK_SZ * 4);
  const [sakBkRC, sakBkRCtx] = makeCanvas(BK_SZ, BK_SZ);
  const sakBkRImg = sakBkRCtx.createImageData(BK_SZ, BK_SZ);
  const sakBkRd = sakBkRImg.data;
  for (let y = 0; y < BK_SZ; y++) {
    const v = y / BK_SZ;
    const row = y * BK_SZ;
    for (let x = 0; x < BK_SZ; x++) {
      const u = x / BK_SZ;
      const mottle = tileFbm(u * 2.0, v * 2.0, 8, 4, 1913);
      const fine = tileFbm(u * 4.0, v * 1.6, 20, 3, 1979);
      // Signature horizontal raised amber-grey cherry bark lenticels wrapping around the trunk
      const bandPhase = Math.sin(v * Math.PI * 2 * 22 + mottle * 2.4);
      const lenticel = Math.pow(Math.max(0, bandPhase), 9.0) * smoothstep(0.32, 0.72, tileNoise(u * 1.5, v * 8.0, 10, 2027));
      const bandEdge = Math.pow(Math.max(0, bandPhase), 18.0);
      const vPeel = Math.pow(tileFbm(u * 2.5, v * 0.8, 12, 3, 2081), 2.8);
      const lichen = smoothstep(0.68, 0.86, tileFbm(u * 1.6, v * 1.6, 6, 3, 2131));
      const h = Math.max(0, Math.min(1, 0.48 + mottle * 0.18 + fine * 0.10 + lenticel * 0.34 - vPeel * 0.28));
      const ao = 0.42 + h * 0.66;
      let r = (76 + mottle * 20 + lenticel * 62) * ao;
      let g = (52 + mottle * 14 + lenticel * 48) * ao;
      let b = (47 + mottle * 12 + lenticel * 36) * ao;
      r = r * (1 - lichen * 0.44) + 102 * lichen * 0.44;
      g = g * (1 - lichen * 0.44) + 108 * lichen * 0.44;
      b = b * (1 - lichen * 0.44) + 86 * lichen * 0.44;
      const idx = (row + x) << 2;
      sakBkd[idx] = Math.min(255, Math.max(12, r | 0));
      sakBkd[idx + 1] = Math.min(255, Math.max(10, g | 0));
      sakBkd[idx + 2] = Math.min(255, Math.max(9, b | 0));
      sakBkd[idx + 3] = 255;
      sakBkBump[idx] = Math.min(255, Math.max(0, (h * 255) | 0));
      // Smooth cherry bark bands reflect subtle natural daylight sheen (0.62), while lenticels/lichen are matte (0.94)
      const roughVal = Math.max(0.60, Math.min(0.98, 0.66 + lenticel * 0.22 + bandEdge * 0.08 + vPeel * 0.22 + lichen * 0.18));
      const rv = (roughVal * 255) | 0;
      sakBkRd[idx] = rv; sakBkRd[idx + 1] = rv; sakBkRd[idx + 2] = rv; sakBkRd[idx + 3] = 255;
    }
  }
  sakBkCtx.putImageData(sakBkImg, 0, 0);
  sakBkRCtx.putImageData(sakBkRImg, 0, 0);
  const cherryBarkMap = reg(configureTexture(new THREE.CanvasTexture(sakBkC), aniso, true, 1, 2.3));
  const cherryBarkNormal = rgbaToNormal(sakBkBump, BK_SZ, BK_SZ, 4.2, 1, 2.3);
  const cherryBarkRoughness = reg(configureTexture(new THREE.CanvasTexture(sakBkRC), aniso, false, 1, 2.3));

  // 13b. Photorealistic Japanese Cedar (Sugi) Feathered Needle Bough Spray (alpha-cutout)
  // Built from woody branching sub-shoots & hundreds of fine individual conifer needles
  const FOL_SZ = isSoft ? 256 : 512;
  const fScale = FOL_SZ / 256;
  const drawNeedleTuft = (
    ctx: CanvasRenderingContext2D,
    cx: number,
    cy: number,
    baseAngle: number,
    spread: number,
    count: number,
    lenMin: number,
    lenMax: number,
    width: number,
    seed: number,
    rBase: number,
    gBase: number,
    bBase: number,
    sunBias: number,
  ) => {
    for (let i = 0; i < count; i++) {
      const f = i / Math.max(1, count - 1) - 0.5;
      const ang = baseAngle + f * spread + (hash2D(seed + i * 1.7, 3.1) - 0.5) * 0.24;
      const len = lenMin + hash2D(seed + i * 2.3, 5.7) * (lenMax - lenMin);
      const ex = cx + Math.cos(ang) * len;
      const ey = cy + Math.sin(ang) * len;
      const shade = Math.max(0.38, Math.min(1.22, sunBias + hash2D(seed + i, 8.9) * 0.34 - Math.abs(f) * 0.08));
      ctx.strokeStyle = `rgb(${Math.min(255, Math.round(rBase * shade))},${Math.min(255, Math.round(gBase * shade))},${Math.min(255, Math.round(bBase * shade))})`;
      ctx.lineWidth = width * (0.78 + hash2D(i, seed) * 0.45);
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.quadraticCurveTo(
        cx + Math.cos(ang + 0.08) * len * 0.55,
        cy + Math.sin(ang + 0.08) * len * 0.55,
        ex,
        ey,
      );
      ctx.stroke();
    }
  };

  const [cedC, cedCtx] = makeCanvas(FOL_SZ, FOL_SZ);
  cedCtx.clearRect(0, 0, FOL_SZ, FOL_SZ);
  cedCtx.save();
  cedCtx.scale(fScale, fScale);
  cedCtx.lineCap = 'round';
  // Central drooping woody shoot (bottom -> tip)
  cedCtx.strokeStyle = '#332318';
  cedCtx.lineWidth = 4.6;
  cedCtx.beginPath();
  cedCtx.moveTo(128, 252);
  cedCtx.quadraticCurveTo(125, 160, 130, 18);
  cedCtx.stroke();
  // Branching lateral shoots + dense fine feathered Sugi scale-needle clusters
  for (let b = 0; b < 18; b++) {
    const t = b / 17;
    const by = 240 - t * 204;
    const env = Math.sin(Math.pow(1 - t, 0.72) * Math.PI * 0.58) * 1.05;
    const reach = (18 + env * 94) * (0.86 + hash2D(b, 1.9) * 0.24);
    for (const side of [-1, 1]) {
      const angLat = side > 0 ? -0.42 + t * 0.14 : Math.PI + 0.42 - t * 0.14;
      const len = reach * (0.84 + hash2D(b, side + 7.2) * 0.30);
      const ex = 128 + Math.cos(angLat) * len;
      const ey = by + Math.sin(angLat) * len * 0.78;
      // Dark woody lateral stem
      cedCtx.strokeStyle = '#2d1f15';
      cedCtx.lineWidth = Math.max(1.2, 2.8 - t * 1.6);
      cedCtx.beginPath();
      cedCtx.moveTo(128, by);
      cedCtx.quadraticCurveTo((128 + ex) * 0.5, (by + ey) * 0.5 + 4, ex, ey);
      cedCtx.stroke();
      // Secondary sub-branchlets radiating finely from lateral shoot
      const subCount = 4 + Math.floor((1 - t) * 5);
      for (let s = 0; s < subCount; s++) {
        const st = 0.12 + (s / Math.max(1, subCount - 1)) * 0.88;
        const sx = 128 + (ex - 128) * st;
        const sy = by + (ey - by) * st + Math.sin(st * Math.PI) * 2.5;
        const subSun = 0.46 + st * 0.48 + t * 0.16;
        // Back shadowed needles
        drawNeedleTuft(
          cedCtx, sx, sy, angLat + side * 0.38, 1.25, 8, 9, 20, 2.0,
          b * 37 + s * 11 + side * 3, 28, 56, 29, subSun * 0.72,
        );
        // Forward sunlit feathery foliage needles
        drawNeedleTuft(
          cedCtx, sx, sy, angLat - side * 0.22, 1.38, 10, 10, 22, 1.65,
          b * 53 + s * 19 + side * 7, 46, 86, 40, subSun * 1.02,
        );
      }
      // Feather tip spray with crisp sunlit new-growth tips
      drawNeedleTuft(
        cedCtx, ex, ey, angLat, 1.18, 10, 9, 18, 1.5,
        b * 71 + side * 13, 62, 106, 47, 0.92 + t * 0.18,
      );
      drawNeedleTuft(
        cedCtx, ex, ey, angLat - side * 0.1, 0.72, 5, 7, 13, 1.25,
        b * 97 + side * 17, 78, 122, 54, 1.02 + t * 0.14,
      );
    }
  }
  // Crown apex needle plume with fresh sunlit tips
  drawNeedleTuft(cedCtx, 130, 26, -Math.PI * 0.5, 1.75, 20, 12, 26, 1.65, 901, 56, 98, 44, 0.98);
  drawNeedleTuft(cedCtx, 130, 20, -Math.PI * 0.5, 1.15, 9, 9, 18, 1.25, 947, 76, 122, 52, 1.08);
  cedCtx.restore();
  const cedarBoughMap = reg(
    configureTexture(new THREE.CanvasTexture(cedC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13c. Realistic Japanese Broadleaf (Beech / Oak / Maple) Twig & Serrated Leaf Spray (alpha-cutout)
  const drawLeafShape = (
    ctx: CanvasRenderingContext2D,
    x: number,
    y: number,
    rot: number,
    len: number,
    wid: number,
    r: number,
    g: number,
    b: number,
  ) => {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    // Pointed ovate broadleaf silhouette with subtle edge irregularity
    const grad = ctx.createLinearGradient(0, 0, len, 0);
    grad.addColorStop(0, `rgb(${Math.max(10, Math.round(r * 0.68))},${Math.max(14, Math.round(g * 0.68))},${Math.max(8, Math.round(b * 0.68))})`);
    grad.addColorStop(0.55, `rgb(${Math.min(255, Math.round(r))},${Math.min(255, Math.round(g))},${Math.min(255, Math.round(b))})`);
    grad.addColorStop(1, `rgb(${Math.min(255, Math.round(r * 1.18))},${Math.min(255, Math.round(g * 1.16))},${Math.min(255, Math.round(b * 1.05))})`);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.bezierCurveTo(len * 0.22, -wid * 0.95, len * 0.68, -wid * 0.82, len, 0);
    ctx.bezierCurveTo(len * 0.68, wid * 0.82, len * 0.22, wid * 0.95, 0, 0);
    ctx.fill();
    // Subtle central midrib + paired lateral leaf veins
    ctx.strokeStyle = `rgba(${Math.min(255, Math.round(r * 1.30))},${Math.min(255, Math.round(g * 1.28))},${Math.min(255, Math.round(b * 1.12))},0.50)`;
    ctx.lineWidth = Math.max(0.5, wid * 0.08);
    ctx.beginPath();
    ctx.moveTo(len * 0.08, 0);
    ctx.lineTo(len * 0.84, 0);
    for (let v = 1; v <= 3; v++) {
      const vx = len * (0.20 + v * 0.17);
      const vw = wid * (v === 2 ? 0.56 : 0.42);
      ctx.moveTo(vx, 0);
      ctx.lineTo(vx + len * 0.11, -vw);
      ctx.moveTo(vx, 0);
      ctx.lineTo(vx + len * 0.11, vw);
    }
    ctx.stroke();
    ctx.restore();
  };

  const [decC, decCtx] = makeCanvas(FOL_SZ, FOL_SZ);
  decCtx.clearRect(0, 0, FOL_SZ, FOL_SZ);
  decCtx.save();
  decCtx.scale(fScale, fScale);
  decCtx.lineCap = 'round';
  // Organic forked woody twigs radiating inside the leaf cluster
  const decTwigs = [
    [128, 246, 122, 168, 128, 86],
    [124, 198, 82, 162, 42, 118],
    [126, 182, 168, 146, 212, 108],
    [126, 138, 86, 102, 56, 62],
    [127, 132, 166, 94, 196, 56],
    [90, 152, 66, 118, 46, 86],
    [164, 140, 186, 104, 210, 74],
  ];
  for (let t = 0; t < decTwigs.length; t++) {
    const [x0, y0, cx, cy, x1, y1] = decTwigs[t];
    decCtx.strokeStyle = t < 3 ? '#3a2b1e' : '#433325';
    decCtx.lineWidth = t === 0 ? 4.0 : t < 3 ? 2.6 : 1.7;
    decCtx.beginPath();
    decCtx.moveTo(x0, y0);
    decCtx.quadraticCurveTo(cx, cy, x1, y1);
    decCtx.stroke();
  }
  // Clustered natural foliage lobes around twigs (leaving airy daylight gaps!)
  const decClusterCenters = [
    [128, 72, 44], [62, 102, 38], [192, 92, 40], [82, 58, 32],
    [174, 54, 34], [96, 136, 36], [160, 132, 36], [128, 128, 40],
    [46, 124, 28], [210, 114, 28],
  ];
  // Pass 1: shadowed inner leaves for natural depth
  for (let c = 0; c < decClusterCenters.length; c++) {
    const [ccx, ccy, rad] = decClusterCenters[c];
    for (let i = 0; i < 18; i++) {
      const a = hash2D(c * 31 + i, 1.4) * Math.PI * 2;
      const rr = Math.pow(hash2D(c * 29 + i, 2.7), 0.72) * rad * 0.85;
      const lx = ccx + Math.cos(a) * rr;
      const ly = ccy + Math.sin(a) * rr * 0.85;
      const len = 14 + hash2D(c + i * 7, 4.1) * 14;
      const wid = len * (0.34 + hash2D(i, c + 3) * 0.14);
      const sun = 0.44 + (1 - ly / 240) * 0.28 + hash2D(i, c * 11) * 0.10;
      drawLeafShape(decCtx, lx, ly, a + (hash2D(i, 9.2) - 0.5) * 1.1, len, wid, 48 * sun, 82 * sun, 38 * sun);
    }
  }
  // Pass 2: sunlit outer leaves with subtle chlorophyll variation
  for (let c = 0; c < decClusterCenters.length; c++) {
    const [ccx, ccy, rad] = decClusterCenters[c];
    for (let i = 0; i < 14; i++) {
      const a = hash2D(c * 43 + i, 5.1) * Math.PI * 2;
      const rr = Math.pow(hash2D(c * 41 + i, 6.3), 0.55) * rad;
      const lx = ccx + Math.cos(a) * rr;
      const ly = ccy + Math.sin(a) * rr * 0.85;
      const len = 13 + hash2D(c * 5 + i, 7.9) * 13;
      const wid = len * (0.32 + hash2D(c, i + 4) * 0.15);
      const sun = 0.72 + (1 - ly / 220) * 0.34 + hash2D(i * 3, c) * 0.16;
      const warmShift = (hash2D(i * 7, c * 13) - 0.5) * 18;
      drawLeafShape(
        decCtx, lx, ly, a + (hash2D(i, 4.8) - 0.5) * 1.2, len, wid,
        66 * sun + warmShift, 108 * sun + warmShift * 0.35, 44 * sun,
      );
    }
    // Pass 3: crisp bright outer shoot-tip leaves catching sky & sun
    for (let i = 0; i < 4; i++) {
      const a = hash2D(c * 71 + i, 8.7) * Math.PI * 2;
      const rr = rad * (0.68 + hash2D(i, c * 17) * 0.30);
      const lx = ccx + Math.cos(a) * rr;
      const ly = ccy + Math.sin(a) * rr * 0.85;
      const len = 11 + hash2D(c + i * 3, 9.1) * 9;
      drawLeafShape(decCtx, lx, ly, a + (hash2D(i, 2.2) - 0.5) * 0.7, len, len * 0.36, 98, 138, 60);
    }
  }
  decCtx.restore();
  const deciduousLeafMap = reg(
    configureTexture(new THREE.CanvasTexture(decC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // Dense Mountain Shrub Foliage Card (radiating woody stems + layered pointed broadleaf/azalea leaves)
  const BSH_SZ = isSoft ? 256 : 384;
  const bScale = BSH_SZ / 256;
  const [bshC, bshCtx] = makeCanvas(BSH_SZ, BSH_SZ);
  bshCtx.clearRect(0, 0, BSH_SZ, BSH_SZ);
  bshCtx.save();
  bshCtx.scale(bScale, bScale);
  bshCtx.lineCap = 'round';
  for (let s = 0; s < 9; s++) {
    const spread = (s / 8 - 0.5) * 185;
    bshCtx.strokeStyle = '#33261a';
    bshCtx.lineWidth = 2.6;
    bshCtx.beginPath();
    bshCtx.moveTo(128 + spread * 0.16, 252);
    bshCtx.quadraticCurveTo(128 + spread * 0.55, 190, 128 + spread, 88 + Math.abs(spread) * 0.42);
    bshCtx.stroke();
  }
  for (let i = 0; i < 210; i++) {
    const a = -Math.PI + hash2D(i, 9.2) * Math.PI;
    const rad = Math.pow(hash2D(i, 5.4), 0.62) * 108;
    const bx = 128 + Math.cos(a) * rad * 1.02;
    const by = 228 + Math.sin(a) * rad * 1.25;
    if (by > 250 || by < 24 || bx < 10 || bx > 246) continue;
    const heightLight = 1.0 - (by - 30) / 220;
    const sun = 0.42 + heightLight * 0.58 + (hash2D(i, 2.3) - 0.5) * 0.18;
    const len = 12 + hash2D(i, 1.7) * 13;
    const wid = len * 0.40;
    drawLeafShape(
      bshCtx, bx, by, a + (hash2D(i, 4.4) - 0.5) * 1.3, len, wid,
      54 * sun + (i % 7), 94 * sun + (i % 10), 40 * sun,
    );
  }
  bshCtx.restore();
  const bushFoliageMap = reg(
    configureTexture(new THREE.CanvasTexture(bshC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13d. High-Detail Natural Sakura Blossom Spray Card (forked cherry twigs + two-pass shaded/sunlit notched petals + buds)
  const [sk2C, sk2Ctx] = makeCanvas(FOL_SZ, FOL_SZ);
  sk2Ctx.clearRect(0, 0, FOL_SZ, FOL_SZ);
  sk2Ctx.save();
  sk2Ctx.scale(fScale, fScale);
  sk2Ctx.lineCap = 'round';
  const sakTwigs = [
    [128, 248, 118, 174, 130, 78, 4.4],
    [124, 188, 78, 150, 36, 108, 2.9],
    [126, 168, 178, 132, 222, 92, 2.9],
    [128, 128, 88, 92, 62, 50, 2.1],
    [130, 122, 170, 84, 198, 48, 2.1],
    [82, 146, 56, 118, 38, 86, 1.5],
    [172, 138, 196, 106, 214, 72, 1.5],
  ];
  for (const [x0, y0, cx, cy, x1, y1, lw] of sakTwigs) {
    sk2Ctx.strokeStyle = lw > 2.5 ? '#2e1e1a' : '#3a2722';
    sk2Ctx.lineWidth = lw;
    sk2Ctx.beginPath();
    sk2Ctx.moveTo(x0, y0);
    sk2Ctx.quadraticCurveTo(cx, cy, x1, y1);
    sk2Ctx.stroke();
  }
  const drawSakuraFlower = (px: number, py: number, petalLen: number, fillCol: string, centerCol: string, seedV: number) => {
    sk2Ctx.fillStyle = fillCol;
    for (let p = 0; p < 5; p++) {
      const pa = (p / 5) * Math.PI * 2 + hash2D(seedV, p) * 0.35;
      sk2Ctx.save();
      sk2Ctx.translate(px, py);
      sk2Ctx.rotate(pa);
      sk2Ctx.beginPath();
      sk2Ctx.ellipse(petalLen * 0.66, 0, petalLen * 0.56, petalLen * 0.37, 0, 0, Math.PI * 2);
      sk2Ctx.fill();
      sk2Ctx.restore();
    }
    sk2Ctx.fillStyle = centerCol;
    sk2Ctx.beginPath();
    sk2Ctx.arc(px, py, petalLen * 0.22, 0, Math.PI * 2);
    sk2Ctx.fill();
  };
  const sakClusters = [
    [128, 74, 46], [56, 106, 36], [200, 90, 38], [84, 56, 32],
    [176, 54, 32], [108, 134, 36], [156, 128, 34], [46, 128, 24], [212, 114, 24],
  ];
  const innerPal = ['#c98fa0', '#d49fae', '#bf8596'];
  const outerPal = ['#f5e4ea', '#efd3dc', '#e9c3cf', '#f7edf1'];
  // Pass 1: softly shaded dusty-rose inner blossoms for volumetric depth
  for (let c = 0; c < sakClusters.length; c++) {
    const [scx, scy, rad] = sakClusters[c];
    for (let i = 0; i < 12; i++) {
      const a = hash2D(c * 29 + i, 1.1) * Math.PI * 2;
      const r = Math.pow(hash2D(c * 17 + i, 2.2), 0.72) * rad * 0.86;
      const px = scx + Math.cos(a) * r;
      const py = scy + Math.sin(a) * r * 0.78 + 3;
      drawSakuraFlower(px, py, 5.2 + hash2D(i, c + 3.3) * 4.8, innerPal[(i + c) % innerPal.length], '#7d394e', c * 31 + i);
    }
  }
  // Pass 2: luminous sunlit outer white-pink petals + delicate yellow-green spring leaf buds
  for (let c = 0; c < sakClusters.length; c++) {
    const [scx, scy, rad] = sakClusters[c];
    for (let i = 0; i < 14; i++) {
      const a = hash2D(c * 43 + i, 4.7) * Math.PI * 2;
      const r = Math.pow(hash2D(c * 37 + i, 5.9), 0.58) * rad;
      const px = scx + Math.cos(a) * r;
      const py = scy + Math.sin(a) * r * 0.78;
      drawSakuraFlower(px, py, 4.6 + hash2D(i * 3, c + 7.1) * 5.0, outerPal[(i + c) % outerPal.length], '#a95871', c * 53 + i);
    }
    // Tiny fresh pale-green Yamazakura spring leaf accent
    for (let l = 0; l < 2; l++) {
      const a = hash2D(c * 13 + l, 9.2) * Math.PI * 2;
      drawLeafShape(sk2Ctx, scx + Math.cos(a) * rad * 0.5, scy + Math.sin(a) * rad * 0.45, a, 12, 4.6, 126, 146, 86);
    }
  }
  sk2Ctx.restore();
  const sakuraBlossomMap = reg(
    configureTexture(new THREE.CanvasTexture(sk2C), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13e. Roadside Japanese Wild Grass / Susuki Plumes Card (fine layered blades + dry golden thatch)
  const [grC, grCtx] = makeCanvas(256, 256);
  grCtx.clearRect(0, 0, 256, 256);
  grCtx.lineCap = 'round';
  for (let i = 0; i < 58; i++) {
    const bx = 28 + hash2D(i, 1.4) * 200;
    const lean = (bx - 128) * 0.78 + (hash2D(i, 2.8) - 0.5) * 62;
    const h = 76 + hash2D(i, 3.9) * 158;
    const g = grCtx.createLinearGradient(bx, 256, bx + lean, 256 - h);
    const isDry = i % 5 === 0;
    const shade = 0.78 + hash2D(i, 6.6) * 0.36;
    g.addColorStop(0, '#222816');
    g.addColorStop(0.45, isDry ? `rgb(${Math.round(118 * shade)},${Math.round(106 * shade)},${Math.round(68 * shade)})` : `rgb(${Math.round(58 * shade)},${Math.round(84 * shade)},${Math.round(38 * shade)})`);
    g.addColorStop(1, isDry ? `rgb(${Math.round(168 * shade)},${Math.round(154 * shade)},${Math.round(114 * shade)})` : `rgb(${Math.round(98 * shade)},${Math.round(124 * shade)},${Math.round(60 * shade)})`);
    grCtx.fillStyle = g;
    // Tapered sharp grass blade silhouette
    const wBase = 2.6 + hash2D(i, 4.1) * 2.2;
    const cx = bx + lean * 0.35;
    const cy = 256 - h * 0.58;
    const tx = bx + lean;
    const ty = 256 - h;
    grCtx.beginPath();
    grCtx.moveTo(bx - wBase, 256);
    grCtx.quadraticCurveTo(cx - wBase * 0.45, cy, tx, ty);
    grCtx.quadraticCurveTo(cx + wBase * 0.45, cy, bx + wBase, 256);
    grCtx.closePath();
    grCtx.fill();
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

  // 13g. Detailed Japanese Black/Red Pine Bough Needle Pad (branching twigs + dense layered pine needle tufts)
  const [pnfC, pnfCtx] = makeCanvas(FOL_SZ, FOL_SZ);
  pnfCtx.clearRect(0, 0, FOL_SZ, FOL_SZ);
  pnfCtx.save();
  pnfCtx.scale(fScale, fScale);
  pnfCtx.lineCap = 'round';
  // Woody gnarled pine twig skeleton fanning out across the cloud pad
  const pineTwigs = [
    [128, 224, 128, 160, 126, 74, 4.0],
    [128, 178, 84, 152, 48, 114, 2.8],
    [128, 172, 172, 146, 208, 108, 2.8],
    [126, 134, 88, 96, 62, 62, 2.2],
    [127, 130, 168, 92, 194, 58, 2.2],
    [82, 146, 66, 122, 42, 92, 1.8],
    [174, 142, 194, 116, 218, 86, 1.8],
  ];
  for (const [x0, y0, cx, cy, x1, y1, lw] of pineTwigs) {
    pnfCtx.strokeStyle = '#3b281c';
    pnfCtx.lineWidth = lw;
    pnfCtx.beginPath();
    pnfCtx.moveTo(x0, y0);
    pnfCtx.quadraticCurveTo(cx, cy, x1, y1);
    pnfCtx.stroke();
  }
  // Clustered radiating Japanese pine needle rosettes along every twig tip
  const pineRosettes = [
    [126, 62, 0.92, -Math.PI * 0.5],
    [68, 70, 0.84, -Math.PI * 0.68],
    [186, 68, 0.84, -Math.PI * 0.32],
    [48, 110, 0.80, -Math.PI * 0.85],
    [208, 106, 0.80, -Math.PI * 0.15],
    [94, 112, 0.72, -Math.PI * 0.62],
    [160, 108, 0.72, -Math.PI * 0.38],
    [128, 114, 0.78, -Math.PI * 0.5],
    [88, 152, 0.64, -Math.PI * 0.72],
    [166, 150, 0.64, -Math.PI * 0.28],
    [128, 162, 0.66, -Math.PI * 0.5],
  ];
  // Pass 1: shaded deep underside pine needles
  for (let c = 0; c < pineRosettes.length; c++) {
    const [cx, cy, sc, baseAng] = pineRosettes[c];
    drawNeedleTuft(pnfCtx, cx, cy + 4, baseAng, Math.PI * 1.45, 22, 18 * sc, 38 * sc, 2.3, c * 43, 28, 54, 28, 0.72);
  }
  // Pass 2: crisp sunlit upper pine needle bundles
  for (let c = 0; c < pineRosettes.length; c++) {
    const [cx, cy, sc, baseAng] = pineRosettes[c];
    drawNeedleTuft(pnfCtx, cx, cy, baseAng, Math.PI * 1.38, 28, 18 * sc, 40 * sc, 1.7, c * 61 + 7, 46, 84, 38, 0.96);
    // Fresh sunlit outer pine tip highlights
    drawNeedleTuft(pnfCtx, cx, cy - 2, baseAng, Math.PI * 0.95, 10, 16 * sc, 34 * sc, 1.25, c * 89 + 19, 68, 112, 48, 1.04);
    // Warm pine candle shoot bud at rosette hub
    pnfCtx.fillStyle = '#523926';
    pnfCtx.beginPath();
    pnfCtx.arc(cx, cy, 3.2 * sc, 0, Math.PI * 2);
    pnfCtx.fill();
  }
  pnfCtx.restore();
  const pineNeedleFanMap = reg(
    configureTexture(new THREE.CanvasTexture(pnfC), aniso, true, 1, 1, THREE.ClampToEdgeWrapping),
  );

  // 13h. Lush Serrated Pinnate Forest Fern Frond
  const [fnC, fnCtx] = makeCanvas(256, 256);
  fnCtx.clearRect(0, 0, 256, 256);
  fnCtx.lineCap = 'round';
  fnCtx.strokeStyle = '#2d4418';
  fnCtx.lineWidth = 4.6;
  fnCtx.beginPath();
  fnCtx.moveTo(128, 252);
  fnCtx.quadraticCurveTo(123, 132, 128, 10);
  fnCtx.stroke();
  for (let i = 0; i < 22; i++) {
    const t = i / 21;
    const py = 238 - t * 218;
    const reach = Math.sin(Math.pow(t, 0.68) * Math.PI) * 98 + 8;
    for (const side of [-1, 1]) {
      const shade = 0.56 + t * 0.44 + (hash2D(i, side + 3) - 0.5) * 0.14;
      const wid = 5.4 * (1 - t * 0.42);
      fnCtx.save();
      fnCtx.translate(128, py);
      fnCtx.rotate(side * (-0.28 + t * 0.14));
      fnCtx.fillStyle = `rgb(${Math.round(54 * shade)},${Math.round(102 * shade)},${Math.round(32 * shade)})`;
      fnCtx.beginPath();
      fnCtx.moveTo(0, 0);
      fnCtx.quadraticCurveTo(side * reach * 0.35, -wid * 1.15, side * reach, 0);
      fnCtx.quadraticCurveTo(side * reach * 0.35, wid * 1.15, 0, 0);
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

  // 17. Rain Streak Sprite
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
    asphaltNormal,
    curbMap,
    gantryBanner,
    signCurveChevron,
    signSpeed60,
    signRouteBadge,
    rockMap,
    rockNormal,
    rockRoughness,
    groundDetailMap,
    groundDetailNormal,
    groundDetailRoughness,
    soilMap,
    soilNormal,
    barkMap,
    barkNormal,
    barkRoughness,
    pineBarkMap,
    pineBarkNormal,
    pineBarkRoughness,
    broadleafBarkMap,
    broadleafBarkNormal,
    broadleafBarkRoughness,
    oakBarkMap,
    oakBarkNormal,
    oakBarkRoughness,
    cherryBarkMap,
    cherryBarkNormal,
    cherryBarkRoughness,
    cedarBoughMap,
    pineNeedleFanMap,
    deciduousLeafMap,
    bushFoliageMap,
    sakuraBlossomMap,
    grassTuftMap,
    fernFrondMap,
    waterRippleMap,
    smokeSprite,
    sakuraPetal,
    sparkSprite,
    rainStreak,
    disposeAll: () => {
      for (const t of all) t.dispose();
    },
  };
}
