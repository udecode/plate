import {
  type Ancestor,
  BaseLinkPlugin,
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
import { BaseReferencePlugin } from 'platejs/reference';
import {
  type DocId,
  formatDocUrl,
  parseDocUrl,
  type Workspace,
} from 'platejs/workspace';

import {
  extractComponentStateFromRoot,
  type FindUnlinkedMentionsOptions,
  findWorkspaceUnlinkedMentions,
  isStatusTrackerData,
  isSyncedComponentData,
  isValidSyncedId,
  isValidSyncedTransclusionRole,
  isValidSyncedTransclusionScope,
  isVotingTableData,
  parseSyncedDocUrl,
  parseSyncedRootKey,
  type StatusTrackerData,
  type StructuredSyncedComponentKind,
  summarizeStatusTracker,
  summarizeVotingTable,
  SYNCED_BLOCK_TYPE,
  SYNCED_COMPONENT_STATE_TYPE,
  type SyncedRootKey,
  type SyncedTransclusionRole,
  type SyncedTransclusionScope,
  toSyncedRootKey,
  type UnlinkedMentionCandidate,
  type UnlinkedMentionDocument,
  type UnlinkedMentionTarget,
  type VotingTableData,
} from './synced-block-engine';

export type SyncedBlockEditor = NonNullable<
  ReturnType<ReturnType<Workspace['doc']>['editor']>
>;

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
  docUrl?: string;
  sourceTitle?: string;
  transclusionRole?: SyncedTransclusionRole;
  transclusionScope?: SyncedTransclusionScope;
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
  docUrl?: string;
  sourceTitle?: string;
  syncedId: string;
  transclusionRole?: SyncedTransclusionRole;
  transclusionScope?: SyncedTransclusionScope;
}>;

