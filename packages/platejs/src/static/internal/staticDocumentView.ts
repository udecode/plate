import {
  deriveDocumentValue,
  MAIN_ROOT_KEY,
  projectEditorView,
  type EditorDocumentValue,
  type Value,
  readAuthoredView,
  readNamedRootChildren,
} from '../../facade';
import type { BasePluginInput, Editor } from '../../lib';
import {
  type StaticPresentationPeers,
  compileStaticPresentationPeers,
} from './staticPresentation';
import {
  inheritStaticViewState,
  sameStaticElementProps,
} from './staticViewState.internal';

type RootReader = Readonly<{
  authored: unknown;
  readOnly: boolean;
  view: Editor;
}>;

type StaticProjectionEntry = Readonly<{
  input: EditorDocumentValue;
  projected: EditorDocumentValue;
  view: Editor;
}>;

type StaticViewBucket = Readonly<{
  byDocument: WeakMap<EditorDocumentValue, Editor>;
  byFirstBlock: WeakMap<object, StaticProjectionEntry[]>;
  byFirstChild: WeakMap<object, StaticProjectionEntry[]>;
  byFragment: WeakMap<Value, Editor>;
  byRoot: Map<string, Editor>;
}>;

export type StaticDocumentViewOptions = Readonly<{
  document?: EditorDocumentValue;
  fragment?: Value;
  inertRemoteMedia?: boolean;
  presentation?: readonly BasePluginInput[];
}>;

const MAX_RECENT_PER_FIRST_BLOCK = 4;
const NO_PEERS = {};

const viewBuckets = new WeakMap<
  object,
  WeakMap<object, { false?: StaticViewBucket; true?: StaticViewBucket }>
>();
const rootReaders = new WeakMap<Editor, Map<string, RootReader>>();
const rootViewBases = new WeakMap<Editor, Editor>();

const getStaticViewBucket = (
  editor: Editor,
  peers: StaticPresentationPeers | undefined,
  inert: boolean
): StaticViewBucket => {
  let byPeers = viewBuckets.get(editor);

  if (!byPeers) {
    byPeers = new WeakMap();
    viewBuckets.set(editor, byPeers);
  }

  const peerKey = peers ?? NO_PEERS;
  let byInert = byPeers.get(peerKey);

  if (!byInert) {
    byInert = {};
    byPeers.set(peerKey, byInert);
  }

  const slot = inert ? 'true' : 'false';
  let bucket = byInert[slot];

  if (!bucket) {
    bucket = {
      byDocument: new WeakMap(),
      byFirstBlock: new WeakMap(),
      byFirstChild: new WeakMap(),
      byFragment: new WeakMap(),
      byRoot: new Map(),
    };
    byInert[slot] = bucket;
  }

  return bucket;
};

const prefixLen = (a: readonly unknown[], b: readonly unknown[]) => {
  let i = 0;

  while (i < a.length && i < b.length && a[i] === b[i]) i += 1;

  return i;
};

type StaticElementRecord = Record<string, unknown> & {
  children: readonly unknown[];
  id?: unknown;
};

const isElementRecord = (value: unknown): value is StaticElementRecord =>
  Boolean(
    value &&
    typeof value === 'object' &&
    !('text' in value) &&
    Array.isArray((value as { children?: unknown }).children)
  );

const containerChildPrefixLen = (left: unknown, right: unknown): number => {
  if (!isElementRecord(left) || !isElementRecord(right)) return 0;
  if (!sameStaticElementProps(left, right)) return 0;

  return prefixLen(left.children, right.children);
};

const sameArrayRefs = (
  left: readonly unknown[],
  right: readonly unknown[]
): boolean => {
  if (left === right) return true;
  if (left.length !== right.length) return false;

  for (let index = 0; index < left.length; index += 1) {
    if (left[index] !== right[index]) return false;
  }

  return true;
};

const sameStaticRoots = (
  left: EditorDocumentValue['roots'],
  right: EditorDocumentValue['roots']
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    const leftNodes = left[key];
    const rightNodes = right[key];

    if (!leftNodes || !rightNodes || !sameArrayRefs(leftNodes, rightNodes)) {
      return false;
    }
  }

  return true;
};

