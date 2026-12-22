/**
 * wasm-stt-extension AudioWorkletProcessor (MV3 ローカル同梱)
 * 128 サンプル単位の入力を 2048 サンプル (約43ms @ 48kHz) ごとに集約し、
 * Transferable Float32Array として Offscreen Document へ送信する。
 * 停止指示を受けたら内部バッファを即座にゼロ埋め解放する。
 */
const CHUNK_SIZE = 2048;

class WasmSttPcmProcessor extends AudioWorkletProcessor {
  constructor() {
    super();
    this.active = true;
    this.buffer = new Float32Array(CHUNK_SIZE);
    this.offset = 0;

    this.port.onmessage = (event) => {
      if (event.data && event.data.type === 'stop') {
        this.active = false;
        this.buffer.fill(0);
        this.offset = 0;
      }
    };
  }

  process(inputs) {
    if (!this.active) {
      return false;
    }

    const input = inputs[0];
    if (!input || input.length === 0) {
      return true;
    }
    const channelData = input[0];
    if (!channelData || channelData.length === 0) {
      return true;
    }

    let readIndex = 0;
    while (readIndex < channelData.length) {
      const remaining = CHUNK_SIZE - this.offset;
      const toCopy = Math.min(remaining, channelData.length - readIndex);
      this.buffer.set(
        channelData.subarray(readIndex, readIndex + toCopy),
        this.offset,
      );
      this.offset += toCopy;
      readIndex += toCopy;

      if (this.offset >= CHUNK_SIZE) {
        const out = this.buffer;
        this.buffer = new Float32Array(CHUNK_SIZE);
        this.offset = 0;
        this.port.postMessage(out, [out.buffer]);
      }
    }

    return true;
  }
}

registerProcessor('wasm-stt-pcm-processor', WasmSttPcmProcessor);
