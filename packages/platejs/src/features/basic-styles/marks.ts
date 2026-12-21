import { definePlugin as _defineCorePlugin } from '../../core';
import { isSafeStyleValue } from '../../interchange/css-safety';
import {
  applySelectionMarkValue,
  readSelectionMarkValue,
  toggleMarkOnSelection,
} from './selection';

const defineStyleMarkPlugin = <const TKey extends string>(
  key: TKey,
  format?: (v: unknown) => string | undefined
) => {
  const cap = key[0].toUpperCase() + key.slice(1);
  return _defineCorePlugin({
    commands: ({ editor }) =>
      ({
        clear: () => applySelectionMarkValue(editor, key, undefined),
        [`clear${cap}`]: () => applySelectionMarkValue(editor, key, undefined),
        set: (val: any) => applySelectionMarkValue(editor, key, val),
        [`set${cap}`]: (val: any) => applySelectionMarkValue(editor, key, val),
      }) as Record<`set${Capitalize<TKey>}`, (v: any) => boolean> &
        Record<`clear${Capitalize<TKey>}`, () => boolean> & {
          readonly clear: () => boolean;
          readonly set: (v: any) => boolean;
        },
    dom: {
      leaf: (marks) => {
        const raw = marks[key];
        const cssVal = format
          ? format(raw)
          : typeof raw === 'string' && raw
            ? raw
            : undefined;
        return cssVal
          ? {
              className: `editor-${key}`,
              style: { [key]: cssVal },
              tags: ['span'],
            }
          : {};
      },
    },
    inject: { nodeProps: { nodeKey: key, styleKey: key } },
    schema: {
      mark: { key, property: { kind: 'string', validate: isSafeStyleValue } },
    },
    key,
    read: ({ editor }) => ({
      isActive: () => Boolean(readSelectionMarkValue(editor, key)),
      value: () => readSelectionMarkValue(editor, key) as any,
    }),
  });
};

/** Core plugin for text background color marks. */
export const BaseFontBackgroundColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('backgroundColor');
/** Core plugin for text foreground color marks. */
export const BaseFontColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('color');
/** Core plugin for text font family marks. */
export const BaseFontFamilyPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontFamily');
/** Core plugin for text font size marks. */
export const BaseFontSizePlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontSize', (v) =>
    typeof v === 'number' ? `${v}px` : typeof v === 'string' ? v : undefined
  );

/** Core plugin for inline keyboard shortcut marks. */
export const BaseKbdPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      toggle: () => toggleMarkOnSelection(editor, 'kbd'),
    }),
    contributions: [
      {
        point: { id: 'input-rules.veto' },
        value: { mark: 'kbd' },
      },
    ],
    dom: { leaf: (marks) => (marks.kbd ? { tags: ['kbd'] } : {}) },
    key: 'kbd',
    read: ({ editor }) => ({
      isActive: () => Boolean(readSelectionMarkValue(editor, 'kbd')),
    }),
  });

/** Core plugin for subscript and superscript text marks. */
export const BaseScriptPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () => {
        applySelectionMarkValue(editor, 'script', undefined);
        applySelectionMarkValue(editor, 'subscript', undefined);
        return applySelectionMarkValue(editor, 'superscript', undefined);
      },
      set: (value?: 'sub' | 'sup' | (string & {})) => {
        if (value === 'sub') {
          applySelectionMarkValue(editor, 'superscript', undefined);
          applySelectionMarkValue(editor, 'subscript', undefined);
          return applySelectionMarkValue(editor, 'script', 'sub');
        }
        if (value === 'sup') {
          applySelectionMarkValue(editor, 'subscript', undefined);
          applySelectionMarkValue(editor, 'superscript', undefined);
          return applySelectionMarkValue(editor, 'script', 'sup');
        }
        return applySelectionMarkValue(editor, 'script', value);
      },
      toggle: (value?: 'sub' | 'sup' | (string & {})) => {
        const cur = readSelectionMarkValue(editor, 'script');
        const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
        const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
        if (value === 'sub') {
          const active = cur === 'sub' || curSub;
          applySelectionMarkValue(editor, 'superscript', undefined);
          applySelectionMarkValue(editor, 'subscript', undefined);
          return applySelectionMarkValue(
            editor,
            'script',
            active ? undefined : 'sub'
          );
        }
        if (value === 'sup') {
          const active = cur === 'sup' || curSup;
          applySelectionMarkValue(editor, 'subscript', undefined);
          applySelectionMarkValue(editor, 'superscript', undefined);
          return applySelectionMarkValue(
            editor,
            'script',
            active ? undefined : 'sup'
          );
        }
        return false;
      },
      toggleSubscript: () => toggleMarkOnSelection(editor, 'subscript'),
      toggleSuperscript: () => toggleMarkOnSelection(editor, 'superscript'),
    }),
    dom: {
      leaf: (marks) => {
        const tags: string[] = [];
        if (marks.subscript || marks.script === 'sub') tags.push('sub');
        if (marks.superscript || marks.script === 'sup') tags.push('sup');
        return tags.length > 0 ? { tags } : {};
      },
    },
    key: 'script',
    read: ({ editor }) => ({
      isActive: (value?: unknown) => {
        const cur = readSelectionMarkValue(editor, 'script');
        const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
        const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
        if (value === 'sub') return cur === 'sub' || curSub;
        if (value === 'sup') return cur === 'sup' || curSup;
        return Boolean(cur) || curSub || curSup;
      },
      value: () => {
        const cur = readSelectionMarkValue(editor, 'script');
        if (cur === 'sub' || cur === 'sup') return cur;
        if (readSelectionMarkValue(editor, 'subscript')) return 'sub';
        if (readSelectionMarkValue(editor, 'superscript')) return 'sup';
        return undefined;
      },
    }),
  });
