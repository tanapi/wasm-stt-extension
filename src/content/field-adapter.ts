import { createErrorInfo } from '../shared/constants.js';
import type { ExtensionErrorInfo, TargetFieldDescriptor } from '../shared/types.js';

/**
 * 対応するテキスト系 input タイプ。
 * password / hidden / file / checkbox / radio 等はセキュリティ・仕様上明示的に拒否する。
 */
const SUPPORTED_INPUT_TYPES = new Set([
  'text',
  'search',
  'email',
  'url',
  'tel',
]);

export type EditableElement = HTMLTextAreaElement | HTMLInputElement;

export interface CapturedFieldRef {
  readonly descriptor: TargetFieldDescriptor;
  readonly element: EditableElement;
}

export interface InsertionResult {
  readonly ok: boolean;
  readonly insertedLength: number;
  readonly insertedStart?: number;
  readonly newSelectionStart?: number;
  readonly newSelectionEnd?: number;
  readonly usedExecCommand?: boolean;
  readonly error?: ExtensionErrorInfo;
}

export function isSupportedEditableElement(
  el: Element | null | undefined,
): el is EditableElement {
  if (!el) return false;
  if (el.tagName === 'TEXTAREA') {
    const ta = el as HTMLTextAreaElement;
    return !ta.disabled && !ta.readOnly;
  }
  if (el.tagName === 'INPUT') {
    const input = el as HTMLInputElement;
    if (input.disabled || input.readOnly) {
      return false;
    }
    const type = (input.type || 'text').toLowerCase();
    return SUPPORTED_INPUT_TYPES.has(type);
  }
  return false;
}

