import {
  type Anchor,
  type CapabilitySlot,
  type Change,
  type Doc,
  type DocumentJSON,
  type EditorState,
  type Json,
  type Mapping,
  type NodeJSON,
  type NodeKey,
  type PlacedNode,
  type Point,
  type Program,
  type Schema,
  type Selection,
  type Slice,
  type Span,
  type Step,
  isMidSurrogatePair,
  recall,
  widths,
} from '../../model/types';
import {
  type Anchor as G3Anchor,
  type Capture,
  type Mapped,
  anchorAt,
  elementOf,
  mapCapture,
  positionOf,
  type Indexed as Core,
} from './anchor';
import type { Draft } from './author';
import {
  refuse,
  canonicalParse,
  canonicalStringify,
  copyJson,
  copyKeys,
  sameJson,
  validateSchemaContract,
} from './canonical';
import type { Home } from './core';
import { differs, dirtyKeys, splices } from './dirty';
import {
  type Doc as G3Doc,
  type Piece,
  type RootId,
  CLOSE,
  MAIN,
  dict,
  docOf,
  filled,
  frameAt,
  indexedRecords,
  isClose,
  isInt,
  isName,
  isOpen,
  parseRecordKey,
  recordBuckets,
  recordKey,
  resolve as g3Resolve,
  rootOf,
  same,
  seedWriter,
  sliceTree,
  treeAt,
} from './doc';
import { withAttrs } from './edit';
import { must } from './loom-helpers';
import { idOf, partsOf, type Token, type TokenRun, type Writes } from './op';
import {
  type Correction,
  type NodeSpec,
  type NodeType,
  Schema as G3Schema,
  advance,
  checkContent,
  isBroken,
} from './schema';
import type { Step as G3Step } from './state';
import {
  EMPTY,
  SEED,
  type ElementJSON,
  type NodeJSON as G3NodeJSON,
  type Leaf,
  type Tree,
  adopt,
  adoptOver,
  childAt,
  deepFreeze,
  headOf,
  hiddenId,
  hideId,
  elementId,
  childBy,
  contentOf,
  eachChild,
  isContainer,
  isText,
  keptContent,
  knownTypeBit,
  ownProps,
  putChildren,
  sizeOf,
  typeBit,
  typeOf,
  emptyContainers,
  treeOf,
} from './tree';

export const META_RECORD_KEY = '\u0000meta';
export { parseRecordKey };
const SYNTHETIC_ID_PREFIX = '\u0001k:';
function invalidPoint(): never {
  refuse('invalid-point');
}
function toRootId(root?: string): RootId {
  if (root === undefined) return MAIN;
  if (root === MAIN || !isName(root)) invalidPoint();
  return root;
}

const fromRootId = (root: RootId): string | undefined =>
  root === MAIN ? undefined : root;
export const stepRecord = (step: Extract<Step, { kind: 'meta' | 'record' }>) =>
  step.kind === 'meta' ? META_RECORD_KEY : recordKey(step.collection, step.id);

export const makeNodeKey = (
  sessionPrefix: string,
  root: RootId,
  g3Id: string
): NodeKey => `${sessionPrefix}\u0000${root}\u0000${g3Id}` as NodeKey;

const compiled = new WeakMap<
  Program['schema'],
  ReturnType<typeof compileSchema>
>();
export function compileProgram(hooks: Program) {
  const known = compiled.get(hooks.schema);
  const { schema, g3 } = known ?? compileSchema(hooks.schema);
  // One that is not deeply frozen can have other nodes the next time.
  if (!known && isFixed(hooks.schema)) {
    compiled.set(hooks.schema, { schema, g3 });
  }
  return { program: { ...hooks, schema }, g3 };
}
function compileSchema(schema: Program['schema']) {
  const digest = validateSchemaContract(schema);
  let id: string | undefined;
  const nodes = dict<NodeSpec>();
  for (const [name, spec] of Object.entries(schema.nodes)) {
    const content = spec.void ? undefined : (spec.content ?? 'text*');
    nodes[name] = {
      content,
      group: spec.group,
      inline: spec.inline,
      props: spec.defaults,
    };
  }
  const corrections: Correction[] = [];
  // Such a rule only says that ids can come back. Without others, an edit has no changes to read for them.
  const rules = schema.rules.filter(
    ({ builtin, params }) => builtin !== 'unique-id' || params?.defer !== true
  );
  for (const { builtin, fills, repair, type } of rules) {
    if (!builtin || !fills) continue;
    if (!repair) throw new Error(`Nothing repairs "${builtin}"`);
    corrections.push(repair(type, fills) as Correction);
  }
  return {
    schema: {
      ...schema,
      get id() {
        return (id ??= digest());
      },
      rules,
    },
    g3: new G3Schema(
      nodes,
      schema.marks,
      schema.roots.primary,
      corrections,
      rules.length < schema.rules.length
    ),
  };
}

