import { type Descendant, isTextNode } from '../../../core';
import { docxUnsupportedContent } from '../../internal/diagnostics';
import type {
  DocxFormatDiagnosticInput,
  DocxImportInline,
} from '../../internal/docxMappingTypes.internal';
import {
  decideUrl,
  isScriptCapableUrl,
} from '../../internal/listAndTableHelpers.internal';
import type { AuthoredMark } from '../../internal/plateAdapter.internal';
import type { DocxDiagnostic } from '../../internal/types';
import { decodeDocxRunMarks } from './importDocxBlockProps.internal';
import type { StoryRevisionHelper } from './importDocxRevisionHelper.internal';
import type { StoryAnchorState } from './importDocxStoryAnchors.internal';
import type {
  DecodeDocxNode,
  DocxStoryTargetContext,
} from './importDocxTypes.internal';
import type { ActiveWordRevision, WordInlineNode } from './readWordTypes';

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

const EMPTY_REVISIONS: readonly ActiveWordRevision[] = [];

export type DecodableInline = DocxImportInline | WordInlineNode;

export const decodeWordInlines = (
  ctx: InlineDecodeContext,
  inlines: readonly DecodableInline[]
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

      if (pendingStarts.length > 0) flushPendingStartsOnto(before, 0);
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

  const pushDecodedItems = (
    decoded: Descendant | readonly Descendant[] | null,
    revisions: readonly ActiveWordRevision[],
    tracked: boolean
  ) => {
    if (!decoded) return;
    const items = Array.isArray(decoded) ? decoded : [decoded];

    for (const item of items) {
      const wrapped = withAuthored(item, revisions);

      if (tracked) {
        trackDecodedInline(wrapped);
        out.push(wrapped);
      } else {
        pushInlineVoid(wrapped);
      }
    }
  };

  const pushFallbackText = (
    text: string,
    revisions: readonly ActiveWordRevision[]
  ) => {
    const leaf: Descendant = withAuthored({ text }, revisions);

    trackDecodedInline(leaf);
    out.push(leaf);
    lastTextLeaf = leaf;
  };

  const decodeInlineOrFallback = (
    node: DocxImportInline,
    revisions: readonly ActiveWordRevision[],
    options: Readonly<{
      fallback?: () => void;
      onMatched?: () => void;
      tracked?: boolean;
    }> = {}
  ) => {
    const match = decodeNode(node);

    if (match) {
      options.onMatched?.();
      pushDecodedItems(match.decoded, revisions, Boolean(options.tracked));

      return;
    }
    options.fallback?.();
  };

  for (const inline of inlines) {
    const revisions =
      'revisions' in inline ? inline.revisions : EMPTY_REVISIONS;

    if (!isVisible(revisions)) continue;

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
        addAnchor(emptyLeaf, { id: inline.id, kind: anchorKind, offset: 0 });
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

      if ('formatRevision' in inline && inline.formatRevision) {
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
        withAuthored({ ...chosenProps, text: inline.text }, revisions),
        formatTags
      );

      flushPendingStartsOnto(leaf);
      out.push(leaf);
      lastTextLeaf = leaf;
      continue;
    }
    if (inline.kind === 'inlineEquation') {
      decodeInlineOrFallback(
        { kind: 'inlineEquation', latex: inline.latex },
        revisions,
        { fallback: () => pushFallbackText(inline.latex, revisions) }
      );
      continue;
    }
    if (inline.kind === 'footnoteReference') {
      decodeInlineOrFallback(
        { kind: 'footnoteReference', ref: inline.ref },
        revisions,
        { tracked: true }
      );
      continue;
    }
    if (inline.kind === 'checkbox') {
      decodeInlineOrFallback(
        { checked: inline.checked, kind: 'checkbox' },
        revisions,
        {
          fallback: () =>
            diagnostics.push(
              docxUnsupportedContent({
                action: 'dropped',
                feature: 'checkbox',
                impact: 'lossy',
                message:
                  'DOCX checkbox was dropped because no checkbox plugin is installed.',
                part,
              })
            ),
        }
      );
      continue;
    }
    if (inline.kind === 'wordField') {
      const invStarts =
        'inventoryStarts' in inline ? inline.inventoryStarts : undefined;

      decodeInlineOrFallback(
        {
          instruction: inline.instruction,
          kind: 'wordField',
          text: inline.text,
        },
        revisions,
        {
          fallback: () => {
            if (consumedInventoryStarts && invStarts) {
              for (const start of invStarts) {
                consumedInventoryStarts.delete(start);
              }
            }
            if (inline.text.length > 0) {
              pushFallbackText(inline.text, revisions);
            }
          },
          onMatched: () => {
            if (consumedInventoryStarts && invStarts) {
              for (const start of invStarts) {
                consumedInventoryStarts.add(start);
              }
            }
          },
        }
      );
      continue;
    }
    if (inline.kind === 'mention') {
      decodeInlineOrFallback(
        {
          kind: 'mention',
          ...(inline.label !== undefined ? { label: inline.label } : {}),
          ref: inline.ref,
        },
        revisions,
        {
          fallback: () =>
            pushFallbackText(`@${inline.label ?? inline.ref}`, revisions),
        }
      );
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
            pushDecodedItems(mentionMatch.decoded, revisions, false);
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
        pushDecodedItems(linkMatch.decoded, revisions, true);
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
