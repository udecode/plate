import {
  AuthoredPolicyPort,
  type CapabilitySlot,
  definePlugin,
  type Descendant,
  type Editor,
  type ElementNode,
  escapeHtmlAttr,
  getNodeAtDoc,
  HOOK_BEFORE_COMMIT,
  isElementNode,
  isTextNode,
  mapPath,
  type NodeKey,
  type Path,
  pathEquals,
  pathIsAncestor,
  type PluginInputRule,
  pluginNodeType,
  type Point,
  type Step,
  type Transaction,
} from '../../core';
import {
  decideInterchangeUrl,
  type InterchangeUrlRole,
  isCanonicalBlobUri,
  sanitizeInterchangeUrl,
} from '../../interchange';
import { parseInterchangeSrcset } from '../../interchange/url-policy';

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

const YOUTUBE_HOSTS = new Set([
  'm.youtube.com',
  'music.youtube.com',
  'www.youtube-nocookie.com',
  'www.youtube.com',
  'youtube-nocookie.com',
  'youtube.com',
]);
const YOUTU_BE_HOSTS = new Set(['www.youtu.be', 'youtu.be']);
const VIMEO_HOSTS = new Set(['player.vimeo.com', 'vimeo.com', 'www.vimeo.com']);
const DAILYMOTION_HOSTS = new Set([
  'dailymotion.com',
  'geo.dailymotion.com',
  'www.dailymotion.com',
]);
const DAI_LY_HOSTS = new Set(['dai.ly', 'www.dai.ly']);
const COUB_HOSTS = new Set(['coub.com', 'www.coub.com']);
const YOUKU_HOSTS = new Set([
  'player.youku.com',
  'v.youku.com',
  'www.youku.com',
  'youku.com',
]);
const TWITTER_HOSTS = new Set([
  'mobile.twitter.com',
  'mobile.x.com',
  'twitter.com',
  'www.twitter.com',
  'www.x.com',
  'x.com',
]);

const YOUTUBE_ID_RE = /^[A-Za-z0-9_-]{6,}$/;
const DIGITS_RE = /^\d+$/;
const ALNUM_RE = /^[A-Za-z0-9]+$/;
const YOUKU_ID_RE = /^[A-Za-z0-9=_-]+$/;
const HANDLE_RE = /^[A-Za-z0-9_]+$/;

function splitPathSegments(pathname: string): string[] {
  return pathname.split('/').filter((segment) => segment.length > 0);
}

