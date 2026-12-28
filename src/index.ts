import * as THREE from 'three';
import * as xb from 'xrblocks';
import { CAMERA_CFG, LANDMARK_ZONES, QUALITY_PRESETS } from './constants';
import { GameAssetLoader } from './systems/assetLoader';
import { GameAudioEngine } from './systems/audioEngine';
import { ThirdPersonCameraController } from './systems/cameraController';
import { InputManager } from './systems/inputManager';
import { SkyAtmosphereSystem } from './systems/skyAtmosphere';
import { createProceduralTextures, type ProceduralTexturePack } from './systems/textures';
import { TRexController } from './systems/trexController';
import { WildernessWorld } from './systems/worldBuilder';
import type { GamePhase, GameSettings, QualityPreset } from './types';
import { GameUI } from './ui/gameUI';

function detectSoftwareGl(): boolean {
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2') || canvas.getContext('webgl');
    if (!gl) return true;
    const ext = gl.getExtension('WEBGL_debug_renderer_info');
    const param = ext ? ext.UNMASKED_RENDERER_WEBGL : gl.RENDERER;
    const gpu = String(gl.getParameter(param));
    gl.getExtension('WEBGL_lose_context')?.loseContext();
    return /SwiftShader|llvmpipe|softpipe|Software|Basic Render/i.test(gpu);
  } catch {
    return true;
  }
}

function detectInitialQuality(isSoftwareGl: boolean): QualityPreset {
  if (isSoftwareGl) return 'medium';
  const isMobile = /Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
  if (isMobile) {
    const mem = (navigator as unknown as { deviceMemory?: number }).deviceMemory || 4;
    return mem >= 6 ? 'high' : 'medium';
  }
  return 'high';
}

function loadSavedSettings(defaultQuality: QualityPreset): GameSettings {
  try {
    const raw = localStorage.getItem('trex_wilderness_settings_v1');
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<GameSettings>;
      return {
        quality: parsed.quality && parsed.quality in QUALITY_PRESETS ? parsed.quality : defaultQuality,
        adaptiveResolution: parsed.adaptiveResolution ?? true,
        shadows: parsed.shadows ?? true,
        cameraDistance:
          typeof parsed.cameraDistance === 'number'
            ? Math.max(CAMERA_CFG.minDistance, Math.min(CAMERA_CFG.maxDistance, parsed.cameraDistance))
            : CAMERA_CFG.defaultDistance,
        soundEnabled: parsed.soundEnabled ?? true,
        invertY: parsed.invertY ?? false,
      };
    }
  } catch {
    // Ignore storage access errors
  }
  return {
    quality: defaultQuality,
    adaptiveResolution: true,
    shadows: true,
    cameraDistance: CAMERA_CFG.defaultDistance,
    soundEnabled: true,
    invertY: false,
  };
}

/**
 * Main XR Blocks application script orchestrating the complete
 * Realistic T-Rex Wilderness Survival 3D game.
 */
class TRexSurvivalGame extends xb.Script {
  private isSoftwareGl = false;
  private settings!: GameSettings;
  private phase: GamePhase = 'loading';

  private ui!: GameUI;
  private assetLoader!: GameAssetLoader;
  private textures: ProceduralTexturePack | null = null;
  private sky: SkyAtmosphereSystem | null = null;
  private world: WildernessWorld | null = null;
  private trex: TRexController | null = null;
  private cameraCtrl = new ThirdPersonCameraController();
  private input!: InputManager;
  private audio = new GameAudioEngine();

  private discoveredZones = new Set<string>(['clearing']);
  private currentZoneName = 'Pine Clearing';
  private lastClockTime = performance.now() * 0.001;
  private fpsAccum = 0;
  private fpsFrames = 0;
  private displayedFps = 60;
  private hudUpdateAccum = 0;
  private adaptiveAccum = 0;
  private adaptiveScale = 1.0;

