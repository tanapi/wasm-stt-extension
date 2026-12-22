import type {
  DictationPhase,
  ExtensionErrorInfo,
} from '../shared/types.js';

export interface OverlayCallbacks {
  readonly onStartManualRecording: (sessionId: string) => void;
  readonly onToggleVadMode: (sessionId: string | undefined, enabled: boolean) => void;
  readonly onStopCaptureOnly: (sessionId: string) => void;
  readonly onStopRecording: (sessionId: string) => void;
  readonly onFinishSession: (sessionId: string) => void;
  readonly onCancelSession: (sessionId: string) => void;
  readonly onOpenOptions: () => void;
}

const OVERLAY_STYLES = `
:host {
  all: initial;
  position: fixed;
  right: 20px;
  bottom: 20px;
  z-index: 2147483647;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "Hiragino Kaku Gothic ProN", "Yu Gothic", sans-serif;
  color: #0f172a;
}

.panel {
  width: 390px;
  max-width: calc(100vw - 32px);
  background: #ffffff;
  border: 1px solid #cbd5e1;
  border-radius: 14px;
  box-shadow: 0 18px 40px rgba(15, 23, 42, 0.22);
  overflow: hidden;
  font-size: 13px;
  line-height: 1.5;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  padding: 10px 14px;
  background: #0f172a;
  color: #f8fafc;
}

.brand {
  display: flex;
  align-items: center;
  gap: 8px;
  font-weight: 600;
  font-size: 13px;
}

.badge-local {
  font-size: 10px;
  padding: 2px 6px;
  border-radius: 999px;
  background: #1e293b;
  color: #38bdf8;
  border: 1px solid #334155;
}

.close-btn {
  background: transparent;
  border: none;
  color: #94a3b8;
  cursor: pointer;
  font-size: 16px;
  padding: 2px 6px;
  border-radius: 6px;
}
.close-btn:hover {
  color: #ffffff;
  background: rgba(255, 255, 255, 0.12);
}

.vad-bar {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 8px 14px;
  background: #f8fafc;
  border-bottom: 1px solid #e2e8f0;
  font-size: 12px;
}

.vad-label-wrap {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #334155;
  font-weight: 600;
}

.vad-pill {
  font-size: 10px;
  padding: 1px 6px;
  border-radius: 999px;
  font-weight: 700;
}

.vad-pill.on {
  background: #dbeafe;
  color: #1d4ed8;
}

.vad-pill.off {
  background: #e2e8f0;
  color: #475569;
}

.switch {
  position: relative;
  display: inline-block;
  width: 38px;
  height: 22px;
  flex-shrink: 0;
  cursor: pointer;
}

.switch input {
  opacity: 0;
  width: 0;
  height: 0;
}

.slider {
  position: absolute;
  inset: 0;
  background: #cbd5e1;
  border-radius: 999px;
  transition: background 150ms ease;
}

.slider::before {
  content: "";
  position: absolute;
  height: 16px;
  width: 16px;
  left: 3px;
  bottom: 3px;
  background: #ffffff;
  border-radius: 50%;
  transition: transform 150ms ease;
  box-shadow: 0 1px 3px rgba(15, 23, 42, 0.25);
}

.switch input:checked + .slider {
  background: #2563eb;
}

.switch input:checked + .slider::before {
  transform: translateX(16px);
}

.switch input:disabled + .slider {
  opacity: 0.5;
  cursor: not-allowed;
}

.body {
  padding: 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
  max-height: 70vh;
  overflow-y: auto;
}

.live-section,
.stream-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.stream-section {
  padding-top: 8px;
  border-top: 1px solid #e2e8f0;
}

.status-row {
  display: flex;
  align-items: center;
  gap: 10px;
}

.rec-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #ef4444;
  flex-shrink: 0;
  animation: pulse 1.2s infinite;
}

.wait-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #2563eb;
  flex-shrink: 0;
  animation: pulse 1.6s infinite;
}

.ok-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #16a34a;
  flex-shrink: 0;
}

.idle-dot {
  width: 11px;
  height: 11px;
  border-radius: 50%;
  background: #64748b;
  flex-shrink: 0;
}

@keyframes pulse {
  0%, 100% { opacity: 1; transform: scale(1); }
  50% { opacity: 0.4; transform: scale(1.25); }
}

.spinner {
  box-sizing: border-box;
  width: 14px;
  height: 14px;
  border: 2px solid #cbd5e1;
  border-top-color: #2563eb;
  border-radius: 50%;
  animation: spin 0.8s linear infinite;
  flex-shrink: 0;
}

@keyframes spin {
  to { transform: rotate(360deg); }
}

.pending-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  font-size: 11px;
  font-weight: 600;
  color: #1d4ed8;
  background: #eff6ff;
  border: 1px solid #bfdbfe;
  border-radius: 999px;
  padding: 2px 8px;
  align-self: flex-start;
}

.pending-pill[hidden] {
  display: none;
}

.timer {
  font-variant-numeric: tabular-nums;
  font-weight: 600;
  color: #dc2626;
  margin-left: auto;
}

.timer.waiting {
  color: #2563eb;
}

.meter-track {
  position: relative;
  width: 100%;
  height: 8px;
  background: #e2e8f0;
  border-radius: 999px;
  overflow: hidden;
}

.meter-fill {
  height: 100%;
  width: 4%;
  background: linear-gradient(90deg, #22c55e, #f59e0b, #ef4444);
  transition: width 80ms linear;
}

.meter-threshold {
  position: absolute;
  top: 0;
  bottom: 0;
  width: 2px;
  background: #0f172a;
  opacity: 0.6;
}

.silence-hint {
  font-size: 11px;
  color: #1d4ed8;
  min-height: 16px;
}

.meta-line {
  font-size: 11px;
  color: #475569;
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.stream-summary {
  background: #f0fdf4;
  border: 1px solid #bbf7d0;
  color: #166534;
  border-radius: 8px;
  padding: 7px 10px;
  font-size: 12px;
  font-weight: 600;
}

.error-box {
  background: #fef2f2;
  border: 1px solid #fecaca;
  color: #991b1b;
  border-radius: 8px;
  padding: 10px;
  font-size: 12px;
}

.fallback-text {
  box-sizing: border-box;
  margin-top: 8px;
  width: 100%;
  min-height: 60px;
  resize: vertical;
  font: inherit;
}

.error-hint {
  margin-top: 4px;
  color: #7f1d1d;
  font-size: 11px;
}

.footer {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  justify-content: flex-end;
  padding-top: 4px;
}

.btn {
  border: 1px solid #cbd5e1;
  background: #ffffff;
  color: #0f172a;
  padding: 6px 12px;
  border-radius: 8px;
  font-size: 12px;
  font-weight: 600;
  cursor: pointer;
}
.btn:hover {
  background: #f1f5f9;
}
.btn:disabled {
  opacity: 0.5;
  cursor: not-allowed;
}

.btn-primary {
  background: #2563eb;
  border-color: #2563eb;
  color: #ffffff;
}
.btn-primary:hover {
  background: #1d4ed8;
}

.btn-danger {
  background: #dc2626;
  border-color: #dc2626;
  color: #ffffff;
}
.btn-danger:hover {
  background: #b91c1c;
}

.btn-sm {
  padding: 3px 8px;
  font-size: 11px;
}
`;

