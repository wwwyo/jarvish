#!/usr/bin/env node
// Run by Claude Code for each hook Jarvis registers. Passes the hook's JSON to the wrapper and prints the
// wrapper's answer, which Claude Code reads as the hook's output. Plain JavaScript so it starts fast.
//
// If the wrapper cannot be reached, a hook that waits for the person (a permission request, Claude's own
// AskUserQuestion, an MCP server's request for input) is answered no, since Claude Code would otherwise wait on a screen nobody sees; every other
// hook does nothing.
//
// Run as `hook.mjs status` (or the app's executable as `hook status`), it is Claude Code's status line instead: what it gets (the model, how full the context
// is) is posted as a StatusLine event, and nothing is printed, since nobody sees that terminal.

const url = process.env.JARVIS_HOOK_URL;
const token = process.env.JARVIS_HOOK_TOKEN;
const statusLine = process.argv.at(-1) === 'status';

let input = '';
for await (const chunk of process.stdin) input += chunk;

let event = null;
let tool = null;
try {
  const hook = JSON.parse(input);
  event = hook.hook_event_name ?? null;
  tool = hook.tool_name ?? null;
  if (statusLine) {
    event = 'StatusLine';
    input = JSON.stringify({ ...hook, hook_event_name: event });
  }
} catch {
  // not JSON: nothing to pass on
}

const NO = 'Jarvis could not ask the owner, so the answer is no.';
const fallback =
  event === 'PermissionRequest'
    ? { hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: { behavior: 'deny', message: NO } } }
    : event === 'PreToolUse' && tool === 'AskUserQuestion'
      ? {
          hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'deny', permissionDecisionReason: NO },
        }
      : event === 'Elicitation'
        ? { hookSpecificOutput: { hookEventName: 'Elicitation', action: 'decline' } }
        : null;
const waitsForPerson = fallback !== null;
// An MCP server's form is asked field by field (elicitation.ts: at most 6 fields, after one card).
const questions = event === 'Elicitation' ? 7 : 1;

let output = null;
if (url && token && event) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: input,
      signal: AbortSignal.timeout(
        waitsForPerson ? Number(process.env.JARVIS_ASK_WAIT_MS ?? 600_000) * questions : statusLine ? 3_000 : 10_000,
      ),
    });
    if (response.ok) {
      const body = await response.json();
      if (body && typeof body === 'object' && Object.keys(body).length > 0) output = body;
    }
  } catch {
    // fall through to the fallback
  }
}

output ??= fallback;
if (output && !statusLine) process.stdout.write(JSON.stringify(output));
process.exit(0);
