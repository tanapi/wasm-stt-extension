import type {
  ErrorCode,
  ExtensionErrorInfo,
  ExtensionSettings,
  ModelDtype,
  ModelProfile,
  ModelProfileId,
  ModelSelection,
} from './types.js';

export const TARGET_SAMPLE_RATE = 16000;
export const MIN_AUDIO_DURATION_MS = 250;
export const DEFAULT_MAX_RECORDING_SECONDS = 45;

export const OFFSCREEN_DOCUMENT_PATH = 'offscreen/offscreen.html';
export const OPTIONS_PAGE_PATH = 'options/options.html';

export const MODEL_PROFILES: Record<ModelProfileId, ModelProfile> = {
  'whisper-small-webgpu': {
    id: 'whisper-small-webgpu',
    label: 'Whisper Small',
    modelId: 'onnx-community/whisper-small',
    revision: 'main',
    dtype: { encoder_model: 'q4', decoder_model_merged: 'q4' },
  },
  'whisper-base-wasm': {
    id: 'whisper-base-wasm',
    label: 'Whisper Base',
    modelId: 'onnx-community/whisper-base',
    revision: 'main',
    dtype: { encoder_model: 'q8', decoder_model_merged: 'q4' },
  },
  'whisper-large-v3-turbo': {
    id: 'whisper-large-v3-turbo',
    label: 'Whisper Large-v3-Turbo',
    modelId: 'onnx-community/whisper-large-v3-turbo',
    revision: 'main',
    dtype: { encoder_model: 'q4', decoder_model_merged: 'q4' },
  },
};

export function resolveModelExecution(
  selection: ModelSelection,
  webgpuAvailable: boolean,
): { profileId: ModelProfileId; device: 'wasm' | 'webgpu' } {
  if (selection === 'whisper-base-wasm' ||
    (!webgpuAvailable && (selection === 'auto' || selection === 'whisper-small-webgpu'))) {
    return { profileId: 'whisper-base-wasm', device: 'wasm' };
  }

  return {
    profileId: selection === 'auto' ? 'whisper-large-v3-turbo' : selection,
    device: webgpuAvailable ? 'webgpu' : 'wasm',
  };
}

/**
 * 実行デバイスに応じた encoder / decoder の dtype を解決する。
 * WebGPU の MatMulNBits (q4) は M=1 (デコーダ) 向け実装のため、M=1500 を処理する
 * Whisper エンコーダに q4 を使うと極めて遅くなる。WebGPU では fp16 タイル化 GEMM を優先する。
 */
export function resolveModelDtype(
  profileId: ModelProfileId,
  device: 'wasm' | 'webgpu',
  webgpuFp16Available: boolean,
): ModelDtype {
  if (profileId === 'whisper-base-wasm') {
    return MODEL_PROFILES[profileId].dtype;
  }
  if (device === 'webgpu') {
    if (webgpuFp16Available) {
      return { encoder_model: 'fp16', decoder_model_merged: 'q4' };
    }
    if (profileId === 'whisper-small-webgpu') {
      return { encoder_model: 'fp32', decoder_model_merged: 'q4' };
    }
  }
  return MODEL_PROFILES[profileId].dtype;
}

export const DEFAULT_SETTINGS: ExtensionSettings = {
  modelProfileId: 'auto',
  maxRecordingSeconds: DEFAULT_MAX_RECORDING_SECONDS,
  vad: {
    enabled: true,
    rmsThreshold: 0.016,
    silenceStopMs: 1500,
    waitTimeoutMs: 60000,
  },
};

