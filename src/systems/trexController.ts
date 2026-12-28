import * as THREE from 'three';
import {
  TREX_PHYSICS,
  TREX_START_X,
  TREX_START_YAW,
  TREX_START_Z,
  TREX_TARGET_LENGTH,
} from '../constants';
import type { InputState } from '../types';
import type { ProceduralTexturePack } from './textures';
import type { WildernessWorld } from './worldBuilder';

interface DustParticle {
  mesh: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  life: number;
  maxLife: number;
  vx: number;
  vy: number;
  vz: number;
  baseScale: number;
}

export interface TRexInspection {
  triangles: number;
  bones: number;
  clips: string[];
  size: [number, number, number];
}

export interface TRexStepEvent {
  intensity: number;
  inWater: boolean;
}

const _fwd = new THREE.Vector3();
const _right = new THREE.Vector3();
const _camFwd = new THREE.Vector3();
const _camRight = new THREE.Vector3();
const _slopeEuler = new THREE.Euler(0, 0, 0, 'YXZ');

export class TRexController {
  public readonly root = new THREE.Group();
  public readonly position = new THREE.Vector3(TREX_START_X, 0, TREX_START_Z);
  public readonly focusTarget = new THREE.Vector3();
  public readonly inspection: TRexInspection;

  public yaw = TREX_START_YAW;
  public currentSpeed = 0;
  public stamina = 100;
  public totalDistance = 0;
  public stateLabel: 'IDLE' | 'WALK' | 'RUN' | 'ROAR' = 'IDLE';
  public nearWater = false;

  private modelWrapper = new THREE.Group();
  private mixer: THREE.AnimationMixer;
  private idleAction: THREE.AnimationAction | null = null;
  private walkAction: THREE.AnimationAction | null = null;
  private runAction: THREE.AnimationAction | null = null;
  private attackAction: THREE.AnimationAction | null = null;

  private currentWeightIdle = 1;
  private currentWeightWalk = 0;
  private currentWeightRun = 0;
  private attackTimer = 0;
  private attackCooldownTimer = 0;
  private stepAccum = 0;
  private stepSide = 1;
  private pitch = 0;
  private roll = 0;

  private shadowDecal: THREE.Mesh<THREE.PlaneGeometry, THREE.MeshBasicMaterial>;
  private dustPool: DustParticle[] = [];
  private dustGeo: THREE.PlaneGeometry;
  private dustGroup = new THREE.Group();
  private roarTriggeredCallback?: () => void;
  private stepCallback?: (ev: TRexStepEvent) => void;
  private scene: THREE.Scene;

  constructor(
    scene: THREE.Scene,
    trexRoot: THREE.Object3D,
    animations: THREE.AnimationClip[],
    textures: ProceduralTexturePack,
    maxAnisotropy: number,
    isSoftwareGl: boolean,
    onStep?: (ev: TRexStepEvent) => void,
    onRoar?: () => void
  ) {
    this.scene = scene;
    this.stepCallback = onStep;
    this.roarTriggeredCallback = onRoar;
    this.root.name = 'TRexActor';

    // Measure original bounds & normalize to authentic 12m adult T-Rex length
    trexRoot.updateMatrixWorld(true);
    const rawBox = new THREE.Box3().setFromObject(trexRoot);
    const rawSize = new THREE.Vector3();
    rawBox.getSize(rawSize);
    const maxHoriz = Math.max(rawSize.z, rawSize.x, 0.001);
    const scaleFactor = TREX_TARGET_LENGTH / maxHoriz;

    trexRoot.scale.multiplyScalar(scaleFactor);
    trexRoot.updateMatrixWorld(true);
    const scaledBox = new THREE.Box3().setFromObject(trexRoot);
    const scaledSize = new THREE.Vector3();
    scaledBox.getSize(scaledSize);

    // Seat feet flush on Y = 0 and center horizontally
    const scaledCenter = new THREE.Vector3();
    scaledBox.getCenter(scaledCenter);
    trexRoot.position.x -= scaledCenter.x;
    trexRoot.position.z -= scaledCenter.z;
    trexRoot.position.y -= scaledBox.min.y;

    // Inspect meshes, bones, materials & enhance PBR appearance without replacing original textures
    let triangles = 0;
    let bones = 0;
    const seenMat = new Set<THREE.Material>();

    trexRoot.traverse((obj) => {
      if (obj instanceof THREE.SkinnedMesh) {
        obj.castShadow = !isSoftwareGl;
        obj.receiveShadow = true;
        obj.frustumCulled = false; // Prevent skeletal culling pop on mobile
        if (obj.skeleton && bones === 0) bones = obj.skeleton.bones.length;
      } else if (obj instanceof THREE.Mesh) {
        obj.castShadow = !isSoftwareGl;
        obj.receiveShadow = true;
      }

      if (obj instanceof THREE.Mesh && obj.geometry) {
        const g = obj.geometry;
        if (g.index) triangles += g.index.count / 3;
        else if (g.attributes.position) triangles += g.attributes.position.count / 3;

        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
          if (!m || seenMat.has(m)) continue;
          seenMat.add(m);
          if (m instanceof THREE.MeshStandardMaterial) {
            this.enhanceTRexMaterial(m, maxAnisotropy);
          }
        }
      }
    });

