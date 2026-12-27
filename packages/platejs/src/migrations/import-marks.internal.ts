import { isSafeObjectKey } from '../core/clone';
import { IMPORT_META, diagnose } from './import-core.internal';
import { customMarkFor } from './import-custom-mappers.internal';
import type { ImportState, Fields } from './import-types.internal';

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
  markName: string,
  s?: ImportState,
  path?: string
): boolean => {
  const canonical = Object.hasOwn(MARK_ALIASES, markName)
    ? MARK_ALIASES[markName]
    : STANDARD_MARK_RE.test(markName)
      ? markName
      : '';
  if (!canonical) return false;
  if (canonical === 'sub' || canonical === 'sup') {
    if (s && target.script && target.script !== canonical) {
      diagnose(s, 'dropped-mark', path ?? '$', markName);
    }
    target.script = canonical;
  } else {
    target[canonical] = true;
  }
  return true;
};

export const readTextMarks = (
  s: ImportState,
  rawMarks: Fields,
  path: string,
  skipDefaultValue?: boolean,
  onLink?: (url: unknown) => void,
  skipKeys?: ReadonlySet<string>
): Fields => {
  const marks: Fields = { [IMPORT_META]: [path, 'text'] };
  for (const key in rawMarks) {
    if (
      !Object.hasOwn(rawMarks, key) ||
      key === 'text' ||
      !isSafeObjectKey(key) ||
      skipKeys?.has(key)
    ) {
      continue;
    }
    const value = rawMarks[key];
    if (value == null || value === false) continue;
    const keyPath = `${path}.${key}`;
    const customMark = customMarkFor(s, key, { type: key, value }, keyPath);
    if (customMark) {
      Object.assign(marks, customMark);
    } else if (key === 'script') {
      if (value === 'sub' || value === 'sup') {
        if (marks.script && marks.script !== value) {
          diagnose(s, 'dropped-mark', keyPath, key);
        }
        marks.script = value;
      } else {
        diagnose(s, 'dropped-mark', keyPath, key);
      }
    } else if (s.markMap && Object.hasOwn(s.markMap, key)) {
      if (!skipDefaultValue || value !== 'default') {
        marks[s.markMap[key]] = value;
      }
    } else if (key === 'link' && onLink) {
      onLink(value);
    } else if (!(value === true && applyStandardMark(marks, key, s, keyPath))) {
      diagnose(s, 'dropped-mark', keyPath, key);
    }
  }
  return marks;
};
