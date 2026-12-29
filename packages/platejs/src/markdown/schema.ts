import {
  type CompiledSchema,
  type Descendant,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
  isTextNode,
  type RootKey,
} from '../core';
import { hasSameLeafMarks } from '../core/clone';
import { normalizeElementChildren } from '../core/schema';
import {
  type KnownProp,
  type MarkdownPropertyValueSpec,
  resolvePluginKey,
} from './host';
import type { EditorDocumentValue } from './types';

type MarkdownSchemaPropertyDescriptor = Readonly<{
  id: string;
  key: string;
  owner: string;
  placement: 'element' | 'text';
  role: 'mark' | 'metadata' | 'property';
  target: string;
  value?: MarkdownPropertyValueSpec;
}>;

type MarkdownSchemaElementBehavior = Readonly<{
  inline: boolean;
  markableVoid?: boolean;
  object: boolean;
  plainText: boolean;
  readOnly: boolean;
  selectable: boolean;
  void: boolean;
}>;

type MarkdownSchemaElementDescriptor = Readonly<{
  behavior: MarkdownSchemaElementBehavior;
  content?: Readonly<{ allowsText?: boolean; raw?: string }>;
  type: string;
}>;

export type MarkdownSchemaView = Readonly<{
  allowsElementType: (parentType: string, childType: string) => boolean;
  assertDocument: (doc: EditorDocumentValue) => EditorDocumentValue;
  assertFragment: (nodes: readonly Descendant[]) => readonly Descendant[];
  createDefaultChild: (opts?: { at?: readonly number[] }) => ElementNode | null;
  element: (type: string) => MarkdownSchemaElementDescriptor | null;
  fitBlock: (block: Descendant) => Descendant;
  fitDocument: (doc: EditorDocumentValue) => EditorDocumentValue;
  fitDocumentWithReport: (doc: EditorDocumentValue) => Readonly<{
    document: EditorDocumentValue;
    repairs: readonly MarkdownSchemaRepairItem[];
  }>;
  getElementBehavior: (
    type: ElementNode | string
  ) => MarkdownSchemaElementBehavior;
  getElementContentRoots: (
    element: ElementNode
  ) => Readonly<Record<string, string>>;
  isBlock: (node: Descendant | string) => boolean;
  isInline: (node: Descendant | string) => boolean;
  isMarkableVoid: (node: ElementNode | string) => boolean;
  isObject: (node: ElementNode | string) => boolean;
  isVoid: (node: ElementNode | string) => boolean;
  property: (input: {
    key: string;
    placement: 'element' | 'text';
    type?: string;
  }) => MarkdownSchemaPropertyDescriptor | null;
  raw: CompiledSchema;
}>;

const MARKABLE_VOID_TYPES = new Set([
  'date',
  'footnoteReference',
  'inlineEquation',
  'mention',
  'reference',
]);
const BLOCK_CONTAINER_TYPES = new Set([
  'blockquote',
  'callout',
  'column',
  'columnGroup',
  'details',
  'footnoteDefinition',
  'table',
  'tableCell',
  'tableRow',
]);

const IMPLICIT_SUB_ELEMENTS: Readonly<
  Record<string, readonly [parent: string, rawContent?: string]>
> = {
  column: ['columnGroup', 'block+'],
  summary: ['details'],
  tableCell: ['table', 'block+'],
  tableRow: ['table', 'tableCell*'],
};

const DEFAULT_BLOCK_BEHAVIOR: MarkdownSchemaElementBehavior = Object.freeze({
  inline: false,
  markableVoid: false,
  object: false,
  plainText: false,
  readOnly: false,
  selectable: true,
  void: false,
});

export const readOverrideElementTypes = (
  schemaConfig: unknown
): ReadonlyMap<string, string> => {
  const map = new Map<string, string>();
  const overrides = (
    schemaConfig as { readonly overrides?: readonly unknown[] } | undefined
  )?.overrides;
  if (!Array.isArray(overrides)) return map;
  for (const raw of overrides) {
    if (!raw || typeof raw !== 'object') continue;
    const ov = raw as {
      readonly args?: readonly [
        unknown,
        { readonly element?: { readonly type?: string } }?,
      ];
      readonly element?: { readonly type?: string };
      readonly plugin?: unknown;
      readonly target?: unknown;
    };
    const key = resolvePluginKey(
      Array.isArray(ov.args) ? ov.args[0] : (ov.plugin ?? ov.target)
    );
    const elType = Array.isArray(ov.args)
      ? ov.args[1]?.element?.type
      : ov.element?.type;
    if (key && typeof elType === 'string' && elType.length > 0) {
      map.set(key, elType);
    }
  }
  return map;
};

