import {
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
  type Path,
  pathEquals,
  pathIsAncestor,
  type PluginInputRule,
  pluginNodeType,
  type Point,
  type Step,
} from '../../core';
import {
  decideInterchangeUrl,
  type InterchangeUrlRole,
  sanitizeInterchangeUrl,
} from '../../interchange';
import { hasAsciiControl } from '../../interchange/url-policy';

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

export type FileInsertInput = MediaInsertInput & {
  name?: string;
};

export type AlignedMediaInsertInput = MediaInsertInput & {
  textAlign?: 'center' | 'end' | 'justify' | 'left' | 'right' | 'start';
};

export type ImageInsertInput = AlignedMediaInsertInput & {
  alt?: string;
  crop?: ImageCrop;
  naturalHeight?: number;
  naturalWidth?: number;
  title?: string;
  wrap?: ImageWrap;
  wrapMargin?: number;
};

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
  maxRemoteImports: number;
  onReject?: ((rejection: MediaGuardRejection) => void) | null;
  rehostImage: MediaGuardImageRehoster | null;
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

export function parseMediaEmbedUrl(url: string): ParsedMediaEmbed | null {
  const safe = sanitizeInterchangeUrl(url);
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
    if (host === 'player.vimeo.com') {
      if (
        segments[0] === 'video' &&
        segments[1] &&
        DIGITS_RE.test(segments[1])
      ) {
        id = segments[1];
      }
    } else if (segments[0] && DIGITS_RE.test(segments[0])) {
      id = segments[0];
    } else if (
      segments[0] === 'video' &&
      segments[1] &&
      DIGITS_RE.test(segments[1])
    ) {
      id = segments[1];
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
      const hashParam = parsed.searchParams.get('h');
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

export interface AutoImageRuleOptions {
  readonly variant?: 'paste' | (string & {});
  readonly [key: string]: unknown;
}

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

export const ImageRules = Object.freeze({
  autoImage: (_options?: AutoImageRuleOptions): PluginInputRule => ({
    match: /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i,
    run: (editor, match, point) => {
      const rawUrl = (match[0] ?? '').trim();
      const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
      if (!safeUrl) return false;
      const imgPlugin = editor.plugin(BaseImagePlugin);
      const opts = imgPlugin.options as BaseMediaPluginOptions | undefined;
      const isUrlFn = opts?.isUrl ?? opts?.initialState?.isUrl ?? null;
      if (isUrlFn && !isUrlFn(safeUrl)) return false;
      const transformUrlFn =
        opts?.transformUrl ?? opts?.initialState?.transformUrl ?? null;
      const finalUrl = transformUrlFn
        ? (sanitizeInterchangeUrl(transformUrlFn(safeUrl), 'image') ?? safeUrl)
        : safeUrl;
      return applyMediaBlockInputRule(editor, match, point, {
        children: [{ text: '' }],
        type: 'img',
        url: finalUrl,
      });
    },
  }),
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
        type: 'img',
        url: finalUrl,
      });
    },
  }),
});

export const MediaEmbedRules = Object.freeze({
  autoEmbed: (_options?: AutoEmbedRuleOptions): PluginInputRule => ({
    match: /https?:\/\/\S+$/,
    run: (editor, match, point) => {
      const rawUrl = (match[0] ?? '').trim();
      const parsed = parseMediaEmbedUrl(rawUrl);
      if (!parsed) return false;
      return applyMediaBlockInputRule(editor, match, point, {
        children: [{ text: '' }],
        provider: parsed.provider,
        ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
        type: 'media_embed',
        url: parsed.url,
      });
    },
  }),
  url: (): PluginInputRule => ({
    match: /https?:\/\/\S+$/,
    run: (editor, match, point) => {
      const rawUrl = (match[0] ?? '').trim();
      const parsed = parseMediaEmbedUrl(rawUrl);
      const safeUrl = parsed?.url ?? sanitizeInterchangeUrl(rawUrl);
      if (!safeUrl) return false;
      return applyMediaBlockInputRule(editor, match, point, {
        children: [{ text: '' }],
        ...(parsed?.provider ? { provider: parsed.provider } : {}),
        ...(parsed?.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
        type: 'media_embed',
        url: safeUrl,
      });
    },
  }),
});

export interface BaseMediaPluginOptions {
  readonly initialState?: Partial<MediaPluginState>;
  readonly isUrl?: ((text: string) => boolean) | null;
  readonly transformUrl?: ((url: string) => string) | null;
}

const DEFAULT_MEDIA_OPTIONS: BaseMediaPluginOptions = {};

export const BaseImagePlugin = definePlugin({
  __nodeType: pluginNodeType<ImageElement>(),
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
      void: true,
    }),
  },
  key: 'img',
  node: { type: 'img', void: true },
  options: DEFAULT_MEDIA_OPTIONS,
  renderStatic: (node) => {
    const el = node as ImageElement;
    const safe = sanitizeInterchangeUrl(el.url ?? '', 'image') ?? '';
    return `<img src="${escapeHtmlAttr(safe)}" alt="${escapeHtmlAttr(el.alt ?? '')}" />`;
  },
});

export interface VideoElement extends ElementNode {
  readonly type: 'video';
  readonly url: string;
  readonly width?: number | string;
}

export interface AudioElement extends ElementNode {
  readonly type: 'audio';
  readonly url: string;
}

export interface FileElement extends ElementNode {
  readonly name?: string;
  readonly type: 'file';
  readonly url: string;
}

export const BaseVideoPlugin = definePlugin({
  __nodeType: pluginNodeType<VideoElement>(),
  key: 'video',
  node: { type: 'video', void: true },
  options: DEFAULT_MEDIA_OPTIONS,
});

