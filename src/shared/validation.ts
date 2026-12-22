import { MODEL_PROFILES, OPTIONS_PAGE_PATH } from './constants.js';
import { isSiteMatchPattern } from './site-access.js';
import type { ExtensionMessage, ModelSelection } from './types.js';

const KNOWN_MESSAGE_TYPES = new Set<ExtensionMessage['type']>([
  'BG_TRIGGER_FROM_BUTTON',
  'CONTENT_STATE_UPDATE',
  'CONTENT_APPEND_TRANSCRIPT',
  'CONTENT_SHOW_REVIEW',
  'CONTENT_CLEAR_SESSION',
  'BG_START_MANUAL_RECORDING',
  'BG_SET_VAD_MODE',
  'BG_STOP_CAPTURE_ONLY',
  'BG_STOP_RECORDING',
  'BG_CANCEL_SESSION',
  'BG_COMPLETE_INSERTION',
  'BG_OPEN_OPTIONS',
  'OFFSCREEN_PING',
  'OFFSCREEN_START_RECORDING',
  'OFFSCREEN_UPDATE_VAD_MODE',
  'OFFSCREEN_STOP_CAPTURE_ONLY',
  'OFFSCREEN_STOP_AND_TRANSCRIBE',
  'OFFSCREEN_CANCEL_RECORDING',
  'OFFSCREEN_PRELOAD_MODEL',
  'OFFSCREEN_CLEAR_CACHE',
  'OFFSCREEN_PRELOAD_STATUS',
  'OFFSCREEN_WAITING_SPEECH',
  'OFFSCREEN_RECORDING_STARTED',
  'OFFSCREEN_AUDIO_LEVEL',
  'OFFSCREEN_AUTO_STOP_TRIGGERED',
  'OFFSCREEN_WAIT_TIMEOUT',
  'OFFSCREEN_TRANSCRIPTION_PROGRESS',
  'OFFSCREEN_SEGMENT_QUEUED',
  'OFFSCREEN_SEGMENT_RESULT',
  'OFFSCREEN_TRANSCRIPTION_RESULT',
  'OFFSCREEN_ERROR',
  'OPTIONS_PRELOAD_MODEL',
  'OPTIONS_ENABLE_SITE',
  'OPTIONS_CLEAR_MODEL_CACHE',
]);

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isValidSessionId(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length >= 8 &&
    value.length <= 128 &&
    /^[a-zA-Z0-9_-]+$/.test(value)
  );
}

export function isValidModelSelection(value: unknown): value is ModelSelection {
  return value === 'auto' ||
    (typeof value === 'string' && Object.prototype.hasOwnProperty.call(MODEL_PROFILES, value));
}

function isTranscriptionResult(value: unknown): boolean {
  return isRecord(value) &&
    typeof value.text === 'string' && typeof value.stopCommandTriggered === 'boolean';
}

/**
 * ランタイムメッセージの型・最低限の構造を厳格に検証する（ページ DOM からの信頼できないペイロード対策）
 */
