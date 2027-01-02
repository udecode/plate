import {
  type Change,
  type DocumentJSON,
  type EditorState,
  isElementNode,
  isTextNode,
  type NodeJSON,
  type NodeKey,
  type Step,
} from '../core';
import { SUGGESTED } from '../core/ai-ports';
import { sameJson } from '../core/json';
import { selectionRoot } from '../core/tree-selection';
import {
  hoistedIndex,
  type LensImage,
  lensImageOf,
  type RootImage,
  rootImageOf,
  rowsOf,
} from './image';
import { displaced, handledBy, type PlacedBlock, placedAt } from './moves';
import {
  inlineRunEnd,
  isInlineFlowNode,
  mergeDisjointSpans,
} from './text-mask';
import type {
  EditorLens,
  EditorLensBlockContext,
  EditorLensBlocksSpec,
  LensDefinition,
  LensWriteAdmission,
  RecordLensHandle,
} from './types';

export function isRootAllowed(
  definition: LensDefinition<unknown>,
  rootName: string,
  prepared?: unknown
): boolean {
  try {
    if (typeof definition.roots === 'function') {
      return Boolean(definition.roots(rootName));
    }
    if (definition.roots && typeof definition.roots.allow === 'function') {
      return Boolean(definition.roots.allow(rootName, { prepared }));
    }
    return true;
  } catch {
    return false;
  }
}

export function findBlockParent(
  blocks: readonly NodeJSON[],
  id: string
): number {
  let index = -1;
  for (const [i, node] of blocks.entries()) {
    if (!isElementNode(node) || node.id !== id) continue;
    if (index >= 0) return -1;
    index = i;
  }
  return index;
}

export function computeSelectedIndices(
  definition: LensDefinition<unknown>,
  blocks: readonly NodeJSON[],
  root: string,
  prepared?: unknown
): Set<number> | null {
  const hasBlocks = definition.blocks !== undefined;
  const hasElementsWhere =
    definition.elements && typeof definition.elements.where === 'function';
  if (!hasBlocks && !hasElementsWhere) return null;
  try {
    let selected: Set<number> | null = null;
    if (typeof definition.blocks === 'function') {
      const pred = definition.blocks;
      selected = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (pred(blocks[i])) selected.add(i);
      }
    } else if (definition.blocks && typeof definition.blocks === 'object') {
      if (typeof definition.blocks.select === 'function') {
        const indices = definition.blocks.select(blocks, { prepared, root });
        selected = new Set<number>();
        for (const idx of indices) {
          if (Number.isInteger(idx) && idx >= 0 && idx < blocks.length) {
            selected.add(idx);
          }
        }
      } else if (typeof definition.blocks.where === 'function') {
        selected = new Set<number>();
        for (let i = 0; i < blocks.length; i += 1) {
          if (
            definition.blocks.where(blocks[i], {
              path: [i],
              prepared,
              root,
            })
          ) {
            selected.add(i);
          }
        }
      }
    }
    if (hasElementsWhere && definition.elements?.where) {
      const next = new Set<number>();
      for (let i = 0; i < blocks.length; i += 1) {
        if (selected !== null && !selected.has(i)) continue;
        if (
          definition.elements.where(blocks[i], {
            path: [i],
            prepared,
            root,
          })
        ) {
          next.add(i);
        }
      }
      selected = next;
    }
    return selected;
  } catch {
    return new Set<number>();
  }
}

function collectRunText(nodes: readonly NodeJSON[]): string {
  let out = '';
  for (const node of nodes) {
    if (isTextNode(node)) {
      out += node.text;
    } else if (isInlineFlowNode(node)) {
      out += collectRunText(node.children);
    }
  }
  return out;
}

export function blockHasMaskedText(
  definition: Pick<LensDefinition<unknown>, 'text'>,
  node: NodeJSON
): boolean {
  const maskFn = definition.text?.mask;
  if (!maskFn) return false;
  if (isTextNode(node)) {
    return (
      mergeDisjointSpans(maskFn(node.text), node.text.length, '').length > 0
    );
  }
  let i = 0;
  while (i < node.children.length) {
    const child = node.children[i];
    if (!isInlineFlowNode(child)) {
      if (blockHasMaskedText(definition, child)) return true;
      i += 1;
      continue;
    }
    const end = inlineRunEnd(node.children, i);
    const runText = collectRunText(node.children.slice(i, end));
    if (mergeDisjointSpans(maskFn(runText), runText.length, '').length > 0) {
      return true;
    }
    i = end;
  }
  return false;
}

