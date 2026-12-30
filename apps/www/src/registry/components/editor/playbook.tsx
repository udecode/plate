'use client';

import { cn } from 'cn';
import {
  BookOpenCheck,
  CheckIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  FlagIcon,
  LockIcon,
  LockOpenIcon,
  MapPinIcon,
  MessageSquareTextIcon,
} from 'lucide-react';
import {
  type Block,
  byId,
  deleteRange,
  type DocumentJSON,
  elementOf,
  hasPlugin,
  insertBlocks,
  insertText,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  point,
  provide,
  rangeOf,
  removeNode,
  replace,
  selectionOf,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredChange,
  authoredChanges,
  authoredPropose,
  authoredWithdraw,
  projectAuthoredDocument,
} from 'platejs/authored';
import {
  CommentsPlugin,
  commentsCreateThread,
  commentsSetActive,
} from 'platejs/comments';
import { scrollEditorIntoView, viewFacet } from 'platejs/dom';
import {
  type ClauseEvaluationResult,
  type ClauseMatch,
  type ClausePlaybook,
  type ClausePosition,
  type FieldTransferRecord,
  type PlaybookClauseRule,
  type PlaybookDocumentInput,
  type PlaybookElementNode,
  buildClauseContainer,
  computeWordBlackline,
  evaluatePlaybook,
  extractPlaybookNodeText,
  matchDocumentClauses,
  planFallbackSwap,
} from 'platejs/labs/playbook';
import { LockPlugin, isOwnLocked, lockNodes, unlockNodes } from 'platejs/lock';
import { useIsOwnLocked } from 'platejs/lock/react';
import {
  type Editor,
  EditorElement,
  type EditorElementProps,
  nodeView,
  useEditor,
  useEditorReadOnly,
  useEditorSelector,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from '@/components/ui/sheet';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/components/ui/tooltip';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import { LockKit } from './lock';
import { BaseClausePlugin, CLAUSE_TYPE } from './playbook-plugin';

type SeverityBucket = 'compliant' | 'dealbreaker' | 'negotiable';

type AppliedProposal = Readonly<{
  changeId: string;
  clauseOccurrenceId: string;
  commentThreadId?: string;
  positionLabel: string;
  /** Severity before the proposal, so an applied card keeps its place. */
  severity: SeverityBucket;
}>;

type ClauseReview = Readonly<{
  applied?: AppliedProposal;
  body: string;
  result: ClauseEvaluationResult;
  rule: PlaybookClauseRule;
  sectionBadge: string | null;
  severity: SeverityBucket;
}>;

type ReanchoredBlock = Readonly<{
  clauseId: string;
  first: boolean;
  last: boolean;
}>;

type PlaybookContextValue = Readonly<{
  activeClauseId: string | null;
  applyProposal: (
    review: ClauseReview,
    position: ClausePosition
  ) => Promise<boolean>;
  applyingClauseId: string | null;
  dismissClause: (clauseId: string) => void;
  dismissedIds: ReadonlySet<string>;
  evaluationByClauseId: ReadonlyMap<string, ClauseReview>;
  notice: string | null;
  onSelectClause: (clauseId: string | null) => void;
  playbook: ClausePlaybook;
  /** Blocks of clauses that lost their container, by block id. */
  reanchoredBlocks: ReadonlyMap<string, ReanchoredBlock>;
  restoreDismissed: () => void;
  /** `false` while the document cannot be projected for review. */
  reviewable: boolean;
  unmatchedRedFlags: readonly string[];
}>;

const PlaybookContext = React.createContext<PlaybookContextValue | null>(null);

/** Review state shared by clause rails, the panel, and the toolbar. */
export function usePlaybookContext() {
  const context = React.useContext(PlaybookContext);

  if (!context) {
    throw new Error('Render playbook review UI inside <PlaybookProvider>.');
  }

  return context;
}

export const ClausePlugin = BaseClausePlugin;

// Hang the rail in the editor's left gutter so clause text shares a left edge
// with unmanaged headings; drop heading top margin because the rail pads it.
const CLAUSE_RAIL =
  '-ms-2.5 border-s-2 ps-2 pe-2 transition-colors sm:-ms-4.5 sm:ps-4 sm:pe-3 [&_:is(h1,h2,h3,h4,h5,h6)]:mt-0';

const RAIL_TONE: Readonly<
  Record<SeverityBucket, Readonly<{ active: string; rest: string }>>
> = {
  compliant: {
    active: 'border-emerald-500 bg-emerald-500/[0.06]',
    rest: 'border-emerald-500/50',
  },
  dealbreaker: {
    active: 'border-destructive bg-destructive/[0.04]',
    rest: 'border-destructive/75',
  },
  negotiable: {
    active: 'border-amber-500 bg-amber-500/[0.07]',
    rest: 'border-amber-500/75',
  },
};

const railTone = (severity: SeverityBucket, active: boolean) =>
  RAIL_TONE[severity][active ? 'active' : 'rest'];

function ClauseLockButton({
  locked,
  nodeKey,
}: {
  locked: boolean;
  nodeKey: NodeKey;
}) {
  const editor = useEditor();
  const label = locked ? 'Unlock clause' : 'Lock clause';

  return (
    <TooltipProvider>
      <Tooltip>
        <TooltipTrigger asChild>
          <button
            aria-label={label}
            aria-pressed={locked}
            className={cn(
              'extend-touch-target absolute end-1.5 top-1.5 z-10 inline-flex h-6 items-center gap-1 rounded-full text-xs text-muted-foreground transition-[color,background-color,opacity] outline-none select-none hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring',
              locked
                ? 'bg-muted px-2'
                : 'w-6 justify-center opacity-0 group-hover/clause:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-70'
            )}
            contentEditable={false}
            data-clause-lock={locked ? 'locked' : 'unlocked'}
            data-editor-root-chrome-ignore="true"
            type="button"
            onClick={(event) => {
              event.stopPropagation();
              editor.update((tx) => {
                if (locked) unlockNodes(tx, { at: nodeKey });
                else lockNodes(tx, { at: nodeKey });
              });
            }}
            onMouseDown={(event) => event.preventDefault()}
          >
            {locked ? (
              <LockIcon aria-hidden="true" className="size-3" />
            ) : (
              <LockOpenIcon aria-hidden="true" className="size-3" />
            )}
            {locked && 'Locked'}
          </button>
        </TooltipTrigger>
        <TooltipContent>{label}</TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

export function ClauseElement(props: EditorElementProps) {
  const clauseId =
    typeof props.element.clauseId === 'string'
      ? props.element.clauseId
      : undefined;
  const ownLocked = useIsOwnLocked(props.nodeKey);
  const readOnly = useEditorReadOnly();
  const playbook = React.useContext(PlaybookContext);
  const review = clauseId
    ? playbook?.evaluationByClauseId.get(clauseId)
    : undefined;
  const active = review !== undefined && playbook?.activeClauseId === clauseId;

  return (
    <EditorElement
      {...props}
      className={cn(
        'group/clause relative my-2.5 rounded-e-md py-1.5',
        CLAUSE_RAIL,
        review
          ? railTone(review.severity, active)
          : 'border-border data-[locked=true]:border-primary/40'
      )}
      data-active={active || undefined}
      data-clause-id={clauseId}
      data-locked={ownLocked || undefined}
      data-severity={review?.severity}
      data-slot="clause"
      onClick={review && (() => playbook?.onSelectClause(clauseId ?? null))}
    >
      {(ownLocked || !readOnly) &&
        (readOnly ? (
          <span
            className="absolute end-1.5 top-1.5 z-10 inline-flex h-6 items-center gap-1 rounded-full bg-muted px-2 text-xs text-muted-foreground select-none"
            contentEditable={false}
            data-editor-root-chrome-ignore="true"
          >
            <LockIcon aria-hidden="true" className="size-3" />
            Locked
          </span>
        ) : (
          <ClauseLockButton locked={ownLocked} nodeKey={props.nodeKey} />
        ))}
      {props.children}
    </EditorElement>
  );
}

// The redline reads the same in the document as in the proposal card, whoever
// wrote it. A changed clause shows its rail instead of one bar per block.
const REDLINE_COLORS = [
  '[&_[data-suggestion-kind~=insert]]:[--suggestion-fg:var(--color-emerald-700)]!',
  '[&_[data-suggestion-kind~=insert]]:[--suggestion-bg:color-mix(in_oklab,var(--color-emerald-500)_15%,transparent)]!',
  '[&_[data-suggestion-kind~=insert]]:[--suggestion-hover:color-mix(in_oklab,var(--color-emerald-500)_24%,transparent)]!',
  'dark:[&_[data-suggestion-kind~=insert]]:[--suggestion-fg:var(--color-emerald-400)]!',
  '[&_[data-suggestion-kind~=delete]]:[--suggestion-fg:var(--destructive)]!',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:rounded-xs',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:bg-destructive/15!',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:text-destructive!',
  '[&_[data-suggestion-kind~=delete]:not([data-editor-node=element])]:decoration-destructive/75!',
  '[&_[data-slot=clause][data-suggestion-kind~=insert]]:border-emerald-500!',
  '[&_[data-slot=clause][data-suggestion-kind~=delete]]:border-destructive/75!',
  '[&_[data-slot=clause][data-suggestion-kind~=delete]]:bg-transparent!',
  '[&_[data-slot=clause][data-suggestion]]:after:content-none!',
  '[&_[data-slot=clause][data-suggestion]_[data-editor-node=element]]:after:content-none!',
].join(' ');

export const PlaybookKit = [
  ClausePlugin,
  nodeView({
    component: ClauseElement,
    type: ClausePlugin.key,
  }),
  provide(viewFacet, ({ host }) => {
    const classes = REDLINE_COLORS.split(/\s+/).filter(Boolean);
    host.classList.add(...classes);
    return () => {
      host.classList.remove(...classes);
    };
  }),
  ...LockKit,
];

type DraftWord = Readonly<{ from: number; text: string; to: number }>;

/** `start` is the index of the first draft word the hunk covers or precedes. */
type RedlineHunk =
  | Readonly<{ kind: 'equal'; start: number; words: DraftWord[] }>
  | Readonly<{
      added: string[];
      kind: 'change';
      removed: DraftWord[];
      start: number;
    }>;

/**
 * Word-level redline from a clause's current text to a playbook position. The
 * proposal card renders it and `applyFallbackSwap` commits it, so the preview
 * and the tracked change cannot disagree.
 */
const buildClauseRedline = (
  draft: string,
  target: string
): readonly RedlineHunk[] => {
  const draftWords = [...draft.matchAll(/\S+/gu)].map((match) => ({
    from: match.index,
    text: match[0],
    to: match.index + match[0].length,
  }));
  const targetWords = target.match(/\S+/gu) ?? [];
  const blackline = computeWordBlackline(draft, target);
  // A truncated diff omits words, so it cannot be replayed on the document.
  const tokens = blackline.diffTruncated
    ? [
        { kind: 'delete', text: draft },
        { kind: 'insert', text: target },
      ]
    : blackline.tokens;
  const hunks: RedlineHunk[] = [];
  let draftIndex = 0;
  let targetIndex = 0;

  for (const token of tokens) {
    for (const _word of token.text.match(/\S+/gu) ?? []) {
      const start = draftIndex;
      const before = draftWords[draftIndex];
      const after = targetWords[targetIndex];
      if (token.kind !== 'insert') draftIndex += 1;
      if (token.kind !== 'delete') targetIndex += 1;

      const last = hunks.at(-1);
      // The blackline ignores case and quote style; a redline must not.
      if (token.kind === 'equal' && before.text === after) {
        if (last?.kind === 'equal') last.words.push(before);
        else hunks.push({ kind: 'equal', start, words: [before] });
        continue;
      }

      const change =
        last?.kind === 'change'
          ? last
          : { added: [], kind: 'change' as const, removed: [], start };
      if (change !== last) hunks.push(change);
      if (token.kind !== 'insert') change.removed.push(before);
      if (token.kind !== 'delete') change.added.push(after);
    }
  }

  return hunks;
};

type TextEdit = Readonly<{ from: number; insert: string; to: number }>;

/** Offsets into the draft text, in document order. */
const toTextEdits = (hunks: readonly RedlineHunk[]): readonly TextEdit[] =>
  hunks.flatMap((hunk, index) => {
    if (hunk.kind === 'equal') return [];

    const previous = hunks[index - 1];
    const next = hunks[index + 1];
    const previousEnd =
      previous?.kind === 'equal' ? previous.words.at(-1)?.to : undefined;
    const nextStart = next?.kind === 'equal' ? next.words[0]?.from : undefined;
    const added = hunk.added.join(' ');
    const first = hunk.removed[0];
    const last = hunk.removed.at(-1);

    if (first && last) {
      if (added) return [{ from: first.from, insert: added, to: last.to }];

      // A pure deletion takes one neighboring space with it.
      return [
        nextStart === undefined
          ? { from: previousEnd ?? first.from, insert: '', to: last.to }
          : { from: first.from, insert: '', to: nextStart },
      ];
    }
    if (nextStart !== undefined) {
      return [{ from: nextStart, insert: `${added} `, to: nextStart }];
    }

    const at = previousEnd ?? 0;

    return [
      {
        from: at,
        insert: previousEnd === undefined ? added : ` ${added}`,
        to: at,
      },
    ];
  });

const isHeading = (node: Readonly<{ type?: unknown }>) =>
  node.type === 'heading';

/** The text a position puts under its heading. */
const getPositionBody = (position: ClausePosition) =>
  position.blocks && position.blocks.length > 0
    ? position.blocks
        .filter((block) => !isHeading(block))
        .map((block) => extractPlaybookNodeText(block))
        .join('\n')
    : (position.text ?? '').trim();

const getClauseHeading = (
  document: PlaybookDocumentInput,
  { startIndex }: Readonly<{ startIndex: number }>
): PlaybookElementNode | null => {
  const block = document.children[startIndex];
  if (!block) return null;

  const candidate = block.type === CLAUSE_TYPE ? block.children[0] : block;

  return isElementNode(candidate) && isHeading(candidate) ? candidate : null;
};

const SECTION_NUMBER_RE =
  /^\s*(?:(?:section|article|clause)\s+)?(\d+(?:\.\d+)*(?:\([a-z0-9]+\))?)[.):]?\s+/i;

/**
 * Gives a replacement clause the section number the document already uses. The
 * template's own number is a placeholder.
 */
const keepSectionNumber = (
  replacement: PlaybookElementNode,
  heading: PlaybookElementNode | null
): PlaybookElementNode => {
  const number =
    heading && SECTION_NUMBER_RE.exec(extractPlaybookNodeText(heading))?.[0];
  const [title, ...body] = replacement.children;
  if (!number || !isElementNode(title) || !isHeading(title)) {
    return replacement;
  }

  const [text, ...rest] = title.children;
  if (!isTextNode(text)) return replacement;

  return {
    ...replacement,
    children: [
      {
        ...title,
        children: [
          {
            ...text,
            text: `${number}${text.text.replace(SECTION_NUMBER_RE, '')}`,
          },
          ...rest,
        ],
      },
      ...body,
    ],
  };
};

const createOccurrenceId = (clauseId: string) =>
  `occ_${clauseId}_${crypto.randomUUID().slice(0, 8)}`;

const findOccurrenceKey = (editor: Editor, occurrenceId: string) => {
  const size = editor.doc.size();
  let matched: NodeKey | undefined;
  for (const [key, , node] of editor.doc.nodes(span(0, size))) {
    if (
      isElementNode(node) &&
      node.type === CLAUSE_TYPE &&
      node.clauseOccurrenceId === occurrenceId
    ) {
      matched = key;
    }
  }
  return matched;
};

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

const insertAfterSelectionBlock = (
  tx: Transaction,
  editor: Editor,
  node: PlaybookElementNode
) => {
  const plateNode = node as unknown as NodeJSON;
  const topBlocks = blocksOf(tx);
  if (topBlocks.length === 0) {
    replace(tx, 0, 0, 'main', [plateNode]);
    return;
  }
  const range = rangeOf(selectionOf(editor));
  const target = range
    ? topBlocks.find(
        (blk) => range.anchor.pos >= blk.at && range.anchor.pos <= blk.end + 1
      )
    : undefined;
  const anchorBlock = target ?? topBlocks.at(-1);
  if (anchorBlock) insertBlocks(tx, [plateNode], anchorBlock.key, 'after');
};

export type ClauseInsertionResult =
  | Readonly<{
      changeId?: string;
      clauseOccurrenceId: string;
      locked: boolean;
      ok: true;
    }>
  | Readonly<{ ok: false; reason: 'lock-refused'; rolledBack: boolean }>
  | Readonly<{ ok: false; reason: 'refused' }>;

/**
 * Inserts a playbook clause container after the selected block (or at the
 * end). A tracked insertion is never locked: locking a pending suggestion
 * would block its own review. If a direct locked insertion cannot be locked,
 * the inserted node is rolled back so an unlocked clause is never left behind.
 */
export function applyClauseInsertion(
  editor: Editor,
  rule: PlaybookClauseRule,
  position: ClausePosition,
  options?: Readonly<{
    fieldValues?: Readonly<Record<string, unknown>>;
    locked?: boolean;
    playbookId?: string;
    playbookVersion?: string;
    tracked?: boolean;
  }>
): ClauseInsertionResult {
  const wantsLock = Boolean(options?.locked && !options?.tracked);
  if (wantsLock && !hasPlugin(editor, LockPlugin)) {
    return { ok: false, reason: 'lock-refused', rolledBack: true };
  }

  const clauseOccurrenceId = createOccurrenceId(rule.clauseId);
  const node = {
    ...buildClauseContainer(rule, position, {
      clauseOccurrenceId,
      fieldValues: options?.fieldValues,
      playbookVersion: options?.playbookVersion,
    }),
    id: `pb_${crypto.randomUUID().slice(0, 10)}`,
  };
  let changeId: string | undefined;
  const inserted = options?.tracked
    ? authoredPropose(
        editor,
        (tx) => {
          insertAfterSelectionBlock(tx, editor, node);
        },
        {
          data: {
            clauseId: rule.clauseId,
            occurrenceId: clauseOccurrenceId,
            ...(options.playbookVersion
              ? { clauseVersion: options.playbookVersion }
              : {}),
            ...(options.playbookId ? { playbookId: options.playbookId } : {}),
          },
        }
      )
    : editor.updateResult((tx) => {
        insertAfterSelectionBlock(tx, editor, node);
      });

  if (inserted.status !== 'committed') return { ok: false, reason: 'refused' };
  if ('id' in inserted && typeof inserted.id === 'string') {
    changeId = inserted.id;
  }
  if (!wantsLock) {
    return {
      ...(changeId ? { changeId } : {}),
      clauseOccurrenceId,
      locked: false,
      ok: true,
    };
  }

  const key = findOccurrenceKey(editor, clauseOccurrenceId);
  let locked = false;
  if (key !== undefined) {
    try {
      locked =
        editor.updateResult((tx) => lockNodes(tx, { at: key })).status ===
        'committed';
    } catch {
      locked = false;
    }
  }

  if (locked) {
    return { clauseOccurrenceId, locked: true, ok: true };
  }

  let rolledBack = false;
  if (key !== undefined) {
    try {
      const removed = editor.updateResult((tx) => {
        if (!elementOf(tx, key)) return false;
        removeNode(tx, key);
        return true;
      });
      rolledBack = removed.status === 'committed' && removed.value;
    } catch {
      rolledBack = false;
    }
  }

  return { ok: false, reason: 'lock-refused', rolledBack };
}

export type FallbackSwapResult =
  | Readonly<{
      changeId?: string;
      clauseOccurrenceId: string;
      fieldsDropped: readonly FieldTransferRecord[];
      fieldsPreserved: readonly FieldTransferRecord[];
      ok: true;
      unlocked: boolean;
    }>
  | Readonly<{
      ok: false;
      reason:
        | 'clause-locked'
        | 'duplicate-clause'
        | 'projection-refused'
        | 'refused'
        | 'stale-match';
      rolledBackLock?: boolean;
    }>;

const sameIds = (left: readonly string[], right: readonly string[]) =>
  left.length === right.length && left.every((id, i) => id === right[i]);

const collectOwnLockedKeys = (editor: Editor, blockIds: readonly string[]) => {
  if (!hasPlugin(editor, LockPlugin)) return [];

  const keys: NodeKey[] = [];
  const seen = new Set<NodeKey>();

  for (const id of blockIds) {
    const rootKey = byId(editor, id);
    if (!rootKey) continue;
    const rootBlk = elementOf(editor, rootKey);
    if (!rootBlk) continue;
    for (const [key, , node] of editor.state.doc.nodes(
      span(rootBlk.at, rootBlk.end + 1, rootBlk.root)
    )) {
      if (!isElementNode(node)) continue;
      if (node.locked === true && !seen.has(key) && isOwnLocked(editor, key)) {
        seen.add(key);
        keys.push(key);
      }
    }
  }

  return keys;
};

/**
 * The body of a clause that is one untouched plain-text paragraph, the only
 * shape a redline can edit in place without losing inline nodes or marks.
 */
const readPlainBody = (blocks: readonly unknown[]) => {
  const first = blocks[0];
  const index = isElementNode(first) && isHeading(first) ? 1 : 0;
  const body = blocks[index];

  if (
    blocks.length !== index + 1 ||
    !isElementNode(body) ||
    body.type !== 'paragraph' ||
    body.authored
  ) {
    return null;
  }

  const leaves = body.children.filter(
    (child) => isTextNode(child) && !child.authored
  );

  return leaves.length === body.children.length
    ? {
        index,
        leaves: leaves.map((leaf) =>
          typeof leaf.text === 'string' ? leaf.text : ''
        ),
      }
    : null;
};

const isSingleParagraph = (position: ClausePosition) =>
  !position.blocks?.length &&
  !!position.text?.trim() &&
  !/\n\s*\n/u.test(position.text.trim());

/**
 * Moves a matched clause to a playbook position as one tracked change. A
 * plain-text clause is redlined word by word where it stands; any other clause
 * is replaced as a whole and keeps its section number.
 * The proposal stores opaque ids only. A locked clause (or a clause with locked
 * descendants) is refused unless `unlockLocked` is set; then only the exact
 * own-locked nodes are unlocked first and restored if the proposal fails or
 * throws.
 */
const projectProposedDocument = (
  editor: Editor
): PlaybookDocumentInput | null => {
  try {
    const doc: DocumentJSON = hasPlugin(editor, AuthoredPlugin)
      ? projectAuthoredDocument(editor, 'accepted')
      : valueOf(editor);
    return doc as unknown as PlaybookDocumentInput;
  } catch {
    return null;
  }
};

export function applyFallbackSwap(
  editor: Editor,
  match: ClauseMatch,
  rule: PlaybookClauseRule,
  targetPosition: ClausePosition,
  playbook: ClausePlaybook,
  options?: Readonly<{ unlockLocked?: boolean }>
): FallbackSwapResult {
  const projectedDoc = projectProposedDocument(editor);

  if (!projectedDoc) return { ok: false, reason: 'projection-refused' };

  const fresh = matchDocumentClauses(projectedDoc, playbook).matches.find(
    (candidate) =>
      candidate.clauseId === match.clauseId &&
      sameIds(candidate.blockIds, match.blockIds)
  );

  if (
    !fresh ||
    fresh.blockIds.length === 0 ||
    fresh.fingerprint !== match.fingerprint
  ) {
    return { ok: false, reason: 'stale-match' };
  }

  if (fresh.duplicateOccurrences && fresh.duplicateOccurrences.length > 0) {
    return { ok: false, reason: 'duplicate-clause' };
  }

  const lockedKeys = collectOwnLockedKeys(editor, fresh.blockIds);

  if (lockedKeys.length > 0 && !options?.unlockLocked) {
    return { ok: false, reason: 'clause-locked' };
  }

  const plan = planFallbackSwap(
    projectedDoc,
    fresh,
    rule,
    targetPosition,
    playbook.version
  );
  const replacementNode = {
    ...keepSectionNumber(
      plan.replacementNode,
      getClauseHeading(projectedDoc, fresh)
    ),
    id: `pb_${crypto.randomUUID().slice(0, 10)}`,
  };

  if (lockedKeys.length > 0) {
    const unlocked = editor.updateResult((tx) => {
      for (const key of lockedKeys) {
        unlockNodes(tx, { at: key });
      }
    });

    if (unlocked.status !== 'committed') {
      return { ok: false, reason: 'refused' };
    }
  }

  let changeId: string | undefined;
  let swapped: ReturnType<typeof authoredPropose<boolean>> | undefined;
  try {
    swapped = authoredPropose(
      editor,
      (tx) => {
        const liveDoc = valueOf(tx);
        const liveMatch = matchDocumentClauses(
          liveDoc as unknown as PlaybookDocumentInput,
          playbook
        ).matches.find(
          (candidate) =>
            candidate.clauseId === match.clauseId &&
            sameIds(candidate.blockIds, fresh.blockIds)
        );
        if (
          !liveMatch ||
          liveMatch.fingerprint !== fresh.fingerprint ||
          (liveMatch.duplicateOccurrences &&
            liveMatch.duplicateOccurrences.length > 0)
        ) {
          return false;
        }

        const topBlocks = blocksOf(tx);
        const topIndexByKey = new Map(
          topBlocks.map((blk, index) => [blk.key, index])
        );
        const matchedBlocks: Block[] = [];
        const indices: number[] = [];

        for (const id of fresh.blockIds) {
          const key = byId(tx, id);
          if (!key) return false;
          const topIdx = topIndexByKey.get(key);
          if (topIdx === undefined) return false;
          const blk = topBlocks[topIdx];
          if (!blk) return false;
          indices.push(topIdx);
          matchedBlocks.push(blk);
        }
        for (let i = 1; i < indices.length; i += 1) {
          if (indices[i] !== indices[i - 1] + 1) return false;
        }

        const blocks = indices.map((index) => liveDoc.children[index]);
        const [first] = blocks;
        const container =
          isElementNode(first) && first.type === CLAUSE_TYPE && !first.authored
            ? first
            : null;
        const body = isSingleParagraph(targetPosition)
          ? readPlainBody(container ? container.children : blocks)
          : null;
        const edits = body
          ? toTextEdits(
              buildClauseRedline(
                body.leaves.join(''),
                getPositionBody(targetPosition)
              )
            )
          : [];

        if (body && edits.length > 0) {
          const bodyBlock = container
            ? (() => {
                const containerBlk = matchedBlocks[0];
                const childBlocks: Block[] = [];
                for (const [childKey, childAt, childNode] of tx.state.doc.nodes(
                  span(containerBlk.start, containerBlk.end, containerBlk.root)
                )) {
                  if (
                    isElementNode(childNode) &&
                    tx.state.doc.resolve(childAt).length === 1
                  ) {
                    const childBlk = elementOf(tx, childKey);
                    if (childBlk) childBlocks.push(childBlk);
                  }
                }
                return childBlocks[body.index] ?? null;
              })()
            : matchedBlocks[body.index];

          if (bodyBlock) {
            for (const { from, insert, to } of [...edits].reverse()) {
              if (insert) {
                const pos = bodyBlock.start + to;
                insertText(tx, insert, span(pos, pos, bodyBlock.root));
              }
              if (to > from) {
                deleteRange(
                  tx,
                  span(
                    bodyBlock.start + from,
                    bodyBlock.start + to,
                    bodyBlock.root
                  )
                );
              }
            }

            return true;
          }
        }

        const firstBlk = matchedBlocks[0];
        const lastBlk = matchedBlocks.at(-1) ?? firstBlk;
        replace(tx, firstBlk.at, lastBlk.end + 1, firstBlk.root, [
          replacementNode as unknown as NodeJSON,
        ]);

        return true;
      },
      {
        data: {
          clauseId: plan.clauseId,
          clauseVersion: plan.clauseVersion,
          occurrenceId: plan.clauseOccurrenceId,
          playbookId: playbook.id,
          positionId: plan.positionId,
        },
      }
    );
    if (swapped.status === 'committed') {
      changeId = swapped.id;
    }
  } catch {
    swapped = undefined;
  }

  if (!swapped || swapped.status !== 'committed' || !swapped.value) {
    let rolledBackLock: boolean | undefined;
    if (lockedKeys.length > 0) {
      const relocked = editor.updateResult((tx) => {
        for (const key of lockedKeys) {
          lockNodes(tx, { at: key });
        }
      });
      rolledBackLock = relocked.status === 'committed';
    }

    return {
      ok: false,
      reason: 'refused',
      ...(rolledBackLock === undefined ? {} : { rolledBackLock }),
    };
  }

  return {
    ...(changeId ? { changeId } : {}),
    clauseOccurrenceId: plan.clauseOccurrenceId,
    fieldsDropped: plan.fieldsDropped,
    fieldsPreserved: plan.fieldsPreserved,
    ok: true,
    unlocked: lockedKeys.length > 0,
  };
}

export type ClauseProposalApplyInput = Readonly<
  | {
      kind: 'insert';
      playbook: ClausePlaybook;
      position: ClausePosition;
      rule: PlaybookClauseRule;
    }
  | {
      kind: 'swap';
      match: ClauseMatch;
      playbook: ClausePlaybook;
      position: ClausePosition;
      rule: PlaybookClauseRule;
      unlockLocked?: boolean;
    }
>;

export type ClauseProposalApplyResult =
  | Readonly<{
      changeId: string;
      clauseOccurrenceId: string;
      commentThreadId?: string;
      ok: true;
    }>
  | Readonly<{
      ok: false;
      reason:
        | 'clause-locked'
        | 'comment-refused'
        | 'duplicate-clause'
        | 'lock-refused'
        | 'projection-refused'
        | 'refused'
        | 'stale-match';
      rolledBack?: boolean;
    }>;

const buildProposalCommentBody = (
  rule: PlaybookClauseRule,
  position: ClausePosition,
  playbook: ClausePlaybook
) => {
  const headline = `Proposed "${position.label}" for ${rule.title}.`;
  const rationale = position.rationale?.trim();

  if (rationale) {
    return `${headline} ${rationale}`;
  }

  return `${headline} Aligned with ${playbook.name}.`;
};

/**
 * Commits a tracked playbook proposal (`AuthoredPlugin.propose`) together with
 * an explanatory `CommentsPlugin` margin comment when comments are installed.
 * If attaching the margin comment fails, the tracked proposal is withdrawn (and
 * any unlocked blocks re-locked) so redline and comment stay atomic.
 */
export async function applyClauseProposal(
  editor: Editor,
  input: ClauseProposalApplyInput,
  options?: Readonly<{
    commentBody?: string;
    excerpt?: string;
  }>
): Promise<ClauseProposalApplyResult> {
  const lockedKeys =
    input.kind === 'swap' && input.unlockLocked
      ? collectOwnLockedKeys(editor, input.match.blockIds)
      : [];

  const applied =
    input.kind === 'swap'
      ? applyFallbackSwap(
          editor,
          input.match,
          input.rule,
          input.position,
          input.playbook,
          { unlockLocked: input.unlockLocked }
        )
      : applyClauseInsertion(editor, input.rule, input.position, {
          playbookId: input.playbook.id,
          playbookVersion: input.playbook.version,
          tracked: true,
        });

  if (!applied.ok) {
    return { ok: false, reason: applied.reason };
  }

  const { changeId, clauseOccurrenceId } = applied;
  if (!changeId) {
    return { ok: false, reason: 'refused' };
  }
  if (!hasPlugin(editor, CommentsPlugin)) {
    return { changeId, clauseOccurrenceId, ok: true };
  }
  const group = authoredChange(editor, changeId);
  const targetId = group?.id ?? changeId;

  const commentText =
    options?.commentBody?.trim() ||
    buildProposalCommentBody(input.rule, input.position, input.playbook);

  let threadResult: Awaited<ReturnType<typeof commentsCreateThread>>;
  try {
    threadResult = await commentsCreateThread(editor, {
      body: commentText,
      data: {
        clauseId: input.rule.clauseId,
        occurrenceId: clauseOccurrenceId,
        playbookId: input.playbook.id,
        positionId: input.position.id,
      },
      excerpt:
        options?.excerpt ?? `${input.rule.title} · ${input.position.label}`,
      target: {
        id: targetId,
        type: 'change',
      },
    });
  } catch {
    threadResult = { status: 'rejected' };
  }

  if (threadResult.status !== 'applied') {
    const pendingChange = authoredChanges(editor).find(
      (item) => item.id === changeId
    );
    let rolledBack = false;
    if (pendingChange) {
      authoredWithdraw(editor, pendingChange.id);
      if (lockedKeys.length > 0 && hasPlugin(editor, LockPlugin)) {
        editor.updateResult((tx) => {
          for (const key of lockedKeys) {
            lockNodes(tx, { at: key });
          }
        });
      }
      rolledBack = !authoredChanges(editor).some(
        (item) => item.id === pendingChange.id
      );
    }

    return { ok: false, reason: 'comment-refused', rolledBack };
  }

  return {
    changeId,
    clauseOccurrenceId,
    commentThreadId: threadResult.value,
    ok: true,
  };
}

function useDocumentReview(playbook: ClausePlaybook) {
  const editor = useEditor();
  const document = useEditorSelector((innerEditor) => valueOf(innerEditor));

  return React.useMemo(() => {
    void document;
    const proposedDoc = projectProposedDocument(editor);

    if (!proposedDoc) return null;

    return {
      document: proposedDoc,
      evaluation: evaluatePlaybook(proposedDoc, playbook, {
        includeBlackline: false,
      }),
      matches: matchDocumentClauses(proposedDoc, playbook).matches,
    };
  }, [document, editor, playbook]);
}

const classifySeverity = (result: ClauseEvaluationResult): SeverityBucket => {
  if (result.status === 'preferred' || result.status === 'fallback') {
    return 'compliant';
  }
  if (result.risk === 'critical' || result.risk === 'high') {
    return 'dealbreaker';
  }

  return 'negotiable';
};

const jumpToClauseBlock = (
  editor: Editor,
  blockIds: readonly string[],
  occurrenceId?: string
): boolean => {
  const targetBlock = (() => {
    if (occurrenceId) {
      const occBlock = [...valueOf(editor).children]
        .reverse()
        .find(
          (block) =>
            block.type === CLAUSE_TYPE &&
            block.clauseOccurrenceId === occurrenceId
        );
      if (typeof occBlock?.id === 'string') {
        const key = byId(editor, occBlock.id);
        const blk = key ? elementOf(editor, key) : null;
        if (blk) return blk;
      }
    }

    for (const id of blockIds) {
      const key = byId(editor, id);
      const blk = key ? elementOf(editor, key) : null;
      if (blk) return blk;
    }

    return null;
  })();

  if (!targetBlock) return false;

  void scrollEditorIntoView(editor, point(targetBlock.start, targetBlock.root));

  return true;
};

const isOpen = (review: ClauseReview, dismissedIds: ReadonlySet<string>) =>
  !review.applied &&
  review.severity !== 'compliant' &&
  !dismissedIds.has(review.result.clauseId);

const SEVERITY_RANK: Readonly<Record<SeverityBucket, number>> = {
  dealbreaker: 0,
  negotiable: 1,
  compliant: 2,
};

const cardRank = (review: ClauseReview) =>
  SEVERITY_RANK[review.applied?.severity ?? review.severity];

const groupReviews = (
  reviews: Iterable<ClauseReview>,
  dismissedIds: ReadonlySet<string>
) => {
  const all = [...reviews];
  const open = all.filter((review) => isOpen(review, dismissedIds));
  const compliant = all.filter(
    (review) => !review.applied && review.severity === 'compliant'
  );

  return {
    // Applied cards stay where they were, so applying never reorders the list.
    cards: all
      .filter((review) => review.applied || isOpen(review, dismissedIds))
      .sort((left, right) => cardRank(left) - cardRank(right)),
    compliant,
    counts: {
      compliant: compliant.length,
      dealbreaker: open.filter(
        (review) =>
          review.severity === 'dealbreaker' &&
          review.result.status !== 'missing'
      ).length,
      missing: open.filter((review) => review.result.status === 'missing')
        .length,
      negotiable: open.filter(
        (review) =>
          review.severity === 'negotiable' && review.result.status !== 'missing'
      ).length,
    },
    openCount: open.length,
  };
};

const describeFailure = (
  reason: Extract<ClauseProposalApplyResult, { ok: false }>['reason']
) => {
  if (reason === 'stale-match') {
    return 'The clause changed since the review ran. Try again.';
  }
  if (reason === 'clause-locked') return 'This clause is locked.';
  if (reason === 'comment-refused') {
    return 'Could not attach the margin comment, so the proposed edit was rolled back.';
  }

  return 'The change could not be applied.';
};

/**
 * Evaluates the document against a playbook and shares the result, the active
 * clause, and the review actions with the clauses and the review UI.
 */
export function PlaybookProvider({
  children,
  playbook,
}: {
  children: React.ReactNode;
  playbook: ClausePlaybook;
}) {
  const editor = useEditor();
  const documentReview = useDocumentReview(playbook);
  const pendingChangeKey = useEditorSelector(
    (innerEditor) => {
      if (!hasPlugin(innerEditor, AuthoredPlugin)) return '';

      return authoredChanges(innerEditor)
        .map((item) => item.id)
        .join('\0');
    },
    { dependsOn: ['document', 'configuration'] }
  );
  // `undefined` follows the first open clause; `null` keeps every card closed.
  const [selectedClauseId, setSelectedClauseId] = React.useState<
    string | null | undefined
  >();
  const [dismissedIds, setDismissedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [applyingClauseId, setApplyingClauseId] = React.useState<string | null>(
    null
  );
  const [appliedByClause, setAppliedByClause] = React.useState<
    Readonly<Record<string, AppliedProposal>>
  >({});
  const [notice, setNotice] = React.useState<string | null>(null);

  const evaluationByClauseId = React.useMemo(() => {
    const reviews = new Map<string, ClauseReview>();
    if (!documentReview) return reviews;

    const pendingChangeIds = new Set(pendingChangeKey.split('\0'));
    const rulesById = new Map(
      playbook.clauses.map((rule) => [rule.clauseId, rule])
    );

    for (const result of documentReview.evaluation.results) {
      const rule = rulesById.get(result.clauseId);
      if (!rule) continue;

      const severity = classifySeverity(result);
      const applied = appliedByClause[result.clauseId];
      const heading = getClauseHeading(documentReview.document, result);
      const headingText = heading ? extractPlaybookNodeText(heading) : '';
      const sectionNumber = SECTION_NUMBER_RE.exec(headingText)?.[1];

      reviews.set(result.clauseId, {
        applied:
          applied &&
          (pendingChangeIds.has(applied.changeId) || severity === 'compliant')
            ? applied
            : undefined,
        body:
          headingText && result.rawText.startsWith(headingText)
            ? result.rawText.slice(headingText.length).trim()
            : result.rawText,
        result,
        rule,
        sectionBadge: sectionNumber ? `§${sectionNumber}` : null,
        severity,
      });
    }

    return reviews;
  }, [appliedByClause, documentReview, pendingChangeKey, playbook]);

  const reanchoredBlocks = React.useMemo(() => {
    const blocks = new Map<string, ReanchoredBlock>();

    for (const { result } of evaluationByClauseId.values()) {
      if (result.isClauseContainer) continue;
      for (const id of result.blockIds) {
        blocks.set(id, {
          clauseId: result.clauseId,
          first: id === result.blockIds[0],
          last: id === result.blockIds.at(-1),
        });
      }
    }

    return blocks;
  }, [evaluationByClauseId]);

  const firstOpen = groupReviews(
    evaluationByClauseId.values(),
    dismissedIds
  ).cards.find((review) => !review.applied);
  const activeClauseId =
    selectedClauseId === undefined
      ? (firstOpen?.result.clauseId ?? null)
      : selectedClauseId;

  const applyProposal = React.useCallback(
    async (
      { result, rule, severity }: ClauseReview,
      position: ClausePosition
    ) => {
      if (applyingClauseId) return false;

      const match = documentReview?.matches.find(
        (candidate) =>
          candidate.clauseId === result.clauseId &&
          sameIds(candidate.blockIds, result.blockIds)
      );
      if (result.status !== 'missing' && !match) {
        setNotice(describeFailure('stale-match'));
        return false;
      }

      setApplyingClauseId(result.clauseId);
      setNotice(null);

      const applied = await applyClauseProposal(
        editor,
        match && result.status !== 'missing'
          ? {
              kind: 'swap',
              match,
              playbook,
              position,
              rule,
              unlockLocked: match.locked,
            }
          : { kind: 'insert', playbook, position, rule }
      );

      setApplyingClauseId(null);

      if (!applied.ok) {
        setNotice(describeFailure(applied.reason));
        return false;
      }

      setAppliedByClause((previous) => ({
        ...previous,
        [result.clauseId]: {
          changeId: applied.changeId,
          clauseOccurrenceId: applied.clauseOccurrenceId,
          ...(applied.commentThreadId
            ? { commentThreadId: applied.commentThreadId }
            : {}),
          positionLabel: position.label,
          severity,
        },
      }));
      setSelectedClauseId(result.clauseId);
      jumpToClauseBlock(editor, result.blockIds, applied.clauseOccurrenceId);

      return true;
    },
    [applyingClauseId, documentReview, editor, playbook]
  );

  const value = React.useMemo<PlaybookContextValue>(
    () => ({
      activeClauseId,
      applyProposal,
      applyingClauseId,
      dismissClause: (clauseId) => {
        setDismissedIds((previous) => new Set(previous).add(clauseId));
        setSelectedClauseId(undefined);
      },
      dismissedIds,
      evaluationByClauseId,
      notice,
      onSelectClause: (clauseId) => {
        setSelectedClauseId(clauseId);
        if (clauseId && dismissedIds.has(clauseId)) {
          setDismissedIds(
            new Set([...dismissedIds].filter((id) => id !== clauseId))
          );
        }
      },
      playbook,
      reanchoredBlocks,
      restoreDismissed: () => setDismissedIds(new Set()),
      reviewable: documentReview !== null,
      unmatchedRedFlags: [
        ...new Set(
          documentReview?.evaluation.unmatchedRedFlagHits.map((hit) => hit.term)
        ),
      ],
    }),
    [
      activeClauseId,
      applyProposal,
      applyingClauseId,
      dismissedIds,
      documentReview,
      evaluationByClauseId,
      notice,
      playbook,
      reanchoredBlocks,
    ]
  );

  return (
    <PlaybookContext.Provider value={value}>
      {children}
    </PlaybookContext.Provider>
  );
}

function usePlaybookGroups() {
  const { dismissedIds, evaluationByClauseId } = usePlaybookContext();

  return React.useMemo(
    () => groupReviews(evaluationByClauseId.values(), dismissedIds),
    [dismissedIds, evaluationByClauseId]
  );
}

const TONE = {
  danger: 'bg-destructive/10 text-destructive',
  ok: 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-400',
  warn: 'bg-amber-500/15 text-amber-700 dark:text-amber-400',
} as const;

const describeClause = (
  result: ClauseEvaluationResult
): Readonly<{ detail: string; label: string; tone: keyof typeof TONE }> => {
  if (result.status === 'missing') {
    return {
      detail: 'Required clause not found',
      label: 'Missing',
      tone: 'danger',
    };
  }
  if (result.redFlagHits.length > 0 || result.status === 'prohibited') {
    return {
      detail:
        result.redFlagHits.length > 0
          ? `Red flag: “${result.redFlagHits.join('”, “')}”`
          : 'Not allowed in this contract',
      label: 'Dealbreaker',
      tone: 'danger',
    };
  }
  if (result.status === 'duplicate') {
    return {
      detail: 'Appears more than once',
      label: 'Duplicate',
      tone: 'danger',
    };
  }

  return {
    detail:
      result.missingRequiredTerms.length > 0
        ? `Missing “${result.missingRequiredTerms.join('”, “')}”`
        : 'Differs from standard wording',
    label: result.risk === 'high' ? 'Dealbreaker' : 'Negotiable',
    tone: result.risk === 'high' ? 'danger' : 'warn',
  };
};

function PositionSelect({
  onChange,
  positions,
  rule,
  value,
}: {
  onChange: (id: string) => void;
  positions: readonly ClausePosition[];
  rule: PlaybookClauseRule;
  value: string;
}) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={`${rule.title} position`}
        className="w-full min-w-0 px-2 text-xs data-[size=sm]:h-7 *:data-[slot=select-value]:block *:data-[slot=select-value]:truncate pointer-coarse:data-[size=sm]:h-10"
        size="sm"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {positions.map((position) => (
          <SelectItem key={position.id} className="text-xs" value={position.id}>
            {position.id === rule.preferred.id
              ? `Standard: ${position.label}`
              : position.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function RedlinePreview({
  review: { body },
  position,
}: {
  position: ClausePosition;
  review: ClauseReview;
}) {
  const target = getPositionBody(position);
  const hunks = React.useMemo(
    () => buildClauseRedline(body, target),
    [body, target]
  );

  return (
    <p
      className="rounded-md border border-border/70 bg-muted/35 p-2 text-xs leading-relaxed text-foreground/90"
      data-slot="playbook-diff-preview"
    >
      {hunks.map((hunk, index) => (
        <React.Fragment key={`${hunk.kind}-${hunk.start}`}>
          {index > 0 && ' '}
          {hunk.kind === 'equal' ? (
            hunk.words.map((word) => word.text).join(' ')
          ) : (
            <>
              {hunk.removed.length > 0 && (
                <del className="rounded-xs bg-destructive/15 px-0.5 text-destructive line-through decoration-destructive/75">
                  {hunk.removed.map((word) => word.text).join(' ')}
                </del>
              )}
              {hunk.removed.length > 0 && hunk.added.length > 0 && ' '}
              {hunk.added.length > 0 && (
                <ins className="rounded-xs bg-emerald-500/15 px-0.5 text-emerald-700 underline underline-offset-2 dark:text-emerald-400">
                  {hunk.added.join(' ')}
                </ins>
              )}
            </>
          )}
        </React.Fragment>
      ))}
    </p>
  );
}

function ProposalCard({
  onReveal,
  review,
}: {
  onReveal?: () => void;
  review: ClauseReview;
}) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const {
    activeClauseId,
    applyProposal,
    applyingClauseId,
    dismissClause,
    onSelectClause,
  } = usePlaybookContext();
  const [positionId, setPositionId] = React.useState<string | null>(null);
  const [showReasoning, setShowReasoning] = React.useState(false);

  const { applied, result, rule, sectionBadge } = review;
  const { clauseId } = result;
  const { detail, label, tone } = describeClause(result);
  const expanded = activeClauseId === clauseId;
  const applying = applyingClauseId === clauseId;
  const positions = [rule.preferred, ...rule.fallbacks];
  const selected =
    positions.find((position) => position.id === positionId) ?? rule.preferred;
  const canApply =
    result.status === 'deviated' ||
    result.status === 'missing' ||
    result.status === 'prohibited';
  const jumpLabel = `Jump to ${[sectionBadge, result.title].filter(Boolean).join(' ')}`;
  const jump = () => {
    onSelectClause(clauseId);
    onReveal?.();
    jumpToClauseBlock(editor, result.blockIds, applied?.clauseOccurrenceId);
  };

  return (
    <li
      className={cn(
        'flex flex-col rounded-lg border bg-background transition-colors',
        expanded ? 'border-foreground/25 shadow-2xs' : 'border-border'
      )}
      data-clause-review={clauseId}
      data-risk={result.risk}
      data-slot="playbook-proposal-card"
      data-state={applied ? 'applied' : expanded ? 'open' : 'closed'}
      data-status={applied ? 'applied' : result.status}
    >
      <div className="flex items-center gap-1.5 px-2.5 py-1.5">
        <button
          aria-expanded={expanded}
          className="flex h-6 min-w-0 flex-1 items-center gap-1.5 text-start pointer-coarse:h-9"
          type="button"
          onClick={() => {
            if (expanded) {
              onSelectClause(null);
              return;
            }
            onSelectClause(clauseId);
            if (result.blockIds.length > 0 || applied) {
              jumpToClauseBlock(
                editor,
                result.blockIds,
                applied?.clauseOccurrenceId
              );
            }
          }}
        >
          <ChevronRightIcon
            aria-hidden="true"
            className={cn(
              'size-3.5 shrink-0 text-muted-foreground transition-transform duration-150',
              expanded && 'rotate-90'
            )}
          />
          {sectionBadge && (
            <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
              {sectionBadge}
            </span>
          )}
          <span className="truncate text-xs font-medium text-foreground">
            {result.title}
          </span>
        </button>

        {applied ? (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              TONE.ok
            )}
            data-playbook-applied={clauseId}
          >
            <CheckIcon aria-hidden="true" className="size-3" />
            Applied
          </span>
        ) : (
          <span
            className={cn(
              'inline-flex shrink-0 items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium',
              TONE[tone]
            )}
          >
            {label}
          </span>
        )}

        {(result.blockIds.length > 0 || applied) && (
          <Button
            aria-label={jumpLabel}
            className="extend-touch-target size-6 shrink-0 p-0 text-muted-foreground hover:text-foreground"
            data-playbook-jump={clauseId}
            size="sm"
            title={jumpLabel}
            type="button"
            variant="ghost"
            onClick={jump}
          >
            <MapPinIcon className="size-3.5" />
          </Button>
        )}
      </div>

      {expanded && (
        <div className="flex flex-col gap-2 border-t border-border/60 p-2.5">
          {applied ? (
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="min-w-0">
                Proposed{' '}
                <strong className="font-medium text-foreground">
                  {applied.positionLabel}
                </strong>
              </span>
              {applied.commentThreadId && (
                <Button
                  className="h-6 shrink-0 gap-1 px-2 text-xs pointer-coarse:h-10"
                  data-playbook-view-comment={clauseId}
                  size="sm"
                  type="button"
                  variant="outline"
                  onClick={() => {
                    jump();
                    if (
                      hasPlugin(editor, CommentsPlugin) &&
                      applied.commentThreadId
                    ) {
                      commentsSetActive(editor, [applied.commentThreadId]);
                    }
                  }}
                >
                  <MessageSquareTextIcon className="size-3" />
                  Comment
                </Button>
              )}
            </div>
          ) : (
            <>
              <p className="text-xs text-muted-foreground">{detail}</p>

              {positions.length > 1 && (
                <PositionSelect
                  positions={positions}
                  rule={rule}
                  value={selected.id}
                  onChange={setPositionId}
                />
              )}

              <RedlinePreview position={selected} review={review} />

              {showReasoning && (
                <div
                  className="rounded-md bg-muted/50 px-2.5 py-2 text-xs leading-relaxed text-muted-foreground"
                  data-slot="playbook-reasoning"
                >
                  <p>
                    {selected.rationale ??
                      `Aligns ${result.title} with the ${selected.label} position.`}
                  </p>
                  {(selected.approvalRole || result.escalationRole) && (
                    <p className="mt-1 text-[11px] font-medium text-foreground/80">
                      {selected.approvalRole
                        ? `Approval: ${selected.approvalRole}`
                        : `Escalation: ${result.escalationRole}`}
                    </p>
                  )}
                </div>
              )}

              <div className="flex items-center gap-1.5">
                <button
                  aria-expanded={showReasoning}
                  className="me-auto inline-flex h-7 items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-10"
                  data-playbook-reasoning-toggle={clauseId}
                  type="button"
                  onClick={() => setShowReasoning((open) => !open)}
                >
                  {showReasoning ? 'Hide reasoning' : 'Show reasoning'}
                </button>
                {canApply && (
                  <>
                    <Button
                      className="h-7 px-2.5 text-xs pointer-coarse:h-10"
                      data-playbook-dismiss={clauseId}
                      disabled={readOnly || applying}
                      size="sm"
                      type="button"
                      variant="ghost"
                      onClick={() => dismissClause(clauseId)}
                    >
                      Dismiss
                    </Button>
                    <Button
                      className="h-7 px-3 text-xs pointer-coarse:h-10"
                      data-playbook-apply={clauseId}
                      disabled={readOnly || applying}
                      size="sm"
                      type="button"
                      onClick={() => {
                        void applyProposal(review, selected).then((ok) => {
                          if (ok) onReveal?.();
                        });
                      }}
                    >
                      {applying ? 'Applying…' : 'Apply'}
                    </Button>
                  </>
                )}
              </div>
            </>
          )}
        </div>
      )}
    </li>
  );
}

type SummaryBucket = SeverityBucket | 'missing';

const SUMMARY_TONE: Readonly<Record<SummaryBucket, string>> = {
  compliant: 'text-emerald-700 dark:text-emerald-400',
  dealbreaker: 'text-destructive',
  missing: 'text-destructive',
  negotiable: 'text-amber-700 dark:text-amber-400',
};

function SeveritySummary({
  buckets,
  className,
}: {
  buckets: readonly SummaryBucket[];
  className?: string;
}) {
  const { counts } = usePlaybookGroups();
  const labels: Readonly<Record<SummaryBucket, string>> = {
    compliant: 'on playbook',
    dealbreaker: counts.dealbreaker === 1 ? 'dealbreaker' : 'dealbreakers',
    missing: 'missing',
    negotiable: 'negotiable',
  };
  const shown = buckets.filter((bucket) => counts[bucket] > 0);

  return (
    <p
      className={cn(
        'truncate text-xs font-medium text-muted-foreground tabular-nums',
        className
      )}
      data-slot="playbook-severity-summary"
    >
      {shown.map((bucket, index) => (
        <React.Fragment key={bucket}>
          {index > 0 && ' · '}
          <span className={SUMMARY_TONE[bucket]}>
            {counts[bucket]} {labels[bucket]}
          </span>
        </React.Fragment>
      ))}
    </p>
  );
}

function CompliantClauses({
  onReveal,
  reviews,
}: {
  onReveal?: () => void;
  reviews: readonly ClauseReview[];
}) {
  const editor = useEditor();
  const { activeClauseId, onSelectClause } = usePlaybookContext();
  const [listOpen, setListOpen] = React.useState(false);
  const holdsActive = reviews.some(
    ({ result }) => result.clauseId === activeClauseId
  );
  const open = listOpen || holdsActive;

  if (reviews.length === 0) return null;

  return (
    <div className="flex flex-col gap-1.5">
      <button
        aria-expanded={open}
        className="inline-flex w-fit items-center gap-1 text-xs font-medium text-muted-foreground transition-colors hover:text-foreground pointer-coarse:h-9"
        type="button"
        onClick={() => {
          setListOpen(!open);
          if (holdsActive) onSelectClause(null);
        }}
      >
        {open ? (
          <ChevronDownIcon aria-hidden="true" className="size-3.5" />
        ) : (
          <ChevronRightIcon aria-hidden="true" className="size-3.5" />
        )}
        On playbook ({reviews.length})
      </button>
      {open && (
        <ul className="flex flex-col gap-1.5">
          {reviews.map(({ result, rule, sectionBadge }) => {
            const fallback = rule.fallbacks.find(
              (position) => position.id === result.matchedPositionId
            );

            return (
              <li
                key={result.clauseId}
                data-clause-review={result.clauseId}
                data-status={result.status}
              >
                <button
                  className={cn(
                    'flex h-8 w-full items-center gap-1.5 rounded-md border bg-background px-2.5 text-xs transition-colors hover:bg-muted/40 pointer-coarse:h-10',
                    result.clauseId === activeClauseId
                      ? 'border-emerald-500/60'
                      : 'border-border/60'
                  )}
                  type="button"
                  onClick={() => {
                    onSelectClause(result.clauseId);
                    onReveal?.();
                    jumpToClauseBlock(editor, result.blockIds);
                  }}
                >
                  <CheckIcon
                    aria-hidden="true"
                    className="size-3 shrink-0 text-emerald-700 dark:text-emerald-400"
                  />
                  {sectionBadge && (
                    <span className="shrink-0 font-mono text-[11px] text-muted-foreground">
                      {sectionBadge}
                    </span>
                  )}
                  <span className="truncate font-medium">{result.title}</span>
                  {fallback && (
                    <span className="ms-auto truncate text-muted-foreground">
                      {fallback.label}
                    </span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

function PlaybookReviewList({ onReveal }: { onReveal?: () => void }) {
  const {
    activeClauseId,
    dismissedIds,
    notice,
    restoreDismissed,
    reviewable,
    unmatchedRedFlags,
  } = usePlaybookContext();
  const { cards, compliant } = usePlaybookGroups();
  const viewportRef = React.useRef<HTMLDivElement>(null);

  // Selecting a clause in the document brings its card into the panel's view.
  React.useEffect(() => {
    const viewport = viewportRef.current;
    const card =
      activeClauseId &&
      viewport?.querySelector(
        `[data-clause-review="${CSS.escape(activeClauseId)}"]`
      );
    if (!viewport || !card) return;

    const bounds = viewport.getBoundingClientRect();
    const { bottom, top } = card.getBoundingClientRect();
    const above = top - bounds.top - 12;
    const below = bottom - bounds.bottom + 12;
    if (above < 0) viewport.scrollTop += above;
    else if (below > 0) viewport.scrollTop += Math.min(above, below);
  }, [activeClauseId]);

  if (!reviewable) {
    return (
      <p className="p-3 text-xs text-muted-foreground">
        This document cannot be reviewed right now.
      </p>
    );
  }

  return (
    <div
      ref={viewportRef}
      className="flex min-h-0 flex-1 flex-col gap-2.5 overflow-y-auto overscroll-contain p-3 *:shrink-0"
    >
      <SeveritySummary
        buckets={['dealbreaker', 'missing', 'negotiable', 'compliant']}
      />

      {notice && (
        <p className="rounded-md bg-muted px-2 py-1.5 text-xs" role="status">
          {notice}
        </p>
      )}

      {cards.length > 0 && (
        <ul
          className="flex flex-col gap-1.5"
          data-slot="playbook-proposal-list"
        >
          {cards.map((review) => (
            <ProposalCard
              key={review.result.clauseId}
              review={review}
              onReveal={onReveal}
            />
          ))}
        </ul>
      )}

      {dismissedIds.size > 0 && (
        <div className="flex items-center justify-between rounded-md bg-muted/50 px-2.5 py-1.5 text-xs text-muted-foreground">
          <span>
            {dismissedIds.size}{' '}
            {dismissedIds.size === 1
              ? 'proposal dismissed'
              : 'proposals dismissed'}
          </span>
          <button
            className="font-medium text-foreground underline-offset-2 hover:underline"
            type="button"
            onClick={restoreDismissed}
          >
            Restore
          </button>
        </div>
      )}

      <CompliantClauses reviews={compliant} onReveal={onReveal} />

      {unmatchedRedFlags.length > 0 && (
        <p
          className="flex items-start gap-1.5 rounded-md bg-destructive/10 px-2 py-1.5 text-xs text-destructive"
          role="alert"
        >
          <FlagIcon className="mt-0.5 size-3.5 shrink-0" />
          Also mentions{' '}
          {unmatchedRedFlags.map((term) => `“${term}”`).join(', ')}
        </p>
      )}
    </div>
  );
}

export function PlaybookPanel({ className }: { className?: string }) {
  const { playbook } = usePlaybookContext();

  return (
    <aside
      aria-label="Playbook"
      className={cn(
        'flex min-h-0 min-w-0 flex-col rounded-lg border border-border bg-card text-card-foreground',
        className
      )}
      data-slot="playbook-panel"
    >
      <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-3">
        <BookOpenCheck aria-hidden="true" className="size-4 shrink-0" />
        <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">
          {playbook.name}
        </h2>
      </div>
      <PlaybookReviewList />
    </aside>
  );
}

/**
 * Small-screen review: a bar that stays in view with the findings, and the
 * proposals in a bottom sheet that steps aside to show each result.
 */
export function PlaybookReviewBar({
  className,
  onOpenChange,
  open,
}: {
  className?: string;
  onOpenChange: (open: boolean) => void;
  open: boolean;
}) {
  const { playbook } = usePlaybookContext();
  const { openCount } = usePlaybookGroups();

  return (
    <>
      <div
        className={cn(
          'sticky bottom-2 z-20 flex shrink-0 items-center gap-2 rounded-lg border border-border bg-background p-1.5 ps-2.5 shadow-lg',
          className
        )}
        data-slot="playbook-review-bar"
      >
        {openCount > 0 ? (
          <SeveritySummary
            buckets={['dealbreaker', 'missing', 'negotiable']}
            className="min-w-0 flex-1"
          />
        ) : (
          <p className="min-w-0 flex-1 truncate text-xs font-medium text-emerald-700 dark:text-emerald-400">
            Every clause is on playbook
          </p>
        )}
        <Button
          className="h-10 shrink-0 px-4"
          type="button"
          variant={openCount > 0 ? 'default' : 'outline'}
          onClick={() => onOpenChange(true)}
        >
          Review
        </Button>
      </div>

      <Sheet open={open} onOpenChange={onOpenChange}>
        <SheetContent
          className="h-[85dvh] gap-0 rounded-t-xl pb-[env(safe-area-inset-bottom)]"
          data-slot="playbook-review-sheet"
          side="bottom"
        >
          <SheetHeader className="shrink-0 flex-row items-center gap-2 border-b border-border py-3 ps-3 pe-12">
            <SheetTitle className="min-w-0 flex-1 truncate text-sm">
              {playbook.name}
            </SheetTitle>
            <SheetDescription className="sr-only">
              Proposed edits for the clauses that differ from the playbook.
            </SheetDescription>
          </SheetHeader>
          <PlaybookReviewList onReveal={() => onOpenChange(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}

export function PlaybookToolbarButton({
  className,
  onClick,
  pressed,
}: {
  className?: string;
  onClick?: () => void;
  pressed?: boolean;
}) {
  const { openCount } = usePlaybookGroups();

  return (
    <ToolbarButton
      aria-label="Playbook review"
      className={className}
      pressed={pressed}
      tooltip="Toggle playbook review"
      onClick={onClick}
    >
      <BookOpenCheck className="size-4" />
      <span>Playbook</span>
      {!pressed && openCount > 0 && (
        <span
          className="rounded-full bg-destructive/15 px-1.5 text-xs font-medium text-destructive tabular-nums"
          data-playbook-issues={openCount}
        >
          {openCount}
        </span>
      )}
    </ToolbarButton>
  );
}
