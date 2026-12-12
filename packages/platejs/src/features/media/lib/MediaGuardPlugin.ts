import {
  BaseParagraphPlugin,
  ContentSlice,
  type Descendant,
  defineEffect,
  definePlugin,
  type Editor,
  editorCommands,
  type EditorEffect,
  type EditorTransactionSpecBuilder,
  type EditorUpdateTransaction,
  type Element,
  ElementApi,
  type NamedRootKey,
  NodeApi,
  type NodeKey,
  PLUGINS,
  SelectionApi,
  TextApi,
} from '../../../core';
import { domCommands } from '../../../dom/plite-dom.internal';
import {
  createAuthoredEditorView,
  getAuthoredUpdateView,
  getPluginContributions,
  readAuthoredView,
} from '../../../facade';
import { localImageUploadAvailablePoint } from '../../../internal/plugin/uploadDrafts';
import { BaseImagePlugin } from './image/BaseImagePlugin';
import { mediaUrlGuardPoint } from './mediaPlugin.internal';

const DEFAULT_MAX_REMOTE_IMPORTS = 10;

const DEFAULT_MEDIA_NODE_TYPES = new Set([
  'audio',
  'embed',
  'file',
  'image',
  'img',
  'media',
  'media_embed',
  'video',
]);

const DEFAULT_LINK_NODE_TYPES = new Set(['a', 'link']);

const DEFAULT_URL_FIELDS: readonly string[] = [
  'url',
  'src',
  'mediaUrl',
  'poster',
];

const DEFAULT_REFILL_CONTAINERS: readonly string[] = [
  PLUGINS.callout,
  PLUGINS.column,
  PLUGINS.tableCell,
];

const IMAGE_ONLY_PROPS = new Set([
  'alt',
  'crop',
  'focus',
  'naturalHeight',
  'naturalWidth',
  'title',
  'width',
  'wrap',
  'wrapMargin',
]);

const LOCAL_MEDIA_URL_RE = /^data:|^blob:(?:null\/|[a-z][\d+.a-z-]*:)/iu;

/** Reason a media URL was dropped, capped, or failed rehosting. */
export type MediaGuardRejectionReason =
  | 'import-failed'
  | 'not-allowed'
  | 'over-cap';

/** Structured notification emitted when guarded media URLs are rejected. */
export type MediaGuardRejection =
  | Readonly<{
      reason: 'import-failed' | 'not-allowed';
      urls: readonly string[];
    }>
  | Readonly<{
      maxRemoteImports: number;
      reason: 'over-cap';
      urls: readonly string[];
    }>;

/** Async handler that rehosts a disallowed remote image URL into an allowed durable URL. */
export type MediaGuardImageRehoster = (
  url: string,
  options: Readonly<{ signal: AbortSignal }>
) => Promise<string>;

/** Configuration state owned by {@link MediaGuardPlugin}. */
export type MediaGuardPluginState = {
  /**
   * Returns whether a URL is allowed to stay on a media element as-is.
   * When `null`, media URLs pass without stripping or rehosting.
   */
  isAllowedUrl: ((url: string) => boolean) | null;
  /**
   * Returns whether a disallowed image URL may be rehosted via `rehostImage`.
   * Defaults to clean `https:` URLs without embedded credentials when `rehostImage` is set.
   */
  canRehostImage: ((url: string) => boolean) | null;
  /**
   * Rehosts a disallowed image URL asynchronously after swapping the pasted
   * image into an `upload` draft element inside the paste transaction.
   */
  rehostImage: MediaGuardImageRehoster | null;
  /**
   * Maximum number of disallowed images rehosted per slice insertion.
   * Excess images are stripped and reported with reason `'over-cap'`.
   */
  maxRemoteImports: number;
  /**
   * Identifies elements whose media URL fields should be validated.
   * Defaults to standard media element types and elements carrying `src`, `mediaUrl`, or `poster`.
   */
  isMediaElement: ((element: Element) => boolean) | null;
  /** Element properties inspected for media URLs. */
  urlFields: readonly string[];
  /** Container element types refilled with an empty paragraph if stripping empties them. */
  refillContainers: readonly string[];
  /** Called after commit when media URLs are stripped, capped, or fail rehosting. */
  onReject: ((event: MediaGuardRejection) => void) | null;
};

