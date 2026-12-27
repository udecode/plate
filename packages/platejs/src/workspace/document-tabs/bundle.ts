import { buildStoredZip } from '../../internal/edge-zip';
import { isRecord } from '../values';
import {
  type DocumentTabsExtractionResult,
  isValidDocumentTabId,
  normalizeTabIdSlug,
  resolveTabAncestry,
} from './tab-helpers';

/** Structured tab bundle file contract in the workspace document tabs manifest, routing, and cascade engine. */
export type TabBundleFile = Readonly<{
  content: string;
  path: string;
}>;

/** Build a deep-link URL pointing to a tab (and optional heading anchor). */
export function formatTabUrl(
  baseUrl: string,
  tabId: string,
  headingId?: string
): string {
  const hashSplit = baseUrl.split('#');
  const beforeHash = hashSplit[0] ?? '';
  const queryIndex = beforeHash.indexOf('?');
  const pathPart =
    queryIndex !== -1 ? beforeHash.slice(0, queryIndex) : beforeHash;
  const queryPart = queryIndex !== -1 ? beforeHash.slice(queryIndex + 1) : '';
  const params = new URLSearchParams(queryPart);
  params.set('tab', tabId);
  const hashPart = headingId ? `#heading-${encodeURIComponent(headingId)}` : '';

  return `${pathPart}?${params.toString()}${hashPart}`;
}

/**
 * Extract the `tab` query parameter from a relative or absolute URL string,
 * safely decoding percent-encoding and rejecting invalid IDs.
 */
export function parseTabIdFromUrl(rawUrl: string): string | null {
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;

  const hashIdx = trimmed.indexOf('#');
  const withoutHash = hashIdx !== -1 ? trimmed.slice(0, hashIdx) : trimmed;
  const queryIdx = withoutHash.indexOf('?');
  if (queryIdx === -1) return null;

  const queryString = withoutHash.slice(queryIdx + 1);
  if (!queryString) return null;

  const params = new URLSearchParams(queryString);
  const tab = params.get('tab');
  if (!tab) return null;

  let decoded = tab;
  try {
    decoded = decodeURIComponent(tab);
  } catch {
    decoded = tab;
  }

  return isValidDocumentTabId(decoded) ? decoded : null;
}

/** Rewrite `?tab=<id>` links inside a cloned node tree for multi-file bundles. */
export function rewriteCrossTabLinksInNodes(
  nodes: readonly unknown[],
  resolveHref: (tabId: string, originalUrl: string) => string | null
): readonly unknown[] {
  const rewriteNode = (node: unknown): unknown => {
    if (!isRecord(node)) return node;
    const next: Record<string, unknown> = { ...node };

    for (const prop of ['url', 'href'] as const) {
      const value = next[prop];
      if (typeof value === 'string') {
        // Only rewrite relative cross-tab links; never hijack external origins.
        const isExternal = /^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(value.trim());
        const targetTabId = isExternal ? null : parseTabIdFromUrl(value);
        if (targetTabId) {
          const replacement = resolveHref(targetTabId, value);
          if (replacement !== null) {
            next[prop] = replacement;
          }
        }
      }
    }

    if (Array.isArray(next.children)) {
      next.children = next.children.map(rewriteNode);
    }

    return next;
  };

  return nodes.map(rewriteNode);
}

/** Build a deterministic relative file path for a tab inside an exported bundle. */
export function buildTabBundlePath(
  extracted: DocumentTabsExtractionResult,
  tabId: string,
  extension: 'html' | 'md'
): string {
  const chain = resolveTabAncestry(extracted, tabId);
  if (!chain || chain.length === 0) {
    return `${normalizeTabIdSlug(tabId, 'tab')}.${extension}`;
  }
  const ordered = [...chain].reverse();
  const segments = ordered.map((id) => normalizeTabIdSlug(id, 'tab'));

  return `tabs/${segments.join('/')}.${extension}`;
}

/** Compute relative POSIX path between two bundle paths (e.g. `tabs/a.md` -> `./b.md`). */
export function relativeBundlePath(fromFile: string, toFile: string): string {
  const fromParts = fromFile.split('/').slice(0, -1);
  const toParts = toFile.split('/');
  let common = 0;

  while (
    common < fromParts.length &&
    common < toParts.length - 1 &&
    fromParts[common] === toParts[common]
  ) {
    common += 1;
  }

  const up = fromParts.slice(common).map(() => '..');
  const down = toParts.slice(common);
  const joined = [...up, ...down].join('/');

  return joined.startsWith('.') ? joined : `./${joined}`;
}

const UTF8_ENCODER = new TextEncoder();

function sanitizeZipPath(rawPath: string): string {
  const cleaned = rawPath
    .replace(/\\/g, '/')
    .split('/')
    .filter(
      (segment) => segment.length > 0 && segment !== '.' && segment !== '..'
    )
    .join('/');

  if (!cleaned) {
    throw new Error(`Invalid ZIP entry path "${rawPath}".`);
  }

  return cleaned;
}

/**
 * Pure-TS Web-Standard (ES2023+DOM, zero Node deps) PKZIP STORE archive builder
 * for multi-tab Markdown/HTML bundles.
 */
export function buildZipArchive(files: readonly TabBundleFile[]): Uint8Array {
  return buildStoredZip(
    files.map((file) => ({
      data: UTF8_ENCODER.encode(file.content),
      name: sanitizeZipPath(file.path),
    }))
  );
}
