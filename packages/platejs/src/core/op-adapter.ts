/**
 * TEMPORARY BRIDGE (Wave 0C -> delete in Wave 2 atomic cutover).
 *
 * Translates between legacy path-addressed `DocumentValue` / `Step[]` and
 * the Wave 0C ID-addressed `OpDoc` / `Op[]` / `ChangeSet` kernel, including
 * round-trip bridging for `sync/local/eg-walker.ts`.
 */

import { cloneValue, getNodeAt, sameValue } from './clone';
import {
  applyOp,
  asNodeId,
  type Attrs,
  type ChangeSet,
  createOpDoc,
  findNode,
  type Inline,
  type InlineAtom,
  type InlineText,
  makeMarkChange,
  makeTextChange,
  type MarkOp,
  type Marks,
  type NodeId,
  normalizeAttrs,
  normalizeInline,
  normalizeMarks,
  type Op,
  type OpContainerNode,
  type OpDoc,
  type OpNode,
  type OpTextNode,
  prevGap,
  resolveChildId,
  resolveIdAtPath,
  type Revision,
} from './op';
import { applyStepsToValue } from './steps';
import {
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isTextNode,
  type Step,
  type TextNode,
} from './types';

const CONTAINER_ELEMENT_TYPES = new Set([
  'blockquote',
  'callout',
  'column',
  'column_group',
  'root',
  'table',
  'table_cell',
  'table_col',
  'table_columns',
  'table_row',
  'td',
  'th',
  'tr',
]);

const RESERVED_ELEMENT_KEYS = new Set(['children', 'id', 'type']);

function extractElementAttrs(node: ElementNode): Attrs | undefined {
  const out: Record<string, unknown> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(node)) {
    if (RESERVED_ELEMENT_KEYS.has(k) || v === undefined) continue;
    out[k] = cloneValue(v);
    hasAny = true;
  }
  return hasAny ? normalizeAttrs(out) : undefined;
}

function extractTextMarks(node: TextNode): Marks | undefined {
  const out: Record<string, unknown> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(node)) {
    if (k === 'text' || v === undefined) continue;
    out[k] = cloneValue(v);
    hasAny = true;
  }
  return hasAny ? normalizeMarks(out) : undefined;
}

function isBlockContainerElement(node: ElementNode): boolean {
  if (CONTAINER_ELEMENT_TYPES.has(node.type)) return true;
  if (node.children.length === 0) return false;
  // A block containing any TextNode is a text block; otherwise container.
  return node.children.every((child) => isElementNode(child));
}

function inlineChildrenFromElement(node: ElementNode): readonly Inline[] {
  const out: Inline[] = [];
  for (const child of node.children) {
    if (isTextNode(child)) {
      if (child.text.length === 0) continue;
      const marks = extractTextMarks(child);
      const item: InlineText = {
        kind: 'text',
        ...(marks ? { marks } : {}),
        text: child.text,
      };
      out.push(item);
    } else if (isElementNode(child)) {
      const rawAttrs = extractElementAttrs(child);
      const marks =
        rawAttrs && typeof rawAttrs._inlineMarks === 'object'
          ? normalizeMarks(rawAttrs._inlineMarks as Marks)
          : undefined;
      let cleanAttrs = rawAttrs;
      if (rawAttrs && Object.hasOwn(rawAttrs, '_inlineMarks')) {
        const copy = { ...rawAttrs };
        delete copy._inlineMarks;
        cleanAttrs = normalizeAttrs(copy);
      }
      const atom: InlineAtom = {
        ...(cleanAttrs ? { attrs: cleanAttrs } : {}),
        ...(child.id !== undefined ? { id: asNodeId(child.id) } : {}),
        kind: 'atom',
        ...(marks ? { marks } : {}),
        type: child.type,
      };
      out.push(atom);
    }
  }
  return normalizeInline(out);
}

/** Converts a Plate `ElementNode` to an `OpNode` while preserving omitted IDs as implicit. */
export function elementNodeToOpNode(node: ElementNode): OpNode {
  const attrs = extractElementAttrs(node);
  const id = node.id !== undefined ? asNodeId(node.id) : undefined;
  if (isBlockContainerElement(node)) {
    const children: OpNode[] = [];
    for (const child of node.children) {
      if (isElementNode(child)) {
        children.push(elementNodeToOpNode(child));
      }
    }
    const container: OpContainerNode = {
      ...(attrs ? { attrs } : {}),
      children,
      ...(id !== undefined ? { id } : {}),
      kind: 'container',
      type: node.type,
    };
    return container;
  }
  const textBlock: OpTextNode = {
    ...(attrs ? { attrs } : {}),
    content: inlineChildrenFromElement(node),
    ...(id !== undefined ? { id } : {}),
    kind: 'text',
    type: node.type,
  };
  return textBlock;
}

