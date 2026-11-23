const MISSING_CONTENT_LENGTH =
  'Unable to determine content-length from response headers. Will expand buffer when needed.';

// ONNX Runtime の WASM はネイティブの警告も stderr（console.error）に出力する。
const ANSI_COLOR = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const NODE_ASSIGNMENT_WARNING =
  /^(?:\d{4}-\d{2}-\d{2} [\d:.]+ )?\[W:onnxruntime:[^,\r\n]*, session_state\.cc:\d+ VerifyEachNodeIsAssignedToAnEp\] ([^\r\n]+)$/;

function isExpectedOnnxWarning(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const message = NODE_ASSIGNMENT_WARNING.exec(value.replace(ANSI_COLOR, '').trim())?.[1];
  return message?.startsWith('Some nodes were not assigned to the preferred execution providers') === true ||
    message === 'Rerunning with verbose output on a non-minimal build will show node assignments.';
}

/** Dedicated Worker 内で、ダウンロードと ONNX 初期化の既知の警告だけを除外する。 */
export function filterSttWorkerLogs(logger: Pick<Console, 'warn' | 'error'>): void {
  const warn = logger.warn.bind(logger);
  const error = logger.error.bind(logger);

  logger.warn = (...args: unknown[]) => {
    if (args.length === 1 && args[0] === MISSING_CONTENT_LENGTH) return;
    warn(...args);
  };

  logger.error = (...args: unknown[]) => {
    if (args.length === 1 && isExpectedOnnxWarning(args[0])) return;
    error(...args);
  };
}
