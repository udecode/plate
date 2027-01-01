import {
  definePlugin,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  getPluginStore,
  getPluginViewStore,
  hasPlugin,
  InsertSlice,
  invariantFacet,
  isElementNode,
  isTextNode,
  type Json,
  lifecycleFacet,
  type NodeJSON,
  type NodeKey,
  override,
  pluginOptions,
  provide,
  replace,
  span,
} from '../../core';
import { hostOf } from '../../core/reader';
import {
  decideInterchangeUrl,
  type InterchangeUrlRole,
} from '../../interchange';
import { parseInterchangeSrcset } from '../../interchange/url-policy';
import { changedKeys } from '../../lib/splices';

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

/** Configuration state owned by `MediaGuardPlugin`. */
export type MediaGuardPluginState = {
  canRehostImage: ((url: string) => boolean) | null;
  isAllowedUrl: ((url: string) => boolean) | null;
  isMediaElement?: ((element: ElementNode) => boolean) | null;
  maxRemoteImports: number;
  onReject?: ((rejection: MediaGuardRejection) => void) | null;
  refillContainers?: readonly string[];
  rehostImage: MediaGuardImageRehoster | null;
  urlFields?: readonly string[];
};

/** Configuration options for the media URL policy and rehosting guard plugin. */
export interface MediaGuardPluginOptions {
  readonly canRehostImage?: ((url: string) => boolean) | null;
  readonly initialState?: Partial<MediaGuardPluginState>;
  readonly isAllowedUrl?: ((url: string) => boolean) | null;
  readonly isMediaElement?: ((element: ElementNode) => boolean) | null;
  readonly maxRemoteImports?: number;
  readonly onReject?: ((rejection: MediaGuardRejection) => void) | null;
  readonly refillContainers?: readonly string[];
  readonly rehostImage?: MediaGuardImageRehoster | null;
  readonly urlFields?: readonly string[];
}

/** Validation outcome indicating whether a media URL passes the guard policy. */
export type MediaGuardUrlValidation =
  | Readonly<{ allowed: true }>
  | Readonly<{
      allowed: false;
      reason: 'not-allowed';
      urls: readonly string[];
    }>;

const DEFAULT_MAX_REMOTE_IMPORTS = 10;

