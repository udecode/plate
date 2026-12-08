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
  attachTransclusionPortal,
  createWorkspaceTransclusion,
  detachTransclusionPortal,
  type DocId,
  extractTransclusionIdsFromSlice,
  formatDocUrl,
  isValidTransclusionRole,
  isValidTransclusionScope,
  parseDocId,
  parseDocUrl,
  parseTransclusionRootKey,
  replaceTransclusionSliceRoots,
  toTransclusionRootKey,
  type TransclusionRole,
  type TransclusionRootKey,
  type TransclusionScope,
  unwrapTransclusionsInSlice,
  type Workspace,
  type WorkspaceTransclusionController,
  type WorkspaceTransclusionHost,
} from 'platejs/workspace';
import {
  extractComponentStateFromRoot,
  type FindUnlinkedMentionsOptions,
  findWorkspaceUnlinkedMentions,
  isStatusTrackerData,
  isSyncedComponentData,
  isVotingTableData,
  type StatusTrackerData,
  type StructuredSyncedComponentKind,
  summarizeStatusTracker,
  summarizeVotingTable,
  SYNCED_BLOCK_TYPE,
  SYNCED_COMPONENT_STATE_TYPE,
  type UnlinkedMentionCandidate,
  type UnlinkedMentionDocument,
  type UnlinkedMentionTarget,
  type VotingTableData,
} from 'platejs/workspace/synced-block';

export {
  extractTransclusionIdsFromSlice as extractSyncedBlockIdsFromSlice,
  replaceTransclusionSliceRoots as replaceSyncedSliceRoots,
};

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
  childRoots: { body: TransclusionRootKey };
  children: [{ text: '' }];
  docUrl?: string;
  sourceTitle?: string;
  transclusionRole?: TransclusionRole;
  transclusionScope?: TransclusionScope;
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
  transclusionRole?: TransclusionRole;
  transclusionScope?: TransclusionScope;
}>;

export type SyncedBlockAttachedPortal = Readonly<{
  content: Value;
  docUrl?: string;
  sourceTitle?: string;
  syncedId: string;
}>;

export type SyncedBlockSourceDocument = Readonly<{
  documentId?: string;
  title?: string;
}>;

type SyncedBlockPluginState = {
  excludedBodyTypes: readonly string[];
  flushAfterPaste: (() => Promise<void> | void) | null;
  flushBeforeCopy: (() => Promise<void>) | null;
  getSourceDocument: (() => SyncedBlockSourceDocument | null) | null;
  getStatus: (id: string) => SyncedBlockStatus;
  onCopied: (() => void) | null;
  onCopyError: ((message: string) => void) | null;
  onPasteError: ((message: string) => void) | null;
  onPortalAttached: ((portal: SyncedBlockAttachedPortal) => void) | null;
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

/**
 * Structural equality for synced root values. Fast-paths `a === b` in O(1)
 * for unchanged named roots preserved across commits, sync acks, and rebases,
 * while still comparing structurally for deserialized snapshots and cross-tab
 * `structuredClone` replays.
 */
export function areSyncedBlockValuesEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a)) {
    return (
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((item, index) => areSyncedBlockValuesEqual(item, b[index]))
    );
  }
  if (!isPlainObject(a) || !isPlainObject(b)) return false;
  const keys = Object.keys(a);
  if (keys.length !== Object.keys(b).length) return false;
  return keys.every(
    (key) => Object.hasOwn(b, key) && areSyncedBlockValuesEqual(a[key], b[key])
  );
}

const emptyParagraph = (): Descendant[] => [
  { children: [{ text: '' }], type: PLUGINS.paragraph },
];

const getSyncedBlockId = (node: unknown): string | null => {
  if (!isPlainObject(node) || node.type !== SYNCED_BLOCK_TYPE) return null;
  if (!isPlainObject(node.childRoots)) return null;
  const bodyKey = node.childRoots.body;
  return typeof bodyKey === 'string' ? parseTransclusionRootKey(bodyKey) : null;
};

