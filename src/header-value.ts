export const PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function onlyPlaceholders(value: string): boolean {
  if (!value.match(PLACEHOLDER)) return false;
  return (
    value
      .replace(PLACEHOLDER, '')
      .replace(/^\s*(?:Bearer|Basic|Token|Bot)\b/i, '')
      .trim() === ''
  );
}

export const HEADER_NAME = /^[A-Za-z0-9-]{1,80}$/;
