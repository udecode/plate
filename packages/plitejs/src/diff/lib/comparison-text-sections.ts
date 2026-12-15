import { DiffOp } from 'diff-match-patch-ts';

import { DocumentIndex } from '../../core/change/document-index';
import { jsonEqual, type JsonRecord } from '../../core/change/json';
import { RootChange, type RootChangeJson } from '../../core/change/root-change';
import {
  isElementNode,
  isTextNode,
  nodeProps,
  type JsonElementNode,
  type JsonNode,
  type JsonTextNode,
  type JsonToken,
} from '../../core/change/tokens';
import type { PropertyModification } from '../../core/change/transform';
import { wordDiff } from './comparison-word-diff';

type FlatUnit =
  | Readonly<{ kind: 'char'; char: string }>
  | Readonly<{ kind: 'close'; nodeKind: 'element' | 'text' }>
  | Readonly<{
      kind: 'open';
      nodeKind: 'element' | 'text';
      props: Readonly<JsonRecord>;
    }>;

type CharMeta = Readonly<{
  inlineIndex: number;
  leafCloseTok: number;
  leafIndex: number;
  leafOpenTok: number;
  leafProps: Readonly<JsonRecord>;
  tokPos: number;
}>;

type FlatStream = Readonly<{
  chars: readonly CharMeta[];
  inlineRanges: ReadonlyMap<
    number,
    Readonly<{ charFrom: number; charTo: number }>
  >;
  text: string;
  units: readonly FlatUnit[];
}>;

type KeptSpan = Readonly<{
  aFrom: number;
  aLeafOpen: number;
  aProps: Readonly<JsonRecord>;
  aTo: number;
  bFrom: number;
  bLeafOpen: number;
  bProps: Readonly<JsonRecord>;
  bTo: number;
}>;

type RootChangeSectionJson = RootChangeJson[number];

const MAX_FINE_TEXT_LENGTH = 16_384;

const isFlatInlineChildren = (nodes: readonly JsonNode[]) =>
  nodes.every(
    (node) =>
      isTextNode(node) ||
      (isElementNode(node) && node.children.every(isTextNode))
  );

const isSimpleTextBlock = (node: JsonNode): node is JsonElementNode =>
  isElementNode(node) &&
  node.children.length > 0 &&
  node.children.some(isTextNode) &&
  isFlatInlineChildren(node.children);

const unitsEqual = (left: FlatUnit, right: FlatUnit): boolean => {
  if (left.kind !== right.kind) return false;
  if (left.kind === 'char' && right.kind === 'char') {
    return left.char === right.char;
  }
  if (left.kind === 'close' && right.kind === 'close') {
    return left.nodeKind === right.nodeKind;
  }
  if (left.kind === 'open' && right.kind === 'open') {
    return (
      left.nodeKind === right.nodeKind && jsonEqual(left.props, right.props)
    );
  }

  return false;
};

const flattenNodes = (nodes: readonly JsonNode[]): FlatStream => {
  const units: FlatUnit[] = [];
  const chars: CharMeta[] = [];
  const inlineRanges = new Map<
    number,
    Readonly<{ charFrom: number; charTo: number }>
  >();
  let text = '';
  let leafIndex = 0;

  const pushTextLeaf = (leaf: JsonTextNode, inlineIndex: number) => {
    const props = nodeProps(leaf);
    const leafOpenTok = units.length;

    units.push({ kind: 'open', nodeKind: 'text', props });
    const leafCloseTok = leafOpenTok + 1 + leaf.text.length;

    for (let at = 0; at < leaf.text.length; at += 1) {
      const char = leaf.text.charAt(at);

      chars.push({
        inlineIndex,
        leafCloseTok,
        leafIndex,
        leafOpenTok,
        leafProps: props,
        tokPos: units.length,
      });
      units.push({ char, kind: 'char' });
    }
    text += leaf.text;
    units.push({ kind: 'close', nodeKind: 'text' });
    leafIndex += 1;
  };

  for (let childIndex = 0; childIndex < nodes.length; childIndex += 1) {
    const child = nodes[childIndex];

    if (isTextNode(child)) {
      pushTextLeaf(child, -1);
      continue;
    }
    const charFrom = chars.length;

    units.push({
      kind: 'open',
      nodeKind: 'element',
      props: nodeProps(child),
    });
    for (const leaf of child.children) {
      if (isTextNode(leaf)) pushTextLeaf(leaf, childIndex);
    }
    units.push({ kind: 'close', nodeKind: 'element' });
    inlineRanges.set(childIndex, { charFrom, charTo: chars.length });
  }

  return { chars, inlineRanges, text, units };
};

