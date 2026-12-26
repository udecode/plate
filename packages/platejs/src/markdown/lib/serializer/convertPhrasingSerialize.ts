import {
  type Descendant,
  type ElementNode,
  isTextNode,
  type TextNode,
} from '../../../core';
import type { SerializeMdContext } from '../internal/conversionTypes';
import { encodeLiteralText } from '../internal/markdownBreaks';
import {
  getCachedLeafMark,
  type MdContainer,
  type ResolvedLeafMark,
  setCachedLeafMark,
} from '../internal/markdownEncodeScope';
import type { RootContent as MdRootContent } from '../mdast';
import {
  isMdMarkContainer,
  mergePhrasing,
  type OwnContainers,
  sameContainer,
  withEdgesOutside,
} from './mdastPhrasingPost';

type Mark = Readonly<{ container: MdContainer; key: string }>;
type Item = Readonly<{
  content: readonly MdRootContent[];
  marks: readonly Mark[];
}>;

const SPANNING_KINDS: ReadonlySet<string> = new Set([
  'delete',
  'emphasis',
  'strong',
]);

const resolveLeafMark = (
  leaf: TextNode,
  key: string,
  options: SerializeMdContext
): ResolvedLeafMark => {
  const cached = getCachedLeafMark(options, leaf, key);

  if (cached) return cached;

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

  setCachedLeafMark(options, leaf, key, finalResult);

  return finalResult;
};

const hasNonEmptyText = (nodes: readonly Descendant[]): boolean =>
  nodes.some((child) =>
    isTextNode(child) ? child.text.length > 0 : hasNonEmptyText(child.children)
  );

const hasInlineCodeMark = (
  leaf: TextNode,
  options: SerializeMdContext,
  plainMarkSet: ReadonlySet<string>
): boolean =>
  Object.keys(leaf).some(
    (key) =>
      key !== 'text' &&
      Boolean(leaf[key]) &&
      !plainMarkSet.has(key) &&
      !options.enclosedMarks?.get(leaf)?.has(key) &&
      resolveLeafMark(leaf, key, options).kind === 'inlineCode'
  );

const collectSplitCrLeaves = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  plainMarkSet: ReadonlySet<string>
): WeakSet<TextNode> => {
  const split = new WeakSet<TextNode>();
  let previous: TextNode | undefined;

  const visit = (list: readonly Descendant[]) => {
    for (const child of list) {
      if (isTextNode(child)) {
        if (!child.text) continue;
        if (previous?.text.endsWith('\r') && child.text.startsWith('\n')) {
          const skipCodeBoundary =
            options.textWire === false &&
            (hasInlineCodeMark(previous, options, plainMarkSet) ||
              hasInlineCodeMark(child, options, plainMarkSet));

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

const textsOf = (node: Descendant): TextNode[] =>
  isTextNode(node)
    ? [node]
    : 'children' in node
      ? node.children.flatMap(textsOf)
      : [];

export const convertPhrasingSerialize = (
  nodes: readonly Descendant[],
  options: SerializeMdContext,
  encodeInline: (
    node: ElementNode,
    options: SerializeMdContext
  ) => readonly MdRootContent[],
  hardBreaks: boolean
): MdRootContent[] => {
  const plainMarkSet = new Set(options.plainMarks);
  const splitCrLeaves =
    options.splitCrLeaves ?? collectSplitCrLeaves(nodes, options, plainMarkSet);
  const phrasingOptions = options.splitCrLeaves
    ? options
    : { ...options, splitCrLeaves };
  const { mappings } = phrasingOptions;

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
    if (isTextNode(node)) {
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