const nodeId = (id: unknown, next: () => string) =>
  typeof id === 'string' && id ? id : SYNTHETIC_ID_PREFIX + next();
/**
 * Reads nodes into those of the engine. One walk copies, checks and freezes them, and notes where each element starts.
 * With `next` they belong to an edit, and it makes their ids.
 */
function readerOf(
  g3Schema: G3Schema,
  next?: (() => string) | null,
  isHidden?: boolean
) {
  const { marks, partialIds, types } = g3Schema;
  const ids = new Map<string, number>();
  /** Where the elements without an id start. The first one is named `seed/1`. */
  const seeds: number[] = [];
  const starts: Array<readonly [root: string, start: number]> = [];
  const above: unknown[] = [];
  let pos = 0;
  /** Whether `checkContent` has something to say about what was read. */
  let isSuspect = false;
  const nextId = next ?? (() => `seed/${seeds.length}`);
  /** Reads a node. With a parent, it leaves out an empty text that says nothing there. */
  function read(
    node: NodeJSON,
    parent?: NodeType | null,
    isOnly?: boolean
  ): G3NodeJSON | undefined {
    // Everything below reads this copy, because a getter can answer differently the next time.
    const own: Record<string, unknown> = { ...node };
    const { id: given, text, type: name } = own;
    const keys = Object.keys(own);
    if (typeof text === 'string') {
      const isMarked = keys.length > 1;
      const isLeftOut =
        !text && parent && !(parent.textblock && (isMarked || !isOnly));
      if (isMarked) {
        for (const key of isLeftOut ? [] : keys) {
          if (key !== 'text' && !Object.hasOwn(marks, key) && !marks['*']) {
            refuse('unknown-mark', key);
          }
        }
        copyKeys(own, above);
      } else copyJson(text);
      if (isLeftOut) return undefined;
      pos += text.length;
      return adoptOver(own as G3NodeJSON);
    }
    const type =
      typeof name === 'string' &&
      text === undefined &&
      (types.get(name) ?? types.get('*'));
    if (!type) refuse('malformed', `Invalid type ${String(name)}`);
    const isNamed = !!given && typeof given === 'string';
    if (!isNamed) seeds.push(pos);
    const id = isNamed || !isHidden || !partialIds ? nodeId(given, nextId) : '';
    if (isNamed || !partialIds) {
      if (!partialIds && ids.has(id)) refuse('malformed', `Duplicate id ${id}`);
      ids.set(id, pos);
    }
    const isAtom = type.spec.content === undefined;
    if (above.includes(node)) refuse('malformed', 'Cyclic JSON');
    above.push(node);
    // Most elements have only a type that is known, and children.
    const isBare =
      !isAtom && keys.length < 3 && !!own.children && types.has(name);
    // An id that is no name goes before anything reads it.
    if (isNamed || !isHidden) own.id = id;
    else {
      if ('id' in own) delete own.id;
      hideId(own, seeds.length);
    }
    if (!isBare) copyKeys(own, above, isAtom ? undefined : 'children');
    const { children } = own;
    const list = (Array.isArray(children) ? children : []) as NodeJSON[];
    pos += 1;
    if (isAtom) delete own.children;
    else {
      if (!list.length && types.has('*')) emptyContainers.add(own);
      own.children = readAll(list, type);
      pos += 1;
    }
    above.pop();
    // A node that came from a document stays the object that views already hold.
    if (Object.isFrozen(node)) {
      if (isNamed && isPlain(node) && isFixed(node) && same(own, node)) {
        return adopt(node);
      }
      if (hiddenId(node) || projected.has(node)) projected.set(own, node);
    }
    const made = adoptOver(own as G3NodeJSON, isBare) as ElementJSON;
    isSuspect ||= isBroken(g3Schema, made);
    return made;
  }
  /** Reads what is in an element, or in a root. */
  function readAll(
    list: readonly NodeJSON[],
    parent?: NodeType,
    sizes?: number[]
  ) {
    let kinds = 0n;
    let last = '';
    // With `push`, each array would hold room for 17.
    const found = list.map((node) => {
      const start = pos;
      const item = read(node, parent, list.length < 2);
      if (item) {
        sizes?.push(pos - start);
        const type = typeOf(item);
        if (type !== last) kinds |= typeBit((last = type));
      }
      return item;
    });
    // Unlike `every`, this also finds the holes of an array.
    const items = (
      found.includes(undefined) ? found.filter(Boolean) : found
    ) as G3NodeJSON[];
    isSuspect ||= !advance(
      { height: 0, items, types: kinds },
      parent?.match ?? g3Schema.top
    )?.validEnd;
    return items;
  }
  return {
    readAll,
    root(name: string, list: readonly NodeJSON[]) {
      starts.push([name, pos]);
      const sizes: number[] = [];
      return treeOf(readAll([...list], undefined, sizes), sizes);
    },
    isSuspect: () => isSuspect,
    find: (id: string): Home | undefined => {
      const n = Number(id.slice(SEED.length));
      const seed = id === SEED + n ? seeds[n - 1] : undefined;
      const at = Math.max(ids.get(id) ?? -1, seed ?? -1);
      const last = starts.findLast(([, start]) => start <= at);
      return (
        last && { root: last[0], token: [seedWriter(last[0]), at - last[1]] }
      );
    },
  };
}