type SyncedBlockPluginState = {
  excludedBodyTypes: readonly string[];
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
const HTML_SYNCED_DOC_URL_ATTR = 'data-editor-html-synced-block-doc-url';
const HTML_SYNCED_ROLE_ATTR = 'data-editor-html-synced-block-role';
const HTML_SYNCED_SCOPE_ATTR = 'data-editor-html-synced-block-scope';
const HTML_SYNCED_SOURCE_TITLE_ATTR =
  'data-editor-html-synced-block-source-title';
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

export function isEditorProposing(editor: SyncedBlockEditor): boolean {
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
  editor: SyncedBlockEditor,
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
      ...(input.docUrl && parseSyncedDocUrl(input.docUrl) !== null
        ? { docUrl: input.docUrl }
        : {}),
      ...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
      ...(input.transclusionRole
        ? { transclusionRole: input.transclusionRole }
        : {}),
      ...(input.transclusionScope
        ? { transclusionScope: input.transclusionScope }
        : {}),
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
  editor: SyncedBlockEditor,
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
const defaultSyncedBlockState: SyncedBlockPluginState = {
  excludedBodyTypes: [],
  flushBeforeCopy: null,
  getStatus: () => 'ready',
  onCopied: null,
  onCopyError: null,
  onPasteError: null,
  onRowLoaded: null,
  readSyncedBlock: null,
};

export const BaseSyncedBlockPlugin = definePlugin('syncedBlock', {
  dependencies: [BaseParagraphPlugin, BaseSyncedComponentStatePlugin],
  initialState: defaultSyncedBlockState,
  schema: ({ initialState, plugins }) => ({
    element: {
      contentRoots: {
        body: {
          content: schema.content.all(
            [
              plugins.blockContent(),
              schema.content.not(
                schema.content.types([
                  SYNCED_BLOCK_TYPE,
                  ...(initialState?.excludedBodyTypes ?? []),
                ])
              ),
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
      docUrl: schema.elementProperty(
        property.string({
          validate: (value): value is string =>
            typeof value === 'string' && parseSyncedDocUrl(value) !== null,
          validationVersion: 1,
        }),
        {
          copy: 'preserve',
          role: 'metadata',
          split: 'drop',
          target: target.types([SYNCED_BLOCK_TYPE]),
          typeChange: 'drop',
        }
      ),
      htmlSyncedRoot: schema.elementProperty(property.string(), {
        copy: 'drop',
        role: 'metadata',
        split: 'drop',
        target: target.types([SYNCED_BLOCK_TYPE]),
        typeChange: 'drop',
      }),
      sourceTitle: schema.elementProperty(property.string(), {
        copy: 'preserve',
        role: 'metadata',
        split: 'drop',
        target: target.types([SYNCED_BLOCK_TYPE]),
        typeChange: 'drop',
      }),
      transclusionRole: schema.elementProperty(
        property.enum(['source', 'embed']),
        {
          copy: 'preserve',
          role: 'metadata',
          split: 'drop',
          target: target.types([SYNCED_BLOCK_TYPE]),
          typeChange: 'drop',
        }
      ),
      transclusionScope: schema.elementProperty(
        property.enum(['block', 'section', 'document']),
        {
          copy: 'preserve',
          role: 'metadata',
          split: 'drop',
          target: target.types([SYNCED_BLOCK_TYPE]),
          typeChange: 'drop',
        }
      ),
    },
  }),
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      html: {
        decode: ({ element, preserve }) => {
          const rawRoot = element.getAttribute(HTML_SYNCED_ROOT_ATTR);
          const rawDocUrl = element.getAttribute(HTML_SYNCED_DOC_URL_ATTR);
          const rawRole = element.getAttribute(HTML_SYNCED_ROLE_ATTR);
          const rawScope = element.getAttribute(HTML_SYNCED_SCOPE_ATTR);
          const rawSourceTitle = element.getAttribute(
            HTML_SYNCED_SOURCE_TITLE_ATTR
          );

          const meta: Record<string, unknown> = {};
          if (rawDocUrl && parseSyncedDocUrl(rawDocUrl) !== null) {
            preserve(HTML_SYNCED_DOC_URL_ATTR);
            meta.docUrl = rawDocUrl;
          }
          if (rawRole && isValidSyncedTransclusionRole(rawRole)) {
            preserve(HTML_SYNCED_ROLE_ATTR);
            meta.transclusionRole = rawRole;
          }
          if (rawScope && isValidSyncedTransclusionScope(rawScope)) {
            preserve(HTML_SYNCED_SCOPE_ATTR);
            meta.transclusionScope = rawScope;
          }
          if (rawSourceTitle && rawSourceTitle.trim().length > 0) {
            preserve(HTML_SYNCED_SOURCE_TITLE_ATTR);
            meta.sourceTitle = rawSourceTitle.trim();
          }

          if (rawRoot && parseSyncedRootKey(rawRoot) !== null) {
            preserve(HTML_SYNCED_ROOT_ATTR);
            return {
              ...meta,
              children: [{ text: '' }],
              htmlSyncedRoot: rawRoot,
              type: SYNCED_BLOCK_TYPE,
            };
          }
          return {
            ...meta,
            children: [{ text: '' }],
            type: SYNCED_BLOCK_TYPE,
          };
        },
        encode: ({ node }) => {
          const record = node as Record<string, unknown>;
          const childRoots = isPlainObject(record.childRoots)
            ? record.childRoots
            : null;
          const bodyKey =
            typeof childRoots?.body === 'string' ? childRoots.body : undefined;
          const attrs: Record<string, string> = {};
          if (bodyKey) attrs[HTML_SYNCED_ROOT_ATTR] = bodyKey;
          if (
            typeof record.docUrl === 'string' &&
            parseSyncedDocUrl(record.docUrl) !== null
          ) {
            attrs[HTML_SYNCED_DOC_URL_ATTR] = record.docUrl;
          }
          if (isValidSyncedTransclusionRole(record.transclusionRole)) {
            attrs[HTML_SYNCED_ROLE_ATTR] = record.transclusionRole;
          }
          if (isValidSyncedTransclusionScope(record.transclusionScope)) {
            attrs[HTML_SYNCED_SCOPE_ATTR] = record.transclusionScope;
          }
          if (
            typeof record.sourceTitle === 'string' &&
            record.sourceTitle.length > 0
          ) {
            attrs[HTML_SYNCED_SOURCE_TITLE_ATTR] = record.sourceTitle;
          }
          return {
            attributes: Object.keys(attrs).length > 0 ? attrs : undefined,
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

export type AttachWorkspaceTransclusionInput = Readonly<{
  at?: readonly number[];
  blockId?: string;
  scope?: SyncedTransclusionScope;
  sourceDocId: DocId;
  syncedId?: string;
  targetDocId: DocId;
}>;

export type AttachWorkspaceTransclusionResult =
  | Readonly<{ docUrl: string; ok: true; syncedId: string }>
  | Readonly<{
      ok: false;
      reason:
        | 'cycle'
        | 'invalid-synced-id'
        | 'source-block-not-found'
        | 'source-unavailable'
        | 'target-unavailable';
    }>;

const findTopLevelBlockById = (
  children: readonly Descendant[],
  blockId: string
): Readonly<{ index: number; node: Element }> | null => {
  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (
      ElementApi.isElement(child) &&
      (child as Record<string, unknown>).id === blockId
    ) {
      return { index: i, node: child };
    }
  }
  return null;
};

/**
 * Insert a live editable two-way synced transclusion in `targetDocId` pointing
 * at `sourceDocId` (block, section, or document scope), refusing cyclic embeds
 * via `workspace.graph.wouldCreateCycle`.
 */
export function attachWorkspaceTransclusion(
  workspace: Workspace,
  input: AttachWorkspaceTransclusionInput
): AttachWorkspaceTransclusionResult {
  if (input.targetDocId === input.sourceDocId) {
    return { ok: false, reason: 'cycle' };
  }
  if (
    workspace.graph.wouldCreateCycle(input.targetDocId, input.sourceDocId, {
      kind: 'embed',
    })
  ) {
    return { ok: false, reason: 'cycle' };
  }

  const sourceHandle = workspace.doc(input.sourceDocId);
  const targetHandle = workspace.doc(input.targetDocId);
  const sourceEditor = sourceHandle.editor();
  const targetEditor = targetHandle.editor();

  if (!sourceEditor) return { ok: false, reason: 'source-unavailable' };
  if (!targetEditor) return { ok: false, reason: 'target-unavailable' };

  const scope: SyncedTransclusionScope = input.scope ?? 'block';
  const derivedSyncedId =
    input.syncedId ??
    input.blockId ??
    `${input.sourceDocId}-${scope}`.replaceAll(/[^A-Za-z0-9._-]/g, '-');
  if (!isValidSyncedId(derivedSyncedId)) {
    return { ok: false, reason: 'invalid-synced-id' };
  }

  const sourceValue = sourceEditor.read.value();
  const rootKey = toSyncedRootKey(derivedSyncedId);
  let content: Value | undefined;

  if (sourceValue.roots?.[rootKey]) {
    content = cloneJsonValue(sourceValue.roots[rootKey]);
  } else if (input.blockId) {
    const found = findTopLevelBlockById(sourceValue.children, input.blockId);
    if (!found) return { ok: false, reason: 'source-block-not-found' };
    content = [cloneJsonValue(found.node)];
  } else {
    const nonSyncedBlocks = sourceValue.children.filter(
      (node) => !ElementApi.isElement(node) || node.type !== SYNCED_BLOCK_TYPE
    );
    content =
      nonSyncedBlocks.length > 0
        ? cloneJsonValue(nonSyncedBlocks)
        : (emptyParagraph() as Value);
  }

  const docUrl = formatDocUrl(
    input.blockId
      ? { blockId: input.blockId, id: input.sourceDocId }
      : { id: input.sourceDocId }
  );
  const sourceTitle = sourceHandle.summary()?.title ?? input.sourceDocId;

  const attached = attachSyncedBlockPortal(targetEditor, {
    ...(input.at ? { at: input.at } : {}),
    content,
    docUrl,
    sourceTitle,
    syncedId: derivedSyncedId,
    transclusionRole: 'embed',
    transclusionScope: scope,
  });

  if (!attached) return { ok: false, reason: 'target-unavailable' };
  return { docUrl, ok: true, syncedId: derivedSyncedId };
}

export type WorkspaceSyncedHostInfo = Readonly<{
  documentId: DocId;
  isOriginal?: boolean;
  title: string;
}>;

export type WorkspaceSyncedTransclusionController = Readonly<{
  dispose: () => void;
  getHosts: (syncedId: string) => readonly WorkspaceSyncedHostInfo[];
  syncDoc: (docId: DocId) => void;
  unsyncAll: (syncedId: string) => void;
}>;

const serializeRootFingerprint = (value: unknown): string =>
  JSON.stringify(value);

const collectDocSyncedHostMeta = (
  editor: SyncedBlockEditor
): ReadonlyMap<
  string,
  Readonly<{ docUrl?: string; role?: SyncedTransclusionRole }>
> => {
  const map = new Map<
    string,
    Readonly<{ docUrl?: string; role?: SyncedTransclusionRole }>
  >();
  for (const node of editor.read.value().children) {
    const id = getSyncedBlockId(node);
    if (id === null || !isPlainObject(node)) continue;
    map.set(id, {
      ...(typeof node.docUrl === 'string' ? { docUrl: node.docUrl } : {}),
      ...(isValidSyncedTransclusionRole(node.transclusionRole)
        ? { role: node.transclusionRole }
        : {}),
    });
  }
  return map;
};

/**
 * Propagate one updated `synced:<id>` root from `sourceDocId` across every
 * other hydrated document in `workspace` (covering both shared synced portals
 * and direct `doc://<origin>#<blockId>` transclusions).
 */
export function syncWorkspaceSyncedRoot(
  workspace: Workspace,
  sourceDocId: DocId,
  syncedId: string,
  content: Value
): readonly DocId[] {
  const rootKey = toSyncedRootKey(syncedId);
  const nextFingerprint = serializeRootFingerprint(content);
  const updated: DocId[] = [];

  const sourceEditor = workspace.doc(sourceDocId).editor();
  const sourceHostMeta = sourceEditor
    ? collectDocSyncedHostMeta(sourceEditor).get(syncedId)
    : undefined;
  const parsedSourceUrl = sourceHostMeta?.docUrl
    ? parseDocUrl(sourceHostMeta.docUrl)
    : null;

  for (const summary of workspace.list()) {
    if (summary.id === sourceDocId) continue;
    const editor = workspace.doc(summary.id).editor();
    if (!editor) continue;

    const currentRoot = editor.read.value().roots?.[rootKey];
    if (currentRoot !== undefined) {
      if (serializeRootFingerprint(currentRoot) === nextFingerprint) continue;
      const cloned = cloneJsonValue(content);
      editor.update((tx) => {
        tx.roots.replace(rootKey, cloned);
      });
      updated.push(summary.id);
      continue;
    }

    // Two-way write-back to a plain source block targeted by doc://<id>#<blockId>.
    if (
      parsedSourceUrl &&
      parsedSourceUrl.id === summary.id &&
      parsedSourceUrl.blockId &&
      content.length === 1 &&
      ElementApi.isElement(content[0])
    ) {
      const targetBlock = findTopLevelBlockById(
        editor.read.value().children,
        parsedSourceUrl.blockId
      );
      if (!targetBlock) continue;
      const incoming = {
        ...cloneJsonValue(content[0]),
        id: parsedSourceUrl.blockId,
      } as Element;
      if (
        serializeRootFingerprint(targetBlock.node) ===
        serializeRootFingerprint(incoming)
      ) {
        continue;
      }
      editor.update((tx) => {
        tx.nodes.replaceChildren(incoming.children, {
          at: [targetBlock.index],
        });
      });
      updated.push(summary.id);
    }
  }

  return updated;
}

/**
 * Bind two-way live synced transclusion across all hydrated documents in a
 * `platejs/workspace` instance. Editing either a source block or an embedded
 * transclusion updates every linked document in-place with echo suppression.
 */
export function bindWorkspaceSyncedTransclusion(
  workspace: Workspace
): WorkspaceSyncedTransclusionController {
  const lastFingerprints = new Map<string, string>();
  let propagating = false;

  const seedDocFingerprints = (docId: DocId) => {
    const editor = workspace.doc(docId).editor();
    if (!editor) return;
    const value = editor.read.value();
    for (const [rootKey, rootNodes] of Object.entries(value.roots ?? {})) {
      if (parseSyncedRootKey(rootKey) === null) continue;
      lastFingerprints.set(
        `${docId}::${rootKey}`,
        serializeRootFingerprint(rootNodes)
      );
    }
    for (const node of value.children) {
      if (ElementApi.isElement(node)) {
        const blockId = (node as Record<string, unknown>).id;
        if (typeof blockId === 'string' && blockId.length > 0) {
          lastFingerprints.set(
            `${docId}#${blockId}`,
            serializeRootFingerprint(node)
          );
        }
      }
    }
  };

  for (const summary of workspace.list()) {
    seedDocFingerprints(summary.id);
  }

  const syncDoc = (docId: DocId): void => {
    if (propagating) return;
    const editor = workspace.doc(docId).editor();
    if (!editor) return;

    propagating = true;
    try {
      const value = editor.read.value();
      for (const [rootKey, rootNodes] of Object.entries(value.roots ?? {})) {
        const syncedId = parseSyncedRootKey(rootKey);
        if (syncedId === null) continue;
        const fpKey = `${docId}::${rootKey}`;
        const fp = serializeRootFingerprint(rootNodes);
        if (lastFingerprints.get(fpKey) === fp) continue;
        lastFingerprints.set(fpKey, fp);

        const updatedDocs = syncWorkspaceSyncedRoot(
          workspace,
          docId,
          syncedId,
          rootNodes
        );
        for (const updatedDocId of updatedDocs) {
          lastFingerprints.set(`${updatedDocId}::${rootKey}`, fp);
        }
      }

      // Forward-sync plain id-tagged source blocks into any embedded synced_block pointing at them.
      for (const node of value.children) {
        if (!ElementApi.isElement(node)) continue;
        const blockId = (node as Record<string, unknown>).id;
        if (typeof blockId !== 'string' || blockId.length === 0) continue;
        const blockFpKey = `${docId}#${blockId}`;
        const blockFp = serializeRootFingerprint(node);
        if (lastFingerprints.get(blockFpKey) === blockFp) continue;
        lastFingerprints.set(blockFpKey, blockFp);

        for (const summary of workspace.list()) {
          if (summary.id === docId) continue;
          const targetEditor = workspace.doc(summary.id).editor();
          if (!targetEditor) continue;
          const hosts = collectDocSyncedHostMeta(targetEditor);
          for (const [syncedId, meta] of hosts) {
            const parsed = meta.docUrl ? parseDocUrl(meta.docUrl) : null;
            if (!parsed || parsed.id !== docId || parsed.blockId !== blockId) {
              continue;
            }
            const rootKey = toSyncedRootKey(syncedId);
            const nextRoot = [cloneJsonValue(node)] as unknown as Value;
            const nextRootFp = serializeRootFingerprint(nextRoot);
            if (
              lastFingerprints.get(`${summary.id}::${rootKey}`) === nextRootFp
            ) {
              continue;
            }
            lastFingerprints.set(`${summary.id}::${rootKey}`, nextRootFp);
            targetEditor.update((tx) => {
              tx.roots.replace(rootKey, nextRoot);
            });
          }
        }
      }
    } finally {
      propagating = false;
    }
  };

  const unsubscribe = workspace.subscribe((commit) => {
    for (const id of [...commit.added, ...commit.changed, ...commit.updated]) {
      syncDoc(id);
    }
  });

  const getHosts = (syncedId: string): readonly WorkspaceSyncedHostInfo[] => {
    const rootKey = toSyncedRootKey(syncedId);
    const hosts: WorkspaceSyncedHostInfo[] = [];

    for (const summary of workspace.list()) {
      const editor = workspace.doc(summary.id).editor();
      if (!editor) continue;
      const meta = collectDocSyncedHostMeta(editor).get(syncedId);
      const hasRoot = editor.read.value().roots?.[rootKey] !== undefined;
      if (!meta && !hasRoot) continue;
      hosts.push({
        documentId: summary.id,
        ...(meta?.role === 'source' ? { isOriginal: true } : {}),
        title: summary.title || summary.id,
      });
    }

    return hosts;
  };

  const unsyncAll = (syncedId: string): void => {
    propagating = true;
    try {
      for (const summary of workspace.list()) {
        const editor = workspace.doc(summary.id).editor();
        if (!editor) continue;
        const blocks = [...editor.read.value().children.entries()].reverse();
        for (const [index, node] of blocks) {
          if (getSyncedBlockId(node) === syncedId) {
            unsyncSyncedBlockPortal(editor, [index]);
          }
        }
      }
    } finally {
      propagating = false;
    }
  };

  return {
    dispose: unsubscribe,
    getHosts,
    syncDoc,
    unsyncAll,
  };
}

export type ScanWorkspaceUnlinkedMentionsOptions = FindUnlinkedMentionsOptions &
  Readonly<{
    extraTargets?: readonly UnlinkedMentionTarget[];
    sourceDocId?: DocId;
  }>;

/**
 * Scan hydrated documents in a `platejs/workspace` for plain-text, alias, and
 * deterministic semantic unlinked mentions pointing at workspace documents.
 */
export function scanWorkspaceUnlinkedMentions(
  workspace: Workspace,
  options?: ScanWorkspaceUnlinkedMentionsOptions
): readonly UnlinkedMentionCandidate[] {
  const summaries = workspace.list();
  const documents: UnlinkedMentionDocument[] = [];
  const targets: UnlinkedMentionTarget[] = [];

  for (const summary of summaries) {
    const keywordsProp = summary.properties.keywords;
    const keywords = Array.isArray(keywordsProp)
      ? keywordsProp.filter((k): k is string => typeof k === 'string')
      : [];
    const summaryProp =
      typeof summary.properties.summary === 'string'
        ? summary.properties.summary
        : undefined;

    targets.push({
      aliases: summary.aliases,
      docId: summary.id,
      keywords: [...summary.tags, ...keywords],
      ...(summaryProp !== undefined ? { summary: summaryProp } : {}),
      title: summary.title || summary.id,
    });

    if (options?.sourceDocId && summary.id !== options.sourceDocId) continue;
    const editor = workspace.doc(summary.id).editor();
    if (!editor) continue;
    documents.push({
      document: editor.read.value(),
      documentId: summary.id,
      title: summary.title || summary.id,
    });
  }

  const allTargets = options?.extraTargets
    ? [...targets, ...options.extraTargets]
    : targets;

  const rawCandidates = findWorkspaceUnlinkedMentions(
    documents,
    allTargets,
    options
  );

  // Deduplicate identical mentions inside shared `synced:*` roots hosted by multiple docs.
  const seenSharedRoots = new Set<string>();
  const deduped: UnlinkedMentionCandidate[] = [];
  for (const candidate of rawCandidates) {
    if (candidate.rootKey && parseSyncedRootKey(candidate.rootKey) !== null) {
      const sharedKey = `${candidate.rootKey}:${candidate.blockPath.join('.')}:${candidate.startOffset}:${candidate.targetDocId}`;
      if (seenSharedRoots.has(sharedKey)) continue;
      seenSharedRoots.add(sharedKey);
    }
    deduped.push(candidate);
  }
  return deduped;
}

export type ConvertUnlinkedMentionOptions = Readonly<{
  mode?: 'link' | 'reference';
}>;

const LINK_LIKE_TYPES = new Set(['a', 'link', 'mention', 'reference']);

const replacePlainTextSpanInChildren = (
  children: readonly Descendant[],
  matchedText: string,
  preferredStart: number,
  buildNode: (actualText: string) => Descendant
): { changed: boolean; nextChildren: Descendant[] } => {
  const leafRuns: Array<{
    end: number;
    index: number;
    leaf: Record<string, unknown> & { text: string };
    start: number;
  }> = [];
  let cursor = 0;

  for (let i = 0; i < children.length; i += 1) {
    const child = children[i];
    if (!isPlainObject(child)) continue;
    if (typeof child.text === 'string') {
      const start = cursor;
      cursor += child.text.length;
      if (typeof child.url !== 'string' || child.url.length === 0) {
        leafRuns.push({
          end: cursor,
          index: i,
          leaf: child as Record<string, unknown> & { text: string },
          start,
        });
      }
      continue;
    }
    const type = typeof child.type === 'string' ? child.type : '';
    if (Array.isArray(child.children)) {
      const textLen = NodeApi.string(child).length;
      cursor += textLen;
      if (LINK_LIKE_TYPES.has(type)) continue;
    }
  }

  const lowerNeedle = matchedText.toLowerCase();
  let chosen:
    | {
        distance: number;
        index: number;
        leaf: Record<string, unknown> & { text: string };
        localStart: number;
      }
    | undefined;

  for (const run of leafRuns) {
    const lowerText = run.leaf.text.toLowerCase();
    let searchFrom = 0;
    while (searchFrom <= lowerText.length - lowerNeedle.length) {
      const idx = lowerText.indexOf(lowerNeedle, searchFrom);
      if (idx === -1) break;
      const globalStart = run.start + idx;
      const distance = Math.abs(globalStart - preferredStart);
      if (!chosen || distance < chosen.distance) {
        chosen = {
          distance,
          index: run.index,
          leaf: run.leaf,
          localStart: idx,
        };
      }
      searchFrom = idx + lowerNeedle.length;
    }
  }

  if (!chosen) return { changed: false, nextChildren: [...children] };

  const { index, leaf, localStart } = chosen;
  const { text, ...marks } = leaf;
  const beforeText = text.slice(0, localStart);
  const actualText = text.slice(localStart, localStart + matchedText.length);
  const afterText = text.slice(localStart + matchedText.length);

  const replacement: Descendant[] = [];
  if (beforeText.length > 0) {
    replacement.push({ ...marks, text: beforeText });
  }
  replacement.push(buildNode(actualText));
  if (afterText.length > 0) {
    replacement.push({ ...marks, text: afterText });
  }

  const nextChildren = [...children];
  nextChildren.splice(index, 1, ...replacement);
  return { changed: true, nextChildren };
};

/**
 * Convert an unlinked mention candidate in-place inside `editor` (supporting
 * both main document blocks and shared `synced:*` roots) in one undoable
 * transaction.
 */
export function convertUnlinkedMentionToLink(
  editor: SyncedBlockEditor,
  candidate: UnlinkedMentionCandidate,
  options?: ConvertUnlinkedMentionOptions
): boolean {
  if (editor.read.view.isReadOnly() || isEditorProposing(editor)) return false;

  const url = formatDocUrl(candidate.targetDocId as DocId);
  const hasLinkPlugin = editor.plugin(BaseLinkPlugin).installed;
  const hasRefPlugin = editor.plugin(BaseReferencePlugin).installed;
  const mode =
    options?.mode ??
    (hasLinkPlugin ? 'link' : hasRefPlugin ? 'reference' : 'link');

  const buildInlineNode = (actualText: string): Descendant => {
    if (mode === 'reference' && hasRefPlugin) {
      return {
        children: [{ text: '' }],
        label: actualText,
        ref: url,
        type: PLUGINS.reference,
      };
    }
    if (hasLinkPlugin) {
      return {
        children: [{ text: actualText }],
        type: PLUGINS.link,
        url,
      };
    }
    return { text: actualText, url };
  };

  if (candidate.rootKey) {
    const rootNodes = editor.read.value().roots?.[candidate.rootKey];
    if (!rootNodes || rootNodes.length === 0) return false;
    const clonedRoot = cloneJsonValue([...rootNodes]);

    let targetIndex = -1;
    if (candidate.blockId) {
      targetIndex = clonedRoot.findIndex(
        (node) => isPlainObject(node) && node.id === candidate.blockId
      );
    }
    if (targetIndex === -1 && candidate.blockPath.length === 1) {
      const idx = candidate.blockPath[0];
      if (idx !== undefined && idx >= 0 && idx < clonedRoot.length) {
        targetIndex = idx;
      }
    }
    if (targetIndex === -1) return false;

    const targetBlock = clonedRoot[targetIndex];
    if (!ElementApi.isElement(targetBlock)) return false;

    const replaced = replacePlainTextSpanInChildren(
      targetBlock.children,
      candidate.matchedText,
      candidate.startOffset,
      buildInlineNode
    );
    if (!replaced.changed) return false;

    clonedRoot[targetIndex] = {
      ...targetBlock,
      children: replaced.nextChildren,
    };
    const { rootKey } = candidate;
    editor.update((tx) => {
      tx.roots.replace(rootKey, clonedRoot);
    });
    return true;
  }

  let blockPath: readonly number[] | null = null;
  if (candidate.blockId) {
    const byId = findTopLevelBlockById(
      editor.read.value().children,
      candidate.blockId
    );
    if (byId) blockPath = [byId.index];
  }
  const { blockPath: candidatePath } = candidate;
  if (!blockPath && candidatePath.length > 0) {
    blockPath = candidatePath;
  }
  if (!blockPath) return false;

  const entry = editor.read.nodes.get(blockPath);
  if (!entry || !ElementApi.isElement(entry[0])) return false;

  const replaced = replacePlainTextSpanInChildren(
    entry[0].children,
    candidate.matchedText,
    candidate.startOffset,
    buildInlineNode
  );
  if (!replaced.changed) return false;

  const targetPath = [...blockPath];
  editor.update((tx) => {
    tx.nodes.replaceChildren(replaced.nextChildren, { at: targetPath });
  });
  return true;
}
