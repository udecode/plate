import {
  type CompiledSchema,
  type Descendant,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
  isTextNode,
  type RootKey,
} from '../../../core';
import { hasSameLeafMarks } from '../../../core/clone';
import { normalizeElementChildren } from '../../../core/schema';
import type { EditorDocumentValue } from '../types';
import { resolvePluginKey } from './markdownKnownProperties';
import type { MarkdownSchemaElementDescriptor } from './markdownSchemaView';

export type MarkdownSchemaRepairItem = Readonly<{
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

export const createDefaultChildForSchema = (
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

export const fitMarkdownDocumentWithReport = (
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
  const pushRepair = (code: string, path: readonly number[], message: string) =>
    repairs.push({
      code,
      impact: 'lossless',
      inputs: [{ path, root: 'main' }],
      message,
      outputs: [{ path, root: 'main' }],
      owner: 'grammar',
    });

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
    const children = node.children.map((child, idx) =>
      normalizeNode(child, [...path, idx])
    );
    const expectsBlocks =
      elDesc !== null &&
      !elDesc.behavior.void &&
      !elDesc.behavior.inline &&
      elDesc.content?.allowsText === false;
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

export const assertMarkdownDocument = (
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

export const assertMarkdownFragment = (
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
