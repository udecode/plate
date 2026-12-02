import {
  type Ancestor,
  BaseParagraphPlugin,
  type ContentSlice,
  definePlugin,
  type Descendant,
  type Editor,
  type Element,
  ElementApi,
  NodeApi,
  PLUGINS,
  property,
  SelectionApi,
  schema,
  target,
  type Value,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { domCommands } from 'platejs/dom';

import {
  extractComponentStateFromRoot,
  isStatusTrackerData,
  isSyncedComponentData,
  isValidSyncedId,
  isVotingTableData,
  parseSyncedRootKey,
  type StatusTrackerData,
  type StructuredSyncedComponentKind,
  summarizeStatusTracker,
  summarizeVotingTable,
  SYNCED_BLOCK_TYPE,
  SYNCED_COMPONENT_STATE_TYPE,
  type SyncedRootKey,
  toSyncedRootKey,
  type VotingTableData,
} from './synced-block-engine';

export type SyncedBlockStatus = 'cycle' | 'loading' | 'ready' | 'unavailable';

export type SyncedBlockSnapshot = Readonly<{
  content: Value;
  detached?: boolean;
  id: string;
  revision: number;
}>;

export type SyncedBlockElementNode = Readonly<{
  childRoots: { body: SyncedRootKey };
  children: [{ text: '' }];
  type: typeof SYNCED_BLOCK_TYPE;
}>;

export type SyncedComponentStateElementNode = Readonly<{
  children: [{ text: '' }];
  componentData: StatusTrackerData | VotingTableData;
  componentKind: StructuredSyncedComponentKind;
  type: typeof SYNCED_COMPONENT_STATE_TYPE;
}>;

export type AttachSyncedBlockPortalInput = Readonly<{
  at?: readonly number[];
  content?: Value;
  syncedId: string;
}>;

type SyncedBlockPluginState = {
  flushBeforeCopy: (() => Promise<void>) | null;
  getStatus: (id: string) => SyncedBlockStatus;
  onCopied: (() => void) | null;
  onCopyError: ((message: string) => void) | null;
  onPasteError: ((message: string) => void) | null;
  onRowLoaded:
    | ((snapshot: SyncedBlockSnapshot, rootValue: Value) => void)
    | null;
  readSyncedBlock: ((id: string) => Promise<SyncedBlockSnapshot | null>) | null;
};

const HTML_SYNCED_ROOT_ATTR = 'data-editor-html-synced-block-root';
const HTML_COMPONENT_STATE_ATTR = 'data-editor-html-synced-component-state';

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const escapeHtml = (value: string): string =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');

const cloneJsonValue = <T>(value: T): T => {
  if (Array.isArray(value)) {
    return value.map((item) => cloneJsonValue(item)) as T;
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      out[k] = cloneJsonValue(v);
    }
    return out as T;
  }
  return value;
};

const emptyParagraph = (): Descendant[] => [
  { children: [{ text: '' }], type: PLUGINS.paragraph },
];

const getSyncedBlockId = (node: unknown): string | null => {
  if (!isPlainObject(node) || node.type !== SYNCED_BLOCK_TYPE) return null;
  if (!isPlainObject(node.childRoots)) return null;
  const bodyKey = node.childRoots.body;
  return typeof bodyKey === 'string' ? parseSyncedRootKey(bodyKey) : null;
};

const collectSliceSyncedIds = (
  nodes: readonly unknown[],
  ids: Set<string>
): void => {
  const stack: unknown[] = [];
  for (let i = nodes.length - 1; i >= 0; i -= 1) stack.push(nodes[i]);

  while (stack.length > 0) {
    const current = stack.pop();
    if (!isPlainObject(current)) continue;
    const id = getSyncedBlockId(current);
    if (id !== null) ids.add(id);
    if (Array.isArray(current.children)) {
      for (let i = current.children.length - 1; i >= 0; i -= 1) {
        stack.push(current.children[i]);
      }
    }
  }
};

export function extractSyncedBlockIdsFromSlice(slice: ContentSlice): string[] {
  const ids = new Set<string>();
  collectSliceSyncedIds(slice.content, ids);
  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      if (parseSyncedRootKey(key) !== null) continue;
      collectSliceSyncedIds(rootNodes, ids);
    }
  }
  return [...ids];
}