const allowsTextForElement = (type: string, rawContent?: string): boolean =>
  !BLOCK_CONTAINER_TYPES.has(type) &&
  !(
    typeof rawContent === 'string' &&
    (rawContent.includes('block') ||
      rawContent.includes('column') ||
      rawContent.includes('tableRow') ||
      rawContent.includes('tableCell'))
  );

export const createMarkdownSchemaView = (
  compiledSchema: CompiledSchema,
  knownProps: ReadonlyMap<string, readonly KnownProp[]>,
  schemaConfig?: unknown,
  fallbackMath = false
): MarkdownSchemaView => {
  const overrideTypeToOriginal = new Map<string, string>();
  for (const [origKey, ovType] of readOverrideElementTypes(schemaConfig)) {
    overrideTypeToOriginal.set(ovType, origKey);
  }
  const getElementBehavior = (
    nodeOrType: ElementNode | string
  ): MarkdownSchemaElementBehavior => {
    const type = typeof nodeOrType === 'string' ? nodeOrType : nodeOrType.type;
    const beh = compiledSchema.getElementBehavior(nodeOrType);
    const slice = compiledSchema.getElementSlicePolicy?.(nodeOrType);
    const isVoid = Boolean(beh.void);
    const isInline = Boolean(beh.inline);
    return Object.freeze({
      inline: isInline,
      markableVoid: isVoid && isInline && MARKABLE_VOID_TYPES.has(type),
      object: Boolean(compiledSchema.isObject(type)),
      plainText: Boolean(slice?.plainText),
      readOnly: Boolean(beh.readOnly),
      selectable: Boolean(beh.selectable),
      void: isVoid,
    });
  };

  const element = (type: string): MarkdownSchemaElementDescriptor | null => {
    const raw = compiledSchema.element(type) as
      | {
          readonly content?:
            | string
            | { readonly expression?: unknown; readonly raw?: string };
          readonly type?: string;
        }
      | undefined;
    if (!raw) {
      const origKey = overrideTypeToOriginal.get(type);
      if (origKey) {
        const origRaw = compiledSchema.element(origKey) as
          | { readonly content?: string }
          | undefined;
        if (origRaw) {
          return {
            behavior: getElementBehavior(origKey),
            content: {
              allowsText: allowsTextForElement(origKey, origRaw.content),
              ...(origRaw.content ? { raw: origRaw.content } : {}),
            },
            type,
          };
        }
      }
      if (type === 'paragraph') {
        return {
          behavior: DEFAULT_BLOCK_BEHAVIOR,
          content: { allowsText: true },
          type,
        };
      }
      const implicit = IMPLICIT_SUB_ELEMENTS[type];
      if (implicit && compiledSchema.element(implicit[0])) {
        return {
          behavior: DEFAULT_BLOCK_BEHAVIOR,
          content: {
            allowsText: !implicit[1],
            ...(implicit[1] ? { raw: implicit[1] } : {}),
          },
          type,
        };
      }
      if (fallbackMath && (type === 'equation' || type === 'inlineEquation')) {
        const inline = type === 'inlineEquation';
        return {
          behavior: Object.freeze({
            ...DEFAULT_BLOCK_BEHAVIOR,
            inline,
            markableVoid: inline,
            void: true,
          }),
          content: { allowsText: false },
          type,
        };
      }
      return null;
    }
    const rawContentStr =
      typeof raw.content === 'string'
        ? raw.content
        : typeof raw.content?.expression === 'string'
          ? raw.content.expression
          : typeof raw.content?.raw === 'string'
            ? raw.content.raw
            : undefined;
    const hasExplicitContent =
      typeof raw.content === 'string' ||
      (raw.content !== undefined &&
        typeof raw.content === 'object' &&
        (raw.content.expression !== undefined ||
          raw.content.raw !== undefined));
    return {
      behavior: getElementBehavior(type),
      content: {
        allowsText:
          !(hasExplicitContent && compiledSchema.isBlockContent(type)) &&
          allowsTextForElement(type, rawContentStr),
        ...(rawContentStr ? { raw: rawContentStr } : {}),
      },
      type: raw.type ?? type,
    };
  };

  const property = (input: {
    key: string;
    placement: 'element' | 'text';
    type?: string;
  }): MarkdownSchemaPropertyDescriptor | null => {
    let known: MarkdownSchemaPropertyDescriptor | null = null;
    for (const [owner, props] of knownProps) {
      for (const prop of props) {
        if (prop.key !== input.key || prop.placement !== input.placement) {
          continue;
        }
        if (
          input.placement === 'element' &&
          input.type &&
          prop.targetTypes &&
          !prop.targetTypes.includes('*') &&
          !prop.targetTypes.includes(input.type)
        ) {
          continue;
        }
        known = {
          id: `${owner}:${prop.placement}:${prop.key}`,
          key: prop.key,
          owner,
          placement: prop.placement,
          role: prop.placement === 'text' ? 'mark' : 'property',
          target: input.type ?? '*',
          ...(prop.value ? { value: prop.value } : {}),
        };
        break;
      }
      if (known) break;
    }
    if (
      input.key === 'indent' &&
      input.type &&
      !known &&
      !compiledSchema.property(input.type, input.key)
    ) {
      return null;
    }
    const direct = compiledSchema.property?.(input) as
      | (Partial<MarkdownSchemaPropertyDescriptor> & { readonly key?: string })
      | null
      | undefined;
    if (!direct || typeof direct !== 'object') return known;
    const dr = direct as Record<string, unknown>;
    const resolvedOwner =
      direct.owner && direct.owner !== 'schema'
        ? direct.owner
        : (known?.owner ?? 'schema');
    const dv = (direct.value ?? {}) as Record<string, unknown>;
    const kv = (known?.value ?? {}) as Record<string, unknown>;
    return {
      id:
        direct.id && direct.owner && direct.owner !== 'schema'
          ? direct.id
          : `${resolvedOwner}:${input.placement}:${input.key}`,
      key: direct.key ?? input.key,
      owner: resolvedOwner,
      placement: input.placement,
      role:
        direct.role ??
        known?.role ??
        (input.placement === 'text' ? 'mark' : 'property'),
      target: direct.target ?? input.type ?? '*',
      value: {
        ...kv,
        ...dv,
        kind: (typeof dv.kind === 'string'
          ? dv.kind
          : typeof dr.kind === 'string'
            ? dr.kind
            : typeof kv.kind === 'string'
              ? kv.kind
              : 'string') as MarkdownPropertyValueSpec['kind'],
        ...(!('default' in dv) && 'default' in dr
          ? { default: dr.default }
          : {}),
        ...(!('omitDefault' in dv) && dr.omitDefault === true
          ? { omitDefault: true }
          : {}),
        ...(!('values' in dv) && Array.isArray(dr.values)
          ? { values: dr.values as readonly string[] }
          : {}),
        ...(!('validate' in dv) && typeof dr.validate === 'function'
          ? { validate: dr.validate as (v: unknown) => boolean }
          : {}),
      },
    };
  };

  const isInline = (node: Descendant | string): boolean =>
    typeof node === 'string'
      ? compiledSchema.isInline(node) ||
        (fallbackMath && node === 'inlineEquation')
      : !isElementNode(node) ||
        compiledSchema.isInline(node) ||
        (fallbackMath && node.type === 'inlineEquation');
  const isBlock = (node: Descendant | string): boolean => {
    const type =
      typeof node === 'string' ? node : isElementNode(node) ? node.type : null;
    if (!type) return false;
    if (fallbackMath && type === 'inlineEquation') return false;
    if (fallbackMath && type === 'equation') return true;
    return compiledSchema.isBlock(type);
  };
  const isVoid = (node: ElementNode | string): boolean => {
    if (fallbackMath) {
      const type = typeof node === 'string' ? node : node.type;
      if (type === 'equation' || type === 'inlineEquation') return true;
    }
    return compiledSchema.isVoid(node);
  };
  const fitDocumentWithReport = (doc: EditorDocumentValue) =>
    fitMarkdownDocumentWithReport(
      compiledSchema,
      element,
      isInline,
      schemaConfig,
      doc
    );

  return {
    allowsElementType: (p, c) => compiledSchema.allowsElementType(p, c),
    assertDocument: (doc) =>
      assertMarkdownDocument(compiledSchema, element, doc),
    assertFragment: (nodes) =>
      assertMarkdownFragment(compiledSchema, element, nodes),
    createDefaultChild: (opts) =>
      createDefaultChildForSchema(compiledSchema, schemaConfig, opts),
    element,
    fitBlock: (block) =>
      fitMarkdownBlock(compiledSchema, element, isInline, block),
    fitDocument: (doc) => fitDocumentWithReport(doc).document,
    fitDocumentWithReport,
    getElementBehavior,
    getElementContentRoots: (el) => compiledSchema.getElementContentRoots(el),
    isBlock,
    isInline,
    isMarkableVoid: (node) => Boolean(getElementBehavior(node).markableVoid),
    isObject: (node) => compiledSchema.isObject(node),
    isVoid,
    property,
    raw: compiledSchema,
  };
};

