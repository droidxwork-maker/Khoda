import * as THREE from 'three';
import { GLTFLoader, type GLTF } from 'three/addons/loaders/GLTFLoader.js';
import { ASSET_URLS } from '../constants';
import type { LoadingProgress, LoadingStageId, LoadingStageInfo } from '../types';

export interface LoadedGameAssets {
  forestGltf: GLTF;
  trexGltf: GLTF;
  forestBytes: number;
  trexBytes: number;
}

const INITIAL_STAGES: { id: LoadingStageId; label: string }[] = [
  { id: 'forest', label: 'Forest Clearing GLB' },
  { id: 'trex', label: 'Animated T-Rex GLB' },
  { id: 'inspect', label: 'Inspect Geometry & Clips' },
  { id: 'world', label: 'Expand Wilderness World' },
  { id: 'materials', label: 'Enhance PBR Materials' },
  { id: 'shaders', label: 'Pre-warm GPU Shaders' },
];

export function createInitialStages(): LoadingStageInfo[] {
  return INITIAL_STAGES.map((s) => ({ ...s, status: 'pending' }));
}

function formatMB(bytes: number): string {
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

async function fetchArrayBufferWithProgress(
  url: string,
  onBytes: (loaded: number, total: number) => void,
  signal?: AbortSignal
): Promise<{ buffer: ArrayBuffer; bytes: number }> {
  const response = await fetch(url, { signal, cache: 'force-cache' });
  if (!response.ok) {
    throw new Error(`Failed to download ${url} (HTTP ${response.status})`);
  }

  const contentLengthHeader = response.headers.get('content-length');
  const total = contentLengthHeader ? parseInt(contentLengthHeader, 10) : 0;

  if (!response.body) {
    const buffer = await response.arrayBuffer();
    onBytes(buffer.byteLength, buffer.byteLength);
    return { buffer, bytes: buffer.byteLength };
  }

  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let loaded = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      loaded += value.byteLength;
      onBytes(loaded, total);
    }
  }

  const merged = new Uint8Array(loaded);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return { buffer: merged.buffer, bytes: loaded };
}

function parseGlb(loader: GLTFLoader, buffer: ArrayBuffer, label: string): Promise<GLTF> {
  return new Promise((resolve, reject) => {
    loader.parse(
      buffer,
      '',
      (gltf) => resolve(gltf),
      (err) => {
        const message = err instanceof Error ? err.message : String(err);
        reject(new Error(`Failed to parse ${label}: ${message}`));
      }
    );
  });
}

export class GameAssetLoader {
  private loader = new GLTFLoader();
  private stages: LoadingStageInfo[] = createInitialStages();
  private abortController: AbortController | null = null;

  constructor(private readonly onProgress: (p: LoadingProgress) => void) {}

  private setStage(id: LoadingStageId, status: 'pending' | 'active' | 'done') {
    for (const st of this.stages) {
      if (st.id === id) st.status = status;
    }
  }

  private emit(percent: number, stageLabel: string, detailText: string) {
    this.onProgress({
      percent: Math.max(0, Math.min(100, percent)),
      stageLabel,
      detailText,
      stages: this.stages.map((s) => ({ ...s })),
    });
  }

  markStage(id: LoadingStageId, status: 'active' | 'done', percent: number, stageLabel: string, detailText: string) {
    this.setStage(id, status);
    this.emit(percent, stageLabel, detailText);
  }

  abort() {
    this.abortController?.abort();
    this.abortController = null;
  }

  async downloadAndParse(): Promise<LoadedGameAssets> {
    this.abort();
    this.abortController = new AbortController();
    const signal = this.abortController.signal;
    this.stages = createInitialStages();

    THREE.Cache.enabled = true;

    let forestLoaded = 0;
    let forestTotal = 6.7 * 1024 * 1024;
    let trexLoaded = 0;
    let trexTotal = 32.9 * 1024 * 1024;

    const reportDownload = (activeLabel: string) => {
      const totalAll = Math.max(1, forestTotal + trexTotal);
      const frac = Math.min(1, (forestLoaded + trexLoaded) / totalAll);
      const pct = frac * 62; // Downloads account for 0 -> 62% real progress
      this.emit(
        pct,
        activeLabel,
        `${formatMB(forestLoaded + trexLoaded)} / ${formatMB(totalAll)}`
      );
    };

    this.setStage('forest', 'active');
    this.setStage('trex', 'active');
    reportDownload('Downloading 3D Wilderness Assets');

    const [forestRes, trexRes] = await Promise.all([
      fetchArrayBufferWithProgress(
        ASSET_URLS.forest,
        (l, t) => {
          forestLoaded = l;
          if (t > 0) forestTotal = t;
          reportDownload('Downloading 3D Wilderness Assets');
        },
        signal
      ).then((r) => {
        this.setStage('forest', 'done');
        reportDownload('Forest downloaded · Finishing T-Rex');
        return r;
      }),
      fetchArrayBufferWithProgress(
        ASSET_URLS.trex,
        (l, t) => {
          trexLoaded = l;
          if (t > 0) trexTotal = t;
          reportDownload('Downloading 3D Wilderness Assets');
        },
        signal
      ).then((r) => {
        this.setStage('trex', 'done');
        reportDownload('T-Rex downloaded · Finishing Forest');
        return r;
      }),
    ]);

    this.setStage('inspect', 'active');
    this.emit(66, 'Parsing Forest GLB Geometry', 'Decoding meshes & embedded PBR maps');
    const forestGltf = await parseGlb(this.loader, forestRes.buffer, 'pine-forest-clearing.glb');

    this.emit(74, 'Parsing Animated T-Rex GLB', 'Decoding skeleton & animation clips');
    const trexGltf = await parseGlb(this.loader, trexRes.buffer, 'tyrannosaurus_rex__animated.glb');

    // Verify mandatory clips and hierarchy exist
    if (trexGltf.animations.length === 0) {
      throw new Error('Animated T-Rex GLB loaded without any animation clips.');
    }

    this.setStage('inspect', 'done');
    this.emit(
      79,
      'Assets Verified',
      `${trexGltf.animations.length} animation clips · ${formatMB(forestRes.bytes + trexRes.bytes)}`
    );

    return {
      forestGltf,
      trexGltf,
      forestBytes: forestRes.bytes,
      trexBytes: trexRes.bytes,
    };
  }
}
