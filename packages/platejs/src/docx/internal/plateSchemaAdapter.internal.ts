import {
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  type Range,
  type RootKey,
  type SchemaIdentity,
  selectionRoot,
  type TextNode,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import type { PluginFormatSchemaView } from './docxMappingTypes.internal';
import {
  deriveDocumentValue,
  type EditorDocumentValue,
  type EditorSchemaRepairCode,
  isRecord,
  readNamedRootChildren,
} from './plateRuntimeAdapter.internal';

export type CallableSchemaIdentity = (() => SchemaIdentity) & SchemaIdentity;

type SchemaRepairEntry = Readonly<{
  code: EditorSchemaRepairCode;
  impact: 'lossless' | 'lossy';
  inputs: ReadonlyArray<
    Readonly<{ path: readonly number[]; property?: string; root: RootKey }>
  >;
  message: string;
  outputs: ReadonlyArray<
    Readonly<{ path: readonly number[]; property?: string; root: RootKey }>
  >;
  owner: 'document' | 'grammar' | 'property' | 'representation';
}>;

type FitDocumentReport = Readonly<{
  document: EditorDocumentValue;
  repairs: readonly SchemaRepairEntry[];
}>;

type FitDocumentMappedResult = Readonly<{
  document: EditorDocumentValue;
  ranges: ReadonlyArray<Range | null>;
  repairs: readonly SchemaRepairEntry[];
}>;

export type CompiledPropertyRecord = Readonly<{
  descriptor: Readonly<{ generate?: () => unknown }>;
  key: string;
  placement: 'element' | 'text';
}>;

export type CompiledSchemaProperties = Readonly<{
  byId: ReadonlyMap<string, CompiledPropertyRecord>;
  elementAllowedByType: ReadonlyMap<string, ReadonlySet<string>>;
  lookup: Readonly<{
    element: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
    text: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
  }>;
}>;

export type CompiledEditorSchema = CompiledSchema &
  Readonly<{
    elementPropertyValidators?: ReadonlyMap<
      string,
      ReadonlyArray<readonly [string, (value: unknown) => boolean]>
    >;
    exclusiveMarkGroups?: ReadonlyArray<readonly string[]>;
    hasAuthored?: boolean;
    hasNodeId?: boolean;
    identity: CallableSchemaIdentity;
    markableVoidTypes?: ReadonlySet<string>;
    primaryRoot: Readonly<{
      content: Readonly<{
        defaultPlan?: Readonly<{ kind: 'element'; type: string }>;
      }>;
    }>;
    properties: CompiledSchemaProperties;
    roots: ReadonlySet<string>;
  }>;

export type EditorStateSchemaApi = PluginFormatSchemaView &
  Readonly<{
    assertDocument: (document: DocumentValue) => void;
    element: (type: string) => Readonly<{
      behavior?: Readonly<{
        inline?: boolean;
        markableVoid?: boolean;
        object?: boolean;
        void?: boolean;
      }>;
      structure?: Readonly<{ kind?: string; role?: string }>;
    }> | null;
    fitDocument: <D extends DocumentValue>(document: D) => D;
    getElementContentRoots: (
      element: ElementNode | string
    ) => Readonly<Record<string, string>>;
    identity: CallableSchemaIdentity;
    isInline: (node: Descendant | string) => boolean;
    isMarkableVoid: (node: Descendant | string) => boolean;
    isObject: (node: Descendant | string) => boolean;
    isVoid: (node: Descendant | string) => boolean;
  }>;

export type InternalEditorSchemaApi = EditorStateSchemaApi &
  Readonly<{
    fitDocumentAndMapPositions: (
      document: DocumentValue,
      options?: Readonly<{
        elementIds?: 'keep' | 'mint';
        forceMintIds?: boolean;
        ranges?: readonly Range[];
        report?: boolean;
      }>
    ) => FitDocumentMappedResult;
    fitDocumentWithReport: (
      document: DocumentValue,
      options?: Readonly<{
        elementIds?: 'keep' | 'mint';
        forceMintIds?: boolean;
      }>
    ) => FitDocumentReport;
  }>;

export const makeCallableIdentity = (
  id: SchemaIdentity
): CallableSchemaIdentity => Object.assign(() => id, id);

const normalizeNodeTree = (
  nodes: readonly Descendant[],
  compiled: CompiledEditorSchema,
  options: Readonly<{
    defaultBlockType: string;
    elementIds?: 'keep' | 'mint';
    forceMintIds?: boolean;
    root: RootKey;
  }>,
  repairs: SchemaRepairEntry[],
  parentPath: Path = []
): Descendant[] => {
  const out: Descendant[] = [];
  const shouldMintIds =
    options.elementIds === 'mint' &&
    (compiled.hasNodeId === true || options.forceMintIds === true);

  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    const path = [...parentPath, i];

    if (isTextNode(raw)) {
      const nextLeaf: Record<string, unknown> = { ...raw };
      if (!compiled.hasAuthored && Object.hasOwn(nextLeaf, 'authored')) {
        delete nextLeaf.authored;
      }
      if (compiled.exclusiveMarkGroups) {
        for (const group of compiled.exclusiveMarkGroups) {
          const present = group.filter(
            (key) => nextLeaf[key] !== undefined && nextLeaf[key] !== false
          );
          if (present.length > 1) {
            const kept = present[0];
            for (let pi = 1; pi < present.length; pi += 1) {
              const dropped = present[pi];
              delete nextLeaf[dropped];
              repairs.push({
                code: 'resolve-exclusive-property',
                impact: 'lossy',
                inputs: [{ path, property: dropped, root: options.root }],
                message: `Resolved exclusive property "${dropped}" in favor of "${kept}".`,
                outputs: [{ path, property: kept, root: options.root }],
                owner: 'property',
              });
            }
          }
        }
      }
      out.push(nextLeaf as TextNode);
      continue;
    }

    if (!isElementNode(raw)) continue;

    const behavior = compiled.getElementBehavior(raw.type);
    const elSpec = compiled.element(raw.type);
    const next: Record<string, unknown> = { ...raw };

    if (!compiled.hasAuthored && Object.hasOwn(next, 'authored')) {
      delete next.authored;
    }

    if (
      shouldMintIds &&
      (typeof next.id !== 'string' || next.id.length === 0)
    ) {
      next.id = nanoid(10);
    }

    const rawChildren = Array.isArray(raw.children) ? raw.children : [];
    let children = normalizeNodeTree(
      rawChildren,
      compiled,
      options,
      repairs,
      path
    );

    if (children.length === 0) {
      if (behavior.void || behavior.inline) {
        children = [{ text: '' }];
      } else if (
        elSpec &&
        !compiled.allowsElementType(raw.type, 'text') &&
        compiled.allowsElementType(raw.type, options.defaultBlockType)
      ) {
        children = [
          {
            children: [{ text: '' }],
            ...(shouldMintIds ? { id: nanoid(10) } : {}),
            type: options.defaultBlockType,
          },
        ];
      } else {
        children = [{ text: '' }];
      }
    }

    if (!behavior.inline && !behavior.void) {
      const hasInline = children.some(
        (c) => isElementNode(c) && compiled.getElementBehavior(c.type).inline
      );
      if (hasInline) {
        const flanked: Descendant[] = [];
        for (let ci = 0; ci < children.length; ci += 1) {
          const child = children[ci];
          const isInl =
            isElementNode(child) &&
            compiled.getElementBehavior(child.type).inline;
          if (isInl) {
            const prev = flanked.at(-1);
            if (!prev || !isTextNode(prev)) {
              const spacerPath = [...path, flanked.length];
              repairs.push({
                code: 'insert-inline-spacer',
                impact: 'lossless',
                inputs: [{ path: spacerPath, root: options.root }],
                message: 'Inserted empty text spacer before inline element.',
                outputs: [{ path: spacerPath, root: options.root }],
                owner: 'grammar',
              });
              flanked.push({ text: '' });
            }
            flanked.push(child);
            const nextChild = children[ci + 1];
            if (!nextChild || !isTextNode(nextChild)) {
              const spacerPath = [...path, flanked.length];
              repairs.push({
                code: 'insert-inline-spacer',
                impact: 'lossless',
                inputs: [{ path: spacerPath, root: options.root }],
                message: 'Inserted empty text spacer after inline element.',
                outputs: [{ path: spacerPath, root: options.root }],
                owner: 'grammar',
              });
              flanked.push({ text: '' });
            }
          } else {
            flanked.push(child);
          }
        }
        children = flanked;
      }
    }

    next.children = children;
    if (compiled.hasPropertyValidators && compiled.validateNodeProps) {
      compiled.validateNodeProps(next as ElementNode);
    }
    out.push(next as ElementNode);
  }

  if (parentPath.length === 0 && out.length === 0) {
    out.push({
      children: [{ text: '' }],
      ...(shouldMintIds ? { id: nanoid(10) } : {}),
      type: options.defaultBlockType,
    });
  }

  return out;
};

