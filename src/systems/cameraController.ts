import * as THREE from 'three';
import { CAMERA_CFG, TREX_PHYSICS } from '../constants';
import type { InputState } from '../types';
import type { WildernessWorld } from './worldBuilder';

const _desiredPos = new THREE.Vector3();
const _smoothedPos = new THREE.Vector3();
const _lookTarget = new THREE.Vector3();
const _rayDir = new THREE.Vector3();

export class ThirdPersonCameraController {
  public yaw = 0;
  public pitch: number = CAMERA_CFG.defaultPitch;
  public distance: number = CAMERA_CFG.defaultDistance;

  private currentFov: number = CAMERA_CFG.baseFov;
  private shakeIntensity = 0;
  private showcaseAngle = 0;
  private hasInitialized = false;
  private smoothedTarget = new THREE.Vector3();
  private userDragCooldown = 0;

  setDistance(d: number) {
    this.distance = Math.max(CAMERA_CFG.minDistance, Math.min(CAMERA_CFG.maxDistance, d));
  }

  snapBehind(target: THREE.Vector3, trexYaw: number) {
    this.yaw = trexYaw + Math.PI;
    this.pitch = CAMERA_CFG.defaultPitch;
    this.smoothedTarget.copy(target);
    this.hasInitialized = false;
  }

  addShake(amount: number) {
    this.shakeIntensity = Math.min(1.0, this.shakeIntensity + amount);
  }