type MarkdownSchemaRepairItem = Readonly<{
  code: string;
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

type ElementLookup = (type: string) => MarkdownSchemaElementDescriptor | null;
type SlotSpec = Readonly<{
  element?: unknown;
  properties?: Record<string, unknown>;
  type?: string;
}>;

const mergeAdjacentText = (nodes: readonly Descendant[]): Descendant[] => {
  if (nodes.length <= 1) return [...nodes];
  const out: Descendant[] = [];
  for (const child of nodes) {
    const prev = out.at(-1);
    if (
      isTextNode(prev) &&
      isTextNode(child) &&
      hasSameLeafMarks(prev, child)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + child.text };
    } else {
      out.push(child);
    }
  }
  return out;
};

const deepFreeze = <T>(val: T): T => {
  if (val && typeof val === 'object' && !Object.isFrozen(val)) {
    Object.freeze(val);
    if (Array.isArray(val)) for (const item of val) deepFreeze(item);
    else {
      for (const k of Object.keys(val)) {
        deepFreeze((val as Record<string, unknown>)[k]);
      }
    }
  }
  return val;
};

const createDefaultChildForSchema = (
  compiledSchema: CompiledSchema,
  schemaConfig?: unknown,
  opts?: { at?: readonly number[] }
): ElementNode | null => {
  const rawRoot = (schemaConfig as { readonly root?: unknown } | undefined)
    ?.root as
    | Readonly<{
        default?: SlotSpec;
        defaultType?: string;
        prefix?: readonly SlotSpec[];
        remainder?: Readonly<{ default?: SlotSpec }>;
      }>
    | undefined;
  const idx = opts?.at?.[0] ?? 0;
  const prefix = compiledSchema.rootConstraint?.prefix ?? rawRoot?.prefix;
  if (prefix && idx < prefix.length) {
    const slot = prefix[idx] as SlotSpec | undefined;
    const elObj =
      slot?.element && typeof slot.element === 'object'
        ? (slot.element as {
            readonly key?: string;
            readonly spec?: { readonly node?: { readonly type?: string } };
          })
        : undefined;
    const slotType = slot?.type ?? elObj?.spec?.node?.type ?? elObj?.key;
    if (slotType) {
      return { ...slot?.properties, children: [{ text: '' }], type: slotType };
    }
  }
  const rem =
    compiledSchema.rootConstraint?.remainderDefault ??
    rawRoot?.remainder?.default ??
    rawRoot?.default;
  if (rem?.type) {
    return { ...rem.properties, children: [{ text: '' }], type: rem.type };
  }
  if (rawRoot?.defaultType) {
    return { children: [{ text: '' }], type: rawRoot.defaultType };
  }
  try {
    const child = compiledSchema.createDefaultChild(opts) as
      | ElementNode
      | null
      | undefined;
    if (child && isElementNode(child)) return child;
  } catch {
    // Fall through to schema node lookup.
  }
  if (compiledSchema.element('paragraph')) {
    return { children: [{ text: '' }], type: 'paragraph' };
  }
  const firstBlock = [...compiledSchema.nodes.keys()].find(
    (t) => !compiledSchema.isInline(t)
  );
  return firstBlock ? { children: [{ text: '' }], type: firstBlock } : null;
};

