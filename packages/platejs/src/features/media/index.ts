import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  capabilityFacet,
  type CodecEntry,
  commitListener,
  defineCommand,
  definePlugin,
  type Descendant,
  DetailsPolicyPort,
  domElementSpecFacet,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  getNodeAtDoc,
  getPluginStore,
  hasPlugin,
  HOOK_BEFORE_COMMIT,
  htmlRule,
  inputRuleFacet,
  InsertData,
  isElementNode,
  isTextNode,
  lifecycleFacet,
  LockPolicyPort,
  mapPath,
  type NodeKey,
  nodeSchema,
  override,
  type Path,
  pathEquals,
  pathIsAncestor,
  type Plugin,
  pluginElementType,
  type PluginInputRule,
  pluginOptions,
  pluginStoreFacet,
  type Point,
  type PortToken,
  provide,
  renderStaticFacet,
  ReplaceSlice,
  type StateStore,
  type Step,
  type Transaction,
  blockAt,
  blocksInsert,
  childrenGet,
  nodeGet,
  nodeKey,
  nodesGet,
  nodesPath,
  nodesRemove,
  nodesReplace,
  nodesReplaceChildren,
  selectionGet,
  textDeleteAt,
  valueGet,
  nodesInsert,
  nodesSet,
} from '../../core';
import {
  EDITOR_INTERNALS,
  getRawSession,
  getSurfaceRuntime,
} from '../../core/commit-pipeline';
import { defineEffect } from '../../core/effect';
import { defineBuiltinPlugin } from '../../core/plugin';
import { getTxScope } from '../../core/scope-coords';
import { selectionRoot } from '../../core/tree-selection';
import { getTxDraft, TX_SURFACE_EDITOR } from '../../core/tx-internal';
import { getEditorViewAuthored } from '../../core/view-authored-state';
import {
  decideInterchangeUrl,
  type InterchangeUrlRole,
  isCanonicalBlobUri,
  sanitizeInterchangeUrl,
} from '../../interchange';
import {
  encodeInterchangeUrlInput,
  hasDangerousUrlScheme,
  isWellFormedBlobUrl,
  parseInterchangeSrcset,
} from '../../interchange/url-policy';
import { mediaFormats, mediaNode } from './mediaHtml.internal';
import {
  extractMediaEmbedInput,
  parseMediaEmbedUrl,
  parseExactProviderLink,
  holdsOneLink,
} from './parseMediaEmbedUrl.internal';

/** Non-destructive crop insets in normalized percentages (`0` to `< 100`). */
export interface ImageCrop {
  readonly bottom: number;
  readonly left: number;
  readonly right: number;
  readonly top: number;
}

/** Focal point coordinates in percentages (`0` to `100`) for responsive crops. */
export interface ImageFocus {
  readonly x: number;
  readonly y: number;
}

/** Floating text-wrap side for an image element. */
export type ImageWrap = 'left' | 'right';

/** Element node representing an image block with layout and crop metadata. */
export interface ImageElement extends ElementNode {
  readonly alt?: string;
  readonly crop?: ImageCrop;
  readonly focus?: ImageFocus;
  readonly naturalHeight?: number;
  readonly naturalWidth?: number;
  readonly textAlign?:
    | 'center'
    | 'end'
    | 'justify'
    | 'left'
    | 'right'
    | 'start';
  readonly title?: string;
  readonly type: 'img' | 'image';
  readonly url: string;
  readonly width?: number | string;
  readonly wrap?: ImageWrap;
  readonly wrapMargin?: number;
}

/** Shared URL validation and transform state for media plugins. */
export type MediaPluginState = {
  isUrl: ((text: string) => boolean) | null;
  transformUrl: ((url: string) => string) | null;
};

/** Plugin state for `BaseMediaEmbedPlugin`. */
export type MediaEmbedPluginState = MediaPluginState & {
  transformUrl: (url: string) => string;
};

/** Construction input shared by scoped media insert commands. */
export type MediaInsertInput = {
  caption?: string | readonly Descendant[];
  id?: string;
  url: string;
  width?: number | string;
};

/** Input options for inserting a file attachment element. */
export type FileInsertInput = MediaInsertInput & {
  name?: string;
};

/** Media insertion input adding horizontal text alignment. */
export type AlignedMediaInsertInput = MediaInsertInput & {
  textAlign?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
};

/** Input options for inserting an image element with alt, crop, and wrap settings. */
export type ImageInsertInput = AlignedMediaInsertInput & {
  alt?: string;
  crop?: ImageCrop;
  naturalHeight?: number;
  naturalWidth?: number;
  title?: string;
  wrap?: ImageWrap;
  wrapMargin?: number;
};

/** Input options for inserting a third-party provider media embed element. */
export type ProviderMediaInsertInput = AlignedMediaInsertInput & {
  provider?: string;
  sourceUrl?: string;
};

/** Third-party media providers recognized by Plate's embed URL parser. */
export type MediaEmbedProvider =
  | 'coub'
  | 'dailymotion'
  | 'twitter'
  | 'vimeo'
  | 'youku'
  | 'youtube';

/** Normalized embed metadata returned by `parseMediaEmbedUrl`. */
export type ParsedMediaEmbed =
  | {
      id: string;
      kind: 'tweet';
      provider: 'twitter';
      sourceUrl?: string;
      url: string;
    }
  | {
      id: string;
      kind: 'video';
      provider: Exclude<MediaEmbedProvider, 'twitter'>;
      sourceUrl?: string;
      url: string;
    };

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

export { parseMediaEmbedUrl };

/** Options configuring when the auto-image input rule triggers. */
export interface AutoImageRuleOptions {
  readonly variant?: 'paste' | (string & {});
  readonly [key: string]: unknown;
}

/** Options configuring when the auto-embed input rule triggers. */
export interface AutoEmbedRuleOptions {
  readonly enabled?: (editor: Editor) => boolean;
  readonly variant?: 'paste' | (string & {});
  readonly [key: string]: unknown;
}

function applyMediaBlockInputRule(
  editor: Editor,
  match: RegExpMatchArray,
  point: Point | undefined,
  node: ElementNode
): boolean {
  const matchedText = match[0] ?? '';
  if (!matchedText) return false;
  const sel = selectionGet(editor);
  const root = point?.root ?? (sel && 'root' in sel ? sel.root : undefined);
  const leafPath =
    point?.path ?? (sel?.kind === 'text' ? sel.anchor.path : [0, 0]);
  const blockIndex = leafPath[0] ?? 0;
  const leaf = nodeGet(editor, leafPath, root);
  const block = blockAt(editor, blockIndex, root);

  const committed = editor.tx(
    (tx) => {
      if (leaf && isTextNode(leaf)) {
        const endOffset =
          point && typeof point.offset === 'number'
            ? Math.min(point.offset, leaf.text.length)
            : leaf.text.length;
        const startOffset = Math.max(0, endOffset - matchedText.length);
        const delLen = endOffset - startOffset;
        const remainingLen = leaf.text.length - delLen;
        if (delLen > 0) {
          textDeleteAt(
            tx,
            { offset: startOffset, path: leafPath },
            delLen,
            root
          );
        }
        const onlyMatchedBlock =
          block &&
          isElementNode(block) &&
          block.children.length === 1 &&
          remainingLen === 0;
        const insertIndex = onlyMatchedBlock ? blockIndex : blockIndex + 1;
        nodesInsert(tx, [node], { at: [insertIndex], root });
      } else {
        nodesInsert(tx, [node], { at: [blockIndex], root });
      }
    },
    { merge: false, origin: 'input-rule:media' }
  );
  return committed !== null;
}

const IMAGE_URL_EXT_RE =
  /^https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i;

