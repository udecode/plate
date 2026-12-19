import { ElementApi, TextApi, type Descendant } from '../../../core';
import type {
  EditorDocumentValue,
  EditorStateSchemaApi,
  Value,
} from '../../internal/plateAdapter.internal';
import { movedStandingOfMarks } from './substituteReviewBindings';
import type {
  ReviewNormalizedBlock as NormalizedBlock,
  ReviewTreeNormalizer,
} from './verifyReviewNormalize';

export const createReviewTreeMatcher = (normalizer: ReviewTreeNormalizer) => {
  const {
    columnWidthsMatch,
    defaultBlockType,
    imageDimensionsMatch,
    inlineTokensMatch,
    isNormalizedListedNonPlainQuote,
    listLevelsMatch,
    normalizeTree,
    tabStopsMatch,
    twipScalarMatch,
  } = normalizer;

  const isEmptyNormalizedBlock = (block: NormalizedBlock): boolean => {
    if (block.type === defaultBlockType && block.isLeaf) {
      return block.inlines.length === 0 && block.otherProps === '';
    }
    if (block.type === 'blockquote' && !block.isLeaf) {
      return block.children.every(isEmptyNormalizedBlock);
    }

    return false;
  };
  const isEmptyNormalizedTableRow = (block: NormalizedBlock): boolean =>
    block.type === 'tableRow' &&
    !block.isLeaf &&
    block.children.every(
      (cell) =>
        cell.type === 'tableCell' &&
        cell.backgroundColor === '' &&
        cell.children.every(isEmptyNormalizedBlock)
    );
  const stripHiddenRevisionEmpties = (
    reviewBlocks: readonly NormalizedBlock[],
    wordBlocks: readonly NormalizedBlock[],
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): readonly NormalizedBlock[] => {
    let next = wordBlocks;

    if (
      stripEmptyParagraphs &&
      next.length > reviewBlocks.length &&
      next.some(isEmptyNormalizedBlock)
    ) {
      const filtered = next.filter((block) => !isEmptyNormalizedBlock(block));

      if (filtered.length === reviewBlocks.length) {
        next = filtered;
      }
    }
    if (
      stripEmptyTableRows &&
      next.length > reviewBlocks.length &&
      next.some(isEmptyNormalizedTableRow)
    ) {
      const filtered = next.filter(
        (block) => !isEmptyNormalizedTableRow(block)
      );

      if (filtered.length === reviewBlocks.length) {
        next = filtered;
      }
    }

    return next;
  };
  const singleNormalizedBlockMatches = (
    a: NormalizedBlock,
    b: NormalizedBlock,
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): boolean => {
    if (
      a.type !== b.type ||
      a.isLeaf !== b.isLeaf ||
      a.level !== b.level ||
      a.checked !== b.checked ||
      a.url !== b.url ||
      a.alt !== b.alt ||
      a.latex !== b.latex ||
      a.ref !== b.ref ||
      a.textAlign !== b.textAlign ||
      a.lineHeight !== b.lineHeight ||
      a.listType !== b.listType ||
      a.listStyle !== b.listStyle ||
      a.listRestart !== b.listRestart ||
      !listLevelsMatch(a, b) ||
      a.columnWidthsRaw !== b.columnWidthsRaw ||
      !columnWidthsMatch(a.columnWidths, b.columnWidths) ||
      !twipScalarMatch(a.indentStart, b.indentStart) ||
      !twipScalarMatch(a.indentEnd, b.indentEnd) ||
      !twipScalarMatch(a.firstLineIndent, b.firstLineIndent) ||
      !twipScalarMatch(a.spaceBefore, b.spaceBefore) ||
      !twipScalarMatch(a.spaceAfter, b.spaceAfter) ||
      !tabStopsMatch(a.tabStops, b.tabStops) ||
      a.imageRawWidth !== b.imageRawWidth ||
      a.imageRawHeight !== b.imageRawHeight ||
      !imageDimensionsMatch(a.imageWidth, b.imageWidth) ||
      !imageDimensionsMatch(a.imageHeight, b.imageHeight) ||
      a.colSpan !== b.colSpan ||
      a.rowSpan !== b.rowSpan ||
      a.backgroundColor !== b.backgroundColor ||
      a.otherProps !== b.otherProps
    ) {
      return false;
    }
    if (!a.ignoreIndent && !b.ignoreIndent && a.indent !== b.indent) {
      return false;
    }

    return (
      inlineTokensMatch(a.inlines, b.inlines) &&
      normalizedBlocksMatch(
        a.children,
        b.children,
        stripEmptyParagraphs,
        stripEmptyTableRows
      )
    );
  };
  const matchListedNonPlainQuoteLocally = (
    quote: NormalizedBlock,
    wordBlocks: readonly NormalizedBlock[],
    startIdx: number,
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): number => {
    const marker = wordBlocks[startIdx];

    if (
      !marker ||
      !isEmptyNormalizedBlock(marker) ||
      marker.type !== defaultBlockType ||
      marker.listType !== quote.listType ||
      marker.listStyle !== quote.listStyle ||
      marker.listRestart !== quote.listRestart ||
      marker.indent !== quote.indent
    ) {
      return -1;
    }
    let cursor = startIdx + 1;

    for (const child of quote.children) {
      if (cursor >= wordBlocks.length) return -1;
      const wordBlock = wordBlocks[cursor];

      if (
        child.type === defaultBlockType &&
        wordBlock.type === 'blockquote' &&
        wordBlock.children.length === 1 &&
        singleNormalizedBlockMatches(
          { ...child, ignoreIndent: true },
          { ...wordBlock.children[0], ignoreIndent: true },
          stripEmptyParagraphs,
          stripEmptyTableRows
        )
      ) {
        cursor += 1;
        continue;
      }
      if (
        !singleNormalizedBlockMatches(
          { ...child, ignoreIndent: true },
          { ...wordBlock, ignoreIndent: true },
          stripEmptyParagraphs,
          stripEmptyTableRows
        )
      ) {
        return -1;
      }
      cursor += 1;
      if (
        child.type === 'table' &&
        cursor < wordBlocks.length &&
        isEmptyNormalizedBlock(wordBlocks[cursor]) &&
        wordBlocks[cursor].listType === undefined
      ) {
        cursor += 1;
      }
    }

    return cursor;
  };
  const normalizedBlocksMatch = (
    reviewBlocks: readonly NormalizedBlock[],
    wordBlocks: readonly NormalizedBlock[],
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): boolean => {
    const alignedWordBlocks = stripHiddenRevisionEmpties(
      reviewBlocks,
      wordBlocks,
      stripEmptyParagraphs,
      stripEmptyTableRows
    );
    let wordIdx = 0;

    for (const a of reviewBlocks) {
      if (isNormalizedListedNonPlainQuote(a)) {
        const nextIdx = matchListedNonPlainQuoteLocally(
          a,
          alignedWordBlocks,
          wordIdx,
          stripEmptyParagraphs,
          stripEmptyTableRows
        );

        if (nextIdx !== -1) {
          wordIdx = nextIdx;
          continue;
        }
      }
      if (wordIdx >= alignedWordBlocks.length) return false;
      if (
        !singleNormalizedBlockMatches(
          a,
          alignedWordBlocks[wordIdx],
          stripEmptyParagraphs,
          stripEmptyTableRows
        )
      ) {
        return false;
      }
      wordIdx += 1;
    }

    return wordIdx === alignedWordBlocks.length;
  };
  const treesMatch = (
    reviewNodes: readonly Descendant[],
    wordNodes: readonly Descendant[],
    stripEmptyParagraphs: boolean,
    stripEmptyTableRows: boolean
  ): boolean =>
    normalizedBlocksMatch(
      normalizeTree(reviewNodes),
      normalizeTree(wordNodes),
      stripEmptyParagraphs,
      stripEmptyTableRows
    );

  return treesMatch;
};