export function replaceSyncedSliceRoots(
  slice: ContentSlice,
  rows: ReadonlyMap<string, Value>
): ContentSlice {
  if (rows.size === 0) return slice;

  const ids = extractSyncedBlockIdsFromSlice(slice);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;

  for (const id of ids) {
    const content = rows.get(id);
    if (content === undefined) continue;
    nextRoots ??= { ...slice.roots };
    nextRoots[toSyncedRootKey(id)] = content;
  }

  if (!nextRoots) return slice;
  return { ...slice, roots: nextRoots };
}

export function unwrapSyncedBlocksInSlice(
  slice: ContentSlice,
  idsToUnwrap: ReadonlySet<string>,
  fallbackRoot?: (rootKey: string) => Value | undefined
): ContentSlice {
  if (idsToUnwrap.size === 0) return slice;

  const getReplacement = (id: string): Descendant[] => {
    const bodyKey = toSyncedRootKey(id);
    const source = slice.roots?.[bodyKey] ?? fallbackRoot?.(bodyKey);
    if (!source || source.length === 0) return emptyParagraph();
    return cloneJsonValue([...source]);
  };

  const unwrapNodes = (
    nodes: readonly Descendant[]
  ): { changed: boolean; nodes: Descendant[] } => {
    let changed = false;
    const out: Descendant[] = [];

    for (const node of nodes) {
      const id = getSyncedBlockId(node);
      if (id !== null && idsToUnwrap.has(id)) {
        out.push(...getReplacement(id));
        changed = true;
        continue;
      }
      if (isPlainObject(node) && Array.isArray(node.children)) {
        const inner = unwrapNodes(node.children as readonly Descendant[]);
        if (inner.changed) {
          out.push({ ...node, children: inner.nodes });
          changed = true;
          continue;
        }
      }
      out.push(node);
    }

    return { changed, nodes: out };
  };

  const contentResult = unwrapNodes(slice.content);
  let rootsChanged = false;
  const nextRoots: Record<string, readonly Descendant[]> = {};

  if (slice.roots) {
    for (const [key, rootNodes] of Object.entries(slice.roots)) {
      const id = parseSyncedRootKey(key);
      if (id !== null && idsToUnwrap.has(id)) {
        rootsChanged = true;
        continue;
      }
      if (id === null) {
        const inner = unwrapNodes(rootNodes);
        if (inner.changed) {
          rootsChanged = true;
          nextRoots[key] = inner.nodes;
          continue;
        }
      }
      nextRoots[key] = rootNodes;
    }
  }

  if (!contentResult.changed && !rootsChanged) return slice;

  const firstId = getSyncedBlockId(slice.content[0]);
  const lastId = getSyncedBlockId(slice.content.at(-1));
  const openStart =
    firstId !== null && idsToUnwrap.has(firstId) ? 0 : slice.openStart;
  const openEnd =
    lastId !== null && idsToUnwrap.has(lastId) ? 0 : slice.openEnd;

  const keptRootKeys = Object.keys(nextRoots);
  return keptRootKeys.length > 0
    ? {
        content: contentResult.nodes,
        openEnd,
        openStart,
        roots: nextRoots,
      }
    : {
        content: contentResult.nodes,
        openEnd,
        openStart,
      };
}

export function buildSyncedBlockCopySlice(
  editor: Editor,
  element: Element
): ContentSlice {
  const childRoots =
    'childRoots' in element && isPlainObject(element.childRoots)
      ? element.childRoots
      : null;
  const bodyKey = typeof childRoots?.body === 'string' ? childRoots.body : null;
  const bodyRoot = bodyKey ? editor.read.value().roots?.[bodyKey] : undefined;

  return {
    content: [element],
    openEnd: 0,
    openStart: 0,
    roots: bodyKey && bodyRoot ? { [bodyKey]: bodyRoot } : {},
  };
}

