import {
  type CommandProblem,
  MAX_COMMAND_DESCRIPTION,
  MAX_COMMAND_NAME,
  MAX_COMMAND_SNIPPET,
  MAX_COMMANDS,
  NO_COMMAND,
} from '../../src/commands.ts';
import type { NeverRun } from '../claude-code/outside-commands.ts';
import type { Refusal } from '../mcp-oauth.ts';

const NEVER_RUN: Record<NeverRun['what'], string> = {
  'delete-root-or-home': 'deletes / or the home folder',
  'erase-disk': 'erases a disk',
  'write-disk': 'writes over a disk',
  'format-disk': 'formats a disk',
};

export const en = {
  ask: (step: string) => `Can I ${step.charAt(0).toLowerCase()}${step.slice(1)}?`,
  blocked: (step: string) => `Auto mode's safety check stopped this: ${step}.`,
  allow: 'Allow',
  deny: "Don't allow",
  alwaysAllow: 'Always allow',
  outsideSandbox: 'Outside the sandbox the command can read and change any of your files and reach any address.',
  outsideAlwaysExact: '"Always allow" runs this exact line outside the sandbox from now on without asking.',
  alwaysAllowCommand: (command: string) => `Always allow "${command} …"`,
  outsideListFull:
    'Allowed this once only: the list of commands always allowed is full. Remove one under Settings, Allowed.',
  neverRun: (what: NeverRun['what']) => `Jarvis never runs a command that ${NEVER_RUN[what]}, whatever is allowed.`,
  frameReadAlways: (title: string, host: string) =>
    `"Always allow" lets this frame ("${title}") read from ${host} from now on without asking, after a restart too, and whatever it puts in the address reaches ${host}. A frame drawn anew asks again.`,

  step: {
    runCommand: (what: string | null) => (what ? `Run a command (${what})` : 'Run a command'),
    runOutside: (what: string | null) =>
      what ? `Run a command outside the sandbox (${what})` : 'Run a command outside the sandbox',
    writeFile: (path: string | null) => (path ? `Change the file ${path}` : 'Change a file'),
    readPage: (host: string | null) => (host ? `Read a page on ${host}` : 'Read a web page'),
    searchWeb: 'Search the web',
    writeCode: 'Write code to use tools',
    openServerPage: (server: string, host: string) => `Open a page on ${host} for ${server}`,
    answerServer: (server: string) => `Answer ${server}'s request`,
    callTool: (parts: readonly string[]) =>
      parts.length > 1 ? `Use ${parts.slice(1).join(' ')} of ${parts[0]}` : `Use ${parts[0] ?? ''}`,
    operateMac: 'Use the Mac',
    openApp: (app: string) => `Open ${app}`,
    openUrl: (where: string, url: string) => `Open ${url} in ${where}`,
    inBrowser: 'the browser',
    inChrome: 'your Chrome',
    quitApp: (app: string) => `Quit ${app}`,
    rewriteField: (app: string) => `Rewrite the text you are writing in ${app}`,
    lookAt: (app: string, title: string | null, image: boolean): string => {
      const window = title ? `"${title}" in ${app}` : `the ${app} window`;
      return image ? `See a picture of ${window}` : `Read ${window}`;
    },
    act: (action: string, typed: string | null, doing: string) => `${action}${typed ? ` "${typed}"` : ''} (${doing})`,
    actions: {
      launch_app: 'Open an app',
      bring_to_front: 'Bring a window to the front',
      set_window_frame: 'Move or resize a window',
      click: 'Click',
      double_click: 'Double-click',
      right_click: 'Right-click',
      type_text: 'Type',
      set_value: 'Set a value',
      press_key: 'Press a key',
      hotkey: 'Press keys',
      scroll: 'Scroll',
      drag: 'Drag',
      invoke_menu: 'Choose a menu item',
      run_steps: 'Do several steps',
      browser_prepare: 'Connect to your Chrome',
      browser_navigate: 'Open a page in your Chrome',
      browser_click: 'Click on the page',
      browser_type: 'Type on the page',
      browser_select: 'Choose on the page',
      browser_pointer: 'Point on the page',
      browser_dialog: "Answer the page's dialog",
    } as Record<string, string>,
    actFrame: (title: string) => `Move the parts of the frame "${title}"`,
    connectServer: (name: string) => `Connect the MCP server "${name}"`,
    changeServer: (name: string) => `Change the MCP server "${name}"`,
    signInServer: (name: string, host: string) => `Sign in to the MCP server "${name}" at ${host} (a browser opens)`,
    allowTools: (name: string, what: string) =>
      `Let ${what} of the MCP server "${name}" run without asking from now on`,
    addPlugin: 'Add a Claude Code plugin',
    addSkill: (name: string) => `Add the skill "${name}"`,
    rewriteSkill: (name: string) => `Rewrite the skill "${name}"`,
    keepSecret: (name: string) => `Keep the secret ${name}`,
    changeSecret: (name: string) => `Change the value of the secret ${name}`,
    signIn: (method: string) => `Sign Claude Code in with ${method}`,
    removeApiKey: 'Remove the Anthropic API key from the Keychain and go back to the Claude subscription',
    permissionMode: (mode: string) => `Change the permission mode to "${mode}"`,
    allowHost: (host: string) => `Let Jarvis's commands reach ${host}`,
    frameFetch: (method: string, host: string) => `Send ${method} to ${host}`,
    rewriteSoul: 'Rewrite SOUL.md',
    alwaysLoad: 'Change what Jarvis always reads',
    carryPlugins: 'Change which of your Claude Code plugins Jarvis carries',
    changeCommands: 'Change the dictation commands',
    moveMemory: (dir: string) => `Keep the memory in ${dir}`,
    startAtLogin: (on: boolean): string => (on ? 'Open Jarvis when you log in' : 'Stop opening Jarvis when you log in'),
    debug: (on: boolean | undefined, repo: string | undefined) =>
      [
        on === undefined ? null : on ? 'Turn debug mode on' : 'Turn debug mode off',
        repo === undefined ? null : `${on === undefined ? 'Debug' : 'debug'} the checkout at ${repo}`,
      ]
        .filter(Boolean)
        .join(' and '),
  },

  setup: {
    subscription: 'Claude subscription (Pro / Max)',
    apiKey: 'Anthropic API key',
    apiKeyBilling: 'Anthropic bills the API key for what is used, apart from the subscription.',
    apiKeyNotKept: 'The key was not kept. Paste the whole key, starting with sk-ant-.',
    modes: {
      auto: 'Auto',
      default: 'Ask each time',
      acceptEdits: 'Allow file edits',
      bypassPermissions: 'Never ask',
    } as Record<string, string>,
    neverAskWarning: 'Runs anything without asking, deleting files and running commands included.',
    hostKept: 'It stays allowed until you remove it under Settings, Allowed.',
    nothing: '(none)',
    pluginsCarry: "Their hooks and MCP servers come into Jarvis's Claude Code.",
    memoryMoves:
      'Jarvis keeps its memory in that folder from now on. What is in the current folder stays there and is not copied over.',
    debugOn: "Jarvis can then read its own logs, run the checkout's checks and restart itself without asking.",
    debugOff: "Jarvis no longer reads its own logs or runs the checkout's checks.",
    debugRepo: 'Debug mode stays as it is; only the checkout it opens changes.',
    loginOn: 'Jarvis opens by itself each time you log in to this Mac.',
    loginOff: 'Jarvis no longer opens by itself when you log in.',
  },

  label: {
    search: (query: string) => `Search "${query}"`,
    searchWeb: 'Search the web',
    read: (what: string) => `Read ${what}`,
    readPage: 'Read a page',
    readFile: 'Read a file',
    edit: (name: string) => `Change ${name}`,
    editFile: 'Change a file',
    write: (name: string) => `Write ${name}`,
    writeFile: 'Write a file',
    find: (pattern: string) => `Look for "${pattern}"`,
    findFiles: 'Look for files',
    run: (command: string) => `Run "${command}"`,
    runCommand: 'Run a command',
    split: 'Split the work',
    code: 'Work in code',
    todos: 'Sort out what to do',
    askYou: 'Ask you',
    readSkill: (name: string) => `Read the skill "${name}"`,
    readSkills: 'Read a skill',
    useSkill: (name: string) => `Use the skill "${name}"`,
    useSkills: 'Use a skill',
    tool: (server: string, tool: string) => `${tool} of ${server}`,
    working: 'Working',
    open: (what: string) => `Open ${what}`,
    aPage: 'a page',
    anApp: 'an app',
    mac: 'Use the Mac',
    browser: 'Use the browser',
    frame: 'Check the frame',
    spaces: 'Look over the spaces',
    vocabulary: 'Tidy the vocabulary',
    settings: 'Open the settings window',
    clear: 'Start the conversation over',
    compact: 'Compact the conversation',
    mute: 'Mute the microphone',
    extensions: 'Look at what was added',
    tune: 'Adjust the settings',
    restart: 'Rebuild and restart Jarvis',
    logs: "Read Jarvis's logs",
    check: (script: string) => `Run the ${script} check`,
  },

  elicit: {
    yes: 'Yes',
    no: 'No',
    decline: 'Decline',
    send: 'Send',
    form: (server: string) => `${server} asks you to fill this in.`,
    unsupported: (server: string) => `${server} asked for something the card can't take yet, so it was declined.`,
    notHttps: (server: string) => `${server} asked to open a page that isn't https, so it was declined.`,
    notOpened: (server: string) => `Couldn't open the page ${server} asked for.`,
  },

  notice: {
    couldNotStart: "Jarvis couldn't start. Please try again.",
    couldNotCompact: "Couldn't compact the conversation. It goes on as it was.",
    signInFailed: "Couldn't sign in. Please try again.",
    signInTimedOut: 'The sign-in took too long and was stopped. Please try again.',
    signInUnknown: "Couldn't tell whether Claude Code is signed in.",
    stopped: 'Claude Code stopped. Please talk to Jarvis again.',
    claudeLimit: "You've reached Claude's usage limit. Please talk to Jarvis again later.",
    claudeSignIn: "Couldn't get into your Claude account. Sign Jarvis's Claude Code in again.",
    claudeError: "Something went wrong on Claude's side. Please talk to Jarvis again.",
    stillStopping: 'Jarvis is still stopping the last task. Wait a moment, then talk to it again.',
    noTools: "Couldn't reach Jarvis's tools. Please talk to Jarvis again.",
    serversFailed: (names: readonly string[]) => `Couldn't connect to the MCP servers ${names.join(', ')}.`,
    piError: "Something went wrong on Pi's side. Please talk to Jarvis again.",
    noKey: "The API key for Pi's model is missing or doesn't work. Set the model's API key when you start Jarvis.",
    modelLimit: "You've reached the model's usage limit. Please talk to Jarvis again later.",
    modelError: "Something went wrong on the model's side. Please talk to Jarvis again.",
    accessibility:
      'To use the Mac, Jarvis needs the Accessibility permission. Turn Jarvis on in System Settings > Privacy & Security > Accessibility.',
    toolBroken: (why: string) =>
      `Jarvis's tool for operating the Mac (Cua Driver) didn't run: ${why}. Run bun run sidecars in the jarvish folder, or reinstall Jarvis, then restart it.`,
    restarted: (build: string | null) =>
      build ? `Jarvis was rebuilt and restarted (${build}).` : 'Jarvis was restarted.',
    restartedNotPulled: (build: string | null, why: string) =>
      `Jarvis was rebuilt${build ? ` (${build})` : ''} and restarted without pulling main: ${
        (
          {
            branch: 'the jarvish folder is on another branch',
            changes: 'the jarvish folder has uncommitted changes',
            apart: 'main and origin/main have gone apart',
            fetch: "origin couldn't be reached",
          } as Record<string, string>
        )[why] ?? "it couldn't be pulled"
      }.`,
    restartStale: (running: string, built: string) =>
      `Jarvis restarted, but the build running is ${running}, not ${built}. Ask Jarvis to read the restart's log.`,
    restartRolledBack: "The new build didn't come up, so the previous Jarvis is back.",
    restartRefused:
      "Jarvis didn't restart: the restart script refused to start, and nothing was changed. Ask Jarvis to read the restart's log.",
    restartBuildFailed:
      "The pull, install or build failed, so Jarvis kept running as it was. Ask Jarvis to read the restart's log.",
    restartQuitFailed:
      "The new Jarvis was built, but this one didn't quit (a dialog may be open), so it kept running. Ask Jarvis to restart again.",
    restartFailed: "The restart stopped partway. Ask Jarvis to read the restart's log.",
  },

  model: {
    default: 'Default',
    defaultOf: (name: string) => `Default (${name})`,
    claudeCodeDefault: "Claude Code's default",
  },

  extensions: {
    allTools: 'all tools',
    tool: (name: string) => `the tool "${name}"`,
    tools: 'the tools',
    applied: (done: string) =>
      `${done} It works from your next message (Jarvis restarts, and the conversation carries on).`,
    headers: (names: readonly string[]) => `Headers: ${names.join(', ')}`,
    secretHeaders: (names: readonly string[]) => `Headers in the Keychain: ${names.join(', ')}`,
    secretsLetGo: (names: readonly string[]) =>
      `\nThe header values kept in the Keychain (${names.join(', ')}) will be let go.`,
    noKeychain: 'Keeping a secret needs the macOS Keychain, so it only works on a Mac.',
    secretNotKept: "The Keychain didn't keep the value, so nothing was saved.",
    secretNotLetGo: "The Keychain didn't let the value go, so the secret is still kept.",
    badSecretName: 'Name a secret with letters, digits and _ (up to 64), not starting with a digit or JARVIS_.',
    badSecretValue: 'Give the value on one line (up to 4000 characters).',
    secretsMax: (max: number) => `You can keep up to ${max} secrets.`,
    secretSaved: (name: string) => `Kept the secret ${name}.`,
    secretRemoved: (name: string) => `Removed the secret ${name}.`,
    noSecret: (name: string) => `There is no secret ${name}.`,
    secretInUse: (name: string, servers: readonly string[]) =>
      `${servers.join(', ')} ${servers.length > 1 ? 'use' : 'uses'} ${name}. Change ${servers.length > 1 ? 'them' : 'it'} first.`,
    oldHeaders: (server: string) =>
      `${server} still has header values kept from before secrets. They move into secrets when Jarvis starts again; name a secret after that.`,
    keptInUrl: (names: readonly string[]) =>
      `A secret kept in Jarvis (${names.join(', ')}) can't be in url. Put it in a header instead.`,
    passed: (names: readonly string[]) => `Environment variables passed: ${names.join(', ')}`,
    allowed: (what: string) => `Tools used without asking: ${what}`,
    asksAgain: (what: string) => `\nThe tools that ran without asking (${what}) will ask each time again.`,
    badServer: 'Give name in letters, digits, - and _ (up to 40), type as http, sse or stdio, and url as a URL.',
    reserved: (name: string) => `"${name}" is the name of Jarvis's own server, so it can't be used.`,
    stdioCommand: 'A stdio server needs command (the command that starts it).',
    stdioNoUrl: "A stdio server doesn't take url or headers.",
    needsUrl: (type: string) => `A ${type} server needs url.`,
    urlScheme: 'url must be http or https.',
    noLoginInUrl: `Don't put a user name or password in url. Write it in headers as \${SECRET_NAME} (for example, Authorization: Bearer \${SERVICE_TOKEN}).`,
    noCommand: (type: string) => `A ${type} server doesn't take command, args or env.`,
    headerKey: (header: string) =>
      `Don't write the key in the header ${header} itself. Keep it in a secret and write \${NAME} (for example, Bearer \${NOTION_TOKEN}).`,
    keyWritten: (where: string) =>
      `Don't write the key in ${where} itself. Keep it in a secret and write \${NAME} (for example, \${SERVICE_API_KEY}).`,
    ownVariables: (names: readonly string[]) =>
      `${names.join(', ')} ${names.length > 1 ? 'are' : 'is'} Jarvis's own, so ${names.length > 1 ? 'they' : 'it'} can't be passed to a server.`,
    serversMax: (max: number) => `You can add up to ${max} MCP servers.`,
    serverSaved: (name: string) => `Saved the MCP server "${name}".`,
    serverExists: (name: string) => `There is already an MCP server "${name}".`,
    serverRemoved: (name: string) => `Removed the MCP server "${name}".`,
    noServer: (name: string) => `There is no MCP server "${name}".`,
    serverChanged: (name: string) =>
      `The MCP server "${name}" changed while waiting for your answer, so nothing was saved.`,
    alreadyAllowed: (name: string, what: string) =>
      `${capital(what)} of "${name}" already ${verb(what, 'run')} without asking.`,
    allowedMax: (max: number) => `Up to ${max} tools of one server can run without asking.`,
    allowedNow: (name: string, what: string) =>
      `${capital(what)} of "${name}" now ${verb(what, 'run')} without asking.`,
    alreadyAsks: (name: string, what: string) =>
      `${capital(what)} of "${name}" already ${verb(what, 'ask')} each time.`,
    allToolsSet: (name: string, all: string) =>
      `"${name}" lets all its tools run without asking. To undo that, pass ${all} as tool, or leave tool out.`,
    asksNow: (name: string, what: string) => `${capital(what)} of "${name}" ${verb(what, 'ask')} each time again.`,
    pluginPath: 'Give the plugin folder as an absolute path.',
    noPluginThere: (path: string) => `No plugin (.claude-plugin/plugin.json) found in ${path}.`,
    pluginAlready: (path: string) => `${path} is already added.`,
    pluginsMax: (max: number) => `You can add up to ${max} plugins.`,
    pluginAdded: (path: string) => `Added the plugin ${path}.`,
    pluginRemoved: (path: string) => `Removed the plugin ${path}.`,
    pluginChanged: (from: string, to: string) => `Moved the plugin from ${from} to ${to}.`,
    pluginNotAdded: (path: string) => `The plugin ${path} isn't added.`,
    skillRemoved: (name: string) => `Deleted the skill "${name}".`,
    skillAdded: (name: string) => `Added the skill "${name}".`,
    skillSaved: (name: string) => `Saved the skill "${name}".`,
    skillExists: (name: string) => `There is already a skill "${name}".`,
    skillsMax: (max: number) => `You can add up to ${max} skills.`,
    badSkill: (max: number) =>
      `Give the name in lowercase letters, digits and -, when to use it on one line, and the steps up to ${max} characters.`,
    noSkill: (name: string) => `There is no skill "${name}".`,
    badServerName: "The server's name isn't right.",
    needTool: "Give the tool's name (* for all of them).",
    badToolName: "The tool's name isn't right.",
    needPlugin: 'Give the folder of the plugin to remove.',
    badSkillName: "The skill's name isn't right.",
  },
  oauth: {
    pageDone: 'Signed in. Go back to Jarvis.',
    pageFailed: "Couldn't sign in. Go back to Jarvis and try again.",
    pageStale: 'This sign-in is no longer waiting. Go back to Jarvis and try again.',
    signedIn: (name: string) => `Signed in to the MCP server "${name}". It works from your next message.`,
    failed: (name: string) => `Couldn't sign in to the MCP server "${name}". Please try again.`,
    expired: (name: string) => `The sign-in to the MCP server "${name}" took over 5 minutes and was stopped.`,
    signedOut: (name: string) => `Signed out of the MCP server "${name}".`,
    notSignedOut: "The Keychain didn't let the sign-in go.",
    notMoved: "The Keychain didn't let the old sign-in go, so the change to the server wasn't saved.",
    refused: {
      'no-keychain': 'Signing in needs the macOS Keychain, so it only works on a Mac.',
      'not-http': 'Only an http or sse server can be signed in to.',
      'own-authorization': 'This server has its own Authorization header, so it is not signed in to.',
      'no-oauth': "This server doesn't ask for a sign-in.",
      'not-https': "This server's sign-in page isn't https, so it was declined.",
      'no-registration': 'This server gives no way to register Jarvis, so it cannot be signed in to yet.',
      unreachable: "Couldn't reach this server's sign-in.",
      'not-opened': "Couldn't open the browser.",
      failed: "Couldn't start the sign-in.",
      changed: 'This server or its sign-in page changed after the card, so nothing was opened. Ask again to sign in.',
    } as Record<Refusal, string>,
  },
  always: {
    entry: (item: { server: string; uri: string }) => `${item.uri} (${item.server})`,
    unread: (entries: readonly string[]) =>
      `Couldn't read ${entries.join(', ')} from what Jarvis always loads. Going on with the rest.`,
    unreadEntry: (entry: string, why: string) => `${entry} (${why})`,
    noServer: (server: string) => `the MCP server ${server} hasn't been added`,
    timeout: (seconds: number) => `not read within ${seconds} seconds`,
    noText: 'it has no text',
    listBroken: "it isn't in the right shape",
    listUnreadable: "it can't be read",
    duplicate: 'The same entry is in the list twice.',
    badUri: "The resource URI isn't right (for example notes:///today.md).",
    badServer: 'Write the server as the name of an MCP server you added.',
    badList: (max: number) => `List files, or an MCP server's name and a resource URI, up to ${max}.`,
    soulTooLong: (max: number) => `SOUL.md can be up to ${max} characters.`,
    soulNotKept: "SOUL.md couldn't be written.",
  },
  commands: {
    send: { name: 'Send', description: 'Send what is in the field, like pressing its send button' },
    off: (line: string) => `${line} (off)`,
    entry: (name: string, target: string) => `${name}: ${target}`,
    problems: {
      'too-many': `Up to ${MAX_COMMANDS} commands.`,
      'missing-send': 'The built-in Send command stays in the list, and it is the only one that sends.',
      'duplicate-id': 'Two commands have the same id.',
      'duplicate-name': 'Two commands have the same name.',
      'bad-id': 'An id is letters, digits, - and _, up to 64.',
      'reserved-id': `An id cannot be "${NO_COMMAND}", which stands for no command.`,
      'bad-name': `A name is one line, 1 to ${MAX_COMMAND_NAME} characters.`,
      'bad-description': `A description is up to ${MAX_COMMAND_DESCRIPTION} characters.`,
      'bad-url': 'A web address starts with http:// or https://.',
      'bad-app': "Write the app's name as in Applications, or its bundle id, on one line.",
      'bad-snippet': `Text to type is one line, up to ${MAX_COMMAND_SNIPPET} characters.`,
      'bad-list': 'Each command has a name, a description, on or off, and what it does.',
    } as Record<CommandProblem, string>,
  },
  memoryWork: {
    importing: (origin: string) => `Bring ${origin} into memory`,
    dreaming: 'Daily dreaming',
  },
  scheduled: {
    failed: 'This run did not finish.',
    stopped: 'This run was stopped.',
    noReport: 'It left no report.',
  },
};

function verb(what: string, plural: string): string {
  return what.startsWith('the tool ') ? `${plural}s` : plural;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type Words = typeof en;
