import {
  type Editor,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  type Receipt,
  setProps,
  span,
} from '../core';
import type { AiBlockContextScope } from '../safety/cloud-safe';

/** Element type of a block that a model writes from its prompt, and again on request. */
export const AI_BLOCK_TYPE = 'ai_block';
/** What a person sets up for an AI block. */
export type AiBlockConfig = Readonly<{
  contextScope?: AiBlockContextScope;
  /** The section to read, by its id. The section of the block itself when omitted. */
  contextTargetId?: string;
  prompt?: string;
  scheduleCron?: string;
}>;
/** The element of an AI block. */
export type AiBlockElement = ElementNode &
  AiBlockConfig &
  Readonly<{ blockId?: string; type: typeof AI_BLOCK_TYPE }>;

const BLOCK_ID = /^aib-[A-Za-z0-9_-]{4,64}$/;
export const isBlockId = (value: unknown): value is string =>
  typeof value === 'string' && BLOCK_ID.test(value);
export const isAiBlock = (node: NodeJSON | undefined): node is AiBlockElement =>
  !!node && isElementNode(node) && node.type === AI_BLOCK_TYPE;
/** Makes the id of a new AI block. */
export const mintAiBlockId = (): string =>
  `aib-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

/** Makes an id from what every copy of a document knows, so that all of them make the same one. */
export function idFrom(
  blockId: string,
  salt: string,
  taken: ReadonlySet<string>
): string {
  for (let attempt = 0; ; attempt += 1) {
    let a = 0x81_1c_9d_c5;
    let b = 0x9e_37_79_b9;
    for (const char of `${blockId}\0${salt}\0${attempt}`) {
      const code = char.codePointAt(0) ?? 0;
      a = Math.imul(a ^ code, 0x01_00_01_93);
      b = Math.imul(b ^ code, 0x85_eb_ca_6b);
    }
    const id = `aib-${[a, b]
      .map((half) => (half >>> 0).toString(16).padStart(8, '0'))
      .join('')}`;
    if (!taken.has(id)) return id;
  }
}
/** The ids that AI blocks get after a commit, because another one has theirs or they have none. */
function idRepairs(
  { after, before }: Receipt,
  isRemote: boolean
): ReadonlyArray<readonly [key: NodeKey, blockId: string]> {
  const blocks = new Map<
    NodeKey,
    Readonly<{ node: AiBlockElement; pos: number }>
  >();
  for (const root of new Set([undefined, ...after.doc.roots()])) {
    const size = after.doc.size(root);
    if (!size) continue;
    for (const [key, { pos }, node] of after.doc.nodes(span(0, size, root))) {
      if (isAiBlock(node) && !blocks.has(key)) blocks.set(key, { node, pos });
    }
  }
  const known = [...blocks.values()].flatMap(({ node }) => node.blockId ?? []);
  const taken = new Set(known.filter(isBlockId));
  const wasAt = (key: NodeKey) => {
    const node = before.doc.node(key)?.value;
    return isAiBlock(node) ? node : undefined;
  };
  const owners = new Map<string, NodeKey>();
  if (!isRemote) {
    // The block that had the id before keeps it, also when its copy went in above it.
    for (const [key, { node }] of blocks) {
      const { blockId } = node;
      if (
        isBlockId(blockId) &&
        !owners.has(blockId) &&
        wasAt(key)?.blockId === blockId
      ) {
        owners.set(blockId, key);
      }
    }
  }
  return [...blocks].flatMap(([key, { node, pos }]) => {
    const { blockId, id } = node;
    if (isBlockId(blockId)) {
      const owner = owners.get(blockId);
      if (!owner) owners.set(blockId, key);
      if (!owner || owner === key) return [];
    } else {
      // One that was there without an id before is not for this commit to change.
      const was = wasAt(key);
      if (was && (isRemote || was.blockId === blockId)) return [];
    }
    // All copies see the same order of a remote change, so they choose the same block and the same id.
    const fresh = isRemote
      ? idFrom(
          isBlockId(blockId) ? blockId : 'missing',
          typeof id === 'string' && id ? id : String(pos),
          taken
        )
      : mintAiBlockId();
    taken.add(fresh);
    return [[key, fresh] as const];
  });
}
const hasNewId = ({ after, before, dirty }: Receipt): boolean =>
  dirty.some((key) => {
    const node = after.doc.node(key)?.value;
    const was = before.doc.node(key)?.value;
    return isAiBlock(node) && !(isAiBlock(was) && was.blockId === node.blockId);
  });
/** Gives each AI block an id of its own. */
export function settleIds(editor: Editor, receipt: Receipt): void {
  if (editor.readOnly || !hasNewId(receipt)) return;
  const origins = new Set(
    [receipt.change, ...receipt.changes].map(({ origin }) => origin)
  );
  // An undo brings back what was there, with its ids.
  if (origins.has('undo') || origins.has('redo')) return;
  const isRemote = origins.has('remote');
  const repairs = idRepairs(receipt, isRemote);
  if (!repairs.length) return;
  editor.update(
    (tx) => {
      for (const [key, blockId] of repairs) setProps(tx, key, { blockId });
    },
    isRemote ? { save: false } : { merge: true }
  );
}

/** The ids that one Markdown document has had so far, by the registry that reads it. */
const readIds =
  /*#__PURE__*/
  new WeakMap<object, { ids: Set<string>; offset: number }>();
/** The id for a block in Markdown. A registry can read more than one document, and each starts at the top again. */
export function idInMarkdown(
  blockId: string,
  registry: object,
  offset: number | undefined
): string {
  const last = readIds.get(registry);
  const isNext = !!last && (offset === undefined || offset > last.offset);
  const ids = isNext ? last.ids : new Set<string>();
  const own = ids.has(blockId)
    ? idFrom(blockId, `md:${ids.size}`, ids)
    : blockId;
  ids.add(own);
  readIds.set(registry, { ids, offset: offset ?? last?.offset ?? -1 });
  return own;
}