const packUnits = (units: readonly FlatUnit[]): JsonToken[] => {
  const tokens: JsonToken[] = [];
  let text = '';
  const flush = () => {
    if (text.length > 0) {
      tokens.push({ kind: 'text', text });
      text = '';
    }
  };

  for (const unit of units) {
    if (unit.kind === 'char') {
      text += unit.char;
    } else {
      flush();
      tokens.push(unit);
    }
  }
  flush();

  return tokens;
};

const propertyDeltaBetween = (
  beforeProps: Readonly<JsonRecord>,
  afterProps: Readonly<JsonRecord>
): NonNullable<RootChangeSectionJson['properties']> | null => {
  const keys = [
    ...new Set([...Object.keys(beforeProps), ...Object.keys(afterProps)]),
  ].toSorted();
  const operations: PropertyModification[] = [];

  for (const key of keys) {
    const hasBefore = Object.hasOwn(beforeProps, key);
    const hasAfter = Object.hasOwn(afterProps, key);

    if (hasBefore && !hasAfter) {
      operations.push({ key, type: 'unset' });
    } else if (!hasBefore || !jsonEqual(beforeProps[key], afterProps[key])) {
      operations.push({ key, type: 'set', value: afterProps[key] });
    }
  }

  return operations.length > 0 ? { operations, version: 1 } : null;
};

const pushSection = (
  sections: RootChangeSectionJson[],
  section: RootChangeSectionJson
) => {
  if (
    section.length === 0 &&
    !section.properties &&
    (!section.replacement || section.replacement.length === 0)
  ) {
    return;
  }
  const previous = sections.at(-1);

  if (
    previous &&
    !previous.properties &&
    !previous.replacement &&
    !section.properties &&
    !section.replacement
  ) {
    sections[sections.length - 1] = {
      length: previous.length + section.length,
    };

    return;
  }
  sections.push(section);
};

const structuralUnitsEqual = (left: FlatUnit, right: FlatUnit): boolean =>
  left.kind !== 'char' && unitsEqual(left, right);

const emitGap = (
  sections: RootChangeSectionJson[],
  beforeUnits: readonly FlatUnit[],
  afterUnits: readonly FlatUnit[],
  bFrom: number,
  bTo: number,
  aFrom: number,
  aTo: number,
  preferSuffix: boolean
) => {
  let bStart = bFrom;
  let bEnd = bTo;
  let aStart = aFrom;
  let aEnd = aTo;
  let suffix = 0;

  if (preferSuffix) {
    while (
      bEnd > bStart &&
      aEnd > aStart &&
      structuralUnitsEqual(beforeUnits[bEnd - 1], afterUnits[aEnd - 1])
    ) {
      bEnd -= 1;
      aEnd -= 1;
      suffix += 1;
    }
    while (
      bStart < bEnd &&
      aStart < aEnd &&
      structuralUnitsEqual(beforeUnits[bStart], afterUnits[aStart])
    ) {
      pushSection(sections, { length: 1 });
      bStart += 1;
      aStart += 1;
    }
  } else {
    while (
      bStart < bEnd &&
      aStart < aEnd &&
      structuralUnitsEqual(beforeUnits[bStart], afterUnits[aStart])
    ) {
      pushSection(sections, { length: 1 });
      bStart += 1;
      aStart += 1;
    }
    while (
      bEnd > bStart &&
      aEnd > aStart &&
      structuralUnitsEqual(beforeUnits[bEnd - 1], afterUnits[aEnd - 1])
    ) {
      bEnd -= 1;
      aEnd -= 1;
      suffix += 1;
    }
  }

  // When a mid-leaf text replacement starts by closing the current leaf and
  // opening a new one with different marks, emit the leaf split before the
  // character replacement so the deleted text stays in its own leaf.
  const bFirst = beforeUnits[bStart];
  const aFirst = afterUnits[aStart];
  const aSecond = afterUnits[aStart + 1];

  if (
    bEnd > bStart &&
    aEnd - aStart > 2 &&
    bFirst?.kind === 'char' &&
    aFirst?.kind === 'close' &&
    aFirst.nodeKind === 'text' &&
    aSecond?.kind === 'open' &&
    aSecond.nodeKind === 'text'
  ) {
    pushSection(sections, {
      length: 0,
      replacement: packUnits(afterUnits.slice(aStart, aStart + 2)),
    });
    aStart += 2;
  }

  if (bEnd > bStart || aEnd > aStart) {
    pushSection(sections, {
      length: bEnd - bStart,
      replacement: packUnits(afterUnits.slice(aStart, aEnd)),
    });
  }
  if (suffix > 0) {
    pushSection(sections, { length: suffix });
  }
};

