import {
  type EditableElement,
  isSupportedEditableElement,
} from './field-adapter.js';

export interface MicButtonRect {
  readonly top: number;
  readonly left: number;
  readonly width: number;
  readonly height: number;
  readonly right: number;
  readonly bottom: number;
}

export interface MicButtonPlacement {
  readonly visible: boolean;
  readonly top: number;
  readonly left: number;
}

const BUTTON_SIZE = 30;

/**
 * フォーカス中の入力欄の右下にマイクボタンを配置する座標を計算する（純粋関数）。
 * - 入力欄が画面外・非表示 (width/height === 0) の場合は非表示にする
 * - textarea の右下リサイズハンドルと重なりにくいよう少し左寄りに配置
 */
export function computeMicButtonPosition(
  rect: MicButtonRect,
  viewport: { width: number; height: number },
  tagName: 'TEXTAREA' | 'INPUT',
): MicButtonPlacement {
  if (rect.width <= 0 || rect.height <= 0) {
    return { visible: false, top: 0, left: 0 };
  }
  if (
    rect.bottom <= 0 ||
    rect.right <= 0 ||
    rect.top >= viewport.height ||
    rect.left >= viewport.width
  ) {
    return { visible: false, top: 0, left: 0 };
  }

  const rightMargin = tagName === 'TEXTAREA' ? 18 : 6;
  const bottomMargin = tagName === 'TEXTAREA' ? 8 : Math.max(2, Math.round((rect.height - BUTTON_SIZE) / 2));

  const rawLeft = rect.right - BUTTON_SIZE - rightMargin;
  const rawTop =
    tagName === 'TEXTAREA'
      ? rect.bottom - BUTTON_SIZE - bottomMargin
      : rect.top + Math.round((rect.height - BUTTON_SIZE) / 2);

  const left = Math.max(6, Math.min(viewport.width - BUTTON_SIZE - 6, rawLeft));
  const top = Math.max(6, Math.min(viewport.height - BUTTON_SIZE - 6, rawTop));

  return { visible: true, top, left };
}

const TRIGGER_STYLES = `
:host {
  all: initial;
  position: fixed;
  z-index: 2147483646;
  pointer-events: auto;
}

.mic-btn {
  width: 30px;
  height: 30px;
  border-radius: 999px;
  border: 1px solid #cbd5e1;
  background: #0f172a;
  color: #f8fafc;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  cursor: pointer;
  box-shadow: 0 4px 12px rgba(15, 23, 42, 0.24);
  transition: transform 120ms ease, background 120ms ease;
  padding: 0;
}

.mic-btn:hover {
  background: #2563eb;
  border-color: #2563eb;
  transform: scale(1.06);
}

.mic-btn:active {
  transform: scale(0.96);
}

svg {
  width: 15px;
  height: 15px;
  display: block;
}
`;

