const PATH_LIKE = /(?<![A-Za-z0-9._~@+\-/\\])[A-Za-z0-9._~@+\-/]*\/[A-Za-z0-9._~@+\-/]*/g;
const EXTENSION = /\.[A-Za-z][A-Za-z0-9]{0,9}$/;
const EXTENSIONS = /(?:\.[A-Za-z][A-Za-z0-9]{0,9})+$/;
const ROOTED = /^(?:\/|~\/|\.{1,2}\/)/;

export interface FilePath {
  from: number;
  to: number;
  name: { from: number; to: number };
}

export function filePaths(text: string): FilePath[] {
  const found: FilePath[] = [];
  for (const match of text.matchAll(PATH_LIKE)) {
    const whole = match[0].replace(/\.+$/, '');
    if (!/[A-Za-z]/.test(whole)) continue;
    const segments = whole.split('/').filter((segment) => segment !== '');
    const last = segments.at(-1);
    if (last === undefined) continue;
    const isPath =
      ROOTED.test(whole) ||
      whole.endsWith('/') ||
      segments.length >= 3 ||
      segments.some((segment) => /^\.[^.]/.test(segment)) ||
      EXTENSION.test(last);
    if (!isPath) continue;
    const from = match.index;
    const lastAt = from + whole.lastIndexOf(last);
    const bare = last.replace(/^\.+/, '');
    const stem = bare.replace(EXTENSIONS, '');
    const name = /[A-Za-z0-9]/.test(stem) ? stem : bare;
    const nameFrom = lastAt + (last.length - bare.length);
    found.push({
      from,
      to: from + whole.length,
      name: /[A-Za-z0-9]/.test(name) ? { from: nameFrom, to: nameFrom + name.length } : { from, to: from },
    });
  }
  return found;
}

export function pathsByName(text: string): string {
  let out = '';
  let at = 0;
  for (const path of filePaths(text)) {
    out += text.slice(at, path.from) + text.slice(path.name.from, path.name.to);
    at = path.to;
  }
  return out + text.slice(at);
}
