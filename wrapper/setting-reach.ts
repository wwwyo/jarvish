import type { AppSettingKey } from '../src/app-settings.ts';
import type { StorageKey } from '../src/storage-keys.ts';
import type { SettingKey } from './setting-ledger.ts';

export type Reach = { tools: readonly string[] } | { setting: SettingKey | AppSettingKey } | { notSetting: string };

type Method = 'POST' | 'PUT' | 'PATCH' | 'DELETE' | 'ALL';

const CONVERSATION = 'a turn of the conversation, not a setting';
const FRAME = "a frame's own line out, checked by the page, not a setting";
const SPACE = 'what the user looks at, not a setting';
const MARK = 'what the user draws in a space, not a setting';
const SIGN_IN = 'signing Claude Code in, which the user does in the browser; sign_in_set changes the method';
const MAC = "a macOS prompt that only the user answers on the Mac's own sheet";
const INBOX = 'the user marking what waits for them, not a setting';
const DICTATION =
  "typing what the user says into another app's field, and in a terminal reading its screen and pressing Backspace, not a setting";
const WINDOW = 'where a window of the app sits and whether it has focus, not a setting';
const LINE = "the app's line to the wrapper, not a setting";
const LISTENING = 'listening to the user, which follows the language and vocabulary settings, not a setting';
const EVAL = "the transcription test in debug mode, the user's own act";
const MODEL_FILE =
  "downloading or deleting a transcription model of up to a few GB, the user's act in the settings window";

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
  'DELETE /setup/frame-reads': { tools: ['allowed_remove'] },
  'POST /setup/mac/guide': { notSetting: MAC },
  'POST /setup/mac/folders': { notSetting: MAC },
  'POST /setup/chrome/folder': {
    notSetting: "showing the folder of Jarvis's Chrome extension in the Finder, so the user can load it; not a setting",
  },
  'POST /extensions/mcp-servers': { tools: ['mcp_server_set'] },
  'PUT /extensions/mcp-servers/:name': { tools: ['mcp_server_set'] },
  'DELETE /extensions/mcp-servers/:name': { tools: ['mcp_server_remove'] },
  'POST /extensions/mcp-servers/:name/sign-in': { tools: ['mcp_server_sign_in'] },
  'DELETE /extensions/mcp-servers/:name/sign-in': { tools: ['mcp_server_sign_out'] },
  'POST /extensions/mcp-servers/:name/allowed': { tools: ['mcp_tool_allow'] },
  'DELETE /extensions/mcp-servers/:name/allowed/:tool': { tools: ['mcp_tool_ask'] },
  'POST /extensions/plugin-servers/:name/allowed': { tools: ['mcp_tool_allow'] },
  'DELETE /extensions/plugin-servers/:name/allowed/:tool': { tools: ['mcp_tool_ask'] },
  'PUT /extensions/secrets/:name': { tools: ['secret_set'] },
  'DELETE /extensions/secrets/:name': { tools: ['secret_remove'] },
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
  'POST /conversations/:id/messages': { notSetting: CONVERSATION },
  'POST /conversations/:id/answers/:actionId': { notSetting: CONVERSATION },
  'POST /conversations/:id/warm': { notSetting: CONVERSATION },
  'POST /conversations/:id/timings': { notSetting: CONVERSATION },
  'POST /conversations/:id/abort': { notSetting: CONVERSATION },
  'POST /conversations/:id/model': { setting: 'model' },
  'POST /conversations/:id/effort': { setting: 'effort' },
  'POST /conversations/:id/app-calls/:callId': {
    notSetting: 'the panel answering settings_read, setting_set or screen_look',
  },
  'POST /conversations/:id/field-calls/:callId': { notSetting: 'the panel answering field_read or field_replace' },
  'POST /conversations/:id/dictation/checks': { notSetting: DICTATION },
  'POST /conversations/:id/dictation/marked': { notSetting: DICTATION },
  'POST /conversations/:id/dictation/commands/:commandId/run': {
    notSetting:
      'opening the page or app of a dictation command the user said; the list of commands (commands) is their always-allow for it',
  },
  'POST /frame-calls/:callId': { notSetting: FRAME },
  'POST /spaces/:space/frames/:frameId/changes': { notSetting: FRAME },
  'POST /spaces/:space/frames/:frameId/errors': { notSetting: FRAME },
  'POST /spaces/:space/frames/:frameId/fetch': { notSetting: FRAME },
  'DELETE /spaces/:space': { notSetting: SPACE },
  'PATCH /spaces/:space/frames/:frameId': { notSetting: SPACE },
  'DELETE /spaces/:space/frames/:frameId': { notSetting: SPACE },
  'PUT /spaces/:space/marks/:markId': { notSetting: MARK },
  'DELETE /spaces/:space/marks/:markId': { notSetting: MARK },
};

