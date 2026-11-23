import { zeroOutAudioBuffer } from '../shared/audio.js';
import { MODEL_PROFILES, createErrorInfo } from '../shared/constants.js';
import type {
  ExtensionErrorInfo,
  ExtensionMessage,
  ModelDownloadProgress,
  ExtensionSettings,
  ModelProfileId,
  ModelSelection,
  TranscriptionPayload,
  VadSettings,
} from '../shared/types.js';
import { isValidExtensionMessage } from '../shared/validation.js';
import { MicrophoneRecorder } from './recorder.js';

const recorder = new MicrophoneRecorder();
let activeSessionId: string | null = null;
let worker: Worker | null = null;
let reqSeq = 0;

interface RecordingContext {
  readonly sessionId: string;
  readonly profileId: ModelSelection;
  segmentSeq: number;
}

interface QueuedSegment {
  readonly sessionId: string;
  readonly segmentIndex: number;
  readonly pcm16k: Float32Array;
}

let recordingContext: RecordingContext | null = null;
const segmentQueue: QueuedSegment[] = [];
let drainingQueue = false;
let inFlightSegmentSessionId: string | null = null;

interface PendingWorkerRequest<T = unknown> {
  resolve: (value: T) => void;
  reject: (err: ExtensionErrorInfo) => void;
  sessionId?: string;
  onProgress?: (msg: ModelDownloadProgress & { message: string }) => void;
}

const pendingRequests = new Map<string, PendingWorkerRequest>();
let activePreloadJobId: string | null = null;

function nextRequestId(): string {
  return `wreq_${++reqSeq}_${Date.now().toString(36)}`;
}

function getOrCreateWorker(): Worker {
  if (worker) {
    return worker;
  }

  const workerUrl = chrome.runtime.getURL('workers/stt.worker.js');
  const instance = new Worker(workerUrl, { type: 'module' });

  instance.onmessage = (event: MessageEvent) => {
    const msg = event.data as Record<string, unknown>;
    if (!msg || typeof msg.type !== 'string') return;

    if (msg.type === 'PROGRESS') {
      const progressReqId =
        typeof msg.requestId === 'string' ? msg.requestId : null;
      const pendingProgress = progressReqId
        ? pendingRequests.get(progressReqId)
        : undefined;
      if (pendingProgress?.onProgress) {
        pendingProgress.onProgress({
          progressPercent:
            typeof msg.progressPercent === 'number' ? msg.progressPercent : undefined,
          file: typeof msg.file === 'string' ? msg.file : undefined,
          loadedBytes:
            typeof msg.loadedBytes === 'number' ? msg.loadedBytes : undefined,
          totalBytes:
            typeof msg.totalBytes === 'number' ? msg.totalBytes : undefined,
          fileDone: msg.fileDone === true,
          resetFiles: msg.resetFiles === true,
          expectedFiles: Array.isArray(msg.expectedFiles)
            ? msg.expectedFiles.filter((file): file is string => typeof file === 'string')
            : undefined,
          message: String(msg.message ?? ''),
        });
      }

      if (typeof msg.sessionId === 'string') {
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_TRANSCRIPTION_PROGRESS',
            sessionId: msg.sessionId,
            stage: msg.stage as 'loading-model' | 'transcribing',
            progressPercent:
              typeof msg.progressPercent === 'number' ? msg.progressPercent : undefined,
            message: String(msg.message ?? ''),
          } satisfies ExtensionMessage)
          .catch(() => {});
      }
      return;
    }

    const requestId = typeof msg.requestId === 'string' ? msg.requestId : null;
    if (!requestId) return;
    const pending = pendingRequests.get(requestId);
    if (!pending) return;
    pendingRequests.delete(requestId);

    if (msg.type === 'ERROR') {
      pending.reject(msg.error as ExtensionErrorInfo);
      return;
    }

    pending.resolve(msg);
  };

  instance.onerror = (err) => {
    const detail = [err.message, err.filename ? `${err.filename}:${err.lineno}` : '']
      .filter(Boolean)
      .join(' ');
    const errorInfo = createErrorInfo('INFERENCE_FAILED', detail || 'Worker error');
    for (const [id, req] of pendingRequests.entries()) {
      req.reject(errorInfo);
      pendingRequests.delete(id);
    }
    instance.terminate();
    worker = null;
  };

  instance.onmessageerror = () => {
    const errorInfo = createErrorInfo('INFERENCE_FAILED', 'Worker message serialization error');
    for (const [id, req] of pendingRequests.entries()) {
      req.reject(errorInfo);
      pendingRequests.delete(id);
    }
  };

  worker = instance;
  return instance;
}

