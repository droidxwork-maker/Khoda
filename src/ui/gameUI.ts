import { CAMERA_CFG, QUALITY_PRESETS } from '../constants';
import type {
  AssetInspection,
  GamePhase,
  GameSettings,
  HudSnapshot,
  LoadingProgress,
  QualityPreset,
} from '../types';

export interface GameUICallbacks {
  onStartGame: () => void;
  onRetryLoad: () => void;
  onPauseToggle: () => void;
  onResume: () => void;
  onRestart: () => void;
  onRunToggle: () => void;
  onAttackPress: () => void;
  onSettingChange: (partial: Partial<GameSettings>) => void;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];

export class GameUI {
  public readonly leftTouchZone: HTMLDivElement;
  public readonly rightTouchZone: HTMLDivElement;

  private root: HTMLElement;
  private loadingScreen: HTMLElement;
  private loadingPanel: HTMLElement;
  private stageLabelEl: HTMLElement;
  private pctEl: HTMLElement;
  private progressFillEl: HTMLElement;
  private detailEl: HTMLElement;
  private stageStepsEl: HTMLElement;
  private errorBoxEl: HTMLElement;
  private errorMsgEl: HTMLElement;
  private startBtnEl: HTMLButtonElement;
  private controlsHintEl: HTMLElement;
  private assetBadgeEl: HTMLElement;

  private hudLayer: HTMLElement;
  private speedLinesEl: HTMLElement;
  private roarFlashEl: HTMLElement;
  private zoneNameEl: HTMLElement;
  private zoneHeadingEl: HTMLElement;
  private compassEl: HTMLElement;
  private staminaFillEl: HTMLElement;
  private distStatEl: HTMLElement;
  private zonesStatEl: HTMLElement;
  private speedStatEl: HTMLElement;
  private fpsChipEl: HTMLElement;
  private muteBtnEl: HTMLButtonElement;
  private joyBaseEl: HTMLElement;
  private joyKnobEl: HTMLElement;
  private runBtnEl: HTMLButtonElement;
  private attackBtnEl: HTMLButtonElement;
  private zoneToastEl: HTMLElement;
  private zoneToastNameEl: HTMLElement;
  private toastTimer = 0;

  private modalEl: HTMLElement;
  private modalFpsEl: HTMLElement;
  private modalAssetEl: HTMLElement;
  private presetBtns = new Map<QualityPreset, HTMLButtonElement>();
  private adaptiveToggleEl: HTMLButtonElement;
  private shadowsToggleEl: HTMLButtonElement;
  private soundToggleEl: HTMLButtonElement;
  private invertYToggleEl: HTMLButtonElement;
  private camSliderEl: HTMLInputElement;
  private camValEl: HTMLElement;

  private lastStageKey = '';
  private inspectionText = '';

