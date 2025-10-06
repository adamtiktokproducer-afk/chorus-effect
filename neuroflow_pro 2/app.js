import { setupUI } from './ui.js';

const STORAGE_KEY = 'neuroflow-pro-state-v1';

const PROFILE_PRESETS = {
  Focus: { wet: 0.28, delayMs: 14.5, depthMs: 2.2, lfo1: 0.4, lfo2: 1.1, lfo3: 2.2, hfCut: 350, limThresh: 0.98 },
  Urban: { wet: 0.35, delayMs: 16.0, depthMs: 3.0, lfo1: 0.55, lfo2: 1.35, lfo3: 2.6, hfCut: 320, limThresh: 0.97 },
  Office: { wet: 0.26, delayMs: 15.0, depthMs: 1.9, lfo1: 0.35, lfo2: 1.0, lfo3: 2.1, hfCut: 360, limThresh: 0.99 },
  Night: { wet: 0.22, delayMs: 13.5, depthMs: 1.6, lfo1: 0.28, lfo2: 0.85, lfo3: 1.8, hfCut: 400, limThresh: 0.995 },
  Natural: { wet: 0.18, delayMs: 12.5, depthMs: 1.2, lfo1: 0.25, lfo2: 0.75, lfo3: 1.5, hfCut: 420, limThresh: 0.999 },
};

const PARAM_META = {
  wet: {
    label: 'Wet Mix',
    min: 0,
    max: 0.6,
    step: 0.01,
    unit: '%',
    formatter: (value) => Math.round(value * 100),
  },
  delayMs: {
    label: 'Delay Time',
    min: 8,
    max: 24,
    step: 0.1,
    unit: 'ms',
    formatter: (value) => value.toFixed(1),
  },
  depthMs: {
    label: 'Mod Depth',
    min: 0.5,
    max: 4,
    step: 0.05,
    unit: 'ms',
    formatter: (value) => value.toFixed(2),
  },
  lfo1: {
    label: 'LFO 1 Weight',
    min: 0.1,
    max: 3,
    step: 0.05,
    formatter: (value) => value.toFixed(2),
  },
  lfo2: {
    label: 'LFO 2 Weight',
    min: 0.1,
    max: 3,
    step: 0.05,
    formatter: (value) => value.toFixed(2),
  },
  lfo3: {
    label: 'LFO 3 Weight',
    min: 0.1,
    max: 3,
    step: 0.05,
    formatter: (value) => value.toFixed(2),
  },
  hfCut: {
    label: 'High-Pass Cutoff',
    min: 80,
    max: 1200,
    step: 10,
    unit: 'Hz',
    formatter: (value) => Math.round(value),
  },
  limThresh: {
    label: 'Limiter Threshold',
    min: 0.92,
    max: 1.0,
    step: 0.001,
    formatter: (value) => value.toFixed(3),
  },
};

const DEFAULT_STATE = {
  params: { ...PROFILE_PRESETS.Focus },
  selectedProfile: 'Focus',
  lastTab: 'live',
};

class AudioEngine {
  constructor(initialParams) {
    this.params = { ...initialParams };
    this.ctx = null;
    this.workletReady = false;

    this.live = {
      running: false,
      bypassed: false,
      stream: null,
      source: null,
      processor: null,
      inputAnalyser: null,
      outputAnalyser: null,
      wetGain: null,
      bypassGain: null,
    };

    this.ab = {
      ready: false,
      objectUrl: null,
      dryEl: null,
      wetEl: null,
      drySource: null,
      wetSource: null,
      processor: null,
      dryGain: null,
      wetGain: null,
      dryAnalyser: null,
      wetAnalyser: null,
      syncListener: null,
      mode: 'none',
    };

    this.buffers = {
      liveIn: new Float32Array(2048),
      liveOut: new Float32Array(2048),
      dry: new Float32Array(2048),
      wet: new Float32Array(2048),
    };

    this.liveGrDb = 0;
  }

