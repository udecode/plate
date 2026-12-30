'use no memo';

import { cn } from 'cn';
import { EyeOffIcon } from 'lucide-react';
import {
  type Editor,
  type ElementNode,
  type NodeKey,
  definePlugin,
  hasPlugin,
  span,
} from 'platejs';
import { AuthoredPlugin, authoredReviewOf } from 'platejs/authored';

/**
 * Marks an editor whose rendered remote media stays inert: images, embeds,
 * video and audio render as a placeholder card and fetch nothing. Install it
 * on the editors that render AI drafts and chat replies, whose URLs come from
 * a model. It is an editor plugin, not a React context, because static media
 * also renders in server components, where React has no context.
 */
export const InertRemoteMediaPlugin = definePlugin({
  key: 'inertRemoteMedia',
  build() {
    return [];
  },
});

/** Whether `editor` renders every remote media URL inert. */
export const isInertRemoteMediaEditor = (editor: Editor | undefined): boolean =>
  Boolean(editor && hasPlugin(editor, InertRemoteMediaPlugin));

const REMOTE_URL_SCHEME_RE = /^(?:https?:|[/\\]{2})/i;
const REMOTE_URL_BASE = 'https://editor.invalid';

const stripControlChars = (input: string): string => {
  let result = '';

  for (let index = 0; index < input.length; index += 1) {
    const code = input.charCodeAt(index);

    if (code > 0x1f && code !== 0x7f) {
      result += input[index];
    }
  }

  return result;
};

/** Whether `url` makes the browser fetch from another origin. */
export const isRemoteMediaUrl = (url: unknown): url is string => {
  if (typeof url !== 'string') return false;

  const cleaned = stripControlChars(url).trim();

  if (!cleaned) return false;
  if (REMOTE_URL_SCHEME_RE.test(cleaned)) return true;

  try {
    const parsed = new URL(cleaned, REMOTE_URL_BASE);

    return (
      parsed.origin !== REMOTE_URL_BASE &&
      (parsed.protocol === 'http:' || parsed.protocol === 'https:')
    );
  } catch {
    return false;
  }
};

const tokensOf = (value: unknown): string[] =>
  typeof value === 'string' ? value.split(' ').filter(Boolean) : [];

const hasUntrustedAuthor = (
  authors: readonly string[],
  localUserId: string | null | undefined
) =>
  authors.length > 0 &&
  (!localUserId || authors.some((author) => author !== localUserId));

/**
 * Whether a media element's remote URL is a pending suggestion from someone
 * other than the local user. `attributes` are the element's rendered props,
 * which carry the `data-editor-authored-*` marks. A pending insertion or URL
 * change counts; a pending deletion or another property's format change does
 * not. Without `localUserId`, as in static output, every pending author counts.
 */
export const isPendingRemoteMedia = (
  url: unknown,
  attributes?: Record<string, unknown>,
  localUserId?: string | null
): boolean => {
  if (!isRemoteMediaUrl(url) || !attributes) return false;

  const pendingUrl =
    tokensOf(attributes['data-suggestion-kind']).includes('insert') ||
    attributes['data-editor-authored-url-after'] !== undefined;

  return (
    pendingUrl &&
    hasUntrustedAuthor(
      tokensOf(attributes['data-suggestion-author']),
      localUserId
    )
  );
};

const resolveMediaNodeKey = (
  editor: Editor,
  nodeOrKey: ElementNode | NodeKey
): NodeKey | null => {
  if (typeof nodeOrKey === 'string') return nodeOrKey;
  if (typeof nodeOrKey.id === 'string') {
    const byId = editor.doc.byId(nodeOrKey.id);
    if (byId) return byId;
  }
  for (const [key, , candidate] of editor.doc.nodes(
    span(0, editor.doc.size())
  )) {
    if (candidate === nodeOrKey) return key;
  }
  return null;
};

/**
 * The same check as `isPendingRemoteMedia`, read from the review state of a
 * media node instead of its rendered attributes, for code that holds the node
 * but not its props, such as a preview list.
 */
export const isPendingRemoteMediaNode = (
  editor: Editor,
  node: ElementNode,
  localUserId?: string | null
): boolean => {
  if (!('url' in node) || !isRemoteMediaUrl(node.url)) return false;
  if (!hasPlugin(editor, AuthoredPlugin)) return false;

  const key = resolveMediaNodeKey(editor, node);
  if (!key) return false;

  const authors = authoredReviewOf(editor, key).flatMap((change) =>
    change.parts.some(
      (part) => part.kind === 'insert' || part.kind === 'format'
    )
      ? [change.author]
      : []
  );

  return hasUntrustedAuthor(authors, localUserId);
};

/**
 * Whether a media element must render `PendingRemoteMediaCard` instead of
 * loading `url`: a remote URL in an inert editor or inert static preview, or a
 * pending remote URL from someone other than `localUserId`.
 */
export const isInertRemoteMedia = (
  editor: Editor | undefined,
  url: unknown,
  attributes?: Record<string, unknown>,
  localUserId?: string | null
): url is string =>
  isRemoteMediaUrl(url) &&
  (attributes?.['data-editor-inert-media'] !== undefined ||
    isInertRemoteMediaEditor(editor) ||
    isPendingRemoteMedia(url, attributes, localUserId));

/** The inert stand-in for remote media that must not load. */
export function PendingRemoteMediaCard({
  className,
  label = 'Remote media not loaded',
  url,
}: {
  url: string;
  className?: string;
  label?: string;
}) {
  return (
    <div
      className={cn(
        'flex min-w-0 items-center gap-2 rounded-md border border-dashed bg-muted/40 px-3 py-2 text-muted-foreground text-sm',
        className
      )}
      data-slot="pending-remote-media"
      role="img"
      aria-label={`${label}: ${url}`}
    >
      <EyeOffIcon className="size-4 shrink-0" aria-hidden />
      <span className="shrink-0">{label}</span>
      <span className="min-w-0 truncate font-mono text-xs" title={url}>
        {url}
      </span>
    </div>
  );
}
