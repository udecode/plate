import {
  type AnyPlugin,
  type CapabilitySlot,
  type Commit,
  type CompiledSchema,
  compileHtmlToNodes,
  createEditor as _createCoreEditor,
  createKit as _createCoreKit,
  decodeHtmlEntities,
  definePlugin as _defineCorePlugin,
  type Descendant,
  type DocumentValue,
  type DOMElementSpecHint,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  getPlainText,
  HOOK_INTERCEPT_TX,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  isElementNode,
  isTextNode,
  mapPath,
  type NodeKey,
  type Path,
  pathCompare,
  pathEquals,
  pathStartsWith,
  type Point,
  sanitizeUrl,
  type Selection as CoreSelection,
  SelectionApi,
  setEditorReadOnly,
  type TextNode,
  type Transaction,
} from '../../core';
import { EDITOR_INTERNALS } from '../../core/commit-pipeline';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
  VOID_HTML_TAGS,
} from '../../core/html-scan';
import {
  type HistoryOptions,
  HistoryPlugin as _HistoryPlugin,
} from '../../history';
import {
  HtmlPlugin as _HtmlPlugin,
  parseHtml as _parseHtmlWithCodecs,
} from '../../html';
import { isSafeStyleValue } from '../../interchange/css-safety';

export {
  getEditorReadOnlyState,
  getEditorViewingState,
  setEditorReadOnly,
  setEditorViewing,
  subscribeEditorViewState,
} from '../../core';
export {
  BlockquotePlugin,
  BlockquotePlugin as BaseBlockquotePlugin,
  BoldPlugin,
  BoldPlugin as BaseBoldPlugin,
  CodeBlockPlugin,
  CodeBlockPlugin as BaseCodeBlockPlugin,
  CodePlugin,
  CodePlugin as BaseCodePlugin,
  HeadingPlugin,
  HeadingPlugin as BaseHeadingPlugin,
  HighlightPlugin,
  HighlightPlugin as BaseHighlightPlugin,
  HorizontalRulePlugin,
  HorizontalRulePlugin as BaseHorizontalRulePlugin,
  ItalicPlugin,
  ItalicPlugin as BaseItalicPlugin,
  type LinkElement,
  LinkPlugin,
  LinkPlugin as BaseLinkPlugin,
  ParagraphPlugin,
  ParagraphPlugin as BaseParagraphPlugin,
  StrikethroughPlugin,
  StrikethroughPlugin as BaseStrikethroughPlugin,
  UnderlinePlugin,
  UnderlinePlugin as BaseUnderlinePlugin,
} from '../../features/basic';
export { HistoryPlugin } from '../../history';

/** List style identifier such as disc, decimal, todo, or a custom marker name. */
export type ListType = 'decimal' | 'disc' | 'todo' | (string & {});
/** CSS line style applied to a paragraph border side. */
export type ParagraphBorderStyle =
  | 'dashed'
  | 'dotted'
  | 'double'
  | 'none'
  | 'solid';
/** Color, line style, and width settings for one side of a paragraph border. */
export interface ParagraphBorderSide {
  readonly color?: string;
  readonly style?: ParagraphBorderStyle;
  readonly width?: number;
}
/** Boolean toggle or detailed border configuration for a paragraph side. */
export type ParagraphBorderSideValue = ParagraphBorderSide | boolean;
/** Per-side border and padding specification for paragraph blocks. */
export interface ParagraphBorder extends ParagraphBorderSide {
  readonly between?: ParagraphBorderSideValue;
  readonly bottom?: ParagraphBorderSideValue;
  readonly left?: ParagraphBorderSideValue;
  readonly padding?: number;
  readonly right?: ParagraphBorderSideValue;
  readonly top?: ParagraphBorderSideValue;
  readonly [key: string]: unknown;
}
/** Resolved document bookmark target with its slug, href, node, path, and text. */
export interface BookmarkEntry {
  readonly href: string;
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
  readonly slug: string;
  readonly text: string;
}
/** Adapter interface for lowlight syntax highlighting instances. */
export interface CodeHighlightLowlight {
  readonly highlight: (
    lang: string,
    code: string
  ) => { readonly children: readonly any[] };
  readonly registered: (lang: string) => boolean;
}
/** Plugin state holding the active lowlight highlighter and default language. */
export interface CodeHighlightPluginState {
  readonly defaultLanguage?: string | null;
  readonly lowlight: CodeHighlightLowlight | null;
}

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

const BOOKMARK_SLUG_RE = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;
const INTERNAL_BOOKMARK_NAME_RE = /^bookmark_\d+$/i;

const stripBookmarkHash = (raw: string): string => {
  const trimmed = raw.trim();
  return trimmed.startsWith('#') ? trimmed.slice(1).trim() : trimmed;
};

/** Returns whether a value is a valid user-facing bookmark slug. */
export const isValidBookmarkSlug = (value: unknown): value is string =>
  typeof value === 'string' &&
  BOOKMARK_SLUG_RE.test(value) &&
  !INTERNAL_BOOKMARK_NAME_RE.test(value);

/** Sanitizes a raw string into a valid bookmark slug or undefined if empty. */
export const normalizeBookmarkSlug = (raw: string): string | undefined => {
  const cleaned = stripBookmarkHash(raw)
    .replaceAll(/[\s-]+/g, '_')
    .replaceAll(/[^A-Za-z0-9_]/g, '')
    .replaceAll(/_+/g, '_')
    .replace(/^_+|_+$/g, '');
  if (cleaned.length === 0) return undefined;
  const prefixed = /^[A-Za-z]/.test(cleaned) ? cleaned : `b_${cleaned}`;
  const candidate = INTERNAL_BOOKMARK_NAME_RE.test(prefixed)
    ? `b_${prefixed}`
    : prefixed;
  const truncated = candidate.slice(0, 40);
  return isValidBookmarkSlug(truncated) ? truncated : undefined;
};

const PARAGRAPH_BORDER_STYLES = ['solid', 'dashed', 'dotted'] as const;
const PARAGRAPH_BORDER_SIDES = ['top', 'bottom', 'left', 'right'] as const;
const PARAGRAPH_BORDER_KEYS = new Set([
  'between',
  'bottom',
  'color',
  'left',
  'padding',
  'right',
  'style',
  'top',
  'width',
]);
const DEFAULT_PARAGRAPH_BORDER_WIDTH = 1;
const DEFAULT_PARAGRAPH_BORDER_STYLE: ParagraphBorderStyle = 'solid';
const DEFAULT_PARAGRAPH_BORDER_COLOR = 'currentColor';
const MAX_PARAGRAPH_BORDER_WIDTH = 24;
const MAX_PARAGRAPH_BORDER_PADDING = 96;

const roundParagraphCssNumber = (value: number): number =>
  Math.round(value * 100) / 100;

const isParagraphBorderStyle = (
  value: unknown
): value is ParagraphBorderStyle =>
  typeof value === 'string' &&
  PARAGRAPH_BORDER_STYLES.some((style) => style === value);

const isValidParagraphBorderWidth = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value > 0 &&
  value <= MAX_PARAGRAPH_BORDER_WIDTH;

const isValidParagraphBorderPadding = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= MAX_PARAGRAPH_BORDER_PADDING;

/** Type guard checking whether a value is a valid paragraph border configuration. */
export const isParagraphBorder = (value: unknown): value is ParagraphBorder => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (!PARAGRAPH_BORDER_KEYS.has(key)) return false;
  }
  let hasActiveSide = false;
  for (const side of [...PARAGRAPH_BORDER_SIDES, 'between'] as const) {
    const entry = record[side];
    if (entry !== undefined && typeof entry !== 'boolean') return false;
    if (entry === true) hasActiveSide = true;
  }
  if (!hasActiveSide) return false;
  if (
    record.width !== undefined &&
    !isValidParagraphBorderWidth(record.width)
  ) {
    return false;
  }
  if (record.style !== undefined && !isParagraphBorderStyle(record.style)) {
    return false;
  }
  if (
    record.color !== undefined &&
    (typeof record.color !== 'string' || !isSafeStyleValue(record.color))
  ) {
    return false;
  }
  if (
    record.padding !== undefined &&
    !isValidParagraphBorderPadding(record.padding)
  ) {
    return false;
  }
  return true;
};

/** Normalizes a paragraph border object, returning undefined when no side is active. */
export const normalizeParagraphBorder = (
  border: ParagraphBorder | null | undefined
): ParagraphBorder | undefined => {
  if (!border || typeof border !== 'object' || Array.isArray(border)) {
    return undefined;
  }
  const next: {
    between?: boolean;
    bottom?: boolean;
    color?: string;
    left?: boolean;
    padding?: number;
    right?: boolean;
    style?: ParagraphBorderStyle;
    top?: boolean;
    width?: number;
  } = {};
  if (border.top) next.top = true;
  if (border.bottom) next.bottom = true;
  if (border.left) next.left = true;
  if (border.right) next.right = true;
  if (border.between) next.between = true;
  if (!next.top && !next.bottom && !next.left && !next.right && !next.between) {
    return undefined;
  }
  if (isValidParagraphBorderWidth(border.width)) {
    next.width = roundParagraphCssNumber(border.width);
  }
  if (isParagraphBorderStyle(border.style)) {
    next.style = border.style;
  }
  if (typeof border.color === 'string') {
    const trimmed = border.color.trim();
    if (trimmed.length > 0 && isSafeStyleValue(trimmed)) {
      next.color = trimmed;
    }
  }
  if (isValidParagraphBorderPadding(border.padding)) {
    next.padding = roundParagraphCssNumber(border.padding);
  }
  return next;
};

/** Type guard checking whether a value is a non-empty paragraph shading color. */
export const isParagraphShading = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

function hasSameLeafMarksForMerge(a: TextNode, b: TextNode): boolean {
  const aKeys = Object.keys(a).filter(
    (k) => k !== 'text' && a[k] !== undefined
  );
  const bKeys = Object.keys(b).filter(
    (k) => k !== 'text' && b[k] !== undefined
  );
  if (aKeys.length !== bKeys.length) return false;
  for (const k of aKeys) {
    if (!Object.is(a[k], b[k])) return false;
  }
  return true;
}

function mergeAdjacentEqualMarkLeaves(
  tx: Transaction,
  parentPath: Path,
  root?: string
): void {
  if (parentPath.length === 0) return;
  const initial = getNodeAtDoc(tx.getValue(), parentPath, root);
  if (!initial || !isElementNode(initial) || initial.children.length <= 1) {
    return;
  }
  for (let i = initial.children.length - 1; i >= 1; i -= 1) {
    const live = getNodeAtDoc(tx.getValue(), parentPath, root);
    if (!live || !isElementNode(live) || i >= live.children.length) continue;
    const left = live.children[i - 1];
    const right = live.children[i];
    if (
      isTextNode(left) &&
      isTextNode(right) &&
      hasSameLeafMarksForMerge(left, right)
    ) {
      tx.joinNodes([...parentPath, i], root);
    }
  }
}

function collectBlockTextLeaves(
  node: Descendant,
  prefix: Path,
  out: Array<readonly [TextNode, Path]> = []
): Array<readonly [TextNode, Path]> {
  if (isTextNode(node)) {
    out.push([node, prefix]);
    return out;
  }
  if (isElementNode(node)) {
    for (let i = 0; i < node.children.length; i += 1) {
      collectBlockTextLeaves(node.children[i], [...prefix, i], out);
    }
  }
  return out;
}

function calcFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  point: Point,
  root?: string
): number {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return point.offset;
  let acc = 0;
  for (const [leaf, p] of collectBlockTextLeaves(parent, parentPath)) {
    if (pathEquals(p, point.path)) {
      return acc + Math.max(0, Math.min(point.offset, leaf.text.length));
    }
    acc += leaf.text.length;
  }
  return acc;
}

function resolveFlatOffsetInParent(
  doc: DocumentValue,
  parentPath: Path,
  flatOffset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null {
  const parent = getNodeAtDoc(doc, parentPath, root);
  if (!parent || !isElementNode(parent)) return null;
  const leaves = collectBlockTextLeaves(parent, parentPath);
  if (leaves.length === 0) return null;
  let acc = 0;
  for (const [leaf, p] of leaves) {
    const nextAcc = acc + leaf.text.length;
    if (
      edge === 'start'
        ? flatOffset >= acc && flatOffset < nextAcc
        : flatOffset >= acc && flatOffset <= nextAcc
    ) {
      return { offset: flatOffset - acc, path: p };
    }
    acc = nextAcc;
  }
  const last = leaves.at(-1);
  return last ? { offset: last[0].text.length, path: last[1] } : null;
}

function applySelectionMarkValue(
  editor: Editor,
  key: string,
  value: unknown
): boolean {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { anchor, focus } = sel;
  const cmp = pathCompare(anchor.path, focus.path);
  if (cmp === 0 && anchor.offset === focus.offset) {
    const nextMarks: Record<string, unknown> = { ...editor.read.marks() };
    if (value === undefined) delete nextMarks[key];
    else nextMarks[key] = value;
    return (
      editor.tx((tx) => {
        tx.setStoredMarks(Object.keys(nextMarks).length > 0 ? nextMarks : null);
      }) !== null
    );
  }
  const backward = cmp > 0 || (cmp === 0 && anchor.offset > focus.offset);
  const start = backward ? focus : anchor;
  const end = backward ? anchor : focus;
  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root: sel.root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path]);
  }
  if (leafEntries.length === 0) return false;
  const patch = { [key]: value };
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  return (
    editor.tx((tx) => {
      const startFlat = calcFlatOffsetInParent(
        tx.getValue(),
        startParent,
        start,
        sel.root
      );
      const endFlat = calcFlatOffsetInParent(
        tx.getValue(),
        endParent,
        end,
        sel.root
      );
      const touchedParents = new Map<string, Path>();
      let firstTarget: Path | null = null;
      let lastTarget: Path | null = null;
      let lastTargetLen = 0;

      for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
        const [leaf, path] = leafEntries[i];
        const len = leaf.text.length;
        const from =
          pathCompare(path, start.path) === 0
            ? Math.max(0, Math.min(start.offset, len))
            : 0;
        const to =
          pathCompare(path, end.path) === 0
            ? Math.max(from, Math.min(end.offset, len))
            : len;
        if (from === to && len > 0) continue;
        if (to < len) tx.splitLeaf(path, to, sel.root);
        if (from > 0) tx.splitLeaf(path, from, sel.root);
        const target: Path =
          from > 0 ? [...path.slice(0, -1), (path.at(-1) ?? 0) + 1] : path;
        tx.setLeafMarks(target, patch, sel.root);
        const parent = target.slice(0, -1);
        touchedParents.set(parent.join(','), parent);
        if (lastTarget === null) {
          lastTarget = target;
          lastTargetLen = to - from;
        }
        firstTarget = target;
      }

      for (const parentPath of touchedParents.values()) {
        mergeAdjacentEqualMarkLeaves(tx, parentPath, sel.root);
      }

      if (firstTarget && lastTarget) {
        const nextStart = resolveFlatOffsetInParent(
          tx.getValue(),
          startParent,
          startFlat,
          'start',
          sel.root
        ) ?? { offset: 0, path: firstTarget };
        const nextEnd = resolveFlatOffsetInParent(
          tx.getValue(),
          endParent,
          endFlat,
          'end',
          sel.root
        ) ?? { offset: lastTargetLen, path: lastTarget };
        tx.setSelection({
          anchor: backward ? nextEnd : nextStart,
          focus: backward ? nextStart : nextEnd,
          kind: 'text',
          ...(sel.root !== undefined ? { root: sel.root } : {}),
        });
      }
    }) !== null
  );
}

const getSelectionRoot = (
  sel: CoreSelection | null | undefined
): string | undefined => {
  if (!sel) return undefined;
  return SelectionApi.root(sel);
};

function setBlockProps(
  editor: Editor,
  props:
    | Readonly<Record<string, unknown>>
    | ((block: ElementNode) => Readonly<Record<string, unknown>>)
): boolean {
  const sel = editor.read.selection();
  const root = getSelectionRoot(sel);
  const targets: Array<readonly [ElementNode, Path]> = sel
    ? editor.read.nodes.blocks({
        at: sel,
        mode: 'lowest',
        ...(root !== undefined ? { root } : {}),
      })
    : [];
  if (targets.length === 0) {
    const block = editor.read.blockAt(0, root);
    if (block && isElementNode(block)) targets.push([block, [0]]);
  }
  return (
    targets.length > 0 &&
    editor.tx((tx) => {
      for (const [block, path] of targets) {
        tx.setNodeProps(
          path,
          typeof props === 'function' ? props(block) : props,
          root
        );
      }
    }) !== null
  );
}

const toggleMarkOnSelection = (editor: Editor, key: string): boolean => {
  const sel = editor.read.selection();
  const leaf =
    sel?.kind === 'text' ? editor.read.node(sel.anchor.path, sel.root) : null;
  return applySelectionMarkValue(
    editor,
    key,
    leaf && isTextNode(leaf) && leaf[key] ? undefined : true
  );
};

function collectBookmarkEntries(
  nodes: readonly Descendant[],
  root?: string,
  basePath: Path = [],
  out: BookmarkEntry[] = []
): BookmarkEntry[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    const slug = isValidBookmarkSlug(node.bookmark)
      ? node.bookmark
      : node.type === 'bookmark' && typeof (node.slug ?? node.id) === 'string'
        ? normalizeBookmarkSlug((node.slug ?? node.id) as string)
        : undefined;
    if (slug) {
      out.push({
        href: `#${slug}`,
        node,
        path,
        ...(root ? { root } : {}),
        slug,
        text: getPlainText([node]),
      });
    }
    collectBookmarkEntries(node.children, root, path, out);
  }
  return out;
}

function collectMatchingHashLinkPaths(
  nodes: readonly Descendant[],
  targetLower: string,
  basePath: Path = [],
  out: Path[] = []
): Path[] {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) continue;
    const path: Path = [...basePath, i];
    if (
      typeof node.url === 'string' &&
      node.url.startsWith('#') &&
      node.url.slice(1).trim().toLowerCase() === targetLower
    ) {
      out.push(path);
    }
    collectMatchingHashLinkPaths(node.children, targetLower, path, out);
  }
  return out;
}

function findFirstTextPointInNode(
  node: Descendant,
  basePath: Path,
  root?: string
): {
  readonly offset: number;
  readonly path: Path;
  readonly root?: string;
} | null {
  if (isTextNode(node)) {
    return { offset: 0, path: basePath, ...(root ? { root } : {}) };
  }
  if (!isElementNode(node)) return null;
  for (let i = 0; i < node.children.length; i += 1) {
    const found = findFirstTextPointInNode(
      node.children[i],
      [...basePath, i],
      root
    );
    if (found) return found;
  }
  return null;
}

function extractBookmarkLocation(
  at: unknown
): { readonly path: Path; readonly root?: string } | null {
  if (!at) return null;
  if (Array.isArray(at) && at.every((n) => typeof n === 'number')) {
    return { path: at };
  }
  if (typeof at === 'object') {
    const rec = at as Record<string, unknown>;
    const root =
      typeof rec.root === 'string' && rec.root !== 'main'
        ? rec.root
        : undefined;
    if (
      Array.isArray(rec.path) &&
      rec.path.every((n) => typeof n === 'number')
    ) {
      return { path: rec.path, ...(root ? { root } : {}) };
    }
    if (rec.anchor && typeof rec.anchor === 'object') {
      const anchor = rec.anchor as Record<string, unknown>;
      if (
        Array.isArray(anchor.path) &&
        anchor.path.every((n) => typeof n === 'number')
      ) {
        const anchorRoot =
          typeof anchor.root === 'string' && anchor.root !== 'main'
            ? anchor.root
            : root;
        return {
          path: anchor.path,
          ...(anchorRoot ? { root: anchorRoot } : {}),
        };
      }
    }
    if (Array.isArray(rec.paths) && rec.paths.length > 0) {
      const first = rec.paths[0];
      if (Array.isArray(first) && first.every((n) => typeof n === 'number')) {
        return { path: first, ...(root ? { root } : {}) };
      }
    }
  }
  return null;
}

function resolveBookmarkTargetTypes(
  editor: Editor,
  options?: Record<string, unknown>
): ReadonlySet<string> {
  const entry = editor.kit.pluginsByKey.get('bookmark');
  const specRec = entry?.handle.spec as
    | {
        readonly inject?: { readonly targetPlugins?: readonly unknown[] };
        readonly targetPlugins?: readonly unknown[];
      }
    | undefined;
  const rawTargets =
    (options?.targetPlugins as readonly unknown[] | undefined) ??
    (entry?.options?.targetPlugins as readonly unknown[] | undefined) ??
    specRec?.targetPlugins ??
    specRec?.inject?.targetPlugins;
  const out = new Set<string>();
  if (Array.isArray(rawTargets) && rawTargets.length > 0) {
    for (const t of rawTargets) {
      if (typeof t === 'string') {
        out.add(t);
      } else if (t && typeof t === 'object') {
        const rec = t as Record<string, unknown>;
        const handleRec =
          rec.handle && typeof rec.handle === 'object'
            ? (rec.handle as Record<string, unknown>)
            : rec;
        const spec = handleRec.spec as Record<string, unknown> | undefined;
        const node = spec?.node as { readonly type?: string } | undefined;
        const typeName =
          typeof node?.type === 'string'
            ? node.type
            : typeof handleRec.key === 'string'
              ? handleRec.key
              : typeof rec.key === 'string'
                ? rec.key
                : undefined;
        if (typeName) out.add(typeName);
      }
    }
  }
  if (out.size === 0) {
    out.add('paragraph');
    out.add('heading');
  }
  if (out.has('paragraph')) out.add('p');
  else if (out.has('p')) out.add('paragraph');
  if (out.has('heading')) {
    for (const tag of ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']) {
      out.add(tag);
    }
  }
  return out;
}

const lastBookmarkSelections = new WeakMap<object, unknown>();

function getBookmarkSelectionKey(editor: Editor): object {
  let cur: { readonly editor?: unknown; readonly getSession?: () => object } =
    editor as { readonly editor?: unknown; readonly getSession?: () => object };
  while (cur.editor && typeof cur.editor === 'object' && cur.editor !== cur) {
    cur = cur.editor;
  }
  return (
    (typeof cur.getSession === 'function' ? cur.getSession() : null) ?? cur
  );
}

function getEffectiveBookmarkSelection(
  editor: Editor,
  liveSel?: unknown
): unknown {
  const key = getBookmarkSelectionKey(editor);
  const current = liveSel !== undefined ? liveSel : editor.read.selection();
  if (current) {
    lastBookmarkSelections.set(key, current);
    return current;
  }
  const cached = lastBookmarkSelections.get(key);
  if (cached) return cached;
  const last = editor.lastCommit?.();
  const recovered = last?.selectionAfter ?? last?.selectionBefore ?? null;
  if (recovered) {
    lastBookmarkSelections.set(key, recovered);
    return recovered;
  }
  return null;
}

function resolveBookmarkBlock(
  editor: Editor,
  at: unknown,
  allowedTypes: ReadonlySet<string>
): {
  readonly node: ElementNode;
  readonly path: Path;
  readonly root?: string;
} | null {
  const target = at ?? getEffectiveBookmarkSelection(editor);
  const loc = extractBookmarkLocation(target);
  if (loc && loc.path.length > 0) {
    for (let len = loc.path.length; len >= 1; len -= 1) {
      const candidatePath = loc.path.slice(0, len);
      const node = editor.read.node(candidatePath, loc.root);
      if (
        node &&
        isElementNode(node) &&
        (allowedTypes.has(node.type) || isValidBookmarkSlug(node.bookmark))
      ) {
        return {
          node,
          path: candidatePath,
          ...(loc.root ? { root: loc.root } : {}),
        };
      }
    }
  }
  if (target) {
    const root = loc?.root;
    const blocks = editor.read.nodes.blocks({
      at: target,
      mode: 'lowest',
      ...(root ? { root } : {}),
    });
    for (const [node, path] of blocks) {
      if (
        isElementNode(node) &&
        (allowedTypes.has(node.type) || isValidBookmarkSlug(node.bookmark))
      ) {
        return { node, path, ...(root ? { root } : {}) };
      }
    }
  }
  return null;
}

const num = (v: unknown, fb = 0): number => (typeof v === 'number' ? v : fb);

function readSelectionMarkValue(editor: Editor, key: string): unknown {
  const sel = editor.read.selection();
  if (!sel || sel.kind !== 'text') return undefined;
  const stored = editor.read.marks();
  if (stored && Object.hasOwn(stored, key)) {
    return stored[key];
  }
  const leaf = editor.read.node(sel.anchor.path, sel.root);
  if (!leaf || !isTextNode(leaf)) return undefined;
  return (leaf as Record<string, unknown>)[key];
}

function readSelectionBlockValue<T = unknown>(
  editor: Editor,
  key: string
): T | undefined {
  const sel = editor.read.selection();
  const root = getSelectionRoot(sel);
  const blockPath =
    sel?.kind === 'text' && sel.anchor.path.length > 0
      ? sel.anchor.path.length > 1
        ? sel.anchor.path.slice(0, -1)
        : [sel.anchor.path[0]]
      : sel?.kind === 'node' && sel.paths.length > 0
        ? sel.paths[0]
        : [0];
  const block = editor.read.node(blockPath, root) as Record<
    string,
    unknown
  > | null;
  return block?.[key] as T | undefined;
}

