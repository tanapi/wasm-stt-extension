import { describe, expect, it } from 'vitest';
import { extractStopVoiceCommand, filterWhisperArtifacts } from '../src/shared/transcript-filter.js';

describe('Whisper 非音声イベント・ハルシネーションフィルタ (filterWhisperArtifacts)', () => {
  it('タッチパッド音や環境音由来の括弧付き非音声イベントを破棄して空文字を返す', () => {
    const noiseCases = [
      '(パンッ)',
      '(音楽)',
      '(笑)',
      '（拍手）',
      '[音楽]',
      '♪',
      '♪♪',
      '(カチッ)',
      '(ドアの音)',
      '(ため息)',
      '(無音)',
      '(クリック音)',
      '*laughter*',
      '(パンッ) (音楽)',
      '。',
      '...',
    ];

    for (const sample of noiseCases) {
      expect(filterWhisperArtifacts(sample), `sample=${sample}`).toBe('');
    }
  });

  it('動画字幕由来の定番無音ハルシネーション単体を破棄する', () => {
    expect(filterWhisperArtifacts('ご視聴ありがとうございました。')).toBe('');
    expect(filterWhisperArtifacts('チャンネル登録よろしくお願いします！')).toBe('');
    expect(filterWhisperArtifacts('Thank you for watching.')).toBe('');
  });

  it('業務発話内の意味ある括弧や通常の発話は誤って削除しない', () => {
    expect(
      filterWhisperArtifacts('Next.js(React)の実務経験について確認します。'),
    ).toBe('Next.js(React)の実務経験について確認します。');

    expect(
      filterWhisperArtifacts('株式会社クラウドフォージ(仮)との面談日程です。'),
    ).toBe('株式会社クラウドフォージ(仮)との面談日程です。');

    // 業務で普通に使う挨拶は消さない
    expect(filterWhisperArtifacts('お疲れ様でした。')).toBe('お疲れ様でした。');
    expect(filterWhisperArtifacts('ありがとうございました。')).toBe(
      'ありがとうございました。',
    );
  });

  it('通常の発話に混ざった非音声タグだけを除去し本文を残す', () => {
    expect(
      filterWhisperArtifacts('(パンッ) お世話になっております。 (音楽)'),
    ).toBe('お世話になっております。');
  });
});


describe('音声コマンド終了判定', () => {
  it('単独の終了発話と認識ゆれを検出して本文を空にする', () => {
    for (const phrase of ['マイクオフ', 'マイク・オフ。', 'マイクをOFF！', 'まいくおふ', 'mic off.']) {
      expect(extractStopVoiceCommand(phrase)).toEqual({ triggered: true, remainingText: '' });
    }
  });

  it('文末のコマンドだけを除き、直前の発話を残す', () => {
    expect(extractStopVoiceCommand('次は横浜です。マイクオフ。')).toEqual({
      triggered: true,
      remainingText: '次は横浜です。',
    });
    const text = 'マイクオフの使い方を確認します。';
    expect(extractStopVoiceCommand(text)).toEqual({ triggered: false, remainingText: text });
  });
});