/** Whether a value can never read differently. A frozen object still can where it has a getter. */
const isFixed = (value: unknown): boolean =>
  !value ||
  typeof value !== 'object' ||
  (Object.isFrozen(value) &&
    Object.values(Object.getOwnPropertyDescriptors(value)).every(
      (own) => !own.get && isFixed(own.value)
    ));
/** Such an element of a document reads the same on both sides. Most of them do, and go without the map below. */
const isPlain = (node: G3NodeJSON): boolean =>
  !isText(node) &&
  !keptContent(node) &&
  !!node.children?.length &&
  !node.id?.startsWith(SYNTHETIC_ID_PREFIX) &&
  node.children.every(
    (child) => isText(child) || (hiddenId(node) && fromG3Node(child) === child)
  );
const projected = new WeakMap<object, NodeJSON>();
export function fromG3Node(node: G3NodeJSON): NodeJSON {
  if (isText(node)) return node as NodeJSON;
  const prior = projected.get(node);
  if (prior) return prior;
  if (isPlain(node)) return node as NodeJSON;
  const el = node;
  const out = ownProps(el);
  if (el.id?.startsWith(SYNTHETIC_ID_PREFIX)) delete out.id;
  const read = () => {
    const { children = [] } = el;
    return children.length || emptyContainers.has(el)
      ? sequence(children)
      : Object.freeze([Object.freeze({ text: '' })]);
  };
  // Reading a table does not read its cells.
  if (keptContent(el)) putChildren(out, read);
  else out.children = read();
  const result = Object.freeze(out) as NodeJSON;
  projected.set(result, result);
  projected.set(node, result);
  return result;
}

/**
 * Reads a document from outside and refuses a broken one. With `isHidden`, only `elementId` tells the ids that it gives.
 * A room and a file need them all, so it goes with a local session.
 */
export function openDocument(
  input: DocumentJSON,
  schema: Pick<Schema, 'validate'>,
  g3Schema: G3Schema,
  isHidden?: boolean
) {
  const [issue] = schema.validate(input);
  if (issue) refuse('malformed', issue);
  if (!Array.isArray(input?.children)) {
    refuse('malformed', 'Invalid children');
  }
  const reader = readerOf(g3Schema, null, isHidden);
  const roots = { [MAIN]: reader.root(MAIN, input.children) };
  for (const [name, list] of Object.entries(input.roots ?? {})) {
    if (name === MAIN || !isName(copyJson(name)) || !Array.isArray(list)) {
      refuse('malformed', name);
    }
    roots[name] = reader.root(name, list);
  }
  const records: Record<string, unknown> = {};
  const buckets = dict<Record<string, unknown>>();
  if (input.meta) records[META_RECORD_KEY] = copyJson(input.meta);
  for (const [col, entries] of Object.entries(copyJson(input.records ?? {}))) {
    if (!isName(col) || !entries || typeof entries !== 'object') {
      refuse('malformed', col);
    }
    for (const [id, val] of Object.entries(entries)) {
      records[recordKey(col, id)] = val;
      if (val != null) (buckets[col] ??= dict())[id] = val;
    }
  }
  recordBuckets.set(deepFreeze(records), deepFreeze(buckets));
  const doc = docOf(roots, records);
  if (reader.isSuspect()) checkContent(g3Schema, doc);
  return { doc, find: reader.find };
}

const sequences = new WeakMap<object, readonly NodeJSON[]>();
function sequence(nodes: readonly G3NodeJSON[], key: object = nodes) {
  if (nodes.every(isText)) return nodes as readonly NodeJSON[];
  return recall(sequences, key, () => Object.freeze(nodes.map(fromG3Node)));
}
/** The blocks of a tree. Each page keeps its own, so after an edit only the pages around that edit are read again. */
export const projectRoot = (tree: Tree): readonly NodeJSON[] =>
  recall(sequences, tree, () =>
    Object.freeze(
      tree.height
        ? ([] as NodeJSON[]).concat(
            ...(tree.items as readonly Tree[]).map(projectRoot)
          )
        : sequence((tree as Leaf).items, tree)
    )
  );
