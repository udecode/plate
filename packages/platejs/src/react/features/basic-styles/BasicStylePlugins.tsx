import {
  ElementApi,
  type Descendant,
  type EditorCommit,
  type NodeKey,
} from '../../../core';
import {
  BaseBookmarkPlugin,
  BaseFontBackgroundColorPlugin,
  BaseFontColorPlugin,
  BaseFontFamilyPlugin,
  BaseFontSizePlugin,
  BaseFormattingPlugin,
  BaseLineHeightPlugin,
  BasePageFlowPlugin,
  BaseParagraphBorderPlugin,
  BaseParagraphShadingPlugin,
  BaseTextAlignPlugin,
  isParagraphBorder,
  isParagraphShading,
} from '../../../features/basic-styles/lib';
import { NavigationFeedbackPlugin, toReactPlugin } from '../../core';
import type { Editor } from '../../editor/Editor';
import { redrawBlocks } from '../../internal/block-redraws';

const hasParagraphStyle = (node: Descendant | undefined) =>
  Boolean(
    node &&
    ElementApi.isElement(node) &&
    (isParagraphBorder(node.paragraphBorder) ||
      isParagraphShading(node.paragraphShading))
  );

const redrawAdjacentParagraphStyles = (
  editor: Editor,
  commit: EditorCommit
) => {
  if (
    !commit.changed.has('structure') &&
    !commit.changed.has('properties') &&
    !commit.changed.has('replace')
  ) {
    return;
  }

  const before = commit.before.children;
  const after = commit.after.children;
  const maxLength = Math.max(before.length, after.length);
  const indices = new Set<number>();

  for (let i = 0; i < maxLength; i += 1) {
    if (before[i] === after[i]) continue;
    if (
      hasParagraphStyle(before[i]) ||
      hasParagraphStyle(after[i]) ||
      hasParagraphStyle(after[i - 1]) ||
      hasParagraphStyle(after[i + 1])
    ) {
      if (i > 0 && i - 1 < after.length) indices.add(i - 1);
      if (i + 1 < after.length) indices.add(i + 1);
    }
  }

  if (indices.size === 0) return;

  const keys: NodeKey[] = [];

  for (const index of indices) {
    const key = editor.key([index]);

    if (key) keys.push(key);
  }

  if (keys.length > 0) redrawBlocks(editor, keys);
};

export const FontBackgroundColorPlugin = toReactPlugin(
  BaseFontBackgroundColorPlugin
);
export const FontColorPlugin = toReactPlugin(BaseFontColorPlugin);
export const FontFamilyPlugin = toReactPlugin(BaseFontFamilyPlugin);
export const FontSizePlugin = toReactPlugin(BaseFontSizePlugin);
export const LineHeightPlugin = toReactPlugin(BaseLineHeightPlugin);
/** Block-level pagination and print flow hints (`keepWithNext`, `keepLinesTogether`, `pageBreakBefore`, `widowControl`) for React editors. */
export const PageFlowPlugin = toReactPlugin(BasePageFlowPlugin);
export const TextAlignPlugin = toReactPlugin(BaseTextAlignPlugin);

/** Block-level paragraph borders with live adjacent-paragraph border collapse updates. */
export const ParagraphBorderPlugin = toReactPlugin(
  BaseParagraphBorderPlugin
).extend({
  on: {
    commit({ commit, editor }) {
      redrawAdjacentParagraphStyles(editor, commit);
    },
  },
});

/** Full-width paragraph background shading with live adjacent-paragraph margin collapse updates. */
export const ParagraphShadingPlugin = toReactPlugin(
  BaseParagraphShadingPlugin
).extend({
  on: {
    commit({ commit, editor }) {
      redrawAdjacentParagraphStyles(editor, commit);
    },
  },
});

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
        const key = editor.key(entry.path);
        const scrollAndFlash = () => {
          if (!readOnly) editor.api.dom.focus();

          const liveEntry = key ? editor.read.nodes.get(key) : undefined;
          const targetPath = liveEntry ? liveEntry[1] : entry.path;
          const startPoint = editor.read((state) =>
            state.points.start(targetPath)
          );

          editor.api.dom.scrollIntoView(startPoint ?? targetPath, {
            block: 'start',
            scrollMode: 'always',
          });

          const navigation = editor.plugin(NavigationFeedbackPlugin);

          if (key && navigation.installed) {
            navigation.api.flashTarget({ key });
          }
        };

        if (key && editor.api.dom.reveal(key)) {
          requestAnimationFrame(scrollAndFlash);
        } else {
          scrollAndFlash();
        }
      }

      return true;
    },
  }),
});
