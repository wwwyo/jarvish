// How a header value of an MCP server the owner adds is read, shared by the wrapper (which checks it) and the
// settings window (which decides where the value is kept). A value written only as ${NAME}s, after an optional
// scheme such as Bearer, names environment variables and stays in the settings; any other value the owner types
// in the settings window is a secret, kept in the macOS Keychain (wrapper/mcp-secrets.ts).

/** An environment variable named in a value, as ${NAME}. */
export const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

/** Whether a value holding a key is written only as ${NAME}s (after an optional scheme such as Bearer). */
export function onlyVariables(value: string): boolean {
  if (!value.match(VARIABLE)) return false;
  return (
    value
      .replace(VARIABLE, '')
      .replace(/^\s*(?:Bearer|Basic|Token|Bot)\b/i, '')
      .trim() === ''
  );
}

/** A header's name as HTTP takes it. */
export const HEADER_NAME = /^[A-Za-z0-9-]{1,80}$/;
