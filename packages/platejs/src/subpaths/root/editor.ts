import {
  type AnyPlugin,
  type CapabilitySlot,
  type CompiledSchema,
  createEditor as _createCoreEditor,
  createKit as _createCoreKit,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  HOOK_INTERCEPT_TX,
  isElementNode,
  mapPath,
  type Path,
  pathStartsWith,
  type Selection as CoreSelection,
  setEditorReadOnly,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  type HistoryOptions,
  HistoryPlugin as _HistoryPlugin,
} from '../../history';
import { HtmlPlugin as _HtmlPlugin } from '../../html';

export {
  getEditorReadOnlyState,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../../core';
export { HistoryPlugin } from '../../history';

const DEFAULT_PARAGRAPH = () => [
  { children: [{ text: '' }], type: 'paragraph' },
];

const validateSharedStateRecords = (doc: unknown): void => {
  if (!doc || typeof doc !== 'object' || Array.isArray(doc)) return;
  const { records } = doc as Readonly<Record<string, unknown>>;
  if (!records || typeof records !== 'object' || Array.isArray(records)) return;
  const sharedState = (records as Readonly<Record<string, unknown>>)[
    'shared-state'
  ];
  if (sharedState === undefined) return;
  if (
    !sharedState ||
    typeof sharedState !== 'object' ||
    Array.isArray(sharedState)
  ) {
    throw new Error('Invalid records["shared-state"] map.');
  }
  for (const [key, entry] of Object.entries(
    sharedState as Readonly<Record<string, unknown>>
  )) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error(
        `Invalid records["shared-state"]["${key}"] register entry.`
      );
    }
    const rec = entry as Readonly<Record<string, unknown>>;
    if ('encoded' in rec) {
      throw new Error(
        `Retired encoded register shape in records["shared-state"]["${key}"].`
      );
    }
    if (
      !('value' in rec) ||
      ('writeId' in rec &&
        (typeof rec.writeId !== 'string' || rec.writeId.trim().length === 0))
    ) {
      throw new Error(
        `Malformed register in records["shared-state"]["${key}"]: expected value and valid writeId.`
      );
    }
  }
};

const assertInitialEnvelopeSchemaMatches = (
  rawInit: unknown,
  targetSchema: import('../../core').SchemaIdentityConfig | undefined
): void => {
  if (!rawInit || typeof rawInit !== 'object' || Array.isArray(rawInit)) return;
  const rec = rawInit as Readonly<Record<string, unknown>>;
  if (!('document' in rec) || !('schema' in rec)) return;
  const rawSchema = rec.schema as Readonly<Record<string, unknown>> | undefined;
  if (!rawSchema || typeof rawSchema !== 'object') return;
  if (!targetSchema) return;
  if (
    rawSchema.kind === 'named' &&
    (rawSchema.id !== targetSchema.id ||
      rawSchema.version !== targetSchema.version)
  ) {
    throw new Error(
      `Schema mismatch: persisted document schema (${String(rawSchema.id)}@${String(rawSchema.version)}) does not match editor schema (${targetSchema.id}@${targetSchema.version}).`
    );
  }
};

const assertClosedSchemaElementsMatch = (
  doc: DocumentValue | readonly Descendant[],
  kit: ReturnType<typeof _createCoreKit>,
  targetSchema: import('../../core').SchemaIdentityConfig | undefined
): void => {
  if (targetSchema?.unknown !== 'reject') return;
  const checkNodes = (nodes: readonly Descendant[]) => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (!kit.schema.element(node.type)) {
        throw new Error(
          `Persisted document does not match current schema: unknown element type "${node.type}".`
        );
      }
      if (node.children.length > 0) checkNodes(node.children);
    }
  };
  if (Array.isArray(doc)) {
    checkNodes(doc);
    return;
  }
  const docVal = doc as DocumentValue;
  checkNodes(docVal.children);
  if (docVal.roots) {
    for (const rootNodes of Object.values(docVal.roots)) {
      if (Array.isArray(rootNodes)) checkNodes(rootNodes);
    }
  }
};