const sameShallowRecord = (
  left: Readonly<Record<string, unknown>> | undefined,
  right: Readonly<Record<string, unknown>> | undefined
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key) || left[key] !== right[key]) return false;
  }

  return true;
};

const sameStaticRecords = (
  left: EditorDocumentValue['records'],
  right: EditorDocumentValue['records']
): boolean => {
  if (left === right) return true;
  if (!left || !right) return false;

  const leftKeys = Object.keys(left);
  const rightKeys = Object.keys(right);

  if (leftKeys.length !== rightKeys.length) return false;

  for (const key of leftKeys) {
    if (!Object.hasOwn(right, key)) return false;
    if (!sameShallowRecord(left[key], right[key])) {
      return false;
    }
  }

  return true;
};

const sameStaticDocumentInput = (
  left: EditorDocumentValue,
  right: EditorDocumentValue
): boolean =>
  left === right ||
  (sameArrayRefs(left.children, right.children) &&
    sameStaticRoots(left.roots, right.roots) &&
    sameStaticRecords(left.records, right.records) &&
    sameShallowRecord(
      (left as Readonly<Record<string, unknown>>).meta as
        | Readonly<Record<string, unknown>>
        | undefined,
      (right as Readonly<Record<string, unknown>>).meta as
        | Readonly<Record<string, unknown>>
        | undefined
    ));

const findExactPreviousProjection = (
  bucket: StaticViewBucket,
  document: EditorDocumentValue
): StaticProjectionEntry | undefined => {
  const firstBlock = document.children[0];

  if (!firstBlock || typeof firstBlock !== 'object') return undefined;

  const candidates = bucket.byFirstBlock.get(firstBlock);

  if (!candidates) return undefined;

  return candidates.find((candidate) =>
    sameStaticDocumentInput(candidate.input, document)
  );
};

const findBestPreviousProjection = (
  bucket: StaticViewBucket,
  document: EditorDocumentValue
): StaticProjectionEntry | undefined => {
  const firstBlock = document.children[0];

  if (!firstBlock || typeof firstBlock !== 'object') return undefined;

  const candidates = bucket.byFirstBlock.get(firstBlock);

  if (candidates && candidates.length > 0) {
    let best = candidates[0];
    let bestPrefix = prefixLen(best.input.children, document.children);

    for (let index = 1; index < candidates.length; index += 1) {
      const candidate = candidates[index];
      const length = prefixLen(candidate.input.children, document.children);

      if (length > bestPrefix) {
        best = candidate;
        bestPrefix = length;
      }
    }

    return best;
  }

  if (!isElementRecord(firstBlock)) return undefined;
  const firstChild = firstBlock.children[0];

  if (!firstChild || typeof firstChild !== 'object') return undefined;
  const childCandidates = bucket.byFirstChild.get(firstChild);

  if (!childCandidates || childCandidates.length === 0) return undefined;

  let best: StaticProjectionEntry | undefined;
  let bestPrefix = 0;

  for (const candidate of childCandidates) {
    const length = containerChildPrefixLen(
      candidate.input.children[0],
      firstBlock
    );

    if (length > bestPrefix) {
      best = candidate;
      bestPrefix = length;
    }
  }

  return best;
};

const pushCandidate = (
  map: WeakMap<object, StaticProjectionEntry[]>,
  key: object,
  entry: StaticProjectionEntry
): void => {
  const existing = map.get(key) ?? [];
  const next = [
    entry,
    ...existing.filter((item) => item.input !== entry.input),
  ].slice(0, MAX_RECENT_PER_FIRST_BLOCK);

  map.set(key, next);
};

const recordProjection = (
  bucket: StaticViewBucket,
  entry: StaticProjectionEntry
): void => {
  const firstBlock = entry.input.children[0];

  if (!firstBlock || typeof firstBlock !== 'object') return;

  pushCandidate(bucket.byFirstBlock, firstBlock, entry);
  if (isElementRecord(firstBlock)) {
    const firstChild = firstBlock.children[0];

    if (firstChild && typeof firstChild === 'object') {
      pushCandidate(bucket.byFirstChild, firstChild, entry);
    }
  }
};

const collectIds = (
  nodes: readonly unknown[],
  out: Set<string>
): Set<string> => {
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || 'text' in node) continue;
    const element = node as { children?: readonly unknown[]; id?: unknown };

    if (typeof element.id === 'string') out.add(element.id);
    if (Array.isArray(element.children)) collectIds(element.children, out);
  }

  return out;
};

