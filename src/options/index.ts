import { initializeDictationClient } from '../content/dictation-client.js';
import { MODEL_PROFILES } from '../shared/constants.js';
import { loadSettings, saveModelProfile } from '../shared/storage.js';
import type { ExtensionMessage, ModelSelection } from '../shared/types.js';
import { isValidExtensionMessage, isValidModelSelection } from '../shared/validation.js';
import { DownloadProgress } from './download-progress.js';

function byId<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

function setFeedback(id: string, message: string, error = false): void {
  const feedback = byId(id);
  feedback.textContent = message;
  feedback.classList.toggle('error', error);
}

async function requestMicPermission(): Promise<void> {
  setFeedback('mic-feedback', 'マイクの使用許可を確認しています…');
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    setFeedback('mic-feedback', 'マイクを使用できます。');
  } catch {
    setFeedback('mic-feedback', 'マイクを使用できません。Chrome と OS のマイク設定を確認してください。', true);
  }
}

async function setupModelSelection(): Promise<void> {
  const select = byId<HTMLSelectElement>('select-model');
  const preload = byId<HTMLButtonElement>('btn-preload-model');
  const clear = byId<HTMLButtonElement>('btn-clear-cache');
  const progress = new DownloadProgress(
    byId('preload-progress-wrap'),
    byId('preload-progress-summary'),
    byId('preload-progress-pct'),
    byId<HTMLProgressElement>('preload-progress-bar'),
    byId('preload-file-list'),
  );
  let selected: ModelSelection;
  let preloadJobId: string | null = null;

  select.add(new Option('自動（WebGPU が使える場合は Large-v3-Turbo・既定）', 'auto'));
  for (const profile of Object.values(MODEL_PROFILES)) {
    const label = profile.id === 'whisper-small-webgpu'
      ? `${profile.label}（軽量 WebGPU）`
      : profile.label;
    select.add(new Option(label, profile.id));
  }

  function setBusy(busy: boolean): void {
    select.disabled = busy;
    preload.disabled = busy;
    clear.disabled = busy;
  }

  try {
    selected = (await loadSettings()).modelProfileId;
    select.value = selected;
    setBusy(false);
  } catch {
    setFeedback('model-feedback', '設定を読み込めませんでした。', true);
    return;
  }

  select.addEventListener('change', async () => {
    const profileId = select.value;
    if (!isValidModelSelection(profileId)) return;
    setBusy(true);
    try {
      await saveModelProfile(profileId);
      selected = profileId;
      progress.reset(false);
      setFeedback('model-feedback', selected === 'auto'
        ? '次回の録音からモデルを自動選択します。'
        : `${MODEL_PROFILES[selected].label} を選択しました。`);
    } catch {
      select.value = selected;
      setFeedback('model-feedback', 'モデルの選択を保存できませんでした。', true);
    } finally {
      setBusy(false);
    }
  });

  preload.addEventListener('click', async () => {
    const jobId = crypto.randomUUID();
    preloadJobId = jobId;
    progress.reset(true);
    setBusy(true);
    setFeedback('model-feedback', 'モデルを準備しています…');
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'OPTIONS_PRELOAD_MODEL',
        jobId,
        profileId: selected,
      } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error(response?.error?.message);
    } catch (err) {
      if (preloadJobId !== jobId) return;
      preloadJobId = null;
      progress.reset(false);
      setBusy(false);
      setFeedback('model-feedback', (err as Error).message || 'ダウンロードを開始できませんでした。', true);
    }
  });

  clear.addEventListener('click', async () => {
    setBusy(true);
    try {
      const response = await chrome.runtime.sendMessage({
        type: 'OPTIONS_CLEAR_MODEL_CACHE',
      } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error(response?.error?.message);
      progress.reset(false);
      setFeedback('model-feedback', 'モデルキャッシュを削除しました。');
    } catch (err) {
      setFeedback('model-feedback', (err as Error).message || 'モデルキャッシュを削除できませんでした。', true);
    } finally {
      setBusy(false);
    }
  });

  chrome.runtime.onMessage.addListener((message: unknown, sender) => {
    if (sender.id !== chrome.runtime.id || sender.tab || !isValidExtensionMessage(message)) return;
    if (message.type !== 'OFFSCREEN_PRELOAD_STATUS' || message.jobId !== preloadJobId) return;
    if (message.status === 'starting' || message.status === 'progress') {
      progress.update(message);
      if (!message.file) setFeedback('model-feedback', message.message);
      return;
    }

    if (message.status === 'done') progress.complete();
    else progress.reset(false);
    setFeedback('model-feedback', message.message, message.status === 'error');
    preloadJobId = null;
    setBusy(false);
  });
}

function setupTestInput(): void {
  const testInput = byId<HTMLTextAreaElement>('test-input');
  const clearBtn = byId<HTMLButtonElement>('btn-clear-test-input');

  clearBtn.addEventListener('click', () => {
    testInput.value = '';
    testInput.focus();
  });

  initializeDictationClient({
    onOpenOptions: () => {
      const micButton = byId<HTMLButtonElement>('btn-request-mic');
      micButton.scrollIntoView({ behavior: 'smooth', block: 'center' });
      micButton.focus();
    },
  });
}

byId('btn-request-mic').addEventListener('click', () => void requestMicPermission());
void setupModelSelection();
setupTestInput();