const emitFromKeptSpans = (
  before: FlatStream,
  after: FlatStream,
  kept: readonly KeptSpan[]
): RootChangeJson => {
  const sections: RootChangeSectionJson[] = [];
  let bCursor = 0;
  let aCursor = 0;

  for (const span of kept) {
    const atLeafStart =
      span.bFrom === span.bLeafOpen + 1 &&
      span.aFrom === span.aLeafOpen + 1 &&
      bCursor <= span.bLeafOpen &&
      aCursor <= span.aLeafOpen;
    const leafPropsDelta =
      atLeafStart && !jsonEqual(span.bProps, span.aProps)
        ? propertyDeltaBetween(span.bProps, span.aProps)
        : null;

    if (leafPropsDelta) {
      emitGap(
        sections,
        before.units,
        after.units,
        bCursor,
        span.bLeafOpen,
        aCursor,
        span.aLeafOpen,
        false
      );
      pushSection(sections, { length: 1, properties: leafPropsDelta });
    } else {
      emitGap(
        sections,
        before.units,
        after.units,
        bCursor,
        span.bFrom,
        aCursor,
        span.aFrom,
        atLeafStart
      );
    }

    pushSection(sections, { length: span.bTo - span.bFrom });
    bCursor = span.bTo;
    aCursor = span.aTo;
  }

  emitGap(
    sections,
    before.units,
    after.units,
    bCursor,
    before.units.length,
    aCursor,
    after.units.length,
    false
  );

  return sections;
};

const buildKeptSpans = (
  before: FlatStream,
  after: FlatStream,
  pairs: ReadonlyArray<readonly [number, number]>
): KeptSpan[] => {
  const spans: KeptSpan[] = [];

  for (const [bChar, aChar] of pairs) {
    const bMeta = before.chars[bChar];
    const aMeta = after.chars[aChar];
    const last = spans.at(-1);

    if (
      last &&
      last.bTo === bMeta.tokPos &&
      last.aTo === aMeta.tokPos &&
      last.bLeafOpen === bMeta.leafOpenTok &&
      last.aLeafOpen === aMeta.leafOpenTok
    ) {
      spans[spans.length - 1] = {
        ...last,
        aTo: aMeta.tokPos + 1,
        bTo: bMeta.tokPos + 1,
      };
    } else {
      spans.push({
        aFrom: aMeta.tokPos,
        aLeafOpen: aMeta.leafOpenTok,
        aProps: aMeta.leafProps,
        aTo: aMeta.tokPos + 1,
        bFrom: bMeta.tokPos,
        bLeafOpen: bMeta.leafOpenTok,
        bProps: bMeta.leafProps,
        bTo: bMeta.tokPos + 1,
      });
    }
  }

  return spans;
};

const diffCharPairs = (
  beforeText: string,
  afterText: string
): Array<readonly [number, number]> => {
  const chunks = wordDiff([beforeText], [afterText]);
  const pairs: Array<readonly [number, number]> = [];
  let bAt = 0;
  let aAt = 0;

  for (const [op, text] of chunks) {
    if (op === DiffOp.Equal) {
      for (let i = 0; i < text.length; i += 1) {
        pairs.push([bAt + i, aAt + i]);
      }
      bAt += text.length;
      aAt += text.length;
    } else if (op === DiffOp.Delete) {
      bAt += text.length;
    } else {
      aAt += text.length;
    }
  }

  return pairs;
};

const inlineText = (node: JsonElementNode) =>
  node.children.map((child) => (isTextNode(child) ? child.text : '')).join('');

const propsWithoutId = (node: JsonElementNode): JsonRecord => {
  const { id: _id, ...rest } = nodeProps(node);

  return rest;
};