function formatElapsed(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const min = String(Math.floor(totalSec / 60)).padStart(2, '0');
  const sec = String(totalSec % 60).padStart(2, '0');
  return `${min}:${sec}`;
}

/**
 * 流し込み挿入用のテキスト整形（無音抽出セグメントでは textarea の末尾に改行を付与）
 */
export function formatStreamedTextForField(
  rawNormalizedText: string,
  options: {
    tagName: 'TEXTAREA' | 'INPUT';
    appendNewline: boolean;
  },
): string {
  const trimmed = rawNormalizedText.trim();
  if (!trimmed) return '';
  if (options.appendNewline && options.tagName === 'TEXTAREA') {
    return `${trimmed}\n`;
  }
  return trimmed;
}

/**
 * Shadow DOM ベースのスリムなライブ流し込みオーバーレイ UI。
 * - 文字起こし編集エリアを持たず、確定したセグメントを直接元の入力欄へ流し込みます。
 * - すべての動的文字列は textContent で描画し HTML インジェクションを防止。
 */
export class DictationOverlay {
  private host: HTMLDivElement | null = null;
  private liveSectionEl: HTMLDivElement | null = null;
  private streamSectionEl: HTMLDivElement | null = null;
  private vadCheckboxEl: HTMLInputElement | null = null;
  private vadPillEl: HTMLSpanElement | null = null;
  private timerEl: HTMLSpanElement | null = null;
  private meterFillEl: HTMLDivElement | null = null;
  private silenceHintEl: HTMLDivElement | null = null;
  private pendingPillEl: HTMLDivElement | null = null;
  private pendingTextEl: HTMLSpanElement | null = null;
  private statusLabelEl: HTMLSpanElement | null = null;

