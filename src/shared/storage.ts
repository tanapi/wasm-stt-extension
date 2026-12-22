import { DEFAULT_SETTINGS } from './constants.js';
import type { ExtensionSettings, ModelSelection, VadSettings } from './types.js';
import { isValidModelSelection } from './validation.js';

const STORAGE_KEY_SETTINGS = 'koetype_settings';
const STORAGE_KEY_MODEL = 'koetype_model_profile';
const STORAGE_KEY_VAD = 'koetype_vad';

const LEGACY_DEFAULT_VAD_RMS_THRESHOLD = 0.025;

/**
 * ローカル設定の保存ラッパー。
 * 音声・文字起こしは保存しない。
 */

export async function loadSettings(): Promise<ExtensionSettings> {
  if (typeof chrome === 'undefined' || !chrome.storage?.local) {
    return DEFAULT_SETTINGS;
  }
  const result = await chrome.storage.local.get([STORAGE_KEY_SETTINGS, STORAGE_KEY_MODEL, STORAGE_KEY_VAD]);
  const raw = result[STORAGE_KEY_SETTINGS] as
    | (Partial<ExtensionSettings> & { preferredProfileId?: string })
    | undefined;
  // 旧版は VAD 設定を保存する際にも既定の Base を書き込んでいた。
  // 実際に選んだモデルは専用キーか、PoC の preferredProfileId に記録される。
  const savedSelection = result[STORAGE_KEY_MODEL] ?? raw?.preferredProfileId;
  const selectedModel = savedSelection === 'whisper-large-v3-turbo-wasm' ||
    savedSelection === 'whisper-turbo-webgpu-experimental'
    ? 'whisper-large-v3-turbo'
    : savedSelection;

  const rawVad = (result[STORAGE_KEY_VAD] ?? raw?.vad) as Partial<VadSettings> | undefined;
  const vad = {
    enabled:
      typeof rawVad?.enabled === 'boolean'
        ? rawVad.enabled
        : DEFAULT_SETTINGS.vad.enabled,
    rmsThreshold:
      typeof rawVad?.rmsThreshold === 'number' &&
      rawVad.rmsThreshold !== LEGACY_DEFAULT_VAD_RMS_THRESHOLD &&
      rawVad.rmsThreshold >= 0.005 &&
      rawVad.rmsThreshold <= 0.25
        ? rawVad.rmsThreshold
        : DEFAULT_SETTINGS.vad.rmsThreshold,
    silenceStopMs:
      typeof rawVad?.silenceStopMs === 'number' &&
      rawVad.silenceStopMs >= 500 &&
      rawVad.silenceStopMs <= 5000
        ? rawVad.silenceStopMs
        : DEFAULT_SETTINGS.vad.silenceStopMs,
    waitTimeoutMs:
      typeof rawVad?.waitTimeoutMs === 'number' &&
      rawVad.waitTimeoutMs >= 3000 &&
      rawVad.waitTimeoutMs <= 180000
        ? rawVad.waitTimeoutMs
        : DEFAULT_SETTINGS.vad.waitTimeoutMs,
  };

  return {
    modelProfileId: isValidModelSelection(selectedModel)
      ? selectedModel
      : DEFAULT_SETTINGS.modelProfileId,
    maxRecordingSeconds:
      typeof raw?.maxRecordingSeconds === 'number' &&
      raw.maxRecordingSeconds >= 5 &&
      raw.maxRecordingSeconds <= 180
        ? raw.maxRecordingSeconds
        : DEFAULT_SETTINGS.maxRecordingSeconds,
    vad,
  };
}

export async function saveModelProfile(profileId: ModelSelection): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY_MODEL]: profileId });
}

export async function saveVadSettings(vad: VadSettings): Promise<void> {
  await chrome.storage.local.set({ [STORAGE_KEY_VAD]: vad });
}
