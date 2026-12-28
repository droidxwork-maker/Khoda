import * as THREE from 'three';
import {
  CLEARING_HALF,
  PLAYABLE_RADIUS,
  TERRAIN_SEGMENTS,
  TERRAIN_SIZE,
} from '../constants';
import type { CircleCollider, QualitySpec } from '../types';
import type { ProceduralTexturePack } from './textures';

interface WildlifeActor {
  obj: THREE.Object3D;
  homeX: number;
  homeZ: number;
  x: number;
  z: number;
  yaw: number;
  targetYaw: number;
  fleeTimer: number;
  bobPhase: number;
}

interface InstancedLayer {
  mesh: THREE.InstancedMesh;
  maxCount: number;
  category: 'tree' | 'grass' | 'prop';
}

interface PrototypePart {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

export interface WorldBuildStats {
  forestMeshes: number;
  forestTriangles: number;
  forestConifers: number;
  forestSize: [number, number, number];
  expandedTrees: number;
  expandedProps: number;
}

const GRID_RES = 161; // 1.25m resolution across 200m x 200m hero clearing
const CELL_SIZE = 14; // Spatial hash cell size (meters)

function hash2(x: number, z: number): number {
  const s = Math.sin(x * 127.1 + z * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function vnoise(x: number, z: number): number {
  const ix = Math.floor(x);
  const iz = Math.floor(z);
  const fx = x - ix;
  const fz = z - iz;
  const ux = fx * fx * (3 - 2 * fx);
  const uz = fz * fz * (3 - 2 * fz);
  const a = hash2(ix, iz);
  const b = hash2(ix + 1, iz);
  const c = hash2(ix, iz + 1);
  const d = hash2(ix + 1, iz + 1);
  return a + (b - a) * ux + (c - a) * uz + (a - b - c + d) * ux * uz;
}

function fbm2(x: number, z: number, octaves = 4): number {
  let value = 0;
  let amp = 0.5;
  let freq = 1;
  for (let i = 0; i < octaves; i++) {
    value += amp * vnoise(x * freq, z * freq);
    freq *= 2.04;
    amp *= 0.48;
  }
  return value;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.max(0, Math.min(1, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function seededRng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export class WildernessWorld {
  public readonly group = new THREE.Group();
  public readonly stats: WorldBuildStats;

  private clearingHeight = new Float32Array(GRID_RES * GRID_RES);
  private waterHeight = new Float32Array(GRID_RES * GRID_RES);
  private waterHas = new Uint8Array(GRID_RES * GRID_RES);
  private colliderGrid = new Map<number, CircleCollider[]>();
  private instancedLayers: InstancedLayer[] = [];
  private windUniforms: { value: number }[] = [];
  private waterMaterials: THREE.MeshStandardMaterial[] = [];
  private wildlife: WildlifeActor[] = [];
  private windEnabled = true;
  private elapsed = 0;
  private borderAvgY = 6.0;
  private outerTerrainMesh: THREE.Mesh;

  private ownedGeometries: THREE.BufferGeometry[] = [];
  private ownedMaterials: THREE.Material[] = [];

  constructor(
    scene: THREE.Scene,
    forestRoot: THREE.Object3D,
    textures: ProceduralTexturePack,
    maxAnisotropy: number,
    isSoftwareGl: boolean
  ) {
    this.group.name = 'WildernessWorld';

    // Update matrices so world-space bounding boxes and raycasts are exact
    forestRoot.updateMatrixWorld(true);
    const forestBox = new THREE.Box3().setFromObject(forestRoot);
    const forestSizeVec = new THREE.Vector3();
    forestBox.getSize(forestSizeVec);

    // Inspect forest meshes, collect ground meshes vs water meshes vs prop prototypes
    const groundMeshes: THREE.Mesh[] = [];
    const waterMeshes: THREE.Mesh[] = [];
    const coniferPrototypes = new Map<string, PrototypePart[]>();
    const birchPrototypes = new Map<string, PrototypePart[]>();
    const rockPrototypes: PrototypePart[][] = [];
    const fernPrototypes: PrototypePart[][] = [];
    const grassPrototypes: PrototypePart[][] = [];
    const bushPrototypes: PrototypePart[][] = [];
    const logPrototypes: PrototypePart[][] = [];

    let forestMeshes = 0;
    let forestTriangles = 0;
    let forestConifers = 0;
    const processedMats = new Set<THREE.Material>();

    forestRoot.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh)) return;
      forestMeshes++;
      const geo = obj.geometry;
      if (geo.index) forestTriangles += geo.index.count / 3;
      else if (geo.attributes.position) forestTriangles += geo.attributes.position.count / 3;

      const matArr = Array.isArray(obj.material) ? obj.material : [obj.material];
      const name = obj.name || '';
      const parentName = obj.parent?.name || '';
      const fullName = `${parentName} ${name}`;

      const isGround = /Ground/i.test(fullName);
      const isWater = matArr.some((m) => /Clear_Water/i.test(m?.name || ''));

      if (isWater) {
        waterMeshes.push(obj);
      } else if (isGround) {
        groundMeshes.push(obj);
      }

      // Enhance materials preserving original GLB maps
      for (const m of matArr) {
        if (!m || processedMats.has(m)) continue;
        processedMats.add(m);
        if (m instanceof THREE.MeshStandardMaterial) {
          this.enhanceForestMaterial(m, textures, maxAnisotropy, isWater);
        }
      }

      // Shadow setup on hero clearing
      if (isGround || isWater) {
        obj.receiveShadow = true;
        obj.castShadow = false;
      } else if (/Grass|Flower|Reed|Fern/i.test(fullName)) {
        obj.castShadow = false;
        obj.receiveShadow = true;
      } else {
        obj.castShadow = !isSoftwareGl;
        obj.receiveShadow = true;
      }
    });

    // Collect top-level clearing children for colliders, wildlife, and instancing prototypes
    const directChildren = forestRoot.children.length === 1 && forestRoot.children[0].children.length > 100
      ? forestRoot.children[0].children
      : forestRoot.children;

    for (const child of directChildren) {
      const n = child.name;
      const wp = new THREE.Vector3();
      child.getWorldPosition(wp);

      if (/^Conifer_/i.test(n)) {
        forestConifers++;
        const scaleApprox = child.scale.x || 1;
        this.registerCollider({ x: wp.x, z: wp.z, radius: 0.72 * scaleApprox, kind: 'tree' });
        if (coniferPrototypes.size < 5) {
          const parts = this.extractParts(child);
          if (parts.length > 0) coniferPrototypes.set(n, parts);
        }
      } else if (/^Birch_/i.test(n)) {
        this.registerCollider({ x: wp.x, z: wp.z, radius: 0.52, kind: 'tree' });
        if (birchPrototypes.size < 3) {
          const parts = this.extractParts(child);
          if (parts.length > 0) birchPrototypes.set(n, parts);
        }
      } else if (/^Boulder_/i.test(n)) {
        const b = new THREE.Box3().setFromObject(child);
        const s = new THREE.Vector3();
        b.getSize(s);
        this.registerCollider({ x: wp.x, z: wp.z, radius: Math.max(s.x, s.z) * 0.44, kind: 'rock' });
        if (rockPrototypes.length < 4) {
          const parts = this.extractParts(child);
          if (parts.length > 0) rockPrototypes.push(parts);
        }
      } else if (/^Mossy_Rock_/i.test(n)) {
        const b = new THREE.Box3().setFromObject(child);
        const s = new THREE.Vector3();
        b.getSize(s);
        if (Math.max(s.x, s.z) > 1.8) {
          this.registerCollider({ x: wp.x, z: wp.z, radius: Math.max(s.x, s.z) * 0.4, kind: 'rock' });
        }
        if (rockPrototypes.length < 6) {
          const parts = this.extractParts(child);
          if (parts.length > 0) rockPrototypes.push(parts);
        }
      } else if (/^Fallen_Log_/i.test(n) || /^Fallen_Trunk_/i.test(n)) {
        const b = new THREE.Box3().setFromObject(child);
        const s = new THREE.Vector3();
        b.getSize(s);
        this.registerCollider({ x: wp.x, z: wp.z, radius: Math.min(s.x, s.z) * 0.8 + 0.55, kind: 'log' });
        if (logPrototypes.length < 2) {
          const parts = this.extractParts(child);
          if (parts.length > 0) logPrototypes.push(parts);
        }
      } else if (/^Fern_/i.test(n) && fernPrototypes.length < 3) {
        const parts = this.extractParts(child);
        if (parts.length > 0) fernPrototypes.push(parts);
      } else if (/^Grass_/i.test(n) && grassPrototypes.length < 3) {
        const parts = this.extractParts(child);
        if (parts.length > 0) grassPrototypes.push(parts);
      } else if (/^Bush_/i.test(n) && bushPrototypes.length < 2) {
        const parts = this.extractParts(child);
        if (parts.length > 0) bushPrototypes.push(parts);
      } else if (/^(Red_Deer_Stag|Doe)_/i.test(n)) {
        this.wildlife.push({
          obj: child,
          homeX: wp.x,
          homeZ: wp.z,
          x: wp.x,
          z: wp.z,
          yaw: child.rotation.y,
          targetYaw: child.rotation.y,
          fleeTimer: 0,
          bobPhase: Math.random() * Math.PI * 2,
        });
      }
    }

    // Mount the original GLB hero forest clearing
    this.group.add(forestRoot);

    // Bake O(1) ground & water heightfields from actual GLB triangles
    this.bakeHeightfields(groundMeshes, waterMeshes);

    // Build seamless massive surrounding terrain with hills, cliffs, & mountain ring
    this.outerTerrainMesh = this.buildExpandedTerrain(textures, isSoftwareGl);
    this.group.add(this.outerTerrainMesh);

    // Populate massive expanded wilderness using GPU InstancedMesh from extracted GLB assets!
    const expandedCounts = this.scatterExpandedWilderness(
      Array.from(coniferPrototypes.values()),
      Array.from(birchPrototypes.values()),
      rockPrototypes,
      fernPrototypes,
      grassPrototypes,
      bushPrototypes,
      logPrototypes,
      isSoftwareGl
    );

    scene.add(this.group);

    this.stats = {
      forestMeshes,
      forestTriangles: Math.round(forestTriangles),
      forestConifers,
      forestSize: [
        +forestSizeVec.x.toFixed(1),
        +forestSizeVec.y.toFixed(1),
        +forestSizeVec.z.toFixed(1),
      ],
      expandedTrees: expandedCounts.trees,
      expandedProps: expandedCounts.props,
    };
  }

  private enhanceForestMaterial(
    mat: THREE.MeshStandardMaterial,
    textures: ProceduralTexturePack,
    maxAnisotropy: number,
    isWater: boolean
  ) {
    const name = mat.name || '';
    const applyAniso = (tex: THREE.Texture | null) => {
      if (!tex) return;
      tex.anisotropy = Math.min(maxAnisotropy, 16);
      tex.needsUpdate = true;
    };
    applyAniso(mat.map);
    applyAniso(mat.normalMap);
    applyAniso(mat.roughnessMap);

    if (isWater || /Clear_Water/i.test(name)) {
      mat.color.setHex(0x4b7b7d);
      mat.roughness = 0.08;
      mat.metalness = 0.14;
      mat.transparent = true;
      mat.opacity = 0.78;
      mat.envMapIntensity = 1.65;
      mat.normalMap = textures.waterNormal.clone();
      mat.normalMap.wrapS = THREE.RepeatWrapping;
      mat.normalMap.wrapT = THREE.RepeatWrapping;
      mat.normalMap.repeat.set(9, 7);
      mat.normalScale.set(0.55, 0.55);
      mat.depthWrite = false;
      this.waterMaterials.push(mat);
      this.ownedMaterials.push(mat);
      return;
    }

    if (/River_Bed/i.test(name)) {
      // Wet glistening river pebbles
      mat.roughness = 0.34;
      mat.metalness = 0.05;
      mat.envMapIntensity = 1.1;
      return;
    }

    if (/Forest_Floor|Meadow|Moss_Ground|Trail_Dirt|Base_Earth/i.test(name)) {
      mat.roughness = /Moss_Ground/i.test(name) ? 0.84 : 0.92;
      mat.metalness = 0.0;
      mat.envMapIntensity = 0.55;
      if (mat.normalMap) mat.normalScale.set(1.25, 1.25);
      return;
    }

    if (/Granite|Cliff_Rock|Lichen_Rock/i.test(name)) {
      mat.roughness = 0.86;
      mat.metalness = 0.02;
      mat.envMapIntensity = 0.7;
      if (mat.normalMap) mat.normalScale.set(1.3, 1.3);
      return;
    }

    if (/Pine_Trunk|Birch_Trunk|Bark_Log|Log_Wood/i.test(name)) {
      mat.roughness = 0.93;
      mat.metalness = 0.0;
      mat.envMapIntensity = 0.45;
      if (mat.normalMap) mat.normalScale.set(1.2, 1.2);
      return;
    }

    if (/Needles|Leaves|Grass_Blades|Reed_Blades|Fern_Frond|Flower_Card/i.test(name)) {
      mat.roughness = 0.72;
      mat.metalness = 0.0;
      mat.envMapIntensity = 0.65;
      if (mat.alphaTest === 0 && mat.map) {
        mat.alphaTest = 0.42;
        mat.transparent = false;
      }
      mat.side = THREE.DoubleSide;
      this.injectWindShader(mat, /Grass|Fern|Reed|Flower/i.test(name) ? 0.14 : 0.08);
    }
  }

  private injectWindShader(mat: THREE.MeshStandardMaterial, amplitude: number) {
    const uTime = { value: 0 };
    this.windUniforms.push(uTime);
    mat.onBeforeCompile = (shader) => {
      shader.uniforms.uWindTime = uTime;
      shader.vertexShader =
        `uniform float uWindTime;\n` +
        shader.vertexShader.replace(
          '#include <begin_vertex>',
          `#include <begin_vertex>
          float _wWeight = clamp(position.y * 0.25, 0.0, 1.0);
          float _wPhase = uWindTime * 1.45 + position.x * 0.45 + position.z * 0.35;
          #ifdef USE_INSTANCING
            _wPhase += instanceMatrix[3][0] * 0.19 + instanceMatrix[3][2] * 0.13;
          #endif
          transformed.x += sin(_wPhase) * ${amplitude.toFixed(3)} * _wWeight;
          transformed.z += cos(_wPhase * 0.8) * ${(amplitude * 0.65).toFixed(3)} * _wWeight;`
        );
    };
    mat.customProgramCacheKey = () => `wind_${amplitude.toFixed(3)}`;
  }

  private extractParts(root: THREE.Object3D): PrototypePart[] {
    const parts: PrototypePart[] = [];
    root.traverse((obj) => {
      if (obj instanceof THREE.Mesh && obj.geometry && obj.material) {
        const mat = Array.isArray(obj.material) ? obj.material[0] : obj.material;
        if (mat) {
          parts.push({ geometry: obj.geometry, material: mat });
        }
      }
    });
    return parts;
  }

  private bakeHeightfields(groundMeshes: THREE.Mesh[], waterMeshes: THREE.Mesh[]) {
    const raycaster = new THREE.Raycaster();
    const origin = new THREE.Vector3();
    const down = new THREE.Vector3(0, -1, 0);

    // Fill fallback first
    this.clearingHeight.fill(6.0);
    this.waterHeight.fill(-99);
    this.waterHas.fill(0);

    let borderSum = 0;
    let borderCount = 0;

    for (let iz = 0; iz < GRID_RES; iz++) {
      const z = -CLEARING_HALF + (iz / (GRID_RES - 1)) * (CLEARING_HALF * 2);
      for (let ix = 0; ix < GRID_RES; ix++) {
        const x = -CLEARING_HALF + (ix / (GRID_RES - 1)) * (CLEARING_HALF * 2);
        const idx = iz * GRID_RES + ix;

        origin.set(x, 60, z);
        raycaster.set(origin, down);

        if (groundMeshes.length > 0) {
          const hits = raycaster.intersectObjects(groundMeshes, false);
          if (hits.length > 0) {
            this.clearingHeight[idx] = hits[0].point.y;
          }
        }

        if (waterMeshes.length > 0) {
          const wHits = raycaster.intersectObjects(waterMeshes, false);
          if (wHits.length > 0) {
            this.waterHeight[idx] = wHits[0].point.y;
            this.waterHas[idx] = 1;
          }
        }

        if (ix === 0 || ix === GRID_RES - 1 || iz === 0 || iz === GRID_RES - 1) {
          borderSum += this.clearingHeight[idx];
          borderCount++;
        }
      }
    }

    if (borderCount > 0) {
      this.borderAvgY = borderSum / borderCount;
    }

    // Fill any missed edge cells by nearest neighbor smoothing pass
    for (let pass = 0; pass < 2; pass++) {
      for (let iz = 1; iz < GRID_RES - 1; iz++) {
        for (let ix = 1; ix < GRID_RES - 1; ix++) {
          const idx = iz * GRID_RES + ix;
          if (!Number.isFinite(this.clearingHeight[idx])) {
            this.clearingHeight[idx] = this.borderAvgY;
          }
        }
      }
    }
  }

  private sampleClearingGrid(x: number, z: number): number {
    const u = ((x + CLEARING_HALF) / (CLEARING_HALF * 2)) * (GRID_RES - 1);
    const v = ((z + CLEARING_HALF) / (CLEARING_HALF * 2)) * (GRID_RES - 1);
    const x0 = Math.max(0, Math.min(GRID_RES - 1, Math.floor(u)));
    const z0 = Math.max(0, Math.min(GRID_RES - 1, Math.floor(v)));
    const x1 = Math.min(GRID_RES - 1, x0 + 1);
    const z1 = Math.min(GRID_RES - 1, z0 + 1);
    const fx = Math.max(0, Math.min(1, u - x0));
    const fz = Math.max(0, Math.min(1, v - z0));

    const h00 = this.clearingHeight[z0 * GRID_RES + x0];
    const h10 = this.clearingHeight[z0 * GRID_RES + x1];
    const h01 = this.clearingHeight[z1 * GRID_RES + x0];
    const h11 = this.clearingHeight[z1 * GRID_RES + x1];

    const hx0 = h00 + (h10 - h00) * fx;
    const hx1 = h01 + (h11 - h01) * fx;
    return hx0 + (hx1 - hx0) * fz;
  }

  private sampleOuterHeight(x: number, z: number): number {
    // Clamp to nearest clearing edge to inherit exact perimeter elevation seamlessly
    const cx = Math.max(-CLEARING_HALF, Math.min(CLEARING_HALF, x));
    const cz = Math.max(-CLEARING_HALF, Math.min(CLEARING_HALF, z));
    const edgeY = this.sampleClearingGrid(cx, cz);

    const dx = Math.max(0, Math.abs(x) - CLEARING_HALF);
    const dz = Math.max(0, Math.abs(z) - CLEARING_HALF);
    const distFromEdge = Math.hypot(dx, dz);

    // Smooth blend from clearing perimeter out into rolling wilderness hills
    const rollMask = smoothstep(0, 58, distFromEdge);
    const hills =
      (fbm2(x * 0.009 + 11.3, z * 0.009 - 7.1, 4) - 0.44) * 26.0 +
      (fbm2(x * 0.025, z * 0.025, 3) - 0.5) * 6.5;

    // Dramatic encircling mountain ridge framing the distant horizon
    const r = Math.hypot(x, z);
    const ridgeMask = smoothstep(PLAYABLE_RADIUS - 14, PLAYABLE_RADIUS + 92, r);
    const ridgeNoise = 0.58 + fbm2(x * 0.012 + 3.2, z * 0.012 + 8.7, 4) * 0.92;
    const mountains = ridgeMask * ridgeMask * 58.0 * ridgeNoise;

    // Keep clearing perimeter slightly tucked under the GLB ground lip to prevent z-fighting
    const underLip = distFromEdge < 2.2 ? -0.45 * (1 - distFromEdge / 2.2) : 0;

    return edgeY + underLip + hills * rollMask + mountains;
  }

  /** Fast O(1) terrain elevation query used by T-Rex, camera, and props */
  getGroundHeight(x: number, z: number): number {
    const absX = Math.abs(x);
    const absZ = Math.abs(z);
    if (absX <= CLEARING_HALF - 0.5 && absZ <= CLEARING_HALF - 0.5) {
      return this.sampleClearingGrid(x, z);
    }
    if (absX >= CLEARING_HALF + 2.5 || absZ >= CLEARING_HALF + 2.5) {
      return this.sampleOuterHeight(x, z);
    }
    // Smooth 3-meter seam transition zone
    const blend = smoothstep(CLEARING_HALF - 0.5, CLEARING_HALF + 2.5, Math.max(absX, absZ));
    const inner = this.sampleClearingGrid(
      Math.max(-CLEARING_HALF, Math.min(CLEARING_HALF, x)),
      Math.max(-CLEARING_HALF, Math.min(CLEARING_HALF, z))
    );
    const outer = this.sampleOuterHeight(x, z);
    return inner + (outer - inner) * blend;
  }

  /** Returns water surface elevation if (x,z) is inside the river/stream, else null */
  getWaterHeight(x: number, z: number): number | null {
    if (Math.abs(x) > CLEARING_HALF || Math.abs(z) > CLEARING_HALF) return null;
    const ix = Math.max(0, Math.min(GRID_RES - 1, Math.round(((x + CLEARING_HALF) / (CLEARING_HALF * 2)) * (GRID_RES - 1))));
    const iz = Math.max(0, Math.min(GRID_RES - 1, Math.round(((z + CLEARING_HALF) / (CLEARING_HALF * 2)) * (GRID_RES - 1))));
    const idx = iz * GRID_RES + ix;
    return this.waterHas[idx] ? this.waterHeight[idx] : null;
  }

  getWaterDepth(x: number, z: number): number {
    const w = this.getWaterHeight(x, z);
    if (w === null) return 0;
    return Math.max(0, w - this.getGroundHeight(x, z));
  }

  private buildExpandedTerrain(
    textures: ProceduralTexturePack,
    isSoftwareGl: boolean
  ): THREE.Mesh {
    const geo = new THREE.PlaneGeometry(TERRAIN_SIZE, TERRAIN_SIZE, TERRAIN_SEGMENTS, TERRAIN_SEGMENTS);
    geo.rotateX(-Math.PI / 2);

    const pos = geo.attributes.position as THREE.BufferAttribute;
    const colors = new Float32Array(pos.count * 3);

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const z = pos.getZ(i);
      const inside = Math.abs(x) < CLEARING_HALF - 4 && Math.abs(z) < CLEARING_HALF - 4;
      const y = inside ? this.sampleClearingGrid(x, z) - 2.6 : this.sampleOuterHeight(x, z);
      pos.setY(i, y);
    }

    geo.computeVertexNormals();
    const norm = geo.attributes.normal as THREE.BufferAttribute;
    const cSoil = new THREE.Color(0x6e6045);
    const cMoss = new THREE.Color(0x4b6335);
    const cRock = new THREE.Color(0x6e6d68);
    const cAlpine = new THREE.Color(0x9a958b);
    const tmp = new THREE.Color();

    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const ny = norm.getY(i);
      const nVal = fbm2(x * 0.032, z * 0.032, 3);

      // Blend forest loam -> mossy hollows -> granite cliffs -> sunlit mountain peaks
      tmp.copy(cSoil).lerp(cMoss, smoothstep(0.35, 0.72, nVal));
      const cliffMask = smoothstep(0.86, 0.62, ny);
      tmp.lerp(cRock, cliffMask * 0.85);
      const peakMask = smoothstep(26, 56, y);
      tmp.lerp(cAlpine, peakMask * 0.72);

      // Subtle ambient occlusion near base of clearing perimeter
      const ao = 0.82 + 0.18 * smoothstep(2, 16, y);
      colors[i * 3] = tmp.r * ao;
      colors[i * 3 + 1] = tmp.g * ao;
      colors[i * 3 + 2] = tmp.b * ao;
    }

    geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
    this.ownedGeometries.push(geo);

    const mat = new THREE.MeshStandardMaterial({
      name: 'ExpandedWildernessTerrain',
      map: textures.terrainAlbedo,
      normalMap: textures.terrainNormal,
      normalScale: new THREE.Vector2(1.15, 1.15),
      roughnessMap: textures.terrainRoughness,
      roughness: 0.92,
      metalness: 0.0,
      vertexColors: true,
      envMapIntensity: 0.55,
    });
    this.ownedMaterials.push(mat);

    const mesh = new THREE.Mesh(geo, mat);
    mesh.name = 'OuterWildernessTerrain';
    mesh.receiveShadow = true;
    mesh.castShadow = !isSoftwareGl && false; // Terrain receives shadows, never self-shadow acne
    return mesh;
  }