function callWorker<T>(
  payload: Record<string, unknown>,
  transfer: Transferable[] = [],
  options: {
    sessionId?: string;
    onProgress?: PendingWorkerRequest['onProgress'];
  } = {},
): Promise<T> {
  let w: Worker;
  try {
    w = getOrCreateWorker();
  } catch (err) {
    return Promise.reject(
      createErrorInfo(
        'INFERENCE_FAILED',
        `Worker 起動失敗: ${err instanceof Error ? err.message : String(err)}`,
      ),
    );
  }
  const requestId = nextRequestId();
  return new Promise<T>((resolve, reject) => {
    pendingRequests.set(requestId, {
      resolve: resolve as (value: unknown) => void,
      reject,
      sessionId: options.sessionId,
      onProgress: options.onProgress,
    });
    try {
      w.postMessage({ ...payload, requestId }, transfer);
    } catch (err) {
      pendingRequests.delete(requestId);
      reject(err);
    }
  });
}

function countPendingForSession(sessionId: string): number {
  const queued = segmentQueue.filter((q) => q.sessionId === sessionId).length;
  const running = inFlightSegmentSessionId === sessionId ? 1 : 0;
  return queued + running;
}

function clearSegmentQueue(sessionId?: string): void {
  for (let i = segmentQueue.length - 1; i >= 0; i--) {
    const item = segmentQueue[i]!;
    if (!sessionId || item.sessionId === sessionId) {
      zeroOutAudioBuffer(item.pcm16k);
      segmentQueue.splice(i, 1);
    }
  }
}

function enqueueSegmentForTranscription(
  sessionId: string,
  pcm16k: Float32Array,
  reason: 'silence' | 'max-duration' | 'manual',
): void {
  if (!recordingContext || recordingContext.sessionId !== sessionId) {
    zeroOutAudioBuffer(pcm16k);
    return;
  }
  const segmentIndex = ++recordingContext.segmentSeq;
  segmentQueue.push({ sessionId, segmentIndex, pcm16k });
  // 推論実行中は待機タイムアウトを一時停止してマイクが勝手に落ちないようにする
  recorder.setWaitTimeoutPaused(true);

  void chrome.runtime
    .sendMessage({
      type: 'OFFSCREEN_SEGMENT_QUEUED',
      sessionId,
      pendingTranscriptions: countPendingForSession(sessionId),
      reason,
    } satisfies ExtensionMessage)
    .catch(() => {});

  void drainSegmentQueue();
}

async function drainSegmentQueue(): Promise<void> {
  if (drainingQueue) return;
  drainingQueue = true;

  try {
    while (segmentQueue.length > 0) {
      const next = segmentQueue.shift()!;
      const ctx = recordingContext;
      if (!ctx || ctx.sessionId !== next.sessionId || activeSessionId !== next.sessionId) {
        zeroOutAudioBuffer(next.pcm16k);
        continue;
      }

      inFlightSegmentSessionId = next.sessionId;
      try {
        const response = await callWorker<{ result: TranscriptionPayload }>(
          {
            type: 'TRANSCRIBE',
            sessionId: next.sessionId,
            pcm: next.pcm16k,
            profileId: ctx.profileId,
          },
          [next.pcm16k.buffer],
          { sessionId: next.sessionId },
        );

        inFlightSegmentSessionId = null;
        if (activeSessionId !== next.sessionId) continue;
        if (response.result.stopCommandTriggered) {
          handleCancelRecording(next.sessionId);
        }
        const remaining = countPendingForSession(next.sessionId);
        if (remaining === 0) {
          recorder.resetWaitTimer();
          recorder.setWaitTimeoutPaused(false);
        }
        await chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_SEGMENT_RESULT',
            sessionId: next.sessionId,
            segmentIndex: next.segmentIndex,
            result: response.result,
            pendingTranscriptions: remaining,
          } satisfies ExtensionMessage)
          .catch(() => {});
      } catch (err) {
        if (next.pcm16k.buffer.byteLength > 0) zeroOutAudioBuffer(next.pcm16k);
        inFlightSegmentSessionId = null;
        if (countPendingForSession(next.sessionId) === 0) {
          recorder.resetWaitTimer();
          recorder.setWaitTimeoutPaused(false);
        }
        if (activeSessionId === next.sessionId) {
          handleCancelRecording(next.sessionId);
          void chrome.runtime
            .sendMessage({
              type: 'OFFSCREEN_ERROR',
              sessionId: next.sessionId,
              error: toErrorInfo(err),
            } satisfies ExtensionMessage)
            .catch(() => {});
        }
      }
    }
  } finally {
    inFlightSegmentSessionId = null;
    drainingQueue = false;
  }
}

