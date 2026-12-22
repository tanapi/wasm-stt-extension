import { describe, expect, it, vi } from 'vitest';
import { SessionManager } from '../src/background/session-manager.js';
import {
  DEFAULT_SETTINGS,
  resolveModelDtype,
  resolveModelExecution,
} from '../src/shared/constants.js';
import { getSiteMatchPattern } from '../src/shared/site-access.js';
import { loadSettings, saveModelProfile, saveVadSettings } from '../src/shared/storage.js';
import type { SessionTarget } from '../src/shared/types.js';
import {
  isExtensionPageSender,
  isOptionsPageSender,
  isTrustedExtensionSender,
  isValidExtensionMessage,
} from '../src/shared/validation.js';

const mockTarget: SessionTarget = { tabId: 10, frameId: 0 };

describe('SessionManager (単一セッション制御と状態遷移)', () => {
  it('idle -> preparing -> recording -> processing -> review -> idle の正常遷移を行う', () => {
    let clock = 1000;
    const mgr = new SessionManager(
      () => clock,
      () => 'sess_test_0001',
    );

    const s1 = mgr.beginPreparing(mockTarget);
    expect(s1.phase).toBe('preparing');

    expect(() => mgr.beginPreparing({ tabId: 99, frameId: 0 })).toThrow();

    clock = 1200;
    const s2 = mgr.markRecording(s1.sessionId);
    expect(s2?.phase).toBe('recording');

    clock = 6200;
    const s3 = mgr.markProcessing(s1.sessionId);
    expect(s3?.phase).toBe('processing');
    expect(s3?.durationMs).toBe(5000);

    const s4 = mgr.markReview(s1.sessionId);
    expect(s4?.phase).toBe('review');

    const ended = mgr.completeOrCancel(s1.sessionId);
    expect(ended?.sessionId).toBe('sess_test_0001');
    expect(mgr.getActiveSession()).toBeNull();
  });

  it('タブ遷移・クローズ時に該当タブのセッションのみ破棄する', () => {
    const mgr = new SessionManager();
    const s = mgr.beginPreparing(mockTarget);
    mgr.markRecording(s.sessionId);

    // 無関係なタブの変更は無視
    expect(mgr.handleTabClosedOrNavigated(999)).toBeNull();
    expect(mgr.getActiveSession()?.sessionId).toBe(s.sessionId);

    // 対象タブが遷移したら破棄
    const aborted = mgr.handleTabClosedOrNavigated(10);
    expect(aborted?.sessionId).toBe(s.sessionId);
    expect(mgr.getActiveSession()).toBeNull();
  });

  it('VAD 発話待機 (waiting-speech) と手動待機 (ready-manual) の状態遷移を正しく行う', () => {
    const mgr = new SessionManager();
    const s = mgr.beginPreparing(mockTarget);

    // preparing -> waiting-speech (VAD ON)
    expect(mgr.markWaitingSpeech(s.sessionId)?.phase).toBe('waiting-speech');

    // waiting-speech -> ready-manual (トグルを OFF にした場合)
    expect(mgr.markReadyManual(s.sessionId)?.phase).toBe('ready-manual');

    // ready-manual -> recording
    expect(mgr.markRecording(s.sessionId)?.phase).toBe('recording');

    // 連続 VAD で発話待機に戻り、セグメントを保持する
    expect(mgr.markWaitingSpeech(s.sessionId)?.phase).toBe('waiting-speech');
    expect(mgr.updateSegmentCounts(s.sessionId, { completedSegments: 2, pendingTranscriptions: 0 })).toMatchObject({ completedSegments: 2 });
    expect(mgr.markReview(s.sessionId)?.phase).toBe('review');
  });
});

