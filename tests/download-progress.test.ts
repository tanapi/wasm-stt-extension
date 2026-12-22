// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExtensionMessage } from '../src/shared/types.js';
import { DownloadProgress } from '../src/options/download-progress.js';

const markup = readFileSync(resolve(import.meta.dirname, '../src/options/options.html'), 'utf8');

function elements() {
  return {
    panel: document.querySelector<HTMLDivElement>('#preload-progress-wrap')!,
    summary: document.querySelector<HTMLSpanElement>('#preload-progress-summary')!,
    percent: document.querySelector<HTMLSpanElement>('#preload-progress-pct')!,
    bar: document.querySelector<HTMLProgressElement>('#preload-progress-bar')!,
    list: document.querySelector<HTMLDivElement>('#preload-file-list')!,
  };
}

describe('設定画面のモデルダウンロード進捗', () => {
  let progress: DownloadProgress;

  beforeEach(() => {
    document.body.replaceChildren(...new DOMParser().parseFromString(markup, 'text/html').body.childNodes);
    const { panel, summary, percent, bar, list } = elements();
    progress = new DownloadProgress(panel, summary, percent, bar, list);
    progress.reset(true);
  });

  it('ファイルを並行表示し、全体をバイト数で集計する', () => {
    const { panel, summary, percent, bar, list } = elements();
    expect(panel.hidden).toBe(false);

    progress.update({ resetFiles: true, expectedFiles: ['encoder.onnx', 'decoder.onnx'] });
    progress.update({ file: 'encoder.onnx', loadedBytes: 90, totalBytes: 100 });
    expect(bar.position).toBe(-1);

    progress.update({ file: 'decoder.onnx', loadedBytes: 100, totalBytes: 900 });
    const fileBars = list.querySelectorAll('progress');
    expect([...fileBars].map((row) => row.value)).toEqual([90, 11]);
    expect(bar.value).toBe(19);
    expect(percent.textContent).toBe('19%');

    progress.update({ file: 'encoder.onnx', fileDone: true, loadedBytes: 100 });
    expect(fileBars[0]?.value).toBe(100);
    expect(summary.textContent).toContain('1/2 ファイル完了');

    progress.update({ file: 'decoder.onnx', fileDone: true, loadedBytes: 900 });
    expect(bar.value).toBe(99);
    progress.complete();
    expect(bar.value).toBe(100);
    expect(percent.textContent).toBe('100%');
  });

  it('サイズ不明のファイルに完了通知前の100%を表示しない', () => {
    const { bar, list } = elements();
    progress.update({ file: 'tokenizer.json', loadedBytes: 20 });
    expect(list.querySelector('progress')?.position).toBe(-1);
    expect(bar.position).toBe(-1);

    progress.update({ file: 'tokenizer.json', fileDone: true, loadedBytes: 50, totalBytes: 50 });
    expect(list.querySelector('progress')?.value).toBe(100);
    expect(bar.value).toBe(99);
  });

  it('別モデルへ切り替えたら旧ファイルを消し、取得不要でも完了を示す', () => {
    const { panel, bar, list } = elements();
    progress.update({ file: 'old/encoder.onnx', loadedBytes: 30, totalBytes: 40 });
    progress.update({ resetFiles: true, expectedFiles: ['new/encoder.onnx'] });
    expect(list.childElementCount).toBe(0);
    expect(bar.position).toBe(-1);

    progress.complete();
    expect(panel.hidden).toBe(false);
    expect(list.hidden).toBe(true);
    expect(bar.value).toBe(100);
  });

  it('設定画面から開始し、現在のジョブの進捗だけを表示する', async () => {
    const { panel, bar, list } = elements();
    progress.reset(false);
    const preloadButton = document.querySelector<HTMLButtonElement>('#btn-preload-model')!;
    const sendMessage = vi.fn<(message: ExtensionMessage) => Promise<{ ok: boolean }>>()
      .mockResolvedValue({ ok: true });
    const addListener = vi.fn<(listener: (message: unknown, sender: { id: string }) => void) => void>();

    vi.stubGlobal('chrome', {
      runtime: { id: 'extension-id', onMessage: { addListener }, sendMessage },
      storage: { local: { get: vi.fn().mockResolvedValue({}) } },
    });
    try {
      await import('../src/options/index.js');
      await vi.waitFor(() => expect(preloadButton.disabled).toBe(false));
      const select = document.querySelector<HTMLSelectElement>('#select-model')!;
      expect(select.value).toBe('auto');
      expect(select.selectedOptions[0]?.textContent).toBe('自動（WebGPU が使える場合は Large-v3-Turbo・既定）');
      expect([...select.options].map((option) => option.value)).toEqual([
        'auto', 'whisper-small-webgpu', 'whisper-base-wasm', 'whisper-large-v3-turbo',
      ]);
      preloadButton.click();

      const request = sendMessage.mock.calls[0]?.[0];
      const listeners = addListener.mock.calls.map(([fn]) => fn);
      if (request?.type !== 'OPTIONS_PRELOAD_MODEL' || listeners.length === 0) {
        throw new Error('Download request was not sent');
      }

      expect(request.profileId).toBe('auto');

      const notify = (patch: Partial<Extract<ExtensionMessage, { type: 'OFFSCREEN_PRELOAD_STATUS' }>>) => {
        const message = {
          type: 'OFFSCREEN_PRELOAD_STATUS',
          jobId: request.jobId,
          profileId: request.profileId,
          status: 'progress',
          message: 'モデル準備中',
          ...patch,
        };
        for (const listener of listeners) {
          listener(message, { id: 'extension-id' });
        }
      };

      expect(panel.hidden).toBe(false);
      notify({ jobId: 'stale_job', file: 'stale.onnx', loadedBytes: 10, totalBytes: 100 });
      expect(list.childElementCount).toBe(0);

      notify({ file: 'encoder.onnx', loadedBytes: 20, totalBytes: 100 });
      expect(list.querySelector('progress')?.value).toBe(20);
      expect(bar.value).toBe(20);
      expect(preloadButton.disabled).toBe(true);

      notify({ status: 'done', message: 'モデル準備完了' });
      expect(bar.value).toBe(100);
      expect(preloadButton.disabled).toBe(false);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
