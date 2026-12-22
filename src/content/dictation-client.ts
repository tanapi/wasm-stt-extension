import { createErrorInfo } from '../shared/constants.js';
import type {
  ExtensionErrorInfo,
  ExtensionMessage,
  TranscriptionPayload,
} from '../shared/types.js';
import { isValidExtensionMessage } from '../shared/validation.js';
import { FieldAdapter } from './field-adapter.js';
import { FloatingMicTrigger } from './mic-trigger.js';
import { DictationOverlay, formatStreamedTextForField } from './overlay.js';

export interface DictationClientOptions {
  readonly onOpenOptions?: () => void;
}

export function initializeDictationClient(
  options: DictationClientOptions = {},
): () => void {
  const fieldAdapter = new FieldAdapter();
  let capturedSessionId: string | null = null;
  let hasUninsertedText = false;

  const micTrigger = new FloatingMicTrigger(() => {
    if (capturedSessionId) return;
    const sessionId = `sess_${crypto.getRandomValues(new Uint32Array(4)).join('_')}`;
    const result = fieldAdapter.captureFocusedField(sessionId);
    if (!result.ok) {
      overlay.updateState(sessionId, 'error', { error: result.error });
      return;
    }

    capturedSessionId = sessionId;
    hasUninsertedText = false;
    micTrigger.setSessionActive(true);
    void (async () => {
      let response:
        | { ok?: boolean; error?: ExtensionErrorInfo; siteAccessRequired?: boolean }
        | undefined;
      try {
        response = await chrome.runtime.sendMessage({
          type: 'BG_TRIGGER_FROM_BUTTON',
          sessionId,
        } satisfies ExtensionMessage);
      } catch {
        // 拡張の再読み込みなどで接続を失った場合。
      }
      if (response?.ok || capturedSessionId !== sessionId) return;
      closeSession(sessionId);
      if (response?.siteAccessRequired) {
        micTrigger.setEnabled(false);
        return;
      }
      overlay.updateState(sessionId, 'error', {
        error: response?.error ?? createErrorInfo('INTERNAL_ERROR'),
      });
    })();
  });

  function closeSession(sessionId: string): void {
    fieldAdapter.releaseSession(sessionId);
    capturedSessionId = null;
    overlay.hide();
    micTrigger.setSessionActive(false);
  }

  function finishVoiceCommand(sessionId: string): void {
    if (hasUninsertedText) {
      overlay.showCompletedState(sessionId, false, '音声入力を終了しました。');
    } else {
      closeSession(sessionId);
    }
  }

  const overlay = new DictationOverlay({
    onStartManualRecording: (sessionId) => {
      void chrome.runtime.sendMessage({
        type: 'BG_START_MANUAL_RECORDING',
        sessionId,
      } satisfies ExtensionMessage);
    },

    onToggleVadMode: (sessionId, enabled) => {
      void chrome.runtime.sendMessage({
        type: 'BG_SET_VAD_MODE',
        sessionId,
        enabled,
      } satisfies ExtensionMessage);
    },

    onStopCaptureOnly: (sessionId) => {
      void chrome.runtime.sendMessage({
        type: 'BG_STOP_CAPTURE_ONLY',
        sessionId,
      } satisfies ExtensionMessage);
    },

    onStopRecording: (sessionId) => {
      void chrome.runtime.sendMessage({
        type: 'BG_STOP_RECORDING',
        sessionId,
      } satisfies ExtensionMessage);
    },

    onFinishSession: (sessionId) => {
      closeSession(sessionId);
      void chrome.runtime.sendMessage({
        type: 'BG_COMPLETE_INSERTION',
        sessionId,
      } satisfies ExtensionMessage);
    },

    onCancelSession: (sessionId) => {
      closeSession(sessionId);
      void chrome.runtime.sendMessage({
        type: 'BG_CANCEL_SESSION',
        sessionId,
      } satisfies ExtensionMessage);
    },

    onOpenOptions: () => {
      if (options.onOpenOptions) {
        options.onOpenOptions();
        return;
      }
      void chrome.runtime.sendMessage({
        type: 'BG_OPEN_OPTIONS',
      } satisfies ExtensionMessage);
    },
  });

  function streamResultToOriginalField(
    sessionId: string,
    payload: TranscriptionPayload,
    streamOptions: {
      appendNewline: boolean;
      pendingTranscriptions: number;
      vadEnabled?: boolean;
    },
  ): boolean {
    const captured = fieldAdapter.getCapturedRef(sessionId);
    const tagName = captured?.descriptor.tagName ?? 'TEXTAREA';
    const textToInsert = formatStreamedTextForField(payload.text, {
      tagName,
      appendNewline: streamOptions.appendNewline,
    });

    if (!textToInsert) {
      return true;
    }

    const res = fieldAdapter.insertIntoOriginalField(sessionId, textToInsert);
    if (res.ok) {
      overlay.recordStreamedSegment(sessionId, {
        insertedLength: res.insertedLength,
        pendingTranscriptions: streamOptions.pendingTranscriptions,
        fieldLabel: captured?.descriptor.fieldLabel,
        vadEnabled: streamOptions.vadEnabled,
      });
      return true;
    }

    if (res.error) {
      hasUninsertedText = true;
      overlay.showStreamInsertFallback(textToInsert, res.error);
    }
    return false;
  }

  chrome.runtime.onMessage.addListener(
    (rawMessage: unknown, sender: chrome.runtime.MessageSender, sendResponse) => {
      // 拡張機能自身からのメッセージのみ受け付ける
      if (sender.id !== chrome.runtime.id || sender.tab) {
        return false;
      }
      if (!isValidExtensionMessage(rawMessage)) {
        return false;
      }

      if (!('sessionId' in rawMessage) || rawMessage.sessionId !== capturedSessionId) {
        return false;
      }

      switch (rawMessage.type) {
        case 'CONTENT_STATE_UPDATE': {
          const captured = fieldAdapter.getCapturedRef(rawMessage.sessionId);
          overlay.updateState(rawMessage.sessionId, rawMessage.phase, {
            elapsedMs: rawMessage.elapsedMs,
            audioLevel: rawMessage.audioLevel,
            silenceProgress: rawMessage.silenceProgress,
            vadEnabled: rawMessage.vadEnabled,
            vadThresholdLevel: rawMessage.vadThresholdLevel,
            pendingTranscriptions: rawMessage.pendingTranscriptions,
            statusText: rawMessage.statusText,
            error: rawMessage.error,
            fieldLabel: captured?.descriptor.fieldLabel,
          });
          if (rawMessage.phase === 'error' || rawMessage.phase === 'idle') {
            fieldAdapter.releaseSession(rawMessage.sessionId);
            capturedSessionId = null;
            micTrigger.setSessionActive(false);
          }
          sendResponse({ ok: true });
          return false;
        }

        case 'CONTENT_APPEND_TRANSCRIPT': {
          // VAD 無音抽出セグメントごとに元のテキストエリアへ末尾改行付きで直接流し込む
          streamResultToOriginalField(rawMessage.sessionId, rawMessage.result, {
            appendNewline: true,
            pendingTranscriptions: rawMessage.pendingTranscriptions,
            vadEnabled: rawMessage.vadEnabled,
          });
          if (rawMessage.result.stopCommandTriggered) finishVoiceCommand(rawMessage.sessionId);
          sendResponse({ ok: true });
          return false;
        }

        case 'CONTENT_SHOW_REVIEW': {
          if (rawMessage.result) {
            // 手動録音完了時もそのまま元の入力欄へ直接流し込む
            const inserted = streamResultToOriginalField(
              rawMessage.sessionId,
              rawMessage.result,
              {
                appendNewline: false,
                pendingTranscriptions: 0,
                vadEnabled: rawMessage.vadEnabled,
              },
            );
            const status = !rawMessage.result.text.trim()
              ? '認識できる発話がありませんでした。'
              : inserted
                ? '入力欄に挿入しました。'
                : '入力欄への挿入を中止しました。';
            if (rawMessage.result.stopCommandTriggered) {
              finishVoiceCommand(rawMessage.sessionId);
            } else {
              overlay.showCompletedState(rawMessage.sessionId, rawMessage.vadEnabled, status);
            }
          } else {
            // 連続 VAD のマイク停止・全流し込み完了
            overlay.showCompletedState(rawMessage.sessionId, rawMessage.vadEnabled);
          }
          sendResponse({ ok: true });
          return false;
        }

        case 'CONTENT_CLEAR_SESSION': {
          closeSession(rawMessage.sessionId);
          sendResponse({ ok: true });
          return false;
        }

        default:
          return false;
      }
    },
  );
  micTrigger.setEnabled(true);
  return () => micTrigger.setEnabled(true);
}
