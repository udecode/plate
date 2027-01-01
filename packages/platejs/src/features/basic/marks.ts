import {
  defineInputRule,
  definePlugin,
  domLeafSpecFacet,
  draw,
  type Editor,
  hasMark,
  type InputRule,
  inputRuleVeto,
  keymap,
  markSchema,
  type Plugin,
  provide,
  type Shortcuts,
  toggleMark,
} from '../../core';

/** Toggles an inline basic mark key on `editor`'s current selection. */
export function toggleBasicMark(editor: Editor, mark: string): void {
  editor.update((tx) => {
    toggleMark(tx, mark, true);
  });
}

/** Returns whether an inline basic mark key is active on `editor`'s current selection. */
export function isBasicMarkActive(editor: Editor, mark: string): boolean {
  return hasMark(editor, mark);
}

/** Returns whether bold formatting is active on `editor`. */
export const boldIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'bold');

/** Toggles bold formatting on `editor`. */
export const boldToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'bold');

/** Returns whether italic formatting is active on `editor`. */
export const italicIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'italic');

/** Toggles italic formatting on `editor`. */
export const italicToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'italic');

/** Returns whether underline formatting is active on `editor`. */
export const underlineIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'underline');

/** Toggles underline formatting on `editor`. */
export const underlineToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'underline');

/** Returns whether strikethrough formatting is active on `editor`. */
export const strikethroughIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'strikethrough');

/** Toggles strikethrough formatting on `editor`. */
export const strikethroughToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'strikethrough');

/** Returns whether inline code formatting is active on `editor`. */
export const codeIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'code');

/** Toggles inline code formatting on `editor`. */
export const codeToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'code');

/** Returns whether highlight formatting is active on `editor`. */
export const highlightIsActive = (editor: Editor): boolean =>
  isBasicMarkActive(editor, 'highlight');

/** Toggles highlight formatting on `editor`. */
export const highlightToggle = (editor: Editor): void =>
  toggleBasicMark(editor, 'highlight');

/** Configuration options accepted by basic mark plugins. */
interface BasicMarkPluginOptions {
  readonly inputRules?: readonly InputRule[];
  readonly shortcuts?: Shortcuts;
}

const defineMarkPlugin = <const TKey extends string>(
  key: TKey,
  tag: string,
  shortcut?: string,
  extra: readonly Plugin[] = []
) =>
  definePlugin<BasicMarkPluginOptions>({
    build: ({ options }) => [
      markSchema(key),
      provide(
        domLeafSpecFacet,
        {
          reads: [],
          renderer: (value) => (value ? draw({ tag }) : null),
          type: key,
        },
        { precedence: 'low' }
      ),
      keymap(key, {
        toggle: {
          handler: ({ editor }) => {
            toggleBasicMark(editor, key);
            return true;
          },
          keys: shortcut,
        },
      }),
      ...(options.shortcuts ? [keymap(key, options.shortcuts)] : []),
      ...(options.inputRules ?? []).flatMap((rule) =>
        defineInputRule({ ...rule, pluginKey: rule.pluginKey ?? key })
      ),
      ...extra,
    ],
    key,
    options: {},
  });

/** Headless mark plugin toggling bold inline text formatting. */
export const BoldPlugin =
  /*#__PURE__*/
  defineMarkPlugin('bold', 'strong', 'mod+b');
/** Headless mark plugin toggling italic inline text formatting. */
export const ItalicPlugin =
  /*#__PURE__*/
  defineMarkPlugin('italic', 'em', 'mod+i');
/** Headless mark plugin toggling underline inline text formatting. */
export const UnderlinePlugin =
  /*#__PURE__*/
  defineMarkPlugin('underline', 'u', 'mod+u');
/** Headless mark plugin toggling strikethrough inline text formatting. */
export const StrikethroughPlugin =
  /*#__PURE__*/
  defineMarkPlugin('strikethrough', 's');
/** Headless mark plugin toggling inline code formatting. */
export const CodePlugin =
  /*#__PURE__*/
  defineMarkPlugin('code', 'code', 'mod+e', [
    /*#__PURE__*/
    inputRuleVeto({ mark: 'code' }),
  ]);
/** Headless mark plugin toggling inline text highlight formatting. */
export const HighlightPlugin =
  /*#__PURE__*/
  defineMarkPlugin('highlight', 'mark');
