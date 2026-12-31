import { type Editor, ends, hasPlugin, rangeOf } from '../../core';
import {
  readAISelectionExcerpt,
  serializeAIEditContext,
  serializeAISelectionMarkdown,
  serializeAIVisibleMarkdown,
  targetBelow,
  visibleIds,
} from '../context';
import type { AIFinishOptions, AITarget, AIVisibilityLens } from '../types';

/** What an inline request does with the document. */
export type InlineAIIntent = 'ask' | 'comment' | 'edit' | 'generate' | 'table';

type Block = Readonly<{ markdown: string; ref: string }>;
/** What a request tells the model. */
export type InlineContext = Readonly<{
  /** What to comment on. */
  blocks?: readonly Block[];
  intent: InlineAIIntent;
  lockedContext?: string;
  /** The whole document. */
  markdown?: string;
  /** The answer that a follow-up refines. */
  previousDraft?: string;
  prompt: string;
  selectionMarkdown?: string;
  tableCells?: readonly Block[];
}>;
type Request =
  | string
  | Readonly<{
      ctx: InlineContext;
      /** Where the answer goes. Nowhere for a question and for comments. */
      start?: Pick<AIFinishOptions, 'delivery' | 'place'> &
        Readonly<{ target: AITarget }>;
    }>;

function isSelecting(editor: Editor): boolean {
  const { selection } = editor.state;
  if (selection && selection.kind !== 'text') return true;
  const range = rangeOf(selection);
  return !!range && ends(range).from !== ends(range).to;
}
const refine = (prompt: string, draft: string): string =>
  [
    'Refine your previous draft according to this follow-up instruction. Return the complete revised draft only, for the same selection and position.',
    `<follow-up>\n${prompt}\n</follow-up>`,
    `<previous-draft>\n${draft}\n</previous-draft>`,
  ].join('\n\n');

/** Reads what a request needs from the document, as far as the lens shows it. A text says why there is no request. */
export function requestFor(
  editor: Editor,
  lens: AIVisibilityLens,
  {
    canComment = (each) => hasPlugin(each, 'comments'),
    intent: wanted,
    previousDraft,
    prompt,
  }: Readonly<{
    canComment?: ((editor: Editor) => boolean) | undefined;
    intent?: InlineAIIntent | undefined;
    previousDraft: string | null;
    prompt: string;
  }>
): Request {
  const isAnyEdit = wanted === undefined ? isSelecting(editor) : false;
  const edit =
    isAnyEdit || wanted === 'edit' || wanted === 'table'
      ? serializeAIEditContext(editor, { lens })
      : null;
  const intent = edit
    ? edit.cells
      ? 'table'
      : 'edit'
    : (wanted ?? 'generate');
  const base = {
    intent,
    prompt: previousDraft ? refine(prompt, previousDraft) : prompt,
    ...(previousDraft && { previousDraft }),
  };
  if (edit) {
    const { cells, lockedContext, markdown, target } = edit;
    if (!target) {
      return cells
        ? 'AI cannot edit the selected cells.'
        : 'AI cannot edit this selection: it is locked or hidden.';
    }
    if (!cells) {
      return {
        ctx: {
          ...base,
          ...(lockedContext && { lockedContext }),
          selectionMarkdown: markdown,
        },
        start: { target },
      };
    }
    const tableCells = cells.map(({ id, markdown: text }) => ({
      markdown: text,
      ref: id,
    }));
    return {
      ctx: { ...base, tableCells },
      // Answers for cells are read best in their cells.
      start: {
        target,
        ...(hasPlugin(editor, 'authored') && { delivery: 'suggest' }),
      },
    };
  }
  const ids = visibleIds(editor, lens);
  if (intent === 'comment') {
    if (!canComment(editor)) return 'AI comments need the comments plugin.';
    const shown = isSelecting(editor)
      ? readAISelectionExcerpt(editor, lens).blockIds
      : ids;
    const blocks = shown.flatMap((id) => {
      const markdown = serializeAIVisibleMarkdown(editor, [id], lens);
      return markdown ? [{ markdown, ref: id }] : [];
    });
    return blocks.length
      ? { ctx: { ...base, blocks } }
      : 'There is nothing visible to comment on.';
  }
  const markdown = serializeAIVisibleMarkdown(editor, ids, lens);
  const selectionMarkdown = serializeAISelectionMarkdown(editor, {
    includeSelectionMarkers: isSelecting(editor),
    lens,
  });
  const target = intent === 'generate' ? targetBelow(editor, lens) : null;
  if (intent === 'generate' && !target) {
    return 'There is no place for the answer.';
  }
  return {
    ctx: {
      ...base,
      ...(markdown && { markdown }),
      ...(selectionMarkdown && { selectionMarkdown }),
    },
    ...(target && { start: { place: 'below', target } }),
  };
}