  private streamSummaryEl: HTMLDivElement | null = null;
  private fallbackAlertEl: HTMLDivElement | null = null;

  private currentSessionId: string | null = null;
  private currentPhase: DictationPhase = 'idle';
  private vadEnabled = true;
  private vadThresholdLevel = 0.0875;
  private pendingTranscriptions = 0;
  private streamedSegments = 0;
  private totalInsertedLength = 0;
  private lastFieldLabel: string | undefined;

  private readonly callbacks: OverlayCallbacks;

  constructor(callbacks: OverlayCallbacks) {
    this.callbacks = callbacks;
  }

  private ensureMounted(): void {
    if (this.host && this.host.isConnected && this.liveSectionEl && this.streamSectionEl) {
      return;
    }

    const host = document.createElement('div');
    host.setAttribute('data-wasm-stt-overlay', 'true');
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = OVERLAY_STYLES;
    shadow.appendChild(style);

    const panel = document.createElement('div');
    panel.className = 'panel';
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-label', 'wasm-stt-extension ローカル音声入力');

    const header = document.createElement('div');
    header.className = 'header';

    const brand = document.createElement('div');
    brand.className = 'brand';
    const titleSpan = document.createElement('span');
    titleSpan.textContent = 'wasm-stt-extension 音声入力';
    const localBadge = document.createElement('span');
    localBadge.className = 'badge-local';
    localBadge.textContent = '完全ローカル';
    brand.append(titleSpan, localBadge);

    const closeBtn = document.createElement('button');
    closeBtn.type = 'button';
    closeBtn.className = 'close-btn';
    closeBtn.setAttribute('aria-label', '閉じる');
    closeBtn.textContent = '×';
    closeBtn.addEventListener('click', () => {
      if (!this.currentSessionId || this.currentPhase === 'idle' || this.currentPhase === 'error') {
        this.hide();
        return;
      }
      if (this.streamedSegments > 0) {
        this.callbacks.onFinishSession(
          this.currentSessionId,
        );
      } else {
        this.callbacks.onCancelSession(this.currentSessionId);
      }
    });

    header.append(brand, closeBtn);

    // VAD 連続自動流し込みトグルバー
    const vadBar = document.createElement('div');
    vadBar.className = 'vad-bar';

    const vadLabelWrap = document.createElement('div');
    vadLabelWrap.className = 'vad-label-wrap';
    const vadTitle = document.createElement('span');
    vadTitle.textContent = 'VAD 連続流し込み';
    const vadPill = document.createElement('span');
    vadPill.className = 'vad-pill on';
    vadPill.textContent = 'ON (連続)';
    vadLabelWrap.append(vadTitle, vadPill);

    const switchLabel = document.createElement('label');
    switchLabel.className = 'switch';
    switchLabel.setAttribute('aria-label', 'VAD 自動制御を切り替え');
    const vadCheckbox = document.createElement('input');
    vadCheckbox.type = 'checkbox';
    vadCheckbox.checked = this.vadEnabled;
    const slider = document.createElement('span');
    slider.className = 'slider';
    switchLabel.append(vadCheckbox, slider);

    vadCheckbox.addEventListener('change', () => {
      this.setVadUiState(vadCheckbox.checked);
      this.callbacks.onToggleVadMode(
        this.currentSessionId ?? undefined,
        vadCheckbox.checked,
      );
    });

    vadBar.append(vadLabelWrap, switchLabel);

    const body = document.createElement('div');
    body.className = 'body';

    const liveSection = document.createElement('div');
    liveSection.className = 'live-section';

    const streamSection = document.createElement('div');
    streamSection.className = 'stream-section';
    streamSection.hidden = true;

    body.append(liveSection, streamSection);
    panel.append(header, vadBar, body);
    shadow.appendChild(panel);
    document.documentElement.appendChild(host);

    this.host = host;
    this.liveSectionEl = liveSection;
    this.streamSectionEl = streamSection;
    this.vadCheckboxEl = vadCheckbox;
    this.vadPillEl = vadPill;
    this.setVadUiState(this.vadEnabled);
  }

