# 利用モードとGemini文章処理

[AI Overview](00-overview.md) / [AI設定](../02-frontend/01-layout/01.01-setting.md)

2026-10-22の仕様。外部AIはOpenAI / Gemini / 両方から選びます。全モードで新規Liveの既定はApple、保存済み選択は保持します。Gemini単独ではOpenAIキーを要求せず、OpenAIへの自動フォールバックも行いません。Liveトークン・音声出力の明示要求もBackendでモードを検査します。モード変更は次の要求から反映し、開始済み要求の送信先は変えません。

| 処理 | OpenAI・両方 | Gemini |
| --- | --- | --- |
| Live・確定翻訳、会話分析、Ask、資料、要約 | 既存のOpenAI処理 | `gemini-3.5-flash-lite` |
| Chat | 既存のOpenAI処理 | `gemini-3.8-flash` |
| 名前の言及判定 | Decisions | Flash-Liteの構造化出力 |

Geminiの既定モデルは`GEMINI_MODEL`・`GEMINI_CONSULTATION_MODEL`で変更できます。音声の選択肢はAI設定を参照してください。「両方」の文章処理はOpenAIのままです。

## 共通契約

業務プロンプト・入力範囲・Pydantic出力モデル・会議への適用は共有し、外部APIへの変換を各プロバイダーが担当します。GeminiはInteractions APIの`system_instruction`、JSON入力、`response_format`のJSON Schemaを使い、`store: false`を指定します。OpenAI専用の明示キャッシュ引数は送りません。キャッシュはAPIの暗黙キャッシュに任せます。

文章処理のAPIバージョンは`v1`です。音声処理との使い分けは[AI接続先](02-connection.md#geminiのsdkとapiバージョン)を参照してください。

資料はTXT/Markdownを`text`、画像を`image`、PDF（変換済みPPT含む）を`document`として全原本を送信します。共通の入力制限を保持し、API上限超過時はエラーとし、黙って省略しません。

タイムアウトは資料180秒、会話分析120秒、その他60秒。SDKの自動再試行は無効にし、既存呼び出し側の再試行に従います。Chatはテキスト差分から`reply`を途中表示し、完了イベント・状態・スキーマを確認して確定します。途中切断や不正なJSONは成功扱いにしません。

利用台帳・詳細は`gemini`として要求、応答、使用トークン・キャッシュ・思考トークンを記録します。Live翻訳の不利用記録にも対応します。料金は会議開始時のスナップショットを利用し、既存会議の料金表にモデルがなければ不明表示を維持します。

名前の言及確率は生成モデルによる0〜1の推定です。Decisionsの確率と同じ算出方法・校正精度とは扱いません。入力範囲と検証は[名前の言及判定](36-name-probability.md)を参照してください。

## 検証

設定移行、モード境界、実SDKのHTTPモックによる構造化出力・資料変換・Chatストリーム・失敗・利用記録を自動テストで検証します。実APIでの品質・遅延、実機音声は別途評価が必要です。

参照：[Interactions](https://ai.google.dev/gemini-api/docs/interactions-overview)、[構造化出力](https://ai.google.dev/gemini-api/docs/structured-output)、[資料入力](https://ai.google.dev/gemini-api/docs/document-processing)、[料金](https://ai.google.dev/gemini-api/docs/pricing)。