function triggerBackgroundWarmupIfCached(settings: ExtensionSettings): void {
  void callWorker({
    type: 'WARMUP_IF_CACHED',
    profileId: settings.modelProfileId,
  }).catch(() => {
    // バックグラウンド先読みの失敗は録音フローに影響させない
  });
}

async function handleStartRecording(
  sessionId: string,
  maxRecordingSeconds: number,
  vad: VadSettings,
  settings: ExtensionSettings,
  continuousVad: boolean,
): Promise<'waiting-speech' | 'recording'> {
  activeSessionId = sessionId;
  recordingContext = {
    sessionId,
    profileId: settings.modelProfileId,
    segmentSeq: recordingContext?.sessionId === sessionId ? recordingContext.segmentSeq : 0,
  };

  // マイク起動と並列に、ローカルキャッシュ済みモデルを Worker メモリへ先読み開始
  triggerBackgroundWarmupIfCached(settings);

  const initialPhase = await recorder.start(
    maxRecordingSeconds,
    vad,
    continuousVad,
    {
      onLevel: (info) => {
        if (activeSessionId !== sessionId) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_AUDIO_LEVEL',
            sessionId,
            phase: info.phase,
            level: info.level,
            elapsedMs: info.elapsedMs,
            silenceProgress: info.silenceProgress,
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
      onWaitingSpeech: () => {
        if (activeSessionId !== sessionId) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_WAITING_SPEECH',
            sessionId,
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
      onSpeechStart: () => {
        if (activeSessionId !== sessionId) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_RECORDING_STARTED',
            sessionId,
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
      onSegmentReady: (pcm16k, _durationMs, reason) => {
        if (activeSessionId !== sessionId) {
          zeroOutAudioBuffer(pcm16k);
          return;
        }
        enqueueSegmentForTranscription(sessionId, pcm16k, reason);
      },
      onSilenceStop: () => {
        if (activeSessionId !== sessionId) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_AUTO_STOP_TRIGGERED',
            sessionId,
            reason: 'silence',
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
      onWaitTimeout: () => {
        if (activeSessionId !== sessionId) return;
        // 既にキュー実行中の推論がある場合は activeSessionId を保って結果を届け切る
        if (countPendingForSession(sessionId) === 0) {
          activeSessionId = null;
          recordingContext = null;
        }
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_WAIT_TIMEOUT',
            sessionId,
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
      onMaxDurationReached: () => {
        if (activeSessionId !== sessionId) return;
        void chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_AUTO_STOP_TRIGGERED',
            sessionId,
            reason: 'max-duration',
          } satisfies ExtensionMessage)
          .catch(() => {});
      },
    },
  );

  if (initialPhase === 'waiting-speech') {
    void chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_WAITING_SPEECH',
        sessionId,
      } satisfies ExtensionMessage)
      .catch(() => {});
  } else {
    void chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_RECORDING_STARTED',
        sessionId,
      } satisfies ExtensionMessage)
      .catch(() => {});
  }

  return initialPhase;
}