export function writeSyncedBlockSlice(
  editor: Editor,
  transfer: Pick<DataTransfer, 'getData' | 'setData'>,
  element: Element
): void {
  const slice = buildSyncedBlockCopySlice(editor, element);
  const bodyRoot = slice.roots ? Object.values(slice.roots)[0] : undefined;
  const state = bodyRoot ? extractComponentStateFromRoot(bodyRoot) : null;
  const plainText = state
    ? state.componentKind === 'voting_table'
      ? `${state.componentData.title} (${summarizeVotingTable(state.componentData).totalVotes} votes)`
      : `${state.componentData.title} (${summarizeStatusTracker(state.componentData).completionPercent}% complete)`
    : bodyRoot
      ? bodyRoot.map((node) => NodeApi.string(node)).join('\n')
      : '';
  const html =
    plainText.length > 0
      ? `<div>${plainText
          .split('\n')
          .map((line) => `<div>${line ? escapeHtml(line) : '<br>'}</div>`)
          .join('')}</div>`
      : '<span></span>';

  editor.api.dom.clipboard.writeSlice(transfer, {
    formats: { 'text/html': html },
    slice,
  });
}

const isTableNode = (node: Ancestor): boolean =>
  ElementApi.isElement(node) &&
  (node.type === PLUGINS.table ||
    node.type === PLUGINS.tableCell ||
    node.type === PLUGINS.tableRow);

export function isEditorProposing(editor: Editor): boolean {
  const authored = editor.plugin(AuthoredPlugin);
  if (!authored.installed) return false;
  const view = authored.read.view();
  return 'intent' in view && view.intent === 'propose';
}

const mustUnwrapAtSelection = (
  editor: Editor,
  selection: ReturnType<Editor['read']['selection']>,
  hasTableAbove: (
    at: NonNullable<ReturnType<Editor['read']['selection']>>
  ) => boolean
): boolean => {
  if (isEditorProposing(editor)) return true;
  if (!selection) return false;
  const root = SelectionApi.root(selection);
  if (root !== undefined && parseSyncedRootKey(root) !== null) return true;
  return hasTableAbove(selection);
};

const mustUnwrapInEditor = (editor: Editor): boolean =>
  mustUnwrapAtSelection(editor, editor.read.selection(), (selection) => {
    const at = SelectionApi.isNode(selection) ? selection.paths[0] : selection;
    if (!at) return false;
    return Boolean(editor.read.nodes.above({ at, match: isTableNode }));
  });

/**
 * Attach a synced block portal in one undoable transaction using
 * `tx.roots.create` (when absent) + `tx.nodes.insert`.
 *
 * Unlike `slice.replace`, this skips `renewContentSlice` cloning inside
 * `SyncClient`-bound rooms so the pasted/inserted portal keeps its canonical
 * `synced:<id>` root key instead of silently cloning to `synced:<id>:copy:*`.
 */
export function attachSyncedBlockPortal(
  editor: Editor,
  input: AttachSyncedBlockPortalInput
): boolean {
  if (!isValidSyncedId(input.syncedId)) return false;
  if (editor.read.view.isReadOnly() || isEditorProposing(editor)) return false;

  const rootKey = toSyncedRootKey(input.syncedId);
  const existingRoots = new Set(editor.read.roots().map((r) => r.root));
  const content =
    input.content && input.content.length > 0
      ? cloneJsonValue(input.content)
      : (emptyParagraph() as Value);

  editor.update((tx) => {
    if (!existingRoots.has(rootKey)) {
      tx.roots.create(rootKey, content);
    }
    const element: SyncedBlockElementNode = {
      childRoots: { body: rootKey },
      children: [{ text: '' }],
      type: SYNCED_BLOCK_TYPE,
    };
    if (input.at) {
      tx.nodes.insert(element, { at: [...input.at] });
    } else {
      tx.nodes.insert(element);
    }
  });

  return true;
}

/**
 * Notion-style single-portal `Unsync`: unwraps the `synced_block` host at
 * `path` into independent local copies of its body blocks in one undoable
 * transaction. Refuses in `propose` or read-only mode.
 */