const clampPointInNodes = (
  nodes: readonly Descendant[],
  point: Point
): Point | null => {
  const walkToLeaf = (
    list: readonly Descendant[],
    path: readonly number[]
  ): { leaf: TextNode; path: Path } | null => {
    if (path.length === 0 || list.length === 0) return null;
    const idx = Math.max(0, Math.min(path[0], list.length - 1));
    const node = list[idx];
    if (isTextNode(node)) {
      return { leaf: node, path: [idx] };
    }
    if (isElementNode(node)) {
      if (path.length > 1) {
        const sub = walkToLeaf(node.children, path.slice(1));
        if (sub) return { leaf: sub.leaf, path: [idx, ...sub.path] };
      }
      const findFirst = (
        items: readonly Descendant[],
        prefix: Path
      ): { leaf: TextNode; path: Path } | null => {
        for (let i = 0; i < items.length; i += 1) {
          const item = items[i];
          if (isTextNode(item)) return { leaf: item, path: [...prefix, i] };
          if (isElementNode(item)) {
            const found = findFirst(item.children, [...prefix, i]);
            if (found) return found;
          }
        }
        return null;
      };
      return findFirst(node.children, [idx]);
    }
    return null;
  };

  const resolved = walkToLeaf(nodes, point.path);
  if (!resolved) return null;
  const clampedOffset = Math.max(
    0,
    Math.min(point.offset, resolved.leaf.text.length)
  );
  return {
    ...(point.root ? { root: point.root } : {}),
    offset: clampedOffset,
    path: resolved.path,
  };
};