const defineStyleMarkPlugin = <const TKey extends string>(
  key: TKey,
  format?: (v: unknown) => string | undefined
) => {
  const cap = key[0].toUpperCase() + key.slice(1);
  return _defineCorePlugin({
    commands: ({ editor }) =>
      ({
        clear: () => applySelectionMarkValue(editor, key, undefined),
        [`clear${cap}`]: () => applySelectionMarkValue(editor, key, undefined),
        set: (val: any) => applySelectionMarkValue(editor, key, val),
        [`set${cap}`]: (val: any) => applySelectionMarkValue(editor, key, val),
      }) as Record<`set${Capitalize<TKey>}`, (v: any) => boolean> &
        Record<`clear${Capitalize<TKey>}`, () => boolean> & {
          readonly clear: () => boolean;
          readonly set: (v: any) => boolean;
        },
    dom: {
      leaf: (marks) => {
        const raw = marks[key];
        const cssVal = format
          ? format(raw)
          : typeof raw === 'string' && raw
            ? raw
            : undefined;
        return cssVal
          ? {
              className: `editor-${key}`,
              style: { [key]: cssVal },
              tags: ['span'],
            }
          : {};
      },
    },
    key,
    read: ({ editor }) => ({
      isActive: () => Boolean(readSelectionMarkValue(editor, key)),
      value: () => readSelectionMarkValue(editor, key) as any,
    }),
  });
};

interface HighlightHastNode {
  readonly children?: readonly HighlightHastNode[];
  readonly properties?: Readonly<{ className?: string | readonly string[] }>;
  readonly type?: string;
  readonly value?: string;
}

interface CodeHighlightToken {
  readonly classes: readonly string[];
  readonly text: string;
}

interface CodeHighlightDecoration {
  readonly attributes: Readonly<{
    readonly className: string;
    readonly 'data-code-block-syntax': '';
  }>;
  readonly className: string;
  readonly key: string;
  readonly range: Readonly<{
    readonly anchor: Readonly<{ readonly offset: number; readonly path: Path }>;
    readonly focus: Readonly<{ readonly offset: number; readonly path: Path }>;
  }>;
}

interface CachedCodeBlockHighlight {
  readonly all: readonly CodeHighlightDecoration[];
  readonly byLeafPath: ReadonlyMap<string, readonly CodeHighlightDecoration[]>;
  readonly language: string | null;
  readonly lowlight: CodeHighlightLowlight;
  readonly pathKey: string;
}

const CODE_HIGHLIGHT_BLOCK_CACHE = new WeakMap<
  Editor,
  WeakMap<ElementNode, CachedCodeBlockHighlight>
>();

const isCodeBlockElementType = (type: string): boolean =>
  type === 'codeBlock' || type === 'code_block' || type === 'code-block';

const isCodeLineElementType = (type: string): boolean =>
  type === 'codeLine' || type === 'code_line' || type === 'code-line';

function parseHighlightHastNodes(
  nodes: readonly HighlightHastNode[],
  inheritedClasses: readonly string[] = [],
  out: CodeHighlightToken[] = []
): CodeHighlightToken[] {
  for (const node of nodes) {
    if (node.type === 'element') {
      const rawClass = node.properties?.className;
      const nextClasses = [
        ...inheritedClasses,
        ...(Array.isArray(rawClass)
          ? rawClass.map(String)
          : typeof rawClass === 'string'
            ? [rawClass]
            : []),
      ];
      if (Array.isArray(node.children)) {
        parseHighlightHastNodes(node.children, nextClasses, out);
      }
    } else if (node.type === 'text' && typeof node.value === 'string') {
      out.push({ classes: inheritedClasses, text: node.value });
    }
  }
  return out;
}

interface CodeLeafSpan {
  readonly end: number;
  readonly path: Path;
  readonly pathKey: string;
  readonly start: number;
}

function collectCodeBlockLeaves(
  block: ElementNode,
  blockPath: Path
): { readonly leaves: readonly CodeLeafSpan[]; readonly text: string } {
  const leaves: CodeLeafSpan[] = [];
  const parts: string[] = [];
  let offset = 0;

  const hasCodeLines = block.children.some(
    (child) => isElementNode(child) && isCodeLineElementType(child.type)
  );

  const walk = (node: Descendant, path: Path) => {
    if (isTextNode(node)) {
      const len = node.text.length;
      leaves.push({
        end: offset + len,
        path,
        pathKey: path.join(','),
        start: offset,
      });
      parts.push(node.text);
      offset += len;
      return;
    }
    if (isElementNode(node)) {
      for (let i = 0; i < node.children.length; i += 1) {
        walk(node.children[i], [...path, i]);
      }
    }
  };

  for (let i = 0; i < block.children.length; i += 1) {
    if (hasCodeLines && i > 0) {
      parts.push('\n');
      offset += 1;
    }
    walk(block.children[i], [...blockPath, i]);
  }

  return { leaves, text: parts.join('') };
}

function computeCodeBlockDecorations(
  editor: Editor,
  block: ElementNode,
  blockPath: Path,
  lowlight: CodeHighlightLowlight,
  language: string | null
): CachedCodeBlockHighlight {
  let editorCache = CODE_HIGHLIGHT_BLOCK_CACHE.get(editor);
  if (!editorCache) {
    editorCache = new WeakMap();
    CODE_HIGHLIGHT_BLOCK_CACHE.set(editor, editorCache);
  }
  const pathKey = blockPath.join(',');
  const existing = editorCache.get(block);
  if (
    existing &&
    existing.language === language &&
    existing.lowlight === lowlight &&
    existing.pathKey === pathKey
  ) {
    return existing;
  }

  const all: CodeHighlightDecoration[] = [];
  const byLeafPath = new Map<string, CodeHighlightDecoration[]>();

  if (language && language !== 'plaintext') {
    const { leaves, text } = collectCodeBlockLeaves(block, blockPath);
    if (text.length > 0 && leaves.length > 0) {
      let highlightedChildren: readonly HighlightHastNode[] = [];
      try {
        if (
          typeof lowlight.registered !== 'function' ||
          lowlight.registered(language)
        ) {
          const res = lowlight.highlight(language, text);
          if (Array.isArray(res?.children)) {
            highlightedChildren = res.children as readonly HighlightHastNode[];
          }
        }
      } catch {
        highlightedChildren = [];
      }

      if (highlightedChildren.length > 0) {
        const attrsByClass = new Map<
          string,
          CodeHighlightDecoration['attributes']
        >();
        let cursor = 0;
        let leafIdx = 0;
        let tokenOrdinal = 0;
        for (const token of parseHighlightHastNodes(highlightedChildren)) {
          const tokenStart = cursor;
          const tokenEnd = tokenStart + token.text.length;
          cursor = tokenEnd;
          if (tokenEnd <= tokenStart || token.classes.length === 0) continue;

          const className = token.classes.join(' ').trim();
          if (!className) continue;
          let attributes = attrsByClass.get(className);
          if (!attributes) {
            attributes = Object.freeze({
              className,
              'data-code-block-syntax': '' as const,
            });
            attrsByClass.set(className, attributes);
          }

          while (leafIdx < leaves.length && leaves[leafIdx].end <= tokenStart) {
            leafIdx += 1;
          }
          for (
            let li = leafIdx;
            li < leaves.length && leaves[li].start < tokenEnd;
            li += 1
          ) {
            const leaf = leaves[li];
            const sliceStart = Math.max(tokenStart, leaf.start);
            const sliceEnd = Math.min(tokenEnd, leaf.end);
            if (sliceEnd <= sliceStart) continue;
            const deco: CodeHighlightDecoration = {
              attributes,
              className,
              key: `${leaf.pathKey}:${tokenOrdinal}`,
              range: {
                anchor: { offset: sliceStart - leaf.start, path: leaf.path },
                focus: { offset: sliceEnd - leaf.start, path: leaf.path },
              },
            };
            tokenOrdinal += 1;
            all.push(deco);
            let bucket = byLeafPath.get(leaf.pathKey);
            if (!bucket) {
              bucket = [];
              byLeafPath.set(leaf.pathKey, bucket);
            }
            bucket.push(deco);
          }
        }
      }
    }
  }

  const computed: CachedCodeBlockHighlight = {
    all,
    byLeafPath,
    language,
    lowlight,
    pathKey,
  };
  editorCache.set(block, computed);
  return computed;
}

const EMPTY_CODE_HIGHLIGHT_DECORATIONS: readonly CodeHighlightDecoration[] =
  Object.freeze([]);

/** Core plugin providing syntax highlighting decorations for code blocks. */
export const BaseCodeHighlightPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    decorate: {
      observe: ({
        editor,
        refresh,
      }: {
        readonly editor: Editor;
        readonly refresh: (opts?: unknown) => void;
      }) => {
        const inst = editor.plugin(BaseCodeHighlightPlugin);
        return inst.state.subscribe(() => {
          CODE_HIGHLIGHT_BLOCK_CACHE.delete(editor);
          const nodeKeys: NodeKey[] = [];
          const collectSubtreeKeys = (node: Descendant): void => {
            const key = editor.key(node);
            if (key !== null && key !== undefined) nodeKeys.push(key);
            if (isElementNode(node)) {
              for (const child of node.children) {
                collectSubtreeKeys(child);
              }
            }
          };
          const visit = (nodes: readonly Descendant[]): void => {
            for (const node of nodes) {
              if (!isElementNode(node)) continue;
              if (isCodeBlockElementType(node.type)) {
                collectSubtreeKeys(node);
              } else if (node.children.length > 0) {
                visit(node.children);
              }
            }
          };
          visit(editor.read.children());
          const docRoots = editor.read.value().roots;
          if (docRoots) {
            for (const rootNodes of Object.values(docRoots)) {
              if (Array.isArray(rootNodes)) visit(rootNodes);
            }
          }
          if (nodeKeys.length > 0) {
            refresh({ nodeKeys });
          }
        });
      },
      read: ({
        editor,
        entry: [node, path],
      }: {
        readonly editor: Editor;
        readonly entry: readonly [Descendant, Path];
      }): readonly CodeHighlightDecoration[] => {
        const inst = editor.plugin(BaseCodeHighlightPlugin);
        const st = inst.state.snapshot() as
          | Partial<CodeHighlightPluginState>
          | undefined;
        const opts = inst.options as
          | Partial<CodeHighlightPluginState>
          | undefined;
        const lowlight =
          st?.lowlight ??
          opts?.lowlight ??
          (
            opts as {
              readonly initialState?: Partial<CodeHighlightPluginState>;
            }
          )?.initialState?.lowlight ??
          null;
        if (!lowlight || typeof lowlight.highlight !== 'function') {
          return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
        }
        const defaultLanguage =
          st?.defaultLanguage ?? opts?.defaultLanguage ?? null;

        if (isElementNode(node) && isCodeBlockElementType(node.type)) {
          const language =
            (typeof node.language === 'string' && node.language
              ? node.language
              : typeof node.lang === 'string' && node.lang
                ? node.lang
                : null) ?? defaultLanguage;
          return computeCodeBlockDecorations(
            editor,
            node,
            path,
            lowlight,
            language
          ).all;
        }

        if (!isTextNode(node) || path.length < 2) {
          return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
        }

        for (let len = path.length - 1; len >= 1; len -= 1) {
          const ancPath = path.slice(0, len);
          const anc = editor.read.node(ancPath);
          if (!anc || !isElementNode(anc)) continue;
          if (isCodeBlockElementType(anc.type)) {
            const language =
              (typeof anc.language === 'string' && anc.language
                ? anc.language
                : typeof anc.lang === 'string' && anc.lang
                  ? anc.lang
                  : null) ?? defaultLanguage;
            const cached = computeCodeBlockDecorations(
              editor,
              anc,
              ancPath,
              lowlight,
              language
            );
            return (
              cached.byLeafPath.get(path.join(',')) ??
              EMPTY_CODE_HIGHLIGHT_DECORATIONS
            );
          }
          if (!isCodeLineElementType(anc.type)) break;
        }

        return EMPTY_CODE_HIGHLIGHT_DECORATIONS;
      },
    },
    dom: {
      leaf: (marks) =>
        typeof marks['code-highlight'] === 'string' && marks['code-highlight']
          ? {
              attrs: { 'data-code-highlight': marks['code-highlight'] },
              className: `hljs-${marks['code-highlight']}`,
              tags: ['span'],
            }
          : {},
    },
    key: 'code-highlight',
    stateFields: (): CodeHighlightPluginState => ({
      defaultLanguage: null,
      lowlight: null,
    }),
  });

/** Core plugin managing named document bookmarks and anchor navigation. */
export const BaseBookmarkPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    activate: ({ editor }) => {
      const sel = (editor as Editor).read.selection();
      if (sel) {
        lastBookmarkSelections.set(
          getBookmarkSelectionKey(editor as Editor),
          sel
        );
      }
    },
    api: ({ editor, options }) => {
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const list = (opts?: {
        readonly root?: string;
      }): readonly BookmarkEntry[] => {
        const root = resolveRoot(opts);
        return collectBookmarkEntries(
          root ? editor.read.children(root) : editor.read.value().children,
          root
        );
      };
      const find = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => {
        const normalized = stripBookmarkHash(targetSlug).toLowerCase();
        if (!normalized) return undefined;
        return list(opts).find((e) => e.slug.toLowerCase() === normalized);
      };
      const current = (opts?: {
        readonly at?: unknown;
      }): BookmarkEntry | undefined => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const target = resolveBookmarkBlock(editor, opts?.at, allowed);
        if (!target || !isValidBookmarkSlug(target.node.bookmark)) {
          return undefined;
        }
        return {
          href: `#${target.node.bookmark}`,
          node: target.node,
          path: target.path,
          ...(target.root ? { root: target.root } : {}),
          slug: target.node.bookmark,
          text: getPlainText([target.node]),
        };
      };
      const canSet = (opts?: { readonly at?: unknown }): boolean => {
        if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
          return false;
        }
        const allowed = resolveBookmarkTargetTypes(editor, options);
        return resolveBookmarkBlock(editor, opts?.at, allowed) !== null;
      };
      const jump = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): boolean => {
        const entry = find(targetSlug, opts);
        if (!entry) return false;
        if (!editor.read.view.isReadOnly() && !editor.read.view.isViewing()) {
          const startPt = findFirstTextPointInNode(
            entry.node,
            entry.path,
            entry.root
          );
          if (startPt) {
            editor.tx((tx) => {
              tx.setSelection({
                anchor: startPt,
                focus: startPt,
                kind: 'text',
                ...(entry.root ? { root: entry.root } : {}),
              });
            });
          }
        }
        const domApi = (
          editor.api as {
            readonly dom?: {
              readonly resolveDOMNode?: (n: unknown) => unknown;
            };
          }
        )?.dom;
        const domNode = domApi?.resolveDOMNode?.(entry.node) as
          | { readonly scrollIntoView?: (o?: unknown) => void }
          | null
          | undefined;
        if (domNode && typeof domNode.scrollIntoView === 'function') {
          try {
            domNode.scrollIntoView({ behavior: 'smooth', block: 'center' });
          } catch {
            domNode.scrollIntoView();
          }
        }
        return true;
      };
      return {
        atSelection: (): BookmarkEntry | null => current() ?? null,
        canSet,
        current,
        find,
        jump,
        list,
        resolve: (slug: string): BookmarkEntry | null => find(slug) ?? null,
      };
    },
    dom: {
      element: (el) => {
        const slug = isValidBookmarkSlug(el.bookmark)
          ? el.bookmark
          : typeof el.slug === 'string'
            ? (normalizeBookmarkSlug(el.slug) ?? '')
            : '';
        return {
          attrs: { 'data-bookmark': slug, ...(slug ? { id: slug } : {}) },
          tag: 'span',
          void: true,
        };
      },
    },
    inject: {
      isBlock: true,
      nodeProps: {
        nodeKey: 'bookmark',
        transformProps: ({
          nodeValue,
          props,
        }: {
          readonly nodeValue?: unknown;
          readonly props?: Record<string, unknown>;
        }) =>
          isValidBookmarkSlug(nodeValue)
            ? { ...props, 'data-bookmark': nodeValue }
            : (props ?? {}),
      },
    },
    key: 'bookmark',
    node: { inline: true, type: 'bookmark', void: true },
    on: {
      commit: ({
        commit,
        editor,
      }: {
        readonly commit: Commit;
        readonly editor: Editor;
      }) => {
        const key = getBookmarkSelectionKey(editor);
        const liveSel =
          commit.selectionAfter ??
          editor.read.selection() ??
          commit.selectionBefore;
        if (liveSel) {
          lastBookmarkSelections.set(key, liveSel);
        }
        if (
          !commit.docChanged ||
          commit.meta.origin === 'bookmark:dedupe-split' ||
          commit.meta.origin === 'history:undo' ||
          commit.meta.origin === 'history:redo' ||
          commit.tags.includes('historic') ||
          commit.tags.includes('collaboration')
        ) {
          return;
        }
        const dupPaths: Array<{ readonly path: Path; readonly root?: string }> =
          [];
        for (const step of commit.steps) {
          if (step.kind !== 'splitNode' || step.path.length === 0) continue;
          const stepRoot =
            typeof step.root === 'string' && step.root !== 'main'
              ? step.root
              : undefined;
          const leftNode = editor.read.node(step.path, stepRoot);
          const rightPath: Path = [
            ...step.path.slice(0, -1),
            (step.path.at(-1) ?? 0) + 1,
          ];
          const rightNode = editor.read.node(rightPath, stepRoot);
          if (
            leftNode &&
            rightNode &&
            isElementNode(leftNode) &&
            isElementNode(rightNode) &&
            isValidBookmarkSlug(leftNode.bookmark) &&
            rightNode.bookmark === leftNode.bookmark
          ) {
            dupPaths.push({
              path: rightPath,
              ...(stepRoot ? { root: stepRoot } : {}),
            });
          }
        }
        if (dupPaths.length > 0) {
          editor.tx(
            (tx: Transaction) => {
              for (const item of dupPaths) {
                tx.setNodeProps(item.path, { bookmark: undefined }, item.root);
              }
            },
            { origin: 'bookmark:dedupe-split', save: false }
          );
        }
      },
    },
    read: ({ editor, options }) => {
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const list = (opts?: {
        readonly root?: string;
      }): readonly BookmarkEntry[] => {
        const root = resolveRoot(opts);
        return collectBookmarkEntries(
          root ? editor.read.children(root) : editor.read.value().children,
          root
        );
      };
      const find = (
        targetSlug: string,
        opts?: { readonly root?: string }
      ): BookmarkEntry | undefined => {
        const normalized = stripBookmarkHash(targetSlug).toLowerCase();
        if (!normalized) return undefined;
        return list(opts).find((e) => e.slug.toLowerCase() === normalized);
      };
      const current = (opts?: {
        readonly at?: unknown;
      }): BookmarkEntry | undefined => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const target = resolveBookmarkBlock(editor, opts?.at, allowed);
        if (!target || !isValidBookmarkSlug(target.node.bookmark)) {
          return undefined;
        }
        return {
          href: `#${target.node.bookmark}`,
          node: target.node,
          path: target.path,
          ...(target.root ? { root: target.root } : {}),
          slug: target.node.bookmark,
          text: getPlainText([target.node]),
        };
      };
      const canSet = (opts?: { readonly at?: unknown }): boolean => {
        if (editor.read.view.isReadOnly() || editor.read.view.isViewing()) {
          return false;
        }
        const allowed = resolveBookmarkTargetTypes(editor, options);
        return resolveBookmarkBlock(editor, opts?.at, allowed) !== null;
      };
      return {
        atSelection: (): BookmarkEntry | null => current() ?? null,
        canSet,
        current,
        find,
        list,
        resolve: (slug: string): BookmarkEntry | null => find(slug) ?? null,
      };
    },
    targetPlugins: ['paragraph', 'heading'],
    update: (ctx) => {
      const editor = ctx.editor as Editor;
      const options = ctx.options as Record<string, unknown> | undefined;
      const tx = ctx.tx as Transaction;
      const resolveRoot = (opts?: {
        readonly root?: string;
      }): string | undefined => {
        if (opts?.root) return opts.root;
        const sel = getEffectiveBookmarkSelection(editor, tx.selection()) as
          | { readonly root?: unknown }
          | null
          | undefined;
        return sel && typeof sel.root === 'string' ? sel.root : undefined;
      };
      const rootChildren = (root?: string): readonly Descendant[] =>
        root ? tx.children(root) : tx.children();
      const resolveTxBlock = (at: unknown) => {
        const allowed = resolveBookmarkTargetTypes(editor, options);
        const loc = extractBookmarkLocation(
          at ?? getEffectiveBookmarkSelection(editor, tx.selection())
        );
        if (!loc || loc.path.length === 0) return null;
        for (let len = loc.path.length; len >= 1; len -= 1) {
          const candidatePath = loc.path.slice(0, len);
          const node = tx.nodes.get(candidatePath, loc.root)?.[0];
          if (
            node &&
            isElementNode(node) &&
            (allowed.has(node.type) || isValidBookmarkSlug(node.bookmark))
          ) {
            return {
              node,
              path: candidatePath,
              ...(loc.root ? { root: loc.root } : {}),
            };
          }
        }
        return null;
      };

      return {
        jump: (
          targetSlug: string,
          opts?: { readonly root?: string }
        ): boolean => {
          const lookup = stripBookmarkHash(targetSlug).toLowerCase();
          if (!lookup) return false;
          const root = resolveRoot(opts);
          const entry = collectBookmarkEntries(rootChildren(root), root).find(
            (item) => item.slug.toLowerCase() === lookup
          );
          if (!entry) return false;
          const startPt = findFirstTextPointInNode(
            entry.node,
            entry.path,
            root
          );
          if (!startPt) return false;
          tx.setSelection({
            anchor: startPt,
            focus: startPt,
            kind: 'text',
            ...(root ? { root } : {}),
          });
          return true;
        },
        remove: (targetArg?: string | { readonly at?: unknown }): boolean => {
          if (typeof targetArg === 'string') {
            const lookup = stripBookmarkHash(targetArg).toLowerCase();
            if (!lookup) return false;
            const root = resolveRoot();
            const entry = collectBookmarkEntries(rootChildren(root), root).find(
              (item) => item.slug.toLowerCase() === lookup
            );
            if (!entry) return false;
            tx.setNodeProps(entry.path, { bookmark: undefined }, root);
            return true;
          }
          const resolved = resolveTxBlock(targetArg?.at);
          if (!resolved || !isValidBookmarkSlug(resolved.node.bookmark)) {
            return false;
          }
          tx.setNodeProps(
            resolved.path,
            { bookmark: undefined },
            resolved.root
          );
          return true;
        },
        rename: (
          from: string,
          to: string,
          opts?: { readonly root?: string }
        ): boolean => {
          const fromLower = stripBookmarkHash(from).toLowerCase();
          const nextSlug = stripBookmarkHash(to);
          if (!fromLower || !isValidBookmarkSlug(nextSlug)) return false;
          const root = resolveRoot(opts);
          const children = rootChildren(root);
          const all = collectBookmarkEntries(children, root);
          const cur = all.find((item) => item.slug.toLowerCase() === fromLower);
          if (!cur) return false;
          const nextLower = nextSlug.toLowerCase();
          const collision = all.find(
            (item) =>
              item.slug.toLowerCase() === nextLower &&
              pathCompare(item.path, cur.path) !== 0
          );
          if (collision) return false;
          if (cur.slug === nextSlug) return true;
          tx.setNodeProps(cur.path, { bookmark: nextSlug }, root);
          const linkPaths = collectMatchingHashLinkPaths(children, fromLower);
          for (const linkPath of linkPaths) {
            tx.setNodeProps(linkPath, { url: `#${nextSlug}` }, root);
          }
          return true;
        },
        set: (slug: string, opts?: { readonly at?: unknown }): boolean => {
          const clean = stripBookmarkHash(slug);
          if (!isValidBookmarkSlug(clean)) return false;
          const resolved = resolveTxBlock(opts?.at);
          if (!resolved) return false;
          const cleanLower = clean.toLowerCase();
          const existing = collectBookmarkEntries(
            rootChildren(resolved.root),
            resolved.root
          ).find((item) => item.slug.toLowerCase() === cleanLower);
          if (existing && pathCompare(existing.path, resolved.path) !== 0) {
            return false;
          }
          if (resolved.node.bookmark === clean) return true;
          tx.setNodeProps(resolved.path, { bookmark: clean }, resolved.root);
          return true;
        },
      };
    },
  });

/** Core plugin for text background color marks. */
export const BaseFontBackgroundColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('backgroundColor');
/** Core plugin for text foreground color marks. */
export const BaseFontColorPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('color');
/** Core plugin for text font family marks. */
export const BaseFontFamilyPlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontFamily');
/** Core plugin for text font size marks. */
export const BaseFontSizePlugin =
  /*#__PURE__*/
  defineStyleMarkPlugin('fontSize', (v) =>
    typeof v === 'number' ? `${v}px` : typeof v === 'string' ? v : undefined
  );