function editsPlainly(editor: Editor) {
  const view = getEditorViewAuthored(editor);
  const authoredPort = editor.getPort(AuthoredPolicyPort) as
    | {
        readonly getMode?: () => string;
        readonly getViewMode?: () => string;
      }
    | undefined;
  const viewMode = authoredPort?.getViewMode?.();
  return (
    !view?.preview &&
    view?.intent !== 'propose' &&
    viewMode !== 'accepted' &&
    viewMode !== 'proposed' &&
    authoredPort?.getMode?.() !== 'suggesting' &&
    !editor.state.readOnly
  );
}
function mediaPasteRule(
  type: 'image' | 'mediaEmbed',
  enabled?: (editor: Editor) => boolean
): PluginInputRule {
  return {
    target: 'insertData',
    priority: 100,
    resolve({ editor, selection, text, isCollapsed, getBlockEntry, data }) {
      if (
        !isCollapsed ||
        selection?.kind !== 'text' ||
        !editsPlainly(editor) ||
        enabled?.(editor) === false ||
        data?.types?.some((x: string) => x.startsWith('application/x-editor'))
      ) {
        return undefined;
      }
      if (!/^[ \t]*https?:\/\/\S+[ \t]*$/i.test(text)) return undefined;
      if (
        (selectionRoot(selection) ?? 'main') !== (editor.state.root ?? 'main')
      ) {
        return undefined;
      }
      const url = text.trim();
      if (!holdsOneLink(url)) return undefined;
      if (
        type === 'mediaEmbed'
          ? !parseExactProviderLink(url)
          : !IMAGE_URL_EXT_RE.test(url) || /\/\.[^/]+$/.test(url)
      ) {
        return undefined;
      }
      const entry = getBlockEntry();
      const paragraph = resolvePluginNodeType(editor, 'paragraph');
      const block = entry?.[0];
      if (
        !block ||
        block.type !== paragraph ||
        !block.children.every(
          (child: unknown) => isTextNode(child) && child.text === ''
        ) ||
        Object.keys(block).some((k) => !['type', 'id', 'children'].includes(k))
      ) {
        return undefined;
      }
      return {
        key: editor.key(block),
        path: data?.getData?.('text/html') ? entry?.[1] : undefined,
        url,
        paragraph,
        root: selectionRoot(selection),
      };
    },
    followUp({ editor, tx }, raw) {
      const {
        key,
        url,
        paragraph,
        root,
        path: originalPath,
      } = raw as {
        path?: Path;
        key: NodeKey;
        url: string;
        paragraph: string;
        root?: string;
      };
      const entry =
        nodesGet(tx, key, root) ??
        (originalPath ? nodesGet(tx, originalPath, root) : undefined);
      if (!entry || !editsPlainly(editor)) return;
      const [line, path] = entry;
      const lineKey = tx.key(line);
      if (
        !isElementNode(line) ||
        line.type !== paragraph ||
        Object.keys(line).some((k) => !['children', 'id', 'type'].includes(k))
      ) {
        return;
      }
      const selection = tx.selection();
      if (
        selection?.kind === 'node' &&
        (selection.root ?? undefined) === root &&
        selection.paths.some((p: Path) => pathIsAncestor(path, p))
      ) {
        return;
      }
      let text = '';
      for (const child of line.children) {
        if (isTextNode(child) && Object.keys(child).length === 1) {
          text += child.text;
        } else if (
          isElementNode(child) &&
          child.type === resolvePluginNodeType(editor, 'link') &&
          child.children.length === 1 &&
          isTextNode(child.children[0]) &&
          Object.keys(child.children[0]).length === 1 &&
          Object.keys(child).every((k) =>
            ['type', 'children', 'id', 'url'].includes(k)
          )
        ) {
          text += child.children[0].text;
        } else return;
      }
      if (
        /[\r\n]/.test(text) ||
        encodeInterchangeUrlInput(text.trim()) !==
          encodeInterchangeUrlInput(url)
      ) {
        return;
      }
      const parsed =
        type === 'mediaEmbed' ? parseMediaEmbedUrl(url) : undefined;
      const input = parsed
        ? {
            url: parsed.url,
            provider: parsed.provider,
            sourceUrl: parsed.sourceUrl,
          }
        : { url: encodeInterchangeUrlInput(url) };
      const inserted = mediaInsertInTx(editor, tx, type, input, {
        before: path,
        replaceEmpty: false,
        select: false,
        root: root ?? 'main',
      });
      if (!inserted) return;
      const current = lineKey && nodesGet(tx, lineKey, root);
      if (!current) return;
      const position = tx.selection();
      const start = {
        offset: 0,
        path: [...current[1], 0],
        ...(root ? { root } : {}),
      };
      const moved = (p: Point) =>
        pathIsAncestor(current[1], p.path) ? start : p;
      nodesReplaceChildren(tx, [{ text: '' }], { at: current[1], root });
      if (position?.kind === 'text' && selectionRoot(position) === root) {
        tx.setSelection({
          ...position,
          anchor: moved(position.anchor),
          focus: moved(position.focus),
        });
      } else if (position) tx.setSelection(position);
    },
  };
}

/** Input rule factories converting pasted URLs and markdown into image blocks. */
export const ImageRules = Object.freeze({
  autoImage: (options?: AutoImageRuleOptions): PluginInputRule => {
    if (options?.variant === 'paste') return mediaPasteRule('image');
    return {
      match: /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i,
      run: (editor, match, point) => {
        const rawUrl = (match[0] ?? '').trim();
        const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
        if (!safeUrl) return false;
        const opts = resolveMediaEffectiveOptions(editor, 'image');
        const isUrlFn = opts.isUrl ?? null;
        if (isUrlFn) {
          if (!isUrlFn(safeUrl)) return false;
        } else if (!IMAGE_URL_EXT_RE.test(safeUrl)) {
          return false;
        }
        const transformUrlFn = opts.transformUrl ?? null;
        const finalUrl = transformUrlFn
          ? (sanitizeInterchangeUrl(transformUrlFn(safeUrl), 'image') ??
            safeUrl)
          : safeUrl;
        const imageNode: ElementNode = {
          children: [{ text: '' }],
          type: 'image',
          url: finalUrl,
        };
        return applyMediaBlockInputRule(editor, match, point, imageNode);
      },
    };
  },
  markdown: (): PluginInputRule => ({
    match: /!\[([^\]]*)\]\(([^)]+)\)$/,
    run: (editor, match, point) => {
      const alt = match[1] ?? '';
      const rawUrl = (match[2] ?? '').trim();
      const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
      if (!safeUrl) return false;
      const opts = resolveMediaEffectiveOptions(editor, 'image');
      const transformUrlFn = opts.transformUrl ?? null;
      const finalUrl = transformUrlFn
        ? (sanitizeInterchangeUrl(transformUrlFn(safeUrl), 'image') ?? safeUrl)
        : safeUrl;
      return applyMediaBlockInputRule(editor, match, point, {
        ...(alt ? { alt } : {}),
        children: [{ text: '' }],
        type: 'image',
        url: finalUrl,
      });
    },
  }),
});

