import {
  definePlugin,
  type Descendant,
  type ElementNode,
  escapeHtmlAttr,
  type PluginInputRule,
  pluginNodeType,
} from '../../core';
import { sanitizeInterchangeUrl } from '../../interchange';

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

export function parseMediaEmbedUrl(url: string): ParsedMediaEmbed | undefined {
  const safe = sanitizeInterchangeUrl(url);
  if (!safe) return undefined;

  const yt =
    /(?:youtube\.com\/(?:watch\?v=|embed\/|shorts\/)|youtu\.be\/)([A-Za-z0-9_-]{6,})/.exec(
      safe
    );
  if (yt) {
    return {
      id: yt[1],
      kind: 'video',
      provider: 'youtube',
      sourceUrl: safe,
      url: `https://www.youtube.com/embed/${yt[1]}`,
    };
  }

  const vimeo = /vimeo\.com\/(?:video\/)?(\d+)/.exec(safe);
  if (vimeo) {
    return {
      id: vimeo[1],
      kind: 'video',
      provider: 'vimeo',
      sourceUrl: safe,
      url: `https://player.vimeo.com/video/${vimeo[1]}`,
    };
  }

  const dm =
    /(?:dailymotion\.com\/(?:video|embed\/video)\/|dai\.ly\/)([A-Za-z0-9]+)/.exec(
      safe
    );
  if (dm) {
    return {
      id: dm[1],
      kind: 'video',
      provider: 'dailymotion',
      sourceUrl: safe,
      url: `https://www.dailymotion.com/embed/video/${dm[1]}`,
    };
  }

  const coub = /coub\.com\/(?:view|embed)\/([A-Za-z0-9]+)/.exec(safe);
  if (coub) {
    return {
      id: coub[1],
      kind: 'video',
      provider: 'coub',
      sourceUrl: safe,
      url: `https://coub.com/embed/${coub[1]}`,
    };
  }

  const youku = /youku\.com\/(?:v_show\/id_|embed\/)([A-Za-z0-9=]+)/.exec(safe);
  if (youku) {
    return {
      id: youku[1],
      kind: 'video',
      provider: 'youku',
      sourceUrl: safe,
      url: `https://player.youku.com/embed/${youku[1]}`,
    };
  }

  const tw =
    /(?:twitter|x)\.com\/(?:#!\/)?(?:i\/web|\w+)\/status(?:es)?\/(\d+)/.exec(
      safe
    );
  if (tw) {
    return {
      id: tw[1],
      kind: 'tweet',
      provider: 'twitter',
      sourceUrl: safe,
      url: safe,
    };
  }

  return undefined;
}

export interface AutoImageRuleOptions {
  readonly variant?: 'paste' | (string & {});
  readonly [key: string]: unknown;
}

export interface AutoEmbedRuleOptions {
  readonly variant?: 'paste' | (string & {});
  readonly [key: string]: unknown;
}

export const ImageRules = Object.freeze({
  autoImage: (_options?: AutoImageRuleOptions): PluginInputRule => ({
    match: /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i,
    run: () => false,
  }),
  markdown: (): PluginInputRule => ({
    match: /!\[([^\]]*)\]\(([^)]+)\)$/,
    run: () => false,
  }),
});

export const MediaEmbedRules = Object.freeze({
  autoEmbed: (_options?: AutoEmbedRuleOptions): PluginInputRule => ({
    match: /https?:\/\/\S+$/,
    run: () => false,
  }),
  url: (): PluginInputRule => ({
    match: /https?:\/\/\S+$/,
    run: () => false,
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
            ? (sanitizeInterchangeUrl(el.url) ?? undefined)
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
    const safe = sanitizeInterchangeUrl(el.url ?? '') ?? '';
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
  readonly initialState?: Partial<MediaGuardPluginState>;
}

const DEFAULT_MEDIA_GUARD_OPTIONS: MediaGuardPluginOptions = {};

export const MediaGuardPlugin = definePlugin({
  api: () => ({
    validateUrl: (url: string): MediaGuardRejection | null =>
      sanitizeInterchangeUrl(url)
        ? null
        : { reason: 'not-allowed', urls: [url] },
  }),
  key: 'media_guard',
  options: DEFAULT_MEDIA_GUARD_OPTIONS,
});