export function createErrorInfo(
  code: ErrorCode,
  detail?: string,
): ExtensionErrorInfo {
  const catalog: Record<ErrorCode, Omit<ExtensionErrorInfo, 'code'>> = {
    UNSUPPORTED_FIELD: {
      message:
        '現在のフォーカス要素は音声入力に対応していません（textarea またはテキスト系 input にフォーカスしてください）。',
      actionableHint:
        '入力欄をクリックしてカーソルを表示させてから、マイクボタンを押してください。',
      recoverable: true,
    },
    FIELD_NOT_FOUND: {
      message: '入力対象のテキスト欄が見つかりませんでした。',
      actionableHint:
        'テキスト欄をクリックしてフォーカスしてから再試行してください。',
      recoverable: true,
    },
    FIELD_CHANGED_OR_DETACHED: {
      message:
        '元の入力欄が閉じられたか、ページ構造が変更されたため自動挿入を中止しました。',
      actionableHint:
        '文字起こし結果をコピーし、挿入したい欄に貼り付けてください。',
      recoverable: true,
    },
    MIC_PERMISSION_REQUIRED: {
      message: '初回利用のため、マイクの使用許可が必要です。',
      actionableHint:
        '設定画面を開き「マイク権限を許可」ボタンを押して許可を完了してください。',
      recoverable: true,
      openOptions: true,
    },
    MIC_PERMISSION_DENIED: {
      message: 'マイクへのアクセスが拒否されています。',
      actionableHint:
        'Chrome のサイト設定または拡張設定画面からマイク権限を許可してください。',
      recoverable: true,
      openOptions: true,
    },
    MIC_NOT_FOUND: {
      message: '利用可能なマイクデバイスが見つかりませんでした。',
      actionableHint:
        'OS のサウンド設定でマイクが接続・有効化されているか確認してください。',
      recoverable: true,
    },
    MIC_CAPTURE_ERROR: {
      message: 'マイク録音の開始または取得中にエラーが発生しました。',
      actionableHint:
        '他のアプリがマイクを占有していないか確認し、もう一度お試しください。',
      recoverable: true,
    },
    WEBGPU_UNAVAILABLE: {
      message: 'WebGPU でモデルを実行できませんでした。',
      actionableHint: '設定画面で「自動」または Whisper Base を選択してください。',
      recoverable: true,
      openOptions: true,
    },
    MODEL_OFFLINE_NOT_CACHED: {
      message:
        'オフライン状態かつ音声認識モデルがローカルにキャッシュされていません。',
      actionableHint:
        'オンライン環境で設定画面を開き、モデルの初回ダウンロードを完了してください（ダウンロード後はオフラインで動作します）。',
      recoverable: true,
      openOptions: true,
    },
    MODEL_DOWNLOAD_FAILED: {
      message: '音声認識モデルのダウンロードに失敗しました。',
      actionableHint:
        'ネットワーク接続を確認のうえ、設定画面から再試行してください。音声データは一切送信されていません。',
      recoverable: true,
      openOptions: true,
    },
    INFERENCE_FAILED: {
      message: 'ローカル音声認識の処理に失敗しました。',
      actionableHint:
        '軽量モデル（Whisper Base）への切り替えや、タブを整理して再試行してください。',
      recoverable: true,
      openOptions: true,
    },
    MEMORY_PRESSURE: {
      message: 'メモリ不足の可能性があるため推論を中断しました。',
      actionableHint:
        '不要なタブを閉じるか、設定画面で軽量なモデル（Whisper Base）を選択してください。',
      recoverable: true,
      openOptions: true,
    },
    SESSION_CONFLICT: {
      message: '別の録音・認識セッションが進行中です。',
      actionableHint:
        '現在のセッションを停止またはキャンセルしてから開始してください。',
      recoverable: true,
    },
    SESSION_EXPIRED: {
      message: 'セッションが無効または終了しています。',
      actionableHint: '入力欄のマイクボタンから録音を開始してください。',
      recoverable: true,
    },
    EMPTY_AUDIO: {
      message: '音声データが記録されませんでした。',
      actionableHint:
        'マイクがミュートになっていないか確認し、話してから停止してください。',
      recoverable: true,
    },
    AUDIO_TOO_SHORT: {
      message: '録音時間が短すぎます（0.25秒以上話してください）。',
      actionableHint: 'マイクボタンを押し、少し話した後に停止してください。',
      recoverable: true,
    },
    VAD_WAIT_TIMEOUT: {
      message: '発話が検出されなかったため、自動で待機を終了しました。',
      actionableHint:
        '入力欄のマイクボタンを押してから話し始めてください。',
      recoverable: true,
    },
    TAB_NAVIGATED: {
      message: 'ページの移動を検知したため、録音・認識セッションを中断しました。',
      actionableHint: '移動先のページで入力欄を選択し直してから再開してください。',
      recoverable: true,
    },
    INVALID_MESSAGE: {
      message: '不正な拡張機能メッセージを検出したため処理を拒否しました。',
      actionableHint: 'ページを再読み込みしてからお試しください。',
      recoverable: true,
    },
    INTERNAL_ERROR: {
      message: '予期しない内部エラーが発生しました。',
      actionableHint: '再試行するか、設定画面の診断ログを確認してください。',
      recoverable: true,
    },
  };

  const base = catalog[code];
  return {
    code,
    message: detail ? `${base.message} (${detail})` : base.message,
    actionableHint: base.actionableHint,
    recoverable: base.recoverable,
    openOptions: base.openOptions,
  };
}