const pairInlineElements = (
  beforeChildren: readonly JsonNode[],
  afterChildren: readonly JsonNode[]
): Array<readonly [number, number]> => {
  const beforeInlines: number[] = [];
  const afterInlines: number[] = [];

  beforeChildren.forEach((node, index) => {
    if (isElementNode(node)) beforeInlines.push(index);
  });
  afterChildren.forEach((node, index) => {
    if (isElementNode(node)) afterInlines.push(index);
  });

  if (beforeInlines.length === 0 || afterInlines.length === 0) return [];

  const scores = beforeInlines.map((bi) => {
    const bEl = beforeChildren[bi] as JsonElementNode;
    const bText = inlineText(bEl);
    const bProps = propsWithoutId(bEl);

    return afterInlines.map((ai) => {
      const aEl = afterChildren[ai] as JsonElementNode;

      if (bEl.type !== aEl.type) return 0;
      const sameId =
        typeof bEl.id === 'string' &&
        typeof aEl.id === 'string' &&
        bEl.id === aEl.id;
      const idBonus = sameId ? 10_000 : 0;
      const aText = inlineText(aEl);
      const aProps = propsWithoutId(aEl);
      const sameProps = jsonEqual(bProps, aProps);

      if (sameProps && jsonEqual(bEl.children, aEl.children)) {
        return 1_000_000 + idBonus;
      }
      if (bText.length === 0 && aText.length === 0) {
        return sameProps ? 500_000 + idBonus : idBonus;
      }
      if (bText.length === 0 || aText.length === 0) return idBonus;
      if (bText === aText) {
        return (sameProps ? 500_000 : 400_000) + idBonus;
      }
      if (sameProps && (aText.includes(bText) || bText.includes(aText))) {
        return 100_000 + Math.min(bText.length, aText.length) + idBonus;
      }

      return idBonus;
    });
  });

  const rows = beforeInlines.length;
  const cols = afterInlines.length;
  const dp = Array.from({ length: rows + 1 }, () => new Float64Array(cols + 1));

  for (let r = rows - 1; r >= 0; r -= 1) {
    for (let c = cols - 1; c >= 0; c -= 1) {
      const take =
        scores[r][c] > 0
          ? scores[r][c] + dp[r + 1][c + 1]
          : Number.NEGATIVE_INFINITY;

      dp[r][c] = Math.max(take, dp[r + 1][c], dp[r][c + 1]);
    }
  }

  const result: Array<readonly [number, number]> = [];
  let r = 0;
  let c = 0;

  while (r < rows && c < cols) {
    const take =
      scores[r][c] > 0
        ? scores[r][c] + dp[r + 1][c + 1]
        : Number.NEGATIVE_INFINITY;

    if (take >= dp[r + 1][c] && take >= dp[r][c + 1]) {
      result.push([beforeInlines[r], afterInlines[c]]);
      r += 1;
      c += 1;
    } else if (dp[r + 1][c] >= dp[r][c + 1]) {
      r += 1;
    } else {
      c += 1;
    }
  }

  return result;
};

const rawBetween = (
  before: readonly JsonNode[],
  after: readonly JsonNode[]
): RootChangeJson =>
  RootChange.betweenWhole(
    DocumentIndex.fromValue(before),
    DocumentIndex.fromValue(after)
  ).toJSON();

const diffInlineGap = (
  beforeGap: readonly JsonNode[],
  afterGap: readonly JsonNode[]
): RootChangeJson => {
  if (jsonEqual(beforeGap, afterGap)) {
    const { length } = flattenNodes(beforeGap).units;

    return length > 0 ? [{ length }] : [];
  }
  if (beforeGap.length === 0 || afterGap.length === 0) {
    return rawBetween(beforeGap, afterGap);
  }

  const beforeHasInline = beforeGap.some(isElementNode);
  const afterHasInline = afterGap.some(isElementNode);

  if (beforeHasInline && afterHasInline) {
    return rawBetween(beforeGap, afterGap);
  }

  const before = flattenNodes(beforeGap);
  const after = flattenNodes(afterGap);

  if (
    before.text.length + after.text.length > MAX_FINE_TEXT_LENGTH ||
    (before.text.length === 0 && after.text.length === 0)
  ) {
    return rawBetween(beforeGap, afterGap);
  }

  // Pure text leaves with identical characters: RootChange.betweenWhole handles
  // property/split alignment directly.
  if (!beforeHasInline && !afterHasInline && before.text === after.text) {
    return rawBetween(beforeGap, afterGap);
  }

  const rawPairs = diffCharPairs(before.text, after.text);

  if (rawPairs.length === 0) {
    return rawBetween(beforeGap, afterGap);
  }

  // For unpaired inline elements on one side (wrap or unwrap), keep characters
  // inside an inline element only when the entire non-empty inline element
  // aligns contiguously with matching marks on the other side.
  let filteredPairs = rawPairs;

  if (afterHasInline || beforeHasInline) {
    const blocked = new Set<number>();
    const mapOther = new Map<number, number>(
      afterHasInline
        ? rawPairs.map(([b, a]) => [a, b])
        : rawPairs.map(([b, a]) => [b, a])
    );
    const wrappedSide = afterHasInline ? after : before;
    const plainSide = afterHasInline ? before : after;

    for (const { charFrom, charTo } of wrappedSide.inlineRanges.values()) {
      const len = charTo - charFrom;

      if (len === 0) continue;
      let valid = true;
      let prevOther = -1;

      for (let at = charFrom; at < charTo; at += 1) {
        const other = mapOther.get(at);

        if (
          other === undefined ||
          (prevOther !== -1 && other !== prevOther + 1) ||
          !jsonEqual(
            wrappedSide.chars[at].leafProps,
            plainSide.chars[other].leafProps
          )
        ) {
          valid = false;
          break;
        }
        prevOther = other;
      }
      if (!valid) {
        for (let at = charFrom; at < charTo; at += 1) blocked.add(at);
      }
    }

    if (blocked.size > 0) {
      filteredPairs = rawPairs.filter(([b, a]) =>
        afterHasInline ? !blocked.has(a) : !blocked.has(b)
      );
    }
  }

  if (filteredPairs.length === 0) {
    return rawBetween(beforeGap, afterGap);
  }

  const kept = buildKeptSpans(before, after, filteredPairs);

  return emitFromKeptSpans(before, after, kept);
};