const CLEARABLE_BLOCK_FORMAT_KEYS = [
  'align',
  'backgroundColor',
  'borderBottom',
  'borderLeft',
  'borderRight',
  'borderTop',
  'firstLineIndent',
  'indentEnd',
  'indentStart',
  'lineHeight',
  'shading',
  'spaceAfter',
  'spaceBefore',
  'textAlign',
] as const;

function isClearableTextMarkKey(key: string): boolean {
  return (
    key !== 'text' &&
    key !== 'comment' &&
    !key.startsWith('comment_') &&
    key !== 'suggestion' &&
    !key.startsWith('suggestion_') &&
    key !== 'authored' &&
    !key.startsWith('authored_')
  );
}

function clearFormattingInTx(tx: Transaction, editor: Editor): boolean {
  const sel = tx.selection() ?? editor.read.selection();
  if (!sel || sel.kind !== 'text') return false;
  const { anchor, focus, root } = sel;
  const cmp = pathCompare(anchor.path, focus.path);

  // Collapsed caret: set explicit empty/falsy overrides on stored marks so upcoming typing is plain.
  if (cmp === 0 && anchor.offset === focus.offset) {
    const leaf = getNodeAtDoc(tx.getValue(), anchor.path, root);
    const overrides: Record<string, unknown> = {};
    if (leaf && isTextNode(leaf)) {
      for (const [k, v] of Object.entries(leaf)) {
        if (isClearableTextMarkKey(k) && v !== undefined && v !== false) {
          overrides[k] = false;
        }
      }
    }
    tx.setStoredMarks(overrides);
    return true;
  }

  const backward = cmp > 0 || (cmp === 0 && anchor.offset > focus.offset);
  const start = backward ? focus : anchor;
  const end = backward ? anchor : focus;
  const docBefore = tx.getValue();
  const startParent = start.path.slice(0, -1);
  const endParent = end.path.slice(0, -1);
  const startFlat = calcFlatOffsetInParent(docBefore, startParent, start, root);
  const endFlat = calcFlatOffsetInParent(docBefore, endParent, end, root);

  const leafEntries: Array<readonly [TextNode, Path]> = [];
  for (const [node, path] of editor.read.nodes({ root })) {
    if (!isTextNode(node)) continue;
    if (pathCompare(path, start.path) < 0) continue;
    if (pathCompare(path, end.path) > 0) break;
    leafEntries.push([node, path]);
  }
  if (leafEntries.length === 0) return false;

  const touchedParents = new Map<string, Path>();
  let firstTarget: Path | null = null;
  let lastTarget: Path | null = null;
  let lastTargetLen = 0;

  for (let i = leafEntries.length - 1; i >= 0; i -= 1) {
    const [leaf, path] = leafEntries[i];
    const len = leaf.text.length;
    const from =
      pathCompare(path, start.path) === 0
        ? Math.max(0, Math.min(start.offset, len))
        : 0;
    const to =
      pathCompare(path, end.path) === 0
        ? Math.max(from, Math.min(end.offset, len))
        : len;
    if (from === to && len > 0) continue;
    if (to < len) tx.splitLeaf(path, to, root);
    if (from > 0) tx.splitLeaf(path, from, root);
    const target: Path =
      from > 0 ? [...path.slice(0, -1), (path.at(-1) ?? 0) + 1] : path;
    const clearPatch: Record<string, undefined> = {};
    for (const k of Object.keys(leaf)) {
      if (isClearableTextMarkKey(k)) clearPatch[k] = undefined;
    }
    if (Object.keys(clearPatch).length > 0) {
      tx.setLeafMarks(target, clearPatch, root);
    }
    const parent = target.slice(0, -1);
    touchedParents.set(parent.join(','), parent);
    if (lastTarget === null) {
      lastTarget = target;
      lastTargetLen = to - from;
    }
    firstTarget = target;
  }

  // Clear block formatting on fully covered blocks while preserving list/indent on list items.
  const blocks = editor.read.nodes.blocks({
    at: { anchor: start, focus: end, kind: 'text', ...(root ? { root } : {}) },
    mode: 'lowest',
    root,
  });
  for (const [block, blockPath] of blocks) {
    if (!isElementNode(block)) continue;
    const blockLeaves = collectBlockTextLeaves(block, blockPath);
    if (blockLeaves.length === 0) continue;
    const firstLeaf = blockLeaves[0];
    const lastLeaf = blockLeaves.at(-1);
    if (!lastLeaf) continue;
    const coversStart =
      pathCompare(start.path, firstLeaf[1]) < 0 ||
      (pathEquals(start.path, firstLeaf[1]) && start.offset === 0);
    const coversEnd =
      pathCompare(end.path, lastLeaf[1]) > 0 ||
      (pathEquals(end.path, lastLeaf[1]) &&
        end.offset >= lastLeaf[0].text.length);
    if (!coversStart || !coversEnd) continue;

    const isList =
      block.listType !== undefined ||
      block.listStyleType !== undefined ||
      block.type === 'list';
    const blockPatch: Record<string, undefined> = {};
    for (const key of CLEARABLE_BLOCK_FORMAT_KEYS) {
      if (block[key] !== undefined) blockPatch[key] = undefined;
    }
    if (!isList && block.indent !== undefined) {
      blockPatch.indent = undefined;
    }
    if (Object.keys(blockPatch).length > 0) {
      tx.setNodeProps(blockPath, blockPatch, root);
    }
  }

  for (const parentPath of touchedParents.values()) {
    mergeAdjacentEqualMarkLeaves(tx, parentPath, root);
  }

  tx.setStoredMarks(null);

  if (firstTarget && lastTarget) {
    const nextStart = resolveFlatOffsetInParent(
      tx.getValue(),
      startParent,
      startFlat,
      'start',
      root
    ) ?? { offset: 0, path: firstTarget };
    const nextEnd = resolveFlatOffsetInParent(
      tx.getValue(),
      endParent,
      endFlat,
      'end',
      root
    ) ?? { offset: lastTargetLen, path: lastTarget };
    tx.setSelection({
      anchor: backward ? nextEnd : nextStart,
      focus: backward ? nextStart : nextEnd,
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  }

  return true;
}

type CapitalizeWordState = 'apostrophe-after-word' | 'other' | 'word';

type FormattingCapitalizeMode =
  | 'capitalize'
  | 'lowercase'
  | 'none'
  | 'title'
  | 'uppercase';

const CAPITALIZE_WORD_CHAR_RE = /[\p{L}\p{N}]/u;

function stepCapitalizeWordState(
  char: string,
  state: CapitalizeWordState
): CapitalizeWordState {
  if (CAPITALIZE_WORD_CHAR_RE.test(char)) return 'word';
  if (char === "'" || char === '\u2019') {
    return state === 'word' ? 'apostrophe-after-word' : 'other';
  }
  return 'other';
}

function transformCapitalizationSlice(
  text: string,
  mode: FormattingCapitalizeMode,
  locales: Intl.LocalesArgument | undefined,
  initial: CapitalizeWordState
): Readonly<{ next: string; wordState: CapitalizeWordState }> {
  if (mode === 'none') return { next: text, wordState: initial };
  if (mode === 'lowercase') {
    return { next: text.toLocaleLowerCase(locales), wordState: initial };
  }
  if (mode === 'uppercase') {
    return { next: text.toLocaleUpperCase(locales), wordState: initial };
  }

  let state = initial;
  let next = '';
  for (const char of text) {
    if (CAPITALIZE_WORD_CHAR_RE.test(char)) {
      next +=
        state === 'other'
          ? char.toLocaleUpperCase(locales)
          : mode === 'title'
            ? char.toLocaleLowerCase(locales)
            : char;
    } else {
      next += char;
    }
    state = stepCapitalizeWordState(char, state);
  }
  return { next, wordState: state };
}

function collectCapitalizeEdits(
  block: ElementNode,
  blockPath: Path,
  params: Readonly<{
    blockSelection: boolean;
    isVoid: (type: string) => boolean;
    locales: Intl.LocalesArgument | undefined;
    mode: FormattingCapitalizeMode;
    rangeEnd: Point;
    rangeStart: Point;
  }>
): Array<{ end: number; next: string; path: Path; start: number }> {
  const { blockSelection, isVoid, locales, mode, rangeEnd, rangeStart } =
    params;
  const edits: Array<{ end: number; next: string; path: Path; start: number }> =
    [];
  let wordState: CapitalizeWordState = 'other';
  const advance = (slice: string) => {
    for (const char of slice) {
      wordState = stepCapitalizeWordState(char, wordState);
    }
  };
  const tracksWordStart = mode === 'title' || mode === 'capitalize';

  const visit = (children: readonly Descendant[], parentPath: Path) => {
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i];
      const path: Path = [...parentPath, i];

      if (isElementNode(child)) {
        if (isVoid(child.type)) wordState = 'other';
        else visit(child.children, path);
        continue;
      }
      if (!isTextNode(child)) continue;

      if (!blockSelection) {
        if (pathCompare(path, rangeStart.path) < 0) {
          if (tracksWordStart) advance(child.text);
          continue;
        }
        if (pathCompare(path, rangeEnd.path) > 0) continue;
      }

      const start =
        !blockSelection && pathEquals(path, rangeStart.path)
          ? Math.max(0, Math.min(rangeStart.offset, child.text.length))
          : 0;
      const end =
        !blockSelection && pathEquals(path, rangeEnd.path)
          ? Math.max(0, Math.min(rangeEnd.offset, child.text.length))
          : child.text.length;

      if (!blockSelection && tracksWordStart && start > 0) {
        advance(child.text.slice(0, start));
      }
      if (start >= end) continue;

      const current = child.text.slice(start, end);
      const { next, wordState: nextState } = transformCapitalizationSlice(
        current,
        mode,
        locales,
        wordState
      );
      wordState = nextState;
      if (next !== current) {
        edits.push({ end, next, path, start });
      }
    }
  };

  visit(block.children, blockPath);
  return edits;
}

function capitalizeInTx(
  tx: Transaction,
  editor: Editor,
  mode: FormattingCapitalizeMode,
  options: Readonly<{
    at?: {
      readonly anchor: Point;
      readonly focus: Point;
      readonly root?: string;
    };
    locales?: Intl.LocalesArgument;
  }> = {}
): boolean {
  if (mode === 'none') return false;
  const rawSel = tx.selection() ?? editor.read.selection();
  const blockSelection = !options.at && rawSel?.kind === 'node';
  const target = options.at ?? (rawSel?.kind === 'text' ? rawSel : null);
  if (!blockSelection && !target) return false;

  const root = options.at?.root ?? rawSel?.root;
  const isVoid = (type: string) => tx.schema.isVoid(type);
  const dummyPoint: Point = { offset: 0, path: [0] };
  let rangeStart = dummyPoint;
  let rangeEnd = dummyPoint;
  let blocks: Array<readonly [ElementNode, Path]> = [];

  if (blockSelection && rawSel?.kind === 'node') {
    const selectedPaths = [...rawSel.paths].toSorted(pathCompare);
    for (const selectedPath of selectedPaths) {
      const node = getNodeAtDoc(tx.getValue(), selectedPath, root);
      if (node && isElementNode(node) && !isVoid(node.type)) {
        blocks.push([node, selectedPath]);
      }
    }
  } else if (target) {
    const cmp = pathCompare(target.anchor.path, target.focus.path);
    if (cmp === 0 && target.anchor.offset === target.focus.offset) {
      return false;
    }
    const backward =
      cmp > 0 || (cmp === 0 && target.anchor.offset > target.focus.offset);
    rangeStart = backward ? target.focus : target.anchor;
    rangeEnd = backward ? target.anchor : target.focus;
    const rawBlocks = editor.read.nodes.blocks({
      at: {
        anchor: rangeStart,
        focus: rangeEnd,
        kind: 'text',
        ...(root !== undefined ? { root } : {}),
      },
      mode: 'lowest',
      root,
    });
    blocks = rawBlocks.filter(
      (entry): entry is readonly [ElementNode, Path] =>
        isElementNode(entry[0]) && !isVoid(entry[0].type)
    );
  }

  if (blocks.length === 0) return false;

  const edits = blocks.flatMap(([block, blockPath]) =>
    collectCapitalizeEdits(block, blockPath, {
      blockSelection,
      isVoid,
      locales: options.locales,
      mode,
      rangeEnd,
      rangeStart,
    })
  );
  if (edits.length === 0) return false;

  let anchorOffset = target?.anchor.offset ?? 0;
  let focusOffset = target?.focus.offset ?? 0;

  tx.history.newBatch();
  for (const { end, next, path, start } of edits) {
    // Insert at `end` (> 0) before deleting `[start, end)` so the leaf
    // never empties and keeps its exact marks and inline wrappers.
    tx.insertText(path, end, next, root);
    tx.deleteText(path, start, end - start, root);

    const delta = next.length - (end - start);
    if (delta === 0 || !target) continue;
    if (pathEquals(target.anchor.path, path) && anchorOffset >= end) {
      anchorOffset += delta;
    }
    if (pathEquals(target.focus.path, path) && focusOffset >= end) {
      focusOffset += delta;
    }
  }

  if (!options.at && !blockSelection && target) {
    tx.setSelection({
      anchor: { ...target.anchor, offset: anchorOffset },
      focus: { ...target.focus, offset: focusOffset },
      kind: 'text',
      ...(root !== undefined ? { root } : {}),
    });
  }

  return true;
}

/** Core plugin for clearing formatting and transforming text capitalization. */
export const BaseFormattingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => {
      const capitalize = (
        mode: FormattingCapitalizeMode,
        options?: Readonly<{
          at?: {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          };
          locales?: Intl.LocalesArgument;
        }>
      ) => {
        let ok = false;
        const committed = editor.tx((tx) => {
          ok = capitalizeInTx(tx, editor, mode, options);
        });
        return committed !== null && ok;
      };
      const clearFormatting = () => {
        let ok = false;
        const committed = editor.tx((tx) => {
          ok = clearFormattingInTx(tx, editor);
        });
        return committed !== null && ok;
      };
      return {
        capitalize,
        clear: clearFormatting,
        clearFormatting,
      };
    },
    key: 'formatting',
    shortcuts: {
      clear: {
        handler: ({ editor }: { readonly editor: Editor }): boolean => {
          let ok = false;
          const committed = editor.tx((tx) => {
            ok = clearFormattingInTx(tx, editor);
          });
          return committed !== null && ok;
        },
        keys: 'mod+backslash',
      },
    },
    update: ({ editor, tx }) => ({
      capitalize: (
        mode: FormattingCapitalizeMode,
        options?: Readonly<{
          at?: {
            readonly anchor: Point;
            readonly focus: Point;
            readonly root?: string;
          };
          locales?: Intl.LocalesArgument;
        }>
      ): boolean =>
        capitalizeInTx(tx as Transaction, editor as Editor, mode, options),
      clear: (): boolean =>
        clearFormattingInTx(tx as Transaction, editor as Editor),
      clearFormatting: (): boolean =>
        clearFormattingInTx(tx as Transaction, editor as Editor),
    }),
  });

/** Horizontal alignment mode for a paragraph tab stop. */
export type ParagraphTabStopAlignment = 'center' | 'left' | 'right';
/** Tab stop alignment and horizontal pixel offset on a paragraph. */
export interface ParagraphTabStop {
  readonly alignment: ParagraphTabStopAlignment;
  readonly positionPx: number;
}

const PARAGRAPH_TAB_STOP_MERGE_PX = 2;
const PARAGRAPH_TAB_STOP_MAX = 64;

const isParagraphTabStopAlignment = (
  value: unknown
): value is ParagraphTabStopAlignment =>
  value === 'center' || value === 'left' || value === 'right';

const isParagraphTabStopPosition = (value: unknown): value is number =>
  typeof value === 'number' &&
  Number.isFinite(value) &&
  value >= 0 &&
  value <= 10_000;

/**
 * Sorts stops by position, drops invalid entries, and merges stops within
 * 2px (the later input wins). Returns an empty array when nothing valid remains.
 */
export function normalizeParagraphTabStops(
  input: unknown
): readonly ParagraphTabStop[] {
  if (!Array.isArray(input)) return [];

  const valid: ParagraphTabStop[] = [];

  for (const entry of input) {
    if (typeof entry !== 'object' || entry === null) continue;
    const { alignment, positionPx } = entry as Record<string, unknown>;

    if (
      !isParagraphTabStopAlignment(alignment) ||
      !isParagraphTabStopPosition(positionPx)
    ) {
      continue;
    }
    valid.push({
      alignment,
      positionPx: Math.round(positionPx * 100) / 100,
    });
  }

  const ordered = valid
    .map((stop, index) => ({ index, stop }))
    .sort(
      (left, right) =>
        left.stop.positionPx - right.stop.positionPx || left.index - right.index
    );
  const merged: Array<{ index: number; stop: ParagraphTabStop }> = [];

  for (const item of ordered) {
    const previous = merged.at(-1);

    if (
      previous &&
      item.stop.positionPx - previous.stop.positionPx <
        PARAGRAPH_TAB_STOP_MERGE_PX
    ) {
      if (item.index > previous.index) merged[merged.length - 1] = item;
      continue;
    }
    merged.push(item);
  }

  return merged.slice(0, PARAGRAPH_TAB_STOP_MAX).map(({ stop }) => stop);
}

type IndentCommandOptions = Readonly<{
  readonly at?: unknown;
  readonly mode?: 'all' | 'highest' | 'lowest';
  readonly root?: string;
}>;

type ParagraphIndentPatch = Readonly<{
  readonly firstLineIndent?: number | null;
  readonly indentEnd?: number | null;
  readonly indentStart?: number | null;
}>;

const isIndentListBlock = (block: ElementNode): boolean =>
  block.listType !== undefined || block.listStyleType !== undefined;

const resolveIndentOptions = (options: unknown) => {
  const rec =
    options && typeof options === 'object'
      ? (options as Record<string, unknown>)
      : undefined;
  const initialState =
    rec?.initialState && typeof rec.initialState === 'object'
      ? (rec.initialState as Record<string, unknown>)
      : undefined;
  const rawIndentMax =
    typeof rec?.indentMax === 'number'
      ? rec.indentMax
      : typeof initialState?.indentMax === 'number'
        ? initialState.indentMax
        : 8;
  const indentMax = Number.isFinite(rawIndentMax)
    ? Math.trunc(rawIndentMax)
    : 8;
  const offset =
    typeof rec?.offset === 'number'
      ? rec.offset
      : typeof initialState?.offset === 'number'
        ? initialState.offset
        : 24;
  const unit =
    typeof rec?.unit === 'string'
      ? rec.unit
      : typeof initialState?.unit === 'string'
        ? initialState.unit
        : 'px';
  return { indentMax, offset, unit };
};

const resolveIndentRoot = (
  opts: IndentCommandOptions | undefined,
  sel: CoreSelection | null
): string | undefined => {
  if (opts?.root !== undefined) return opts.root;
  const at = opts?.at;
  if (at && typeof at === 'object' && !Array.isArray(at) && 'root' in at) {
    const atRoot = (at as { readonly root?: unknown }).root;
    if (typeof atRoot === 'string') return atRoot;
  }
  return getSelectionRoot(sel);
};

const resolveIndentTargets = (
  tx: Transaction,
  opts?: IndentCommandOptions
): Readonly<{
  root: string | undefined;
  targets: ReadonlyArray<readonly [ElementNode, Path]>;
}> => {
  const sel = tx.selection();
  const root = resolveIndentRoot(opts, sel);
  const at = opts?.at ?? sel ?? undefined;
  if (at !== undefined) {
    const rawTargets = tx.nodes.blocks({
      at: at as any,
      mode: opts?.mode ?? 'lowest',
      ...(root !== undefined ? { root } : {}),
    });
    const targets = rawTargets.filter(
      (entry): entry is readonly [ElementNode, Path] => isElementNode(entry[0])
    );
    if (targets.length > 0 || opts?.at !== undefined) {
      return { root, targets };
    }
  }
  const first = tx.nodes.get([0], root);
  if (first && isElementNode(first[0])) {
    return { root, targets: [[first[0], [0]]] };
  }
  return { root, targets: [] };
};

const createIndentTxActions = (tx: Transaction, options: unknown) => {
  const { indentMax } = resolveIndentOptions(options);

  const clear = (opts?: IndentCommandOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    let changed = false;
    for (const [block, path] of targets) {
      const inList = isIndentListBlock(block);
      if (
        block.firstLineIndent !== undefined ||
        (!inList && block.indent !== undefined) ||
        block.indentEnd !== undefined ||
        block.indentStart !== undefined
      ) {
        tx.setNodeProps(
          path,
          {
            firstLineIndent: undefined,
            ...(inList ? {} : { indent: undefined }),
            indentEnd: undefined,
            indentStart: undefined,
          },
          root
        );
        changed = true;
      }
    }
    return changed;
  };

  const increase = (opts?: IndentCommandOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    let changed = false;
    for (const [block, path] of targets) {
      const cur = num(block.indent);
      const next = Math.min(indentMax, cur + 1);
      if (next !== cur) {
        tx.setNodeProps(path, { indent: next }, root);
        changed = true;
      }
    }
    return changed;
  };

  const decrease = (opts?: IndentCommandOptions): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;

    const seenPaths = new Set<string>();
    let changed = false;

    for (const [block, path] of targets) {
      const key = path.join(',');
      if (seenPaths.has(key) || path.length === 0) continue;
      const curIndent = num(block.indent);
      const isList = isIndentListBlock(block);
      if (curIndent <= 0 && !isList) continue;

      seenPaths.add(key);
      if (isList) {
        const itemIndent = Math.max(1, curIndent);
        const parentPath = path.slice(0, -1);
        const siblings =
          parentPath.length === 0
            ? tx.children(root)
            : (() => {
                const parent = getNodeAtDoc(tx.getValue(), parentPath, root);
                return parent && isElementNode(parent) ? parent.children : [];
              })();
        const startIdx = path.at(-1) ?? 0;

        if (curIndent <= 1) {
          tx.setNodeProps(
            path,
            {
              checked: undefined,
              indent: undefined,
              listId: undefined,
              listLevels: undefined,
              listRestart: undefined,
              listStart: undefined,
              listStyle: undefined,
              listStyleType: undefined,
              listType: undefined,
            },
            root
          );
        } else {
          tx.setNodeProps(path, { indent: curIndent - 1 }, root);
        }
        changed = true;

        for (let idx = startIdx + 1; idx < siblings.length; idx += 1) {
          const sibling = siblings[idx];
          if (!isElementNode(sibling)) break;
          const siblingIndent = num(sibling.indent);
          if (siblingIndent <= itemIndent) break;
          const siblingPath: Path = [...parentPath, idx];
          const siblingKey = siblingPath.join(',');
          if (seenPaths.has(siblingKey)) continue;
          seenPaths.add(siblingKey);
          tx.setNodeProps(
            siblingPath,
            { indent: siblingIndent > 1 ? siblingIndent - 1 : undefined },
            root
          );
        }
      } else {
        tx.setNodeProps(
          path,
          { indent: curIndent > 1 ? curIndent - 1 : undefined },
          root
        );
        changed = true;
      }
    }

    return changed;
  };

  const setParagraphIndent = (
    patch: ParagraphIndentPatch,
    opts?: IndentCommandOptions
  ): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    let changed = false;

    for (const [block, path] of targets) {
      const inList = isIndentListBlock(block);
      const nextPatch: Record<string, unknown> = {};

      if (patch.indentStart !== undefined) {
        const isClear =
          patch.indentStart === null ||
          (typeof patch.indentStart === 'number' &&
            Number.isFinite(patch.indentStart) &&
            patch.indentStart <= 0);
        if (isClear) {
          nextPatch.indentStart = undefined;
          if (!inList) nextPatch.indent = undefined;
        } else if (
          !inList &&
          typeof patch.indentStart === 'number' &&
          Number.isFinite(patch.indentStart) &&
          patch.indentStart > 0
        ) {
          nextPatch.indentStart = patch.indentStart;
          nextPatch.indent = undefined;
        }
      }

      if (patch.indentEnd !== undefined) {
        const isClear =
          patch.indentEnd === null ||
          (typeof patch.indentEnd === 'number' &&
            Number.isFinite(patch.indentEnd) &&
            patch.indentEnd <= 0);
        if (isClear) {
          nextPatch.indentEnd = undefined;
        } else if (
          typeof patch.indentEnd === 'number' &&
          Number.isFinite(patch.indentEnd) &&
          patch.indentEnd > 0
        ) {
          nextPatch.indentEnd = patch.indentEnd;
        }
      }

      if (patch.firstLineIndent !== undefined) {
        if (patch.firstLineIndent === null || patch.firstLineIndent === 0) {
          nextPatch.firstLineIndent = undefined;
        } else if (
          !inList &&
          typeof patch.firstLineIndent === 'number' &&
          Number.isFinite(patch.firstLineIndent) &&
          patch.firstLineIndent !== 0
        ) {
          nextPatch.firstLineIndent = patch.firstLineIndent;
        }
      }

      if (Object.keys(nextPatch).length > 0) {
        tx.setNodeProps(path, nextPatch, root);
        changed = true;
      }
    }

    return changed;
  };

  const setTabStops = (
    stops: unknown,
    opts?: IndentCommandOptions
  ): boolean => {
    const { root, targets } = resolveIndentTargets(tx, opts);
    if (targets.length === 0) return false;
    const normalized = normalizeParagraphTabStops(stops);
    let changed = false;

    for (const [block, path] of targets) {
      const existing = normalizeParagraphTabStops(block.tabStops);
      const unchanged =
        existing.length === normalized.length &&
        existing.every(
          (stop, index) =>
            stop.alignment === normalized[index]?.alignment &&
            stop.positionPx === normalized[index]?.positionPx
        );
      if (
        unchanged &&
        (normalized.length > 0 || block.tabStops === undefined)
      ) {
        continue;
      }
      tx.setNodeProps(
        path,
        { tabStops: normalized.length > 0 ? normalized : undefined },
        root
      );
      changed = true;
    }

    return changed;
  };

  return {
    clear,
    decrease,
    increase,
    indent: increase,
    outdent: decrease,
    setParagraphIndent,
    setTabStops,
  };
};