  async ensureContext() {
    if (!this.ctx) {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) {
        throw new Error('Web Audio API unavailable');
      }
      this.ctx = new AudioCtx({ latencyHint: 'interactive' });
      await this.loadWorkletModule();
    } else if (this.ctx.state === 'suspended') {
      await this.ctx.resume();
    }
  }

  async loadWorkletModule() {
    if (!this.ctx || this.workletReady) return;
    await this.ctx.audioWorklet.addModule('worklets/chorus-processor.js');
    this.workletReady = true;
  }

  createProcessor() {
    if (!this.ctx || !this.workletReady) return null;
    const node = new AudioWorkletNode(this.ctx, 'chorus-processor', {
      numberOfInputs: 1,
      numberOfOutputs: 1,
      outputChannelCount: [2],
    });
    this.applyParamsToNode(node);
    return node;
  }

  applyParamsToNode(node) {
    if (!node) return;
    const now = this.ctx?.currentTime ?? 0;
    Object.entries(this.params).forEach(([key, value]) => {
      const param = node.parameters.get(key);
      if (param) {
        param.setValueAtTime(value, now);
      }
    });
  }

  updateParam(key, value) {
    this.params[key] = value;
    const now = this.ctx?.currentTime ?? 0;
    if (this.live.processor) {
      const param = this.live.processor.parameters.get(key);
      if (param) param.setValueAtTime(value, now);
    }
    if (this.ab.processor) {
      const param = this.ab.processor.parameters.get(key);
      if (param) param.setValueAtTime(value, now);
    }
  }

  async startLive() {
    await this.ensureContext();
    if (this.live.running) return;

    if (!navigator.mediaDevices?.getUserMedia) {
      throw new Error('Microphone access not supported');
    }

    const stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    });

    this.setupLiveGraph(stream);
    this.live.running = true;
    this.live.bypassed = false;
    this.setBypass(false);
  }

  setupLiveGraph(stream) {
    this.disposeLiveGraph();

    this.live.stream = stream;
    this.live.source = this.ctx.createMediaStreamSource(stream);
    this.live.inputAnalyser = createAnalyser(this.ctx);
    this.live.outputAnalyser = createAnalyser(this.ctx);
    this.live.processor = this.createProcessor();
    this.live.wetGain = this.ctx.createGain();
    this.live.bypassGain = this.ctx.createGain();
    this.live.wetGain.gain.value = 1;
    this.live.bypassGain.gain.value = 0;

    this.live.source.connect(this.live.inputAnalyser);
    this.live.inputAnalyser.connect(this.live.processor);
    this.live.source.connect(this.live.bypassGain);

    this.live.processor.port.onmessage = (event) => {
      if (event.data?.type === 'gr') {
        this.liveGrDb = Math.max(0, event.data.db || 0);
      }
    };

    this.live.processor.connect(this.live.wetGain);
    this.live.wetGain.connect(this.live.outputAnalyser);
    this.live.bypassGain.connect(this.live.outputAnalyser);
    this.live.outputAnalyser.connect(this.ctx.destination);
  }

  stopLive() {
    if (!this.live.running) return;
    this.disposeLiveGraph();
    this.live.running = false;
    this.live.bypassed = false;
    this.liveGrDb = 0;
  }

  disposeLiveGraph() {
    if (this.live.processor) {
      this.live.processor.disconnect();
      this.live.processor.port.onmessage = null;
    }
    if (this.live.wetGain) this.live.wetGain.disconnect();
    if (this.live.bypassGain) this.live.bypassGain.disconnect();
    if (this.live.outputAnalyser) this.live.outputAnalyser.disconnect();
    if (this.live.inputAnalyser) this.live.inputAnalyser.disconnect();
    if (this.live.source) this.live.source.disconnect();
    if (this.live.stream) {
      this.live.stream.getTracks().forEach((track) => track.stop());
    }

    Object.assign(this.live, {
      stream: null,
      source: null,
      processor: null,
      inputAnalyser: null,
      outputAnalyser: null,
      wetGain: null,
      bypassGain: null,
    });
  }

  setBypass(enabled) {
    this.live.bypassed = enabled;
    if (!this.ctx || !this.live.wetGain || !this.live.bypassGain) return;
    const now = this.ctx.currentTime;
    this.live.wetGain.gain.cancelScheduledValues(now);
    this.live.bypassGain.gain.cancelScheduledValues(now);
    const wetTarget = enabled ? 0 : 1;
    const dryTarget = enabled ? 1 : 0;
    this.live.wetGain.gain.setTargetAtTime(wetTarget, now, 0.03);
    this.live.bypassGain.gain.setTargetAtTime(dryTarget, now, 0.03);
  }

  async loadFile(file) {
    if (!file) return;
    await this.ensureContext();

    const objectUrl = URL.createObjectURL(file);
    const dryEl = new Audio();
    const wetEl = new Audio();
    dryEl.src = objectUrl;
    wetEl.src = objectUrl;
    dryEl.preload = 'auto';
    wetEl.preload = 'auto';
    dryEl.crossOrigin = 'anonymous';
    wetEl.crossOrigin = 'anonymous';

    await Promise.all([waitForCanPlay(dryEl), waitForCanPlay(wetEl)]);

    this.setupABGraph({ objectUrl, dryEl, wetEl });
  }

  setupABGraph({ objectUrl, dryEl, wetEl }) {
    this.disposeABGraph();
    this.ab.objectUrl = objectUrl;
    this.ab.dryEl = dryEl;
    this.ab.wetEl = wetEl;

    this.ab.drySource = this.ctx.createMediaElementSource(dryEl);
    this.ab.wetSource = this.ctx.createMediaElementSource(wetEl);

    this.ab.dryAnalyser = createAnalyser(this.ctx);
    this.ab.wetAnalyser = createAnalyser(this.ctx);

    this.ab.dryGain = this.ctx.createGain();
    this.ab.wetGain = this.ctx.createGain();
    this.ab.dryGain.gain.value = 0;
    this.ab.wetGain.gain.value = 1;

    this.ab.processor = this.createProcessor();
    this.ab.wetSource.connect(this.ab.processor);
    this.ab.processor.connect(this.ab.wetGain);
    this.ab.wetGain.connect(this.ab.wetAnalyser);
    this.ab.wetAnalyser.connect(this.ctx.destination);

    this.ab.drySource.connect(this.ab.dryGain);
    this.ab.dryGain.connect(this.ab.dryAnalyser);
    this.ab.dryAnalyser.connect(this.ctx.destination);

    const sync = () => this.syncPlayers();
    dryEl.addEventListener('timeupdate', sync);
    wetEl.addEventListener('timeupdate', sync);
    this.ab.syncListener = sync;

    this.ab.ready = true;
  }

  async play(mode) {
    if (!this.ab.ready || !this.ab.dryEl || !this.ab.wetEl) {
      throw new Error('Load an audio file first');
    }
    await this.ensureContext();

    const now = this.ctx.currentTime;
    if (mode === 'dry') {
      this.ab.dryGain.gain.setTargetAtTime(1, now, 0.03);
      this.ab.wetGain.gain.setTargetAtTime(0, now, 0.03);
    } else if (mode === 'wet') {
      this.ab.dryGain.gain.setTargetAtTime(0, now, 0.03);
      this.ab.wetGain.gain.setTargetAtTime(1, now, 0.03);
    }
    this.ab.mode = mode;

    if (this.ab.dryEl.paused || this.ab.wetEl.paused) {
      this.ab.dryEl.currentTime = 0;
      this.ab.wetEl.currentTime = 0;
      await Promise.allSettled([this.ab.dryEl.play(), this.ab.wetEl.play()]);
    }
  }

  stopPlayback() {
    if (!this.ab.ready) return;
    this.ab.dryEl.pause();
    this.ab.wetEl.pause();
    this.ab.dryEl.currentTime = 0;
    this.ab.wetEl.currentTime = 0;
    this.ab.mode = 'none';
    if (this.ab.dryGain) this.ab.dryGain.gain.setValueAtTime(0, this.ctx.currentTime);
    if (this.ab.wetGain) this.ab.wetGain.gain.setValueAtTime(0, this.ctx.currentTime);
  }

  syncPlayers() {
    if (!this.ab.dryEl || !this.ab.wetEl) return;
    const delta = Math.abs(this.ab.dryEl.currentTime - this.ab.wetEl.currentTime);
    if (delta > 0.05) {
      const lead = this.ab.dryEl.currentTime > this.ab.wetEl.currentTime ? this.ab.dryEl : this.ab.wetEl;
      const lag = lead === this.ab.dryEl ? this.ab.wetEl : this.ab.dryEl;
      lag.currentTime = lead.currentTime;
    }
  }

  disposeABGraph() {
    if (this.ab.syncListener && this.ab.dryEl && this.ab.wetEl) {
      this.ab.dryEl.removeEventListener('timeupdate', this.ab.syncListener);
      this.ab.wetEl.removeEventListener('timeupdate', this.ab.syncListener);
    }

    if (this.ab.dryEl) this.ab.dryEl.pause();
    if (this.ab.wetEl) this.ab.wetEl.pause();

    if (this.ab.processor) this.ab.processor.disconnect();
    if (this.ab.wetGain) this.ab.wetGain.disconnect();
    if (this.ab.wetAnalyser) this.ab.wetAnalyser.disconnect();
    if (this.ab.dryGain) this.ab.dryGain.disconnect();
    if (this.ab.dryAnalyser) this.ab.dryAnalyser.disconnect();
    if (this.ab.drySource) this.ab.drySource.disconnect();
    if (this.ab.wetSource) this.ab.wetSource.disconnect();

    if (this.ab.objectUrl) {
      URL.revokeObjectURL(this.ab.objectUrl);
    }

    Object.assign(this.ab, {
      ready: false,
      objectUrl: null,
      dryEl: null,
      wetEl: null,
      drySource: null,
      wetSource: null,
      processor: null,
      dryGain: null,
      wetGain: null,
      dryAnalyser: null,
      wetAnalyser: null,
      syncListener: null,
      mode: 'none',
    });
  }

  getLiveMeters() {
    return {
      inDb: this.live.inputAnalyser ? meterDb(this.live.inputAnalyser, this.buffers.liveIn) : -120,
      outDb: this.live.outputAnalyser ? meterDb(this.live.outputAnalyser, this.buffers.liveOut) : -120,
      grDb: this.liveGrDb || 0,
    };
  }

  getPlaybackMeters() {
    return {
      dryDb: this.ab.dryAnalyser ? meterDb(this.ab.dryAnalyser, this.buffers.dry) : -120,
      wetDb: this.ab.wetAnalyser ? meterDb(this.ab.wetAnalyser, this.buffers.wet) : -120,
    };
  }
}