/** Whether a lens shows a stored block, and shows all of it as it is. Only such a block can take part in a write. */
export function isNodeExposed(
  image: LensImage,
  index: number,
  root = 'main'
): boolean {
  const { stored, views } = rootImageOf(image, root);
  const view = views.get(index);
  return (
    view !== undefined &&
    !blockHasMaskedText(image.lens.definition, stored[index]) &&
    sameJson(view, stored[index])
  );
}

const isLocked = (node: NodeJSON): boolean =>
  node.locked === true || !!node.children?.some(isLocked);

const blockRulesOf = ({
  lens: { definition },
}: LensImage): EditorLensBlocksSpec<unknown> | undefined =>
  typeof definition.blocks === 'object' ? definition.blocks : undefined;
const contextOf = (
  { prepared }: LensImage,
  index: number,
  root: string
): EditorLensBlockContext<unknown> => ({ path: [index], prepared, root });

/** Why a stored block cannot be changed, or null. */
export function protectionOf(
  image: LensImage,
  index: number,
  root = 'main'
): string | null {
  const { stored, views } = rootImageOf(image, root);
  const node = stored[index];
  if (!isNodeExposed(image, index, root)) {
    if (!views.has(index)) return 'hidden-block-write';
    return blockHasMaskedText(image.lens.definition, node)
      ? 'masked-text-write'
      : 'block-read-only';
  }
  const rules = blockRulesOf(image);
  return !isElementNode(node) ||
    isLocked(node) ||
    rules?.writable?.(node, contextOf(image, index, root)) === false
    ? 'block-read-only'
    : null;
}
/** Why a stored block cannot go away, or null. */
export function removalRefusal(
  image: LensImage,
  index: number,
  root = 'main'
): string | null {
  const refusal = protectionOf(image, index, root);
  const node = rootImageOf(image, root).stored[index];
  return (!refusal || refusal === 'block-read-only') &&
    isElementNode(node) &&
    blockRulesOf(image)?.canRemove?.(node, contextOf(image, index, root)) ===
      false
    ? 'remove-denied'
    : refusal;
}
/** Why a block cannot be where it is after a write, or null. `was` is what it was before, if it was there. */
export function arrivalRefusal(
  image: LensImage,
  index: number,
  root = 'main',
  was?: NodeJSON
): string | null {
  const { stored, views } = rootImageOf(image, root);
  if (!isNodeExposed(image, index, root)) {
    if (!views.has(index)) return 'hidden-block-write';
    return was ? 'masked-text-write' : 'insert-denied';
  }
  const node = stored[index];
  return was?.type !== node.type &&
    blockRulesOf(image)?.canInsert?.(node, contextOf(image, index, root)) ===
      false
    ? 'insert-denied'
    : null;
}

export function stepRoot(step: Step): string | undefined {
  switch (step.kind) {
    case 'replace':
    case 'wrap':
    case 'unwrap':
    case 'mark':
    case 'move': {
      return selectionRoot(step.range) ?? 'main';
    }
    case 'split':
    case 'join':
    case 'props': {
      return step.at.root ?? 'main';
    }
    case 'root': {
      return step.name;
    }
    default: {
      return undefined;
    }
  }
}

const isStateCollection = (collection: string): boolean =>
  collection === 'shared-state' || collection === 'v4.registers';

const isStateFieldDenied = (
  { stateFields }: LensDefinition<unknown>,
  name: string
): boolean =>
  stateFields === 'deny' ||
  (Array.isArray(stateFields) && !stateFields.includes(name));

