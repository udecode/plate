import { isSafeObjectKey } from './detached.internal';
import { IMPORT_META, diagnose } from './import-core.internal';
import { customMarkFor } from './import-custom-mappers.internal';
import type { Fields, ImportState } from './import-types.internal';

const STANDARD_MARK_RE =
  /^(?:bold|code|highlight|italic|kbd|strikethrough|sub|sup|underline)$/u;
const MARK_ALIASES: Readonly<Record<string, string>> = {
  b: 'bold',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strike: 'strikethrough',
  strong: 'bold',
  subscript: 'sub',
  superscript: 'sup',
  u: 'underline',
};

export const applyStandardMark = (
  target: Fields,
  name: string,
  s?: ImportState,
  path?: string
): boolean => {
  const c = Object.hasOwn(MARK_ALIASES, name)
    ? MARK_ALIASES[name]
    : STANDARD_MARK_RE.test(name)
      ? name
      : '';
  if (!c) return false;
  if (c === 'sub' || c === 'sup') {
    if (s && target.script && target.script !== c) {
      diagnose(s, 'dropped-mark', path ?? '$', name);
    }
    target.script = c;
  } else {
    target[c] = true;
  }
  return true;
};

export const readTextMarks = (
  s: ImportState,
  raw: Fields,
  path: string,
  skipDefault?: boolean,
  onLink?: (url: unknown) => void,
  skipKeys?: ReadonlySet<string>
): Fields => {
  const marks: Fields = { [IMPORT_META]: [path, 'text'] };
  for (const key in raw) {
    if (
      !Object.hasOwn(raw, key) ||
      key === 'text' ||
      !isSafeObjectKey(key) ||
      skipKeys?.has(key)
    ) {
      continue;
    }
    const val = raw[key];
    if (val == null || val === false) continue;
    const kp = `${path}.${key}`;
    const custom = customMarkFor(s, key, { type: key, value: val }, kp);
    if (custom) {
      Object.assign(marks, custom);
    } else if (key === 'script') {
      if (val === 'sub' || val === 'sup') {
        if (marks.script && marks.script !== val) {
          diagnose(s, 'dropped-mark', kp, key);
        }
        marks.script = val;
      } else {
        diagnose(s, 'dropped-mark', kp, key);
      }
    } else if (s.markMap && Object.hasOwn(s.markMap, key)) {
      if (!skipDefault || val !== 'default') marks[s.markMap[key]] = val;
    } else if (key === 'link' && onLink) {
      onLink(val);
    } else if (!(val === true && applyStandardMark(marks, key, s, kp))) {
      diagnose(s, 'dropped-mark', kp, key);
    }
  }
  return marks;
};
