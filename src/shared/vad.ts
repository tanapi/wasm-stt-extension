import { computeRawRms, zeroOutAudioChunks } from './audio.js';

export interface VadConfig {
  readonly enabled: boolean;
  /** 生 RMS の発話検出しきい値（既定 0.016 ≒ -36 dBFS） */
  readonly rmsThreshold: number;
  /** 録音継続用のヒステリシス倍率（発話開始後はこの倍率を掛けたしきい値で継続判定） */
  readonly sustainThresholdRatio: number;
  /** しきい値超過がこの時間累積したら発話開始とみなす (ms) */
  readonly speechStartMs: number;
  /** 発話開始判定中に許容する瞬間的な無音ギャップ (ms 未満ならカウントを維持) */
  readonly speechStartGapToleranceMs: number;
  /** 瞬間的な打鍵音・タッチパッド音を除外するための最小実質発話時間 (ms) */
  readonly minSpeechDurationMs: number;
  /** 発話中にしきい値未満がこの時間連続したら自動停止する (ms) */
  readonly silenceStopMs: number;
  /** 発話開始直前の頭切れ防止プリロール保持時間 (ms) */
  readonly preRollMs: number;
  /** 発話が始まらない場合の自動キャンセル時間 (ms) */
  readonly waitTimeoutMs: number;
  /** 自動停止時に語尾の不自然な切断を防ぐため残す末尾無音時間 (ms) */
  readonly trailingSilenceKeepMs: number;
}

export const DEFAULT_VAD_CONFIG: VadConfig = {
  enabled: true,
  rmsThreshold: 0.016,
  sustainThresholdRatio: 0.65,
  speechStartMs: 180,
  speechStartGapToleranceMs: 90,
  minSpeechDurationMs: 220,
  silenceStopMs: 1500,
  preRollMs: 350,
  waitTimeoutMs: 60000,
  trailingSilenceKeepMs: 250,
};

export type VadState = 'waiting-speech' | 'recording' | 'ended' | 'timed-out';

export type VadFrameEvent =
  | {
      readonly type: 'waiting';
      readonly rawRms: number;
      readonly waitElapsedMs: number;
    }
  | {
      readonly type: 'speech-start';
      readonly rawRms: number;
    }
  | {
      readonly type: 'recording';
      readonly rawRms: number;
      readonly silenceElapsedMs: number;
      readonly silenceProgress: number;
    }
  | {
      readonly type: 'silence-stop';
      readonly rawRms: number;
    }
  | {
      readonly type: 'wait-timeout';
      readonly rawRms: number;
    };

/**
 * オンメモリ音声区間検出 (VAD) ステートマシン。
 * - 待機中はプリロール長を超える古いチャンクを即ゼロ埋め破棄
 * - 発話開始検知でプリロールを引き継ぎ録音開始
 * - 発話中の無音連続で自動終了し、末尾の余分な無音をトリミング
 */
export class VadDetector {
  private config: VadConfig;
  private state: VadState;
  private preRollChunks: Array<{ samples: Float32Array; durationMs: number }> = [];
  private preRollDurationMs = 0;
  private recordedChunks: Array<{ samples: Float32Array; durationMs: number }> = [];
  private speechConsecutiveMs = 0;
  private speechStartGapMs = 0;
  private silenceConsecutiveMs = 0;
  private waitElapsedMs = 0;
  private waitTimeoutPaused = false;
  private recordedSpeechMs = 0;

  constructor(config: Partial<VadConfig> = {}, initialState?: VadState) {
    this.config = { ...DEFAULT_VAD_CONFIG, ...config };
    this.state =
      initialState ?? (this.config.enabled ? 'waiting-speech' : 'recording');
  }

  getState(): VadState {
    return this.state;
  }

  getConfig(): VadConfig {
    return this.config;
  }

  /**
   * プリロールや無音を除いた実質の発話時間が、衝撃音除外しきい値を超えているか判定する
   */
  hasEnoughSpeech(): boolean {
    return this.recordedSpeechMs >= this.config.minSpeechDurationMs;
  }

  getRecordedSpeechMs(): number {
    return Math.round(this.recordedSpeechMs);
  }

  /**
   * 録音中に無音自動停止の有効/無効やパラメータを動的に切り替える
   */
  updateConfig(patch: Partial<VadConfig>): void {
    this.config = { ...this.config, ...patch };
    if (!this.config.enabled) {
      this.silenceConsecutiveMs = 0;
    }
  }