/** Why the policy of a lens refuses a record write, or null. */
function recordRefusal(
  definition: LensDefinition<unknown>,
  setMap: ReadonlyMap<string, RecordLensHandle>,
  collection: string,
  id: string,
  values: readonly unknown[]
): string | null {
  if (isStateCollection(collection)) {
    return isStateFieldDenied(definition, id) ? 'state-fields-denied' : null;
  }
  const { records } = definition;
  if (!records) return null;
  const isAllowed = (test: (value: unknown) => boolean): boolean => {
    try {
      return values.every((value) => value === undefined || test(value));
    } catch {
      return false;
    }
  };
  if (typeof records === 'function') {
    return isAllowed((value) => records(collection, id, value))
      ? null
      : 'record-denied';
  }
  const handle = setMap.get(collection);
  if (!handle) {
    return records.defaultAccess === 'allow' ? null : 'record-denied';
  }
  if (handle.readOnly) return 'record-read-only';
  const { where } = handle.spec;
  return !where || isAllowed((value) => where(value, id))
    ? null
    : 'record-denied';
}

const changedKeys = (a: object = {}, b: object = {}): readonly string[] =>
  [...new Set([...Object.keys(a), ...Object.keys(b)])].filter(
    (key) => !sameJson(Reflect.get(a, key), Reflect.get(b, key))
  );

/** The metadata keys and records that a write names or changes. */
function touchedFields(
  before: DocumentJSON,
  after: DocumentJSON,
  steps: readonly Step[]
) {
  const meta = new Set(changedKeys(before.meta, after.meta));
  const records: Array<readonly [collection: string, id: string]> = [];
  for (const name of changedKeys(before.records, after.records)) {
    const ids = changedKeys(before.records?.[name], after.records?.[name]);
    for (const id of ids) records.push([name, id]);
  }
  for (const step of steps) {
    if (step.kind === 'meta') {
      for (const key of Object.keys(step.value ?? {})) meta.add(key);
    } else if (step.kind === 'record') {
      records.push([step.collection, step.id]);
    }
  }
  return { meta, records };
}

/** Why a write to metadata or records is refused, or null. What a lens leaves out or rewrites cannot be written. */
function fieldRefusal(
  images: readonly LensImage[],
  { meta, records }: ReturnType<typeof touchedFields>,
  definition: LensDefinition<unknown>,
  setMap: ReadonlyMap<string, RecordLensHandle>
): string | null {
  for (const key of meta) {
    if (
      isStateFieldDenied(definition, key) ||
      !images.every(({ raw, value }) =>
        sameJson(raw.meta?.[key], value.meta?.[key])
      )
    ) {
      return 'meta-denied';
    }
  }
  for (const [collection, id] of records) {
    const refusal = recordRefusal(
      definition,
      setMap,
      collection,
      id,
      images.map(({ raw }) => raw.records?.[collection]?.[id])
    );
    if (refusal) return refusal;
    if (
      !images.every(({ raw, value }) =>
        sameJson(
          raw.records?.[collection]?.[id],
          value.records?.[collection]?.[id]
        )
      )
    ) {
      return isStateCollection(collection)
        ? 'state-fields-denied'
        : 'record-denied';
    }
  }
  return null;
}

/** One side of a write: a state and what the lens shows of it. */
interface Side {
  readonly image: LensImage;
  readonly state: EditorState;
}

/**
 * Whether no step reached the blocks of a list, apart from one. A write that puts the same text back counts too: if it
 * went through, a caller could guess text that it cannot see.
 */
const isUntouched = (
  was: readonly NodeJSON[] = [],
  now: readonly NodeJSON[] = [],
  except = -1
): boolean =>
  was.length === now.length &&
  was.every((node, i) => i === except || node === now[i]);

/** Why a write around the hoisted block is refused, or null. The block has to stay the same one, in the same place. */
function hoistRefusal(before: Side, after: Side): string | null {
  const [was, now] = [before, after].map(({ image, state }) => {
    const rows = image.raw.children;
    const index = hoistedIndex(image.lens, 'main', rows) ?? -1;
    return { index, key: placedAt(state.doc, [index], undefined)?.key, rows };
  });
  const { index } = was;
  const parent = was.rows[index];
  const next = now.rows[index];
  if (
    index !== now.index ||
    !parent ||
    was.key !== now.key ||
    !sameJson({ ...parent, children: [] }, { ...next, children: [] })
  ) {
    return 'hoist-boundary';
  }
  if (!isUntouched(was.rows, now.rows, index)) return 'outside-hoist';
  return parent.locked === true && !sameJson(parent, next)
    ? 'block-read-only'
    : null;
}