/** Parses a supported third-party media URL into normalized embed metadata. */
export function parseMediaEmbedUrl(url: string): ParsedMediaEmbed | null {
  const safe = sanitizeInterchangeUrl(url, 'embed');
  if (!safe) return null;

  let parsed: URL;
  try {
    parsed = new URL(safe);
  } catch {
    return null;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }

  const host = parsed.hostname.toLowerCase();
  const segments = splitPathSegments(parsed.pathname);

  if (YOUTUBE_HOSTS.has(host)) {
    let id: string | null = null;
    if (segments[0] === 'watch') {
      const v = parsed.searchParams.get('v');
      if (v && YOUTUBE_ID_RE.test(v)) id = v;
    } else if (
      (segments[0] === 'embed' ||
        segments[0] === 'shorts' ||
        segments[0] === 'live' ||
        segments[0] === 'v') &&
      segments[1] &&
      YOUTUBE_ID_RE.test(segments[1])
    ) {
      id = segments[1];
    }
    if (id) {
      return {
        id,
        kind: 'video',
        provider: 'youtube',
        sourceUrl: safe,
        url: `https://www.youtube.com/embed/${id}`,
      };
    }
    return null;
  }

  if (YOUTU_BE_HOSTS.has(host)) {
    const id = segments[0];
    if (id && YOUTUBE_ID_RE.test(id)) {
      return {
        id,
        kind: 'video',
        provider: 'youtube',
        sourceUrl: safe,
        url: `https://www.youtube.com/embed/${id}`,
      };
    }
    return null;
  }

  if (VIMEO_HOSTS.has(host)) {
    let id: string | null = null;
    let pathHash: string | null = null;
    if (host === 'player.vimeo.com') {
      if (
        segments[0] === 'video' &&
        segments[1] &&
        DIGITS_RE.test(segments[1])
      ) {
        id = segments[1];
        if (segments[2] && ALNUM_RE.test(segments[2])) pathHash = segments[2];
      }
    } else if (segments[0] && DIGITS_RE.test(segments[0])) {
      id = segments[0];
      if (segments[1] && ALNUM_RE.test(segments[1])) pathHash = segments[1];
    } else if (
      segments[0] === 'video' &&
      segments[1] &&
      DIGITS_RE.test(segments[1])
    ) {
      id = segments[1];
      if (segments[2] && ALNUM_RE.test(segments[2])) pathHash = segments[2];
    } else if (
      segments[0] === 'channels' &&
      segments[2] &&
      DIGITS_RE.test(segments[2])
    ) {
      id = segments[2];
    } else if (
      segments[0] === 'groups' &&
      segments[2] === 'videos' &&
      segments[3] &&
      DIGITS_RE.test(segments[3])
    ) {
      id = segments[3];
    }
    if (id) {
      const hashParam = parsed.searchParams.get('h') ?? pathHash;
      const embedUrl =
        hashParam && ALNUM_RE.test(hashParam)
          ? `https://player.vimeo.com/video/${id}?h=${hashParam}`
          : `https://player.vimeo.com/video/${id}`;
      return {
        id,
        kind: 'video',
        provider: 'vimeo',
        sourceUrl: safe,
        url: embedUrl,
      };
    }
    return null;
  }

  if (DAILYMOTION_HOSTS.has(host)) {
    let rawId: string | undefined;
    if (segments[0] === 'video' && segments[1]) {
      rawId = segments[1];
    } else if (
      segments[0] === 'embed' &&
      segments[1] === 'video' &&
      segments[2]
    ) {
      rawId = segments[2];
    }
    const id = rawId?.split('_')[0];
    if (id && ALNUM_RE.test(id)) {
      return {
        id,
        kind: 'video',
        provider: 'dailymotion',
        sourceUrl: safe,
        url: `https://www.dailymotion.com/embed/video/${id}`,
      };
    }
    return null;
  }

  if (DAI_LY_HOSTS.has(host)) {
    const id = segments[0];
    if (id && ALNUM_RE.test(id)) {
      return {
        id,
        kind: 'video',
        provider: 'dailymotion',
        sourceUrl: safe,
        url: `https://www.dailymotion.com/embed/video/${id}`,
      };
    }
    return null;
  }

  if (COUB_HOSTS.has(host)) {
    if (
      (segments[0] === 'view' || segments[0] === 'embed') &&
      segments[1] &&
      ALNUM_RE.test(segments[1])
    ) {
      return {
        id: segments[1],
        kind: 'video',
        provider: 'coub',
        sourceUrl: safe,
        url: `https://coub.com/embed/${segments[1]}`,
      };
    }
    return null;
  }

  if (YOUKU_HOSTS.has(host)) {
    let id: string | null = null;
    if (segments[0] === 'v_show' && segments[1]?.startsWith('id_')) {
      const candidate = segments[1].slice(3).replace(/\.html$/i, '');
      if (YOUKU_ID_RE.test(candidate)) id = candidate;
    } else if (
      segments[0] === 'embed' &&
      segments[1] &&
      YOUKU_ID_RE.test(segments[1])
    ) {
      id = segments[1];
    }
    if (id) {
      return {
        id,
        kind: 'video',
        provider: 'youku',
        sourceUrl: safe,
        url: `https://player.youku.com/embed/${id}`,
      };
    }
    return null;
  }

  if (TWITTER_HOSTS.has(host)) {
    const tweetSegments =
      segments.length === 0 && parsed.hash.startsWith('#!/')
        ? splitPathSegments(parsed.hash.slice(2))
        : segments;
    let id: string | null = null;
    if (
      tweetSegments[0] === 'i' &&
      tweetSegments[1] === 'web' &&
      (tweetSegments[2] === 'status' || tweetSegments[2] === 'statuses') &&
      tweetSegments[3] &&
      DIGITS_RE.test(tweetSegments[3])
    ) {
      id = tweetSegments[3];
    } else if (
      tweetSegments[0] &&
      HANDLE_RE.test(tweetSegments[0]) &&
      (tweetSegments[1] === 'status' || tweetSegments[1] === 'statuses') &&
      tweetSegments[2] &&
      DIGITS_RE.test(tweetSegments[2])
    ) {
      id = tweetSegments[2];
    }
    if (id) {
      return {
        id,
        kind: 'tweet',
        provider: 'twitter',
        sourceUrl: safe,
        url: safe,
      };
    }
    return null;
  }

  return null;
}

