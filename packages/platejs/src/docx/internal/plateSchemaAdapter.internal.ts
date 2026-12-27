import {
  type CompiledSchema,
  type CompiledSchemaIdentity,
  type Editor,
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
  selectionRoot,
  type TextNode,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import type { PluginFormatSchemaView } from './docxMappingTypes.internal';
import {
  type AdaptedPlugin,
  getPlateRuntime,
  type PlateRuntime,
} from './plateRuntimeAdapter.internal';
import {
  getEditorRuntimeOwner,
  isRecord,
  deriveDocumentValue,
  type EditorDocumentValue,
  type EditorSchemaRepairCode,
  readNamedRootChildren,
} from './plateViewAdapter.internal';

type CompiledPropertyRecord = Readonly<{
  descriptor: Readonly<{ generate?: () => unknown }>;
  key: string;
  placement: 'element' | 'text';
}>;

type CompiledSchemaProperties = Readonly<{
  byId: ReadonlyMap<string, CompiledPropertyRecord>;
  elementAllowedByType: ReadonlyMap<string, ReadonlySet<string>>;
  lookup: Readonly<{
    element: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
    text: Readonly<{ exact: ReadonlyMap<string, readonly string[]> }>;
  }>;
}>;

export type CompiledEditorSchema = CompiledSchema &
  Readonly<{
    exclusiveMarkGroups?: ReadonlyArray<readonly string[]>;
    hasAuthored?: boolean;
    hasNodeId?: boolean;
    identity: CompiledSchemaIdentity;
    markableVoidTypes?: ReadonlySet<string>;
    primaryRoot: Readonly<{
      content: Readonly<{
        defaultPlan?: Readonly<{ kind: 'element'; type: string }>;
      }>;
    }>;
    properties: CompiledSchemaProperties;
    roots: ReadonlySet<string>;
  }>;

const BLOCK_STYLE_TYPES = new Set([
  'paragraph',
  'heading',
  'blockquote',
  'codeBlock',
  'image',
  'equation',
]);

const resolveDefaultBlockType = (compiled: CompiledSchema): string => {
  if (compiled.element('paragraph')) return 'paragraph';
  if (compiled.element('p')) return 'p';
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline && !b.void) return type;
  }
  return 'paragraph';
};