/** Converts an `OpNode` back into a Plate `ElementNode`. */
export function opNodeToElementNode(node: OpNode): ElementNode {
  const base: Record<string, unknown> = {
    ...(node.attrs ? cloneValue(node.attrs) : {}),
    ...(node.id !== undefined ? { id: node.id } : {}),
    type: node.type,
  };
  if (node.kind === 'container') {
    base.children = node.children.map(opNodeToElementNode);
    return base as unknown as ElementNode;
  }
  const normalized = normalizeInline(node.content);
  if (normalized.length === 0) {
    base.children = [{ text: '' }];
    return base as unknown as ElementNode;
  }
  const children: Descendant[] = normalized.map((item) => {
    if (item.kind === 'text') {
      return {
        ...(item.marks ? cloneValue(item.marks) : {}),
        text: item.text,
      };
    }
    return {
      ...(item.attrs ? cloneValue(item.attrs) : {}),
      ...(item.marks ? { _inlineMarks: cloneValue(item.marks) } : {}),
      ...(item.id !== undefined ? { id: item.id } : {}),
      children: [{ text: '' }],
      type: item.type,
    };
  });
  base.children = children;
  return base as unknown as ElementNode;
}

/** Converts a Plate `DocumentValue` into an `OpDoc` at `baseRev`. */
export function documentValueToOpDoc(
  doc: DocumentValue,
  baseRev: Revision = 0
): OpDoc {
  const children: OpNode[] = [];
  for (const child of doc.children) {
    if (isElementNode(child)) {
      children.push(elementNodeToOpNode(child));
    }
  }
  return createOpDoc(children, baseRev);
}

/** Converts an `OpDoc` back into a Plate `DocumentValue`. */
export function opDocToDocumentValue(doc: OpDoc): DocumentValue {
  return {
    children: doc.root.children.map(opNodeToElementNode),
  };
}

function inlineLeafOffset(block: ElementNode, leafIndex: number): number {
  let offset = 0;
  for (let i = 0; i < leafIndex; i += 1) {
    const child = block.children[i];
    if (!child) break;
    offset += isTextNode(child) ? child.text.length : 1;
  }
  return offset;
}

function blockInlineLength(block: ElementNode): number {
  return inlineLeafOffset(block, block.children.length);
}

let adapterIdCounter = 0;
function mintAdapterId(prefix: string): NodeId {
  adapterIdCounter += 1;
  return asNodeId(`${prefix}_${adapterIdCounter}`);
}

function ensureExplicitIds(node: OpNode): OpNode {
  const id = node.id ?? mintAdapterId('ins');
  if (node.kind === 'text') return { ...node, id };
  return {
    ...node,
    children: node.children.map(ensureExplicitIds),
    id,
  };
}

/**
 * Translates legacy path-addressed `Step[]` authored on `beforeDoc` into a
 * Wave 0C `ChangeSet` of ID-addressed `Op[]`.
 */