type QueuedImport = Readonly<{
  caption: readonly Descendant[];
  draftKey: NodeKey;
  properties: Readonly<Record<string, unknown>>;
  url: string;
}>;

type GuardCommitEffect = Readonly<{
  droppedUrls: readonly string[];
  imports: readonly QueuedImport[];
  maxRemoteImports: number;
  overCapUrls: readonly string[];
}>;

type SliceAction =
  | { kind: 'drop'; url: string }
  | { kind: 'keep' }
  | { kind: 'rehost'; url: string };

type ReadableRootsView = Readonly<{
  key: (node: Element) => NodeKey | undefined;
  nodes: Readonly<{
    children: (at: readonly number[]) => readonly Descendant[];
  }>;
  root: (name: NamedRootKey) => readonly Descendant[];
}>;

const mediaGuardEffect = defineEffect<GuardCommitEffect>({
  history: 'skip',
  key: 'mediaGuard',
});

const readMediaGuardEffect = (
  effect: EditorEffect<unknown>
): GuardCommitEffect | undefined =>
  effect.type === mediaGuardEffect
    ? (effect as EditorEffect<GuardCommitEffect>).value
    : undefined;

/** Default predicate matching standard media elements while excluding links and media embeds. */
export const isDefaultGuardedMediaElement = (element: Element): boolean => {
  const type = element.type.toLowerCase();

  if (DEFAULT_LINK_NODE_TYPES.has(type)) return false;

  const record = element as Record<string, unknown>;

  return (
    DEFAULT_MEDIA_NODE_TYPES.has(type) ||
    typeof record.src === 'string' ||
    typeof record.mediaUrl === 'string' ||
    typeof record.poster === 'string'
  );
};

const isDefaultRehostableImageUrl = (rawUrl: string): boolean => {
  try {
    const parsed = new URL(rawUrl.trim());

    return parsed.protocol === 'https:' && !parsed.username && !parsed.password;
  } catch {
    return false;
  }
};

const resolveMaxRemoteImports = (value: number): number =>
  Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : DEFAULT_MAX_REMOTE_IMPORTS;

const isImageUploadDraft = (node: unknown): boolean =>
  ElementApi.isElement(node) &&
  node.type === PLUGINS.upload &&
  node.kind === 'image';

const hasNonEmptyChildren = (children: readonly Descendant[]): boolean =>
  children.some((child) => !TextApi.isText(child) || child.text !== '');

const maxEdgeDepth = (
  nodes: readonly Descendant[],
  edge: 'end' | 'start'
): number => {
  let depth = 0;
  let cur = nodes;

  while (true) {
    const node = edge === 'start' ? cur[0] : cur.at(-1);

    if (!ElementApi.isElement(node)) return depth;
    depth += 1;
    cur = node.children;
  }
};

const sanitizeNodes = (
  nodes: readonly Descendant[],
  classify: (el: Element) => SliceAction,
  options: Readonly<{
    maxRemoteImports: number;
    paragraphType: string;
    refillContainers: ReadonlySet<string>;
  }>,
  scan: {
    droppedUrls: string[];
    importCount: number;
    importUrls: Set<string>;
    overCapUrls: string[];
  }
): {
  changed: boolean;
  firstRemoved: boolean;
  lastRemoved: boolean;
  nodes: Descendant[];
} => {
  let changed = false;
  let firstRemoved = false;
  let lastRemoved = false;
  const kept: Descendant[] = [];
  const markRemoved = (i: number) => {
    changed = true;
    if (i === 0) firstRemoved = true;
    if (i === nodes.length - 1) lastRemoved = true;
  };

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];

    if (!ElementApi.isElement(node)) {
      kept.push(node);
      continue;
    }

    const action = classify(node);

    if (action.kind === 'drop') {
      markRemoved(i);
      scan.droppedUrls.push(action.url);
      continue;
    }

    if (action.kind === 'rehost') {
      if (scan.importCount < options.maxRemoteImports) {
        scan.importCount += 1;
        scan.importUrls.add(action.url);
        kept.push(node);
      } else {
        markRemoved(i);
        scan.overCapUrls.push(action.url);
      }
      continue;
    }

    const child = sanitizeNodes(node.children, classify, options, scan);

    if (!child.changed) {
      kept.push(node);
      continue;
    }

    changed = true;

    if (hasNonEmptyChildren(child.nodes)) {
      kept.push({ ...node, children: child.nodes });
    } else if (options.refillContainers.has(node.type)) {
      kept.push({
        ...node,
        children: [{ children: [{ text: '' }], type: options.paragraphType }],
      });
    } else {
      markRemoved(i);
    }
  }

  return { changed, firstRemoved, lastRemoved, nodes: kept };
};

