import type { Editor, EditorDocumentValue } from '../interfaces/editor';
import { getDefined } from '../internal/get-defined';
import { DocumentChange, valueRootIndex } from './change/document-change';
import { copyFields } from './change/lazy-root';
import {
  isElementNode,
  type JsonElementNode,
  type JsonNode,
} from './change/tokens';
import { freezeOwnedJsonValue, isOwnedJsonValue } from './clone';
import type { DocumentAdmission } from './document-admission';
import { withPropertyDraws } from './editor-schema';
import {
  canonicalRecordJson,
  getValueRecords,
  hasValueRecords,
  preserveValueRecords,
  showsValueRecords,
  showValueRecords,
} from './record-store';
import {
  assertValidElementId,
  isValidElementId,
  mintFreshReservedElementId,
} from './reserved-element-id';
import {
  type CompiledEditorSchema,
  uniquePropertiesOf,
} from './schema-compiler';
import { storedElementIdOf } from './stored-element-id';
import {
  documentRootsOf,
  renameChange,
  rootChildrenOf,
  visitElements,
  visitRootElements,
} from './unique-values';
import { countCoreWork } from './work';

const withIdAt = (
  node: JsonNode,
  path: readonly number[],
  id: string
): JsonNode => {
  const [at, ...rest] = path;

  if (at === undefined || !isElementNode(node)) return { ...node, id };

  const children = [...node.children];

  children[at] = withIdAt(getDefined(children[at]), rest, id);

  return { ...node, children };
};

export const isFillElementId = (id: string) => /^fill\.\d+$/.test(id);

export type ElementIdLoadMode = 'fill' | 'mint';

