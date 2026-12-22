// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  FieldAdapter,
  isSupportedEditableElement,
} from '../src/content/field-adapter.js';
import { FloatingMicTrigger, computeMicButtonPosition } from '../src/content/mic-trigger.js';
import { DictationOverlay, formatStreamedTextForField } from '../src/content/overlay.js';
describe('FieldAdapter (textarea / input 安全挿入)', () => {
  it('textarea のキャレット位置に周囲テキストを保ったまま挿入し、input/change イベントを発火する', () => {
    document.body.innerHTML = `
      <form id="f">
        <label for="msg">メッセージ</label>
        <textarea id="msg">前半テキスト。後半テキスト。</textarea>
      </form>
    `;
    const form = document.getElementById('f') as HTMLFormElement;
    const ta = document.getElementById('msg') as HTMLTextAreaElement;
    const onInput = vi.fn();
    const onChange = vi.fn();
    const onSubmit = vi.fn((e: Event) => e.preventDefault());
    ta.addEventListener('input', onInput);
    ta.addEventListener('change', onChange);
    form.addEventListener('submit', onSubmit);

    ta.focus();
    ta.setSelectionRange(7, 7); // 「前半テキスト。」の直後

    const adapter = new FieldAdapter();
    const cap = adapter.captureFocusedField('sess_12345678', document);
    expect(cap.ok).toBe(true);
    if (cap.ok) {
      expect(cap.descriptor.fieldLabel).toBe('メッセージ');
      expect(cap.descriptor.selectionStart).toBe(7);
    }

    const res = adapter.insertIntoOriginalField('sess_12345678', 'Next.js対応');
    expect(res.ok).toBe(true);
    expect(ta.value).toBe('前半テキスト。Next.js対応後半テキスト。');
    expect(ta.selectionStart).toBe(7 + 'Next.js対応'.length);
    expect(onInput).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledTimes(1);
    // ホストフォームは絶対に自動送信されない
    expect(onSubmit).not.toHaveBeenCalled();
  });

  it('input[type="text"] の選択範囲を置換して挿入できる', () => {
    document.body.innerHTML = `<input id="sub" type="text" value="件名: 古い内容です" />`;
    const input = document.getElementById('sub') as HTMLInputElement;
    input.focus();
    input.setSelectionRange(4, 8); // 「古い内容」を選択

    const adapter = new FieldAdapter();
    expect(adapter.captureFocusedField('sess_replace1', document).ok).toBe(true);

    const res = adapter.insertIntoOriginalField('sess_replace1', '面談日程のご案内');
    expect(res.ok).toBe(true);
    expect(input.value).toBe('件名: 面談日程のご案内です');
  });

  it('password / readonly / disabled / 非入力要素を明示的に拒否する', () => {
    document.body.innerHTML = `
      <input id="pw" type="password" value="secret" />
      <input id="ro" type="text" readonly value="fixed" />
      <textarea id="dis" disabled></textarea>
      <div id="div" tabindex="0">not an input</div>
    `;
    const adapter = new FieldAdapter();

    for (const id of ['pw', 'ro', 'dis', 'div']) {
      const el = document.getElementById(id) as HTMLElement;
      expect(isSupportedEditableElement(el)).toBe(false);
      el.focus();
      const cap = adapter.captureFocusedField(`sess_${id}_1234`, document);
      expect(cap.ok).toBe(false);
    }
  });

  it('元の入力欄が DOM から削除された場合は別要素へ暗黙挿入せずエラーを返す', () => {
    document.body.innerHTML = `
      <textarea id="orig">元の欄</textarea>
      <textarea id="other">別の欄</textarea>
    `;
    const orig = document.getElementById('orig') as HTMLTextAreaElement;
    const other = document.getElementById('other') as HTMLTextAreaElement;

    orig.focus();
    const adapter = new FieldAdapter();
    expect(adapter.captureFocusedField('sess_detach1', document).ok).toBe(true);

    // 録音・レビュー中に元の入力欄が削除され、別欄にフォーカスが移った状況
    orig.remove();
    other.focus();

    expect(adapter.isOriginalFieldStillValid('sess_detach1')).toBe(false);
    const res = adapter.insertIntoOriginalField('sess_detach1', '挿入テキスト');
    expect(res.ok).toBe(false);
    expect(res.error?.code).toBe('FIELD_CHANGED_OR_DETACHED');
    // 別の欄には絶対に書き込まれていないこと
    expect(other.value).toBe('別の欄');
  });

  it('連続流し込みで無音抽出ごとに末尾改行付きで textarea へ順番に挿入され', () => {
    document.body.innerHTML = `<textarea id="notes">冒頭:\n\n末尾</textarea>`;
    const ta = document.getElementById('notes') as HTMLTextAreaElement;
    ta.focus();
    ta.setSelectionRange(4, 4); // "冒頭:\n" の直後

    const adapter = new FieldAdapter();
    expect(adapter.captureFocusedField('sess_stream01', document).ok).toBe(true);

    // 1ターン目（無音抽出 -> textarea なので末尾改行付き）
    const chunk1 = formatStreamedTextForField('ネクストジェイエスとゴーで開発します', {
      tagName: 'TEXTAREA',
      appendNewline: true,
    });
    expect(chunk1).toBe('ネクストジェイエスとゴーで開発します\n');
    const r1 = adapter.insertIntoOriginalField('sess_stream01', chunk1);
    expect(r1.ok).toBe(true);
    expect(ta.value).toBe('冒頭:\nネクストジェイエスとゴーで開発します\n\n末尾');

    // 2ターン目（続けて末尾改行付きで直後に流し込まれる）
    const chunk2 = formatStreamedTextForField('よろしくお願いいたします。', {
      tagName: 'TEXTAREA',
      appendNewline: true,
    });
    const r2 = adapter.insertIntoOriginalField('sess_stream01', chunk2);
    expect(r2.ok).toBe(true);
    expect(ta.value).toBe('冒頭:\nネクストジェイエスとゴーで開発します\nよろしくお願いいたします。\n\n末尾');

    // input[type="text"] では改行が付かないこと
    expect(
      formatStreamedTextForField('件名テスト', {
        tagName: 'INPUT',
        appendNewline: true,
      }),
    ).toBe('件名テスト');
  });
  it('FloatingMicTrigger は対応入力欄フォーカス時のみ右下へボタンを表示し、password欄や無効時は表示しない', () => {
    // 座標計算の検証
    const pos = computeMicButtonPosition(
      { top: 100, left: 50, width: 400, height: 120, right: 450, bottom: 220 },
      { width: 1280, height: 800 },
      'TEXTAREA',
    );
    expect(pos.visible).toBe(true);
    expect(pos.left).toBe(450 - 30 - 18);
    expect(pos.top).toBe(220 - 30 - 8);

    // 画面外は非表示
    expect(
      computeMicButtonPosition(
        { top: -200, left: 0, width: 300, height: 100, right: 300, bottom: -100 },
        { width: 1280, height: 800 },
        'TEXTAREA',
      ).visible,
    ).toBe(false);

    document.body.innerHTML = `
      <textarea id="ta"></textarea>
      <input id="pw" type="password" />
    `;
    const ta = document.getElementById('ta') as HTMLTextAreaElement;
    const pw = document.getElementById('pw') as HTMLInputElement;
    ta.getBoundingClientRect = () =>
      ({
        top: 100,
        left: 50,
        width: 300,
        height: 100,
        right: 350,
        bottom: 200,
        x: 50,
        y: 100,
        toJSON: () => ({}),
      }) as DOMRect;

    const onTrigger = vi.fn();
    const trigger = new FloatingMicTrigger(onTrigger);
    trigger.setEnabled(true);

    // textarea にフォーカス -> ボタン表示
    ta.focus();
    ta.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(document.querySelector('[data-wasm-stt-mic-trigger="true"]')).not.toBeNull();

    // password 欄へフォーカス -> ボタン非表示
    pw.focus();
    pw.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(document.querySelector('[data-wasm-stt-mic-trigger="true"]')).toBeNull();

    // サイトを無効にすると textarea でも非表示
    trigger.setEnabled(false);
    ta.focus();
    ta.dispatchEvent(new FocusEvent('focusin', { bubbles: true }));
    expect(document.querySelector('[data-wasm-stt-mic-trigger="true"]')).toBeNull();

    trigger.dispose();
  });

  it('設定ページのお試しテキストエリアが音声入力の対象として捕捉・挿入できる', () => {
    const html = readFileSync(
      resolve(import.meta.dirname, '../src/options/options.html'),
      'utf-8',
    );
    document.documentElement.innerHTML = html;

    const testInput = document.getElementById('test-input') as HTMLTextAreaElement | null;
    expect(testInput).not.toBeNull();
    expect(isSupportedEditableElement(testInput)).toBe(true);

    testInput!.focus();
    const adapter = new FieldAdapter();
    const cap = adapter.captureFocusedField('sess_options01', document);
    expect(cap.ok).toBe(true);
    if (cap.ok) {
      expect(cap.descriptor.tagName).toBe('TEXTAREA');
      expect(cap.descriptor.fieldLabel).toBe('お試し入力欄');
    }

    const res = adapter.insertIntoOriginalField('sess_options01', 'テスト入力です');
    expect(res.ok).toBe(true);
    expect(testInput!.value).toBe('テスト入力です');
  });

  it('DictationOverlay は音量レベル更新を繰り返しても文字起こし中スピナー要素を再生成しない', () => {
    let capturedShadow: ShadowRoot | null = null;
    const origAttachShadow = Element.prototype.attachShadow;
    const attachSpy = vi
      .spyOn(Element.prototype, 'attachShadow')
      .mockImplementation(function (this: Element, init: ShadowRootInit) {
        const root = origAttachShadow.call(this, init);
        capturedShadow = root;
        return root;
      });

    const overlay = new DictationOverlay({
      onStartManualRecording: vi.fn(),
      onToggleVadMode: vi.fn(),
      onStopCaptureOnly: vi.fn(),
      onStopRecording: vi.fn(),
      onFinishSession: vi.fn(),
      onCancelSession: vi.fn(),
      onOpenOptions: vi.fn(),
    });

    try {
      overlay.updateState('sess_spin_01', 'waiting-speech', {
        vadEnabled: true,
        pendingTranscriptions: 1,
      });

      expect(capturedShadow).not.toBeNull();
      const firstSpinner = capturedShadow!.querySelector('.pending-pill .spinner');
      const pill = capturedShadow!.querySelector<HTMLDivElement>('.pending-pill');
      expect(firstSpinner).not.toBeNull();
      expect(pill?.hidden).toBe(false);

      // 120ms ごとの音量レベル更新を複数回流してもスピナー要素が作り直されないこと
      overlay.updateState('sess_spin_01', 'waiting-speech', {
        elapsedMs: 120,
        audioLevel: 0.2,
      });
      overlay.updateState('sess_spin_01', 'waiting-speech', {
        elapsedMs: 240,
        audioLevel: 0.4,
        pendingTranscriptions: 2,
      });

      const afterSpinner = capturedShadow!.querySelector('.pending-pill .spinner');
      expect(afterSpinner).toBe(firstSpinner);
      expect(pill?.textContent).toContain('残り 2件');

      // 残り 0 件で非表示になること
      overlay.updateState('sess_spin_01', 'waiting-speech', {
        elapsedMs: 360,
        audioLevel: 0.1,
        pendingTranscriptions: 0,
      });
      expect(pill?.hidden).toBe(true);
    } finally {
      overlay.hide();
      attachSpy.mockRestore();
    }
  });
});
