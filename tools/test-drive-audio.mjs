import assert from "node:assert/strict";

class FakeAudio {
  static instances = [];
  constructor() {
    this.listeners = new Map();
    this.paused = true;
    this.ended = false;
    this.src = "";
    this.volume = 1;
    FakeAudio.instances.push(this);
  }
  addEventListener(name, callback) {
    if (!this.listeners.has(name)) this.listeners.set(name, []);
    this.listeners.get(name).push(callback);
  }
  emit(name) {
    for (const callback of this.listeners.get(name) ?? []) callback({ type: name });
  }
  load() {
    this.paused = true;
    this.ended = false;
  }
  play() {
    this.paused = false;
    this.ended = false;
    return Promise.resolve();
  }
  pause() { this.paused = true; }
  removeAttribute(name) { if (name === "src") this.src = ""; }
}

function fakeParam() {
  return {
    value: 0,
    setTargetAtTime(value) { this.value = value; },
    setValueAtTime(value) { this.value = value; }
  };
}

class FakeAudioContext {
  constructor() {
    this.state = "suspended";
    this.sampleRate = 8000;
    this.currentTime = 0;
    this.destination = {};
  }
  createOscillator() {
    return { type: "sine", frequency: fakeParam(), connect() {}, start() {} };
  }
  createBiquadFilter() {
    return { type: "lowpass", frequency: fakeParam(), Q: fakeParam(), connect() {} };
  }
  createGain() {
    return { gain: fakeParam(), connect() {} };
  }
  createBuffer(_channels, length) {
    const data = new Float32Array(length);
    return { getChannelData: () => data };
  }
  createBufferSource() {
    return { buffer: null, loop: false, connect() {}, start() {}, stop() {}, disconnect() {} };
  }
  resume() { this.state = "running"; return Promise.resolve(); }
  close() { this.state = "closed"; return Promise.resolve(); }
}

globalThis.Audio = FakeAudio;
globalThis.AudioContext = FakeAudioContext;
globalThis.window = {
  AudioContext: FakeAudioContext,
  webkitAudioContext: FakeAudioContext
};
globalThis.fetch = async (url, options = {}) => {
  assert.equal(options.method, "HEAD", "music scan must probe each track without downloading it");
  const number = Number(new URL(url).pathname.match(/\/(\d+)\.mp3$/)?.[1]);
  return { ok: [1, 2, 6, 20].includes(number), status: [1, 2, 6, 20].includes(number) ? 200 : 404 };
};

const { DriveAudio } = await import("../engine-lab/src/DriveAudio.mjs");
const audio = new DriveAudio();
const tracks = await audio.scanMusic();
assert.deepEqual(tracks.map((track) => track.number), [1, 2, 6, 20],
  "the complete 1..20 range must be scanned and holes must not truncate discovery");
assert.equal(audio.getStatus().trackCount, 4);
assert.equal(audio.getStatus().scanning, false);

audio.unlock();
await Promise.resolve();
assert.ok(audio.currentTrack !== null, "music must begin after the browser audio context is unlocked");
const firstCycle = [audio.currentTrack];
for (let index = 0; index < tracks.length - 1; index += 1) {
  audio.audio.emit("ended");
  await Promise.resolve();
  firstCycle.push(audio.currentTrack);
}
assert.equal(new Set(firstCycle).size, tracks.length,
  "every discovered track must play once per shuffled playlist cycle");
assert.deepEqual([...firstCycle].sort((a, b) => a - b), [1, 2, 6, 20]);

const failedTrack = audio.currentTrack;
audio.audio.emit("error");
await Promise.resolve();
assert.notEqual(audio.currentTrack, failedTrack,
  "a missing or undecodable track must be skipped without stopping the queue");
assert.ok(tracks.some((track) => track.number === audio.currentTrack));

const status = audio.getStatus();
assert.equal(status.enabled, true);
assert.equal(status.sfxEnabled, true);
assert.equal(status.sfxVolume, 1, "the default SFX master level must be at its new balanced maximum");
audio.update({
  speedKmh: 112,
  throttle: 0.8,
  slipAngleDegrees: 18,
  rearSlipAngleDegrees: 22,
  parked: false,
  handbrake: false,
  wheels: [{ tireUtilization: 1.12 }, { tireUtilization: 0.96 }]
}, true);
assert.ok(audio.engineGain.gain.value >= 0.24, "the engine must be audible at the SFX maximum without lowering the music near zero");
assert.ok(audio.skidGain.gain.value >= 0.15, "tyre audio must remain audible after the SFX level rebalance");

audio.toggleMusic();
assert.equal(audio.getStatus().enabled, false);
audio.toggleSfx();
assert.equal(audio.getStatus().sfxEnabled, false);
audio.dispose();

console.log("DRIVE AUDIO TEST PASS", JSON.stringify({
  scannedTrackNumbers: tracks.map((track) => track.number),
  firstCycle,
  skipOnDecodeError: true,
  telemetryDrivenEngineAndTyres: true
}));