/** Options configuring when the auto-image input rule triggers. */
export interface AutoImageRuleOptions {
  readonly variant?: 'paste' | (string & {});
  readonly [key: string]: unknown;
}

/** Options configuring when the auto-embed input rule triggers. */
export interface AutoEmbedRuleOptions {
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
  const sel = editor.read.selection();
  const root = point?.root ?? (sel && 'root' in sel ? sel.root : undefined);
  const leafPath =
    point?.path ?? (sel?.kind === 'text' ? sel.anchor.path : [0, 0]);
  const blockIndex = leafPath[0] ?? 0;
  const leaf = editor.read.node(leafPath, root);
  const block = editor.read.blockAt(blockIndex, root);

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
          tx.deleteText(leafPath, startOffset, delLen, root);
        }
        const onlyMatchedBlock =
          block &&
          isElementNode(block) &&
          block.children.length === 1 &&
          remainingLen === 0;
        const insertIndex = onlyMatchedBlock ? blockIndex : blockIndex + 1;
        tx.insertNodes([], insertIndex, [node], root);
      } else {
        tx.insertNodes([], blockIndex, [node], root);
      }
    },
    { merge: false, origin: 'input-rule:media' }
  );
  return committed !== null;
}

const IMAGE_URL_EXT_RE =
  /^https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i;

function isExpandedTextSel(
  sel: ReturnType<Editor['read']['selection']>
): sel is Extract<
  NonNullable<ReturnType<Editor['read']['selection']>>,
  { readonly kind: 'text' }
> {
  return (
    sel !== null &&
    sel.kind === 'text' &&
    (!pathEquals(sel.anchor.path, sel.focus.path) ||
      sel.anchor.offset !== sel.focus.offset)
  );
}

function wrapExpandedSelectionAsLinkOnPaste(
  editor: Editor,
  rawUrl: string
): boolean {
  if (!editor.kit.pluginsByKey.has('link')) return false;
  let wrapped = false;
  const committed = editor.tx(
    (tx) => {
      const linkApi = tx.plugin({ key: 'link' }) as unknown as
        | { readonly upsert?: (opts: { readonly url: string }) => boolean }
        | undefined;
      if (typeof linkApi?.upsert === 'function') {
        wrapped = Boolean(linkApi.upsert({ url: rawUrl }));
      }
    },
    { merge: false, origin: 'clipboard:paste', tags: ['paste'] }
  );
  return committed !== null && wrapped;
}