  init() {
    this.isSoftwareGl = detectSoftwareGl();
    this.settings = loadSavedSettings(detectInitialQuality(this.isSoftwareGl));

    // Configure XR Blocks renderer for cinematic ACES Filmic PBR output
    const renderer = xb.core.renderer as unknown as THREE.WebGLRenderer;
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.08;
    renderer.shadowMap.enabled = !this.isSoftwareGl && this.settings.shadows;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.applyPixelRatio();

    // Configure camera clip planes for expansive open wilderness
    const cam = xb.core.camera as THREE.PerspectiveCamera;
    cam.near = 0.4;
    cam.far = 900;
    cam.fov = CAMERA_CFG.baseFov;
    cam.updateProjectionMatrix();

    // Build unified Input Manager
    this.input = new InputManager({
      onJoystickMove: (nx, ny, active) => this.ui?.updateJoystickVisual(nx, ny, active),
      onRunToggleChange: (active) => this.ui?.setRunButtonActive(active),
      onPauseToggle: () => this.togglePause(),
      onMuteToggle: () => this.updateSettings({ soundEnabled: !this.settings.soundEnabled }),
    });

    // Build cinematic Loading / Title / HUD / Pause UI
    this.ui = new GameUI(
      {
        onStartGame: () => this.startGame(),
        onRetryLoad: () => void this.loadWorldPipeline(),
        onPauseToggle: () => this.togglePause(),
        onResume: () => this.setPhase('playing'),
        onRestart: () => this.restartGame(),
        onRunToggle: () => this.input.toggleSprint(),
        onAttackPress: () => this.input.triggerAttack(),
        onSettingChange: (partial) => this.updateSettings(partial),
      },
      this.settings
    );
    this.input.attachTouchZones(this.ui.leftTouchZone, this.ui.rightTouchZone);
    this.audio.setEnabled(this.settings.soundEnabled);

    this.assetLoader = new GameAssetLoader((progress) => {
      this.ui.updateLoadingProgress(progress);
    });

    // Start real GLB loading pipeline immediately
    this.setPhase('loading');
    void this.loadWorldPipeline();
  }

  private applyPixelRatio() {
    const renderer = xb.core.renderer as unknown as THREE.WebGLRenderer;
    const spec = QUALITY_PRESETS[this.settings.quality];
    const baseCap = this.isSoftwareGl ? 1.0 : spec.maxPixelRatio;
    const targetDpr = Math.max(0.75, Math.min(baseCap, window.devicePixelRatio * this.adaptiveScale));
    renderer.setPixelRatio(targetDpr);
  }

  private saveSettings() {
    try {
      localStorage.setItem('trex_wilderness_settings_v1', JSON.stringify(this.settings));
    } catch {
      // Ignore storage errors
    }
  }

  private updateSettings(partial: Partial<GameSettings>) {
    this.settings = { ...this.settings, ...partial };
    this.saveSettings();
    this.ui.syncSettings(this.settings);
    this.audio.setEnabled(this.settings.soundEnabled);
    this.cameraCtrl.setDistance(this.settings.cameraDistance);

    const spec = QUALITY_PRESETS[this.settings.quality];
    this.sky?.applyQuality(spec, this.settings.shadows, this.isSoftwareGl);
    this.world?.applyQuality(spec);
    this.adaptiveScale = 1.0;
    this.applyPixelRatio();

    const renderer = xb.core.renderer as unknown as THREE.WebGLRenderer;
    renderer.shadowMap.enabled = !this.isSoftwareGl && this.settings.shadows && spec.shadowsEnabled;
  }

  private setPhase(phase: GamePhase) {
    this.phase = phase;
    this.ui.setPhase(phase);
    if (phase === 'paused' || phase === 'ready') {
      this.input.clearHeld();
    }
  }

  private togglePause() {
    if (this.phase === 'playing') {
      this.setPhase('paused');
    } else if (this.phase === 'paused') {
      this.setPhase('playing');
    }
  }

  private startGame() {
    if (!this.trex || !this.world) return;
    this.audio.unlock();
    this.cameraCtrl.setDistance(this.settings.cameraDistance);
    this.cameraCtrl.snapBehind(this.trex.focusTarget, this.trex.yaw);
    this.setPhase('playing');
  }

  private restartGame() {
    if (!this.trex || !this.world) return;
    this.audio.unlock();
    this.trex.reset(this.world);
    this.discoveredZones = new Set(['clearing']);
    this.currentZoneName = 'Pine Clearing';
    this.input.setSprintToggled(false);
    this.cameraCtrl.snapBehind(this.trex.focusTarget, this.trex.yaw);
    this.setPhase('playing');
  }