/** Core plugin for block indentation and first-line indent properties. */
export const BaseIndentPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor, options }) => {
      const run =
        <TArgs extends readonly unknown[]>(
          pick: (
            actions: ReturnType<typeof createIndentTxActions>
          ) => (...args: TArgs) => boolean
        ) =>
        (...args: TArgs): boolean => {
          let ok = false;
          const committed = editor.tx((tx) => {
            ok = pick(createIndentTxActions(tx, options))(...args);
          });
          return committed !== null && ok;
        };

      return {
        clear: run((a) => a.clear),
        decrease: run((a) => a.decrease),
        increase: run((a) => a.increase),
        indent: run((a) => a.indent),
        outdent: run((a) => a.outdent),
        setParagraphIndent: run((a) => a.setParagraphIndent),
        setTabStops: run((a) => a.setTabStops),
      };
    },
    inject: {
      nodeProps: {
        transformProps: ({
          element,
          options,
        }: {
          readonly element?: ElementNode;
          readonly options?: Record<string, unknown>;
        }) => {
          if (!element) return undefined;
          const { offset, unit } = resolveIndentOptions(options);
          const indentLevel =
            typeof element.indent === 'number' && element.indent > 0
              ? element.indent
              : 0;
          const indentStart =
            typeof element.indentStart === 'number' &&
            Number.isFinite(element.indentStart)
              ? element.indentStart
              : undefined;
          const indentEnd =
            typeof element.indentEnd === 'number' &&
            Number.isFinite(element.indentEnd)
              ? element.indentEnd
              : undefined;
          const firstLineIndent =
            typeof element.firstLineIndent === 'number' &&
            Number.isFinite(element.firstLineIndent) &&
            element.firstLineIndent !== 0
              ? element.firstLineIndent
              : undefined;
          if (
            indentLevel === 0 &&
            indentStart === undefined &&
            indentEnd === undefined &&
            firstLineIndent === undefined
          ) {
            return undefined;
          }
          const startPx =
            indentStart !== undefined
              ? `${indentStart}${unit}`
              : indentLevel > 0
                ? `${indentLevel * offset}${unit}`
                : undefined;
          return {
            ...(indentLevel > 0 ? { 'data-indent': String(indentLevel) } : {}),
            style: {
              ...(startPx
                ? {
                    '--editor-indent-start': startPx,
                    marginInlineStart: startPx,
                  }
                : {}),
              ...(indentEnd !== undefined
                ? { marginInlineEnd: `${indentEnd}${unit}` }
                : {}),
              ...(firstLineIndent !== undefined
                ? { textIndent: `${firstLineIndent}${unit}` }
                : {}),
            },
          };
        },
      },
    },
    key: 'indent',
    options: { indentMax: 8, offset: 24, unit: 'px' },
    update: ({ options, tx }) =>
      createIndentTxActions(tx as Transaction, options),
  });

/** Core plugin for inline keyboard shortcut marks. */
export const BaseKbdPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      toggle: () => toggleMarkOnSelection(editor, 'kbd'),
    }),
    dom: { leaf: (marks) => (marks.kbd ? { tags: ['kbd'] } : {}) },
    key: 'kbd',
    read: ({ editor }) => ({
      isActive: () => Boolean(readSelectionMarkValue(editor, 'kbd')),
    }),
  });

/** Core plugin for paragraph line height and before/after spacing. */
export const BaseLineHeightPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () => setBlockProps(editor, { lineHeight: undefined }),
      clearSpacing: () =>
        setBlockProps(editor, {
          spaceAfter: undefined,
          spaceBefore: undefined,
        }),
      set: (lineHeight: number | string | undefined) =>
        setBlockProps(editor, { lineHeight }),
      setLineHeight: (lineHeight: number | string | undefined) =>
        setBlockProps(editor, { lineHeight }),
      setSpacing: (spacing: {
        readonly after?: number | null;
        readonly before?: number | null;
      }) =>
        setBlockProps(editor, {
          ...('after' in spacing
            ? {
                spaceAfter:
                  typeof spacing.after === 'number' &&
                  Number.isFinite(spacing.after)
                    ? spacing.after
                    : undefined,
              }
            : {}),
          ...('before' in spacing
            ? {
                spaceBefore:
                  typeof spacing.before === 'number' &&
                  Number.isFinite(spacing.before)
                    ? spacing.before
                    : undefined,
              }
            : {}),
        }),
    }),
    inject: {
      nodeProps: {
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const style: Record<string, string> = {};
          if (
            typeof element.lineHeight === 'number' ||
            typeof element.lineHeight === 'string'
          ) {
            style.lineHeight = String(element.lineHeight);
          }
          if (
            typeof element.spaceBefore === 'number' &&
            Number.isFinite(element.spaceBefore)
          ) {
            style.marginTop = `${element.spaceBefore}px`;
          }
          if (
            typeof element.spaceAfter === 'number' &&
            Number.isFinite(element.spaceAfter)
          ) {
            style.marginBottom = `${element.spaceAfter}px`;
          }
          return Object.keys(style).length > 0 ? { style } : undefined;
        },
      },
    },
    key: 'lineHeight',
    options: { defaultLineHeight: 1.5 },
    read: ({ editor }) => ({
      value: () =>
        readSelectionBlockValue<number | string>(editor, 'lineHeight'),
    }),
  });

type ResolvedListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
type ResolvedListLevels = Readonly<Record<string, ResolvedListLevel>>;
interface ResolvedListMarker {
  readonly cssStyle: string;
  readonly label: string | undefined;
  readonly ordinal: number | undefined;
  readonly style: string;
  readonly type: 'bulleted' | 'numbered' | 'task';
}

const BULLET_ONLY_LIST_STYLES = new Set(['disc', 'circle', 'square']);
const NUMBERED_ONLY_LIST_STYLES = new Set([
  'decimal',
  'decimal-leading-zero',
  'lower-alpha',
  'lower-alpha-bracket-end',
  'lower-roman',
  'upper-alpha',
  'upper-alpha-bracket-end',
  'upper-roman',
]);
const LIST_LEVEL_PLACEHOLDER_RE = /%[1-9]\d*/;
const LIST_ROMAN_NUMERALS: ReadonlyArray<readonly [number, string]> = [
  [1000, 'm'],
  [900, 'cm'],
  [500, 'd'],
  [400, 'cd'],
  [100, 'c'],
  [90, 'xc'],
  [50, 'l'],
  [40, 'xl'],
  [10, 'x'],
  [9, 'ix'],
  [5, 'v'],
  [4, 'iv'],
  [1, 'i'],
];

const isSafeListOrdinal = (v: unknown): v is number =>
  typeof v === 'number' && Number.isSafeInteger(v);

const isPlainListLevels = (v: unknown): v is ResolvedListLevels => {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) return false;
  for (const [key, rule] of Object.entries(v as Record<string, unknown>)) {
    if (!/^[1-9]\d*$/.test(key)) return false;
    if (typeof rule !== 'object' || rule === null || Array.isArray(rule)) {
      return false;
    }
    const r = rule as Record<string, unknown>;
    if (r.label !== undefined && typeof r.label !== 'string') return false;
    if (
      r.restartAfter !== undefined &&
      (!isSafeListOrdinal(r.restartAfter) || r.restartAfter < 0)
    ) {
      return false;
    }
    if (r.start !== undefined && !isSafeListOrdinal(r.start)) return false;
    if (
      r.style !== undefined &&
      (typeof r.style !== 'string' || r.style.length === 0)
    ) {
      return false;
    }
  }
  return true;
};

const readListLevelsObj = (raw: unknown): ResolvedListLevels | undefined => {
  if (isPlainListLevels(raw)) return raw;
  if (Array.isArray(raw)) {
    const out: Record<string, ResolvedListLevel> = {};
    for (let i = 0; i < raw.length; i += 1) {
      const entry = raw[i];
      if (entry && typeof entry === 'object' && !Array.isArray(entry)) {
        out[String(i + 1)] = entry as ResolvedListLevel;
      }
    }
    return Object.keys(out).length > 0 ? out : undefined;
  }
  return undefined;
};

const isCompatibleListLevelStyle = (
  type: 'bulleted' | 'numbered' | 'task',
  style: string | undefined
): style is string => {
  if (!style) return false;
  if (type === 'numbered') return !BULLET_ONLY_LIST_STYLES.has(style);
  if (type === 'bulleted') return !NUMBERED_ONLY_LIST_STYLES.has(style);
  return false;
};

const isCompatibleListLevelLabel = (
  type: 'bulleted' | 'numbered' | 'task',
  label: string | undefined
): label is string => {
  if (typeof label !== 'string' || label.length === 0) return false;
  if (type === 'numbered') return LIST_LEVEL_PLACEHOLDER_RE.test(label);
  if (type === 'bulleted') return !LIST_LEVEL_PLACEHOLDER_RE.test(label);
  return false;
};

const formatAlphaListOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0) return String(ordinal);
  let remaining = ordinal;
  let result = '';
  while (remaining > 0) {
    remaining -= 1;
    result = String.fromCodePoint(97 + (remaining % 26)) + result;
    remaining = Math.floor(remaining / 26);
  }
  return result;
};

const formatRomanListOrdinal = (ordinal: number): string => {
  if (!Number.isSafeInteger(ordinal) || ordinal <= 0 || ordinal >= 4000) {
    return String(ordinal);
  }
  let remaining = ordinal;
  let result = '';
  for (const [value, numeral] of LIST_ROMAN_NUMERALS) {
    while (remaining >= value) {
      result += numeral;
      remaining -= value;
    }
  }
  return result;
};

const formatListOrdinalValue = (
  ordinal: number,
  style: string | undefined = 'decimal'
): string => {
  switch (style) {
    case 'decimal-leading-zero': {
      return ordinal >= 0 && ordinal < 10 ? `0${ordinal}` : String(ordinal);
    }
    case 'lower-alpha':
    case 'lower-alpha-bracket-end': {
      return formatAlphaListOrdinal(ordinal);
    }
    case 'upper-alpha':
    case 'upper-alpha-bracket-end': {
      return formatAlphaListOrdinal(ordinal).toUpperCase();
    }
    case 'lower-roman': {
      return formatRomanListOrdinal(ordinal);
    }
    case 'upper-roman': {
      return formatRomanListOrdinal(ordinal).toUpperCase();
    }
    default: {
      return String(ordinal);
    }
  }
};

const formatCssMarkerString = (label: string): string => {
  const withSpace = /\s$/.test(label) ? label : `${label} `;
  const escaped = withSpace.replaceAll('\\', '\\\\').replaceAll('"', '\\"');
  return `"${escaped}"`;
};

const normalizeElementListKind = (
  el: ElementNode
): 'bulleted' | 'numbered' | 'task' | undefined => {
  const rawType =
    typeof el.listType === 'string'
      ? el.listType
      : typeof el.listStyleType === 'string'
        ? el.listStyleType
        : typeof el.listStyle === 'string'
          ? el.listStyle
          : undefined;
  if (!rawType && el.type !== 'list') return undefined;
  if (rawType === 'task' || rawType === 'todo' || el.checked !== undefined) {
    return 'task';
  }
  if (
    rawType === 'numbered' ||
    rawType === 'decimal' ||
    rawType === 'decimal-leading-zero' ||
    rawType === 'lower-alpha' ||
    rawType === 'upper-alpha' ||
    rawType === 'lower-roman' ||
    rawType === 'upper-roman'
  ) {
    return 'numbered';
  }
  return 'bulleted';
};

const resolveExplicitListStyle = (el: ElementNode): string | undefined => {
  if (typeof el.listStyle === 'string' && el.listStyle.length > 0) {
    return el.listStyle;
  }
  if (
    typeof el.listStyleType === 'string' &&
    el.listStyleType.length > 0 &&
    el.listStyleType !== 'bulleted' &&
    el.listStyleType !== 'numbered' &&
    el.listStyleType !== 'task' &&
    el.listStyleType !== 'todo'
  ) {
    return el.listStyleType;
  }
  return undefined;
};

const buildMarkerFromOrdinal = (
  el: ElementNode,
  kind: 'bulleted' | 'numbered' | 'task',
  ordinal: number | undefined,
  ancestors: ReadonlyMap<
    number,
    { readonly element: ElementNode; readonly ordinal: number }
  >
): ResolvedListMarker => {
  if (kind === 'task') {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style: 'none',
      type: 'task',
    };
  }
  const depth =
    typeof el.indent === 'number' && el.indent > 0 ? Math.floor(el.indent) : 1;
  const levels = readListLevelsObj(el.listLevels);
  const levelRule = levels?.[String(depth)];
  const explicitStyle = resolveExplicitListStyle(el);
  const levelStyle = isCompatibleListLevelStyle(kind, levelRule?.style)
    ? levelRule.style
    : undefined;
  const defaultStyle = kind === 'numbered' ? 'decimal' : 'disc';
  const style = explicitStyle ?? levelStyle ?? defaultStyle;

  if (kind === 'bulleted') {
    const customLabel =
      explicitStyle === undefined &&
      isCompatibleListLevelLabel('bulleted', levelRule?.label)
        ? levelRule.label
        : undefined;
    return {
      cssStyle:
        customLabel !== undefined ? formatCssMarkerString(customLabel) : style,
      label: customLabel,
      ordinal: undefined,
      style,
      type: 'bulleted',
    };
  }

  if (ordinal === undefined) {
    return {
      cssStyle: 'none',
      label: undefined,
      ordinal: undefined,
      style,
      type: 'numbered',
    };
  }

  const isOutlinePreset =
    explicitStyle === 'decimal-outline' ||
    el.listStyle === 'decimal-outline' ||
    el.listStyleType === 'decimal-outline';
  const effectiveStyle = isOutlinePreset ? 'decimal' : style;
  const template =
    levelRule?.label ??
    (isOutlinePreset && depth >= 2
      ? `${Array.from({ length: depth }, (_, i) => `%${i + 1}`).join('.')}.`
      : undefined);
  const hasCustomTemplate =
    isCompatibleListLevelLabel('numbered', template) &&
    template !== `%${depth}.`;
  const label = hasCustomTemplate
    ? template.replaceAll(/%([1-9]\d*)/g, (_m, rawDepth: string) => {
        const refDepth = Number(rawDepth);
        if (refDepth === depth) {
          return formatListOrdinalValue(ordinal, effectiveStyle);
        }
        const anc = ancestors.get(refDepth);
        const refOrdinal = anc?.ordinal ?? levels?.[rawDepth]?.start ?? 1;
        const ancExplicit = anc
          ? resolveExplicitListStyle(anc.element)
          : undefined;
        const rawRefStyle = levels?.[rawDepth]?.style;
        const refLevelStyle = isCompatibleListLevelStyle(
          'numbered',
          rawRefStyle
        )
          ? rawRefStyle
          : undefined;
        const refStyle =
          ancExplicit === 'decimal-outline'
            ? 'decimal'
            : (ancExplicit ?? refLevelStyle ?? 'decimal');
        return formatListOrdinalValue(refOrdinal, refStyle);
      })
    : undefined;

  return {
    cssStyle:
      label !== undefined ? formatCssMarkerString(label) : effectiveStyle,
    label,
    ordinal,
    style: effectiveStyle,
    type: 'numbered',
  };
};

const listMarkerCache = new WeakMap<
  readonly Descendant[],
  Map<ElementNode, ResolvedListMarker>
>();

const isStruckListElement = (el: ElementNode): boolean => {
  const raw = (el as Readonly<Record<string, unknown>>).authored;
  if (
    Array.isArray(raw) &&
    raw.some(
      (mark) =>
        Boolean(mark) &&
        typeof mark === 'object' &&
        (mark as Readonly<Record<string, unknown>>).kind === 'delete'
    )
  ) {
    return true;
  }
  return false;
};

const computeDocumentListMarkers = (
  children: readonly Descendant[]
): Map<ElementNode, ResolvedListMarker> => {
  const cached = listMarkerCache.get(children);
  if (cached) return cached;

  interface ListDocEntry {
    readonly deleted: boolean;
    readonly element: ElementNode;
    readonly id: string;
    readonly kind: 'bulleted' | 'numbered' | 'task';
    readonly level: number;
    readonly levels: ResolvedListLevels | undefined;
    readonly restart: number | undefined;
    readonly start: number | undefined;
  }

  const byListId = new Map<string, ListDocEntry[]>();
  const visit = (nodes: readonly Descendant[]): void => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const kind = normalizeElementListKind(n);
      if (kind) {
        const id = typeof n.listId === 'string' ? n.listId : '';
        const level =
          typeof n.indent === 'number' && n.indent > 0
            ? Math.floor(n.indent)
            : 1;
        const entry: ListDocEntry = {
          deleted: isStruckListElement(n),
          element: n,
          id,
          kind,
          level,
          levels: readListLevelsObj(n.listLevels),
          restart: isSafeListOrdinal(n.listRestart) ? n.listRestart : undefined,
          start: isSafeListOrdinal(n.listStart) ? n.listStart : undefined,
        };
        const bucket = byListId.get(id);
        if (bucket) bucket.push(entry);
        else byListId.set(id, [entry]);
      }
      if (n.children.length > 0) visit(n.children);
    }
  };
  visit(children);

  const markerMap = new Map<ElementNode, ResolvedListMarker>();
  for (const entries of byListId.values()) {
    const lastNumbered = new Map<number, number>();
    const ancestors: Array<{ readonly index: number; readonly level: number }> =
      [];
    const ordinals = new Array<number | undefined>(entries.length);

    for (let i = 0; i < entries.length; i += 1) {
      const entry = entries[i];
      let ordinal: number | undefined;
      if (entry.kind === 'numbered' && !entry.deleted) {
        const restartAfter = entry.levels?.[String(entry.level)]?.restartAfter;
        const limit =
          restartAfter === 0
            ? Number.NEGATIVE_INFINITY
            : Math.min(entry.level - 1, restartAfter ?? entry.level - 1);
        let latestCloser = -1;
        for (let a = ancestors.length - 1; a >= 0; a -= 1) {
          if (ancestors[a].level <= limit) {
            latestCloser = ancestors[a].index;
            break;
          }
        }
        const prevIdx = lastNumbered.get(entry.level);
        const continued =
          prevIdx !== undefined && latestCloser < prevIdx
            ? ordinals[prevIdx]
            : undefined;
        ordinal =
          entry.restart ??
          (continued === undefined
            ? (entry.start ?? entry.levels?.[String(entry.level)]?.start ?? 1)
            : continued + 1);
        ordinals[i] = ordinal;
        lastNumbered.set(entry.level, i);
      } else {
        ordinals[i] = undefined;
      }

      const activeAncestors = new Map<
        number,
        { readonly element: ElementNode; readonly ordinal: number }
      >();
      for (const a of ancestors) {
        if (a.level < entry.level) {
          const ancOrd = ordinals[a.index];
          if (ancOrd !== undefined) {
            activeAncestors.set(a.level, {
              element: entries[a.index].element,
              ordinal: ancOrd,
            });
          }
        }
      }

      markerMap.set(
        entry.element,
        buildMarkerFromOrdinal(
          entry.element,
          entry.kind,
          ordinal,
          activeAncestors
        )
      );

      if (!entry.deleted) {
        while (ancestors.length > 0) {
          const top = ancestors.at(-1);
          if (!top || top.level < entry.level) break;
          ancestors.pop();
        }
        ancestors.push({ index: i, level: entry.level });
      }
    }
  }

  listMarkerCache.set(children, markerMap);
  return markerMap;
};

let parsedHtmlListIdSeq = 0;

type HtmlAstNode =
  | { readonly kind: 'text'; readonly text: string }
  | {
      readonly attrs: Record<string, string>;
      readonly children: HtmlAstNode[];
      readonly kind: 'element';
      readonly tag: string;
    };

const HTML_MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

const parseHtmlToAst = (html: string): HtmlAstNode[] => {
  const root: HtmlAstNode & { kind: 'element' } = {
    attrs: {},
    children: [],
    kind: 'element',
    tag: '__root__',
  };
  const stack: Array<HtmlAstNode & { kind: 'element' }> = [root];

  scanHtmlTokens(html, {
    onTag: (tag, rawAttrs, isClose, isSelfClose) => {
      if (isClose) {
        for (let i = stack.length - 1; i >= 1; i -= 1) {
          if (stack[i].tag === tag) {
            stack.length = i;
            break;
          }
        }
        return;
      }
      if (
        (tag === 'p' && stack.at(-1)?.tag === 'p') ||
        (tag === 'li' && stack.at(-1)?.tag === 'li') ||
        ((tag === 'td' || tag === 'th') &&
          (stack.at(-1)?.tag === 'td' || stack.at(-1)?.tag === 'th')) ||
        (tag === 'tr' && stack.at(-1)?.tag === 'tr')
      ) {
        stack.pop();
      }
      const el: HtmlAstNode & { kind: 'element' } = {
        attrs: rawAttrs.length > 0 ? parseHtmlAttrs(rawAttrs) : {},
        children: [],
        kind: 'element',
        tag,
      };
      stack.at(-1)?.children.push(el);
      if (!isSelfClose && !VOID_HTML_TAGS.has(tag) && stack.length < 256) {
        stack.push(el);
      }
    },
    onText: (raw) => {
      const text = decodeHtmlEntities(raw);
      if (text.length === 0) return;
      stack.at(-1)?.children.push({ kind: 'text', text });
    },
    skipRawTags: AST_SKIP_RAW_TAGS,
    voidTags: VOID_HTML_TAGS,
  });

  return root.children;
};

const AST_SKIP_RAW_TAGS: ReadonlySet<string> = new Set(
  [...RAW_SKIP_HTML_TAGS].filter((t) => t !== 'iframe')
);

const SAFE_HTML_LINK_TARGETS: ReadonlySet<string> = new Set([
  '_blank',
  '_parent',
  '_self',
  '_top',
]);

interface BaseHtmlCodecDescriptor {
  readonly __isMark?: boolean;
  readonly __key?: string;
  readonly decode?: (ctx: Record<string, unknown>) => unknown;
  readonly deserialize?: (input: unknown, ctx?: unknown) => unknown;
  readonly match?:
    | ReadonlyArray<Record<string, unknown>>
    | Record<string, unknown>;
  readonly tag?: string;
}

const parseHtmlStyleDeclarations = (
  style: string | undefined
): Record<string, string> => {
  const map: Record<string, string> = {};
  if (!style) return map;
  for (const decl of style.split(';')) {
    const colon = decl.indexOf(':');
    if (colon <= 0) continue;
    const prop = decl.slice(0, colon).trim().toLowerCase();
    const val = decl.slice(colon + 1).trim();
    if (prop && val) map[prop] = val;
  }
  return map;
};

const parseCssPxNumber = (raw: string | undefined): number | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  const pxMatch = /^(-?\d+(?:\.\d+)?)px$/i.exec(trimmed);
  if (pxMatch) {
    const n = Number(pxMatch[1]);
    return Number.isFinite(n) ? n : undefined;
  }
  if (/^-?\d+(?:\.\d+)?$/.test(trimmed)) {
    const n = Number(trimmed);
    return Number.isFinite(n) ? n : undefined;
  }
  return undefined;
};

const parseCssWidthValue = (
  raw: string | undefined
): number | string | undefined => {
  if (!raw) return undefined;
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const px = parseCssPxNumber(trimmed);
  if (px !== undefined && px > 0) return px;
  if (/^\d+(?:\.\d+)?(?:%|em|rem|vw|vh)$/i.test(trimmed)) return trimmed;
  return undefined;
};

const parseSafePositiveNumber = (
  raw: string | undefined
): number | undefined => {
  if (!raw || !raw.trim()) return undefined;
  const n = Number(raw.trim());
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const createSyntheticHtmlAstElement = (
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): Record<string, unknown> => {
  const styleProxy: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    styleProxy[k] = v;
    const camel = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    styleProxy[camel] = v;
  }
  return {
    attributes: attrs,
    getAttribute: (name: string) => {
      const lower = name.toLowerCase();
      return Object.hasOwn(attrs, lower) ? attrs[lower] : null;
    },
    hasAttribute: (name: string) => Object.hasOwn(attrs, name.toLowerCase()),
    nodeName: tag.toUpperCase(),
    style: styleProxy,
    tagName: tag.toUpperCase(),
  };
};

