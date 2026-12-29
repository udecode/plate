import {
  AffinityPlugin,
  domLeafSpecFacet,
  editingRuleFacet,
  type Editor,
  injectFacet,
  inputRuleFacet,
  inputRuleVeto,
  markSchema,
  type PluginInputRule,
  provide,
  type Transaction,
} from '../../core';
import { defineBuiltinPlugin } from '../../core/plugin';
import type { BaseInputRule } from '../../core/public-types';
import { isSafeStyleValue } from '../../interchange/css-safety';
import { resolveEditorFromTarget } from '../basic/block-utils';
import {
  applySelectionMarks,
  applySelectionMarkValue,
  readSelectionMarkValue,
  toggleMarkOnSelection,
} from './selection';

/** Returns whether text foreground color is set on `editor`'s selection. */
export const fontColorIsActive = (editor: Editor): boolean =>
  Boolean(readSelectionMarkValue(editor, 'color'));

/** Reads the active text foreground color value on `editor`'s selection. */
export const fontColorValue = (editor: Editor): string | undefined =>
  readSelectionMarkValue(editor, 'color') as string | undefined;

/** Sets the text foreground color mark on `target`. */
export const fontColorSet = (
  target: Editor | Transaction,
  value: string | undefined
): boolean => applySelectionMarkValue(target, 'color', value);

/** Clears the text foreground color mark on `target`. */
export const fontColorClear = (target: Editor | Transaction): boolean =>
  applySelectionMarkValue(target, 'color', undefined);

/** Returns whether text background color is set on `editor`'s selection. */
export const fontBackgroundColorIsActive = (editor: Editor): boolean =>
  Boolean(readSelectionMarkValue(editor, 'backgroundColor'));

/** Reads the active text background color value on `editor`'s selection. */
export const fontBackgroundColorValue = (editor: Editor): string | undefined =>
  readSelectionMarkValue(editor, 'backgroundColor') as string | undefined;

/** Sets the text background color mark on `target`. */
export const fontBackgroundColorSet = (
  target: Editor | Transaction,
  value: string | undefined
): boolean => applySelectionMarkValue(target, 'backgroundColor', value);

/** Clears the text background color mark on `target`. */
export const fontBackgroundColorClear = (
  target: Editor | Transaction
): boolean => applySelectionMarkValue(target, 'backgroundColor', undefined);

/** Returns whether text font family is set on `editor`'s selection. */
export const fontFamilyIsActive = (editor: Editor): boolean =>
  Boolean(readSelectionMarkValue(editor, 'fontFamily'));

/** Reads the active text font family value on `editor`'s selection. */
export const fontFamilyValue = (editor: Editor): string | undefined =>
  readSelectionMarkValue(editor, 'fontFamily') as string | undefined;

/** Sets the text font family mark on `target`. */
export const fontFamilySet = (
  target: Editor | Transaction,
  value: string | undefined
): boolean => applySelectionMarkValue(target, 'fontFamily', value);

/** Clears the text font family mark on `target`. */
export const fontFamilyClear = (target: Editor | Transaction): boolean =>
  applySelectionMarkValue(target, 'fontFamily', undefined);

/** Returns whether text font size is set on `editor`'s selection. */
export const fontSizeIsActive = (editor: Editor): boolean =>
  Boolean(readSelectionMarkValue(editor, 'fontSize'));

/** Reads the active text font size value on `editor`'s selection. */
export const fontSizeValue = (editor: Editor): number | string | undefined =>
  readSelectionMarkValue(editor, 'fontSize') as number | string | undefined;

/** Sets the text font size mark on `target`. */
export const fontSizeSet = (
  target: Editor | Transaction,
  value: number | string | undefined
): boolean => applySelectionMarkValue(target, 'fontSize', value);

/** Clears the text font size mark on `target`. */
export const fontSizeClear = (target: Editor | Transaction): boolean =>
  applySelectionMarkValue(target, 'fontSize', undefined);

/** Returns whether the inline keyboard shortcut mark (`kbd`) is active on `editor`. */
export const kbdIsActive = (editor: Editor): boolean =>
  Boolean(readSelectionMarkValue(editor, 'kbd'));

/** Toggles the inline keyboard shortcut mark (`kbd`) on `target`. */
export const kbdToggle = (target: Editor | Transaction): boolean =>
  toggleMarkOnSelection(target, 'kbd');