/** Input rule factories converting pasted or typed URLs into media embeds. */
export const MediaEmbedRules = Object.freeze({
  autoEmbed: (options?: AutoEmbedRuleOptions): PluginInputRule => {
    if (options?.variant === 'paste') {
      return mediaPasteRule('mediaEmbed', options.enabled);
    }
    return {
      match: /https?:\/\/\S+$/,
      run: (editor, match, point) => {
        if (options?.enabled && !options.enabled(editor)) return false;
        const rawUrl = (match[0] ?? '').trim();
        const parsed = parseMediaEmbedUrl(rawUrl);
        if (!parsed) return false;
        const embedNode: ElementNode = {
          children: [{ text: '' }],
          provider: parsed.provider,
          ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
          type: 'mediaEmbed',
          url: parsed.url,
        };
        return applyMediaBlockInputRule(editor, match, point, embedNode);
      },
    };
  },
  url: (): PluginInputRule => ({
    match: /https?:\/\/\S+$/,
    run: (editor, match, point) => {
      const rawUrl = (match[0] ?? '').trim();
      const parsed = parseMediaEmbedUrl(rawUrl);
      const safeUrl = parsed?.url ?? sanitizeInterchangeUrl(rawUrl, 'embed');
      if (!safeUrl) return false;
      return applyMediaBlockInputRule(editor, match, point, {
        children: [{ text: '' }],
        ...(parsed?.provider ? { provider: parsed.provider } : {}),
        ...(parsed?.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
        type: 'mediaEmbed',
        url: safeUrl,
      });
    },
  }),
});

/** Configuration options for headless media element plugins. */
export interface BaseMediaPluginOptions {
  readonly initialState?: Partial<MediaPluginState>;
  readonly inputRules?: readonly PluginInputRule[];
  readonly isUrl?: ((text: string) => boolean) | null;
  readonly transformUrl?: ((url: string) => string) | null;
  readonly type?: string;
}

const DEFAULT_MEDIA_OPTIONS: BaseMediaPluginOptions = {
  inputRules: undefined,
  isUrl: undefined,
  transformUrl: undefined,
};
const createMediaInitialState = (): MediaPluginState => ({
  isUrl: null,
  transformUrl: null,
});

interface MediaPluginConfigEntry {
  readonly options: BaseMediaPluginOptions;
  readonly state?: StateStore<MediaPluginState>;
}

const MEDIA_PLUGIN_CONFIGS =
  /*#__PURE__*/
  new WeakMap<object, Map<string, MediaPluginConfigEntry>>();

const MEDIA_GUARD_OPTIONS_BY_SESSION =
  /*#__PURE__*/
  new WeakMap<object, MediaGuardPluginOptions>();

const isMediaEditor = (target: Editor | Transaction): target is Editor =>
  'tx' in target && typeof target.tx === 'function';

const resolveMediaTarget = (
  target: Editor | Transaction
): { readonly editor: Editor; readonly tx?: Transaction } => {
  if (isMediaEditor(target)) return { editor: target };
  const editor =
    getTxScope(target)?.txEditor ??
    (target as unknown as Record<symbol, Editor | undefined>)[
      TX_SURFACE_EDITOR
    ] ??
    (getTxDraft(target)?.params.editor as Editor | undefined);
  if (!editor) {
    throw new Error('Transaction is not bound to an editor.');
  }
  return { editor, tx: target };
};

function resolvePluginNodeType(editor: Editor, key: string): string {
  return pluginElementType(editor, key) ?? key;
}

const MEDIA_NORMALIZE_PORT: PortToken<
  (type: string, rawUrl: string) => NormalizedMediaUrl | undefined
> = Object.freeze({
  description: 'media.normalizeUrl',
  id:
    /*#__PURE__*/
    Symbol.for('platejs.port.media.normalizeUrl'),
});

const MEDIA_NORMALIZE_IMPLS =
  /*#__PURE__*/
  new WeakMap<
    object,
    (
      targetType: string,
      rawUrl: string
    ) => ReturnType<typeof runMediaNormalizeUrl>
  >();

function registerMediaPluginConfig(
  editor: Editor,
  type: string,
  options: BaseMediaPluginOptions,
  state?: StateStore<MediaPluginState>
): () => void {
  const session = getRawSession(editor);
  let map = MEDIA_PLUGIN_CONFIGS.get(session);
  if (!map) {
    map = new Map();
    MEDIA_PLUGIN_CONFIGS.set(session, map);
  }
  const entry: MediaPluginConfigEntry = { options, state };
  map.set(type, entry);
  const rawSession = EDITOR_INTERNALS.get(editor)?.getRawSession();
  if (rawSession && !MEDIA_NORMALIZE_IMPLS.has(rawSession)) {
    const normalizePortImpl = (targetType: string, rawUrl: string) =>
      runMediaNormalizeUrl(editor, targetType, rawUrl);
    MEDIA_NORMALIZE_IMPLS.set(rawSession, normalizePortImpl);
    rawSession.registerPort(MEDIA_NORMALIZE_PORT, normalizePortImpl);
  }
  return () => {
    const cur = MEDIA_PLUGIN_CONFIGS.get(session);
    if (cur?.get(type) === entry) {
      cur.delete(type);
      if (cur.size === 0) {
        MEDIA_PLUGIN_CONFIGS.delete(session);
        const impl = rawSession && MEDIA_NORMALIZE_IMPLS.get(rawSession);
        if (rawSession && impl) {
          MEDIA_NORMALIZE_IMPLS.delete(rawSession);
          rawSession.unregisterPort(MEDIA_NORMALIZE_PORT, impl);
        }
      }
    }
  };
}

function resolveMediaEffectiveOptions(
  editor: Editor,
  type: string,
  explicitOptions?: BaseMediaPluginOptions,
  explicitState?: { readonly get: () => Partial<MediaPluginState> }
): BaseMediaPluginOptions {
  const saved = MEDIA_PLUGIN_CONFIGS.get(getRawSession(editor))?.get(type);
  const installedOptions = hasPlugin(editor, type)
    ? pluginOptions<BaseMediaPluginOptions>(editor, type)
    : undefined;
  const opts =
    explicitOptions ??
    saved?.options ??
    installedOptions ??
    DEFAULT_MEDIA_OPTIONS;
  const s =
    explicitState?.get?.() ??
    saved?.state?.get?.() ??
    (hasPlugin(editor, type)
      ? getPluginStore<MediaPluginState>(editor, type).get()
      : undefined);
  const isEmbed = type === 'mediaEmbed' || type === 'media_embed';
  const defaultTransform = isEmbed ? extractMediaEmbedInput : null;
  return {
    ...opts,
    isUrl: s?.isUrl ?? opts.isUrl ?? opts.initialState?.isUrl ?? null,
    transformUrl:
      s?.transformUrl ??
      (opts.transformUrl !== undefined
        ? opts.transformUrl
        : opts.initialState?.transformUrl !== undefined
          ? opts.initialState.transformUrl
          : defaultTransform),
  };
}

function resolveMediaGuardOptions(editor: Editor): MediaGuardPluginOptions {
  return (
    MEDIA_GUARD_OPTIONS_BY_SESSION.get(getRawSession(editor)) ??
    pluginOptions<MediaGuardPluginOptions>(editor, MediaGuardPlugin) ??
    DEFAULT_MEDIA_GUARD_OPTIONS
  );
}

/** Normalized URL and optional provider metadata returned by media URL normalization. */
export type NormalizedMediaUrl = Readonly<{
  provider?: string;
  sourceUrl?: string;
  url: string;
}>;

/** Placement options accepted by media `insert` verbs. */
export type MediaInsertOptions = Readonly<{
  after?: NodeKey | Path;
  at?: Path;
  before?: NodeKey | Path;
  replaceEmpty?: boolean;
  root?: string;
  select?: boolean;
  [key: string]: unknown;
}>;

/** Targeting options accepted by media `set` and `setUrl` verbs. */
export type MediaSetOptions = Readonly<{
  at?: Path;
  root?: string;
}>;

function resolveMediaInterchangeRole(type: string): InterchangeUrlRole {
  if (type === 'image' || type === 'img') return 'image';
  if (type === 'mediaEmbed' || type === 'media_embed') return 'embed';
  return 'media';
}

const PROTOCOL_AND_DOMAIN_RE = /^(?:\w+:)?\/\/(\S+)$/;
const EMAIL_LINK_RE = /^mailto:([^?\\]+)/i;
const LOCALHOST_DOMAIN_RE = /^localhost[\d:?]*(?:[^\d:?]\S*)?$/;
const NON_LOCALHOST_DOMAIN_RE = /^[^\s.]+\.\S{2,}$/;

function isDefaultMediaUrl(value: string): boolean {
  if (isCanonicalBlobUri(value)) return true;
  const match = PROTOCOL_AND_DOMAIN_RE.exec(value) ?? EMAIL_LINK_RE.exec(value);
  const afterProtocol = match?.[1];
  if (!afterProtocol) return false;
  try {
    // oxlint-disable-next-line no-new -- [P1 local-invariant] URL construction is the native validation operation.
    new URL(value);
  } catch {
    return false;
  }
  return (
    LOCALHOST_DOMAIN_RE.test(afterProtocol) ||
    NON_LOCALHOST_DOMAIN_RE.test(afterProtocol)
  );
}

function normalizeMediaUrlForType(
  rawUrl: string,
  type: string,
  options?: BaseMediaPluginOptions
): {
  readonly provider?: string;
  readonly sourceUrl?: string;
  readonly url: string;
} | null {
  if (typeof rawUrl !== 'string') return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  const isUrl = options?.isUrl ?? options?.initialState?.isUrl ?? null;
  const transformUrl =
    options?.transformUrl ?? options?.initialState?.transformUrl ?? null;
  const transformed = transformUrl ? transformUrl(trimmed) : trimmed;
  const role = resolveMediaInterchangeRole(type);
  if (type === 'mediaEmbed' || type === 'media_embed') {
    const parsed = parseMediaEmbedUrl(transformed);
    if (parsed) {
      if (isUrl ? !isUrl(parsed.url) : !isDefaultMediaUrl(parsed.url)) {
        return null;
      }
      return {
        provider: parsed.provider,
        ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
        url: parsed.url,
      };
    }
  }
  const safe = sanitizeInterchangeUrl(transformed, role);
  if (safe) {
    if (isUrl ? !isUrl(safe) : !isDefaultMediaUrl(safe)) return null;
    return { url: safe };
  }
  if (
    role !== 'embed' &&
    isUrl &&
    isWellFormedBlobUrl(transformed) &&
    !hasDangerousUrlScheme(transformed) &&
    isUrl(transformed)
  ) {
    return { url: transformed };
  }
  return null;
}

function findMediaElementPathInTx(
  tx: Transaction,
  target: ElementNode,
  root?: string
): Path | null {
  const walk = (nodes: readonly Descendant[], prefix: Path): Path | null => {
    for (let i = 0; i < nodes.length; i += 1) {
      const child = nodes[i];
      if (!isElementNode(child)) continue;
      const p = [...prefix, i];
      if (child === target) return p;
      if (child.children.length > 0) {
        const hit = walk(child.children, p);
        if (hit) return hit;
      }
    }
    return null;
  };
  return walk(tx.children(root), []);
}

function resolveMediaTargetPath(
  tx: Transaction,
  type: string,
  element: ElementNode | undefined,
  at: unknown,
  root?: string
): Path | null {
  if (Array.isArray(at) && at.length > 0) return at as Path;
  if (element) {
    const hit = findMediaElementPathInTx(tx, element, root);
    if (hit) return hit;
  }
  const sel = tx.selection();
  if (sel?.kind === 'node' && sel.paths.length > 0) {
    return sel.paths[0];
  }
  if (sel?.kind === 'text') {
    for (let depth = sel.anchor.path.length; depth >= 1; depth -= 1) {
      const candidate = sel.anchor.path.slice(0, depth);
      const node = getNodeAtDoc(tx.getValue(), candidate, root);
      if (node && isElementNode(node) && node.type === type) {
        return candidate;
      }
    }
  }
  return null;
}

function mediaInsertInTx(
  editor: Editor,
  tx: Transaction,
  type: string,
  input: string | (MediaInsertInput & Readonly<Record<string, unknown>>),
  insertOptions?: MediaInsertOptions,
  explicitOptions?: BaseMediaPluginOptions,
  explicitState?: { readonly get: () => Partial<MediaPluginState> }
): boolean {
  const rawInput = typeof input === 'string' ? { url: input } : input;
  if (!rawInput || typeof rawInput.url !== 'string') return false;
  const normalized = normalizeMediaUrlForType(
    rawInput.url,
    type,
    resolveMediaEffectiveOptions(editor, type, explicitOptions, explicitState)
  );
  if (!normalized) return false;

  if (
    !tx.selection() &&
    !insertOptions?.at &&
    !insertOptions?.after &&
    !insertOptions?.before
  ) {
    return false;
  }
  const { caption, ...rest } = rawInput;
  let derivedFileName: string | undefined;
  if (
    type === 'file' &&
    rest.name === undefined &&
    !normalized.url.startsWith('blob:')
  ) {
    try {
      const parsedUrl = new URL(normalized.url);
      const segments = parsedUrl.pathname.split('/');
      for (let idx = segments.length - 1; idx >= 0; idx -= 1) {
        const seg = segments[idx];
        if (seg.length > 0) {
          derivedFileName = decodeURIComponent(seg);
          break;
        }
      }
    } catch {
      // Non-absolute URLs keep name omitted.
    }
  }
  const children: readonly Descendant[] =
    typeof caption === 'string'
      ? [{ text: caption }]
      : Array.isArray(caption) && caption.length > 0
        ? (caption as readonly Descendant[])
        : [{ text: '' }];
  const element: ElementNode = {
    ...Object.fromEntries(
      Object.entries(rest).filter(([, value]) => value !== undefined)
    ),
    ...(type === 'mediaEmbed' && !rest.id ? { id: crypto.randomUUID() } : {}),
    ...(derivedFileName !== undefined ? { name: derivedFileName } : {}),
    ...(normalized.provider && rest.provider === undefined
      ? { provider: normalized.provider }
      : {}),
    ...(normalized.sourceUrl && rest.sourceUrl === undefined
      ? { sourceUrl: normalized.sourceUrl }
      : {}),
    children,
    type,
    url: normalized.url,
  };

  const sel = tx.selection();
  const root =
    insertOptions?.root ??
    (sel && 'root' in sel && typeof sel.root === 'string'
      ? sel.root
      : undefined);

  if (Array.isArray(insertOptions?.at) && insertOptions.at.length === 1) {
    const rootChildren = tx.children(root);
    const idx = Math.max(0, Math.min(insertOptions.at[0], rootChildren.length));
    nodesInsert(tx, [element], { at: [idx], root });
    if (insertOptions.select) {
      const insertedPath: Path = [idx];
      tx.setSelection({
        anchor: { offset: 0, path: [...insertedPath, 0] },
        focus: { offset: 0, path: [...insertedPath, 0] },
        kind: 'text',
        ...(root ? { root } : {}),
      });
    }
    return true;
  }

  const inserted = blocksInsert(tx, element, {
    replaceEmpty: true,
    select: false,
    ...insertOptions,
    ...(root ? { root } : {}),
  });
  if (inserted === false || inserted === undefined) return false;
  if (Array.isArray(inserted) && insertOptions?.select) {
    tx.setSelection({
      anchor: { offset: 0, path: [...(inserted as Path), 0] },
      focus: { offset: 0, path: [...(inserted as Path), 0] },
      kind: 'text',
      ...(root ? { root } : {}),
    });
  }
  return true;
}

function mediaSetInTx(
  tx: Transaction,
  type: string,
  patchInput: Readonly<Record<string, unknown>>,
  setOptions?: MediaSetOptions
): boolean {
  if (!patchInput || typeof patchInput !== 'object') return false;
  const { element, ...patch } = patchInput as {
    readonly element?: ElementNode;
    readonly [key: string]: unknown;
  };
  const sel = tx.selection();
  const root =
    setOptions?.root ??
    (sel && 'root' in sel && typeof sel.root === 'string'
      ? sel.root
      : undefined);
  const path = resolveMediaTargetPath(tx, type, element, setOptions?.at, root);
  if (!path) return false;
  if (Object.keys(patch).length === 0) return true;
  nodesSet(tx, patch, { at: path, root });
  return true;
}

function mediaSetUrlInTx(
  editor: Editor,
  tx: Transaction,
  type: string,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  setOptions?: MediaSetOptions,
  explicitOptions?: BaseMediaPluginOptions,
  explicitState?: { readonly get: () => Partial<MediaPluginState> }
): boolean {
  const rawUrl = typeof input === 'string' ? input : input?.url;
  const element =
    typeof input === 'object' && input !== null ? input.element : undefined;
  if (typeof rawUrl !== 'string') return false;
  const normalized = normalizeMediaUrlForType(
    rawUrl,
    type,
    resolveMediaEffectiveOptions(editor, type, explicitOptions, explicitState)
  );
  if (!normalized) return false;
  const sel = tx.selection();
  const root =
    setOptions?.root ??
    (sel && 'root' in sel && typeof sel.root === 'string'
      ? sel.root
      : undefined);
  const path = resolveMediaTargetPath(tx, type, element, setOptions?.at, root);
  if (!path) return false;
  const patch: Record<string, unknown> = { url: normalized.url };
  if (type === 'mediaEmbed' || type === 'media_embed') {
    if (!nodesGet(tx, path, root)?.[0].id) patch.id = crypto.randomUUID();
    patch.provider = normalized.provider;
    patch.sourceUrl = normalized.sourceUrl;
  }
  nodesSet(tx, patch, { at: path, root });
  return true;
}

/** Input payload for overridable media insertion commands. */
export interface InsertMediaCommandInput<
  TInput = MediaInsertInput & Readonly<Record<string, unknown>>,
> {
  readonly input: string | TInput;
  readonly options?: MediaInsertOptions;
}

/** Overridable command inserting an image element into a transaction. */
export const InsertImage =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<ImageInsertInput>>(
    'media.insertImage',
    (tx, { input, options }) =>
      mediaInsertInTx(
        resolveMediaTarget(tx).editor,
        tx,
        'image',
        input,
        options
      )
  );

/** Overridable command inserting a video element into a transaction. */
export const InsertVideo =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<ProviderMediaInsertInput>>(
    'media.insertVideo',
    (tx, { input, options }) =>
      mediaInsertInTx(
        resolveMediaTarget(tx).editor,
        tx,
        'video',
        input,
        options
      )
  );

/** Overridable command inserting an audio element into a transaction. */
export const InsertAudio =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<AlignedMediaInsertInput>>(
    'media.insertAudio',
    (tx, { input, options }) =>
      mediaInsertInTx(
        resolveMediaTarget(tx).editor,
        tx,
        'audio',
        input,
        options
      )
  );

/** Overridable command inserting a file element into a transaction. */
export const InsertFile =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<FileInsertInput>>(
    'media.insertFile',
    (tx, { input, options }) =>
      mediaInsertInTx(resolveMediaTarget(tx).editor, tx, 'file', input, options)
  );

/** Overridable command inserting a media embed element into a transaction. */
export const InsertMediaEmbed =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<ProviderMediaInsertInput>>(
    'media.insertMediaEmbed',
    (tx, { input, options }) =>
      mediaInsertInTx(
        resolveMediaTarget(tx).editor,
        tx,
        'mediaEmbed',
        input,
        options
      )
  );

const MEDIA_INSERT_COMMANDS = {
  audio: InsertAudio,
  file: InsertFile,
  image: InsertImage,
  mediaEmbed: InsertMediaEmbed,
  video: InsertVideo,
} as const;

function runMediaInsert(
  target: Editor | Transaction,
  type: string,
  input: string | (MediaInsertInput & Readonly<Record<string, unknown>>),
  insertOptions?: MediaInsertOptions
): boolean {
  const { editor, tx } = resolveMediaTarget(target);
  const cmd = MEDIA_INSERT_COMMANDS[type as keyof typeof MEDIA_INSERT_COMMANDS];
  const exec = (activeTx: Transaction): boolean => {
    if (cmd) {
      const result: unknown = activeTx.run(cmd, {
        input,
        options: insertOptions,
      });
      return Boolean(result);
    }
    return mediaInsertInTx(editor, activeTx, type, input, insertOptions);
  };
  if (tx) return exec(tx);
  let ok = false;
  const committed = editor.tx((innerTx) => {
    ok = exec(innerTx);
  });
  return committed !== null && ok;
}

function runMediaSet(
  target: Editor | Transaction,
  type: string,
  patchInput: Readonly<Record<string, unknown>>,
  setOptions?: MediaSetOptions
): boolean {
  const { editor, tx } = resolveMediaTarget(target);
  if (tx) return mediaSetInTx(tx, type, patchInput, setOptions);
  let ok = false;
  const committed = editor.tx((innerTx) => {
    ok = mediaSetInTx(innerTx, type, patchInput, setOptions);
  });
  return committed !== null && ok;
}

function runMediaSetUrl(
  target: Editor | Transaction,
  type: string,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  setOptions?: MediaSetOptions
): boolean {
  const { editor, tx } = resolveMediaTarget(target);
  if (tx) return mediaSetUrlInTx(editor, tx, type, input, setOptions);
  let ok = false;
  const committed = editor.tx((innerTx) => {
    ok = mediaSetUrlInTx(editor, innerTx, type, input, setOptions);
  });
  return committed !== null && ok;
}

/** Placement and caption options for async media URL insertion via `*InsertUrl`. */
export type MediaUrlOptions = Readonly<{
  after?: NodeKey | Path;
  at?: Path;
  before?: NodeKey | Path;
  caption?: MediaInsertInput['caption'];
  replaceEmpty?: boolean;
  root?: string;
  select?: boolean;
}>;

function captureMediaTarget(
  editor: Editor,
  type: string,
  opts: MediaUrlOptions
) {
  if (opts.replaceEmpty !== undefined && (opts.before || opts.at)) {
    throw new Error('replaceEmpty applies only to an after landing');
  }
  if (editor.state.readOnly) return undefined;
  const sel = selectionGet(editor);
  const point = sel?.kind === 'text' ? sel.anchor : undefined;
  let root = opts.root ?? point?.root ?? sel?.root ?? editor.state.root;
  let before = opts.before !== undefined;
  const ref = opts.after ?? opts.before;
  let path: Path | undefined;
  if (ref !== undefined && !Array.isArray(ref)) {
    for (const candidate of new Set([
      root ?? 'main',
      ...Object.keys(valueGet(editor).roots ?? {}),
    ])) {
      const match = nodesPath(editor, ref, candidate);
      if (match) {
        path = match;
        root = candidate;
        break;
      }
    }
  } else if (opts.at) {
    const index = opts.at.at(-1);
    if (index === undefined || index < 0) return undefined;
    const siblings =
      opts.at.length === 1
        ? childrenGet(editor, root)
        : nodeGet(editor, opts.at.slice(0, -1), root)?.children;
    if (!Array.isArray(siblings) || index > siblings.length) return undefined;
    before = index < siblings.length;
    path = before ? opts.at : [...opts.at.slice(0, -1), index - 1];
  } else {
    path = ref ?? point?.path;
  }
  if (!path?.length) return undefined;
  const lock = editor.getPort(LockPolicyPort);
  if (lock?.isRootLocked(root) || lock?.isPathLocked(path, root)) {
    return undefined;
  }
  let block = nodeGet(editor, path, root);
  while (block && (isTextNode(block) || editor.state.schema.isInline(block))) {
    path = path.slice(0, -1);
    block = nodeGet(editor, path, root);
  }
  if (!block || !isElementNode(block)) return undefined;
  if (block.type === 'summary' && path.length > 1) {
    const parent = path.slice(0, -1);
    const key = nodeKey(editor, parent, root);
    const detailsPort = editor.getPort(DetailsPolicyPort);
    if (detailsPort && key && !detailsPort.isOpen(editor, key)) path = parent;
  }
  if (path.length > 1) {
    const parent = nodeGet(editor, path.slice(0, -1), root);
    if (
      !parent ||
      !isElementNode(parent) ||
      !editor.state.schema.canInsert(parent.type, type)
    ) {
      return undefined;
    }
  }
  const key = nodeKey(editor, path, root);
  if (!key) return undefined;
  return { key: String(key), root, before };
}

async function runMediaInsertUrl(
  editor: Editor,
  type: string,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts: MediaUrlOptions = {}
): Promise<boolean> {
  // Hold the block key while the user is entering a URL. Its text or position may change.
  const target = captureMediaTarget(editor, type, opts);
  if (!target) return false;
  const url = await resolve();
  if (!url || !url.trim()) return false;
  const { key, root, before } = target;
  const landing = before
    ? { before: key, replaceEmpty: false }
    : { after: key, replaceEmpty: opts.replaceEmpty ?? !opts.at };
  const current = captureMediaTarget(editor, type, {
    root,
    ...(before ? { before: key } : { after: key }),
  });
  if (current?.key !== key) return false;
  const insertInput = {
    url,
    ...(opts.caption === undefined ? {} : { caption: opts.caption }),
  };
  const insertOpts: MediaInsertOptions = {
    ...landing,
    root,
    select: opts.select,
  };
  return runMediaInsert(editor, type, insertInput, insertOpts);
}

function runMediaNormalizeUrl(
  editor: Editor,
  type: string,
  rawUrl: string,
  explicitOptions?: BaseMediaPluginOptions,
  explicitState?: { readonly get: () => MediaPluginState }
): NormalizedMediaUrl | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const normalized = normalizeMediaUrlForType(
    trimmed,
    type,
    resolveMediaEffectiveOptions(editor, type, explicitOptions, explicitState)
  );
  if (!normalized) return undefined;
  const role = resolveMediaInterchangeRole(type);
  if (role !== 'embed' && hasPlugin(editor, MediaGuardPlugin)) {
    const { isAllowedUrl } = resolveMediaGuardPolicy(
      resolveMediaGuardOptions(editor)
    );
    if (isAllowedUrl && !isAllowedUrl(normalized.url)) return undefined;
  }
  return normalized;
}