export function unwrapSyncedBlocksInSlice(
  slice: ContentSlice,
  idsToUnwrap: ReadonlySet<string>,
  fallbackRoot?: (rootKey: string) => Value | undefined
): ContentSlice {
  return unwrapTransclusionsInSlice(slice, idsToUnwrap, {
    fallbackRoot,
    paragraphType: PLUGINS.paragraph,
  });
}

const formatOriginDocUrl = (docId: DocId, syncedId: string | null): string => {
  const anchored = syncedId
    ? parseDocUrl(`${formatDocUrl(docId)}#${encodeURIComponent(syncedId)}`)
    : null;
  return formatDocUrl(anchored ?? docId);
};

// Only the copied slice carries the origin `docUrl`: on the source page itself
// a self `docUrl` would read as an embed edge and report a false cycle.
const stampCopyOrigin = (editor: Editor, element: Element): Element => {
  const record = element as Record<string, unknown>;
  if (typeof record.docUrl === 'string' && parseDocUrl(record.docUrl)) {
    return element;
  }
  const plugin = editor.plugin(BaseSyncedBlockPlugin);
  const sourceDoc = plugin.installed
    ? plugin.store.get('getSourceDocument')?.()
    : null;
  const docId = sourceDoc?.documentId ? parseDocId(sourceDoc.documentId) : null;
  if (!docId) return element;

  const sourceTitle =
    typeof record.sourceTitle === 'string' && record.sourceTitle.trim()
      ? record.sourceTitle
      : sourceDoc?.title?.trim();

  return {
    ...element,
    docUrl: formatOriginDocUrl(docId, getSyncedBlockId(element)),
    ...(sourceTitle ? { sourceTitle } : {}),
  };
};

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
    content: [stampCopyOrigin(editor, element)],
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
  if (root !== undefined && parseTransclusionRootKey(root) !== null) {
    return true;
  }
  return hasTableAbove(selection);
};

const mustUnwrapInEditor = (editor: Editor): boolean =>
  mustUnwrapAtSelection(editor, editor.read.selection(), (selection) => {
    const at = SelectionApi.isNode(selection) ? selection.paths[0] : selection;
    if (!at) return false;
    return Boolean(editor.read.nodes.above({ at, match: isTableNode }));
  });

const transformDetachedSyncedBody = (
  replacements: readonly Descendant[]
): readonly Descendant[] => {
  const state = extractComponentStateFromRoot(replacements);
  if (state) {
    return state.componentKind === 'voting_table'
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
        ];
  }
  return replacements.map((node) => {
    if (isPlainObject(node) && 'id' in node) {
      const { id: _dropId, ...rest } = node;
      return rest;
    }
    return node;
  });
};

/**
 * Attach a synced block portal in one undoable transaction using Plite's
 * neutral `attachTransclusionPortal`.
 */
export function attachSyncedBlockPortal(
  editor: SyncedBlockEditor,
  input: AttachSyncedBlockPortalInput
): boolean {
  return attachTransclusionPortal(editor, {
    ...(input.at ? { at: input.at } : {}),
    config: { paragraphType: PLUGINS.paragraph },
    ...(input.content ? { content: input.content } : {}),
    ...(input.docUrl ? { docUrl: input.docUrl } : {}),
    id: input.syncedId,
    ...(input.sourceTitle ? { sourceTitle: input.sourceTitle } : {}),
    ...(input.transclusionRole
      ? { transclusionRole: input.transclusionRole }
      : {}),
    ...(input.transclusionScope
      ? { transclusionScope: input.transclusionScope }
      : {}),
  });
}

/**
 * Single-portal `Unsync`: unwraps the `synced_block` host at `path` into
 * independent local copies of its body blocks via Plite's `detachTransclusionPortal`.
 */
