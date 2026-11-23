/// <reference lib="webworker" />

import { env, pipeline, type AutomaticSpeechRecognitionPipeline } from '@huggingface/transformers';
import { zeroOutAudioBuffer } from '../shared/audio.js';
import { MODEL_PROFILES, createErrorInfo, resolveModelExecution } from '../shared/constants.js';
import { extractStopVoiceCommand, filterWhisperArtifacts } from '../shared/transcript-filter.js';
import type { ExtensionErrorInfo, ModelDownloadProgress, ModelProfile, ModelProfileId, ModelSelection } from '../shared/types.js';
import { filterSttWorkerLogs } from './logging.js';

const TRANSFORMERS_CACHE = 'transformers-cache';

type WorkerJob =
  | { readonly type: 'CLEAR_CACHE'; readonly requestId: string }
  | {
      readonly type: 'PRELOAD_MODEL' | 'WARMUP_IF_CACHED';
      readonly requestId: string;
      readonly profileId: ModelSelection;
    }
  | {
      readonly type: 'TRANSCRIBE';
      readonly requestId: string;
      readonly sessionId: string;
      readonly pcm: Float32Array;
      readonly profileId: ModelSelection;
    };

type WorkerRequest = WorkerJob | { readonly type: 'CANCEL_TRANSCRIPTION'; readonly sessionId: string };

let loadedModel: {
  readonly profileId: ModelProfileId;
  readonly device: 'wasm' | 'webgpu';
  readonly recognizer: AutomaticSpeechRecognitionPipeline;
} | null = null;
let queue: Promise<void> = Promise.resolve();
const transcriptions = new Map<string, Extract<WorkerJob, { type: 'TRANSCRIBE' }>>();

filterSttWorkerLogs(console);

env.allowLocalModels = false;
env.allowRemoteModels = true;
env.useBrowserCache = true;
if (env.backends?.onnx?.wasm) {
  env.backends.onnx.wasm.wasmPaths = new URL('../ort/', self.location.href).href;
  env.backends.onnx.wasm.numThreads = 1;
}

let webgpuAvailability: Promise<boolean> | undefined;

async function probeWebGpu(): Promise<boolean> {
  try {
    const gpu = (navigator as Navigator & {
      gpu?: { requestAdapter(): Promise<object | null> };
    }).gpu;
    return Boolean(await gpu?.requestAdapter());
  } catch {
    return false;
  }
}

function getModelFiles(profile: ModelProfile): readonly string[] {
  const encoderSuffix = profile.dtype.encoder_model === 'q8' ? 'quantized' : 'q4';
  return [
    'config.json',
    'tokenizer.json',
    'tokenizer_config.json',
    'preprocessor_config.json',
    `onnx/encoder_model_${encoderSuffix}.onnx`,
    'onnx/decoder_model_merged_q4.onnx',
  ];
}

async function hasCachedModel(profile: ModelProfile): Promise<boolean> {
  if (typeof caches === 'undefined') return false;
  try {
    const baseUrl = `https://huggingface.co/${profile.modelId}/resolve/${profile.revision}/`;
    const urls = new Set((await (await caches.open(TRANSFORMERS_CACHE)).keys()).map(({ url }) => url));
    return getModelFiles(profile).every((file) => urls.has(baseUrl + file));
  } catch {
    return false;
  }
}

async function unloadModel(): Promise<void> {
  const previous = loadedModel;
  loadedModel = null;
  await previous?.recognizer.dispose();
}

function postProgress(
  job: WorkerJob,
  stage: 'loading-model' | 'transcribing',
  message: string,
  details?: ModelDownloadProgress,
): void {
  if (job.type === 'WARMUP_IF_CACHED') return;
  if (job.type === 'TRANSCRIBE' && !transcriptions.has(job.requestId)) return;
  self.postMessage({
    type: 'PROGRESS',
    requestId: job.requestId,
    sessionId: job.type === 'TRANSCRIBE' ? job.sessionId : undefined,
    stage,
    message,
    ...details,
  });
}

async function ensureModel(
  profile: ModelProfile,
  device: 'wasm' | 'webgpu',
  job: WorkerJob,
  cached: boolean,
): Promise<AutomaticSpeechRecognitionPipeline> {
  if (loadedModel?.profileId === profile.id && loadedModel.device === device) return loadedModel.recognizer;
  postProgress(job, 'loading-model', `${profile.label} を準備しています…`, job.type === 'PRELOAD_MODEL'
    ? { resetFiles: true, expectedFiles: getModelFiles(profile) }
    : undefined);
  if (!cached && !navigator.onLine) throw createErrorInfo('MODEL_OFFLINE_NOT_CACHED');

  await unloadModel();
  const loadedByFile = new Map<string, number>();
  try {
    const recognizer = await pipeline('automatic-speech-recognition', profile.modelId, {
      revision: profile.revision,
      device,
      dtype: profile.dtype,
      progress_callback: (info) => {
        if (info.status === 'progress') {
          // Content-Length がない場合、ライブラリは各チャンクで loaded と total を同じ値にする。
          if (job.type === 'PRELOAD_MODEL') loadedByFile.set(info.file, info.loaded);
          const hasTotal = info.loaded < info.total;
          const progressPercent = Math.round(info.progress);
          postProgress(job, 'loading-model', `${info.file} を取得中 (${progressPercent}%)`, {
            file: info.file,
            progressPercent: job.type !== 'PRELOAD_MODEL' || hasTotal ? progressPercent : undefined,
            loadedBytes: info.loaded,
            totalBytes: hasTotal ? info.total : undefined,
          });
        } else if (job.type === 'PRELOAD_MODEL' && info.status === 'download') {
          postProgress(job, 'loading-model', `${info.file} を取得中…`, { file: info.file });
        } else if (job.type === 'PRELOAD_MODEL' && info.status === 'done') {
          const size = loadedByFile.get(info.file);
          postProgress(job, 'loading-model', `${info.file} の取得が完了しました。`, {
            file: info.file,
            fileDone: true,
            loadedBytes: size,
            totalBytes: size,
          });
        }
      },
    });
    loadedModel = { profileId: profile.id, device, recognizer };
    return recognizer;
  } catch (err) {
    throw classifyError(err, cached ? 'INFERENCE_FAILED' : 'MODEL_DOWNLOAD_FAILED');
  }
}