function buildMediaFacets(
  type: 'audio' | 'file' | 'image' | 'mediaEmbed' | 'video',
  options: BaseMediaPluginOptions,
  extra: readonly Plugin[] = []
): Plugin[] {
  const nodeType = options.type ?? type;
  const defaultState = (): MediaPluginState => ({
    ...createMediaInitialState(),
    ...(type === 'mediaEmbed' ? { transformUrl: extractMediaEmbedInput } : {}),
    ...(options.isUrl !== undefined ? { isUrl: options.isUrl } : {}),
    ...(options.transformUrl !== undefined
      ? { transformUrl: options.transformUrl }
      : {}),
    ...options.initialState,
  });
  const baseSchema = mediaNode(type);
  const schemaDef =
    nodeType === type ? baseSchema : { ...baseSchema, type: nodeType };
  const facets: Plugin[] = [
    nodeSchema(schemaDef, type),
    htmlRule(type, mediaFormats(type)().html as unknown as CodecEntry),
    provide(pluginStoreFacet, {
      initialState: defaultState,
      key: type,
    }),
    provide(lifecycleFacet, {
      key: type,
      mount: ({ editor }) =>
        registerMediaPluginConfig(
          editor,
          type,
          options,
          getPluginStore<MediaPluginState>(editor, type)
        ),
    }),
    ...extra,
  ];
  if (options.inputRules?.length) {
    for (const rule of options.inputRules) {
      if (rule) {
        facets.push(
          provide(inputRuleFacet, {
            ...rule,
            plugin: rule.plugin ?? { key: type, name: type },
          })
        );
      }
    }
  }
  return facets;
}

