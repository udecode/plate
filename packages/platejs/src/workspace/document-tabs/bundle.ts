import { buildStoredZip } from '../../internal/edge-zip';
import { cleanPath, isRecord } from '../../internal/engine-kit';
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

/** Splits a URL, which can be relative. The part behind `#` is left out. */
function splitUrl(url: string): Readonly<{ path: string; query: string }> {
  const [address] = url.split('#');
  const [path] = address.split('?');
  return { path, query: address.slice(path.length + 1) };
}

/** Build a deep-link URL pointing to a tab (and optional heading anchor). */
export function formatTabUrl(
  baseUrl: string,
  tabId: string,
  headingId?: string
): string {
  const { path, query } = splitUrl(baseUrl);
  const params = new URLSearchParams(query);
  params.set('tab', tabId);
  const hash = headingId ? `#heading-${encodeURIComponent(headingId)}` : '';
  return `${path}?${params.toString()}${hash}`;
}

/**
 * Extract the `tab` query parameter from a relative or absolute URL string,
 * safely decoding percent-encoding and rejecting invalid IDs.
 */
export function parseTabIdFromUrl(rawUrl: string): string | null {
  const tab = new URLSearchParams(splitUrl(rawUrl.trim()).query).get('tab');
  if (!tab) return null;
  try {
    // Some apps encode a link twice.
    const tabId = decodeURIComponent(tab);
    return isValidDocumentTabId(tabId) ? tabId : null;
  } catch {
    return null;
  }
}

/** Rewrite `?tab=<id>` links inside a cloned node tree for multi-file bundles. */
export function rewriteCrossTabLinksInNodes(
  nodes: readonly unknown[],
  resolveHref: (tabId: string, originalUrl: string) => string | null
): readonly unknown[] {
  return nodes.map((node) => {
    if (!isRecord(node)) return node;
    const next = { ...node };
    for (const name of ['url', 'href']) {
      const url = next[name];
      // A link to another website can have a `tab` of its own.
      if (
        typeof url !== 'string' ||
        /^\s*(?:[a-z][a-z\d+.-]*:|[/\\]{2})/i.test(url)
      ) {
        continue;
      }
      const tabId = parseTabIdFromUrl(url);
      next[name] = (tabId && resolveHref(tabId, url)) ?? url;
    }
    if (Array.isArray(next.children)) {
      next.children = rewriteCrossTabLinksInNodes(next.children, resolveHref);
    }
    return next;
  });
}

/** Build a deterministic relative file path for a tab inside an exported bundle. */
export function buildTabBundlePath(
  extracted: DocumentTabsExtractionResult,
  tabId: string,
  extension: 'html' | 'md'
): string {
  const ancestry = resolveTabAncestry(extracted, tabId);
  const names = (ancestry ?? [tabId]).map((id) => normalizeTabIdSlug(id));
  if (ancestry) names.push('tabs');
  return `${names.reverse().join('/')}.${extension}`;
}

/** Compute relative POSIX path between two bundle paths (e.g. `tabs/a.md` -> `./b.md`). */
export function relativeBundlePath(fromFile: string, toFile: string): string {
  const from = fromFile.split('/').slice(0, -1);
  const to = toFile.split('/');
  const split = from.findIndex(
    (name, index) => index >= to.length - 1 || name !== to[index]
  );
  const shared = split === -1 ? from.length : split;
  const path = [
    ...from.slice(shared).map(() => '..'),
    ...to.slice(shared),
  ].join('/');
  return path.startsWith('.') ? path : `./${path}`;
}

/**
 * Pure-TS Web-Standard (ES2023+DOM, zero Node deps) PKZIP STORE archive builder
 * for multi-tab Markdown/HTML bundles.
 */
export function buildZipArchive(files: readonly TabBundleFile[]): Uint8Array {
  return buildStoredZip(
    files.map(({ content, path }) => {
      const name = cleanPath(path);
      if (!name) throw new Error(`Invalid ZIP entry path "${path}".`);
      return { data: new TextEncoder().encode(content), name };
    })
  );
}