/** Returns whether subscript/superscript is active on `editor` (optionally matching `'sub'` or `'sup'`). */
export const scriptIsActive = (editor: Editor, value?: unknown): boolean => {
  const cur = readSelectionMarkValue(editor, 'script');
  const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
  const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
  if (value === 'sub') return cur === 'sub' || curSub;
  if (value === 'sup') return cur === 'sup' || curSup;
  return Boolean(cur) || curSub || curSup;
};

/** Reads the active script mark value (`'sub'`, `'sup'`, or `undefined`) on `editor`. */
export const scriptValue = (editor: Editor): 'sub' | 'sup' | undefined => {
  const cur = readSelectionMarkValue(editor, 'script');
  if (cur === 'sub' || cur === 'sup') return cur;
  if (readSelectionMarkValue(editor, 'subscript')) return 'sub';
  if (readSelectionMarkValue(editor, 'superscript')) return 'sup';
  return undefined;
};

/** Clears subscript and superscript marks on `target`. */
export const scriptClear = (target: Editor | Transaction): boolean =>
  applySelectionMarks(target, {
    script: undefined,
    subscript: undefined,
    superscript: undefined,
  });

/** Sets subscript or superscript mark value on `target`. */
export const scriptSet = (
  target: Editor | Transaction,
  value?: 'sub' | 'sup' | (string & {})
): boolean =>
  applySelectionMarks(target, {
    script: value,
    subscript: undefined,
    superscript: undefined,
  });

/** Toggles `'sub'` or `'sup'` script formatting on `target`. */
export const scriptToggle = (
  target: Editor | Transaction,
  value?: 'sub' | 'sup' | (string & {})
): boolean => {
  if (value !== 'sub' && value !== 'sup') return false;
  const editor = resolveEditorFromTarget(target);
  const cur = readSelectionMarkValue(editor, 'script');
  const legacyKey = value === 'sub' ? 'subscript' : 'superscript';
  const active =
    cur === value || Boolean(readSelectionMarkValue(editor, legacyKey));
  return applySelectionMarks(target, {
    script: active ? undefined : value,
    subscript: undefined,
    superscript: undefined,
  });
};

const defineStyleMarkPlugin = <const TKey extends string>(
  key: TKey,
  format?: (v: unknown) => string | undefined
) =>
  defineBuiltinPlugin({
    build: () => [
      markSchema(key, {
        key,
        property: { kind: 'string', validate: isSafeStyleValue },
      }),
      provide(injectFacet, {
        inject: { nodeProps: { nodeKey: key, styleKey: key } },
        pluginKey: key,
      }),
      provide(domLeafSpecFacet, (marks) => {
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
      }),
    ],
    key,
  });

/** Core plugin for text background color marks. */
export const FontBackgroundColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('backgroundColor');
/** Core plugin for text foreground color marks. */
export const FontColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('color');
/** Core plugin for text font family marks. */
export const FontFamilyPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontFamily');
/** Core plugin for text font size marks. */
export const FontSizePlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontSize', (v) =>
    typeof v === 'number' ? `${v}px` : typeof v === 'string' ? v : undefined
  );

/** Core plugin for inline keyboard shortcut marks. */
export const KbdPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<{
    readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
  }>({
    build: ({ options }) => [
      AffinityPlugin,
      inputRuleVeto.of({ mark: 'kbd' }),
      provide(editingRuleFacet, {
        pluginKey: 'kbd',
        selection: { affinity: 'hard' },
      }),
      provide(domLeafSpecFacet, (marks) =>
        marks.kbd ? { tags: ['kbd'] } : {}
      ),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key: 'kbd' },
        })
      ),
    ],
    key: 'kbd',
    options: { inputRules: undefined },
  });

/** Core plugin for subscript and superscript text marks. */
export const ScriptPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<{
    readonly inputRules?: ReadonlyArray<PluginInputRule | BaseInputRule>;
  }>({
    build: ({ options }) => [
      AffinityPlugin,
      provide(editingRuleFacet, {
        pluginKey: 'script',
        selection: { affinity: 'directional' },
      }),
      provide(domLeafSpecFacet, (marks) => {
        const tags: string[] = [];
        if (marks.subscript || marks.script === 'sub') tags.push('sub');
        if (marks.superscript || marks.script === 'sup') tags.push('sup');
        return tags.length > 0 ? { tags } : {};
      }),
      ...(options.inputRules ?? []).map((rule) =>
        provide(inputRuleFacet, {
          ...(rule as PluginInputRule),
          plugin: { key: 'script' },
        })
      ),
    ],
    key: 'script',
    options: { inputRules: undefined },
  });