export function unsyncSyncedBlockPortal(
  editor: Editor,
  path: readonly number[]
): boolean {
  if (editor.read.view.isReadOnly() || isEditorProposing(editor)) return false;

  const entry = editor.read.nodes.get(path);
  if (!entry || !ElementApi.isElement(entry[0])) return false;

  const id = getSyncedBlockId(entry[0]);
  if (id === null) return false;

  const rootKey = toSyncedRootKey(id);
  const bodyNodes = editor.read.value().roots?.[rootKey];
  const replacements: Descendant[] =
    bodyNodes && bodyNodes.length > 0
      ? cloneJsonValue([...bodyNodes])
      : emptyParagraph();

  // Strip synced_component_state into a readable summary paragraph on plain Unsync
  // so unwrapped local content stays editable prose.
  const state = extractComponentStateFromRoot(replacements);
  const finalBlocks: Descendant[] = state
    ? state.componentKind === 'voting_table'
      ? [
          {
            children: [
              {
                text: `${state.componentData.title}: ${summarizeVotingTable(
                  state.componentData
                )
                  .options.map((o) => `${o.label} (${o.count})`)
                  .join(', ')}`,
              },
            ],
            type: PLUGINS.paragraph,
          },
        ]
      : [
          {
            children: [
              {
                text: `${state.componentData.title}: ${state.componentData.items
                  .map((i) => `${i.title} [${i.status}]`)
                  .join(', ')}`,
              },
            ],
            type: PLUGINS.paragraph,
          },
        ]
    : replacements.map((node) => {
        if (isPlainObject(node) && 'id' in node) {
          const { id: _dropId, ...rest } = node;
          return rest;
        }
        return node;
      });

  editor.update((tx) => {
    tx.nodes.remove({ at: [...path] });
    tx.nodes.insert(finalBlocks, { at: [...path] });
  });

  return true;
}

/**
 * Post-HTML-decode helper: Plate's core `htmlDecode` mints fresh
 * `synced_block:<nanoid>` content-root keys on decode. When an element carried
 * `data-editor-html-synced-block-root` (stored in `relinkRootKey` by decode),
 * this helper restores the canonical `synced:<id>` root key and deduplicates
 * shared roots across multiple hosts in one document.
 */
export function relinkHtmlSyncedRoots<T>(document: T): T {
  if (!isPlainObject(document)) return document;
  const { children } = document;
  const roots = isPlainObject(document.roots) ? document.roots : {};
  if (!Array.isArray(children)) return document;

  const nextRoots: Record<string, unknown> = { ...roots };
  const replacedKeys = new Set<string>();

  const rewriteNodes = (nodes: readonly unknown[]): unknown[] =>
    nodes.map((node) => {
      if (!isPlainObject(node)) return node;
      if (
        node.type === SYNCED_BLOCK_TYPE &&
        typeof node.htmlSyncedRoot === 'string' &&
        isPlainObject(node.childRoots)
      ) {
        const canonicalId = parseSyncedRootKey(node.htmlSyncedRoot);
        const generatedKey = node.childRoots.body;
        if (canonicalId !== null && typeof generatedKey === 'string') {
          const canonicalKey = toSyncedRootKey(canonicalId);
          if (
            nextRoots[canonicalKey] === undefined &&
            nextRoots[generatedKey] !== undefined
          ) {
            nextRoots[canonicalKey] = nextRoots[generatedKey];
          }
          if (generatedKey !== canonicalKey) {
            replacedKeys.add(generatedKey);
          }
          const { htmlSyncedRoot: _drop, ...rest } = node;
          return {
            ...rest,
            childRoots: { ...node.childRoots, body: canonicalKey },
          };
        }
      }
      if (Array.isArray(node.children)) {
        return { ...node, children: rewriteNodes(node.children) };
      }
      return node;
    });

  const nextChildren = rewriteNodes(children);
  for (const oldKey of replacedKeys) {
    delete nextRoots[oldKey];
  }

  return {
    ...document,
    children: nextChildren,
    roots: nextRoots,
  };
}

const isStructuredComponentKind = (
  value: unknown
): value is StructuredSyncedComponentKind =>
  value === 'voting_table' || value === 'status_tracker';

/**
 * Server-safe void block stored INSIDE a shared `synced:<id>` content root to
 * hold canonical Loop Voting Table or Status Tracker state so every portal
 * sharing `synced:<id>` mirrors automatically with one undo history and one ACL.
 */