/** Headless plugin providing image blocks, commands, and URL sanitization. */
export const BaseImagePlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseMediaPluginOptions>({
    build: ({ options }) => {
      const nodeType = options.type ?? 'image';
      return buildMediaFacets('image', options, [
        provide(domElementSpecFacet, {
          renderer: (el) => ({
            attrs: {
              alt: typeof el.alt === 'string' ? el.alt : undefined,
              src:
                typeof el.url === 'string'
                  ? (sanitizeInterchangeUrl(el.url, 'image') ?? undefined)
                  : undefined,
            },
            tag: 'img',
          }),
          type: nodeType,
        }),
        provide(renderStaticFacet, {
          options: options as Readonly<Record<string, unknown>>,
          render: (node, childrenHtml) => {
            const el = node as ImageElement;
            const safe = sanitizeInterchangeUrl(el.url ?? '', 'image') ?? '';
            const image = `<img src="${escapeHtmlAttr(safe)}" alt="${escapeHtmlAttr(el.alt ?? '')}" />`;
            return hasNonEmptyMediaChildren(el.children)
              ? `<figure>${image}<figcaption>${childrenHtml}</figcaption></figure>`
              : image;
          },
          type: nodeType,
        }),
      ]);
    },
    key: 'image',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Element node representing an embedded video block. */
export interface VideoElement extends ElementNode {
  readonly provider?: string;
  readonly sourceUrl?: string;
  readonly textAlign?:
    | 'center'
    | 'end'
    | 'justify'
    | 'left'
    | 'right'
    | 'start';
  readonly type: 'video';
  readonly url: string;
  readonly width?: number | string;
}

/** Element node representing an embedded audio block. */
export interface AudioElement extends ElementNode {
  readonly type: 'audio';
  readonly url: string;
  readonly width?: number | string;
}

/** Element node representing a downloadable file attachment block. */
export interface FileElement extends ElementNode {
  readonly name?: string;
  readonly type: 'file';
  readonly url: string;
  readonly width?: number | string;
}

/** Headless plugin providing video block elements and insertion commands. */
export const BaseVideoPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseMediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('video', options),
    key: 'video',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Headless plugin providing audio block elements and insertion commands. */
export const BaseAudioPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseMediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('audio', options),
    key: 'audio',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Headless plugin providing file attachment elements and insertion commands. */
export const BaseFilePlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseMediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('file', options),
    key: 'file',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Headless plugin providing third-party media embed blocks and commands. */
export const BaseMediaEmbedPlugin =
  /*#__PURE__*/
  defineBuiltinPlugin<BaseMediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('mediaEmbed', options),
    key: 'mediaEmbed',
    options: { ...DEFAULT_MEDIA_OPTIONS, transformUrl: extractMediaEmbedInput },
  });

/** Element node representing a third-party media embed block. */
export type MediaEmbedElement = ElementNode & {
  readonly provider?: string;
  readonly sourceUrl?: string;
  readonly type: 'mediaEmbed' | 'media_embed';
  readonly url: string;
  readonly width?: number | string;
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

const MEDIA_GUARD_EFFECT_TYPE =
  /*#__PURE__*/
  defineEffect<MediaGuardCommitEffect>({
    history: 'skip',
    key: 'mediaGuard',
  });

type QueuedMediaImport = Readonly<{
  caption: readonly Descendant[];
  draftKey: NodeKey;
  elementType: string;
  properties: Readonly<Record<string, unknown>>;
  url: string;
}>;

type MediaGuardCommitEffect = Readonly<{
  droppedUrls: readonly string[];
  imports: readonly QueuedMediaImport[];
  maxRemoteImports: number;
  overCapUrls: readonly string[];
}>;

type MediaSliceAction =
  | { readonly kind: 'drop'; readonly url: string }
  | { readonly kind: 'keep' }
  | { readonly kind: 'rehost'; readonly url: string };

const isDefaultGuardedMediaElement = (element: ElementNode): boolean => {
  const type = element.type.toLowerCase();
  if (DEFAULT_LINK_NODE_TYPES.has(type)) return false;
  const rec = element as Record<string, unknown>;
  return (
    MEDIA_ELEMENT_TYPES.has(type) ||
    typeof rec.src === 'string' ||
    typeof rec.mediaUrl === 'string' ||
    typeof rec.poster === 'string'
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

const isImageUploadDraft = (node: unknown): boolean =>
  isElementNode(node) && node.type === 'upload' && node.kind === 'image';

const hasNonEmptyMediaChildren = (children: readonly Descendant[]): boolean =>
  children.some((child) => !isTextNode(child) || child.text !== '');

const maxMediaEdgeDepth = (
  nodes: readonly Descendant[],
  edge: 'end' | 'start'
): number => {
  let depth = 0;
  let cur = nodes;
  while (true) {
    const node = edge === 'start' ? cur[0] : cur.at(-1);
    if (!isElementNode(node)) return depth;
    depth += 1;
    cur = node.children;
  }
};

const sanitizeMediaNodes = (
  nodes: readonly Descendant[],
  classify: (el: ElementNode) => MediaSliceAction,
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
        children: [{ children: [{ text: '' }], type: options.paragraphType }],
      });
    } else {
      markRemoved(i);
    }
  }
  return { changed, firstRemoved, lastRemoved, nodes: kept };
};

