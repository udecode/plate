import {
  type Descendant,
  type ElementNode,
  type TextNode,
  TextApi,
} from '../internal/coreCompat';
import { encodeLiteralText } from '../internal/markdownBreaks';
import type { RootContent as MdRootContent } from '../mdast';
import type { MdMark, SerializeMdContext } from '../types';

type MdContainer = Exclude<MdMark, { type: 'inlineCode' | 'text' }>;
type Mark = Readonly<{ container: MdContainer; key: string }>;
type Item = Readonly<{
  content: readonly MdRootContent[];
  marks: readonly Mark[];
}>;

type ResolvedLeafMark =
  | Readonly<{ container: MdContainer; kind: 'container' }>
  | Readonly<{ kind: 'inlineCode' }>
  | Readonly<{ kind: 'omitted'; owner: string }>
  | Readonly<{ kind: 'refused'; message: string; owner: string }>
  | Readonly<{ kind: 'unsafe'; message: string; nodeType: string }>;

const resolvedLeafMarksByOperation = new WeakMap<
  object,
  WeakMap<TextNode, Map<string, ResolvedLeafMark>>
>();

const lookupCachedLeafMark = (
  leaf: TextNode,
  key: string,
  options: SerializeMdContext
): ResolvedLeafMark | undefined => {
  let cursor = options.encodeScope;

  while (cursor) {
    const hit = resolvedLeafMarksByOperation.get(cursor)?.get(leaf)?.get(key);

    if (hit) return hit;
    cursor = cursor.parent;
  }

  return resolvedLeafMarksByOperation
    .get(options.operation)
    ?.get(leaf)
    ?.get(key);
};

const resolveLeafMark = (
  leaf: TextNode,
  key: string,
  options: SerializeMdContext
): ResolvedLeafMark => {
  const cached = lookupCachedLeafMark(leaf, key, options);

  if (cached) return cached;

  const scope = options.encodeScope ?? options.operation;
  let byLeaf = resolvedLeafMarksByOperation.get(scope);

  if (!byLeaf) {
    byLeaf = new WeakMap();
    resolvedLeafMarksByOperation.set(scope, byLeaf);
  }
  let byKey = byLeaf.get(leaf);

  if (!byKey) {
    byKey = new Map();
    byLeaf.set(leaf, byKey);
  }

  const value = leaf[key];
  const writers = options.mappings.markWriters.get(key) ?? [];
  let lastDeclinedOwner: string | undefined;
  let resolved: ResolvedLeafMark | undefined;

  for (const writer of writers) {
    if (!writer.accepts(value)) continue;
    switch (writer.kind) {
      case 'delete':
      case 'emphasis':
      case 'strong': {
        resolved = {
          container: { children: [], type: writer.kind },
          kind: 'container',
        };
        break;
      }
      case 'inlineCode': {
        resolved = { kind: 'inlineCode' };
        break;
      }
      case 'wrap': {
        const wrapped = writer.wrap?.(leaf, options);

        if (wrapped === undefined || wrapped === 'declined') {
          lastDeclinedOwner = writer.owner;
          continue;
        }
        if (wrapped.kind === 'refused' || wrapped.kind === 'unsafe') {
          resolved = wrapped;
          break;
        }
        if (isMdMarkContainer(wrapped.node)) {
          resolved = {
            container: { ...wrapped.node, children: [] },
            kind: 'container',
          };
          break;
        }
        lastDeclinedOwner = writer.owner;
        continue;
      }
    }
    if (resolved) break;
  }

  const finalResult: ResolvedLeafMark = resolved ?? {
    kind: 'omitted',
    owner: lastDeclinedOwner ?? key,
  };

  byKey.set(key, finalResult);

  return finalResult;
};

const SPANNING_KINDS: ReadonlySet<string> = new Set([
  'delete',
  'emphasis',
  'strong',
]);
const LEADING_SPACES = /^ +/;
const TRAILING_SPACES = / +$/;

const hasNonEmptyText = (nodes: readonly Descendant[]): boolean =>
  nodes.some((child) =>
    TextApi.isText(child)
      ? child.text.length > 0
      : hasNonEmptyText(child.children)
  );

