import type { LandmarkZone, QualityPreset, QualitySpec } from './types';

const BASE_URL = import.meta.env.BASE_URL;

export const ASSET_URLS = {
  forest: `${BASE_URL}models/pine-forest-clearing.glb`,
  trex: `${BASE_URL}models/tyrannosaurus_rex__animated.glb`,
} as const;

/** Real-world world dimensions (meters) */
export const CLEARING_HALF = 100;
export const WORLD_HALF = 290;
export const PLAYABLE_RADIUS = 232;
export const TERRAIN_SIZE = 660;
export const TERRAIN_SEGMENTS = 148;

/** T-Rex scaling: local normalized Z length is ~1.0, so 12.0 = authentic 12m adult T-Rex */
export const TREX_TARGET_LENGTH = 12.0;
export const TREX_START_X = 6;
export const TREX_START_Z = 18;
export const TREX_START_YAW = Math.PI * 0.88; // Facing northwest across clearing toward sunlit trees

/** T-Rex kinematics (m/s, rad/s) */
export const TREX_PHYSICS = {
  walkSpeed: 5.4,
  runSpeed: 13.8,
  accel: 12.0,
  decel: 9.5,
  turnSpeedWalk: 2.35,
  turnSpeedRun: 1.55,
  bodyRadius: 2.15,
  staminaDrainPerSec: 17,
  staminaRegenPerSec: 21,
  attackCooldown: 4.1,
  attackLockDuration: 2.4,
} as const;

/** Camera defaults */
export const CAMERA_CFG = {
  minDistance: 9.5,
  maxDistance: 27,
  defaultDistance: 15.5,
  baseFov: 56,
  sprintFov: 64,
  roarFovBoost: 4.5,
  minPitch: 0.08,
  maxPitch: 0.72,
  defaultPitch: 0.24,
  heightOffset: 4.6,
  forwardLead: 1.5,
} as const;

/** Sun direction (warm golden-hour late afternoon) */
export const SUN_DIRECTION = {
  x: -0.62,
  y: 0.34,
  z: -0.71,
} as const;

export const QUALITY_PRESETS: Record<QualityPreset, QualitySpec> = {
  low: {
    id: 'low',
    label: 'Low',
    maxPixelRatio: 1.0,
    shadowMapSize: 512,
    shadowsEnabled: false,
    anisotropy: 2,
    instancedTreeDensity: 0.42,
    instancedGrassDensity: 0.35,
    godRays: false,
    particleCount: 90,
    windEnabled: false,
    fogDensity: 0.0046,
    viewDistance: 360,
    waterDetail: 0.6,
  },
  medium: {
    id: 'medium',
    label: 'Medium',
    maxPixelRatio: 1.35,
    shadowMapSize: 1024,
    shadowsEnabled: true,
    anisotropy: 4,
    instancedTreeDensity: 0.68,
    instancedGrassDensity: 0.65,
    godRays: true,
    particleCount: 160,
    windEnabled: true,
    fogDensity: 0.0042,
    viewDistance: 430,
    waterDetail: 0.85,
  },
  high: {
    id: 'high',
    label: 'High',
    maxPixelRatio: 1.75,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    anisotropy: 8,
    instancedTreeDensity: 0.88,
    instancedGrassDensity: 0.88,
    godRays: true,
    particleCount: 240,
    windEnabled: true,
    fogDensity: 0.0038,
    viewDistance: 520,
    waterDetail: 1.0,
  },
  ultra: {
    id: 'ultra',
    label: 'Ultra',
    maxPixelRatio: 2.0,
    shadowMapSize: 2048,
    shadowsEnabled: true,
    anisotropy: 16,
    instancedTreeDensity: 1.0,
    instancedGrassDensity: 1.0,
    godRays: true,
    particleCount: 340,
    windEnabled: true,
    fogDensity: 0.0034,
    viewDistance: 620,
    waterDetail: 1.0,
  },
};

export const LANDMARK_ZONES: LandmarkZone[] = [
  { id: 'clearing', name: 'Pine Clearing', x: 0, z: 10, radius: 34 },
  { id: 'river', name: 'Sunlit Riverbend', x: 32, z: -22, radius: 38 },
  { id: 'birch', name: 'Whispering Birch Grove', x: -46, z: -12, radius: 36 },
  { id: 'north-ridge', name: 'North Timber Ridge', x: 0, z: -145, radius: 46 },
  { id: 'east-basin', name: 'Mossy Boulder Basin', x: 148, z: 42, radius: 46 },
  { id: 'west-wilds', name: 'Ancient Fern Valley', x: -145, z: 68, radius: 46 },
  { id: 'south-overlook', name: 'Golden Hour Overlook', x: 18, z: 155, radius: 48 },
];

export const COLORS = {
  skyZenith: 0x3b6594,
  skyMid: 0x7ea3c4,
  skyHorizon: 0xd9be98,
  sunGlow: 0xffe2a8,
  fogGolden: 0xcab999,
  hemiSky: 0x9abbe0,
  hemiGround: 0x4b422e,
  sunKey: 0xffd291,
  rimLight: 0x8fb6db,
} as const;