const createDefaultChildForElement = (
  compiledSchema: CompiledSchema,
  type: string
): Descendant => {
  const raw = compiledSchema.createDefaultChild?.(type) as
    | Descendant
    | undefined;
  if (raw && isElementNode(raw)) {
    if (compiledSchema.element(raw.type)) {
      try {
        return compiledSchema.create(raw.type);
      } catch {
        // Fall through to raw child.
      }
    }
    if (raw.type === 'column') {
      return {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
        type: 'column',
      };
    }
    return raw;
  }
  return type === 'columnGroup'
    ? {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
        type: 'column',
      }
    : { children: [{ text: '' }], type: 'paragraph' };
};

const resolveRequiredRootWrapperType = (
  schemaConfig: unknown
): string | null => {
  const rawRoot = (schemaConfig as { readonly root?: unknown } | undefined)
    ?.root as
    | Readonly<{
        allowed?: Readonly<{ kind?: string; type?: string }>;
        element?: unknown;
        kind?: string;
        type?: string;
      }>
    | undefined;
  if (!rawRoot || typeof rawRoot !== 'object') return null;
  if (rawRoot.kind === 'element' || rawRoot.kind === 'type') {
    const target = rawRoot.type ?? resolvePluginKey(rawRoot.element);
    return typeof target === 'string' && target.length > 0 ? target : null;
  }
  return rawRoot.allowed &&
    (rawRoot.allowed.kind === 'element' || rawRoot.allowed.kind === 'type') &&
    typeof rawRoot.allowed.type === 'string'
    ? rawRoot.allowed.type
    : null;
};