  private setVadUiState(enabled: boolean): void {
    this.vadEnabled = enabled;
    if (this.vadCheckboxEl) {
      this.vadCheckboxEl.checked = enabled;
    }
    if (this.vadPillEl) {
      this.vadPillEl.textContent = enabled ? 'ON (連続)' : 'OFF (手動)';
      this.vadPillEl.className = enabled ? 'vad-pill on' : 'vad-pill off';
    }
  }

  private resetStreamState(): void {
    this.streamedSegments = 0;
    this.totalInsertedLength = 0;
    this.streamSummaryEl = null;
    this.fallbackAlertEl = null;
    if (this.streamSectionEl) {
      this.streamSectionEl.replaceChildren();
      this.streamSectionEl.hidden = true;
    }
  }

  hide(): void {
    if (this.host && this.host.isConnected) {
      this.host.remove();
    }
    this.host = null;
    this.liveSectionEl = null;
    this.streamSectionEl = null;
    this.vadCheckboxEl = null;
    this.vadPillEl = null;
    this.timerEl = null;
    this.meterFillEl = null;
    this.silenceHintEl = null;
    this.pendingPillEl = null;
    this.pendingTextEl = null;
    this.statusLabelEl = null;
    this.currentSessionId = null;
    this.currentPhase = 'idle';
    this.pendingTranscriptions = 0;
    this.resetStreamState();
  }

  private buildPendingPill(): HTMLDivElement {
    const pill = document.createElement('div');
    pill.className = 'pending-pill';
    pill.hidden = true;
    const sp = document.createElement('div');
    sp.className = 'spinner';
    const txt = document.createElement('span');
    pill.append(sp, txt);
    this.pendingPillEl = pill;
    this.pendingTextEl = txt;
    this.updatePendingBadge();
    return pill;
  }

  private updatePendingBadge(): void {
    if (!this.pendingPillEl || !this.pendingTextEl) return;
    if (this.pendingTranscriptions > 0) {
      const nextText = `Worker で文字起こし中 (残り ${this.pendingTranscriptions}件) — 続けて話せます`;
      if (this.pendingTextEl.textContent !== nextText) {
        this.pendingTextEl.textContent = nextText;
      }
      this.pendingPillEl.hidden = false;
    } else {
      this.pendingPillEl.hidden = true;
      if (this.pendingTextEl.textContent !== '') {
        this.pendingTextEl.textContent = '';
      }
    }
  }