export const BaseAudioPlugin = definePlugin({
  __nodeType: pluginNodeType<AudioElement>(),
  key: 'audio',
  node: { type: 'audio', void: true },
  options: DEFAULT_MEDIA_OPTIONS,
});

export const BaseFilePlugin = definePlugin({
  __nodeType: pluginNodeType<FileElement>(),
  key: 'file',
  node: { type: 'file', void: true },
  options: DEFAULT_MEDIA_OPTIONS,
});

export const BaseMediaEmbedPlugin = definePlugin({
  __nodeType: pluginNodeType<MediaEmbedElement>(),
  key: 'media_embed',
  node: { type: 'media_embed', void: true },
  options: DEFAULT_MEDIA_OPTIONS,
});

export type MediaEmbedElement = ElementNode & {
  readonly provider?: string;
  readonly sourceUrl?: string;
  readonly type: 'media_embed';
  readonly url: string;
  readonly width?: number | string;
};

export interface MediaGuardPluginOptions {
  readonly canRehostImage?: ((url: string) => boolean) | null;
  readonly initialState?: Partial<MediaGuardPluginState>;
  readonly isAllowedUrl?: ((url: string) => boolean) | null;
  readonly maxRemoteImports?: number;
  readonly onReject?: ((rejection: MediaGuardRejection) => void) | null;
  readonly rehostImage?: MediaGuardImageRehoster | null;
}

export type MediaGuardUrlValidation =
  | Readonly<{ allowed: true }>
  | Readonly<{
      allowed: false;
      reason: 'not-allowed';
      urls: readonly string[];
    }>;

const MEDIA_ELEMENT_TYPES = new Set([
  'audio',
  'file',
  'image',
  'img',
  'media_embed',
  'video',
]);

const MEDIA_GUARD_CAPABILITY_ID = Symbol.for('platejs.vnext.mediaGuard');

function resolveMediaGuardPolicy(options: MediaGuardPluginOptions): {
  readonly isAllowedUrl: ((url: string) => boolean) | null;
  readonly onReject: ((rejection: MediaGuardRejection) => void) | null;
} {
  return {
    isAllowedUrl:
      options.isAllowedUrl ?? options.initialState?.isAllowedUrl ?? null,
    onReject: options.onReject ?? options.initialState?.onReject ?? null,
  };
}

function resolveMediaUrlRole(
  elementType: string,
  field: string
): InterchangeUrlRole {
  if (field === 'poster' || elementType === 'img' || elementType === 'image') {
    return 'image';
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

const MEDIA_URL_FIELDS = ['poster', 'sourceUrl', 'src', 'url'] as const;
const MEDIA_SRCSET_FIELDS = ['srcSet', 'srcset'] as const;
const SRCSET_DESCRIPTOR_RE = /^(?:[1-9]\d*w|(?:\d+(?:\.\d+)?|\.\d+)x)$/i;

interface MediaUrlCheckEntry {
  readonly role: InterchangeUrlRole;
  readonly url: string;
}

function collectSrcsetUrls(
  raw: string,
  out: MediaUrlCheckEntry[],
  invalid: string[]
): void {
  if (hasAsciiControl(raw)) {
    invalid.push(raw);
    return;
  }
  const n = raw.length;
  let i = 0;
  let found = 0;
  const isWs = (c: number) =>
    c === 32 || c === 9 || c === 10 || c === 12 || c === 13;

  while (i < n) {
    while (i < n && (isWs(raw.charCodeAt(i)) || raw.charCodeAt(i) === 44)) {
      i += 1;
    }
    if (i >= n) break;
    const urlStart = i;
    while (i < n && !isWs(raw.charCodeAt(i))) {
      i += 1;
    }
    let urlEnd = i;
    let endedWithComma = false;
    while (urlEnd > urlStart && raw.charCodeAt(urlEnd - 1) === 44) {
      urlEnd -= 1;
      endedWithComma = true;
    }
    const url = raw.slice(urlStart, urlEnd);
    let descriptor = '';
    if (!endedWithComma) {
      const descStart = i;
      let parenDepth = 0;
      while (i < n) {
        const ch = raw.charCodeAt(i);
        if (ch === 40) {
          parenDepth += 1;
        } else if (ch === 41 && parenDepth > 0) {
          parenDepth -= 1;
        } else if (ch === 44 && parenDepth === 0) {
          break;
        }
        i += 1;
      }
      descriptor = raw.slice(descStart, i).trim();
      if (i < n && raw.charCodeAt(i) === 44) {
        i += 1;
      }
    }
    if (descriptor.length > 0 && !SRCSET_DESCRIPTOR_RE.test(descriptor)) {
      invalid.push(raw);
      return;
    }
    if (url.length > 0) {
      out.push({ role: 'image', url });
      found += 1;
    }
  }
  if (found === 0 && raw.length > 0) {
    invalid.push(raw);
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
  invalid: string[]
): void {
  for (const node of nodes) {
    if (!isElementNode(node)) continue;
    if (MEDIA_ELEMENT_TYPES.has(node.type)) {
      collectMediaPropsUrls(node, out, invalid);
    }
    if (node.children.length > 0) {
      collectMediaUrlsFromNodes(node.children, out, invalid);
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
  const { isAllowedUrl, onReject } = resolveMediaGuardPolicy(options);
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
            collectMediaUrlsFromNodes([node], urlsToCheck, rejected);
          } else {
            if (checkedNodes.has(node) || deepCheckedNodes.has(node)) continue;
            checkedNodes.add(node);
            if (MEDIA_ELEMENT_TYPES.has(node.type)) {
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
});
