import {
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type Slice,
} from '../../core';
import { formatDocUrl, parseDocId, parseDocUrl } from '../types';
import { cloneValue } from '../value-utils.internal';
import { copyBlocks, isRootOf } from './body';
import {
  extractTransclusionIdsFromSlice,
  isValidTransclusionRole,
  readTransclusionId,
  resolveNodeConfig,
  toTransclusionRootKey,
  type TransclusionNodeConfig,
} from './keys';

/** Which portals in a pasted slice come from another document. */
export interface NormalizeTransclusionPasteSliceOptions {
  readonly activeDocId?: string;
  readonly config?: TransclusionNodeConfig;
  /** Transclusions that the document does not have yet. */
  readonly missingIds?: ReadonlySet<string>;
}

/** The document that a slice was copied from. */
export interface TransclusionSliceOrigin {
  readonly documentId?: string;
  readonly title?: string;
}

/** Where to find a body that the slice does not carry, and what to put for an empty one. */
export interface UnwrapTransclusionsSliceOptions {
  readonly config?: TransclusionNodeConfig;
  readonly fallbackRoot?: (rootKey: string) => readonly NodeJSON[] | undefined;
  readonly paragraphType?: string;
}

function mapPortals(
  slice: Slice,
  config: TransclusionNodeConfig | undefined,
  change: (portal: ElementNode, id: string) => ElementNode
): Slice {
  let changed = false;
  const mapNodes = (nodes: readonly NodeJSON[]): NodeJSON[] =>
    nodes.map((node) => {
      if (!isElementNode(node)) return node;
      const id = readTransclusionId(node, config);
      if (!id) return { ...node, children: mapNodes(node.children) };
      const next = change(node, id);
      if (next !== node) changed = true;
      return next;
    });
  const children = mapNodes(slice.value.children);
  return changed ? { ...slice, value: { ...slice.value, children } } : slice;
}

/** Marks pasted portals as embeds, and as the source again when they come back to their own document. */
export function normalizeTransclusionPasteSlice(
  slice: Slice,
  options?: NormalizeTransclusionPasteSliceOptions
): Slice {
  return mapPortals(slice, options?.config, (portal, id) => {
    const origin =
      typeof portal.docUrl === 'string' ? parseDocUrl(portal.docUrl)?.id : null;
    if (origin && origin === options?.activeDocId) {
      const { docUrl: _url, sourceTitle: _title, ...rest } = portal;
      return { ...rest, transclusionRole: 'source' };
    }
    return (origin || options?.missingIds?.has(id)) &&
      portal.transclusionRole !== 'embed'
      ? { ...portal, transclusionRole: 'embed' }
      : portal;
  });
}

/** Puts newer bodies in a slice, for the portals it has. */
export function replaceTransclusionSliceRoots(
  slice: Slice,
  bodies: ReadonlyMap<string, readonly NodeJSON[]>,
  config?: TransclusionNodeConfig
): Slice {
  const roots: Record<string, readonly NodeJSON[]> = {};
  for (const id of extractTransclusionIdsFromSlice(slice, config)) {
    const body = bodies.get(id);
    if (body) roots[toTransclusionRootKey(id, config)] = cloneValue(body);
  }
  return Object.keys(roots).length > 0
    ? {
        ...slice,
        value: { ...slice.value, roots: { ...slice.value.roots, ...roots } },
      }
    : slice;
}

/** Records on each copied portal which document it came from, unless it already says. */
export function stampTransclusionSliceOrigin(
  slice: Slice,
  origin: TransclusionSliceOrigin,
  config?: TransclusionNodeConfig
): Slice {
  const docId = parseDocId(origin.documentId);
  if (!docId) return slice;
  const title = origin.title?.trim();
  return mapPortals(slice, config, (portal, id) => {
    const missing = {
      ...(portal.docUrl
        ? {}
        : { docUrl: formatDocUrl({ blockId: id, id: docId }) }),
      ...(portal.sourceTitle || !title ? {} : { sourceTitle: title }),
      ...(isValidTransclusionRole(portal.transclusionRole)
        ? {}
        : { transclusionRole: 'source' }),
    };
    return Object.keys(missing).length > 0 ? { ...portal, ...missing } : portal;
  });
}

/** Puts the bodies of some portals in place of them, in every root, and takes their own roots out of the slice. */
export function unwrapTransclusionsInSlice(
  slice: Slice,
  ids: ReadonlySet<string>,
  options?: UnwrapTransclusionsSliceOptions
): Slice {
  const { config, fallbackRoot } = options ?? {};
  const type =
    options?.paragraphType ?? resolveNodeConfig(config).paragraphType;
  const { roots = {}, ...rest } = slice.value;
  const unwrapped = new Set<string>();
  const kept: Record<string, readonly NodeJSON[]> = {};
  const unwrappedId = (node: NodeJSON | undefined) => {
    const id = readTransclusionId(node, config);
    return id && ids.has(id) ? id : null;
  };
  const read = (name: string) =>
    Object.hasOwn(roots, name) ? roots[name] : undefined;
  /** `inside` names the bodies around the nodes. One that shows itself has no end, so it stops there. */
  const unwrap = (
    nodes: readonly NodeJSON[],
    inside: readonly string[] = []
  ): NodeJSON[] =>
    nodes.flatMap((node): readonly NodeJSON[] => {
      if (!isElementNode(node)) return [node];
      const id = unwrappedId(node);
      if (!id) return [{ ...node, children: unwrap(node.children, inside) }];
      const isOriginal = !unwrapped.has(id);
      unwrapped.add(id);
      const key = toTransclusionRootKey(id, config);
      const body = inside.includes(id)
        ? undefined
        : (read(key) ?? fallbackRoot?.(key));
      if (!body?.length) return [{ children: [{ text: '' }], type }];
      const copy = copyBlocks(
        unwrap(cloneValue(body), [...inside, id]),
        read,
        isOriginal,
        config
      );
      Object.assign(kept, copy.roots);
      return copy.content;
    });
  const children = unwrap(rest.children);
  for (const [name, nodes] of Object.entries(roots)) {
    if (![...ids].some((id) => isRootOf(name, id, config))) {
      kept[name] = unwrap(nodes);
    }
  }
  if (unwrapped.size === 0) return slice;
  return {
    // A body is made of whole blocks, so a side that was a portal is closed now.
    openEnd: unwrappedId(rest.children.at(-1)) ? 0 : slice.openEnd,
    openStart: unwrappedId(rest.children[0]) ? 0 : slice.openStart,
    value: {
      ...rest,
      children,
      ...(Object.keys(kept).length > 0 ? { roots: kept } : {}),
    },
  };
}