export function stepsToOps(
  beforeDoc: DocumentValue,
  steps: readonly Step[],
  baseRev: Revision = 0
): ChangeSet {
  let curDoc = beforeDoc;
  let curOpDoc = documentValueToOpDoc(beforeDoc, baseRev);
  const ops: Op[] = [];

  for (const step of steps) {
    if (step.kind === 'setSelection') continue;

    switch (step.kind) {
      case 'spliceText': {
        const blockPath = step.path.slice(0, -1);
        const leafIdx = step.path.at(-1) ?? 0;
        const block = getNodeAt(curDoc.children, blockPath);
        const leaf = getNodeAt(curDoc.children, step.path);
        const blockId = resolveIdAtPath(curOpDoc, blockPath);
        if (
          block &&
          isElementNode(block) &&
          leaf &&
          isTextNode(leaf) &&
          blockId
        ) {
          const baseLen = blockInlineLength(block);
          const at = inlineLeafOffset(block, leafIdx) + step.offset;
          const marks = extractTextMarks(leaf);
          const insertItems: Inline[] =
            step.insert.length > 0
              ? [
                  {
                    kind: 'text',
                    ...(marks ? { marks } : {}),
                    text: step.insert,
                  },
                ]
              : [];
          const op: Op = {
            change: makeTextChange(
              baseLen,
              at,
              at + step.removed.length,
              insertItems
            ),
            id: blockId,
            type: 'text',
          };
          ops.push(op);
          curOpDoc = applyOp(curOpDoc, op);
        }
        break;
      }
      case 'setLeafMarks': {
        const blockPath = step.path.slice(0, -1);
        const leafIdx = step.path.at(-1) ?? 0;
        const block = getNodeAt(curDoc.children, blockPath);
        const leaf = getNodeAt(curDoc.children, step.path);
        const blockId = resolveIdAtPath(curOpDoc, blockPath);
        if (
          block &&
          isElementNode(block) &&
          leaf &&
          isTextNode(leaf) &&
          blockId &&
          leaf.text.length > 0
        ) {
          const baseLen = blockInlineLength(block);
          const from = inlineLeafOffset(block, leafIdx);
          const to = from + leaf.text.length;
          const markOps: MarkOp[] = [];
          const keys = new Set([
            ...Object.keys(step.prev),
            ...Object.keys(step.next),
          ]);
          for (const key of keys) {
            if (key === 'text') continue;
            const nextVal = Object.hasOwn(step.next, key)
              ? step.next[key]
              : undefined;
            markOps.push({ from, key, to, value: nextVal });
          }
          if (markOps.length > 0) {
            const op: Op = {
              change: makeMarkChange(baseLen, markOps),
              id: blockId,
              type: 'text',
            };
            ops.push(op);
            curOpDoc = applyOp(curOpDoc, op);
          }
        }
        break;
      }
      case 'setProps': {
        const nodeId = resolveIdAtPath(curOpDoc, step.path);
        if (nodeId) {
          const op: Op = {
            id: nodeId,
            set: step.next,
            type: 'attrs',
            was: step.prev,
          };
          ops.push(op);
          curOpDoc = applyOp(curOpDoc, op);
        }
        break;
      }
      case 'spliceChildren': {
        const parentId = resolveIdAtPath(curOpDoc, step.path);
        if (!parentId) break;
        const parentLoc = findNode(curOpDoc, parentId);
        if (!parentLoc) break;

        if (parentLoc.node.kind === 'text') {
          // Inline children splice inside a text block -> translate to TextChange.
          const blockEl = getNodeAt(curDoc.children, step.path);
          if (blockEl && isElementNode(blockEl)) {
            const baseLen = blockInlineLength(blockEl);
            const from = inlineLeafOffset(blockEl, step.index);
            let delLen = 0;
            for (const rem of step.removed) {
              delLen += isTextNode(rem) ? rem.text.length : 1;
            }
            const inserted = inlineChildrenFromElement({
              children: step.insert,
              type: blockEl.type,
            });
            const op: Op = {
              change: makeTextChange(baseLen, from, from + delLen, inserted),
              id: parentId,
              type: 'text',
            };
            ops.push(op);
            curOpDoc = applyOp(curOpDoc, op);
          }
          break;
        }

        // Container children splice: remove then insert.
        for (let i = step.removed.length - 1; i >= 0; i -= 1) {
          const remIdx = step.index + i;
          const freshParentLoc = findNode(curOpDoc, parentId);
          if (!freshParentLoc || freshParentLoc.node.kind !== 'container') {
            break;
          }
          const remId = resolveChildId(freshParentLoc.node, parentId, remIdx);
          const remLoc = findNode(curOpDoc, remId);
          if (!remLoc) break;
          const remOp: Op = {
            id: remId,
            type: 'remove',
            was: { gap: prevGap(curOpDoc, remId), node: remLoc.node },
          };
          ops.push(remOp);
          curOpDoc = applyOp(curOpDoc, remOp);
        }
        if (step.insert.length > 0) {
          const freshParentLoc = findNode(curOpDoc, parentId);
          if (!freshParentLoc || freshParentLoc.node.kind !== 'container') {
            break;
          }
          const after =
            step.index > 0
              ? resolveChildId(freshParentLoc.node, parentId, step.index - 1)
              : null;
          const nodes = step.insert
            .filter(isElementNode)
            .map((el) => ensureExplicitIds(elementNodeToOpNode(el)));
          if (nodes.length > 0) {
            const insOp: Op = {
              nodes,
              to: { after, parent: parentId },
              type: 'insert',
            };
            ops.push(insOp);
            curOpDoc = applyOp(curOpDoc, insOp);
          }
        }
        break;
      }
      case 'moveNode': {
        const nodeId = resolveIdAtPath(curOpDoc, step.from);
        if (!nodeId) break;
        const movingDocNode = getNodeAt(curDoc.children, step.from);
        const movingOpLoc = findNode(curOpDoc, nodeId);
        if (!movingDocNode || !movingOpLoc) break;
        const from = prevGap(curOpDoc, nodeId);
        const afterRemove = applyStepsToValue(curDoc, [
          {
            index: step.from.at(-1) ?? 0,
            insert: [],
            kind: 'spliceChildren',
            path: step.from.slice(0, -1),
            removed: [movingDocNode],
          },
        ]);
        const afterRemoveOpDoc = applyOp(curOpDoc, {
          id: nodeId,
          type: 'remove',
          was: { gap: from, node: movingOpLoc.node },
        });
        const toParentPath = step.to.slice(0, -1);
        const toIndex = step.to.at(-1) ?? 0;
        const toParentId = resolveIdAtPath(afterRemoveOpDoc, toParentPath);
        if (toParentId && afterRemove) {
          const parentLoc = findNode(afterRemoveOpDoc, toParentId);
          if (parentLoc && parentLoc.node.kind === 'container') {
            const after =
              toIndex > 0
                ? resolveChildId(parentLoc.node, toParentId, toIndex - 1)
                : null;
            const moveOp: Op = {
              from,
              id: nodeId,
              to: { after, parent: toParentId },
              type: 'move',
            };
            ops.push(moveOp);
            curOpDoc = applyOp(curOpDoc, moveOp);
          }
        }
        break;
      }
      case 'splitNode': {
        const block = getNodeAt(curDoc.children, step.path);
        const blockId = resolveIdAtPath(curOpDoc, step.path);
        if (block && isElementNode(block) && blockId) {
          const at = inlineLeafOffset(block, step.position);
          const rawId =
            typeof step.props.id === 'string' && step.props.id.length > 0
              ? asNodeId(step.props.id)
              : mintAdapterId('split');
          const attrs: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(step.props)) {
            if (!RESERVED_ELEMENT_KEYS.has(k) && v !== undefined) attrs[k] = v;
          }
          const op: Op = {
            at,
            attrs,
            id: blockId,
            newId: rawId,
            type: 'split',
          };
          ops.push(op);
          curOpDoc = applyOp(curOpDoc, op);
        }
        break;
      }
      case 'joinNodes': {
        const rightIdx = step.path.at(-1) ?? 0;
        if (rightIdx > 0) {
          const leftPath = [...step.path.slice(0, -1), rightIdx - 1];
          const leftEl = getNodeAt(curDoc.children, leftPath);
          const leftId = resolveIdAtPath(curOpDoc, leftPath);
          const rightId = resolveIdAtPath(curOpDoc, step.path);
          if (leftEl && isElementNode(leftEl) && leftId && rightId) {
            const op: Op = {
              at: blockInlineLength(leftEl),
              id: leftId,
              source: rightId,
              type: 'join',
            };
            ops.push(op);
            curOpDoc = applyOp(curOpDoc, op);
          }
        }
        break;
      }
      default: {
        break;
      }
    }

    curDoc = applyStepsToValue(curDoc, [step]);
  }

  return { base: baseRev, effects: [], ops };
}

