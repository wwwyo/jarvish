import type { SettingKey } from './setting-ledger.ts';

export type Reach = { tools: readonly string[] } | { setting: SettingKey } | { notSetting: string };

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ALL';

const CONVERSATION = 'a turn of the conversation, not a setting';
const VISUAL = "a visual's own line out, checked by the page, not a setting";
const SPACE = 'what the user looks at, not a setting';
const SIGN_IN = 'signing Claude Code in, which the user does in the browser; sign_in_set changes the method';
const MAC = "a macOS prompt that only the user answers on the Mac's own sheet";
const INBOX = 'the user marking what waits for them, not a setting';
const DICTATION = "typing what the user says into another app's field, not a setting";

export const ROUTES: Record<`${Method} /${string}`, Reach> = {
  'POST /mcp': { notSetting: "Jarvis's own MCP endpoint" },
  'ALL /mcp': { notSetting: "Jarvis's own MCP endpoint, refusing other methods" },
  'POST /otel/v1/traces': { notSetting: "Claude Code's traces, relayed" },
  'POST /claude/sign-in': { notSetting: SIGN_IN },
  'POST /claude/sign-in/code': { notSetting: SIGN_IN },
  'PUT /settings/:key': { tools: ['setting_set'] },
  'PUT /setup': { notSetting: 'finishing the first-run steps once; sign_in_set changes the sign-in method' },
  'PUT /setup/api-key': { tools: ['sign_in_set'] },
  'DELETE /setup/api-key': { tools: ['api_key_remove'] },
  'POST /setup/network-hosts': { tools: ['network_allow'] },
  'DELETE /setup/network-hosts/:host': { tools: ['allowed_remove'] },
  'DELETE /setup/outside-commands': { tools: ['allowed_remove'] },
  'DELETE /setup/visual-reads': { tools: ['allowed_remove'] },
  'POST /setup/mac/guide': { notSetting: MAC },
  'POST /setup/mac/folders': { notSetting: MAC },
  'POST /extensions/mcp-servers': { tools: ['mcp_server_set'] },
  'PUT /extensions/mcp-servers/:name': { tools: ['mcp_server_set'] },
  'DELETE /extensions/mcp-servers/:name': { tools: ['mcp_server_remove'] },
  'POST /extensions/mcp-servers/:name/allowed': { tools: ['mcp_tool_allow'] },
  'DELETE /extensions/mcp-servers/:name/allowed/:tool': { tools: ['mcp_tool_ask'] },
  'POST /extensions/plugin-servers/:name/allowed': { tools: ['mcp_tool_allow'] },
  'DELETE /extensions/plugin-servers/:name/allowed/:tool': { tools: ['mcp_tool_ask'] },
  'PUT /extensions/variables/:name': { tools: ['variable_set'] },
  'DELETE /extensions/variables/:name': { tools: ['variable_remove'] },
  'POST /extensions/plugins': { tools: ['plugin_add'] },
  'PUT /extensions/plugins': { tools: ['plugin_add'] },
  'DELETE /extensions/plugins': { tools: ['plugin_remove'] },
  'POST /extensions/skills': { tools: ['skill_set'] },
  'PUT /extensions/skills/:name': { tools: ['skill_set'] },
  'DELETE /extensions/skills/:name': { tools: ['skill_remove'] },
  'PUT /vocabulary': { tools: ['vocabulary_set'] },
  'DELETE /vocabulary': { tools: ['vocabulary_remove'] },
  'POST /schedules': { tools: ['schedule_add'] },
  'PUT /schedules/:id': { tools: ['schedule_change'] },
  'DELETE /schedules/:id': { tools: ['schedule_remove'] },
  'POST /debug/restart': { tools: ['debug_restart'] },
  'POST /debug/eval/sets': { notSetting: "the transcription test's recordings, kept by the user in debug mode" },
  'POST /inbox/:id/done': { notSetting: INBOX },
  'POST /inbox/:id/later': { notSetting: INBOX },
  'POST /dictation/warm': { notSetting: DICTATION },
  'POST /dictation': { notSetting: DICTATION },
  'POST /conversations/:id/messages': { notSetting: CONVERSATION },
  'POST /conversations/:id/answers/:actionId': { notSetting: CONVERSATION },
  'POST /conversations/:id/warm': { notSetting: CONVERSATION },
  'POST /conversations/:id/timings': { notSetting: CONVERSATION },
  'POST /conversations/:id/abort': { notSetting: CONVERSATION },
  'POST /conversations/:id/model': { setting: 'model' },
  'POST /conversations/:id/effort': { setting: 'effort' },
  'POST /conversations/:id/visual-calls/:callId': { notSetting: VISUAL },
  'POST /conversations/:id/visuals/:visualId/changes': { notSetting: VISUAL },
  'POST /conversations/:id/visuals/:visualId/errors': { notSetting: VISUAL },
  'POST /conversations/:id/visuals/:visualId/fetch': { notSetting: VISUAL },
  'POST /conversations/:id/spaces/:space/close': { notSetting: SPACE },
  'POST /conversations/:id/spaces/:space/open': { notSetting: SPACE },
  'POST /conversations/:id/spaces/:space/delete': { notSetting: SPACE },
};