const textsIn = (node: Descendant): Descendant[] =>
  isTextNode(node) ? (node.text ? [node] : []) : node.children.flatMap(textsIn);

/** Fits a node and what is in it, and adds what it did to `repairs`. */
const createNodeFitter = (
  compiledSchema: CompiledSchema,
  element: ElementLookup,
  isInline: (node: Descendant) => boolean,
  repairs: MarkdownSchemaRepairItem[]
) => {
  const pushRepair = (
    code: string,
    path: readonly number[],
    message: string,
    impact: 'lossless' | 'lossy' = 'lossless'
  ) =>
    repairs.push({
      code,
      impact,
      inputs: [{ path, root: 'main' }],
      message,
      outputs: [{ path, root: 'main' }],
      owner: 'grammar',
    });

  const isMisfit = (parentType: string, child: Descendant): boolean =>
    isElementNode(child) &&
    compiledSchema.nodes.has(parentType) &&
    compiledSchema.nodes.has(child.type) &&
    !compiledSchema.allowsElementType(parentType, child.type);

  const fitBlockContainerChildren = (
    parentType: string,
    children: readonly Descendant[],
    path: readonly number[]
  ): Descendant[] => {
    const isAllowed = (child: Descendant) =>
      isElementNode(child) &&
      compiledSchema.allowsElementType(parentType, child.type);
    if (children.every(isAllowed)) return [...children];
    const defChild = createDefaultChildForElement(compiledSchema, parentType);
    const wrapperType = isElementNode(defChild) ? defChild.type : 'paragraph';
    const wrapperAllowsText =
      element(wrapperType)?.content?.allowsText !== false;

    const wrapPending = (pending: readonly Descendant[]): Descendant[] => {
      if (pending.length === 0) return [];
      if (wrapperAllowsText) {
        return pending.every((item) => isTextNode(item) || isInline(item))
          ? [
              {
                children: normalizeElementChildren(pending, compiledSchema),
                type: wrapperType,
              },
            ]
          : [...pending];
      }
      const blocks: Descendant[] = [];
      let inlineRun: Descendant[] = [];
      const flushInline = () => {
        if (inlineRun.length === 0) return;
        blocks.push({
          children: normalizeElementChildren(inlineRun, compiledSchema),
          type: 'paragraph',
        });
        inlineRun = [];
      };
      for (const item of pending) {
        if (isTextNode(item) || isInline(item)) inlineRun.push(item);
        else {
          flushInline();
          blocks.push(item);
        }
      }
      flushInline();
      return blocks.every(
        (b) =>
          isElementNode(b) &&
          compiledSchema.allowsElementType(wrapperType, b.type)
      )
        ? [{ children: blocks, type: wrapperType }]
        : [...pending];
    };

    const out: Descendant[] = [];
    let pending: Descendant[] = [];
    let wrappedAny = false;
    const flushPending = () => {
      if (pending.length === 0) return;
      const wrapped = wrapPending(pending);
      if (
        wrapped.length !== pending.length ||
        wrapped.some((item, i) => item !== pending[i])
      ) {
        wrappedAny = true;
      }
      out.push(...wrapped);
      pending = [];
    };
    for (const child of children) {
      if (isAllowed(child)) {
        flushPending();
        out.push(child);
      } else pending.push(child);
    }
    flushPending();
    if (wrappedAny) {
      pushRepair(
        'wrap-child',
        path,
        `Wrapped disallowed children inside ${parentType} into ${wrapperType}.`
      );
    }
    return out;
  };

  const normalizeNode = (
    node: Descendant,
    path: readonly number[]
  ): Descendant => {
    if (!isElementNode(node)) return node;
    const elDesc = element(node.type);
    let children = node.children.map((child, idx) =>
      normalizeNode(child, [...path, idx])
    );
    const expectsBlocks =
      elDesc !== null &&
      !elDesc.behavior.void &&
      !elDesc.behavior.inline &&
      elDesc.content?.allowsText === false;
    const misfit =
      elDesc?.content?.allowsText &&
      !elDesc.behavior.void &&
      children.find((child) => isMisfit(node.type, child));

    if (misfit && isElementNode(misfit)) {
      children = children.flatMap((child) =>
        isMisfit(node.type, child) ? textsIn(child) : [child]
      );
      pushRepair(
        'unwrap-child',
        path,
        `"${node.type}" cannot contain "${misfit.type}", so only its text was kept.`,
        'lossy'
      );
    }
    const hadMergeableText =
      !elDesc?.behavior.void &&
      !expectsBlocks &&
      children.some((c, i) => {
        const p = children[i - 1];
        return isTextNode(p) && isTextNode(c) && hasSameLeafMarks(p, c);
      });

    const normalizedChildren = elDesc?.behavior.void
      ? children.length > 0
        ? children
        : [{ text: '' }]
      : elDesc?.behavior.inline
        ? mergeAdjacentText(children.length > 0 ? children : [{ text: '' }])
        : expectsBlocks
          ? fitBlockContainerChildren(node.type, children, path)
          : normalizeElementChildren(children, compiledSchema);

    if (hadMergeableText) {
      pushRepair('merge-text', path, 'Merged adjacent text nodes.');
    }
    if (expectsBlocks) {
      const schemaEl = compiledSchema.element(node.type) as
        | { readonly content?: { readonly min?: number } }
        | undefined;
      const min =
        typeof schemaEl?.content?.min === 'number'
          ? schemaEl.content.min
          : node.type === 'columnGroup'
            ? 2
            : elDesc.content?.raw?.endsWith('+')
              ? 1
              : 0;
      if (normalizedChildren.length < min) {
        const padded = [...normalizedChildren];
        while (padded.length < min) {
          padded.push(createDefaultChildForElement(compiledSchema, node.type));
        }
        pushRepair(
          'content-min',
          path,
          `Padded ${node.type} to minimum ${min} children.`
        );
        return { ...node, children: padded };
      }
    }
    return { ...node, children: normalizedChildren };
  };

  return normalizeNode;
};

