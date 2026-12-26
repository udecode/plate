import { type Descendant, isElementNode, isTextNode } from '../../../core';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import type {
  DocxFormatDiagnosticInput,
  DocxImportBlockProps,
  DocxImportInline,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import {
  decideUrl,
  isScriptCapableUrl,
} from '../../internal/listAndTableHelpers.internal';
import type { AuthoredMark } from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import type { StoryRevisionHelper } from './importDocxReviewDecode.internal';
import type {
  DecodeDocxNode,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type { WordInlineNode } from './readWordDocument';

const MARK_FEATURE_NAME = (
  mark: keyof DocxRunMarks,
  value: unknown
): string => {
  if (mark === 'color') return 'text-color';
  if (mark === 'backgroundColor') return 'background-color';
  if (mark === 'script') return value === 'sub' ? 'subscript' : 'superscript';

  return mark;
};

const VISIBLE_ON_WHITESPACE_MARKS = new Set<keyof DocxRunMarks>([
  'backgroundColor',
  'highlight',
  'strikethrough',
  'underline',
]);

type StoryCommentAnchor = {
  id: string;
  kind: 'end' | 'ref' | 'start';
  offset: number;
};

export type StoryAnchorState = Readonly<{
  addAnchor: (leaf: Descendant, anchor: StoryCommentAnchor) => void;
  attachVoidBlockComments: (
    decoded: Descendant | readonly Descendant[],
    commentStarts?: readonly string[],
    commentEnds?: readonly string[]
  ) => void;
  commentAnchorsByNode: WeakMap<Descendant, StoryCommentAnchor[]>;
  findFirstTextLeaf: (node: Descendant) => Descendant | undefined;
  findLastTextLeaf: (node: Descendant) => Descendant | undefined;
  flushPendingStartsOnto: (leaf: Descendant, offset?: number) => void;
  pendingStarts: string[];
}>;

export const createStoryAnchorState = (): StoryAnchorState => {
  const commentAnchorsByNode = new WeakMap<Descendant, StoryCommentAnchor[]>();
  const pendingStarts: string[] = [];

  const addAnchor = (leaf: Descendant, anchor: StoryCommentAnchor) => {
    const list = commentAnchorsByNode.get(leaf) ?? [];

    list.push(anchor);
    commentAnchorsByNode.set(leaf, list);
  };

  const findFirstTextLeaf = (node: Descendant): Descendant | undefined => {
    if (isTextNode(node)) return node;
    for (const child of node.children) {
      const found = findFirstTextLeaf(child);

      if (found) return found;
    }

    return undefined;
  };

  const findLastTextLeaf = (node: Descendant): Descendant | undefined => {
    if (isTextNode(node)) return node;
    for (let i = node.children.length - 1; i >= 0; i -= 1) {
      const found = findLastTextLeaf(node.children[i]);

      if (found) return found;
    }

    return undefined;
  };

  const flushPendingStartsOnto = (leaf: Descendant, offset = 0) => {
    while (pendingStarts.length > 0) {
      const id = pendingStarts.shift() as string;

      addAnchor(leaf, { id, kind: 'start', offset });
    }
  };

  const attachVoidBlockComments = (
    decoded: Descendant | readonly Descendant[],
    commentStarts?: readonly string[],
    commentEnds?: readonly string[]
  ) => {
    const nodes = Array.isArray(decoded) ? decoded : [decoded];
    const firstLeaf = nodes
      .map((node) => findFirstTextLeaf(node as Descendant))
      .find(Boolean);

    if (!firstLeaf) return;
    flushPendingStartsOnto(firstLeaf);
    for (const id of commentStarts ?? []) {
      addAnchor(firstLeaf, { id, kind: 'start', offset: 0 });
    }
    for (const id of commentEnds ?? []) {
      addAnchor(firstLeaf, { id, kind: 'end', offset: 0 });
    }
  };

  return {
    addAnchor,
    attachVoidBlockComments,
    commentAnchorsByNode,
    findFirstTextLeaf,
    findLastTextLeaf,
    flushPendingStartsOnto,
    pendingStarts,
  };
};

const decodeDocxRunMarks = (
  target: DocxStoryTargetContext,
  makeReport: () => (input: DocxFormatDiagnosticInput) => void,
  recordDroppedProp: (feature: string, message?: string) => void,
  marks: DocxRunMarks,
  whitespaceOnly = false,
  silent = false
): Record<string, unknown> => {
  const textProps: Record<string, unknown> = {};
  const report = silent ? () => {} : makeReport();

  for (const [rawKey, val] of Object.entries(marks)) {
    if (val === undefined) continue;
    const markKey = rawKey as keyof DocxRunMarks;
    const decoders = target.markDecoders.get(markKey);
    let claimed = false;

    if (decoders) {
      for (const decoder of decoders) {
        const ctx = target.readFormatContext(decoder.owner);
        const decoded = decoder.decode({
          ...ctx,
          marks,
          report,
          value: val,
        });

        if (decoded !== undefined) {
          textProps[decoder.key] = decoded;
          claimed = true;
        }
      }
    }
    if (
      !silent &&
      !claimed &&
      (!whitespaceOnly || VISIBLE_ON_WHITESPACE_MARKS.has(markKey))
    ) {
      recordDroppedProp(MARK_FEATURE_NAME(markKey, val));
    }
  }

  return textProps;
};

export const applyDocxBlockProps = (
  target: DocxStoryTargetContext,
  makeReport: () => (input: DocxFormatDiagnosticInput) => void,
  recordDroppedProp: (feature: string, message?: string) => void,
  node: Descendant,
  props: DocxImportBlockProps | undefined
): Descendant => {
  if (!props || !isElementNode(node)) return node;
  const next: Record<string, unknown> = { ...node };
  const report = makeReport();
  let claimedAlign = false;
  let claimedIndent = false;
  let claimedIndentEnd = false;
  let claimedFirstLineIndent = false;
  let claimedLineHeight = false;
  let claimedSpaceBefore = false;
  let claimedSpaceAfter = false;
  let claimedTabStops = false;
  let claimedList = false;

  for (const decoder of target.propertyDecoders) {
    const ctx = target.readFormatContext(decoder.owner);
    const decoded = decoder.decode({
      ...ctx,
      key: decoder.key,
      props,
      report,
    });

    if (decoded === undefined) continue;
    const allowedProps = target.compiled.properties.elementAllowedByType.get(
      node.type
    );
    const propIds = target.compiled.properties.lookup.element.exact.get(
      decoder.key
    );

    if (allowedProps && propIds && propIds.some((id) => allowedProps.has(id))) {
      next[decoder.key] = decoded;
      if (props.align !== undefined && decoded === props.align) {
        claimedAlign = true;
      }
      if (
        props.indentPx !== undefined &&
        (decoder.key === 'indent' || decoder.key === 'indentStart')
      ) {
        claimedIndent = true;
      }
      if (props.indentEndPx !== undefined && decoder.key === 'indentEnd') {
        claimedIndentEnd = true;
      }
      if (
        props.firstLineIndentPx !== undefined &&
        decoder.key === 'firstLineIndent'
      ) {
        claimedFirstLineIndent = true;
      }
      if (props.lineHeight !== undefined && decoder.key === 'lineHeight') {
        claimedLineHeight = true;
      }
      if (props.spaceBeforePx !== undefined && decoder.key === 'spaceBefore') {
        claimedSpaceBefore = true;
      }
      if (props.spaceAfterPx !== undefined && decoder.key === 'spaceAfter') {
        claimedSpaceAfter = true;
      }
      if (
        props.tabStops !== undefined &&
        props.tabStops.length > 0 &&
        decoder.key === 'tabStops'
      ) {
        claimedTabStops = true;
      }
      if (
        props.list !== undefined &&
        (decoder.key === 'listType' ||
          decoder.key === 'listStyle' ||
          decoder.key === 'listId' ||
          decoder.key === 'listRestart' ||
          decoder.key === 'listLevels' ||
          decoder.key === 'checked')
      ) {
        claimedList = true;
      }
    }
  }

  if (props.align !== undefined && !claimedAlign) {
    recordDroppedProp('alignment');
  }
  if (
    (props.indentPx !== undefined && !claimedIndent) ||
    (props.indentEndPx !== undefined && !claimedIndentEnd) ||
    (props.firstLineIndentPx !== undefined && !claimedFirstLineIndent)
  ) {
    recordDroppedProp('indent');
  }
  if (props.lineHeight !== undefined && !claimedLineHeight) {
    recordDroppedProp('line-height');
  }
  if (
    (props.spaceBeforePx !== undefined && !claimedSpaceBefore) ||
    (props.spaceAfterPx !== undefined && !claimedSpaceAfter)
  ) {
    recordDroppedProp('paragraph-spacing');
  }
  if (
    props.tabStops !== undefined &&
    props.tabStops.length > 0 &&
    !claimedTabStops
  ) {
    recordDroppedProp('tab-stops');
  }
  if (props.list !== undefined && !claimedList) {
    recordDroppedProp('listType');
  }

  return next as Descendant;
};

export type InlineDecodeContext = Readonly<{
  anchors: StoryAnchorState;
  consumedInventoryStarts?: Set<number>;
  decodeNode: DecodeDocxNode;
  diagnostics: DocxDiagnostic[];
  isCommentsStory: boolean;
  makeReport: () => (input: DocxFormatDiagnosticInput) => void;
  mode: 'proposed' | 'review';
  part: string;
  recordDroppedProp: (feature: string, message?: string) => void;
  revisionHelper: StoryRevisionHelper;
  selectedRevisionIds: ReadonlySet<string>;
  target: DocxStoryTargetContext;
}>;

export const decodeWordInlines = (
  ctx: InlineDecodeContext,
  inlines: readonly WordInlineNode[]
): Descendant[] => {
  const {
    anchors,
    consumedInventoryStarts,
    decodeNode,
    diagnostics,
    isCommentsStory,
    makeReport,
    mode,
    part,
    recordDroppedProp,
    revisionHelper,
    selectedRevisionIds,
    target,
  } = ctx;
  const {
    addAnchor,
    findFirstTextLeaf,
    findLastTextLeaf,
    flushPendingStartsOnto,
    pendingStarts,
  } = anchors;
  const { buildFormatTags, isVisible, mergeAuthoredMarks, withAuthored } =
    revisionHelper;

  const out: Descendant[] = [];
  let lastTextLeaf: Descendant | undefined;

  const pushInlineVoid = (node: Descendant) => {
    if (out.length === 0 || !isTextNode(out.at(-1))) {
      const before: Descendant = { text: '' };

      if (pendingStarts.length > 0) {
        flushPendingStartsOnto(before, 0);
      }
      out.push(before);
    } else if (
      pendingStarts.length > 0 &&
      lastTextLeaf &&
      isTextNode(lastTextLeaf)
    ) {
      flushPendingStartsOnto(lastTextLeaf, lastTextLeaf.text.length);
    }
    out.push(node);
    const after: Descendant = { text: '' };

    out.push(after);
    lastTextLeaf = after;
  };

  const trackDecodedInline = (node: Descendant) => {
    const firstLeaf = findFirstTextLeaf(node);

    if (firstLeaf) flushPendingStartsOnto(firstLeaf);
    const lastLeaf = findLastTextLeaf(node);

    if (lastLeaf) lastTextLeaf = lastLeaf;
  };

  for (const inline of inlines) {
    if (!isVisible(inline.revisions)) continue;

    if (inline.kind === 'commentStart') {
      pendingStarts.push(inline.id);
      continue;
    }
    if (inline.kind === 'commentEnd' || inline.kind === 'commentRef') {
      const anchorKind = inline.kind === 'commentEnd' ? 'end' : 'ref';

      if (lastTextLeaf && isTextNode(lastTextLeaf)) {
        addAnchor(lastTextLeaf, {
          id: inline.id,
          kind: anchorKind,
          offset: lastTextLeaf.text.length,
        });
      } else {
        const emptyLeaf: Descendant = { text: '' };

        flushPendingStartsOnto(emptyLeaf);
        addAnchor(emptyLeaf, {
          id: inline.id,
          kind: anchorKind,
          offset: 0,
        });
        out.push(emptyLeaf);
        lastTextLeaf = emptyLeaf;
      }
      continue;
    }
    if (inline.kind === 'text') {
      const wsOnly = inline.text.trim().length === 0;
      const newProps = decodeDocxRunMarks(
        target,
        makeReport,
        recordDroppedProp,
        inline.marks,
        wsOnly
      );
      let chosenProps = newProps;
      let formatTags: readonly AuthoredMark[] = [];

      if (inline.formatRevision) {
        const oldProps = decodeDocxRunMarks(
          target,
          makeReport,
          recordDroppedProp,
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
        withAuthored(
          {
            ...chosenProps,
            text: inline.text,
          },
          inline.revisions
        ),
        formatTags
      );

      flushPendingStartsOnto(leaf);
      out.push(leaf);
      lastTextLeaf = leaf;
      continue;
    }
    if (inline.kind === 'inlineEquation') {
      const match = decodeNode({
        kind: 'inlineEquation',
        latex: inline.latex,
      });

      if (match) {
        if (match.decoded) {
          const items = Array.isArray(match.decoded)
            ? match.decoded
            : [match.decoded];

          for (const item of items) {
            const wrapped = withAuthored(item, inline.revisions);

            pushInlineVoid(wrapped);
          }
        }
        continue;
      }
      const leaf: Descendant = withAuthored(
        { text: inline.latex },
        inline.revisions
      );

      flushPendingStartsOnto(leaf);
      out.push(leaf);
      lastTextLeaf = leaf;
      continue;
    }
    if (inline.kind === 'footnoteReference') {
      const match = decodeNode({
        kind: 'footnoteReference',
        ref: inline.ref,
      });

      if (match?.decoded) {
        const items = Array.isArray(match.decoded)
          ? match.decoded
          : [match.decoded];

        for (const item of items) {
          const wrapped = withAuthored(item, inline.revisions);

          trackDecodedInline(wrapped);
          out.push(wrapped);
        }
      }
      continue;
    }
    if (inline.kind === 'checkbox') {
      const match = decodeNode({
        checked: inline.checked,
        kind: 'checkbox',
      });

      if (match) {
        if (match.decoded) {
          const items = Array.isArray(match.decoded)
            ? match.decoded
            : [match.decoded];

          for (const item of items) {
            const wrapped = withAuthored(item, inline.revisions);

            pushInlineVoid(wrapped);
          }
        }
        continue;
      }
      diagnostics.push(
        docxUnsupportedContent({
          action: 'dropped',
          feature: 'checkbox',
          impact: 'lossy',
          message:
            'DOCX checkbox was dropped because no checkbox plugin is installed.',
          part,
        })
      );
      continue;
    }
    if (inline.kind === 'wordField') {
      const match = decodeNode({
        instruction: inline.instruction,
        kind: 'wordField',
        text: inline.text,
      });

      if (match) {
        if (consumedInventoryStarts && inline.inventoryStarts) {
          for (const start of inline.inventoryStarts) {
            consumedInventoryStarts.add(start);
          }
        }
        if (match.decoded) {
          const items = Array.isArray(match.decoded)
            ? match.decoded
            : [match.decoded];

          for (const item of items) {
            const wrapped = withAuthored(item, inline.revisions);

            pushInlineVoid(wrapped);
          }
        }
        continue;
      }
      if (consumedInventoryStarts && inline.inventoryStarts) {
        for (const start of inline.inventoryStarts) {
          consumedInventoryStarts.delete(start);
        }
      }
      if (inline.text.length > 0) {
        const leaf: Descendant = withAuthored(
          { text: inline.text },
          inline.revisions
        );

        trackDecodedInline(leaf);
        out.push(leaf);
        lastTextLeaf = leaf;
      }
      continue;
    }
    if (inline.kind === 'mention') {
      const match = decodeNode({
        kind: 'mention',
        ...(inline.label !== undefined ? { label: inline.label } : {}),
        ref: inline.ref,
      });

      if (match) {
        if (match.decoded) {
          const items = Array.isArray(match.decoded)
            ? match.decoded
            : [match.decoded];

          for (const item of items) {
            const wrapped = withAuthored(item, inline.revisions);

            pushInlineVoid(wrapped);
          }
        }
        continue;
      }
      const fallbackText = `@${inline.label ?? inline.ref}`;
      const leaf: Descendant = withAuthored(
        { text: fallbackText },
        inline.revisions
      );

      trackDecodedInline(leaf);
      out.push(leaf);
      lastTextLeaf = leaf;
      continue;
    }
    if (inline.kind === 'link') {
      if (
        isCommentsStory &&
        inline.url.toLowerCase().startsWith('mailto:') &&
        target.elementDecoders.has('mention')
      ) {
        const linkText = inline.children
          .map((child) => (child.kind === 'text' ? child.text : ''))
          .join('')
          .trim();
        const rawMailtoRef = inline.url.slice('mailto:'.length).trim();
        let mailtoRef = rawMailtoRef;

        try {
          mailtoRef = decodeURIComponent(rawMailtoRef);
        } catch {
          // Keep raw value when percent-encoding is malformed.
        }

        if (linkText.startsWith('@') && mailtoRef.length > 0) {
          const label = linkText.slice(1).trim();
          const mentionMatch = decodeNode({
            kind: 'mention',
            ...(label.length > 0 && label !== mailtoRef ? { label } : {}),
            ref: mailtoRef,
          });

          if (mentionMatch) {
            if (mentionMatch.decoded) {
              const items = Array.isArray(mentionMatch.decoded)
                ? mentionMatch.decoded
                : [mentionMatch.decoded];

              for (const item of items) {
                const wrapped = withAuthored(item, inline.revisions);

                pushInlineVoid(wrapped);
              }
            }
            continue;
          }
        }
      }
      const urlDecision = decideUrl('navigation', inline.url);

      if (!urlDecision.ok && urlDecision.reason !== 'empty') {
        if (isScriptCapableUrl(inline.url)) {
          diagnostics.push(
            docxUnsupportedContent({
              action: 'unwrapped',
              feature: 'link',
              impact: 'lossless',
              message:
                'DOCX removed an unsafe link destination and kept its text.',
              part,
            })
          );
        } else {
          recordDroppedProp('href');
        }
        const unwrapped = decodeWordInlines(ctx, inline.children);

        out.push(...unwrapped);
        lastTextLeaf = unwrapped.findLast((n) => isTextNode(n));
        continue;
      }
      let decodedLinkChildren: Descendant[] | undefined;
      const getLinkChildren = () => {
        decodedLinkChildren ??= decodeWordInlines(ctx, inline.children);

        return decodedLinkChildren;
      };
      const linkMatch = decodeNode(
        {
          children: [],
          kind: 'link',
          url: urlDecision.ok ? urlDecision.url : '',
        },
        { decodeInlines: () => getLinkChildren() }
      );

      if (linkMatch) {
        if (linkMatch.decoded) {
          const items = Array.isArray(linkMatch.decoded)
            ? linkMatch.decoded
            : [linkMatch.decoded];

          for (const item of items) {
            const wrapped = withAuthored(item, inline.revisions);

            trackDecodedInline(wrapped);
            out.push(wrapped);
          }
        }
        continue;
      }
      diagnostics.push(
        docxUnsupportedContent({
          action: 'unwrapped',
          feature: 'link',
          impact: 'lossy',
          message:
            'DOCX link was unwrapped because no link plugin is installed.',
          part,
        })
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

export const toDocxImportInlines = (
  isVisible: StoryRevisionHelper['isVisible'],
  inlines: readonly WordInlineNode[]
): DocxImportInline[] => {
  const out: DocxImportInline[] = [];

  for (const inline of inlines) {
    if (
      inline.kind === 'commentStart' ||
      inline.kind === 'commentEnd' ||
      inline.kind === 'commentRef' ||
      inline.kind === 'inlineImageBlock' ||
      inline.kind === 'pageBreak'
    ) {
      continue;
    }
    if (!isVisible(inline.revisions)) continue;
    if (inline.kind === 'text') {
      out.push({
        kind: 'text',
        marks: inline.marks,
        text: inline.text,
      });
    } else if (inline.kind === 'link') {
      out.push({
        children: toDocxImportInlines(isVisible, inline.children),
        kind: 'link',
        url: inline.url,
      });
    } else if (inline.kind === 'inlineEquation') {
      out.push({
        kind: 'inlineEquation',
        latex: inline.latex,
      });
    } else if (inline.kind === 'footnoteReference') {
      out.push({
        kind: 'footnoteReference',
        ref: inline.ref,
      });
    } else if (inline.kind === 'checkbox') {
      out.push({
        checked: inline.checked,
        kind: 'checkbox',
      });
    } else if (inline.kind === 'wordField') {
      out.push({
        instruction: inline.instruction,
        kind: 'wordField',
        text: inline.text,
      });
    } else if (inline.kind === 'mention') {
      out.push({
        kind: 'mention',
        ...(inline.label !== undefined ? { label: inline.label } : {}),
        ref: inline.ref,
      });
    }
  }

  return out;
};

export const decodeIrInlines = (
  ctx: InlineDecodeContext,
  inlines: readonly DocxImportInline[]
): Descendant[] =>
  decodeWordInlines(
    ctx,
    inlines.map((item): WordInlineNode => {
      if (item.kind === 'link') {
        return {
          children: item.children.map((c) => ({
            ...c,
            revisions: [],
          })) as WordInlineNode[],
          kind: 'link',
          revisions: [],
          url: item.url,
        };
      }

      return { ...item, revisions: [] };
    })
  );