const hasInlineCodeMark = (
  leaf: TextNode,
  options: SerializeMdContext
): boolean => {
  const plainMarkSet = new Set(options.plainMarks);

  return Object.keys(leaf).some(
    (key) =>
      key !== 'text' &&
      Boolean(leaf[key]) &&
      !plainMarkSet.has(key) &&
      !options.enclosedMarks?.get(leaf)?.has(key) &&
      resolveLeafMark(leaf, key, options)?.kind === 'inlineCode'
  );
};

const collectSplitCrLeaves = (
  nodes: readonly Descendant[],
  options: SerializeMdContext
): WeakSet<TextNode> => {
  const split = new WeakSet<TextNode>();
  let previous: TextNode | undefined;

  const visit = (list: readonly Descendant[]) => {
    for (const child of list) {
      if (TextApi.isText(child)) {
        if (!child.text) continue;
        if (previous?.text.endsWith('\r') && child.text.startsWith('\n')) {
          const skipCodeBoundary =
            options.textWire === false &&
            (hasInlineCodeMark(previous, options) ||
              hasInlineCodeMark(child, options));

          if (!skipCodeBoundary) {
            split.add(previous);
          }
        }
        previous = child;
        continue;
      }
      if (
        options.state.schema.element(child.type)?.behavior.void ||
        !hasNonEmptyText(child.children)
      ) {
        previous = undefined;
        continue;
      }
      visit(child.children);
    }
  };

  visit(nodes);

  return split;
};

