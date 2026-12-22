import { describe, expect, it } from 'vitest';
import { VadDetector } from '../src/shared/vad.js';

const SAMPLE_RATE = 16000;
const FRAME_MS = 100; // 1600 samples = 100ms
const FRAME_SAMPLES = (SAMPLE_RATE * FRAME_MS) / 1000;

function makeFrame(amplitude: number): Float32Array {
  const arr = new Float32Array(FRAME_SAMPLES);
  arr.fill(amplitude);
  return arr;
}

describe('VadDetector (音声区間検出ステートマシン)', () => {
  it('無音待機中はプリロール長を超える古いフレームを即座にゼロ埋め破棄する', () => {
    const vad = new VadDetector({
      enabled: true,
      rmsThreshold: 0.025,
      speechStartMs: 150,
      preRollMs: 300,
      waitTimeoutMs: 5000,
    });

    const firstFrame = makeFrame(0.005);
    expect(vad.pushFrame(firstFrame, SAMPLE_RATE).type).toBe('waiting');

    // さらに 5 フレーム (500ms) の無音を流してプリロール上限 (300 + 150 = 450ms) を超えさせる
    for (let i = 0; i < 5; i++) {
      expect(vad.pushFrame(makeFrame(0.005), SAMPLE_RATE).type).toBe('waiting');
    }

    expect(vad.getState()).toBe('waiting-speech');
    // 押し出された最初のフレームはゼロクリア済みであること
    expect(firstFrame[0]).toBe(0);
    expect(firstFrame[FRAME_SAMPLES - 1]).toBe(0);
  });

  it('発話開始を検知するとプリロールを含めて録音状態へ遷移し、無音連続で自動停止・末尾トリミングする', () => {
    const vad = new VadDetector({
      enabled: true,
      rmsThreshold: 0.025,
      speechStartMs: 200,
      silenceStopMs: 600,
      preRollMs: 200,
      trailingSilenceKeepMs: 200,
      waitTimeoutMs: 5000,
    });

    // 200ms プリロール (小音)
    expect(vad.pushFrame(makeFrame(0.01), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.01), SAMPLE_RATE).type).toBe('waiting');

    // 100ms 発話 (まだ speechStartMs=200ms 未達)
    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('waiting');
    // 200ms 発話到達 -> speech-start
    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('speech-start');
    expect(vad.getState()).toBe('recording');

    // 発話継続 200ms
    expect(vad.pushFrame(makeFrame(0.12), SAMPLE_RATE).type).toBe('recording');
    expect(vad.pushFrame(makeFrame(0.08), SAMPLE_RATE).type).toBe('recording');

    // 短い間 (200ms 無音) のあとに再発話 -> 途中で止まらない
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('recording');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('recording');
    const resumed = vad.pushFrame(makeFrame(0.09), SAMPLE_RATE);
    expect(resumed.type).toBe('recording');
    if (resumed.type === 'recording') {
      expect(resumed.silenceElapsedMs).toBe(0);
    }

    // 600ms 連続無音 -> 6フレーム目で silence-stop
    const trailingFrames: Float32Array[] = [];
    for (let i = 0; i < 5; i++) {
      const f = makeFrame(0.001);
      trailingFrames.push(f);
      expect(vad.pushFrame(f, SAMPLE_RATE).type).toBe('recording');
    }
    const finalSilence = makeFrame(0.001);
    trailingFrames.push(finalSilence);
    expect(vad.pushFrame(finalSilence, SAMPLE_RATE).type).toBe('silence-stop');
    expect(vad.getState()).toBe('ended');

    // 末尾無音 600ms のうち 400ms 分 (4フレーム) がトリミング＆ゼロ埋めされ、200ms 分は残る
    const drained = vad.drainRecordedChunks(true);
    // プリロール2 + 発話開始2 + 継続2 + 短い間2 + 再発話1 + 残存末尾無音2 = 11 フレーム
    expect(drained.length).toBe(11);
    expect(finalSilence[0]).toBe(0);
  });

  it('発話がないまま待機タイムアウトに達すると wait-timeout を発火しバッファをゼロクリアする', () => {
    const vad = new VadDetector({
      enabled: true,
      rmsThreshold: 0.025,
      waitTimeoutMs: 500,
    });

    const frames: Float32Array[] = [];
    for (let i = 0; i < 4; i++) {
      const f = makeFrame(0.005);
      frames.push(f);
      expect(vad.pushFrame(f, SAMPLE_RATE).type).toBe('waiting');
    }

    const last = makeFrame(0.005);
    frames.push(last);
    expect(vad.pushFrame(last, SAMPLE_RATE).type).toBe('wait-timeout');
    expect(vad.getState()).toBe('timed-out');

    // 全フレームがゼロ埋めされていること
    for (const f of frames) {
      expect(f[0]).toBe(0);
    }
  });

  it('録音中に VAD を OFF へ切り替えると無音が続いても自動停止しない', () => {
    const vad = new VadDetector(
      {
        enabled: true,
        rmsThreshold: 0.025,
        silenceStopMs: 300,
      },
      'recording',
    );

    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('recording');
    vad.updateConfig({ enabled: false });

    for (let i = 0; i < 10; i++) {
      const ev = vad.pushFrame(makeFrame(0.0), SAMPLE_RATE);
      expect(ev.type).toBe('recording');
    }
    expect(vad.getState()).toBe('recording');
    vad.dispose();
  });

  it('resetToWaiting() により複数ターンの発話→無音停止を連続して繰り返せる', () => {
    const vad = new VadDetector({
      enabled: true,
      rmsThreshold: 0.025,
      speechStartMs: 200,
      silenceStopMs: 300,
      preRollMs: 100,
      trailingSilenceKeepMs: 100,
      waitTimeoutMs: 2000,
    });

    // ターン1: 発話 → 無音停止
    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('speech-start');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('recording');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('recording');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('silence-stop');

    const turn1 = vad.drainRecordedChunks(true);
    expect(turn1.length).toBeGreaterThan(0);

    // 待機へリセットしてターン2を連続受付
    vad.resetToWaiting();
    expect(vad.getState()).toBe('waiting-speech');

    expect(vad.pushFrame(makeFrame(0.002), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.15), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.15), SAMPLE_RATE).type).toBe('speech-start');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('recording');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('recording');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('silence-stop');

    const turn2 = vad.drainRecordedChunks(true);
    expect(turn2.length).toBeGreaterThan(0);
    vad.dispose();
  });

  it('推論中 (setWaitTimeoutPaused(true)) は無発話タイムアウトせず、完了後のリセットから次発話を検知できる', () => {
    const vad = new VadDetector({
      enabled: true,
      rmsThreshold: 0.025,
      speechStartMs: 200,
      silenceStopMs: 300,
      waitTimeoutMs: 400,
    });

    vad.setWaitTimeoutPaused(true);
    // タイムアウト 400ms を大きく超える 1000ms の無音を流してもタイムアウトしない
    for (let i = 0; i < 10; i++) {
      expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('waiting');
    }
    expect(vad.getState()).toBe('waiting-speech');

    // 推論完了後にタイマーをリセットして再開すると、次の発話が正常に開始できる
    vad.resetWaitTimer();
    vad.setWaitTimeoutPaused(false);
    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.1), SAMPLE_RATE).type).toBe('speech-start');
    expect(vad.getState()).toBe('recording');
    vad.dispose();
  });

  it('タッチパッドや打鍵の瞬間的な衝撃音 (100ms) では録音開始せず、短すぎる発話も hasEnoughSpeech() で弾く', () => {
    // 既定設定: speechStartMs=180ms, minSpeechDurationMs=220ms
    const vad = new VadDetector();

    // 100ms の単発衝撃音 -> 録音開始しない
    expect(vad.pushFrame(makeFrame(0.2), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.001), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.getState()).toBe('waiting-speech');

    // 200ms でギリギリ録音開始しても minSpeechDurationMs (220ms) 未満なら hasEnoughSpeech() は false
    expect(vad.pushFrame(makeFrame(0.2), SAMPLE_RATE).type).toBe('waiting');
    expect(vad.pushFrame(makeFrame(0.2), SAMPLE_RATE).type).toBe('speech-start');
    expect(vad.hasEnoughSpeech()).toBe(false);

    // さらに 100ms 発話が続いて合計 300ms になれば hasEnoughSpeech() は true
    expect(vad.pushFrame(makeFrame(0.2), SAMPLE_RATE).type).toBe('recording');
    expect(vad.hasEnoughSpeech()).toBe(true);
    vad.dispose();
  });

  it('発話頭の短い谷間（促音・無声子音）や録音中の声量低下でも途切れず反応する', () => {
    // 実機相当: 48kHz / 2048 サンプル (約 42.7ms/フレーム)
    const sr48k = 48000;
    const make48kFrame = (amplitude: number): Float32Array => {
      const arr = new Float32Array(2048);
      arr.fill(amplitude);
      return arr;
    };

    const vad = new VadDetector();

    // 発話頭 2フレーム -> 促音/無声子音 1フレーム (42.7ms < 90ms) -> 発話 3フレームで開始確定
    expect(vad.pushFrame(make48kFrame(0.025), sr48k).type).toBe('waiting');
    expect(vad.pushFrame(make48kFrame(0.022), sr48k).type).toBe('waiting');
    expect(vad.pushFrame(make48kFrame(0.005), sr48k).type).toBe('waiting');
    expect(vad.pushFrame(make48kFrame(0.02), sr48k).type).toBe('waiting');
    expect(vad.pushFrame(make48kFrame(0.02), sr48k).type).toBe('waiting');
    expect(vad.pushFrame(make48kFrame(0.02), sr48k).type).toBe('speech-start');
    expect(vad.getState()).toBe('recording');

    // 録音中に開始しきい値 (0.016) 未満・継続しきい値 (0.0104) 以上の落ち着いた声量でも無音扱いにならない
    const sustained = vad.pushFrame(make48kFrame(0.012), sr48k);
    expect(sustained.type).toBe('recording');
    if (sustained.type === 'recording') {
      expect(sustained.silenceElapsedMs).toBe(0);
    }
    expect(vad.hasEnoughSpeech()).toBe(true);
    vad.dispose();
  });
});
