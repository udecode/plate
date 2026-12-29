import {
  type Descendant,
  type ElementNode as EditorElement,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
} from '../../../core';
import {
  docxLossyContent,
  docxResourceOmitted,
  docxUnsupportedContent,
} from '../../internal/diagnostics';
import type * as M from '../../internal/docxMappingTypes.internal';
import {
  decideUrl,
  isScriptCapableUrl,
} from '../../internal/listAndTableHelpers.internal';
import type { AuthoredMark } from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import {
  applyBlockFormatRevision,
  createStoryRevisionHelper,
  type DecodeDocxNode,
  decodeWordTableBlock,
  type DocxFormatReporter,
  type DocxStoryDecodeOptions,
  type DocxStoryTargetContext,
  type DroppedPropertiesMap,
} from './importDocxReview.internal';
import type {
  ActiveWordRevision,
  WordBlockNode,
  WordInlineNode,
} from './readWordDocument';
import type { DecodedStoryResult } from './reviewRestore';
import type { ElementDecoderEntry } from './verifyRestoredReview';

type StoryCommentAnchor = {
  id: string;
  kind: 'end' | 'ref' | 'start';
  offset: number;
};

const EMPTY_REVISIONS: readonly ActiveWordRevision[] = [];
const VISIBLE_ON_WHITESPACE_MARKS = new Set<keyof M.DocxRunMarks>([
  'backgroundColor',
  'highlight',
  'strikethrough',
  'underline',
]);
const LIST_PROPERTY_KEYS = new Set(
  'checked listId listLevels listRestart listStyle listType'.split(' ')
);
type BlockPropSpec = Readonly<{
  feature: string;
  matches: (
    key: string,
    decoded: unknown,
    props: M.DocxImportBlockProps
  ) => boolean;
  present: (props: M.DocxImportBlockProps) => boolean;
}>;
const BLOCK_PROP_SPECS: readonly BlockPropSpec[] = [
  {
    feature: 'alignment',
    matches: (_k, d, p) => d === p.align,
    present: (p) => p.align !== undefined,
  },
  ...(
    [
      [
        'indent',
        (k: string) => k === 'indent' || k === 'indentStart',
        'indentPx',
      ],
      ['indent', (k: string) => k === 'indentEnd', 'indentEndPx'],
      ['indent', (k: string) => k === 'firstLineIndent', 'firstLineIndentPx'],
      ['line-height', (k: string) => k === 'lineHeight', 'lineHeight'],
      [
        'paragraph-spacing',
        (k: string) => k === 'spaceBefore',
        'spaceBeforePx',
      ],
      ['paragraph-spacing', (k: string) => k === 'spaceAfter', 'spaceAfterPx'],
      ['listType', (k: string) => LIST_PROPERTY_KEYS.has(k), 'list'],
    ] as const
  ).map<BlockPropSpec>(([feature, matches, prop]) => ({
    feature,
    matches,
    present: (p) => p[prop] !== undefined,
  })),
  {
    feature: 'tab-stops',
    matches: (k) => k === 'tabStops',
    present: (p) => Boolean(p.tabStops?.length),
  },
];

const markFeatureName = (mark: keyof M.DocxRunMarks, value: unknown): string =>
  mark === 'color'
    ? 'text-color'
    : mark === 'backgroundColor'
      ? 'background-color'
      : mark === 'script'
        ? value === 'sub'
          ? 'subscript'
          : 'superscript'
        : mark;

export const createDocxFormatReporter = (
  diagnostics: DocxDiagnostic[],
  droppedProperties: DroppedPropertiesMap,
  part: string
): DocxFormatReporter => {
  const recordDroppedProp = (feature: string, message?: string) => {
    const existing = droppedProperties.get(feature);
    droppedProperties.set(feature, {
      count: (existing?.count ?? 0) + 1,
      message:
        existing?.message ??
        message ??
        `DOCX ${feature} formatting was omitted.`,
    });
  };
  const makeReport =
    () =>
    (i: M.DocxFormatDiagnosticInput): void => {
      if (i.code === 'property-dropped') {
        recordDroppedProp(i.feature ?? 'property', i.message);
      } else if (i.code === 'unsupported-content') {
        diagnostics.push(
          docxUnsupportedContent({
            action: i.action ?? 'unwrapped',
            ...(i.feature ? { feature: i.feature } : {}),
            impact: i.impact ?? 'lossy',
            message: i.message,
            part,
          })
        );
      } else if (i.code === 'lossy-content') {
        diagnostics.push(
          docxLossyContent({
            ...(i.feature ? { feature: i.feature } : {}),
            message: i.message,
            part,
          })
        );
      } else {
        diagnostics.push({
          code: 'resource-omitted',
          ...(i.feature ? { feature: i.feature } : {}),
          impact: i.impact ?? 'lossy',
          message: i.message,
          part,
          severity: 'warning',
        });
      }
    };
  return { makeReport, recordDroppedProp };
};