function diffSingleLeafText(
  beforeText: string,
  afterText: string,
  leafPath: readonly number[]
): Step | null {
  if (beforeText === afterText) return null;
  let prefix = 0;
  const maxPrefix = Math.min(beforeText.length, afterText.length);
  while (prefix < maxPrefix && beforeText[prefix] === afterText[prefix]) {
    prefix += 1;
  }
  let suffix = 0;
  const maxSuffix = Math.min(
    beforeText.length - prefix,
    afterText.length - prefix
  );
  while (
    suffix < maxSuffix &&
    beforeText[beforeText.length - 1 - suffix] ===
      afterText[afterText.length - 1 - suffix]
  ) {
    suffix += 1;
  }
  return {
    insert: afterText.slice(prefix, afterText.length - suffix),
    kind: 'spliceText',
    offset: prefix,
    path: leafPath,
    removed: beforeText.slice(prefix, beforeText.length - suffix),
  };
}

/**
 * Translates a Wave 0C `ChangeSet` of ID-addressed `Op[]` into canonical
 * path-addressed `Step[]` applicable to `opDocToDocumentValue(beforeOpDoc)`.
 */
export function opsToSteps(beforeOpDoc: OpDoc, change: ChangeSet): Step[] {
  let cur = beforeOpDoc;
  const steps: Step[] = [];

  for (const op of change.ops) {
    const next = applyOp(cur, op);
    switch (op.type) {
      case 'text': {
        const beforeLoc = findNode(cur, op.id);
        const afterLoc = findNode(next, op.id);
        if (!beforeLoc || !afterLoc) break;
        const beforeEl = opNodeToElementNode(beforeLoc.node);
        const afterEl = opNodeToElementNode(afterLoc.node);
        // Preserve fine-grained `spliceText` when both before and after are a single plain leaf with equal marks.
        if (
          beforeEl.children.length === 1 &&
          afterEl.children.length === 1 &&
          isTextNode(beforeEl.children[0]) &&
          isTextNode(afterEl.children[0]) &&
          sameValue(
            extractTextMarks(beforeEl.children[0]),
            extractTextMarks(afterEl.children[0])
          )
        ) {
          const textStep = diffSingleLeafText(
            beforeEl.children[0].text,
            afterEl.children[0].text,
            [...beforeLoc.path, 0]
          );
          if (textStep) steps.push(textStep);
        } else if (!sameValue(beforeEl.children, afterEl.children)) {
          steps.push({
            index: 0,
            insert: cloneValue([...afterEl.children]),
            kind: 'spliceChildren',
            path: [...beforeLoc.path],
            removed: cloneValue([...beforeEl.children]),
          });
        }
        break;
      }
      case 'attrs': {
        const loc = findNode(cur, op.id);
        if (!loc) break;
        const prev: Record<string, unknown> = {};
        const nextProps: Record<string, unknown> = {};
        for (const [k, v] of Object.entries(op.set)) {
          prev[k] =
            loc.node.attrs && Object.hasOwn(loc.node.attrs, k)
              ? cloneValue(loc.node.attrs[k])
              : undefined;
          nextProps[k] = v === undefined ? undefined : cloneValue(v);
        }
        steps.push({
          kind: 'setProps',
          next: nextProps,
          path: [...loc.path],
          prev,
        });
        break;
      }
      case 'insert': {
        if (op.nodes.length === 0) break;
        const parentLoc = findNode(cur, op.to.parent);
        if (!parentLoc || parentLoc.node.kind !== 'container') break;
        let index = 0;
        if (op.to.after !== null) {
          for (let i = 0; i < parentLoc.node.children.length; i += 1) {
            if (
              resolveChildId(parentLoc.node, parentLoc.id, i) === op.to.after
            ) {
              index = i + 1;
              break;
            }
          }
        }
        steps.push({
          index,
          insert: op.nodes.map(opNodeToElementNode),
          kind: 'spliceChildren',
          path: [...parentLoc.path],
          removed: [],
        });
        break;
      }
      case 'remove': {
        const loc = findNode(cur, op.id);
        if (!loc || !loc.parent) break;
        steps.push({
          index: loc.index,
          insert: [],
          kind: 'spliceChildren',
          path: loc.path.slice(0, -1),
          removed: [opNodeToElementNode(loc.node)],
        });
        break;
      }
      case 'move': {
        const beforeLoc = findNode(cur, op.id);
        const afterLoc = findNode(next, op.id);
        if (!beforeLoc || !afterLoc) break;
        if (sameValue(beforeLoc.path, afterLoc.path)) break;
        steps.push({
          from: [...beforeLoc.path],
          kind: 'moveNode',
          to: [...afterLoc.path],
        });
        break;
      }
      case 'split': {
        const beforeLoc = findNode(cur, op.id);
        const afterLeft = findNode(next, op.id);
        const afterRight = findNode(next, op.newId);
        if (!beforeLoc || !afterLeft || !afterRight) break;
        steps.push({
          index: beforeLoc.index,
          insert: [
            opNodeToElementNode(afterLeft.node),
            opNodeToElementNode(afterRight.node),
          ],
          kind: 'spliceChildren',
          path: beforeLoc.path.slice(0, -1),
          removed: [opNodeToElementNode(beforeLoc.node)],
        });
        break;
      }
      case 'join': {
        const targetLoc = findNode(cur, op.id);
        const sourceLoc = findNode(cur, op.source);
        const afterTarget = findNode(next, op.id);
        if (!targetLoc || !sourceLoc || !afterTarget) break;
        const beforeTargetEl = opNodeToElementNode(targetLoc.node);
        const afterTargetEl = opNodeToElementNode(afterTarget.node);
        steps.push({
          index: 0,
          insert: cloneValue([...afterTargetEl.children]),
          kind: 'spliceChildren',
          path: [...targetLoc.path],
          removed: cloneValue([...beforeTargetEl.children]),
        });
        steps.push({
          index: sourceLoc.index,
          insert: [],
          kind: 'spliceChildren',
          path: sourceLoc.path.slice(0, -1),
          removed: [opNodeToElementNode(sourceLoc.node)],
        });
        break;
      }
    }
    cur = next;
  }

  return steps;
}