export const BaseSyncedComponentStatePlugin = definePlugin(
  'syncedComponentState',
  {
    schema: () => ({
      element: {
        type: SYNCED_COMPONENT_STATE_TYPE,
        void: 'block',
      },
      properties: {
        componentData: schema.elementProperty(
          property.json({
            validate: (value): value is StatusTrackerData | VotingTableData =>
              isVotingTableData(value) || isStatusTrackerData(value),
            validationVersion: 1,
          }),
          {
            copy: 'preserve',
            split: 'drop',
            target: target.types([SYNCED_COMPONENT_STATE_TYPE]),
            typeChange: 'preserve-if-allowed',
          }
        ),
        componentKind: schema.elementProperty(
          property.enum(['voting_table', 'status_tracker']),
          {
            copy: 'preserve',
            split: 'drop',
            target: target.types([SYNCED_COMPONENT_STATE_TYPE]),
            typeChange: 'preserve-if-allowed',
          }
        ),
      },
    }),
    formats: ({ defineFormats }) =>
      defineFormats({
        html: {
          decode: ({ element, preserve }) => {
            const raw = element.getAttribute(HTML_COMPONENT_STATE_ATTR);
            if (!raw) return undefined;
            try {
              const parsed: unknown = JSON.parse(raw);
              if (!isPlainObject(parsed)) return undefined;
              const kind = parsed.componentKind;
              const data = parsed.componentData;
              if (
                !isStructuredComponentKind(kind) ||
                !isSyncedComponentData(kind, data)
              ) {
                return undefined;
              }
              preserve(HTML_COMPONENT_STATE_ATTR);
              return {
                children: [{ text: '' }],
                componentData: data as StatusTrackerData | VotingTableData,
                componentKind: kind,
                type: SYNCED_COMPONENT_STATE_TYPE,
              };
            } catch {
              return undefined;
            }
          },
          encode: ({ node }) => {
            const kind = (node as Record<string, unknown>).componentKind;
            const data = (node as Record<string, unknown>).componentData;
            if (
              !isStructuredComponentKind(kind) ||
              !isSyncedComponentData(kind, data)
            ) {
              return { tag: 'div' };
            }
            return {
              attributes: {
                [HTML_COMPONENT_STATE_ATTR]: JSON.stringify({
                  componentData: data,
                  componentKind: kind,
                }),
              },
              tag: 'div',
            };
          },
          match: [
            { attributes: { [HTML_COMPONENT_STATE_ATTR]: true }, tag: 'div' },
          ],
          priority: 20,
        },
        markdown: {
          tag: SYNCED_COMPONENT_STATE_TYPE,
        },
        plainText: {
          encode: ({ node }) => {
            const kind = (node as Record<string, unknown>).componentKind;
            const data = (node as Record<string, unknown>).componentData;
            if (kind === 'voting_table' && isVotingTableData(data)) {
              const summary = summarizeVotingTable(data);
              return `${data.title} (${summary.uniqueVoters.length}/${summary.quorum} quorum)`;
            }
            if (kind === 'status_tracker' && isStatusTrackerData(data)) {
              const summary = summarizeStatusTracker(data);
              return `${data.title} (${summary.completedCount}/${summary.totalItems} completed)`;
            }
            return '';
          },
        },
      }),
  }
);

/**
 * Server-safe copied synced-block plugin built directly on Plite's
 * `ownership: 'shared'` content root substrate.
 *
 * Host elements hold ONLY `childRoots: { body: 'synced:<id>' }` (never
 * duplicated component payloads). Nested `synced_block` elements inside `body`
 * are rejected at schema level to keep live editors flat and prevent
 * recursive `EditorStatic` / DOCX export errors.
 */