/** Nodes that a snapshot or a rebase built again without a change stay the objects that views already hold. */
export function keepBlocks(held: G3Doc, next: G3Doc) {
  for (const [root, tree] of Object.entries(next.roots)) {
    const old = treeAt(held, root);
    if (!old) continue;
    differs(
      old,
      tree,
      () => {},
      (own, node) => {
        if (!projected.has(node)) projected.set(node, fromG3Node(own));
      }
    );
  }
}
type RecordMap = Readonly<Record<string, Readonly<Record<string, Json>>>>;
const NO_RECORDS: RecordMap = Object.freeze(Object.create(null));
function fromG3Document(doc: G3Doc): DocumentJSON {
  const { [MAIN]: children, ...roots } = Object.fromEntries(
    Object.entries(doc.roots).map(([name, tree]) => [name, projectRoot(tree)])
  );
  const meta = doc.records[META_RECORD_KEY] as DocumentJSON['meta'];
  return Object.freeze({
    children: must(children),
    ...filled('roots', roots),
    ...filled('records', indexedRecords(doc.records)),
    ...(meta && { meta }),
  });
}

/** The content of a root, empty where the document has none by that name. */
function treeIn(doc: G3Doc | undefined, root?: string): Tree {
  return (doc && treeAt(doc, toRootId(root))) ?? EMPTY;
}
function assertValidPoint(
  doc: G3Doc,
  point: Point
): { readonly root: RootId; readonly tree: Tree; readonly pos: number } {
  if (
    !point ||
    typeof point !== 'object' ||
    !Number.isSafeInteger(point.pos) ||
    (point.assoc !== -1 && point.assoc !== 1)
  ) {
    invalidPoint();
  }
  const root = toRootId(point.root);
  const tree = treeAt(doc, root) ?? invalidPoint();
  assertBoundary(tree, point.pos);
  return { pos: point.pos, root, tree };
}

export function assertBoundary(tree: Tree, pos: number) {
  if (pos < 0 || pos > tree.size) invalidPoint();
  const { childStart, content, index } = frameAt(tree, pos);
  if (childStart === pos) return;
  const { node } = childBy(content, index);
  if (isText(node) && isMidSurrogatePair(node.text, pos - childStart)) {
    invalidPoint();
  }
}
export function assertValidSpan(
  doc: G3Doc,
  span: Span
): { readonly root: RootId; readonly from: number; readonly to: number } {
  const a = assertValidPoint(doc, span.anchor);
  const f = assertValidPoint(doc, span.focus);
  if (a.root !== f.root) invalidPoint();
  return {
    from: Math.min(a.pos, f.pos),
    root: a.root,
    to: Math.max(a.pos, f.pos),
  };
}
export function assertValidSelection(
  doc: G3Doc,
  selection: Selection | null | undefined
): void {
  if (!selection) return;
  if (selection.kind === 'text') {
    assertValidSpan(doc, selection.range);
    return;
  }
  if (selection.kind === 'multi-range') {
    if (!selection.ranges?.[selection.primary]) invalidPoint();
    for (const r of selection.ranges) assertValidSpan(doc, r);
  }
}

const nameOf = (token: Token | null) => token && idOf(...token);
const placeOf = ({ gap, side, skip }: G3Anchor) => ({
  assoc: side,
  left: nameOf(gap.after),
  right: nameOf(gap.before),
  ...(skip && { skip }),
});

export function piecesToSlice(pieces: readonly Piece[]): Slice {
  const nodes: NodeJSON[] = [];
  let openStart = 0;
  let openEnd = 0;
  for (const p of pieces) {
    if (isClose(p)) openStart += 1;
    else if (isOpen(p)) openEnd += 1;
    else nodes.push(fromG3Node(p));
  }
  return { openEnd, openStart, value: { children: nodes } };
}

export function mappedToMapping(
  mapped: Mapped,
  root: RootId,
  assoc: -1 | 1 = 1
): Mapping {
  const pt = (pos: number) => point(root, pos, assoc);
  return {
    conflicts: mapped.conflicts.map((c) => c.kind),
    deleted: mapped.deleted.map(({ at, by, content }) => ({
      at: Number.isSafeInteger(at) ? pt(at) : null,
      by,
      slice: piecesToSlice(content),
    })),
    pieces: mapped.pieces.map(({ from, to }) => ({
      anchor: pt(from),
      focus: pt(to),
    })),
  };
}