const safeRemoveOrRefillDraft = (
  tx: Transaction,
  key: NodeKey,
  paragraphType: string
): void => {
  const entry = nodesGet(tx, key);
  if (!entry) return;
  const [node, path] = entry;
  let onlyChild = false;
  if (path.length > 1) {
    const parent = nodesGet(tx, path.slice(0, -1))?.[0];
    onlyChild = Boolean(
      parent && isElementNode(parent) && parent.children.length <= 1
    );
  } else {
    const mainKids = tx.children();
    if (mainKids[path[0]] === node) {
      onlyChild = mainKids.length <= 1;
    } else {
      const docRoots = tx.getValue().roots ?? {};
      for (const rName of Object.keys(docRoots)) {
        if (!Object.hasOwn(docRoots, rName)) continue;
        const rKids = docRoots[rName];
        if (rKids[path[0]] === node) {
          onlyChild = rKids.length <= 1;
          break;
        }
      }
    }
  }
  if (onlyChild) {
    nodesReplace(
      tx,
      { children: [{ text: '' }], type: paragraphType },
      { at: key }
    );
  } else {
    nodesRemove(tx, { at: key });
  }
};

function resolveMediaGuardPolicy(options: MediaGuardPluginOptions) {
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

function checkMediaUrl(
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

const MEDIA_GUARD_CAPABILITY_ID = Symbol.for('platejs.vnext.mediaGuard');
const MEDIA_URL_FIELDS = ['poster', 'sourceUrl', 'src', 'url'] as const;
const MEDIA_SRCSET_FIELDS = ['srcSet', 'srcset'] as const;

interface MediaUrlCheckEntry {
  readonly role: InterchangeUrlRole;
  readonly url: string;
}

function collectSrcsetUrls(
  raw: string,
  out: MediaUrlCheckEntry[],
  invalid: string[]
): void {
  const parsed = parseInterchangeSrcset(raw);
  if (!parsed.ok) {
    if (raw.length > 0) invalid.push(raw);
    return;
  }
  for (const candidate of parsed.candidates) {
    out.push({ role: 'image', url: candidate.url });
  }
}

function collectMediaPropsUrls(
  rec: Readonly<Record<string, unknown>>,
  out: MediaUrlCheckEntry[],
  invalid: string[]
): void {
  const elementType = typeof rec.type === 'string' ? rec.type : 'img';
  for (const field of MEDIA_URL_FIELDS) {
    const val = rec[field];
    if (typeof val === 'string') {
      out.push({ role: resolveMediaUrlRole(elementType, field), url: val });
    }
  }
  for (const field of MEDIA_SRCSET_FIELDS) {
    const val = rec[field];
    if (typeof val === 'string') collectSrcsetUrls(val, out, invalid);
  }
}

function stepTouchesMediaPropsOrType(
  next: Readonly<Record<string, unknown>>
): boolean {
  if (Object.hasOwn(next, 'type')) return true;
  for (const field of MEDIA_URL_FIELDS) {
    if (Object.hasOwn(next, field)) return true;
  }
  for (const field of MEDIA_SRCSET_FIELDS) {
    if (Object.hasOwn(next, field)) return true;
  }
  return false;
}

function collectMediaUrlsFromNodes(
  nodes: readonly Descendant[],
  out: MediaUrlCheckEntry[],
  invalid: string[],
  isMedia: (element: ElementNode) => boolean
): void {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (isMedia(node)) {
      collectMediaPropsUrls(node, out, invalid);
    }
    if (node.children.length > 0) {
      collectMediaUrlsFromNodes(node.children, out, invalid, isMedia);
    }
  }
}

interface DirtyMediaTarget {
  readonly deep: boolean;
  readonly path: Path;
  readonly root: string | undefined;
}

function mapDirtyMediaTarget(
  target: DirtyMediaTarget,
  step: Step
): DirtyMediaTarget | null {
  const movedCrossRoot =
    step.kind === 'moveNode' &&
    step.fromRoot === target.root &&
    step.fromRoot !== step.toRoot &&
    (pathEquals(target.path, step.from) ||
      pathIsAncestor(step.from, target.path));
  const nextPath = mapPath(target.path, step, target.root);
  if (!nextPath) return null;
  return {
    deep: target.deep,
    path: nextPath,
    root:
      movedCrossRoot && step.kind === 'moveNode' ? step.toRoot : target.root,
  };
}

function createMediaGuardCapability(
  options: MediaGuardPluginOptions
): CapabilitySlot<Record<string, never>> {
  const { isAllowedUrl, isMediaElement, onReject } =
    resolveMediaGuardPolicy(options);
  const isMedia = isMediaElement ?? isDefaultGuardedMediaElement;
  return {
    createSessionState: () => ({
      beforeCommit: (draft) => {
        let dirtyTargets: DirtyMediaTarget[] = [];

        for (const step of draft.steps) {
          const nextTargets: DirtyMediaTarget[] = [];
          let movedDescendantFromDirtySubtree = false;
          let splitInheritsDeep = false;

          for (const target of dirtyTargets) {
            if (
              target.deep &&
              step.kind === 'moveNode' &&
              step.fromRoot === target.root &&
              pathIsAncestor(target.path, step.from)
            ) {
              movedDescendantFromDirtySubtree = true;
            }
            if (
              target.deep &&
              step.kind === 'splitNode' &&
              step.root === target.root &&
              (pathEquals(target.path, step.path) ||
                pathIsAncestor(target.path, step.path))
            ) {
              splitInheritsDeep = true;
            }
            const mapped = mapDirtyMediaTarget(target, step);
            if (mapped) nextTargets.push(mapped);
          }
          dirtyTargets = nextTargets;

          if (movedDescendantFromDirtySubtree && step.kind === 'moveNode') {
            dirtyTargets.push({
              deep: true,
              path: step.to.slice(),
              root: step.toRoot,
            });
          }

          if (step.kind === 'spliceChildren' && step.insert.length > 0) {
            for (let i = 0; i < step.insert.length; i += 1) {
              dirtyTargets.push({
                deep: true,
                path: [...step.path, step.index + i],
                root: step.root,
              });
            }
          } else if (
            step.kind === 'setProps' &&
            stepTouchesMediaPropsOrType(step.next)
          ) {
            dirtyTargets.push({
              deep: false,
              path: step.path.slice(),
              root: step.root,
            });
          } else if (step.kind === 'splitNode' && step.path.length > 0) {
            const rightSiblingPath = step.path.slice();
            rightSiblingPath[rightSiblingPath.length - 1] += 1;
            dirtyTargets.push({
              deep: splitInheritsDeep,
              path: rightSiblingPath,
              root: step.root,
            });
          } else if (
            step.kind === 'rootOp' &&
            step.op === 'create' &&
            step.next
          ) {
            for (let i = 0; i < step.next.length; i += 1) {
              dirtyTargets.push({
                deep: true,
                path: [i],
                root: step.root,
              });
            }
          }
        }

        if (dirtyTargets.length === 0) return { allow: true };

        const urlsToCheck: MediaUrlCheckEntry[] = [];
        const rejected: string[] = [];
        const checkedNodes = new Set<object>();
        const deepCheckedNodes = new Set<object>();
        for (const target of dirtyTargets) {
          const node = getNodeAtDoc(draft.after, target.path, target.root);
          if (!node || !isElementNode(node)) continue;
          if (target.deep) {
            if (deepCheckedNodes.has(node)) continue;
            deepCheckedNodes.add(node);
            collectMediaUrlsFromNodes([node], urlsToCheck, rejected, isMedia);
          } else {
            if (checkedNodes.has(node) || deepCheckedNodes.has(node)) continue;
            checkedNodes.add(node);
            if (isMedia(node)) {
              collectMediaPropsUrls(node, urlsToCheck, rejected);
            }
          }
        }

        if (urlsToCheck.length === 0 && rejected.length === 0) {
          return { allow: true };
        }
        for (const entry of urlsToCheck) {
          const verdict = checkMediaUrl(entry.url, isAllowedUrl, entry.role);
          if (!verdict.allowed) rejected.push(entry.url);
        }
        if (rejected.length > 0) {
          onReject?.({ reason: 'not-allowed', urls: rejected });
          return { allow: false, reason: 'media-url-not-allowed' };
        }
        return { allow: true };
      },
      state: {},
    }),
    hookMask: HOOK_BEFORE_COMMIT,
    id: MEDIA_GUARD_CAPABILITY_ID,
    priority: 10,
  };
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

interface MediaGuardRuntime {
  closed: boolean;
  readonly inFlight: Map<NodeKey, AbortController>;
  insertDataDepth: number;
}

const MEDIA_GUARD_RUNTIMES =
  /*#__PURE__*/
  new WeakMap<Editor, MediaGuardRuntime>();

function getMediaGuardRuntime(editor: Editor): MediaGuardRuntime {
  let rt = MEDIA_GUARD_RUNTIMES.get(editor);
  if (!rt) {
    rt = { closed: false, inFlight: new Map(), insertDataDepth: 0 };
    MEDIA_GUARD_RUNTIMES.set(editor, rt);
  }
  return rt;
}

const isImageElement = (el: ElementNode): boolean =>
  el.type === 'image' || el.type === 'img';

const collectMatchingImages = (
  nodesReader: (rootName: string) => readonly Descendant[],
  getKey: (el: ElementNode) => NodeKey | null | undefined,
  roots: readonly string[],
  urls: ReadonlySet<string>
): Array<{ element: ElementNode; key: NodeKey; url: string }> => {
  const found: Array<{ element: ElementNode; key: NodeKey; url: string }> = [];
  const walk = (nodes: readonly Descendant[]) => {
    for (const n of nodes) {
      if (!isElementNode(n)) continue;
      const rec = n as Record<string, unknown>;
      const url = typeof rec.url === 'string' ? rec.url : '';
      if (isImageElement(n) && urls.has(url)) {
        const key = getKey(n);
        if (key) found.push({ element: n, key, url });
      }
      if (n.children.length > 0) walk(n.children);
    }
  };
  for (const rootName of roots) {
    walk(nodesReader(rootName));
  }
  return found;
};

/** Headless plugin enforcing media URL allowlists and remote image rehosting. */
export const MediaGuardPlugin =
  /*#__PURE__*/
  definePlugin<MediaGuardPluginOptions>({
    build: ({ options }) => {
      const settings = resolveMediaGuardPolicy(options ?? {});

      const isLiveDraft = (ed: Editor, key: NodeKey): boolean =>
        isImageUploadDraft(nodesGet(ed, key)?.[0]);

      const isProposingOrPreview = (ed: Editor): boolean => {
        const authored = ed.getPort(AuthoredPolicyPort);
        if (authored?.getMode() === 'suggesting') return true;
        const viewAuthored = getEditorViewAuthored(ed);
        return Boolean(
          viewAuthored &&
          (viewAuthored.intent === 'propose' || 'preview' in viewAuthored)
        );
      };

      const applyEditUpdate = (
        ed: Editor,
        rt: MediaGuardRuntime,
        fn: (tx: Transaction) => void
      ): boolean => {
        if (rt.closed || ed.state.readOnly) return false;
        const authored = ed.getPort(AuthoredPolicyPort) as
          | {
              readonly withViewAuthored?: <T>(
                view: { readonly intent: 'edit' | 'propose' },
                cb: () => T
              ) => T;
            }
          | undefined;
        const runTx = () =>
          ed.tx(fn, {
            history: 'skip',
            origin: 'media-guard:complete',
            save: false,
            tags: ['history-absorb-deleted'],
          });
        try {
          const committed =
            typeof authored?.withViewAuthored === 'function'
              ? authored.withViewAuthored({ intent: 'edit' }, runTx)
              : runTx();
          return committed !== null;
        } catch (error) {
          if (error instanceof Error && error.name === 'EditorReadOnlyError') {
            return false;
          }
          throw error;
        }
      };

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
              if (rt.closed || controller.signal.aborted) return;
              const live = items.filter((item) =>
                isLiveDraft(ed, item.draftKey)
              );
              if (live.length === 0) return;
              const removed = applyEditUpdate(ed, rt, (tx) => {
                for (const item of live) {
                  if (isImageUploadDraft(nodesGet(tx, item.draftKey)?.[0])) {
                    safeRemoveOrRefillDraft(tx, item.draftKey, 'paragraph');
                  }
                }
              });
              if (removed) failedUrls.push(url);
              return;
            }

            if (rt.closed || controller.signal.aborted) return;

            applyEditUpdate(ed, rt, (tx) => {
              for (const item of items) {
                const target = nodesGet(tx, item.draftKey);
                if (!target || !isImageUploadDraft(target[0])) continue;
                nodesSet(
                  tx,
                  {
                    ...item.properties,
                    kind: undefined,
                    type: item.elementType,
                    url: importedUrl,
                  },
                  { at: target[1] }
                );
                if (hasNonEmptyMediaChildren(item.caption)) {
                  nodesReplaceChildren(tx, item.caption, { at: target[1] });
                }
              }
            });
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
            onReject?.({
              reason: 'import-failed',
              urls: failedUrls,
            });
          }
        });
      };

      return [
        provide(capabilityFacet, createMediaGuardCapability(options)),
        provide(lifecycleFacet, {
          key: 'media_guard',
          mount: ({ editor: ed }) => {
            const session = getRawSession(ed);
            const rt = getMediaGuardRuntime(ed);
            rt.closed = false;
            MEDIA_GUARD_OPTIONS_BY_SESSION.set(session, options ?? {});
            return () => {
              if (
                MEDIA_GUARD_OPTIONS_BY_SESSION.get(session) === (options ?? {})
              ) {
                MEDIA_GUARD_OPTIONS_BY_SESSION.delete(session);
              }
              rt.closed = true;
              for (const ac of new Set(rt.inFlight.values())) ac.abort();
              rt.inFlight.clear();
            };
          },
        }),
        override(InsertData, ({ next, tx }) => {
          const { editor: ed } = resolveMediaTarget(tx);
          const rt = getMediaGuardRuntime(ed);
          rt.insertDataDepth += 1;
          try {
            return next();
          } finally {
            rt.insertDataDepth -= 1;
          }
        }),
        override(ReplaceSlice, ({ input, next, tx }) => {
          const { isAllowedUrl } = settings;
          if (!isAllowedUrl) return next();

          const rawSlice = input?.slice as
            | {
                readonly content?: unknown;
                readonly fragment?: unknown;
                readonly openEnd?: unknown;
                readonly openStart?: unknown;
                readonly roots?: unknown;
              }
            | null
            | undefined;
          if (!rawSlice || typeof rawSlice !== 'object') return next();
          const sliceContent: readonly Descendant[] = Array.isArray(
            rawSlice.content
          )
            ? rawSlice.content
            : Array.isArray(rawSlice.fragment)
              ? rawSlice.fragment
              : [];
          const sliceRoots =
            rawSlice.roots && typeof rawSlice.roots === 'object'
              ? (rawSlice.roots as Readonly<
                  Record<string, readonly Descendant[]>
                >)
              : undefined;

          const { editor: ed } = resolveMediaTarget(tx);
          const rt = getMediaGuardRuntime(ed);
          const readOnly = Boolean(
            ed.state.readOnly || getSurfaceRuntime(ed)?.isReadOnly()
          );
          const proposing = isProposingOrPreview(ed);
          const hasUploadPlugin = hasPlugin(ed, 'upload');
          const canRehost =
            hasUploadPlugin &&
            Boolean(settings.rehostImage) &&
            !rt.closed &&
            !readOnly &&
            !proposing;
          const deferLocal =
            !readOnly &&
            !proposing &&
            rt.insertDataDepth > 0 &&
            hasUploadPlugin;
          const isMedia =
            settings.isMediaElement ?? isDefaultGuardedMediaElement;
          const canRehostUrl =
            settings.canRehostImage ?? isDefaultRehostableImageUrl;
          const { maxRemoteImports } = settings;
          const refillContainers = new Set(settings.refillContainers);

          const classify = (el: ElementNode): MediaSliceAction => {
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
          const sanitizeOpts = {
            maxRemoteImports,
            paragraphType: 'paragraph',
            refillContainers,
          };
          const contentRes = sanitizeMediaNodes(
            sliceContent,
            classify,
            sanitizeOpts,
            scan
          );
          let rootsChanged = false;
          const nextRoots = sliceRoots
            ? Object.fromEntries(
                Object.entries(sliceRoots).map(([k, nodes]) => {
                  const res = sanitizeMediaNodes(
                    nodes,
                    classify,
                    sanitizeOpts,
                    scan
                  );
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
            tx.emit(MEDIA_GUARD_EFFECT_TYPE, {
              droppedUrls: scan.droppedUrls,
              imports: [],
              maxRemoteImports,
              overCapUrls: scan.overCapUrls,
            });
            return true;
          }

          const sliceArg =
            contentRes.changed || rootsChanged
              ? {
                  ...input,
                  slice: {
                    content: contentRes.nodes,
                    openEnd: contentRes.lastRemoved
                      ? 0
                      : Math.min(
                          typeof rawSlice.openEnd === 'number'
                            ? rawSlice.openEnd
                            : 0,
                          maxMediaEdgeDepth(contentRes.nodes, 'end')
                        ),
                    openStart: contentRes.firstRemoved
                      ? 0
                      : Math.min(
                          typeof rawSlice.openStart === 'number'
                            ? rawSlice.openStart
                            : 0,
                          maxMediaEdgeDepth(contentRes.nodes, 'start')
                        ),
                    ...(nextRoots ? { roots: nextRoots } : {}),
                  },
                }
              : input;

          if (scan.importUrls.size === 0) {
            const pasted = next(sliceArg);
            if (!pasted) return false;
            tx.emit(MEDIA_GUARD_EFFECT_TYPE, {
              droppedUrls: scan.droppedUrls,
              imports: [],
              maxRemoteImports,
              overCapUrls: scan.overCapUrls,
            });
            return pasted;
          }

          const sel = tx.selection();
          const targetRoot = sel?.kind === 'text' ? sel.root : undefined;
          const roots: string[] = [
            targetRoot && targetRoot !== 'main' ? targetRoot : 'main',
            ...(sliceRoots ? Object.keys(sliceRoots) : []),
          ];
          const existing = new Set(
            collectMatchingImages(
              (r) => (r === 'main' ? tx.children() : tx.children(r)),
              (el) => tx.key(el) as NodeKey,
              roots,
              scan.importUrls
            ).map((m) => m.key)
          );
          const pasted = next(sliceArg);
          if (!pasted) return false;

          const added = collectMatchingImages(
            (r) => (r === 'main' ? tx.children() : tx.children(r)),
            (el) => tx.key(el) as NodeKey,
            roots,
            scan.importUrls
          ).filter((m) => !existing.has(m.key));
          const imports: QueuedMediaImport[] = [];
          const droppedUrls = [...scan.droppedUrls];

          for (let i = added.length - 1; i >= 0; i -= 1) {
            const { element, key, url } = added[i];
            if (!nodesGet(tx, key)) continue;
            const draftProps: Record<string, unknown> = {};
            const allProps: Record<string, unknown> = {};
            for (const [k, v] of Object.entries(element)) {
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
              children: [{ text: '' }],
              kind: 'image',
              type: 'upload',
            };
            const targetEntry = nodesGet(tx, key);
            if (!targetEntry) continue;
            nodesReplace(tx, draft, { at: key });
            const replaced = nodesGet(tx, targetEntry[1])?.[0];
            const draftKey =
              replaced && isElementNode(replaced)
                ? (tx.key(replaced) as NodeKey)
                : undefined;
            if (draftKey) {
              imports.push({
                caption: element.children,
                draftKey,
                elementType: element.type,
                properties: allProps,
                url,
              });
            } else {
              safeRemoveOrRefillDraft(tx, key, 'paragraph');
              droppedUrls.push(url);
            }
          }

          tx.emit(MEDIA_GUARD_EFFECT_TYPE, {
            droppedUrls,
            imports: imports.reverse(),
            maxRemoteImports,
            overCapUrls: scan.overCapUrls,
          });
          return pasted;
        }),
        provide(commitListener, ({ commit, editor: ed }) => {
          const rt = getMediaGuardRuntime(ed);
          if (rt.closed) return;
          for (const [key, ac] of rt.inFlight) {
            if (!isLiveDraft(ed, key)) {
              rt.inFlight.delete(key);
              if (![...rt.inFlight.values()].includes(ac)) ac.abort();
            }
          }
          const effects = commit.effects ?? [];
          for (const eff of effects) {
            if (eff.type !== MEDIA_GUARD_EFFECT_TYPE) continue;
            const guardEffect = eff.value as MediaGuardCommitEffect;
            const { droppedUrls, imports, maxRemoteImports, overCapUrls } =
              guardEffect;
            if (droppedUrls.length > 0) {
              settings.onReject?.({ reason: 'not-allowed', urls: droppedUrls });
            }
            if (overCapUrls.length > 0) {
              settings.onReject?.({
                maxRemoteImports,
                reason: 'over-cap',
                urls: overCapUrls,
              });
            }
            if (imports.length > 0) {
              runImportBatch(
                ed,
                rt,
                imports.filter((item) => isLiveDraft(ed, item.draftKey))
              );
            }
          }
        }),
      ];
    },
    key: 'media_guard',
    options: DEFAULT_MEDIA_GUARD_OPTIONS,
  });

