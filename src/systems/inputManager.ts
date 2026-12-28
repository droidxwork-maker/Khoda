import type { InputState } from '../types';

export interface JoystickCallbacks {
  onJoystickMove: (nx: number, ny: number, active: boolean) => void;
  onRunToggleChange: (active: boolean) => void;
  onPauseToggle: () => void;
  onMuteToggle: () => void;
}

/**
 * Unified mobile multi-touch + desktop keyboard/mouse input manager.
 * Prevents browser scroll/zoom conflicts and keeps joystick and camera orbit completely independent.
 */
export class InputManager {
  private keys = new Set<string>();
  private joyPointerId: number | null = null;
  private joyOriginX = 0;
  private joyOriginY = 0;
  private joyX = 0;
  private joyY = 0;
  private readonly joyMaxRadius = 46;

  private lookPointerId: number | null = null;
  private lookLastX = 0;
  private lookLastY = 0;
  private pendingLookX = 0;
  private pendingLookY = 0;
  private pendingZoom = 0;
  private mouseDragging = false;

  private activeTouches = new Map<number, { x: number; y: number }>();
  private lastPinchDist = 0;

  private sprintToggled = false;
  private attackQueued = false;
  private disposed = false;

  private leftZone: HTMLElement | null = null;
  private rightZone: HTMLElement | null = null;
  private onPauseToggle?: () => void;
  private onMuteToggle?: () => void;
  private onJoystickVisual?: (nx: number, ny: number, active: boolean) => void;
  private onRunVisual?: (active: boolean) => void;

  private boundKeyDown: (e: KeyboardEvent) => void;
  private boundKeyUp: (e: KeyboardEvent) => void;
  private boundBlur: () => void;
  private boundWheel: (e: WheelEvent) => void;

  constructor(callbacks?: Partial<JoystickCallbacks>) {
    this.onJoystickVisual = callbacks?.onJoystickMove;
    this.onRunVisual = callbacks?.onRunToggleChange;
    this.onPauseToggle = callbacks?.onPauseToggle;
    this.onMuteToggle = callbacks?.onMuteToggle;

    this.boundKeyDown = (e) => this.handleKeyDown(e);
    this.boundKeyUp = (e) => this.handleKeyUp(e);
    this.boundBlur = () => this.clearHeld();
    this.boundWheel = (e) => this.handleWheel(e);

    window.addEventListener('keydown', this.boundKeyDown, { passive: false });
    window.addEventListener('keyup', this.boundKeyUp);
    window.addEventListener('blur', this.boundBlur);
    window.addEventListener('wheel', this.boundWheel, { passive: false });
  }

  attachTouchZones(leftZone: HTMLElement, rightZone: HTMLElement) {
    this.leftZone = leftZone;
    this.rightZone = rightZone;

    // Left virtual joystick zone (multi-touch pointer safe)
    leftZone.addEventListener('pointerdown', this.onJoyDown);
    leftZone.addEventListener('pointermove', this.onJoyMove);
    leftZone.addEventListener('pointerup', this.onJoyUp);
    leftZone.addEventListener('pointercancel', this.onJoyUp);

    // Right camera orbit & pinch-to-zoom zone
    rightZone.addEventListener('pointerdown', this.onLookDown);
    rightZone.addEventListener('pointermove', this.onLookMove);
    rightZone.addEventListener('pointerup', this.onLookUp);
    rightZone.addEventListener('pointercancel', this.onLookUp);
    rightZone.addEventListener('contextmenu', (e) => e.preventDefault());
  }

  toggleSprint(): boolean {
    this.sprintToggled = !this.sprintToggled;
    this.onRunVisual?.(this.sprintToggled);
    return this.sprintToggled;
  }

  setSprintToggled(v: boolean) {
    this.sprintToggled = v;
    this.onRunVisual?.(v);
  }

  triggerAttack() {
    this.attackQueued = true;
  }

  private onJoyDown = (e: PointerEvent) => {
    e.preventDefault();
    if (this.joyPointerId !== null) return;
    this.joyPointerId = e.pointerId;
    this.leftZone?.setPointerCapture(e.pointerId);
    const rect = this.leftZone?.getBoundingClientRect();
    // Anchor joystick center cleanly where thumb touches (clamped slightly inside zone)
    this.joyOriginX = e.clientX;
    this.joyOriginY = e.clientY;
    if (rect) {
      this.joyOriginX = Math.max(rect.left + 44, Math.min(rect.right - 44, e.clientX));
      this.joyOriginY = Math.max(rect.top + 44, Math.min(rect.bottom - 44, e.clientY));
    }
    this.joyX = 0;
    this.joyY = 0;
    this.onJoystickVisual?.(0, 0, true);
  };

  private onJoyMove = (e: PointerEvent) => {
    if (e.pointerId !== this.joyPointerId) return;
    e.preventDefault();
    const dx = e.clientX - this.joyOriginX;
    const dy = e.clientY - this.joyOriginY;
    const dist = Math.hypot(dx, dy);
    const clamped = Math.min(dist, this.joyMaxRadius);
    const angle = Math.atan2(dy, dx);
    const nx = dist > 2 ? (Math.cos(angle) * clamped) / this.joyMaxRadius : 0;
    const ny = dist > 2 ? (Math.sin(angle) * clamped) / this.joyMaxRadius : 0;
    this.joyX = nx;
    this.joyY = -ny; // screen up = forward (+1)
    this.onJoystickVisual?.(nx, ny, true);
  };