const inlineChildrenSections = (
  beforeChildren: readonly JsonNode[],
  afterChildren: readonly JsonNode[]
): RootChangeJson | null => {
  if (
    !isFlatInlineChildren(beforeChildren) ||
    !isFlatInlineChildren(afterChildren)
  ) {
    return null;
  }

  const pairs = pairInlineElements(beforeChildren, afterChildren);
  const sections: RootChangeSectionJson[] = [];
  let bAt = 0;
  let aAt = 0;

  for (const [bi, ai] of pairs) {
    for (const section of diffInlineGap(
      beforeChildren.slice(bAt, bi),
      afterChildren.slice(aAt, ai)
    )) {
      pushSection(sections, section);
    }

    const bEl = beforeChildren[bi] as JsonElementNode;
    const aEl = afterChildren[ai] as JsonElementNode;
    const propsDelta = propertyDeltaBetween(nodeProps(bEl), nodeProps(aEl));

    if (propsDelta) {
      pushSection(sections, { length: 1, properties: propsDelta });
    } else {
      pushSection(sections, { length: 1 });
    }
    for (const section of diffInlineGap(bEl.children, aEl.children)) {
      pushSection(sections, section);
    }
    pushSection(sections, { length: 1 });
    bAt = bi + 1;
    aAt = ai + 1;
  }

  for (const section of diffInlineGap(
    beforeChildren.slice(bAt),
    afterChildren.slice(aAt)
  )) {
    pushSection(sections, section);
  }

  return sections;
};

/**
 * Fine-grained `RootChangeJson` for a matched text block or pure text-leaf run
 * so multiple edits, mark + text edits, inline wraps/unwraps, and paired
 * inline edits do not collapse unchanged middle text or splice across inline
 * elements. Returns `null` when the general `RootChange.betweenWhole` path
 * should run instead.
 */
export const textBlockSectionsBetween = (
  before: readonly JsonNode[],
  after: readonly JsonNode[]
): RootChangeJson | null => {
  if (
    before.length > 0 &&
    after.length > 0 &&
    before.every(isTextNode) &&
    after.every(isTextNode)
  ) {
    return inlineChildrenSections(before, after);
  }

  if (
    before.length === 1 &&
    after.length === 1 &&
    isSimpleTextBlock(before[0]) &&
    isSimpleTextBlock(after[0])
  ) {
    const [bBlock] = before;
    const [aBlock] = after;
    const childSections = inlineChildrenSections(
      bBlock.children,
      aBlock.children
    );

    if (!childSections) return null;
    const openDelta = propertyDeltaBetween(
      nodeProps(bBlock),
      nodeProps(aBlock)
    );
    const sections: RootChangeSectionJson[] = [];

    pushSection(
      sections,
      openDelta ? { length: 1, properties: openDelta } : { length: 1 }
    );
    for (const section of childSections) pushSection(sections, section);
    pushSection(sections, { length: 1 });

    return sections;
  }

  return null;
};