  private async loadWorldPipeline() {
    this.setPhase('loading');
    try {
      const renderer = xb.core.renderer as unknown as THREE.WebGLRenderer;
      const scene = xb.core.scene;
      const cam = xb.core.camera as THREE.PerspectiveCamera;
      const spec = QUALITY_PRESETS[this.settings.quality];
      const maxAniso = Math.min(spec.anisotropy, renderer.capabilities.getMaxAnisotropy());

      // Dispose any previous attempt before retrying
      this.trex?.dispose();
      this.world?.dispose();
      this.sky?.dispose();
      this.textures?.dispose();
      this.trex = null;
      this.world = null;
      this.sky = null;
      this.textures = null;

      // Stage 1 & 2: Stream-download & parse both mandatory GLBs with real byte progress
      const assets = await this.assetLoader.downloadAndParse();

      // Stage 3: Build procedural PBR textures & golden-hour atmosphere
      this.assetLoader.markStage('materials', 'active', 83, 'Synthesizing PBR Maps & Atmosphere', 'Golden-hour sky, normal ripples & sun shafts');
      await new Promise((r) => setTimeout(r, 16));

      this.textures = createProceduralTextures(maxAniso);
      this.sky = new SkyAtmosphereSystem(scene, this.textures, this.isSoftwareGl);
      this.sky.bakeEnvironment(renderer);
      this.sky.applyQuality(spec, this.settings.shadows, this.isSoftwareGl);

      // Stage 4: Mount hero pine forest clearing & expand into 660m continuous wilderness
      this.assetLoader.markStage('world', 'active', 89, 'Building Open Wilderness World', 'Baking heightfields & GPU-instancing forest');
      await new Promise((r) => setTimeout(r, 16));

      this.world = new WildernessWorld(
        scene,
        assets.forestGltf.scene,
        this.textures,
        maxAniso,
        this.isSoftwareGl
      );
      this.world.applyQuality(spec);
      this.assetLoader.markStage('world', 'done', 93, 'Wilderness Ready', `${this.world.stats.forestConifers + this.world.stats.expandedTrees} conifers & birches`);

      // Stage 5: Mount animated T-Rex with real GLB clips
      this.trex = new TRexController(
        scene,
        assets.trexGltf.scene,
        assets.trexGltf.animations,
        this.textures,
        maxAniso,
        this.isSoftwareGl,
        (ev) => {
          this.audio.playFootstep(ev.intensity, ev.inWater);
          this.cameraCtrl.addShake(ev.intensity * 0.28);
        },
        () => {
          this.audio.playRoar();
          this.cameraCtrl.addShake(0.85);
          this.ui.flashRoar();
        }
      );
      this.trex.reset(this.world);
      this.cameraCtrl.snapBehind(this.trex.focusTarget, this.trex.yaw);
      this.assetLoader.markStage('materials', 'done', 96, 'PBR Materials Enhanced', `T-Rex ${this.trex.inspection.clips.length} clips active`);

      // Stage 6: Pre-warm GPU shaders (skip on software WebGL to prevent startup stall)
      this.assetLoader.markStage('shaders', 'active', 98, 'Pre-warming GPU Shaders', 'Compiling PBR lighting & shadow passes');
      if (!this.isSoftwareGl) {
        await new Promise((r) => setTimeout(r, 16));
        renderer.compile(scene, cam);
      }

      this.ui.setAssetInspection({
        forestMeshes: this.world.stats.forestMeshes,
        forestTriangles: this.world.stats.forestTriangles,
        forestConifers: this.world.stats.forestConifers,
        forestSize: this.world.stats.forestSize,
        trexTriangles: this.trex.inspection.triangles,
        trexBones: this.trex.inspection.bones,
        trexClips: this.trex.inspection.clips,
        trexSize: this.trex.inspection.size,
        expandedTrees: this.world.stats.expandedTrees,
        expandedProps: this.world.stats.expandedProps,
      });

      this.assetLoader.markStage('shaders', 'done', 100, 'Ready to Explore', 'Click Start Game to begin');
      this.setPhase('ready');
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      console.error('[TRexSurvivalGame] Load error:', err);
      this.ui.showError(msg);
      this.setPhase('error');
    }
  }

  private checkLandmarkZones() {
    if (!this.trex) return;
    let bestName = this.currentZoneName;
    for (const z of LANDMARK_ZONES) {
      const d = Math.hypot(this.trex.position.x - z.x, this.trex.position.z - z.z);
      if (d <= z.radius) {
        bestName = z.name;
        if (!this.discoveredZones.has(z.id)) {
          this.discoveredZones.add(z.id);
          this.ui.showZoneDiscovered(z.name);
        }
        break;
      }
    }
    this.currentZoneName = bestName;
  }

