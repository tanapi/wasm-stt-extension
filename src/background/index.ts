import {
  OFFSCREEN_DOCUMENT_PATH,
  createErrorInfo,
} from '../shared/constants.js';
import { getSiteMatchPattern } from '../shared/site-access.js';
import { loadSettings, saveVadSettings } from '../shared/storage.js';
import type {
  DictationSession,
  ExtensionErrorInfo,
  ExtensionMessage,
} from '../shared/types.js';
import {
  isExtensionPageSender,
  isOptionsPageSender,
  isTrustedExtensionSender,
  isValidExtensionMessage,
} from '../shared/validation.js';
import { SessionManager } from './session-manager.js';
import { enableInTab, syncSiteAccess } from './site-access.js';

const STORAGE_KEY_ACTIVE_SESSION = 'koetype_active_session_meta';
const sessionManager = new SessionManager();

let creatingOffscreen: Promise<void> | null = null;

async function persistSessionMeta(session: DictationSession | null): Promise<void> {
  // 音声や文字起こしは一切含まないセッション状態メタデータのみを session storage に保持（SW サスペンド復帰対策）
  if (!chrome.storage?.session) return;
  try {
    if (session) {
      await chrome.storage.session.set({ [STORAGE_KEY_ACTIVE_SESSION]: session });
    } else {
      await chrome.storage.session.remove(STORAGE_KEY_ACTIVE_SESSION);
    }
  } catch {
    // ignore
  }
}

async function hydrateSessionMeta(): Promise<void> {
  if (sessionManager.getActiveSession() || !chrome.storage?.session) return;
  try {
    const res = await chrome.storage.session.get(STORAGE_KEY_ACTIVE_SESSION);
    const saved = res[STORAGE_KEY_ACTIVE_SESSION] as DictationSession | undefined;
    if (saved && !sessionManager.getActiveSession()) {
      sessionManager.restoreSession(saved);
    }
  } catch {
    // ignore
  }
}

async function hasOffscreenDocument(): Promise<boolean> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_DOCUMENT_PATH);
  if (chrome.runtime.getContexts) {
    const contexts = await chrome.runtime.getContexts({
      contextTypes: [chrome.runtime.ContextType.OFFSCREEN_DOCUMENT],
      documentUrls: [offscreenUrl],
    });
    return contexts.length > 0;
  }
  return false;
}

async function waitForOffscreenReady(): Promise<void> {
  for (let attempt = 0; attempt < 25; attempt++) {
    try {
      const res = (await chrome.runtime.sendMessage({
        type: 'OFFSCREEN_PING',
      } satisfies ExtensionMessage)) as { ok?: boolean } | undefined;
      if (res?.ok) {
        return;
      }
    } catch {
      // Offscreen スクリプトのリスナー登録完了まで短い間隔でリトライ
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error('Offscreen document did not respond to ping');
}

async function ensureOffscreenDocument(): Promise<void> {
  if (await hasOffscreenDocument()) {
    await waitForOffscreenReady();
    return;
  }
  if (creatingOffscreen) {
    await creatingOffscreen;
    return;
  }

  creatingOffscreen = (async () => {
    const reasons: chrome.offscreen.Reason[] = [chrome.offscreen.Reason.USER_MEDIA];
    if ('WORKERS' in chrome.offscreen.Reason) {
      reasons.push(chrome.offscreen.Reason.WORKERS);
    }
    try {
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons,
        justification:
          'ローカルマイク音声のキャプチャおよび Dedicated Worker 上でのオンデバイス音声認識推論のため',
      });
    } catch {
      // WORKERS reason が非対応の場合は USER_MEDIA のみで再試行
      await chrome.offscreen.createDocument({
        url: OFFSCREEN_DOCUMENT_PATH,
        reasons: [chrome.offscreen.Reason.USER_MEDIA],
        justification: 'ローカルマイク音声のキャプチャとオンデバイス音声認識のため',
      });
    }
    await waitForOffscreenReady();
  })();

  try {
    await creatingOffscreen;
  } finally {
    creatingOffscreen = null;
  }
}

