# wasm-stt-extension

ウェブページの入力欄に日本語を音声入力する Chrome 拡張機能です。Whisper を WebGPU または WebAssembly（WASM）で実行し、文字起こしを端末内で行います。

## 主な機能

- 入力欄のマイクボタンから録音を開始し、カーソル位置または選択範囲に文字起こし結果を挿入します。
- 発話検知（VAD）が無音で発話を区切るため、話し続けながらテキストを入力できます。「マイクオフ」と話すか、録音パネルから終了できます。
- 既定の Whisper Small は、Large-v3-Turbo よりモデルサイズを抑えた WebGPU 向けの軽量モデルです。WebGPU が使えない場合は Whisper Base（WASM）に切り替わります。[Whisper Small の ONNX ファイル](https://huggingface.co/onnx-community/whisper-small/tree/main/onnx)

## インストール

デスクトップ版 Chrome と Node.js（24 推奨）を使用します。

```sh
npm ci
npm run build
```

Chrome で `chrome://extensions` を開き、デベロッパーモードを有効にします。「パッケージ化されていない拡張機能を読み込む」から、生成された `dist/` を選びます。

## 使い方

1. ツールバーの拡張アイコンから「設定」を開き、マイクの使用を許可します。
2. 音声入力を使うウェブページを開き、ツールバーから「このサイトで有効にする」を選びます。
3. 対応する入力欄にカーソルを置き、現れたマイクボタンを押して話します。

設定では Small、Base、Large-v3-Turbo を手動で選び、事前にダウンロードできます。「自動」を選ぶと WebGPU が使える場合は Large-v3-Turbo、その他の環境では Base を使用します。モデルファイルは Hugging Face から取得してブラウザにキャッシュします。拡張機能は音声や認識結果を外部へ送信せず、拡張機能のストレージにも保存しません。

対応するのは HTTP/HTTPS ページのメインフレームにある `textarea` とテキスト系の `input` です。パスワード欄、リッチテキストエディター、iframe 内の入力欄は対象外です。

## 開発

`npm run check` で型チェック、Lint、単体テスト、拡張機能のビルドを実行します。

Manifest V3 の Offscreen Document がマイクから 16 kHz PCM を取得します。専用 Worker が Transformers.js と ONNX Runtime Web で文字起こしし、コンテンツスクリプトが結果を元の入力欄へ挿入します。

実マイクの権限、実機の WebGPU 推論、M2・8 GB 環境の速度とメモリ使用量は **manual/unverified** です。

## ライセンス

このリポジトリのコードとドキュメントは [MIT ライセンス](LICENSE) です。依存ライブラリとモデルにはそれぞれの配布条件が適用されます。

- Transformers.js は Apache-2.0、Hugging Face Jinja と ONNX Runtime Web は MIT です。[Transformers.js](https://github.com/huggingface/transformers.js/blob/3.8.1/LICENSE) [Hugging Face Jinja](https://github.com/huggingface/huggingface.js/blob/main/LICENSE) [ONNX Runtime Web](https://www.npmjs.com/package/onnxruntime-web)
- Whisper Base の ONNX 版は Apache-2.0 です。Whisper Small の元モデルは Apache-2.0、Whisper Large-v3-Turbo の元モデルは MIT です。Small と Large-v3-Turbo の ONNX 版のモデルカードは元モデルを参照しています。[Base の ONNX 配布元](https://huggingface.co/onnx-community/whisper-base) [Small の元モデル](https://huggingface.co/openai/whisper-small) [Small の ONNX 配布元](https://huggingface.co/onnx-community/whisper-small) [Large-v3-Turbo の元モデル](https://huggingface.co/openai/whisper-large-v3-turbo) [Large-v3-Turbo の ONNX 配布元](https://huggingface.co/onnx-community/whisper-large-v3-turbo)

ビルド済み拡張を再配布する際は、`LICENSE` と、同梱ライブラリの著作権表示・ライセンス文・該当する通知を配布物に含めてください。[Apache-2.0 の再配布条件](https://www.apache.org/licenses/LICENSE-2.0) [ONNX Runtime のサードパーティ通知](https://github.com/microsoft/onnxruntime/blob/main/ThirdPartyNotices.txt)