export const loadElementIds = (
  schema: CompiledEditorSchema,
  incoming: EditorDocumentValue,
  admission: DocumentAdmission | null,
  options?: Readonly<{
    mode?: ElementIdLoadMode;
    nextId?: () => string | undefined;
  }>
) => {
  const mode = options?.mode ?? 'fill';
  const { descriptor } = getDefined(uniquePropertiesOf(schema).get('id'));
  const nextId =
    options?.nextId ??
    (mode === 'mint'
      ? () => {
          const generated = descriptor.generate?.();

          return typeof generated === 'string' ? generated : undefined;
        }
      : undefined);
  const reserved = new Set<string>();
  const standIns = new Set<string>();
  const sparesOf = (document: EditorDocumentValue) =>
    admission?.spareLines?.(document, schema) ?? null;
  let next = 0;
  const idAt = (
    node: JsonElementNode,
    root: string | null,
    path: readonly number[]
  ) => ({
    nodeType: typeof node.type === 'string' ? node.type : undefined,
    path,
    root: root === 'main' ? null : root,
  });
  const reserveNodes = (
    nodes: readonly JsonNode[],
    root: string | null,
    path: number[]
  ) => {
    for (let index = 0; index < nodes.length; index += 1) {
      const node = nodes[index];

      if (!isElementNode(node)) continue;
      if (node.id !== undefined) {
        if (!isValidElementId(node.id)) {
          path.push(index);
          assertValidElementId(node.id, idAt(node, root, [...path]));
        }
        reserved.add(node.id);
      }
      if (node.children.length > 0) {
        path.push(index);
        reserveNodes(node.children, root, path);
        path.pop();
      }
    }
  };
  const drawStandIn = () => {
    let standIn = `\u0000${standIns.size}`;

    while (reserved.has(standIn)) standIn += '\u0000';
    standIns.add(standIn);

    return standIn;
  };

  for (const root of documentRootsOf(incoming)) {
    reserveNodes(rootChildrenOf(incoming, root), root, []);
  }
  for (const { node } of sparesOf(incoming)?.lines ?? []) {
    reserveNodes([node], null, []);
  }

  return {
    fill: (
      document: EditorDocumentValue,
      fillOptions?: Readonly<{ omitChange?: boolean }>
    ) => {
      const held = new Set<string>();
      const spareHeld = new Set<string>();
      const lacks = (
        node: JsonNode,
        holders: Set<string> | null,
        root: string | null,
        path: readonly number[]
      ) => {
        if (!isElementNode(node)) return false;
        const { id } = node;

        if (id === undefined) return true;
        if (!isValidElementId(id)) {
          assertValidElementId(id, idAt(node, root, path));
        }
        if (
          !standIns.has(id) &&
          !holders?.has(id) &&
          !(mode === 'mint' && isFillElementId(id))
        ) {
          holders?.add(id);
          reserved.add(id);

          return false;
        }

        return true;
      };
      const fillId = () => {
        if (mode === 'mint' && nextId) {
          return mintFreshReservedElementId(nextId, reserved);
        }
        while (reserved.has(`fill.${next}`)) next += 1;
        const value = `fill.${next}`;

        next += 1;
        reserved.add(value);

        return value;
      };
      const spares = sparesOf(document);

      if (fillOptions?.omitChange && !spares) {
        const ownedInput = isOwnedJsonValue(document.children);
        const frozenInput = ownedInput || Object.isFrozen(document);
        const finalizeObject = <T extends object>(value: T): T =>
          ownedInput
            ? freezeOwnedJsonValue(value)
            : frozenInput
              ? Object.freeze(value)
              : value;
        const fillTree = (
          nodes: readonly JsonNode[],
          root: string,
          path: number[]
        ): readonly JsonNode[] => {
          let nextNodes: JsonNode[] | null = null;

          for (let index = 0; index < nodes.length; index += 1) {
            const node = nodes[index];

            if (!isElementNode(node)) {
              if (nextNodes) nextNodes[index] = node;
              continue;
            }
            const { id } = node;
            let needsId: boolean;

            if (id === undefined) {
              needsId = true;
            } else {
              if (!isValidElementId(id)) {
                path.push(index);
                assertValidElementId(id, idAt(node, root, [...path]));
              }
              if (
                !standIns.has(id) &&
                !held.has(id) &&
                !(mode === 'mint' && isFillElementId(id))
              ) {
                held.add(id);
                reserved.add(id);
                needsId = false;
              } else {
                needsId = true;
              }
            }
            const nextIdValue = needsId ? fillId() : undefined;
            let nextChildren = node.children;

            if (node.children.length > 0) {
              path.push(index);
              nextChildren = fillTree(node.children, root, path);
              path.pop();
            }
            if (needsId || nextChildren !== node.children) {
              if (!nextNodes) nextNodes = nodes.slice();
              const updated = needsId
                ? { ...node, children: nextChildren, id: nextIdValue }
                : { ...node, children: nextChildren };

              nextNodes[index] = finalizeObject(updated);
            } else if (nextNodes) {
              nextNodes[index] = node;
            }
          }

          return nextNodes ? finalizeObject(nextNodes) : nodes;
        };

        let anyChanged = false;
        const nextMain = fillTree(document.children, 'main', []);

        if (nextMain !== document.children) anyChanged = true;

        let nextRoots = document.roots;

        if (document.roots) {
          const rootNames = Object.keys(document.roots)
            .filter((root) => root !== 'main')
            .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
          let copiedRoots: Record<string, readonly JsonNode[]> | null = null;

          for (const root of rootNames) {
            if (!Object.hasOwn(document.roots, root)) continue;
            const current = document.roots[root] as readonly JsonNode[];
            const nextRoot = fillTree(current, root, []);

            if (nextRoot !== current) {
              if (!copiedRoots) {
                copiedRoots = {
                  ...(document.roots as Record<string, readonly JsonNode[]>),
                };
              }
              copiedRoots[root] = nextRoot;
              anyChanged = true;
            }
          }
          if (copiedRoots) {
            nextRoots = finalizeObject(
              copiedRoots
            ) as EditorDocumentValue['roots'];
          }
        }

        if (!anyChanged) return null;

        const nextValue = preserveValueRecords(
          document,
          finalizeObject({
            children: nextMain,
            ...(document.meta === undefined ? {} : { meta: document.meta }),
            ...(document.records === undefined
              ? {}
              : { records: document.records }),
            ...(nextRoots === undefined ? {} : { roots: nextRoots }),
          })
        ) as unknown as EditorDocumentValue;

        return {
          change: DocumentChange.empty,
          containers: [],
          renames: [],
          value: nextValue,
        };
      }

      const lacking: Array<{
        oldId: string | undefined;
        path: readonly number[];
        root: string;
      }> = [];
      const sharedIds = spares?.sharedIds;
      const hidden: Array<{
        line: number;
        oldId: string | undefined;
        path: readonly number[];
        shared: boolean;
      }> = [];

      visitRootElements(document, (node, root, path) => {
        if (lacks(node, held, root, path)) {
          lacking.push({ oldId: storedElementIdOf(node), path, root });
        }
      });
      spares?.lines.forEach(({ built, node }, line) =>
        visitElements([node], (element, path) => {
          const elementId = storedElementIdOf(element);
          const shared = Boolean(
            !built && elementId !== undefined && sharedIds?.has(elementId)
          );
          const holders = built ? null : shared ? spareHeld : held;

          if (lacks(element, holders, null, path)) {
            hidden.push({ line, oldId: elementId, path, shared });
          }
        })
      );

      const mintedShared = new Map<string, string>();
      const renames = lacking.map(({ oldId, path, root }) => {
        const value = fillId();

        if (
          mode === 'mint' &&
          oldId !== undefined &&
          sharedIds?.has(oldId) &&
          isFillElementId(oldId) &&
          !mintedShared.has(oldId)
        ) {
          mintedShared.set(oldId, value);
        }

        return { path, root, value };
      });
      const usedShared = new Set<string>();
      const spareRepair =
        hidden.length > 0
          ? (() => {
              const lines = getDefined(spares).lines.map(({ node }) => node);

              for (const { line, oldId, path, shared } of hidden) {
                const sharedValue =
                  shared && oldId !== undefined && !usedShared.has(oldId)
                    ? mintedShared.get(oldId)
                    : undefined;
                if (sharedValue !== undefined && oldId !== undefined) {
                  usedShared.add(oldId);
                }
                lines[line] = withIdAt(
                  getDefined(lines[line]),
                  path.slice(1),
                  sharedValue ?? fillId()
                );
              }

              return getDefined(spares).write(lines);
            })()
          : null;
      const containers = spareRepair?.containers ?? [];
      let repaired: Readonly<{
        change: ReturnType<typeof renameChange>;
        value: EditorDocumentValue;
      }> | null = spareRepair;

      if (renames.length > 0) {
        const spared = repaired?.value ?? document;
        const indexes = new Map<string, ReturnType<typeof valueRootIndex>>();
        const indexOf = (root: string) => {
          let index = indexes.get(root);

          if (!index) {
            index = valueRootIndex(spared, root);
            indexes.set(root, index);
          }

          return index;
        };
        const change = renameChange(
          renames.map(({ path, root, value }) => ({
            from: indexOf(root).nodeRange(path).from,
            key: 'id',
            root,
            value,
          })),
          indexOf
        );

        repaired = {
          change: repaired ? repaired.change.compose(change) : change,
          value: change.apply(spared),
        };
      }

      if (
        repaired &&
        hasValueRecords(repaired.value) &&
        showsValueRecords(document) &&
        !showsValueRecords(repaired.value)
      ) {
        const shown = showValueRecords(
          copyFields(
            {},
            repaired.value as Readonly<Record<string, unknown>>
          ) as EditorDocumentValue,
          getValueRecords(repaired.value)
        );

        repaired = {
          change: repaired.change,
          value:
            Object.isFrozen(repaired.value) || Object.isFrozen(document)
              ? Object.freeze(shown)
              : shown,
        };
      }

      return repaired && { ...repaired, containers, renames };
    },
    withStandInIds: <T>(read: () => T) =>
      withPropertyDraws(descriptor, drawStandIn, read),
  };
};