const MEDIA_ELEMENT_TYPES = new Set([
  'audio',
  'file',
  'image',
  'img',
  'media',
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
  'callout',
  'column',
  'tableCell',
  'td',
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

const MEDIA_URL_FIELDS = ['poster', 'sourceUrl', 'src', 'url'] as const;
const MEDIA_SRCSET_FIELDS = ['srcSet', 'srcset'] as const;

type QueuedMediaImport = Readonly<{
  caption: readonly NodeJSON[];
  draftKey: NodeKey;
  elementType: string;
  properties: Readonly<Record<string, Json>>;
  url: string;
}>;

type MediaSliceAction =
  | { readonly kind: 'drop'; readonly url: string }
  | { readonly kind: 'keep' }
  | { readonly kind: 'rehost'; readonly url: string };

const isDefaultGuardedMediaElement = (element: ElementNode): boolean => {
  const type = element.type.toLowerCase();
  if (DEFAULT_LINK_NODE_TYPES.has(type)) return false;
  return (
    MEDIA_ELEMENT_TYPES.has(type) ||
    typeof element.src === 'string' ||
    typeof element.mediaUrl === 'string' ||
    typeof element.poster === 'string'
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

const resolveMaxRemoteImports = (value: number | undefined): number =>
  typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : DEFAULT_MAX_REMOTE_IMPORTS;

const isImageElement = (el: ElementNode): boolean =>
  el.type === 'image' || el.type === 'img';

const isImageUploadDraft = (node: unknown): boolean =>
  isElementNode(node) && node.type === 'upload' && node.kind === 'image';

export const hasNonEmptyMediaChildren = (
  children: readonly NodeJSON[]
): boolean => children.some((child) => !isTextNode(child) || child.text !== '');

function resolveMediaUrlRole(
  elementType: string,
  field: string
): InterchangeUrlRole {
  if (field === 'poster' || elementType === 'img' || elementType === 'image') {
    return 'image';
  }
  if (elementType === 'media_embed' || elementType === 'mediaEmbed') {
    return 'embed';
  }
  return 'media';
}

export function resolveMediaGuardPolicy(options: MediaGuardPluginOptions) {
  const init = options.initialState;
  return {
    canRehostImage: options.canRehostImage ?? init?.canRehostImage ?? null,
    isAllowedUrl: options.isAllowedUrl ?? init?.isAllowedUrl ?? null,
    isMediaElement: options.isMediaElement ?? init?.isMediaElement ?? null,
    maxRemoteImports: resolveMaxRemoteImports(
      options.maxRemoteImports ?? init?.maxRemoteImports
    ),
    onReject: options.onReject ?? init?.onReject ?? null,
    refillContainers:
      options.refillContainers ??
      init?.refillContainers ??
      DEFAULT_REFILL_CONTAINERS,
    rehostImage: options.rehostImage ?? init?.rehostImage ?? null,
    urlFields: options.urlFields ?? init?.urlFields ?? DEFAULT_URL_FIELDS,
  };
}

export function checkMediaUrl(
  url: string,
  isAllowedUrl: ((url: string) => boolean) | null,
  role: InterchangeUrlRole = 'image'
): MediaGuardUrlValidation {
  const decision = decideInterchangeUrl(role, url);
  if (!decision.ok) {
    return { allowed: false, reason: 'not-allowed', urls: [url] };
  }
  if (isAllowedUrl && !isAllowedUrl(decision.url)) {
    return { allowed: false, reason: 'not-allowed', urls: [url] };
  }
  return { allowed: true };
}

function checkNodeMediaUrls(
  node: ElementNode,
  isAllowedUrl: ((url: string) => boolean) | null
): string[] {
  const rejected: string[] = [];
  for (const field of MEDIA_URL_FIELDS) {
    const val = node[field];
    if (typeof val === 'string') {
      const verdict = checkMediaUrl(
        val,
        isAllowedUrl,
        resolveMediaUrlRole(node.type, field)
      );
      if (!verdict.allowed) rejected.push(val);
    }
  }
  for (const field of MEDIA_SRCSET_FIELDS) {
    const val = node[field];
    if (typeof val !== 'string') continue;
    const parsed = parseInterchangeSrcset(val);
    if (!parsed.ok) {
      if (val.length > 0) rejected.push(val);
      continue;
    }
    for (const candidate of parsed.candidates) {
      const verdict = checkMediaUrl(candidate.url, isAllowedUrl, 'image');
      if (!verdict.allowed) rejected.push(candidate.url);
    }
  }
  return rejected;
}

function sanitizeMediaNodes(
  nodes: readonly NodeJSON[],
  classify: (el: ElementNode) => MediaSliceAction,
  options: Readonly<{
    maxRemoteImports: number;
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
  nodes: NodeJSON[];
} {
  let changed = false;
  let firstRemoved = false;
  let lastRemoved = false;
  const kept: NodeJSON[] = [];
  const markRemoved = (i: number) => {
    changed = true;
    if (i === 0) firstRemoved = true;
    if (i === nodes.length - 1) lastRemoved = true;
  };

  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (!isElementNode(node)) {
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
    const child = sanitizeMediaNodes(node.children, classify, options, scan);
    if (!child.changed) {
      kept.push(node);
      continue;
    }
    changed = true;
    if (hasNonEmptyMediaChildren(child.nodes)) {
      kept.push({ ...node, children: child.nodes });
    } else if (options.refillContainers.has(node.type)) {
      kept.push({
        ...node,
        children: [{ children: [], type: 'paragraph' }],
      });
    } else {
      markRemoved(i);
    }
  }
  return { changed, firstRemoved, lastRemoved, nodes: kept };
}

interface MediaGuardRuntime {
  closed: boolean;
  readonly inFlight: Map<NodeKey, AbortController>;
  pendingImports: QueuedMediaImport[];
  pendingDropped: string[];
  pendingOverCap: string[];
}

const MEDIA_GUARD_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, MediaGuardRuntime>();

function getMediaGuardRuntime(editor: Editor): MediaGuardRuntime {
  let rt = MEDIA_GUARD_RUNTIMES.get(editor);
  if (!rt) {
    rt = {
      closed: false,
      inFlight: new Map(),
      pendingDropped: [],
      pendingImports: [],
      pendingOverCap: [],
    };
    MEDIA_GUARD_RUNTIMES.set(editor, rt);
  }
  return rt;
}

const DEFAULT_MEDIA_GUARD_OPTIONS: MediaGuardPluginOptions = {
  canRehostImage: undefined,
  isAllowedUrl: undefined,
  isMediaElement: undefined,
  maxRemoteImports: undefined,
  onReject: undefined,
  refillContainers: undefined,
  rehostImage: undefined,
  urlFields: undefined,
};

/** Headless plugin enforcing media URL allowlists and remote image rehosting. */
export const MediaGuardPlugin =
  /*#__PURE__*/
  definePlugin<MediaGuardPluginOptions>({
    build: ({ options }) => {
      const settings = resolveMediaGuardPolicy(options ?? {});
      const isMedia = settings.isMediaElement ?? isDefaultGuardedMediaElement;

      const isLiveDraft = (ed: Editor, key: NodeKey): boolean =>
        isImageUploadDraft(ed.doc.node(key)?.value);

      const runImportBatch = (
        ed: Editor,
        rt: MediaGuardRuntime,
        batch: readonly QueuedMediaImport[]
      ) => {
        const { isAllowedUrl, onReject, rehostImage } = settings;
        if (!rehostImage || batch.length === 0) return;

        const byUrl = new Map<string, QueuedMediaImport[]>();
        for (const item of batch) {
          const list = byUrl.get(item.url);
          if (list) list.push(item);
          else byUrl.set(item.url, [item]);
        }

        const failedUrls: string[] = [];
        const tasks = [...byUrl.entries()].map(async ([url, items]) => {
          const controller = new AbortController();
          for (const item of items) rt.inFlight.set(item.draftKey, controller);

          try {
            let importedUrl: string;
            try {
              importedUrl = await rehostImage(url, {
                signal: controller.signal,
              });
              if (
                typeof importedUrl !== 'string' ||
                !importedUrl.trim() ||
                (isAllowedUrl && !isAllowedUrl(importedUrl))
              ) {
                throw new Error(
                  'Rehosted image URL did not satisfy media policy'
                );
              }
            } catch {
              if (rt.closed || controller.signal.aborted || ed.readOnly) return;
              const live = items.filter((item) =>
                isLiveDraft(ed, item.draftKey)
              );
              if (live.length === 0) return;
              const res = ed.updateResult(
                (tx) => {
                  for (const item of live) {
                    const blk = elementOf(tx, item.draftKey);
                    if (blk && isImageUploadDraft(blk.node)) {
                      replace(tx, blk.at, blk.end + 1, blk.root, [
                        { children: [], type: 'paragraph' },
                      ]);
                    }
                  }
                },
                { save: false }
              );
              if (res.status === 'committed') failedUrls.push(url);
              return;
            }

            if (rt.closed || controller.signal.aborted || ed.readOnly) return;
            ed.update(
              (tx) => {
                for (const item of items) {
                  const blk = elementOf(tx, item.draftKey);
                  if (!blk || !isImageUploadDraft(blk.node)) continue;
                  const nextNode: ElementNode = {
                    ...item.properties,
                    children: hasNonEmptyMediaChildren(item.caption)
                      ? [...item.caption]
                      : [{ text: '' }],
                    type: item.elementType,
                    url: importedUrl,
                  };
                  replace(tx, blk.at, blk.end + 1, blk.root, [nextNode]);
                }
              },
              { merge: true }
            );
          } finally {
            for (const item of items) {
              if (rt.inFlight.get(item.draftKey) === controller) {
                rt.inFlight.delete(item.draftKey);
              }
            }
          }
        });

        void Promise.allSettled(tasks).then(() => {
          if (!rt.closed && failedUrls.length > 0) {
            onReject?.({ reason: 'import-failed', urls: failedUrls });
          }
        });
      };

      return [
        provide(invariantFacet, {
          check: ({ doc: before }, { doc }) => {
            const rejected: string[] = [];
            for (const key of changedKeys(before, doc)) {
              const { at, value: node } = doc.node(key) ?? {};
              // One that only moved is the same node.
              if (
                !at?.root &&
                isElementNode(node) &&
                isMedia(node) &&
                before.node(key)?.value !== node
              ) {
                rejected.push(
                  ...checkNodeMediaUrls(node, settings.isAllowedUrl)
                );
              }
            }
            if (rejected.length > 0) {
              settings.onReject?.({ reason: 'not-allowed', urls: rejected });
              return 'media-url-not-allowed';
            }
            return null;
          },
          pluginKey: 'media_guard',
        }),
        provide(lifecycleFacet, {
          before: (tx) => {
            const ed = hostOf(tx).editor;
            if (!ed) return;
            const rt = getMediaGuardRuntime(ed);
            rt.pendingDropped.length = 0;
            rt.pendingOverCap.length = 0;
            rt.pendingImports.length = 0;
          },
          key: 'media_guard',
          mount: ({ editor: ed }) => {
            const rt = getMediaGuardRuntime(ed);
            rt.closed = false;
            return () => {
              rt.closed = true;
              for (const ac of new Set(rt.inFlight.values())) ac.abort();
              rt.inFlight.clear();
            };
          },
          onCommit: ({ editor: ed }) => {
            const rt = getMediaGuardRuntime(ed);
            if (rt.closed) return;
            for (const [key, ac] of rt.inFlight) {
              if (!isLiveDraft(ed, key)) {
                rt.inFlight.delete(key);
                if (![...rt.inFlight.values()].includes(ac)) ac.abort();
              }
            }
            if (rt.pendingDropped.length > 0) {
              const urls = rt.pendingDropped.splice(0);
              settings.onReject?.({ reason: 'not-allowed', urls });
            }
            if (rt.pendingOverCap.length > 0) {
              const urls = rt.pendingOverCap.splice(0);
              settings.onReject?.({
                maxRemoteImports: settings.maxRemoteImports,
                reason: 'over-cap',
                urls,
              });
            }
            if (rt.pendingImports.length > 0) {
              const batch = rt.pendingImports
                .splice(0)
                .filter((item) => isLiveDraft(ed, item.draftKey));
              if (batch.length > 0) runImportBatch(ed, rt, batch);
            }
          },
        }),
        override(InsertSlice, ({ input, next, tx }) => {
          const { isAllowedUrl } = settings;
          if (!isAllowedUrl) return next(input);
          const ed = editorOf(tx);
          const rt = getMediaGuardRuntime(ed);
          const hasUpload = hasPlugin(ed, 'upload');
          const isProposing = (): boolean => {
            if (!hasPlugin(ed, 'authored')) return false;
            try {
              const viewRaw = getPluginViewStore(ed, 'authored')?.get() as
                | Readonly<{ readonly intent?: unknown }>
                | undefined;
              const storeRaw = getPluginStore(ed, 'authored')?.get() as
                | Readonly<{ readonly intent?: unknown }>
                | undefined;
              return (viewRaw?.intent ?? storeRaw?.intent) === 'propose';
            } catch {
              return false;
            }
          };
          const canRehost =
            hasUpload &&
            Boolean(settings.rehostImage) &&
            !rt.closed &&
            !ed.readOnly &&
            !isProposing();
          const canRehostUrl =
            settings.canRehostImage ?? isDefaultRehostableImageUrl;
          const refillContainers = new Set(settings.refillContainers);

          const classify = (el: ElementNode): MediaSliceAction => {
            if (!isMedia(el)) return { kind: 'keep' };
            const bad: string[] = [];
            for (const field of settings.urlFields) {
              const value = el[field];
              if (
                typeof value === 'string' &&
                value.trim() &&
                !isAllowedUrl(value)
              ) {
                bad.push(value);
              }
            }
            if (bad.length === 0) return { kind: 'keep' };
            const url = typeof el.url === 'string' ? el.url : '';
            if (
              hasUpload &&
              !ed.readOnly &&
              isImageElement(el) &&
              bad.length === 1 &&
              LOCAL_MEDIA_URL_RE.test(url)
            ) {
              return { kind: 'keep' };
            }
            if (
              canRehost &&
              isImageElement(el) &&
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
          const res = sanitizeMediaNodes(
            input.value.children,
            classify,
            {
              maxRemoteImports: settings.maxRemoteImports,
              refillContainers,
            },
            scan
          );

          if (!res.changed && scan.importUrls.size === 0) return next(input);
          const dry = hostOf(tx).isDry;

          if (res.nodes.length === 0) {
            if (!dry) {
              if (scan.droppedUrls.length > 0) {
                settings.onReject?.({
                  reason: 'not-allowed',
                  urls: scan.droppedUrls,
                });
              }
              if (scan.overCapUrls.length > 0) {
                settings.onReject?.({
                  maxRemoteImports: settings.maxRemoteImports,
                  reason: 'over-cap',
                  urls: scan.overCapUrls,
                });
              }
            }
            return true;
          }

          if (!dry) {
            rt.pendingDropped.push(...scan.droppedUrls);
            rt.pendingOverCap.push(...scan.overCapUrls);
          }

          const nextSlice = {
            ...input,
            openEnd: res.lastRemoved ? 0 : input.openEnd,
            openStart: res.firstRemoved ? 0 : input.openStart,
            value: { ...input.value, children: res.nodes },
          };

          if (scan.importUrls.size === 0) {
            return next(nextSlice);
          }

          const existingKeys = new Set<NodeKey>();
          for (const [k, , n] of tx.state.doc.nodes(
            span(0, tx.state.doc.size())
          )) {
            if (isElementNode(n) && isImageElement(n)) existingKeys.add(k);
          }

          const pasted = next(nextSlice);
          if (!pasted) return false;

          const addedImages: Array<{
            key: NodeKey;
            node: ElementNode;
            url: string;
          }> = [];
          for (const [k, , n] of tx.state.doc.nodes(
            span(0, tx.state.doc.size())
          )) {
            if (
              !existingKeys.has(k) &&
              isElementNode(n) &&
              isImageElement(n) &&
              typeof n.url === 'string' &&
              scan.importUrls.has(n.url)
            ) {
              addedImages.push({ key: k, node: n, url: n.url });
            }
          }

          const queued: QueuedMediaImport[] = [];
          for (const item of [...addedImages].reverse()) {
            const blk = elementOf(tx, item.key);
            if (!blk) continue;
            const draftProps: Record<string, Json> = {};
            const allProps: Record<string, Json> = {};
            for (const [k, v] of Object.entries(item.node)) {
              if (
                k === 'children' ||
                k === 'type' ||
                k === 'url' ||
                k === 'id' ||
                v === undefined
              ) {
                continue;
              }
              allProps[k] = v;
              if (!IMAGE_ONLY_PROPS.has(k)) draftProps[k] = v;
            }
            const draft: ElementNode = {
              ...draftProps,
              children: [],
              kind: 'image',
              type: 'upload',
            };
            replace(tx, blk.at, blk.end + 1, blk.root, [draft]);
            const inserted = tx.state.doc.nodes(
              span(blk.at, blk.at + 1, blk.root)
            );
            let draftKey: NodeKey | undefined;
            for (const [k, at, n] of inserted) {
              if (at.pos === blk.at && isImageUploadDraft(n)) {
                draftKey = k;
                break;
              }
            }
            if (draftKey && !dry) {
              queued.push({
                caption: item.node.children,
                draftKey,
                elementType: item.node.type,
                properties: allProps,
                url: item.url,
              });
            }
          }
          if (queued.length > 0) {
            rt.pendingImports.push(...queued.reverse());
          }
          return pasted;
        }),
      ];
    },
    key: 'media_guard',
    options: DEFAULT_MEDIA_GUARD_OPTIONS,
  });

/** Validates a media URL against `MediaGuardPlugin`'s allowlist policy on `editor`. */
export const mediaGuardValidateUrl = (
  editor: Editor,
  url: string
): MediaGuardUrlValidation => {
  const opts =
    pluginOptions<MediaGuardPluginOptions>(editor, 'media_guard') ??
    DEFAULT_MEDIA_GUARD_OPTIONS;
  const { isAllowedUrl } = resolveMediaGuardPolicy(opts);
  return checkMediaUrl(url, isAllowedUrl);
};