const buildCompiledProperties = (
  compiled: CompiledSchema,
  runtime: PlateRuntime
): CompiledSchemaProperties => {
  const byId = new Map<string, CompiledPropertyRecord>();
  const elementExact = new Map<string, string[]>();
  const textExact = new Map<string, string[]>();
  const elementAllowedByType = new Map<string, Set<string>>();

  const addExact = (
    map: Map<string, string[]>,
    key: string,
    propId: string
  ) => {
    const list = map.get(key) ?? [];
    if (!list.includes(propId)) list.push(propId);
    map.set(key, list);
  };

  const registerElementProp = (
    key: string,
    types: readonly string[],
    generate?: () => unknown
  ) => {
    const propId = `element:${key}`;
    if (!byId.has(propId)) {
      const gen = generate ?? (key === 'id' ? () => nanoid(10) : undefined);
      byId.set(propId, {
        descriptor: gen ? { generate: gen } : {},
        key,
        placement: 'element',
      });
    }
    addExact(elementExact, key, propId);
    for (const t of types) {
      let set = elementAllowedByType.get(t);
      if (!set) {
        set = new Set();
        elementAllowedByType.set(t, set);
      }
      set.add(propId);
    }
  };

  const blockStyleTargets = [...compiled.nodes.keys(), 'paragraph'].filter(
    (t, i, arr) =>
      arr.indexOf(t) === i &&
      !compiled.getElementBehavior(t).inline &&
      BLOCK_STYLE_TYPES.has(t)
  );

  registerElementProp('id', [...compiled.nodes.keys(), 'paragraph']);
  if (compiled.element('field') !== undefined) {
    registerElementProp('fieldId', ['field'], () => nanoid());
  }
  for (const [nodeType, nodeDef] of compiled.nodes) {
    if (!nodeDef.properties) continue;
    for (const [propKey, desc] of Object.entries(nodeDef.properties)) {
      if (isRecord(desc) && typeof desc.generate === 'function') {
        registerElementProp(
          propKey,
          [nodeType],
          desc.generate as () => unknown
        );
      }
    }
  }

  const resolveTargets = (plugin: AdaptedPlugin): readonly string[] => {
    const injectSpec = isRecord(plugin.spec.inject)
      ? plugin.spec.inject
      : undefined;
    const rawTargets = [
      plugin.initialState.targetPlugins,
      plugin.spec.targetPlugins,
      injectSpec?.targetPlugins,
    ].find(Array.isArray);
    if (rawTargets && rawTargets.length > 0) {
      const resolved: string[] = [];
      for (const entry of rawTargets) {
        let elType: string | undefined;
        if (typeof entry === 'string') {
          elType = runtime.model.byName[entry]?.elementType ?? entry;
        } else if (isRecord(entry)) {
          const key =
            typeof entry.key === 'string'
              ? entry.key
              : typeof entry.name === 'string'
                ? entry.name
                : undefined;
          const schemaEl =
            isRecord(entry.spec) &&
            isRecord(entry.spec.schema) &&
            isRecord(entry.spec.schema.element)
              ? entry.spec.schema.element
              : undefined;
          elType =
            (typeof schemaEl?.type === 'string' ? schemaEl.type : undefined) ??
            (key ? (runtime.model.byName[key]?.elementType ?? key) : undefined);
        }
        if (elType && !resolved.includes(elType)) resolved.push(elType);
      }
      if (resolved.length > 0) return resolved;
    }
    return plugin.name === 'list'
      ? blockStyleTargets.filter((t) => t !== 'equation' && t !== 'image')
      : blockStyleTargets;
  };

  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    if (!binding) continue;
    if (binding.kind === 'mark' && binding.propertyKey) {
      const propId = `text:${binding.propertyKey}`;
      if (!byId.has(propId)) {
        byId.set(propId, {
          descriptor: {},
          key: binding.propertyKey,
          placement: 'text',
        });
      }
      addExact(textExact, binding.propertyKey, propId);
    }
    if (binding.elementPropertyKeys.length > 0) {
      const targets = resolveTargets(plugin);
      for (const propKey of binding.elementPropertyKeys) {
        registerElementProp(propKey, targets);
      }
    }
  }

  return Object.freeze({
    byId,
    elementAllowedByType,
    lookup: Object.freeze({
      element: Object.freeze({ exact: elementExact }),
      text: Object.freeze({ exact: textExact }),
    }),
  });
};

const compiledSchemaCache = new WeakMap<object, CompiledEditorSchema>();

export const getCompiledEditorSchema = (
  editor: Editor
): CompiledEditorSchema => {
  const owner = getEditorRuntimeOwner(editor);
  const cached = compiledSchemaCache.get(owner);
  if (cached) return cached;

  const compiled = owner.state?.schema;
  if (!compiled) throw new Error('Editor has no compiled schema.');

  const runtime = getPlateRuntime(owner);
  const roots = new Set<string>(
    runtime.plugins.pagination ? ['main', 'header:*', 'footer:*'] : ['main']
  );
  const markableVoidTypes = new Set<string>();
  const exclusiveByGroup = new Map<string, string[]>();

  for (const plugin of runtime.pluginList) {
    const binding = runtime.model.byName[plugin.name];
    const nodeSpec = isRecord(plugin.spec.node) ? plugin.spec.node : undefined;
    const schemaSpec = isRecord(plugin.spec.schema)
      ? plugin.spec.schema
      : undefined;
    const markSchema =
      schemaSpec && isRecord(schemaSpec.mark) ? schemaSpec.mark : undefined;
    if (
      markSchema &&
      Array.isArray(markSchema.exclusive) &&
      binding?.propertyKey
    ) {
      for (const group of markSchema.exclusive) {
        const gid =
          typeof group === 'string'
            ? group
            : isRecord(group) && typeof group.id === 'string'
              ? group.id
              : undefined;
        if (!gid) continue;
        const list = exclusiveByGroup.get(gid) ?? [];
        if (!list.includes(binding.propertyKey)) list.push(binding.propertyKey);
        exclusiveByGroup.set(gid, list);
      }
    }
    if (!binding?.elementType) continue;
    const elSchema =
      schemaSpec && isRecord(schemaSpec.element)
        ? schemaSpec.element
        : undefined;
    if (
      elSchema?.markableVoid === true ||
      nodeSpec?.markableVoid === true ||
      (isRecord(elSchema?.behavior) &&
        elSchema.behavior.markableVoid === true) ||
      plugin.name === 'mention'
    ) {
      markableVoidTypes.add(binding.elementType);
    }
  }

  const exclusiveMarkGroups = [...exclusiveByGroup.values()].filter(
    (g) => g.length > 1
  );
  const enriched = Object.assign(Object.create(compiled), compiled, {
    exclusiveMarkGroups:
      exclusiveMarkGroups.length > 0 ? exclusiveMarkGroups : undefined,
    hasAuthored: Boolean(runtime.plugins.authored),
    hasNodeId: Boolean(runtime.plugins.nodeId),
    markableVoidTypes,
    primaryRoot: Object.freeze({
      content: Object.freeze({
        defaultPlan: Object.freeze({
          kind: 'element' as const,
          type: resolveDefaultBlockType(compiled),
        }),
      }),
    }),
    properties: buildCompiledProperties(compiled, runtime),
    roots,
  }) as CompiledEditorSchema;

  compiledSchemaCache.set(owner, enriched);
  return enriched;
};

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
    identity: CompiledSchemaIdentity;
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