/** Fits one block, whatever the root allows. */
const fitMarkdownBlock = (
  compiledSchema: CompiledSchema,
  element: ElementLookup,
  isInline: (node: Descendant) => boolean,
  block: Descendant
): Descendant =>
  deepFreeze(
    createNodeFitter(compiledSchema, element, isInline, [])(block, [0])
  );

const fitMarkdownDocumentWithReport = (
  compiledSchema: CompiledSchema,
  element: ElementLookup,
  isInline: (node: Descendant) => boolean,
  schemaConfig: unknown,
  doc: EditorDocumentValue
): Readonly<{
  document: EditorDocumentValue;
  repairs: readonly MarkdownSchemaRepairItem[];
}> => {
  const repairs: MarkdownSchemaRepairItem[] = [];
  const normalizeNode = createNodeFitter(
    compiledSchema,
    element,
    isInline,
    repairs
  );
  let children: ElementNode[] = [];
  for (let i = 0; i < doc.children.length; i += 1) {
    const raw = doc.children[i];
    if (isElementNode(raw)) {
      children.push(normalizeNode(raw, [i]) as ElementNode);
    }
  }
  const wrapperType = resolveRequiredRootWrapperType(schemaConfig);
  if (
    wrapperType &&
    children.some((c) => c.type !== wrapperType) &&
    children.every(
      (c) =>
        c.type === wrapperType ||
        compiledSchema.allowsElementType(wrapperType, c.type)
    )
  ) {
    const wrapped: ElementNode[] = [];
    let pending: ElementNode[] = [];
    for (const child of children) {
      if (child.type === wrapperType) {
        if (pending.length > 0) {
          wrapped.push({ children: pending, type: wrapperType });
          pending = [];
        }
        wrapped.push(child);
      } else pending.push(child);
    }
    if (pending.length > 0) {
      wrapped.push({ children: pending, type: wrapperType });
    }
    children = wrapped;
  }
  if (children.length === 0) {
    const def = createDefaultChildForSchema(compiledSchema, schemaConfig, {
      at: [0],
    });
    if (def) children = [def];
  }
  return { document: deepFreeze({ ...doc, children }), repairs };
};