const splitKey = (key: NodeKey) => {
  if (typeof key !== 'string') return null;
  const a = key.indexOf('\0');
  const b = key.indexOf('\0', a + 1);
  return b > a + 1
    ? ([key.slice(0, a), key.slice(a + 1, b), key.slice(b + 1)] as const)
    : null;
};
const documents = new WeakMap<
  Pick<Doc, 'node'>,
  { core: Core; prefix: string }
>();
/** The pages of the main content. */
export function pagesOf(doc: Doc): Tree | undefined {
  const { core } = documents.get(doc) ?? {};
  return core && treeIn(core.doc);
}
/** The elements that an edit made or changed, and all elements around them. It reads no page that both documents share. */
export function changedKeys(before: Doc, after: Doc): readonly NodeKey[] {
  const old = must(documents.get(before));
  const now = must(documents.get(after));
  return dirtyKeys(old.core.doc, now.core.doc, now.prefix);
}
export function hasAnyType(
  doc: Doc,
  _schema: Schema,
  targets: readonly string[]
): boolean {
  const g3Doc = documents.get(doc)?.core.doc;
  if (!g3Doc) return true;
  let mask = 0n;
  for (const type of targets) mask |= knownTypeBit(type);
  if (!mask) return false;
  return Object.values(g3Doc.roots).some((tree) => (tree.deep & mask) !== 0n);
}
export function tableNode(doc: Pick<Doc, 'node'>, key: NodeKey) {
  const found = documents.get(doc);
  const parsed = found && splitKey(key);
  if (!parsed || parsed[0] !== found.prefix) return null;
  const [, root, id] = parsed;
  const location = positionOf(found.core, id);
  if (!location || location.root !== root) return null;
  const node = elementOf(found.core, id);
  if (!node || !isContainer(node)) return null;
  return {
    node,
    at: location.pos,
    root: fromRootId(location.root),
    keyOf: (child: string) => makeNodeKey(found.prefix, location.root, child),
  };
}
export const point = (root: RootId, pos: number, assoc: 1 | -1 = 1): Point =>
  root === MAIN ? { pos, assoc } : { pos, assoc, root };