describe('メッセージ・送信元バリデーション', () => {
  it('不正なランタイムメッセージや別拡張IDの送信元を拒否する', () => {
    expect(isValidExtensionMessage(null)).toBe(false);
    expect(isValidExtensionMessage({ type: 'UNKNOWN_EVENT' })).toBe(false);
    expect(
      isValidExtensionMessage({ type: 'BG_STOP_RECORDING', sessionId: 'bad!' }),
    ).toBe(false);
    expect(
      isValidExtensionMessage({
        type: 'BG_STOP_RECORDING',
        sessionId: 'sess_valid_12345',
      }),
    ).toBe(true);
    expect(
      isValidExtensionMessage({
        type: 'OFFSCREEN_PING',
      }),
    ).toBe(true);
    expect(
      isValidExtensionMessage({
        type: 'OFFSCREEN_PRELOAD_MODEL',
        jobId: 'preload_123456',
        profileId: 'whisper-base-wasm',
      }),
    ).toBe(true);
    expect(
      isValidExtensionMessage({
        type: 'OFFSCREEN_PRELOAD_STATUS',
        jobId: 'preload_123456',
        profileId: 'whisper-base-wasm',
        status: 'progress',
        progressPercent: 42,
        message: 'downloading...',
      }),
    ).toBe(true);
    expect(
      isValidExtensionMessage({
        type: 'OPTIONS_PRELOAD_MODEL',
        jobId: 'preload_123456',
        profileId: 'whisper-large-v3-turbo',
      }),
    ).toBe(true);
    expect(
      isValidExtensionMessage({
        type: 'BG_SET_VAD_MODE',
        sessionId: 'sess_valid_12345',
        enabled: false,
      }),
    ).toBe(true);
    expect(
      isValidExtensionMessage({
        type: 'OFFSCREEN_AUTO_STOP_TRIGGERED',
        sessionId: 'sess_valid_12345',
        reason: 'silence',
      }),
    ).toBe(true);

    expect(
      isValidExtensionMessage({
        type: 'OPTIONS_PRELOAD_MODEL',
        jobId: 'preload_123456',
        profileId: 'unsupported-model',
      }),
    ).toBe(false);

    expect(isTrustedExtensionSender({ id: 'ext-1' }, 'ext-1')).toBe(true);
    expect(isTrustedExtensionSender({ id: 'attacker' }, 'ext-1')).toBe(false);
    expect(
      isExtensionPageSender(
        { id: 'ext-1', url: 'chrome-extension://ext-1/offscreen/offscreen.html' },
        'ext-1',
      ),
    ).toBe(true);
    expect(
      isExtensionPageSender(
        { id: 'ext-1', url: 'https://example.com/' },
        'ext-1',
      ),
    ).toBe(false);
    expect(
      isOptionsPageSender(
        {
          id: 'ext-1',
          url: 'chrome-extension://ext-1/options/options.html',
          frameId: 0,
          tab: { id: 12 },
        },
        'ext-1',
      ),
    ).toBe(true);
    expect(
      isOptionsPageSender(
        {
          id: 'ext-1',
          url: 'chrome-extension://ext-1/options/options.html?from=test#mic',
          frameId: 0,
          tab: { id: 12 },
        },
        'ext-1',
      ),
    ).toBe(true);
    expect(
      isOptionsPageSender(
        {
          id: 'ext-1',
          url: 'chrome-extension://ext-1/offscreen/offscreen.html',
          frameId: 0,
          tab: { id: 12 },
        },
        'ext-1',
      ),
    ).toBe(false);
    expect(
      isOptionsPageSender(
        {
          id: 'ext-1',
          url: 'chrome-extension://ext-1/options/options.html',
          frameId: 1,
          tab: { id: 12 },
        },
        'ext-1',
      ),
    ).toBe(false);
    expect(
      isOptionsPageSender(
        {
          id: 'ext-1',
          url: 'chrome-extension://ext-1/options/options.html',
          frameId: 0,
        },
        'ext-1',
      ),
    ).toBe(false);
  });
});