  constructor(private readonly callbacks: GameUICallbacks, initialSettings: GameSettings) {
    this.root = document.getElementById('game-ui')!;
    this.root.innerHTML = /* html */ `
      <div class="fx-vignette"></div>
      <div class="fx-speed-lines" data-el="speedLines"></div>
      <div class="fx-roar-flash" data-el="roarFlash"></div>

      <!-- Full-screen Cinematic Loading & Title Overlay -->
      <section class="loading-screen" data-el="loadingScreen">
        <div class="title-header">
          <div class="title-lockup">
            <div class="title-eyebrow">Cretaceous Open Wilderness</div>
            <h1 class="title-main">T-REX<span>Wilderness Survival</span></h1>
            <p class="title-subtitle">
              Step into a sunlit prehistoric pine forest as a full-scale animated Tyrannosaurus Rex.
            </p>
          </div>
          <div class="asset-badge hidden" data-el="assetBadge"></div>
        </div>

        <div class="loading-bottom">
          <div class="loading-panel" data-el="loadingPanel">
            <div class="loading-meta">
              <div class="loading-stage-label" data-el="stageLabel">Initializing Engine</div>
              <div class="loading-pct tabular" data-el="pct">0%</div>
            </div>
            <div class="progress-track">
              <div class="progress-fill" data-el="progressFill"></div>
            </div>
            <div class="loading-detail">
              <span data-el="detail">Connecting to assets…</span>
              <span class="tabular">GLB PBR Pipeline</span>
            </div>
            <div class="stage-steps" data-el="stageSteps"></div>
          </div>

          <div class="error-box hidden" data-el="errorBox">
            <div class="error-title">Asset Loading Failed</div>
            <div class="error-msg" data-el="errorMsg"></div>
            <button class="start-cta" data-el="retryBtn">Retry Load</button>
          </div>

          <button class="start-cta hidden" data-el="startBtn">Start Game</button>
          <div class="controls-hint hidden" data-el="controlsHint">
            Touch Joystick Move · Drag Right Look · Run &amp; Roar · WASD / Shift / Space on Desktop
          </div>
        </div>
      </section>

      <!-- Minimal Unobstructed Gameplay HUD -->
      <section class="hud-layer hidden" data-el="hudLayer">
        <div class="hud-top">
          <div class="hud-status">
            <div class="zone-pill">
              <span class="zone-heading tabular" data-el="zoneHeading">NW</span>
              <span data-el="zoneName">Pine Clearing</span>
            </div>
            <div class="vitals-row">
              <span class="vital-label">Stamina</span>
              <div class="stamina-bar">
                <div class="stamina-fill" data-el="staminaFill"></div>
              </div>
            </div>
            <div class="hud-stats tabular">
              <span><strong data-el="speedStat">0</strong> km/h</span>
              <span><strong data-el="distStat">0.00</strong> km</span>
              <span>Zones <strong data-el="zonesStat">1/7</strong></span>
            </div>
          </div>

          <div class="compass-wrap">
            <div class="compass-strip" data-el="compass"></div>
          </div>

          <div class="hud-actions-top">
            <div class="fps-chip tabular" data-el="fpsChip">60 FPS</div>
            <button class="icon-btn" data-el="muteBtn" aria-label="Toggle Audio" title="Mute / Unmute">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
                <polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon>
                <path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path>
                <path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path>
              </svg>
            </button>
            <button class="icon-btn" data-el="pauseBtn" aria-label="Pause & Settings" title="Pause">
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round">
                <line x1="8" y1="5" x2="8" y2="19"></line>
                <line x1="16" y1="5" x2="16" y2="19"></line>
              </svg>
            </button>
          </div>
        </div>

        <div class="zone-toast" data-el="zoneToast">
          <div class="zone-toast-sub">Discovered Region</div>
          <div class="zone-toast-name" data-el="zoneToastName"></div>
        </div>

        <!-- Touch Zones -->
        <div class="touch-zone-left" data-el="leftZone"></div>
        <div class="touch-zone-right" data-el="rightZone"></div>

        <!-- Visual Virtual Joystick -->
        <div class="joystick-base" data-el="joyBase">
          <div class="joystick-ring"></div>
          <div class="joystick-knob" data-el="joyKnob"></div>
        </div>

        <!-- Mobile Action Thumb Buttons -->
        <div class="action-pad">
          <button class="action-btn btn-run" data-el="runBtn" aria-label="Toggle Sprint">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
            </svg>
            <span>Run</span>
          </button>
          <button class="action-btn btn-attack" data-el="attackBtn" aria-label="Roar and Attack">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
              <path d="M4 15s1-1 4-1 5 2 8 2 4-1 4-1V3s-1 1-4 1-5-2-8-2-4 1-4 1z" opacity="0"></path>
              <path d="M12 3c-2.5 0-5 2-6 5l-1 3 3 1 1-2c1 0 2 1 3 2 1-1 2-2 3-2l1 2 3-1-1-3c-1-3-3.5-5-6-5z"></path>
              <path d="M7 15l2 5 3-3 3 3 2-5"></path>
            </svg>
            <span>Attack</span>
          </button>
        </div>

        <div class="hud-bottom-hint">
          WASD Move · Shift Sprint · Space Roar/Attack · Drag Look · Scroll Zoom · Esc Pause
        </div>
      </section>

      <!-- Pause Menu & Graphics Settings -->
      <section class="modal-overlay hidden" data-el="modal">
        <div class="modal-card">
          <div class="modal-header">
            <h2 class="modal-title">Paused</h2>
            <button class="modal-close" data-el="closeModal" aria-label="Resume">&times;</button>
          </div>
          <div class="modal-actions">
            <button class="modal-btn primary" data-el="resumeBtn">Resume</button>
            <button class="modal-btn" data-el="restartBtn">Restart</button>
          </div>

          <div class="settings-section-title">Graphics Preset</div>
          <div class="preset-grid" data-el="presetGrid"></div>

          <div class="settings-section-title">Rendering &amp; Controls</div>
          <div class="setting-row">
            <span>Adaptive Resolution</span>
            <button class="toggle-btn" data-el="adaptiveToggle">Off</button>
          </div>
          <div class="setting-row">
            <span>Dynamic Shadows</span>
            <button class="toggle-btn" data-el="shadowsToggle">On</button>
          </div>
          <div class="setting-row">
            <span>Camera Distance <strong class="tabular" data-el="camVal">15.5m</strong></span>
            <input
              type="range"
              min="${CAMERA_CFG.minDistance}"
              max="${CAMERA_CFG.maxDistance}"
              step="0.5"
              value="${initialSettings.cameraDistance}"
              data-el="camSlider"
            />
          </div>
          <div class="setting-row">
            <span>Audio &amp; Ambience</span>
            <button class="toggle-btn" data-el="soundToggle">On</button>
          </div>
          <div class="setting-row">
            <span>Invert Camera Y</span>
            <button class="toggle-btn" data-el="invertYToggle">Off</button>
          </div>

          <div class="modal-footer-stats tabular">
            <span data-el="modalFps">FPS: --</span>
            <span data-el="modalAsset"></span>
          </div>
        </div>
      </section>
    `;

    const q = <T extends HTMLElement>(name: string) =>
      this.root.querySelector(`[data-el="${name}"]`) as T;

    this.speedLinesEl = q('speedLines');
    this.roarFlashEl = q('roarFlash');
    this.loadingScreen = q('loadingScreen');
    this.loadingPanel = q('loadingPanel');
    this.stageLabelEl = q('stageLabel');
    this.pctEl = q('pct');
    this.progressFillEl = q('progressFill');
    this.detailEl = q('detail');
    this.stageStepsEl = q('stageSteps');
    this.errorBoxEl = q('errorBox');
    this.errorMsgEl = q('errorMsg');
    this.startBtnEl = q('startBtn');
    this.controlsHintEl = q('controlsHint');
    this.assetBadgeEl = q('assetBadge');

    this.hudLayer = q('hudLayer');
    this.zoneNameEl = q('zoneName');
    this.zoneHeadingEl = q('zoneHeading');
    this.compassEl = q('compass');
    this.staminaFillEl = q('staminaFill');
    this.distStatEl = q('distStat');
    this.zonesStatEl = q('zonesStat');
    this.speedStatEl = q('speedStat');
    this.fpsChipEl = q('fpsChip');
    this.muteBtnEl = q('muteBtn');
    this.leftTouchZone = q('leftZone');
    this.rightTouchZone = q('rightZone');
    this.joyBaseEl = q('joyBase');
    this.joyKnobEl = q('joyKnob');
    this.runBtnEl = q('runBtn');
    this.attackBtnEl = q('attackBtn');
    this.zoneToastEl = q('zoneToast');
    this.zoneToastNameEl = q('zoneToastName');

    this.modalEl = q('modal');
    this.modalFpsEl = q('modalFps');
    this.modalAssetEl = q('modalAsset');
    this.adaptiveToggleEl = q('adaptiveToggle');
    this.shadowsToggleEl = q('shadowsToggle');
    this.soundToggleEl = q('soundToggle');
    this.invertYToggleEl = q('invertYToggle');
    this.camSliderEl = q('camSlider');
    this.camValEl = q('camVal');

    // Build graphics preset buttons
    const presetGrid = q('presetGrid');
    (['low', 'medium', 'high', 'ultra'] as QualityPreset[]).forEach((presetId) => {
      const btn = document.createElement('button');
      btn.className = 'preset-btn';
      btn.textContent = QUALITY_PRESETS[presetId].label;
      btn.addEventListener('click', () => this.callbacks.onSettingChange({ quality: presetId }));
      presetGrid.appendChild(btn);
      this.presetBtns.set(presetId, btn);
    });

    // Wire actions
    this.startBtnEl.addEventListener('click', () => this.callbacks.onStartGame());
    q('retryBtn').addEventListener('click', () => this.callbacks.onRetryLoad());
    q('pauseBtn').addEventListener('click', () => this.callbacks.onPauseToggle());
    q('closeModal').addEventListener('click', () => this.callbacks.onResume());
    q('resumeBtn').addEventListener('click', () => this.callbacks.onResume());
    q('restartBtn').addEventListener('click', () => this.callbacks.onRestart());
    this.muteBtnEl.addEventListener('click', () => {
      this.callbacks.onSettingChange({ soundEnabled: !this.soundToggleEl.classList.contains('on') });
    });

    this.runBtnEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onRunToggle();
    });
    this.attackBtnEl.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      this.callbacks.onAttackPress();
      this.attackBtnEl.classList.add('pressed');
      window.setTimeout(() => this.attackBtnEl.classList.remove('pressed'), 160);
    });

    this.adaptiveToggleEl.addEventListener('click', () => {
      this.callbacks.onSettingChange({
        adaptiveResolution: !this.adaptiveToggleEl.classList.contains('on'),
      });
    });
    this.shadowsToggleEl.addEventListener('click', () => {
      this.callbacks.onSettingChange({
        shadows: !this.shadowsToggleEl.classList.contains('on'),
      });
    });
    this.soundToggleEl.addEventListener('click', () => {
      this.callbacks.onSettingChange({
        soundEnabled: !this.soundToggleEl.classList.contains('on'),
      });
    });
    this.invertYToggleEl.addEventListener('click', () => {
      this.callbacks.onSettingChange({
        invertY: !this.invertYToggleEl.classList.contains('on'),
      });
    });
    this.camSliderEl.addEventListener('input', () => {
      const val = parseFloat(this.camSliderEl.value);
      this.camValEl.textContent = `${val.toFixed(1)}m`;
      this.callbacks.onSettingChange({ cameraDistance: val });
    });

    this.syncSettings(initialSettings);
  }

  updateLoadingProgress(progress: LoadingProgress) {
    this.errorBoxEl.classList.add('hidden');
    this.loadingPanel.classList.remove('hidden');
    this.stageLabelEl.textContent = progress.stageLabel;
    this.pctEl.textContent = `${Math.round(progress.percent)}%`;
    this.progressFillEl.style.width = `${progress.percent.toFixed(1)}%`;
    this.detailEl.textContent = progress.detailText;

    const stageKey = progress.stages.map((s) => `${s.id}:${s.status}`).join('|');
    if (stageKey !== this.lastStageKey) {
      this.lastStageKey = stageKey;
      this.stageStepsEl.innerHTML = progress.stages
        .map(
          (s) =>
            `<div class="stage-step ${s.status}"><span class="stage-dot"></span><span>${s.label}</span></div>`
        )
        .join('');
    }
  }

  showError(message: string) {
    this.loadingPanel.classList.add('hidden');
    this.startBtnEl.classList.add('hidden');
    this.controlsHintEl.classList.add('hidden');
    this.errorBoxEl.classList.remove('hidden');
    this.errorMsgEl.textContent = message;
  }

  setAssetInspection(info: AssetInspection) {
    const totalTris = info.forestTriangles + info.trexTriangles;
    this.inspectionText = `${(totalTris / 1000).toFixed(0)}k tris · ${info.trexBones} bones · ${info.trexClips.length} clips`;
    this.assetBadgeEl.innerHTML = `
      <div><strong>T-Rex</strong> ${info.trexSize[2]}m · ${info.trexBones} bones · ${info.trexClips.length} clips</div>
      <div><strong>Forest</strong> ${info.forestConifers + info.expandedTrees} trees · ${(info.forestSize[0]).toFixed(0)}m+ open world</div>
    `;
    this.assetBadgeEl.classList.remove('hidden');
    this.modalAssetEl.textContent = this.inspectionText;
  }

  setPhase(phase: GamePhase) {
    if (phase === 'loading') {
      this.loadingScreen.classList.remove('fade-out', 'showcase-mode');
      this.hudLayer.classList.add('hidden');
      this.modalEl.classList.add('hidden');
      this.startBtnEl.classList.add('hidden');
      this.controlsHintEl.classList.add('hidden');
    } else if (phase === 'ready') {
      this.loadingScreen.classList.remove('fade-out');
      this.loadingScreen.classList.add('showcase-mode');
      this.loadingPanel.classList.add('hidden');
      this.errorBoxEl.classList.add('hidden');
      this.startBtnEl.classList.remove('hidden');
      this.controlsHintEl.classList.remove('hidden');
      this.hudLayer.classList.add('hidden');
      this.modalEl.classList.add('hidden');
    } else if (phase === 'playing') {
      this.loadingScreen.classList.add('fade-out');
      this.hudLayer.classList.remove('hidden');
      this.modalEl.classList.add('hidden');
    } else if (phase === 'paused') {
      this.loadingScreen.classList.add('fade-out');
      this.hudLayer.classList.remove('hidden');
      this.modalEl.classList.remove('hidden');
    } else if (phase === 'error') {
      this.loadingScreen.classList.remove('fade-out', 'showcase-mode');
      this.hudLayer.classList.add('hidden');
      this.modalEl.classList.add('hidden');
    }
  }

  syncSettings(s: GameSettings) {
    this.presetBtns.forEach((btn, id) => {
      btn.classList.toggle('active', id === s.quality);
    });
    const setToggle = (el: HTMLButtonElement, on: boolean) => {
      el.classList.toggle('on', on);
      el.textContent = on ? 'On' : 'Off';
    };
    setToggle(this.adaptiveToggleEl, s.adaptiveResolution);
    setToggle(this.shadowsToggleEl, s.shadows);
    setToggle(this.soundToggleEl, s.soundEnabled);
    setToggle(this.invertYToggleEl, s.invertY);
    this.camSliderEl.value = String(s.cameraDistance);
    this.camValEl.textContent = `${s.cameraDistance.toFixed(1)}m`;

    // Update mute icon SVG
    this.muteBtnEl.innerHTML = s.soundEnabled
      ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><path d="M15.54 8.46a5 5 0 0 1 0 7.07"></path><path d="M19.07 4.93a10 10 0 0 1 0 14.14"></path></svg>`
      : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polygon points="11 5 6 9 2 9 2 15 6 15 11 19 11 5"></polygon><line x1="23" y1="9" x2="17" y2="15"></line><line x1="17" y1="9" x2="23" y2="15"></line></svg>`;
  }

  updateJoystickVisual(nx: number, ny: number, active: boolean) {
    this.joyBaseEl.classList.toggle('active', active);
    const maxPx = 30;
    this.joyKnobEl.style.transform = `translate(${(nx * maxPx).toFixed(1)}px, ${(ny * maxPx).toFixed(1)}px)`;
  }

  setRunButtonActive(active: boolean) {
    this.runBtnEl.classList.toggle('active', active);
  }

  flashRoar() {
    this.roarFlashEl.style.opacity = '1';
    window.setTimeout(() => {
      this.roarFlashEl.style.opacity = '0';
    }, 260);
  }

  showZoneDiscovered(name: string) {
    this.zoneToastNameEl.textContent = name;
    this.zoneToastEl.classList.add('show');
    if (this.toastTimer) window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => {
      this.zoneToastEl.classList.remove('show');
    }, 3200);
  }

  updateHud(snap: HudSnapshot) {
    this.zoneNameEl.textContent = snap.zoneName;
    const deg = ((snap.headingDeg % 360) + 360) % 360;
    const idx = Math.round(deg / 45) % 8;
    const prevIdx = (idx + 7) % 8;
    const nextIdx = (idx + 1) % 8;
    this.zoneHeadingEl.textContent = CARDINALS[idx];
    this.compassEl.innerHTML = `<span>${CARDINALS[prevIdx]}</span><span class="cardinal-active">${CARDINALS[idx]}</span><span>${CARDINALS[nextIdx]}</span>`;

    this.staminaFillEl.style.width = `${Math.max(0, Math.min(100, snap.stamina)).toFixed(0)}%`;
    this.staminaFillEl.classList.toggle('low', snap.stamina < 25);

    this.speedStatEl.textContent = String(Math.round(snap.speedKmh));
    this.distStatEl.textContent = snap.distanceKm.toFixed(2);
    this.zonesStatEl.textContent = `${snap.zonesFound}/${snap.totalZones}`;
    this.fpsChipEl.textContent = `${snap.fps} FPS`;
    this.modalFpsEl.textContent = `FPS: ${snap.fps}`;

    // Sprint subtle motion-feel edge highlight
    this.speedLinesEl.style.opacity = snap.stateLabel === 'RUN' ? '0.78' : '0';

    // Attack cooldown visual
    this.attackBtnEl.classList.toggle('cooldown', snap.attackCooldownPct > 0.01);
  }
}
