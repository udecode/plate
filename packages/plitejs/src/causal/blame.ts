import { jsonEqual } from '../core/change/json';
import { visitRootNames } from '../core/change/lazy-root';
import {
  isElementNode,
  isTextNode,
  type JsonEditorValue,
  type JsonElementNode,
  type JsonNode,
} from '../core/change/tokens';
import type { V4Step } from '../core/change/v4/types';
import { readNamedRootChildren } from '../internal/root-location';

type BlameAttribution<TOpId = unknown> = Readonly<{
  author?: string;
  opId: TOpId | null;
  origin?: string;
  timestamp?: number;
}>;

export type BlameTextSpan<TOpId = unknown> = Readonly<{
  author?: string;
  end: number;
  opId: TOpId | null;
  origin?: string;
  start: number;
  text: string;
  timestamp?: number;
}>;

export type BlameBlockEntry<TOpId = unknown> = Readonly<{
  author?: string;
  elementId: string;
  opId: TOpId | null;
  origin?: string;
  root: string;
  spans: ReadonlyArray<BlameTextSpan<TOpId>>;
  timestamp?: number;
}>;

export type AppliedOpTraceEntry<TOpId = unknown> = Readonly<{
  attribution: BlameAttribution<TOpId>;
  steps: readonly V4Step[];
}>;

type CharCell<TOpId> = {
  attribution: BlameAttribution<TOpId>;
  ch: string;
};

const extractPlainText = (node: JsonElementNode): string => {
  let out = '';

  for (const child of node.children) {
    if (isTextNode(child)) {
      out += child.text;
    } else if (isElementNode(child)) {
      out += '\uFFFC';
    }
  }

  return out;
};

const isTextBearing = (node: JsonElementNode): boolean =>
  node.children.length > 0 &&
  node.children.every((child) => isTextNode(child) || isElementNode(child));

const sameAttribution = <TOpId>(
  a: BlameAttribution<TOpId>,
  b: BlameAttribution<TOpId>
): boolean =>
  jsonEqual(a.opId, b.opId) &&
  a.author === b.author &&
  a.origin === b.origin &&
  a.timestamp === b.timestamp;

/**
 * Computes forensic block and UTF-16 character-run blame in a single transient
 * forward pass over applied V4 steps starting from `baseDoc`, keeping zero
 * permanent per-character tombstones in memory.
 */