  updateState(
    sessionId: string,
    phase: DictationPhase,
    options: {
      elapsedMs?: number;
      audioLevel?: number;
      silenceProgress?: number;
      vadEnabled?: boolean;
      vadThresholdLevel?: number;
      pendingTranscriptions?: number;
      statusText?: string;
      error?: ExtensionErrorInfo;
      fieldLabel?: string;
    } = {},
  ): void {
    this.ensureMounted();

    if (this.currentSessionId && this.currentSessionId !== sessionId) {
      this.resetStreamState();
      this.pendingTranscriptions = 0;
    }

    if (options.fieldLabel) {
      this.lastFieldLabel = options.fieldLabel;
    }
    if (typeof options.vadEnabled === 'boolean') {
      this.setVadUiState(options.vadEnabled);
    }
    if (typeof options.vadThresholdLevel === 'number') {
      this.vadThresholdLevel = Math.max(0.02, Math.min(0.95, options.vadThresholdLevel));
    }
    if (typeof options.pendingTranscriptions === 'number') {
      this.pendingTranscriptions = Math.max(0, options.pendingTranscriptions);
    }

    if (this.vadCheckboxEl) {
      this.vadCheckboxEl.disabled = phase === 'preparing' || phase === 'processing';
    }

    const isSameLiveMeter =
      this.currentSessionId === sessionId &&
      this.currentPhase === phase &&
      (phase === 'recording' || phase === 'waiting-speech') &&
      this.timerEl &&
      this.meterFillEl &&
      !options.statusText;

    if (isSameLiveMeter) {
      if (typeof options.elapsedMs === 'number') {
        this.timerEl!.textContent = formatElapsed(options.elapsedMs);
      }
      if (typeof options.audioLevel === 'number') {
        const pct = Math.max(4, Math.min(100, Math.round(options.audioLevel * 100)));
        this.meterFillEl!.style.width = `${pct}%`;
      }
      if (phase === 'recording' && this.silenceHintEl) {
        if (
          this.vadEnabled &&
          typeof options.silenceProgress === 'number' &&
          options.silenceProgress > 0.15
        ) {
          const pct = Math.min(100, Math.round(options.silenceProgress * 100));
          this.silenceHintEl.textContent = `無音を検知中 (${pct}%) — 自動で文字起こしして入力欄へ改行付きで流し込みます`;
        } else {
          this.silenceHintEl.textContent = '';
        }
      }
      this.updatePendingBadge();
      return;
    }

    const isSameProcessing =
      this.currentSessionId === sessionId &&
      this.currentPhase === 'processing' &&
      phase === 'processing' &&
      this.statusLabelEl;

    if (isSameProcessing) {
      if (options.statusText) {
        this.statusLabelEl!.textContent = options.statusText;
      }
      return;
    }

    this.currentSessionId = sessionId;
    this.currentPhase = phase;
    this.timerEl = null;
    this.meterFillEl = null;
    this.silenceHintEl = null;
    this.pendingPillEl = null;
    this.pendingTextEl = null;
    this.statusLabelEl = null;

    const live = this.liveSectionEl!;
    live.replaceChildren();
    live.hidden = false;

    if (phase === 'preparing') {
      const row = document.createElement('div');
      row.className = 'status-row';
      const spinner = document.createElement('div');
      spinner.className = 'spinner';
      const label = document.createElement('span');
      label.textContent = options.statusText ?? 'マイクを準備中...';
      row.append(spinner, label);

      const footer = document.createElement('div');
      footer.className = 'footer';
      footer.append(
        this.makeButton('キャンセル', 'btn', () =>
          this.callbacks.onCancelSession(sessionId),
        ),
      );
      live.append(row, footer);
      return;
    }

    if (phase === 'waiting-speech') {
      const row = document.createElement('div');
      row.className = 'status-row';
      const dot = document.createElement('div');
      dot.className = 'wait-dot';
      const label = document.createElement('span');
      label.textContent =
        options.statusText ??
        (this.streamedSegments > 0
          ? '次の発話を待機中... 話し始めると続けて流し込みます'
          : '発話を待機中... 話すと自動で文字起こしして入力欄へ流し込みます');
      const timer = document.createElement('span');
      timer.className = 'timer waiting';
      timer.textContent = formatElapsed(options.elapsedMs ?? 0);
      row.append(dot, label, timer);
      this.timerEl = timer;

      const track = this.buildMeterTrack();

      const pendingPill = this.buildPendingPill();

      const meta = document.createElement('div');
      meta.className = 'meta-line';
      meta.textContent = this.lastFieldLabel
        ? `流し込み先: ${this.lastFieldLabel}（無音ごとに改行挿入／「録音停止」で自動終了）`
        : '無音検知ごとに改行付きで自動流し込み／「録音停止」と言うと自動で閉じます';

      const footer = document.createElement('div');
      footer.className = 'footer';
      if (this.streamedSegments > 0 || this.pendingTranscriptions > 0) {
        footer.append(
          this.makeButton('終了（マイク停止）', 'btn btn-primary', () =>
            this.callbacks.onStopCaptureOnly(sessionId),
          ),
        );
      } else {
        footer.append(
          this.makeButton('キャンセル', 'btn', () =>
            this.callbacks.onCancelSession(sessionId),
          ),
        );
      }

      live.append(row, track, pendingPill, meta, footer);
      return;
    }

    if (phase === 'ready-manual') {
      const row = document.createElement('div');
      row.className = 'status-row';
      const dot = document.createElement('div');
      dot.className = 'idle-dot';
      const label = document.createElement('span');
      label.textContent =
        options.statusText ?? '手動録音モード — 「録音開始」を押して話してください';
      row.append(dot, label);

      const meta = document.createElement('div');
      meta.className = 'meta-line';
      meta.textContent = this.lastFieldLabel
        ? `流し込み先: ${this.lastFieldLabel}（停止すると自動で入力欄へ挿入）`
        : '停止すると文字起こし結果を自動で元の入力欄へ挿入します';

      const footer = document.createElement('div');
      footer.className = 'footer';
      footer.append(
        this.makeButton(
          this.streamedSegments > 0 ? '終了して閉じる' : 'キャンセル',
          'btn',
          () => {
            if (this.streamedSegments > 0) {
              this.callbacks.onFinishSession(sessionId);
            } else {
              this.callbacks.onCancelSession(sessionId);
            }
          },
        ),
        this.makeButton('録音開始', 'btn btn-danger', () =>
          this.callbacks.onStartManualRecording(sessionId),
        ),
      );

      live.append(row, meta, footer);
      return;
    }

    if (phase === 'recording') {
      const row = document.createElement('div');
      row.className = 'status-row';
      const dot = document.createElement('div');
      dot.className = 'rec-dot';
      const label = document.createElement('span');
      label.textContent =
        options.statusText ??
        (this.vadEnabled
          ? '録音中（無音検知で改行付き流し込み → 次発話待機へ継続）'
          : '録音中（停止すると文字起こしして入力欄へ流し込み）');
      this.statusLabelEl = label;
      const timer = document.createElement('span');
      timer.className = 'timer';
      timer.textContent = formatElapsed(options.elapsedMs ?? 0);
      row.append(dot, label, timer);
      this.timerEl = timer;

      const track = this.buildMeterTrack();

      const silenceHint = document.createElement('div');
      silenceHint.className = 'silence-hint';
      this.silenceHintEl = silenceHint;

      const pendingPill = this.buildPendingPill();

      const meta = document.createElement('div');
      meta.className = 'meta-line';
      meta.textContent = this.lastFieldLabel
        ? `流し込み先: ${this.lastFieldLabel}（音声は外部送信されません）`
        : '音声は端末内メモリのみで処理されます';

      const footer = document.createElement('div');
      footer.className = 'footer';
      footer.append(
        this.makeButton('キャンセル', 'btn', () =>
          this.callbacks.onCancelSession(sessionId),
        ),
        this.makeButton(
          this.vadEnabled ? '録音終了して流し込み' : '停止して流し込み',
          'btn btn-danger',
          () => this.callbacks.onStopRecording(sessionId),
        ),
      );

      live.append(row, track, silenceHint, pendingPill, meta, footer);
      return;
    }

    if (phase === 'processing') {
      const row = document.createElement('div');
      row.className = 'status-row';
      const spinner = document.createElement('div');
      spinner.className = 'spinner';
      const label = document.createElement('span');
      label.textContent =
        options.statusText ?? 'ローカルで文字起こしして入力欄へ流し込み中...';
      this.statusLabelEl = label;
      row.append(spinner, label);

      const footer = document.createElement('div');
      footer.className = 'footer';
      footer.append(
        this.makeButton('キャンセル', 'btn', () =>
          this.callbacks.onCancelSession(sessionId),
        ),
      );
      live.append(row, footer);
      return;
    }

    if (phase === 'error' && options.error) {
      this.renderErrorBox(live, options.error);
    }
  }