export const verifyReviewAuthorInvariants = <V extends Value>({
  editorSchema,
  hasWordRevisions,
  nativeRawReview,
  nativeReview,
  resolveAuthorName,
  review,
  wordRevisionAuthors,
}: Readonly<{
  editorSchema: EditorStateSchemaApi;
  hasWordRevisions: boolean;
  nativeRawReview: EditorDocumentValue<V>;
  nativeReview: EditorDocumentValue<V>;
  resolveAuthorName: (userId: string) => string;
  review: EditorDocumentValue<V>;
  wordRevisionAuthors: ReadonlySet<string>;
}>): boolean => {
  const collectAuthoredAuthors = (
    nodes: readonly Descendant[],
    excludeKinds: ReadonlySet<string>,
    out = new Set<string>()
  ): Set<string> => {
    const addFromOver = (over: unknown): void => {
      if (!Array.isArray(over)) return;
      for (const item of over) {
        if (Array.isArray(item)) {
          addFromOver(item);
          continue;
        }
        if (!item || typeof item !== 'object') continue;
        const rec = item as Record<string, unknown>;

        if (typeof rec.author === 'string') out.add(rec.author);
        if (rec.member && typeof rec.member === 'object') {
          const member = rec.member as Record<string, unknown>;

          if (
            typeof member.author === 'string' &&
            (typeof member.kind !== 'string' || !excludeKinds.has(member.kind))
          ) {
            out.add(member.author);
          }
        }
      }
    };

    for (const node of nodes) {
      const record = node as Record<string, unknown>;

      if (Array.isArray(record.authored)) {
        const movedStandingOf = excludeKinds.has('moved')
          ? movedStandingOfMarks(record.authored)
          : null;

        for (const member of record.authored) {
          if (!member || typeof member !== 'object' || Array.isArray(member)) {
            continue;
          }
          const entry = member as Record<string, unknown>;

          if (typeof entry.kind === 'string' && excludeKinds.has(entry.kind)) {
            continue;
          }
          if (
            movedStandingOf &&
            entry.kind === 'insert' &&
            typeof entry.change === 'string' &&
            typeof entry.at === 'number' &&
            movedStandingOf.has(JSON.stringify([entry.change, entry.at]))
          ) {
            continue;
          }
          if (typeof entry.author === 'string') {
            out.add(entry.author);
          }
          addFromOver(entry.over);
        }
      }
      if (ElementApi.isElement(node)) {
        collectAuthoredAuthors(node.children, excludeKinds, out);
      }
    }

    return out;
  };
  const collectAuthorEditSegments = (
    nodes: readonly Descendant[],
    ancestorInsAuthors: ReadonlySet<string> = new Set(),
    ancestorDelAuthors: ReadonlySet<string> = new Set(),
    ancestorFormatAuthors: ReadonlySet<string> = new Set(),
    out = {
      del: new Map<string, string[]>(),
      dual: new Map<string, string[]>(),
      formatText: new Map<string, string[]>(),
      ins: new Map<string, string[]>(),
      touchedText: new Map<string, string[]>(),
      voids: new Map<string, number>(),
    },
    mapAuthor: (userId: string) => string = (userId) => userId
  ): {
    del: Map<string, string[]>;
    dual: Map<string, string[]>;
    formatText: Map<string, string[]>;
    ins: Map<string, string[]>;
    touchedText: Map<string, string[]>;
    voids: Map<string, number>;
  } => {
    const pushText = (
      map: Map<string, string[]>,
      key: string,
      text: string
    ) => {
      let list = map.get(key);

      if (!list) {
        list = [];
        map.set(key, list);
      }
      list.push(text);
    };
    const bumpVoid = (key: string) => {
      out.voids.set(key, (out.voids.get(key) ?? 0) + 1);
    };

    for (const node of nodes) {
      const record = node as Record<string, unknown>;
      const ownIns = new Set<string>();
      const ownDel = new Set<string>();
      const ownFormat = new Set<string>();

      if (Array.isArray(record.authored)) {
        const movedStandingOf = movedStandingOfMarks(record.authored);
        for (const member of record.authored) {
          if (!member || typeof member !== 'object') continue;
          const { at, author, change, kind } = member as Record<
            string,
            unknown
          >;

          if (typeof author !== 'string') continue;
          const resolved = mapAuthor(author);

          if (kind === 'insert') {
            if (
              typeof change === 'string' &&
              typeof at === 'number' &&
              movedStandingOf.has(JSON.stringify([change, at]))
            ) {
              continue;
            }
            ownIns.add(resolved);
          } else if (kind === 'delete') ownDel.add(resolved);
          else if (
            kind === 'format' ||
            kind === 'wrap' ||
            kind === 'unwrap' ||
            kind === 'as'
          ) {
            ownFormat.add(resolved);
          }
        }
      }
      const insAuthors = ownIns.size > 0 ? ownIns : ancestorInsAuthors;
      const delAuthors = ownDel.size > 0 ? ownDel : ancestorDelAuthors;
      const formatAuthors =
        ownFormat.size > 0
          ? new Set([...ancestorFormatAuthors, ...ownFormat])
          : ancestorFormatAuthors;

      if (TextApi.isText(node)) {
        if (node.text.length > 0) {
          for (const author of insAuthors) {
            pushText(out.touchedText, author, node.text);
          }
          for (const author of delAuthors) {
            pushText(out.touchedText, author, node.text);
          }
          for (const author of formatAuthors) {
            pushText(out.formatText, author, node.text);
            pushText(out.touchedText, author, node.text);
          }
          if (insAuthors.size > 0 && delAuthors.size === 0) {
            for (const author of insAuthors) {
              pushText(out.ins, author, node.text);
            }
          } else if (delAuthors.size > 0 && insAuthors.size === 0) {
            for (const author of delAuthors) {
              pushText(out.del, author, node.text);
            }
          } else if (insAuthors.size > 0 && delAuthors.size > 0) {
            for (const insAuthor of insAuthors) {
              for (const delAuthor of delAuthors) {
                pushText(out.dual, `${insAuthor}\0${delAuthor}`, node.text);
              }
            }
          }
        }
      } else {
        const isVoidOrObj =
          editorSchema.isVoid(node) || editorSchema.isObject(node);

        if (isVoidOrObj) {
          for (const author of insAuthors) {
            bumpVoid(`${author}\0insert\0${node.type}`);
            if (delAuthors.has(author)) {
              bumpVoid(`${author}\0format\0${node.type}`);
            }
          }
          for (const author of delAuthors) {
            bumpVoid(`${author}\0delete\0${node.type}`);
          }
          for (const author of ownFormat) {
            bumpVoid(`${author}\0format\0${node.type}`);
          }
        }
        if (!editorSchema.isVoid(node)) {
          collectAuthorEditSegments(
            node.children,
            insAuthors,
            delAuthors,
            isVoidOrObj ? ancestorFormatAuthors : formatAuthors,
            out,
            mapAuthor
          );
        }
      }
    }

    return out;
  };
  const segmentsOrderedInText = (
    segments: readonly string[],
    haystack: string
  ): boolean => {
    let offset = 0;

    for (const segment of segments) {
      const found = haystack.indexOf(segment, offset);

      if (found === -1) return false;
      offset = found + segment.length;
    }

    return true;
  };
  if (hasWordRevisions) {
    const nativeAuthors = collectAuthoredAuthors(
      nativeRawReview.children,
      new Set()
    );

    for (const author of wordRevisionAuthors) {
      nativeAuthors.add(author);
    }
    const reviewAuthors = collectAuthoredAuthors(
      review.children,
      new Set(['joined', 'moved'])
    );

    for (const author of reviewAuthors) {
      if (!nativeAuthors.has(resolveAuthorName(author))) return false;
    }
    const reviewAuthorText = collectAuthorEditSegments(
      review.children,
      new Set(),
      new Set(),
      new Set(),
      undefined,
      resolveAuthorName
    );
    const nativeAuthorText = collectAuthorEditSegments(
      nativeRawReview.children
    );

    for (const [author, segments] of reviewAuthorText.ins) {
      const nativeJoined = (nativeAuthorText.ins.get(author) ?? []).join('');

      if (!segmentsOrderedInText(segments, nativeJoined)) {
        return false;
      }
    }
    for (const [author, segments] of reviewAuthorText.del) {
      const nativeJoined = (nativeAuthorText.del.get(author) ?? []).join('');

      if (!segmentsOrderedInText(segments, nativeJoined)) {
        return false;
      }
    }
    for (const [pairKey, segments] of reviewAuthorText.dual) {
      const nativeJoined = (nativeAuthorText.dual.get(pairKey) ?? []).join('');

      if (!segmentsOrderedInText(segments, nativeJoined)) {
        return false;
      }
    }
    for (const [author, segments] of reviewAuthorText.formatText) {
      const nativeTouched = (
        nativeAuthorText.touchedText.get(author) ?? []
      ).join('');

      if (!segmentsOrderedInText(segments, nativeTouched)) {
        return false;
      }
    }
    for (const [voidKey, count] of reviewAuthorText.voids) {
      let nativeCount = nativeAuthorText.voids.get(voidKey) ?? 0;

      if (nativeCount < count) {
        const [author, kind, nodeType] = voidKey.split('\0');

        if (kind === 'format') {
          nativeCount += Math.min(
            nativeAuthorText.voids.get(`${author}\0insert\0${nodeType}`) ?? 0,
            nativeAuthorText.voids.get(`${author}\0delete\0${nodeType}`) ?? 0
          );
        }
      }
      if (nativeCount < count) {
        return false;
      }
    }
  }

  const collectDualMarkedContent = (
    nodes: readonly Descendant[],
    ancestorIns = false,
    ancestorDel = false,
    out = {
      blocks: 0,
      currentSegment: '',
      segments: [] as string[],
      text: '',
    }
  ): {
    blocks: number;
    currentSegment: string;
    segments: string[];
    text: string;
  } => {
    const flushSegment = () => {
      if (out.currentSegment.length > 0) {
        out.segments.push(out.currentSegment);
        out.currentSegment = '';
      }
    };

    for (const node of nodes) {
      const record = node as Record<string, unknown>;
      let hasIns = ancestorIns;
      let hasDel = ancestorDel;

      if (Array.isArray(record.authored)) {
        const movedStandingOf = movedStandingOfMarks(record.authored);
        for (const member of record.authored) {
          if (!member || typeof member !== 'object') continue;
          const { at, change, kind } = member as Record<string, unknown>;

          if (kind === 'insert') {
            if (
              typeof change === 'string' &&
              typeof at === 'number' &&
              movedStandingOf.has(JSON.stringify([change, at]))
            ) {
              continue;
            }
            hasIns = true;
          } else if (kind === 'delete') hasDel = true;
        }
      }
      if (TextApi.isText(node)) {
        if (hasIns && hasDel) {
          if (node.text.length > 0) {
            out.text += node.text;
            out.currentSegment += node.text;
          }
        } else if (node.text.length > 0) {
          flushSegment();
        }
      } else {
        const isInline = editorSchema.isInline(node);

        if (!isInline) flushSegment();
        const isVoidOrObj =
          editorSchema.isVoid(node) || editorSchema.isObject(node);
        const isEmptyDualBlock =
          !isVoidOrObj &&
          hasIns &&
          hasDel &&
          node.children.every((c) => TextApi.isText(c) && c.text.length === 0);

        if ((isVoidOrObj && hasIns && hasDel) || isEmptyDualBlock) {
          out.blocks += 1;
        }
        if (!editorSchema.isVoid(node)) {
          collectDualMarkedContent(node.children, hasIns, hasDel, out);
        }
        if (!isInline) flushSegment();
      }
    }
    flushSegment();

    return out;
  };
  const dualSegmentsBacked = (
    reviewSegments: readonly string[],
    nativeSegments: readonly string[]
  ): boolean => {
    let segIndex = 0;
    let charOffset = 0;

    for (const segment of reviewSegments) {
      let matched = false;

      while (segIndex < nativeSegments.length) {
        const found = nativeSegments[segIndex].indexOf(segment, charOffset);

        if (found !== -1) {
          charOffset = found + segment.length;
          matched = true;
          break;
        }
        segIndex += 1;
        charOffset = 0;
      }
      if (!matched) return false;
    }

    return true;
  };
  const reserveNodeHasUnbackedContent = (node: Descendant): boolean => {
    if (TextApi.isText(node)) {
      return node.text.length > 0;
    }
    if (editorSchema.isVoid(node) || editorSchema.isObject(node)) {
      return true;
    }

    return node.children.some((child) => reserveNodeHasUnbackedContent(child));
  };
  const collectReserveNodes = (
    nodes: readonly Descendant[],
    out: Descendant[] = []
  ): Descendant[] => {
    for (const node of nodes) {
      const record = node as Record<string, unknown>;

      if (Array.isArray(record.authored)) {
        for (const member of record.authored) {
          if (
            member &&
            typeof member === 'object' &&
            (member as Record<string, unknown>).kind === 'reserve' &&
            (member as Record<string, unknown>).node &&
            typeof (member as Record<string, unknown>).node === 'object'
          ) {
            out.push((member as Record<string, unknown>).node as Descendant);
          }
        }
      }
      if (ElementApi.isElement(node)) {
        collectReserveNodes(node.children, out);
      }
    }

    return out;
  };

  const reviewDual = collectDualMarkedContent(review.children);
  const nativeDual = collectDualMarkedContent(nativeReview.children);

  if (
    reviewDual.text.length > nativeDual.text.length ||
    !dualSegmentsBacked(reviewDual.segments, nativeDual.segments) ||
    reviewDual.blocks > nativeDual.blocks
  ) {
    return false;
  }
  const reserveNodes = collectReserveNodes(review.children);
  const reserveRecordMap = review.records?.['authored-reserves'];

  if (reserveRecordMap && typeof reserveRecordMap === 'object') {
    for (const entry of Object.values(reserveRecordMap)) {
      if (
        entry &&
        typeof entry === 'object' &&
        'node' in entry &&
        entry.node &&
        typeof entry.node === 'object'
      ) {
        reserveNodes.push(entry.node as Descendant);
      }
    }
  }
  if (reserveNodes.some((node) => reserveNodeHasUnbackedContent(node))) {
    return false;
  }

  return true;
};
