export const VARIABLE = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;

export function onlyVariables(value: string): boolean {
  if (!value.match(VARIABLE)) return false;
  return (
    value
      .replace(VARIABLE, '')
      .replace(/^\s*(?:Bearer|Basic|Token|Bot)\b/i, '')
      .trim() === ''
  );
}

export const HEADER_NAME = /^[A-Za-z0-9-]{1,80}$/;
