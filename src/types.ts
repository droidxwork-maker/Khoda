export type QualityPreset = 'low' | 'medium' | 'high' | 'ultra';

export type GamePhase = 'loading' | 'ready' | 'playing' | 'paused' | 'error';

export type LoadingStageId =
  | 'forest'
  | 'trex'
  | 'inspect'
  | 'world'
  | 'materials'
  | 'shaders';

export interface LoadingStageInfo {
  id: LoadingStageId;
  label: string;
  status: 'pending' | 'active' | 'done';
}

export interface LoadingProgress {
  percent: number;
  stageLabel: string;
  detailText: string;
  stages: LoadingStageInfo[];
}

export interface AssetInspection {
  forestMeshes: number;
  forestTriangles: number;
  forestConifers: number;
  forestSize: [number, number, number];
  trexTriangles: number;
  trexBones: number;
  trexClips: string[];
  trexSize: [number, number, number];
  expandedTrees: number;
  expandedProps: number;
}

export interface QualitySpec {
  id: QualityPreset;
  label: string;
  maxPixelRatio: number;
  shadowMapSize: number;
  shadowsEnabled: boolean;
  anisotropy: number;
  instancedTreeDensity: number;
  instancedGrassDensity: number;
  godRays: boolean;
  particleCount: number;
  windEnabled: boolean;
  fogDensity: number;
  viewDistance: number;
  waterDetail: number;
}

export interface GameSettings {
  quality: QualityPreset;
  adaptiveResolution: boolean;
  shadows: boolean;
  cameraDistance: number;
  soundEnabled: boolean;
  invertY: boolean;
}

export interface CircleCollider {
  x: number;
  z: number;
  radius: number;
  kind: 'tree' | 'rock' | 'log';
}

export interface LandmarkZone {
  id: string;
  name: string;
  x: number;
  z: number;
  radius: number;
}

export interface HudSnapshot {
  zoneName: string;
  headingDeg: number;
  stamina: number;
  speedKmh: number;
  stateLabel: 'IDLE' | 'WALK' | 'RUN' | 'ROAR';
  distanceKm: number;
  zonesFound: number;
  totalZones: number;
  fps: number;
  isRunning: boolean;
  attackCooldownPct: number;
  nearWater: boolean;
}

export interface InputState {
  moveX: number; // -1 left .. +1 right
  moveY: number; // -1 back .. +1 forward
  lookDeltaX: number;
  lookDeltaY: number;
  zoomDelta: number;
  sprintHeld: boolean;
  sprintToggled: boolean;
  attackQueued: boolean;
}
