/**
 * wasm-stt-extension — 共有型定義
 * プライバシー設計: 音声データや文字起こしテキストはログやストレージ用の型に絶対に含めない。
 */

export type DictationPhase =
  | 'idle'
  | 'preparing'
  | 'waiting-speech'
  | 'ready-manual'
  | 'recording'
  | 'processing'
  | 'review'
  | 'error';

export type ModelProfileId = 'whisper-small-webgpu' | 'whisper-base-wasm' | 'whisper-large-v3-turbo';

export type ModelSelection = 'auto' | ModelProfileId;

export type EncoderDtype = 'fp32' | 'fp16' | 'q8' | 'q4';

export type ModelDtype = {
  readonly encoder_model: EncoderDtype;
  readonly decoder_model_merged: 'q4';
};

export interface ModelProfile {
  readonly id: ModelProfileId;
  readonly label: string;
  readonly modelId: string;
  readonly revision: string;
  readonly dtype: ModelDtype;
}

export type ErrorCode =
  | 'UNSUPPORTED_FIELD'
  | 'FIELD_NOT_FOUND'
  | 'FIELD_CHANGED_OR_DETACHED'
  | 'MIC_PERMISSION_REQUIRED'
  | 'MIC_PERMISSION_DENIED'
  | 'MIC_NOT_FOUND'
  | 'MIC_CAPTURE_ERROR'
  | 'WEBGPU_UNAVAILABLE'
  | 'MODEL_OFFLINE_NOT_CACHED'
  | 'MODEL_DOWNLOAD_FAILED'
  | 'INFERENCE_FAILED'
  | 'MEMORY_PRESSURE'
  | 'SESSION_CONFLICT'
  | 'SESSION_EXPIRED'
  | 'EMPTY_AUDIO'
  | 'AUDIO_TOO_SHORT'
  | 'VAD_WAIT_TIMEOUT'
  | 'TAB_NAVIGATED'
  | 'INVALID_MESSAGE'
  | 'INTERNAL_ERROR';

export interface ExtensionErrorInfo {
  readonly code: ErrorCode;
  readonly message: string;
  readonly actionableHint: string;
  readonly recoverable: boolean;
  readonly openOptions?: boolean;
}

export interface TargetFieldDescriptor {
  readonly fieldId: string;
  readonly tagName: 'TEXTAREA' | 'INPUT';
  readonly inputType: string;
  readonly selectionStart: number;
  readonly selectionEnd: number;
  readonly fieldLabel: string;
}

export interface SessionTarget {
  readonly tabId: number;
  readonly frameId: number;
  readonly sitePattern?: string;
}

export interface DictationSession {
  readonly sessionId: string;
  readonly phase: DictationPhase;
  readonly target: SessionTarget;
  readonly startedAt: number;
  readonly recordingStartedAt?: number;
  readonly processingStartedAt?: number;
  readonly durationMs?: number;
  readonly completedSegments?: number;
  readonly pendingTranscriptions?: number;
  readonly error?: ExtensionErrorInfo;
}

export interface TranscriptionPayload {
  readonly text: string;
  readonly stopCommandTriggered: boolean;
}

export interface VadSettings {
  readonly enabled: boolean;
  readonly rmsThreshold: number;
  readonly silenceStopMs: number;
  readonly waitTimeoutMs: number;
}

export interface ExtensionSettings {
  readonly modelProfileId: ModelSelection;
  readonly maxRecordingSeconds: number;
  readonly vad: VadSettings;
}

export interface ModelDownloadProgress {
  readonly progressPercent?: number;
  readonly file?: string;
  readonly loadedBytes?: number;
  readonly totalBytes?: number;
  readonly fileDone?: boolean;
  readonly resetFiles?: boolean;
  readonly expectedFiles?: readonly string[];
}

/**
 * 拡張機能コンポーネント間のメッセージプロトコル
 */