const reuseUnchangedPrefix = (
  previousInput: readonly unknown[],
  previousProjected: readonly unknown[],
  nextInput: readonly unknown[],
  usedIds: Set<string>
): readonly unknown[] => {
  let prefix = 0;

  while (
    prefix < previousInput.length &&
    prefix < previousProjected.length &&
    prefix < nextInput.length &&
    previousInput[prefix] === nextInput[prefix]
  ) {
    prefix += 1;
  }
  if (prefix === 0) return nextInput;

  const reused: unknown[] = [];

  for (let index = 0; index < prefix; index += 1) {
    const candidate = previousProjected[index];
    const candidateIds = collectIds([candidate], new Set());
    let collides = false;

    for (const id of candidateIds) {
      if (usedIds.has(id)) {
        collides = true;
        break;
      }
    }
    if (collides) break;
    for (const id of candidateIds) usedIds.add(id);
    reused.push(candidate);
  }

  return reused.length > 0
    ? [...reused, ...nextInput.slice(reused.length)]
    : nextInput;
};

const withReusedStaticBlocks = (
  previous: StaticProjectionEntry | undefined,
  document: EditorDocumentValue
): EditorDocumentValue => {
  if (!previous) return document;

  const usedIds = new Set<string>();
  const mainPrefix = prefixLen(previous.input.children, document.children);
  const prevInBoundary = previous.input.children[mainPrefix];
  const prevProjBoundary = previous.projected.children[mainPrefix];
  const nextInBoundary = document.children[mainPrefix];
  const boundaryChildPrefix =
    isElementRecord(prevProjBoundary) &&
    containerChildPrefixLen(prevInBoundary, nextInBoundary);

  if (
    boundaryChildPrefix &&
    isElementRecord(nextInBoundary) &&
    isElementRecord(prevProjBoundary)
  ) {
    if (typeof nextInBoundary.id === 'string') usedIds.add(nextInBoundary.id);
    collectIds(nextInBoundary.children.slice(boundaryChildPrefix), usedIds);
    collectIds(document.children.slice(mainPrefix + 1), usedIds);
  } else {
    collectIds(document.children.slice(mainPrefix), usedIds);
  }

  const nextRoots = document.roots ?? {};

  for (const [root, nodes] of Object.entries(nextRoots)) {
    const prevIn = readNamedRootChildren(previous.input.roots, root);
    const pLen = prevIn ? prefixLen(prevIn, nodes) : 0;

    collectIds(nodes.slice(pLen), usedIds);
  }

  let children = reuseUnchangedPrefix(
    previous.input.children,
    previous.projected.children,
    document.children,
    usedIds
  );

  if (
    boundaryChildPrefix &&
    isElementRecord(prevInBoundary) &&
    isElementRecord(prevProjBoundary) &&
    isElementRecord(nextInBoundary)
  ) {
    const reusedBoundaryChildren = reuseUnchangedPrefix(
      prevInBoundary.children,
      prevProjBoundary.children,
      nextInBoundary.children,
      usedIds
    );

    if (reusedBoundaryChildren !== nextInBoundary.children) {
      const reusedId =
        nextInBoundary.id === undefined &&
        typeof prevProjBoundary.id === 'string' &&
        !usedIds.has(prevProjBoundary.id)
          ? prevProjBoundary.id
          : undefined;

      if (reusedId) usedIds.add(reusedId);

      const nextChildren = [...children];

      nextChildren[mainPrefix] = {
        ...nextInBoundary,
        ...(reusedId ? { id: reusedId } : {}),
        children: reusedBoundaryChildren,
      };
      children = nextChildren;
    }
  }
  let rootsChanged = false;
  const roots = document.roots
    ? Object.fromEntries(
        Object.entries(document.roots).map(([root, nodes]) => {
          const prevIn = readNamedRootChildren(previous.input.roots, root);
          const prevProj = readNamedRootChildren(
            previous.projected.roots,
            root
          );
          const next =
            prevIn && prevProj
              ? reuseUnchangedPrefix(prevIn, prevProj, nodes, usedIds)
              : nodes;

          if (next !== nodes) rootsChanged = true;

          return [root, next];
        })
      )
    : undefined;

  if (children === document.children && !rootsChanged) return document;

  return deriveDocumentValue(document, {
    children: children as EditorDocumentValue['children'],
    ...(roots ? { roots: roots as EditorDocumentValue['roots'] } : {}),
  });
};