export const convertPhrasingSerialize = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  encodeInline: (
    node: ElementNode,
    options: SerializeMdContext
  ) => readonly MdRootContent[],
  hardBreaks: boolean
): MdRootContent[] => {
  const splitCrLeaves =
    options.splitCrLeaves ?? collectSplitCrLeaves(nodes, options);
  const phrasingOptions = options.splitCrLeaves
    ? options
    : { ...options, splitCrLeaves };
  const { mappings } = phrasingOptions;
  const plainMarkSet = new Set(options.plainMarks);
  const ownResolutionOf = (leaf: TextNode, key: string) =>
    leaf[key] &&
    !plainMarkSet.has(key) &&
    !options.enclosedMarks?.get(leaf)?.has(key)
      ? resolveLeafMark(leaf, key, phrasingOptions)
      : undefined;

  const reportOmitted = (leaf: TextNode) => {
    for (const [key, value] of Object.entries(leaf)) {
      if (
        key === 'text' ||
        !value ||
        plainMarkSet.has(key) ||
        options.enclosedMarks?.get(leaf)?.has(key) ||
        options.state.schema.property({ key, placement: 'text' })?.role ===
          'metadata'
      ) {
        continue;
      }
      const resolved = resolveLeafMark(leaf, key, phrasingOptions);

      if (resolved.kind === 'container' || resolved.kind === 'inlineCode') {
        continue;
      }
      if (resolved.kind === 'unsafe') {
        options.report({
          code: 'markdown-unsafe-content',
          impact: 'lossy',
          message: resolved.message,
          model: { ...options.modelLocation(leaf), property: key },
          nodeType: resolved.nodeType,
          phase: 'serialize',
          severity: options.lossPolicy === 'allow' ? 'warning' : 'error',
        });
        continue;
      }
      options.report({
        code: 'markdown-property-omitted',
        impact: 'lossy',
        key,
        message:
          resolved.kind === 'refused'
            ? resolved.message
            : `Markdown cannot represent text property "${key}"; it was omitted.`,
        model: { ...options.modelLocation(leaf), property: key },
        owner: resolved.owner,
        phase: 'serialize',
        reason: 'unsupported',
        severity: 'warning',
      });
    }
  };

  const marksOf = (leaf: TextNode) => {
    const marks: Mark[] = [];
    let code = false;

    for (const key of mappings.markOrder) {
      const resolved = ownResolutionOf(leaf, key);

      if (!resolved) continue;
      if (resolved.kind === 'inlineCode') {
        code = true;
      } else if (resolved.kind === 'container') {
        marks.push({ container: resolved.container, key });
      }
    }

    return { code, marks };
  };

  const spanningMarksOf = (leaves: readonly TextNode[]) => {
    const written = leaves.filter((leaf) => leaf.text);

    return written[0]
      ? marksOf(written[0]).marks.filter(
          ({ container, key }) =>
            SPANNING_KINDS.has(container.type) &&
            written.every((leaf) => {
              const resolved = ownResolutionOf(leaf, key);

              return (
                resolved?.kind === 'container' &&
                resolved.container.type === container.type
              );
            })
        )
      : [];
  };

  const items: Item[] = [];

  for (const node of nodes) {
    if (TextApi.isText(node)) {
      reportOmitted(node);
      const { code, marks } = marksOf(node);
      const text = splitCrLeaves.has(node) ? node.text.slice(0, -1) : node.text;
      const lines =
        hardBreaks && !(code && phrasingOptions.textWire === false)
          ? text.split(/\r?\n/)
          : [text];
      const breakMarks = marks.filter(({ container }) =>
        SPANNING_KINDS.has(container.type)
      );
      const allowEmptyParagraphMarker =
        node === phrasingOptions.emptyParagraphPlaceholder;

      lines.forEach((value, index) => {
        if (index > 0) {
          items.push({ content: [{ type: 'break' }], marks: breakMarks });
        }
        if (value) {
          items.push({
            content: code
              ? [{ type: 'inlineCode', value }]
              : phrasingOptions.textWire === false
                ? [{ type: 'text', value }]
                : encodeLiteralText(value, { allowEmptyParagraphMarker }),
            marks,
          });
        }
      });
      continue;
    }

    const leaves = textsOf(node);
    const spanning = spanningMarksOf(leaves);
    const enclosedMarks = new WeakMap<TextNode, ReadonlySet<string>>();

    for (const leaf of leaves) {
      enclosedMarks.set(
        leaf,
        new Set([
          ...(phrasingOptions.enclosedMarks?.get(leaf) ?? []),
          ...spanning.map(({ key }) => key),
        ])
      );
    }
    items.push({
      content: encodeInline(
        node,
        spanning.length > 0
          ? { ...phrasingOptions, enclosedMarks }
          : phrasingOptions
      ),
      marks: spanning,
    });
  }

  const carries = (item: Item | undefined, mark: Mark) =>
    !!item?.marks.some(
      (other) =>
        other.key === mark.key && sameContainer(other.container, mark.container)
    );
  const runEnds = items.map(() => new Map<string, number>());

  for (let index = items.length - 1; index >= 0; index -= 1) {
    for (const mark of items[index].marks) {
      runEnds[index].set(
        mark.key,
        carries(items[index + 1], mark)
          ? (runEnds[index + 1].get(mark.key) ?? index)
          : index
      );
    }
  }

  const root: MdRootContent[] = [];
  const own: OwnContainers = new WeakSet();
  const open: Array<{ mark: Mark; node: MdContainer }> = [];
  const target = () =>
    (open.at(-1)?.node.children as MdRootContent[] | undefined) ?? root;

  items.forEach((item, index) => {
    const kept = open.findIndex((entry) => !carries(item, entry.mark));

    if (kept !== -1) open.splice(kept);
    const runEnd = (mark: Mark) => runEnds[index].get(mark.key) ?? index;
    const longestRunFirst = (left: Mark, right: Mark) =>
      runEnd(right) - runEnd(left);
    const opening = item.marks
      .filter((mark) => !open.some((entry) => entry.mark.key === mark.key))
      .sort(longestRunFirst);

    for (const mark of opening) {
      const node = { ...mark.container, children: [] } as MdContainer;

      own.add(node);
      target().push(node);
      open.push({ mark, node });
    }
    target().push(...item.content);
  });

  return mergePhrasing(withEdgesOutside(root, own), own);
};

type OwnContainers = WeakSet<MdRootContent>;

const isOwn = (
  own: OwnContainers,
  node: MdRootContent | undefined
): node is MdContainer => !!node && own.has(node);