export type ExtensionMessage =
  // Background -> Content
  | {
      readonly type: 'CONTENT_STATE_UPDATE';
      readonly sessionId: string;
      readonly phase: DictationPhase;
      readonly elapsedMs?: number;
      readonly audioLevel?: number;
      readonly silenceProgress?: number;
      readonly vadEnabled?: boolean;
      readonly vadThresholdLevel?: number;
      readonly pendingTranscriptions?: number;
      readonly statusText?: string;
      readonly error?: ExtensionErrorInfo;
    }
  | {
      readonly type: 'CONTENT_APPEND_TRANSCRIPT';
      readonly sessionId: string;
      readonly segmentIndex: number;
      readonly result: TranscriptionPayload;
      readonly pendingTranscriptions: number;
      readonly vadEnabled?: boolean;
    }
  | {
      readonly type: 'CONTENT_SHOW_REVIEW';
      readonly sessionId: string;
      readonly result?: TranscriptionPayload;
      readonly vadEnabled?: boolean;
    }
  | {
      readonly type: 'CONTENT_CLEAR_SESSION';
      readonly sessionId: string;
    }
  // Content -> Background
  | {
      readonly type: 'BG_TRIGGER_FROM_BUTTON';
      readonly sessionId: string;
    }
  | {
      readonly type: 'BG_START_MANUAL_RECORDING';
      readonly sessionId: string;
    }
  | {
      readonly type: 'BG_SET_VAD_MODE';
      readonly sessionId?: string;
      readonly enabled: boolean;
    }
  | {
      readonly type: 'BG_STOP_CAPTURE_ONLY';
      readonly sessionId: string;
    }
  | {
      readonly type: 'BG_STOP_RECORDING';
      readonly sessionId: string;
    }
  | {
      readonly type: 'BG_CANCEL_SESSION';
      readonly sessionId: string;
    }
  | {
      readonly type: 'BG_COMPLETE_INSERTION';
      readonly sessionId: string;
    }
  | {
      readonly type: 'BG_OPEN_OPTIONS';
    }
  // Background -> Offscreen
  | {
      readonly type: 'OFFSCREEN_PING';
    }
  | {
      readonly type: 'OFFSCREEN_START_RECORDING';
      readonly sessionId: string;
      readonly maxRecordingSeconds: number;
      readonly vad: VadSettings;
      readonly settings: ExtensionSettings;
      readonly continuousVad: boolean;
    }
  | {
      readonly type: 'OFFSCREEN_UPDATE_VAD_MODE';
      readonly sessionId: string;
      readonly vad: VadSettings;
    }
  | {
      readonly type: 'OFFSCREEN_STOP_CAPTURE_ONLY';
      readonly sessionId: string;
      readonly transcribeCurrentIfRecording?: boolean;
    }
  | {
      readonly type: 'OFFSCREEN_STOP_AND_TRANSCRIBE';
      readonly sessionId: string;
      readonly trimTrailingSilence?: boolean;
    }
  | {
      readonly type: 'OFFSCREEN_CANCEL_RECORDING';
      readonly sessionId: string;
    }
  | {
      readonly type: 'OFFSCREEN_PRELOAD_MODEL';
      readonly jobId: string;
      readonly profileId: ModelSelection;
    }
  | {
      readonly type: 'OFFSCREEN_CLEAR_CACHE';
    }
  | ({
      readonly type: 'OFFSCREEN_PRELOAD_STATUS';
      readonly jobId: string;
      readonly profileId: ModelSelection;
      readonly status: 'starting' | 'progress' | 'done' | 'error';
      readonly message: string;
      readonly error?: ExtensionErrorInfo;
    } & ModelDownloadProgress)
  | {
      readonly type: 'OFFSCREEN_WAITING_SPEECH';
      readonly sessionId: string;
    }
  | {
      readonly type: 'OFFSCREEN_RECORDING_STARTED';
      readonly sessionId: string;
    }
  | {
      readonly type: 'OFFSCREEN_AUDIO_LEVEL';
      readonly sessionId: string;
      readonly phase: 'waiting-speech' | 'recording';
      readonly level: number;
      readonly elapsedMs: number;
      readonly silenceProgress?: number;
    }
  | {
      readonly type: 'OFFSCREEN_AUTO_STOP_TRIGGERED';
      readonly sessionId: string;
      readonly reason: 'silence' | 'max-duration';
    }
  | {
      readonly type: 'OFFSCREEN_WAIT_TIMEOUT';
      readonly sessionId: string;
    }
  | {
      readonly type: 'OFFSCREEN_TRANSCRIPTION_PROGRESS';
      readonly sessionId: string;
      readonly stage: 'loading-model' | 'transcribing';
      readonly progressPercent?: number;
      readonly message: string;
    }
  | {
      readonly type: 'OFFSCREEN_SEGMENT_QUEUED';
      readonly sessionId: string;
      readonly pendingTranscriptions: number;
      readonly reason: 'silence' | 'max-duration' | 'manual';
    }
  | {
      readonly type: 'OFFSCREEN_SEGMENT_RESULT';
      readonly sessionId: string;
      readonly segmentIndex: number;
      readonly result: TranscriptionPayload;
      readonly pendingTranscriptions: number;
    }
  | {
      readonly type: 'OFFSCREEN_TRANSCRIPTION_RESULT';
      readonly sessionId: string;
      readonly result: TranscriptionPayload;
    }
  | {
      readonly type: 'OFFSCREEN_ERROR';
      readonly sessionId: string;
      readonly error: ExtensionErrorInfo;
    }
  // Options -> Background
  | {
      readonly type: 'OPTIONS_ENABLE_SITE';
      readonly pattern: string;
      readonly tabId: number;
    }
  | {
      readonly type: 'OPTIONS_PRELOAD_MODEL';
      readonly jobId: string;
      readonly profileId: ModelSelection;
    }
  | {
      readonly type: 'OPTIONS_CLEAR_MODEL_CACHE';
    };
