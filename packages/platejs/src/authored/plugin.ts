import {
  agentToolFacet,
  proposalScopeFacet,
  SUGGESTED,
  suggestionFacet,
} from '../core/ai-ports';
import { createEditor, type Editor, type EditorOptions } from '../core/editor';
import { type Plugin, provide } from '../core/facet';
import {
  contributionFacet,
  decorationFacet,
  lifecycleFacet,
  pluginStoreFacet,
} from '../core/facets';
import { definePlugin } from '../core/plugin';
import { schemaFacet } from '../core/schema';
import type { DocumentJSON } from '../core/types';
import { THREADS } from '../sync/access';
import { commentTools, suggestionPort } from './agent-tools';
import {
  authoredChange,
  authoredChanges,
  authoredOutcome,
  authoredRanges,
  authoredReviewOf,
  projectAuthoredDocument,
} from './changes';
import { suggestions } from './draw';
import { hydrateReviewProposals, REVIEW_PROPOSALS } from './hydrate-review';
import { closeDesk, deskOf, ledgerOf, openDeskAt, openDeskOf } from './ledger';
import { authoredView, KEY, VIEW } from './reading';
import { authoredThreadRange, exportThreads } from './threads';

/** Configuration options for `AuthoredPlugin`. */
export interface AuthoredOptions {
  /** The `ledger` of what `saveAuthored` returned for this document. */
  readonly saved?: string;
  /** Place replacement insertion widgets after their paired deletion span (for unified diff reading order). */
  readonly insertAfterDelete?: boolean;
}
const OPTIONS: AuthoredOptions = {};
/** The suggestions of an editor, for comments and exports that do not load this module. */
const review = (editor: Editor) => ({
  ledger: ledgerOf(editor),
  lens: { kind: 'base' } as const,
  change: (id: string) => ({ ranges: authoredRanges(editor, id) }),
  groupOf: (id: string) => authoredChange(editor, id),
  outcome: (id: string) => authoredOutcome(editor, id),
  threadRange: (id: string) => authoredThreadRange(editor, id),
});
/**
 * Suggestions and comments next to a document. They are in the log of the document and not in its content, so nothing is
 * written into the text until somebody accepts.
 */
export const AuthoredPlugin = definePlugin({
  key: KEY,
  options: OPTIONS,
  build: ({ options: { saved } }) => [
    provide(pluginStoreFacet, { key: KEY, initialState: VIEW }),
    // Without a plugin that names collections of records, a document can have any.
    provide(
      schemaFacet,
      ({ records }) => {
        if (records.length) {
          records.push({
            names: [SUGGESTED, THREADS, REVIEW_PROPOSALS, 'authored-verdicts'],
          });
        }
      },
      { precedence: 'lowest' }
    ),
    provide(lifecycleFacet, {
      key: KEY,
      mount({ editor }) {
        const desk = deskOf(editor, saved);
        if (saved === undefined) hydrateReviewProposals(editor, desk);
        return () => closeDesk(editor);
      },
      onCommit({ editor, receipt }) {
        for (const run of openDeskOf(editor)?.onCommit ?? []) run(receipt);
      },
    }),
    provide(proposalScopeFacet, {
      // The ledger can take a proposal before this plugin is mounted, so this asks for the desk by its document.
      proposal: (state) => openDeskAt(state)?.activeProposal(state),
    }),
    provide(suggestionFacet, suggestionPort),
    ...commentTools.map((tool) => provide(agentToolFacet, tool)),
    provide(decorationFacet, suggestions),
    provide(contributionFacet, { id: 'authored.changes', value: review }),
    provide(contributionFacet, {
      id: 'authored.reviewOf',
      value: authoredReviewOf,
    }),
    provide(contributionFacet, { id: 'authored.view', value: authoredView }),
    ...(saved !== undefined
      ? [provide(contributionFacet, { id: 'authored.saved', value: saved })]
      : []),
    provide(contributionFacet, {
      id: 'core.exportValue',
      value: exportThreads,
    }),
    provide(contributionFacet, {
      id: 'core.branchValue',
      value: (editor: Editor): DocumentJSON | null =>
        authoredChanges(editor, { state: 'pending' }).length > 0
          ? projectAuthoredDocument(editor, 'accepted')
          : null,
    }),
  ],
});

/** A document with its open suggestions, to save it without a room. */
export interface SavedAuthored {
  readonly value: DocumentJSON;
  readonly ledger: string;
  readonly userId: string;
}
/** Saves a document with its suggestions. In a room, the log of the room has both, and this throws. */
export function saveAuthored(editor: Editor): SavedAuthored {
  const { ledger, editor: base } = deskOf(editor);
  return {
    value: base.doc.toJSON(),
    ledger: ledger.save(),
    userId: base.userId,
  };
}
/** Opens what `saveAuthored` returned, as on a server to export or to review it. */
export function openAuthored(
  { value, ledger, userId }: SavedAuthored,
  {
    plugins = [],
    ...options
  }: Omit<EditorOptions, 'initialValue' | 'userId'> = {}
): Editor {
  const own: Plugin = AuthoredPlugin.configure({ saved: ledger });
  return createEditor({
    ...options,
    userId,
    initialValue: value,
    plugins: [...plugins, own],
  });
}
