import {
  blockOf,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  historyOf,
  type InputRule,
  InsertSlice,
  isCollapsed,
  lifecycleFacet,
  type NodeKey,
  override,
  type Plugin,
  point,
  provide,
  rangeOf,
  replace,
  select,
  sliceText,
  widthOf,
} from '../../core';
import { hostOf } from '../../core/reader';
import { sliceClipboardMeta } from '../../core/transfer';

export type MediaPasteMatcher = (
  editor: Editor,
  rawUrl: string
) => ElementNode | null;

const MEDIA_PASTE_RULES = new WeakMap<InputRule, MediaPasteMatcher>();
const MEDIA_PASTE_PROMOTE_EFFECT = 'media.paste-promote';

export const registerMediaPasteMatcher = (
  rule: InputRule,
  matcher: MediaPasteMatcher
): void => {
  MEDIA_PASTE_RULES.set(rule, matcher);
};

export const getMediaPasteMatcher = (
  rule: InputRule
): MediaPasteMatcher | undefined => MEDIA_PASTE_RULES.get(rule);

const isPlainEmptyParagraph = (node: ElementNode, isEmpty: boolean): boolean =>
  isEmpty &&
  node.type === 'paragraph' &&
  node.listType === undefined &&
  node.listStyleType === undefined &&
  node.indent === undefined &&
  node.indentStart === undefined &&
  node.textAlign === undefined;

export function buildMediaPasteFacets(
  nodeType: string,
  pasteMatchers: readonly MediaPasteMatcher[]
): Plugin[] {
  if (pasteMatchers.length === 0) return [];
  return [
    override(
      InsertSlice,
      ({ input, next, tx }) => {
        const range = rangeOf(tx.state.selection);
        if (!range || !isCollapsed(range) || hostOf(tx).isDry) return next();
        const blk = blockOf(tx, range.anchor);
        if (!blk || !isPlainEmptyParagraph(blk.node, blk.start === blk.end)) {
          return next();
        }
        const meta = sliceClipboardMeta(input);
        if (meta && meta.plain === undefined) return next();
        const raw = meta?.plain ?? sliceText(tx.state, input);
        if (/[\r\n]/.test(raw)) return next();
        const trimmed = raw.trim();
        if (!/^https?:\/\/\S+$/i.test(trimmed)) return next();
        const editor = editorOf(tx);
        let promoted: ElementNode | null = null;
        for (const match of pasteMatchers) {
          promoted = match(editor, trimmed);
          if (promoted) break;
        }
        if (!promoted) return next();
        const done = next();
        if (done) {
          tx.emit(MEDIA_PASTE_PROMOTE_EFFECT, {
            blockKey: blk.key,
            node:
              nodeType === promoted.type
                ? promoted
                : { ...promoted, type: nodeType },
          });
        }
        return done;
      },
      { precedence: 'high' }
    ),
    provide(lifecycleFacet, {
      key: `${nodeType}-paste-promote`,
      onCommit({ editor, receipt }) {
        const hit = receipt.change.effects.find(
          (e) =>
            e.key === MEDIA_PASTE_PROMOTE_EFFECT &&
            typeof e.value === 'object' &&
            e.value !== null &&
            (e.value as Readonly<{ node?: { type?: string } }>).node?.type ===
              nodeType
        );
        if (!hit) return;
        const { blockKey, node } = hit.value as Readonly<{
          blockKey: NodeKey;
          node: ElementNode;
        }>;
        const history = historyOf(editor);
        history?.boundary();
        editor.update((tx) => {
          const blk = elementOf(tx, blockKey);
          if (!blk) return;
          const trailing: ElementNode = {
            children: [{ text: '' }],
            type: 'paragraph',
          };
          replace(tx, blk.at, blk.end + 1, blk.root, [node, trailing]);
          const afterMedia = blk.at + widthOf(tx.state, node);
          select(tx, point(afterMedia + 1, blk.root));
        });
        history?.boundary();
      },
    }),
  ];
}
