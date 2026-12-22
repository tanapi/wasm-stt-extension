import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/constants.js';

const { pipeline } = vi.hoisted(() => ({ pipeline: vi.fn() }));
vi.mock('@huggingface/transformers', () => ({ env: {}, pipeline }));

describe('STT Worker の既定モデル準備', () => {
  const postMessage = vi.fn();
  const self = {
    onmessage: undefined as ((event: MessageEvent) => void) | undefined,
    postMessage,
  };

  beforeEach(() => {
    vi.resetModules();
    pipeline.mockReset();
    postMessage.mockReset();
    self.onmessage = undefined;
    vi.stubGlobal('self', self);
    vi.stubGlobal('navigator', {
      onLine: true,
      gpu: {
        requestAdapter: vi.fn().mockResolvedValue({
          features: new Set(['shader-f16']),
        }),
      },
    });
    vi.stubGlobal('console', { ...console });
  });

  afterEach(() => vi.unstubAllGlobals());

  async function preloadDefault() {
    await import('../src/workers/stt.worker.js');
    self.onmessage!(new MessageEvent('message', {
      data: { type: 'PRELOAD_MODEL', requestId: 'preload_default', profileId: DEFAULT_SETTINGS.modelProfileId },
    }));
  }

  it('WebGPU (shader-f16 対応) で Large-v3-Turbo の fp16 エンコーダと q4 デコーダを読み込む', async () => {
    pipeline.mockResolvedValue({ dispose: vi.fn() });
    await preloadDefault();
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'PRELOAD_DONE',
      requestId: 'preload_default',
      profileId: 'whisper-large-v3-turbo',
      device: 'webgpu',
    }));

    expect(pipeline).toHaveBeenCalledExactlyOnceWith(
      'automatic-speech-recognition',
      'onnx-community/whisper-large-v3-turbo',
      expect.objectContaining({
        device: 'webgpu',
        dtype: { encoder_model: 'fp16', decoder_model_merged: 'q4' },
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'PROGRESS',
      expectedFiles: expect.arrayContaining(['onnx/encoder_model_fp16.onnx', 'onnx/decoder_model_merged_q4.onnx']),
    }));
  });

  it('shader-f16 非対応 GPU では Small のエンコーダに fp32 を使用する', async () => {
    vi.stubGlobal('navigator', {
      onLine: true,
      gpu: {
        requestAdapter: vi.fn().mockResolvedValue({
          features: new Set<string>(),
        }),
      },
    });
    pipeline.mockResolvedValue({ dispose: vi.fn() });
    await import('../src/workers/stt.worker.js');
    self.onmessage!(new MessageEvent('message', {
      data: { type: 'PRELOAD_MODEL', requestId: 'preload_small', profileId: 'whisper-small-webgpu' },
    }));

    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'PRELOAD_DONE',
      requestId: 'preload_small',
      profileId: 'whisper-small-webgpu',
      device: 'webgpu',
    }));

    expect(pipeline).toHaveBeenCalledExactlyOnceWith(
      'automatic-speech-recognition',
      'onnx-community/whisper-small',
      expect.objectContaining({
        device: 'webgpu',
        dtype: { encoder_model: 'fp32', decoder_model_merged: 'q4' },
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'PROGRESS',
      expectedFiles: expect.arrayContaining(['onnx/encoder_model.onnx', 'onnx/decoder_model_merged_q4.onnx']),
    }));
  });

  it('Large-v3-Turbo の WebGPU 初期化エラー時に Base を WASM で読み込む', async () => {
    pipeline.mockRejectedValueOnce(new Error('WebGPU device was lost'));
    pipeline.mockResolvedValueOnce({ dispose: vi.fn() });
    await preloadDefault();
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'PRELOAD_DONE',
      requestId: 'preload_default',
      profileId: 'whisper-base-wasm',
      device: 'wasm',
    }));

    expect(pipeline).toHaveBeenCalledTimes(2);
    expect(pipeline).toHaveBeenNthCalledWith(
      2, 'automatic-speech-recognition', 'onnx-community/whisper-base', expect.objectContaining({ device: 'wasm' }),
    );
  });
});