export const computeDocumentBlame = <TOpId>(
  baseDoc: JsonEditorValue,
  finalDoc: JsonEditorValue,
  trace: ReadonlyArray<AppliedOpTraceEntry<TOpId>>
): ReadonlyArray<BlameBlockEntry<TOpId>> => {
  const baseAttr: BlameAttribution<TOpId> = Object.freeze({ opId: null });
  const blockAttr = new Map<string, BlameAttribution<TOpId>>();
  const textCells = new Map<string, Array<CharCell<TOpId>>>();

  const seedNodes = (
    nodes: readonly JsonNode[],
    attribution: BlameAttribution<TOpId>
  ): void => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        blockAttr.set(node.id, attribution);
        if (node.children.some((c) => isTextNode(c))) {
          const text = extractPlainText(node);
          const cells: Array<CharCell<TOpId>> = [];

          for (const ch of text.split('')) {
            cells.push({ attribution, ch });
          }
          textCells.set(node.id, cells);
        }
      }
      seedNodes(node.children, attribution);
    }
  };

  seedNodes(baseDoc.children, baseAttr);
  if (baseDoc.roots) {
    for (const rootName of visitRootNames(baseDoc.roots)) {
      const children = readNamedRootChildren(baseDoc.roots, rootName);

      if (children) seedNodes(children, baseAttr);
    }
  }

  for (const item of trace) {
    const { attribution, steps } = item;

    for (const step of steps) {
      switch (step.op) {
        case 'insert_text': {
          const cells = textCells.get(step.target) ?? [];
          const inserted: Array<CharCell<TOpId>> = [];

          for (const ch of step.text.split('')) {
            inserted.push({ attribution, ch });
          }
          const clampedOffset = Math.max(
            0,
            Math.min(step.offset, cells.length)
          );

          cells.splice(clampedOffset, 0, ...inserted);
          textCells.set(step.target, cells);
          break;
        }
        case 'delete_text': {
          const cells = textCells.get(step.target);

          if (cells) {
            const start = Math.max(0, Math.min(step.offset, cells.length));

            cells.splice(start, step.length);
          }
          break;
        }
        case 'insert_node': {
          seedNodes([step.node], attribution);
          break;
        }
        case 'remove_node': {
          blockAttr.delete(step.id);
          textCells.delete(step.id);
          break;
        }
        case 'split_node': {
          const targetCells = textCells.get(step.id);
          const parentAttr = blockAttr.get(step.id) ?? attribution;

          blockAttr.set(step.newId, attribution);
          if (targetCells) {
            const cut = Math.max(0, Math.min(step.at, targetCells.length));
            const rightCells = targetCells.splice(cut);

            textCells.set(step.newId, rightCells);
          } else {
            textCells.set(step.newId, []);
          }
          if (!blockAttr.has(step.id)) {
            blockAttr.set(step.id, parentAttr);
          }
          break;
        }
        case 'join_nodes': {
          const targetCells = textCells.get(step.target);
          const sourceCells = textCells.get(step.source);

          if (targetCells && sourceCells) {
            targetCells.push(...sourceCells);
          }
          blockAttr.delete(step.source);
          textCells.delete(step.source);
          break;
        }
        case 'wrap_inline': {
          const wrapId =
            typeof step.node.id === 'string' && step.node.id.length > 0
              ? step.node.id
              : null;

          if (wrapId) {
            blockAttr.set(wrapId, attribution);
            const targetCells = textCells.get(step.target);

            if (targetCells) {
              const start = Math.max(
                0,
                Math.min(step.offset, targetCells.length)
              );
              const wrapped = targetCells.splice(start, step.length, {
                attribution,
                ch: '\uFFFC',
              });

              textCells.set(wrapId, wrapped);
            }
          }
          break;
        }
        case 'unwrap_inline': {
          blockAttr.delete(step.id);
          textCells.delete(step.id);
          break;
        }
        default: {
          break;
        }
      }
    }
  }

  const blocks: Array<BlameBlockEntry<TOpId>> = [];
  const collectFinalBlocks = (
    nodes: readonly JsonNode[],
    root: string
  ): void => {
    for (const node of nodes) {
      if (!isElementNode(node)) continue;
      if (typeof node.id === 'string' && node.id.length > 0) {
        const attr = blockAttr.get(node.id) ?? baseAttr;
        const spans: Array<BlameTextSpan<TOpId>> = [];

        if (node.children.some((c) => isTextNode(c)) && isTextBearing(node)) {
          const actualText = extractPlainText(node);
          const tracked = textCells.get(node.id);

          if (tracked && tracked.length === actualText.length) {
            let i = 0;

            while (i < tracked.length) {
              const start = i;
              const cellAttr = tracked[i].attribution;
              let runText = tracked[i].ch;

              i += 1;
              while (
                i < tracked.length &&
                sameAttribution(tracked[i].attribution, cellAttr)
              ) {
                runText += tracked[i].ch;
                i += 1;
              }
              spans.push(
                Object.freeze({
                  ...(cellAttr.author !== undefined
                    ? { author: cellAttr.author }
                    : {}),
                  end: i,
                  opId: cellAttr.opId,
                  ...(cellAttr.origin !== undefined
                    ? { origin: cellAttr.origin }
                    : {}),
                  start,
                  text: runText,
                  ...(cellAttr.timestamp !== undefined
                    ? { timestamp: cellAttr.timestamp }
                    : {}),
                })
              );
            }
          } else if (actualText.length > 0) {
            spans.push(
              Object.freeze({
                ...(attr.author !== undefined ? { author: attr.author } : {}),
                end: actualText.length,
                opId: attr.opId,
                ...(attr.origin !== undefined ? { origin: attr.origin } : {}),
                start: 0,
                text: actualText,
                ...(attr.timestamp !== undefined
                  ? { timestamp: attr.timestamp }
                  : {}),
              })
            );
          }
        }

        blocks.push(
          Object.freeze({
            ...(attr.author !== undefined ? { author: attr.author } : {}),
            elementId: node.id,
            opId: attr.opId,
            ...(attr.origin !== undefined ? { origin: attr.origin } : {}),
            root,
            spans: Object.freeze(spans),
            ...(attr.timestamp !== undefined
              ? { timestamp: attr.timestamp }
              : {}),
          })
        );
      }
      collectFinalBlocks(node.children, root);
    }
  };

  collectFinalBlocks(finalDoc.children, 'main');
  if (finalDoc.roots) {
    for (const rootName of visitRootNames(finalDoc.roots)) {
      const children = readNamedRootChildren(finalDoc.roots, rootName);

      if (children) collectFinalBlocks(children, rootName);
    }
  }

  return Object.freeze(blocks);
};
