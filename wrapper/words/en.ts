// The words the wrapper writes for the owner in English (when neither their pick nor the Mac's language gives
// another): questions on the cards, notices, the panel's step labels and what a change in the settings window
// came to. ja.ts has the same words in Japanese.
// What Jarvis itself reads (tool descriptions, tool results, built-in instructions) is not here.

/** Labels as said in a sentence: "a, b or c". */
const spokenList = (labels: readonly string[]) =>
  labels.length > 1 ? `${labels.slice(0, -1).join(', ')} or ${labels.at(-1)}` : (labels[0] ?? '');

export const en = {
  /** A step on a permission card, turned into the question, as one would check with a person. */
  ask: (step: string) => `Can I ${step.charAt(0).toLowerCase()}${step.slice(1)}?`,
  /** A step auto mode's safety check stopped. */
  blocked: (step: string) => `Auto mode's safety check stopped this: ${step}.`,
  allow: 'Allow',
  deny: "Don't allow",
  /** Allows the tool now and lets it run without asking from now on. */
  alwaysAllow: 'Always allow',
  /** A permission is read as the question alone; the card and plain words answer it. */
  spokenPermission: (question: string) => question,
  /** The question and its options by their labels, asked as a person would, without telling the owner what to say. */
  spokenOptions: (question: string, labels: readonly string[]) => `${question} ${spokenList(labels)}?`,
  /** A form card: filled in on the card, never by voice. */
  spokenForm: (question: string) => `${question} Fill it in on the card.`,

  step: {
    runCommand: (what: string | null) => (what ? `Run a command (${what})` : 'Run a command'),
    writeFile: (path: string | null) => (path ? `Change the file ${path}` : 'Change a file'),
    readPage: (host: string | null) => (host ? `Read a page on ${host}` : 'Read a web page'),
    searchWeb: 'Search the web',
    writeCode: 'Write code to use tools',
    /** A tool by its name, cut at `__`: `["notion", "search"]` is the server notion's tool search. */
    /** An MCP server asks the owner to open a page (to sign in or confirm something there). */
    openServerPage: (server: string, host: string) => `Open a page on ${host} for ${server}`,
    /** An MCP server asks the owner to answer or confirm something. */
    answerServer: (server: string) => `Answer ${server}'s request`,
    callTool: (parts: readonly string[]) =>
      parts.length > 1 ? `Use ${parts.slice(1).join(' ')} of ${parts[0]}` : `Use ${parts[0] ?? ''}`,
    operateMac: 'Use the Mac',
    openApp: (app: string) => `Open ${app}`,
    openUrl: (where: string, url: string) => `Open ${url} in ${where}`,
    inBrowser: 'the browser',
    ownTab: 'the Jarvis tab in your Chrome',
    ownBrowser: "Jarvis's own browser",
    quitApp: (app: string) => `Quit ${app}`,
    usePageTool: (tool: string, doing: string) => `Use the page's tool "${tool}" (${doing})`,
    window: 'the window',
    focusWindow: (name: string) => `Bring ${name} to the front`,
    resizeWindow: (name: string) => `Change the size of ${name}`,
    moveWindow: (name: string) => `Move ${name}`,
    arrangeWindow: (name: string) => `Arrange ${name}`,
    screen: 'the screen',
    page: 'the page',
    act: (where: string, action: string, typed: string | null, doing: string) =>
      `${action}${typed ? ` "${typed}"` : ''} in ${where} (${doing})`,
    actions: {
      click: 'Click',
      type: 'Type',
      fill: 'Type',
      clear: 'Clear',
      press: 'Press a key',
      select: 'Choose',
      toggle: 'Switch',
      check: 'Tick',
      uncheck: 'Untick',
      expand: 'Open',
      collapse: 'Close',
      focus: 'Select',
      scroll: 'Scroll',
    } as Record<string, string>,
    actVisual: (title: string) => `Move the parts of the visual "${title}"`,
    connectServer: (name: string) => `Connect the MCP server "${name}"`,
    changeServer: (name: string) => `Change the MCP server "${name}"`,
    allowTools: (name: string, what: string) =>
      `Let ${what} of the MCP server "${name}" run without asking from now on`,
    addPlugin: 'Add a Claude Code plugin',
    addSkill: (name: string) => `Add the skill "${name}"`,
    rewriteSkill: (name: string) => `Rewrite the skill "${name}"`,
    keepVariable: (name: string) => `Keep the variable ${name}`,
    changeVariable: (name: string) => `Change the value of the variable ${name}`,
    /** Debug mode's restart (debug.ts): pull main, build Jarvis.app, quit this one and open the new one. */
    restartPulled: 'Pull main, rebuild Jarvis and restart it',
    signIn: (method: string) => `Sign Claude Code in with ${method}`,
    removeApiKey: 'Remove the Anthropic API key from the Keychain and go back to the Claude subscription',
    permissionMode: (mode: string) => `Change the permission mode to "${mode}"`,
  },

  setup: {
    subscription: 'Claude subscription (Pro / Max)',
    apiKey: 'Anthropic API key',
    apiKeyBilling: 'Anthropic bills the API key for what is used, apart from the subscription.',
    modes: {
      auto: 'Auto',
      default: 'Ask each time',
      acceptEdits: 'Allow file edits',
      bypassPermissions: 'Never ask',
    } as Record<string, string>,
    neverAskWarning: 'Runs anything without asking, deleting files and running commands included.',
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
    visual: 'Check the visual',
    windows: 'Look over the windows',
    vocabulary: 'Sort the words to listen for',
    settings: 'Open the settings window',
    clear: 'Start the conversation over',
    mute: 'Mute the microphone',
    extensions: 'Look at what was added',
    tune: 'Adjust the settings',
    restart: 'Rebuild and restart Jarvis',
    logs: "Read Jarvis's logs",
    check: (script: string) => `Run the ${script} check`,
  },

  /** An MCP server's request for input (an elicitation), asked on the card field by field. */
  elicit: {
    yes: 'Yes',
    no: 'No',
    /** Turns the whole request down. */
    decline: 'Decline',
    /** Sends what was filled in on the card. */
    send: 'Send',
    /** A form to fill in on the card. */
    form: (server: string) => `${server} asks you to fill this in.`,
    /** It wanted something the card can't take (several picks). */
    unsupported: (server: string) => `${server} asked for something the card can't take yet, so it was declined.`,
    notHttps: (server: string) => `${server} asked to open a page that isn't https, so it was declined.`,
    /** The page could not be opened. */
    notOpened: (server: string) => `Couldn't open the page ${server} asked for.`,
  },

  notice: {
    couldNotStart: "Jarvis couldn't start. Please try again.",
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
      `Jarvis's tool for operating the Mac (agent-desktop) didn't run: ${why}. Run bun install in the jarvish folder, then restart Jarvis.`,
    /** How a restart from debug mode ended (debug.ts). */
    restarted: (build: string | null) =>
      build ? `Jarvis was rebuilt and restarted (${build}).` : 'Jarvis was restarted.',
    /** `why` is desktop:restart's notPulled: branch, changes, apart or fetch. */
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
    /** A change that works from the next message on. */
    applied: (done: string) =>
      `${done} It works from your next message (Jarvis restarts, and the conversation carries on).`,
    headers: (names: readonly string[]) => `Headers: ${names.join(', ')}`,
    secretHeaders: (names: readonly string[]) => `Headers in the Keychain: ${names.join(', ')}`,
    secretsLetGo: (names: readonly string[]) =>
      `\nThe header values kept in the Keychain (${names.join(', ')}) will be let go.`,
    noKeychain: 'Keeping a variable needs the macOS Keychain, so it only works on a Mac.',
    variableNotKept: "The Keychain didn't keep the value, so nothing was saved.",
    variableNotLetGo: "The Keychain didn't let the value go, so the variable is still kept.",
    badVariableName: 'Name a variable with letters, digits and _ (up to 64), not starting with a digit or JARVIS_.',
    badVariableValue: 'Give the value on one line (up to 4000 characters).',
    variablesMax: (max: number) => `You can keep up to ${max} variables.`,
    variableSaved: (name: string) => `Kept the variable ${name}.`,
    variableRemoved: (name: string) => `Removed the variable ${name}.`,
    noVariable: (name: string) => `There is no variable ${name}.`,
    variableInUse: (name: string, servers: readonly string[]) =>
      `${servers.join(', ')} ${servers.length > 1 ? 'use' : 'uses'} ${name}. Change ${servers.length > 1 ? 'them' : 'it'} first.`,
    oldHeaders: (server: string) =>
      `${server} still has header values kept from before variables. They move into variables when Jarvis starts again; name a variable after that.`,
    keptInUrl: (names: readonly string[]) =>
      `A variable kept in Jarvis (${names.join(', ')}) can't be in url. Put it in a header instead.`,
    variables: (names: readonly string[]) => `Environment variables passed: ${names.join(', ')}`,
    allowed: (what: string) => `Tools used without asking: ${what}`,
    asksAgain: (what: string) => `\nThe tools that ran without asking (${what}) will ask each time again.`,
    badServer: 'Give name in letters, digits, - and _ (up to 40), type as http, sse or stdio, and url as a URL.',
    reserved: (name: string) => `"${name}" is the name of Jarvis's own server, so it can't be used.`,
    stdioCommand: 'A stdio server needs command (the command that starts it).',
    stdioNoUrl: "A stdio server doesn't take url or headers.",
    needsUrl: (type: string) => `A ${type} server needs url.`,
    urlScheme: 'url must be http or https.',
    noLoginInUrl: `Don't put a user name or password in url. Write it in headers as \${VARIABLE_NAME} (for example, Authorization: Bearer \${SERVICE_TOKEN}).`,
    noCommand: (type: string) => `A ${type} server doesn't take command, args or env.`,
    headerKey: (header: string) =>
      `Don't write the key in the header ${header} itself. Keep it in a variable and write \${NAME} (for example, Bearer \${NOTION_TOKEN}).`,
    keyWritten: (where: string) =>
      `Don't write the key in ${where} itself. Keep it in a variable and write \${NAME} (for example, \${SERVICE_API_KEY}).`,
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
  always: {
    /** An entry of the always-load list: the resource and its server. */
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
    badUri: "The resource URI isn't right (for example memory:///USER.md).",
    badServer: 'Write the server as the name of an MCP server you added.',
    badList: (max: number) => `List files, or an MCP server's name and a resource URI, up to ${max}.`,
    soulTooLong: (max: number) => `SOUL.md can be up to ${max} characters.`,
    soulNotKept: "SOUL.md couldn't be written.",
  },
};

/** The verb for what a change is about: one tool takes "runs", all of them "run". */
function verb(what: string, plural: string): string {
  return what.startsWith('the tool ') ? `${plural}s` : plural;
}

function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export type Words = typeof en;
