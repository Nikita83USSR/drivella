const MUSIC_DIRECTORY = new URL("../../assets/music/", import.meta.url);
const MAX_TRACK_NUMBER = 20;
const ENGINE_GAIN_SCALE = 3.0;
const SKID_GAIN_SCALE = 1.6;
const ROAD_GAIN_SCALE = 1.8;

function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

function smoothParam(param, value, now, time = 0.1) {
  if (!param) return;
  param.setTargetAtTime(value, now, time);
}

function shuffle(items) {
  const result = items.slice();
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}

/**
 * Restored DRIVELLA road audio:
 * - numbered music tracks 1..20, with missing files skipped independently;
 * - a shuffle bag that plays every discovered track once per cycle;
 * - an engine synth, tyre scrub and rolling-road noise driven by Havok telemetry.
 */
export class DriveAudio {
  constructor({ onStatus = null } = {}) {
    this.onStatus = typeof onStatus === "function" ? onStatus : () => {};
    this.musicEnabled = true;
    this.sfxEnabled = true;
    this.musicVolume = 0.52;
    this.sfxVolume = 1.0;
    this.tracks = [];
    this.queue = [];
    this.queuePosition = 0;
    this.currentTrack = null;
    this.musicPending = true;
    this.unlocked = false;
    this.scanComplete = false;
    this.scanning = null;
    this.playToken = 0;
    this.advancedToken = -1;
    this.audio = new Audio();
    this.audio.preload = "auto";
    this.audio.loop = false;
    this.audio.volume = this.musicVolume;
    this.audio.playsInline = true;
    this.audio.addEventListener("ended", () => this.advanceTrack("ended"));
    this.audio.addEventListener("error", () => this.advanceTrack("media-error"));

    this.context = null;
    this.engineOsc = null;
    this.engineOsc2 = null;
    this.engineFilter = null;
    this.engineGain = null;
    this.skidFilter = null;
    this.skidGain = null;
    this.roadFilter = null;
    this.roadGain = null;
    this.audioNoise = null;
    this.noiseSources = [];
    this.lastStatus = "";
    this.setStatus("♫ MUSIC SCANNING…");
  }

  setStatus(message) {
    if (message === this.lastStatus) return;
    this.lastStatus = message;
    this.onStatus(message, this.getStatus());
  }

  getStatus() {
    return {
      enabled: this.musicEnabled,
      sfxEnabled: this.sfxEnabled,
      musicVolume: this.musicVolume,
      sfxVolume: this.sfxVolume,
      trackCount: this.tracks.length,
      trackNumbers: this.tracks.map((track) => track.number),
      currentTrack: this.currentTrack,
      pending: this.musicPending,
      scanning: !this.scanComplete
    };
  }

  async scanMusic() {
    if (this.scanning) return this.scanning;
    this.scanning = (async () => {
      const checks = await Promise.all(
        Array.from({ length: MAX_TRACK_NUMBER }, async (_, index) => {
          const number = index + 1;
          const url = new URL(number + ".mp3", MUSIC_DIRECTORY).href;
          try {
            const response = await fetch(url, { method: "HEAD", cache: "no-store" });
            return response.ok ? { number, url } : null;
          } catch {
            return null;
          }
        })
      );
      this.tracks = checks.filter(Boolean);
      this.scanComplete = true;
      this.queue = [];
      this.queuePosition = 0;
      if (!this.tracks.length) {
        this.setStatus("♫ NO MUSIC FILES (1–20)");
      } else {
        this.setStatus("♫ " + this.tracks.length + " TRACKS FOUND · 1–20 SCANNED");
        if (this.unlocked && this.musicEnabled) this.tryStartMusic();
      }
      return this.tracks.slice();
    })();
    return this.scanning;
  }

  unlock() {
    this.unlocked = true;
    this.ensureAudioContext();
    if (this.context?.state === "suspended") {
      this.context.resume().catch(() => {});
    }
    if (this.musicEnabled) this.tryStartMusic();
  }

  ensureAudioContext() {
    if (this.context) return this.context;
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextClass) return null;

    const context = new AudioContextClass();
    this.context = context;