const matchesHtmlCodecRule = (
  rule: Record<string, unknown>,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (typeof rule.tag === 'string' && rule.tag.toLowerCase() !== tag) {
    return false;
  }
  if (
    Array.isArray(rule.tags) &&
    !rule.tags.some((t) => typeof t === 'string' && t.toLowerCase() === tag)
  ) {
    return false;
  }
  if (
    Array.isArray(rule.nodeNames) &&
    !rule.nodeNames.some(
      (n) => typeof n === 'string' && n.toLowerCase() === tag
    )
  ) {
    return false;
  }
  if (
    rule.attributes &&
    typeof rule.attributes === 'object' &&
    !Array.isArray(rule.attributes)
  ) {
    for (const [attrKey, expected] of Object.entries(
      rule.attributes as Record<string, unknown>
    )) {
      const lower = attrKey.toLowerCase();
      const has = Object.hasOwn(attrs, lower);
      if (expected === true) {
        if (!has) return false;
      } else if (expected === false) {
        if (has) return false;
      } else if (typeof expected === 'string') {
        if (!has || attrs[lower] !== expected) return false;
      } else if (expected instanceof RegExp) {
        if (!has || !expected.test(attrs[lower])) return false;
      } else if (
        Array.isArray(expected) &&
        (!has || !expected.includes(attrs[lower]))
      ) {
        return false;
      }
    }
  }
  const styleRule = rule.styles ?? rule.style;
  if (styleRule && typeof styleRule === 'object' && !Array.isArray(styleRule)) {
    for (const [propKey, expected] of Object.entries(
      styleRule as Record<string, unknown>
    )) {
      const cssProp = propKey
        .replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)
        .toLowerCase();
      const val = styleMap[cssProp];
      if (expected === true) {
        if (!val) return false;
      } else if (expected === false) {
        if (val) return false;
      } else if (typeof expected === 'string') {
        if (val !== expected) return false;
      } else if (expected instanceof RegExp && (!val || !expected.test(val))) {
        return false;
      }
    }
  }
  if (Array.isArray(rule.classes) && rule.classes.length > 0) {
    const classSet = new Set((attrs.class ?? '').split(/\s+/).filter(Boolean));
    for (const cls of rule.classes) {
      if (typeof cls === 'string' && !classSet.has(cls)) return false;
    }
  }
  return true;
};

const matchesBaseHtmlCodec = (
  codec: BaseHtmlCodecDescriptor,
  tag: string,
  attrs: Readonly<Record<string, string>>,
  styleMap: Readonly<Record<string, string>>
): boolean => {
  if (Array.isArray(codec.match)) {
    return codec.match.some(
      (rule) =>
        Boolean(rule) &&
        typeof rule === 'object' &&
        matchesHtmlCodecRule(rule, tag, attrs, styleMap)
    );
  }
  if (codec.match && typeof codec.match === 'object') {
    return matchesHtmlCodecRule(
      codec.match as Record<string, unknown>,
      tag,
      attrs,
      styleMap
    );
  }
  if (typeof codec.tag === 'string') {
    return codec.tag.toLowerCase() === tag;
  }
  return false;
};

const sanitizeImageHtmlSrc = (raw: string | undefined): string | null => {
  const trimmed = typeof raw === 'string' ? raw.trim() : '';
  if (!trimmed) return null;
  return (
    sanitizeUrl(trimmed) ??
    (/^data:image\/(?:png|jpe?g|gif|webp|avif|bmp)(?:;[^,]*)?,/i.test(trimmed)
      ? trimmed
      : null)
  );
};

const findFirstAstElementByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string
): (HtmlAstNode & { kind: 'element' }) | null => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) return n;
    const nested = findFirstAstElementByTag(n.children, tag);
    if (nested) return nested;
  }
  return null;
};

const collectAstElementsByTag = (
  nodes: readonly HtmlAstNode[],
  tag: string,
  out: Array<HtmlAstNode & { kind: 'element' }> = []
): Array<HtmlAstNode & { kind: 'element' }> => {
  for (const n of nodes) {
    if (n.kind !== 'element') continue;
    if (n.tag === tag) out.push(n);
    collectAstElementsByTag(n.children, tag, out);
  }
  return out;
};

const ensureTrailingCodeNewlines = (
  children: Descendant[],
  expectedTrailing: number
): Descendant[] => {
  if (expectedTrailing <= 0) return children;
  const fullText = children
    .map((c) => (isTextNode(c) ? c.text : getPlainText([c])))
    .join('');
  let actual = 0;
  for (let i = fullText.length - 1; i >= 0 && fullText[i] === '\n'; i -= 1) {
    actual += 1;
  }
  const missing = expectedTrailing - actual;
  if (missing <= 0) return children;
  const pad = '\n'.repeat(missing);
  const last = children.at(-1);
  if (last && isTextNode(last)) {
    const next = children.slice();
    next[next.length - 1] = { ...last, text: last.text + pad };
    return next;
  }
  return [...children, { text: pad }];
};

const isWhitespaceAst = (n: HtmlAstNode): boolean =>
  n.kind === 'text' && /^\s+$/.test(n.text);

const isTodoCheckboxAst = (n: HtmlAstNode): boolean => {
  if (n.kind !== 'element') return false;
  if (n.tag === 'button' && n.attrs.role === 'checkbox') return true;
  if (n.tag === 'input' && n.attrs.type === 'checkbox') return true;
  if (n.tag === 'div' || n.tag === 'span') {
    const nonWs = n.children.filter((c) => !isWhitespaceAst(c));
    return nonWs.length === 1 && isTodoCheckboxAst(nonWs[0]);
  }
  return false;
};

const parseSafeIntAttr = (raw: string | undefined): number | undefined => {
  if (raw === undefined || raw.trim() === '') return undefined;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : undefined;
};

const decodeListAwareHtml = (
  html: string,
  editor: Editor,
  parseOptions?: Record<string, unknown>
): readonly Descendant[] => {
  const schemaNodes = editor.kit.schema.nodes;
  const useHeadingLevel = schemaNodes.has('heading') && !schemaNodes.has('h1');
  const useTableCell =
    (schemaNodes.has('tableCell') || schemaNodes.has('table')) &&
    !schemaNodes.has('td');
  const useTableRow =
    (schemaNodes.has('tableRow') || schemaNodes.has('table')) &&
    !schemaNodes.has('tr');
  const useImageName = schemaNodes.has('image') && !schemaNodes.has('img');

  const adaptFallback = (nodes: readonly Descendant[]): Descendant[] =>
    nodes.map((node) => {
      if (!isElementNode(node)) return node;
      const children = adaptFallback(node.children);
      if (useHeadingLevel && /^h[1-6]$/.test(node.type)) {
        return {
          ...node,
          children,
          level: Number(node.type.slice(1)),
          type: 'heading',
        };
      }
      if (useTableCell && (node.type === 'td' || node.type === 'th')) {
        return {
          ...node,
          children,
          ...(node.type === 'th' ? { header: true } : {}),
          type: 'tableCell',
        };
      }
      if (useTableRow && node.type === 'tr') {
        return { ...node, children, type: 'tableRow' };
      }
      if (useImageName && node.type === 'img') {
        return { ...node, children, type: 'image' };
      }
      return children === node.children ? node : { ...node, children };
    });

  const htmlCodecs = editor.kit.codecs.get('html');
  const knownMarkKeys = new Set<string>(editor.kit.pluginsByKey.keys());
  const markCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  const elementCodecs: Array<readonly [string, BaseHtmlCodecDescriptor]> = [];
  if (htmlCodecs) {
    for (const [k, raw] of htmlCodecs) {
      knownMarkKeys.add(k);
      if (!raw || typeof raw !== 'object') continue;
      const desc = raw as BaseHtmlCodecDescriptor;
      if (
        typeof desc.decode !== 'function' &&
        typeof desc.deserialize !== 'function'
      ) {
        continue;
      }
      if (desc.__isMark) {
        markCodecs.push([desc.__key ?? k, desc]);
      } else {
        elementCodecs.push([desc.__key ?? k, desc]);
      }
    }
  }

  if (
    !html ||
    (!html.includes('<ul') &&
      !html.includes('<ol') &&
      !html.includes('<li') &&
      !html.includes('<table') &&
      !html.includes('data-editor-html-list-') &&
      !html.includes('data-editor-html-indent') &&
      !html.includes('data-editor-html-checked') &&
      !html.includes('data-editor-html-media-') &&
      !html.includes('data-editor-html-language') &&
      !html.includes('data-editor-html-code-trailing-newlines') &&
      !html.includes('data-indent') &&
      !html.includes('text-align') &&
      !html.includes('line-height') &&
      !html.includes('margin-inline-start') &&
      !html.includes('editor-image') &&
      !html.includes('editor-media-embed') &&
      !html.includes('<colgroup') &&
      !html.includes('<figure'))
  ) {
    const editorPlugins = editor.kit.pluginsOrdered.map((entry) => {
      let pluginState: unknown;
      try {
        const pluginLookup = (
          editor as {
            readonly plugin?: (handle: unknown) => {
              readonly store?: { readonly get?: () => unknown };
            };
          }
        ).plugin;
        pluginState = pluginLookup?.(entry.handle)?.store?.get?.();
      } catch {
        pluginState = undefined;
      }
      return {
        handle: entry.handle,
        options: entry.options,
        ...(pluginState !== undefined ? { pluginState } : {}),
      };
    });
    const parsed = _parseHtmlWithCodecs(html, {
      ...parseOptions,
      plugins: editorPlugins,
    });
    if (parsed.ok) {
      return adaptFallback(parsed.document.children);
    }
    return adaptFallback(
      compileHtmlToNodes(html, { htmlCodecs, knownMarkKeys })
    );
  }

  const hasAlignPlugin =
    knownMarkKeys.has('textAlign') || knownMarkKeys.has('align');
  const hasLineHeightPlugin = knownMarkKeys.has('lineHeight');
  const hasIndentPlugin = knownMarkKeys.has('indent');
  const indentPluginOpts = editor.kit?.pluginsByKey?.get('indent')?.options as
    | {
        readonly initialState?: { readonly offset?: unknown };
        readonly offset?: unknown;
      }
    | undefined;
  const indentOffset =
    typeof indentPluginOpts?.offset === 'number' && indentPluginOpts.offset > 0
      ? indentPluginOpts.offset
      : typeof indentPluginOpts?.initialState?.offset === 'number' &&
          indentPluginOpts.initialState.offset > 0
        ? indentPluginOpts.initialState.offset
        : 24;
  const validTextAligns = new Set([
    'center',
    'end',
    'justify',
    'left',
    'right',
    'start',
  ]);
  const extractBlockStyleProps = (
    el: HtmlAstNode & { kind: 'element' },
    includeIndent = true
  ): Record<string, unknown> => {
    const out: Record<string, unknown> = {};
    const styleMap = parseHtmlStyleDeclarations(el.attrs.style);
    if (hasAlignPlugin) {
      const rawAlign = styleMap['text-align']?.trim().toLowerCase();
      if (rawAlign && validTextAligns.has(rawAlign)) {
        out.textAlign = rawAlign;
      }
    }
    if (hasLineHeightPlugin) {
      const rawLh = styleMap['line-height']?.trim();
      if (rawLh && /^\d+(?:\.\d+)?$/.test(rawLh)) {
        const parsedLh = Number(rawLh);
        if (Number.isFinite(parsedLh) && parsedLh > 0) {
          out.lineHeight = parsedLh;
        }
      }
    }
    if (includeIndent && hasIndentPlugin) {
      const dataIndent = parseSafeIntAttr(el.attrs['data-indent']);
      if (dataIndent !== undefined && dataIndent > 0) {
        out.indent = dataIndent;
      } else {
        const marginStartPx = parseCssPxNumber(styleMap['margin-inline-start']);
        if (marginStartPx !== undefined && marginStartPx > 0) {
          const level = Math.round(marginStartPx / indentOffset);
          if (level > 0) out.indent = level;
        }
      }
    }
    return out;
  };

  const ast = parseHtmlToAst(html);
  const remappedListIds = new Map<string, string>();
  const resolveListId = (
    rawId: string | undefined,
    fallbackId: string
  ): string => {
    if (typeof rawId === 'string' && rawId.length > 0) {
      let mapped = remappedListIds.get(rawId);
      if (!mapped) {
        parsedHtmlListIdSeq += 1;
        mapped = `list_${parsedHtmlListIdSeq}`;
        remappedListIds.set(rawId, mapped);
      }
      return mapped;
    }
    return fallbackId;
  };

  const applyInlineStyleMarks = (
    base: Record<string, unknown>,
    style: string | undefined
  ): Record<string, unknown> => {
    if (!style) return base;
    const extra: Record<string, unknown> = { ...base };
    if (/font-weight\s*:\s*(?:bold|[6-9]\d\d)/i.test(style)) extra.bold = true;
    if (/font-style\s*:\s*italic/i.test(style)) extra.italic = true;
    if (/text-decoration[^;]*underline/i.test(style)) extra.underline = true;
    if (/text-decoration[^;]*line-through/i.test(style)) {
      extra.strikethrough = true;
    }
    const styleMap = parseHtmlStyleDeclarations(style);
    if (knownMarkKeys.has('fontSize') && styleMap['font-size']) {
      extra.fontSize = styleMap['font-size'];
    }
    if (knownMarkKeys.has('color') && styleMap.color) {
      extra.color = styleMap.color;
    }
    if (knownMarkKeys.has('backgroundColor') && styleMap['background-color']) {
      extra.backgroundColor = styleMap['background-color'];
    }
    if (knownMarkKeys.has('fontFamily') && styleMap['font-family']) {
      extra.fontFamily = styleMap['font-family'];
    }
    return extra;
  };

  const decodeMatchedMarkCodecs = (
    n: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> | null => {
    if (markCodecs.length === 0) return null;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    let synthEl: Record<string, unknown> | null = null;
    let decodedMarks: Record<string, unknown> | null = null;
    for (const [markKey, codec] of markCodecs) {
      if (!matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)) continue;
      synthEl ??= createSyntheticHtmlAstElement(n.tag, n.attrs, styleMap);
      let decoded: unknown;
      try {
        decoded = codec.decode
          ? codec.decode({ element: synthEl, html, tag: n.tag })
          : codec.deserialize?.(synthEl, { html, tag: n.tag });
      } catch {
        decoded = undefined;
      }
      if (decoded !== undefined && decoded !== null && decoded !== false) {
        decodedMarks ??= {};
        decodedMarks[markKey] = decoded;
      }
    }
    return decodedMarks;
  };

  const matchesAnyMarkCodec = (
    n: HtmlAstNode & { kind: 'element' }
  ): boolean => {
    if (markCodecs.length === 0) return false;
    const styleMap = parseHtmlStyleDeclarations(n.attrs.style);
    return markCodecs.some(([, codec]) =>
      matchesBaseHtmlCodec(codec, n.tag, n.attrs, styleMap)
    );
  };

  const decodeInline = (
    nodes: readonly HtmlAstNode[],
    marks: Record<string, unknown>,
    inCodeBlock = false
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const n of nodes) {
      if (n.kind === 'text') {
        const text = inCodeBlock
          ? n.text
          : n.text.replace(/\s*[\r\n]\s*/g, ' ');
        if (text.length > 0) out.push({ ...marks, text });
        continue;
      }
      if (isTodoCheckboxAst(n)) continue;
      if (n.tag === 'iframe') continue;
      if (n.tag === 'br') {
        out.push({ ...marks, text: '\n' });
        continue;
      }
      const codecMarks = decodeMatchedMarkCodecs(n);
      if (codecMarks) {
        const nextMarks =
          n.tag === 'span'
            ? applyInlineStyleMarks({ ...marks, ...codecMarks }, n.attrs.style)
            : { ...marks, ...codecMarks };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'a') {
        const href = n.attrs.href ? sanitizeUrl(n.attrs.href) : null;
        const safeTarget =
          typeof n.attrs.target === 'string' &&
          SAFE_HTML_LINK_TARGETS.has(n.attrs.target)
            ? n.attrs.target
            : undefined;
        const inner = decodeInline(n.children, marks, inCodeBlock);
        out.push({
          children: inner.length > 0 ? inner : [{ text: '' }],
          ...(safeTarget ? { target: safeTarget } : {}),
          type: 'link',
          ...(href ? { url: href } : {}),
        });
        continue;
      }
      if (n.tag === 'code' && inCodeBlock) {
        out.push(...decodeInline(n.children, marks, true));
        continue;
      }
      if (Object.hasOwn(HTML_MARK_TAGS, n.tag)) {
        const m = HTML_MARK_TAGS[n.tag];
        const nextMarks =
          n.tag === 'b' &&
          n.attrs.style &&
          /font-weight\s*:\s*(?:normal|[1-4]\d\d)\b/i.test(n.attrs.style)
            ? marks
            : { ...marks, [m]: true as const };
        out.push(...decodeInline(n.children, nextMarks, inCodeBlock));
        continue;
      }
      if (n.tag === 'span') {
        const extra = applyInlineStyleMarks(marks, n.attrs.style);
        out.push(...decodeInline(n.children, extra, inCodeBlock));
        continue;
      }
      if (n.tag === 'img') {
        const src = sanitizeImageHtmlSrc(n.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(n.attrs.width);
          const heightNum = parseSafePositiveNumber(n.attrs.height);
          out.push({
            ...(n.attrs.alt ? { alt: n.attrs.alt } : {}),
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: useImageName ? 'image' : 'img',
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
        continue;
      }
      out.push(...decodeInline(n.children, marks, inCodeBlock));
    }
    return out;
  };

  const extractListProps = (
    listEl: HtmlAstNode & { kind: 'element' },
    liEl: HtmlAstNode & { kind: 'element' },
    depth: number,
    isFirstInList: boolean,
    containerFallbackId: string
  ): Record<string, unknown> => {
    const rawListId =
      liEl.attrs['data-editor-html-list-id'] ||
      listEl.attrs['data-editor-html-list-id'] ||
      undefined;
    const listId = resolveListId(rawListId, containerFallbackId);
    const hasEditorMarkers =
      Object.hasOwn(listEl.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-list-type') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-checked') ||
      Object.hasOwn(liEl.attrs, 'data-editor-html-indent');

    const rawChecked = liEl.attrs['data-editor-html-checked'];
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawListType = liEl.attrs['data-editor-html-list-type'];
    const listType: 'bulleted' | 'numbered' | 'task' =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : checked !== undefined
          ? 'task'
          : listEl.tag === 'ol'
            ? 'numbered'
            : 'bulleted';
    const parsedIndent = parseSafeIntAttr(
      liEl.attrs['data-editor-html-indent']
    );
    const ariaLevel = !hasEditorMarkers
      ? parseSafeIntAttr(liEl.attrs['aria-level'])
      : undefined;
    const indent =
      parsedIndent !== undefined && parsedIndent > 0
        ? parsedIndent
        : ariaLevel !== undefined && ariaLevel > 0
          ? ariaLevel
          : depth;
    const explicitStart = parseSafeIntAttr(
      liEl.attrs['data-editor-html-list-start']
    );
    const olStart =
      !hasEditorMarkers && isFirstInList && listEl.tag === 'ol'
        ? parseSafeIntAttr(listEl.attrs.start)
        : undefined;
    const listStart = explicitStart ?? (olStart !== 1 ? olStart : undefined);
    const listRestart = parseSafeIntAttr(
      liEl.attrs['data-editor-html-list-restart']
    );
    const rawLevels =
      liEl.attrs['data-editor-html-list-levels'] ??
      listEl.attrs['data-editor-html-list-levels'];
    let listLevels: ResolvedListLevels | undefined;
    if (rawLevels) {
      try {
        const parsed = JSON.parse(rawLevels);
        if (isPlainListLevels(parsed)) listLevels = parsed;
      } catch {
        // Ignore invalid listLevels JSON
      }
    }
    const rawStyleAttr = liEl.attrs['data-editor-html-list-style'];
    const liStyleMap = parseHtmlStyleDeclarations(liEl.attrs.style);
    const cssListStyle =
      !hasEditorMarkers && !rawStyleAttr
        ? liStyleMap['list-style-type']?.trim().toLowerCase()
        : undefined;
    const normalizedCssListStyle =
      cssListStyle &&
      cssListStyle !== 'none' &&
      !(listType === 'bulleted' && cssListStyle === 'disc') &&
      !(listType === 'numbered' && cssListStyle === 'decimal')
        ? cssListStyle
        : undefined;
    const listStyle =
      listType !== 'task'
        ? typeof rawStyleAttr === 'string' && rawStyleAttr.length > 0
          ? rawStyleAttr
          : normalizedCssListStyle
        : undefined;

    return {
      ...(checked !== undefined ? { checked } : {}),
      indent,
      listId,
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      listType,
    };
  };

  const extractBlockListProps = (
    el: HtmlAstNode & { kind: 'element' }
  ): Record<string, unknown> | null => {
    const hasListMarkerAttr =
      Object.hasOwn(el.attrs, 'data-editor-html-list-type') ||
      Object.hasOwn(el.attrs, 'data-editor-html-checked') ||
      Object.hasOwn(el.attrs, 'data-editor-html-indent') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-id') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-style') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-start') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-restart') ||
      Object.hasOwn(el.attrs, 'data-editor-html-list-levels');
    if (!hasListMarkerAttr) return null;

    const rawChecked = el.attrs['data-editor-html-checked'];
    const checked =
      rawChecked === 'true' ? true : rawChecked === 'false' ? false : undefined;
    const rawListType = el.attrs['data-editor-html-list-type'];
    const listType: 'bulleted' | 'numbered' | 'task' | undefined =
      rawListType === 'bulleted' ||
      rawListType === 'numbered' ||
      rawListType === 'task'
        ? rawListType
        : checked !== undefined
          ? 'task'
          : undefined;
    const parsedIndent = parseSafeIntAttr(el.attrs['data-editor-html-indent']);
    const indent =
      parsedIndent !== undefined && parsedIndent > 0
        ? parsedIndent
        : listType !== undefined
          ? 1
          : undefined;
    const rawListId = el.attrs['data-editor-html-list-id'];
    let listId: string | undefined;
    if (typeof rawListId === 'string' && rawListId.length > 0) {
      parsedHtmlListIdSeq += 1;
      listId = resolveListId(rawListId, `list_${parsedHtmlListIdSeq}`);
    }
    const listStart = parseSafeIntAttr(el.attrs['data-editor-html-list-start']);
    const listRestart = parseSafeIntAttr(
      el.attrs['data-editor-html-list-restart']
    );
    const rawLevels = el.attrs['data-editor-html-list-levels'];
    let listLevels: ResolvedListLevels | undefined;
    if (rawLevels) {
      try {
        const parsed = JSON.parse(rawLevels);
        if (isPlainListLevels(parsed)) listLevels = parsed;
      } catch {
        // Ignore invalid listLevels JSON
      }
    }
    const rawStyleAttr = el.attrs['data-editor-html-list-style'];
    const listStyle =
      listType !== 'task' &&
      typeof rawStyleAttr === 'string' &&
      rawStyleAttr.length > 0
        ? rawStyleAttr
        : undefined;

    const out: Record<string, unknown> = {
      ...(checked !== undefined ? { checked } : {}),
      ...(indent !== undefined ? { indent } : {}),
      ...(listId !== undefined ? { listId } : {}),
      ...(listLevels !== undefined ? { listLevels } : {}),
      ...(listRestart !== undefined ? { listRestart } : {}),
      ...(listStart !== undefined ? { listStart } : {}),
      ...(listStyle !== undefined ? { listStyle } : {}),
      ...(listType !== undefined ? { listType } : {}),
    };
    return Object.keys(out).length > 0 ? out : null;
  };

  const decodeFigureBlock = (
    node: HtmlAstNode & { kind: 'element' }
  ): ElementNode | null => {
    const classSet = new Set(
      (node.attrs.class ?? '').split(/\s+/).filter(Boolean)
    );
    const figStyle = parseHtmlStyleDeclarations(node.attrs.style);
    const figWidth = parseCssWidthValue(figStyle.width);
    const captionEl = findFirstAstElementByTag(node.children, 'figcaption');
    const captionChildren = captionEl
      ? decodeInline(captionEl.children, {})
      : [];
    if (classSet.has('editor-image')) {
      const imgEl = findFirstAstElementByTag(node.children, 'img');
      const src = sanitizeImageHtmlSrc(imgEl?.attrs.src);
      if (src && imgEl) {
        const naturalWidth = parseSafePositiveNumber(imgEl.attrs.width);
        const naturalHeight = parseSafePositiveNumber(imgEl.attrs.height);
        return {
          ...(imgEl.attrs.alt ? { alt: imgEl.attrs.alt } : {}),
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(naturalHeight !== undefined ? { naturalHeight } : {}),
          ...(naturalWidth !== undefined ? { naturalWidth } : {}),
          type: useImageName ? 'image' : 'img',
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    if (classSet.has('editor-media-embed')) {
      const iframeEl = findFirstAstElementByTag(node.children, 'iframe');
      const src = iframeEl?.attrs.src ? sanitizeUrl(iframeEl.attrs.src) : null;
      if (src) {
        const provider = node.attrs['data-editor-html-media-provider'];
        const rawSourceUrl = node.attrs['data-editor-html-media-source-url'];
        const sourceUrl = rawSourceUrl ? sanitizeUrl(rawSourceUrl) : null;
        return {
          children:
            captionChildren.length > 0 ? captionChildren : [{ text: '' }],
          ...(provider ? { provider } : {}),
          ...(sourceUrl ? { sourceUrl } : {}),
          type: 'mediaEmbed',
          url: src,
          ...(figWidth !== undefined ? { width: figWidth } : {}),
        };
      }
    }
    return null;
  };

  const findSingleListWrapper = (
    nodes: readonly HtmlAstNode[]
  ): (HtmlAstNode & { kind: 'element' }) | null => {
    const nonWs = nodes.filter((c) => !isWhitespaceAst(c));
    if (nonWs.length !== 1) return null;
    const only = nonWs[0];
    if (only.kind !== 'element') return null;
    if (only.tag === 'ul' || only.tag === 'ol') return only;
    if (only.tag === 'code') return findSingleListWrapper(only.children);
    return null;
  };

  const isBlockDecodedChild = (child: Descendant): child is ElementNode =>
    isElementNode(child) && child.type !== 'link' && child.type !== 'a';

  const splitInlineIntoBlocks = (
    children: readonly Descendant[],
    baseType = 'paragraph',
    firstBlockProps?: Record<string, unknown> | null,
    emitEmptyParagraph = false
  ): ElementNode[] => {
    const hasBlock = children.some(isBlockDecodedChild);
    if (!hasBlock) {
      if (children.length === 0 && !emitEmptyParagraph) return [];
      return [
        {
          ...firstBlockProps,
          children: children.length > 0 ? [...children] : [{ text: '' }],
          type: baseType,
        },
      ];
    }
    const blocks: ElementNode[] = [];
    let inlineRun: Descendant[] = [];
    let appliedFirstProps = false;
    const attachFirstProps = (el: ElementNode): ElementNode => {
      if (appliedFirstProps || !firstBlockProps) return el;
      appliedFirstProps = true;
      return { ...el, ...firstBlockProps };
    };
    const flushRun = () => {
      if (inlineRun.length === 0) return;
      const nonWs = inlineRun.some(
        (n) => !(isTextNode(n) && /^\s+$/.test(n.text))
      );
      if (nonWs) {
        blocks.push(
          attachFirstProps({
            children: inlineRun,
            type: blocks.length === 0 ? baseType : 'paragraph',
          })
        );
      }
      inlineRun = [];
    };
    for (const child of children) {
      if (isBlockDecodedChild(child)) {
        flushRun();
        blocks.push(attachFirstProps(child));
      } else {
        inlineRun.push(child);
      }
    }
    flushRun();
    return blocks;
  };

  const isInlineAstElement = (n: HtmlAstNode & { kind: 'element' }): boolean =>
    Object.hasOwn(HTML_MARK_TAGS, n.tag) ||
    n.tag === 'span' ||
    n.tag === 'a' ||
    n.tag === 'br' ||
    n.tag === 'img' ||
    matchesAnyMarkCodec(n);

  const hasBlockDescendant = (node: HtmlAstNode): boolean => {
    if (node.kind !== 'element') return false;
    for (const child of node.children) {
      if (child.kind !== 'element') continue;
      if (!isInlineAstElement(child)) return true;
      if (hasBlockDescendant(child)) return true;
    }
    return false;
  };

  const decodeListContainer = (
    listEl: HtmlAstNode & { kind: 'element' },
    depth: number,
    hostBase?: {
      readonly extra?: Record<string, unknown>;
      readonly inCodeBlock?: boolean;
      readonly type: string;
    },
    inheritedListId?: string
  ): ElementNode[] => {
    const out: ElementNode[] = [];
    let containerFallbackId = inheritedListId;
    if (!containerFallbackId) {
      parsedHtmlListIdSeq += 1;
      containerFallbackId = `list_${parsedHtmlListIdSeq}`;
    }
    let liIndex = 0;
    for (const child of listEl.children) {
      if (child.kind !== 'element') continue;
      if (child.tag === 'ul' || child.tag === 'ol') {
        out.push(
          ...decodeListContainer(
            child,
            depth + 1,
            hostBase,
            containerFallbackId
          )
        );
        continue;
      }
      if (child.tag !== 'li') continue;
      const liEl = child;
      const isFirstInList = liIndex === 0;
      liIndex += 1;
      const listProps = extractListProps(
        listEl,
        liEl,
        depth,
        isFirstInList,
        containerFallbackId
      );
      const liStyleProps = extractBlockStyleProps(liEl, false);
      const liIndent =
        typeof listProps.indent === 'number' && listProps.indent > 0
          ? listProps.indent
          : depth;
      const nestedListId =
        typeof listProps.listId === 'string' && listProps.listId.length > 0
          ? listProps.listId
          : containerFallbackId;
      if (hostBase) {
        const inlineNodes: HtmlAstNode[] = [];
        const nestedLists: Array<HtmlAstNode & { kind: 'element' }> = [];
        for (const ch of liEl.children) {
          if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
            nestedLists.push(ch);
          } else {
            inlineNodes.push(ch);
          }
        }
        const children = decodeInline(
          inlineNodes,
          {},
          hostBase.inCodeBlock === true
        );
        out.push({
          ...hostBase.extra,
          ...liStyleProps,
          ...listProps,
          children: children.length > 0 ? children : [{ text: '' }],
          type: hostBase.type,
        });
        for (const nested of nestedLists) {
          out.push(
            ...decodeListContainer(
              nested,
              liIndent + 1,
              undefined,
              nestedListId
            )
          );
        }
        continue;
      }

      const hasBlockChildren = liEl.children.some(
        (ch) =>
          ch.kind === 'element' &&
          ch.tag !== 'ul' &&
          ch.tag !== 'ol' &&
          (!isInlineAstElement(ch) || hasBlockDescendant(ch))
      );
      const entries: Array<
        | { readonly block: ElementNode; readonly kind: 'direct' }
        | { readonly blocks: readonly ElementNode[]; readonly kind: 'nested' }
      > = [];
      let inlineRun: HtmlAstNode[] = [];
      const flushLiInline = () => {
        if (inlineRun.length === 0) return;
        if (!inlineRun.every(isWhitespaceAst)) {
          const decoded = decodeInline(inlineRun, {});
          for (const blk of splitInlineIntoBlocks(decoded, 'paragraph')) {
            entries.push({ block: blk, kind: 'direct' });
          }
        }
        inlineRun = [];
      };

      for (const ch of liEl.children) {
        if (ch.kind === 'element' && (ch.tag === 'ul' || ch.tag === 'ol')) {
          flushLiInline();
          entries.push({
            blocks: decodeListContainer(
              ch,
              liIndent + 1,
              undefined,
              nestedListId
            ),
            kind: 'nested',
          });
          continue;
        }
        if (hasBlockChildren && ch.kind === 'element' && ch.tag === 'br') {
          flushLiInline();
          entries.push({
            block: { children: [{ text: '' }], type: 'paragraph' },
            kind: 'direct',
          });
          continue;
        }
        if (
          ch.kind === 'element' &&
          (!isInlineAstElement(ch) || hasBlockDescendant(ch))
        ) {
          flushLiInline();
          const decoded = decodeBlocks([ch]);
          for (const d of decoded) {
            if (isElementNode(d)) {
              entries.push({ block: d, kind: 'direct' });
            }
          }
          continue;
        }
        inlineRun.push(ch);
      }
      flushLiInline();

      let emittedFirstDirect = false;
      const directCount = entries.filter((e) => e.kind === 'direct').length;
      if (directCount === 0) {
        out.push({
          ...liStyleProps,
          ...listProps,
          children: [{ text: '' }],
          type: 'paragraph',
        });
        emittedFirstDirect = true;
      }
      for (const entry of entries) {
        if (entry.kind === 'nested') {
          out.push(...entry.blocks);
        } else if (!emittedFirstDirect) {
          emittedFirstDirect = true;
          out.push({
            ...liStyleProps,
            ...entry.block,
            ...listProps,
          });
        } else {
          out.push({
            ...entry.block,
            indent: liIndent + 1,
          });
        }
      }
    }
    return out;
  };

  const decodeBlocks = (nodes: readonly HtmlAstNode[]): Descendant[] => {
    const out: Descendant[] = [];
    let inlineRun: HtmlAstNode[] = [];
    const flushInline = () => {
      if (inlineRun.length === 0) return;
      if (!inlineRun.every(isWhitespaceAst)) {
        const decoded = decodeInline(inlineRun, {});
        if (decoded.length > 0) {
          out.push({ children: decoded, type: 'paragraph' });
        }
      }
      inlineRun = [];
    };

    for (const node of nodes) {
      if (node.kind === 'text') {
        inlineRun.push(node);
        continue;
      }
      const { tag } = node;
      if (
        (Object.hasOwn(HTML_MARK_TAGS, tag) ||
          tag === 'span' ||
          tag === 'a' ||
          tag === 'br' ||
          matchesAnyMarkCodec(node)) &&
        !hasBlockDescendant(node)
      ) {
        inlineRun.push(node);
        continue;
      }
      flushInline();

      if (tag === 'colgroup' || tag === 'col') {
        continue;
      }

      const blockListProps =
        tag !== 'ul' && tag !== 'ol' && tag !== 'li'
          ? extractBlockListProps(node)
          : null;

      if (elementCodecs.length > 0) {
        const styleMap = parseHtmlStyleDeclarations(node.attrs.style);
        let synthEl: Record<string, unknown> | null = null;
        let handledByCodec = false;
        for (const [elType, codec] of elementCodecs) {
          if (!matchesBaseHtmlCodec(codec, tag, node.attrs, styleMap)) continue;
          synthEl ??= createSyntheticHtmlAstElement(tag, node.attrs, styleMap);
          let decoded: unknown;
          try {
            decoded = codec.decode
              ? codec.decode({ element: synthEl, html, tag })
              : codec.deserialize?.(synthEl, { html, tag });
          } catch {
            decoded = undefined;
          }
          if (
            decoded &&
            typeof decoded === 'object' &&
            !Array.isArray(decoded)
          ) {
            const decodedRec = decoded as Record<string, unknown>;
            const innerChildren = Array.isArray(decodedRec.children)
              ? (decodedRec.children as Descendant[])
              : decodeInline(node.children, {});
            out.push({
              ...decodedRec,
              ...blockListProps,
              children:
                innerChildren.length > 0 ? innerChildren : [{ text: '' }],
              type:
                typeof decodedRec.type === 'string' &&
                decodedRec.type.length > 0
                  ? decodedRec.type
                  : elType,
            });
            handledByCodec = true;
            break;
          }
        }
        if (handledByCodec) continue;
      }

      if (tag === 'figure') {
        const decodedFigure = decodeFigureBlock(node);
        if (decodedFigure) {
          out.push({
            ...decodedFigure,
            ...blockListProps,
          });
          continue;
        }
      }

      if (tag === 'iframe') {
        const src = node.attrs.src ? sanitizeUrl(node.attrs.src) : null;
        if (src) {
          out.push({
            ...blockListProps,
            children: [{ text: '' }],
            type: 'mediaEmbed',
            url: src,
          });
        }
        continue;
      }

      if (tag === 'ul' || tag === 'ol') {
        out.push(...decodeListContainer(node, 1));
        continue;
      }
      if (tag === 'hr') {
        out.push({
          ...blockListProps,
          children: [{ text: '' }],
          type: 'horizontalRule',
        });
        continue;
      }
      if (tag === 'img') {
        const src = sanitizeImageHtmlSrc(node.attrs.src);
        if (src) {
          const widthNum = parseSafePositiveNumber(node.attrs.width);
          const heightNum = parseSafePositiveNumber(node.attrs.height);
          out.push({
            ...(node.attrs.alt ? { alt: node.attrs.alt } : {}),
            ...blockListProps,
            children: [{ text: '' }],
            ...(heightNum !== undefined ? { height: heightNum } : {}),
            type: useImageName ? 'image' : 'img',
            url: src,
            ...(widthNum !== undefined ? { width: widthNum } : {}),
          });
        }
        continue;
      }
      if (/^h[1-6]$/.test(tag)) {
        const level = Number(tag[1]);
        const styleProps = extractBlockStyleProps(
          node,
          blockListProps?.indent === undefined
        );
        const hostBase = useHeadingLevel
          ? { extra: { ...styleProps, level }, type: 'heading' }
          : { extra: styleProps, type: tag };
        const wrappedList = findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(...decodeListContainer(wrappedList, 1, hostBase));
        } else {
          const children = decodeInline(node.children, {});
          out.push({
            ...hostBase.extra,
            ...blockListProps,
            children: children.length > 0 ? children : [{ text: '' }],
            type: hostBase.type,
          });
        }
        continue;
      }
      if (tag === 'pre') {
        const firstCodeChild = node.children.find(
          (c): c is HtmlAstNode & { kind: 'element' } =>
            c.kind === 'element' && c.tag === 'code'
        );
        const preListProps =
          blockListProps ??
          (firstCodeChild ? extractBlockListProps(firstCodeChild) : null);
        const language =
          typeof node.attrs['data-editor-html-language'] === 'string' &&
          node.attrs['data-editor-html-language'].length > 0
            ? node.attrs['data-editor-html-language']
            : undefined;
        const trailingNewlines = parseSafeIntAttr(
          node.attrs['data-editor-html-code-trailing-newlines']
        );
        const wrappedList = findSingleListWrapper(node.children);
        if (wrappedList) {
          out.push(
            ...decodeListContainer(wrappedList, 1, {
              ...(language ? { extra: { language } } : {}),
              inCodeBlock: true,
              type: 'codeBlock',
            })
          );
        } else {
          const rawChildren = decodeInline(node.children, {}, true);
          const children =
            trailingNewlines !== undefined && trailingNewlines > 0
              ? ensureTrailingCodeNewlines(rawChildren, trailingNewlines)
              : rawChildren;
          out.push({
            ...preListProps,
            children: children.length > 0 ? children : [{ text: '' }],
            ...(language ? { language } : {}),
            type: 'codeBlock',
          });
        }
        continue;
      }
      if (tag === 'blockquote') {
        const inner = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children:
            inner.length > 0
              ? inner
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: 'blockquote',
        });
        continue;
      }
      if (tag === 'table') {
        const tableStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const marginLeft = parseCssPxNumber(tableStyle['margin-left']);
        const colEls = collectAstElementsByTag(
          node.children.filter(
            (c) =>
              c.kind === 'element' && (c.tag === 'colgroup' || c.tag === 'col')
          ),
          'col'
        );
        const parsedColWidths = colEls.map((col) => {
          const colStyle = parseHtmlStyleDeclarations(col.attrs.style);
          return (
            parseCssPxNumber(colStyle.width) ??
            parseSafePositiveNumber(col.attrs.width) ??
            0
          );
        });
        const hasColWidths = parsedColWidths.some((w) => w > 0);
        const rows = decodeBlocks(node.children);
        out.push({
          ...blockListProps,
          children: rows.length > 0 ? rows : [{ text: '' }],
          ...(hasColWidths ? { columnWidths: parsedColWidths } : {}),
          ...(marginLeft !== undefined ? { marginLeft } : {}),
          type: 'table',
        });
        continue;
      }
      if (tag === 'tbody' || tag === 'thead' || tag === 'tfoot') {
        out.push(...decodeBlocks(node.children));
        continue;
      }
      if (tag === 'tr') {
        const trStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const rowHeight = parseCssPxNumber(trStyle.height);
        const cells = decodeBlocks(node.children);
        out.push({
          children: cells.length > 0 ? cells : [{ text: '' }],
          ...(rowHeight !== undefined && rowHeight > 0
            ? { height: rowHeight }
            : {}),
          type: useTableRow ? 'tableRow' : 'tr',
        });
        continue;
      }
      if (tag === 'td' || tag === 'th') {
        const cs = parseSafeIntAttr(node.attrs.colspan);
        const rs = parseSafeIntAttr(node.attrs.rowspan);
        const cellStyle = parseHtmlStyleDeclarations(node.attrs.style);
        const bgColor = cellStyle['background-color'];
        const cellChildren = decodeBlocks(node.children);
        out.push({
          ...(bgColor ? { backgroundColor: bgColor } : {}),
          ...(cs !== undefined && cs > 1
            ? { colSpan: Math.min(1000, cs) }
            : {}),
          ...(rs !== undefined && rs > 1
            ? { rowSpan: Math.min(1000, rs) }
            : {}),
          ...(useTableCell && tag === 'th' ? { header: true } : {}),
          children:
            cellChildren.length > 0
              ? cellChildren
              : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: useTableCell ? 'tableCell' : tag,
        });
        continue;
      }
      if (
        tag === 'p' ||
        tag === 'div' ||
        tag === 'section' ||
        tag === 'article' ||
        tag === 'body' ||
        tag === 'html'
      ) {
        if (tag === 'p') {
          const wrappedList = findSingleListWrapper(node.children);
          if (wrappedList) {
            out.push(
              ...decodeListContainer(wrappedList, 1, { type: 'paragraph' })
            );
            continue;
          }
        }
        const hasBlockChild = node.children.some(
          (c) =>
            c.kind === 'element' &&
            ((!Object.hasOwn(HTML_MARK_TAGS, c.tag) &&
              c.tag !== 'span' &&
              c.tag !== 'a' &&
              c.tag !== 'br' &&
              c.tag !== 'img' &&
              !matchesAnyMarkCodec(c)) ||
              hasBlockDescendant(c))
        );
        if (hasBlockChild) {
          out.push(...decodeBlocks(node.children));
        } else {
          const blockStyleProps =
            tag === 'p' || tag === 'div'
              ? extractBlockStyleProps(
                  node,
                  blockListProps?.indent === undefined
                )
              : {};
          const mergedProps =
            Object.keys(blockStyleProps).length > 0 || blockListProps !== null
              ? { ...blockStyleProps, ...blockListProps }
              : null;
          const children = decodeInline(node.children, {});
          out.push(
            ...splitInlineIntoBlocks(
              children,
              'paragraph',
              mergedProps,
              tag === 'p' || blockListProps !== null
            )
          );
        }
        continue;
      }
      out.push(...decodeBlocks(node.children));
    }
    flushInline();
    return out;
  };

  const decoded = decodeBlocks(ast);
  return decoded.length > 0
    ? decoded
    : [{ children: [{ text: '' }], type: 'paragraph' }];
};

