import { describe, expect, it } from 'vitest';
import {
  computeAudioDurationMs,
  computeRmsLevel,
  concatFloat32Arrays,
  generateSyntheticTone,
  mixToMono,
  resampleTo16kHz,
  zeroOutAudioBuffer,
  zeroOutAudioChunks,
} from '../src/shared/audio.js';

describe('音声パイプライン純粋ユーティリティ (audio.ts)', () => {
  it('ステレオ信号を正しくモノラル平均化する', () => {
    const left = new Float32Array([1.0, 0.0, -0.5]);
    const right = new Float32Array([0.0, 0.5, -0.5]);
    const mono = mixToMono([left, right]);

    expect(Array.from(mono)).toEqual([0.5, 0.25, -0.5]);
  });

  it('48kHz から 16kHz へのダウンサンプリングで長さが 1/3 になり直流成分を保つ', () => {
    const input = new Float32Array(4800).fill(0.4);
    const resampled = resampleTo16kHz(input, 48000, 16000);

    expect(resampled.length).toBe(1600);
    expect(resampled[0]).toBeCloseTo(0.4, 5);
    expect(resampled[1599]).toBeCloseTo(0.4, 5);
  });

  it('8kHz から 16kHz へのアップサンプリングを線形補間で行う', () => {
    const input = new Float32Array([0, 1, 0, -1]);
    const resampled = resampleTo16kHz(input, 8000, 16000);
    expect(resampled.length).toBe(8);
    expect(resampled[1]).toBeCloseTo(0.5, 5);
  });

  it('複数チャンクを結合し、ゼロクリアで全サンプルと配列を消去できる', () => {
    const chunks = [
      new Float32Array([0.2, 0.4]),
      new Float32Array([-0.3, 0.5]),
    ];
    const merged = concatFloat32Arrays(chunks);
    expect(merged.length).toBe(4);
    expect(merged[2]).toBeCloseTo(-0.3, 5);

    const ref0 = chunks[0]!;
    zeroOutAudioChunks(chunks);
    expect(chunks.length).toBe(0);
    expect(Array.from(ref0)).toEqual([0, 0]);

    zeroOutAudioBuffer(merged);
    expect(Array.from(merged)).toEqual([0, 0, 0, 0]);
  });

  it('合成トーンと RMS・時間計算が期待通りに動作する', () => {
    const tone = generateSyntheticTone(1000, 440, 16000, 0.2);
    expect(tone.length).toBe(16000);
    expect(computeAudioDurationMs(tone.length, 16000)).toBe(1000);

    const rms = computeRmsLevel(tone);
    expect(rms).toBeGreaterThan(0.1);
    expect(rms).toBeLessThanOrEqual(1.0);
  });
});