function createAnalyser(ctx) {
  const analyser = ctx.createAnalyser();
  analyser.fftSize = 2048;
  analyser.minDecibels = -90;
  analyser.maxDecibels = -10;
  analyser.smoothingTimeConstant = 0.7;
  return analyser;
}

function meterDb(analyser, buffer) {
  analyser.getFloatTimeDomainData(buffer);
  let peak = 0;
  for (let i = 0; i < buffer.length; i += 1) {
    const value = Math.abs(buffer[i]);
    if (value > peak) peak = value;
  }
  if (peak <= 1e-7) return -120;
  return 20 * Math.log10(peak);
}

function waitForCanPlay(audioEl) {
  return new Promise((resolve, reject) => {
    const onReady = () => {
      cleanup();
      resolve();
    };
    const onError = (event) => {
      cleanup();
      reject(event instanceof Error ? event : new Error('Failed to load audio'));
    };
    const cleanup = () => {
      audioEl.removeEventListener('canplaythrough', onReady);
      audioEl.removeEventListener('error', onError);
    };
    audioEl.addEventListener('canplaythrough', onReady, { once: true });
    audioEl.addEventListener('error', onError, { once: true });
    // fallback if already ready
    if (audioEl.readyState >= 3) {
      cleanup();
      resolve();
    }
  });
}