async function sendToTab(
  tabId: number,
  frameId: number,
  message: ExtensionMessage,
): Promise<unknown> {
  try {
    return await chrome.tabs.sendMessage(tabId, message, { frameId });
  } catch {
    return null;
  }
}

async function handleStartDictation(
  sender: chrome.runtime.MessageSender,
  sessionId: string,
): Promise<{ ok: boolean; error?: ExtensionErrorInfo; siteAccessRequired?: boolean }> {
  const tabId = sender.tab?.id;
  if (tabId === undefined || sender.frameId !== 0) return { ok: false };

  let sitePattern: string | undefined;
  if (!isOptionsPageSender(sender, chrome.runtime.id)) {
    const pattern = getSiteMatchPattern(sender.url);
    if (!pattern) return { ok: false };
    if (!(await chrome.permissions.contains({ origins: [pattern] }))) {
      return { ok: false, siteAccessRequired: true };
    }
    sitePattern = pattern;
  }

  const settings = await loadSettings();
  await hydrateSessionMeta();
  if (sessionManager.getActiveSession()) {
    return { ok: false, error: createErrorInfo('SESSION_CONFLICT') };
  }

  const session = sessionManager.beginPreparing(
    sitePattern ? { tabId, frameId: 0, sitePattern } : { tabId, frameId: 0 },
    sessionId,
  );
  await persistSessionMeta(session);
  void startOffscreenCapture(session, settings);
  return { ok: true };
}

async function startOffscreenCapture(
  session: DictationSession,
  settings: Awaited<ReturnType<typeof loadSettings>>,
): Promise<void> {
  const thresholdDisplayLevel = Math.min(1, settings.vad.rmsThreshold * 3.5);

  const ready = await sendToTab(session.target.tabId, session.target.frameId, {
    type: 'CONTENT_STATE_UPDATE',
    sessionId: session.sessionId,
    phase: 'preparing',
    vadEnabled: settings.vad.enabled,
    vadThresholdLevel: thresholdDisplayLevel,
    statusText: 'マイクを準備しています...',
  });
  if (!ready) {
    await handleCancelSession(session.sessionId);
    return;
  }

  try {
    await ensureOffscreenDocument();
    if (sessionManager.getActiveSession()?.sessionId !== session.sessionId) return;
    const startRes = (await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_START_RECORDING',
      sessionId: session.sessionId,
      maxRecordingSeconds: settings.maxRecordingSeconds,
      vad: settings.vad,
      settings,
      continuousVad: settings.vad.enabled,
    } satisfies ExtensionMessage)) as
      | { ok?: boolean; phase?: 'waiting-speech' | 'recording'; error?: ExtensionErrorInfo }
      | undefined;

    if (!startRes?.ok) {
      const error = startRes?.error ?? createErrorInfo('MIC_CAPTURE_ERROR');
      await failSession(session.sessionId, error);
    }
  } catch (err) {
    await failSession(
      session.sessionId,
      createErrorInfo(
        'MIC_CAPTURE_ERROR',
        err instanceof Error ? err.message : String(err),
      ),
    );
  }
}