function classifyError(
  err: unknown,
  fallback: 'INFERENCE_FAILED' | 'MODEL_DOWNLOAD_FAILED',
): ExtensionErrorInfo {
  if (typeof err === 'object' && err !== null && 'code' in err && 'actionableHint' in err) {
    return err as ExtensionErrorInfo;
  }
  const detail = err instanceof Error ? err.message : String(err);
  if (/out of memory|\boom\b|allocation failed/i.test(detail)) {
    return createErrorInfo('MEMORY_PRESSURE');
  }
  if (/webgpu|gpuadapter|gpudevice|no available backend/i.test(detail)) {
    return createErrorInfo('WEBGPU_UNAVAILABLE');
  }
  return createErrorInfo(fallback);
}

async function run(job: WorkerJob): Promise<void> {
  const { requestId } = job;
  try {
    if (job.type === 'CLEAR_CACHE') {
      await unloadModel();
      await caches.delete(TRANSFORMERS_CACHE);
      self.postMessage({ type: 'CLEAR_CACHE_RESULT', requestId });
      return;
    }
    if (job.type === 'TRANSCRIBE' && !transcriptions.has(requestId)) return;

    const webgpuAvailable = job.profileId !== 'whisper-base-wasm' &&
      await (webgpuAvailability ??= probeWebGpu());
    const execution = resolveModelExecution(job.profileId, webgpuAvailable);
    try {
      await runWithModel(job, execution);
    } catch (err) {
      const error = classifyError(err, 'INFERENCE_FAILED');
      const fallback = resolveModelExecution(job.profileId, false);
      if (execution.device !== 'webgpu' || fallback.profileId === execution.profileId ||
        (error.code !== 'WEBGPU_UNAVAILABLE' && error.code !== 'MEMORY_PRESSURE')) {
        throw error;
      }

      webgpuAvailability = Promise.resolve(false);
      await runWithModel(job, fallback);
    }
  } catch (err) {
    if (job.type !== 'TRANSCRIBE' || transcriptions.has(requestId)) {
      self.postMessage({ type: 'ERROR', requestId, error: classifyError(err, 'INFERENCE_FAILED') });
    }
  } finally {
    if (job.type === 'TRANSCRIBE') {
      zeroOutAudioBuffer(job.pcm);
      transcriptions.delete(requestId);
    }
  }
}

async function runWithModel(
  job: Exclude<WorkerJob, { type: 'CLEAR_CACHE' }>,
  { profileId, device }: ReturnType<typeof resolveModelExecution>,
): Promise<void> {
  const { requestId } = job;
  if (job.type === 'TRANSCRIBE' && !transcriptions.has(requestId)) return;

  const profile = MODEL_PROFILES[profileId];
  const cached = loadedModel?.profileId === profile.id || await hasCachedModel(profile);
  if (job.type === 'WARMUP_IF_CACHED' && !cached) {
    self.postMessage({ type: 'WARMUP_DONE', requestId });
    return;
  }

  if (job.type === 'TRANSCRIBE' && !transcriptions.has(requestId)) return;
  const recognizer = await ensureModel(profile, device, job, cached);
  if (job.type !== 'TRANSCRIBE') {
    self.postMessage({
      type: job.type === 'PRELOAD_MODEL' ? 'PRELOAD_DONE' : 'WARMUP_DONE',
      requestId,
      profileId,
      device,
    });
    return;
  }

  if (!transcriptions.has(requestId)) return;
  postProgress(job, 'transcribing', `${profile.label} で文字起こし中…`);
  const output = await recognizer(job.pcm, {
    language: 'japanese',
    task: 'transcribe',
    chunk_length_s: 30,
    stride_length_s: 5,
    return_timestamps: false,
  });
  if (!transcriptions.has(requestId)) return;

  const text = Array.isArray(output) ? output.map((item) => item.text).join('') : output.text;
  const command = extractStopVoiceCommand(filterWhisperArtifacts(text));
  self.postMessage({
    type: 'TRANSCRIBE_RESULT',
    requestId,
    result: { text: command.remainingText, stopCommandTriggered: command.triggered },
  });
}

self.onmessage = ({ data }: MessageEvent<WorkerRequest>) => {
  if (data.type === 'CANCEL_TRANSCRIPTION') {
    for (const [id, job] of transcriptions) {
      if (job.sessionId === data.sessionId) {
        zeroOutAudioBuffer(job.pcm);
        transcriptions.delete(id);
      }
    }
    return;
  }
  if (data.type === 'TRANSCRIBE') transcriptions.set(data.requestId, data);
  queue = queue.then(() => run(data));
};