/** Media embed element extended with React alignment styling. */
export interface MediaEmbedReactElement extends MediaEmbedElement {
  readonly textAlign?:
    | 'center'
    | 'end'
    | 'justify'
    | 'left'
    | 'right'
    | 'start';
}

/** Media descriptors accepted by shared media controls. */
export type MediaPlugin = typeof BaseAudioPlugin;

export {
  BaseImagePlugin as ImagePlugin,
  BaseAudioPlugin as AudioPlugin,
  BaseVideoPlugin as VideoPlugin,
  BaseFilePlugin as FilePlugin,
  BaseMediaEmbedPlugin as MediaEmbedPlugin,
};

/** Normalizes and policy-checks a media URL for the given media plugin `type` on `editor`. */
export const mediaNormalizeUrl = (
  editor: Editor,
  type: 'audio' | 'file' | 'image' | 'mediaEmbed' | 'video',
  rawUrl: string
): NormalizedMediaUrl | undefined => runMediaNormalizeUrl(editor, type, rawUrl);

/** Resolves an image URL asynchronously while preserving the target block, then inserts the image. */
export const imageInsertUrl = (
  editor: Editor,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts?: MediaUrlOptions
): Promise<boolean> => runMediaInsertUrl(editor, 'image', resolve, opts);