const hasImplicitTypes = (
  compiledSchema: CompiledSchema,
  nodes: readonly Descendant[]
): boolean =>
  nodes.some(
    (n) =>
      isElementNode(n) &&
      ((n.type !== 'paragraph' && !compiledSchema.nodes.has(n.type)) ||
        hasImplicitTypes(compiledSchema, n.children))
  );

const assertMarkdownDocument = (
  compiledSchema: CompiledSchema,
  element: ElementLookup,
  doc: EditorDocumentValue
): EditorDocumentValue => {
  if (!doc || !Array.isArray(doc.children)) {
    throw new EditorSchemaValidationError(
      'Document must have a children array.'
    );
  }
  if (compiledSchema.nodes.size > 0) {
    const walk = (nodes: readonly Descendant[]): void => {
      for (const n of nodes) {
        if (!isElementNode(n)) continue;
        if (!element(n.type)) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${n.type}".`
          );
        }
        if (
          compiledSchema.validateNodeProps &&
          !compiledSchema.validateNodeProps(n)
        ) {
          throw new EditorSchemaValidationError(
            `Invalid node properties on "${n.type}".`
          );
        }
        walk(n.children);
      }
    };
    walk(doc.children);
    compiledSchema.assertDocument(
      doc,
      hasImplicitTypes(compiledSchema, doc.children)
        ? { unknown: 'preserve' }
        : undefined
    );
  }
  return doc;
};

const assertMarkdownFragment = (
  compiledSchema: CompiledSchema,
  element: ElementLookup,
  nodes: readonly Descendant[]
): readonly Descendant[] => {
  if (!Array.isArray(nodes)) {
    throw new EditorSchemaValidationError('Fragment must be an array.');
  }
  if (compiledSchema.nodes.size > 0) {
    const walk = (list: readonly Descendant[]): void => {
      for (const n of list) {
        if (!isElementNode(n)) continue;
        if (!element(n.type)) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${n.type}".`
          );
        }
        if (n.type === 'columnGroup' && n.children.length < 2) {
          throw new EditorSchemaValidationError(
            'Element "columnGroup" requires at least 2 "column" children.'
          );
        }
        walk(n.children);
      }
    };
    walk(nodes);
    if (!hasImplicitTypes(compiledSchema, nodes)) {
      compiledSchema.assertFragment(nodes);
    }
  }
  return nodes;
};
