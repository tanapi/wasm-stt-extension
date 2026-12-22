import { initializeDictationClient } from './dictation-client.js';

const contentScope = globalThis as typeof globalThis & { wasmSttRefreshSiteAccess?: () => void };

if (contentScope.wasmSttRefreshSiteAccess) {
  contentScope.wasmSttRefreshSiteAccess();
} else {
  contentScope.wasmSttRefreshSiteAccess = initializeDictationClient();
}