function applyPasteMediaAboveEmptyLine(
  editor: Editor,
  point: Point | undefined,
  rawUrl: string,
  node: ElementNode
): boolean {
  const sel = editor.read.selection();
  if (isExpandedTextSel(sel)) {
    return wrapExpandedSelectionAsLinkOnPaste(editor, rawUrl);
  }
  const root = point?.root ?? (sel && 'root' in sel ? sel.root : undefined);
  const leafPath =
    point?.path ?? (sel?.kind === 'text' ? sel.anchor.path : [0, 0]);
  if (leafPath.length < 2) return false;
  const blockPath = leafPath.slice(0, -1);
  const parentPath = blockPath.slice(0, -1);
  const blockIndex = blockPath.at(-1) ?? 0;
  const block = editor.read.node(blockPath, root);
  const isPlainEmptyParagraph = (candidate: Descendant | null): boolean => {
    if (
      !candidate ||
      !isElementNode(candidate) ||
      candidate.type !== 'paragraph'
    ) {
      return false;
    }
    for (const key of Object.keys(candidate)) {
      if (
        key !== 'children' &&
        key !== 'id' &&
        key !== 'type' &&
        (candidate as Record<string, unknown>)[key] !== undefined
      ) {
        return false;
      }
    }
    return candidate.children.every(
      (child) => isTextNode(child) && child.text === ''
    );
  };
  if (!isPlainEmptyParagraph(block)) return false;

  const hasLinkPlugin = editor.kit.pluginsByKey.has('link');
  const firstStep = editor.tx(
    (tx) => {
      if (hasLinkPlugin) {
        const linkNode: ElementNode = {
          children: [{ text: rawUrl }],
          type: 'link',
          url: rawUrl,
        };
        if (block && isElementNode(block) && block.children.length > 0) {
          tx.removeNodes(blockPath, 0, block.children.length, root);
        }
        tx.insertNodes(
          blockPath,
          0,
          [{ text: '' }, linkNode, { text: '' }],
          root
        );
        tx.setSelection({
          anchor: { offset: 0, path: [...blockPath, 2] },
          focus: { offset: 0, path: [...blockPath, 2] },
          kind: 'text',
          ...(root ? { root } : {}),
        });
      } else {
        tx.insertText(leafPath, 0, rawUrl, root);
      }
    },
    { merge: false, origin: 'clipboard:paste', tags: ['paste'] }
  );
  if (firstStep === null) return false;

  const secondStep = editor.tx(
    (tx) => {
      const liveBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
      if (
        liveBlock &&
        isElementNode(liveBlock) &&
        liveBlock.children.length > 0
      ) {
        tx.removeNodes(blockPath, 0, liveBlock.children.length, root);
      }
      tx.insertNodes(blockPath, 0, [{ text: '' }], root);
      tx.insertNodes(parentPath, blockIndex, [node], root);
      const nextEmptyPath: Path = [...parentPath, blockIndex + 1, 0];
      tx.setSelection({
        anchor: { offset: 0, path: nextEmptyPath },
        focus: { offset: 0, path: nextEmptyPath },
        kind: 'text',
        ...(root ? { root } : {}),
      });
    },
    { merge: false, origin: 'input-rule:media', tags: ['paste'] }
  );
  return secondStep !== null;
}