export function wrapDoc(
  core: Core,
  ctx: {
    readonly epoch: string;
    readonly room: string;
    readonly schema: Schema;
    readonly sessionPrefix: string;
  }
): Doc {
  const { doc } = core;
  const sized = recall(widths, ctx.schema, () => new WeakMap());
  const expose = (node: G3NodeJSON): NodeJSON => {
    const value = fromG3Node(node);
    if (keptContent(node)) sized.set(value, sizeOf(node));
    return value;
  };
  /** An empty text has no key. */
  const keyOf = (root: RootId, node: G3NodeJSON, pos: number) =>
    (isText(node)
      ? node.text &&
        makeNodeKey(
          `${ctx.sessionPrefix}-text`,
          root,
          must(nameOf(must(core.lines[root]).weave.tokenAt(pos)))
        )
      : makeNodeKey(ctx.sessionPrefix, root, elementId(node))) as NodeKey;
  const place = (
    root: RootId,
    node: G3NodeJSON,
    pos: number,
    size = sizeOf(node)
  ): PlacedNode => ({
    key: keyOf(root, node, pos),
    pos,
    size,
    node: expose(node),
    inside() {
      let next = pos + 1;
      return ((node.children ?? []) as readonly G3NodeJSON[]).map((child) => {
        const each = place(root, child, next);
        next += each.size;
        return each;
      });
    },
  });
  let json: DocumentJSON | undefined;
  const facade: Doc = {
    anchor(target: Span | Point): Anchor {
      const pt = 'anchor' in target ? target.anchor : target;
      const { pos, root } = assertValidPoint(doc, pt);
      const span = 'anchor' in target ? assertValidSpan(doc, target) : null;
      return {
        encoded: canonicalStringify({
          room: ctx.room,
          schema: ctx.schema.id,
          epoch: ctx.epoch,
          ...(span && span.from !== span.to
            ? { runs: must(core.lines[root]).weave.runsIn(span.from, span.to) }
            : placeOf(anchorAt(core, pos, pt.assoc, root))),
        }),
        epoch: ctx.epoch,
        ...(root !== MAIN && { root }),
        version: core.order,
      };
    },
    byId(id: string, root?: string): NodeKey | null {
      const found = positionOf(core, id);
      return !found || (root !== undefined && found.root !== root)
        ? null
        : makeNodeKey(ctx.sessionPrefix, found.root, id);
    },
    // The room does not know the names that a session gave before it joined, but the session does.
    holds: ({ epoch, room }) =>
      epoch === ctx.epoch && (room === ctx.room || room === ctx.sessionPrefix),
    locate(anchor: Anchor): Mapping {
      const root = anchor.root ?? MAIN;
      const data = canonicalParse<{
        epoch: string;
        room: string;
        runs?: readonly TokenRun[];
        assoc: -1 | 1;
        left: string | null;
        right: string | null;
        skip?: number;
      }>(anchor.encoded);
      if (anchor.epoch !== data.epoch || !facade.holds(data)) {
        return { conflicts: ['wrong-session'], deleted: [], pieces: [] };
      }
      const parse = (name: string | null) =>
        name === null ? null : partsOf(name);
      const cap: Capture = data.runs
        ? { root, runs: data.runs }
        : {
            root,
            anchor: {
              root,
              gap: { after: parse(data.left), before: parse(data.right) },
              side: data.assoc,
              skip: data.skip ?? 0,
            },
          };
      const res = mappedToMapping(mapCapture(core, cap), root, data.assoc);
      return treeAt(doc, root) ? res : { ...res, conflicts: ['root-gone'] };
    },
    node(key: NodeKey) {
      const parsed = splitKey(key);
      if (!parsed) return null;
      const [prefix, root, id] = parsed;
      const element = prefix === ctx.sessionPrefix;
      if (
        (!element && prefix !== `${ctx.sessionPrefix}-text`) ||
        !treeAt(doc, root)
      ) {
        return null;
      }
      const line = must(core.lines[root]);
      const location = element
        ? positionOf(core, id)
        : line.weave.positionOf(partsOf(id));
      if (
        !location ||
        ('shown' in location ? !location.shown : location.root !== root)
      ) {
        return null;
      }
      const { content, index, childStart } = frameAt(line.tree, location.pos);
      if (index >= content.count) return null;
      const { node } = childBy(content, index);
      if (isText(node) === !!element) return null;
      return { at: point(root, childStart), value: expose(node) };
    },
    *nodes(inRange: Span): Iterable<readonly [NodeKey, Point, NodeJSON]> {
      const { from, root, to } = assertValidSpan(doc, inRange);
      if (from === to) return;
      /** The elements around the next node, from the outside in. */
      const open: Array<{ tree: Tree; base: number; i: number }> = [];
      const enter = (tree: Tree, base: number) => {
        const i = base < from ? childAt(tree, from - base).index : 0;
        if (tree.count && base + tree.size > from) open.push({ tree, base, i });
      };
      enter(rootOf(doc, root), 0);
      while (open.length) {
        const at = must(open.at(-1));
        const { base, tree } = at;
        if (at.i === tree.count) {
          open.pop();
          continue;
        }
        const { node, start } = childBy(tree, at.i);
        const pos = base + start;
        if (pos >= to) return;
        at.i += 1;
        const key = keyOf(root, node, pos);
        if (!key) continue;
        const isPassed: unknown = yield [key, point(root, pos), expose(node)];
        if (!isPassed && isContainer(node)) enter(contentOf(node), pos + 1);
      }
    },
    blocks(inRange: Span) {
      const { from, root, to } = assertValidSpan(doc, inRange);
      const out: PlacedNode[] = [];
      if (from === to) return out;
      eachChild(rootOf(doc, root), from, to, (node, pos, _index, end) => {
        if (pos < to && end > from && (!isText(node) || node.text)) {
          out.push(place(root, node, pos, end - pos));
        }
      });
      return out;
    },
    path(at: Point) {
      try {
        const { pos, tree } = assertValidPoint(doc, at);
        const frames = g3Resolve(tree, pos);
        const path = frames.slice(0, -1).map((frame) => frame.index);
        const { index, content, childStart } = must(frames.at(-1));
        if (!content.count && path.length) {
          return { path: [...path, 0], offset: 0 };
        }
        if (
          index > 0 &&
          childStart === pos &&
          (index === content.count || at.assoc < 0)
        ) {
          const prior = childBy(content, index - 1);
          if (isText(prior.node)) {
            return {
              path: [...path, index - 1],
              offset: prior.node.text.length,
            };
          }
        }
        if (index === content.count) return null;
        return { path: [...path, index], offset: pos - childStart };
      } catch {
        return null;
      }
    },
    point(path, offset, root, assoc = 1) {
      let tree = treeAt(doc, root ?? MAIN);
      if (!tree || !isInt(offset)) return null;
      let pos = 0;
      let left = path.length;
      // WebKit 26.5 can crash when it compiles a loop over `path.entries()` here.
      for (const index of path) {
        left -= 1;
        // The place inside of an empty container.
        if (!left && pos && !tree.count && index === 0 && !offset) break;
        if (!isInt(index, 0, tree.count - 1)) {
          return null;
        }
        const { node, start } = childBy(tree, index);
        pos += start;
        if (!left) {
          if (
            isText(node)
              ? offset > node.text.length ||
                isMidSurrogatePair(node.text, offset)
              : offset
          ) {
            return null;
          }
          break;
        }
        if (!isContainer(node)) return null;
        pos += 1;
        tree = contentOf(node);
      }
      if (!path.length && offset > tree.size) return null;
      return { assoc, pos: pos + offset, ...(root !== undefined && { root }) };
    },
    records: (collection) =>
      (indexedRecords(doc.records)[collection] ?? NO_RECORDS) as RecordMap,
    record(collection: string, id: string): Json | undefined {
      return doc.records[recordKey(collection, id)] as Json | undefined;
    },
    meta: () => doc.records[META_RECORD_KEY] as DocumentJSON['meta'],
    resolve(at: Point) {
      const { pos, root, tree } = assertValidPoint(doc, at);
      return g3Resolve(tree, pos)
        .slice(1)
        .map(({ index, node, start }) => ({
          index,
          key: keyOf(root, must(node), start),
          start,
        }));
    },
    roots(): readonly string[] {
      return Object.keys(doc.roots).filter((r) => r !== MAIN);
    },
    size(root?: string): number {
      return treeIn(doc, root).size;
    },
    splices(before, root) {
      return splices(
        treeIn(documents.get(before)?.core.doc, root),
        treeIn(doc, root)
      );
    },
    slice(range: Span): Slice {
      const { from, root, to } = assertValidSpan(doc, range);
      return piecesToSlice(sliceTree(rootOf(doc, root), from, to));
    },
    toJSON(): DocumentJSON {
      return (json ??= fromG3Document(doc));
    },
  };
  documents.set(facade, { core, prefix: ctx.sessionPrefix });
  return Object.freeze(facade);
}