  update(
    dt: number,
    camera: THREE.PerspectiveCamera,
    target: THREE.Vector3,
    trexYaw: number,
    trexSpeed: number,
    isRoaring: boolean,
    input: InputState,
    world: WildernessWorld,
    invertY: boolean,
    mode: 'showcase' | 'playing' | 'paused'
  ) {
    if (!this.hasInitialized) {
      this.smoothedTarget.copy(target);
      this.hasInitialized = true;
    }

    if (mode === 'showcase') {
      // Sweeping heroic golden-hour showcase orbit around the real breathing T-Rex
      this.showcaseAngle += dt * 0.16;
      const orbitYaw = trexYaw + Math.PI * 0.72 + Math.sin(this.showcaseAngle) * 0.58;
      const orbitDist = 14.8;
      const orbitPitch = 0.19;

      _desiredPos.set(
        target.x + Math.sin(orbitYaw) * Math.cos(orbitPitch) * orbitDist,
        target.y + Math.sin(orbitPitch) * orbitDist + 0.6,
        target.z + Math.cos(orbitYaw) * Math.cos(orbitPitch) * orbitDist
      );
      const minGroundY = world.getGroundHeight(_desiredPos.x, _desiredPos.z) + 2.2;
      if (_desiredPos.y < minGroundY) _desiredPos.y = minGroundY;

      camera.position.lerp(_desiredPos, 1 - Math.exp(-3.5 * dt));
      _lookTarget.copy(target);
      _lookTarget.y += 0.3;
      camera.lookAt(_lookTarget);
      if (Math.abs(camera.fov - 52) > 0.05) {
        camera.fov = THREE.MathUtils.damp(camera.fov, 52, 4, dt);
        camera.updateProjectionMatrix();
      }
      return;
    }

    // Apply user look rotation (touch drag / mouse drag / arrow keys)
    if (mode === 'playing') {
      if (Math.abs(input.lookDeltaX) > 0.0001 || Math.abs(input.lookDeltaY) > 0.0001) {
        this.yaw -= input.lookDeltaX * 0.0056;
        const ySign = invertY ? -1 : 1;
        this.pitch = Math.max(
          CAMERA_CFG.minPitch,
          Math.min(CAMERA_CFG.maxPitch, this.pitch + input.lookDeltaY * 0.0044 * ySign)
        );
        this.userDragCooldown = 2.4;
      } else {
        this.userDragCooldown = Math.max(0, this.userDragCooldown - dt);
      }

      if (Math.abs(input.zoomDelta) > 0.0001) {
        this.setDistance(this.distance + input.zoomDelta);
      }

      // Gentle auto-follow behind T-Rex when moving without manual orbit drag
      if (this.userDragCooldown <= 0 && trexSpeed > 1.2 && Math.abs(input.moveX) > 0.25) {
        const behindYaw = trexYaw + Math.PI;
        let diff = behindYaw - this.yaw;
        while (diff > Math.PI) diff -= Math.PI * 2;
        while (diff < -Math.PI) diff += Math.PI * 2;
        this.yaw += diff * (1 - Math.exp(-1.1 * dt));
      }
    }

    // Exponentially smooth target position (eliminates any jitter on uneven slopes)
    this.smoothedTarget.lerp(target, 1 - Math.exp(-11 * dt));

    const horiz = Math.cos(this.pitch) * this.distance;
    const vert = Math.sin(this.pitch) * this.distance;

    _desiredPos.set(
      this.smoothedTarget.x + Math.sin(this.yaw) * horiz,
      this.smoothedTarget.y + vert + 0.85,
      this.smoothedTarget.z + Math.cos(this.yaw) * horiz
    );

    // Terrain obstruction avoidance: sample along camera boom ray so hills never block view
    _rayDir.subVectors(_desiredPos, this.smoothedTarget);
    const totalLen = _rayDir.length();
    if (totalLen > 0.01) {
      let safeDist = totalLen;
      const samples = 5;
      for (let i = 1; i <= samples; i++) {
        const t = i / samples;
        const sx = this.smoothedTarget.x + _rayDir.x * t;
        const sz = this.smoothedTarget.z + _rayDir.z * t;
        const sy = this.smoothedTarget.y + _rayDir.y * t;
        const terrainY = world.getGroundHeight(sx, sz) + 1.45;
        if (sy < terrainY) {
          if (i < samples) {
            safeDist = Math.min(safeDist, totalLen * Math.max(0.45, t));
          } else {
            _desiredPos.y = Math.max(_desiredPos.y, terrainY);
          }
        }
      }
      if (safeDist < totalLen) {
        _rayDir.normalize().multiplyScalar(safeDist);
        _desiredPos.copy(this.smoothedTarget).add(_rayDir);
        const minY = world.getGroundHeight(_desiredPos.x, _desiredPos.z) + 1.5;
        _desiredPos.y = Math.max(_desiredPos.y, minY);
      }
    }

    _smoothedPos.copy(camera.position).lerp(_desiredPos, 1 - Math.exp(-9.5 * dt));

    // Decaying camera shake for heavy footsteps & roar
    this.shakeIntensity *= Math.exp(-8.5 * dt);
    if (this.shakeIntensity > 0.004) {
      const s = this.shakeIntensity * 0.42;
      _smoothedPos.x += (Math.random() - 0.5) * s;
      _smoothedPos.y += (Math.random() - 0.5) * s * 0.8;
    }

    camera.position.copy(_smoothedPos);
    camera.lookAt(this.smoothedTarget);

    // Subtle dynamic FOV kick during sprint & roar
    const speedRatio = Math.max(0, Math.min(1, (trexSpeed - TREX_PHYSICS.walkSpeed) / (TREX_PHYSICS.runSpeed - TREX_PHYSICS.walkSpeed)));
    const targetFov =
      CAMERA_CFG.baseFov +
      speedRatio * (CAMERA_CFG.sprintFov - CAMERA_CFG.baseFov) +
      (isRoaring ? CAMERA_CFG.roarFovBoost : 0);

    if (Math.abs(targetFov - this.currentFov) > 0.05) {
      this.currentFov = THREE.MathUtils.damp(this.currentFov, targetFov, 6.5, dt);
      camera.fov = this.currentFov;
      camera.updateProjectionMatrix();
    }
  }
}
