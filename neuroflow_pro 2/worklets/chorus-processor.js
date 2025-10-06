const MAX_DELAY_MS = 50;
const LFO_FREQUENCIES = [0.45, 1.25, 2.45];
const TWO_PI = 2 * Math.PI;

class ChorusProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'wet', defaultValue: 0.3, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
      { name: 'delayMs', defaultValue: 15.02, minValue: 0, maxValue: 50, automationRate: 'k-rate' },
      { name: 'depthMs', defaultValue: 2.25, minValue: 0, maxValue: 10, automationRate: 'k-rate' },
      { name: 'lfo1', defaultValue: 0.4, minValue: 0.1, maxValue: 3, automationRate: 'k-rate' },
      { name: 'lfo2', defaultValue: 1.1, minValue: 0.1, maxValue: 3, automationRate: 'k-rate' },
      { name: 'lfo3', defaultValue: 2.2, minValue: 0.1, maxValue: 3, automationRate: 'k-rate' },
      { name: 'hfCut', defaultValue: 320, minValue: 40, maxValue: 4000, automationRate: 'k-rate' },
      { name: 'limThresh', defaultValue: 0.98, minValue: 0.5, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor() {
    super();
    const maxDelaySamples = Math.ceil((MAX_DELAY_MS / 1000) * sampleRate) + 4;
    this.maxDelaySamples = maxDelaySamples;
    this.channelCount = 2;
    this.delayBuffers = Array.from({ length: this.channelCount }, () => new Float32Array(maxDelaySamples));
    this.delayIndices = new Int32Array(this.channelCount);
    this.lfoPhases = [0, (2 * Math.PI) / 3, (4 * Math.PI) / 3];
    this.lfoIncrements = LFO_FREQUENCIES.map((freq) => (TWO_PI * freq) / sampleRate);
    this.hpStates = new Array(this.channelCount).fill(0);
    this.limiterEnvelopes = new Array(this.channelCount).fill(0);
    this.grHold = 0;
    this.grCounter = 0;
    const attackTime = 0.0025;
    const releaseTime = 0.06;
    this.attackCoeff = Math.exp(-1 / (sampleRate * attackTime));
    this.releaseCoeff = Math.exp(-1 / (sampleRate * releaseTime));
  }

  process(inputs, outputs, parameters) {
    const input = inputs[0];
    const output = outputs[0];
    if (!input || !output || output.length === 0) {
      return true;
    }

    const channelCount = Math.min(output.length, this.channelCount);
    const frames = output[0].length;
    const wetParam = parameters.wet;
    const delayParam = parameters.delayMs;
    const depthParam = parameters.depthMs;
    const lfo1Param = parameters.lfo1;
    const lfo2Param = parameters.lfo2;
    const lfo3Param = parameters.lfo3;
    const hfParam = parameters.hfCut;
    const limParam = parameters.limThresh;

    for (let frame = 0; frame < frames; frame += 1) {
      const wet = wetParam.length > 1 ? wetParam[frame] : wetParam[0];
      const delayMs = delayParam.length > 1 ? delayParam[frame] : delayParam[0];
      const depthMs = depthParam.length > 1 ? depthParam[frame] : depthParam[0];
      const lfoWeights = [
        lfo1Param.length > 1 ? lfo1Param[frame] : lfo1Param[0],
        lfo2Param.length > 1 ? lfo2Param[frame] : lfo2Param[0],
        lfo3Param.length > 1 ? lfo3Param[frame] : lfo3Param[0],
      ];
      const hfCut = clamp(hfParam.length > 1 ? hfParam[frame] : hfParam[0], 40, 4000);
      const limThresh = clamp(limParam.length > 1 ? limParam[frame] : limParam[0], 0.3, 1);

      const baseDelaySamples = clamp((delayMs / 1000) * sampleRate, 0, this.maxDelaySamples - 2);
      const depthSamples = clamp((depthMs / 1000) * sampleRate, 0, this.maxDelaySamples / 2);
      const totalWeight = Math.max(lfoWeights[0] + lfoWeights[1] + lfoWeights[2], 0.0001);
      const lfoMix =
        (Math.sin(this.lfoPhases[0]) * lfoWeights[0] +
          Math.sin(this.lfoPhases[1]) * lfoWeights[1] +
          Math.sin(this.lfoPhases[2]) * lfoWeights[2]) /
        totalWeight;
      const modulatedDelay = clamp(baseDelaySamples + lfoMix * depthSamples, 0, this.maxDelaySamples - 2);

      const dt = 1 / sampleRate;
      const rc = 1 / (TWO_PI * Math.max(hfCut, 40));
      const alpha = dt / (rc + dt);
      let grReduction = 0;

      for (let ch = 0; ch < channelCount; ch += 1) {
        const inputChannel = input[ch] || input[0];
        const outputChannel = output[ch];
        const buffer = this.delayBuffers[ch];
        const writeIndex = this.delayIndices[ch];

        const sampleIn = inputChannel ? inputChannel[frame] : 0;
        buffer[writeIndex] = sampleIn;

        const readPosition = writeIndex - modulatedDelay;
        const bufferLength = buffer.length;
        const readIndex = readPosition >= 0 ? readPosition : readPosition + bufferLength;
        const indexFloor = Math.floor(readIndex) % bufferLength;
        const indexNext = (indexFloor + 1) % bufferLength;
        const fractional = readIndex - indexFloor;

        const delayedSample = buffer[indexFloor] + (buffer[indexNext] - buffer[indexFloor]) * fractional;

        const lp = this.hpStates[ch] + alpha * (delayedSample - this.hpStates[ch]);
        this.hpStates[ch] = lp;
        const wetSample = delayedSample - lp;

        const mixed = sampleIn * (1 - wet) + wetSample * wet;

        const absSample = Math.abs(mixed);
        const env = this.limiterEnvelopes[ch];
        const coeff = absSample > env ? this.attackCoeff : this.releaseCoeff;
        const newEnvelope = coeff * env + (1 - coeff) * absSample;
        this.limiterEnvelopes[ch] = newEnvelope;

        let gain = 1;
        if (newEnvelope > limThresh) {
          gain = limThresh / (newEnvelope + 1e-9);
        }
        const sampleOut = mixed * gain;
        outputChannel[frame] = sampleOut;

        const reduction = -20 * Math.log10(Math.max(gain, 1e-6));
        grReduction = Math.max(grReduction, reduction);

        this.delayIndices[ch] = (writeIndex + 1) % bufferLength;
      }

      this.grHold = Math.max(this.grHold * 0.85, grReduction);
      this.lfoPhases = this.lfoPhases.map((phase, idx) => wrapPhase(phase + this.lfoIncrements[idx]));
    }

    this.grCounter += 1;
    if (this.grCounter >= 4) {
      this.port.postMessage({ type: 'gr', db: this.grHold });
      this.grCounter = 0;
    }

    return true;
  }
}

function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

function wrapPhase(phase) {
  if (phase >= TWO_PI) return phase - TWO_PI;
  if (phase < 0) return phase + TWO_PI;
  return phase;
}

registerProcessor('chorus-processor', ChorusProcessor);