const safeRemoveOrRefill = (
  tx: EditorTransactionSpecBuilder,
  key: NodeKey,
  paragraphType: string
) => {
  const entry = tx.nodes.get(key);

  if (!entry) return;

  const [node, path] = entry;
  const parent = path.length > 1 ? tx.nodes.parent(key)?.[0] : undefined;
  const onlyChild =
    path.length > 1
      ? Boolean(
          parent && ElementApi.isElement(parent) && parent.children.length <= 1
        )
      : tx.nodes.children([])[path[0]] === node
        ? tx.nodes.children([]).length <= 1
        : tx
            .roots()
            .some(
              (r) =>
                r.root !== 'main' &&
                tx.root(r.root)[path[0]] === node &&
                tx.root(r.root).length <= 1
            );

  if (onlyChild) {
    tx.nodes.replace(
      { children: [{ text: '' }], type: paragraphType },
      { at: key }
    );
  } else {
    tx.nodes.remove({ at: key });
  }
};

const canUploadLocalImages = (editor: Editor): boolean =>
  getPluginContributions(editor, localImageUploadAvailablePoint).some((check) =>
    check()
  );

const initialState = (): MediaGuardPluginState => ({
  canRehostImage: null,
  isAllowedUrl: null,
  isMediaElement: null,
  maxRemoteImports: DEFAULT_MAX_REMOTE_IMPORTS,
  onReject: null,
  refillContainers: DEFAULT_REFILL_CONTAINERS,
  rehostImage: null,
  urlFields: DEFAULT_URL_FIELDS,
});

/**
 * Transaction-middleware media URL policy guard: validates media elements in
 * pasted or inserted slices before commit, strips disallowed URLs (refilling
 * emptied required containers), defers local `data:`/`blob:` paste uploads when
 * `UploadPlugin` handles images, and rehosts capped remote images asynchronously
 * through temporary `upload` drafts with abort-on-undo/cleanup lifecycle.
 */