export const resolveDefaultBlockType = (compiled: CompiledSchema): string => {
  if (compiled.element('paragraph')) return 'paragraph';
  if (compiled.element('p')) return 'p';
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline && !b.void) return type;
  }
  return 'paragraph';
};

const gridStructureFor = (
  type: string
): Readonly<{ kind: 'grid'; role: 'cell' | 'grid' | 'row' }> | undefined => {
  if (type === 'table') return { kind: 'grid', role: 'grid' };
  if (type === 'tableRow' || type === 'tr' || type === 'table-row') {
    return { kind: 'grid', role: 'row' };
  }
  if (
    type === 'tableCell' ||
    type === 'td' ||
    type === 'th' ||
    type === 'table-cell'
  ) {
    return { kind: 'grid', role: 'cell' };
  }
  return undefined;
};

export const createDetachedEditorSchema = (
  compiled: CompiledEditorSchema,
  _document?: DocumentValue
): InternalEditorSchemaApi => {
  const defaultBlockType = resolveDefaultBlockType(compiled);

  const fitDocumentWithReport = (
    document: DocumentValue,
    options?: Readonly<{
      elementIds?: 'keep' | 'mint';
      forceMintIds?: boolean;
    }>
  ): FitDocumentReport => {
    const repairs: SchemaRepairEntry[] = [];
    const fittedChildren = normalizeNodeTree(
      document.children,
      compiled,
      {
        defaultBlockType,
        elementIds: options?.elementIds,
        forceMintIds: options?.forceMintIds,
        root: MAIN_ROOT_KEY,
      },
      repairs
    );
    let fittedRoots: Record<string, readonly Descendant[]> | undefined;
    if (document.roots) {
      fittedRoots = {};
      for (const [rootKey, rootChildren] of Object.entries(document.roots)) {
        fittedRoots[rootKey] = normalizeNodeTree(
          rootChildren,
          compiled,
          {
            defaultBlockType,
            elementIds: options?.elementIds,
            forceMintIds: options?.forceMintIds,
            root: rootKey,
          },
          repairs
        );
      }
    }
    const fittedDoc = deriveDocumentValue(document, {
      children: fittedChildren,
      ...(fittedRoots ? { roots: fittedRoots } : {}),
    }) as EditorDocumentValue;

    return Object.freeze({
      document: fittedDoc,
      repairs: Object.freeze(repairs),
    });
  };

  const fitDocumentAndMapPositions = (
    document: DocumentValue,
    options?: Readonly<{
      elementIds?: 'keep' | 'mint';
      forceMintIds?: boolean;
      ranges?: readonly Range[];
      report?: boolean;
    }>
  ): FitDocumentMappedResult => {
    const { document: fittedDoc, repairs } = fitDocumentWithReport(document, {
      elementIds: options?.elementIds,
      forceMintIds: options?.forceMintIds,
    });
    const ranges = (options?.ranges ?? []).map((range) => {
      const root = selectionRoot(range) ?? MAIN_ROOT_KEY;
      const rootNodes =
        readNamedRootChildren(fittedDoc, root) ?? fittedDoc.children;
      const anchor = clampPointInNodes(rootNodes, range.anchor);
      const focus = clampPointInNodes(rootNodes, range.focus);
      if (!anchor || !focus) return null;
      return { anchor, focus };
    });
    return Object.freeze({
      document: fittedDoc,
      ranges: Object.freeze(ranges),
      repairs,
    });
  };

  const fitDocument = <D extends DocumentValue>(document: D): D =>
    fitDocumentWithReport(document).document as D;

  const assertDocument = (document: DocumentValue): void => {
    const hasTable = compiled.element('table') !== undefined;
    const isAllowed = (type: string): boolean =>
      type === 'paragraph' ||
      compiled.element(type) !== undefined ||
      (hasTable &&
        (type === 'tableRow' ||
          type === 'tr' ||
          type === 'tableCell' ||
          type === 'td' ||
          type === 'th'));
    const checkNodes = (nodes: readonly Descendant[]): void => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        if (!isAllowed(node.type)) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${node.type}"`
          );
        }
        const customValidators = compiled.elementPropertyValidators?.get(
          node.type
        );
        if (customValidators) {
          const rec = node as Readonly<Record<string, unknown>>;
          for (const [k, validate] of customValidators) {
            if (rec[k] !== undefined && !validate(rec[k])) {
              throw new EditorSchemaValidationError(
                `Invalid node property "${k}" on element type "${node.type}"`
              );
            }
          }
        }
        if (
          compiled.hasPropertyValidators &&
          compiled.element(node.type) !== undefined &&
          compiled.validateNodeProps &&
          !compiled.validateNodeProps(node)
        ) {
          const elDef = compiled.element(node.type) as
            | {
                readonly properties?: Record<
                  string,
                  { readonly validate?: (v: unknown) => boolean }
                >;
              }
            | undefined;
          let badKey: string | undefined;
          if (elDef?.properties) {
            const rec = node as Readonly<Record<string, unknown>>;
            for (const [k, desc] of Object.entries(elDef.properties)) {
              if (
                typeof desc?.validate === 'function' &&
                !desc.validate(rec[k])
              ) {
                badKey = k;
                break;
              }
            }
          }
          throw new EditorSchemaValidationError(
            badKey
              ? `Invalid node property "${badKey}" on element type "${node.type}"`
              : `Invalid node properties on element type "${node.type}"`
          );
        }
        if (node.children.length > 0) checkNodes(node.children);
      }
    };
    if (!document || !Array.isArray(document.children)) {
      throw new Error(
        'Invalid document: expected an object with a "children" array'
      );
    }
    checkNodes(document.children);
    if (document.roots && typeof document.roots === 'object') {
      for (const rootNodes of Object.values(document.roots)) {
        if (Array.isArray(rootNodes)) checkNodes(rootNodes);
      }
    }
  };

  const rawSchema = compiled as CompiledSchema & {
    getProperty?: (key: string) => unknown;
  };
  const typeOf = (nodeOrType: Descendant | string): string | null =>
    typeof nodeOrType === 'string'
      ? nodeOrType
      : isElementNode(nodeOrType)
        ? nodeOrType.type
        : null;

  return Object.freeze({
    allowsElementType: (parentType: string, childType: string) =>
      compiled.allowsElementType(parentType, childType),
    assertDocument,
    element: (type: string) => {
      const el = compiled.element(type);
      const structure = gridStructureFor(type);
      if (!el && !structure) return null;
      return {
        ...el,
        behavior: compiled.getElementBehavior(type),
        ...(structure ? { structure } : {}),
      };
    },
    fitDocument,
    fitDocumentAndMapPositions,
    fitDocumentWithReport,
    getElementBehavior: (type: ElementNode | string) =>
      compiled.getElementBehavior(type),
    getElementContentRoots: (el: ElementNode | string) => {
      const t = typeOf(el);
      if (!t) return Object.freeze({});
      const rawRoots = compiled.getElementContentRoots(t);
      const declaredSlots = new Set<string>(
        Array.isArray(rawRoots)
          ? (rawRoots as ReadonlyArray<{ slot?: string; key?: string }>)
              .map((s) => s.slot ?? s.key)
              .filter((k): k is string => typeof k === 'string')
          : rawRoots && typeof rawRoots === 'object'
            ? Object.keys(rawRoots)
            : []
      );
      if (declaredSlots.size === 0) return Object.freeze({});
      const out: Record<string, string> = {};
      const nodeRec =
        typeof el === 'object' && el !== null
          ? (el as Record<string, unknown>)
          : undefined;
      const childRoots =
        nodeRec && isRecord(nodeRec.childRoots)
          ? nodeRec.childRoots
          : undefined;
      for (const slot of declaredSlots) {
        const val =
          (childRoots && Object.hasOwn(childRoots, slot)
            ? childRoots[slot]
            : undefined) ??
          (nodeRec && Object.hasOwn(nodeRec, slot) ? nodeRec[slot] : undefined);
        if (typeof val === 'string' && val.length > 0) out[slot] = val;
      }
      return Object.freeze(out);
    },
    getProperty: (key: string) =>
      rawSchema.getProperty
        ? rawSchema.getProperty(key)
        : compiled.property(key),
    getVocabulary: (...args: any[]) => compiled.getVocabulary(...args),
    identity: compiled.identity,
    isInline: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isInline(t);
    },
    isMarkableVoid: (node: Descendant | string) => {
      const t = typeOf(node);
      if (t === null) return false;
      if (compiled.markableVoidTypes?.has(t)) return true;
      const b = compiled.getElementBehavior(t) as {
        markableVoid?: boolean;
      };
      return b.markableVoid === true;
    },
    isObject: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isObject(t);
    },
    isVoid: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isVoid(t);
    },
    property: (key: string) => compiled.property(key),
  });
};