    this.engineOsc = context.createOscillator();
    this.engineOsc.type = "sawtooth";
    this.engineOsc.frequency.value = 48;
    this.engineOsc2 = context.createOscillator();
    this.engineOsc2.type = "triangle";
    this.engineOsc2.frequency.value = 24;
    this.engineFilter = context.createBiquadFilter();
    this.engineFilter.type = "lowpass";
    this.engineFilter.frequency.value = 180;
    this.engineGain = context.createGain();
    this.engineGain.gain.value = 0;
    this.engineOsc.connect(this.engineFilter);
    this.engineOsc2.connect(this.engineFilter);
    this.engineFilter.connect(this.engineGain);
    this.engineGain.connect(context.destination);

    const bufferLength = Math.floor(context.sampleRate * 2);
    const buffer = context.createBuffer(1, bufferLength, context.sampleRate);
    const samples = buffer.getChannelData(0);
    for (let index = 0; index < bufferLength; index += 1) {
      samples[index] = (Math.random() * 2 - 1) * 0.7;
    }
    this.audioNoise = buffer;

    const createNoiseSource = () => {
      const source = context.createBufferSource();
      source.buffer = this.audioNoise;
      source.loop = true;
      this.noiseSources.push(source);
      return source;
    };

    const skidSource = createNoiseSource();
    this.skidFilter = context.createBiquadFilter();
    this.skidFilter.type = "bandpass";
    this.skidFilter.frequency.value = 1450;
    this.skidFilter.Q.value = 0.7;
    this.skidGain = context.createGain();
    this.skidGain.gain.value = 0;
    skidSource.connect(this.skidFilter);
    this.skidFilter.connect(this.skidGain);
    this.skidGain.connect(context.destination);
    skidSource.start();

    const roadSource = createNoiseSource();
    this.roadFilter = context.createBiquadFilter();
    this.roadFilter.type = "lowpass";
    this.roadFilter.frequency.value = 260;
    this.roadGain = context.createGain();
    this.roadGain.gain.value = 0;
    roadSource.connect(this.roadFilter);
    this.roadFilter.connect(this.roadGain);
    this.roadGain.connect(context.destination);
    roadSource.start();