export function isValidExtensionMessage(raw: unknown): raw is ExtensionMessage {
  if (!isRecord(raw) || typeof raw.type !== 'string') {
    return false;
  }
  if (!KNOWN_MESSAGE_TYPES.has(raw.type as ExtensionMessage['type'])) {
    return false;
  }

  switch (raw.type) {
    case 'BG_TRIGGER_FROM_BUTTON':
    case 'CONTENT_CLEAR_SESSION':
    case 'BG_START_MANUAL_RECORDING':
    case 'BG_STOP_CAPTURE_ONLY':
    case 'BG_STOP_RECORDING':
    case 'BG_CANCEL_SESSION':
    case 'BG_COMPLETE_INSERTION':
    case 'OFFSCREEN_STOP_AND_TRANSCRIBE':
    case 'OFFSCREEN_STOP_CAPTURE_ONLY':
    case 'OFFSCREEN_CANCEL_RECORDING':
    case 'OFFSCREEN_WAITING_SPEECH':
    case 'OFFSCREEN_RECORDING_STARTED':
    case 'OFFSCREEN_WAIT_TIMEOUT':
      return isValidSessionId(raw.sessionId);

    case 'OFFSCREEN_SEGMENT_QUEUED':
      return (
        isValidSessionId(raw.sessionId) &&
        typeof raw.pendingTranscriptions === 'number'
      );

    case 'CONTENT_APPEND_TRANSCRIPT':
    case 'OFFSCREEN_SEGMENT_RESULT':
      return (
        isValidSessionId(raw.sessionId) &&
        typeof raw.segmentIndex === 'number' &&
        isTranscriptionResult(raw.result) &&
        typeof raw.pendingTranscriptions === 'number'
      );

    case 'BG_SET_VAD_MODE':
      return (
        typeof raw.enabled === 'boolean' &&
        (raw.sessionId === undefined || isValidSessionId(raw.sessionId))
      );

    case 'OFFSCREEN_UPDATE_VAD_MODE':
      return isValidSessionId(raw.sessionId) && isRecord(raw.vad);

    case 'OFFSCREEN_AUTO_STOP_TRIGGERED':
      return (
        isValidSessionId(raw.sessionId) &&
        (raw.reason === 'silence' || raw.reason === 'max-duration')
      );

    case 'CONTENT_STATE_UPDATE':
      return isValidSessionId(raw.sessionId) && typeof raw.phase === 'string';

    case 'CONTENT_SHOW_REVIEW':
      return isValidSessionId(raw.sessionId) &&
        (raw.result === undefined || isTranscriptionResult(raw.result));

    case 'OFFSCREEN_TRANSCRIPTION_RESULT':
      return isValidSessionId(raw.sessionId) &&
        isTranscriptionResult(raw.result);

    case 'OFFSCREEN_START_RECORDING':
      return (
        isValidSessionId(raw.sessionId) &&
        typeof raw.maxRecordingSeconds === 'number' &&
        raw.maxRecordingSeconds > 0 &&
        raw.maxRecordingSeconds <= 300 &&
        isRecord(raw.vad) &&
        isRecord(raw.settings) &&
        isValidModelSelection(raw.settings.modelProfileId)
      );

    case 'OFFSCREEN_AUDIO_LEVEL':
      return (
        isValidSessionId(raw.sessionId) &&
        typeof raw.level === 'number' &&
        typeof raw.elapsedMs === 'number'
      );

    case 'OFFSCREEN_TRANSCRIPTION_PROGRESS':
      return (
        isValidSessionId(raw.sessionId) &&
        typeof raw.stage === 'string' &&
        typeof raw.message === 'string'
      );

    case 'OFFSCREEN_ERROR':
      return isValidSessionId(raw.sessionId) && isRecord(raw.error) && typeof raw.error.code === 'string';

    case 'OPTIONS_ENABLE_SITE':
      return typeof raw.tabId === 'number' && Number.isInteger(raw.tabId) && raw.tabId >= 0 &&
        isSiteMatchPattern(raw.pattern);

    case 'OFFSCREEN_PRELOAD_MODEL':
    case 'OPTIONS_PRELOAD_MODEL':
      return isValidSessionId(raw.jobId) && isValidModelSelection(raw.profileId);

    case 'OFFSCREEN_PRELOAD_STATUS':
      return (
        isValidSessionId(raw.jobId) &&
        isValidModelSelection(raw.profileId) &&
        (raw.status === 'starting' || raw.status === 'progress' ||
          raw.status === 'done' || raw.status === 'error') &&
        typeof raw.message === 'string' &&
        (raw.file === undefined || typeof raw.file === 'string') &&
        (raw.expectedFiles === undefined ||
          (Array.isArray(raw.expectedFiles) && raw.expectedFiles.every((file) => typeof file === 'string')))
      );

    case 'BG_OPEN_OPTIONS':
    case 'OFFSCREEN_PING':
    case 'OFFSCREEN_CLEAR_CACHE':
    case 'OPTIONS_CLEAR_MODEL_CACHE':
      return true;

    default:
      return false;
  }
}

/**
 * 送信元（chrome.runtime.MessageSender）が拡張機能自身からのものか検証
 */
export function isTrustedExtensionSender(
  sender: { id?: string; url?: string } | undefined,
  expectedExtensionId: string,
): boolean {
  if (!sender || sender.id !== expectedExtensionId) {
    return false;
  }
  return true;
}

export function isExtensionPageSender(
  sender: { id?: string; url?: string } | undefined,
  expectedExtensionId: string,
): boolean {
  if (!isTrustedExtensionSender(sender, expectedExtensionId)) {
    return false;
  }
  return Boolean(sender?.url?.startsWith(`chrome-extension://${expectedExtensionId}/`));
}

export function isOptionsPageSender(
  sender:
    | { id?: string; url?: string; frameId?: number; tab?: { id?: number } }
    | undefined,
  expectedExtensionId: string,
): boolean {
  if (!isExtensionPageSender(sender, expectedExtensionId)) {
    return false;
  }
  if (sender?.tab?.id === undefined || sender.frameId !== 0 || !sender.url) {
    return false;
  }
  try {
    const url = new URL(sender.url);
    return url.pathname === `/${OPTIONS_PAGE_PATH}`;
  } catch {
    return false;
  }
}