async function handleStopCaptureOnly(sessionId: string): Promise<void> {
  const active = sessionManager.getActiveSession();
  if (!active || active.sessionId !== sessionId) {
    return;
  }

  const settings = await loadSettings();
  let pendingTranscriptions = active.pendingTranscriptions ?? 0;

  if (await hasOffscreenDocument()) {
    const res = (await chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_STOP_CAPTURE_ONLY',
        sessionId,
        transcribeCurrentIfRecording: true,
      } satisfies ExtensionMessage)
      .catch(() => null)) as { pendingTranscriptions?: number } | null;
    if (res && typeof res.pendingTranscriptions === 'number') {
      pendingTranscriptions = res.pendingTranscriptions;
    }
  }

  sessionManager.updateSegmentCounts(sessionId, { pendingTranscriptions });

  if (pendingTranscriptions > 0) {
    const proc = sessionManager.markProcessing(sessionId);
    if (proc) {
      await persistSessionMeta(proc);
      await sendToTab(proc.target.tabId, proc.target.frameId, {
        type: 'CONTENT_STATE_UPDATE',
        sessionId: proc.sessionId,
        phase: 'processing',
        vadEnabled: settings.vad.enabled,
        pendingTranscriptions,
        statusText: `残りの文字起こしを完了しています (${pendingTranscriptions}件)...`,
      });
    }
    return;
  }

  if ((active.completedSegments ?? 0) > 0) {
    const reviewSession = sessionManager.markReview(sessionId);
    if (reviewSession) {
      await persistSessionMeta(reviewSession);
      await sendToTab(reviewSession.target.tabId, reviewSession.target.frameId, {
        type: 'CONTENT_SHOW_REVIEW',
        sessionId: reviewSession.sessionId,
        vadEnabled: settings.vad.enabled,
      });
    }
    return;
  }

  await handleCancelSession(sessionId);
}

async function handleStartManualRecording(sessionId: string): Promise<void> {
  const active = sessionManager.getActiveSession();
  if (!active || active.sessionId !== sessionId || active.phase !== 'ready-manual') {
    return;
  }
  const settings = await loadSettings();
  await startOffscreenCapture(active, {
    ...settings,
    vad: { ...settings.vad, enabled: false },
  });
}

async function handleSetVadMode(
  sessionId: string | undefined,
  enabled: boolean,
): Promise<void> {
  const settings = await loadSettings();
  const vad = { ...settings.vad, enabled };
  await saveVadSettings(vad);

  const active = sessionManager.getActiveSession();
  if (!active || (sessionId && active.sessionId !== sessionId)) {
    return;
  }

  const thresholdDisplayLevel = Math.min(1, vad.rmsThreshold * 3.5);

  if (active.phase === 'waiting-speech' && !enabled) {
    // 発話待機中に VAD OFF へ切替: マイク監視を止めて手動録音ボタン表示へ移行
    if (await hasOffscreenDocument()) {
      await chrome.runtime
        .sendMessage({
          type: 'OFFSCREEN_CANCEL_RECORDING',
          sessionId: active.sessionId,
        } satisfies ExtensionMessage)
        .catch(() => {});
    }
    const manualSession = sessionManager.markReadyManual(active.sessionId);
    if (!manualSession) return;
    await persistSessionMeta(manualSession);
    await sendToTab(manualSession.target.tabId, manualSession.target.frameId, {
      type: 'CONTENT_STATE_UPDATE',
      sessionId: manualSession.sessionId,
      phase: 'ready-manual',
      vadEnabled: false,
      vadThresholdLevel: thresholdDisplayLevel,
      statusText: '手動録音モード — 「録音開始」ボタンを押して話してください',
    });
    return;
  }

  if ((active.phase === 'ready-manual' || active.phase === 'review') && enabled) {
    // 手動待機中またはレビュー中に VAD ON へ切替: 連続発話待機監視を開始
    await startOffscreenCapture(active, { ...settings, vad });
    return;
  }

  if (active.phase === 'recording') {
    // 録音中の動的切替: 無音自動停止の ON/OFF を即座に反映
    if (await hasOffscreenDocument()) {
      await chrome.runtime
        .sendMessage({
          type: 'OFFSCREEN_UPDATE_VAD_MODE',
          sessionId: active.sessionId,
          vad,
        } satisfies ExtensionMessage)
        .catch(() => {});
    }
    await sendToTab(active.target.tabId, active.target.frameId, {
      type: 'CONTENT_STATE_UPDATE',
      sessionId: active.sessionId,
      phase: 'recording',
      vadEnabled: enabled,
      vadThresholdLevel: thresholdDisplayLevel,
      statusText: enabled
        ? '録音中（無音を検知すると自動で文字起こしを開始）'
        : '録音中（手動モード — 停止ボタンで終了）',
    });
  }
}