/** Normalizes and policy-checks an image URL on `editor`. */
export const imageNormalizeUrl = (
  editor: Editor,
  rawUrl: string
): NormalizedMediaUrl | undefined =>
  runMediaNormalizeUrl(editor, 'image', rawUrl);

/** Inserts an image block into `target` (editor or active transaction). */
export const imageInsert = (
  target: Editor | Transaction,
  input: string | ImageInsertInput,
  options?: MediaInsertOptions
): boolean => runMediaInsert(target, 'image', input, options);

/** Updates layout or metadata properties on a targeted image element in `target`. */
export const imageSet = (
  target: Editor | Transaction,
  patchInput: Readonly<Record<string, unknown>>,
  options?: MediaSetOptions
): boolean => runMediaSet(target, 'image', patchInput, options);

/** Normalizes and replaces the URL of a targeted image element in `target`. */
export const imageSetUrl = (
  target: Editor | Transaction,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  options?: MediaSetOptions
): boolean => runMediaSetUrl(target, 'image', input, options);

/** Resolves a media embed URL asynchronously while preserving the target block, then inserts the embed. */
export const mediaEmbedInsertUrl = (
  editor: Editor,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts?: MediaUrlOptions
): Promise<boolean> => runMediaInsertUrl(editor, 'mediaEmbed', resolve, opts);

/** Normalizes and parses a third-party media embed URL on `editor`. */
export const mediaEmbedNormalizeUrl = (
  editor: Editor,
  rawUrl: string
): NormalizedMediaUrl | undefined =>
  runMediaNormalizeUrl(editor, 'mediaEmbed', rawUrl);

/** Inserts a media embed block into `target` (editor or active transaction). */
export const mediaEmbedInsert = (
  target: Editor | Transaction,
  input: string | ProviderMediaInsertInput,
  options?: MediaInsertOptions
): boolean => runMediaInsert(target, 'mediaEmbed', input, options);

/** Updates layout or provider properties on a targeted media embed element in `target`. */
export const mediaEmbedSet = (
  target: Editor | Transaction,
  patchInput: Readonly<Record<string, unknown>>,
  options?: MediaSetOptions
): boolean => runMediaSet(target, 'mediaEmbed', patchInput, options);

/** Normalizes and replaces the URL and provider metadata of a targeted media embed element in `target`. */
export const mediaEmbedSetUrl = (
  target: Editor | Transaction,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  options?: MediaSetOptions
): boolean => runMediaSetUrl(target, 'mediaEmbed', input, options);

/** Resolves a file URL asynchronously while preserving the target block, then inserts the file block. */
export const fileInsertUrl = (
  editor: Editor,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts?: MediaUrlOptions
): Promise<boolean> => runMediaInsertUrl(editor, 'file', resolve, opts);

/** Normalizes and policy-checks a file attachment URL on `editor`. */
export const fileNormalizeUrl = (
  editor: Editor,
  rawUrl: string
): NormalizedMediaUrl | undefined =>
  runMediaNormalizeUrl(editor, 'file', rawUrl);

/** Inserts a file attachment block into `target` (editor or active transaction). */
export const fileInsert = (
  target: Editor | Transaction,
  input: string | FileInsertInput,
  options?: MediaInsertOptions
): boolean => runMediaInsert(target, 'file', input, options);

/** Updates properties on a targeted file attachment element in `target`. */
export const fileSet = (
  target: Editor | Transaction,
  patchInput: Readonly<Record<string, unknown>>,
  options?: MediaSetOptions
): boolean => runMediaSet(target, 'file', patchInput, options);

/** Normalizes and replaces the URL of a targeted file attachment element in `target`. */
export const fileSetUrl = (
  target: Editor | Transaction,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  options?: MediaSetOptions
): boolean => runMediaSetUrl(target, 'file', input, options);

/** Resolves a video URL asynchronously while preserving the target block, then inserts the video block. */
export const videoInsertUrl = (
  editor: Editor,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts?: MediaUrlOptions
): Promise<boolean> => runMediaInsertUrl(editor, 'video', resolve, opts);

/** Normalizes and policy-checks a video URL on `editor`. */
export const videoNormalizeUrl = (
  editor: Editor,
  rawUrl: string
): NormalizedMediaUrl | undefined =>
  runMediaNormalizeUrl(editor, 'video', rawUrl);

/** Inserts a video block into `target` (editor or active transaction). */
export const videoInsert = (
  target: Editor | Transaction,
  input: string | ProviderMediaInsertInput,
  options?: MediaInsertOptions
): boolean => runMediaInsert(target, 'video', input, options);

/** Updates properties on a targeted video element in `target`. */
export const videoSet = (
  target: Editor | Transaction,
  patchInput: Readonly<Record<string, unknown>>,
  options?: MediaSetOptions
): boolean => runMediaSet(target, 'video', patchInput, options);

/** Normalizes and replaces the URL of a targeted video element in `target`. */
export const videoSetUrl = (
  target: Editor | Transaction,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  options?: MediaSetOptions
): boolean => runMediaSetUrl(target, 'video', input, options);

/** Resolves an audio URL asynchronously while preserving the target block, then inserts the audio block. */
export const audioInsertUrl = (
  editor: Editor,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts?: MediaUrlOptions
): Promise<boolean> => runMediaInsertUrl(editor, 'audio', resolve, opts);

/** Normalizes and policy-checks an audio URL on `editor`. */
export const audioNormalizeUrl = (
  editor: Editor,
  rawUrl: string
): NormalizedMediaUrl | undefined =>
  runMediaNormalizeUrl(editor, 'audio', rawUrl);

/** Inserts an audio block into `target` (editor or active transaction). */
export const audioInsert = (
  target: Editor | Transaction,
  input: string | AlignedMediaInsertInput,
  options?: MediaInsertOptions
): boolean => runMediaInsert(target, 'audio', input, options);

/** Updates properties on a targeted audio element in `target`. */
export const audioSet = (
  target: Editor | Transaction,
  patchInput: Readonly<Record<string, unknown>>,
  options?: MediaSetOptions
): boolean => runMediaSet(target, 'audio', patchInput, options);

/** Normalizes and replaces the URL of a targeted audio element in `target`. */
export const audioSetUrl = (
  target: Editor | Transaction,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  options?: MediaSetOptions
): boolean => runMediaSetUrl(target, 'audio', input, options);

/** Validates a media URL against `MediaGuardPlugin`'s allowlist policy on `editor`. */
export const mediaGuardValidateUrl = (
  editor: Editor,
  url: string
): MediaGuardUrlValidation => {
  const { isAllowedUrl } = resolveMediaGuardPolicy(
    resolveMediaGuardOptions(editor)
  );
  return checkMediaUrl(url, isAllowedUrl);
};