  update() {
    const now = performance.now() * 0.001;
    const rawDt = now - this.lastClockTime;
    this.lastClockTime = now;
    const dt = Math.max(0.001, Math.min(rawDt, 0.05));

    if (!this.trex || !this.world || !this.sky) return;

    const cam = xb.core.camera as THREE.PerspectiveCamera;
    const input = this.input.sample(dt);
    const gameplayActive = this.phase === 'playing';

    if (this.phase !== 'paused') {
      this.trex.update(dt, input, this.cameraCtrl.yaw, cam.position, this.world, gameplayActive);
      this.world.update(dt, this.trex.position);
      this.sky.update(dt, this.trex.position);
      this.audio.updateAmbience(this.trex.nearWater ? 1 : 0, false);
    } else {
      this.audio.updateAmbience(0, true);
    }

    const camMode =
      this.phase === 'playing' ? 'playing' : this.phase === 'paused' ? 'paused' : 'showcase';
    this.cameraCtrl.update(
      dt,
      cam,
      this.trex.focusTarget,
      this.trex.yaw,
      this.trex.currentSpeed,
      this.trex.isAttacking(),
      input,
      this.world,
      this.settings.invertY,
      camMode
    );

    // Track real FPS + adaptive resolution scaling on mid-range mobile GPUs
    this.fpsAccum += rawDt;
    this.fpsFrames++;
    if (this.fpsAccum >= 0.5) {
      this.displayedFps = Math.max(1, Math.round(this.fpsFrames / this.fpsAccum));
      this.fpsAccum = 0;
      this.fpsFrames = 0;
    }

    if (this.settings.adaptiveResolution && this.phase === 'playing' && !this.isSoftwareGl) {
      this.adaptiveAccum += rawDt;
      if (this.adaptiveAccum >= 2.0) {
        this.adaptiveAccum = 0;
        if (this.displayedFps < 34 && this.adaptiveScale > 0.72) {
          this.adaptiveScale = Math.max(0.72, this.adaptiveScale - 0.1);
          this.applyPixelRatio();
        } else if (this.displayedFps > 54 && this.adaptiveScale < 1.0) {
          this.adaptiveScale = Math.min(1.0, this.adaptiveScale + 0.08);
          this.applyPixelRatio();
        }
      }
    }

    // Throttled HUD updates for zero layout thrashing
    this.hudUpdateAccum += dt;
    if (this.hudUpdateAccum >= 0.08 && this.phase === 'playing') {
      this.hudUpdateAccum = 0;
      this.checkLandmarkZones();
      const headingDeg = (-this.trex.yaw * 180) / Math.PI;
      this.ui.updateHud({
        zoneName: this.currentZoneName,
        headingDeg,
        stamina: this.trex.stamina,
        speedKmh: this.trex.currentSpeed * 3.6,
        stateLabel: this.trex.stateLabel,
        distanceKm: this.trex.totalDistance / 1000,
        zonesFound: this.discoveredZones.size,
        totalZones: LANDMARK_ZONES.length,
        fps: this.displayedFps,
        isRunning: this.trex.stateLabel === 'RUN',
        attackCooldownPct: this.trex.getAttackCooldownPct(),
        nearWater: this.trex.nearWater,
      });
    }
  }

  dispose() {
    this.assetLoader.abort();
    this.input.dispose();
    this.audio.dispose();
    this.trex?.dispose();
    this.world?.dispose();
    this.sky?.dispose();
    this.textures?.dispose();
  }
}

document.addEventListener('DOMContentLoaded', () => {
  const options = new xb.Options();
  options.enableVR();
  options.xrButton.enabled = false;
  options.xrButton.alwaysAutostartSimulator = true;
  options.simulator.simulatorSettingsPanel.enabled = false;
  options.simulator.instructions.enabled = false;
  options.simulator.instructions.overlayEnabled = false;
  options.simulator.handPosePanel.enabled = false;
  options.simulator.renderToRenderTexture = false;
  options.simulator.deviceCamera.enabled = false;
  options.simulator.physics.enabled = false;
  options.simulator.defaultMode = xb.SimulatorMode.USER;

  xb.add(new TRexSurvivalGame());
  void xb.init(options);
});
