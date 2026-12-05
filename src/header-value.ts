// How a header value of an MCP server the owner adds is read, shared by the wrapper (which checks it) and the
// settings window (which lists the variables a server names). A value is kept as it is written; a key is written as
// ${NAME}, after an optional scheme such as Bearer, naming a variable the owner keeps in Jarvis (its value in the
// macOS Keychain, wrapper/variables.ts) or one from the environment.

/** A variable named in a value, as ${NAME}. */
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
