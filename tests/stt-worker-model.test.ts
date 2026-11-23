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
      gpu: { requestAdapter: vi.fn().mockResolvedValue({}) },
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

  it('WebGPU で Small を読み込み、量子化ファイルをダウンロード進捗に含める', async () => {
    pipeline.mockResolvedValue({ dispose: vi.fn() });
    await preloadDefault();
    await vi.waitFor(() => expect(postMessage).toHaveBeenCalledWith({
      type: 'PRELOAD_DONE',
      requestId: 'preload_default',
      profileId: 'whisper-small-webgpu',
      device: 'webgpu',
    }));

    expect(pipeline).toHaveBeenCalledExactlyOnceWith(
      'automatic-speech-recognition',
      'onnx-community/whisper-small',
      expect.objectContaining({
        device: 'webgpu',
        dtype: { encoder_model: 'q4', decoder_model_merged: 'q4' },
      }),
    );
    expect(postMessage).toHaveBeenCalledWith(expect.objectContaining({
      type: 'PROGRESS',
      expectedFiles: expect.arrayContaining(['onnx/encoder_model_q4.onnx', 'onnx/decoder_model_merged_q4.onnx']),
    }));
  });

  it('Small の WebGPU 初期化エラー時に Base を WASM で読み込む', async () => {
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