describe('モデルの選択', () => {
  it('既定の自動では WebGPU が使える場合は Large-v3-Turbo、その他では Base を選ぶ', () => {
    const selection = DEFAULT_SETTINGS.modelProfileId;
    expect(selection).toBe('auto');
    expect(DEFAULT_SETTINGS.vad.enabled).toBe(true);
    expect(resolveModelExecution(selection, true)).toEqual({
      profileId: 'whisper-large-v3-turbo',
      device: 'webgpu',
    });
    expect(resolveModelExecution(selection, false)).toEqual({
      profileId: 'whisper-base-wasm',
      device: 'wasm',
    });
  });

  it('Small を選ぶと WebGPU が使える場合は Small、その他では Base を選ぶ', () => {
    expect(resolveModelExecution('whisper-small-webgpu', true)).toEqual({
      profileId: 'whisper-small-webgpu',
      device: 'webgpu',
    });
    expect(resolveModelExecution('whisper-small-webgpu', false)).toEqual({
      profileId: 'whisper-base-wasm',
      device: 'wasm',
    });
  });

  it('手動で選んだモデルを維持する', () => {
    expect(resolveModelExecution('whisper-base-wasm', true)).toEqual({
      profileId: 'whisper-base-wasm',
      device: 'wasm',
    });
    expect(resolveModelExecution('whisper-large-v3-turbo', false)).toEqual({
      profileId: 'whisper-large-v3-turbo',
      device: 'wasm',
    });
  });

  it('WebGPU ではエンコーダに fp16 タイル化 GEMM を優先し、非対応時や WASM では安全な dtype を選ぶ', () => {
    expect(resolveModelDtype('whisper-large-v3-turbo', 'webgpu', true)).toEqual({
      encoder_model: 'fp16',
      decoder_model_merged: 'q4',
    });
    expect(resolveModelDtype('whisper-small-webgpu', 'webgpu', true)).toEqual({
      encoder_model: 'fp16',
      decoder_model_merged: 'q4',
    });
    expect(resolveModelDtype('whisper-small-webgpu', 'webgpu', false)).toEqual({
      encoder_model: 'fp32',
      decoder_model_merged: 'q4',
    });
    expect(resolveModelDtype('whisper-large-v3-turbo', 'webgpu', false)).toEqual({
      encoder_model: 'q4',
      decoder_model_merged: 'q4',
    });
    expect(resolveModelDtype('whisper-base-wasm', 'wasm', true)).toEqual({
      encoder_model: 'q8',
      decoder_model_merged: 'q4',
    });
    expect(resolveModelDtype('whisper-large-v3-turbo', 'wasm', false)).toEqual({
      encoder_model: 'q4',
      decoder_model_merged: 'q4',
    });
  });

  it('旧版の既定値付き VAD 設定を読み込んでも既定の自動を選び、明示したモデルと新しい既定しきい値を適用する', async () => {
    const store: Record<string, unknown> = {
      koetype_settings: {
        modelProfileId: 'whisper-base-wasm',
        vad: { ...DEFAULT_SETTINGS.vad, rmsThreshold: 0.025 },
      },
    };
    vi.stubGlobal('chrome', {
      storage: {
        local: {
          get: () => Promise.resolve({ ...store }),
          set: (patch: Record<string, unknown>) => Promise.resolve(Object.assign(store, patch)),
        },
      },
    });
    try {
      const initial = await loadSettings();
      expect(initial.modelProfileId).toBe('auto');
      expect(initial.vad.rmsThreshold).toBe(DEFAULT_SETTINGS.vad.rmsThreshold);
      await saveModelProfile('whisper-small-webgpu');
      expect((await loadSettings()).modelProfileId).toBe('whisper-small-webgpu');
      await saveModelProfile('whisper-base-wasm');
      await saveVadSettings({ ...DEFAULT_SETTINGS.vad, enabled: false });
      expect(await loadSettings()).toMatchObject({
        modelProfileId: 'whisper-base-wasm',
        vad: { enabled: false, rmsThreshold: DEFAULT_SETTINGS.vad.rmsThreshold },
      });
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

describe('サイト単位の権限', () => {
  it('現在のページをスキームとホスト単位に限定する', () => {
    expect(getSiteMatchPattern('https://example.com:8443/path?q=1')).toBe('https://example.com/*');
    expect(getSiteMatchPattern('http://127.0.0.1:4173/')).toBe('http://127.0.0.1/*');
    expect(getSiteMatchPattern('chrome://extensions/')).toBeNull();
    expect(isValidExtensionMessage({
      type: 'OPTIONS_ENABLE_SITE', tabId: 1, pattern: 'https://*/*',
    })).toBe(false);
    expect(isValidExtensionMessage({
      type: 'OPTIONS_ENABLE_SITE', tabId: 1, pattern: 'https://example.com/*',
    })).toBe(true);
  });
});