const TABLE_SUBTYPES = new Set(['tableRow', 'tr', 'tableCell', 'td', 'th']);

const GRID_ROLES: Readonly<Record<string, 'cell' | 'grid' | 'row'>> = {
  table: 'grid',
  'table-cell': 'cell',
  'table-row': 'row',
  tableCell: 'cell',
  tableRow: 'row',
  td: 'cell',
  th: 'cell',
  tr: 'row',
};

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
  const makeDefaultBlock = (): ElementNode => ({
    children: [{ text: '' }],
    ...(shouldMintIds ? { id: nanoid(10) } : {}),
    type: options.defaultBlockType,
  });

  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    const path = [...parentPath, i];

    if (isTextNode(raw)) {
      const nextLeaf: Record<string, unknown> = { ...raw };
      if (!compiled.hasAuthored) delete nextLeaf.authored;
      for (const group of compiled.exclusiveMarkGroups ?? []) {
        const present = group.filter(
          (key) => nextLeaf[key] !== undefined && nextLeaf[key] !== false
        );
        for (let pi = 1; pi < present.length; pi += 1) {
          const dropped = present[pi];
          delete nextLeaf[dropped];
          repairs.push({
            code: 'resolve-exclusive-property',
            impact: 'lossy',
            inputs: [{ path, property: dropped, root: options.root }],
            message: `Resolved exclusive property "${dropped}" in favor of "${present[0]}".`,
            outputs: [{ path, property: present[0], root: options.root }],
            owner: 'property',
          });
        }
      }
      out.push(nextLeaf as TextNode);
      continue;
    }

    if (!isElementNode(raw)) continue;
    const behavior = compiled.getElementBehavior(raw.type);
    const next: Record<string, unknown> = { ...raw };
    if (!compiled.hasAuthored) delete next.authored;
    if (
      shouldMintIds &&
      (typeof next.id !== 'string' || next.id.length === 0)
    ) {
      next.id = nanoid(10);
    }

    let children = normalizeNodeTree(
      Array.isArray(raw.children) ? raw.children : [],
      compiled,
      options,
      repairs,
      path
    );
    if (children.length === 0) {
      children =
        !behavior.void &&
        !behavior.inline &&
        compiled.element(raw.type) &&
        !compiled.allowsElementType(raw.type, 'text') &&
        compiled.allowsElementType(raw.type, options.defaultBlockType)
          ? [makeDefaultBlock()]
          : [{ text: '' }];
    }

    if (
      !behavior.inline &&
      !behavior.void &&
      children.some(
        (c) => isElementNode(c) && compiled.getElementBehavior(c.type).inline
      )
    ) {
      const flanked: Descendant[] = [];
      const pushSpacer = (side: 'after' | 'before') => {
        const spacerPath = [...path, flanked.length];
        repairs.push({
          code: 'insert-inline-spacer',
          impact: 'lossless',
          inputs: [{ path: spacerPath, root: options.root }],
          message: `Inserted empty text spacer ${side} inline element.`,
          outputs: [{ path: spacerPath, root: options.root }],
          owner: 'grammar',
        });
        flanked.push({ text: '' });
      };
      for (let ci = 0; ci < children.length; ci += 1) {
        const child = children[ci];
        if (
          isElementNode(child) &&
          compiled.getElementBehavior(child.type).inline
        ) {
          const prev = flanked.at(-1);
          if (!prev || !isTextNode(prev)) pushSpacer('before');
          flanked.push(child);
          const nextChild = children[ci + 1];
          if (!nextChild || !isTextNode(nextChild)) pushSpacer('after');
        } else {
          flanked.push(child);
        }
      }
      children = flanked;
    }

    next.children = children;
    if (compiled.hasPropertyValidators) {
      compiled.validateNodeProps?.(next as ElementNode);
    }
    out.push(next as ElementNode);
  }

  if (parentPath.length === 0 && out.length === 0) out.push(makeDefaultBlock());
  return out;
};