export type FinishArgs = [
  effects?: Change['effects'],
  start?: EditorState,
  selection?: Selection | null,
  marks?: EditorState['storedMarks'],
  slots?: Map<symbol, CapabilitySlot<unknown>>,
  values?: Map<symbol, unknown>,
];
/** Writes steps on a copy of a document, each on what the one before left. */
export function writeOn<F extends Pick<Core, 'doc' | 'schema'>, R>(
  start: F,
  id: string,
  draft: {
    readonly step: (edit: G3Step, root: RootId, fit: boolean) => F;
    readonly finish: (...args: FinishArgs) => R;
  }
) {
  let n = 0;
  const next = () => `${id}/${(n += 1)}`;
  const self = {
    frame: start,
    finish: draft.finish,
    lower: (edit: Step) => lowerStep(edit, self.frame.doc, start.schema, next),
    apply({ g3Steps, root, repair }: Lowered) {
      for (const edit of g3Steps) self.frame = draft.step(edit, root, repair);
      return self.frame;
    },
  };
  return self;
}
export type Writer = Pick<ReturnType<typeof writeOn>, 'lower' | 'apply'>;
export type Lowered = ReturnType<typeof lowerStep>;

export function writesOf(
  { add, rem }: Pick<Extract<Step, { kind: 'mark' }>, 'add' | 'rem'>,
  { marks }: G3Schema
): Writes {
  const writes: Record<string, Writes[string]> = {};
  for (const isAdded of [false, true]) {
    for (const [key, value] of Object.entries(isAdded ? add : rem)) {
      if (marks[key] === 'set' && Array.isArray(value)) {
        const previous = writes[key];
        const members: Record<string, boolean> =
          previous && 'members' in previous ? { ...previous.members } : {};
        for (const member of value) {
          if (typeof member === 'string') members[member] = isAdded;
        }
        writes[key] = { members };
      } else {
        writes[key] = isAdded
          ? { ...writes[key], to: value }
          : { to: null, was: value };
      }
    }
  }
  return writes;
}
function lowered(root: RootId, edit: G3Step, repair = false) {
  return { root, g3Steps: [edit], repair };
}
function lowerStep(
  step: Step,
  doc: G3Doc,
  g3Schema: G3Schema,
  nextId: () => string
): {
  readonly g3Steps: readonly G3Step[];
  readonly repair: boolean;
  readonly root: RootId;
  readonly selection?: Selection | null;
} {
  const opening = ({ children, ...head }: Record<string, unknown>) => {
    if (!g3Schema.types.has(String(head.type)) && !g3Schema.types.has('*')) {
      refuse('unknown-type', String(head.type));
    }
    return { open: { ...head, id: nodeId(head.id, nextId) } };
  };
  const reader = () => readerOf(g3Schema, nextId);
  if (step.kind === 'selection') {
    assertValidSelection(doc, step.value);
    return { g3Steps: [], repair: false, root: MAIN, selection: step.value };
  }
  if (step.kind === 'meta' || step.kind === 'record') {
    return lowered(MAIN, { record: stepRecord(step), value: step.value });
  }
  if (step.kind === 'root') {
    const root = toRootId(step.name);
    if (step.children?.some((n) => typeof n.text === 'string')) {
      refuse('malformed', root);
    }
    const children = step.children && reader().readAll(step.children);
    return lowered(root, { children, root });
  }
  if (step.kind === 'replace') {
    const span = assertValidSpan(doc, step.range);
    const { root } = span;
    let { from, to } = span;
    let insert: readonly G3NodeJSON[] = reader().readAll(
      step.insert.value.children.filter((child) => child.text !== '')
    );
    // Keep an identical enclosing shell and its anchors when only the content changes.
    while (insert.length === 1 && from + 1 < to) {
      const node = must(insert[0]);
      if (!isContainer(node)) break;
      const frame = frameAt(rootOf(doc, root), from + 1);
      if (
        !frame.node ||
        frame.start !== from + 1 ||
        frame.content.size !== to - from - 2 ||
        !sameJson(headOf(node), headOf(frame.node))
      ) {
        break;
      }
      from += 1;
      to -= 1;
      insert = must(node.children);
    }
    const draft: Draft = { from, insert, to };
    return lowered(root, [draft], step.fit === 'fit');
  }
  if (step.kind === 'move') {
    const { from, root, to } = assertValidSpan(doc, step.range);
    const dest = assertValidPoint(doc, step.to);
    if (dest.root !== root) invalidPoint();
    return lowered(root, { dest: dest.pos, from, to }, true);
  }
  if (step.kind === 'mark') {
    const { from, root, to } = assertValidSpan(doc, step.range);
    return lowered(root, [{ from, to, writes: writesOf(step, g3Schema) }]);
  }
  if (step.kind === 'props') {
    const { pos, root, tree } = assertValidPoint(doc, step.at);
    const frame = frameAt(tree, pos);
    const targetPos =
      frame.index < frame.content.count ? pos : Math.max(0, frame.start - 1);
    const attrs: Record<string, unknown> = { ...step.set };
    for (const key of step.unset) attrs[key] = null;
    return lowered(root, [
      { attrs, from: targetPos, node: true, to: targetPos + 1 },
    ]);
  }
  if (step.kind === 'split') {
    const { pos, root, tree } = assertValidPoint(doc, step.at);
    const frames = g3Resolve(tree, pos);
    const { depth } = step;
    if (!isInt(depth, 1, frames.length - 1)) invalidPoint();
    const pieces: Piece[] = Array.from({ length: depth }, () => CLOSE);
    for (let i = depth - 1; i >= 0; i -= 1) {
      const target = frames[frames.length - 1 - i]?.node;
      if (!target) continue;
      const props = (step.props ?? {}) as Record<string, unknown>;
      const id = depth === 1 ? props.id : null;
      pieces.push(opening({ ...withAttrs(headOf(target), props), id }));
    }
    return lowered(root, [{ from: pos, insert: pieces, to: pos }], true);
  }
  if (step.kind === 'join') {
    const { pos, root, tree } = assertValidPoint(doc, step.at);
    const { depth } = step;
    if (
      !isInt(depth, 1, Math.min(pos, tree.size - pos)) ||
      !sliceTree(tree, pos - depth, pos).every(isClose) ||
      !sliceTree(tree, pos, pos + depth).every(isOpen)
    ) {
      invalidPoint();
    }
    return lowered(root, [{ from: pos - depth, to: pos + depth }], true);
  }
  if (step.kind === 'wrap') {
    const { from, root, to } = assertValidSpan(doc, step.range);
    const { shell } = step;
    if (!shell || 'text' in shell || typeof shell.type !== 'string') {
      refuse('malformed', 'Invalid wrapper');
    }
    return lowered(
      root,
      [
        { from, insert: [opening(shell)], to: from },
        { from: to, insert: [CLOSE], to },
      ],
      true
    );
  }
  if (step.kind === 'unwrap') {
    const { from, root, to } = assertValidSpan(doc, step.range);
    const frame = frameAt(rootOf(doc, root), from);
    if (frame.index >= frame.content.count) invalidPoint();
    const outer = childBy(frame.content, frame.index);
    const start = frame.start + outer.start;
    const end = start + sizeOf(outer.node);
    if (!isContainer(outer.node) || from !== start || to !== end) {
      invalidPoint();
    }
    return lowered(
      root,
      [
        { from: start, to: start + 1 },
        { from: end - 1, to: end },
      ],
      true
    );
  }
  return refuse('malformed');
}
