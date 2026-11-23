import { createErrorInfo } from '../shared/constants.js';
import type {
  DictationPhase,
  DictationSession,
  ErrorCode,
  ExtensionErrorInfo,
  SessionTarget,
} from '../shared/types.js';

/**
 * テスト可能な純粋セッションステートマシン。
 * - 常にアクティブな録音/認識セッションは最大1つ（One active recording session at a time）
 * - 状態遷移: idle -> preparing -> recording -> processing -> review -> idle
 * - 任意のアクティブ状態から cancel / error / navigation で安全にクリーンアップ可能
 */
export class SessionManager {
  private current: DictationSession | null = null;
  private readonly now: () => number;
  private readonly idGenerator: () => string;

  constructor(
    now: () => number = () => Date.now(),
    idGenerator: () => string = () =>
      `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`,
  ) {
    this.now = now;
    this.idGenerator = idGenerator;
  }

  getActiveSession(): DictationSession | null {
    return this.current;
  }

  beginPreparing(target: SessionTarget, sessionId = this.idGenerator()): DictationSession {
    if (this.current) {
      throw new Error('Cannot start a new session while another session is active');
    }

    const session: DictationSession = {
      sessionId,
      phase: 'preparing',
      target,
      startedAt: this.now(),
      completedSegments: 0,
      pendingTranscriptions: 0,
    };
    this.current = session;
    return session;
  }

  markWaitingSpeech(sessionId: string): DictationSession | null {
    if (
      !this.matchesSession(sessionId, [
        'preparing',
        'ready-manual',
        'recording',
        'review',
      ])
    ) {
      return null;
    }
    this.current = {
      ...this.current!,
      phase: 'waiting-speech',
    };
    return this.current;
  }

  markReadyManual(sessionId: string): DictationSession | null {
    if (!this.matchesSession(sessionId, ['preparing', 'waiting-speech', 'review'])) {
      return null;
    }
    this.current = {
      ...this.current!,
      phase: 'ready-manual',
    };
    return this.current;
  }

  markRecording(sessionId: string): DictationSession | null {
    if (
      !this.matchesSession(sessionId, [
        'preparing',
        'waiting-speech',
        'ready-manual',
      ])
    ) {
      return null;
    }
    this.current = {
      ...this.current!,
      phase: 'recording',
      recordingStartedAt: this.now(),
    };
    return this.current;
  }

  updateSegmentCounts(
    sessionId: string,
    counts: { completedSegments?: number; pendingTranscriptions?: number },
  ): DictationSession | null {
    if (!this.current || this.current.sessionId !== sessionId) {
      return null;
    }
    this.current = {
      ...this.current,
      ...(counts.completedSegments !== undefined
        ? { completedSegments: counts.completedSegments }
        : {}),
      ...(counts.pendingTranscriptions !== undefined
        ? { pendingTranscriptions: counts.pendingTranscriptions }
        : {}),
    };
    return this.current;
  }

  markProcessing(sessionId: string): DictationSession | null {
    if (!this.matchesSession(sessionId, ['recording', 'waiting-speech'])) {
      return null;
    }
    const nowTs = this.now();
    const recStart = this.current!.recordingStartedAt ?? this.current!.startedAt;
    this.current = {
      ...this.current!,
      phase: 'processing',
      processingStartedAt: nowTs,
      durationMs: Math.max(0, nowTs - recStart),
    };
    return this.current;
  }

  markReview(sessionId: string): DictationSession | null {
    if (
      !this.matchesSession(sessionId, [
        'processing',
        'waiting-speech',
        'recording',
        'ready-manual',
      ])
    ) {
      return null;
    }
    this.current = {
      ...this.current!,
      phase: 'review',
    };
    return this.current;
  }

  markError(
    sessionId: string | undefined,
    errorOrCode: ExtensionErrorInfo | ErrorCode,
  ): DictationSession | null {
    if (sessionId && this.current && this.current.sessionId !== sessionId) {
      return null;
    }
    if (!this.current) {
      return null;
    }
    const error =
      typeof errorOrCode === 'string' ? createErrorInfo(errorOrCode) : errorOrCode;
    const failed: DictationSession = {
      ...this.current,
      phase: 'error',
      error,
    };
    // エラー状態のセッション参照を保持しつつ、次の操作で再開始できるようにする
    this.current = failed;
    return failed;
  }

  completeOrCancel(sessionId: string): DictationSession | null {
    if (!this.current || this.current.sessionId !== sessionId) {
      return null;
    }
    const ended = this.current;
    this.current = null;
    return ended;
  }

  handleTabClosedOrNavigated(tabId: number): DictationSession | null {
    if (!this.current || this.current.target.tabId !== tabId) {
      return null;
    }
    const affected = this.current;
    this.current = null;
    return affected;
  }

  restoreSession(session: DictationSession | null): void {
    this.current = session;
  }

  private matchesSession(
    sessionId: string,
    allowedPhases: readonly DictationPhase[],
  ): boolean {
    return Boolean(
      this.current &&
        this.current.sessionId === sessionId &&
        allowedPhases.includes(this.current.phase),
    );
  }
}