  private onJoyUp = (e: PointerEvent) => {
    if (e.pointerId !== this.joyPointerId) return;
    this.joyPointerId = null;
    this.joyX = 0;
    this.joyY = 0;
    this.onJoystickVisual?.(0, 0, false);
  };

  private onLookDown = (e: PointerEvent) => {
    e.preventDefault();
    this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    this.rightZone?.setPointerCapture(e.pointerId);

    if (this.activeTouches.size === 2) {
      const pts = Array.from(this.activeTouches.values());
      this.lastPinchDist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      this.lookPointerId = null;
      return;
    }

    if (this.lookPointerId === null) {
      this.lookPointerId = e.pointerId;
      this.lookLastX = e.clientX;
      this.lookLastY = e.clientY;
      this.mouseDragging = e.pointerType === 'mouse';
    }
  };

  private onLookMove = (e: PointerEvent) => {
    if (this.activeTouches.has(e.pointerId)) {
      this.activeTouches.set(e.pointerId, { x: e.clientX, y: e.clientY });
    }
    if (this.activeTouches.size === 2) {
      e.preventDefault();
      const pts = Array.from(this.activeTouches.values());
      const dist = Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y);
      if (this.lastPinchDist > 0) {
        this.pendingZoom += (this.lastPinchDist - dist) * 0.055;
      }
      this.lastPinchDist = dist;
      return;
    }

    if (e.pointerId !== this.lookPointerId) return;
    if (e.pointerType === 'mouse' && !this.mouseDragging) return;
    e.preventDefault();
    const dx = e.clientX - this.lookLastX;
    const dy = e.clientY - this.lookLastY;
    this.lookLastX = e.clientX;
    this.lookLastY = e.clientY;
    this.pendingLookX += dx;
    this.pendingLookY += dy;
  };

  private onLookUp = (e: PointerEvent) => {
    this.activeTouches.delete(e.pointerId);
    if (this.activeTouches.size < 2) this.lastPinchDist = 0;
    if (e.pointerId === this.lookPointerId) {
      this.lookPointerId = null;
      this.mouseDragging = false;
    }
  };

  private handleWheel(e: WheelEvent) {
    if (this.disposed) return;
    this.pendingZoom += Math.sign(e.deltaY) * 1.15;
  }

  private handleKeyDown(e: KeyboardEvent) {
    if (e.code === 'Escape' || e.code === 'KeyP') {
      this.onPauseToggle?.();
      return;
    }
    if (e.code === 'KeyM') {
      this.onMuteToggle?.();
      return;
    }
    if (e.code === 'Space') {
      e.preventDefault();
      if (!e.repeat) this.attackQueued = true;
    }
    this.keys.add(e.code);
  }

  private handleKeyUp(e: KeyboardEvent) {
    this.keys.delete(e.code);
  }

  clearHeld() {
    this.keys.clear();
    this.joyPointerId = null;
    this.joyX = 0;
    this.joyY = 0;
    this.lookPointerId = null;
    this.mouseDragging = false;
    this.activeTouches.clear();
    this.onJoystickVisual?.(0, 0, false);
  }

  sample(dt: number): InputState {
    let kbX = 0;
    let kbY = 0;
    if (this.keys.has('KeyW')) kbY += 1;
    if (this.keys.has('KeyS')) kbY -= 1;
    if (this.keys.has('KeyD')) kbX += 1;
    if (this.keys.has('KeyA')) kbX -= 1;

    // Arrow keys also rotate camera cleanly on desktop
    let arrowLookX = 0;
    let arrowLookY = 0;
    if (this.keys.has('ArrowLeft')) arrowLookX -= 220 * dt;
    if (this.keys.has('ArrowRight')) arrowLookX += 220 * dt;
    if (this.keys.has('ArrowUp')) arrowLookY -= 140 * dt;
    if (this.keys.has('ArrowDown')) arrowLookY += 140 * dt;

    const moveX = Math.abs(this.joyX) > 0.05 ? this.joyX : kbX;
    const moveY = Math.abs(this.joyY) > 0.05 ? this.joyY : kbY;
    const sprintHeld = this.keys.has('ShiftLeft') || this.keys.has('ShiftRight');

    const state: InputState = {
      moveX,
      moveY,
      lookDeltaX: this.pendingLookX + arrowLookX,
      lookDeltaY: this.pendingLookY + arrowLookY,
      zoomDelta: this.pendingZoom,
      sprintHeld,
      sprintToggled: this.sprintToggled,
      attackQueued: this.attackQueued,
    };

    this.pendingLookX = 0;
    this.pendingLookY = 0;
    this.pendingZoom = 0;
    this.attackQueued = false;
    return state;
  }

  dispose() {
    this.disposed = true;
    window.removeEventListener('keydown', this.boundKeyDown);
    window.removeEventListener('keyup', this.boundKeyUp);
    window.removeEventListener('blur', this.boundBlur);
    window.removeEventListener('wheel', this.boundWheel);
    if (this.leftZone) {
      this.leftZone.removeEventListener('pointerdown', this.onJoyDown);
      this.leftZone.removeEventListener('pointermove', this.onJoyMove);
      this.leftZone.removeEventListener('pointerup', this.onJoyUp);
      this.leftZone.removeEventListener('pointercancel', this.onJoyUp);
    }
    if (this.rightZone) {
      this.rightZone.removeEventListener('pointerdown', this.onLookDown);
      this.rightZone.removeEventListener('pointermove', this.onLookMove);
      this.rightZone.removeEventListener('pointerup', this.onLookUp);
      this.rightZone.removeEventListener('pointercancel', this.onLookUp);
    }
  }
}
