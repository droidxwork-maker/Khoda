import * as THREE from 'three';

export interface ProceduralTexturePack {
  terrainAlbedo: THREE.CanvasTexture;
  terrainNormal: THREE.CanvasTexture;
  terrainRoughness: THREE.CanvasTexture;
  waterNormal: THREE.CanvasTexture;
  contactShadow: THREE.CanvasTexture;
  dustSprite: THREE.CanvasTexture;
  pollenSprite: THREE.CanvasTexture;
  godRayTexture: THREE.CanvasTexture;
  dispose: () => void;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function tileableNoiseGrid(size: number, freq: number, seed: number): Float32Array {
  const rng = mulberry32(seed);
  const grid = new Float32Array(freq * freq);
  for (let i = 0; i < grid.length; i++) grid[i] = rng();

  const out = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    const gy = (y / size) * freq;
    const y0 = Math.floor(gy) % freq;
    const y1 = (y0 + 1) % freq;
    const fy = gy - Math.floor(gy);
    const sy = fy * fy * (3 - 2 * fy);
    for (let x = 0; x < size; x++) {
      const gx = (x / size) * freq;
      const x0 = Math.floor(gx) % freq;
      const x1 = (x0 + 1) % freq;
      const fx = gx - Math.floor(gx);
      const sx = fx * fx * (3 - 2 * fx);
      const n00 = grid[y0 * freq + x0];
      const n10 = grid[y0 * freq + x1];
      const n01 = grid[y1 * freq + x0];
      const n11 = grid[y1 * freq + x1];
      const nx0 = n00 + (n10 - n00) * sx;
      const nx1 = n01 + (n11 - n01) * sx;
      out[y * size + x] = nx0 + (nx1 - nx0) * sy;
    }
  }
  return out;
}

function fbmTileable(size: number, baseSeed: number): Float32Array {
  const n1 = tileableNoiseGrid(size, 6, baseSeed);
  const n2 = tileableNoiseGrid(size, 12, baseSeed + 17);
  const n3 = tileableNoiseGrid(size, 24, baseSeed + 41);
  const n4 = tileableNoiseGrid(size, 48, baseSeed + 89);
  const out = new Float32Array(size * size);
  for (let i = 0; i < out.length; i++) {
    out[i] = n1[i] * 0.5 + n2[i] * 0.27 + n3[i] * 0.15 + n4[i] * 0.08;
  }
  return out;
}

