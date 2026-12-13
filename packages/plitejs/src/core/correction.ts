import type {
  EditorCorrection,
  EditorCorrectionContext,
  NodeEntry,
  Value,
} from '../interfaces';
import type { AnyEditor as Editor } from '../interfaces/editor';
import { normalizeNodeMatch } from '../utils/node-match';
import { isEditorContent } from './content';
import { getMutationVersion } from './owner-store';
import { withDraftSource } from './recorded-draft';
import { getCorrectionUpdateView } from './transaction-view';

const COMPILED_CORRECTION_MATCH = new WeakMap<
  EditorCorrection,
  ReturnType<typeof normalizeNodeMatch> | null
>();

const getCompiledCorrectionMatch = (correction: EditorCorrection) => {
  let compiled = COMPILED_CORRECTION_MATCH.get(correction);

  if (compiled !== undefined) return compiled;

  const { query } = correction;

  compiled =
    query && query !== 'root'
      ? (normalizeNodeMatch(query.type, query.match) ?? null)
      : null;
  COMPILED_CORRECTION_MATCH.set(correction, compiled);

  return compiled;
};

export const matchesEditorCorrection = (
  entry: NodeEntry,
  correction: EditorCorrection
) => {
  const [node, path] = entry;
  const { query } = correction;

  if (query === 'root') return path.length === 0;
  if (path.length === 0) return false;

  const match = getCompiledCorrectionMatch(correction);

  return match ? match(node, path) : true;
};

/** Run one registered semantic correction against one matching node. */
export const runEditorCorrection = <
  V extends Value,
  TPlugins extends readonly unknown[] = readonly [],
>(
  editor: Editor<V, TPlugins>,
  entry: NodeEntry,
  correction: EditorCorrection<Editor<V, TPlugins>>
) => {
  // A non-content entry, such as a struck suggestion, stays as recorded until
  // its capability decides it.
  if (!isEditorContent(editor, entry[0])) return false;

  const before = getMutationVersion(editor);

  withDraftSource(editor, 'correction', () =>
    correction.correct({
      editor,
      entry,
      tx: getCorrectionUpdateView(editor),
    } as unknown as EditorCorrectionContext<Editor<V, TPlugins>>)
  );

  return getMutationVersion(editor) !== before;
};