function createMicIconSvg(): SVGSVGElement {
  const ns = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(ns, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('fill', 'none');
  svg.setAttribute('stroke', 'currentColor');
  svg.setAttribute('stroke-width', '2');
  svg.setAttribute('stroke-linecap', 'round');
  svg.setAttribute('stroke-linejoin', 'round');
  svg.setAttribute('aria-hidden', 'true');

  const rect = document.createElementNS(ns, 'rect');
  rect.setAttribute('x', '9');
  rect.setAttribute('y', '2');
  rect.setAttribute('width', '6');
  rect.setAttribute('height', '11');
  rect.setAttribute('rx', '3');

  const path = document.createElementNS(ns, 'path');
  path.setAttribute('d', 'M5 10v2a7 7 0 0 0 14 0v-2');

  const line1 = document.createElementNS(ns, 'line');
  line1.setAttribute('x1', '12');
  line1.setAttribute('y1', '19');
  line1.setAttribute('x2', '12');
  line1.setAttribute('y2', '22');

  const line2 = document.createElementNS(ns, 'line');
  line2.setAttribute('x1', '8');
  line2.setAttribute('y1', '22');
  line2.setAttribute('x2', '16');
  line2.setAttribute('y2', '22');

  svg.append(rect, path, line1, line2);
  return svg;
}

/**
 * 対応するテキスト入力欄にキャレット（フォーカス）が入ったとき、
 * 右下にフローティング・マイクボタンを表示するコントローラ。
 * - mousedown でフォーカス移動を抑止し、キャレット・選択範囲を保ったまま起動する。
 * - Closed Shadow DOM で描画しホストページの CSS と干渉しない。
 */
export class FloatingMicTrigger {
  private enabled = true;
  private sessionActive = false;
  private focusedEl: EditableElement | null = null;
  private host: HTMLDivElement | null = null;
  private readonly onTrigger: () => void;
  private readonly onFocusInBound: (e: FocusEvent) => void;
  private readonly onFocusOutBound: () => void;
  private readonly onRepositionBound: () => void;

  constructor(onTrigger: () => void) {
    this.onTrigger = onTrigger;
    this.onFocusInBound = (e) => this.handleFocusIn(e);
    this.onFocusOutBound = () => this.handleFocusOut();
    this.onRepositionBound = () => this.reposition();

    document.addEventListener('focusin', this.onFocusInBound, true);
    document.addEventListener('focusout', this.onFocusOutBound, true);
    window.addEventListener('scroll', this.onRepositionBound, true);
    window.addEventListener('resize', this.onRepositionBound);
  }

  setEnabled(enabled: boolean): void {
    this.enabled = enabled;
    if (!enabled) {
      this.hideButton();
      return;
    }
    this.syncFromActiveElement();
  }

  setSessionActive(active: boolean): void {
    this.sessionActive = active;
    if (active) {
      this.hideButton();
    } else if (this.enabled) {
      this.syncFromActiveElement();
    }
  }

  dispose(): void {
    document.removeEventListener('focusin', this.onFocusInBound, true);
    document.removeEventListener('focusout', this.onFocusOutBound, true);
    window.removeEventListener('scroll', this.onRepositionBound, true);
    window.removeEventListener('resize', this.onRepositionBound);
    this.hideButton();
  }

  private syncFromActiveElement(): void {
    const active = document.activeElement;
    if (isSupportedEditableElement(active)) {
      this.focusedEl = active;
      this.showOrReposition();
    } else {
      this.focusedEl = null;
      this.hideButton();
    }
  }

  private handleFocusIn(event: FocusEvent): void {
    const target = event.target as Element | null;
    if (target === this.host) return;
    if (isSupportedEditableElement(target)) {
      this.focusedEl = target;
      this.showOrReposition();
    } else {
      this.focusedEl = null;
      this.hideButton();
    }
  }

  private handleFocusOut(): void {
    // 次のフォーカス先が確定した直後に再判定する
    setTimeout(() => {
      const active = document.activeElement;
      if (active !== this.host && !isSupportedEditableElement(active)) {
        this.focusedEl = null;
        this.hideButton();
      }
    }, 0);
  }

  private showOrReposition(): void {
    if (!this.enabled || this.sessionActive || !this.focusedEl || !this.focusedEl.isConnected) {
      this.hideButton();
      return;
    }
    this.ensureMounted();
    this.reposition();
  }

  private reposition(): void {
    if (!this.host || !this.focusedEl || !this.enabled || this.sessionActive) {
      return;
    }
    if (!this.focusedEl.isConnected) {
      this.hideButton();
      return;
    }
    const rect = this.focusedEl.getBoundingClientRect();
    const tagName = this.focusedEl.tagName === 'TEXTAREA' ? 'TEXTAREA' : 'INPUT';
    const pos = computeMicButtonPosition(
      rect,
      { width: window.innerWidth, height: window.innerHeight },
      tagName,
    );
    if (!pos.visible) {
      this.host.style.display = 'none';
      return;
    }
    this.host.style.display = 'block';
    this.host.style.top = `${pos.top}px`;
    this.host.style.left = `${pos.left}px`;
  }

  private ensureMounted(): void {
    if (this.host && this.host.isConnected) {
      return;
    }
    const host = document.createElement('div');
    host.setAttribute('data-wasm-stt-mic-trigger', 'true');
    const shadow = host.attachShadow({ mode: 'closed' });

    const style = document.createElement('style');
    style.textContent = TRIGGER_STYLES;

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'mic-btn';
    btn.title = 'wasm-stt-extension ローカル音声入力を開始';
    btn.setAttribute('aria-label', 'wasm-stt-extension ローカル音声入力を開始');
    btn.append(createMicIconSvg());

    // クリック時に入力欄のフォーカスとキャレット位置を失わないよう mousedown の既定動作を抑止
    btn.addEventListener('mousedown', (e) => {
      e.preventDefault();
    });
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (!e.isTrusted || !this.focusedEl?.isConnected) return;
      this.focusedEl.focus({ preventScroll: true });
      this.onTrigger();
    });

    shadow.append(style, btn);
    document.documentElement.appendChild(host);
    this.host = host;
  }

  private hideButton(): void {
    if (this.host && this.host.isConnected) {
      this.host.remove();
    }
    this.host = null;
  }
}