const copyOwn = (
  own: OwnContainers,
  node: MdContainer,
  children: MdRootContent[]
): MdContainer => {
  const copy = { ...node, children } as MdContainer;

  own.add(copy);

  return copy;
};

const textsOf = (node: Descendant): TextNode[] =>
  TextApi.isText(node)
    ? [node]
    : 'children' in node
      ? node.children.flatMap(textsOf)
      : [];

const isMdMarkContainer = (node: MdRootContent): node is MdContainer =>
  node.type === 'delete' ||
  node.type === 'emphasis' ||
  node.type === 'mdxJsxTextElement' ||
  node.type === 'strong';

const takeEdgeWhitespace = (
  children: MdRootContent[],
  end: 'end' | 'start'
): MdRootContent[] => {
  const taken: MdRootContent[] = [];

  for (;;) {
    const index = end === 'start' ? 0 : children.length - 1;
    const edge = children[index];

    if (edge?.type === 'break') {
      children.splice(index, 1);
      taken.push(edge);
      continue;
    }
    if (edge?.type !== 'text') break;
    const spaces = (end === 'start' ? LEADING_SPACES : TRAILING_SPACES).exec(
      edge.value
    )?.[0];

    if (!spaces) break;
    taken.push({ type: 'text', value: spaces });
    const rest =
      end === 'start'
        ? edge.value.slice(spaces.length)
        : edge.value.slice(0, -spaces.length);

    if (rest) {
      children[index] = { ...edge, value: rest };
      break;
    }
    children.splice(index, 1);
  }

  return end === 'start' ? taken : taken.reverse();
};

/**
 * A delimiter run cannot open before or close after a space or a line break,
 * so the spaces and line breaks at the ends of a container are written
 * outside it.
 */
const withEdgesOutside = (
  nodes: readonly MdRootContent[],
  own: OwnContainers
): MdRootContent[] =>
  nodes.flatMap((node): MdRootContent[] => {
    if (!isOwn(own, node)) return [node];
    const children = withEdgesOutside(node.children, own);
    const before = takeEdgeWhitespace(children, 'start');
    const after = takeEdgeWhitespace(children, 'end');

    return [
      ...before,
      ...(children.some((child) => hasContent(child, own))
        ? [copyOwn(own, node, children)]
        : []),
      ...after,
    ];
  });

const hasContent = (node: MdRootContent, own: OwnContainers): boolean =>
  node.type === 'text' || node.type === 'inlineCode'
    ? node.value !== ''
    : !isOwn(own, node) ||
      (node.children as MdRootContent[]).some((child) =>
        hasContent(child, own)
      );

const sameContainer = (left: MdRootContent, right: MdRootContent) =>
  left.type === right.type &&
  (left.type !== 'mdxJsxTextElement' ||
    (left.name === (right as typeof left).name &&
      JSON.stringify(left.attributes) ===
        JSON.stringify((right as typeof left).attributes)));

const mergePhrasing = (
  nodes: readonly MdRootContent[],
  own: OwnContainers
): MdRootContent[] => {
  const merged: MdRootContent[] = [];

  for (const node of nodes) {
    const last = merged.at(-1);

    if (node.type === 'text' && node.value === '') continue;
    // Two code spans side by side would read as one span holding backticks.
    if (
      (last?.type === 'text' && node.type === 'text') ||
      (last?.type === 'inlineCode' && node.type === 'inlineCode')
    ) {
      merged[merged.length - 1] = { ...last, value: last.value + node.value };
    } else if (
      isOwn(own, last) &&
      isOwn(own, node) &&
      sameContainer(last, node)
    ) {
      merged[merged.length - 1] = copyOwn(
        own,
        last,
        mergePhrasing(
          [
            ...(last.children as MdRootContent[]),
            ...(node.children as MdRootContent[]),
          ],
          own
        )
      );
    } else if (isOwn(own, node)) {
      merged.push(copyOwn(own, node, mergePhrasing(node.children, own)));
    } else {
      merged.push(node);
    }
  }

  return merged;
};