const findTextLeaf = (
  node: Descendant,
  fromEnd: boolean
): Descendant | undefined => {
  if (isTextNode(node)) return node;
  const { children } = node;
  for (
    let i = fromEnd ? children.length - 1 : 0;
    fromEnd ? i >= 0 : i < children.length;
    i += fromEnd ? -1 : 1
  ) {
    const found = findTextLeaf(children[i], fromEnd);
    if (found) return found;
  }
  return undefined;
};

const consumeFieldInventoryStarts = (
  consumed: Set<number>,
  items: readonly WordInlineNode[]
): void => {
  for (const item of items) {
    if (item.kind === 'wordField' && item.inventoryStarts) {
      for (const s of item.inventoryStarts) consumed.add(s);
    } else if (item.kind === 'link') {
      consumeFieldInventoryStarts(consumed, item.children);
    }
  }
};

export const decodeDocxStory = (
  target: DocxStoryTargetContext,
  blocks: readonly WordBlockNode[],
  options: DocxStoryDecodeOptions
): DecodedStoryResult => {
  const {
    consumedInventoryStarts,
    diagnostics,
    droppedProperties,
    isCommentsStory = false,
    mode,
    part,
    revisions,
    selectedRevisionIds,
  } = options;
  const {
    compiled,
    defaultBlockType,
    editorSchema,
    markDecoders,
    propertyDecoders,
    readFormatContext,
    tryDecodeElement,
  } = target;

  const commentAnchorsByNode = new WeakMap<Descendant, StoryCommentAnchor[]>();
  const pendingStarts: string[] = [];
  const bindingIdsByBlock = new Map<Descendant, readonly string[]>();
  const reportedLostBreakRevIds = new Set<string>();
  const { makeReport, recordDroppedProp } = createDocxFormatReporter(
    diagnostics,
    droppedProperties,
    part
  );

  const addAnchor = (leaf: Descendant, anchor: StoryCommentAnchor) => {
    const list = commentAnchorsByNode.get(leaf) ?? [];
    list.push(anchor);
    commentAnchorsByNode.set(leaf, list);
  };
  const flushPendingStartsOnto = (leaf: Descendant, offset = 0) => {
    while (pendingStarts.length > 0) {
      const id = pendingStarts.shift();
      if (id !== undefined) addAnchor(leaf, { id, kind: 'start', offset });
    }
  };
  const attachVoidBlockComments = (
    decoded: Descendant | readonly Descendant[],
    starts?: readonly string[],
    ends?: readonly string[]
  ) => {
    const nodes = Array.isArray(decoded) ? decoded : [decoded];
    const firstLeaf = nodes
      .map((n) => findTextLeaf(n as Descendant, false))
      .find(Boolean);
    if (!firstLeaf) return;
    flushPendingStartsOnto(firstLeaf);
    for (const id of starts ?? []) {
      addAnchor(firstLeaf, { id, kind: 'start', offset: 0 });
    }
    for (const id of ends ?? []) {
      addAnchor(firstLeaf, { id, kind: 'end', offset: 0 });
    }
  };
  const collectTocComments = (
    firstLeaf: Descendant,
    items: readonly WordBlockNode[]
  ): void => {
    const walkInlines = (inlines: readonly WordInlineNode[]) => {
      for (const inline of inlines) {
        if (inline.kind === 'commentStart' || inline.kind === 'commentEnd') {
          addAnchor(firstLeaf, {
            id: inline.id,
            kind: inline.kind === 'commentStart' ? 'start' : 'end',
            offset: 0,
          });
        } else if (inline.kind === 'link') walkInlines(inline.children);
      }
    };
    for (const item of items) {
      if (
        item.kind === 'paragraph' ||
        item.kind === 'heading' ||
        item.kind === 'codeBlock'
      ) {
        walkInlines(item.children);
      } else if (item.kind === 'blockquote' || item.kind === 'toc') {
        collectTocComments(firstLeaf, item.children);
      }
    }
  };

  const revisionHelper = createStoryRevisionHelper(
    mode,
    revisions,
    selectedRevisionIds,
    (prev, next) => {
      const existing = commentAnchorsByNode.get(prev);
      if (existing) commentAnchorsByNode.set(next, existing);
    }
  );
  const {
    buildFormatTags,
    isVisible,
    mergeAuthoredMarks,
    revisionsById,
    withAuthored,
  } = revisionHelper;

  const decodeRunMarks = (
    marks: M.DocxRunMarks,
    wsOnly = false,
    silent = false
  ): Record<string, unknown> => {
    const textProps: Record<string, unknown> = {};
    const report = silent ? () => {} : makeReport();
    for (const [rawKey, val] of Object.entries(marks)) {
      if (val === undefined) continue;
      const markKey = rawKey as keyof M.DocxRunMarks;
      let claimed = false;
      for (const decoder of markDecoders.get(markKey) ?? []) {
        const decoded = decoder.decode({
          ...readFormatContext(decoder.owner),
          marks,
          report,
          value: val,
        });
        if (decoded !== undefined) {
          textProps[decoder.key] = decoded;
          claimed = true;
        }
      }
      if (
        !silent &&
        !claimed &&
        (!wsOnly || VISIBLE_ON_WHITESPACE_MARKS.has(markKey))
      ) {
        recordDroppedProp(markFeatureName(markKey, val));
      }
    }
    return textProps;
  };

  const applyBlockProps = (
    node: Descendant,
    props: M.DocxImportBlockProps | undefined
  ): Descendant => {
    if (!props || !isElementNode(node)) return node;
    const next: Record<string, unknown> = { ...node };
    const report = makeReport();
    const claimed = new Set<BlockPropSpec>();
    const allowedProps = compiled.properties.elementAllowedByType.get(
      node.type
    );
    for (const decoder of propertyDecoders) {
      const decoded = decoder.decode({
        ...readFormatContext(decoder.owner),
        key: decoder.key,
        props,
        report,
      });
      if (decoded === undefined) continue;
      const propIds = compiled.properties.lookup.element.exact.get(decoder.key);
      if (allowedProps && propIds?.some((id) => allowedProps.has(id))) {
        next[decoder.key] = decoded;
        for (const spec of BLOCK_PROP_SPECS) {
          if (
            spec.present(props) &&
            spec.matches(decoder.key, decoded, props)
          ) {
            claimed.add(spec);
          }
        }
      }
    }
    const dropped = new Set<string>();
    for (const spec of BLOCK_PROP_SPECS) {
      if (spec.present(props) && !claimed.has(spec)) dropped.add(spec.feature);
    }
    for (const feature of dropped) recordDroppedProp(feature);
    return next as Descendant;
  };

  const decodeNode: DecodeDocxNode = (node, nodeOptions) =>
    tryDecodeElement(
      node.kind,
      (decoder) =>
        decoder.decode({
          ...readFormatContext(decoder.owner),
          decodeBlocks:
            nodeOptions?.decodeBlocks ?? ((items) => decodeIrBlocks(items)),
          decodeInlines:
            nodeOptions?.decodeInlines ?? ((items) => decodeWordInlines(items)),
          node,
          report: nodeOptions?.report ?? makeReport(),
        }),
      nodeOptions?.predicate
    );

  const pushUnsupported = (
    action: 'dropped' | 'unwrapped',
    feature: string,
    message: string,
    impact: 'lossless' | 'lossy' = 'lossy'
  ) =>
    diagnostics.push(
      docxUnsupportedContent({ action, feature, impact, message, part })
    );

  const toImportInlines = (
    inlines: readonly WordInlineNode[]
  ): M.DocxImportInline[] => {
    const out: M.DocxImportInline[] = [];
    for (const i of inlines) {
      if (
        i.kind === 'commentStart' ||
        i.kind === 'commentEnd' ||
        i.kind === 'commentRef' ||
        i.kind === 'inlineImageBlock' ||
        i.kind === 'pageBreak' ||
        !isVisible(i.revisions)
      ) {
        continue;
      }
      if (i.kind === 'text') {
        out.push({ kind: 'text', marks: i.marks, text: i.text });
      } else if (i.kind === 'link') {
        out.push({
          children: toImportInlines(i.children),
          kind: 'link',
          url: i.url,
        });
      } else if (i.kind === 'inlineEquation') {
        out.push({ kind: 'inlineEquation', latex: i.latex });
      } else if (i.kind === 'footnoteReference') {
        out.push({ kind: 'footnoteReference', ref: i.ref });
      } else if (i.kind === 'checkbox') {
        out.push({ checked: i.checked, kind: 'checkbox' });
      } else if (i.kind === 'wordField') {
        out.push({
          instruction: i.instruction,
          kind: 'wordField',
          text: i.text,
        });
      } else if (i.kind === 'mention') {
        out.push({
          kind: 'mention',
          ...(i.label !== undefined ? { label: i.label } : {}),
          ref: i.ref,
        });
      }
    }
    return out;
  };

  const decodeWordInlines = (
    inlines: ReadonlyArray<M.DocxImportInline | WordInlineNode>
  ): Descendant[] => {
    const out: Descendant[] = [];
    let lastTextLeaf: Descendant | undefined;
    const pushInlineVoid = (node: Descendant) => {
      if (out.length === 0 || !isTextNode(out.at(-1))) {
        const before: Descendant = { text: '' };
        if (pendingStarts.length > 0) flushPendingStartsOnto(before, 0);
        out.push(before);
      } else if (
        pendingStarts.length > 0 &&
        lastTextLeaf &&
        isTextNode(lastTextLeaf)
      ) {
        flushPendingStartsOnto(lastTextLeaf, lastTextLeaf.text.length);
      }
      const after: Descendant = { text: '' };
      out.push(node, after);
      lastTextLeaf = after;
    };
    const pushDecodedItems = (
      decoded: Descendant | readonly Descendant[] | null,
      revs: readonly ActiveWordRevision[],
      tracked: boolean
    ) => {
      if (!decoded) return;
      for (const item of Array.isArray(decoded) ? decoded : [decoded]) {
        const wrapped = withAuthored(item, revs);
        if (tracked) {
          const first = findTextLeaf(wrapped, false);
          if (first) flushPendingStartsOnto(first);
          const last = findTextLeaf(wrapped, true);
          if (last) lastTextLeaf = last;
          out.push(wrapped);
        } else pushInlineVoid(wrapped);
      }
    };
    const pushFallbackText = (
      text: string,
      revs: readonly ActiveWordRevision[]
    ) => {
      const leaf: Descendant = withAuthored({ text }, revs);
      flushPendingStartsOnto(leaf);
      out.push(leaf);
      lastTextLeaf = leaf;
    };

    for (const inline of inlines) {
      const revs = 'revisions' in inline ? inline.revisions : EMPTY_REVISIONS;
      if (!isVisible(revs)) continue;
      if (inline.kind === 'commentStart') {
        pendingStarts.push(inline.id);
        continue;
      }
      if (inline.kind === 'commentEnd' || inline.kind === 'commentRef') {
        const kind = inline.kind === 'commentEnd' ? 'end' : 'ref';
        if (lastTextLeaf && isTextNode(lastTextLeaf)) {
          addAnchor(lastTextLeaf, {
            id: inline.id,
            kind,
            offset: lastTextLeaf.text.length,
          });
        } else {
          const emptyLeaf: Descendant = { text: '' };
          flushPendingStartsOnto(emptyLeaf);
          addAnchor(emptyLeaf, { id: inline.id, kind, offset: 0 });
          out.push(emptyLeaf);
          lastTextLeaf = emptyLeaf;
        }
        continue;
      }
      if (inline.kind === 'text') {
        const wsOnly = inline.text.trim().length === 0;
        const newProps = decodeRunMarks(inline.marks, wsOnly);
        let chosenProps = newProps;
        let formatTags: readonly AuthoredMark[] = [];
        if ('formatRevision' in inline && inline.formatRevision) {
          const oldProps = decodeRunMarks(
            inline.formatRevision.previousMarks,
            wsOnly,
            true
          );
          if (mode === 'review') {
            formatTags = buildFormatTags(
              inline.formatRevision.id,
              oldProps,
              newProps
            );
          } else if (!selectedRevisionIds.has(inline.formatRevision.id)) {
            chosenProps = oldProps;
          }
        }
        const leaf: Descendant = mergeAuthoredMarks(
          withAuthored({ ...chosenProps, text: inline.text }, revs),
          formatTags
        );
        flushPendingStartsOnto(leaf);
        out.push(leaf);
        lastTextLeaf = leaf;
      } else if (inline.kind === 'inlineEquation') {
        const m = decodeNode({ kind: 'inlineEquation', latex: inline.latex });
        if (m) pushDecodedItems(m.decoded, revs, false);
        else pushFallbackText(inline.latex, revs);
      } else if (inline.kind === 'footnoteReference') {
        const m = decodeNode({ kind: 'footnoteReference', ref: inline.ref });
        if (m) pushDecodedItems(m.decoded, revs, true);
      } else if (inline.kind === 'checkbox') {
        const m = decodeNode({ checked: inline.checked, kind: 'checkbox' });
        if (m) pushDecodedItems(m.decoded, revs, false);
        else {
          pushUnsupported(
            'dropped',
            'checkbox',
            'DOCX checkbox was dropped because no checkbox plugin is installed.'
          );
        }
      } else if (inline.kind === 'wordField') {
        const invStarts =
          'inventoryStarts' in inline ? inline.inventoryStarts : undefined;
        const m = decodeNode({
          instruction: inline.instruction,
          kind: 'wordField',
          text: inline.text,
        });
        if (m) {
          if (consumedInventoryStarts && invStarts) {
            for (const s of invStarts) consumedInventoryStarts.add(s);
          }
          pushDecodedItems(m.decoded, revs, false);
        } else {
          if (consumedInventoryStarts && invStarts) {
            for (const s of invStarts) consumedInventoryStarts.delete(s);
          }
          if (inline.text.length > 0) pushFallbackText(inline.text, revs);
        }
      } else if (inline.kind === 'mention') {
        const m = decodeNode({
          kind: 'mention',
          ...(inline.label !== undefined ? { label: inline.label } : {}),
          ref: inline.ref,
        });
        if (m) pushDecodedItems(m.decoded, revs, false);
        else pushFallbackText(`@${inline.label ?? inline.ref}`, revs);
      } else if (inline.kind === 'link') {
        if (
          isCommentsStory &&
          inline.url.toLowerCase().startsWith('mailto:') &&
          target.elementDecoders.has('mention')
        ) {
          const linkText = inline.children
            .map((c) => (c.kind === 'text' ? c.text : ''))
            .join('')
            .trim();
          const rawMailto = inline.url.slice('mailto:'.length).trim();
          let mailtoRef = rawMailto;
          try {
            mailtoRef = decodeURIComponent(rawMailto);
          } catch {
            /* keep raw value when percent-encoding is malformed */
          }
          if (linkText.startsWith('@') && mailtoRef.length > 0) {
            const label = linkText.slice(1).trim();
            const mentionMatch = decodeNode({
              kind: 'mention',
              ...(label.length > 0 && label !== mailtoRef ? { label } : {}),
              ref: mailtoRef,
            });
            if (mentionMatch) {
              pushDecodedItems(mentionMatch.decoded, revs, false);
              continue;
            }
          }
        }
        const urlDecision = decideUrl('navigation', inline.url);
        if (!urlDecision.ok && urlDecision.reason !== 'empty') {
          if (isScriptCapableUrl(inline.url)) {
            pushUnsupported(
              'unwrapped',
              'link',
              'DOCX removed an unsafe link destination and kept its text.',
              'lossless'
            );
          } else recordDroppedProp('href');
          const unwrapped = decodeWordInlines(inline.children);
          out.push(...unwrapped);
          lastTextLeaf = unwrapped.findLast((n) => isTextNode(n));
          continue;
        }
        let linkChildren: Descendant[] | undefined;
        const getLinkChildren = () =>
          (linkChildren ??= decodeWordInlines(inline.children));
        const linkMatch = decodeNode(
          {
            children: [],
            kind: 'link',
            url: urlDecision.ok ? urlDecision.url : '',
          },
          { decodeInlines: getLinkChildren }
        );
        if (linkMatch) {
          pushDecodedItems(linkMatch.decoded, revs, true);
          continue;
        }
        pushUnsupported(
          'unwrapped',
          'link',
          'DOCX link was unwrapped because no link plugin is installed.'
        );
        const unwrapped = getLinkChildren();
        out.push(...unwrapped);
        lastTextLeaf = unwrapped.findLast((n) => isTextNode(n));
      }
    }

    if (out.length === 0) {
      const emptyLeaf: Descendant = { text: '' };
      flushPendingStartsOnto(emptyLeaf);
      out.push(emptyLeaf);
    } else if (
      pendingStarts.length > 0 &&
      lastTextLeaf &&
      isTextNode(lastTextLeaf)
    ) {
      flushPendingStartsOnto(lastTextLeaf, lastTextLeaf.text.length);
    }
    return out;
  };

  const decodeIrBlocks = (
    items: readonly M.DocxImportBlock[]
  ): Descendant[] => {
    const out: Descendant[] = [];
    for (const block of items) {
      const match = decodeNode(block);
      if (match) {
        if (match.decoded) {
          const list = Array.isArray(match.decoded)
            ? match.decoded
            : [match.decoded];
          const props = 'props' in block ? block.props : undefined;
          out.push(
            ...(props
              ? list.map((item) =>
                  isElementNode(item) ? applyBlockProps(item, props) : item
                )
              : list)
          );
        }
        continue;
      }
      if (
        block.kind === 'paragraph' ||
        block.kind === 'heading' ||
        block.kind === 'codeBlock'
      ) {
        const children = decodeWordInlines(block.children);
        const fallback: Descendant = {
          children: children.length > 0 ? children : [{ text: '' }],
          type: defaultBlockType,
        };
        out.push(
          block.props ? applyBlockProps(fallback, block.props) : fallback
        );
      } else if (
        block.kind === 'blockquote' ||
        block.kind === 'toc' ||
        block.kind === 'footnoteDefinition'
      ) {
        out.push(...decodeIrBlocks(block.children));
      }
    }
    return out;
  };

  const topLevelRanges: Array<{ end: number; start: number }> = [];
  const isInlineBearingBlock = (node: Descendant): node is EditorElement =>
    isElementNode(node) &&
    !editorSchema.isVoid(node) &&
    !editorSchema.isObject(node) &&
    (node.children.length === 0 ||
      node.children.every((c) => isTextNode(c) || editorSchema.isInline(c)));

  const decodeWordBlocks = (
    wordBlocks: readonly WordBlockNode[],
    topLevel: boolean
  ): Descendant[] => {
    const out: Descendant[] = [];
    let mergedLastBlockIntoPrev = false;
    let pendingBreak:
      | Readonly<{ mode: 'delete' | 'insert'; revision: ActiveWordRevision }>
      | undefined;

    const attachAuthoredMark = (index: number, mark: AuthoredMark) => {
      const current = out[index];
      const existing =
        'authored' in current && Array.isArray(current.authored)
          ? current.authored
          : [];
      const next = { ...current, authored: [...existing, mark] } as Descendant;
      const ids = bindingIdsByBlock.get(current);
      if (ids) bindingIdsByBlock.set(next, ids);
      out[index] = next;
      return next;
    };

    const pushDecoded = (
      decoded: Descendant | readonly Descendant[],
      block: WordBlockNode
    ): Descendant[] => {
      const pushed: Descendant[] = [];
      for (const item of Array.isArray(decoded) ? decoded : [decoded]) {
        const withRev = withAuthored(
          'props' in block ? applyBlockProps(item, block.props) : item,
          block.revisions
        );
        if (topLevel && block.bindingIds?.length) {
          bindingIdsByBlock.set(withRev, block.bindingIds);
        }
        out.push(withRev);
        pushed.push(withRev);
      }
      if (pendingBreak && pushed.length > 0 && out.length > pushed.length) {
        const prevIdx = out.length - pushed.length - 1;
        const prevNode = out[prevIdx];
        const currNode = pushed[0];
        if (isInlineBearingBlock(prevNode) && isInlineBearingBlock(currNode)) {
          if (mode === 'proposed' && pendingBreak.mode === 'delete') {
            const merged = {
              ...prevNode,
              children: [...prevNode.children, ...currNode.children],
            } as Descendant;
            const combinedIds = [
              ...new Set([
                ...(bindingIdsByBlock.get(prevNode) ?? []),
                ...(bindingIdsByBlock.get(currNode) ?? []),
              ]),
            ];
            if (combinedIds.length > 0) {
              bindingIdsByBlock.set(merged, combinedIds);
            }
            out[prevIdx] = merged;
            out.splice(prevIdx + 1, 1);
            pushed[0] = merged;
            mergedLastBlockIntoPrev = true;
          } else if (mode === 'review') {
            const rev = revisionsById.get(pendingBreak.revision.id);
            if (rev) {
              const changeId = `docx-${rev.id}`;
              const base = {
                at: rev.createdAt,
                author: rev.authorId,
                change: changeId,
                key: changeId,
              };
              if (pendingBreak.mode === 'delete') {
                pushed[0] = attachAuthoredMark(prevIdx + 1, {
                  ...base,
                  kind: 'join',
                });
              } else {
                attachAuthoredMark(prevIdx, {
                  ...base,
                  kind: 'end',
                } as unknown as AuthoredMark);
                pushed[0] = attachAuthoredMark(prevIdx + 1, {
                  ...base,
                  gave: {},
                  kind: 'split',
                });
              }
            }
          }
        } else if (!reportedLostBreakRevIds.has(pendingBreak.revision.id)) {
          reportedLostBreakRevIds.add(pendingBreak.revision.id);
          diagnostics.push(
            docxLossyContent({
              feature: 'tracked-revision',
              message:
                'DOCX paragraph-break tracked revision adjacent to a non-paragraph block could not be preserved losslessly.',
              part,
            })
          );
        }
      }
      pendingBreak =
        block.kind === 'paragraph' || block.kind === 'heading'
          ? block.paragraphBreak
          : undefined;
      return pushed;
    };

    let pendingStart = -1;
    const flushRange = () => {
      if (!topLevel || pendingStart < 0) return;
      topLevelRanges.push({
        end: out.length,
        start:
          mergedLastBlockIntoPrev && pendingStart > 0
            ? pendingStart - 1
            : pendingStart,
      });
      pendingStart = -1;
      mergedLastBlockIntoPrev = false;
    };

    for (const block of wordBlocks) {
      flushRange();
      pendingStart = out.length;
      mergedLastBlockIntoPrev = false;
      if (!isVisible(block.revisions)) continue;

      const tryBlock = (
        irNode: M.DocxImportBlock,
        opts: Readonly<{
          decodeBlocks?: (items: readonly M.DocxImportBlock[]) => Descendant[];
          decodeInlines?: (
            items: readonly M.DocxImportInline[]
          ) => Descendant[];
          onMatched?: () => void;
          onPushed?: (pushed: Descendant[]) => void;
          predicate?: (decoder: ElementDecoderEntry) => boolean;
          push?: (decoded: Descendant | readonly Descendant[]) => Descendant[];
          voidComments?: Readonly<{
            ends?: readonly string[];
            starts?: readonly string[];
          }>;
        }> = {}
      ): boolean => {
        const match = decodeNode(irNode, opts);
        if (!match) return false;
        opts.onMatched?.();
        if (match.decoded) {
          const pushed = opts.push
            ? opts.push(match.decoded)
            : pushDecoded(match.decoded, block);
          if (opts.voidComments) {
            attachVoidBlockComments(
              pushed,
              opts.voidComments.starts,
              opts.voidComments.ends
            );
          }
          opts.onPushed?.(pushed);
        }
        return true;
      };

      if (block.kind === 'paragraph' || block.kind === 'heading') {
        const isHeading = block.kind === 'heading';
        const irChildren = toImportInlines(block.children);
        let decodedChildren: Descendant[] | undefined;
        const getChildren = () =>
          (decodedChildren ??= decodeWordInlines(block.children));
        const pushFormatted = (decoded: Descendant | readonly Descendant[]) =>
          block.formatRevision
            ? pushDecoded(
                applyBlockFormatRevision(
                  {
                    applyBlockProps,
                    decodeNode,
                    defaultBlockType,
                    mode,
                    revisionHelper,
                    selectedRevisionIds,
                  },
                  decoded,
                  block
                ),
                { ...block, props: undefined }
              )
            : pushDecoded(decoded, block);
        if (
          tryBlock(
            isHeading
              ? {
                  children: irChildren,
                  kind: 'heading',
                  level: block.level,
                  ...(block.props ? { props: block.props } : {}),
                }
              : {
                  children: irChildren,
                  kind: 'paragraph',
                  ...(block.props ? { props: block.props } : {}),
                },
            {
              decodeInlines: (items) =>
                items === irChildren ? getChildren() : decodeWordInlines(items),
              onMatched: () => {
                if (consumedInventoryStarts && decodedChildren === undefined) {
                  consumeFieldInventoryStarts(
                    consumedInventoryStarts,
                    block.children
                  );
                }
              },
              push: pushFormatted,
            }
          )
        ) {
          continue;
        }
        const children = getChildren();
        if (isHeading) {
          pushUnsupported(
            'unwrapped',
            'heading',
            'DOCX heading was unwrapped because no heading plugin is installed.'
          );
        }
        pushFormatted({ children, type: defaultBlockType });
      } else if (block.kind === 'blockquote') {
        const childBlocks = decodeWordBlocks(block.children, false);
        if (
          !tryBlock(
            {
              children: [],
              kind: 'blockquote',
              ...(block.props ? { props: block.props } : {}),
            },
            { decodeBlocks: () => childBlocks }
          )
        ) {
          pushUnsupported(
            'unwrapped',
            'quote',
            'DOCX blockquote was unwrapped because no blockquote plugin is installed.'
          );
          pushDecoded(childBlocks, block);
        }
      } else if (
        block.kind === 'horizontalRule' ||
        block.kind === 'pageBreak'
      ) {
        const isHr = block.kind === 'horizontalRule';
        if (
          !tryBlock(
            { kind: block.kind },
            {
              voidComments: {
                ends: block.commentEnds,
                starts: block.commentStarts,
              },
            }
          )
        ) {
          pushUnsupported(
            'dropped',
            isHr ? 'horizontal-rule' : 'page-break',
            isHr
              ? 'DOCX horizontal rule was dropped because no horizontal rule plugin is installed.'
              : 'DOCX page break was dropped because no page break plugin is installed.'
          );
        }
      } else if (block.kind === 'blockEquation') {
        const allowsList = (decoder: ElementDecoderEntry) => {
          if (block.props?.list === undefined) return true;
          const allowedProps = compiled.properties.elementAllowedByType.get(
            decoder.targetType
          );
          const listIds =
            compiled.properties.lookup.element.exact.get('listType');
          return Boolean(
            allowedProps && listIds?.some((id) => allowedProps.has(id))
          );
        };
        if (
          tryBlock(
            { kind: 'blockEquation', latex: block.latex },
            {
              predicate: allowsList,
              voidComments: {
                ends: block.commentEnds,
                starts: block.commentStarts,
              },
            }
          )
        ) {
          continue;
        }
        const inlineMatch = decodeNode({
          kind: 'inlineEquation',
          latex: block.latex,
        });
        if (inlineMatch) {
          if (inlineMatch.decoded) {
            pushDecoded(
              {
                children: Array.isArray(inlineMatch.decoded)
                  ? inlineMatch.decoded
                  : [inlineMatch.decoded],
                type: defaultBlockType,
              },
              block
            );
          }
        } else {
          pushDecoded(
            { children: [{ text: block.latex }], type: defaultBlockType },
            block
          );
        }
      } else if (block.kind === 'table') {
        const tableDecoded = decodeWordTableBlock(
          {
            decodeIrBlocks,
            decodeIrInlines: decodeWordInlines,
            decodeWordBlocks,
            diagnostics,
            makeReport,
            mode,
            part,
            revisionHelper,
            selectedRevisionIds,
            target,
          },
          block
        );
        if (tableDecoded !== null) pushDecoded(tableDecoded, block);
      } else if (block.kind === 'blockImage') {
        if (
          !tryBlock(
            {
              ...(block.alt ? { alt: block.alt } : {}),
              ...(block.heightPx === undefined
                ? {}
                : { heightPx: block.heightPx }),
              kind: 'blockImage',
              ...(block.props ? { props: block.props } : {}),
              url: block.url,
              ...(block.widthPx === undefined
                ? {}
                : { widthPx: block.widthPx }),
            },
            {
              voidComments: {
                ends: block.commentEnds,
                starts: block.commentStarts,
              },
            }
          )
        ) {
          diagnostics.push(
            docxResourceOmitted({
              feature: 'image',
              impact: 'lossy',
              message:
                'DOCX embedded image was omitted because no image plugin is installed.',
              part,
            })
          );
        }
      } else if (block.kind === 'codeBlock') {
        const children = decodeWordInlines(block.children);
        if (
          !tryBlock(
            {
              children: [],
              kind: 'codeBlock',
              ...(block.props ? { props: block.props } : {}),
            },
            { decodeInlines: () => children }
          )
        ) {
          pushUnsupported(
            'unwrapped',
            'code-block',
            'DOCX code block was unwrapped because no code block plugin is installed.'
          );
          pushDecoded({ children, type: defaultBlockType }, block);
        }
      } else if (block.kind === 'toc') {
        const marker: M.DocxImportBlock[] = [];
        let tocChildren: Descendant[] | undefined;
        const getTocChildren = () =>
          (tocChildren ??= decodeWordBlocks(block.children, false));
        if (
          !tryBlock(
            {
              ...(block.captionCategory !== undefined
                ? { captionCategory: block.captionCategory }
                : {}),
              children: marker,
              kind: 'toc',
            },
            {
              decodeBlocks: (b) =>
                b === marker ? getTocChildren() : decodeIrBlocks(b),
              onPushed: (pushed) => {
                const firstLeaf = pushed
                  .map((n) => findTextLeaf(n, false))
                  .find(Boolean);
                if (firstLeaf) {
                  flushPendingStartsOnto(firstLeaf);
                  collectTocComments(firstLeaf, block.children);
                }
              },
            }
          )
        ) {
          pushUnsupported(
            'unwrapped',
            block.captionCategory ? 'field-instruction' : 'toc',
            block.captionCategory
              ? `DOCX table of captions ("${block.captionCategory}") was unwrapped because no caption table plugin is installed.`
              : 'DOCX table of contents was unwrapped because no TOC plugin is installed.'
          );
          pushDecoded(getTocChildren(), block);
        }
      }
    }
    flushRange();
    return out;
  };

  const decodedNodes = decodeWordBlocks(blocks, true);
  const endpoints = new Map<
    string,
    { end?: Point; ref?: Point; start?: Point }
  >();
  const collectEndpoints = (items: readonly Descendant[], parentPath: Path) => {
    items.forEach((node, index) => {
      const path = [...parentPath, index];
      const nodeAnchors = commentAnchorsByNode.get(node);
      if (nodeAnchors) {
        for (const anchor of nodeAnchors) {
          const entry = endpoints.get(anchor.id) ?? {};
          entry[anchor.kind] = { offset: anchor.offset, path };
          endpoints.set(anchor.id, entry);
        }
      }
      if (isElementNode(node)) collectEndpoints(node.children, path);
    });
  };
  collectEndpoints(decodedNodes, []);
  return {
    bindingIdsByBlock,
    endpoints,
    nodeRangeByBlock: topLevelRanges,
    nodes: decodedNodes,
  };
};