  /**
   * PCM チャンクを投入して VAD 状態を更新する。
   * 渡された samples は内部コピーまたは所有されるため、呼び出し側で再利用しないこと。
   */
  pushFrame(samples: Float32Array, sampleRate: number): VadFrameEvent {
    const durationMs =
      sampleRate > 0 ? (samples.length / sampleRate) * 1000 : 0;
    const rawRms = computeRawRms(samples);
    const isStartVoice = rawRms >= this.config.rmsThreshold;
    const sustainThreshold = this.config.rmsThreshold * this.config.sustainThresholdRatio;
    const isSustainVoice = rawRms >= sustainThreshold;

    if (this.state === 'waiting-speech') {
      if (!this.waitTimeoutPaused) {
        this.waitElapsedMs += durationMs;
      }

      // プリロールに追加し、超過分の古いフレームは即座にゼロ埋め解放
      this.preRollChunks.push({ samples, durationMs });
      this.preRollDurationMs += durationMs;
      const maxPreRollWindowMs =
        this.config.preRollMs +
        this.config.speechStartMs +
        this.config.speechStartGapToleranceMs;
      while (
        this.preRollChunks.length > 1 &&
        this.preRollDurationMs > maxPreRollWindowMs
      ) {
        const oldest = this.preRollChunks.shift();
        if (oldest) {
          this.preRollDurationMs -= oldest.durationMs;
          oldest.samples.fill(0);
        }
      }

      if (isStartVoice) {
        this.speechConsecutiveMs += durationMs;
        this.speechStartGapMs = 0;
        if (this.speechConsecutiveMs >= this.config.speechStartMs) {
          // 発話開始確定: プリロールをそのまま録音バッファの先頭へ移譲
          this.state = 'recording';
          this.recordedChunks = this.preRollChunks;
          this.preRollChunks = [];
          this.preRollDurationMs = 0;
          this.recordedSpeechMs = this.speechConsecutiveMs;
          this.speechStartGapMs = 0;
          this.silenceConsecutiveMs = 0;
          return { type: 'speech-start', rawRms };
        }
      } else if (this.speechConsecutiveMs > 0) {
        // 促音や無声子音による短い谷間は許容し、一定時間以上途切れたらリセット
        this.speechStartGapMs += durationMs;
        if (this.speechStartGapMs >= this.config.speechStartGapToleranceMs) {
          this.speechConsecutiveMs = 0;
          this.speechStartGapMs = 0;
        }
      }

      if (!this.waitTimeoutPaused && this.waitElapsedMs >= this.config.waitTimeoutMs) {
        this.state = 'timed-out';
        this.clearBuffers();
        return { type: 'wait-timeout', rawRms };
      }

      return {
        type: 'waiting',
        rawRms,
        waitElapsedMs: Math.round(this.waitElapsedMs),
      };
    }

    if (this.state === 'recording') {
      this.recordedChunks.push({ samples, durationMs });

      if (!this.config.enabled) {
        return {
          type: 'recording',
          rawRms,
          silenceElapsedMs: 0,
          silenceProgress: 0,
        };
      }

      if (isSustainVoice) {
        this.recordedSpeechMs += durationMs;
        this.silenceConsecutiveMs = 0;
        return {
          type: 'recording',
          rawRms,
          silenceElapsedMs: 0,
          silenceProgress: 0,
        };
      }

      this.silenceConsecutiveMs += durationMs;
      const silenceProgress = Math.min(
        1,
        this.config.silenceStopMs > 0
          ? this.silenceConsecutiveMs / this.config.silenceStopMs
          : 1,
      );

      if (
        this.recordedSpeechMs > 0 &&
        this.silenceConsecutiveMs >= this.config.silenceStopMs
      ) {
        this.state = 'ended';
        return { type: 'silence-stop', rawRms };
      }

      return {
        type: 'recording',
        rawRms,
        silenceElapsedMs: Math.round(this.silenceConsecutiveMs),
        silenceProgress,
      };
    }

    // すでに終了状態なら受け取ったフレームは即ゼロ埋め破棄
    samples.fill(0);
    return {
      type: this.state === 'timed-out' ? 'wait-timeout' : 'silence-stop',
      rawRms,
    };
  }

  /**
   * 蓄積済み録音チャンクを取り出し、末尾の余分な無音をトリミングする。
   * 呼び出し後、内部参照はクリアされる（切り捨て分はゼロ埋め済み）。
   */
  drainRecordedChunks(trimTrailingSilence: boolean): Float32Array[] {
    if (trimTrailingSilence && this.silenceConsecutiveMs > this.config.trailingSilenceKeepMs) {
      let removableMs =
        this.silenceConsecutiveMs - this.config.trailingSilenceKeepMs;
      while (this.recordedChunks.length > 1 && removableMs > 0) {
        const last = this.recordedChunks[this.recordedChunks.length - 1]!;
        if (last.durationMs <= removableMs) {
          this.recordedChunks.pop();
          removableMs -= last.durationMs;
          last.samples.fill(0);
        } else {
          break;
        }
      }
    }

    const result = this.recordedChunks.map((c) => c.samples);
    this.recordedChunks = [];
    this.clearPreRoll();
    return result;
  }

  /**
   * Worker での文字起こし実行中など、無発話タイムアウトを一時停止/再開する
   */
  setWaitTimeoutPaused(paused: boolean): void {
    this.waitTimeoutPaused = paused;
  }

  /**
   * 文字起こし完了直後など、待機タイムアウト計測を 0 からやり直す
   */
  resetWaitTimer(): void {
    this.waitElapsedMs = 0;
  }

  /**
   * 連続 VAD セッション向けに、AudioContext を維持したまま次の発話待機状態へリセットする
   */
  resetToWaiting(): void {
    this.clearBuffers();
    this.state = this.config.enabled ? 'waiting-speech' : 'recording';
    this.speechConsecutiveMs = 0;
    this.speechStartGapMs = 0;
    this.silenceConsecutiveMs = 0;
    this.waitElapsedMs = 0;
    this.recordedSpeechMs = 0;
  }

  dispose(): void {
    this.clearBuffers();
  }

  private clearPreRoll(): void {
    const raw = this.preRollChunks.map((c) => c.samples);
    zeroOutAudioChunks(raw);
    this.preRollChunks = [];
    this.preRollDurationMs = 0;
  }

  private clearBuffers(): void {
    this.clearPreRoll();
    const raw = this.recordedChunks.map((c) => c.samples);
    zeroOutAudioChunks(raw);
    this.recordedChunks = [];
  }
}
