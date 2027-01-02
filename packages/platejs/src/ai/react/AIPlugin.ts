'use client';

import {
  blockOf,
  blocksIn,
  contributionFacet,
  defineFacet,
  definePlugin,
  type Editor,
  ends,
  facet,
  firstBlock,
  getPluginStore,
  lastBlock,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  pluginStoreFacet,
  point,
  provide,
  rangeOf,
  type StateStore,
  suggestionFacet,
} from '../../core';
import { createEditorAI } from '../agent';
import { refuse } from '../content';
import { blockIn, lensOf, lockOf, shownIn } from '../shown';
import type {
  AIAnswer,
  AIDraft,
  AIFinishOptions,
  AIRefusal,
  AITarget,
  AIWritten,
  EditorAIOptions,
} from '../types';
import { viewOf } from '../view';
import { changedSince } from '../write';

/** Result of an inline AI command that either succeeded or returned a refusal. */
export type AIDone = AIRefusal | Readonly<{ ok: true }>;
/** What the inline menu shows. `AIPlugin` keeps one per editor. */
export type InlineAIState = Readonly<{
  isOpen: boolean;
  /** The block that the menu belongs to. */
  anchorKey: NodeKey | null;
  status: 'idle' | 'review' | 'streaming';
  /** The answer, as long as it is not in the document. */
  nodes: readonly NodeJSON[];
  /** The suggestion that the answer became, when it was started with `suggest`. */
  changeId: string | null;
  refusal: AIRefusal | null;
}>;
/** How an answer lands when `aiAccept` says nothing else. */
type Landing = Pick<AIFinishOptions, 'delivery' | 'place'>;

const DONE: AIDone = { ok: true };
const IDLE = {
  changeId: null,
  nodes: [],
  refusal: null,
  status: 'idle',
} satisfies Partial<InlineAIState>;
const CLOSED: InlineAIState = { ...IDLE, anchorKey: null, isOpen: false };

const optionsFacet =
  /*#__PURE__*/
  defineFacet<EditorAIOptions>('ai.inline');
/** The lens, the author and the access of the menu. */
export function optionsOf(editor: Editor): EditorAIOptions {
  const [options] = facet(editor, optionsFacet);
  if (!options) throw new TypeError('The editor has no AIPlugin.');
  return options;
}
export const storeOf = (editor: Editor): StateStore<InlineAIState> =>
  getPluginStore(editor, 'ai') as unknown as StateStore<InlineAIState>;

interface Session extends Landing {
  answer: AIAnswer;
  readonly draft: AIDraft;
  readonly stop: () => void;
  readonly target: AITarget;
}
const sessions =
  /*#__PURE__*/
  new WeakMap<Editor, Session>();
/** The answer that is open now, to tell it from the one before. */
export const draftOf = (editor: Editor): AIDraft | null =>
  sessions.get(editor)?.draft ?? null;

function forget(editor: Editor): void {
  const session = sessions.get(editor);
  sessions.delete(editor);
  session?.stop();
  session?.draft.discard();
}
/** Why the blocks that an answer is for cannot be changed anymore. Null when they can, or when they are gone. */
function lockOn(
  editor: Editor,
  { kind, root, ...where }: AITarget
): AIRefusal | null {
  // The suggestion can have taken a block away, so they are looked for without it.
  const view = shownIn(editor.state, lensOf(editor, optionsOf(editor).lens));
  const locked = ('locked' in where && where.locked) || [];
  for (const id of 'ids' in where ? where.ids : [where.id]) {
    const block = blockIn(view, id, root);
    const lock = block && lockOf(view, block);
    if (lock === 'around' || (lock && !locked.includes(id))) {
      return refuse('locked', 'The block is locked.', id);
    }
  }
  return null;
}
/** Decides the suggestion that an answer became. */
function decide(
  editor: Editor,
  changeId: string,
  action: 'accept' | 'reject'
): AIRefusal | AIWritten {
  const options = optionsOf(editor);
  const { authorId, blocks, lens } = options;
  const [port] = facet(editor, suggestionFacet);
  const isPending = [...(port?.ledger(editor).proposals() ?? [])].some(
    ({ id, status }) => id === changeId && status === 'pending'
  );
  if (!port || !isPending) {
    return refuse('not_found', 'The suggestion is not there anymore.');
  }
  if (editor.readOnly) return refuse('denied', 'The document is read-only.');
  const session = sessions.get(editor);
  const lock = session && lockOn(editor, session.target);
  if (lock) return lock;
  const before = viewOf(editor, lens);
  if (port.decide(editor, changeId, action).status === 'refused') {
    return refuse('stale', 'The text under the suggestion has changed.');
  }
  const owner = { authorId, blocks, editor, lens, options };
  return { ok: true, blocks: changedSince(owner, before, []), changeId };
}
/** Drops the answer, or rejects the suggestion that it became. */
function drop(editor: Editor): AIDone {
  const changeId = storeOf(editor).get('changeId');
  const result = changeId === null ? DONE : decide(editor, changeId, 'reject');
  if (!result.ok && result.code !== 'not_found') return result;
  forget(editor);
  return DONE;
}