export const MediaGuardPlugin = definePlugin(PLUGINS.mediaGuard, {
  effectTypes: [mediaGuardEffect],
  initialState,
}).extend(({ editor, store }) => {
  let closed = false;
  let insertDataDepth = 0;
  const inFlight = new Map<NodeKey, AbortController>();

  const imageType = (): string => {
    const p = editor.plugin(BaseImagePlugin);

    return p.installed ? p.schema.type : PLUGINS.image;
  };

  const paragraphType = (): string => {
    const p = editor.plugin(BaseParagraphPlugin);

    return p.installed ? p.schema.type : PLUGINS.paragraph;
  };

  const isImage = (el: Element): boolean =>
    el.type === imageType() || el.type === PLUGINS.image || el.type === 'img';

  const isLiveDraft = (key: NodeKey): boolean =>
    isImageUploadDraft(editor.read.nodes.get(key)?.[0]);

  const isProposingOrPreview = (): boolean => {
    const authored = readAuthoredView(getAuthoredUpdateView(editor));

    return (
      authored !== undefined &&
      (authored.intent === 'propose' || 'preview' in authored)
    );
  };

  const applyEditUpdate = (
    fn: (tx: EditorUpdateTransaction) => void
  ): boolean => {
    if (closed || editor.read.view.isReadOnly()) return false;

    const target = isProposingOrPreview()
      ? createAuthoredEditorView(editor, { authored: { intent: 'edit' } })
      : editor;

    try {
      target.update(
        { history: 'skip', tags: ['history-absorb-deleted'] },
        (tx) => fn(tx)
      );

      return true;
    } catch (error) {
      if (error instanceof Error && error.name === 'EditorReadOnlyError') {
        return false;
      }
      throw error;
    }
  };

  const runImportBatch = (batch: readonly QueuedImport[]) => {
    const { isAllowedUrl, onReject, rehostImage } = store.get();

    if (!rehostImage || batch.length === 0) return;

    const byUrl = new Map<string, QueuedImport[]>();

    for (const item of batch) {
      const list = byUrl.get(item.url);

      if (list) list.push(item);
      else byUrl.set(item.url, [item]);
    }

    const failedUrls: string[] = [];
    const tasks = [...byUrl.entries()].map(async ([url, items]) => {
      const controller = new AbortController();

      for (const item of items) inFlight.set(item.draftKey, controller);

      try {
        let importedUrl: string;

        try {
          importedUrl = await rehostImage(url, { signal: controller.signal });
          if (
            typeof importedUrl !== 'string' ||
            !importedUrl.trim() ||
            (isAllowedUrl && !isAllowedUrl(importedUrl))
          ) {
            throw new Error('Rehosted image URL did not satisfy media policy');
          }
        } catch {
          if (closed || controller.signal.aborted) return;

          const live = items.filter((item) => isLiveDraft(item.draftKey));

          if (live.length === 0) return;

          const pType = paragraphType();
          const removed = applyEditUpdate((tx) => {
            for (const item of live) {
              if (isImageUploadDraft(tx.nodes.get(item.draftKey)?.[0])) {
                safeRemoveOrRefill(tx, item.draftKey, pType);
              }
            }
          });

          if (removed) failedUrls.push(url);
          return;
        }

        if (closed || controller.signal.aborted) return;

        const nextType = imageType();

        applyEditUpdate((tx) => {
          for (const item of items) {
            if (!isImageUploadDraft(tx.nodes.get(item.draftKey)?.[0])) {
              continue;
            }
            tx.nodes.set(
              { ...item.properties, type: nextType, url: importedUrl },
              { at: item.draftKey, voids: true }
            );
            tx.nodes.unset('kind', { at: item.draftKey, voids: true });
            if (hasNonEmptyChildren(item.caption)) {
              tx.nodes.replaceChildren(item.caption, { at: item.draftKey });
            }
          }
        });
      } finally {
        for (const item of items) {
          if (inFlight.get(item.draftKey) === controller) {
            inFlight.delete(item.draftKey);
          }
        }
      }
    });

    void Promise.allSettled(tasks).then(() => {
      if (!closed && failedUrls.length > 0) {
        (store.get('onReject') ?? onReject)?.({
          reason: 'import-failed',
          urls: failedUrls,
        });
      }
    });
  };

  const collectMatchingImages = (
    view: ReadableRootsView,
    roots: readonly NamedRootKey[],
    urls: ReadonlySet<string>
  ) => {
    const found: Array<{ element: Element; key: NodeKey; url: string }> = [];

    for (const name of roots) {
      for (const block of name === 'main'
        ? view.nodes.children([])
        : view.root(name)) {
        for (const [el] of NodeApi.elements(block)) {
          const url =
            typeof (el as Record<string, unknown>).url === 'string'
              ? String((el as Record<string, unknown>).url)
              : '';

          if (!isImage(el) || !urls.has(url)) continue;

          const key = view.key(el);

          if (key) found.push({ element: el, key, url });
        }
      }
    }

    return found;
  };

  return {
    activate: ({ onCleanup }) => {
      onCleanup(() => {
        closed = true;
        for (const ac of new Set(inFlight.values())) ac.abort();
        inFlight.clear();
      });
    },
    contributions: [
      mediaUrlGuardPoint.of(({ kind, type, url }) => {
        const { isAllowedUrl, isMediaElement } = store.get();

        if (!isAllowedUrl) return undefined;

        const probe: Element = { children: [{ text: '' }], type, url };
        const guarded = isMediaElement
          ? isMediaElement(probe)
          : kind !== 'embed';

        return guarded ? isAllowedUrl(url) : undefined;
      }),
    ],
    commands: ({ around }) => [
      around(domCommands.insertData, ({ next }) => {
        insertDataDepth += 1;
        try {
          return next();
        } finally {
          insertDataDepth -= 1;
        }
      }),
      around(editorCommands.replaceSlice, ({ input, next, state }) => {
        const settings = store.get();
        const { isAllowedUrl } = settings;

        if (!isAllowedUrl) return next();

        const readOnly =
          editor.read.view.isReadOnly() || state.view.isReadOnly();
        const proposing = isProposingOrPreview();
        const canRehost =
          Boolean(settings.rehostImage) && !closed && !readOnly && !proposing;
        const deferLocal =
          !readOnly &&
          !proposing &&
          insertDataDepth > 0 &&
          canUploadLocalImages(editor);
        const isMedia = settings.isMediaElement ?? isDefaultGuardedMediaElement;
        const canRehostUrl =
          settings.canRehostImage ?? isDefaultRehostableImageUrl;
        const maxRemoteImports = resolveMaxRemoteImports(
          settings.maxRemoteImports
        );
        const refillContainers = new Set(settings.refillContainers);
        const pType = paragraphType();

        const classify = (el: Element): SliceAction => {
          if (!isMedia(el)) return { kind: 'keep' };

          const rec = el as Record<string, unknown>;
          const bad: string[] = [];

          for (const field of settings.urlFields) {
            const value = rec[field];

            if (
              typeof value === 'string' &&
              value.trim() &&
              !isAllowedUrl(value)
            ) {
              bad.push(value);
            }
          }

          if (bad.length === 0) return { kind: 'keep' };

          const url = typeof rec.url === 'string' ? rec.url : '';

          if (
            deferLocal &&
            isImage(el) &&
            bad.length === 1 &&
            LOCAL_MEDIA_URL_RE.test(url)
          ) {
            return { kind: 'keep' };
          }

          if (
            canRehost &&
            isImage(el) &&
            bad.length === 1 &&
            url &&
            canRehostUrl(url)
          ) {
            return { kind: 'rehost', url };
          }

          return { kind: 'drop', url: bad[0] };
        };

        const scan = {
          droppedUrls: [] as string[],
          importCount: 0,
          importUrls: new Set<string>(),
          overCapUrls: [] as string[],
        };
        const sanitizeOpts = {
          maxRemoteImports,
          paragraphType: pType,
          refillContainers,
        };
        const contentRes = sanitizeNodes(
          input.slice.content,
          classify,
          sanitizeOpts,
          scan
        );
        let rootsChanged = false;
        const nextRoots = input.slice.roots
          ? Object.fromEntries(
              Object.entries(input.slice.roots).map(([k, nodes]) => {
                const res = sanitizeNodes(nodes, classify, sanitizeOpts, scan);

                if (res.changed) rootsChanged = true;

                return [k, res.nodes];
              })
            )
          : undefined;

        if (
          !contentRes.changed &&
          !rootsChanged &&
          scan.importUrls.size === 0
        ) {
          return next();
        }

        if (contentRes.nodes.length === 0) {
          return state.transaction((tx) => {
            tx.effects.emit(mediaGuardEffect, {
              droppedUrls: scan.droppedUrls,
              imports: [],
              maxRemoteImports,
              overCapUrls: scan.overCapUrls,
            });
          });
        }

        const sliceArg =
          contentRes.changed || rootsChanged
            ? {
                ...input,
                slice: ContentSlice.fromJSON({
                  content: contentRes.nodes,
                  openEnd: contentRes.lastRemoved
                    ? 0
                    : Math.min(
                        input.slice.openEnd,
                        maxEdgeDepth(contentRes.nodes, 'end')
                      ),
                  openStart: contentRes.firstRemoved
                    ? 0
                    : Math.min(
                        input.slice.openStart,
                        maxEdgeDepth(contentRes.nodes, 'start')
                      ),
                  ...(nextRoots ? { roots: nextRoots } : {}),
                }),
              }
            : input;

        if (scan.importUrls.size === 0) {
          const pasted = next(sliceArg);

          return pasted === false
            ? false
            : state.transaction.extend(pasted, (tx) => {
                tx.effects.emit(mediaGuardEffect, {
                  droppedUrls: scan.droppedUrls,
                  imports: [],
                  maxRemoteImports,
                  overCapUrls: scan.overCapUrls,
                });
              });
        }

        const target =
          state.view.root() ?? SelectionApi.root(state.selection());
        const roots: NamedRootKey[] = [
          target && target !== 'main' ? target : 'main',
          ...(input.slice.roots ? Object.keys(input.slice.roots) : []),
        ];
        const existing = new Set(
          collectMatchingImages(state, roots, scan.importUrls).map((m) => m.key)
        );
        const pasted = next(sliceArg);

        if (pasted === false) return false;

        return state.transaction.extend(pasted, (tx) => {
          const added = collectMatchingImages(
            tx,
            roots,
            scan.importUrls
          ).filter((m) => !existing.has(m.key));
          const imports: QueuedImport[] = [];
          const droppedUrls = [...scan.droppedUrls];

          for (let i = added.length - 1; i >= 0; i -= 1) {
            const { element, key, url } = added[i];

            if (!tx.nodes.get(key)) continue;

            const draftProps: Record<string, unknown> = {};
            const allProps: Record<string, unknown> = {};

            for (const [k, v] of Object.entries(element)) {
              if (
                k === 'children' ||
                k === 'type' ||
                k === 'url' ||
                v === undefined
              ) {
                continue;
              }
              allProps[k] = v;
              if (!IMAGE_ONLY_PROPS.has(k)) draftProps[k] = v;
            }

            let draft: Element | undefined;

            try {
              draft = tx.schema.create(PLUGINS.upload, {
                ...draftProps,
                kind: 'image',
              });
            } catch {
              try {
                draft = tx.schema.create(PLUGINS.upload, { kind: 'image' });
              } catch {
                draft = undefined;
              }
            }

            let draftKey: NodeKey | undefined;

            if (draft) {
              try {
                if (tx.nodes.replace(draft, { at: key })) {
                  draftKey = tx.key(draft);
                }
              } catch {
                draftKey = undefined;
              }
            }

            if (draftKey) {
              imports.push({
                caption: element.children,
                draftKey,
                properties: allProps,
                url,
              });
            } else {
              safeRemoveOrRefill(tx, key, pType);
              droppedUrls.push(url);
            }
          }

          tx.effects.emit(mediaGuardEffect, {
            droppedUrls,
            imports: imports.reverse(),
            maxRemoteImports,
            overCapUrls: scan.overCapUrls,
          });
        });
      }),
    ],
    on: {
      commit({ commit }) {
        if (closed) return;

        for (const [key, ac] of inFlight) {
          if (!isLiveDraft(key)) {
            inFlight.delete(key);
            if (![...inFlight.values()].includes(ac)) ac.abort();
          }
        }

        const onReject = store.get('onReject');

        for (const effect of commit.effects) {
          const guardEffect = readMediaGuardEffect(effect);

          if (!guardEffect) continue;

          const { droppedUrls, imports, maxRemoteImports, overCapUrls } =
            guardEffect;

          if (droppedUrls.length > 0) {
            onReject?.({ reason: 'not-allowed', urls: droppedUrls });
          }
          if (overCapUrls.length > 0) {
            onReject?.({
              maxRemoteImports,
              reason: 'over-cap',
              urls: overCapUrls,
            });
          }
          if (imports.length > 0) {
            runImportBatch(
              imports.filter((item) => isLiveDraft(item.draftKey))
            );
          }
        }
      },
    },
  };
});