const attachStaticViewMetadata = (
  source: Editor,
  view: Editor,
  peers: StaticPresentationPeers | undefined,
  inert: boolean
): void => {
  const overrides =
    peers !== undefined || inert
      ? {
          ...(peers !== undefined
            ? { presentation: { missing: new Map(), peers } }
            : {}),
          ...(inert ? { inertRemoteMedia: true } : {}),
        }
      : undefined;

  inheritStaticViewState(source, view, overrides);
};

/**
 * The read-only view that renders `document` or `fragment` through `editor`'s
 * plugins with optional `presentation` peers and `inertRemoteMedia` mode; when
 * none are supplied, returns `editor` unchanged.
 */
export const getStaticDocumentView = (
  editor: Editor,
  options: StaticDocumentViewOptions = {}
): Editor => {
  const { document, fragment, inertRemoteMedia, presentation } = options;

  if (document !== undefined && fragment !== undefined) {
    throw new TypeError(
      'EditorStatic cannot accept both "document" and "fragment".'
    );
  }

  const peers =
    presentation !== undefined
      ? compileStaticPresentationPeers(presentation)
      : undefined;
  const inert = Boolean(inertRemoteMedia);

  if (
    document === undefined &&
    fragment === undefined &&
    peers === undefined &&
    !inert
  ) {
    return editor;
  }

  const bucket = getStaticViewBucket(editor, peers, inert);

  if (fragment !== undefined) {
    const inputDocument: EditorDocumentValue = { children: fragment };
    let view = bucket.byFragment.get(fragment);

    if (!view) {
      const exact = findExactPreviousProjection(bucket, inputDocument);

      if (exact) {
        ({ view } = exact);
      } else {
        const reused = withReusedStaticBlocks(
          findBestPreviousProjection(bucket, inputDocument),
          inputDocument
        );

        view = projectEditorView(editor, { fragment: reused.children });
        attachStaticViewMetadata(editor, view, peers, inert);
      }
      bucket.byFragment.set(fragment, view);
    }
    recordProjection(bucket, {
      input: inputDocument,
      projected: view.read.value(),
      view,
    });

    return view;
  }

  if (document !== undefined) {
    let view = bucket.byDocument.get(document);

    if (!view) {
      const exact = findExactPreviousProjection(bucket, document);

      if (exact) {
        ({ view } = exact);
      } else {
        view = projectEditorView(editor, {
          document: withReusedStaticBlocks(
            findBestPreviousProjection(bucket, document),
            document
          ),
        });
        attachStaticViewMetadata(editor, view, peers, inert);
      }
      bucket.byDocument.set(document, view);
    }
    recordProjection(bucket, {
      input: document,
      projected: view.read.value(),
      view,
    });

    return view;
  }

  const root = editor.read.view.root();
  const rootKey = root ?? MAIN_ROOT_KEY;
  let view = bucket.byRoot.get(rootKey);

  if (!view) {
    view = projectEditorView(
      editor,
      root && root !== MAIN_ROOT_KEY ? { root } : {}
    );
    attachStaticViewMetadata(editor, view, peers, inert);
    bucket.byRoot.set(rootKey, view);
  }

  return view;
};

/**
 * The reader of content root `root` of what `reader` renders. Readers of the
 * same rendered document share one view per root, at any nesting depth, until
 * the rendering view's authored mode or read-only state changes.
 */
export const getStaticRootView = (reader: Editor, root: string): Editor => {
  const base = rootViewBases.get(reader) ?? reader;
  const authored = readAuthoredView(base);
  const readOnly = base.read.view.isReadOnly();
  let byRoot = rootReaders.get(base);

  if (!byRoot) {
    byRoot = new Map();
    rootReaders.set(base, byRoot);
  }

  const cached = byRoot.get(root);

  if (cached && cached.authored === authored && cached.readOnly === readOnly) {
    return cached.view;
  }

  const view = projectEditorView(base, { root });

  inheritStaticViewState(base, view);
  byRoot.set(root, { authored, readOnly, view });
  rootViewBases.set(view, base);

  return view;
};
