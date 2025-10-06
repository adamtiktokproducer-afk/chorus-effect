const TOAST_DURATION = 2600;

const defaultFormatter = (value) => value.toFixed(2);

export function setupUI({
  paramMeta,
  profiles,
  initialParams,
  selectedProfile,
  callbacks,
}) {
  const elements = {
    startStopBtn: document.getElementById('start-stop-btn'),
    bypassBtn: document.getElementById('bypass-btn'),
    statusIndicator: document.getElementById('live-status-indicator'),
    statusText: document.getElementById('live-status-text'),
    profileGrid: document.getElementById('profile-grid'),
    meterIn: {
      value: document.getElementById('meter-in-value'),
      bar: document.getElementById('meter-in-bar'),
    },
    meterOut: {
      value: document.getElementById('meter-out-value'),
      bar: document.getElementById('meter-out-bar'),
    },
    meterGR: {
      value: document.getElementById('meter-gr-value'),
      bar: document.getElementById('meter-gr-bar'),
    },
    meterDry: {
      value: document.getElementById('meter-dry-value'),
      bar: document.getElementById('meter-dry-bar'),
    },
    meterWet: {
      value: document.getElementById('meter-wet-value'),
      bar: document.getElementById('meter-wet-bar'),
    },
    fileInput: document.getElementById('file-input'),
    fileStatus: document.getElementById('file-status'),
    playDry: document.getElementById('play-dry'),
    playWet: document.getElementById('play-wet'),
    stopPlayback: document.getElementById('stop-playback'),
    navButtons: [...document.querySelectorAll('.nav-button')],
    panels: [...document.querySelectorAll('.tab-panel')],
    toast: document.getElementById('toast'),
    installBtn: document.getElementById('install-btn'),
    settingsForm: document.getElementById('settings-form'),
  };

  let toastTimer = null;

  populateProfiles(elements.profileGrid, profiles, selectedProfile, callbacks.onProfileSelect);
  const sliderRefs = populateSliders(elements.settingsForm, paramMeta, initialParams, callbacks.onParamChange);

  bindControls(elements, callbacks);
  if (selectedProfile) {
    setProfileActive(selectedProfile);
  }
  toggleABControls(false);

  function populateProfiles(container, profileMap, activeProfile, handler) {
    container.innerHTML = '';
    const fragment = document.createDocumentFragment();

    Object.keys(profileMap).forEach((name) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.className = 'profile-btn';
      button.dataset.profile = name;
      button.innerHTML = `<span>${name}</span><span>Preset tone</span>`;
      button.addEventListener('click', () => {
        handler?.(name);
      });
      if (name === activeProfile) {
        button.classList.add('active');
      }
      fragment.appendChild(button);
    });

    container.appendChild(fragment);
  }

  function populateSliders(form, meta, params, changeHandler) {
    form.innerHTML = '';
    const references = {};

    Object.entries(meta).forEach(([key, config]) => {
      const field = document.createElement('div');
      field.className = 'slider-field';

      const label = document.createElement('label');
      label.setAttribute('for', `slider-${key}`);
      label.innerHTML = `<span>${config.label}</span>`;

      const output = document.createElement('output');
      output.id = `output-${key}`;
      output.setAttribute('for', `slider-${key}`);
      output.textContent = formatValue(config, params[key]);

      label.appendChild(output);

      const input = document.createElement('input');
      input.type = 'range';
      input.id = `slider-${key}`;
      input.dataset.param = key;
      input.min = config.min;
      input.max = config.max;
      input.step = config.step;
      input.value = params[key];
      input.setAttribute('aria-valuemin', config.min);
      input.setAttribute('aria-valuemax', config.max);
      input.setAttribute('aria-valuenow', params[key]);
      input.setAttribute('aria-label', config.label);

      input.addEventListener('input', (event) => {
        const value = parseFloat(event.target.value);
        output.textContent = formatValue(config, value);
        event.target.setAttribute('aria-valuenow', value);
        changeHandler?.(key, value);
      });

      field.appendChild(label);
      field.appendChild(input);
      form.appendChild(field);

      references[key] = { input, output, config };
    });

    return references;
  }

  function bindControls(els, handlers) {
    els.startStopBtn.addEventListener('click', () => handlers.onStartStop?.());
    els.bypassBtn.addEventListener('click', () => handlers.onBypassToggle?.());

    els.fileInput.addEventListener('change', (event) => {
      const file = event.target.files?.[0] || null;
      handlers.onFileSelected?.(file);
    });

    els.playDry.addEventListener('click', () => handlers.onPlayDry?.());
    els.playWet.addEventListener('click', () => handlers.onPlayWet?.());
    els.stopPlayback.addEventListener('click', () => handlers.onStopPlayback?.());

    els.navButtons.forEach((button) => {
      button.addEventListener('click', () => {
        const { tab } = button.dataset;
        setActiveTab(tab);
        handlers.onTabChange?.(tab);
      });
    });

    els.installBtn.addEventListener('click', () => handlers.onInstallClick?.());
  }

  function setActiveTab(tabName) {
    elements.navButtons.forEach((button) => {
      const isActive = button.dataset.tab === tabName;
      button.classList.toggle('active', isActive);
      button.setAttribute('aria-selected', isActive ? 'true' : 'false');
    });

    elements.panels.forEach((panel) => {
      panel.classList.toggle('active', panel.id === `tab-${tabName}`);
    });
  }

  function setLiveRunning(isRunning) {
    elements.startStopBtn.textContent = isRunning ? 'Stop Live' : 'Start Live';
    if (isRunning) {
      elements.startStopBtn.classList.remove('primary-btn');
      elements.startStopBtn.classList.add('ghost-btn');
    } else {
      elements.startStopBtn.classList.add('primary-btn');
      elements.startStopBtn.classList.remove('ghost-btn');
    }
  }

  function setBypassState(isBypassed) {
    elements.bypassBtn.classList.toggle('active', isBypassed);
    elements.bypassBtn.setAttribute('aria-pressed', isBypassed ? 'true' : 'false');
    elements.bypassBtn.textContent = isBypassed ? 'Bypass On' : 'Bypass Off';
  }

  function setLiveStatus(text, state = 'idle') {
    elements.statusText.textContent = text;
    elements.statusIndicator.classList.remove('idle', 'error');
    if (state === 'idle') {
      elements.statusIndicator.classList.add('idle');
    } else if (state === 'error') {
      elements.statusIndicator.classList.add('error');
    }
  }

  function setProfileActive(name) {
    const buttons = elements.profileGrid.querySelectorAll('.profile-btn');
    buttons.forEach((btn) => {
      btn.classList.toggle('active', btn.dataset.profile === name);
    });
  }

  function setParamValue(param, value) {
    const ref = sliderRefs[param];
    if (!ref) return;
    ref.input.value = value;
    ref.input.setAttribute('aria-valuenow', value);
    ref.output.textContent = formatValue(ref.config, parseFloat(value));
  }

  function setFileStatus(text) {
    elements.fileStatus.textContent = text;
  }

  function toggleABControls(enabled) {
    elements.playDry.disabled = !enabled;
    elements.playWet.disabled = !enabled;
    elements.stopPlayback.disabled = !enabled;
  }

  function showToast(message) {
    if (!elements.toast) return;
    elements.toast.textContent = message;
    elements.toast.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      elements.toast.classList.remove('show');
    }, TOAST_DURATION);
  }

  function toggleInstallButton(visible) {
    elements.installBtn.classList.toggle('hidden', !visible);
  }

  function updateMeter(meter, dbValue, range = { min: -60, max: 0 }) {
    if (!meter) return;
    const clamped = clamp(dbValue, range.min, range.max);
    const percent = scaleDbToPercent(clamped, range);
    meter.bar.style.width = `${percent}%`;
    meter.value.textContent = formatDb(dbValue);
  }

  function updateMeters({ inDb, outDb, grDb }) {
    updateMeter(elements.meterIn, inDb);
    updateMeter(elements.meterOut, outDb);
    const grRange = { min: 0, max: 24 };
    const grPercent = Math.max(0, Math.min(100, (grDb / grRange.max) * 100));
    elements.meterGR.bar.style.width = `${grPercent}%`;
    elements.meterGR.value.textContent = `${grDb.toFixed(1)} dB`;
  }

  function updatePlaybackMeters({ dryDb, wetDb }) {
    updateMeter(elements.meterDry, dryDb);
    updateMeter(elements.meterWet, wetDb);
  }

  function formatValue(config, value) {
    const formatter = config.formatter || defaultFormatter;
    const formatted = formatter(Number(value));
    return config.unit ? `${formatted} ${config.unit}` : formatted;
  }

  return {
    setActiveTab,
    setLiveRunning,
    setBypassState,
    setLiveStatus,
    setProfileActive,
    setParamValue,
    updateMeters,
    updatePlaybackMeters,
    setFileStatus,
    toggleABControls,
    showToast,
    toggleInstallButton,
  };
}

function clamp(value, min, max) {
  if (Number.isNaN(value)) return min;
  return Math.min(Math.max(value, min), max);
}

function scaleDbToPercent(db, range) {
  const clamped = clamp(db, range.min, range.max);
  return ((clamped - range.min) / (range.max - range.min)) * 100;
}

function formatDb(db) {
  if (!Number.isFinite(db) || db <= -120) {
    return '-∞ dB';
  }
  return `${db.toFixed(1)} dB`;
}