function resolveFieldLabel(el: EditableElement): string {
  const ariaLabel = el.getAttribute('aria-label')?.trim();
  if (ariaLabel) return ariaLabel.slice(0, 60);

  if (el.id) {
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(el.id)
        : el.id.replace(/(["\\])/g, '\\$1');
    const label = el.ownerDocument?.querySelector(`label[for="${escapedId}"]`);
    const text = label?.textContent?.trim();
    if (text) return text.slice(0, 60);
  }

  const placeholder = el.getAttribute('placeholder')?.trim();
  if (placeholder) return placeholder.slice(0, 60);

  const name = el.getAttribute('name')?.trim();
  if (name) return name.slice(0, 60);

  return el.tagName === 'TEXTAREA' ? 'テキストエリア' : 'テキスト入力欄';
}

/**
 * フォーカス中フィールドの捕捉・検証・安全挿入を担うアダプター。
 * - セッション単位で元の要素参照と選択範囲 (selectionStart/End) を保持
 * - 挿入前に DOM 接続・編集可能状態・要素同一性を検証し、別フィールドへの誤挿入を防止
 * - React 等の制御コンポーネントでも状態同期できるよう native value setter + InputEvent を発火
 */
export class FieldAdapter {
  private readonly capturedBySession = new Map<string, CapturedFieldRef>();
  private fieldSeq = 0;

  captureFocusedField(
    sessionId: string,
    doc: Document = document,
  ): { ok: true; descriptor: TargetFieldDescriptor } | { ok: false; error: ExtensionErrorInfo } {
    const active = doc.activeElement;
    if (!active || active === doc.body || active === doc.documentElement) {
      return { ok: false, error: createErrorInfo('FIELD_NOT_FOUND') };
    }

    if (!isSupportedEditableElement(active)) {
      return { ok: false, error: createErrorInfo('UNSUPPORTED_FIELD') };
    }

    const fieldId = `wasm-stt-field-${++this.fieldSeq}`;
    const valueLen = active.value.length;
    const selectionStart =
      typeof active.selectionStart === 'number' ? active.selectionStart : valueLen;
    const selectionEnd =
      typeof active.selectionEnd === 'number' ? active.selectionEnd : selectionStart;

    const descriptor: TargetFieldDescriptor = {
      fieldId,
      tagName: active.tagName === 'TEXTAREA' ? 'TEXTAREA' : 'INPUT',
      inputType:
        active.tagName === 'INPUT'
          ? (active as HTMLInputElement).type || 'text'
          : 'textarea',
      selectionStart,
      selectionEnd,
      fieldLabel: resolveFieldLabel(active),
    };

    this.capturedBySession.set(sessionId, {
      descriptor,
      element: active,
    });

    return { ok: true, descriptor };
  }

  getCapturedRef(sessionId: string): CapturedFieldRef | undefined {
    return this.capturedBySession.get(sessionId);
  }

  /**
   * 元のフィールドが依然として有効（DOM 接続済み & 編集可能）か検証する
   */
  isOriginalFieldStillValid(sessionId: string): boolean {
    const ref = this.capturedBySession.get(sessionId);
    if (!ref) return false;
    return ref.element.isConnected && isSupportedEditableElement(ref.element);
  }

  /**
   * 元のフィールド & 現在の記録キャレット/選択範囲にテキストを挿入し、
   * 連続流し込みに備えて記録キャレット位置を挿入末尾へ進める。
   * 元のフィールドが失われている場合は絶対に別フィールドへ暗黙挿入せずエラーを返す。
   */
  insertIntoOriginalField(
    sessionId: string,
    textToInsert: string,
  ): InsertionResult {
    const ref = this.capturedBySession.get(sessionId);
    if (!ref) {
      return {
        ok: false,
        insertedLength: 0,
        error: createErrorInfo('FIELD_CHANGED_OR_DETACHED'),
      };
    }

    if (!ref.element.isConnected || !isSupportedEditableElement(ref.element)) {
      return {
        ok: false,
        insertedLength: 0,
        error: createErrorInfo('FIELD_CHANGED_OR_DETACHED'),
      };
    }

    const res = this.performSafeInsert(
      ref.element,
      textToInsert,
      ref.descriptor.selectionStart,
      ref.descriptor.selectionEnd,
    );

    if (
      res.ok &&
      typeof res.newSelectionStart === 'number' &&
      typeof res.newSelectionEnd === 'number'
    ) {
      // 連続流し込みの次ターンが直後に追記されるよう記録キャレット位置を更新
      this.capturedBySession.set(sessionId, {
        element: ref.element,
        descriptor: {
          ...ref.descriptor,
          selectionStart: res.newSelectionStart,
          selectionEnd: res.newSelectionEnd,
        },
      });
    }

    return res;
  }

  releaseSession(sessionId: string): void {
    this.capturedBySession.delete(sessionId);
  }

  private performSafeInsert(
    el: EditableElement,
    textToInsert: string,
    recordedStart: number,
    recordedEnd: number,
  ): InsertionResult {
    const currentValue = el.value;
    const safeStart = Math.max(0, Math.min(recordedStart, currentValue.length));
    const safeEnd = Math.max(safeStart, Math.min(recordedEnd, currentValue.length));

    el.focus();
    try {
      el.setSelectionRange(safeStart, safeEnd);
    } catch {
      // 一部の input type (email 等) は setSelectionRange 非対応の場合がある
    }

    // 1. ブラウザのネイティブ Undo スタックを保持できる execCommand('insertText') を試行
    let usedExecCommand = false;
    const expectedValue =
      currentValue.slice(0, safeStart) + textToInsert + currentValue.slice(safeEnd);

    const doc = el.ownerDocument;
    if (doc && typeof doc.execCommand === 'function') {
      try {
        const execOk = doc.execCommand('insertText', false, textToInsert);
        if (execOk && el.value === expectedValue) {
          usedExecCommand = true;
        }
      } catch {
        usedExecCommand = false;
      }
    }

    // 2. フォールバック: native prototype setter + InputEvent / change 発火 (React/Vue 対応)
    if (!usedExecCommand) {
      const beforeEvent = createSafeInputEvent('beforeinput', textToInsert, true);
      const proceed = el.dispatchEvent(beforeEvent);
      if (!proceed) {
        return {
          ok: false,
          insertedLength: 0,
          error: createErrorInfo(
            'INTERNAL_ERROR',
            'ページのイベントハンドラにより入力がキャンセルされました。',
          ),
        };
      }

      setNativeElementValue(el, expectedValue);

      const newCaret = safeStart + textToInsert.length;
      try {
        el.setSelectionRange(newCaret, newCaret);
      } catch {
        // email 等での例外は無視
      }

      const inputEvent = createSafeInputEvent('input', textToInsert, false);
      el.dispatchEvent(inputEvent);
      el.dispatchEvent(new Event('change', { bubbles: true }));
    }

    const finalCaret = safeStart + textToInsert.length;
    return {
      ok: true,
      insertedLength: textToInsert.length,
      insertedStart: safeStart,
      newSelectionStart: finalCaret,
      newSelectionEnd: finalCaret,
      usedExecCommand,
    };
  }
}

function setNativeElementValue(el: EditableElement, value: string): void {
  const proto =
    el.tagName === 'TEXTAREA'
      ? HTMLTextAreaElement.prototype
      : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(proto, 'value');
  if (descriptor && typeof descriptor.set === 'function') {
    descriptor.set.call(el, value);
  } else {
    el.value = value;
  }
}

function createSafeInputEvent(
  type: 'beforeinput' | 'input',
  data: string,
  cancelable: boolean,
): Event {
  if (typeof InputEvent === 'function') {
    try {
      return new InputEvent(type, {
        bubbles: true,
        cancelable,
        data,
        inputType: 'insertText',
      });
    } catch {
      // 古い JSDOM 等のフォールバック
    }
  }
  return new Event(type, { bubbles: true, cancelable });
}
