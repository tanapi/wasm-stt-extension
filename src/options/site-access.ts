import { getSiteMatchPattern } from '../shared/site-access.js';
import type { ExtensionMessage } from '../shared/types.js';

const status = document.getElementById('site-status')!;
const allowButton = document.getElementById('allow-site') as HTMLButtonElement;

document.getElementById('open-options')!.addEventListener('click', () => {
  void chrome.runtime.openOptionsPage();
});

async function setupSiteAccess(): Promise<void> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const pattern = getSiteMatchPattern(tab?.url);
  if (tab?.id === undefined || !pattern) {
    status.textContent = 'ウェブページを開くと、このサイトで音声入力を有効にできます。';
    return;
  }

  const tabId = tab.id;
  const permissions = { origins: [pattern] };
  const allowed = await chrome.permissions.contains(permissions);
  status.textContent = allowed
    ? 'テキスト入力欄を選ぶとマイクボタンが表示されます。'
    : 'このサイトのテキスト入力欄にマイクボタンを表示できます。';
  allowButton.textContent = allowed ? 'このタブで読み込む' : 'このサイトで有効にする';
  allowButton.disabled = false;
  allowButton.addEventListener('click', async () => {
    allowButton.disabled = true;
    try {
      if (!allowed && !(await chrome.permissions.request(permissions))) {
        status.textContent = 'サイトへのアクセスは許可されませんでした。';
        return;
      }
      const response = await chrome.runtime.sendMessage({
        type: 'OPTIONS_ENABLE_SITE',
        tabId,
        pattern,
      } satisfies ExtensionMessage);
      if (!response?.ok) throw new Error('Site access unavailable');
      status.textContent = 'テキスト入力欄を選ぶとマイクボタンが表示されます。';
      allowButton.textContent = 'このタブで読み込む';
    } catch {
      status.textContent = 'このタブで音声入力を有効にできませんでした。';
    } finally {
      allowButton.disabled = false;
    }
  });
}

void setupSiteAccess().catch(() => {
  status.textContent = 'サイトへのアクセスを確認できませんでした。';
});