function handleStopCaptureOnly(
  sessionId: string,
  transcribeCurrentIfRecording: boolean,
): { pendingTranscriptions: number } {
  if (activeSessionId !== sessionId) {
    return { pendingTranscriptions: 0 };
  }
  const optionalPcm = recorder.stopCaptureAndExtractOptionalPcm(false);
  if (optionalPcm) {
    if (transcribeCurrentIfRecording) {
      enqueueSegmentForTranscription(sessionId, optionalPcm.pcm16k, 'manual');
    } else {
      zeroOutAudioBuffer(optionalPcm.pcm16k);
    }
  }
  return { pendingTranscriptions: countPendingForSession(sessionId) };
}

async function handleStopAndTranscribe(
  sessionId: string,
  trimTrailingSilence = false,
): Promise<void> {
  const ctx = recordingContext;
  if (activeSessionId !== sessionId || ctx?.sessionId !== sessionId) {
    throw createErrorInfo('SESSION_EXPIRED');
  }
  const { pcm16k } = recorder.stopAndExtractPcm(trimTrailingSilence);

  const response = await callWorker<{ result: TranscriptionPayload }>(
    {
      type: 'TRANSCRIBE',
      sessionId,
      pcm: pcm16k,
      profileId: ctx.profileId,
    },
    [pcm16k.buffer],
    { sessionId },
  ).finally(() => {
    if (pcm16k.buffer.byteLength > 0) zeroOutAudioBuffer(pcm16k);
  });

  // セッションがキャンセル済みでなければ結果を返す
  if (activeSessionId === sessionId) {
    activeSessionId = null;
    recordingContext = null;
    void chrome.runtime.sendMessage({
      type: 'OFFSCREEN_TRANSCRIPTION_RESULT',
      sessionId,
      result: response.result,
    } satisfies ExtensionMessage);
  }
}

function handleCancelRecording(sessionId: string): void {
  if (activeSessionId !== sessionId) return;
  activeSessionId = null;
  recordingContext = null;
  recorder.cancel();
  clearSegmentQueue(sessionId);
  worker?.postMessage({ type: 'CANCEL_TRANSCRIPTION', sessionId });
  for (const [id, request] of pendingRequests) {
    if (request.sessionId === sessionId) {
      pendingRequests.delete(id);
      request.reject(createErrorInfo('SESSION_EXPIRED'));
    }
  }
}