export const BaseSyncedBlockPlugin = definePlugin('syncedBlock', {
  dependencies: [BaseParagraphPlugin, BaseSyncedComponentStatePlugin],
  initialState: (): SyncedBlockPluginState => ({
    flushBeforeCopy: null,
    getStatus: () => 'ready',
    onCopied: null,
    onCopyError: null,
    onPasteError: null,
    onRowLoaded: null,
    readSyncedBlock: null,
  }),
  schema: ({ plugins }) => ({
    element: {
      contentRoots: {
        body: {
          content: schema.content.all(
            [
              plugins.blockContent(),
              schema.content.not(schema.content.types([SYNCED_BLOCK_TYPE])),
            ],
            { default: { type: PLUGINS.paragraph }, min: 1 }
          ),
          ownership: 'shared',
        },
      },
      type: SYNCED_BLOCK_TYPE,
      void: 'block',
    },
    properties: {
      htmlSyncedRoot: schema.elementProperty(property.string(), {
        copy: 'drop',
        role: 'metadata',
        split: 'drop',
        target: target.types([SYNCED_BLOCK_TYPE]),
        typeChange: 'drop',
      }),
    },
  }),
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      html: {
        decode: ({ element, preserve }) => {
          const rawRoot = element.getAttribute(HTML_SYNCED_ROOT_ATTR);
          if (rawRoot && parseSyncedRootKey(rawRoot) !== null) {
            preserve(HTML_SYNCED_ROOT_ATTR);
            return {
              children: [{ text: '' }],
              htmlSyncedRoot: rawRoot,
              type: SYNCED_BLOCK_TYPE,
            };
          }
          return {
            children: [{ text: '' }],
            type: SYNCED_BLOCK_TYPE,
          };
        },
        encode: ({ node }) => {
          const childRoots = isPlainObject(node.childRoots)
            ? node.childRoots
            : null;
          const bodyKey =
            typeof childRoots?.body === 'string' ? childRoots.body : undefined;
          return {
            attributes: bodyKey
              ? { [HTML_SYNCED_ROOT_ATTR]: bodyKey }
              : undefined,
            tag: 'section',
          };
        },
        match: [
          { attributes: { [HTML_SYNCED_ROOT_ATTR]: true }, tag: 'section' },
        ],
        priority: 20,
      },
      markdown: {
        tag: type,
      },
    }),
}).extend(({ editor, store }) => {
  let active = true;

  const isSingleSyncedPortalSlice = (slice: ContentSlice): string | null => {
    if (slice.content.length !== 1) return null;
    return getSyncedBlockId(slice.content[0]);
  };

  const applyMixedSyncedSlice = (
    tx: Readonly<{
      roots: Readonly<{ create: (root: string, value: Value) => unknown }>;
      slice: Readonly<{ replace: (slice: ContentSlice) => unknown }>;
    }>,
    slice: ContentSlice,
    existingRoots: ReadonlySet<string>
  ): void => {
    const remainingRoots: Record<string, readonly Descendant[]> = {};
    let hasRemainingRoots = false;

    if (slice.roots) {
      for (const [key, rootNodes] of Object.entries(slice.roots)) {
        if (parseSyncedRootKey(key) !== null) {
          if (!existingRoots.has(key)) {
            tx.roots.create(
              key,
              rootNodes.length > 0
                ? (cloneJsonValue([...rootNodes]) as Value)
                : (emptyParagraph() as Value)
            );
          }
          continue;
        }
        remainingRoots[key] = rootNodes;
        hasRemainingRoots = true;
      }
    }

    const sanitizedSlice: ContentSlice = hasRemainingRoots
      ? {
          content: slice.content,
          openEnd: slice.openEnd,
          openStart: slice.openStart,
          roots: remainingRoots,
        }
      : {
          content: slice.content,
          openEnd: slice.openEnd,
          openStart: slice.openStart,
        };

    tx.slice.replace(sanitizedSlice);
  };

  const resolveCrossPagePaste = async (
    slice: ContentSlice,
    sliceIds: readonly string[],
    missingIds: readonly string[],
    readSyncedBlock: NonNullable<SyncedBlockPluginState['readSyncedBlock']>
  ) => {
    let fetched: Array<{ id: string; row: SyncedBlockSnapshot | null }>;

    try {
      fetched = await Promise.all(
        missingIds.map(async (id) => ({
          id,
          row: await readSyncedBlock(id),
        }))
      );
    } catch {
      if (!active) return;
      store.get('onPasteError')?.('Could not paste synced block.');
      return;
    }

    if (!active || editor.read.view.isReadOnly() || !editor.read.selection()) {
      return;
    }

    const fetchedRows = new Map<string, Value>();
    const loadedSnapshots: SyncedBlockSnapshot[] = [];
    const nullIds = new Set<string>();

    for (const { id, row } of fetched) {
      if (row && !row.detached) {
        fetchedRows.set(id, row.content);
        loadedSnapshots.push(row);
      } else {
        nullIds.add(id);
      }
    }

    const withFetchedRoots = replaceSyncedSliceRoots(slice, fetchedRows);

    if (mustUnwrapInEditor(editor)) {
      const unwrapped = unwrapSyncedBlocksInSlice(
        withFetchedRoots,
        new Set(sliceIds),
        (key) => editor.read.value().roots?.[key]
      );
      editor.update.slice.replace(unwrapped);
      return;
    }

    const singleId = isSingleSyncedPortalSlice(withFetchedRoots);
    if (singleId !== null && !nullIds.has(singleId)) {
      const canonicalContent =
        fetchedRows.get(singleId) ??
        (withFetchedRoots.roots?.[toSyncedRootKey(singleId)] as
          | Value
          | undefined);
      const existingBefore = new Set(editor.read.roots().map((e) => e.root));
      attachSyncedBlockPortal(editor, {
        content: canonicalContent,
        syncedId: singleId,
      });

      const onRowLoaded = store.get('onRowLoaded');
      if (onRowLoaded && !existingBefore.has(toSyncedRootKey(singleId))) {
        const snapshot = loadedSnapshots.find((s) => s.id === singleId);
        const landedRoot =
          editor.read.value().roots?.[toSyncedRootKey(singleId)];
        if (snapshot && landedRoot !== undefined) {
          onRowLoaded(snapshot, landedRoot);
        }
      }
      return;
    }

    const resolvedSlice =
      nullIds.size > 0
        ? unwrapSyncedBlocksInSlice(
            withFetchedRoots,
            nullIds,
            (key) => editor.read.value().roots?.[key]
          )
        : withFetchedRoots;

    const existingBefore = new Set(editor.read.roots().map((e) => e.root));
    const newlyAttached = loadedSnapshots.filter(
      (snapshot) => !existingBefore.has(toSyncedRootKey(snapshot.id))
    );

    editor.update((tx) => {
      applyMixedSyncedSlice(tx, resolvedSlice, existingBefore);
    });

    const onRowLoaded = store.get('onRowLoaded');
    if (!onRowLoaded) return;
    const landedRoots = editor.read.value().roots;
    for (const snapshot of newlyAttached) {
      const landedRoot = landedRoots?.[toSyncedRootKey(snapshot.id)];
      if (landedRoot !== undefined) {
        onRowLoaded(snapshot, landedRoot);
      }
    }
  };

  return {
    activate: ({ onCleanup }) => {
      onCleanup(() => {
        active = false;
      });
    },
    commands: ({ around }) => [
      around(domCommands.insertData, ({ input, next, state }) => {
        const read = editor.api.dom.clipboard.readSlice(input);
        if (read.kind !== 'slice') return next();

        const sliceIds = extractSyncedBlockIdsFromSlice(read.slice);
        if (sliceIds.length === 0) return next();

        const existingRoots = new Set(state.roots().map((entry) => entry.root));
        const readExistingRoot = (key: string): Value | undefined =>
          existingRoots.has(key) ? state.root(key) : undefined;

        const unwrapTarget = mustUnwrapAtSelection(
          editor,
          state.selection(),
          (selection) => {
            const at = SelectionApi.isNode(selection)
              ? selection.paths[0]
              : selection;
            if (!at) return false;
            return Boolean(state.nodes.above({ at, match: isTableNode }));
          }
        );

        if (unwrapTarget) {
          const unwrapped = unwrapSyncedBlocksInSlice(
            read.slice,
            new Set(sliceIds),
            readExistingRoot
          );
          return state.transaction((tx) => {
            tx.slice.replace(unwrapped);
          });
        }

        const missingIds = sliceIds.filter(
          (id) => !existingRoots.has(toSyncedRootKey(id))
        );

        if (missingIds.length === 0) {
          const singleId = isSingleSyncedPortalSlice(read.slice);
          if (singleId !== null) {
            const rootKey = toSyncedRootKey(singleId);
            return state.transaction((tx) => {
              tx.nodes.insert({
                childRoots: { body: rootKey },
                children: [{ text: '' }],
                type: SYNCED_BLOCK_TYPE,
              });
            });
          }
          return state.transaction((tx) => {
            applyMixedSyncedSlice(tx, read.slice, existingRoots);
          });
        }

        const readSyncedBlock = store.get('readSyncedBlock');
        if (!readSyncedBlock) {
          const unwrapped = unwrapSyncedBlocksInSlice(
            read.slice,
            new Set(missingIds),
            readExistingRoot
          );
          return state.transaction((tx) => {
            applyMixedSyncedSlice(tx, unwrapped, existingRoots);
          });
        }

        void resolveCrossPagePaste(
          read.slice,
          sliceIds,
          missingIds,
          readSyncedBlock
        );

        return state.transaction(() => {});
      }),
    ],
  };
});