/** The last selected block, or the first block when nothing is selected. */
function selectedKey({ state }: Editor): NodeKey | null {
  const { selection } = state;
  if (selection?.kind === 'node') return selection.keys.at(-1) ?? null;
  if (selection?.kind === 'grid') return selection.focus;
  const range = rangeOf(selection);
  if (!range) return firstBlock(state)?.key ?? null;
  const { root, to } = ends(range);
  return (
    blockOf(state, point(to, root))?.key ??
    blocksIn(state, range).at(-1)?.key ??
    lastBlock(state, root)?.key ??
    firstBlock(state, root)?.key ??
    null
  );
}

/** Opens the menu at the selection, or at a block. A view that only reads has none. */
export function aiOpen(editor: Editor, at?: NodeKey): void {
  if (editor.readOnly) return;
  storeOf(editor).set(({ anchorKey, status }) => ({
    anchorKey: at ?? (status === 'idle' ? selectedKey(editor) : anchorKey),
    isOpen: true,
    refusal: null,
  }));
}
/** Closes the menu and drops what was not accepted. */
export function aiClose(editor: Editor): void {
  // A suggestion that cannot be rejected here stays one, for whoever reviews the document.
  drop(editor);
  forget(editor);
  storeOf(editor).set(CLOSED);
}
/**
 * Starts an answer. The one before it is dropped, so this is "try again" too. With `suggest` the answer becomes a
 * suggestion when it is finished, and is reviewed in the document.
 */
export function aiStart(
  editor: Editor,
  { delivery, place, target }: Landing & Readonly<{ target: AITarget }>
): AIDone {
  const store = storeOf(editor);
  const dropped = editor.readOnly
    ? refuse('denied', 'The document is read-only.')
    : drop(editor);
  if (!dropped.ok) {
    store.set({ refusal: dropped });
    return dropped;
  }
  const draft =
    delivery === 'suggest' && !facet(editor, suggestionFacet).length
      ? refuse('denied', 'This document takes no suggestions.')
      : createEditorAI(editor, optionsOf(editor)).draft(target);
  if (!draft.ok) {
    store.set({ ...IDLE, refusal: draft });
    return draft;
  }
  sessions.set(editor, {
    answer: '',
    delivery,
    draft,
    place,
    stop: draft.subscribe(() => store.set({ nodes: draft.snapshot().nodes })),
    target,
  });
  store.set(({ anchorKey }) => ({
    ...IDLE,
    anchorKey: anchorKey ?? selectedKey(editor),
    status: 'streaming',
  }));
  return DONE;
}
/** Shows the answer so far. */
export function aiSet(editor: Editor, answer: AIAnswer): void {
  const session = sessions.get(editor);
  if (!session || storeOf(editor).get('status') !== 'streaming') return;
  session.answer = answer;
  session.draft.set(answer);
}
/** The answer is complete, or a person stopped it. */
export function aiFinish(editor: Editor): AIDone {
  const store = storeOf(editor);
  const session = sessions.get(editor);
  if (!session || store.get('status') !== 'streaming') {
    return refuse('not_found', 'There is no answer.');
  }
  session.draft.set(session.answer, true);
  if (!store.get('nodes').length) {
    const refusal = refuse('unchanged', 'The answer is empty.');
    forget(editor);
    store.set({ ...IDLE, refusal });
    return refusal;
  }
  if (session.delivery !== 'suggest') {
    store.set({ status: 'review' });
    return DONE;
  }
  const landed = session.draft.finish(landingOf(session));
  // A refused answer stays, so that the person can copy it.
  store.set(
    landed.ok
      ? { ...IDLE, changeId: landed.changeId, status: 'review' }
      : { refusal: landed, status: 'review' }
  );
  return landed.ok ? DONE : landed;
}
const landingOf = ({ delivery, place }: Landing): Landing => ({
  ...(delivery && { delivery }),
  ...(place && { place }),
});
/** Lands the answer, or accepts the suggestion that it became, and closes the menu. */
export function aiAccept(
  editor: Editor,
  options?: AIFinishOptions
): AIRefusal | AIWritten {
  const store = storeOf(editor);
  const session = sessions.get(editor);
  if (!session) return refuse('not_found', 'There is no answer.');
  const changeId = store.get('changeId');
  const result =
    changeId === null
      ? session.draft.finish({ ...landingOf(session), ...options })
      : decide(editor, changeId, 'accept');
  if (result.ok) {
    forget(editor);
    store.set(CLOSED);
  } else store.set({ refusal: result });
  return result;
}
/** Drops the answer, or rejects the suggestion that it became. The menu stays open. */
export function aiReject(editor: Editor): AIDone {
  const dropped = drop(editor);
  storeOf(editor).set(dropped.ok ? IDLE : { refusal: dropped });
  return dropped;
}

/** The state behind an inline AI menu. The lens, the author and the access of its answers are given here once. */
export const AIPlugin =
  /*#__PURE__*/
  definePlugin({
    key: 'ai',
    options: {} as EditorAIOptions,
    build: ({ options }) => [
      provide(optionsFacet, options),
      provide(pluginStoreFacet, { initialState: CLOSED, key: 'ai' }),
      provide(contributionFacet, {
        id: 'ai.open',
        pluginKey: 'ai',
        value: aiOpen,
      }),
      provide(lifecycleFacet, {
        key: 'ai',
        mount:
          ({ editor }) =>
          () => {
            forget(editor);
            storeOf(editor).set(CLOSED);
          },
      }),
    ],
  });
