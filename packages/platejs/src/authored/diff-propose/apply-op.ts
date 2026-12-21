import {
  cloneValue,
  type Descendant,
  type Editor,
  type ElementNode,
  getNodeAtDoc,
  isElementNode,
  isTextNode,
  LockPolicyPort,
  type Path,
  sameValue,
  type TextNode,
  type Transaction,
} from '../../core';
import { getBlockPlainText } from '../review/inline';
import {
  DiffOp,
  nonChildPropsPatch,
  type RootDiffOp,
  sameNodeIgnoringId,
  semanticWordDiff,
} from './compare-ops';

export function updateComparisonIndexMap(
  indexMaps: Map<string, number[]>,
  op: RootDiffOp,
  delta: number
): void {
  if (delta === 0) return;
  const idxMap = indexMaps.get(op.root ?? '');
  if (!idxMap) return;
  const startK = op.kind === 'insert' ? op.index : op.index + 1;
  for (let k = startK; k < idxMap.length; k += 1) {
    idxMap[k] += delta;
  }
}

export function createApplyComparisonOp(
  editor: Editor,
  indexMaps: Map<string, number[]>
) {
  const applyOpInTx = (
    tx: Transaction,
    op: RootDiffOp,
    nestedPath?: Path
  ): number => {
    const idxMap = indexMaps.get(op.root ?? '');
    if (!idxMap) return 0;
    const lenBefore =
      op.root === undefined
        ? tx.children().length
        : tx.children(op.root).length;

    if (op.kind === 'modify') {
      const { afterBlock, beforeBlock, root } = op;
      const blockPath = nestedPath ?? [idxMap[op.index]];
      let usedInlineDiff = false;
      if (
        isElementNode(beforeBlock) &&
        isElementNode(afterBlock) &&
        beforeBlock.type === afterBlock.type
      ) {
        const blockPropPatch = nonChildPropsPatch(beforeBlock, afterBlock);
        const hasBlockPropDiff = Object.keys(blockPropPatch).length > 0;
        const sameChildren = sameNodeIgnoringId(
          beforeBlock.children,
          afterBlock.children
        );

        const lockPolicy = editor.getPort(LockPolicyPort);
        if (
          !sameChildren &&
          lockPolicy?.isPathLocked(blockPath, root, {
            includeDescendants: true,
          }) &&
          !lockPolicy.isPathLocked(blockPath, root) &&
          beforeBlock.children.length === afterBlock.children.length &&
          beforeBlock.children.every((child, i) => {
            const next = afterBlock.children[i];
            return (
              isElementNode(child) &&
              isElementNode(next) &&
              child.type === next.type &&
              !editor.kit.schema.isInline(child.type)
            );
          })
        ) {
          // A whole-container replacement would also remove its locked
          // descendants. Diff the matching child blocks in place.
          for (let i = beforeBlock.children.length - 1; i >= 0; i--) {
            const path = [...blockPath, i];
            const beforeChild = beforeBlock.children[i];
            const afterChild = afterBlock.children[i];
            if (
              !lockPolicy.isPathLocked(path, root) &&
              !sameNodeIgnoringId(beforeChild, afterChild)
            ) {
              applyOpInTx(
                tx,
                {
                  ...op,
                  beforeBlock: beforeChild,
                  afterBlock: afterChild,
                },
                path
              );
            }
          }
          if (hasBlockPropDiff) {
            tx.setNodeProps(blockPath, blockPropPatch, root);
          }
          usedInlineDiff = true;
        } else if (sameChildren) {
          if (hasBlockPropDiff) {
            tx.setNodeProps(blockPath, blockPropPatch, root);
          }
          usedInlineDiff = true;
        } else if (
          beforeBlock.children.length > 0 &&
          afterBlock.children.length > 0 &&
          beforeBlock.children.every(isTextNode) &&
          afterBlock.children.every(isTextNode)
        ) {
          const beforeText = getBlockPlainText(beforeBlock);
          const afterText = getBlockPlainText(afterBlock);

          if (beforeText === afterText) {
            type LeafRun = {
              readonly end: number;
              readonly marks: Record<string, unknown>;
              readonly start: number;
            };
            const extractMarks = (leaf: TextNode): Record<string, unknown> => {
              const out: Record<string, unknown> = {};
              for (const [k, v] of Object.entries(leaf)) {
                if (k === 'text' || k === 'authored' || v === undefined) {
                  continue;
                }
                out[k] = v;
              }
              return out;
            };
            const toRuns = (leaves: readonly TextNode[]): LeafRun[] => {
              const runs: LeafRun[] = [];
              let off = 0;
              for (const leaf of leaves) {
                const nextOff = off + leaf.text.length;
                if (nextOff > off) {
                  runs.push({
                    end: nextOff,
                    marks: extractMarks(leaf),
                    start: off,
                  });
                }
                off = nextOff;
              }
              return runs;
            };
            const bRuns = toRuns(beforeBlock.children);
            const aRuns = toRuns(afterBlock.children);
            const boundarySet = new Set<number>([0, beforeText.length]);
            for (const r of bRuns) {
              boundarySet.add(r.start);
              boundarySet.add(r.end);
            }
            for (const r of aRuns) {
              boundarySet.add(r.start);
              boundarySet.add(r.end);
            }
            const boundaries = [...boundarySet].sort((x, y) => x - y);
            const marksAt = (
              runs: readonly LeafRun[],
              pos: number
            ): Record<string, unknown> => {
              for (const r of runs) {
                if (pos >= r.start && pos < r.end) return r.marks;
              }
              return {};
            };
            const diffSegments: Array<{
              readonly end: number;
              readonly patch: Record<string, unknown>;
              readonly start: number;
            }> = [];
            for (let bIdx = 0; bIdx + 1 < boundaries.length; bIdx += 1) {
              const segStart = boundaries[bIdx];
              const segEnd = boundaries[bIdx + 1];
              if (segEnd <= segStart) continue;
              const bm = marksAt(bRuns, segStart);
              const am = marksAt(aRuns, segStart);
              if (sameValue(bm, am)) continue;
              const patch: Record<string, unknown> = {};
              for (const k of Object.keys(bm)) {
                if (!Object.hasOwn(am, k)) patch[k] = undefined;
              }
              for (const [k, v] of Object.entries(am)) {
                if (!Object.hasOwn(bm, k) || !sameValue(bm[k], v)) {
                  patch[k] = v;
                }
              }
              if (Object.keys(patch).length > 0) {
                diffSegments.push({
                  end: segEnd,
                  patch,
                  start: segStart,
                });
              }
            }
            if (diffSegments.length > 0) {
              const splitAtOffset = (targetOff: number): void => {
                const liveBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
                if (!liveBlock || !isElementNode(liveBlock)) return;
                let acc = 0;
                for (let li = 0; li < liveBlock.children.length; li += 1) {
                  const ch = liveBlock.children[li];
                  if (!isTextNode(ch)) continue;
                  const len = ch.text.length;
                  if (targetOff > acc && targetOff < acc + len) {
                    tx.splitLeaf([...blockPath, li], targetOff - acc, root);
                    return;
                  }
                  acc += len;
                }
              };
              const splitPoints = new Set<number>();
              for (const seg of diffSegments) {
                if (seg.start > 0) splitPoints.add(seg.start);
                if (seg.end < beforeText.length) splitPoints.add(seg.end);
              }
              for (const sp of [...splitPoints].sort((x, y) => y - x)) {
                splitAtOffset(sp);
              }
              const liveBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
              if (liveBlock && isElementNode(liveBlock)) {
                let acc = 0;
                for (let li = 0; li < liveBlock.children.length; li += 1) {
                  const ch = liveBlock.children[li];
                  if (!isTextNode(ch)) continue;
                  const len = ch.text.length;
                  const hit = diffSegments.find(
                    (seg) => acc >= seg.start && acc + len <= seg.end
                  );
                  if (hit && len > 0) {
                    tx.setLeafMarks([...blockPath, li], hit.patch, root);
                  }
                  acc += len;
                }
              }
            }
            if (hasBlockPropDiff) {
              tx.setNodeProps(blockPath, blockPropPatch, root);
            }
            usedInlineDiff = true;
          } else if (
            beforeText !== afterText &&
            beforeBlock.children.length === 1 &&
            afterBlock.children.length === 1
          ) {
            const chunks = semanticWordDiff(beforeText, afterText);
            const hunks: Array<{
              delLen: number;
              insStr: string;
              offset: number;
            }> = [];
            let curOffset = 0;
            let pendingStart = -1;
            let pendingDel = 0;
            let pendingIns = '';
            const flushPending = () => {
              if (pendingDel > 0 || pendingIns.length > 0) {
                hunks.push({
                  delLen: pendingDel,
                  insStr: pendingIns,
                  offset: pendingStart,
                });
              }
              pendingStart = -1;
              pendingDel = 0;
              pendingIns = '';
            };
            for (const [diffOp, text] of chunks) {
              if (diffOp === DiffOp.Equal) {
                flushPending();
                curOffset += text.length;
              } else if (diffOp === DiffOp.Delete) {
                if (pendingStart === -1) pendingStart = curOffset;
                pendingDel += text.length;
                curOffset += text.length;
              } else if (diffOp === DiffOp.Insert) {
                if (pendingStart === -1) pendingStart = curOffset;
                pendingIns += text;
              }
            }
            flushPending();

            // Apply hunks in reverse offset order, inserting at offset + delLen before deleting at offset
            // so earlier offsets on [...blockPath, 0] stay valid and deleted text precedes inserted text.
            for (let h = hunks.length - 1; h >= 0; h -= 1) {
              const hunk = hunks[h];
              if (hunk.insStr.length > 0) {
                tx.insertText(
                  [...blockPath, 0],
                  hunk.offset + hunk.delLen,
                  hunk.insStr,
                  root
                );
              }
              if (hunk.delLen > 0) {
                tx.deleteText(
                  [...blockPath, 0],
                  hunk.offset,
                  hunk.delLen,
                  root
                );
              }
            }
            if (hasBlockPropDiff) {
              tx.setNodeProps(blockPath, blockPropPatch, root);
            }
            usedInlineDiff = true;
          }
        } else {
          // Inline elements (e.g. links): diff wrap, unwrap, and inline element prop updates
          // when plain text matches and every element child is an inline container of text.
          const beforeText = getBlockPlainText(beforeBlock);
          const afterText = getBlockPlainText(afterBlock);
          const isInlineLeafChildren = (list: readonly Descendant[]) =>
            list.every(
              (ch) =>
                isTextNode(ch) ||
                (isElementNode(ch) &&
                  ch.children.length > 0 &&
                  ch.children.every(isTextNode))
            );
          if (
            beforeText === afterText &&
            beforeText.length > 0 &&
            isInlineLeafChildren(beforeBlock.children) &&
            isInlineLeafChildren(afterBlock.children)
          ) {
            type InlineSpan = {
              readonly childIdx: number;
              readonly end: number;
              readonly node: ElementNode;
              readonly start: number;
              readonly type: string;
            };
            const collectInlines = (
              list: readonly Descendant[]
            ): InlineSpan[] => {
              const spans: InlineSpan[] = [];
              let off = 0;
              for (let ci = 0; ci < list.length; ci += 1) {
                const ch = list[ci];
                if (isTextNode(ch)) {
                  off += ch.text.length;
                } else if (isElementNode(ch)) {
                  const len = getBlockPlainText(ch).length;
                  spans.push({
                    childIdx: ci,
                    end: off + len,
                    node: ch,
                    start: off,
                    type: ch.type,
                  });
                  off += len;
                }
              }
              return spans;
            };
            const beforeInlines = collectInlines(beforeBlock.children);
            const afterInlines = collectInlines(afterBlock.children);
            const matchedAfterInlines = new Set<number>();
            const matchedBeforeInlines = new Set<number>();
            const propUpdates: Array<{
              readonly childIdx: number;
              readonly patch: Record<string, unknown>;
            }> = [];
            let inlineChildrenCompatible = true;
            for (let bi = 0; bi < beforeInlines.length; bi += 1) {
              const bSpan = beforeInlines[bi];
              const ai = afterInlines.findIndex(
                (aSpan, idx) =>
                  !matchedAfterInlines.has(idx) &&
                  aSpan.start === bSpan.start &&
                  aSpan.end === bSpan.end &&
                  aSpan.type === bSpan.type
              );
              if (ai !== -1) {
                matchedBeforeInlines.add(bi);
                matchedAfterInlines.add(ai);
                const aSpan = afterInlines[ai];
                if (
                  !sameNodeIgnoringId(bSpan.node.children, aSpan.node.children)
                ) {
                  inlineChildrenCompatible = false;
                  break;
                }
                const inlinePatch = nonChildPropsPatch(bSpan.node, aSpan.node);
                if (Object.keys(inlinePatch).length > 0) {
                  propUpdates.push({
                    childIdx: bSpan.childIdx,
                    patch: inlinePatch,
                  });
                }
              }
            }
            const toUnwrap = beforeInlines.filter(
              (_, idx) => !matchedBeforeInlines.has(idx)
            );
            const toWrap = afterInlines.filter(
              (_, idx) => !matchedAfterInlines.has(idx)
            );
            if (inlineChildrenCompatible) {
              for (const upd of propUpdates) {
                tx.setNodeProps([...blockPath, upd.childIdx], upd.patch, root);
              }
              for (const u of toUnwrap) {
                tx.nodes.unwrap({ at: [...blockPath, u.childIdx], root });
              }
              const sortedWraps = [...toWrap].sort((a, b) => b.start - a.start);
              let wrapsOk = true;
              for (const w of sortedWraps) {
                const splitAtOffset = (targetOff: number): void => {
                  const liveBlock = getNodeAtDoc(
                    tx.getValue(),
                    blockPath,
                    root
                  );
                  if (!liveBlock || !isElementNode(liveBlock)) return;
                  let acc = 0;
                  for (let ci = 0; ci < liveBlock.children.length; ci += 1) {
                    const ch = liveBlock.children[ci];
                    const len = getBlockPlainText(ch).length;
                    if (
                      isTextNode(ch) &&
                      targetOff > acc &&
                      targetOff < acc + len
                    ) {
                      tx.splitLeaf([...blockPath, ci], targetOff - acc, root);
                      return;
                    }
                    acc += len;
                  }
                };
                splitAtOffset(w.end);
                splitAtOffset(w.start);
                const liveBlock = getNodeAtDoc(tx.getValue(), blockPath, root);
                if (!liveBlock || !isElementNode(liveBlock)) {
                  wrapsOk = false;
                  break;
                }
                let acc = 0;
                let targetCi = -1;
                for (let ci = 0; ci < liveBlock.children.length; ci += 1) {
                  const ch = liveBlock.children[ci];
                  const len = getBlockPlainText(ch).length;
                  if (
                    isTextNode(ch) &&
                    acc === w.start &&
                    acc + len === w.end
                  ) {
                    targetCi = ci;
                    break;
                  }
                  acc += len;
                }
                if (targetCi === -1) {
                  wrapsOk = false;
                  break;
                }
                const wrapperProps: Record<string, unknown> = {};
                for (const [k, v] of Object.entries(w.node)) {
                  if (k === 'children' || k === 'authored' || k === 'id') {
                    continue;
                  }
                  wrapperProps[k] = cloneValue(v);
                }
                tx.nodes.wrap(
                  {
                    ...wrapperProps,
                    children: [],
                    type: w.node.type,
                  },
                  { at: [...blockPath, targetCi], root }
                );
              }
              if (wrapsOk) {
                if (hasBlockPropDiff) {
                  tx.setNodeProps(blockPath, blockPropPatch, root);
                }
                usedInlineDiff = true;
              }
            }
          }
        }
      }
      if (!usedInlineDiff) {
        const parent = blockPath.slice(0, -1);
        const index = blockPath.at(-1);
        if (index === undefined) return 0;
        tx.removeNodes(parent, index, 1, root);
        tx.insertNodes(parent, index, [cloneValue(afterBlock)], root);
      }
    } else if (op.kind === 'delete') {
      const index = idxMap[op.index];
      tx.removeNodes([], index, 1, op.root);
    } else if (op.kind === 'insert') {
      const targetIdx = idxMap[op.index];
      const clamped = Math.max(0, Math.min(targetIdx, lenBefore));
      tx.insertNodes([], clamped, [cloneValue(op.afterBlock)], op.root);
    }

    const lenAfter =
      op.root === undefined
        ? tx.children().length
        : tx.children(op.root).length;
    return lenAfter - lenBefore;
  };

  return applyOpInTx;
}