  /**
   * 元の入力欄へ流し込み完了したセグメントの状態を表示する
   */
  recordStreamedSegment(
    sessionId: string,
    options: {
      insertedLength: number;
      pendingTranscriptions: number;
      fieldLabel?: string;
      vadEnabled?: boolean;
    },
  ): void {
    this.ensureMounted();
    if (this.currentSessionId && this.currentSessionId !== sessionId) {
      this.resetStreamState();
    }
    this.currentSessionId = sessionId;
    if (options.fieldLabel) {
      this.lastFieldLabel = options.fieldLabel;
    }
    if (typeof options.vadEnabled === 'boolean') {
      this.setVadUiState(options.vadEnabled);
    }
    this.pendingTranscriptions = Math.max(0, options.pendingTranscriptions);
    this.updatePendingBadge();

    this.ensureStreamScaffold();

    this.streamedSegments += 1;
    this.totalInsertedLength += options.insertedLength;
    if (this.streamSummaryEl) {
      this.streamSummaryEl.textContent =
        `入力欄に挿入済み (${this.totalInsertedLength}文字)`;
    }

    if (this.currentPhase === 'waiting-speech' && this.streamedSegments === 1) {
      this.updateState(sessionId, 'waiting-speech', {
        vadEnabled: this.vadEnabled,
        pendingTranscriptions: this.pendingTranscriptions,
        fieldLabel: this.lastFieldLabel,
        statusText: '次の発話を待機中... 話し始めると続けて流し込みます',
      });
    }
  }