const walkToLeaf = (
  list: readonly Descendant[],
  path: readonly number[]
): { leaf: TextNode; path: Path } | null => {
  if (list.length === 0) return null;
  if (path.length === 0) {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (isTextNode(item)) return { leaf: item, path: [i] };
      if (isElementNode(item)) {
        const found = walkToLeaf(item.children, []);
        if (found) return { leaf: found.leaf, path: [i, ...found.path] };
      }
    }
    return null;
  }
  const idx = Math.max(0, Math.min(path[0], list.length - 1));
  const node = list[idx];
  if (isTextNode(node)) return { leaf: node, path: [idx] };
  if (isElementNode(node)) {
    const sub =
      walkToLeaf(node.children, path.slice(1)) ?? walkToLeaf(node.children, []);
    if (sub) return { leaf: sub.leaf, path: [idx, ...sub.path] };
  }
  return null;
};

const clampPointInNodes = (
  nodes: readonly Descendant[],
  point: Point
): Point | null => {
  const resolved = point.path.length > 0 ? walkToLeaf(nodes, point.path) : null;
  if (!resolved) return null;
  return {
    ...(point.root ? { root: point.root } : {}),
    offset: Math.max(0, Math.min(point.offset, resolved.leaf.text.length)),
    path: resolved.path,
  };
};