chrome.runtime.onMessage.addListener(
  (rawMessage: unknown, sender: chrome.runtime.MessageSender, sendResponse) => {
    if (sender.id !== chrome.runtime.id) {
      return false;
    }
    if (sender.tab || !isValidExtensionMessage(rawMessage)) {
      return false;
    }

    switch (rawMessage.type) {
      case 'OFFSCREEN_PING': {
        sendResponse({ ok: true });
        return false;
      }

      case 'OFFSCREEN_START_RECORDING': {
        handleStartRecording(
          rawMessage.sessionId,
          rawMessage.maxRecordingSeconds,
          rawMessage.vad,
          rawMessage.settings,
          rawMessage.continuousVad,
        )
          .then((phase) => sendResponse({ ok: true, phase }))
          .catch((err: unknown) => {
            const errorInfo = toErrorInfo(err);
            handleCancelRecording(rawMessage.sessionId);
            void chrome.runtime.sendMessage({
              type: 'OFFSCREEN_ERROR',
              sessionId: rawMessage.sessionId,
              error: errorInfo,
            } satisfies ExtensionMessage);
            sendResponse({ ok: false, error: errorInfo });
          });
        return true;
      }

      case 'OFFSCREEN_UPDATE_VAD_MODE': {
        if (activeSessionId === rawMessage.sessionId) {
          recorder.updateVadSettings(rawMessage.vad);
        }
        sendResponse({ ok: true });
        return false;
      }

      case 'OFFSCREEN_STOP_CAPTURE_ONLY': {
        const res = handleStopCaptureOnly(
          rawMessage.sessionId,
          rawMessage.transcribeCurrentIfRecording ?? true,
        );
        sendResponse({ ok: true, ...res });
        return false;
      }

      case 'OFFSCREEN_STOP_AND_TRANSCRIBE': {
        handleStopAndTranscribe(
          rawMessage.sessionId,
          rawMessage.trimTrailingSilence ?? false,
        )
          .then(() => sendResponse({ ok: true }))
          .catch((err: unknown) => {
            const errorInfo = toErrorInfo(err);
            handleCancelRecording(rawMessage.sessionId);
            void chrome.runtime.sendMessage({
              type: 'OFFSCREEN_ERROR',
              sessionId: rawMessage.sessionId,
              error: errorInfo,
            } satisfies ExtensionMessage);
            sendResponse({ ok: false, error: errorInfo });
          });
        return true;
      }

      case 'OFFSCREEN_CANCEL_RECORDING': {
        handleCancelRecording(rawMessage.sessionId);
        sendResponse({ ok: true });
        return false;
      }

      case 'OFFSCREEN_PRELOAD_MODEL': {
        const { jobId, profileId } = rawMessage;
        if (activePreloadJobId) {
          sendResponse({ ok: false, error: { message: '別のモデルを準備中です。' } });
          return false;
        }
        activePreloadJobId = jobId;

        const emitStatus = (
          patch: Omit<
            Extract<ExtensionMessage, { type: 'OFFSCREEN_PRELOAD_STATUS' }>,
            'type' | 'jobId' | 'profileId'
          >,
        ) => {
          void chrome.runtime
            .sendMessage({
              type: 'OFFSCREEN_PRELOAD_STATUS',
              jobId,
              profileId,
              ...patch,
            } satisfies ExtensionMessage)
            .catch(() => {});
        };

        // MV3 Service Worker の 30 秒タイムアウトで切断されないよう即時応答し、進捗/完了はイベント配信する
        sendResponse({ ok: true, started: true, jobId });

        emitStatus({
          status: 'starting',
          progressPercent: 0,
          message: `Worker を起動してモデル (${profileId}) の準備を開始しています...`,
        });

        const lastEmitByFile = new Map<string, number>();
        callWorker<{ profileId: ModelProfileId; device: 'webgpu' | 'wasm' }>(
          {
            type: 'PRELOAD_MODEL',
            profileId,
          },
          [],
          {
            onProgress: (info) => {
              if (activePreloadJobId !== jobId) return;
              if (info.resetFiles) lastEmitByFile.clear();
              if (info.file && info.loadedBytes !== undefined && !info.fileDone) {
                const now = performance.now();
                const lastEmit = lastEmitByFile.get(info.file);
                if (lastEmit !== undefined && now - lastEmit < 150) return;
                lastEmitByFile.set(info.file, now);
              }
              emitStatus({ ...info, status: 'progress' });
            },
          },
        )
          .then(({ profileId: resolvedProfileId, device }) => {
            if (activePreloadJobId === jobId) {
              activePreloadJobId = null;
            }
            emitStatus({
              status: 'done',
              progressPercent: 100,
              message: `モデルの準備が完了しました。使用モデルは ${MODEL_PROFILES[resolvedProfileId].label}（${device === 'webgpu' ? 'WebGPU' : 'WASM'}）です。`,
            });
          })
          .catch((err: unknown) => {
            if (activePreloadJobId === jobId) {
              activePreloadJobId = null;
            }
            const errorInfo = toErrorInfo(err);
            emitStatus({
              status: 'error',
              message: errorInfo.message,
              error: errorInfo,
            });
          });
        return false;
      }

      case 'OFFSCREEN_CLEAR_CACHE': {
        callWorker({ type: 'CLEAR_CACHE' })
          .then(() => sendResponse({ ok: true }))
          .catch((err: unknown) => sendResponse({ ok: false, error: toErrorInfo(err) }));
        return true;
      }

      default:
        return false;
    }
  },
);

function toErrorInfo(err: unknown): ExtensionErrorInfo {
  if (
    typeof err === 'object' &&
    err !== null &&
    'code' in err &&
    'actionableHint' in err
  ) {
    return err as ExtensionErrorInfo;
  }
  return createErrorInfo(
    'INTERNAL_ERROR',
    err instanceof Error ? err.message : String(err),
  );
}