function loadState() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_STATE };
    const data = JSON.parse(raw);
    return {
      params: { ...DEFAULT_STATE.params, ...(data.params || {}) },
      selectedProfile: data.selectedProfile || DEFAULT_STATE.selectedProfile,
      lastTab: data.lastTab || DEFAULT_STATE.lastTab,
    };
  } catch (error) {
    console.warn('Failed to load saved state', error);
    return { ...DEFAULT_STATE };
  }
}

function saveState(state) {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        params: state.params,
        selectedProfile: state.selectedProfile,
        lastTab: state.lastTab,
      }),
    );
  } catch (error) {
    console.warn('Failed to persist state', error);
  }
}

const state = loadState();
const audioEngine = new AudioEngine(state.params);

let deferredPrompt = null;

const ui = setupUI({
  paramMeta: PARAM_META,
  profiles: PROFILE_PRESETS,
  initialParams: state.params,
  selectedProfile: state.selectedProfile,
  callbacks: {
    onStartStop: handleStartStop,
    onBypassToggle: handleBypassToggle,
    onProfileSelect: handleProfileSelect,
    onParamChange: handleParamChange,
    onTabChange: handleTabChange,
    onFileSelected: handleFileSelected,
    onPlayDry: () => handlePlayback('dry'),
    onPlayWet: () => handlePlayback('wet'),
    onStopPlayback: handleStopPlayback,
    onInstallClick: handleInstallClick,
  },
});