export type LoadElementIds = NonNullable<ReturnType<typeof loadElementIds>>;

type Pairs = Array<readonly [old: number, incoming: number]>;

const firstAtOrAfter = (sorted: readonly number[], floor: number) => {
  let low = 0;
  let high = sorted.length;

  while (low < high) {
    const middle = (low + high) >>> 1;

    if (sorted[middle] < floor) low = middle + 1;
    else high = middle;
  }

  return sorted[low];
};

const longestRising = (pairs: Pairs): Pairs => {
  const tails: number[] = [];
  const previous: number[] = [];

  pairs.forEach(([old], at) => {
    let low = 0;
    let high = tails.length;

    while (low < high) {
      const middle = (low + high) >>> 1;

      if (pairs[tails[middle]][0] < old) low = middle + 1;
      else high = middle;
    }
    previous[at] = low > 0 ? tails[low - 1] : -1;
    tails[low] = at;
  });

  const rising: Pairs = [];

  for (let at = tails.at(-1) ?? -1; at >= 0; at = previous[at]) {
    rising.push(pairs[at]);
  }

  return rising.reverse();
};

const keepElementIdsInLists = <N extends JsonNode>(
  lists: ReadonlyArray<
    readonly [old: readonly JsonNode[], incoming: readonly N[]]
  >
): Array<readonly N[]> => {
  const reserved = new Set<string>();
  const reserve = (node: JsonNode) => {
    const id = storedElementIdOf(node);

    if (id !== undefined) reserved.add(id);
    if (isElementNode(node)) node.children.forEach(reserve);
  };

  for (const [, incoming] of lists) incoming.forEach(reserve);

  const keys = new WeakMap<JsonNode, string>();
  const contentOf = (node: JsonNode): string => {
    let key = keys.get(node);

    if (key === undefined) {
      countCoreWork('pairingContentKeys');
      key = isElementNode(node)
        ? `${canonicalRecordJson(
            Object.fromEntries(
              Object.entries(node).filter(
                ([name]) => name !== 'id' && name !== 'children'
              )
            )
          )}[${node.children.map(contentOf).join(',')}]`
        : canonicalRecordJson(node);
      keys.set(node, key);
    }

    return key;
  };

  const pairEqualContent = (
    old: readonly JsonNode[],
    incoming: readonly JsonNode[]
  ) => {
    const oldAt = new Map<string, number[]>();
    const incomingCount = new Map<string, number>();
    const unpaired = incoming.flatMap((node, at) =>
      storedElementIdOf(node) === undefined ? [at] : []
    );

    if (unpaired.length === 0) return [];
    old.forEach((node, at) => {
      const key = contentOf(node);
      const list = oldAt.get(key);

      if (list) list.push(at);
      else oldAt.set(key, [at]);
    });
    for (const at of unpaired) {
      const key = contentOf(incoming[at]);

      incomingCount.set(key, (incomingCount.get(key) ?? 0) + 1);
    }

    const anchors = longestRising(
      unpaired.flatMap((at) => {
        const key = contentOf(incoming[at]);
        const olds = oldAt.get(key);

        return olds?.length === 1 && incomingCount.get(key) === 1
          ? [[olds[0], at] as const]
          : [];
      })
    );
    const pairs: Pairs = [];
    let oldFloor = 0;
    let next = 0;

    for (const [anchorOld, anchorIncoming] of [
      ...anchors,
      [old.length, incoming.length] as const,
    ]) {
      for (
        ;
        next < unpaired.length && unpaired[next] < anchorIncoming;
        next++
      ) {
        const at = unpaired[next];
        const match = firstAtOrAfter(
          oldAt.get(contentOf(incoming[at])) ?? [],
          oldFloor
        );

        if (match !== undefined && match < anchorOld) {
          pairs.push([match, at]);
          oldFloor = match + 1;
        }
      }
      if (anchorOld < old.length) {
        pairs.push([anchorOld, anchorIncoming]);
        oldFloor = anchorOld + 1;
        next += 1;
      }
    }

    return pairs;
  };

  const keepListIds = (
    old: readonly JsonNode[],
    incoming: readonly JsonNode[]
  ): readonly JsonNode[] => {
    const partner = new Map<number, number>();
    let oldFrom = 0;
    let incomingFrom = 0;

    for (const [oldTo, incomingTo] of [
      ...pairEqualContent(old, incoming),
      [old.length, incoming.length] as const,
    ]) {
      const olds: number[] = [];
      const incomings: number[] = [];

      for (let at = oldFrom; at < oldTo; at++) {
        const id = storedElementIdOf(old[at]);

        if (isElementNode(old[at]) && (id === undefined || !reserved.has(id))) {
          olds.push(at);
        }
      }
      for (let at = incomingFrom; at < incomingTo; at++) {
        const node = incoming[at];

        if (isElementNode(node) && storedElementIdOf(node) === undefined) {
          incomings.push(at);
        }
      }
      for (let at = 0; at < Math.min(olds.length, incomings.length); at++) {
        partner.set(incomings[at], olds[at]);
      }
      if (oldTo < old.length) partner.set(incomingTo, oldTo);
      oldFrom = oldTo + 1;
      incomingFrom = incomingTo + 1;
    }

    let changed = false;
    const paired = [...incoming];

    for (const [at, oldAt] of partner) {
      const node = incoming[at];
      const before = old[oldAt];

      if (!isElementNode(node) || !isElementNode(before)) continue;

      const children = keepListIds(before.children, node.children);
      const id = storedElementIdOf(before);
      const keep = id !== undefined && !reserved.has(id);

      if (!keep && children === node.children) continue;
      changed = true;
      paired[at] = { ...node, ...(keep ? { id } : {}), children };
    }

    return changed ? paired : incoming;
  };

  return lists.map(
    ([old, incoming]) => keepListIds(old, incoming) as readonly N[]
  );
};

export const keepElementIds = <N extends JsonNode>(
  _editor: Editor,
  lists: ReadonlyArray<
    readonly [old: readonly JsonNode[], incoming: readonly N[]]
  >
): Array<readonly N[]> => keepElementIdsInLists(lists);