/** The blocks between the parts that two lists share at both ends, with their keys. Null when one has no key. */
function keyedBlocks(
  { image, state }: Side,
  root: string,
  from: number,
  to: number
): readonly PlacedBlock[] | null {
  const parent = hoistedIndex(image.lens, root, rowsOf(image.raw, root) ?? []);
  const out: PlacedBlock[] = [];
  for (let i = from; i < to; i += 1) {
    const block = placedAt(
      state.doc,
      parent === undefined ? [i] : [parent, i],
      root === 'main' ? undefined : root
    );
    if (!block) return null;
    out.push(block);
  }
  return out;
}

/**
 * Why the blocks of a root cannot change as they did, or null. With `refused` it goes on after the first reason and adds
 * the key of each block that is in the way.
 */
function blocksRefusal(
  before: Side,
  after: Side,
  root: string,
  change: Change | undefined,
  refused: Set<NodeKey> | undefined
): string | null {
  let first: string | null = null;
  /** Whether to stop at a reason to refuse a block. */
  const isFinal = (reason: string, key: NodeKey): boolean => {
    first ??= reason;
    refused?.add(key);
    return !refused;
  };
  const old = rootImageOf(before.image, root);
  const next = rootImageOf(after.image, root);

  let from = 0;
  let to = old.stored.length;
  let end = next.stored.length;
  while (from < to && from < end && old.stored[from] === next.stored[from]) {
    from += 1;
  }
  while (
    to > from &&
    end > from &&
    old.stored[to - 1] === next.stored[end - 1]
  ) {
    to -= 1;
    end -= 1;
  }
  const oldBlocks = keyedBlocks(before, root, from, to);
  const nextBlocks = keyedBlocks(after, root, from, end);
  if (!oldBlocks || !nextBlocks) return 'hidden-block-write';

  const oldPlaces = new Map(oldBlocks.map(({ key }, i) => [key, from + i]));
  const handled =
    change && handledBy(change, oldBlocks, root === 'main' ? undefined : root);
  const places: number[] = [];
  for (const { key } of nextBlocks) {
    const place = oldPlaces.get(key);
    if (place !== undefined && !handled?.moved.has(key)) places.push(place);
  }
  // Without steps to follow, as for a pending suggestion, only protected blocks are sure to have stayed.
  const isAnchored = (place: number) =>
    (handled && !handled.cut.has(oldBlocks[place - from].key)) ||
    protectionOf(before.image, place, root) !== null;
  const strayed = displaced(places, isAnchored);
  if (!strayed) return 'hidden-block-write';

  const oldTouched = new Set<number>();
  const nextTouched = new Set<number>();
  for (const [i, { key }] of nextBlocks.entries()) {
    const index = from + i;
    const node = next.stored[index];
    const place = oldPlaces.get(key);
    oldPlaces.delete(key);
    const was = place === undefined ? undefined : old.stored[place];
    if (place !== undefined) {
      if (!strayed.has(place) && !handled?.moved.has(key) && was === node) {
        continue;
      }
      const refusal = protectionOf(before.image, place, root);
      if (refusal && isFinal(refusal, key)) return first;
      oldTouched.add(place);
    }
    const refusal = arrivalRefusal(after.image, index, root, was);
    if (refusal && isFinal(refusal, key)) return first;
    nextTouched.add(index);
  }
  for (const [key, place] of oldPlaces) {
    const refusal = removalRefusal(before.image, place, root);
    if (refusal && isFinal(refusal, key)) return first;
    oldTouched.add(place);
  }
  if (first) return first;

  // An edit must not change what the lens shows of the blocks that it left alone.
  const restOf = (
    { shown, sources }: RootImage,
    touched: ReadonlySet<number>
  ): readonly NodeJSON[] =>
    shown.filter((_, i) => !touched.has(sources[i] ?? -1));
  return sameJson(restOf(old, oldTouched), restOf(next, nextTouched))
    ? null
    : 'hidden-block-write';
}

