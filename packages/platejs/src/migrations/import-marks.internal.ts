import { isSafeObjectKey } from '../core/clone';
import { IMPORT_META, recordDiagnostic } from './import-core.internal';
import { applyCustomMarkMapper } from './import-custom-mappers.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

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
  target: UnknownRecord,
  markName: string,
  state?: ImportState,
  path?: string
): boolean => {
  const canonical = Object.hasOwn(MARK_ALIASES, markName)
    ? MARK_ALIASES[markName]
    : STANDARD_MARK_RE.test(markName)
      ? markName
      : '';
  if (!canonical) return false;
  if (canonical === 'sub' || canonical === 'sup') {
    if (state && target.script && target.script !== canonical) {
      recordDiagnostic(state, 'dropped-mark', path ?? '$', markName);
    }
    target.script = canonical;
  } else {
    target[canonical] = true;
  }
  return true;
};

export const readTextMarks = (
  state: ImportState,
  rawMarks: UnknownRecord,
  path: string,
  cssPropertyMap: Readonly<Record<string, string>>,
  skipDefaultValue?: boolean,
  onLink?: (url: unknown) => void,
  skipKeys?: ReadonlySet<string>
): UnknownRecord => {
  const marks: UnknownRecord = { [IMPORT_META]: [path, 'text'] };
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
    const customMark = applyCustomMarkMapper(
      state,
      key,
      { type: key, value },
      keyPath
    );
    if (customMark) {
      Object.assign(marks, customMark);
    } else if (key === 'script') {
      if (value === 'sub' || value === 'sup') {
        if (marks.script && marks.script !== value) {
          recordDiagnostic(state, 'dropped-mark', keyPath, key);
        }
        marks.script = value;
      } else {
        recordDiagnostic(state, 'dropped-mark', keyPath, key);
      }
    } else if (Object.hasOwn(cssPropertyMap, key)) {
      if (!skipDefaultValue || value !== 'default') {
        marks[cssPropertyMap[key]] = value;
      }
    } else if (key === 'link' && onLink) {
      onLink(value);
    } else if (
      !(value === true && applyStandardMark(marks, key, state, keyPath))
    ) {
      recordDiagnostic(state, 'dropped-mark', keyPath, key);
    }
  }
  return marks;
};