  private scatterExpandedWilderness(
    coniferProtos: PrototypePart[][],
    birchProtos: PrototypePart[][],
    rockProtos: PrototypePart[][],
    fernProtos: PrototypePart[][],
    grassProtos: PrototypePart[][],
    bushProtos: PrototypePart[][],
    logProtos: PrototypePart[][],
    isSoftwareGl: boolean
  ): { trees: number; props: number } {
    const rng = seededRng(20261228);
    const dummy = new THREE.Object3D();
    const tint = new THREE.Color();

    let totalTrees = 0;
    let totalProps = 0;

    const addInstancedGroup = (
      parts: PrototypePart[],
      transforms: { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[],
      category: 'tree' | 'grass' | 'prop',
      castShadow: boolean
    ) => {
      if (transforms.length === 0 || parts.length === 0) return;
      for (const part of parts) {
        const mesh = new THREE.InstancedMesh(part.geometry, part.material, transforms.length);
        mesh.castShadow = castShadow && !isSoftwareGl;
        mesh.receiveShadow = true;
        mesh.frustumCulled = false;

        for (let i = 0; i < transforms.length; i++) {
          const t = transforms[i];
          dummy.position.set(t.x, t.y, t.z);
          dummy.rotation.set(0, t.yaw, 0);
          dummy.scale.set(t.sx, t.sy, t.sz);
          dummy.updateMatrix();
          mesh.setMatrixAt(i, dummy.matrix);

          if (category !== 'prop') {
            tint.setHSL(t.tintH, t.tintS, t.tintL);
            mesh.setColorAt(i, tint);
          }
        }
        mesh.instanceMatrix.needsUpdate = true;
        if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        mesh.computeBoundingSphere();

        this.group.add(mesh);
        this.instancedLayers.push({ mesh, maxCount: transforms.length, category });
      }
    };

    const getSlopeNy = (x: number, z: number): number => {
      const eps = 2.0;
      const hx = this.getGroundHeight(x + eps, z) - this.getGroundHeight(x - eps, z);
      const hz = this.getGroundHeight(x, z + eps) - this.getGroundHeight(x, z - eps);
      const nx = -hx;
      const ny = eps * 2;
      const nz = -hz;
      return ny / Math.hypot(nx, ny, nz);
    };

    // 1. Expanded Conifer Forest Ring (102m -> 285m)
    const coniferBuckets = coniferProtos.map(() => [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[]);
    const targetConifers = 620;
    let attempts = 0;
    while (totalTrees < targetConifers && attempts < targetConifers * 8) {
      attempts++;
      const angle = rng() * Math.PI * 2;
      const rad = 101 + Math.pow(rng(), 0.72) * 182;
      const x = Math.cos(angle) * rad;
      const z = Math.sin(angle) * rad;
      // Keep natural meadow corridors slightly thinner on landmark paths
      const density = fbm2(x * 0.022 + 5.4, z * 0.022 - 2.9, 3);
      if (density < 0.31) continue;
      if (Math.abs(x) < CLEARING_HALF - 1 && Math.abs(z) < CLEARING_HALF - 1) continue;

      const ny = getSlopeNy(x, z);
      if (ny < 0.80) continue; // Keep steep mountain cliffs bare granite

      const y = this.getGroundHeight(x, z) - 0.18;
      if (y > 38) continue; // Treeline

      const s = 0.82 + rng() * 0.56;
      const bIdx = Math.floor(rng() * coniferBuckets.length);
      coniferBuckets[bIdx].push({
        x,
        y,
        z,
        yaw: rng() * Math.PI * 2,
        sx: s * (0.92 + rng() * 0.16),
        sy: s * (0.88 + rng() * 0.28),
        sz: s * (0.92 + rng() * 0.16),
        tintH: 0.28 + (rng() - 0.5) * 0.06,
        tintS: 0.12 + rng() * 0.14,
        tintL: 0.82 + rng() * 0.24,
      });

      // Only register collision inside playable zone for zero wasted checks
      if (rad < PLAYABLE_RADIUS + 8) {
        this.registerCollider({ x, z, radius: 0.78 * s, kind: 'tree' });
      }
      totalTrees++;
    }

    for (let i = 0; i < coniferProtos.length; i++) {
      addInstancedGroup(coniferProtos[i], coniferBuckets[i], 'tree', true);
    }

    // 2. Expanded Birch Groves
    if (birchProtos.length > 0) {
      const birchBuckets = birchProtos.map(() => [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[]);
      for (let i = 0; i < 88; i++) {
        const angle = rng() * Math.PI * 2;
        const rad = 104 + rng() * 125;
        const x = Math.cos(angle) * rad;
        const z = Math.sin(angle) * rad;
        if (Math.abs(x) < CLEARING_HALF && Math.abs(z) < CLEARING_HALF) continue;
        if (getSlopeNy(x, z) < 0.85) continue;
        const y = this.getGroundHeight(x, z) - 0.12;
        if (y > 26) continue;
        const s = 0.85 + rng() * 0.42;
        birchBuckets[i % birchBuckets.length].push({
          x,
          y,
          z,
          yaw: rng() * Math.PI * 2,
          sx: s,
          sy: s * (0.9 + rng() * 0.2),
          sz: s,
          tintH: 0.14 + (rng() - 0.5) * 0.08,
          tintS: 0.12 + rng() * 0.12,
          tintL: 0.88 + rng() * 0.18,
        });
        this.registerCollider({ x, z, radius: 0.58 * s, kind: 'tree' });
        totalTrees++;
      }
      for (let i = 0; i < birchProtos.length; i++) {
        addInstancedGroup(birchProtos[i], birchBuckets[i], 'tree', true);
      }
    }

    // 3. Expanded Rocks & Boulders
    if (rockProtos.length > 0) {
      const rockBuckets = rockProtos.map(() => [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[]);
      for (let i = 0; i < 120; i++) {
        const angle = rng() * Math.PI * 2;
        const rad = 102 + rng() * 140;
        const x = Math.cos(angle) * rad;
        const z = Math.sin(angle) * rad;
        if (Math.abs(x) < CLEARING_HALF && Math.abs(z) < CLEARING_HALF) continue;
        const y = this.getGroundHeight(x, z) - 0.35;
        const s = 0.85 + rng() * 1.45;
        rockBuckets[i % rockBuckets.length].push({
          x,
          y,
          z,
          yaw: rng() * Math.PI * 2,
          sx: s * (0.85 + rng() * 0.35),
          sy: s * (0.7 + rng() * 0.55),
          sz: s * (0.85 + rng() * 0.35),
          tintH: 0.1,
          tintS: 0.08,
          tintL: 0.9,
        });
        if (rad < PLAYABLE_RADIUS + 4) {
          this.registerCollider({ x, z, radius: 1.45 * s, kind: 'rock' });
        }
        totalProps++;
      }
      for (let i = 0; i < rockProtos.length; i++) {
        addInstancedGroup(rockProtos[i], rockBuckets[i], 'prop', false);
      }
    }

    // 4. Expanded Understory Ferns & Grass
    if (fernProtos.length > 0) {
      const fernTransforms = [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[];
      for (let i = 0; i < 420; i++) {
        const angle = rng() * Math.PI * 2;
        const rad = 98 + rng() * 126;
        const x = Math.cos(angle) * rad;
        const z = Math.sin(angle) * rad;
        if (getSlopeNy(x, z) < 0.85) continue;
        const y = this.getGroundHeight(x, z) - 0.06;
        if (y > 28) continue;
        const s = 1.05 + rng() * 0.95;
        fernTransforms.push({
          x,
          y,
          z,
          yaw: rng() * Math.PI * 2,
          sx: s,
          sy: s * (0.9 + rng() * 0.25),
          sz: s,
          tintH: 0.27 + (rng() - 0.5) * 0.05,
          tintS: 0.16,
          tintL: 0.84 + rng() * 0.22,
        });
        totalProps++;
      }
      addInstancedGroup(fernProtos[0], fernTransforms, 'grass', false);
    }

    if (grassProtos.length > 0) {
      const grassTransforms = [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[];
      for (let i = 0; i < 520; i++) {
        const angle = rng() * Math.PI * 2;
        const rad = 96 + rng() * 118;
        const x = Math.cos(angle) * rad;
        const z = Math.sin(angle) * rad;
        if (getSlopeNy(x, z) < 0.86) continue;
        const y = this.getGroundHeight(x, z) - 0.04;
        if (y > 26) continue;
        const s = 1.15 + rng() * 1.1;
        grassTransforms.push({
          x,
          y,
          z,
          yaw: rng() * Math.PI * 2,
          sx: s,
          sy: s * (0.85 + rng() * 0.35),
          sz: s,
          tintH: 0.25 + (rng() - 0.5) * 0.07,
          tintS: 0.14,
          tintL: 0.86 + rng() * 0.24,
        });
        totalProps++;
      }
      addInstancedGroup(grassProtos[0], grassTransforms, 'grass', false);
    }

    if (bushProtos.length > 0) {
      const bushTransforms = [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[];
      for (let i = 0; i < 110; i++) {
        const angle = rng() * Math.PI * 2;
        const rad = 102 + rng() * 132;
        const x = Math.cos(angle) * rad;
        const z = Math.sin(angle) * rad;
        if (Math.abs(x) < CLEARING_HALF && Math.abs(z) < CLEARING_HALF) continue;
        if (getSlopeNy(x, z) < 0.84) continue;
        const y = this.getGroundHeight(x, z) - 0.08;
        const s = 0.9 + rng() * 0.65;
        bushTransforms.push({
          x,
          y,
          z,
          yaw: rng() * Math.PI * 2,
          sx: s,
          sy: s,
          sz: s,
          tintH: 0.28 + (rng() - 0.5) * 0.05,
          tintS: 0.14,
          tintL: 0.82 + rng() * 0.2,
        });
        totalProps++;
      }
      addInstancedGroup(bushProtos[0], bushTransforms, 'grass', false);
    }

    if (logProtos.length > 0) {
      const logTransforms = [] as { x: number; y: number; z: number; yaw: number; sx: number; sy: number; sz: number; tintH: number; tintS: number; tintL: number }[];
      for (let i = 0; i < 24; i++) {
        const angle = rng() * Math.PI * 2;
        const rad = 108 + rng() * 112;
        const x = Math.cos(angle) * rad;
        const z = Math.sin(angle) * rad;
        if (Math.abs(x) < CLEARING_HALF && Math.abs(z) < CLEARING_HALF) continue;
        if (getSlopeNy(x, z) < 0.88) continue;
        const y = this.getGroundHeight(x, z) - 0.05;
        logTransforms.push({
          x,
          y,
          z,
          yaw: rng() * Math.PI * 2,
          sx: 1,
          sy: 1,
          sz: 1,
          tintH: 0,
          tintS: 0,
          tintL: 1,
        });
        totalProps++;
      }
      addInstancedGroup(logProtos[0], logTransforms, 'prop', false);
    }

    return { trees: totalTrees, props: totalProps };
  }

  private cellKey(cx: number, cz: number): number {
    return (cx + 128) * 512 + (cz + 128);
  }

  private registerCollider(c: CircleCollider) {
    const cx = Math.floor(c.x / CELL_SIZE);
    const cz = Math.floor(c.z / CELL_SIZE);
    const key = this.cellKey(cx, cz);
    let bucket = this.colliderGrid.get(key);
    if (!bucket) {
      bucket = [];
      this.colliderGrid.set(key, bucket);
    }
    bucket.push(c);
  }

  /** Resolves smooth sliding collision against trees, boulders, fallen logs, and playable ridge */
  resolveCollision(pos: THREE.Vector3, actorRadius: number): void {
    const cx = Math.floor(pos.x / CELL_SIZE);
    const cz = Math.floor(pos.z / CELL_SIZE);

    for (let dz = -1; dz <= 1; dz++) {
      for (let dx = -1; dx <= 1; dx++) {
        const bucket = this.colliderGrid.get(this.cellKey(cx + dx, cz + dz));
        if (!bucket) continue;
        for (let i = 0; i < bucket.length; i++) {
          const c = bucket[i];
          const minDist = actorRadius + c.radius;
          const rx = pos.x - c.x;
          const rz = pos.z - c.z;
          const distSq = rx * rx + rz * rz;
          if (distSq < minDist * minDist && distSq > 0.0001) {
            const dist = Math.sqrt(distSq);
            const push = minDist - dist;
            pos.x += (rx / dist) * push;
            pos.z += (rz / dist) * push;
          }
        }
      }
    }

    // Keep player inside the natural mountain basin perimeter
    const r = Math.hypot(pos.x, pos.z);
    if (r > PLAYABLE_RADIUS) {
      const scale = PLAYABLE_RADIUS / r;
      pos.x *= scale;
      pos.z *= scale;
    }
  }

  /** Scare nearby deer when T-Rex roars! */
  triggerWildlifeRoar(trexPos: THREE.Vector3) {
    for (const d of this.wildlife) {
      const dist = Math.hypot(d.x - trexPos.x, d.z - trexPos.z);
      if (dist < 62) {
        d.fleeTimer = 5.5 + Math.random() * 2.5;
        d.targetYaw = Math.atan2(d.x - trexPos.x, d.z - trexPos.z);
      }
    }
  }

  applyQuality(spec: QualitySpec) {
    this.windEnabled = spec.windEnabled;
    for (const layer of this.instancedLayers) {
      const density =
        layer.category === 'tree'
          ? spec.instancedTreeDensity
          : layer.category === 'grass'
            ? spec.instancedGrassDensity
            : 1.0;
      layer.mesh.count = Math.max(1, Math.round(layer.maxCount * density));
    }
    this.group.updateMatrixWorld(true);
  }

  update(dt: number, trexPos: THREE.Vector3) {
    this.elapsed += dt;

    // Gentle wind sway on foliage & grass
    if (this.windEnabled) {
      for (const u of this.windUniforms) {
        u.value = this.elapsed;
      }
    }

    // Animated flowing river water normal scrolling
    for (const wm of this.waterMaterials) {
      if (wm.normalMap) {
        wm.normalMap.offset.x = (this.elapsed * 0.055) % 1;
        wm.normalMap.offset.y = (this.elapsed * 0.032) % 1;
      }
    }

    // Subtle living deer behavior inside the clearing
    for (const d of this.wildlife) {
      const dx = d.x - trexPos.x;
      const dz = d.z - trexPos.z;
      const dist = Math.hypot(dx, dz);

      if (dist < 19 && d.fleeTimer <= 0.5) {
        d.fleeTimer = 3.2;
        d.targetYaw = Math.atan2(dx, dz);
      }

      if (d.fleeTimer > 0) {
        d.fleeTimer -= dt;
        const speed = 5.2;
        let diff = d.targetYaw - d.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        d.yaw += diff * Math.min(1, dt * 4.5);

        d.x += Math.sin(d.yaw) * speed * dt;
        d.z += Math.cos(d.yaw) * speed * dt;
        const r = Math.hypot(d.x, d.z);
        if (r > PLAYABLE_RADIUS - 16) {
          d.targetYaw = Math.atan2(-d.x, -d.z);
        }
        d.bobPhase += dt * 13;
        d.obj.position.set(d.x, this.getGroundHeight(d.x, d.z) + Math.abs(Math.sin(d.bobPhase)) * 0.22, d.z);
        d.obj.rotation.y = d.yaw;
      } else {
        d.bobPhase += dt * 1.4;
        d.obj.position.y = this.getGroundHeight(d.x, d.z) + Math.sin(d.bobPhase) * 0.015;
      }
    }
  }

  dispose() {
    for (const g of this.ownedGeometries) g.dispose();
    for (const m of this.ownedMaterials) m.dispose();
  }
}
