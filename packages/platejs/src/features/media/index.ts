import {
  blockOf,
  defineCommand,
  definePlugin,
  domElementSpecFacet,
  draw,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  findAbove,
  getPluginStore,
  hasPlugin,
  htmlRule,
  type InputRule,
  inputRuleFacet,
  insertBlocks,
  type Json,
  type NodeJSON,
  type NodeKey,
  nodeSchema,
  type Plugin,
  pluginOptions,
  pluginStoreFacet,
  point,
  type Point,
  provide,
  rangeOf,
  renderStaticFacet,
  replace,
  select,
  selectionOf,
  setProps,
  type Transaction,
} from '../../core';
import { selectionRoot } from '../../core/tree-selection';
import {
  type InterchangeUrlRole,
  isCanonicalBlobUri,
  sanitizeInterchangeUrl,
} from '../../interchange';
import {
  hasDangerousUrlScheme,
  isWellFormedBlobUrl,
} from '../../interchange/url-policy';
import {
  checkMediaUrl,
  hasNonEmptyMediaChildren,
  type MediaGuardImageRehoster,
  MediaGuardPlugin,
  type MediaGuardPluginOptions,
  type MediaGuardPluginState,
  type MediaGuardRejection,
  type MediaGuardRejectionReason,
  type MediaGuardUrlValidation,
  mediaGuardValidateUrl,
  resolveMediaGuardPolicy,
} from './media-guard';
import { escapeHtmlAttr, mediaFormats, mediaNode } from './mediaHtml.internal';
import {
  buildMediaPasteFacets,
  getMediaPasteMatcher,
  type MediaPasteMatcher,
  registerMediaPasteMatcher,
} from './mediaPaste.internal';
import {
  extractMediaEmbedInput,
  parseMediaEmbedUrl,
} from './parseMediaEmbedUrl.internal';

export {
  MediaGuardPlugin,
  mediaGuardValidateUrl,
  parseMediaEmbedUrl,
  type MediaGuardImageRehoster,
  type MediaGuardPluginOptions,
  type MediaGuardPluginState,
  type MediaGuardRejection,
  type MediaGuardRejectionReason,
  type MediaGuardUrlValidation,
};

/** Non-destructive crop insets in normalized percentages (`0` to `< 100`). */
export type ImageCrop = Readonly<{
  bottom: number;
  left: number;
  right: number;
  top: number;
}>;

/** Focal point coordinates in percentages (`0` to `100`) for responsive crops. */
export type ImageFocus = Readonly<{
  x: number;
  y: number;
}>;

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

/** Element node representing a third-party media embed block. */
export type MediaEmbedElement = ElementNode & {
  readonly provider?: string;
  readonly sourceUrl?: string;
  readonly type: 'mediaEmbed' | 'media_embed';
  readonly url: string;
  readonly width?: number | string;
};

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

/** Shared URL validation and transform state for media plugins. */
export type MediaPluginState = {
  isUrl: ((text: string) => boolean) | null;
  transformUrl: ((url: string) => string) | null;
};

/** Plugin state for `MediaEmbedPlugin`. */
export type MediaEmbedPluginState = MediaPluginState & {
  transformUrl: (url: string) => string;
};

