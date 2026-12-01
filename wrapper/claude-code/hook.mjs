#!/usr/bin/env node
// Run by Claude Code for each hook Jarvis registers. Passes the hook's JSON to the wrapper and prints the
// wrapper's answer, which Claude Code reads as the hook's output. Plain JavaScript so it starts fast.
//
// If the wrapper cannot be reached, a permission request is answered no (Claude Code would otherwise wait on
// a screen nobody sees); every other hook does nothing.

const url = process.env.JARVIS_HOOK_URL;
const token = process.env.JARVIS_HOOK_TOKEN;

let input = '';
for await (const chunk of process.stdin) input += chunk;

let event = null;
try {
  event = JSON.parse(input).hook_event_name ?? null;
} catch {
  // not JSON: nothing to pass on
}

const waitsForPerson = event === 'PermissionRequest';
const fallback = waitsForPerson
  ? {
      hookSpecificOutput: {
        hookEventName: 'PermissionRequest',
        decision: { behavior: 'deny', message: 'Jarvis could not ask the owner, so the answer is no.' },
      },
    }
  : null;

let output = null;
if (url && token && event) {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
      body: input,
      signal: AbortSignal.timeout(waitsForPerson ? Number(process.env.JARVIS_ASK_WAIT_MS ?? 600_000) : 10_000),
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
if (output) process.stdout.write(JSON.stringify(output));
process.exit(0);
