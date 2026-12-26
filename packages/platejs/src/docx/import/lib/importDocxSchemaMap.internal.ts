import {
  type Descendant,
  type Editor,
  isElementNode,
  isTextNode,
  type Path,
  type Point,
  type Range,
} from '../../../core';
import type {
  DocxImportNodeKind,
  DocxRunMarks,
} from '../../internal/docxMappingTypes.internal';
import { coalesceAdjacentText } from '../../internal/listAndTableHelpers.internal';
import {
  type CompiledEditorSchema,
  dequal,
  getPlateNodeMappingContributions,
  type InternalEditorSchemaApi,
  repairLocation,
} from '../../internal/plateAdapter.internal';
import type {
  DocxSchemaRepairDiagnostic,
  MarkDecoderEntry,
  PropertyDecoderEntry,
  TryDecodeElement,
} from './importDocxTypes.internal';
import type { ElementDecoderEntry } from './verifyRestoredReview';

export const generatedKeysOf = (compiled: CompiledEditorSchema) => {
  const keys = { element: new Set<string>(['id']), text: new Set<string>() };

  for (const {
    descriptor,
    key,
    placement,
  } of compiled.properties.byId.values()) {
    if (typeof descriptor.generate === 'function' && typeof key === 'string') {
      keys[placement].add(key);
    }
  }

  return Object.freeze(keys);
};

const textFormatOf = (node: Record<string, unknown>) =>
  Object.fromEntries(
    Object.entries(node).filter(
      ([key, value]) => key !== 'text' && value !== undefined
    )
  );

export const coalesceAdjacentTextWithPoints = (
  nodes: readonly Descendant[],
  endpoints:
    | ReadonlyMap<string, Readonly<{ end?: Point; ref?: Point; start?: Point }>>
    | undefined
) => {
  if (!endpoints || endpoints.size === 0) {
    return {
      nodes: coalesceAdjacentText(nodes),
      ranges: [] as Array<readonly [string, Range]>,
    };
  }

  type PathEntry = { id: string; kind: 'end' | 'start'; offset: number };
  const byPath = new Map<string, PathEntry[]>();
  const addPathEntry = (point: Point, id: string, kind: 'end' | 'start') => {
    const key = JSON.stringify(point.path);
    const list = byPath.get(key);

    if (list) list.push({ id, kind, offset: point.offset });
    else byPath.set(key, [{ id, kind, offset: point.offset }]);
  };

  for (const [id, endpoint] of endpoints) {
    const startPoint = endpoint.start ?? endpoint.ref;
    const endPoint = endpoint.end ?? endpoint.ref;

    if (!startPoint || !endPoint) continue;
    addPathEntry(startPoint, id, 'start');
    addPathEntry(endPoint, id, 'end');
  }

  const mapped = new Map<string, { end?: Point; start?: Point }>();
  const record = (path: Path, baseOffset: number, key: string) => {
    const entries = byPath.get(key);

    if (!entries) return;
    for (const entry of entries) {
      const current = mapped.get(entry.id) ?? {};

      current[entry.kind] = { offset: baseOffset + entry.offset, path };
      mapped.set(entry.id, current);
    }
  };

  const visit = (
    items: readonly Descendant[],
    parentPath: Path
  ): Descendant[] => {
    const out: Descendant[] = [];

    for (let index = 0; index < items.length; index += 1) {
      const item = items[index];
      const oldKey = JSON.stringify([...parentPath, index]);

      if (isTextNode(item)) {
        const previous = out.at(-1);

        if (
          previous &&
          isTextNode(previous) &&
          dequal(textFormatOf(previous), textFormatOf(item))
        ) {
          const baseOffset = previous.text.length;

          out[out.length - 1] = {
            ...previous,
            text: previous.text + item.text,
          };
          record([...parentPath, out.length - 1], baseOffset, oldKey);
          continue;
        }
        out.push(item);
        record([...parentPath, out.length - 1], 0, oldKey);
      } else {
        out.push({
          ...item,
          children: visit(item.children, [...parentPath, out.length]),
        });
      }
    }

    return out;
  };

  const coalesced = visit(nodes, []);
  const ranges: Array<readonly [string, Range]> = [];

  for (const [id, endpoint] of mapped) {
    if (endpoint.start && endpoint.end) {
      ranges.push([id, { anchor: endpoint.start, focus: endpoint.end }]);
    }
  }

  return { nodes: coalesced, ranges };
};

