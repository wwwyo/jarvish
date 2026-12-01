// 声の会話。voice/ は会話 `voice` を使い、返事は読み上げられて、持ち主は画面を見ていない。
// チャットの会話は UI の部品で返すのが大事なので、声向けの決まりは声の会話にだけかける。

/** voice/ が使う会話か。既定の `voice` と、`voice-` で始まる名前（JARVIS_CONVERSATION で分けたとき）。 */
export function isVoiceConversation(id: string): boolean {
  return id === 'voice' || id.startsWith('voice-');
}

export const VOICE_INSTRUCTIONS = `## 声の会話

この会話の返事は声で読み上げられ、持ち主は画面を見ていません。UI の部品は使えないので、選択肢や項目も言葉だけで伝えてください。
話し相手に話すような自然な話し言葉で、ふつうは一〜三文で答えてください。
箇条書き・見出し・表・記号・URL・コードは使わず、数字や略語は読み上げやすい形にしてください。
長くなりそうなときは要点だけ言って、続きが要るか聞いてください。`;