ui.setLiveRunning(false);
ui.setBypassState(false);
ui.setLiveStatus('Mic idle', 'idle');
ui.setFileStatus('No file loaded');
ui.toggleABControls(false);
ui.setActiveTab(state.lastTab || 'live');

function handleStartStop() {
  if (audioEngine.live.running) {
    audioEngine.stopLive();
    ui.setLiveRunning(false);
    ui.setLiveStatus('Mic idle', 'idle');
    ui.showToast('Live processing stopped');
    return;
  }
  audioEngine
    .startLive()
    .then(() => {
      ui.setLiveRunning(true);
      ui.setLiveStatus('Live processing', 'active');
      ui.showToast('Mic ready');
    })
    .catch((error) => {
      console.error(error);
      ui.setLiveStatus('Mic permission needed', 'error');
      ui.showToast('Unable to start microphone');
    });
}

function handleBypassToggle() {
  const next = !audioEngine.live.bypassed;
  audioEngine.setBypass(next);
  ui.setBypassState(next);
  ui.showToast(next ? 'Bypass enabled' : 'Processing enabled');
  saveState(state);
}

function handleProfileSelect(name) {
  const preset = PROFILE_PRESETS[name];
  if (!preset) return;
  state.params = { ...preset };
  state.selectedProfile = name;
  applyParams();
  ui.setProfileActive(name);
  ui.showToast(`${name} profile loaded`);
  saveState(state);
}

function handleParamChange(param, value) {
  state.params[param] = value;
  state.selectedProfile = 'Custom';
  audioEngine.updateParam(param, value);
  ui.setProfileActive(null);
  saveState(state);
}

function handleFileSelected(file) {
  if (!file) {
    ui.setFileStatus('No file loaded');
    ui.toggleABControls(false);
    audioEngine.disposeABGraph();
    return;
  }
  ui.setFileStatus('Loading…');
  audioEngine
    .loadFile(file)
    .then(() => {
      ui.setFileStatus(`Loaded: ${file.name}`);
      ui.toggleABControls(true);
      ui.showToast('File loaded');
    })
    .catch((error) => {
      console.error(error);
      ui.setFileStatus('Failed to load file');
      ui.showToast('Could not load audio');
    });
}

function handlePlayback(mode) {
  audioEngine
    .play(mode)
    .then(() => {
      ui.showToast(mode === 'dry' ? 'Playing Before' : 'Playing After');
    })
    .catch((error) => {
      console.error(error);
      ui.showToast('Playback unavailable');
    });
}

function handleStopPlayback() {
  audioEngine.stopPlayback();
  ui.showToast('Playback stopped');
}

function handleTabChange(tab) {
  state.lastTab = tab;
  saveState(state);
}

function handleInstallClick() {
  if (!deferredPrompt) return;
  deferredPrompt.prompt();
  deferredPrompt.userChoice.finally(() => {
    deferredPrompt = null;
    ui.toggleInstallButton(false);
  });
}

function applyParams() {
  Object.entries(state.params).forEach(([key, value]) => {
    ui.setParamValue(key, value);
    audioEngine.updateParam(key, value);
  });
}

function initServiceWorker() {
  if ('serviceWorker' in navigator) {
    window.addEventListener('load', () => {
      navigator.serviceWorker
        .register('sw.js')
        .catch((error) => console.error('Service worker registration failed', error));
    });
  }
}

function initInstallPrompt() {
  window.addEventListener('beforeinstallprompt', (event) => {
    event.preventDefault();
    deferredPrompt = event;
    ui.toggleInstallButton(true);
  });

  window.addEventListener('appinstalled', () => {
    ui.toggleInstallButton(false);
    ui.showToast('Installed');
  });
}

function startMeters() {
  function frame() {
    const liveMeters = audioEngine.getLiveMeters();
    ui.updateMeters(liveMeters);
    const playbackMeters = audioEngine.getPlaybackMeters();
    ui.updatePlaybackMeters(playbackMeters);
    requestAnimationFrame(frame);
  }
  frame();
}

applyParams();
startMeters();
initServiceWorker();
initInstallPrompt();
