import {
  computeAudioDurationMs,
  computeRmsLevel,
  concatFloat32Arrays,
  resampleTo16kHz,
  zeroOutAudioChunks,
} from '../shared/audio.js';
import {
  MIN_AUDIO_DURATION_MS,
  TARGET_SAMPLE_RATE,
  createErrorInfo,
} from '../shared/constants.js';
import type { ExtensionErrorInfo, VadSettings } from '../shared/types.js';
import { VadDetector } from '../shared/vad.js';

export interface RecorderCallbacks {
  readonly onLevel: (info: {
    phase: 'waiting-speech' | 'recording';
    level: number;
    elapsedMs: number;
    silenceProgress?: number;
  }) => void;
  readonly onWaitingSpeech: () => void;
  readonly onSpeechStart: () => void;
  readonly onSegmentReady: (
    pcm16k: Float32Array,
    durationMs: number,
    reason: 'silence' | 'max-duration',
  ) => void;
  readonly onSilenceStop: () => void;
  readonly onWaitTimeout: () => void;
  readonly onMaxDurationReached: () => void;
}

export interface StopRecordingOutput {
  readonly pcm16k: Float32Array;
  readonly durationMs: number;
}

/**
 * Offscreen Document 内のオンメモリ 16kHz モノラル PCM 録音器（連続 VAD 対応）。
 * - 連続 VAD ON 時: 発話待機 ⇄ 発話録音 を繰り返し、無音検知ごとにセグメント PCM を抽出して
 *   マイクを閉じずに次ターンの待機へシームレス復帰する。
 * - 手動モード (VAD OFF) 時: 即時録音開始 → 手動停止または最大時間まで録音。
 * - すべての音声バッファは抽出後・キャンセル・タイムアウト時に必ずゼロクリア。
 */
export class MicrophoneRecorder {
  private mediaStream: MediaStream | null = null;
  private audioContext: AudioContext | null = null;
  private sourceNode: MediaStreamAudioSourceNode | null = null;
  private workletNode: AudioWorkletNode | null = null;
  private muteGainNode: GainNode | null = null;
  private vadDetector: VadDetector | null = null;
  private inputSampleRate = 48000;
  private recordingStartedAt = 0;
  private active = false;
  private startAttempt: object | null = null;
  private continuousVad = false;
  private maxRecordingSeconds = 45;
  private maxTimer: ReturnType<typeof setTimeout> | null = null;
  private lastLevelEmitAt = 0;
  private callbacks: RecorderCallbacks | null = null;