async function handleStopDictation(
  sessionId: string,
  options: { trimTrailingSilence?: boolean; reason?: 'manual' | 'silence' | 'max-duration' } = {},
): Promise<void> {
  const session = sessionManager.markProcessing(sessionId);
  if (!session) {
    return;
  }
  await persistSessionMeta(session);

  const settings = await loadSettings();
  await sendToTab(session.target.tabId, session.target.frameId, {
    type: 'CONTENT_STATE_UPDATE',
    sessionId: session.sessionId,
    phase: 'processing',
    vadEnabled: settings.vad.enabled,
    statusText:
      options.reason === 'silence'
        ? '無音を検知しました — ローカルモデルで文字起こし中...'
        : 'ローカルモデルで文字起こし中...',
  });

  try {

    await ensureOffscreenDocument();
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_STOP_AND_TRANSCRIBE',
      sessionId: session.sessionId,
      trimTrailingSilence: options.trimTrailingSilence ?? false,
    } satisfies ExtensionMessage);
  } catch (err) {
    await failSession(
      session.sessionId,
      createErrorInfo(
        'INFERENCE_FAILED',
        err instanceof Error ? err.message : String(err),
      ),
    );
  }
}

async function handleCancelSession(sessionId: string): Promise<void> {
  const ended = sessionManager.completeOrCancel(sessionId);
  if (!ended) return;
  await persistSessionMeta(null);

  if (await hasOffscreenDocument()) {
    await chrome.runtime
      .sendMessage({
        type: 'OFFSCREEN_CANCEL_RECORDING',
        sessionId,
      } satisfies ExtensionMessage)
      .catch(() => {});
  }

  await sendToTab(ended.target.tabId, ended.target.frameId, {
    type: 'CONTENT_CLEAR_SESSION',
    sessionId: ended.sessionId,
  });
}

async function failSession(
  sessionId: string,
  error: ExtensionErrorInfo,
): Promise<void> {
  const failed = sessionManager.markError(sessionId, error);
  if (!failed) return;
  sessionManager.completeOrCancel(failed.sessionId);
  await persistSessionMeta(null);

  if (await hasOffscreenDocument()) {
    await chrome.runtime.sendMessage({
      type: 'OFFSCREEN_CANCEL_RECORDING',
      sessionId: failed.sessionId,
    } satisfies ExtensionMessage).catch(() => {});
  }

  await sendToTab(failed.target.tabId, failed.target.frameId, {
    type: 'CONTENT_STATE_UPDATE',
    sessionId: failed.sessionId,
    phase: 'error',
    error,
  });
}

chrome.runtime.onInstalled.addListener(() => void syncSiteAccess().catch(() => {}));
chrome.permissions.onAdded.addListener(() => void syncSiteAccess().catch(() => {}));
chrome.permissions.onRemoved.addListener(() => {
  void syncSiteAccess().catch(() => {});
  void (async () => {
    await hydrateSessionMeta();
    const session = sessionManager.getActiveSession();
    const pattern = session?.target.sitePattern;
    if (pattern && !(await chrome.permissions.contains({ origins: [pattern] }))) {
      await handleCancelSession(session.sessionId);
    }
  })();
});

