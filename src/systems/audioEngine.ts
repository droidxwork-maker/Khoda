/**
 * Procedural Web Audio synthesizer for prehistoric forest ambience,
 * heavy T-Rex footsteps, river babble, and thunderous roar/attack.
 * Zero external audio files required.
 */
export class GameAudioEngine {
  private ctx: AudioContext | null = null;
  private masterGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private riverGain: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private enabled = true;
  private started = false;
  private lastFootstepTime = 0;

  setEnabled(enabled: boolean) {
    this.enabled = enabled;
    if (this.masterGain && this.ctx) {
      this.masterGain.gain.setTargetAtTime(enabled ? 0.8 : 0.0, this.ctx.currentTime, 0.08);
    }
  }

  unlock() {
    if (this.started) {
      if (this.ctx?.state === 'suspended') {
        void this.ctx.resume();
      }
      return;
    }

    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;

      this.ctx = new AudioCtx();
      this.masterGain = this.ctx.createGain();
      this.masterGain.gain.value = this.enabled ? 0.8 : 0;
      this.masterGain.connect(this.ctx.destination);

      // 3-second seamless pink-ish noise buffer
      const sampleRate = this.ctx.sampleRate;
      const len = sampleRate * 3;
      this.noiseBuffer = this.ctx.createBuffer(1, len, sampleRate);
      const data = this.noiseBuffer.getChannelData(0);
      let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
      for (let i = 0; i < len; i++) {
        const white = Math.random() * 2 - 1;
        b0 = 0.99886 * b0 + white * 0.0555179;
        b1 = 0.99332 * b1 + white * 0.0750759;
        b2 = 0.96900 * b2 + white * 0.1538520;
        b3 = 0.86650 * b3 + white * 0.3104856;
        b4 = 0.55000 * b4 + white * 0.5329522;
        b5 = -0.7616 * b5 - white * 0.0168980;
        data[i] = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.09;
        b6 = white * 0.115926;
      }

      // Forest wind through pines
      const windSrc = this.ctx.createBufferSource();
      windSrc.buffer = this.noiseBuffer;
      windSrc.loop = true;

      const windFilter = this.ctx.createBiquadFilter();
      windFilter.type = 'bandpass';
      windFilter.frequency.value = 340;
      windFilter.Q.value = 0.8;

      const windLfo = this.ctx.createOscillator();
      windLfo.frequency.value = 0.11;
      const windLfoGain = this.ctx.createGain();
      windLfoGain.gain.value = 140;
      windLfo.connect(windLfoGain);
      windLfoGain.connect(windFilter.frequency);
      windLfo.start();

      this.windGain = this.ctx.createGain();
      this.windGain.gain.value = 0.18;
      windSrc.connect(windFilter);
      windFilter.connect(this.windGain);
      this.windGain.connect(this.masterGain);
      windSrc.start();

      // River stream shimmer (modulated by proximity)
      const riverSrc = this.ctx.createBufferSource();
      riverSrc.buffer = this.noiseBuffer;
      riverSrc.loop = true;

      const riverFilter = this.ctx.createBiquadFilter();
      riverFilter.type = 'bandpass';
      riverFilter.frequency.value = 1150;
      riverFilter.Q.value = 0.6;

      this.riverGain = this.ctx.createGain();
      this.riverGain.gain.value = 0.0;
      riverSrc.connect(riverFilter);
      riverFilter.connect(this.riverGain);
      this.riverGain.connect(this.masterGain);
      riverSrc.start();

      this.started = true;
    } catch {
      // Gracefully ignore audio errors on restricted devices
    }
  }

  updateAmbience(nearWaterFactor: number, isPaused: boolean) {
    if (!this.ctx || !this.windGain || !this.riverGain) return;
    const now = this.ctx.currentTime;
    const targetWind = isPaused ? 0.05 : 0.18;
    const targetRiver = isPaused ? 0.0 : Math.min(0.28, nearWaterFactor * 0.28);
    this.windGain.gain.setTargetAtTime(targetWind, now, 0.25);
    this.riverGain.gain.setTargetAtTime(targetRiver, now, 0.25);
  }

  playFootstep(intensity: number, inWater: boolean) {
    if (!this.enabled || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;
    if (now - this.lastFootstepTime < 0.18) return;
    this.lastFootstepTime = now;

    // Sub-bass heavy predator impact thud
    const osc = this.ctx.createOscillator();
    osc.type = 'sine';
    const startFreq = 72 + Math.random() * 14;
    osc.frequency.setValueAtTime(startFreq, now);
    osc.frequency.exponentialRampToValueAtTime(26, now + 0.19);

    const thudGain = this.ctx.createGain();
    const vol = Math.min(0.65, 0.34 * intensity);
    thudGain.gain.setValueAtTime(0.001, now);
    thudGain.gain.linearRampToValueAtTime(vol, now + 0.015);
    thudGain.gain.exponentialRampToValueAtTime(0.001, now + 0.25);

    osc.connect(thudGain);
    thudGain.connect(this.masterGain);
    osc.start(now);
    osc.stop(now + 0.27);

    // Dirt/pine needle crunch or water splash
    const noise = this.ctx.createBufferSource();
    noise.buffer = this.noiseBuffer;
    const filter = this.ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = inWater ? 920 + Math.random() * 280 : 380 + Math.random() * 180;
    filter.Q.value = inWater ? 0.9 : 1.1;

    const nGain = this.ctx.createGain();
    nGain.gain.setValueAtTime(0.001, now);
    nGain.gain.linearRampToValueAtTime(vol * (inWater ? 1.15 : 0.6), now + 0.02);
    nGain.gain.exponentialRampToValueAtTime(0.001, now + (inWater ? 0.28 : 0.16));

    noise.connect(filter);
    filter.connect(nGain);
    nGain.connect(this.masterGain);
    noise.start(now, Math.random() * 1.5, 0.32);
  }

  playRoar() {
    if (!this.enabled || !this.ctx || !this.masterGain || !this.noiseBuffer) return;
    const now = this.ctx.currentTime;

    // Deep guttural sub rumble
    const sub = this.ctx.createOscillator();
    sub.type = 'sawtooth';
    sub.frequency.setValueAtTime(58, now);
    sub.frequency.linearRampToValueAtTime(84, now + 0.35);
    sub.frequency.exponentialRampToValueAtTime(42, now + 2.15);

    const subFilter = this.ctx.createBiquadFilter();
    subFilter.type = 'lowpass';
    subFilter.frequency.setValueAtTime(160, now);
    subFilter.frequency.linearRampToValueAtTime(420, now + 0.45);
    subFilter.frequency.exponentialRampToValueAtTime(110, now + 2.2);

    const subGain = this.ctx.createGain();
    subGain.gain.setValueAtTime(0.001, now);
    subGain.gain.linearRampToValueAtTime(0.45, now + 0.18);
    subGain.gain.setValueAtTime(0.42, now + 0.78);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 2.3);

    sub.connect(subFilter);
    subFilter.connect(subGain);
    subGain.connect(this.masterGain);
    sub.start(now);
    sub.stop(now + 2.35);

    // Mid formant vocal scream (iconic resonant T-Rex rasp)
    const v1 = this.ctx.createOscillator();
    v1.type = 'sawtooth';
    v1.frequency.setValueAtTime(145, now + 0.08);
    v1.frequency.linearRampToValueAtTime(228, now + 0.48);
    v1.frequency.exponentialRampToValueAtTime(98, now + 2.05);

    const v2 = this.ctx.createOscillator();
    v2.type = 'triangle';
    v2.frequency.setValueAtTime(151, now + 0.08);
    v2.frequency.linearRampToValueAtTime(236, now + 0.48);
    v2.frequency.exponentialRampToValueAtTime(95, now + 2.05);

    const formant = this.ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.Q.value = 3.2;
    formant.frequency.setValueAtTime(380, now);
    formant.frequency.linearRampToValueAtTime(760, now + 0.45);
    formant.frequency.exponentialRampToValueAtTime(290, now + 2.1);

    const vGain = this.ctx.createGain();
    vGain.gain.setValueAtTime(0.001, now);
    vGain.gain.linearRampToValueAtTime(0.32, now + 0.25);
    vGain.gain.setValueAtTime(0.28, now + 0.85);
    vGain.gain.exponentialRampToValueAtTime(0.001, now + 2.15);

    v1.connect(formant);
    v2.connect(formant);
    formant.connect(vGain);
    vGain.connect(this.masterGain);
    v1.start(now);
    v2.start(now);
    v1.stop(now + 2.2);
    v2.stop(now + 2.2);

    // Turbulent breath/air blast noise
    const breath = this.ctx.createBufferSource();
    breath.buffer = this.noiseBuffer;
    const bFilter = this.ctx.createBiquadFilter();
    bFilter.type = 'bandpass';
    bFilter.frequency.setValueAtTime(520, now);
    bFilter.frequency.linearRampToValueAtTime(1450, now + 0.5);
    bFilter.frequency.exponentialRampToValueAtTime(380, now + 2.1);
    bFilter.Q.value = 0.7;

    const bGain = this.ctx.createGain();
    bGain.gain.setValueAtTime(0.001, now);
    bGain.gain.linearRampToValueAtTime(0.45, now + 0.28);
    bGain.gain.exponentialRampToValueAtTime(0.001, now + 2.2);

    breath.connect(bFilter);
    bFilter.connect(bGain);
    bGain.connect(this.masterGain);
    breath.start(now, 0, 2.3);
  }

  dispose() {
    if (this.ctx) {
      void this.ctx.close();
      this.ctx = null;
    }
    this.started = false;
  }
}
