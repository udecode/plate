import { clsx } from 'clsx';
import React from 'react';

import {
  type Descendant,
  type EditorDocumentValue,
  type Element,
  type NodeEntry,
  type Path,
  type Text,
  type Value,
  ElementApi,
  NodeApi,
  PathApi,
  PointApi,
  RangeApi,
  TextApi,
  MAIN_ROOT_KEY,
  getCompiledEditorSchema,
  getInternalEditorRuntimeOwner,
  getReaderRange,
  withDocumentViewRead,
} from '../../facade';
import { getOptionalAuthoredRead } from '../../internal/authored/optionalAuthored.internal';
import { mergePlateRenderedAttributes } from '../../internal/mergePlateRenderedAttributes';
import {
  getCompiledPlatePluginByType,
  getPlateRuntime,
} from '../../internal/plugin/compilePlateModel';
import { getPlateDecorationSources } from '../../internal/plugin/getPlateDecorationSources';
import { getStaticReuseKeyReader } from '../../internal/plugin/staticReuseKey.internal';
import type { BasePluginInput, Editor, RenderElementSlots } from '../../lib';
import type { RenderElementProps } from '../../lib/types/RenderElementProps';
import type {
  BlockReplaceDecoration,
  BlockWidgetDecoration,
  DecorationAttributes,
  DecorationBlockTag,
  InlineWidgetDecoration,
  MarkDecoration,
  ReactDecoration,
  ReactDecorationSource,
} from '../internal/plite-react';
import {
  getStaticDocumentView,
  getStaticRootView,
} from '../internal/staticDocumentView';
import { readStaticPendingMediaAttributes } from '../internal/staticPendingMedia.internal';
import { getStaticPresentationPeers } from '../internal/staticPresentation';
import {
  isSameStaticViewState,
  sameStaticElementProps,
} from '../internal/staticViewState.internal';
import { pipeRenderElementStatic } from '../pipeRenderElementStatic.internal';
import {
  pipeRenderLeafStatic,
  pipeRenderTextStatic,
} from '../pluginRenderMarkStatic.internal';

type StaticDecoration = ReactDecoration;
type StaticDecorationSource = ReactDecorationSource;

const EMPTY_DECORATIONS: readonly StaticDecoration[] = [];
const EMPTY_PATH: Path = [];
const EMPTY_ROOT_STACK: readonly string[] = [];
const VALID_STATIC_BLOCK_TAGS: ReadonlySet<DecorationBlockTag> = new Set([
  'div',
  'li',
  'span',
  'tr',
]);
const RESERVED_STATIC_DECORATION_ATTRIBUTES: ReadonlySet<string> = new Set([
  'contenteditable',
  'data-editor-decoration-anchor',
  'data-editor-decoration-block',
  'data-editor-decoration-key',
  'data-editor-decoration-offset',
  'data-editor-decoration-replace',
  'data-editor-decoration-side',
  'data-editor-decoration-widget',
  'data-editor-leaf',
  'data-editor-leaf-end',
  'data-editor-leaf-start',
  'data-editor-length',
  'data-editor-node',
  'data-editor-node-key',
  'data-editor-path',
  'data-editor-prevent-deserialization',
  'data-editor-replace-end',
  'data-editor-replace-start',
  'data-editor-root-chrome-ignore',
  'data-editor-string',
  'data-editor-text-flow',
  'data-editor-zero-width',
]);

const sanitizeStaticDecorationAttributes = (
  attributes: DecorationAttributes | undefined
): DecorationAttributes | undefined => {
  if (!attributes) return undefined;

  let filtered: Record<string, unknown> | undefined;

  for (const name of Object.keys(attributes)) {
    if (RESERVED_STATIC_DECORATION_ATTRIBUTES.has(name.toLowerCase())) {
      filtered ??= {};
      continue;
    }
    if (filtered) {
      filtered[name] = (attributes as Record<string, unknown>)[name];
    }
  }
  if (!filtered) return attributes;
  for (const name of Object.keys(attributes)) {
    if (!RESERVED_STATIC_DECORATION_ATTRIBUTES.has(name.toLowerCase())) {
      filtered[name] = (attributes as Record<string, unknown>)[name];
    }
  }

  return filtered as DecorationAttributes;
};

function StaticDecorationRenderer({
  render,
}: {
  render: () => React.ReactNode;
}) {
  return <>{render()}</>;
}

const compareStaticBlockWidgets = (
  left: { order: number; widget: BlockWidgetDecoration<React.ReactNode> },
  right: { order: number; widget: BlockWidgetDecoration<React.ReactNode> }
) =>
  (left.widget.side ?? 1) - (right.widget.side ?? 1) ||
  left.order - right.order ||
  left.widget.key.localeCompare(right.widget.key);

const countStaticTextNodes = (nodes: readonly Descendant[]): number => {
  let count = 0;

  for (const node of nodes) {
    if (TextApi.isText(node)) {
      count += 1;
    } else if (ElementApi.isElement(node)) {
      count += countStaticTextNodes(node.children);
    }
  }

  return count;
};

