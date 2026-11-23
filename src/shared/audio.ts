import { TARGET_SAMPLE_RATE } from './constants.js';

/**
 * 任意サンプルレート・多チャンネルのオーディオデータを
 * 16 kHz モノラル Float32Array PCM に変換する純粋関数群。
 * メモリ内のみで扱い、利用後は clearAudioBuffer でゼロクリアする。
 */

export function mixToMono(channels: readonly Float32Array[]): Float32Array {
  if (channels.length === 0) {
    return new Float32Array(0);
  }
  if (channels.length === 1) {
    return new Float32Array(channels[0]!);
  }
  const length = channels[0]!.length;
  const mono = new Float32Array(length);
  const scale = 1 / channels.length;
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (let ch = 0; ch < channels.length; ch++) {
      sum += channels[ch]![i] ?? 0;
    }
    mono[i] = sum * scale;
  }
  return mono;
}

export function concatFloat32Arrays(chunks: readonly Float32Array[]): Float32Array {
  let totalLength = 0;
  for (const chunk of chunks) {
    totalLength += chunk.length;
  }
  const output = new Float32Array(totalLength);
  let offset = 0;
  for (const chunk of chunks) {
    output.set(chunk, offset);
    offset += chunk.length;
  }
  return output;
}

/**
 * 線形補間 + 簡易アンチエイリアシング（ダウンサンプリング時のボックス平均）によるリサンプリング
 */
export function resampleTo16kHz(
  input: Float32Array,
  inputSampleRate: number,
  targetSampleRate: number = TARGET_SAMPLE_RATE,
): Float32Array {
  if (input.length === 0) {
    return new Float32Array(0);
  }
  if (inputSampleRate <= 0 || targetSampleRate <= 0) {
    throw new Error('Sample rate must be positive');
  }
  if (inputSampleRate === targetSampleRate) {
    return new Float32Array(input);
  }

  const ratio = inputSampleRate / targetSampleRate;
  const outputLength = Math.max(1, Math.round(input.length / ratio));
  const output = new Float32Array(outputLength);

  if (ratio > 1) {
    // ダウンサンプリング: 各出力サンプル周辺の区間平均でエイリアシングを抑制
    for (let i = 0; i < outputLength; i++) {
      const start = Math.floor(i * ratio);
      const end = Math.min(input.length, Math.max(start + 1, Math.floor((i + 1) * ratio)));
      let sum = 0;
      for (let j = start; j < end; j++) {
        sum += input[j]!;
      }
      output[i] = sum / (end - start);
    }
  } else {
    // アップサンプリング: 線形補間
    for (let i = 0; i < outputLength; i++) {
      const srcPos = i * ratio;
      const idx = Math.floor(srcPos);
      const frac = srcPos - idx;
      const s0 = input[idx] ?? 0;
      const s1 = input[Math.min(idx + 1, input.length - 1)] ?? s0;
      output[i] = s0 + (s1 - s0) * frac;
    }
  }

  return output;
}

/**
 * 生の RMS 振幅値 (0.0 - 1.0, VAD のしきい値判定用)
 */
export function computeRawRms(samples: Float32Array): number {
  if (samples.length === 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < samples.length; i++) {
    const v = samples[i]!;
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

/**
 * 音量インジケータ用の表示ゲイン調整済み RMS (0.0 - 1.0)
 */
export function computeRmsLevel(samples: Float32Array): number {
  return Math.min(1, computeRawRms(samples) * 3.5);
}

/**
 * セキュリティ・プライバシー対策: 音声バッファを明示的にゼロ埋めして機密音声の残存を防ぐ
 */
export function zeroOutAudioBuffer(buffer: Float32Array | null | undefined): void {
  if (!buffer) {
    return;
  }
  buffer.fill(0);
}

export function zeroOutAudioChunks(chunks: Float32Array[]): void {
  for (const chunk of chunks) {
    chunk.fill(0);
  }
  chunks.length = 0;
}

/**
 * テストおよびオフラインパイプライン疎通確認用の合成音声（非機密サイン波）生成
 */
export function generateSyntheticTone(
  durationMs: number,
  frequencyHz = 440,
  sampleRate = TARGET_SAMPLE_RATE,
  amplitude = 0.2,
): Float32Array {
  const length = Math.max(1, Math.round((durationMs / 1000) * sampleRate));
  const pcm = new Float32Array(length);
  for (let i = 0; i < length; i++) {
    pcm[i] = amplitude * Math.sin((2 * Math.PI * frequencyHz * i) / sampleRate);
  }
  return pcm;
}

export function computeAudioDurationMs(
  sampleCount: number,
  sampleRate = TARGET_SAMPLE_RATE,
): number {
  if (sampleRate <= 0 || sampleCount <= 0) {
    return 0;
  }
  return Math.round((sampleCount / sampleRate) * 1000);
}