// タブ遷移・クローズ時の安全なセッション破棄
chrome.tabs.onRemoved.addListener((tabId) => {
  void (async () => {
    await hydrateSessionMeta();
    const affected = sessionManager.handleTabClosedOrNavigated(tabId);
    if (affected) {
      await persistSessionMeta(null);
      if (await hasOffscreenDocument()) {
        await chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_CANCEL_RECORDING',
            sessionId: affected.sessionId,
          } satisfies ExtensionMessage)
          .catch(() => {});
      }
    }
  })();
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status !== 'loading' && !changeInfo.url) return;
  void (async () => {
    await hydrateSessionMeta();
    const affected = sessionManager.handleTabClosedOrNavigated(tabId);
    if (affected) {
      await persistSessionMeta(null);
      if (await hasOffscreenDocument()) {
        await chrome.runtime
          .sendMessage({
            type: 'OFFSCREEN_CANCEL_RECORDING',
            sessionId: affected.sessionId,
          } satisfies ExtensionMessage)
          .catch(() => {});
      }
    }
  })();
});

// ランタイムメッセージルーター（全メッセージで sender & schema を検証）
chrome.runtime.onMessage.addListener(
  (rawMessage: unknown, sender: chrome.runtime.MessageSender, sendResponse) => {
    if (!isTrustedExtensionSender(sender, chrome.runtime.id)) {
      return false;
    }
    if (!isValidExtensionMessage(rawMessage)) {
      return false;
    }

    const fromExtensionPage = isExtensionPageSender(sender, chrome.runtime.id);

    switch (rawMessage.type) {
      case 'BG_TRIGGER_FROM_BUTTON': {
        if (fromExtensionPage && !isOptionsPageSender(sender, chrome.runtime.id)) return false;
        void handleStartDictation(sender, rawMessage.sessionId)
          .then(sendResponse)
          .catch(() => sendResponse({ ok: false, error: createErrorInfo('INTERNAL_ERROR') }));
        return true;
      }

      case 'OPTIONS_ENABLE_SITE': {
        if (!fromExtensionPage) return false;
        void enableInTab(rawMessage.tabId, rawMessage.pattern)
          .then(() => sendResponse({ ok: true }))
          .catch(() => sendResponse({ ok: false }));
        return true;
      }

      case 'BG_START_MANUAL_RECORDING': {
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (
            !fromExtensionPage &&
            active &&
            sender.tab?.id !== active.target.tabId
          ) {
            return;
          }
          await handleStartManualRecording(rawMessage.sessionId);
        })();
        sendResponse({ ok: true });
        return false;
      }

      case 'BG_SET_VAD_MODE': {
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (
            !fromExtensionPage &&
            active &&
            sender.tab?.id !== active.target.tabId
          ) {
            return;
          }
          await handleSetVadMode(rawMessage.sessionId, rawMessage.enabled);
        })();
        sendResponse({ ok: true });
        return false;
      }

      case 'BG_STOP_CAPTURE_ONLY': {
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (
            !fromExtensionPage &&
            active &&
            sender.tab?.id !== active.target.tabId
          ) {
            return;
          }
          await handleStopCaptureOnly(rawMessage.sessionId);
        })();
        sendResponse({ ok: true });
        return false;
      }

      case 'BG_STOP_RECORDING': {
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          // Content Script からの停止要求は対象タブ一致を検証
          if (
            !fromExtensionPage &&
            active &&
            sender.tab?.id !== active.target.tabId
          ) {
            return;
          }
          const settings = await loadSettings();
          if (settings.vad.enabled || (active?.completedSegments ?? 0) > 0) {
            await handleStopCaptureOnly(rawMessage.sessionId);
          } else {
            await handleStopDictation(rawMessage.sessionId, { reason: 'manual' });
          }
        })();
        sendResponse({ ok: true });
        return false;
      }

      case 'BG_CANCEL_SESSION': {
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (sender.tab?.id !== active?.target.tabId) return;
          await handleCancelSession(rawMessage.sessionId);
        })();
        sendResponse({ ok: true });
        return false;
      }

      case 'BG_COMPLETE_INSERTION': {
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (!active || sender.tab?.id !== active.target.tabId) return;
          const ended = sessionManager.completeOrCancel(rawMessage.sessionId);
          if (!ended) return;
          await persistSessionMeta(null);
          // 連続 VAD モードでマイクが稼働中であっても挿入完了時に必ず停止・ゼロクリアする
          if (await hasOffscreenDocument()) {
            await chrome.runtime
              .sendMessage({
                type: 'OFFSCREEN_CANCEL_RECORDING',
                sessionId: rawMessage.sessionId,
              } satisfies ExtensionMessage)
              .catch(() => {});
          }
        })();
        sendResponse({ ok: true });
        return false;
      }

      case 'BG_OPEN_OPTIONS': {
        void chrome.runtime.openOptionsPage();
        sendResponse({ ok: true });
        return false;
      }

      case 'OFFSCREEN_WAITING_SPEECH': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          const session = sessionManager.markWaitingSpeech(rawMessage.sessionId);
          if (!session) return;
          await persistSessionMeta(session);
          const settings = await loadSettings();
          const latest = sessionManager.getActiveSession();
          if (
            !latest ||
            latest.sessionId !== session.sessionId ||
            latest.phase !== 'waiting-speech'
          ) {
            return;
          }
          await sendToTab(session.target.tabId, session.target.frameId, {
            type: 'CONTENT_STATE_UPDATE',
            sessionId: session.sessionId,
            phase: 'waiting-speech',
            elapsedMs: 0,
            audioLevel: 0,
            vadEnabled: true,
            vadThresholdLevel: Math.min(1, settings.vad.rmsThreshold * 3.5),
            statusText: '発話を待機中... 話し始めると自動で録音を開始します',
          });
        })();
        return false;
      }

      case 'OFFSCREEN_RECORDING_STARTED': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          const session = sessionManager.markRecording(rawMessage.sessionId);
          if (!session) return;
          await persistSessionMeta(session);
          const settings = await loadSettings();
          const latest = sessionManager.getActiveSession();
          if (
            !latest ||
            latest.sessionId !== session.sessionId ||
            latest.phase !== 'recording'
          ) {
            return;
          }
          await sendToTab(session.target.tabId, session.target.frameId, {
            type: 'CONTENT_STATE_UPDATE',
            sessionId: session.sessionId,
            phase: 'recording',
            elapsedMs: 0,
            audioLevel: 0,
            silenceProgress: 0,
            vadEnabled: settings.vad.enabled,
            vadThresholdLevel: Math.min(1, settings.vad.rmsThreshold * 3.5),
            statusText: settings.vad.enabled
              ? '録音中（無音を検知すると自動で文字起こしを開始）'
              : '録音中（手動モード — 停止ボタンで終了）',
          });
        })();
        return false;
      }

      case 'OFFSCREEN_AUDIO_LEVEL': {
        if (!fromExtensionPage) return false;
        const active = sessionManager.getActiveSession();
        if (
          active &&
          active.sessionId === rawMessage.sessionId &&
          (active.phase === 'recording' || active.phase === 'waiting-speech')
        ) {
          void sendToTab(active.target.tabId, active.target.frameId, {
            type: 'CONTENT_STATE_UPDATE',
            sessionId: active.sessionId,
            phase: rawMessage.phase,
            elapsedMs: rawMessage.elapsedMs,
            audioLevel: rawMessage.level,
            silenceProgress: rawMessage.silenceProgress,
          });
        }
        return false;
      }

      case 'OFFSCREEN_AUTO_STOP_TRIGGERED': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          await handleStopDictation(rawMessage.sessionId, {
            trimTrailingSilence: rawMessage.reason === 'silence',
            reason: rawMessage.reason,
          });
        })();
        return false;
      }

      case 'OFFSCREEN_WAIT_TIMEOUT': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (!active || active.sessionId !== rawMessage.sessionId) return;

          const completed = active.completedSegments ?? 0;
          const pending = active.pendingTranscriptions ?? 0;
          const settings = await loadSettings();

          // すでに文字起こし結果がある場合はテキストを消さず、マイクのみ自動停止してレビュー画面を維持
          if (completed > 0 || pending > 0) {
            if (pending > 0) {
              const proc = sessionManager.markProcessing(active.sessionId);
              if (proc) {
                await persistSessionMeta(proc);
                await sendToTab(proc.target.tabId, proc.target.frameId, {
                  type: 'CONTENT_STATE_UPDATE',
                  sessionId: proc.sessionId,
                  phase: 'processing',
                  vadEnabled: settings.vad.enabled,
                  pendingTranscriptions: pending,
                  statusText: '無発話タイムアウトのためマイクを停止しました。残りの文字起こしを処理中...',
                });
              }
            } else {
              const rev = sessionManager.markReview(active.sessionId);
              if (rev) {
                await persistSessionMeta(rev);
                await sendToTab(rev.target.tabId, rev.target.frameId, {
                  type: 'CONTENT_SHOW_REVIEW',
                  sessionId: rev.sessionId,
                  vadEnabled: settings.vad.enabled,
                });
              }
            }
            return;
          }

          await failSession(
            rawMessage.sessionId,
            createErrorInfo('VAD_WAIT_TIMEOUT'),
          );
        })();
        return false;
      }

      case 'OFFSCREEN_SEGMENT_QUEUED': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          const updated = sessionManager.updateSegmentCounts(rawMessage.sessionId, {
            pendingTranscriptions: rawMessage.pendingTranscriptions,
          });
          if (!updated) return;
          await persistSessionMeta(updated);
          const settings = await loadSettings();
          await sendToTab(updated.target.tabId, updated.target.frameId, {
            type: 'CONTENT_STATE_UPDATE',
            sessionId: updated.sessionId,
            phase: updated.phase,
            vadEnabled: settings.vad.enabled,
            pendingTranscriptions: rawMessage.pendingTranscriptions,
          });
        })();
        return false;
      }

      case 'OFFSCREEN_SEGMENT_RESULT': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          const active = sessionManager.getActiveSession();
          if (!active || active.sessionId !== rawMessage.sessionId) return;

          if (rawMessage.result.stopCommandTriggered) {
            sessionManager.completeOrCancel(active.sessionId);
            await persistSessionMeta(null);
            await sendToTab(active.target.tabId, active.target.frameId, {
              type: 'CONTENT_APPEND_TRANSCRIPT',
              sessionId: active.sessionId,
              segmentIndex: rawMessage.segmentIndex,
              result: rawMessage.result,
              pendingTranscriptions: 0,
            });
            return;
          }

          const hasText = rawMessage.result.text.trim().length > 0;
          const nextCompleted = hasText
            ? (active.completedSegments ?? 0) + 1
            : (active.completedSegments ?? 0);
          const updated = sessionManager.updateSegmentCounts(active.sessionId, {
            completedSegments: nextCompleted,
            pendingTranscriptions: rawMessage.pendingTranscriptions,
          });
          if (!updated) return;
          await persistSessionMeta(updated);

          const settings = await loadSettings();

          if (hasText) {
            await sendToTab(updated.target.tabId, updated.target.frameId, {
              type: 'CONTENT_APPEND_TRANSCRIPT',
              sessionId: updated.sessionId,
              segmentIndex: rawMessage.segmentIndex,
              result: rawMessage.result,
              pendingTranscriptions: rawMessage.pendingTranscriptions,
              vadEnabled: settings.vad.enabled,
            });
          } else {
            // 非音声イベント・幻覚フィルタで空になったセグメントは流し込まずバッジのみ更新
            await sendToTab(updated.target.tabId, updated.target.frameId, {
              type: 'CONTENT_STATE_UPDATE',
              sessionId: updated.sessionId,
              phase: updated.phase,
              vadEnabled: settings.vad.enabled,
              pendingTranscriptions: rawMessage.pendingTranscriptions,
            });
          }

          // マイク停止済み (processing) で全キューが捌けたらレビュー状態へ確定
          if (
            updated.phase === 'processing' &&
            rawMessage.pendingTranscriptions === 0
          ) {
            const rev = sessionManager.markReview(updated.sessionId);
            if (rev) {
              await persistSessionMeta(rev);
              await sendToTab(rev.target.tabId, rev.target.frameId, {
                type: 'CONTENT_SHOW_REVIEW',
                sessionId: rev.sessionId,
                vadEnabled: settings.vad.enabled,
              });
            }
          }
        })().then(() => sendResponse({ ok: true }), () => sendResponse({ ok: false }));
        return true;
      }

      case 'OFFSCREEN_TRANSCRIPTION_PROGRESS': {
        if (!fromExtensionPage) return false;
        const active = sessionManager.getActiveSession();
        // 連続 VAD の待機/録音中は phase を 'processing' で上書きせず、マイク停止後の処理中のみ進捗表示する
        if (
          active &&
          active.sessionId === rawMessage.sessionId &&
          active.phase === 'processing'
        ) {
          void sendToTab(active.target.tabId, active.target.frameId, {
            type: 'CONTENT_STATE_UPDATE',
            sessionId: active.sessionId,
            phase: 'processing',
            statusText: rawMessage.message,
          });
        }
        return false;
      }

      case 'OFFSCREEN_TRANSCRIPTION_RESULT': {
        if (!fromExtensionPage) return false;
        void (async () => {
          await hydrateSessionMeta();
          const session = sessionManager.markReview(rawMessage.sessionId);
          if (!session) return;
          if (rawMessage.result.stopCommandTriggered) {
            sessionManager.completeOrCancel(session.sessionId);
            await persistSessionMeta(null);
          } else {
            await persistSessionMeta(session);
          }

          const settings = await loadSettings();
          await sendToTab(session.target.tabId, session.target.frameId, {
            type: 'CONTENT_SHOW_REVIEW',
            sessionId: session.sessionId,
            result: rawMessage.result,
            vadEnabled: settings.vad.enabled,
          });
        })();
        return false;
      }

      case 'OFFSCREEN_ERROR': {
        if (!fromExtensionPage || !rawMessage.sessionId) return false;
        const { sessionId, error } = rawMessage;
        void (async () => {
          await hydrateSessionMeta();
          await failSession(sessionId, error);
        })();
        return false;
      }

      case 'OPTIONS_PRELOAD_MODEL': {
        if (!fromExtensionPage) return false;
        void (async () => {
          try {
            await ensureOffscreenDocument();
            const { jobId, profileId } = rawMessage;
            const res = await chrome.runtime.sendMessage({
              type: 'OFFSCREEN_PRELOAD_MODEL',
              jobId,
              profileId,
            } satisfies ExtensionMessage);
            sendResponse(res ?? { ok: false, error: createErrorInfo('MODEL_DOWNLOAD_FAILED') });
          } catch (err) {
            sendResponse({
              ok: false,
              error: createErrorInfo(
                'MODEL_DOWNLOAD_FAILED',
                err instanceof Error ? err.message : String(err),
              ),
            });
          }
        })();
        return true;
      }

      case 'OPTIONS_CLEAR_MODEL_CACHE': {
        if (!fromExtensionPage) return false;
        void (async () => {
          try {
            await ensureOffscreenDocument();
            const res = await chrome.runtime.sendMessage({
              type: 'OFFSCREEN_CLEAR_CACHE',
            } satisfies ExtensionMessage);
            sendResponse(res);
          } catch (err) {
            sendResponse({
              ok: false,
              error: createErrorInfo(
                'INTERNAL_ERROR',
                err instanceof Error ? err.message : String(err),
              ),
            });
          }
        })();
        return true;
      }

      default:
        return false;
    }
  },
);