const arbitrateStaticInlineReplaces = (
  lists: ReadonlyArray<readonly StaticDecoration[]>
): Set<StaticDecoration> | null => {
  const candidates: Array<{
    decoration: Extract<StaticDecoration, { kind: 'replace' }>;
    end: ReturnType<typeof RangeApi.edges>[1];
    order: number;
    start: ReturnType<typeof RangeApi.edges>[0];
  }> = [];
  let order = 0;

  for (const list of lists) {
    for (const decoration of list) {
      if (decoration.kind !== 'replace' || decoration.block) continue;
      const [start, end] = RangeApi.edges(decoration.range);

      if (PointApi.compare(end, start) <= 0) continue;
      candidates.push({ decoration, end, order, start });
      order += 1;
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((left, right) => {
    const startDiff = PointApi.compare(left.start, right.start);

    if (startDiff !== 0) return startDiff;
    const endDiff = PointApi.compare(right.end, left.end);

    if (endDiff !== 0) return endDiff;
    if (left.order !== right.order) return left.order - right.order;

    return left.decoration.key.localeCompare(right.decoration.key);
  });

  const accepted = new Set<StaticDecoration>();
  let maxAcceptedEnd: ReturnType<typeof RangeApi.edges>[1] | null = null;

  for (const candidate of candidates) {
    if (
      maxAcceptedEnd !== null &&
      PointApi.compare(candidate.start, maxAcceptedEnd) < 0
    ) {
      continue;
    }
    accepted.add(candidate.decoration);
    maxAcceptedEnd = candidate.end;
  }

  return accepted;
};

type StaticDecorationSlice = Readonly<{
  attributes: DecorationAttributes;
  end: number;
  key: string;
  start: number;
}>;

type StaticInlineReplaceSlice = Readonly<{
  attributes?: DecorationAttributes;
  end: number;
  isContinuation: boolean;
  key: string;
  render?: () => React.ReactNode;
  start: number;
}>;

const areStaticAttributesEqual = (
  left: DecorationAttributes | undefined,
  right: DecorationAttributes | undefined
) => left === right || JSON.stringify(left) === JSON.stringify(right);

const areStaticDecorationsEqual = (
  left: readonly StaticDecoration[],
  right: readonly StaticDecoration[]
) =>
  left === right ||
  (left.length === right.length &&
    left.every((decoration, index) => {
      const other = right[index];

      if (!other || decoration.key !== other.key) return false;
      const leftKind = decoration.kind ?? 'mark';
      const rightKind = other.kind ?? 'mark';

      if (leftKind !== rightKind) return false;

      if (leftKind === 'mark') {
        const l = decoration as MarkDecoration;
        const r = other as MarkDecoration;

        return (
          RangeApi.equals(l.range, r.range) &&
          areStaticAttributesEqual(l.attributes, r.attributes)
        );
      }

      if (leftKind === 'widget') {
        const l = decoration as Extract<StaticDecoration, { kind: 'widget' }>;
        const r = other as Extract<StaticDecoration, { kind: 'widget' }>;

        if (Boolean(l.block) !== Boolean(r.block)) return false;
        if ((l.side ?? 1) !== (r.side ?? 1)) return false;
        if (!areStaticAttributesEqual(l.attributes, r.attributes)) return false;
        const sameRender =
          l.value !== undefined || r.value !== undefined
            ? Object.is(l.value, r.value)
            : Object.is(l.render, r.render);

        if (!sameRender) return false;
        if (l.block && r.block) {
          return (
            PathApi.equals(l.at, r.at) && (l.as ?? 'div') === (r.as ?? 'div')
          );
        }
        if (!l.block && !r.block) {
          return PointApi.equals(l.at, r.at);
        }

        return false;
      }

      if (leftKind === 'replace') {
        const l = decoration as Extract<StaticDecoration, { kind: 'replace' }>;
        const r = other as Extract<StaticDecoration, { kind: 'replace' }>;

        if (Boolean(l.block) !== Boolean(r.block)) return false;
        if (!areStaticAttributesEqual(l.attributes, r.attributes)) return false;
        const sameRender =
          l.value !== undefined || r.value !== undefined
            ? Object.is(l.value, r.value)
            : Object.is(l.render, r.render);

        if (!sameRender) return false;
        if (l.block && r.block) {
          return (
            PathApi.equals(l.from, r.from) &&
            PathApi.equals(l.to ?? l.from, r.to ?? r.from) &&
            (l.as ?? 'div') === (r.as ?? 'div')
          );
        }
        if (!l.block && !r.block) {
          return RangeApi.equals(l.range, r.range);
        }

        return false;
      }

      return true;
    }));

const readSchema = (editor: Editor) => editor.read((state) => state.schema);

type ContentRootInput = Readonly<{
  nodes: readonly Descendant[];
  root: string;
}>;

type BlockInputs = Readonly<{
  authoredKey: string;
  contentRoots: readonly ContentRootInput[];
  decorations: readonly StaticDecoration[];
  documentKeys: readonly string[];
  readsDocument: boolean;
}>;

const EMPTY_DOCUMENT_KEYS: readonly string[] = Object.freeze([]);

const EMPTY_BLOCK_INPUTS: BlockInputs = Object.freeze({
  authoredKey: '',
  contentRoots: Object.freeze([]),
  decorations: EMPTY_DECORATIONS,
  documentKeys: EMPTY_DOCUMENT_KEYS,
  readsDocument: false,
});

const blockInputEqualities = new WeakMap<
  BlockInputs,
  WeakMap<BlockInputs, boolean>
>();

const areBlockInputsEqual = (left: BlockInputs, right: BlockInputs) => {
  if (left === right) return true;

  let equalities = blockInputEqualities.get(left);

  if (!equalities) {
    equalities = new WeakMap();
    blockInputEqualities.set(left, equalities);
  }

  let equal = equalities.get(right);

  if (equal === undefined) {
    equal =
      left.authoredKey === right.authoredKey &&
      left.readsDocument === right.readsDocument &&
      left.documentKeys.length === right.documentKeys.length &&
      left.documentKeys.every(
        (key, index) => key === right.documentKeys[index]
      ) &&
      left.contentRoots.length === right.contentRoots.length &&
      left.contentRoots.every(
        ({ nodes, root }, index) =>
          nodes === right.contentRoots[index]?.nodes &&
          root === right.contentRoots[index]?.root
      ) &&
      areStaticDecorationsEqual(left.decorations, right.decorations);
    equalities.set(right, equal);
  }

  return equal;
};

/**
 * Read a source's decorations for an entry of `reader`, whose root is `root`.
 * Output is relative to its reader: a range naming another root, or two
 * roots, cannot paint here.
 */
const matchesStaticRoot = (
  decorationRoot: string | undefined,
  readerRoot: string
) => decorationRoot === undefined || decorationRoot === readerRoot;

const readDecorations = (
  source: StaticDecorationSource,
  reader: Editor,
  root: string,
  entry: NodeEntry
): readonly StaticDecoration[] => {
  const output = source.read({ editor: reader, entry });
  let admitted: StaticDecoration[] | undefined;

  output.forEach((decoration, index) => {
    const kind = decoration.kind ?? 'mark';

    if (kind === 'atomic') {
      admitted ??= output.slice(0, index);
      return;
    }

    if (kind === 'mark') {
      const mark = decoration as MarkDecoration;
      const range = getReaderRange(mark.range, root);

      if (range === mark.range) {
        admitted?.push(mark);
        return;
      }
      admitted ??= output.slice(0, index);
      if (range) admitted.push({ ...mark, range });
      return;
    }

    if (kind === 'widget') {
      const widget = decoration as Extract<
        StaticDecoration,
        { kind: 'widget' }
      >;

      if (widget.block) {
        if (matchesStaticRoot(widget.root, root)) {
          admitted?.push(widget);
        } else {
          admitted ??= output.slice(0, index);
        }
        return;
      }

      if (matchesStaticRoot(widget.at.root, root)) {
        if (widget.at.root === undefined) {
          admitted?.push(widget);
        } else {
          admitted ??= output.slice(0, index);
          admitted.push({
            ...widget,
            at: { offset: widget.at.offset, path: widget.at.path },
          });
        }
      } else {
        admitted ??= output.slice(0, index);
      }
      return;
    }

    if (kind === 'replace') {
      const rep = decoration as Extract<StaticDecoration, { kind: 'replace' }>;

      if (rep.block) {
        if (matchesStaticRoot(rep.root, root)) {
          admitted?.push(rep);
        } else {
          admitted ??= output.slice(0, index);
        }
        return;
      }

      const range = getReaderRange(rep.range, root);

      if (range === rep.range) {
        admitted?.push(rep);
        return;
      }
      admitted ??= output.slice(0, index);
      if (range) admitted.push({ ...rep, range });
    }
  });

  return admitted ?? output;
};

/**
 * Read what a block renders beyond its own nodes: every source's decorations
 * over its subtree, the content roots owned anywhere inside it with their
 * decorations, and whether an element in them reads the document. A reused
 * block skips all of it, so all of it is the block's memo input.
 */
const readBlockInputs = (
  sources: readonly StaticDecorationSource[],
  editor: Editor,
  root: string,
  schema: ReturnType<typeof readSchema>,
  block: Element,
  path: Path,
  own: readonly StaticDecoration[]
): BlockInputs => {
  const decorations: StaticDecoration[] = [...own];
  const contentRoots: ContentRootInput[] = [];
  const documentKeys: string[] = [];
  const authored = getOptionalAuthoredRead(editor);
  const authoredParts: string[] = [];
  let readsDocument = readsDocumentWithin(editor, block);

  if (authored) {
    const groups = authored.groups({ at: path });
    if (groups.length > 0) {
      authoredParts.push(
        groups.map((group) => `${group.id}:${group.revision}`).join(',')
      );
    }
  }
  const collectDocumentKey = (
    reader: Editor,
    readerRoot: string,
    element: Element,
    nodePath: Path
  ) => {
    if (pluginReadsDocument(reader, element.type)) return;

    const readKey = getEffectiveStaticReuseKeyReader(reader, element.type);

    if (!readKey) return;

    const key = withDocumentViewRead(reader, () =>
      readKey({ editor: reader, element, path: nodePath })
    );

    if (key !== undefined) {
      documentKeys.push(`${readerRoot}:${nodePath.join(',')}:${key}`);
    }
  };
  const visitContentRoots = (reader: Editor, element: Element) => {
    for (const contentRoot of Object.values(
      schema.getElementContentRoots(element)
    )) {
      const rootReader = getStaticRootView(reader, contentRoot);
      const nodes = rootReader.read.children();

      contentRoots.push({ nodes, root: contentRoot });
      nodes.forEach((node, index) => {
        if (
          ElementApi.isElement(node) &&
          readsDocumentWithin(rootReader, node)
        ) {
          readsDocument = true;
        }
        if (authored) {
          const groups =
            getOptionalAuthoredRead(rootReader)?.groups({ at: [index] }) ?? [];
          if (groups.length > 0) {
            authoredParts.push(
              `${contentRoot}:${index}:${groups.map((group) => `${group.id}:${group.revision}`).join(',')}`
            );
          }
        }
        visit(
          rootReader,
          contentRoot,
          node,
          [index],
          !readsDocument &&
            ElementApi.isElement(node) &&
            hasStaticReuseKeyWithin(rootReader, node)
        );
      });
    }
  };
  const visit = (
    reader: Editor,
    readerRoot: string,
    node: Descendant,
    nodePath: Path,
    collectKeys: boolean
  ) => {
    for (const source of sources) {
      decorations.push(
        ...readDecorations(source, reader, readerRoot, [node, nodePath])
      );
    }
    if (ElementApi.isElement(node)) {
      if (collectKeys && !readsDocument) {
        collectDocumentKey(reader, readerRoot, node, nodePath);
      }
      visitContentRoots(reader, node);
      const childCollectKeys =
        collectKeys && !readsDocument && hasStaticReuseKeyWithin(reader, node);

      node.children.forEach((child, index) =>
        visit(
          reader,
          readerRoot,
          child,
          [...nodePath, index],
          childCollectKeys &&
            ElementApi.isElement(child) &&
            hasStaticReuseKeyWithin(reader, child)
        )
      );
    }
  };

  const blockHasReuseKeys =
    !readsDocument && hasStaticReuseKeyWithin(editor, block);

  if (blockHasReuseKeys) {
    collectDocumentKey(editor, root, block, path);
  }
  visitContentRoots(editor, block);
  block.children.forEach((child, index) =>
    visit(
      editor,
      root,
      child,
      [...path, index],
      blockHasReuseKeys &&
        ElementApi.isElement(child) &&
        hasStaticReuseKeyWithin(editor, child)
    )
  );

  const effectiveDocumentKeys =
    readsDocument || documentKeys.length === 0
      ? EMPTY_DOCUMENT_KEYS
      : documentKeys;
  const authoredKey = authoredParts.join('|');

  if (
    contentRoots.length === 0 &&
    decorations.length === 0 &&
    effectiveDocumentKeys.length === 0 &&
    !readsDocument &&
    authoredKey === ''
  ) {
    return EMPTY_BLOCK_INPUTS;
  }

  return {
    authoredKey,
    contentRoots,
    decorations: decorations.length === 0 ? EMPTY_DECORATIONS : decorations,
    documentKeys: effectiveDocumentKeys,
    readsDocument,
  };
};

// A range paints only its part on this leaf: another leaf's range, or the
// rest of a range spanning several leaves, paints nothing here.
const getStaticDecorationSlices = (
  text: Text,
  path: Path,
  decorations: readonly StaticDecoration[]
): readonly StaticDecorationSlice[] => {
  const leaf = {
    anchor: { offset: 0, path },
    focus: { offset: text.text.length, path },
  };

  return decorations.flatMap((decoration) => {
    if (decoration.kind && decoration.kind !== 'mark') return [];
    const { attributes, key, range } = decoration;
    const slice = RangeApi.intersection(range, leaf);

    if (!slice) return [];

    const [start, end] = RangeApi.edges(slice);

    return [{ attributes, end: end.offset, key, start: start.offset }];
  });
};

const getStaticInlineReplaceSlices = (
  text: Text,
  path: Path,
  decorations: readonly StaticDecoration[]
): readonly StaticInlineReplaceSlice[] => {
  const leaf = {
    anchor: { offset: 0, path },
    focus: { offset: text.text.length, path },
  };
  const accepted: StaticInlineReplaceSlice[] = [];

  for (const decoration of decorations) {
    if (decoration.kind !== 'replace' || decoration.block) continue;
    const slice = RangeApi.intersection(decoration.range, leaf);

    if (!slice) continue;
    const [start, end] = RangeApi.edges(slice);

    if (end.offset <= start.offset) continue;
    if (
      accepted.some(
        (existing) => start.offset < existing.end && end.offset > existing.start
      )
    ) {
      continue;
    }
    const [origStart] = RangeApi.edges(decoration.range);

    accepted.push({
      attributes: decoration.attributes,
      end: end.offset,
      isContinuation: !PathApi.equals(origStart.path, path),
      key: decoration.key,
      render: decoration.render,
      start: start.offset,
    });
  }

  return accepted.sort((left, right) => left.start - right.start);
};

const getStaticInlineWidgets = (
  text: Text,
  path: Path,
  decorations: readonly StaticDecoration[],
  replaces: readonly StaticInlineReplaceSlice[]
): ReadonlyArray<InlineWidgetDecoration<React.ReactNode>> => {
  const widgets: Array<{
    index: number;
    widget: InlineWidgetDecoration<React.ReactNode>;
  }> = [];

  decorations.forEach((decoration, index) => {
    if (decoration.kind !== 'widget' || decoration.block) return;
    if (!PathApi.equals(decoration.at.path, path)) return;
    const { offset } = decoration.at;

    if (offset < 0 || offset > text.text.length) return;
    if (replaces.some((rep) => offset > rep.start && offset < rep.end)) return;
    widgets.push({ index, widget: decoration });
  });

  widgets.sort(
    (left, right) =>
      left.widget.at.offset - right.widget.at.offset ||
      (left.widget.side ?? 1) - (right.widget.side ?? 1) ||
      left.index - right.index
  );

  return widgets.map(({ widget }) => widget);
};

const splitStaticText = (
  text: Text,
  path: Path,
  decorations: readonly StaticDecoration[],
  replaces: readonly StaticInlineReplaceSlice[],
  widgets: ReadonlyArray<InlineWidgetDecoration<React.ReactNode>>
) => {
  const slices = getStaticDecorationSlices(text, path, decorations);

  if (text.text.length === 0) {
    return [{ decorations: [], end: 0, replace: null, start: 0, text: '' }];
  }

  const boundaries = new Set<number>([0, text.text.length]);

  slices.forEach(({ end, start }) => {
    boundaries.add(start);
    boundaries.add(end);
  });
  replaces.forEach(({ end, start }) => {
    boundaries.add(start);
    boundaries.add(end);
  });
  widgets.forEach(({ at }) => {
    boundaries.add(at.offset);
  });
  const sorted = [...boundaries].sort((left, right) => left - right);

  return sorted.slice(0, -1).flatMap((start, index) => {
    const end = sorted[index + 1];

    if (start === end) return [];
    const replace =
      replaces.find((rep) => rep.start <= start && rep.end >= end) ?? null;

    if (replace && start > replace.start) return [];

    return [
      {
        decorations: replace
          ? []
          : slices.filter(
              (decoration) => decoration.start < end && decoration.end > start
            ),
        end: replace ? replace.end : end,
        replace,
        start,
        text: replace ? '' : text.text.slice(start, end),
      },
    ];
  });
};

const needsJsonRootAttribute = (root: string): boolean => {
  for (let index = 0; index < root.length; index += 1) {
    const code = root.charCodeAt(index);

    if (code === 0 || code === 13 || (code >= 0xd8_00 && code <= 0xdf_ff)) {
      return true;
    }
  }

  return false;
};

const staticRootAttributes = (root: string) =>
  needsJsonRootAttribute(root)
    ? {
        'data-editor-root': root,
        'data-editor-root-json': JSON.stringify(root),
      }
    : { 'data-editor-root': root };

function BaseElementStatic({
  block,
  sources,
  decorations,
  documentNodes,
  editor,
  element,
  path,
  rootNodes,
  rootStack,
}: {
  block: BlockInputs;
  sources: readonly StaticDecorationSource[];
  decorations: readonly StaticDecoration[];
  documentNodes: readonly Descendant[];
  editor: Editor;
  element: Element;
  path: Path;
  rootNodes: readonly Descendant[];
  rootStack: readonly string[];
  style?: React.CSSProperties;
}) {
  const renderElement = pipeRenderElementStatic(editor);
  const schema = readSchema(editor);

  const pendingMediaAttributes = readStaticPendingMediaAttributes(
    editor,
    element
  );
  const attributes: RenderElementProps['attributes'] = {
    'data-editor-node': 'element',
    'data-editor-path': path.join(','),
    ...staticRootAttributes(rootStack.at(-1) ?? MAIN_ROOT_KEY),
    ...pendingMediaAttributes,
  };

  const renderChildren = (range: { from?: number; to?: number } = {}) => (
    <Children
      block={block}
      sources={sources}
      decorations={decorations}
      documentNodes={documentNodes}
      editor={editor}
      from={range.from}
      nodes={element.children}
      parentPath={path}
      rootNodes={rootNodes}
      rootStack={rootStack}
      to={range.to ?? range.from}
    />
  );
  let children: React.ReactNode = renderChildren();

  const slots = {
    children: renderChildren,
    contentBoundary: ({ children: boundaryChildren, scope }) =>
      boundaryChildren ??
      (scope.type === 'self'
        ? renderChildren()
        : renderChildren({ from: scope.from, to: scope.to })),
    contentRoot: (slot) => {
      const root = schema.getElementContentRoots(element)[slot];

      if (!root) {
        throw new Error(
          `Element "${element.type}" does not own content root slot "${slot}".`
        );
      }
      if (rootStack.includes(root)) {
        throw new Error(
          `Content root "${root}" cannot recursively render itself.`
        );
      }

      const rootEditor = getStaticRootView(editor, root);
      const nodes = rootEditor.read.children();

      return (
        <Children
          sources={sources}
          decorations={[]}
          documentNodes={documentNodes}
          editor={rootEditor}
          nodes={nodes}
          rootNodes={nodes}
          rootStack={[...rootStack, root]}
        />
      );
    },
    externalText: ({ fallback }) => {
      const fallbackChildren = renderChildren();

      return fallback ? fallback(fallbackChildren) : fallbackChildren;
    },
  } satisfies RenderElementSlots;

  if (schema.isVoid(element)) {
    attributes['data-editor-void'] = true;
    children = (
      <span
        style={{
          color: 'transparent',
          height: '0',
          position: 'absolute',
        }}
        data-editor-spacer
      >
        {renderChildren()}
      </span>
    );
  }
  if (schema.isInline(element)) {
    attributes['data-editor-inline'] = true;
  }

  return (
    <>
      {withDocumentViewRead(editor, () =>
        renderElement?.({
          attributes,
          children,
          element,
          path,
          slots,
        })
      )}
    </>
  );
}

const unchangedBlockCounts = new WeakMap<
  readonly Descendant[],
  WeakMap<readonly Descendant[], number>
>();

/** Count the leading blocks two renders share by identity. */
const countUnchangedBlocks = (
  previous: readonly Descendant[],
  next: readonly Descendant[]
) => {
  let counts = unchangedBlockCounts.get(previous);

  if (!counts) {
    counts = new WeakMap();
    unchangedBlockCounts.set(previous, counts);
  }

  let count = counts.get(next);

  if (count === undefined) {
    count = 0;
    while (
      count < previous.length &&
      count < next.length &&
      previous[count] === next[count]
    ) {
      count += 1;
    }
    counts.set(next, count);
  }

  return count;
};

const NO_PEERS = {};

const pluginReadsDocument = (editor: Editor, type: string): boolean => {
  const plugin = getCompiledPlatePluginByType(editor, type);

  if (!plugin) return false;
  if (plugin.render.readsDocument === true) return true;

  return (
    getStaticPresentationPeers(editor)?.[plugin.name]?.render.readsDocument ===
    true
  );
};

const getEffectiveStaticReuseKeyReader = (editor: Editor, type: string) => {
  const plugin = getCompiledPlatePluginByType(editor, type);

  if (!plugin) return undefined;

  const peer = getStaticPresentationPeers(editor)?.[plugin.name];

  return getStaticReuseKeyReader(peer) ?? getStaticReuseKeyReader(plugin);
};

// Another document of the same editor reuses a block while it and every block
// before it are unchanged: renderers may read earlier blocks (list numbers) or
// their own block (table borders). Elements that read later content declare
// `render.readsDocument` and render again on any change.
const documentReaders = new WeakMap<
  object,
  WeakMap<object, WeakMap<Element, boolean>>
>();
const staticReuseKeyReaders = new WeakMap<
  object,
  WeakMap<object, WeakMap<Element, boolean>>
>();

const getPeerFlagCache = (
  cache: WeakMap<object, WeakMap<object, WeakMap<Element, boolean>>>,
  editor: Editor
): WeakMap<Element, boolean> => {
  const runtime = getPlateRuntime(editor);
  let byPeers = cache.get(runtime);

  if (!byPeers) {
    byPeers = new WeakMap();
    cache.set(runtime, byPeers);
  }

  const peerKey = getStaticPresentationPeers(editor) ?? NO_PEERS;
  let readers = byPeers.get(peerKey);

  if (!readers) {
    readers = new WeakMap();
    byPeers.set(peerKey, readers);
  }

  return readers;
};

// A reused element skips its whole subtree, so it reads the document when it
// or any element inside it declares `render.readsDocument` (such as a table of
// contents inside a table cell). Cached per block, published plugins, and peers.
const readsDocumentWithin = (editor: Editor, element: Element): boolean => {
  const readers = getPeerFlagCache(documentReaders, editor);
  let reads = readers.get(element);

  if (reads === undefined) {
    reads =
      pluginReadsDocument(editor, element.type) ||
      element.children.some(
        (child) =>
          ElementApi.isElement(child) && readsDocumentWithin(editor, child)
      );
    readers.set(element, reads);
  }

  return reads;
};

const hasStaticReuseKeyWithin = (editor: Editor, element: Element): boolean => {
  const readers = getPeerFlagCache(staticReuseKeyReaders, editor);
  let hasKey = readers.get(element);

  if (hasKey === undefined) {
    hasKey =
      getEffectiveStaticReuseKeyReader(editor, element.type) !== undefined ||
      element.children.some(
        (child) =>
          ElementApi.isElement(child) && hasStaticReuseKeyWithin(editor, child)
      );
    readers.set(element, hasKey);
  }

  return hasKey;
};

const gridWidths = new WeakMap<Element, number>();

type CompiledSchema = ReturnType<typeof getCompiledEditorSchema>;

const getGridSpanKey = (
  compiledSchema: CompiledSchema,
  type: string,
  axis: 'columnSpan' | 'rowSpan'
): string | undefined => {
  const structure = compiledSchema.elements.byType.get(type)?.structure;

  if (structure?.kind !== 'grid' || structure.role !== 'cell') return undefined;

  const handle = structure[axis];

  return typeof handle === 'string' ? handle : handle?.key;
};

const getGridWidth = (
  compiledSchema: CompiledSchema,
  container: Element
): number => {
  let width = gridWidths.get(container);

  if (width === undefined) {
    width = 0;
    for (const row of container.children) {
      if (!ElementApi.isElement(row)) continue;
      let rowWidth = 0;

      for (const cell of row.children) {
        if (!ElementApi.isElement(cell)) continue;
        const colSpanKey = getGridSpanKey(
          compiledSchema,
          cell.type,
          'columnSpan'
        );
        const colSpan = colSpanKey
          ? (cell as Record<string, unknown>)[colSpanKey]
          : undefined;

        rowWidth +=
          typeof colSpan === 'number' && Number.isFinite(colSpan) && colSpan > 1
            ? colSpan
            : 1;
      }
      if (rowWidth > width) width = rowWidth;
    }
    gridWidths.set(container, width);
  }

  return width;
};

const hasRowSpanPast = (
  compiledSchema: CompiledSchema,
  row: Descendant,
  rowIndex: number,
  unchangedRows: number
): boolean => {
  if (!ElementApi.isElement(row)) return false;

  for (const cell of row.children) {
    if (!ElementApi.isElement(cell)) continue;
    const rowSpanKey = getGridSpanKey(compiledSchema, cell.type, 'rowSpan');
    const rowSpan = rowSpanKey
      ? (cell as Record<string, unknown>)[rowSpanKey]
      : undefined;

    if (
      typeof rowSpan === 'number' &&
      Number.isFinite(rowSpan) &&
      rowSpan > 1 &&
      rowIndex + rowSpan > unchangedRows
    ) {
      return true;
    }
  }

  return false;
};

const isUnchangedAtPath = (
  editor: Editor,
  prevRootNodes: readonly Descendant[],
  nextRootNodes: readonly Descendant[],
  path: Path
): boolean => {
  const unchangedBlocks = countUnchangedBlocks(prevRootNodes, nextRootNodes);

  if (unchangedBlocks > path[0]) return true;
  if (path.length < 2 || path[0] !== unchangedBlocks) return false;

  const prevBlock = prevRootNodes[unchangedBlocks];
  const nextBlock = nextRootNodes[unchangedBlocks];

  if (
    !prevBlock ||
    !nextBlock ||
    !ElementApi.isElement(prevBlock) ||
    !ElementApi.isElement(nextBlock) ||
    !sameStaticElementProps(prevBlock, nextBlock)
  ) {
    return false;
  }

  const unchangedChildren = countUnchangedBlocks(
    prevBlock.children,
    nextBlock.children
  );

  if (path[1] >= unchangedChildren) return false;

  const compiledSchema = getCompiledEditorSchema(editor);
  const blockStructure = compiledSchema.elements.byType.get(
    nextBlock.type
  )?.structure;

  if (blockStructure?.kind === 'grid' && blockStructure.role === 'grid') {
    const row = nextBlock.children[path[1]];

    if (
      getGridWidth(compiledSchema, prevBlock) !==
      getGridWidth(compiledSchema, nextBlock)
    ) {
      return false;
    }
    if (hasRowSpanPast(compiledSchema, row, path[1], unchangedChildren)) {
      return false;
    }
  }

  return true;
};

const isSameRenderedDocument = (
  prev: Parameters<typeof BaseElementStatic>[0],
  next: Parameters<typeof BaseElementStatic>[0]
) =>
  // A content root can stay unchanged while the rest of the document changed,
  // so only an unchanged document and root keep a document reader.
  prev.documentNodes === next.documentNodes && prev.rootNodes === next.rootNodes
    ? prev.editor === next.editor
    : getInternalEditorRuntimeOwner(prev.editor) ===
        getInternalEditorRuntimeOwner(next.editor) &&
      isSameStaticViewState(prev.editor, next.editor) &&
      !next.block.readsDocument &&
      isUnchangedAtPath(next.editor, prev.rootNodes, next.rootNodes, next.path);

const ElementStatic = React.memo(
  BaseElementStatic,
  (prev, next) =>
    prev.path.join(',') === next.path.join(',') &&
    prev.rootStack.at(-1) === next.rootStack.at(-1) &&
    prev.element === next.element &&
    isSameRenderedDocument(prev, next) &&
    areBlockInputsEqual(prev.block, next.block) &&
    areStaticDecorationsEqual(prev.decorations, next.decorations)
);

function BaseLeafStatic({
  authoredKey: _authoredKey,
  decorations,
  editor,
  isLast,
  path,
  rootStack,
  text,
}: {
  authoredKey: string;
  decorations: readonly StaticDecoration[];
  editor: Editor;
  isLast: boolean;
  path: Path;
  rootStack: readonly string[];
  text: Text;
}) {
  const renderLeaf = pipeRenderLeafStatic(editor);
  const renderText = pipeRenderTextStatic(editor);

  const replaces = getStaticInlineReplaceSlices(text, path, decorations);
  const widgets = getStaticInlineWidgets(text, path, decorations, replaces);
  const segments = splitStaticText(text, path, decorations, replaces, widgets);
  const widgetsAt = (offset: number, predicate: (side: number) => boolean) =>
    widgets
      .filter((w) => w.at.offset === offset && predicate(w.side ?? 1))
      .map((w) => (
        <span
          {...sanitizeStaticDecorationAttributes(w.attributes)}
          contentEditable={false}
          data-editor-decoration-key={w.key}
          data-editor-decoration-offset={w.at.offset}
          data-editor-decoration-side={w.side ?? 1}
          data-editor-decoration-widget="true"
          key={`iw:${w.key}`}
        >
          <StaticDecorationRenderer render={w.render} />
        </span>
      ));

  const leafElements = segments.map((segment, index) => {
    const isEmptyOnly = segments.length === 1 && segment.start === segment.end;
    const beforeStart = isEmptyOnly
      ? widgetsAt(segment.start, (side) => side < 0)
      : index === 0
        ? widgetsAt(segment.start, () => true)
        : widgetsAt(segment.start, (side) => side >= 0);
    const afterEnd = isEmptyOnly
      ? widgetsAt(segment.end, (side) => side >= 0)
      : index === segments.length - 1
        ? widgetsAt(segment.end, () => true)
        : widgetsAt(segment.end, (side) => side < 0);

    if (segment.replace) {
      const rep = segment.replace;

      return (
        <React.Fragment key={`ir:${rep.key}:${segment.start}:${segment.end}`}>
          {beforeStart}
          <span
            {...sanitizeStaticDecorationAttributes(rep.attributes)}
            contentEditable={false}
            data-editor-decoration-key={rep.key}
            data-editor-decoration-replace="true"
            data-editor-length={rep.end - rep.start}
            data-editor-replace-end={rep.end}
            data-editor-replace-start={rep.start}
          >
            {!rep.isContinuation && rep.render ? (
              <StaticDecorationRenderer render={rep.render} />
            ) : null}
          </span>
          {afterEnd}
        </React.Fragment>
      );
    }

    const leaf = { ...text, text: segment.text };
    const position =
      segments.length > 1
        ? {
            end: segment.end,
            isFirst: index === 0 ? (true as const) : undefined,
            isLast: index === segments.length - 1 ? (true as const) : undefined,
            start: segment.start,
          }
        : undefined;
    const string = (
      <span
        data-editor-end={segment.end}
        data-editor-start={segment.start}
        data-editor-string={true}
      >
        {segment.text === '' ? '\uFEFF' : segment.text}
      </span>
    );
    // Browsers collapse a line break that ends a block, so a display-only
    // second break keeps the empty line visible without entering HTML parsing.
    const isTrailing =
      isLast && index === segments.length - 1 && segment.text.endsWith('\n');
    const content = segment.decorations.reduceRight(
      (children, decoration) => (
        <span
          key={decoration.key}
          {...sanitizeStaticDecorationAttributes(decoration.attributes)}
        >
          {children}
        </span>
      ),
      isTrailing ? (
        <>
          {string}
          <span data-editor-prevent-deserialization>{'\n'}</span>
        </>
      ) : (
        string
      )
    );
    const leafElement = withDocumentViewRead(editor, () =>
      renderLeaf({
        attributes: { 'data-editor-leaf': true },
        children: content,
        leaf,
        leafPosition: position,
        path,
        text: leaf,
      })
    );

    return (
      <React.Fragment
        key={`${position?.start ?? 0}:${position?.end ?? leaf.text.length}:${segment.decorations.map(({ key }) => key).join(':')}`}
      >
        {beforeStart}
        {leafElement}
        {afterEnd}
      </React.Fragment>
    );
  });

  return withDocumentViewRead(editor, () =>
    renderText({
      attributes: {
        'data-editor-node': 'text' as const,
        'data-editor-path': path.join(','),
        ...staticRootAttributes(rootStack.at(-1) ?? MAIN_ROOT_KEY),
        ref: null,
      },
      children: leafElements,
      path,
      text,
    })
  );
}

const LeafStatic = React.memo(
  BaseLeafStatic,
  (prev, next) =>
    prev.editor === next.editor &&
    prev.authoredKey === next.authoredKey &&
    prev.isLast === next.isLast &&
    prev.path.join(',') === next.path.join(',') &&
    prev.rootStack.at(-1) === next.rootStack.at(-1) &&
    TextApi.equals(next.text, prev.text) &&
    areStaticDecorationsEqual(next.decorations, prev.decorations)
);

function Children({
  block = EMPTY_BLOCK_INPUTS,
  sources,
  decorations,
  documentNodes,
  editor,
  from,
  nodes,
  parentPath = EMPTY_PATH,
  rootNodes = nodes,
  rootStack = EMPTY_ROOT_STACK,
  to,
}: {
  block?: BlockInputs;
  sources: readonly StaticDecorationSource[];
  decorations: readonly StaticDecoration[];
  documentNodes: readonly Descendant[];
  editor: Editor;
  from?: number;
  nodes: readonly Descendant[];
  parentPath?: Path;
  rootNodes?: readonly Descendant[];
  rootStack?: readonly string[];
  to?: number;
}) {
  const root: Element = {
    children: rootNodes,
    type: 'static-root',
  };
  const readerRoot = rootStack.at(-1) ?? MAIN_ROOT_KEY;
  // Schema queries read the shared model, so one read serves every child.
  const schema = readSchema(editor);

  const ownByIndex = nodes.map((child, i) => {
    if (from !== undefined && (i < from || i > (to ?? from))) {
      return EMPTY_DECORATIONS;
    }
    if (sources.length === 0) return EMPTY_DECORATIONS;

    const p = [...parentPath, i];
    const entry: NodeEntry = [child, p];
    const read = sources.flatMap((source) =>
      readDecorations(source, editor, readerRoot, entry)
    );

    return read.length === 0 ? EMPTY_DECORATIONS : read;
  });

  const acceptedInlineReplaces = arbitrateStaticInlineReplaces([
    decorations,
    ...ownByIndex,
  ]);
  const filterAcceptedInlineReplaces = (list: readonly StaticDecoration[]) => {
    if (!acceptedInlineReplaces || list.length === 0) return list;

    let changed = false;
    const filtered: StaticDecoration[] = [];

    for (const decoration of list) {
      if (
        decoration.kind === 'replace' &&
        !decoration.block &&
        !acceptedInlineReplaces.has(decoration)
      ) {
        changed = true;
        continue;
      }
      filtered.push(decoration);
    }

    return changed ? filtered : list;
  };
  const activeDecorations = filterAcceptedInlineReplaces(decorations);
  const activeOwnByIndex = ownByIndex.map(filterAcceptedInlineReplaces);

  const blockWidgetsByIndex = new Map<
    number,
    {
      after: Array<{
        order: number;
        widget: BlockWidgetDecoration<React.ReactNode>;
      }>;
      before: Array<{
        order: number;
        widget: BlockWidgetDecoration<React.ReactNode>;
      }>;
    }
  >();
  const rawBlockFolds: Array<{
    fold: BlockReplaceDecoration<React.ReactNode>;
    fromIndex: number;
    order: number;
    toIndex: number;
  }> = [];
  let containerOrder = 0;

  const collectContainerStructural = (list: readonly StaticDecoration[]) => {
    for (const decoration of list) {
      const order = containerOrder;

      containerOrder += 1;

      if (decoration.kind === 'widget' && decoration.block) {
        if (
          decoration.at.length === parentPath.length + 1 &&
          PathApi.equals(decoration.at.slice(0, -1), parentPath)
        ) {
          const targetIndex = decoration.at.at(-1) as number;

          if (
            targetIndex >= 0 &&
            targetIndex < nodes.length &&
            ElementApi.isElement(nodes[targetIndex])
          ) {
            let pair = blockWidgetsByIndex.get(targetIndex);

            if (!pair) {
              pair = { after: [], before: [] };
              blockWidgetsByIndex.set(targetIndex, pair);
            }
            if ((decoration.side ?? 1) < 0) {
              pair.before.push({ order, widget: decoration });
            } else {
              pair.after.push({ order, widget: decoration });
            }
          }
        }
      } else if (decoration.kind === 'replace' && decoration.block) {
        const toPath = decoration.to ?? decoration.from;

        if (
          decoration.from.length === parentPath.length + 1 &&
          toPath.length === parentPath.length + 1 &&
          PathApi.equals(decoration.from.slice(0, -1), parentPath) &&
          PathApi.equals(toPath.slice(0, -1), parentPath)
        ) {
          const fromIndex = decoration.from.at(-1) as number;
          const toIndex = toPath.at(-1) as number;

          if (
            fromIndex >= 0 &&
            toIndex >= fromIndex &&
            toIndex < nodes.length
          ) {
            rawBlockFolds.push({ fold: decoration, fromIndex, order, toIndex });
          }
        }
      }
    }
  };

  collectContainerStructural(activeDecorations);
  for (const own of activeOwnByIndex) {
    if (own.length > 0) collectContainerStructural(own);
  }

  for (const pair of blockWidgetsByIndex.values()) {
    pair.before.sort(compareStaticBlockWidgets);
    pair.after.sort(compareStaticBlockWidgets);
  }

  rawBlockFolds.sort(
    (left, right) =>
      left.fromIndex - right.fromIndex ||
      right.toIndex - left.toIndex ||
      left.order - right.order ||
      left.fold.key.localeCompare(right.fold.key)
  );

  const foldByStartIndex = new Map<
    number,
    BlockReplaceDecoration<React.ReactNode>
  >();
  const foldedIndices = new Set<number>();
  const totalRootTextNodes =
    rawBlockFolds.length > 0 ? countStaticTextNodes(rootNodes) : 0;
  let foldedTextNodes = 0;
  let maxAcceptedTo = -1;

  for (const candidate of rawBlockFolds) {
    if (candidate.fromIndex <= maxAcceptedTo) continue;
    if (
      parentPath.length === 0 &&
      foldedIndices.size + (candidate.toIndex - candidate.fromIndex + 1) >=
        nodes.length
    ) {
      continue;
    }
    const candidateTextNodes = countStaticTextNodes(
      nodes.slice(candidate.fromIndex, candidate.toIndex + 1)
    );

    if (
      totalRootTextNodes > 0 &&
      foldedTextNodes + candidateTextNodes >= totalRootTextNodes
    ) {
      continue;
    }
    maxAcceptedTo = candidate.toIndex;
    foldedTextNodes += candidateTextNodes;
    foldByStartIndex.set(candidate.fromIndex, candidate.fold);
    for (let idx = candidate.fromIndex; idx <= candidate.toIndex; idx++) {
      foldedIndices.add(idx);
    }
  }

  return (
    <>
      {nodes.map((child, i) => {
        if (from !== undefined && (i < from || i > (to ?? from))) return null;

        const fold = foldByStartIndex.get(i);

        if (fold) {
          const tag = VALID_STATIC_BLOCK_TAGS.has(fold.as ?? 'div')
            ? (fold.as ?? 'div')
            : 'div';
          const Tag = tag;

          return (
            <Tag
              {...sanitizeStaticDecorationAttributes(fold.attributes)}
              contentEditable={false}
              data-editor-decoration-block="true"
              data-editor-decoration-key={fold.key}
              data-editor-decoration-replace="true"
              key={`bf:${fold.key}`}
            >
              {fold.render ? (
                <StaticDecorationRenderer render={fold.render} />
              ) : null}
            </Tag>
          );
        }
        if (foldedIndices.has(i)) return null;

        const p = [...parentPath, i];
        const own = activeOwnByIndex[i];
        let ds = own;

        if (activeDecorations.length > 0) {
          const [first, firstPath] = NodeApi.first(root, p);
          const [last, lastPath] = NodeApi.last(root, p);
          const range =
            TextApi.isText(first) && TextApi.isText(last)
              ? {
                  anchor: { offset: 0, path: firstPath },
                  focus: { offset: last.text.length, path: lastPath },
                }
              : null;
          const inherited = activeDecorations.flatMap<StaticDecoration>(
            (decoration) => {
              const kind = decoration.kind ?? 'mark';

              if (kind === 'mark') {
                if (!range) return [];
                const mark = decoration as MarkDecoration;
                const intersection = RangeApi.intersection(mark.range, range);

                return intersection ? [{ ...mark, range: intersection }] : [];
              }

              if (kind === 'replace') {
                const rep = decoration as Extract<
                  StaticDecoration,
                  { kind: 'replace' }
                >;

                if (rep.block) {
                  return PathApi.isDescendant(rep.from, p) ? [rep] : [];
                }
                if (!range) return [];

                return RangeApi.intersection(rep.range, range) ? [rep] : [];
              }

              if (kind === 'widget') {
                const widget = decoration as Extract<
                  StaticDecoration,
                  { kind: 'widget' }
                >;

                if (widget.block) {
                  return PathApi.isDescendant(widget.at, p) ? [widget] : [];
                }

                return PathApi.equals(widget.at.path, p) ||
                  PathApi.isDescendant(widget.at.path, p)
                  ? [widget]
                  : [];
              }

              return [];
            }
          );

          if (inherited.length > 0) ds = [...own, ...inherited];
        }

        const renderedChild = ElementApi.isElement(child) ? (
          <ElementStatic
            key={p.join('.')}
            block={
              parentPath.length === 0
                ? readBlockInputs(
                    sources,
                    editor,
                    readerRoot,
                    schema,
                    child,
                    p,
                    own
                  )
                : parentPath.length === 1 &&
                    sources.length > 0 &&
                    !block.readsDocument &&
                    block.authoredKey === '' &&
                    block.documentKeys.length === 0
                  ? readBlockInputs(
                      sources,
                      editor,
                      readerRoot,
                      schema,
                      child,
                      p,
                      ds
                    )
                  : block
            }
            sources={sources}
            decorations={ds}
            documentNodes={documentNodes}
            editor={editor}
            element={child}
            path={p}
            rootNodes={rootNodes}
            rootStack={rootStack}
          />
        ) : (
          <LeafStatic
            key={p.join('.')}
            authoredKey={block.authoredKey}
            decorations={ds}
            editor={editor}
            isLast={i === nodes.length - 1}
            path={p}
            rootStack={rootStack}
            text={child}
          />
        );

        const pair = blockWidgetsByIndex.get(i);

        if (!pair || (pair.before.length === 0 && pair.after.length === 0)) {
          return renderedChild;
        }

        const renderBlockWidget = ({
          widget,
        }: {
          order: number;
          widget: BlockWidgetDecoration<React.ReactNode>;
        }) => {
          const Tag = VALID_STATIC_BLOCK_TAGS.has(widget.as ?? 'div')
            ? (widget.as ?? 'div')
            : 'div';

          return (
            <Tag
              {...sanitizeStaticDecorationAttributes(widget.attributes)}
              contentEditable={false}
              data-editor-decoration-block="true"
              data-editor-decoration-key={widget.key}
              data-editor-decoration-side={widget.side ?? 1}
              data-editor-decoration-widget="true"
              key={`bw:${widget.key}`}
            >
              <StaticDecorationRenderer render={widget.render} />
            </Tag>
          );
        };

        return (
          <React.Fragment key={p.join('.')}>
            {pair.before.map(renderBlockWidget)}
            {renderedChild}
            {pair.after.map(renderBlockWidget)}
          </React.Fragment>
        );
      })}
    </>
  );
}

export type EditorStaticProps<E = Editor> = {
  /**
   * A document to render instead of the editor's own, such as a streamed
   * preview. The editor supplies the plugins and is not edited. Pass the same
   * object again to reuse its validated view. Reads, plugin reads and plugin
   * APIs on the rendered editor see the document; an editor captured when a
   * plugin was created still holds its own value. Mutually exclusive with
   * `fragment`.
   */
  document?: EditorDocumentValue;
  /** Editor instance. */
  editor: E;
  /**
   * Block fragment to render instead of the editor's document (for example a
   * streamed AI draft). Validated against the editor's element, property, and
   * mark schema via `assertFragment` without enforcing root-prefix rules.
   * Mutually exclusive with `document`.
   */
  fragment?: Value;
  /**
   * Marks rendered element attributes with `data-editor-inert-media` so static
   * media renderers keep remote URLs inert during untrusted draft previews.
   */
  inertRemoteMedia?: boolean;
  /**
   * Static plugins that draw the render when `editor` is a live editor, such as
   * the app's static kit. The editor keeps the document, schema, and plugin
   * settings; matched plugin names supply element components, mark components,
   * function wrapper slots, `render.readsDocument`, and static decoration peer
   * filtering. Unmatched editing components render plainly. Pass a stable array.
   */
  presentation?: readonly BasePluginInput[];
  style?: React.CSSProperties;
} & React.HTMLAttributes<HTMLDivElement>;

export function EditorStatic<E = Editor>(props: EditorStaticProps<E>) {
  const {
    document,
    editor: editorInput,
    fragment,
    inertRemoteMedia,
    presentation,
    ...rest
  } = props;
  const editor = getStaticDocumentView(editorInput as Editor, {
    document,
    fragment,
    inertRemoteMedia,
    presentation,
  });
  const attributes = mergePlateRenderedAttributes(
    getPlateRuntime(editor).pluginCache.contentAttributes.readOnly,
    rest
  );

  const peers = getStaticPresentationPeers(editor);
  const sources = getPlateDecorationSources<React.ReactNode>(editor).filter(
    (source) => {
      if (!source.static) return false;
      if (peers === undefined) return true;

      const peer = peers[source.id];

      return (
        peer !== undefined &&
        peer.decorate !== null &&
        peer.decorate?.static !== false
      );
    }
  );
  const readerRoot = editor.read.view.root();

  const content = (
    <div
      {...attributes}
      className={clsx('editor-editor', attributes.className)}
      data-editor
      data-editor-node="value"
    >
      <Children
        sources={sources}
        decorations={[]}
        documentNodes={editor.read.children()}
        editor={editor}
        nodes={editor.read.children()}
        rootNodes={editor.read.children()}
        rootStack={readerRoot ? [readerRoot] : EMPTY_ROOT_STACK}
      />
    </div>
  );

  return content;
}