/** Input rule factories converting pasted URLs and markdown into image blocks. */
export const ImageRules = Object.freeze({
  autoImage: (options?: AutoImageRuleOptions): PluginInputRule => {
    const isPaste = options?.variant === 'paste';
    return {
      match: isPaste
        ? /^[ \t]*https?:\/\/\S+[ \t]*$/
        : /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i,
      ...(isPaste ? { on: 'paste' as const } : { on: 'insert' as const }),
      run: (editor, match, point) => {
        const rawUrl = (match[0] ?? '').trim();
        const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
        if (!safeUrl) return false;
        const imgPlugin = editor.plugin(BaseImagePlugin);
        const opts = imgPlugin.options as BaseMediaPluginOptions | undefined;
        const isUrlFn = opts?.isUrl ?? opts?.initialState?.isUrl ?? null;
        if (isUrlFn) {
          if (!isUrlFn(safeUrl)) return false;
        } else if (!IMAGE_URL_EXT_RE.test(safeUrl)) {
          return false;
        }
        const transformUrlFn =
          opts?.transformUrl ?? opts?.initialState?.transformUrl ?? null;
        const finalUrl = transformUrlFn
          ? (sanitizeInterchangeUrl(transformUrlFn(safeUrl), 'image') ??
            safeUrl)
          : safeUrl;
        const imageNode: ElementNode = {
          children: [{ text: '' }],
          type: 'image',
          url: finalUrl,
        };
        if (isPaste) {
          return applyPasteMediaAboveEmptyLine(
            editor,
            point,
            safeUrl,
            imageNode
          );
        }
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
      const imgPlugin = editor.plugin(BaseImagePlugin);
      const opts = imgPlugin.options as BaseMediaPluginOptions | undefined;
      const transformUrlFn =
        opts?.transformUrl ?? opts?.initialState?.transformUrl ?? null;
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
    const isPaste = options?.variant === 'paste';
    return {
      match: isPaste ? /^[ \t]*https?:\/\/\S+[ \t]*$/ : /https?:\/\/\S+$/,
      ...(isPaste ? { on: 'paste' as const } : { on: 'insert' as const }),
      run: (editor, match, point) => {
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
        if (isPaste) {
          return applyPasteMediaAboveEmptyLine(
            editor,
            point,
            rawUrl,
            embedNode
          );
        }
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
  readonly isUrl?: ((text: string) => boolean) | null;
  readonly transformUrl?: ((url: string) => string) | null;
}

const DEFAULT_MEDIA_OPTIONS: BaseMediaPluginOptions = {};
const createMediaInitialState = (): MediaPluginState => ({
  isUrl: null,
  transformUrl: null,
});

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
  if (!safe) return null;
  if (isUrl ? !isUrl(safe) : !isDefaultMediaUrl(safe)) return null;
  return { url: safe };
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

function createMediaPluginUpdate(type: string) {
  return (ctx: Record<string, unknown>) => {
    const tx = ctx.tx as Transaction;
    const options = (ctx.options ??
      DEFAULT_MEDIA_OPTIONS) as BaseMediaPluginOptions;
    const state = ctx.state as
      | { readonly get: () => Partial<MediaPluginState> }
      | undefined;
    const getEffectiveOptions = (): BaseMediaPluginOptions => {
      const s = state?.get?.();
      return {
        ...options,
        isUrl: s?.isUrl ?? options.isUrl ?? options.initialState?.isUrl ?? null,
        transformUrl:
          s?.transformUrl ??
          options.transformUrl ??
          options.initialState?.transformUrl ??
          null,
      };
    };

    return {
      insert: (
        input: string | (MediaInsertInput & Readonly<Record<string, unknown>>),
        insertOptions?: Readonly<{
          readonly at?: Path;
          readonly replaceEmpty?: boolean;
          readonly root?: string;
          readonly select?: boolean;
          readonly [key: string]: unknown;
        }>
      ): boolean => {
        const rawInput = typeof input === 'string' ? { url: input } : input;
        if (!rawInput || typeof rawInput.url !== 'string') return false;
        const normalized = normalizeMediaUrlForType(
          rawInput.url,
          type,
          getEffectiveOptions()
        );
        if (!normalized) return false;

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
          ...rest,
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
          const idx = Math.max(
            0,
            Math.min(insertOptions.at[0], rootChildren.length)
          );
          tx.insertNodes([], idx, [element], root);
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

        const inserted = tx.blocks.insert(element, {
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
      },
      set: (
        patchInput: Readonly<Record<string, unknown>>,
        setOptions?: Readonly<{ readonly at?: Path; readonly root?: string }>
      ): boolean => {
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
        const path = resolveMediaTargetPath(
          tx,
          type,
          element,
          setOptions?.at,
          root
        );
        if (!path) return false;
        if (Object.keys(patch).length === 0) return true;
        tx.setNodeProps(path, patch, root);
        return true;
      },
      setUrl: (
        input:
          | string
          | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
        setOptions?: Readonly<{ readonly at?: Path; readonly root?: string }>
      ): boolean => {
        const rawUrl = typeof input === 'string' ? input : input?.url;
        const element =
          typeof input === 'object' && input !== null
            ? input.element
            : undefined;
        if (typeof rawUrl !== 'string') return false;
        const normalized = normalizeMediaUrlForType(
          rawUrl,
          type,
          getEffectiveOptions()
        );
        if (!normalized) return false;
        const sel = tx.selection();
        const root =
          setOptions?.root ??
          (sel && 'root' in sel && typeof sel.root === 'string'
            ? sel.root
            : undefined);
        const path = resolveMediaTargetPath(
          tx,
          type,
          element,
          setOptions?.at,
          root
        );
        if (!path) return false;
        const patch: Record<string, unknown> = { url: normalized.url };
        if (type === 'mediaEmbed' || type === 'media_embed') {
          patch.provider = normalized.provider;
          patch.sourceUrl = normalized.sourceUrl;
        }
        tx.setNodeProps(path, patch, root);
        return true;
      },
    };
  };
}

function createMediaPluginApi({
  options,
  state,
}: {
  readonly options: BaseMediaPluginOptions;
  readonly state?: { readonly get: () => MediaPluginState };
}) {
  return {
    normalizeUrl: (rawUrl: string): { readonly url: string } | undefined => {
      if (typeof rawUrl !== 'string') return undefined;
      const trimmed = rawUrl.trim();
      if (!trimmed) return undefined;
      const s = state?.get?.();
      const isUrl =
        s?.isUrl ?? options.isUrl ?? options.initialState?.isUrl ?? null;
      const transformUrl =
        s?.transformUrl ??
        options.transformUrl ??
        options.initialState?.transformUrl ??
        null;
      const transformed = transformUrl ? transformUrl(trimmed) : trimmed;
      const safe = sanitizeInterchangeUrl(transformed, 'image');
      if (!safe) return undefined;
      if (isUrl ? !isUrl(safe) : !isDefaultMediaUrl(safe)) return undefined;
      return { url: safe };
    },
  };
}

/** Headless plugin providing image blocks, commands, and URL sanitization. */
export const BaseImagePlugin = definePlugin({
  __nodeType: pluginNodeType<ImageElement>(),
  api: createMediaPluginApi,
  dom: {
    element: (el) => ({
      attrs: {
        alt: typeof el.alt === 'string' ? el.alt : undefined,
        src:
          typeof el.url === 'string'
            ? (sanitizeInterchangeUrl(el.url, 'image') ?? undefined)
            : undefined,
      },
      tag: 'img',
    }),
  },
  initialState: createMediaInitialState,
  key: 'image',
  node: { object: true, type: 'image' },
  options: DEFAULT_MEDIA_OPTIONS,
  renderStatic: (node) => {
    const el = node as ImageElement;
    const safe = sanitizeInterchangeUrl(el.url ?? '', 'image') ?? '';
    return `<img src="${escapeHtmlAttr(safe)}" alt="${escapeHtmlAttr(el.alt ?? '')}" />`;
  },
  update: createMediaPluginUpdate('image'),
});

/** Element node representing an embedded video block. */
export interface VideoElement extends ElementNode {
  readonly type: 'video';
  readonly url: string;
  readonly width?: number | string;
}

/** Element node representing an embedded audio block. */
export interface AudioElement extends ElementNode {
  readonly type: 'audio';
  readonly url: string;
}

/** Element node representing a downloadable file attachment block. */
export interface FileElement extends ElementNode {
  readonly name?: string;
  readonly type: 'file';
  readonly url: string;
}

/** Headless plugin providing video block elements and insertion commands. */
export const BaseVideoPlugin = definePlugin({
  __nodeType: pluginNodeType<VideoElement>(),
  api: createMediaPluginApi,
  initialState: createMediaInitialState,
  key: 'video',
  node: { object: true, type: 'video' },
  options: DEFAULT_MEDIA_OPTIONS,
  update: createMediaPluginUpdate('video'),
});

/** Headless plugin providing audio block elements and insertion commands. */
export const BaseAudioPlugin = definePlugin({
  __nodeType: pluginNodeType<AudioElement>(),
  api: createMediaPluginApi,
  initialState: createMediaInitialState,
  key: 'audio',
  node: { object: true, type: 'audio' },
  options: DEFAULT_MEDIA_OPTIONS,
  update: createMediaPluginUpdate('audio'),
});

/** Headless plugin providing file attachment elements and insertion commands. */
export const BaseFilePlugin = definePlugin({
  __nodeType: pluginNodeType<FileElement>(),
  api: createMediaPluginApi,
  initialState: createMediaInitialState,
  key: 'file',
  node: { object: true, type: 'file' },
  options: DEFAULT_MEDIA_OPTIONS,
  update: createMediaPluginUpdate('file'),
});

/** Headless plugin providing third-party media embed blocks and commands. */
export const BaseMediaEmbedPlugin = definePlugin({
  __nodeType: pluginNodeType<MediaEmbedElement>(),
  api: createMediaPluginApi,
  initialState: createMediaInitialState,
  key: 'mediaEmbed',
  node: { object: true, type: 'mediaEmbed' },
  options: DEFAULT_MEDIA_OPTIONS,
  update: createMediaPluginUpdate('mediaEmbed'),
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

const MEDIA_GUARD_EFFECT_TYPE = Object.freeze({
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
  const entry = tx.nodes.get(key);
  if (!entry) return;
  const [node, path] = entry;
  let onlyChild = false;
  if (path.length > 1) {
    const parent = tx.nodes.get(path.slice(0, -1))?.[0];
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
    tx.nodes.replace(
      { children: [{ text: '' }], type: paragraphType },
      { at: key }
    );
  } else {
    tx.nodes.remove({ at: key });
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

const DEFAULT_MEDIA_GUARD_OPTIONS: MediaGuardPluginOptions = {};

/** Headless plugin enforcing media URL allowlists and remote image rehosting. */
export const MediaGuardPlugin = definePlugin({
  api: ({ options }) => {
    const { isAllowedUrl } = resolveMediaGuardPolicy(options);
    return {
      validateUrl: (url: string): MediaGuardUrlValidation =>
        checkMediaUrl(url, isAllowedUrl),
    };
  },
  capabilities: (options) => [createMediaGuardCapability(options)],
  key: 'media_guard',
  options: DEFAULT_MEDIA_GUARD_OPTIONS,
}).extend(({ editor, options }) => {
  const ed = editor;
  const settings = resolveMediaGuardPolicy(options ?? {});
  let closed = false;
  let insertDataDepth = 0;
  const inFlight = new Map<NodeKey, AbortController>();

  const isImageElement = (el: ElementNode): boolean =>
    el.type === 'image' || el.type === 'img';

  const isLiveDraft = (key: NodeKey): boolean =>
    isImageUploadDraft(ed.read.nodes.get(key)?.[0]);

  const isProposingOrPreview = (): boolean => {
    const authored = ed.getPort(AuthoredPolicyPort);
    if (authored?.getMode() === 'suggesting') return true;
    const viewAuthored = (ed.read.view as Record<string, unknown> | undefined)
      ?.authored as
      | { readonly intent?: string; readonly preview?: unknown }
      | undefined;
    return Boolean(
      viewAuthored &&
      (viewAuthored.intent === 'propose' || 'preview' in viewAuthored)
    );
  };

  const applyEditUpdate = (fn: (tx: Transaction) => void): boolean => {
    if (closed || ed.read.view.isReadOnly()) return false;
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

  const runImportBatch = (batch: readonly QueuedMediaImport[]) => {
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
          const removed = applyEditUpdate((tx) => {
            for (const item of live) {
              if (isImageUploadDraft(tx.nodes.get(item.draftKey)?.[0])) {
                safeRemoveOrRefillDraft(tx, item.draftKey, 'paragraph');
              }
            }
          });
          if (removed) failedUrls.push(url);
          return;
        }

        if (closed || controller.signal.aborted) return;

        applyEditUpdate((tx) => {
          for (const item of items) {
            if (!isImageUploadDraft(tx.nodes.get(item.draftKey)?.[0])) {
              continue;
            }
            tx.nodes.set(
              {
                ...item.properties,
                kind: undefined,
                type: item.elementType,
                url: importedUrl,
              },
              { at: item.draftKey }
            );
            if (hasNonEmptyMediaChildren(item.caption)) {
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
        onReject?.({
          reason: 'import-failed',
          urls: failedUrls,
        });
      }
    });
  };

  const collectMatchingImages = (
    nodesReader: (rootName: string) => readonly Descendant[],
    getKey: (el: ElementNode) => NodeKey | null | undefined,
    roots: readonly string[],
    urls: ReadonlySet<string>
  ): Array<{ element: ElementNode; key: NodeKey; url: string }> => {
    const found: Array<{ element: ElementNode; key: NodeKey; url: string }> =
      [];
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

  return {
    activate: ({
      onCleanup,
    }: {
      readonly onCleanup: (fn: () => void) => void;
    }) => {
      onCleanup(() => {
        closed = true;
        for (const ac of new Set(inFlight.values())) ac.abort();
        inFlight.clear();
      });
    },
    commands: ({
      around,
    }: {
      readonly around: (cmd: string, fn: (ctx: any) => any) => any;
    }) => [
      around('insertData', ({ next }) => {
        insertDataDepth += 1;
        try {
          return next();
        } finally {
          insertDataDepth -= 1;
        }
      }),
      around('replaceSlice', ({ input, next, state }) => {
        const { isAllowedUrl } = settings;
        if (!isAllowedUrl) return next();

        const rawSlice = input?.slice;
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

        const readOnly = Boolean(
          ed.read.view.isReadOnly() || state?.view?.isReadOnly?.()
        );
        const proposing = isProposingOrPreview();
        const canRehost =
          Boolean(settings.rehostImage) && !closed && !readOnly && !proposing;
        const hasUploadPlugin = Boolean(ed.kit?.pluginsByKey?.has('upload'));
        const deferLocal =
          !readOnly && !proposing && insertDataDepth > 0 && hasUploadPlugin;
        const isMedia = settings.isMediaElement ?? isDefaultGuardedMediaElement;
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

        const txHost = state as {
          readonly transaction: ((fn: (tx: Transaction) => void) => unknown) & {
            readonly extend: (
              base: unknown,
              fn: (tx: Transaction) => void
            ) => unknown;
          };
        };

        if (contentRes.nodes.length === 0) {
          return txHost.transaction((tx) => {
            tx.effects.emit(MEDIA_GUARD_EFFECT_TYPE, {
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
          return pasted === false
            ? false
            : txHost.transaction.extend(pasted, (tx: Transaction) => {
                tx.effects.emit(MEDIA_GUARD_EFFECT_TYPE, {
                  droppedUrls: scan.droppedUrls,
                  imports: [],
                  maxRemoteImports,
                  overCapUrls: scan.overCapUrls,
                });
              });
        }

        const sel = state.selection?.();
        const targetRoot = sel?.kind === 'text' ? sel.root : undefined;
        const roots: string[] = [
          targetRoot && targetRoot !== 'main' ? targetRoot : 'main',
          ...(sliceRoots ? Object.keys(sliceRoots) : []),
        ];
        const existing = new Set(
          collectMatchingImages(
            (r) => (r === 'main' ? ed.read.children() : ed.read.root(r)),
            (el) => ed.read.key(el),
            roots,
            scan.importUrls
          ).map((m) => m.key)
        );
        const pasted = next(sliceArg);
        if (pasted === false) return false;

        return txHost.transaction.extend(pasted, (tx: Transaction) => {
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
            if (!tx.nodes.get(key)) continue;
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
            const targetEntry = tx.nodes.get(key);
            if (!targetEntry) continue;
            tx.nodes.replace(draft, { at: key });
            const replaced = tx.nodes.get(targetEntry[1])?.[0];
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

          tx.effects.emit(MEDIA_GUARD_EFFECT_TYPE, {
            droppedUrls,
            imports: imports.reverse(),
            maxRemoteImports,
            overCapUrls: scan.overCapUrls,
          });
        });
      }),
    ],
    on: {
      commit({
        commit,
      }: {
        readonly commit: {
          readonly effects?: ReadonlyArray<{
            readonly type: unknown;
            readonly value: unknown;
          }>;
        };
      }) {
        if (closed) return;
        for (const [key, ac] of inFlight) {
          if (!isLiveDraft(key)) {
            inFlight.delete(key);
            if (![...inFlight.values()].includes(ac)) ac.abort();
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
              imports.filter((item) => isLiveDraft(item.draftKey))
            );
          }
        }
      },
    },
  };
});
