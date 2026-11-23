import { describe, expect, it, vi } from 'vitest';
import { filterSttWorkerLogs } from '../src/workers/logging.js';

const missingContentLength =
  'Unable to determine content-length from response headers. Will expand buffer when needed.';

const onnxPrefix = '2026-11-23 01:42:17.935100 [W:onnxruntime:, session_state.cc:1280 VerifyEachNodeIsAssignedToAnEp] ';
const nodeAssignment = `${onnxPrefix}Some nodes were not assigned to the preferred execution providers.`;
const verboseHint = `${onnxPrefix}Rerunning with verbose output on a non-minimal build will show node assignments.`;

describe('STT Worker のログ', () => {
  it('Content-Length と ONNX のノード割り当てに関する既知の警告を抑える', () => {
    const warn = vi.fn();
    const error = vi.fn();
    const logger = { warn, error };
    filterSttWorkerLogs(logger);

    logger.warn(missingContentLength);
    logger.error(`\u001b[0;93m${nodeAssignment}\u001b[m`);
    logger.error(verboseHint);

    expect(warn).not.toHaveBeenCalled();
    expect(error).not.toHaveBeenCalled();
  });

  it('他の警告と実際のエラーを元の引数のまま出力する', () => {
    const warn = vi.fn();
    const error = vi.fn();
    const logger = { warn, error };
    filterSttWorkerLogs(logger);

    const downloadError = new Error('Download failed');
    const onnxError = nodeAssignment.replace('[W:onnxruntime:', '[E:onnxruntime:');
    logger.warn('Unable to add response to browser cache.', downloadError);
    logger.error(onnxError);
    logger.error(`${onnxPrefix}Unknown warning.`);
    logger.error(downloadError);

    expect(warn).toHaveBeenCalledExactlyOnceWith('Unable to add response to browser cache.', downloadError);
    expect(error.mock.calls).toEqual([[onnxError], [`${onnxPrefix}Unknown warning.`], [downloadError]]);
  });
});