export const createDetachedEditorSchema = (
  compiled: CompiledEditorSchema,
  _document?: DocumentValue
): InternalEditorSchemaApi => {
  const defaultBlockType = resolveDefaultBlockType(compiled);
  const typeOf = (node: Descendant | string): string | null =>
    typeof node === 'string' ? node : isElementNode(node) ? node.type : null;

  const fitDocumentWithReport = (
    document: DocumentValue,
    options?: Readonly<{ elementIds?: 'keep' | 'mint'; forceMintIds?: boolean }>
  ): FitDocumentReport => {
    const repairs: SchemaRepairEntry[] = [];
    const fitNodes = (nodes: readonly Descendant[], root: RootKey) =>
      normalizeNodeTree(
        nodes,
        compiled,
        {
          defaultBlockType,
          elementIds: options?.elementIds,
          forceMintIds: options?.forceMintIds,
          root,
        },
        repairs
      );
    const fittedRoots = document.roots
      ? Object.fromEntries(
          Object.entries(document.roots).map(([k, v]) => [k, fitNodes(v, k)])
        )
      : undefined;
    return Object.freeze({
      document: deriveDocumentValue(document, {
        children: fitNodes(document.children, MAIN_ROOT_KEY),
        ...(fittedRoots ? { roots: fittedRoots } : {}),
      }),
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
    const { document: fittedDoc, repairs } = fitDocumentWithReport(
      document,
      options
    );
    const ranges = (options?.ranges ?? []).map((range) => {
      const rootNodes =
        readNamedRootChildren(
          fittedDoc,
          selectionRoot(range) ?? MAIN_ROOT_KEY
        ) ?? fittedDoc.children;
      const anchor = clampPointInNodes(rootNodes, range.anchor);
      const focus = clampPointInNodes(rootNodes, range.focus);
      return anchor && focus ? { anchor, focus } : null;
    });
    return Object.freeze({
      document: fittedDoc,
      ranges: Object.freeze(ranges),
      repairs,
    });
  };

  const assertDocument = (document: DocumentValue): void => {
    if (!document || !Array.isArray(document.children)) {
      throw new Error(
        'Invalid document: expected an object with a "children" array'
      );
    }
    const hasTable = compiled.element('table') !== undefined;
    const checkNodes = (nodes: readonly Descendant[]): void => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        const knownEl = compiled.element(node.type) !== undefined;
        if (
          node.type !== 'paragraph' &&
          !knownEl &&
          !(hasTable && TABLE_SUBTYPES.has(node.type))
        ) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${node.type}"`
          );
        }
        if (
          compiled.hasPropertyValidators &&
          knownEl &&
          compiled.validateNodeProps
        ) {
          let badKey: string | undefined;
          if (
            !compiled.validateNodeProps(node, (k) => {
              badKey = k;
            })
          ) {
            throw new EditorSchemaValidationError(
              badKey
                ? `Invalid node property "${badKey}" on element type "${node.type}"`
                : `Invalid node properties on element type "${node.type}"`
            );
          }
        }
        if (node.children.length > 0) checkNodes(node.children);
      }
    };
    checkNodes(document.children);
    for (const rootNodes of Object.values(document.roots ?? {})) {
      if (Array.isArray(rootNodes)) checkNodes(rootNodes);
    }
  };

  return Object.freeze({
    allowsElementType: (parentType: string, childType: string) =>
      compiled.allowsElementType(parentType, childType),
    assertDocument,
    element: (type: string) => {
      const el = compiled.element(type);
      const role = GRID_ROLES[type];
      return !el && !role
        ? null
        : {
            ...el,
            behavior: compiled.getElementBehavior(type),
            ...(role ? { structure: { kind: 'grid', role } } : {}),
          };
    },
    fitDocument: <D extends DocumentValue>(document: D): D =>
      fitDocumentWithReport(document).document as D,
    fitDocumentAndMapPositions,
    fitDocumentWithReport,
    getElementBehavior: (type: ElementNode | string) =>
      compiled.getElementBehavior(type),
    getElementContentRoots: (el: ElementNode | string) => {
      const t = typeOf(el);
      if (!t) return Object.freeze({});
      const rawRoots = compiled.getElementContentRoots(t);
      const slots = Array.isArray(rawRoots)
        ? (rawRoots as ReadonlyArray<{ key?: string; slot?: string }>)
            .map((s) => s.slot ?? s.key)
            .filter((k): k is string => typeof k === 'string')
        : isRecord(rawRoots)
          ? Object.keys(rawRoots)
          : [];
      if (slots.length === 0) return Object.freeze({});
      const nodeRec = isRecord(el) ? el : undefined;
      const childRoots = isRecord(nodeRec?.childRoots)
        ? nodeRec.childRoots
        : undefined;
      const out: Record<string, string> = {};
      for (const slot of slots) {
        const val =
          (childRoots && Object.hasOwn(childRoots, slot)
            ? childRoots[slot]
            : undefined) ??
          (nodeRec && Object.hasOwn(nodeRec, slot) ? nodeRec[slot] : undefined);
        if (typeof val === 'string' && val.length > 0) out[slot] = val;
      }
      return Object.freeze(out);
    },
    getProperty: (key: string) => compiled.property(key),
    getVocabulary: (...args: Parameters<CompiledSchema['getVocabulary']>) =>
      compiled.getVocabulary(...args),
    identity: compiled.identity,
    isInline: (node: Descendant | string) => {
      const t = typeOf(node);
      return t !== null && compiled.isInline(t);
    },
    isMarkableVoid: (node: Descendant | string) => {
      const t = typeOf(node);
      return (
        t !== null &&
        (Boolean(compiled.markableVoidTypes?.has(t)) ||
          compiled.getElementBehavior(t).markableVoid === true)
      );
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