const getMarkerOverflowPx = (
  label: string | undefined,
  indent: unknown
): number => {
  if (!label) return 0;
  const depth = typeof indent === 'number' && indent > 0 ? indent : 1;
  return label.length <= depth * 3
    ? 0
    : Math.ceil((label.length - depth * 3) * 8);
};

const exitListOnBackwardDelete = (editor: Editor): boolean => {
  const sel = editor.read.selection();
  if (
    !sel ||
    sel.kind !== 'text' ||
    sel.anchor.offset !== 0 ||
    sel.focus.offset !== 0 ||
    !pathEquals(sel.anchor.path, sel.focus.path)
  ) {
    return false;
  }
  const { root } = sel;
  let blockPath: Path = sel.anchor.path.slice(0, -1);
  while (blockPath.length > 1) {
    const candidate = editor.read.node(blockPath, root);
    if (
      candidate &&
      isElementNode(candidate) &&
      !editor.read.schema.isInline(candidate.type)
    ) {
      break;
    }
    blockPath = blockPath.slice(0, -1);
  }
  if (blockPath.length === 0 && sel.anchor.path.length > 0) {
    blockPath = [sel.anchor.path[0]];
  }
  if (blockPath.length === 0) return false;
  const startPt = editor.read.points.start(blockPath, root);
  if (!startPt || !pathEquals(startPt.path, sel.anchor.path)) {
    return false;
  }
  const block = editor.read.node(blockPath, root);
  if (!block || !isElementNode(block) || !normalizeElementListKind(block)) {
    return false;
  }
  const commit = editor.tx(
    (tx) => {
      tx.setNodeProps(
        blockPath,
        {
          checked: undefined,
          indent: undefined,
          listId: undefined,
          listLevels: undefined,
          listRestart: undefined,
          listStart: undefined,
          listStyle: undefined,
          listStyleType: undefined,
          listType: undefined,
          ...(block.type === 'list' ? { type: 'paragraph' } : {}),
        },
        root
      );
    },
    { origin: 'list:backspace-exit' }
  );
  return commit !== null;
};

const readBlockNumericIndent = (node: ElementNode): number =>
  typeof node.indent === 'number' && Number.isFinite(node.indent)
    ? Math.max(0, node.indent)
    : 0;

const collectListFamilyTargets = (
  editor: Editor,
  entries: ReadonlyArray<readonly [ElementNode, Path]>,
  root: string | undefined
): Array<Array<readonly [ElementNode, Path]>> => {
  const families: Array<Array<readonly [ElementNode, Path]>> = [];
  const seenPaths = new Set<string>();
  const pathKey = (path: Path): string => path.join(',');

  for (const [node, path] of entries) {
    const key = pathKey(path);
    if (seenPaths.has(key) || path.length === 0) continue;
    const itemIndent = Math.max(1, readBlockNumericIndent(node));
    const parentPath = path.slice(0, -1);
    const siblings =
      parentPath.length === 0
        ? editor.read.children(root)
        : (() => {
            const parent = editor.read.node(parentPath, root);
            return parent && isElementNode(parent) ? parent.children : [];
          })();
    const startIdx = path.at(-1) ?? 0;
    const family: Array<readonly [ElementNode, Path]> = [[node, path]];
    seenPaths.add(key);

    for (let idx = startIdx + 1; idx < siblings.length; idx += 1) {
      const sibling = siblings[idx];
      if (!isElementNode(sibling)) break;
      const siblingIndent = readBlockNumericIndent(sibling);
      if (siblingIndent <= itemIndent) break;
      const siblingPath: Path = [...parentPath, idx];
      const siblingKey = pathKey(siblingPath);
      if (seenPaths.has(siblingKey)) continue;
      seenPaths.add(siblingKey);
      family.push([sibling, siblingPath]);
    }

    families.push(family);
  }

  return families;
};