/** Construction input shared by scoped media insert commands. */
export type MediaInsertInput = {
  caption?: string | readonly NodeJSON[];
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

/** Normalized URL and optional provider metadata returned by media URL normalization. */
export type NormalizedMediaUrl = Readonly<{
  provider?: string;
  sourceUrl?: string;
  url: string;
}>;

/** Placement options accepted by media `insert` verbs. */
export type MediaInsertOptions = Readonly<{
  after?: NodeKey;
  at?: Point;
  before?: NodeKey;
  replaceEmpty?: boolean;
  root?: string;
  select?: boolean;
}>;

/** Targeting options accepted by media `set` and `setUrl` verbs. */
export type MediaSetOptions = Readonly<{
  at?: NodeKey;
  root?: string;
}>;

/** Placement and caption options for async media URL insertion via `*InsertUrl`. */
export type MediaUrlOptions = Readonly<{
  after?: NodeKey;
  at?: Point;
  before?: NodeKey;
  caption?: MediaInsertInput['caption'];
  replaceEmpty?: boolean;
  root?: string;
  select?: boolean;
}>;

/** Configuration options for headless media element plugins. */
export interface MediaPluginOptions {
  readonly initialState?: Partial<MediaPluginState>;
  readonly inputRules?: readonly InputRule[];
  readonly isUrl?: ((text: string) => boolean) | null;
  readonly transformUrl?: ((url: string) => string) | null;
  readonly type?: string;
}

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

const DEFAULT_MEDIA_OPTIONS: MediaPluginOptions = {
  inputRules: undefined,
  isUrl: undefined,
  transformUrl: undefined,
};

const IMAGE_URL_EXT_RE =
  /^https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i;

const PROTOCOL_AND_DOMAIN_RE = /^(?:\w+:)?\/\/(\S+)$/;
const EMAIL_LINK_RE = /^mailto:([^?\\]+)/i;
const LOCALHOST_DOMAIN_RE = /^localhost[\d:?]*(?:[^\d:?]\S*)?$/;
const NON_LOCALHOST_DOMAIN_RE = /^[^\s.]+\.\S{2,}$/;

function isTx(target: Editor | Transaction): target is Transaction {
  return 'step' in target && 'start' in target;
}

function resolveMediaInterchangeRole(type: string): InterchangeUrlRole {
  if (type === 'image' || type === 'img') return 'image';
  if (type === 'mediaEmbed' || type === 'media_embed') return 'embed';
  return 'media';
}

function isDefaultMediaUrl(value: string): boolean {
  if (isCanonicalBlobUri(value)) return true;
  const match = PROTOCOL_AND_DOMAIN_RE.exec(value) ?? EMAIL_LINK_RE.exec(value);
  const afterProtocol = match?.[1];
  if (!afterProtocol) return false;
  try {
    // oxlint-disable-next-line no-new -- URL constructor validates URL syntax natively.
    new URL(value);
  } catch {
    return false;
  }
  return (
    LOCALHOST_DOMAIN_RE.test(afterProtocol) ||
    NON_LOCALHOST_DOMAIN_RE.test(afterProtocol)
  );
}

function resolveMediaEffectiveOptions(
  editor: Editor,
  type: string
): MediaPluginOptions {
  const opts = hasPlugin(editor, type)
    ? (pluginOptions<MediaPluginOptions>(editor, type) ?? DEFAULT_MEDIA_OPTIONS)
    : DEFAULT_MEDIA_OPTIONS;
  const store = hasPlugin(editor, type)
    ? (getPluginStore(editor, type).get() as Partial<MediaPluginState>)
    : undefined;
  const isEmbed = type === 'mediaEmbed' || type === 'media_embed';
  return {
    ...opts,
    isUrl: store?.isUrl ?? opts.isUrl ?? opts.initialState?.isUrl ?? null,
    transformUrl:
      store?.transformUrl ??
      (opts.transformUrl !== undefined
        ? opts.transformUrl
        : opts.initialState?.transformUrl !== undefined
          ? opts.initialState.transformUrl
          : isEmbed
            ? extractMediaEmbedInput
            : null),
  };
}

function normalizeMediaUrlForType(
  rawUrl: string,
  type: string,
  options?: MediaPluginOptions
): NormalizedMediaUrl | null {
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

function runMediaNormalizeUrl(
  editor: Editor,
  type: string,
  rawUrl: string
): NormalizedMediaUrl | undefined {
  if (typeof rawUrl !== 'string') return undefined;
  const trimmed = rawUrl.trim();
  if (!trimmed) return undefined;
  const normalized = normalizeMediaUrlForType(
    trimmed,
    type,
    resolveMediaEffectiveOptions(editor, type)
  );
  if (!normalized) return undefined;
  const role = resolveMediaInterchangeRole(type);
  if (role !== 'embed' && hasPlugin(editor, 'media_guard')) {
    const guardOpts =
      pluginOptions<MediaGuardPluginOptions>(editor, 'media_guard') ?? {};
    const { isAllowedUrl } = resolveMediaGuardPolicy(guardOpts);
    if (!checkMediaUrl(normalized.url, isAllowedUrl, role).allowed) {
      return undefined;
    }
  }
  return normalized;
}

function mediaInsertInTx(
  editor: Editor,
  tx: Transaction,
  type: string,
  input: string | (MediaInsertInput & Readonly<Record<string, unknown>>),
  insertOptions?: MediaInsertOptions
): boolean {
  const rawInput = typeof input === 'string' ? { url: input } : input;
  if (!rawInput || typeof rawInput.url !== 'string') return false;
  const normalized = normalizeMediaUrlForType(
    rawInput.url,
    type,
    resolveMediaEffectiveOptions(editor, type)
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
        if (segments[idx].length > 0) {
          derivedFileName = decodeURIComponent(segments[idx]);
          break;
        }
      }
    } catch {
      // Non-absolute URLs keep name omitted.
    }
  }

  const children: readonly NodeJSON[] =
    typeof caption === 'string'
      ? caption
        ? [{ text: caption }]
        : []
      : Array.isArray(caption)
        ? (caption as readonly NodeJSON[])
        : [];

  const cleanProps: Record<string, Json> = {};
  for (const [k, v] of Object.entries(rest)) {
    if (v !== undefined) cleanProps[k] = v as Json;
  }

  const element: ElementNode = {
    ...cleanProps,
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

  const root =
    insertOptions?.root && insertOptions.root !== 'main'
      ? insertOptions.root
      : undefined;

  let insertedAt = 0;
  if (insertOptions?.before) {
    const target = elementOf(tx, insertOptions.before);
    if (!target) return false;
    insertedAt = target.at;
    insertBlocks(tx, [element], target.key, 'before');
  } else if (insertOptions?.after) {
    const target = elementOf(tx, insertOptions.after);
    if (!target) return false;
    if (
      insertOptions.replaceEmpty &&
      target.start === target.end &&
      !tx.state.schema.nodes[target.node.type]?.void
    ) {
      insertedAt = target.at;
      replace(tx, target.at, target.end + 1, target.root, [element]);
    } else {
      insertedAt = target.end + 1;
      insertBlocks(tx, [element], target.key, 'after');
    }
  } else if (insertOptions?.at) {
    insertedAt = insertOptions.at.pos;
    insertBlocks(tx, [element], insertOptions.at);
  } else {
    const current = blockOf(tx);
    if (!current) {
      insertedAt = tx.state.doc.size(root);
      replace(tx, insertedAt, insertedAt, root, [element]);
    } else if (
      insertOptions?.replaceEmpty !== false &&
      current.start === current.end &&
      !tx.state.schema.nodes[current.node.type]?.void
    ) {
      insertedAt = current.at;
      replace(tx, current.at, current.end + 1, current.root, [element]);
    } else {
      insertedAt = current.end + 1;
      insertBlocks(tx, [element], current.key, 'after');
    }
  }

  if (insertOptions?.select) {
    select(tx, point(insertedAt + 1, root));
  }
  return true;
}

function resolveMediaTargetKey(
  tx: Transaction,
  type: string,
  at?: NodeKey
): NodeKey | null {
  if (at) return elementOf(tx, at)?.key ?? null;
  const sel = selectionOf(tx);
  if (sel?.kind === 'node' && sel.keys.length > 0) return sel.keys[0];
  const range = rangeOf(sel);
  if (range) {
    const anc = findAbove(tx, type, range.anchor);
    if (anc) return anc.key;
  }
  const blk = blockOf(tx);
  return blk?.node.type === type ? blk.key : null;
}

function mediaSetInTx(
  tx: Transaction,
  type: string,
  patchInput: Readonly<Record<string, unknown>>,
  setOptions?: MediaSetOptions
): boolean {
  if (!patchInput || typeof patchInput !== 'object') return false;
  const key = resolveMediaTargetKey(tx, type, setOptions?.at);
  if (!key) return false;
  const clean: Record<string, Json> = {};
  for (const [k, v] of Object.entries(patchInput)) {
    if (k === 'element') continue;
    clean[k] = (v === undefined ? null : v) as Json;
  }
  if (Object.keys(clean).length === 0) return true;
  setProps(tx, key, clean);
  return true;
}

function mediaSetUrlInTx(
  editor: Editor,
  tx: Transaction,
  type: string,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  setOptions?: MediaSetOptions
): boolean {
  const rawUrl = typeof input === 'string' ? input : input?.url;
  if (typeof rawUrl !== 'string') return false;
  const normalized = normalizeMediaUrlForType(
    rawUrl,
    type,
    resolveMediaEffectiveOptions(editor, type)
  );
  if (!normalized) return false;
  const key = resolveMediaTargetKey(tx, type, setOptions?.at);
  if (!key) return false;
  const blk = elementOf(tx, key);
  const patch: Record<string, Json> = { url: normalized.url };
  if (type === 'mediaEmbed' || type === 'media_embed') {
    if (!blk?.node.id) patch.id = crypto.randomUUID();
    patch.provider = normalized.provider ?? null;
    patch.sourceUrl = normalized.sourceUrl ?? null;
  }
  setProps(tx, key, patch);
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
      mediaInsertInTx(editorOf(tx), tx, 'image', input, options)
  );

/** Overridable command inserting a video element into a transaction. */
export const InsertVideo =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<ProviderMediaInsertInput>>(
    'media.insertVideo',
    (tx, { input, options }) =>
      mediaInsertInTx(editorOf(tx), tx, 'video', input, options)
  );

/** Overridable command inserting an audio element into a transaction. */
export const InsertAudio =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<AlignedMediaInsertInput>>(
    'media.insertAudio',
    (tx, { input, options }) =>
      mediaInsertInTx(editorOf(tx), tx, 'audio', input, options)
  );

/** Overridable command inserting a file element into a transaction. */
export const InsertFile =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<FileInsertInput>>(
    'media.insertFile',
    (tx, { input, options }) =>
      mediaInsertInTx(editorOf(tx), tx, 'file', input, options)
  );

/** Overridable command inserting a media embed element into a transaction. */
export const InsertMediaEmbed =
  /*#__PURE__*/
  defineCommand<InsertMediaCommandInput<ProviderMediaInsertInput>>(
    'media.insertMediaEmbed',
    (tx, { input, options }) =>
      mediaInsertInTx(editorOf(tx), tx, 'mediaEmbed', input, options)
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
  type: keyof typeof MEDIA_INSERT_COMMANDS,
  input: string | (MediaInsertInput & Readonly<Record<string, unknown>>),
  insertOptions?: MediaInsertOptions
): boolean {
  const cmd = MEDIA_INSERT_COMMANDS[type];
  const exec = (tx: Transaction): boolean =>
    tx.run(cmd, {
      input,
      options: insertOptions,
    });
  if (isTx(target)) return exec(target);
  const res = target.updateResult(exec);
  return res.status !== 'refused' && res.value;
}

function runMediaSet(
  target: Editor | Transaction,
  type: string,
  patchInput: Readonly<Record<string, unknown>>,
  setOptions?: MediaSetOptions
): boolean {
  if (isTx(target)) return mediaSetInTx(target, type, patchInput, setOptions);
  const res = target.updateResult((tx) =>
    mediaSetInTx(tx, type, patchInput, setOptions)
  );
  return res.status !== 'refused' && res.value;
}

function runMediaSetUrl(
  target: Editor | Transaction,
  type: string,
  input:
    | string
    | Readonly<{ readonly element?: ElementNode; readonly url: string }>,
  setOptions?: MediaSetOptions
): boolean {
  const editor = editorOf(target);
  if (isTx(target)) {
    return mediaSetUrlInTx(editor, target, type, input, setOptions);
  }
  const res = target.updateResult((tx) =>
    mediaSetUrlInTx(editor, tx, type, input, setOptions)
  );
  return res.status !== 'refused' && res.value;
}

async function runMediaInsertUrl(
  editor: Editor,
  type: keyof typeof MEDIA_INSERT_COMMANDS,
  resolve: () => string | null | undefined | Promise<string | null | undefined>,
  opts: MediaUrlOptions = {}
): Promise<boolean> {
  if (editor.readOnly) return false;
  const anchorKey = opts.after ?? opts.before ?? blockOf(editor)?.key;
  const url = await resolve();
  if (!url || !url.trim()) return false;
  const insertOpts: MediaInsertOptions = {
    ...(opts.before
      ? { before: opts.before }
      : anchorKey
        ? { after: anchorKey, replaceEmpty: opts.replaceEmpty ?? !opts.at }
        : opts.at
          ? { at: opts.at }
          : {}),
    root: opts.root,
    select: opts.select,
  };
  return runMediaInsert(
    editor,
    type,
    {
      url,
      ...(opts.caption !== undefined ? { caption: opts.caption } : {}),
    },
    insertOpts
  );
}

/** Input rule factories converting typed URLs and markdown into image blocks. */
export const ImageRules = Object.freeze({
  autoImage: (options?: AutoImageRuleOptions): InputRule => {
    const rule: InputRule = {
      match: /https?:\/\/\S+\.(?:png|jpe?g|gif|webp|avif|svg)(?:\?\S*)?$/i,
      run: ({ match, range, tx }) => {
        const editor = editorOf(tx);
        const rawUrl = (match[0] ?? '').trim();
        const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
        if (!safeUrl) return false;
        const opts = resolveMediaEffectiveOptions(editor, 'image');
        if (
          opts.isUrl ? !opts.isUrl(safeUrl) : !IMAGE_URL_EXT_RE.test(safeUrl)
        ) {
          return false;
        }
        const finalUrl = opts.transformUrl
          ? (sanitizeInterchangeUrl(opts.transformUrl(safeUrl), 'image') ??
            safeUrl)
          : safeUrl;
        const blk = blockOf(tx, range.anchor);
        if (!blk) return false;
        replace(
          tx,
          range.anchor.pos,
          range.focus.pos,
          selectionRoot(range),
          []
        );
        const updated = elementOf(tx, blk.key);
        if (!updated) return false;
        const imageNode: ElementNode = {
          children: [],
          type: 'image',
          url: finalUrl,
        };
        if (updated.start === updated.end) {
          replace(tx, updated.at, updated.end + 1, updated.root, [imageNode]);
        } else {
          insertBlocks(tx, [imageNode], updated.key, 'after');
        }
        return true;
      },
    };
    if (options?.variant === 'paste') {
      registerMediaPasteMatcher(rule, (editor, rawUrl) => {
        const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
        if (!safeUrl) return null;
        const opts = resolveMediaEffectiveOptions(editor, 'image');
        if (
          opts.isUrl ? !opts.isUrl(safeUrl) : !IMAGE_URL_EXT_RE.test(safeUrl)
        ) {
          return null;
        }
        const finalUrl = opts.transformUrl
          ? (sanitizeInterchangeUrl(opts.transformUrl(safeUrl), 'image') ??
            safeUrl)
          : safeUrl;
        return {
          children: [{ text: '' }],
          type: 'image',
          url: finalUrl,
        };
      });
    }
    return rule;
  },
  markdown: (): InputRule => ({
    match: /!\[([^\]]*)\]\(([^)]+)\)$/,
    run: ({ match, range, tx }) => {
      const editor = editorOf(tx);
      const alt = match[1] ?? '';
      const rawUrl = (match[2] ?? '').trim();
      const safeUrl = sanitizeInterchangeUrl(rawUrl, 'image');
      if (!safeUrl) return false;
      const opts = resolveMediaEffectiveOptions(editor, 'image');
      const finalUrl = opts.transformUrl
        ? (sanitizeInterchangeUrl(opts.transformUrl(safeUrl), 'image') ??
          safeUrl)
        : safeUrl;
      const blk = blockOf(tx, range.anchor);
      if (!blk) return false;
      replace(tx, range.anchor.pos, range.focus.pos, selectionRoot(range), []);
      const updated = elementOf(tx, blk.key);
      if (!updated) return false;
      const imageNode: ElementNode = {
        ...(alt ? { alt } : {}),
        children: [],
        type: 'image',
        url: finalUrl,
      };
      if (updated.start === updated.end) {
        replace(tx, updated.at, updated.end + 1, updated.root, [imageNode]);
      } else {
        insertBlocks(tx, [imageNode], updated.key, 'after');
      }
      return true;
    },
  }),
});