export const withoutKeys = (
  nodes: readonly Descendant[],
  keys: ReturnType<typeof generatedKeysOf>
): Descendant[] =>
  nodes.map((node) => {
    const own = isTextNode(node) ? keys.text : keys.element;
    const kept = Object.fromEntries(
      Object.entries(node).filter(([key]) => !own.has(key))
    );

    return (
      isElementNode(node)
        ? { ...kept, children: withoutKeys(node.children, keys) }
        : kept
    ) as Descendant;
  });

export const repairDiagnostic = (
  repair: ReturnType<
    InternalEditorSchemaApi['fitDocumentWithReport']
  >['repairs'][number]
): DocxSchemaRepairDiagnostic =>
  Object.freeze({
    code: 'schema-repair' as const,
    impact: repair.impact,
    inputs: Object.freeze(repair.inputs.map(repairLocation)),
    message: `DOCX schema fitting applied "${repair.code}".`,
    outputs: Object.freeze(repair.outputs.map(repairLocation)),
    owner: repair.owner,
    repair: repair.code,
    severity: 'warning' as const,
  });

const upsertBy = <T>(
  list: T[],
  entry: T,
  match: (item: T) => boolean,
  moveToEnd = false
) => {
  const idx = list.findIndex(match);

  if (idx === -1) {
    list.push(entry);
  } else if (moveToEnd) {
    list.splice(idx, 1);
    list.push(entry);
  } else {
    list[idx] = entry;
  }
};

export const collectDocxDecoders = (editor: Editor) => {
  const elementDecoders = new Map<DocxImportNodeKind, ElementDecoderEntry[]>();
  const markDecoders = new Map<keyof DocxRunMarks, MarkDecoderEntry[]>();
  const propertyDecoders: PropertyDecoderEntry[] = [];
  const droppedDocxPropertyKeys = new Set<string>();

  for (const contribution of getPlateNodeMappingContributions(editor, 'docx')) {
    const { declaration, ownedPropertyKeys, owner, targetKey, targetType } =
      contribution;
    const propKey =
      typeof declaration.property === 'string'
        ? declaration.property
        : targetKey;

    if (typeof declaration.dropped === 'string') {
      if (propKey) droppedDocxPropertyKeys.add(propKey);
      else {
        for (const key of ownedPropertyKeys) droppedDocxPropertyKeys.add(key);
      }
    }

    if (typeof declaration.decode !== 'function') continue;

    if (targetType !== null && typeof declaration.node === 'string') {
      const nodeKind = declaration.node as DocxImportNodeKind;
      const list = elementDecoders.get(nodeKind) ?? [];

      upsertBy(
        list,
        {
          decode: declaration.decode as ElementDecoderEntry['decode'],
          node: nodeKind,
          owner,
          targetType,
        },
        (e) => e.owner === owner && e.targetType === targetType,
        true
      );
      elementDecoders.set(nodeKind, list);
      continue;
    }

    if (typeof declaration.mark === 'string' && propKey) {
      const mark = declaration.mark as keyof DocxRunMarks;
      const list = markDecoders.get(mark) ?? [];

      upsertBy(
        list,
        {
          decode: declaration.decode as MarkDecoderEntry['decode'],
          key: propKey,
          mark,
          owner,
        },
        (e) => e.owner === owner && e.key === propKey
      );
      markDecoders.set(mark, list);
      continue;
    }

    if (propKey && ownedPropertyKeys.includes(propKey)) {
      upsertBy(
        propertyDecoders,
        {
          decode: declaration.decode as PropertyDecoderEntry['decode'],
          key: propKey,
          owner,
        },
        (e) => e.owner === owner && e.key === propKey
      );
    }
  }

  const tryDecodeElement: TryDecodeElement = (kind, run, predicate) => {
    const decoders = elementDecoders.get(kind);

    if (!decoders) return undefined;
    for (let i = decoders.length - 1; i >= 0; i -= 1) {
      const decoder = decoders[i];

      if (predicate && !predicate(decoder)) continue;
      const decoded = run(decoder);

      if (decoded !== undefined) return { decoded, decoder };
    }

    return undefined;
  };

  return {
    droppedDocxPropertyKeys,
    elementDecoders,
    markDecoders,
    propertyDecoders,
    tryDecodeElement,
  };
};
