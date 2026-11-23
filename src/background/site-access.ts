import { CONTENT_SCRIPT_PATH, getSiteMatchPattern, isSiteMatchPattern } from '../shared/site-access.js';

const CONTENT_SCRIPT_ID = 'wasm-stt-input';
let registration: Promise<void> = Promise.resolve();

export function syncSiteAccess(): Promise<void> {
  const update = registration.catch(() => {}).then(async () => {
    const grants = await chrome.permissions.getAll();
    const matches = (grants.origins ?? []).filter(isSiteMatchPattern);
    const [existing] = await chrome.scripting.getRegisteredContentScripts({ ids: [CONTENT_SCRIPT_ID] });

    if (matches.length === 0) {
      if (existing) await chrome.scripting.unregisterContentScripts({ ids: [CONTENT_SCRIPT_ID] });
      return;
    }

    const script: chrome.scripting.RegisteredContentScript = {
      id: CONTENT_SCRIPT_ID,
      matches,
      js: [CONTENT_SCRIPT_PATH],
      runAt: 'document_idle',
      persistAcrossSessions: true,
    };
    if (existing) await chrome.scripting.updateContentScripts([script]);
    else await chrome.scripting.registerContentScripts([script]);
  });
  registration = update;
  return update;
}

export async function enableInTab(tabId: number, pattern: string): Promise<void> {
  if (getSiteMatchPattern((await chrome.tabs.get(tabId)).url) !== pattern ||
    !(await chrome.permissions.contains({ origins: [pattern] }))) {
    throw new Error('Site access unavailable');
  }

  await syncSiteAccess();
  await chrome.scripting.executeScript({
    target: { tabId },
    files: [CONTENT_SCRIPT_PATH],
  });
}