export function unsyncSyncedBlockPortal(
  editor: SyncedBlockEditor,
  path: readonly number[]
): boolean {
  return detachTransclusionPortal(editor, path, {
    paragraphType: PLUGINS.paragraph,
    transformBody: transformDetachedSyncedBody,
  });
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
        const canonicalId = parseTransclusionRootKey(node.htmlSyncedRoot);
        const generatedKey = node.childRoots.body;
        if (canonicalId !== null && typeof generatedKey === 'string') {
          const canonicalKey = toTransclusionRootKey(canonicalId);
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
  flushAfterPaste: null,
  flushBeforeCopy: null,
  getSourceDocument: null,
  getStatus: () => 'ready',
  onCopied: null,
  onCopyError: null,
  onPasteError: null,
  onPortalAttached: null,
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
            typeof value === 'string' && parseDocUrl(value) !== null,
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
          if (rawDocUrl && parseDocUrl(rawDocUrl) !== null) {
            preserve(HTML_SYNCED_DOC_URL_ATTR);
            meta.docUrl = rawDocUrl;
          }
          if (rawRole && isValidTransclusionRole(rawRole)) {
            preserve(HTML_SYNCED_ROLE_ATTR);
            meta.transclusionRole = rawRole;
          }
          if (rawScope && isValidTransclusionScope(rawScope)) {
            preserve(HTML_SYNCED_SCOPE_ATTR);
            meta.transclusionScope = rawScope;
          }
          if (rawSourceTitle && rawSourceTitle.trim().length > 0) {
            preserve(HTML_SYNCED_SOURCE_TITLE_ATTR);
            meta.sourceTitle = rawSourceTitle.trim();
          }

          if (rawRoot && parseTransclusionRootKey(rawRoot) !== null) {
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
            parseDocUrl(record.docUrl) !== null
          ) {
            attrs[HTML_SYNCED_DOC_URL_ATTR] = record.docUrl;
          }
          if (isValidTransclusionRole(record.transclusionRole)) {
            attrs[HTML_SYNCED_ROLE_ATTR] = record.transclusionRole;
          }
          if (isValidTransclusionScope(record.transclusionScope)) {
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

  const extractPortalMeta = (
    node: unknown
  ): Pick<
    AttachSyncedBlockPortalInput,
    'docUrl' | 'sourceTitle' | 'transclusionRole' | 'transclusionScope'
  > => {
    if (!isPlainObject(node)) return {};
    return {
      ...(typeof node.docUrl === 'string' && parseDocUrl(node.docUrl) !== null
        ? { docUrl: node.docUrl }
        : {}),
      ...(typeof node.sourceTitle === 'string' && node.sourceTitle.length > 0
        ? { sourceTitle: node.sourceTitle }
        : {}),
      ...(isValidTransclusionRole(node.transclusionRole)
        ? { transclusionRole: node.transclusionRole }
        : {}),
      ...(isValidTransclusionScope(node.transclusionScope)
        ? { transclusionScope: node.transclusionScope }
        : {}),
    };
  };

  const getActiveDocId = (): string | undefined =>
    store.get('getSourceDocument')?.()?.documentId;

  // A pasted copy on another page embeds the source: it never becomes a second
  // `source`, and a copy pasted back onto its origin page drops the self `docUrl`.
  // A `docUrl` that survives the self check names another page, even when this
  // page reports no id or already hosts the root.
  const normalizePastedPortal = (
    node: Record<string, unknown>,
    activeDocId: string | undefined,
    isMissing: boolean
  ): Record<string, unknown> => {
    const parsed =
      typeof node.docUrl === 'string' ? parseDocUrl(node.docUrl) : null;
    if (parsed && activeDocId !== undefined && parsed.id === activeDocId) {
      const { docUrl: _selfDocUrl, ...rest } = node;
      return rest;
    }
    return (isMissing || parsed !== null) && node.transclusionRole === 'source'
      ? { ...node, transclusionRole: 'embed' }
      : node;
  };

  const normalizePastedSlice = (
    slice: ContentSlice,
    missingIds: ReadonlySet<string>
  ): ContentSlice => {
    const activeDocId = getActiveDocId();
    const mapNodes = (nodes: readonly unknown[]): unknown[] =>
      nodes.map((node) => {
        if (!isPlainObject(node)) return node;
        const id = getSyncedBlockId(node);
        if (id !== null) {
          return normalizePastedPortal(node, activeDocId, missingIds.has(id));
        }
        return Array.isArray(node.children)
          ? { ...node, children: mapNodes(node.children) }
          : node;
      });
    return { ...slice, content: mapNodes(slice.content) as Descendant[] };
  };

  const findPortalNode = (
    nodes: readonly unknown[],
    syncedId: string
  ): unknown => {
    for (const node of nodes) {
      if (getSyncedBlockId(node) === syncedId) return node;
      if (isPlainObject(node) && Array.isArray(node.children)) {
        const nested = findPortalNode(node.children, syncedId);
        if (nested) return nested;
      }
    }
    return undefined;
  };

  const notifyPortalsAttached = (
    slice: ContentSlice,
    syncedIds: readonly string[]
  ): void => {
    if (syncedIds.length === 0) return;
    const onPortalAttached = store.get('onPortalAttached');
    const landedRoots = editor.read.value().roots;
    for (const syncedId of syncedIds) {
      const content = landedRoots?.[toTransclusionRootKey(syncedId)];
      if (!onPortalAttached || content === undefined) continue;
      const { docUrl, sourceTitle } = extractPortalMeta(
        findPortalNode(slice.content, syncedId)
      );
      onPortalAttached({
        content,
        ...(docUrl ? { docUrl } : {}),
        ...(sourceTitle ? { sourceTitle } : {}),
        syncedId,
      });
    }
    // Normal sync retries a failed flush; the paste itself already landed.
    void Promise.resolve(store.get('flushAfterPaste')?.()).catch(() => {});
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
        if (parseTransclusionRootKey(key) !== null) {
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

    const withFetchedRoots = replaceTransclusionSliceRoots(slice, fetchedRows);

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
        (withFetchedRoots.roots?.[toTransclusionRootKey(singleId)] as
          | Value
          | undefined);
      const existingBefore = new Set(editor.read.roots().map((e) => e.root));
      const portalMeta = extractPortalMeta(withFetchedRoots.content[0]);
      attachSyncedBlockPortal(editor, {
        ...portalMeta,
        content: canonicalContent,
        syncedId: singleId,
      });

      if (existingBefore.has(toTransclusionRootKey(singleId))) return;
      const onRowLoaded = store.get('onRowLoaded');
      const snapshot = loadedSnapshots.find((s) => s.id === singleId);
      const landedRoot =
        editor.read.value().roots?.[toTransclusionRootKey(singleId)];
      if (onRowLoaded && snapshot && landedRoot !== undefined) {
        onRowLoaded(snapshot, landedRoot);
      }
      notifyPortalsAttached(withFetchedRoots, [singleId]);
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
      (snapshot) => !existingBefore.has(toTransclusionRootKey(snapshot.id))
    );

    editor.update((tx) => {
      applyMixedSyncedSlice(tx, resolvedSlice, existingBefore);
    });

    const onRowLoaded = store.get('onRowLoaded');
    const landedRoots = editor.read.value().roots;
    for (const snapshot of newlyAttached) {
      const landedRoot = landedRoots?.[toTransclusionRootKey(snapshot.id)];
      if (onRowLoaded && landedRoot !== undefined) {
        onRowLoaded(snapshot, landedRoot);
      }
    }
    notifyPortalsAttached(
      resolvedSlice,
      newlyAttached.map((snapshot) => snapshot.id)
    );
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

        const sliceIds = extractTransclusionIdsFromSlice(read.slice);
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
          (id) => !existingRoots.has(toTransclusionRootKey(id))
        );
        const slice = normalizePastedSlice(read.slice, new Set(missingIds));

        if (missingIds.length === 0) {
          const singleId = isSingleSyncedPortalSlice(slice);
          if (singleId !== null) {
            const rootKey = toTransclusionRootKey(singleId);
            const portalMeta = extractPortalMeta(slice.content[0]);
            return state.transaction((tx) => {
              tx.nodes.insert({
                ...portalMeta,
                childRoots: { body: rootKey },
                children: [{ text: '' }],
                type: SYNCED_BLOCK_TYPE,
              });
            });
          }
          return state.transaction((tx) => {
            applyMixedSyncedSlice(tx, slice, existingRoots);
          });
        }

        const readSyncedBlock = store.get('readSyncedBlock');
        if (!readSyncedBlock) {
          const unwrapped = unwrapSyncedBlocksInSlice(
            slice,
            new Set(missingIds),
            readExistingRoot
          );
          return state.transaction((tx) => {
            applyMixedSyncedSlice(tx, unwrapped, existingRoots);
          });
        }

        void resolveCrossPagePaste(
          slice,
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
  scope?: TransclusionScope;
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
        | 'max-depth-exceeded'
        | 'source-block-not-found'
        | 'source-conflict'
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
 * at `sourceDocId` via Plite's neutral `createWorkspaceTransclusion`.
 */
export function attachWorkspaceTransclusion(
  workspace: Workspace,
  input: AttachWorkspaceTransclusionInput
): AttachWorkspaceTransclusionResult {
  const controller = createWorkspaceTransclusion(workspace, {
    config: { paragraphType: PLUGINS.paragraph },
    transformDetachedBody: transformDetachedSyncedBody,
  });
  try {
    const res = controller.attach({
      ...(input.at ? { at: input.at } : {}),
      ...(input.blockId !== undefined ? { blockId: input.blockId } : {}),
      ...(input.syncedId !== undefined ? { id: input.syncedId } : {}),
      ...(input.scope ? { scope: input.scope } : {}),
      sourceDocId: input.sourceDocId,
      targetDocId: input.targetDocId,
    });
    if (!res.ok) {
      return {
        ok: false,
        reason: res.reason === 'invalid-id' ? 'invalid-synced-id' : res.reason,
      };
    }
    return { docUrl: res.docUrl, ok: true, syncedId: res.id };
  } finally {
    controller.dispose();
  }
}

export type WorkspaceSyncedHostInfo = WorkspaceTransclusionHost;

export type WorkspaceSyncedTransclusionController = Readonly<{
  dispose: () => void;
  getHosts: (syncedId: string) => readonly WorkspaceSyncedHostInfo[];
  syncDoc: (docId: DocId) => void;
  unsyncAll: (syncedId: string) => void;
}>;

/**
 * Propagate one updated `synced:<id>` root from `sourceDocId` across every
 * other hydrated document in `workspace`.
 */
export function syncWorkspaceSyncedRoot(
  workspace: Workspace,
  sourceDocId: DocId,
  syncedId: string,
  content: Value
): readonly DocId[] {
  const controller = createWorkspaceTransclusion(workspace, {
    config: { paragraphType: PLUGINS.paragraph },
    transformDetachedBody: transformDetachedSyncedBody,
  });
  try {
    return controller.syncRoot(sourceDocId, syncedId, content);
  } finally {
    controller.dispose();
  }
}

/**
 * Bind two-way live synced transclusion across all hydrated documents in a
 * `platejs/workspace` instance via Plite's `createWorkspaceTransclusion`.
 */
export function bindWorkspaceSyncedTransclusion(
  workspace: Workspace
): WorkspaceSyncedTransclusionController {
  const controller: WorkspaceTransclusionController =
    createWorkspaceTransclusion(workspace, {
      config: { paragraphType: PLUGINS.paragraph },
      transformDetachedBody: transformDetachedSyncedBody,
    });

  return {
    dispose: controller.dispose,
    getHosts: controller.getHosts,
    syncDoc: controller.syncDoc,
    unsyncAll: controller.detachAll,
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
    if (
      candidate.rootKey &&
      parseTransclusionRootKey(candidate.rootKey) !== null
    ) {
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

  const targetDocId = parseDocId(candidate.targetDocId);
  if (!targetDocId) return false;

  const url = formatDocUrl(targetDocId);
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