  /**
   * 元の入力欄が消えていた等により自動流し込みできなかった場合の安全フォールバック表示
   */
  showStreamInsertFallback(
    failedText: string,
    error: ExtensionErrorInfo,
  ): void {
    this.ensureMounted();
    this.ensureStreamScaffold();
    if (!this.fallbackAlertEl) return;

    const box = document.createElement('div');
    box.className = 'error-box';

    const msg = document.createElement('div');
    msg.textContent = error.message;

    const hint = document.createElement('div');
    hint.className = 'error-hint';
    hint.textContent = error.actionableHint;

    const actions = document.createElement('div');
    actions.className = 'footer';
    actions.style.marginTop = '8px';

    const transcript = document.createElement('textarea');
    transcript.className = 'fallback-text';
    transcript.setAttribute('aria-label', '文字起こし結果');
    transcript.readOnly = true;
    transcript.value = failedText;

    if (navigator.clipboard) {
      const copy = this.makeButton('テキストをコピー', 'btn btn-sm', () => {
        void navigator.clipboard.writeText(failedText).then(() => {
          copy.textContent = 'コピーしました';
        }).catch(() => transcript.select());
      });
      actions.append(copy);
    }

    box.append(msg, hint, transcript, actions);
    this.fallbackAlertEl.append(box);
  }

  /**
   * マイク停止完了後の状態を表示する
   */
  showCompletedState(
    sessionId: string,
    vadEnabled?: boolean,
    status = 'マイクを停止しました。',
  ): void {
    this.ensureMounted();
    this.currentSessionId = sessionId;
    this.currentPhase = 'review';
    if (typeof vadEnabled === 'boolean') {
      this.setVadUiState(vadEnabled);
    }
    if (this.vadCheckboxEl) {
      this.vadCheckboxEl.disabled = false;
    }

    const live = this.liveSectionEl!;
    live.replaceChildren();
    live.hidden = false;

    const row = document.createElement('div');
    row.className = 'status-row';
    const dot = document.createElement('div');
    dot.className = 'ok-dot';
    const label = document.createElement('span');
    label.textContent = status;
    row.append(dot, label);

    const footer = document.createElement('div');
    footer.className = 'footer';
    footer.append(
      this.makeButton('完了して閉じる', 'btn btn-primary', () => {
        this.callbacks.onFinishSession(sessionId);
      }),
    );

    live.append(row, footer);
  }

  private ensureStreamScaffold(): void {
    const section = this.streamSectionEl!;
    if (this.streamSummaryEl) {
      section.hidden = false;
      return;
    }

    section.replaceChildren();
    section.hidden = false;

    const summary = document.createElement('div');
    summary.className = 'stream-summary';
    this.streamSummaryEl = summary;

    const fallbackAlert = document.createElement('div');
    this.fallbackAlertEl = fallbackAlert;

    section.append(summary, fallbackAlert);
  }

  private buildMeterTrack(): HTMLDivElement {
    const track = document.createElement('div');
    track.className = 'meter-track';
    const fill = document.createElement('div');
    fill.className = 'meter-fill';
    track.append(fill);
    if (this.vadEnabled) {
      const marker = document.createElement('div');
      marker.className = 'meter-threshold';
      marker.style.left = `${Math.round(this.vadThresholdLevel * 100)}%`;
      track.append(marker);
    }
    this.meterFillEl = fill;
    return track;
  }

  private renderErrorBox(container: HTMLElement, error: ExtensionErrorInfo): void {
    const box = document.createElement('div');
    box.className = 'error-box';

    const title = document.createElement('div');
    title.style.fontWeight = '700';
    title.textContent = error.message;

    const hint = document.createElement('div');
    hint.className = 'error-hint';
    hint.textContent = error.actionableHint;

    box.append(title, hint);

    const footer = document.createElement('div');
    footer.className = 'footer';

    if (error.openOptions) {
      const optBtn = this.makeButton('設定・権限画面を開く', 'btn btn-primary', () => {
        this.callbacks.onOpenOptions();
        this.hide();
      });
      footer.append(optBtn);
    }

    const closeBtn = this.makeButton('閉じる', 'btn', () => this.hide());
    footer.append(closeBtn);

    container.append(box, footer);
  }

  private makeButton(
    label: string,
    className: string,
    onClick: () => void,
  ): HTMLButtonElement {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = className;
    btn.textContent = label;
    btn.addEventListener('click', onClick);
    return btn;
  }
}