    this.modelWrapper.add(trexRoot);
    this.root.add(this.modelWrapper);

    // Soft grounded contact shadow decal directly beneath the dinosaur (works on ALL presets!)
    const decalGeo = new THREE.PlaneGeometry(6.8, 12.6);
    decalGeo.rotateX(-Math.PI / 2);
    const decalMat = new THREE.MeshBasicMaterial({
      map: textures.contactShadow,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.shadowDecal = new THREE.Mesh(decalGeo, decalMat);
    this.shadowDecal.position.set(0, 0.08, -0.4);
    this.root.add(this.shadowDecal);

    // Pre-allocate pooled footstep/roar dust particles
    this.dustGeo = new THREE.PlaneGeometry(1, 1);
    this.dustGroup.name = 'TRexDustPool';
    for (let i = 0; i < 24; i++) {
      const mat = new THREE.MeshBasicMaterial({
        map: textures.dustSprite,
        color: 0xdcc79f,
        transparent: true,
        opacity: 0,
        depthWrite: false,
      });
      const mesh = new THREE.Mesh(this.dustGeo, mat);
      mesh.visible = false;
      mesh.renderOrder = 2;
      this.dustGroup.add(mesh);
      this.dustPool.push({
        mesh,
        life: 0,
        maxLife: 1,
        vx: 0,
        vy: 0,
        vz: 0,
        baseScale: 1,
      });
    }
    this.scene.add(this.dustGroup);

    // Bind REAL GLB skeletal animation clips
    this.mixer = new THREE.AnimationMixer(trexRoot);
    const clipNames = animations.map((c) => c.name);
    const findClip = (pattern: RegExp) => animations.find((c) => pattern.test(c.name)) || null;

    const idleClip = findClip(/idle/i) || animations[0] || null;
    const walkClip = findClip(/walk/i);
    const runClip = findClip(/run/i);
    const attackClip = findClip(/attack|roar|bite/i);

    if (idleClip) {
      this.idleAction = this.mixer.clipAction(idleClip);
      this.idleAction.loop = THREE.LoopRepeat;
      this.idleAction.setEffectiveWeight(1);
      this.idleAction.play();
    }
    if (walkClip) {
      this.walkAction = this.mixer.clipAction(walkClip);
      this.walkAction.loop = THREE.LoopRepeat;
      this.walkAction.setEffectiveWeight(0);
      this.walkAction.play();
    }
    if (runClip) {
      this.runAction = this.mixer.clipAction(runClip);
      this.runAction.loop = THREE.LoopRepeat;
      this.runAction.setEffectiveWeight(0);
      this.runAction.play();
    }
    if (attackClip) {
      this.attackAction = this.mixer.clipAction(attackClip);
      this.attackAction.loop = THREE.LoopOnce;
      this.attackAction.clampWhenFinished = false;
    }

    this.inspection = {
      triangles: Math.round(triangles),
      bones,
      clips: clipNames,
      size: [+scaledSize.x.toFixed(1), +scaledSize.y.toFixed(1), +scaledSize.z.toFixed(1)],
    };

    this.scene.add(this.root);
    this.updateFocusTarget();
  }

  private enhanceTRexMaterial(mat: THREE.MeshStandardMaterial, maxAnisotropy: number) {
    const aniso = Math.min(maxAnisotropy, 16);
    if (mat.map) {
      mat.map.anisotropy = aniso;
      mat.map.needsUpdate = true;
    }
    if (mat.normalMap) {
      mat.normalMap.anisotropy = aniso;
      mat.normalMap.needsUpdate = true;
      mat.normalScale.set(1.18, 1.18);
    }
    if (mat.roughnessMap) {
      mat.roughnessMap.anisotropy = aniso;
      mat.roughnessMap.needsUpdate = true;
    }

    const name = mat.name || '';
    if (/Cornea/i.test(name)) {
      mat.roughness = 0.04;
      mat.metalness = 0.05;
      mat.opacity = 0.35;
      mat.transparent = true;
      mat.envMapIntensity = 2.0;
    } else if (/Eye_Baked/i.test(name)) {
      mat.roughness = 0.14;
      mat.envMapIntensity = 1.4;
    } else if (/Tongue/i.test(name)) {
      // Wet organic mouth interior sheen
      mat.roughness = 0.28;
      mat.envMapIntensity = 1.25;
    } else {
      // Rich prehistoric scaly hide catching golden-hour rim light without looking plastic
      mat.roughness = 0.88;
      mat.metalness = 0.0;
      mat.envMapIntensity = 0.82;
    }
  }

  reset(world: WildernessWorld) {
    this.position.set(TREX_START_X, 0, TREX_START_Z);
    this.position.y = world.getGroundHeight(this.position.x, this.position.z);
    this.yaw = TREX_START_YAW;
    this.currentSpeed = 0;
    this.stamina = 100;
    this.totalDistance = 0;
    this.attackTimer = 0;
    this.attackCooldownTimer = 0;
    this.pitch = 0;
    this.roll = 0;
    this.stateLabel = 'IDLE';

    if (this.attackAction) {
      this.attackAction.stop();
      this.attackAction.reset();
    }
    this.currentWeightIdle = 1;
    this.currentWeightWalk = 0;
    this.currentWeightRun = 0;
    this.syncRootTransform();
    this.updateFocusTarget();
  }

  getAttackCooldownPct(): number {
    return Math.max(0, Math.min(1, this.attackCooldownTimer / TREX_PHYSICS.attackCooldown));
  }

  isAttacking(): boolean {
    return this.attackTimer > 0;
  }

  private spawnDustBurst(x: number, y: number, z: number, count: number, scale: number, isWater: boolean) {
    let spawned = 0;
    for (let i = 0; i < this.dustPool.length && spawned < count; i++) {
      const p = this.dustPool[i];
      if (p.life > 0) continue;
      p.life = 0.6 + Math.random() * 0.45;
      p.maxLife = p.life;
      const a = Math.random() * Math.PI * 2;
      const spd = 1.2 + Math.random() * 2.6;
      p.vx = Math.cos(a) * spd;
      p.vy = 1.2 + Math.random() * 1.9;
      p.vz = Math.sin(a) * spd;
      p.baseScale = scale * (0.75 + Math.random() * 0.65);
      p.mesh.position.set(x + Math.cos(a) * 0.6, y + 0.35, z + Math.sin(a) * 0.6);
      p.mesh.material.color.setHex(isWater ? 0xd9eef0 : 0xd9c298);
      p.mesh.material.opacity = isWater ? 0.55 : 0.42;
      p.mesh.scale.setScalar(p.baseScale);
      p.mesh.visible = true;
      spawned++;
    }
  }

  private updateDustParticles(dt: number, cameraPos: THREE.Vector3) {
    for (let i = 0; i < this.dustPool.length; i++) {
      const p = this.dustPool[i];
      if (p.life <= 0) continue;
      p.life -= dt;
      if (p.life <= 0) {
        p.mesh.visible = false;
        continue;
      }
      const t = 1 - p.life / p.maxLife;
      p.mesh.position.x += p.vx * dt;
      p.mesh.position.y += p.vy * dt;
      p.mesh.position.z += p.vz * dt;
      p.vy -= 2.4 * dt;
      p.mesh.scale.setScalar(p.baseScale * (1 + t * 2.4));
      p.mesh.material.opacity = (1 - t) * 0.44;
      p.mesh.lookAt(cameraPos);
    }
  }

  update(
    dt: number,
    input: InputState,
    cameraYaw: number,
    cameraPos: THREE.Vector3,
    world: WildernessWorld,
    gameplayActive: boolean
  ) {
    this.attackCooldownTimer = Math.max(0, this.attackCooldownTimer - dt);

    // Handle roar/attack trigger
    if (gameplayActive && input.attackQueued && this.attackCooldownTimer <= 0 && this.attackTimer <= 0) {
      this.attackTimer = TREX_PHYSICS.attackLockDuration;
      this.attackCooldownTimer = TREX_PHYSICS.attackCooldown;
      if (this.attackAction) {
        this.attackAction.reset();
        this.attackAction.setEffectiveWeight(1);
        this.attackAction.fadeIn(0.18).play();
      }
      this.roarTriggeredCallback?.();
      world.triggerWildlifeRoar(this.position);
      this.spawnDustBurst(
        this.position.x + Math.sin(this.yaw) * 2.5,
        this.position.y,
        this.position.z + Math.cos(this.yaw) * 2.5,
        9,
        1.65,
        this.nearWater
      );
    }

    let moveMag = 0;
    let wantsSprint = false;

    if (gameplayActive) {
      moveMag = Math.min(1, Math.hypot(input.moveX, input.moveY));
      wantsSprint = (input.sprintHeld || input.sprintToggled) && moveMag > 0.25 && this.stamina > 2 && this.attackTimer <= 0;
    }

    // Compute camera-relative desired direction
    let targetSpeed = 0;
    if (gameplayActive && moveMag > 0.08 && this.attackTimer <= 0.35) {
      _camFwd.set(-Math.sin(cameraYaw), 0, -Math.cos(cameraYaw));
      _camRight.set(Math.cos(cameraYaw), 0, -Math.sin(cameraYaw));
      _fwd.set(0, 0, 0)
        .addScaledVector(_camFwd, input.moveY)
        .addScaledVector(_camRight, input.moveX);

      if (_fwd.lengthSq() > 0.0001) {
        _fwd.normalize();
        const desiredYaw = Math.atan2(_fwd.x, _fwd.z);
        let diff = desiredYaw - this.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;

        const turnRate = wantsSprint ? TREX_PHYSICS.turnSpeedRun : TREX_PHYSICS.turnSpeedWalk;
        const maxTurn = turnRate * dt;
        this.yaw += Math.max(-maxTurn, Math.min(maxTurn, diff));
      }

      const maxSpd = wantsSprint ? TREX_PHYSICS.runSpeed : TREX_PHYSICS.walkSpeed;
      targetSpeed = maxSpd * moveMag;
    }

    if (this.attackTimer > 0) {
      this.attackTimer -= dt;
      targetSpeed *= 0.2;
      if (this.attackTimer <= 0 && this.attackAction) {
        this.attackAction.fadeOut(0.32);
      }
    }

    // Realistic predator inertia (acceleration vs deceleration)
    const rate = targetSpeed > this.currentSpeed ? TREX_PHYSICS.accel : TREX_PHYSICS.decel;
    this.currentSpeed += (targetSpeed - this.currentSpeed) * (1 - Math.exp(-rate * dt));
    if (this.currentSpeed < 0.04) this.currentSpeed = 0;

    // Stamina management
    if (wantsSprint && this.currentSpeed > TREX_PHYSICS.walkSpeed + 1.5) {
      this.stamina = Math.max(0, this.stamina - TREX_PHYSICS.staminaDrainPerSec * dt);
    } else {
      const regenMult = this.currentSpeed < 0.3 ? 1.25 : 0.85;
      this.stamina = Math.min(100, this.stamina + TREX_PHYSICS.staminaRegenPerSec * regenMult * dt);
    }

    // Advance position & resolve smooth obstacle collision
    const prevX = this.position.x;
    const prevZ = this.position.z;
    if (this.currentSpeed > 0.01) {
      this.position.x += Math.sin(this.yaw) * this.currentSpeed * dt;
      this.position.z += Math.cos(this.yaw) * this.currentSpeed * dt;
      world.resolveCollision(this.position, TREX_PHYSICS.bodyRadius);
    }

    const moved = Math.hypot(this.position.x - prevX, this.position.z - prevZ);
    this.totalDistance += moved;

    // Sample terrain height & slope normal for grounded pitch/roll alignment
    const groundY = world.getGroundHeight(this.position.x, this.position.z);
    this.position.y += (groundY - this.position.y) * (1 - Math.exp(-16 * dt));
    const waterDepth = world.getWaterDepth(this.position.x, this.position.z);
    this.nearWater = waterDepth > 0.04;

    const sampleDist = 3.2;
    const fx = Math.sin(this.yaw);
    const fz = Math.cos(this.yaw);
    const rx = Math.cos(this.yaw);
    const rz = -Math.sin(this.yaw);

    const hFront = world.getGroundHeight(this.position.x + fx * sampleDist, this.position.z + fz * sampleDist);
    const hBack = world.getGroundHeight(this.position.x - fx * sampleDist, this.position.z - fz * sampleDist);
    const hRight = world.getGroundHeight(this.position.x + rx * 2.0, this.position.z + rz * 2.0);
    const hLeft = world.getGroundHeight(this.position.x - rx * 2.0, this.position.z - rz * 2.0);

    const targetPitch = Math.max(-0.34, Math.min(0.34, Math.atan2(hBack - hFront, sampleDist * 2)));
    const targetRoll = Math.max(-0.22, Math.min(0.22, Math.atan2(hRight - hLeft, 4.0)));
    const alignAlpha = 1 - Math.exp(-8 * dt);
    this.pitch += (targetPitch - this.pitch) * alignAlpha;
    this.roll += (targetRoll - this.roll) * alignAlpha;

    // Blend REAL GLB animation clips smoothly based on ground velocity
    const spdNormWalk = Math.min(1, this.currentSpeed / TREX_PHYSICS.walkSpeed);
    const spdNormRun = Math.max(
      0,
      Math.min(1, (this.currentSpeed - TREX_PHYSICS.walkSpeed) / (TREX_PHYSICS.runSpeed - TREX_PHYSICS.walkSpeed))
    );

    let targetWIdle = 1 - spdNormWalk;
    let targetWWalk = spdNormWalk * (1 - spdNormRun);
    let targetWRun = spdNormRun;

    if (this.attackTimer > 0.25) {
      targetWIdle = 0.25;
      targetWWalk = 0;
      targetWRun = 0;
      this.stateLabel = 'ROAR';
    } else if (spdNormRun > 0.35) {
      this.stateLabel = 'RUN';
    } else if (this.currentSpeed > 0.45) {
      this.stateLabel = 'WALK';
    } else {
      this.stateLabel = 'IDLE';
    }

    const blendAlpha = 1 - Math.exp(-9 * dt);
    this.currentWeightIdle += (targetWIdle - this.currentWeightIdle) * blendAlpha;
    this.currentWeightWalk += (targetWWalk - this.currentWeightWalk) * blendAlpha;
    this.currentWeightRun += (targetWRun - this.currentWeightRun) * blendAlpha;

    if (this.idleAction) this.idleAction.setEffectiveWeight(this.currentWeightIdle);
    if (this.walkAction) {
      this.walkAction.setEffectiveWeight(this.currentWeightWalk);
      this.walkAction.timeScale = 0.85 + spdNormWalk * 0.45;
    }
    if (this.runAction) {
      this.runAction.setEffectiveWeight(this.currentWeightRun);
      this.runAction.timeScale = 0.92 + spdNormRun * 0.36;
    }

    this.mixer.update(dt);

    // Sync footstep impacts (dust bursts + audio thud + subtle camera shake)
    if (this.currentSpeed > 0.8 && this.attackTimer <= 0.2) {
      const strideMeters = spdNormRun > 0.4 ? 5.6 : 4.2;
      this.stepAccum += moved;
      if (this.stepAccum >= strideMeters) {
        this.stepAccum = 0;
        this.stepSide *= -1;
        const footX = this.position.x + rx * this.stepSide * 1.15;
        const footZ = this.position.z + rz * this.stepSide * 1.15;
        const intensity = 0.55 + spdNormRun * 0.85;
        this.spawnDustBurst(footX, this.position.y, footZ, spdNormRun > 0.4 ? 5 : 3, 0.9 + spdNormRun * 0.6, this.nearWater);
        this.stepCallback?.({ intensity, inWater: this.nearWater });
      }
    } else {
      this.stepAccum = 0;
    }

    this.syncRootTransform();
    this.updateFocusTarget();
    this.updateDustParticles(dt, cameraPos);
  }

  private syncRootTransform() {
    this.root.position.copy(this.position);
    _slopeEuler.set(this.pitch, this.yaw, this.roll, 'YXZ');
    this.root.quaternion.setFromEuler(_slopeEuler);
    this.shadowDecal.position.y = 0.08;
  }

  private updateFocusTarget() {
    _right.set(Math.sin(this.yaw), 0, Math.cos(this.yaw));
    this.focusTarget
      .copy(this.position)
      .addScaledVector(_right, 1.35);
    this.focusTarget.y += 3.85;
  }

  dispose() {
    this.mixer.stopAllAction();
    this.shadowDecal.geometry.dispose();
    this.shadowDecal.material.dispose();
    this.dustGeo.dispose();
    for (const p of this.dustPool) p.mesh.material.dispose();
    this.scene.remove(this.dustGroup);
    this.scene.remove(this.root);
  }
}