  async start(
    maxRecordingSeconds: number,
    vadSettings: VadSettings,
    continuousVad: boolean,
    callbacks: RecorderCallbacks,
  ): Promise<'waiting-speech' | 'recording'> {
    if (this.active || this.startAttempt) {
      throw createErrorInfo('SESSION_CONFLICT');
    }

    const attempt = {};
    this.startAttempt = attempt;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: {
          channelCount: 1,
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true,
        },
        video: false,
      }).catch((err: unknown) => {
        throw classifyMediaError(err);
      });
      if (this.startAttempt !== attempt) {
        stream.getTracks().forEach((track) => track.stop());
        throw createErrorInfo('SESSION_EXPIRED');
      }

      this.mediaStream = stream;
      const ctx = new AudioContext();
      this.audioContext = ctx;
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      if (this.startAttempt !== attempt) throw createErrorInfo('SESSION_EXPIRED');

      this.inputSampleRate = ctx.sampleRate;
      const processorUrl = chrome.runtime.getURL('offscreen/pcm-processor.js');
      await ctx.audioWorklet.addModule(processorUrl);
      if (this.startAttempt !== attempt) throw createErrorInfo('SESSION_EXPIRED');

      const source = ctx.createMediaStreamSource(stream);
      const worklet = new AudioWorkletNode(ctx, 'wasm-stt-pcm-processor', {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
      });
      // エコー防止のため出力ゲインは 0 に固定
      const muteGain = ctx.createGain();
      muteGain.gain.value = 0;

      const initialState = vadSettings.enabled ? 'waiting-speech' : 'recording';
      const detector = new VadDetector(
        {
          enabled: vadSettings.enabled,
          rmsThreshold: vadSettings.rmsThreshold,
          silenceStopMs: vadSettings.silenceStopMs,
          waitTimeoutMs: vadSettings.waitTimeoutMs,
        },
        initialState,
      );

      this.vadDetector = detector;
      this.continuousVad = continuousVad && vadSettings.enabled;
      this.maxRecordingSeconds = maxRecordingSeconds;
      this.callbacks = callbacks;
      this.lastLevelEmitAt = 0;
      this.active = true;

      if (initialState === 'recording') {
        this.recordingStartedAt = performance.now();
        this.armMaxDurationTimer();
      }

      worklet.port.onmessage = (event: MessageEvent<Float32Array>) => {
        const chunk = event.data;
        if (!(chunk instanceof Float32Array)) return;
        if (!this.active || !this.vadDetector) {
          chunk.fill(0);
          return;
        }

        const level = computeRmsLevel(chunk);
        const vadEvent = this.vadDetector.pushFrame(chunk, this.inputSampleRate);
        const now = performance.now();

        if (vadEvent.type === 'speech-start') {
          this.recordingStartedAt = now;
          this.armMaxDurationTimer();
          this.callbacks?.onSpeechStart();
          this.lastLevelEmitAt = now;
          this.callbacks?.onLevel({
            phase: 'recording',
            level,
            elapsedMs: 0,
            silenceProgress: 0,
          });
          return;
        }

        if (vadEvent.type === 'silence-stop') {
          if (this.continuousVad) {
            this.flushSegmentAndContinue('silence');
          } else {
            this.stopMediaInputOnly();
            this.callbacks?.onSilenceStop();
          }
          return;
        }

        if (vadEvent.type === 'wait-timeout') {
          const onWaitTimeout = this.callbacks?.onWaitTimeout;
          this.active = false;
          this.cleanupHardwareAndBuffers();
          onWaitTimeout?.();
          return;
        }

        if (now - this.lastLevelEmitAt >= 120) {
          this.lastLevelEmitAt = now;
          if (vadEvent.type === 'waiting') {
            this.callbacks?.onLevel({
              phase: 'waiting-speech',
              level,
              elapsedMs: vadEvent.waitElapsedMs,
            });
          } else {
            this.callbacks?.onLevel({
              phase: 'recording',
              level,
              elapsedMs: Math.max(0, Math.round(now - this.recordingStartedAt)),
              silenceProgress: vadEvent.silenceProgress,
            });
          }
        }
      };

      source.connect(worklet);
      worklet.connect(muteGain);
      muteGain.connect(ctx.destination);

      this.sourceNode = source;
      this.workletNode = worklet;
      this.muteGainNode = muteGain;

      return initialState;
    } catch (err) {
      if (this.startAttempt === attempt) {
        this.active = false;
        this.cleanupHardwareAndBuffers();
      }
      if (typeof err === 'object' && err !== null && 'actionableHint' in err) throw err;
      throw createErrorInfo('MIC_CAPTURE_ERROR', err instanceof Error ? err.message : String(err));
    } finally {
      if (this.startAttempt === attempt) this.startAttempt = null;
    }
  }

  /**
   * Worker 推論中の無発話タイムアウトを一時停止・再開する
   */
  setWaitTimeoutPaused(paused: boolean): void {
    this.vadDetector?.setWaitTimeoutPaused(paused);
  }

  resetWaitTimer(): void {
    this.vadDetector?.resetWaitTimer();
  }

  /**
   * 録音中に VAD 自動停止設定を動的に切り替える
   */
  updateVadSettings(vadSettings: VadSettings): void {
    this.continuousVad = vadSettings.enabled;
    this.vadDetector?.updateConfig({
      enabled: vadSettings.enabled,
      rmsThreshold: vadSettings.rmsThreshold,
      silenceStopMs: vadSettings.silenceStopMs,
      waitTimeoutMs: vadSettings.waitTimeoutMs,
    });
  }

  /**
   * マイクを停止し、録音中の発話があればその PCM を返す（待機中なら null）。
   */
  stopCaptureAndExtractOptionalPcm(
    trimTrailingSilence = false,
  ): StopRecordingOutput | null {
    if (!this.active || !this.vadDetector) {
      return null;
    }
    const wasRecording = this.vadDetector.getState() === 'recording';
    this.active = false;

    if (!wasRecording) {
      this.cleanupHardwareAndBuffers();
      return null;
    }

    const extracted = this.extractPcmFromDetector(trimTrailingSilence);
    this.cleanupHardwareAndBuffers();
    return extracted;
  }

  /**
   * 録音を停止し、16kHz モノラル PCM を返す（単発手動録音向け）。元チャンクは即座にゼロクリア。
   */
  stopAndExtractPcm(trimTrailingSilence = false): StopRecordingOutput {
    if (!this.active || !this.vadDetector) {
      throw createErrorInfo('SESSION_EXPIRED');
    }

    this.active = false;
    const rawSampleRate = this.inputSampleRate;
    const chunks = this.vadDetector.drainRecordedChunks(trimTrailingSilence);
    const merged = concatFloat32Arrays(chunks);
    zeroOutAudioChunks(chunks);

    // マイクデバイスと残存バッファを即座に解放・ゼロクリア
    this.cleanupHardwareAndBuffers();

    if (merged.length === 0) {
      throw createErrorInfo('EMPTY_AUDIO');
    }

    const pcm16k = resampleTo16kHz(merged, rawSampleRate, TARGET_SAMPLE_RATE);
    merged.fill(0);

    const durationMs = computeAudioDurationMs(pcm16k.length, TARGET_SAMPLE_RATE);
    if (durationMs < MIN_AUDIO_DURATION_MS) {
      pcm16k.fill(0);
      throw createErrorInfo('AUDIO_TOO_SHORT');
    }

    return { pcm16k, durationMs };
  }

  /**
   * 録音または待機をキャンセルし、すべての音声バッファとマイクデバイスを即座に解放する
   */
  cancel(): void {
    this.startAttempt = null;
    this.active = false;
    this.cleanupHardwareAndBuffers();
  }

  private flushSegmentAndContinue(reason: 'silence' | 'max-duration'): void {
    if (!this.vadDetector) return;
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }

    // タッチパッドや打鍵音などの短い衝撃音は推論へ送らずゼロクリア破棄して待機継続
    const hasVoice = this.vadDetector.hasEnoughSpeech();
    const extracted = hasVoice
      ? this.extractPcmFromDetector(reason === 'silence')
      : null;

    // マイクを開いたまま次の発話待機へリセット（未抽出チャンクも内部でゼロクリア）
    this.vadDetector.resetToWaiting();
    this.callbacks?.onWaitingSpeech();

    if (extracted) {
      this.callbacks?.onSegmentReady(extracted.pcm16k, extracted.durationMs, reason);
    }
  }

  private extractPcmFromDetector(
    trimTrailingSilence: boolean,
  ): StopRecordingOutput | null {
    if (!this.vadDetector) return null;
    const chunks = this.vadDetector.drainRecordedChunks(trimTrailingSilence);
    const merged = concatFloat32Arrays(chunks);
    zeroOutAudioChunks(chunks);

    if (merged.length === 0) {
      return null;
    }

    const pcm16k = resampleTo16kHz(
      merged,
      this.inputSampleRate,
      TARGET_SAMPLE_RATE,
    );
    merged.fill(0);

    const durationMs = computeAudioDurationMs(pcm16k.length, TARGET_SAMPLE_RATE);
    if (durationMs < MIN_AUDIO_DURATION_MS) {
      pcm16k.fill(0);
      return null;
    }
    return { pcm16k, durationMs };
  }

  private armMaxDurationTimer(): void {
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
    }
    this.maxTimer = setTimeout(() => {
      if (!this.active || this.vadDetector?.getState() !== 'recording') return;
      if (this.continuousVad) {
        this.flushSegmentAndContinue('max-duration');
      } else {
        this.stopMediaInputOnly();
        this.callbacks?.onMaxDurationReached();
      }
    }, this.maxRecordingSeconds * 1000);
  }

  private stopMediaInputOnly(): void {
    if (this.maxTimer) {
      clearTimeout(this.maxTimer);
      this.maxTimer = null;
    }
    if (this.workletNode) {
      this.workletNode.port.onmessage = null;
      try {
        this.workletNode.port.postMessage({ type: 'stop' });
        this.workletNode.port.close();
      } catch {
        // ignore
      }
      try {
        this.workletNode.disconnect();
      } catch {
        // ignore
      }
      this.workletNode = null;
    }
    if (this.sourceNode) {
      try {
        this.sourceNode.disconnect();
      } catch {
        // ignore
      }
      this.sourceNode = null;
    }
    if (this.muteGainNode) {
      try {
        this.muteGainNode.disconnect();
      } catch {
        // ignore
      }
      this.muteGainNode = null;
    }
    if (this.mediaStream) {
      this.mediaStream.getTracks().forEach((track) => track.stop());
      this.mediaStream = null;
    }
    if (this.audioContext) {
      void this.audioContext.close().catch(() => {});
      this.audioContext = null;
    }
  }

  private cleanupHardwareAndBuffers(): void {
    this.stopMediaInputOnly();
    if (this.vadDetector) {
      this.vadDetector.dispose();
      this.vadDetector = null;
    }
    this.callbacks = null;
  }
}

function classifyMediaError(err: unknown): ExtensionErrorInfo {
  const domErr = err as { name?: string; message?: string } | undefined;
  const name = domErr?.name ?? '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return createErrorInfo('MIC_PERMISSION_REQUIRED');
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return createErrorInfo('MIC_NOT_FOUND');
  }
  return createErrorInfo('MIC_CAPTURE_ERROR', domErr?.message ?? name);
}