    this.engineOsc.start();
    this.engineOsc2.start();
    context.resume().catch(() => {});
    return context;
  }

  ensureQueue() {
    if (!this.queue.length) {
      this.queue = shuffle(this.tracks);
      if (this.queue.length > 1 && this.currentTrack !== null
        && this.queue[0].number === this.currentTrack) {
        [this.queue[0], this.queue[1]] = [this.queue[1], this.queue[0]];
      }
      this.queuePosition = 0;
    }
  }

  tryStartMusic() {
    if (!this.musicEnabled || !this.unlocked || !this.tracks.length) {
      this.musicPending = this.musicEnabled && !this.unlocked;
      return;
    }
    if (!this.audio.paused && !this.audio.ended && this.audio.src) return;
    this.ensureQueue();
    this.playTrack();
  }

  playTrack() {
    if (!this.musicEnabled || !this.unlocked || !this.tracks.length) return;
    this.ensureQueue();
    const entry = this.queue[this.queuePosition];
    if (!entry) return;

    const token = ++this.playToken;
    this.advancedToken = -1;
    this.currentTrack = entry.number;
    this.musicPending = false;
    this.audio.pause();
    this.audio.src = entry.url;
    this.audio.volume = this.musicVolume;
    this.audio.load();
    this.setStatus("♫ TRACK " + entry.number + " / " + this.tracks.length);
    this.audio.play().then(() => {
      if (token === this.playToken) {
        this.musicPending = false;
        this.setStatus("♫ TRACK " + entry.number + " / " + this.tracks.length);
      }
    }).catch((error) => {
      if (token !== this.playToken) return;
      if (error?.name === "NotAllowedError" || error?.name === "AbortError") {
        this.musicPending = true;
        this.setStatus("♫ " + this.tracks.length + " TRACKS · PRESS ANY KEY");
        return;
      }
      this.advanceTrack("play-error", token);
    });
  }

  advanceTrack(_reason = "ended", expectedToken = this.playToken) {
    if (expectedToken !== this.playToken || this.advancedToken === expectedToken) return;
    this.advancedToken = expectedToken;
    this.queuePosition += 1;
    if (this.queuePosition >= this.queue.length) {
      this.queue = [];
      this.queuePosition = 0;
    }
    this.playTrack();
  }

  nextTrack() {
    if (!this.tracks.length) return;
    if (!this.queue.length) this.ensureQueue();
    this.advancedToken = this.playToken;
    this.queuePosition += 1;
    if (this.queuePosition >= this.queue.length) {
      this.queue = [];
      this.queuePosition = 0;
    }
    this.playTrack();
  }

  toggleMusic() {
    this.musicEnabled = !this.musicEnabled;
    if (this.musicEnabled) {
      this.tryStartMusic();
      if (!this.unlocked) this.setStatus("♫ PRESS ANY KEY TO START MUSIC");
    } else {
      this.audio.pause();
      this.musicPending = false;
      this.setStatus("♫ MUSIC OFF");
    }
    return this.musicEnabled;
  }

  setMusicVolume(value) {
    this.musicVolume = clamp(Number(value) || 0, 0, 1);
    this.audio.volume = this.musicVolume;
  }

  toggleSfx() {
    this.sfxEnabled = !this.sfxEnabled;
    if (!this.sfxEnabled && this.context) {
      const now = this.context.currentTime;
      smoothParam(this.engineGain?.gain, 0, now, 0.06);
      smoothParam(this.skidGain?.gain, 0, now, 0.06);
      smoothParam(this.roadGain?.gain, 0, now, 0.06);
    }
    return this.sfxEnabled;
  }

  setSfxVolume(value) {
    this.sfxVolume = clamp(Number(value) || 0, 0, 1);
  }

  update(telemetry, active = true) {
    if (!this.context || !this.sfxEnabled) return;
    const now = this.context.currentTime;
    const speed = Math.max(0, Number(telemetry?.speedKmh) || 0);
    const throttle = clamp(Number(telemetry?.throttle) || 0, 0, 1);
    const slip = Math.abs(Number(telemetry?.slipAngleDegrees) || 0);
    const rearSlip = Math.abs(Number(telemetry?.rearSlipAngleDegrees) || 0);
    const tireLoad = Math.max(0, ...(telemetry?.wheels ?? []).map((wheel) => Number(wheel.tireUtilization) || 0));
    const handbrake = Boolean(telemetry?.handbrake);
    const driving = active && !telemetry?.parked;
    const speedFactor = clamp(speed / 190, 0, 1);
    const engineLoad = driving ? clamp(0.18 + throttle * 0.82 + speedFactor * 0.25, 0, 1) : 0;
    const rpm = 48 + speed * 0.92 + throttle * 38 + (handbrake ? 7 : 0);
    smoothParam(this.engineOsc.frequency, rpm, now, 0.07);
    smoothParam(this.engineOsc2.frequency, rpm * 0.48, now, 0.09);
    smoothParam(this.engineFilter.frequency, 130 + speed * 3.3, now, 0.12);
    smoothParam(this.engineGain.gain, engineLoad * (0.065 + Math.min(speed / 310, 0.22) * 0.1) * ENGINE_GAIN_SCALE * this.sfxVolume, now, 0.12);

    const drift = driving && speed > 32
      ? clamp((Math.max(slip, rearSlip) - 5) / 30, 0, 1) * clamp(speed / 60, 0, 1)
      : 0;
    const scrub = clamp(Math.max(drift, handbrake ? 0.9 : 0, tireLoad > 1 ? (tireLoad - 1) * 0.65 : 0), 0, 1);
    smoothParam(this.skidGain.gain, Math.min(0.2, scrub * 0.18) * this.sfxVolume * SKID_GAIN_SCALE, now, 0.08);
    smoothParam(this.skidFilter.frequency, 950 + slip * 38 + speed * 2, now, 0.08);

    const rolling = driving && speed > 8 ? clamp(speed / 210, 0, 1) : 0;
    const roadNoise = Math.max(rolling * 0.07, drift * speed / 1500);
    smoothParam(this.roadGain.gain, Math.min(0.13, roadNoise) * this.sfxVolume * ROAD_GAIN_SCALE, now, 0.12);
    smoothParam(this.roadFilter.frequency, 170 + speed * 2.2, now, 0.15);
  }

  dispose() {
    this.audio.pause();
    this.audio.removeAttribute("src");
    this.audio.load();
    for (const source of this.noiseSources) {
      try { source.stop(); } catch {}
      source.disconnect();
    }
    this.noiseSources.length = 0;
    this.context?.close?.().catch(() => {});
    this.context = null;
  }
}
