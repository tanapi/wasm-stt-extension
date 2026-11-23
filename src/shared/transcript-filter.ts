/**
 * Whisper の非音声イベントタグ・無音ハルシネーションを保守的に除去する純粋フィルタ。
 * - 業務発話で使われる通常の括弧書き（例: "(株)", "(仮)", "(React)"）は誤って消さない。
 * - "(パンッ)", "(音楽)", "(笑)", "（拍手）", "[音楽]", "♪" などの効果音・非音声イベントや
 *   動画字幕コーパス由来の定番ハルシネーションのみを除去する。
 */

const NON_SPEECH_WORDS = new Set([
  '音楽',
  'bgm',
  'music',
  '笑',
  '笑い',
  '笑い声',
  '拍手',
  '拍手喝采',
  '歓声',
  'ため息',
  '溜息',
  '息',
  '息遣い',
  '咳',
  '咳払い',
  'くしゃみ',
  '鼻をすする音',
  '鼻をすする',
  '無音',
  '沈黙',
  '雑音',
  'ノイズ',
  '騒音',
  '環境音',
  '生活音',
  '物音',
  '足音',
  'ドアの音',
  'ノック',
  'クリック',
  'クリック音',
  'タップ',
  'タップ音',
  '打鍵音',
  'タイピング',
  'タイピング音',
  'キーボード',
  'チャイム',
  'ブザー',
  'ベル',
  'アラーム',
  'サイレン',
  '着信音',
  '通知音',
  '効果音',
  'se',
  'パン',
  'パンッ',
  'パチ',
  'パチッ',
  'パチパチ',
  'カチ',
  'カチッ',
  'コツ',
  'コツッ',
  'トントン',
  'ドン',
  'ドンッ',
  'バン',
  'バンッ',
  'ボン',
  'ポン',
  'ポンッ',
  'ガサゴソ',
  'ザザッ',
  'ピー',
  'ピッ',
  'プッ',
  'ブッ',
  'ゴホン',
  'ハァ',
  'フッ',
  'applause',
  'laughter',
  'laughing',
  'sigh',
  'cough',
  'silence',
  'blank_audio',
  'inaudible',
  'noise',
  'click',
  'tap',
  'beeping',
  'beep',
]);

/** 全体がこれ単体で返った場合のみ無音ハルシネーションとして破棄するパターン */
const FULL_HALLUCINATION_PATTERNS: readonly RegExp[] = [
  /^ご視聴ありがとうございま(した|す)[。！!.]*$/,
  /^ご覧いただきありがとうございま(した|す)[。！!.]*$/,
  /^チャンネル登録(を)?(よろしく)?お願い(いた)?します[。！!.]*$/,
  /^字幕(作成|制作|提供).*$/,
  /^thank you( very much)? for watching[.!]*$/i,
  /^thanks for watching[.!]*$/i,
  /^please subscribe[.!]*$/i,
  /^mbc\s*ニュース.*$/i,
];

const BRACKETED_SEGMENT_RE = /[(（[【*]([^()（）[\]【】*]{1,30})[)）\]】*]/g;
const MUSIC_NOTES_RE = /[♪♫♬♩]+/g;
const KATAKANA_ONOMATOPOEIA_RE = /^[ァ-ヶーッ]+[!！?？]*$/;
const PUNCTUATION_ONLY_RE = /^[\s、。,.!?！？・\-ー_~〜()（）[\]【】「」『』]+$/;

function isNonSpeechTagContent(inner: string): boolean {
  const cleaned = inner.trim();
  if (!cleaned) return true;
  const lower = cleaned.toLowerCase();
  if (NON_SPEECH_WORDS.has(cleaned) || NON_SPEECH_WORDS.has(lower)) {
    return true;
  }
  // 「〜の音」「〜音」で終わる効果音表記 (例: ドアが閉まる音, マイクの音)
  if (/の音$/.test(cleaned)) {
    return true;
  }
  // 短いカタカナ擬音語のみの括弧表記 (例: (パンッ), (カチッ), (ゴンッ), (カサッ))
  if (cleaned.length <= 6 && KATAKANA_ONOMATOPOEIA_RE.test(cleaned)) {
    return true;
  }
  return false;
}

/**
 * Whisper の生認識結果から非音声イベントタグ・ハルシネーションを取り除く。
 * 実質的な発話内容が残らない場合は空文字 "" を返す。
 */
export function filterWhisperArtifacts(rawText: string): string {
  if (!rawText) return '';

  // 1. 音符記号の除去
  let text = rawText.replace(MUSIC_NOTES_RE, ' ');

  // 2. 括弧付きの非音声イベントタグを選択的に除去（通常の業務括弧は保持）
  text = text.replace(BRACKETED_SEGMENT_RE, (fullMatch, inner: string) => {
    return isNonSpeechTagContent(inner) ? ' ' : fullMatch;
  });

  // 3. 連続空白を整理
  text = text.replace(/\s+/g, ' ').trim();
  if (!text) return '';

  // 4. 句読点・記号のみしか残らなかった場合は空にする
  if (PUNCTUATION_ONLY_RE.test(text)) {
    return '';
  }

  // 5. 全体が動画字幕由来の定番無音ハルシネーションに一致する場合は破棄
  for (const pattern of FULL_HALLUCINATION_PATTERNS) {
    if (pattern.test(text)) {
      return '';
    }
  }

  return text;
}


// PoC で扱っていた「マイクオフ」の認識ゆれ。
const STOP_PHRASE_VARIANTS = [
  'マイクオフ',
  'マイク・オフ',
  'マイクをオフ',
  'マイクOFF',
  'マイク・OFF',
  'マイクをOFF',
  'まいくおふ',
  'マイクおふ',
  'まいくオフ',
  'マイコオフ',
  'マイコフ',
  'mic off',
  'micoff',
  'mike off',
  'mikeoff',
];

function escapeRegexChar(ch: string): string {
  return ch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildTrailingPhraseRegex(phrase: string): RegExp {
  // 文字間の任意スペース (例: "音声 終了") と末尾の句読点・記号を許容
  const compact = phrase.replace(/\s+/g, '');
  const charPattern = Array.from(compact).map(escapeRegexChar).join('\\s*');
  return new RegExp(`(?:[\\s、,]*)(${charPattern})[\\s。．.！!？?、,]*$`, 'i');
}

const STOP_PHRASE_PATTERNS = STOP_PHRASE_VARIANTS
  .sort((a, b) => b.length - a.length)
  .map(buildTrailingPhraseRegex);

/** 単独発話または文末の「マイクオフ」を検出し、直前の本文を返す。 */
export function extractStopVoiceCommand(text: string): {
  triggered: boolean;
  remainingText: string;
} {
  for (const pattern of STOP_PHRASE_PATTERNS) {
    const match = pattern.exec(text);
    if (match) {
      return {
        triggered: true,
        remainingText: text.slice(0, match.index).replace(/[\s、,]+$/, '').trim(),
      };
    }
  }

  return { triggered: false, remainingText: text };
}