const normalizeInitialDocValue = (
  raw: unknown
): DocumentValue | readonly Descendant[] | undefined =>
  raw &&
  typeof raw === 'object' &&
  !Array.isArray(raw) &&
  'document' in raw &&
  (raw as { document?: unknown }).document
    ? (raw as { document: DocumentValue }).document
    : (raw as DocumentValue | readonly Descendant[] | undefined);

const ELEMENT_ID_ALPHABET =
  '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-';
const ELEMENT_ID_CAPABILITY_ID = Symbol.for('platejs.vnext.elementIdStamp');

const generateElementId = (claimed?: ReadonlySet<string>): string => {
  for (let attempt = 0; attempt < 32; attempt += 1) {
    let id = '';
    if (
      globalThis.crypto !== undefined &&
      typeof globalThis.crypto.getRandomValues === 'function'
    ) {
      const bytes = new Uint8Array(10);
      globalThis.crypto.getRandomValues(bytes);
      for (const byte of bytes) {
        id += ELEMENT_ID_ALPHABET[byte & 63];
      }
    } else {
      for (let i = 0; i < 10; i += 1) {
        id += ELEMENT_ID_ALPHABET[Math.floor(Math.random() * 64)];
      }
    }
    if (!claimed || !claimed.has(id)) return id;
  }
  return `el_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
};

const ELEMENT_ID_OPT_IN_KEYS = new Set([
  '__elementIdStamp',
  'ai',
  'authored',
  'blockMenu',
  'blockSelection',
  'bookmark',
  'comment',
  'comments',
  'discussion',
  'dnd',
  'footnote',
  'ink',
  'nodeId',
  'reference',
  'smartChip',
  'synced-block',
  'syncedBlock',
  'synced_block',
  'table',
  'toc',
]);

const INLINE_ELEMENT_TYPES_NO_ID = new Set([
  'a',
  'comment',
  'date',
  'inline_equation',
  'link',
  'mention',
  'mention_input',
  'tag',
]);

const hasElementIdOptIn = (plugins: readonly AnyPlugin[]): boolean => {
  for (const rawPlugin of plugins) {
    const p = rawPlugin as
      | {
          readonly handle?: { readonly key?: string };
          readonly key?: string;
          readonly name?: string;
          readonly plugins?: readonly AnyPlugin[];
        }
      | undefined;
    if (!p) continue;
    const key = p.handle?.key ?? p.key ?? p.name;
    if (typeof key === 'string' && ELEMENT_ID_OPT_IN_KEYS.has(key)) {
      return true;
    }
    if (Array.isArray(p.plugins) && hasElementIdOptIn(p.plugins)) {
      return true;
    }
  }
  return false;
};

const isClosedSchemaWithoutId = (schema: CompiledSchema | undefined): boolean =>
  Boolean(
    schema &&
    schema.unknown === 'reject' &&
    schema.property?.('id') === undefined
  );

const shouldSkipElementId = (
  node: ElementNode,
  schema?: CompiledSchema
): boolean =>
  Boolean(schema?.isInline(node.type)) ||
  INLINE_ELEMENT_TYPES_NO_ID.has(node.type);

const createInitialIdAllocator = (
  claimed: ReadonlySet<string>,
  reserved?: ReadonlySet<string>
): (() => string) => {
  let next = 1;
  return () => {
    while (true) {
      const id = `el_${next}`;
      next += 1;
      if (!claimed.has(id) && (!reserved || !reserved.has(id))) {
        return id;
      }
    }
  };
};

const collectExistingElementIds = (
  nodes: readonly Descendant[],
  out: Set<string>
): void => {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (typeof node.id === 'string' && node.id.length > 0) {
      out.add(node.id);
    }
    if (node.children.length > 0) {
      collectExistingElementIds(node.children, out);
    }
  }
};

const stampElementIdsInNodes = (
  nodes: readonly Descendant[],
  claimed: Set<string>,
  allocateId: () => string,
  schema?: CompiledSchema
): Descendant[] =>
  nodes.map((node) => {
    if (!isElementNode(node)) return node;
    const rawId = node.id;
    const skipSelf = shouldSkipElementId(node, schema);
    let nextId: unknown = rawId;
    if (!skipSelf) {
      if (
        typeof rawId === 'string' &&
        rawId.length > 0 &&
        !claimed.has(rawId)
      ) {
        nextId = rawId;
      } else {
        nextId = allocateId();
      }
      claimed.add(nextId as string);
    }
    const nextChildren = stampElementIdsInNodes(
      node.children,
      claimed,
      allocateId,
      schema
    );
    if (nextId === rawId && nextChildren === node.children) return node;
    return {
      ...node,
      children: nextChildren,
      ...(skipSelf ? {} : { id: nextId as string }),
    };
  });

const stampMissingElementIdsInDocValue = (
  val: DocumentValue | readonly Descendant[] | undefined,
  schema?: CompiledSchema
): DocumentValue | readonly Descendant[] | undefined => {
  if (!val) return val;
  const reserved = new Set<string>();
  const claimed = new Set<string>();
  const allocateId = createInitialIdAllocator(claimed, reserved);
  if (Array.isArray(val)) {
    collectExistingElementIds(val, reserved);
    return stampElementIdsInNodes(val, claimed, allocateId, schema);
  }
  const doc = val as DocumentValue;
  collectExistingElementIds(doc.children, reserved);
  if (doc.roots) {
    for (const rNodes of Object.values(doc.roots)) {
      if (Array.isArray(rNodes)) collectExistingElementIds(rNodes, reserved);
    }
  }
  const nextChildren = stampElementIdsInNodes(
    doc.children,
    claimed,
    allocateId,
    schema
  );
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (doc.roots) {
    nextRoots = {};
    for (const [rKey, rNodes] of Object.entries(doc.roots)) {
      nextRoots[rKey] = Array.isArray(rNodes)
        ? stampElementIdsInNodes(rNodes, claimed, allocateId, schema)
        : rNodes;
    }
  }
  return {
    ...doc,
    children: nextChildren,
    ...(nextRoots ? { roots: nextRoots } : {}),
  };
};

const collectDocElementNodes = (doc: DocumentValue): ElementNode[] => {
  const out: ElementNode[] = [];
  const walk = (list: readonly Descendant[]): void => {
    for (const n of list) {
      if (!isElementNode(n)) continue;
      out.push(n);
      if (
        n.children.length > 0 &&
        !(n.children.length === 1 && !isElementNode(n.children[0]))
      ) {
        walk(n.children);
      }
    }
  };
  walk(doc.children);
  if (doc.roots) {
    for (const rNodes of Object.values(doc.roots)) {
      if (Array.isArray(rNodes)) walk(rNodes);
    }
  }
  return out;
};

const createElementIdStampCapability = (): CapabilitySlot<
  { activeTxDepth: number },
  Record<string, never>
> => ({
  createSessionState: (host) => {
    const state = { activeTxDepth: 0 };
    return {
      api: {},
      interceptTx: (tx, next) => {
        const isOutermost = state.activeTxDepth === 0;
        state.activeTxDepth += 1;
        const beforeDoc = isOutermost ? tx.getValue() : null;
        try {
          next();
          if (!isOutermost || !beforeDoc) return;
          const schema = (host.getEditor?.() as Editor | undefined)?.kit.schema;
          if (isClosedSchemaWithoutId(schema)) return;
          const { steps } = tx;
          const structuralIndices: number[] = [];
          let hasSpliceInsert = false;
          for (let si = 0; si < steps.length; si += 1) {
            const step = steps[si];
            if (step.kind === 'spliceChildren' && step.insert.length > 0) {
              structuralIndices.push(si);
              hasSpliceInsert = true;
            } else if (
              step.kind === 'splitNode' ||
              (step.kind === 'rootOp' && step.op === 'create')
            ) {
              structuralIndices.push(si);
            }
          }
          if (structuralIndices.length === 0) return;

          const doc = tx.getValue();
          const candidateMap = new Map<
            string,
            {
              readonly node: ElementNode;
              readonly path: Path;
              readonly root?: string;
            }
          >();
          const addSubtreeCandidates = (
            node: Descendant,
            path: Path,
            root: string | undefined
          ): void => {
            if (!isElementNode(node)) return;
            const key = `${root ?? ''}:${path.join(',')}`;
            if (!candidateMap.has(key)) {
              candidateMap.set(
                key,
                root === undefined ? { node, path } : { node, path, root }
              );
            }
            if (
              node.children.length > 0 &&
              !(node.children.length === 1 && !isElementNode(node.children[0]))
            ) {
              for (let i = 0; i < node.children.length; i += 1) {
                addSubtreeCandidates(node.children[i], [...path, i], root);
              }
            }
          };

          const mapPathThroughTail = (
            initialPath: Path,
            initialRoot: string | undefined,
            fromStepIdx: number
          ): { readonly path: Path; readonly root?: string } | null => {
            let curPath: Path | null = initialPath;
            let curRoot = initialRoot;
            for (let j = fromStepIdx; j < steps.length; j += 1) {
              const s = steps[j];
              if (s.kind === 'moveNode') {
                if (
                  (s.fromRoot ?? undefined) === curRoot &&
                  pathStartsWith(curPath, s.from)
                ) {
                  curPath = [...s.to, ...curPath.slice(s.from.length)];
                  curRoot = s.toRoot;
                  continue;
                }
                const mapped = mapPath(curPath, s, curRoot);
                if (mapped === null) return null;
                curPath = mapped;
                continue;
              }
              const stepRoot =
                'root' in s && typeof s.root === 'string' ? s.root : undefined;
              if (stepRoot !== curRoot) continue;
              const mapped = mapPath(curPath, s, curRoot);
              if (mapped === null) return null;
              curPath = mapped;
            }
            return curRoot === undefined
              ? { path: curPath }
              : { path: curPath, root: curRoot };
          };

          for (const si of structuralIndices) {
            const step = steps[si];
            if (step.kind === 'spliceChildren') {
              for (let k = 0; k < step.insert.length; k += 1) {
                if (!isElementNode(step.insert[k])) continue;
                const mapped = mapPathThroughTail(
                  [...step.path, step.index + k],
                  step.root,
                  si + 1
                );
                if (!mapped) continue;
                const live = getNodeAtDoc(doc, mapped.path, mapped.root);
                if (live) addSubtreeCandidates(live, mapped.path, mapped.root);
              }
            } else if (step.kind === 'splitNode') {
              const last = step.path.at(-1);
              if (last !== undefined) {
                const rightPath = [...step.path.slice(0, -1), last + 1];
                const mapped = mapPathThroughTail(rightPath, step.root, si + 1);
                if (mapped) {
                  const live = getNodeAtDoc(doc, mapped.path, mapped.root);
                  if (live) {
                    addSubtreeCandidates(live, mapped.path, mapped.root);
                  }
                }
              }
            } else if (step.kind === 'rootOp' && step.op === 'create') {
              const rNodes =
                doc.roots && Object.hasOwn(doc.roots, step.root)
                  ? doc.roots[step.root]
                  : undefined;
              if (Array.isArray(rNodes)) {
                for (let k = 0; k < rNodes.length; k += 1) {
                  addSubtreeCandidates(rNodes[k], [k], step.root);
                }
              }
            }
          }

          if (candidateMap.size === 0) return;

          let needsCollisionCheck = false;
          for (const { node } of candidateMap.values()) {
            if (
              !shouldSkipElementId(node, schema) &&
              typeof node.id === 'string' &&
              node.id.length > 0
            ) {
              needsCollisionCheck = true;
              break;
            }
          }

          const claimed = new Set<string>();
          let existingElements: WeakSet<ElementNode> | null = null;
          if (needsCollisionCheck) {
            if (hasSpliceInsert) {
              existingElements = new WeakSet<ElementNode>(
                collectDocElementNodes(beforeDoc)
              );
            }
            const candidateNodes = new Set<ElementNode>();
            for (const { node } of candidateMap.values()) {
              candidateNodes.add(node);
            }
            const collectClaimed = (list: readonly Descendant[]): void => {
              for (const n of list) {
                if (!isElementNode(n)) continue;
                if (
                  !candidateNodes.has(n) &&
                  typeof n.id === 'string' &&
                  n.id.length > 0
                ) {
                  claimed.add(n.id);
                }
                if (
                  n.children.length > 0 &&
                  !(n.children.length === 1 && !isElementNode(n.children[0]))
                ) {
                  collectClaimed(n.children);
                }
              }
            };
            collectClaimed(doc.children);
            if (doc.roots) {
              for (const rNodes of Object.values(doc.roots)) {
                if (Array.isArray(rNodes)) collectClaimed(rNodes);
              }
            }
          }

          for (const { node, path, root } of candidateMap.values()) {
            if (existingElements?.has(node)) continue;
            if (shouldSkipElementId(node, schema)) continue;
            const rawId = node.id;
            const hasValidId = typeof rawId === 'string' && rawId.length > 0;
            if (!hasValidId || claimed.has(rawId)) {
              const nextId = generateElementId(claimed);
              claimed.add(nextId);
              tx.setNodeProps(path, { id: nextId }, root);
            } else {
              claimed.add(rawId);
            }
          }
        } finally {
          state.activeTxDepth = Math.max(0, state.activeTxDepth - 1);
        }
      },
      state,
    };
  },
  hookMask: HOOK_INTERCEPT_TX,
  id: ELEMENT_ID_CAPABILITY_ID,
  priority: 5,
});

const _ElementIdStampPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    capabilities: () => [createElementIdStampCapability()],
    key: '__elementIdStamp',
  });

const TX_COMMAND_HANDLER = Symbol.for('platejs.txCommand');

function dispatchTransactionCommand(
  editor: Editor,
  tx: Transaction,
  cmd: unknown,
  rawInput?: unknown
): boolean {
  const cmdName =
    typeof cmd === 'string'
      ? cmd
      : cmd &&
          typeof cmd === 'object' &&
          typeof (cmd as { readonly key?: unknown }).key === 'string'
        ? (cmd as { readonly key: string }).key
        : null;
  if (!cmdName) return false;

  const pluginsOrdered = editor.kit?.pluginsOrdered ?? [];
  for (const entry of pluginsOrdered) {
    const inst = editor.plugin(entry.handle);
    const apiBag = inst?.api as unknown as
      | Readonly<{
          readonly [TX_COMMAND_HANDLER]?: (
            tx: Transaction,
            name: string,
            input?: unknown
          ) => boolean | undefined;
        }>
      | undefined;
    const handler = apiBag?.[TX_COMMAND_HANDLER];
    if (typeof handler === 'function') {
      const handled = handler(tx, cmdName, rawInput);
      if (handled !== undefined) return handled;
    }
  }

  const input = (rawInput ?? {}) as Readonly<Record<string, unknown>>;
  switch (cmdName) {
    case 'addMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.add(key, input.value ?? true);
      return true;
    }
    case 'delete': {
      const direction = input.direction === 'forward' ? 'forward' : 'backward';
      if (direction === 'forward') {
        tx.text.deleteForward(input);
      } else {
        tx.text.deleteBackward(input);
      }
      return true;
    }
    case 'deleteSlice': {
      tx.slice.delete(input);
      return true;
    }
    case 'insertBreak': {
      tx.break.insert(input);
      return true;
    }
    case 'insertText': {
      const text = typeof input.text === 'string' ? input.text : '';
      const opts =
        input.options && typeof input.options === 'object'
          ? (input.options as Record<string, unknown>)
          : undefined;
      tx.text.insert(text, opts);
      return true;
    }
    case 'removeMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.remove(key);
      return true;
    }
    case 'replaceSlice': {
      if (input.slice === undefined) return false;
      tx.slice.replace(input.slice, input);
      return true;
    }
    case 'toggleMark': {
      const key = typeof input.key === 'string' ? input.key : null;
      if (!key) return false;
      tx.marks.toggle(key, input.value ?? true);
      return true;
    }
    default: {
      return false;
    }
  }
}

function bindTransactionCommandProxy(editor: Editor): void {
  const wrapTx = (rawTx: Transaction): Transaction =>
    new Proxy(rawTx, {
      get(target, prop, receiver) {
        if (prop === 'command') {
          return (cmd: unknown, input?: unknown) =>
            dispatchTransactionCommand(editor, target, cmd, input);
        }
        return Reflect.get(target, prop, receiver);
      },
    });

  const origTx = editor.tx;
  const wrappedTx: Editor['tx'] = (fn, meta) =>
    origTx((rawTx) => fn(wrapTx(rawTx)), meta);
  Object.defineProperty(editor, 'tx', {
    configurable: true,
    enumerable: true,
    value: wrappedTx,
    writable: true,
  });
  const origUpdateDesc = Object.getOwnPropertyDescriptor(editor, 'update');
  let wrappedUpdateCache: Editor['update'] | null = null;
  Object.defineProperty(editor, 'update', {
    configurable: true,
    enumerable: true,
    get() {
      if (wrappedUpdateCache) return wrappedUpdateCache;
      const origUpdate = (
        origUpdateDesc?.get
          ? origUpdateDesc.get.call(editor)
          : origUpdateDesc?.value
      ) as Editor['update'];
      wrappedUpdateCache = new Proxy(origUpdate, {
        apply(fn, thisArg, args) {
          const nextArgs = args.map((arg) =>
            typeof arg === 'function'
              ? (rawTx: Transaction) =>
                  (arg as (tx: Transaction) => unknown)(wrapTx(rawTx))
              : arg
          );
          return Reflect.apply(
            fn as (...a: unknown[]) => unknown,
            thisArg,
            nextArgs
          );
        },
        get(target, prop, receiver) {
          const val = Reflect.get(target, prop, receiver);
          if (prop === 'result' && typeof val === 'function') {
            return (...args: unknown[]) => {
              const nextArgs = args.map((arg) =>
                typeof arg === 'function'
                  ? (rawTx: Transaction) =>
                      (arg as (tx: Transaction) => unknown)(wrapTx(rawTx))
                  : arg
              );
              return (val as (...a: unknown[]) => unknown).apply(
                target,
                nextArgs
              );
            };
          }
          return val;
        },
      });
      return wrappedUpdateCache;
    },
  });
}

/** Creates a headless Plate editor instance configured with plugins and initial content. */
export function createEditor(
  kitOrOptions: any = {},
  initialValue?: DocumentValue | readonly Descendant[],
  opts?: {
    readonly id?: string;
    readonly lifecycleErrorSink?: (error: unknown) => void;
    readonly readOnly?: boolean;
    readonly schema?: import('../../core').SchemaIdentityConfig;
    readonly unknownRecords?: 'omit' | 'reject';
    readonly userId?: string;
  }
): Editor {
  const isKit =
    typeof kitOrOptions === 'object' &&
    kitOrOptions !== null &&
    'pluginsOrdered' in kitOrOptions;
  const o = (isKit ? opts : kitOrOptions) as
    | {
        readonly history?: boolean | HistoryOptions;
        readonly id?: string;
        readonly initialSelection?: CoreSelection | null;
        readonly initialValue?:
          | DocumentValue
          | readonly Descendant[]
          | { readonly document: DocumentValue }
          | ((ctx: {
              readonly editor: Editor;
              readonly schema: CompiledSchema;
            }) => unknown);
        readonly lifecycleErrorSink?: (error: unknown) => void;
        readonly plugins?: readonly AnyPlugin[];
        readonly readOnly?: boolean;
        readonly schema?: import('../../core').SchemaIdentityConfig;
        readonly selection?: CoreSelection | null;
        readonly unknownRecords?: 'omit' | 'reject';
        readonly userId?: string;
        readonly value?: DocumentValue | readonly Descendant[];
      }
    | undefined;
  const hasFnInit =
    !isKit && o?.value === undefined && typeof o?.initialValue === 'function';
  const rawInit = isKit
    ? initialValue
    : (o?.value ?? (hasFnInit ? undefined : o?.initialValue));
  const kit = isKit
    ? kitOrOptions
    : (() => {
        const basePlugins = o?.plugins ?? [];
        const hasExplicitHistory = basePlugins.some((p: any) => {
          const key = p?.handle?.key ?? p?.key;
          return key === 'history';
        });
        const hasExplicitHtml = basePlugins.some((p: any) => {
          const key = p?.handle?.key ?? p?.key;
          return key === 'html';
        });
        const hasElementIdStamp = basePlugins.some((p: any) => {
          const key = p?.handle?.key ?? p?.key;
          return key === '__elementIdStamp';
        });
        const wantsElementIds = hasElementIdOptIn(basePlugins);
        const pluginsWithHistory =
          o?.history === false || hasExplicitHistory
            ? basePlugins
            : [
                ...basePlugins,
                o?.history && typeof o.history === 'object'
                  ? _HistoryPlugin.configure(o.history)
                  : _HistoryPlugin,
              ];
        const pluginsWithHtml = hasExplicitHtml
          ? pluginsWithHistory
          : [...pluginsWithHistory, _HtmlPlugin];
        const finalPlugins =
          !wantsElementIds || hasElementIdStamp
            ? pluginsWithHtml
            : [...pluginsWithHtml, _ElementIdStampPlugin];
        return _createCoreKit(
          finalPlugins,
          o?.schema ? { schema: o.schema } : undefined
        );
      })();
  const shouldStampElementIds =
    (Array.isArray(kit.pluginsOrdered)
      ? kit.pluginsOrdered.some((p: any) => ELEMENT_ID_OPT_IN_KEYS.has(p.key))
      : false) && !isClosedSchemaWithoutId(kit.schema);
  assertInitialEnvelopeSchemaMatches(rawInit, o?.schema);
  const rawInitialDoc =
    normalizeInitialDocValue(rawInit) ?? DEFAULT_PARAGRAPH();
  validateSharedStateRecords(rawInitialDoc);
  assertClosedSchemaElementsMatch(rawInitialDoc, kit, o?.schema);
  const initialDoc = shouldStampElementIds
    ? (stampMissingElementIdsInDocValue(rawInitialDoc, kit.schema) ??
      rawInitialDoc)
    : rawInitialDoc;
  const editor = _createCoreEditor(
    kit,
    initialDoc,
    o?.id ||
      o?.userId ||
      o?.schema ||
      o?.lifecycleErrorSink ||
      o?.unknownRecords
      ? {
          ...(o.id ? { id: o.id } : {}),
          ...(o.lifecycleErrorSink
            ? { lifecycleErrorSink: o.lifecycleErrorSink }
            : {}),
          ...(o.schema ? { schema: o.schema } : {}),
          ...(o.unknownRecords ? { unknownRecords: o.unknownRecords } : {}),
          ...(o.userId ? { userId: o.userId } : {}),
        }
      : undefined
  );
  const initTxOpts = { origin: 'editor:init', save: false } as const;
  if (hasFnInit && typeof o?.initialValue === 'function') {
    const rawFnDoc = normalizeInitialDocValue(
      o.initialValue({ editor, schema: editor.kit.schema })
    );
    const normalized = shouldStampElementIds
      ? stampMissingElementIdsInDocValue(rawFnDoc, editor.kit.schema)
      : rawFnDoc;
    if (normalized !== undefined) {
      editor.tx((t) => t.value.replace(normalized), initTxOpts);
    }
  }
  const envelopeSelection =
    rawInit &&
    typeof rawInit === 'object' &&
    !Array.isArray(rawInit) &&
    'document' in rawInit &&
    'selection' in rawInit
      ? (
          rawInit as Readonly<{
            selection?: import('../../core').Selection | null;
          }>
        ).selection
      : undefined;
  const initSel = !isKit
    ? (o?.initialSelection ?? o?.selection ?? envelopeSelection)
    : undefined;
  if (initSel !== undefined) {
    editor.tx((t) => t.setSelection(initSel), initTxOpts);
  }
  if (o?.readOnly !== undefined) setEditorReadOnly(editor, o.readOnly);
  bindTransactionCommandProxy(editor);
  const apiDom = (
    editor as unknown as {
      readonly api?: {
        readonly dom?: {
          reveal?: (target?: unknown, options?: unknown) => boolean;
        };
      };
    }
  ).api?.dom;
  if (apiDom && typeof apiDom.reveal === 'function') {
    const baseReveal = apiDom.reveal.bind(apiDom);
    apiDom.reveal = (targetArg?: unknown, revealOpts?: unknown): boolean => {
      let revealedByPlugin = false;
      for (const entry of editor.kit.pluginsOrdered) {
        const contribs = entry.handle.spec.contributions;
        if (!Array.isArray(contribs)) continue;
        for (const item of contribs) {
          if (!item || typeof item !== 'object') continue;
          const rec = item as {
            readonly point?: { readonly id?: unknown };
            readonly value?: unknown;
          };
          if (
            rec.point?.id === 'dom.revealTarget' &&
            typeof rec.value === 'function'
          ) {
            try {
              const res = (
                rec.value as (viewEditor: Editor, target: unknown) => unknown
              )(editor, targetArg);
              if (res === true) revealedByPlugin = true;
            } catch {
              // Ignore failing reveal contribution
            }
          }
        }
      }
      const domRevealed = baseReveal(targetArg, revealOpts);
      return revealedByPlugin || domRevealed;
    };
  }
  return editor;
}

/** Normalizes a plugin key or specification object into a canonical spec record. */
export function normalizePluginSpecInput(
  specOrKey: any,
  maybeSpec?: any
): Record<string, unknown> {
  if (typeof specOrKey === 'string') return { ...maybeSpec, key: specOrKey };
  if (
    specOrKey &&
    typeof specOrKey === 'object' &&
    !('key' in specOrKey) &&
    typeof specOrKey.name === 'string'
  ) {
    const { name, ...rest } = specOrKey as Record<string, unknown>;
    return { ...rest, key: name };
  }
  return specOrKey;
}

/** Returns the underlying runtime editor, throwing if called on a lensed view. */
export const getEditorRuntimeOwner = (editor: Editor): Editor => {
  let cur: Editor = editor;
  const seen = new Set<Editor>();
  while (!seen.has(cur)) {
    seen.add(cur);
    const internals = EDITOR_INTERNALS.get(cur);
    const lensedScope = internals
      ?.getViewScopeChain?.()
      ?.find((s) => Boolean(s.lens));
    if (lensedScope?.lens) {
      throw (
        lensedScope.lens.createLensError?.(
          'Cannot access underlying runtime owner of a lensed EditorView',
          'LENS_OWNER_ESCAPE'
        ) ??
        new Error(
          'Cannot access underlying runtime owner of a lensed EditorView'
        )
      );
    }
    const parent =
      internals?.parentEditor ??
      ((cur as { readonly editor?: unknown }).editor as Editor | undefined);
    if (
      parent &&
      typeof parent === 'object' &&
      parent !== cur &&
      typeof (parent as { readonly getPort?: unknown }).getPort === 'function'
    ) {
      cur = parent;
    } else {
      break;
    }
  }
  return cur;
};