/** Why a root cannot change as it did, or null. */
function rootRefusal(
  before: Side,
  after: Side,
  root: string,
  change: Change | undefined,
  refused: Set<NodeKey> | undefined
): string | null {
  const { blockParent, definition } = before.image.lens;
  const was = rowsOf(before.image.raw, root);
  const now = rowsOf(after.image.raw, root);
  const isTouched =
    !!change?.steps.some((step) => stepRoot(step) === root) ||
    (was === undefined) !== (now === undefined) ||
    !isUntouched(was, now);
  if (
    isTouched &&
    typeof definition.blocks === 'object' &&
    definition.blocks.readOnly
  ) {
    return 'blocks-read-only';
  }
  const [isOpen, isStillOpen] = [before, after].map(({ image }) =>
    isRootAllowed(definition, root, image.prepared)
  );
  if (!isOpen || !isStillOpen) {
    return isTouched || isStillOpen ? 'root-denied' : null;
  }
  if (typeof definition.roots === 'object') {
    if (!now && definition.roots.allowDelete === false) {
      return 'root-delete-denied';
    }
    if (!was && definition.roots.allowCreate === false) {
      return 'root-create-denied';
    }
  }
  if (isTouched && blockParent) {
    const refusal =
      root === 'main' ? hoistRefusal(before, after) : 'root-denied';
    if (refusal) return refusal;
  }
  return blocksRefusal(before, after, root, change, refused);
}

/**
 * Checks a write against a lens: it changes only blocks that the lens shows as they are and lets be written, and what
 * the lens shows of the rest stays the same. Each member of a composed lens is asked first. Without a change, as for a
 * pending suggestion, there are no steps to tell what moved, and `allowWrite` is not asked. With `refused` the check goes
 * on after the first reason, and the keys of all blocks that are in the way are added to it.
 */
export function evaluateLensWriteAdmission({
  change,
  lens,
  members = [],
  next,
  refused,
  setMap,
  start,
}: {
  readonly change?: Change | undefined;
  readonly lens: EditorLens;
  readonly members?: readonly EditorLens[] | undefined;
  readonly next: EditorState;
  readonly refused?: Set<NodeKey> | undefined;
  readonly setMap: ReadonlyMap<string, RecordLensHandle>;
  readonly start: EditorState;
}): LensWriteAdmission {
  const { definition, name } = lens;
  if (change && definition.allowWrite) {
    const custom = definition.allowWrite({ change, next, start });
    if (!custom.allow) return custom;
  }
  let denied: LensWriteAdmission | undefined;
  for (const member of members) {
    const admission = member.checkWrite(start, next, change, refused);
    if (admission.allow) continue;
    if (!refused) return admission;
    denied ??= admission;
  }
  const was = start.doc.toJSON();
  const now = next.doc.toJSON();
  const steps = change?.steps ?? [];
  const fields = touchedFields(was, now, steps);
  if (!change) {
    // What a suggestion says about itself comes with it, and is no write to the document.
    fields.records = fields.records.filter(
      ([collection]) => collection !== SUGGESTED
    );
  }
  // Only `prepare` can make blocks depend on records, and projecting all records on each letter costs too much.
  const needsRecords = fields.records.length > 0 || !!definition.prepare;
  const sideOf = (state: EditorState, raw: DocumentJSON): Side => {
    const { records: _, ...rest } = raw;
    return { image: lensImageOf(lens, needsRecords ? raw : rest), state };
  };
  const before = sideOf(start, was);
  const after = sideOf(next, now);
  let refusal = fieldRefusal(
    [before.image, after.image],
    fields,
    definition,
    setMap
  );
  const roots = new Set([
    'main',
    ...Object.keys(was.roots ?? {}),
    ...Object.keys(now.roots ?? {}),
    ...steps.flatMap((step) => stepRoot(step) ?? []),
  ]);
  for (const root of roots) {
    if (refusal && !refused) break;
    const own = rootRefusal(before, after, root, change, refused);
    refusal ??= own;
  }
  return (
    denied ??
    (refusal
      ? { allow: false, reason: `lens-${refusal}:${name}` }
      : { allow: true })
  );
}
