import { isElementNode, isTextNode, type NodeJSON } from '../../../core';
import {
  type IndexPath as Path,
  pathCompare,
  pathEquals,
} from '../aiTree.internal';

export type PathOffsetPoint = Readonly<{
  offset: number;
  path: Path;
}>;

export function spliceMarkerIntoNode(
  node: NodeJSON,
  relativePath: Path,
  offset: number,
  marker: string
): NodeJSON {
  if (relativePath.length === 0) {
    if (!isTextNode(node)) return node;
    const clamped = Math.max(0, Math.min(offset, node.text.length));
    return {
      ...node,
      text: `${node.text.slice(0, clamped)}${marker}${node.text.slice(clamped)}`,
    };
  }
  if (!isElementNode(node)) return node;
  const [childIdx, ...rest] = relativePath;
  if (
    childIdx === undefined ||
    childIdx < 0 ||
    childIdx >= node.children.length
  ) {
    return node;
  }
  return {
    ...node,
    children: node.children.map((child, idx) =>
      idx === childIdx
        ? spliceMarkerIntoNode(child, rest, offset, marker)
        : child
    ),
  };
}

export function sliceNodeTextRange(
  node: NodeJSON,
  basePath: Path,
  start: PathOffsetPoint,
  end: PathOffsetPoint
): NodeJSON | null {
  if (isTextNode(node)) {
    if (
      pathCompare(basePath, start.path) < 0 ||
      pathCompare(basePath, end.path) > 0
    ) {
      return null;
    }
    const lo = pathEquals(basePath, start.path)
      ? Math.max(0, Math.min(start.offset, node.text.length))
      : 0;
    const hi = pathEquals(basePath, end.path)
      ? Math.max(lo, Math.min(end.offset, node.text.length))
      : node.text.length;
    return { ...node, text: node.text.slice(lo, hi) };
  }
  if (isElementNode(node)) {
    const nextChildren: NodeJSON[] = [];
    for (let i = 0; i < node.children.length; i += 1) {
      const sliced = sliceNodeTextRange(
        node.children[i],
        [...basePath, i],
        start,
        end
      );
      if (sliced) nextChildren.push(sliced);
    }
    if (nextChildren.length === 0) return null;
    return { ...node, children: nextChildren };
  }
  return null;
}

function getRelativeDescendant(
  node: NodeJSON,
  relativePath: Path
): NodeJSON | null {
  let cur: NodeJSON = node;
  for (const seg of relativePath) {
    if (!isElementNode(cur) || seg < 0 || seg >= cur.children.length) {
      return null;
    }
    cur = cur.children[seg];
  }
  return cur;
}

function buildForbiddenReplacementMask(a: string, b: string): Uint8Array {
  const mask = new Uint8Array(b.length);
  let hasBracketToken = false;
  const bracketRe = /\[[^[\]\r\n]{1,64}\]|<[^<>\r\n]{1,64}>/g;
  let m: RegExpExecArray | null;
  while ((m = bracketRe.exec(b)) !== null) {
    if (!a.includes(m[0])) {
      hasBracketToken = true;
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  if (!hasBracketToken && !/\s/.test(b) && !a.includes(b)) return mask.fill(1);
  const wordRe = /\S+/g;
  while ((m = wordRe.exec(b)) !== null) {
    if (!m[0].includes('[') && !m[0].includes('<') && !a.includes(m[0])) {
      mask.fill(1, m.index, m.index + m[0].length);
    }
  }
  return mask;
}

function findLongestCommonSubstring(a: string, b: string) {
  if (a.length < 2 || b.length < 2 || a.length * b.length > 200_000) {
    return null;
  }
  const forbiddenB = buildForbiddenReplacementMask(a, b);
  const prev = new Int32Array(b.length + 1);
  let bestLen = 0;
  let bestA = 0;
  let bestB = 0;
  for (let i = 1; i <= a.length; i += 1) {
    const chA = a.charCodeAt(i - 1);
    for (let j = b.length; j >= 1; j -= 1) {
      if (forbiddenB[j - 1] === 0 && chA === b.charCodeAt(j - 1)) {
        const cur = prev[j - 1] + 1;
        prev[j] = cur;
        if (cur > bestLen) {
          bestLen = cur;
          bestA = i - cur;
          bestB = j - cur;
        }
      } else {
        prev[j] = 0;
      }
    }
  }
  return bestLen >= 2 ? { aIdx: bestA, bIdx: bestB, len: bestLen } : null;
}

function mapRawOffsetInSlice(
  rawText: string,
  projText: string,
  rawStart: number,
  rawEnd: number,
  projStart: number,
  projEnd: number,
  rawOffset: number,
  isEnd: boolean
): number {
  let pre = 0;
  const maxPre = Math.min(rawEnd - rawStart, projEnd - projStart);
  while (
    pre < maxPre &&
    rawText.charCodeAt(rawStart + pre) === projText.charCodeAt(projStart + pre)
  ) {
    pre += 1;
  }
  if (rawOffset <= rawStart + pre) {
    return projStart + Math.max(0, rawOffset - rawStart);
  }
  let suf = 0;
  const maxSuf = Math.min(rawEnd - rawStart - pre, projEnd - projStart - pre);
  while (
    suf < maxSuf &&
    rawText.charCodeAt(rawEnd - 1 - suf) ===
      projText.charCodeAt(projEnd - 1 - suf)
  ) {
    suf += 1;
  }
  if (rawOffset >= rawEnd - suf) return projEnd - (rawEnd - rawOffset);
  const midRS = rawStart + pre;
  const midRE = rawEnd - suf;
  const midPS = projStart + pre;
  const midPE = projEnd - suf;
  const lcs = findLongestCommonSubstring(
    rawText.slice(midRS, midRE),
    projText.slice(midPS, midPE)
  );
  if (!lcs) return isEnd ? midPE : midPS;
  const aS = midRS + lcs.aIdx;
  const bS = midPS + lcs.bIdx;
  if (rawOffset < aS) {
    return mapRawOffsetInSlice(
      rawText,
      projText,
      midRS,
      aS,
      midPS,
      bS,
      rawOffset,
      isEnd
    );
  }
  if (rawOffset <= aS + lcs.len) return bS + (rawOffset - aS);
  return mapRawOffsetInSlice(
    rawText,
    projText,
    aS + lcs.len,
    midRE,
    bS + lcs.len,
    midPE,
    rawOffset,
    isEnd
  );
}

export function mapSelectionPointToProjected(
  pt: PathOffsetPoint,
  sourceNode: NodeJSON,
  projectedNode: NodeJSON,
  isEnd: boolean
): PathOffsetPoint {
  const rel = pt.path.slice(1);
  const srcLeaf = getRelativeDescendant(sourceNode, rel);
  const projLeaf = getRelativeDescendant(projectedNode, rel);
  if (!srcLeaf || !projLeaf || !isTextNode(srcLeaf) || !isTextNode(projLeaf)) {
    return pt;
  }
  const clamped = Math.max(0, Math.min(pt.offset, srcLeaf.text.length));
  if (srcLeaf.text === projLeaf.text) {
    return clamped === pt.offset ? pt : { ...pt, offset: clamped };
  }
  const mappedOffset = mapRawOffsetInSlice(
    srcLeaf.text,
    projLeaf.text,
    0,
    srcLeaf.text.length,
    0,
    projLeaf.text.length,
    clamped,
    isEnd
  );
  return { ...pt, offset: mappedOffset };
}
