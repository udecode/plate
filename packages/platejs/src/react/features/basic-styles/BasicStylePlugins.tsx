import {
  BaseBookmarkPlugin,
  BaseFontBackgroundColorPlugin,
  BaseFontColorPlugin,
  BaseFontFamilyPlugin,
  BaseFontSizePlugin,
  BaseFormattingPlugin,
  BaseLineHeightPlugin,
  BaseTextAlignPlugin,
} from '../../../features/basic-styles/lib';
import { NavigationFeedbackPlugin, toReactPlugin } from '../../core';

export const FontBackgroundColorPlugin = toReactPlugin(
  BaseFontBackgroundColorPlugin
);
export const FontColorPlugin = toReactPlugin(BaseFontColorPlugin);
export const FontFamilyPlugin = toReactPlugin(BaseFontFamilyPlugin);
export const FontSizePlugin = toReactPlugin(BaseFontSizePlugin);
export const LineHeightPlugin = toReactPlugin(BaseLineHeightPlugin);
export const TextAlignPlugin = toReactPlugin(BaseTextAlignPlugin);

/** Clear formatting and transform text capitalization in React editors, with `clear` bound to `Mod+\`. */
export const FormattingPlugin = toReactPlugin(BaseFormattingPlugin, {
  shortcuts: { clear: { keys: ['mod+\\', 'mod+backslash'] } },
});

/** User-authored document bookmarks with DOM scroll, focus, and highlight navigation. */
export const BookmarkPlugin = toReactPlugin(BaseBookmarkPlugin).extend({
  api: ({ editor, read, update }) => ({
    /** Move selection (when editable), focus, scroll into view, and flash the target `#bookmark`. */
    jump: (target: string): boolean => {
      const entry = read.find(target);

      if (!entry) return false;

      const readOnly = editor.read.view.isReadOnly();
      const domRoot = editor.api.dom.root();

      if (!readOnly && !update.jump(entry.slug)) return false;

      if (domRoot) {
        if (!readOnly) editor.api.dom.focus();

        const startPoint = editor.read((state) =>
          state.points.start(entry.path)
        );

        if (startPoint) editor.api.dom.scrollIntoView(startPoint);

        const key = editor.key(entry.path);
        const navigation = editor.plugin(NavigationFeedbackPlugin);

        if (key && navigation.installed) {
          navigation.api.flashTarget({ key });
        }
      }

      return true;
    },
  }),
});