/** Input rule factories converting typed URLs into media embeds. */
export const MediaEmbedRules = Object.freeze({
  autoEmbed: (options?: AutoEmbedRuleOptions): InputRule => {
    const rule: InputRule = {
      match: /https?:\/\/\S+$/,
      run: ({ match, range, tx }) => {
        const editor = editorOf(tx);
        if (options?.enabled && !options.enabled(editor)) return false;
        const rawUrl = (match[0] ?? '').trim();
        const parsed = parseMediaEmbedUrl(rawUrl);
        if (!parsed) return false;
        const blk = blockOf(tx, range.anchor);
        if (!blk) return false;
        replace(
          tx,
          range.anchor.pos,
          range.focus.pos,
          selectionRoot(range),
          []
        );
        const updated = elementOf(tx, blk.key);
        if (!updated) return false;
        const embedNode: ElementNode = {
          children: [],
          provider: parsed.provider,
          ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
          type: 'mediaEmbed',
          url: parsed.url,
        };
        if (updated.start === updated.end) {
          replace(tx, updated.at, updated.end + 1, updated.root, [embedNode]);
        } else {
          insertBlocks(tx, [embedNode], updated.key, 'after');
        }
        return true;
      },
    };
    if (options?.variant === 'paste') {
      registerMediaPasteMatcher(rule, (editor, rawUrl) => {
        if (options.enabled && !options.enabled(editor)) return null;
        const parsed = parseMediaEmbedUrl(rawUrl);
        if (!parsed) return null;
        return {
          children: [{ text: '' }],
          provider: parsed.provider,
          ...(parsed.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
          type: 'mediaEmbed',
          url: parsed.url,
        };
      });
    }
    return rule;
  },
  url: (): InputRule => ({
    match: /https?:\/\/\S+$/,
    run: ({ match, range, tx }) => {
      const rawUrl = (match[0] ?? '').trim();
      const parsed = parseMediaEmbedUrl(rawUrl);
      const safeUrl = parsed?.url ?? sanitizeInterchangeUrl(rawUrl, 'embed');
      if (!safeUrl) return false;
      const blk = blockOf(tx, range.anchor);
      if (!blk) return false;
      replace(tx, range.anchor.pos, range.focus.pos, selectionRoot(range), []);
      const updated = elementOf(tx, blk.key);
      if (!updated) return false;
      const embedNode: ElementNode = {
        children: [],
        ...(parsed?.provider ? { provider: parsed.provider } : {}),
        ...(parsed?.sourceUrl ? { sourceUrl: parsed.sourceUrl } : {}),
        type: 'mediaEmbed',
        url: safeUrl,
      };
      if (updated.start === updated.end) {
        replace(tx, updated.at, updated.end + 1, updated.root, [embedNode]);
      } else {
        insertBlocks(tx, [embedNode], updated.key, 'after');
      }
      return true;
    },
  }),
});

function buildMediaFacets(
  type: 'audio' | 'file' | 'image' | 'mediaEmbed' | 'video',
  options: MediaPluginOptions,
  extra: readonly Plugin[] = []
): Plugin[] {
  const nodeType = options.type ?? type;
  const baseSchema = mediaNode(type);
  const schemaDef =
    nodeType === type ? baseSchema : { ...baseSchema, type: nodeType };
  const facets: Plugin[] = [
    nodeSchema(schemaDef),
    ...htmlRule(type, mediaFormats(type)().html),
    provide(pluginStoreFacet, {
      initialState: (): MediaPluginState => ({
        isUrl: options.isUrl ?? options.initialState?.isUrl ?? null,
        transformUrl:
          options.transformUrl ??
          options.initialState?.transformUrl ??
          (type === 'mediaEmbed' ? extractMediaEmbedInput : null),
      }),
      key: type,
    }),
    ...extra,
  ];
  const pasteMatchers: MediaPasteMatcher[] = [];
  for (const rule of options.inputRules ?? []) {
    if (!rule) continue;
    const pasteMatcher = getMediaPasteMatcher(rule);
    if (pasteMatcher) pasteMatchers.push(pasteMatcher);
    else facets.push(provide(inputRuleFacet, rule));
  }
  facets.push(...buildMediaPasteFacets(nodeType, pasteMatchers));
  return facets;
}

/** Headless plugin providing image blocks, commands, and URL sanitization. */
export const ImagePlugin =
  /*#__PURE__*/
  definePlugin<MediaPluginOptions>({
    build: ({ options }) => {
      const nodeType = options.type ?? 'image';
      return buildMediaFacets('image', options, [
        provide(domElementSpecFacet, {
          renderer: (el) =>
            draw({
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

/** Headless plugin providing video block elements and insertion commands. */
export const VideoPlugin =
  /*#__PURE__*/
  definePlugin<MediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('video', options),
    key: 'video',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Headless plugin providing audio block elements and insertion commands. */
export const AudioPlugin =
  /*#__PURE__*/
  definePlugin<MediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('audio', options),
    key: 'audio',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Headless plugin providing file attachment elements and insertion commands. */
export const FilePlugin =
  /*#__PURE__*/
  definePlugin<MediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('file', options),
    key: 'file',
    options: DEFAULT_MEDIA_OPTIONS,
  });

/** Headless plugin providing third-party media embed blocks and commands. */
export const MediaEmbedPlugin =
  /*#__PURE__*/
  definePlugin<MediaPluginOptions>({
    build: ({ options }) => buildMediaFacets('mediaEmbed', options),
    key: 'mediaEmbed',
    options: { ...DEFAULT_MEDIA_OPTIONS, transformUrl: extractMediaEmbedInput },
  });

/** Media descriptors accepted by shared media controls. */
export type MediaPlugin = typeof AudioPlugin;

type MediaKind = 'audio' | 'file' | 'image' | 'mediaEmbed' | 'video';
type MediaUrlTarget =
  | string
  | Readonly<{ readonly element?: ElementNode; readonly url: string }>;
type MediaUrlResolver = () =>
  | string
  | null
  | undefined
  | Promise<string | null | undefined>;

const makeMediaOps = <
  TInput extends MediaInsertInput & Readonly<Record<string, unknown>>,
>(
  type: MediaKind
) => ({
  insert: (
    target: Editor | Transaction,
    input: string | TInput,
    options?: MediaInsertOptions
  ): boolean => runMediaInsert(target, type, input, options),
  insertUrl: (
    editor: Editor,
    resolve: MediaUrlResolver,
    opts?: MediaUrlOptions
  ): Promise<boolean> => runMediaInsertUrl(editor, type, resolve, opts),
  normalizeUrl: (
    editor: Editor,
    rawUrl: string
  ): NormalizedMediaUrl | undefined =>
    runMediaNormalizeUrl(editor, type, rawUrl),
  set: (
    target: Editor | Transaction,
    patchInput: Readonly<Record<string, unknown>>,
    options?: MediaSetOptions
  ): boolean => runMediaSet(target, type, patchInput, options),
  setUrl: (
    target: Editor | Transaction,
    input: MediaUrlTarget,
    options?: MediaSetOptions
  ): boolean => runMediaSetUrl(target, type, input, options),
});

const imageOps =
  /*#__PURE__*/
  makeMediaOps<ImageInsertInput>('image');
const mediaEmbedOps =
  /*#__PURE__*/
  makeMediaOps<ProviderMediaInsertInput>('mediaEmbed');
const fileOps =
  /*#__PURE__*/
  makeMediaOps<FileInsertInput>('file');
const videoOps =
  /*#__PURE__*/
  makeMediaOps<ProviderMediaInsertInput>('video');
const audioOps =
  /*#__PURE__*/
  makeMediaOps<AlignedMediaInsertInput>('audio');

/** Normalizes and validates a raw media URL for the given media `type`. */
export const mediaNormalizeUrl = (
  editor: Editor,
  type: MediaKind,
  rawUrl: string
): NormalizedMediaUrl | undefined => runMediaNormalizeUrl(editor, type, rawUrl);

/** Inserts an image element from a raw URL string on `target`. */
export const imageInsertUrl = imageOps.insertUrl;
/** Normalizes and validates an image URL against `ImagePlugin` options. */
export const imageNormalizeUrl = imageOps.normalizeUrl;
/** Inserts a new image element on `target`. */
export const imageInsert = imageOps.insert;
/** Updates properties on the targeted image element. */
export const imageSet = imageOps.set;
/** Updates the URL of the targeted image element after normalization. */
export const imageSetUrl = imageOps.setUrl;

/** Inserts a media embed element from a raw URL string on `target`. */
export const mediaEmbedInsertUrl = mediaEmbedOps.insertUrl;
/** Normalizes and validates a media embed URL against `MediaEmbedPlugin` options. */
export const mediaEmbedNormalizeUrl = mediaEmbedOps.normalizeUrl;
/** Inserts a new media embed element on `target`. */
export const mediaEmbedInsert = mediaEmbedOps.insert;
/** Updates properties on the targeted media embed element. */
export const mediaEmbedSet = mediaEmbedOps.set;
/** Updates the URL of the targeted media embed element after normalization. */
export const mediaEmbedSetUrl = mediaEmbedOps.setUrl;

/** Inserts a file attachment element from a raw URL string on `target`. */
export const fileInsertUrl = fileOps.insertUrl;
/** Normalizes and validates a file attachment URL against `FilePlugin` options. */
export const fileNormalizeUrl = fileOps.normalizeUrl;
/** Inserts a new file attachment element on `target`. */
export const fileInsert = fileOps.insert;
/** Updates properties on the targeted file attachment element. */
export const fileSet = fileOps.set;
/** Updates the URL of the targeted file attachment element after normalization. */
export const fileSetUrl = fileOps.setUrl;

/** Inserts a video element from a raw URL string on `target`. */
export const videoInsertUrl = videoOps.insertUrl;
/** Normalizes and validates a video URL against `VideoPlugin` options. */
export const videoNormalizeUrl = videoOps.normalizeUrl;
/** Inserts a new video element on `target`. */
export const videoInsert = videoOps.insert;
/** Updates properties on the targeted video element. */
export const videoSet = videoOps.set;
/** Updates the URL of the targeted video element after normalization. */
export const videoSetUrl = videoOps.setUrl;

/** Inserts an audio element from a raw URL string on `target`. */
export const audioInsertUrl = audioOps.insertUrl;
/** Normalizes and validates an audio URL against `AudioPlugin` options. */
export const audioNormalizeUrl = audioOps.normalizeUrl;
/** Inserts a new audio element on `target`. */
export const audioInsert = audioOps.insert;
/** Updates properties on the targeted audio element. */
export const audioSet = audioOps.set;
/** Updates the URL of the targeted audio element after normalization. */
export const audioSetUrl = audioOps.setUrl;