export const NATIVE: Record<string, Reach> = {
  connection: { notSetting: LINE },
  wrapper_fetch: { notSetting: LINE },
  follow_wrapper: { notSetting: LINE },
  unfollow_wrapper: { notSetting: LINE },
  open_link: { notSetting: 'opening a link the user clicked, not a setting' },
  open_web_link: { notSetting: 'opening a link the user clicked, not a setting' },
  open_space: { notSetting: SPACE },
  space_close: { notSetting: SPACE },
  space_open: { notSetting: SPACE },
  open_context: { notSetting: SPACE },
  fit_beside: { notSetting: WINDOW },
  looking: { notSetting: SPACE },
  show_card: { notSetting: SPACE },
  pointed: { notSetting: SPACE },
  point_answer: { notSetting: SPACE },
  seen: { notSetting: SPACE },
  look: { tools: ['screen_look'] },
  show_settings: { tools: ['settings_open'] },
  place_panel: { notSetting: WINDOW },
  lower_panel: { notSetting: WINDOW },
  focus_panel: { notSetting: WINDOW },
  release_panel: { notSetting: WINDOW },
  start_at_login: { setting: 'start_at_login' },
  set_start_at_login: { setting: 'start_at_login' },
  voice_settings: { setting: 'transcription_model' },
  voice_pick: { setting: 'transcription_model' },
  voice_download: { notSetting: MODEL_FILE },
  voice_cancel: { notSetting: MODEL_FILE },
  voice_remove: { notSetting: MODEL_FILE },
  voice_prepare: { notSetting: LISTENING },
  voice_listen: { notSetting: LISTENING },
  voice_hear: { notSetting: LISTENING },
  voice_language: { notSetting: LISTENING },
  voice_vocabulary: { notSetting: LISTENING },
  voice_unlisten: { notSetting: LISTENING },
  open_eval: { notSetting: EVAL },
  eval_record: { notSetting: EVAL },
  eval_run: { notSetting: EVAL },
  eval_progress: { notSetting: EVAL },
  place_edge: { notSetting: WINDOW },
  hide_edge: { notSetting: WINDOW },
  focus_edge: { notSetting: WINDOW },
  release_edge: { notSetting: WINDOW },
  dictation_destination: { notSetting: DICTATION },
  dictation_type: { notSetting: DICTATION },
  dictation_press_key: { notSetting: DICTATION },
  dictation_field_read: { tools: ['field_read'] },
  dictation_screen_read: { notSetting: DICTATION },
  dictation_press_backspace: { notSetting: DICTATION },
  dictation_field_replace: { tools: ['field_replace'] },
};

export const STORED: Record<StorageKey, Reach> = {
  'jarvis.language': { setting: 'language' },
  'jarvis.assistant-name': { setting: 'assistant' },
  'jarvis.setting-changed': { notSetting: 'telling the other windows that a setting changed' },
  'jarvis.settings-section': { notSetting: 'the section the settings window opens on' },
  'jarvis.restart-asked': { notSetting: 'when the user last asked for a restart, to show how it ended' },
  'jarvis-dictation': {
    notSetting: 'the dictation choice from before it moved to the wrapper, carried there once and removed',
  },
  'jarvis-inbox-pinned': { notSetting: 'the inbox held open by its pin, pressed on the inbox itself' },
  'jarvis-muted': { tools: ['microphone_mute'] },
};
