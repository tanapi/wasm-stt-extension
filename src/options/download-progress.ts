import type { ModelDownloadProgress } from '../shared/types.js';

interface FileProgress {
  readonly status: HTMLSpanElement;
  readonly bar: HTMLProgressElement;
  loadedBytes: number;
  totalBytes?: number;
  percent?: number;
  done: boolean;
}

function formatBytes(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${bytes} B`;
}

function setProgress(bar: HTMLProgressElement, percent: number | undefined): void {
  if (percent === undefined) bar.removeAttribute('value');
  else bar.value = percent;
}

export class DownloadProgress {
  private readonly files = new Map<string, FileProgress>();
  private expectedFiles: readonly string[] = [];

  constructor(
    private readonly panel: HTMLElement,
    private readonly summary: HTMLElement,
    private readonly percent: HTMLElement,
    private readonly bar: HTMLProgressElement,
    private readonly list: HTMLElement,
  ) {}

  reset(visible: boolean): void {
    this.files.clear();
    this.expectedFiles = [];
    this.list.replaceChildren();
    this.list.hidden = true;
    this.panel.hidden = !visible;
    this.summary.textContent = '全体進捗';
    this.percent.textContent = '';
    setProgress(this.bar, undefined);
  }

  update(progress: ModelDownloadProgress): void {
    if (progress.resetFiles) {
      this.reset(true);
      this.expectedFiles = progress.expectedFiles ?? [];
      this.renderOverall();
    }
    if (!progress.file) return;

    let file = this.files.get(progress.file);
    if (!file) {
      file = this.addFile(progress.file);
      this.files.set(progress.file, file);
    }
    if (file.done) return;

    if (progress.loadedBytes !== undefined && Number.isFinite(progress.loadedBytes)) {
      file.loadedBytes = Math.max(file.loadedBytes, progress.loadedBytes);
    }
    if (progress.totalBytes !== undefined && Number.isFinite(progress.totalBytes) && progress.totalBytes > 0) {
      file.totalBytes = progress.totalBytes;
    }
    if (progress.progressPercent !== undefined && Number.isFinite(progress.progressPercent)) {
      file.percent = Math.max(0, Math.min(99, Math.round(progress.progressPercent)));
    }
    if (file.totalBytes !== undefined) {
      file.percent = Math.min(99, Math.floor((file.loadedBytes / file.totalBytes) * 100));
    }

    file.done = progress.fileDone === true;
    this.renderFile(file);
    this.renderOverall();
  }

  complete(): void {
    for (const file of this.files.values()) {
      file.done = true;
      this.renderFile(file);
    }
    this.renderOverall(true);
  }

  private addFile(name: string): FileProgress {
    const row = document.createElement('div');
    row.className = 'file-progress-item';

    const meta = document.createElement('div');
    meta.className = 'file-progress-meta';
    const label = document.createElement('span');
    label.className = 'file-progress-name';
    label.textContent = name;
    const status = document.createElement('span');

    const bar = document.createElement('progress');
    bar.max = 100;
    bar.setAttribute('aria-label', name);

    meta.append(label, status);
    row.append(meta, bar);
    this.list.append(row);
    this.list.hidden = false;
    return { status, bar, loadedBytes: 0, done: false };
  }

  private renderFile(file: FileProgress): void {
    const percent = file.done ? 100 : file.percent;
    let size = '';
    if (file.totalBytes !== undefined) {
      const loaded = file.done ? file.totalBytes : Math.min(file.loadedBytes, file.totalBytes);
      size = `${formatBytes(loaded)} / ${formatBytes(file.totalBytes)} · `;
    } else if (file.loadedBytes > 0) {
      size = `${formatBytes(file.loadedBytes)} · `;
    }
    file.status.textContent = `${size}${file.done ? '完了' : percent === undefined ? '取得中' : `${percent}%`}`;
    setProgress(file.bar, percent);
  }

  private renderOverall(done = false): void {
    let loaded = 0;
    let size = 0;
    let completedFiles = 0;
    const unseenFiles = done ? 0 : this.expectedFiles.filter((file) => !this.files.has(file)).length;
    const totalFiles = this.files.size + unseenFiles;
    let allSizesKnown = this.files.size > 0 && unseenFiles === 0;
    for (const file of this.files.values()) {
      if (file.done) completedFiles++;
      if (file.totalBytes === undefined) {
        allSizesKnown = false;
      } else {
        size += file.totalBytes;
        loaded += file.done ? file.totalBytes : Math.min(file.loadedBytes, file.totalBytes);
      }
    }
    let percent: number | undefined;
    if (done) percent = 100;
    else if (allSizesKnown) percent = Math.min(99, Math.floor((loaded / size) * 100));

    const fileCount = totalFiles > 0 ? `（${completedFiles}/${totalFiles} ファイル完了）` : '';
    const bytes = allSizesKnown ? ` · ${formatBytes(loaded)} / ${formatBytes(size)}` : '';
    const phase = done
      ? 'モデルの準備完了'
      : totalFiles > 0 && completedFiles === totalFiles ? 'モデルを初期化中' : '全体進捗';
    this.summary.textContent = `${phase}${fileCount}${bytes}`;
    this.percent.textContent = percent === undefined ? '' : `${percent}%`;
    setProgress(this.bar, percent);
  }
}
