// The values the owner types on a card's fields (AskRequest.secrets): an MCP server's token, sent once with the
// click that allows, to the wrapper, which keeps it only in the macOS Keychain. Never shown back, spoken or kept here.
import type { AskSecret } from '../wrapper/events.ts';

/** A header value as the Keychain keeps it (wrapper/mcp-secrets.ts): printable ASCII on one line. */
const VALUE = /^[\x20-\x7e]{1,2000}$/;

/**
 * What goes with the click: the fields typed in, trimmed, by name (an empty field is left out), or the label of
 * the first field whose value the Keychain could not keep.
 */
export function cardSecrets(
  fields: readonly AskSecret[],
  typed: Readonly<Record<string, string>>,
): { values: Record<string, string> } | { bad: string } {
  const values: Record<string, string> = {};
  for (const field of fields) {
    const value = typed[field.name]?.trim() ?? '';
    if (value === '') continue;
    if (!VALUE.test(`${field.prefix ?? ''}${value}`)) return { bad: field.label };
    values[field.name] = value;
  }
  return { values };
}