function buildNormalFromHeight(
  height: Float32Array,
  size: number,
  strength: number
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const img = ctx.createImageData(size, size);
  const data = img.data;

  for (let y = 0; y < size; y++) {
    const ym = (y - 1 + size) % size;
    const yp = (y + 1) % size;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1 + size) % size;
      const xp = (x + 1) % size;
      const hL = height[y * size + xm];
      const hR = height[y * size + xp];
      const hD = height[ym * size + x];
      const hU = height[yp * size + x];
      let dx = (hL - hR) * strength;
      let dy = (hD - hU) * strength;
      let dz = 1.0;
      const len = Math.hypot(dx, dy, dz) || 1;
      dx /= len;
      dy /= len;
      dz /= len;
      const idx = (y * size + x) * 4;
      data[idx] = Math.round((dx * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.round((dy * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.round((dz * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

export function createProceduralTextures(maxAnisotropy: number): ProceduralTexturePack {
  const tSize = 256;
  const heightA = fbmTileable(tSize, 1337);
  const heightB = fbmTileable(tSize, 7331);
  const rng = mulberry32(4242);

  // Terrain Albedo (rich pine needle loam + subtle moss + warm dirt variation)
  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = tSize;
  albedoCanvas.height = tSize;
  const aCtx = albedoCanvas.getContext('2d')!;
  const aImg = aCtx.createImageData(tSize, tSize);

  const roughCanvas = document.createElement('canvas');
  roughCanvas.width = tSize;
  roughCanvas.height = tSize;
  const rCtx = roughCanvas.getContext('2d')!;
  const rImg = rCtx.createImageData(tSize, tSize);

  for (let i = 0; i < tSize * tSize; i++) {
    const h = heightA[i];
    const m = heightB[i];
    const speckle = (rng() - 0.5) * 18;
    // Blend dark forest soil, golden pine needle litter, and mossy olive
    const mossMix = Math.max(0, Math.min(1, (m - 0.42) * 2.6));
    const dirtR = 78 + h * 46;
    const dirtG = 66 + h * 36;
    const dirtB = 42 + h * 22;

    const mossR = 64 + h * 42;
    const mossG = 86 + h * 44;
    const mossB = 41 + h * 20;

    const p = i * 4;
    aImg.data[p] = Math.max(0, Math.min(255, dirtR + (mossR - dirtR) * mossMix + speckle));
    aImg.data[p + 1] = Math.max(0, Math.min(255, dirtG + (mossG - dirtG) * mossMix + speckle));
    aImg.data[p + 2] = Math.max(0, Math.min(255, dirtB + (mossB - dirtB) * mossMix + speckle * 0.7));
    aImg.data[p + 3] = 255;

    // Roughness: damp mossy hollows slightly smoother (0.72), dry pine needles rougher (0.94)
    const roughVal = Math.round(Math.max(150, Math.min(248, 228 - mossMix * 42 + (0.5 - h) * 34)));
    rImg.data[p] = roughVal;
    rImg.data[p + 1] = roughVal;
    rImg.data[p + 2] = roughVal;
    rImg.data[p + 3] = 255;
  }
  aCtx.putImageData(aImg, 0, 0);
  rCtx.putImageData(rImg, 0, 0);

  const terrainAlbedo = new THREE.CanvasTexture(albedoCanvas);
  terrainAlbedo.wrapS = THREE.RepeatWrapping;
  terrainAlbedo.wrapT = THREE.RepeatWrapping;
  terrainAlbedo.repeat.set(34, 34);
  terrainAlbedo.colorSpace = THREE.SRGBColorSpace;
  terrainAlbedo.anisotropy = maxAnisotropy;

  const terrainNormal = buildNormalFromHeight(heightA, tSize, 6.5);
  terrainNormal.repeat.set(34, 34);
  terrainNormal.anisotropy = maxAnisotropy;

  const terrainRoughness = new THREE.CanvasTexture(roughCanvas);
  terrainRoughness.wrapS = THREE.RepeatWrapping;
  terrainRoughness.wrapT = THREE.RepeatWrapping;
  terrainRoughness.repeat.set(34, 34);
  terrainRoughness.colorSpace = THREE.NoColorSpace;
  terrainRoughness.anisotropy = maxAnisotropy;

  // Water ripple normal map
  const wSize = 256;
  const waterH = new Float32Array(wSize * wSize);
  for (let y = 0; y < wSize; y++) {
    const v = (y / wSize) * Math.PI * 2;
    for (let x = 0; x < wSize; x++) {
      const u = (x / wSize) * Math.PI * 2;
      waterH[y * wSize + x] =
        0.35 * Math.sin(u * 3 + Math.cos(v * 2) * 1.4) +
        0.25 * Math.cos(v * 5 - u * 2) +
        0.2 * Math.sin(u * 7 + v * 6) +
        0.12 * Math.cos(u * 11 - v * 9) +
        0.08 * Math.sin(u * 17 + v * 13);
    }
  }
  const waterNormal = buildNormalFromHeight(waterH, wSize, 2.8);
  waterNormal.repeat.set(6, 6);
  waterNormal.anisotropy = Math.min(8, maxAnisotropy);

  // Soft radial contact shadow decal
  const csCanvas = document.createElement('canvas');
  csCanvas.width = 128;
  csCanvas.height = 128;
  const csCtx = csCanvas.getContext('2d')!;
  const csGrad = csCtx.createRadialGradient(64, 64, 8, 64, 64, 62);
  csGrad.addColorStop(0, 'rgba(8, 10, 6, 0.72)');
  csGrad.addColorStop(0.55, 'rgba(10, 12, 8, 0.34)');
  csGrad.addColorStop(1, 'rgba(10, 12, 8, 0)');
  csCtx.fillStyle = csGrad;
  csCtx.fillRect(0, 0, 128, 128);
  const contactShadow = new THREE.CanvasTexture(csCanvas);
  contactShadow.colorSpace = THREE.SRGBColorSpace;

  // Dust impact puff sprite
  const dCanvas = document.createElement('canvas');
  dCanvas.width = 128;
  dCanvas.height = 128;
  const dCtx = dCanvas.getContext('2d')!;
  const dGrad = dCtx.createRadialGradient(64, 64, 4, 64, 64, 60);
  dGrad.addColorStop(0, 'rgba(218, 198, 162, 0.65)');
  dGrad.addColorStop(0.45, 'rgba(182, 160, 122, 0.32)');
  dGrad.addColorStop(1, 'rgba(160, 140, 104, 0)');
  dCtx.fillStyle = dGrad;
  dCtx.fillRect(0, 0, 128, 128);
  const dustSprite = new THREE.CanvasTexture(dCanvas);
  dustSprite.colorSpace = THREE.SRGBColorSpace;

  // Golden pollen mote sprite
  const pCanvas = document.createElement('canvas');
  pCanvas.width = 64;
  pCanvas.height = 64;
  const pCtx = pCanvas.getContext('2d')!;
  const pGrad = pCtx.createRadialGradient(32, 32, 1, 32, 32, 30);
  pGrad.addColorStop(0, 'rgba(255, 240, 190, 1)');
  pGrad.addColorStop(0.35, 'rgba(246, 206, 128, 0.55)');
  pGrad.addColorStop(1, 'rgba(246, 206, 128, 0)');
  pCtx.fillStyle = pGrad;
  pCtx.fillRect(0, 0, 64, 64);
  const pollenSprite = new THREE.CanvasTexture(pCanvas);
  pollenSprite.colorSpace = THREE.SRGBColorSpace;

  // Volumetric sunbeam / god-ray shaft texture
  const gCanvas = document.createElement('canvas');
  gCanvas.width = 128;
  gCanvas.height = 256;
  const gCtx = gCanvas.getContext('2d')!;
  const gHoriz = gCtx.createLinearGradient(0, 0, 128, 0);
  gHoriz.addColorStop(0, 'rgba(255, 224, 152, 0)');
  gHoriz.addColorStop(0.35, 'rgba(255, 224, 152, 0.38)');
  gHoriz.addColorStop(0.5, 'rgba(255, 236, 185, 0.62)');
  gHoriz.addColorStop(0.65, 'rgba(255, 224, 152, 0.38)');
  gHoriz.addColorStop(1, 'rgba(255, 224, 152, 0)');
  gCtx.fillStyle = gHoriz;
  gCtx.fillRect(0, 0, 128, 256);

  // Soft vertical fade-out top and bottom
  gCtx.globalCompositeOperation = 'destination-in';
  const gVert = gCtx.createLinearGradient(0, 0, 0, 256);
  gVert.addColorStop(0, 'rgba(255,255,255,0)');
  gVert.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  gVert.addColorStop(0.65, 'rgba(255,255,255,0.45)');
  gVert.addColorStop(1, 'rgba(255,255,255,0)');
  gCtx.fillStyle = gVert;
  gCtx.fillRect(0, 0, 128, 256);

  const godRayTexture = new THREE.CanvasTexture(gCanvas);
  godRayTexture.colorSpace = THREE.SRGBColorSpace;

  return {
    terrainAlbedo,
    terrainNormal,
    terrainRoughness,
    waterNormal,
    contactShadow,
    dustSprite,
    pollenSprite,
    godRayTexture,
    dispose: () => {
      terrainAlbedo.dispose();
      terrainNormal.dispose();
      terrainRoughness.dispose();
      waterNormal.dispose();
      contactShadow.dispose();
      dustSprite.dispose();
      pollenSprite.dispose();
      godRayTexture.dispose();
    },
  };
}