/** Core plugin for nested bulleted, numbered, and checklist blocks. */
export const BaseListPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    dependencies: [BaseIndentPlugin],
    activate: ({ editor }) => {
      const ed = editor as Editor;
      type SessionPortHost = {
        readonly getPort?: <T>(token: typeof HtmlCodecPort) => T | undefined;
        readonly replacePort?: <T>(
          token: typeof HtmlCodecPort,
          impl: T
        ) => void;
        readonly unregisterPort?: <T>(
          token: typeof HtmlCodecPort,
          expectedImpl?: T
        ) => void;
      };
      const portHost = ed.getSession() as unknown as SessionPortHost;
      const priorCodec = ed.getPort(HtmlCodecPort);
      let unregisterCodec: (() => void) | undefined;
      if (
        typeof portHost?.replacePort === 'function' &&
        typeof portHost?.unregisterPort === 'function'
      ) {
        const listHtmlCodec: HtmlCodecPortApi = {
          parse: (html) =>
            decodeListAwareHtml(typeof html === 'string' ? html : '', ed),
          serialize: (nodes) => {
            if (priorCodec) return priorCodec.serialize(nodes);
            portHost.unregisterPort?.(HtmlCodecPort, listHtmlCodec);
            try {
              return ed.api.html.serialize({ children: nodes }).data;
            } finally {
              portHost.replacePort?.(HtmlCodecPort, listHtmlCodec);
            }
          },
        };
        portHost.replacePort(HtmlCodecPort, listHtmlCodec);
        unregisterCodec = () => {
          if (ed.getPort(HtmlCodecPort) === listHtmlCodec) {
            if (priorCodec) {
              portHost.replacePort?.(HtmlCodecPort, priorCodec);
            } else {
              portHost.unregisterPort?.(HtmlCodecPort, listHtmlCodec);
            }
          }
        };
      }
      const htmlApi = ed.api.html as unknown as Record<string, unknown>;
      if (htmlApi && typeof htmlApi === 'object') {
        (htmlApi as Record<symbol, unknown>)[
          Symbol.for('platejs.vnext.listAwareHtml')
        ] = true;
        htmlApi.deserialize = (html = '') => [
          ...decodeListAwareHtml(typeof html === 'string' ? html : '', ed),
        ];
        htmlApi.parse = (html = '', parseOptions?: Record<string, unknown>) => {
          const document = {
            children: decodeListAwareHtml(
              typeof html === 'string' ? html : '',
              ed,
              parseOptions
            ),
          };
          return {
            data: document,
            diagnostics: [],
            document,
            ok: true as const,
          };
        };
        htmlApi.parseDocument = (
          html = '',
          parseOptions?: Record<string, unknown>
        ) => {
          const document = {
            children: decodeListAwareHtml(
              typeof html === 'string' ? html : '',
              ed,
              parseOptions
            ),
          };
          return {
            data: document,
            diagnostics: [],
            document,
            ok: true as const,
          };
        };
        htmlApi.parseSlice = (
          html = '',
          parseOptions?: Record<string, unknown>
        ) => {
          const slice = {
            content: decodeListAwareHtml(
              typeof html === 'string' ? html : '',
              ed,
              parseOptions
            ),
            openEnd: 0,
            openStart: 0,
          };
          return { data: slice, diagnostics: [], ok: true as const, slice };
        };
      }
      return unregisterCodec;
    },
    afterPublish: ({ commit, editor }) => {
      if (
        !commit ||
        !(commit as { readonly docChanged?: boolean }).docChanged
      ) {
        return;
      }
      const ed = editor as Editor;
      const editable = ed.api?.dom?.editable?.() as
        | {
            readonly ownerDocument?: {
              readonly querySelectorAll?: (
                selector: string
              ) => Iterable<unknown>;
            };
          }
        | null
        | undefined;
      const ownerDoc = editable?.ownerDocument;
      if (!ownerDoc?.querySelectorAll) return;

      const markerMap = computeDocumentListMarkers(ed.read.children());
      if (markerMap.size === 0) return;

      type DomElLike = {
        readonly __edNode?: ElementNode;
        readonly children?: Iterable<DomElLike>;
        readonly getAttribute?: (name: string) => string | null;
        readonly parentElement?: DomElLike | null;
        readonly removeAttribute?: (name: string) => void;
        readonly setAttribute?: (name: string, value: string) => void;
        readonly style?: Record<string, string>;
        readonly tagName?: string;
      };

      const findOwnedDescendant = (
        rootEl: DomElLike,
        pred: (el: DomElLike) => boolean
      ): DomElLike | null => {
        const queue: DomElLike[] = [];
        if (rootEl.children) {
          for (const child of rootEl.children) queue.push(child);
        }
        while (queue.length > 0) {
          const cur = queue.shift();
          if (!cur) continue;
          if (cur.getAttribute?.('data-editor-node') === 'element') continue;
          if (pred(cur)) return cur;
          if (cur.children) {
            for (const child of cur.children) queue.push(child);
          }
        }
        return null;
      };

      const findWrappingOl = (rootEl: DomElLike): DomElLike | null => {
        let cur = rootEl.parentElement ?? null;
        for (let depth = 0; cur && depth < 6; depth += 1) {
          if (
            cur.getAttribute?.('data-editor') === 'true' ||
            cur.getAttribute?.('data-editor-node') === 'element'
          ) {
            break;
          }
          if (
            cur.tagName?.toLowerCase() === 'li' &&
            cur.parentElement?.tagName?.toLowerCase() === 'ol'
          ) {
            return cur.parentElement;
          }
          cur = cur.parentElement ?? null;
        }
        return null;
      };

      const findListItemEl = (rootEl: DomElLike): DomElLike | null => {
        if (rootEl.getAttribute?.('role') === 'listitem') return rootEl;
        const desc = findOwnedDescendant(
          rootEl,
          (el) => el.getAttribute?.('role') === 'listitem'
        );
        if (desc) return desc;
        let cur = rootEl.parentElement ?? null;
        for (let depth = 0; cur && depth < 6; depth += 1) {
          if (
            cur.getAttribute?.('data-editor') === 'true' ||
            cur.getAttribute?.('data-editor-node') === 'element'
          ) {
            break;
          }
          if (cur.getAttribute?.('role') === 'listitem') return cur;
          cur = cur.parentElement ?? null;
        }
        return null;
      };

      const resolveDomNode = ed.api?.dom?.resolveNode as
        | ((
            domNode: unknown
          ) => Descendant | readonly [Descendant, Path] | null | undefined)
        | undefined;
      for (const rawEl of ownerDoc.querySelectorAll(
        '[data-editor-node="element"]'
      )) {
        const domEl = rawEl as DomElLike;
        let node = domEl.__edNode;
        let marker = node ? markerMap.get(node) : undefined;
        if (!marker && typeof resolveDomNode === 'function') {
          const resolved = resolveDomNode(rawEl);
          const resolvedNode = Array.isArray(resolved) ? resolved[0] : resolved;
          if (resolvedNode && isElementNode(resolvedNode)) {
            node = resolvedNode;
            marker = markerMap.get(node);
          }
        }
        if (!node || !marker) continue;

        if (marker.type === 'numbered') {
          const olEl =
            findOwnedDescendant(
              domEl,
              (el) => el.tagName?.toLowerCase() === 'ol'
            ) ?? findWrappingOl(domEl);
          if (!olEl) continue;

          const nextStart =
            marker.ordinal !== undefined ? String(marker.ordinal) : null;
          if (nextStart !== null) {
            if (olEl.getAttribute?.('start') !== nextStart) {
              olEl.setAttribute?.('start', nextStart);
            }
          } else if (olEl.getAttribute?.('start') !== null) {
            olEl.removeAttribute?.('start');
          }
          if (marker.label !== undefined) {
            if (olEl.getAttribute?.('data-list-marker') !== marker.label) {
              olEl.setAttribute?.('data-list-marker', marker.label);
            }
          } else if (olEl.getAttribute?.('data-list-marker') !== null) {
            olEl.removeAttribute?.('data-list-marker');
          }
          const nextCss =
            marker.ordinal === undefined ? 'none' : marker.cssStyle;
          if (olEl.style && olEl.style.listStyleType !== nextCss) {
            olEl.style.listStyleType = nextCss;
          }
          const overflowPx = getMarkerOverflowPx(marker.label, node.indent);
          if (olEl.style) {
            const nextPad = overflowPx > 0 ? `${overflowPx}px` : '';
            if (olEl.style.paddingInlineStart !== nextPad) {
              olEl.style.paddingInlineStart = nextPad;
            }
          }
        } else if (marker.type === 'bulleted') {
          const listItemEl = findListItemEl(domEl);
          if (!listItemEl) continue;
          if (marker.label !== undefined) {
            if (
              listItemEl.getAttribute?.('data-list-marker') !== marker.label
            ) {
              listItemEl.setAttribute?.('data-list-marker', marker.label);
            }
          } else if (listItemEl.getAttribute?.('data-list-marker') !== null) {
            listItemEl.removeAttribute?.('data-list-marker');
          }
          if (
            listItemEl.style &&
            listItemEl.style.listStyleType !== marker.cssStyle
          ) {
            listItemEl.style.listStyleType = marker.cssStyle;
          }
        }
      }
    },
    commands: ({ editor }) => {
      const normalizeListTypeArg = (
        rawType?: string
      ): 'bulleted' | 'numbered' | 'task' =>
        rawType === 'task' || rawType === 'todo'
          ? 'task'
          : rawType === 'numbered' || rawType === 'decimal'
            ? 'numbered'
            : 'bulleted';
      return {
        clear: () =>
          setBlockProps(editor, (block) =>
            block.listStyleType !== undefined ||
            block.listType !== undefined ||
            block.type === 'list'
              ? {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(block.type === 'list' ? { type: 'paragraph' } : {}),
                }
              : {}
          ),
        toggle: (opts?: { readonly type?: string }) => {
          const listType = normalizeListTypeArg(opts?.type);
          let batchListId: string | undefined;
          const getBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          return setBlockProps(editor, (block) => {
            const curKind = normalizeElementListKind(block);
            if (curKind === listType) {
              return {
                checked: undefined,
                indent: undefined,
                listId: undefined,
                listLevels: undefined,
                listRestart: undefined,
                listStart: undefined,
                listStyle: undefined,
                listStyleType: undefined,
                listType: undefined,
                ...(block.type === 'list' ? { type: 'paragraph' } : {}),
              };
            }
            const existingListId =
              typeof block.listId === 'string' && block.listId.length > 0
                ? block.listId
                : getBatchListId();
            return {
              ...(listType === 'task'
                ? { checked: Boolean(block.checked) }
                : { checked: undefined }),
              indent:
                typeof block.indent === 'number' && block.indent > 0
                  ? block.indent
                  : 1,
              listId: existingListId,
              listType,
            };
          });
        },
        toggleList: (listType: ListType = 'disc') =>
          setBlockProps(editor, (block) =>
            block.type === 'list' && block.listType === listType
              ? {
                  checked: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  type: 'paragraph',
                }
              : {
                  indent: num(block.indent, 1),
                  listStyleType: listType,
                  listType,
                  type: 'list',
                }
          ),
        toggleTodo: () =>
          setBlockProps(editor, (block) => ({
            checked: !block.checked,
            listStyleType: 'todo',
            listType: 'todo',
            type: 'list',
          })),
      };
    },
    dom: {
      element: (el: ElementNode) => ({
        attrs: {
          ...(el.checked !== undefined
            ? { 'data-checked': String(Boolean(el.checked)) }
            : {}),
          'data-list-type':
            typeof el.listType === 'string' ? el.listType : 'disc',
        },
        tag: 'li',
      }),
    },
    key: 'list',
    node: { type: 'list' },
    read: ({ editor }) => {
      const computeMarkerForTarget = (
        at: unknown
      ): ResolvedListMarker | undefined => {
        let targetEl: ElementNode | null = null;
        if (Array.isArray(at)) {
          const n = editor.read.node(at as Path);
          if (n && isElementNode(n)) targetEl = n;
        } else if (at && typeof at === 'object' && isElementNode(at)) {
          targetEl = at;
        }
        if (!targetEl) return undefined;
        const kind = normalizeElementListKind(targetEl);
        if (!kind) return undefined;

        const markerMap = computeDocumentListMarkers(editor.read.children());
        const hit = markerMap.get(targetEl);
        if (hit) return hit;

        const fallbackOrdinal =
          kind === 'numbered'
            ? isSafeListOrdinal(targetEl.listRestart)
              ? targetEl.listRestart
              : isSafeListOrdinal(targetEl.listStart)
                ? targetEl.listStart
                : 1
            : undefined;
        return buildMarkerFromOrdinal(
          targetEl,
          kind,
          fallbackOrdinal,
          new Map()
        );
      };
      return {
        isActive: (opts?: { readonly type?: string }) => {
          const sel = editor.read.selection();
          const root = getSelectionRoot(sel);
          const blockPath =
            sel?.kind === 'text' && sel.anchor.path.length > 0
              ? sel.anchor.path.length > 1
                ? sel.anchor.path.slice(0, -1)
                : [sel.anchor.path[0]]
              : sel?.kind === 'node' && sel.paths.length > 0
                ? sel.paths[0]
                : [0];
          const block = editor.read.node(blockPath, root);
          if (!block || !isElementNode(block)) return false;
          const kind = normalizeElementListKind(block);
          if (!opts?.type) return Boolean(kind);
          const t = opts.type;
          if (t === 'task' || t === 'todo') return kind === 'task';
          if (t === 'bulleted' || t === 'disc') return kind === 'bulleted';
          if (t === 'numbered' || t === 'decimal') return kind === 'numbered';
          return (block.listStyleType ?? block.listType) === t;
        },
        marker: (at: unknown) => computeMarkerForTarget(at),
        ordinal: (at: unknown) => computeMarkerForTarget(at)?.ordinal,
      };
    },
    shortcuts: {
      Backspace: ({ editor }: { readonly editor: Editor }) =>
        exitListOnBackwardDelete(editor),
      'Mod+Enter': ({ editor }: { readonly editor: Editor }) => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const { root } = sel;
        const blocks = editor.read.nodes.blocks({
          at: sel,
          mode: 'lowest',
          root,
        });
        const taskEntries = blocks.filter(
          (entry): entry is readonly [ElementNode, Path] =>
            isElementNode(entry[0]) &&
            normalizeElementListKind(entry[0]) === 'task'
        );
        if (taskEntries.length === 0) return false;
        const nextChecked = taskEntries.some(([node]) => node.checked !== true);
        editor.tx((tx) => {
          for (const [, path] of taskEntries) {
            tx.setNodeProps(path, { checked: nextChecked }, root);
          }
        });
        return true;
      },
      'Shift+Tab': ({ editor }: { readonly editor: Editor }) => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const { root } = sel;
        const blocks = editor.read.nodes.blocks({
          at: sel,
          mode: 'lowest',
          root,
        });
        const listEntries = blocks.filter(
          (entry): entry is readonly [ElementNode, Path] =>
            isElementNode(entry[0]) &&
            Boolean(normalizeElementListKind(entry[0]))
        );
        if (listEntries.length === 0) return false;
        const outdentable = listEntries.filter(
          ([node]) => typeof node.indent === 'number' && node.indent > 1
        );
        if (outdentable.length > 0) {
          const families = collectListFamilyTargets(editor, outdentable, root);
          const updates: Array<readonly [Path, number]> = [];
          for (const family of families) {
            for (const [member, memberPath] of family) {
              const currentIndent = readBlockNumericIndent(member);
              updates.push([memberPath, Math.max(1, currentIndent - 1)]);
            }
          }
          if (updates.length > 0) {
            editor.tx((tx) => {
              for (const [path, nextIndent] of updates) {
                tx.setNodeProps(path, { indent: nextIndent }, root);
              }
            });
          }
        }
        return true;
      },
      Tab: ({ editor }: { readonly editor: Editor }) => {
        const sel = editor.read.selection();
        if (!sel || sel.kind !== 'text') return false;
        const { root } = sel;
        const blocks = editor.read.nodes.blocks({
          at: sel,
          mode: 'lowest',
          root,
        });
        if (
          blocks.some(
            ([node]) =>
              isElementNode(node) &&
              (node.type === 'codeBlock' ||
                node.type === 'code_block' ||
                node.type === 'code-block')
          )
        ) {
          return false;
        }
        const listEntries = blocks.filter(
          (entry): entry is readonly [ElementNode, Path] =>
            isElementNode(entry[0]) &&
            Boolean(normalizeElementListKind(entry[0]))
        );
        if (listEntries.length === 0) return false;
        const indentPluginEntry = editor.kit?.pluginsByKey?.get('indent');
        const rawIndentMax = (
          indentPluginEntry?.options as
            | { readonly indentMax?: unknown }
            | undefined
        )?.indentMax;
        const maxIndent =
          typeof rawIndentMax === 'number' &&
          Number.isFinite(rawIndentMax) &&
          rawIndentMax > 0
            ? rawIndentMax
            : 8;
        const families = collectListFamilyTargets(editor, listEntries, root);
        const updates: Array<readonly [Path, number]> = [];
        for (const family of families) {
          if (
            family.some(
              ([member]) =>
                Math.max(1, readBlockNumericIndent(member)) + 1 > maxIndent
            )
          ) {
            continue;
          }
          for (const [member, memberPath] of family) {
            const currentIndent = Math.max(1, readBlockNumericIndent(member));
            const nextIndent = Math.min(maxIndent, currentIndent + 1);
            if (nextIndent !== member.indent) {
              updates.push([memberPath, nextIndent]);
            }
          }
        }
        if (updates.length > 0) {
          editor.tx((tx) => {
            for (const [path, nextIndent] of updates) {
              tx.setNodeProps(path, { indent: nextIndent }, root);
            }
          });
        }
        return true;
      },
    },
    update: (ctx) => {
      const tx = ctx.tx as import('../../core').Transaction;
      const isAncestorOrEqualPath = (ancestor: Path, target: Path): boolean => {
        if (ancestor.length > target.length) return false;
        for (let i = 0; i < ancestor.length; i += 1) {
          if (ancestor[i] !== target[i]) return false;
        }
        return true;
      };
      const isLowestBlockEl = (el: ElementNode): boolean => {
        if (tx.schema.isInline(el.type)) return false;
        if (tx.schema.isVoid(el.type)) return true;
        return !el.children.some(
          (child) => isElementNode(child) && !tx.schema.isInline(child.type)
        );
      };
      const collectLowestBlocksUnder = (
        node: Descendant,
        path: Path,
        out: Array<readonly [ElementNode, Path]>
      ): void => {
        if (!isElementNode(node) || tx.schema.isInline(node.type)) return;
        if (isLowestBlockEl(node)) {
          out.push([node, path]);
          return;
        }
        for (let i = 0; i < node.children.length; i += 1) {
          collectLowestBlocksUnder(node.children[i], [...path, i], out);
        }
      };
      const resolveListTargetBlocks = (
        atOrSel: unknown,
        root?: string
      ): Array<readonly [ElementNode, Path]> => {
        const out: Array<readonly [ElementNode, Path]> = [];
        const seen = new Set<string>();
        const pushUnique = (entry: readonly [ElementNode, Path]) => {
          const key = entry[1].join(',');
          if (seen.has(key)) return;
          seen.add(key);
          out.push(entry);
        };
        const collectFromPaths = (paths: readonly Path[]) => {
          const docVal = tx.getValue();
          for (const p of paths) {
            const node = getNodeAtDoc(docVal, p, root);
            if (!node) continue;
            const entries: Array<readonly [ElementNode, Path]> = [];
            collectLowestBlocksUnder(node, p, entries);
            for (const entry of entries) pushUnique(entry);
          }
        };
        if (Array.isArray(atOrSel)) {
          collectFromPaths([atOrSel as Path]);
          return out;
        }
        if (atOrSel && typeof atOrSel === 'object') {
          const selObj = atOrSel as CoreSelection;
          if (selObj.kind === 'node' && Array.isArray(selObj.paths)) {
            collectFromPaths(selObj.paths);
            return out;
          }
          if (selObj.kind === 'grid') {
            const gridPaths = (selObj as { readonly paths?: readonly Path[] })
              .paths;
            if (Array.isArray(gridPaths) && gridPaths.length > 0) {
              collectFromPaths(gridPaths);
              return out;
            }
            const minRow = Math.min(selObj.anchorCell[0], selObj.focusCell[0]);
            const maxRow = Math.max(selObj.anchorCell[0], selObj.focusCell[0]);
            const minCol = Math.min(selObj.anchorCell[1], selObj.focusCell[1]);
            const maxCol = Math.max(selObj.anchorCell[1], selObj.focusCell[1]);
            const rectPaths: Path[] = [];
            for (let r = minRow; r <= maxRow; r += 1) {
              for (let c = minCol; c <= maxCol; c += 1) {
                rectPaths.push([...selObj.tablePath, r, c]);
              }
            }
            collectFromPaths(rectPaths);
            return out;
          }
          if (selObj.kind === 'text' && selObj.anchor && selObj.focus) {
            const forward =
              pathCompare(selObj.anchor.path, selObj.focus.path) <= 0;
            const startPath = forward ? selObj.anchor.path : selObj.focus.path;
            const endPath = forward ? selObj.focus.path : selObj.anchor.path;
            const allLowest: Array<readonly [ElementNode, Path]> = [];
            const children = tx.children(root);
            for (let i = 0; i < children.length; i += 1) {
              collectLowestBlocksUnder(children[i], [i], allLowest);
            }
            for (const entry of allLowest) {
              const blockPath = entry[1];
              const afterStart =
                pathCompare(startPath, blockPath) <= 0 ||
                isAncestorOrEqualPath(blockPath, startPath);
              const beforeEnd =
                pathCompare(blockPath, endPath) <= 0 ||
                isAncestorOrEqualPath(blockPath, endPath);
              if (afterStart && beforeEnd) {
                pushUnique(entry);
              }
            }
            return out;
          }
        }
        const children = tx.children(root);
        for (let i = 0; i < children.length; i += 1) {
          const entries: Array<readonly [ElementNode, Path]> = [];
          collectLowestBlocksUnder(children[i], [i], entries);
          for (const entry of entries) pushUnique(entry);
        }
        return out;
      };
      const collectSameListTargets = (
        blocks: ReadonlyArray<readonly [Descendant, Path]>,
        root?: string
      ): Array<readonly [ElementNode, Path]> => {
        const targetIds = new Map<string, Set<string>>();
        const anonymousSeeds: Array<readonly [Path, string]> = [];
        const byPathKey = new Map<string, readonly [ElementNode, Path]>();
        for (const [node, path] of blocks) {
          if (!isElementNode(node)) continue;
          byPathKey.set(path.join(','), [node, path]);
          const kind = normalizeElementListKind(node);
          if (
            kind &&
            typeof node.listId === 'string' &&
            node.listId.length > 0
          ) {
            let set = targetIds.get(node.listId);
            if (!set) {
              set = new Set();
              targetIds.set(node.listId, set);
            }
            set.add(kind);
          } else if (kind) {
            anonymousSeeds.push([path, kind]);
          }
        }
        if (targetIds.size > 0) {
          const walk = (nodes: readonly Descendant[], prefix: Path): void => {
            for (let i = 0; i < nodes.length; i += 1) {
              const n = nodes[i];
              if (!isElementNode(n)) continue;
              const p = [...prefix, i];
              const kind = normalizeElementListKind(n);
              if (
                kind &&
                typeof n.listId === 'string' &&
                targetIds.get(n.listId)?.has(kind)
              ) {
                byPathKey.set(p.join(','), [n, p]);
              }
              if (n.children.length > 0) walk(n.children, p);
            }
          };
          walk(tx.children(root), []);
        }
        for (const [seedPath, seedKind] of anonymousSeeds) {
          const parentPath = seedPath.slice(0, -1);
          const seedIdx = seedPath.at(-1) ?? 0;
          const parent =
            parentPath.length === 0
              ? { children: tx.children(root) }
              : getNodeAtDoc(tx.getValue(), parentPath, root);
          const siblings =
            parent && 'children' in parent && Array.isArray(parent.children)
              ? (parent.children as readonly Descendant[])
              : [];
          const matchesAnon = (
            cand: Descendant | undefined
          ): cand is ElementNode =>
            Boolean(
              cand &&
              isElementNode(cand) &&
              normalizeElementListKind(cand) === seedKind &&
              !(typeof cand.listId === 'string' && cand.listId.length > 0)
            );
          for (let i = seedIdx - 1; i >= 0; i -= 1) {
            const sib = siblings[i];
            if (!matchesAnon(sib)) break;
            const p = [...parentPath, i];
            byPathKey.set(p.join(','), [sib, p]);
          }
          for (let i = seedIdx + 1; i < siblings.length; i += 1) {
            const sib = siblings[i];
            if (!matchesAnon(sib)) break;
            const p = [...parentPath, i];
            byPathKey.set(p.join(','), [sib, p]);
          }
        }
        return [...byPathKey.values()];
      };
      return {
        clear: () => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const blocks = resolveListTargetBlocks(sel, root);
          for (const [node, path] of blocks) {
            const el = node;
            if (
              el.listStyleType !== undefined ||
              el.listType !== undefined ||
              el.type === 'list'
            ) {
              tx.setNodeProps(
                path,
                {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                  ...(el.type === 'list' ? { type: 'paragraph' } : {}),
                },
                root
              );
            }
          }
          return true;
        },
        continue: (opts?: { readonly at?: unknown }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const blocks = resolveListTargetBlocks(
            opts?.at !== undefined ? opts.at : sel,
            root
          );
          let changed = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (normalizeElementListKind(node) !== 'numbered') continue;
            if (
              node.listRestart !== undefined ||
              node.listStart !== undefined
            ) {
              tx.setNodeProps(
                path,
                { listRestart: undefined, listStart: undefined },
                root
              );
              changed = true;
            }
          }
          return changed;
        },
        insert: (
          props?: {
            readonly checked?: boolean;
            readonly indent?: number;
            readonly type?: string;
            readonly [key: string]: unknown;
          },
          opts?: {
            readonly at?: Path;
            readonly root?: string;
            readonly select?: boolean;
          }
        ) => {
          const rawType = props?.type ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const newNode: ElementNode = {
            ...(listType === 'task'
              ? { checked: props?.checked ?? false }
              : {}),
            children: [{ text: '' }],
            indent: typeof props?.indent === 'number' ? props.indent : 1,
            listType,
            type: 'paragraph',
          };
          const curSel = tx.selection();
          const root = opts?.root ?? getSelectionRoot(curSel);
          if (curSel?.kind === 'text' && curSel.anchor.path.length > 0) {
            const blockPath =
              curSel.anchor.path.length > 1
                ? curSel.anchor.path.slice(0, -1)
                : [curSel.anchor.path[0]];
            const parentPath = blockPath.slice(0, -1);
            const blockIdx = blockPath.at(-1) ?? 0;
            const curBlock = tx.nodes.get(blockPath, root)?.[0];
            const isEmptyParagraph =
              curBlock &&
              isElementNode(curBlock) &&
              curBlock.type === 'paragraph' &&
              curBlock.children.length === 1 &&
              isTextNode(curBlock.children[0]) &&
              curBlock.children[0].text.length === 0;
            if (isEmptyParagraph) {
              tx.insertNodes(parentPath, blockIdx, [newNode], root);
              tx.removeNodes(parentPath, blockIdx + 1, 1, root);
              const insertedPath = [...parentPath, blockIdx];
              if (opts?.select) {
                const pt = tx.points.start(insertedPath, root);
                if (pt) {
                  tx.setSelection({
                    anchor: pt,
                    focus: pt,
                    kind: 'text',
                    ...(root !== undefined ? { root } : {}),
                  });
                }
              }
              return insertedPath;
            }
            const insertIdx = blockIdx + 1;
            tx.insertNodes(parentPath, insertIdx, [newNode], root);
            const insertedPath = [...parentPath, insertIdx];
            if (opts?.select) {
              const pt = tx.points.start(insertedPath, root);
              if (pt) {
                tx.setSelection({
                  anchor: pt,
                  focus: pt,
                  kind: 'text',
                  ...(root !== undefined ? { root } : {}),
                });
              }
            }
            return insertedPath;
          }
          const insertIdx = tx.children(root).length;
          tx.insertNodes([], insertIdx, [newNode], root);
          const insertedPath = [insertIdx];
          if (opts?.select) {
            const pt = tx.points.start(insertedPath, root);
            if (pt) {
              tx.setSelection({
                anchor: pt,
                focus: pt,
                kind: 'text',
                ...(root !== undefined ? { root } : {}),
              });
            }
          }
          return insertedPath;
        },
        restart: (opts?: {
          readonly at?: unknown;
          readonly start?: number;
        }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const startVal = opts?.start ?? 1;
          const blocks = resolveListTargetBlocks(
            opts?.at !== undefined ? opts.at : sel,
            root
          );
          let changed = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (normalizeElementListKind(node) !== 'numbered') continue;
            if (node.listRestart !== startVal) {
              tx.setNodeProps(path, { listRestart: startVal }, root);
              changed = true;
            }
          }
          return changed;
        },
        set: (props?: {
          readonly checked?: boolean;
          readonly indent?: number;
          readonly levels?: unknown;
          readonly style?: string | null;
          readonly type?: string;
          readonly [key: string]: unknown;
        }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const rawBlocks = resolveListTargetBlocks(sel, root);
          const currentTargetsAreTask = rawBlocks.some(
            ([el]) =>
              isElementNode(el) && normalizeElementListKind(el) === 'task'
          );
          const targets =
            props?.levels !== undefined ||
            props?.style === 'decimal-outline' ||
            ((props?.type === 'task' || currentTargetsAreTask) &&
              props?.style !== undefined)
              ? collectSameListTargets(rawBlocks, root)
              : rawBlocks;
          if (targets.length === 0) return false;
          for (const [el, path] of targets) {
            const patch: Record<string, unknown> = {};
            const effectiveType = props?.type ?? normalizeElementListKind(el);
            if (props?.type !== undefined) {
              patch.listType = props.type;
              if (typeof el.indent !== 'number' || el.indent <= 0) {
                patch.indent = 1;
              }
            }
            if (props?.style !== undefined) {
              patch.listStyle =
                effectiveType === 'task'
                  ? props.style === 'no-strikethrough'
                    ? 'no-strikethrough'
                    : undefined
                  : props.style === null ||
                      (effectiveType === 'numbered' &&
                        props.style === 'decimal') ||
                      (effectiveType === 'bulleted' && props.style === 'disc')
                    ? undefined
                    : props.style;
              if (props.style === null) patch.listStyleType = undefined;
            } else if (
              props?.type === 'task' &&
              el.listStyle !== undefined &&
              el.listStyle !== 'no-strikethrough'
            ) {
              patch.listStyle = undefined;
            }
            if (props?.levels !== undefined) {
              patch.listLevels = props.levels ?? undefined;
            }
            if (props?.indent !== undefined) {
              patch.indent = props.indent;
            }
            if (props?.checked !== undefined) {
              patch.checked = props.checked;
            } else if (props?.type === 'task' && el.checked === undefined) {
              patch.checked = false;
            } else if (
              props?.type !== undefined &&
              props.type !== 'task' &&
              el.checked !== undefined
            ) {
              patch.checked = undefined;
            }
            if (Object.keys(patch).length > 0) {
              tx.setNodeProps(path, patch, root);
            }
          }
          return true;
        },
        toggle: (opts?: { readonly type?: string }) => {
          const sel = tx.selection();
          const root = getSelectionRoot(sel);
          const rawType = opts?.type ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const blocks = resolveListTargetBlocks(sel, root);
          const ed = ctx.editor as Editor | undefined;
          const allowedIndentTypes = (() => {
            const indentEntry = ed?.kit?.pluginsByKey?.get('indent');
            const rawTargets = (
              indentEntry?.options as
                | { readonly targetPlugins?: unknown }
                | undefined
            )?.targetPlugins;
            if (!Array.isArray(rawTargets) || rawTargets.length === 0) {
              return null;
            }
            const allowed = new Set<string>();
            for (const item of rawTargets) {
              if (typeof item === 'string' && item.length > 0) {
                allowed.add(item);
              } else if (item && typeof item === 'object') {
                const rec = item as {
                  readonly handle?: { readonly key?: string };
                  readonly key?: string;
                  readonly node?: { readonly type?: string };
                  readonly spec?: {
                    readonly node?: { readonly type?: string };
                  };
                };
                const t =
                  rec.spec?.node?.type ??
                  rec.node?.type ??
                  rec.handle?.key ??
                  rec.key;
                if (typeof t === 'string' && t.length > 0) allowed.add(t);
              }
            }
            return allowed.size > 0 ? allowed : null;
          })();
          const isBlockedDetailsSummary = (
            node: ElementNode,
            path: Path
          ): boolean => {
            if (node.type !== 'summary' || path.length < 2) return false;
            const parent = getNodeAtDoc(tx.getValue(), path.slice(0, -1), root);
            if (
              !parent ||
              !isElementNode(parent) ||
              parent.type !== 'details'
            ) {
              return false;
            }
            for (let i = 1; i < parent.children.length; i += 1) {
              const child = parent.children[i];
              if (!isElementNode(child)) continue;
              if (
                allowedIndentTypes
                  ? !allowedIndentTypes.has(child.type)
                  : child.type === 'table'
              ) {
                return true;
              }
            }
            return false;
          };
          let batchListId: string | undefined;
          const allocateBatchListId = (): string => {
            if (!batchListId) {
              const raw = globalThis.crypto?.randomUUID?.().replace(/-/g, '');
              batchListId = raw
                ? raw.slice(0, 10)
                : `l${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
            }
            return batchListId;
          };
          let converted = false;
          for (const [node, path] of blocks) {
            if (!isElementNode(node)) continue;
            if (isBlockedDetailsSummary(node, path)) continue;
            const curKind = normalizeElementListKind(node);
            if (curKind === listType) {
              tx.setNodeProps(
                path,
                {
                  checked: undefined,
                  indent: undefined,
                  listId: undefined,
                  listLevels: undefined,
                  listRestart: undefined,
                  listStart: undefined,
                  listStyle: undefined,
                  listStyleType: undefined,
                  listType: undefined,
                },
                root
              );
            } else {
              let resolvedListId =
                typeof node.listId === 'string' && node.listId.length > 0
                  ? node.listId
                  : undefined;
              if (!resolvedListId) {
                const parentPath = path.slice(0, -1);
                const idx = path.at(-1) ?? 0;
                const parent =
                  parentPath.length === 0
                    ? { children: tx.children(root) }
                    : getNodeAtDoc(tx.getValue(), parentPath, root);
                const siblings =
                  parent &&
                  'children' in parent &&
                  Array.isArray(parent.children)
                    ? (parent.children as readonly Descendant[])
                    : [];
                for (const sibIdx of [idx - 1, idx + 1]) {
                  const sib = siblings[sibIdx];
                  if (
                    sib &&
                    isElementNode(sib) &&
                    normalizeElementListKind(sib) === listType &&
                    typeof sib.listId === 'string' &&
                    sib.listId.length > 0
                  ) {
                    resolvedListId = sib.listId;
                    break;
                  }
                }
              }
              tx.setNodeProps(
                path,
                {
                  ...(listType === 'task'
                    ? { checked: Boolean(node.checked) }
                    : { checked: undefined }),
                  indent:
                    typeof node.indent === 'number' && node.indent > 0
                      ? node.indent
                      : 1,
                  listId: resolvedListId ?? allocateBatchListId(),
                  listType,
                },
                root
              );
            }
            converted = true;
          }
          return converted;
        },
        upsert: (
          props?: {
            readonly checked?: boolean;
            readonly indent?: number;
            readonly listType?:
              | 'bulleted'
              | 'numbered'
              | 'task'
              | (string & {});
            readonly type?: 'bulleted' | 'numbered' | 'task' | (string & {});
            readonly [key: string]: unknown;
          },
          opts?: {
            readonly after?: Path;
            readonly at?: Path;
            readonly before?: Path;
            readonly replaceEmpty?: boolean;
            readonly root?: string;
            readonly select?: boolean;
          }
        ) => {
          const rawType = props?.type ?? props?.listType ?? 'bulleted';
          const listType =
            rawType === 'task' || rawType === 'todo'
              ? 'task'
              : rawType === 'numbered' || rawType === 'decimal'
                ? 'numbered'
                : 'bulleted';
          const newNode: ElementNode = {
            ...(listType === 'task'
              ? { checked: props?.checked ?? false }
              : {}),
            children: [{ text: '' }],
            indent:
              typeof props?.indent === 'number' && props.indent > 0
                ? props.indent
                : 1,
            listType,
            type: 'paragraph',
          };
          const currentBlock =
            !opts?.after && !opts?.before && !opts?.at
              ? tx.nodes.block()
              : undefined;
          const inserted = tx.blocks.insert(newNode, {
            ...(currentBlock ? { after: currentBlock[1] } : {}),
            replaceEmpty: true,
            ...opts,
          });
          return inserted !== false && inserted !== undefined;
        },
      };
    },
  }).extend(() => ({
    commands: ({ around }) => [
      around('deleteBackward', ({ editor: cmdEditor, next }) => {
        if (exitListOnBackwardDelete(cmdEditor)) {
          return true;
        }
        return next();
      }),
      around('insertBreak', ({ editor: cmdEditor, next }) => {
        const selBefore = cmdEditor.read.selection();
        let wasCheckedTask = false;
        let splitBlockPath: Path | null = null;
        let splitRoot: string | undefined;
        if (selBefore?.kind === 'text' && selBefore.anchor.path.length > 0) {
          splitRoot = selBefore.root;
          const blockPath =
            selBefore.anchor.path.length > 1
              ? selBefore.anchor.path.slice(0, -1)
              : [selBefore.anchor.path[0]];
          const block = cmdEditor.read.node(blockPath, splitRoot);
          if (
            block &&
            isElementNode(block) &&
            normalizeElementListKind(block) === 'task' &&
            block.checked === true
          ) {
            wasCheckedTask = true;
            splitBlockPath = blockPath;
          }
        }

        const result = next();
        if (result === false || !wasCheckedTask || !splitBlockPath) {
          return result;
        }

        const nextSiblingPath: Path = [
          ...splitBlockPath.slice(0, -1),
          (splitBlockPath.at(-1) ?? 0) + 1,
        ];
        const nextBlock = cmdEditor.read.node(nextSiblingPath, splitRoot);
        if (
          nextBlock &&
          isElementNode(nextBlock) &&
          normalizeElementListKind(nextBlock) === 'task' &&
          nextBlock.checked === true
        ) {
          cmdEditor.tx(
            (tx) => {
              tx.setNodeProps(nextSiblingPath, { checked: false }, splitRoot);
            },
            { merge: true, origin: 'list:split-task-reset' }
          );
        }
        return result;
      }),
    ],
  }));

/** Core plugin for pagination flow properties such as keep-with-next and page breaks. */
export const BasePageFlowPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => {
      const setProp = (
        prop:
          | 'keepLinesTogether'
          | 'keepWithNext'
          | 'pageBreakAfter'
          | 'pageBreakBefore'
          | 'widowControl',
        value: boolean | null,
        opts?: {
          readonly at?: any;
          readonly mode?: 'all' | 'highest' | 'lowest';
        }
      ): boolean => {
        let changed = false;
        editor.tx((tx) => {
          const blocks = tx.nodes.blocks({
            ...(opts?.at !== undefined ? { at: opts.at } : {}),
            mode: opts?.mode ?? 'lowest',
          });
          for (const [, path] of blocks) {
            tx.setNodeProps(
              path,
              { [prop]: value === null ? undefined : value },
              tx.selection()?.root
            );
            changed = true;
          }
        });
        return changed;
      };
      return {
        clearPageFlow: (opts?: {
          readonly at?: any;
          readonly mode?: 'all' | 'highest' | 'lowest';
        }) => {
          let changed = false;
          editor.tx((tx) => {
            const blocks = tx.nodes.blocks({
              ...(opts?.at !== undefined ? { at: opts.at } : {}),
              mode: opts?.mode ?? 'lowest',
            });
            for (const [, path] of blocks) {
              tx.setNodeProps(
                path,
                {
                  keepLinesTogether: undefined,
                  keepWithNext: undefined,
                  pageBreakAfter: undefined,
                  pageBreakBefore: undefined,
                  widowControl: undefined,
                },
                tx.selection()?.root
              );
              changed = true;
            }
          });
          return changed;
        },
        setKeepLinesTogether: (
          keepLinesTogether: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('keepLinesTogether', keepLinesTogether, opts),
        setKeepWithNext: (
          keepWithNext: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('keepWithNext', keepWithNext, opts),
        setPageBreakAfter: (
          pageBreakAfter: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('pageBreakAfter', pageBreakAfter, opts),
        setPageBreakBefore: (
          pageBreakBefore: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('pageBreakBefore', pageBreakBefore, opts),
        setWidowControl: (
          widowControl: boolean | null,
          opts?: {
            readonly at?: any;
            readonly mode?: 'all' | 'highest' | 'lowest';
          }
        ) => setProp('widowControl', widowControl, opts),
      };
    },
    dom: {
      element: (el: ElementNode) => {
        const attrs: Record<string, string | undefined> = {};
        const style: Record<string, string> = {};
        if (el.keepLinesTogether !== undefined) {
          attrs['data-editor-keep-lines-together'] =
            typeof el.keepLinesTogether === 'boolean' ||
            typeof el.keepLinesTogether === 'number' ||
            typeof el.keepLinesTogether === 'string'
              ? String(el.keepLinesTogether)
              : String(Boolean(el.keepLinesTogether));
        }
        if (el.keepWithNext) {
          attrs['data-editor-keep-with-next'] = 'true';
          style.breakAfter = 'avoid';
        } else if (el.keepWithNext === false) {
          attrs['data-editor-keep-with-next'] = 'false';
        }
        if (el.pageBreakAfter) {
          attrs['data-page-break-after'] = 'true';
        }
        if (el.pageBreakBefore !== undefined) {
          attrs['data-editor-page-break-before'] =
            typeof el.pageBreakBefore === 'boolean' ||
            typeof el.pageBreakBefore === 'number' ||
            typeof el.pageBreakBefore === 'string'
              ? String(el.pageBreakBefore)
              : String(Boolean(el.pageBreakBefore));
        }
        if (el.widowControl !== undefined) {
          attrs['data-editor-widow-control'] =
            typeof el.widowControl === 'boolean' ||
            typeof el.widowControl === 'number' ||
            typeof el.widowControl === 'string'
              ? String(el.widowControl)
              : String(Boolean(el.widowControl));
        }
        return {
          ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
          ...(Object.keys(style).length > 0 ? { style } : {}),
        } as DOMElementSpecHint;
      },
    },
    inject: {
      nodeProps: {
        transformProps: ({
          element,
          props,
        }: {
          readonly element?: ElementNode;
          readonly props?: { readonly style?: Record<string, unknown> };
        }) => {
          if (!element) return undefined;
          const out: Record<string, unknown> = {};
          if (element.keepLinesTogether !== undefined) {
            out['data-editor-keep-lines-together'] =
              typeof element.keepLinesTogether === 'boolean' ||
              typeof element.keepLinesTogether === 'number' ||
              typeof element.keepLinesTogether === 'string'
                ? String(element.keepLinesTogether)
                : String(Boolean(element.keepLinesTogether));
          }
          if (element.keepWithNext !== undefined) {
            out['data-editor-keep-with-next'] =
              typeof element.keepWithNext === 'boolean' ||
              typeof element.keepWithNext === 'number' ||
              typeof element.keepWithNext === 'string'
                ? String(element.keepWithNext)
                : String(Boolean(element.keepWithNext));
            if (element.keepWithNext === true) {
              out.style = {
                ...props?.style,
                breakAfter: 'avoid',
              };
            }
          }
          if (element.pageBreakAfter) {
            out['data-page-break-after'] = 'true';
          }
          if (element.pageBreakBefore !== undefined) {
            out['data-editor-page-break-before'] =
              typeof element.pageBreakBefore === 'boolean' ||
              typeof element.pageBreakBefore === 'number' ||
              typeof element.pageBreakBefore === 'string'
                ? String(element.pageBreakBefore)
                : String(Boolean(element.pageBreakBefore));
          }
          if (element.widowControl !== undefined) {
            out['data-editor-widow-control'] =
              typeof element.widowControl === 'boolean' ||
              typeof element.widowControl === 'number' ||
              typeof element.widowControl === 'string'
                ? String(element.widowControl)
                : String(Boolean(element.widowControl));
          }
          return Object.keys(out).length > 0 ? out : undefined;
        },
      },
    },
    key: 'pageFlow',
    options: {
      keepLinesTogether: false,
      keepWithNext: false,
      pageBreakAfter: false,
      pageBreakBefore: false,
      widowControl: false,
    },
    read: ({ editor }) => {
      const readBlock = () => {
        const sel = editor.read.selection();
        const blocks = editor.read.nodes.blocks({
          ...(sel ? { at: sel } : {}),
          mode: 'lowest',
        });
        return blocks[0]?.[0] as Record<string, unknown> | undefined;
      };
      return {
        flow: () => {
          const b = readBlock();
          return {
            ...(typeof b?.keepLinesTogether === 'boolean'
              ? { keepLinesTogether: b.keepLinesTogether }
              : {}),
            ...(typeof b?.keepWithNext === 'boolean'
              ? { keepWithNext: b.keepWithNext }
              : {}),
            ...(typeof b?.pageBreakBefore === 'boolean'
              ? { pageBreakBefore: b.pageBreakBefore }
              : {}),
            ...(typeof b?.widowControl === 'boolean'
              ? { widowControl: b.widowControl }
              : {}),
          };
        },
        keepLinesTogether: () => Boolean(readBlock()?.keepLinesTogether),
        keepWithNext: () => Boolean(readBlock()?.keepWithNext),
        pageBreakBefore: () => Boolean(readBlock()?.pageBreakBefore),
        widowControl: () => Boolean(readBlock()?.widowControl),
      };
    },
  });

/** Core plugin for setting and clearing paragraph border properties. */
export const BaseParagraphBorderPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () =>
        setBlockProps(editor, {
          border: undefined,
          paragraphBorder: undefined,
        }),
      clearBorder: () =>
        setBlockProps(editor, {
          border: undefined,
          paragraphBorder: undefined,
        }),
      set: (border: ParagraphBorder | null | undefined) =>
        setBlockProps(editor, {
          paragraphBorder:
            border == null ? undefined : normalizeParagraphBorder(border),
        }),
      setBorder: (border: ParagraphBorder) =>
        setBlockProps(editor, {
          paragraphBorder: normalizeParagraphBorder(border),
        }),
    }),
    inject: {
      nodeProps: {
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const b = normalizeParagraphBorder(
            (element.paragraphBorder ?? element.border) as
              | ParagraphBorder
              | null
              | undefined
          );
          if (!b) return undefined;
          const width = roundParagraphCssNumber(
            b.width ?? DEFAULT_PARAGRAPH_BORDER_WIDTH
          );
          const borderStyle = b.style ?? DEFAULT_PARAGRAPH_BORDER_STYLE;
          const color = b.color?.trim() || DEFAULT_PARAGRAPH_BORDER_COLOR;
          const stroke = `${width}px ${borderStyle} ${color}`;
          const style: Record<string, string> = {};
          if (b.top) style.borderTop = stroke;
          if (b.bottom) style.borderBottom = stroke;
          if (b.left) style.borderLeft = stroke;
          if (b.right) style.borderRight = stroke;
          if (b.padding !== undefined) {
            style.padding = `${roundParagraphCssNumber(b.padding)}px`;
          }
          return {
            'data-editor-paragraph-border': 'true',
            ...(b.between
              ? { 'data-editor-paragraph-border-between': 'true' }
              : {}),
            ...(Object.keys(style).length > 0 ? { style } : {}),
          };
        },
      },
    },
    key: 'paragraphBorder',
  });

/** Core plugin for setting and clearing paragraph background shading. */
export const BaseParagraphShadingPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () =>
        setBlockProps(editor, {
          paragraphShading: undefined,
          shading: undefined,
        }),
      clearShading: () =>
        setBlockProps(editor, {
          paragraphShading: undefined,
          shading: undefined,
        }),
      set: (shading: string | null | undefined) =>
        setBlockProps(editor, {
          paragraphShading: isParagraphShading(shading) ? shading : undefined,
        }),
      setShading: (shading: string) =>
        setBlockProps(editor, {
          paragraphShading: isParagraphShading(shading) ? shading : undefined,
        }),
    }),
    inject: {
      nodeProps: {
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const shading = element.paragraphShading ?? element.shading;
          return isParagraphShading(shading)
            ? { style: { backgroundColor: shading } }
            : undefined;
        },
      },
    },
    key: 'paragraphShading',
  });

/** Core plugin for subscript and superscript text marks. */
export const BaseScriptPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () => {
        applySelectionMarkValue(editor, 'script', undefined);
        applySelectionMarkValue(editor, 'subscript', undefined);
        return applySelectionMarkValue(editor, 'superscript', undefined);
      },
      set: (value?: 'sub' | 'sup' | (string & {})) => {
        if (value === 'sub') {
          applySelectionMarkValue(editor, 'superscript', undefined);
          applySelectionMarkValue(editor, 'subscript', undefined);
          return applySelectionMarkValue(editor, 'script', 'sub');
        }
        if (value === 'sup') {
          applySelectionMarkValue(editor, 'subscript', undefined);
          applySelectionMarkValue(editor, 'superscript', undefined);
          return applySelectionMarkValue(editor, 'script', 'sup');
        }
        return applySelectionMarkValue(editor, 'script', value);
      },
      toggle: (value?: 'sub' | 'sup' | (string & {})) => {
        const cur = readSelectionMarkValue(editor, 'script');
        const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
        const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
        if (value === 'sub') {
          const active = cur === 'sub' || curSub;
          applySelectionMarkValue(editor, 'superscript', undefined);
          applySelectionMarkValue(editor, 'subscript', undefined);
          return applySelectionMarkValue(
            editor,
            'script',
            active ? undefined : 'sub'
          );
        }
        if (value === 'sup') {
          const active = cur === 'sup' || curSup;
          applySelectionMarkValue(editor, 'subscript', undefined);
          applySelectionMarkValue(editor, 'superscript', undefined);
          return applySelectionMarkValue(
            editor,
            'script',
            active ? undefined : 'sup'
          );
        }
        return false;
      },
      toggleSubscript: () => toggleMarkOnSelection(editor, 'subscript'),
      toggleSuperscript: () => toggleMarkOnSelection(editor, 'superscript'),
    }),
    dom: {
      leaf: (marks) => {
        const tags: string[] = [];
        if (marks.subscript || marks.script === 'sub') tags.push('sub');
        if (marks.superscript || marks.script === 'sup') tags.push('sup');
        return tags.length > 0 ? { tags } : {};
      },
    },
    key: 'script',
    read: ({ editor }) => ({
      isActive: (value?: unknown) => {
        const cur = readSelectionMarkValue(editor, 'script');
        const curSub = Boolean(readSelectionMarkValue(editor, 'subscript'));
        const curSup = Boolean(readSelectionMarkValue(editor, 'superscript'));
        if (value === 'sub') return cur === 'sub' || curSub;
        if (value === 'sup') return cur === 'sup' || curSup;
        return Boolean(cur) || curSub || curSup;
      },
      value: () => {
        const cur = readSelectionMarkValue(editor, 'script');
        if (cur === 'sub' || cur === 'sup') return cur;
        if (readSelectionMarkValue(editor, 'subscript')) return 'sub';
        if (readSelectionMarkValue(editor, 'superscript')) return 'sup';
        return undefined;
      },
    }),
  });

/** Core plugin for block horizontal text alignment. */
export const BaseTextAlignPlugin =
  /*#__PURE__*/
  _defineCorePlugin({
    commands: ({ editor }) => ({
      clear: () =>
        setBlockProps(editor, { align: undefined, textAlign: undefined }),
      set: (align: string | undefined) =>
        setBlockProps(editor, { textAlign: align }),
      setAlign: (align: string | undefined) =>
        setBlockProps(editor, { textAlign: align }),
    }),
    inject: {
      nodeProps: {
        transformProps: ({ element }: { readonly element?: ElementNode }) => {
          if (!element) return undefined;
          const align =
            typeof element.textAlign === 'string'
              ? element.textAlign
              : typeof element.align === 'string'
                ? element.align
                : undefined;
          return align ? { style: { textAlign: align } } : undefined;
        },
      },
    },
    key: 'textAlign',
    options: { defaultAlign: 'left' },
    read: ({ editor }) => ({
      value: () =>
        readSelectionBlockValue<string>(editor, 'textAlign') ??
        readSelectionBlockValue<string>(editor, 'align'),
    }),
  });
