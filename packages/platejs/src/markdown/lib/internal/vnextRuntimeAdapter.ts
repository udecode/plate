import { projectAuthoredDocument } from '../../../authored/projection';
import {
  type AnyPlugin,
  type CompiledKit,
  type CompiledSchema,
  createKit,
  type CreateKitOptions,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  isElementNode,
  isTextNode,
  type TextNode,
} from '../../../core';
import { isStoredInterchangeUrl } from '../../../interchange';
import {
  FORMAT_PROJECTION_REQUIRED_MESSAGE,
  type FormatProjection,
} from './conversionLaws';
import {
  type AuthoredProjectionDiagnostic,
  type EditorCoreStateView,
  type EditorDocumentValue,
  EditorSchemaValidationError,
  ElementApi,
  type PluginFormatModelView,
  type PluginFormatRegistry,
  type RootKey,
  type SchemaElementBehavior,
  type SchemaElementDescriptor,
  type SchemaPropertyDescriptor,
  type SchemaPropertyValueSpec,
  type SchemaRepairItem,
  TextApi,
} from './coreCompat';

export const isConfiguredPluginDescriptor = (value: unknown): boolean =>
  typeof value === 'object' &&
  value !== null &&
  ((value as { readonly __configured?: unknown }).__configured === true ||
    ('handle' in value && 'options' in value));

const resolvePluginKey = (pluginOrKey: unknown): string | undefined => {
  if (typeof pluginOrKey === 'string') return pluginOrKey;
  if (!pluginOrKey || typeof pluginOrKey !== 'object') return undefined;
  const rec = pluginOrKey as {
    readonly handle?: { readonly key?: unknown; readonly name?: unknown };
    readonly key?: unknown;
    readonly name?: unknown;
  };
  if (typeof rec.key === 'string' && rec.key.length > 0) return rec.key;
  if (typeof rec.name === 'string' && rec.name.length > 0) return rec.name;
  if (typeof rec.handle?.key === 'string' && rec.handle.key.length > 0) {
    return rec.handle.key;
  }
  if (typeof rec.handle?.name === 'string' && rec.handle.name.length > 0) {
    return rec.handle.name;
  }
  return undefined;
};

type KnownPropertyEntry = Readonly<{
  key: string;
  placement: 'element' | 'text';
  role?: 'mark' | 'property';
  targetTypes?: readonly string[];
  value?: SchemaPropertyValueSpec;
}>;

const sameTextMarks = (a: TextNode, b: TextNode): boolean => {
  const recA = a as Readonly<Record<string, unknown>>;
  const recB = b as Readonly<Record<string, unknown>>;
  const keysA = Object.keys(recA);
  const keysB = Object.keys(recB);
  if (keysA.length !== keysB.length) return false;
  for (const k of keysA) {
    if (k === 'text') continue;
    if (!Object.hasOwn(recB, k) || !Object.is(recA[k], recB[k])) return false;
  }
  return true;
};

const mergeAdjacentTextNodes = (nodes: readonly Descendant[]): Descendant[] => {
  if (nodes.length <= 1) return [...nodes];
  const out: Descendant[] = [];
  for (const child of nodes) {
    const prev = out.at(-1);
    if (
      TextApi.isText(prev) &&
      TextApi.isText(child) &&
      sameTextMarks(prev, child)
    ) {
      out[out.length - 1] = { ...prev, text: prev.text + child.text };
    } else {
      out.push(child);
    }
  }
  return out;
};

const normalizeInlineBoundaries = (
  nodes: readonly Descendant[],
  isInlineNode: (node: Descendant) => boolean
): Descendant[] => {
  const merged = mergeAdjacentTextNodes(nodes);
  if (merged.length === 0) return [{ text: '' }];
  const hasInlineElement = merged.some(
    (child) => ElementApi.isElement(child) && isInlineNode(child)
  );
  if (!hasInlineElement) return merged;

  const out: Descendant[] = [];
  for (let i = 0; i < merged.length; i += 1) {
    const child = merged[i];
    if (ElementApi.isElement(child) && isInlineNode(child)) {
      if (out.length === 0 || !TextApi.isText(out.at(-1))) {
        out.push({ text: '' });
      }
      out.push(child);
      const next = merged[i + 1];
      if (!next || !TextApi.isText(next)) {
        out.push({ text: '' });
      }
    } else {
      out.push(child);
    }
  }
  return out;
};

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

const allowsTextForElement = (type: string, rawContent?: string): boolean => {
  if (BLOCK_CONTAINER_TYPES.has(type)) return false;
  if (
    typeof rawContent === 'string' &&
    (rawContent.includes('block') ||
      rawContent.includes('column') ||
      rawContent.includes('tableRow') ||
      rawContent.includes('tableCell'))
  ) {
    return false;
  }
  return true;
};

const readSchemaOverrideElementTypes = (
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
    const pluginRef = Array.isArray(ov.args)
      ? ov.args[0]
      : (ov.plugin ?? ov.target);
    const elementType = Array.isArray(ov.args)
      ? ov.args[1]?.element?.type
      : ov.element?.type;
    const key = resolvePluginKey(pluginRef);
    if (key && typeof elementType === 'string' && elementType.length > 0) {
      map.set(key, elementType);
    }
  }
  return map;
};

/** Build a full PluginFormatModelView wrapping vNext CompiledSchema. */
const createPluginFormatModelView = (
  compiledSchema: CompiledSchema,
  knownPropertiesByPluginKey?: ReadonlyMap<
    string,
    readonly KnownPropertyEntry[]
  >,
  schemaConfig?: unknown,
  options?: Readonly<{ fallbackMath?: boolean }>
): PluginFormatModelView & Readonly<{ raw: CompiledSchema }> => {
  const fallbackMath = options?.fallbackMath === true;
  const overrideTypeToOriginal = new Map<string, string>();
  for (const [origKey, ovType] of readSchemaOverrideElementTypes(
    schemaConfig
  )) {
    overrideTypeToOriginal.set(ovType, origKey);
  }
  const getElementBehavior = (
    nodeOrType: ElementNode | string
  ): SchemaElementBehavior => {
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

  const element = (type: string): SchemaElementDescriptor | null => {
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
          | { readonly content?: string; readonly type?: string }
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
          behavior: Object.freeze({
            inline: false,
            markableVoid: false,
            object: false,
            plainText: false,
            readOnly: false,
            selectable: true,
            void: false,
          }),
          content: { allowsText: true },
          type,
        };
      }
      if (
        (type === 'tableRow' || type === 'tableCell') &&
        compiledSchema.element('table')
      ) {
        return {
          behavior: Object.freeze({
            inline: false,
            markableVoid: false,
            object: false,
            plainText: false,
            readOnly: false,
            selectable: true,
            void: false,
          }),
          content: {
            allowsText: false,
            raw: type === 'tableRow' ? 'tableCell*' : 'block+',
          },
          type,
        };
      }
      if (type === 'summary' && compiledSchema.element('details')) {
        return {
          behavior: Object.freeze({
            inline: false,
            markableVoid: false,
            object: false,
            plainText: false,
            readOnly: false,
            selectable: true,
            void: false,
          }),
          content: { allowsText: true },
          type,
        };
      }
      if (type === 'column' && compiledSchema.element('columnGroup')) {
        return {
          behavior: Object.freeze({
            inline: false,
            markableVoid: false,
            object: false,
            plainText: false,
            readOnly: false,
            selectable: true,
            void: false,
          }),
          content: { allowsText: false, raw: 'block+' },
          type,
        };
      }
      if (fallbackMath && type === 'equation') {
        return {
          behavior: Object.freeze({
            inline: false,
            markableVoid: false,
            object: false,
            plainText: false,
            readOnly: false,
            selectable: true,
            void: true,
          }),
          content: { allowsText: false },
          type,
        };
      }
      if (fallbackMath && type === 'inlineEquation') {
        return {
          behavior: Object.freeze({
            inline: true,
            markableVoid: true,
            object: false,
            plainText: false,
            readOnly: false,
            selectable: true,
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
    const hasExplicitContentRule =
      typeof raw.content === 'string' ||
      (raw.content !== undefined &&
        typeof raw.content === 'object' &&
        (raw.content.expression !== undefined ||
          raw.content.raw !== undefined));
    const allowsText =
      !(hasExplicitContentRule && compiledSchema.isBlockContent(type)) &&
      allowsTextForElement(type, rawContentStr);
    return {
      behavior: getElementBehavior(type),
      content: {
        allowsText,
        ...(rawContentStr ? { raw: rawContentStr } : {}),
      },
      type: raw.type ?? type,
    };
  };

  const property = (input: {
    key: string;
    placement: 'element' | 'text';
    type?: string;
  }): SchemaPropertyDescriptor | null => {
    const findKnown = (): SchemaPropertyDescriptor | null => {
      if (!knownPropertiesByPluginKey) return null;
      for (const [owner, props] of knownPropertiesByPluginKey) {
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
          return {
            id: `${owner}:${prop.placement}:${prop.key}`,
            key: prop.key,
            owner,
            placement: prop.placement,
            role:
              prop.role ?? (prop.placement === 'text' ? 'mark' : 'property'),
            target: input.type ?? '*',
            ...(prop.value ? { value: prop.value } : {}),
          };
        }
      }
      return null;
    };

    const known = findKnown();
    if (
      input.key === 'indent' &&
      input.type &&
      !known &&
      !compiledSchema.property(input.type, input.key)
    ) {
      return null;
    }
    const direct = compiledSchema.property?.(input) as
      | (Partial<SchemaPropertyDescriptor> & { readonly key?: string })
      | null
      | undefined;
    if (direct && typeof direct === 'object') {
      const directRec = direct as Record<string, unknown>;
      const resolvedOwner =
        direct.owner && direct.owner !== 'schema'
          ? direct.owner
          : (known?.owner ?? 'schema');
      const directVal = (direct.value ?? {}) as Record<string, unknown>;
      const knownVal = (known?.value ?? {}) as Record<string, unknown>;
      const mergedVal: SchemaPropertyValueSpec = {
        ...knownVal,
        ...directVal,
        kind: (typeof directVal.kind === 'string'
          ? directVal.kind
          : typeof directRec.kind === 'string'
            ? directRec.kind
            : typeof knownVal.kind === 'string'
              ? knownVal.kind
              : 'string') as SchemaPropertyValueSpec['kind'],
        ...(!('default' in directVal) && 'default' in directRec
          ? { default: directRec.default }
          : {}),
        ...(!('omitDefault' in directVal) && directRec.omitDefault === true
          ? { omitDefault: true }
          : {}),
        ...(!('values' in directVal) && Array.isArray(directRec.values)
          ? { values: directRec.values as readonly string[] }
          : {}),
        ...(!('validate' in directVal) &&
        typeof directRec.validate === 'function'
          ? { validate: directRec.validate as (v: unknown) => boolean }
          : {}),
      };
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
        value: mergedVal,
      };
    }

    return known;
  };

  const isInline = (node: Descendant | string): boolean => {
    if (typeof node === 'string') {
      return (
        compiledSchema.isInline(node) ||
        (fallbackMath && node === 'inlineEquation')
      );
    }
    if (!ElementApi.isElement(node)) return true;
    return (
      compiledSchema.isInline(node) ||
      (fallbackMath && node.type === 'inlineEquation')
    );
  };

  const isBlock = (node: Descendant | string): boolean => {
    if (typeof node === 'string') {
      if (fallbackMath && node === 'inlineEquation') return false;
      if (fallbackMath && node === 'equation') return true;
      return compiledSchema.isBlock(node);
    }
    if (!ElementApi.isElement(node)) return false;
    if (fallbackMath && node.type === 'inlineEquation') return false;
    if (fallbackMath && node.type === 'equation') return true;
    return compiledSchema.isBlock(node);
  };

  const isVoid = (node: ElementNode | string): boolean => {
    if (fallbackMath) {
      const type = typeof node === 'string' ? node : node.type;
      if (type === 'equation' || type === 'inlineEquation') return true;
    }
    return compiledSchema.isVoid(node);
  };

  const isObject = (node: ElementNode | string): boolean =>
    compiledSchema.isObject(node);

  const isMarkableVoid = (node: ElementNode | string): boolean =>
    Boolean(getElementBehavior(node).markableVoid);

  const createDefaultChild = (opts?: {
    at?: readonly number[];
  }): ElementNode | null => {
    const rawRoot = (schemaConfig as { readonly root?: unknown } | undefined)
      ?.root as
      | {
          readonly default?: {
            readonly properties?: Record<string, unknown>;
            readonly type?: string;
          };
          readonly defaultType?: string;
          readonly element?: unknown;
          readonly kind?: string;
          readonly prefix?: ReadonlyArray<{
            readonly element?: unknown;
            readonly properties?: Record<string, unknown>;
            readonly type?: string;
          }>;
          readonly remainder?: {
            readonly default?: {
              readonly properties?: Record<string, unknown>;
              readonly type?: string;
            };
          };
        }
      | undefined;
    const { rootConstraint } = compiledSchema;
    const idx = opts?.at?.[0] ?? 0;
    const prefix = rootConstraint?.prefix ?? rawRoot?.prefix;
    if (prefix && idx < prefix.length) {
      const slot = prefix[idx] as
        | {
            readonly element?: unknown;
            readonly properties?: Record<string, unknown>;
            readonly type?: string;
          }
        | undefined;
      const slotType =
        slot?.type ??
        (slot?.element && typeof slot.element === 'object'
          ? ((
              slot.element as {
                readonly spec?: { readonly node?: { readonly type?: string } };
                readonly key?: string;
              }
            ).spec?.node?.type ??
            (slot.element as { readonly key?: string }).key)
          : undefined);
      if (slotType) {
        return {
          ...slot?.properties,
          children: [{ text: '' }],
          type: slotType,
        };
      }
    }
    if (rootConstraint?.remainderDefault?.type) {
      return {
        ...rootConstraint.remainderDefault.properties,
        children: [{ text: '' }],
        type: rootConstraint.remainderDefault.type,
      };
    }
    if (rawRoot?.remainder?.default?.type) {
      return {
        ...rawRoot.remainder.default.properties,
        children: [{ text: '' }],
        type: rawRoot.remainder.default.type,
      };
    }
    if (rawRoot?.default?.type) {
      return {
        ...rawRoot.default.properties,
        children: [{ text: '' }],
        type: rawRoot.default.type,
      };
    }
    if (rawRoot?.defaultType) {
      return {
        children: [{ text: '' }],
        type: rawRoot.defaultType,
      };
    }
    try {
      const child = compiledSchema.createDefaultChild(opts) as
        | ElementNode
        | null
        | undefined;
      if (child && ElementApi.isElement(child)) return child;
    } catch {
      // fallback below
    }
    if (compiledSchema.element('paragraph')) {
      return { children: [{ text: '' }], type: 'paragraph' };
    }
    const firstBlock = [...compiledSchema.nodes.keys()].find(
      (t) => !compiledSchema.isInline(t)
    );
    if (firstBlock) {
      return { children: [{ text: '' }], type: firstBlock };
    }
    return null;
  };

  const createDefaultChildForElement = (type: string): Descendant => {
    const raw = compiledSchema.createDefaultChild?.(type) as
      | Descendant
      | undefined;
    if (raw && ElementApi.isElement(raw)) {
      if (compiledSchema.element(raw.type)) {
        try {
          return compiledSchema.create(raw.type);
        } catch {
          // fall through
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
    if (type === 'columnGroup') {
      return {
        children: [{ children: [{ text: '' }], type: 'paragraph' }],
        type: 'column',
      };
    }
    return { children: [{ text: '' }], type: 'paragraph' };
  };

  const fitBlockContainerChildren = (
    parentType: string,
    children: readonly Descendant[],
    path: readonly number[],
    repairs: SchemaRepairItem[]
  ): Descendant[] => {
    const isAllowedChild = (child: Descendant): boolean =>
      ElementApi.isElement(child) &&
      compiledSchema.allowsElementType(parentType, child.type);

    if (children.every(isAllowedChild)) {
      return [...children];
    }

    const defaultChild = createDefaultChildForElement(parentType);
    const wrapperType = ElementApi.isElement(defaultChild)
      ? defaultChild.type
      : 'paragraph';
    const wrapperDesc = element(wrapperType);
    const wrapperAllowsText = wrapperDesc?.content?.allowsText !== false;

    const wrapPending = (pending: readonly Descendant[]): Descendant[] => {
      if (pending.length === 0) return [];
      if (wrapperAllowsText) {
        if (pending.every((item) => TextApi.isText(item) || isInline(item))) {
          return [
            {
              children: normalizeInlineBoundaries(pending, isInline),
              type: wrapperType,
            },
          ];
        }
        return [...pending];
      }

      // Wrapper itself expects blocks (e.g. `column` inside `columnGroup`):
      // group inline/text runs into paragraphs before wrapping into `wrapperType`.
      const blocks: Descendant[] = [];
      let inlineRun: Descendant[] = [];
      const flushInline = () => {
        if (inlineRun.length === 0) return;
        blocks.push({
          children: normalizeInlineBoundaries(inlineRun, isInline),
          type: 'paragraph',
        });
        inlineRun = [];
      };
      for (const item of pending) {
        if (TextApi.isText(item) || isInline(item)) {
          inlineRun.push(item);
        } else {
          flushInline();
          blocks.push(item);
        }
      }
      flushInline();

      if (
        blocks.every(
          (block) =>
            ElementApi.isElement(block) &&
            compiledSchema.allowsElementType(wrapperType, block.type)
        )
      ) {
        return [{ children: blocks, type: wrapperType }];
      }
      return [...pending];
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
      if (isAllowedChild(child)) {
        flushPending();
        out.push(child);
      } else {
        pending.push(child);
      }
    }
    flushPending();

    if (wrappedAny) {
      repairs.push({
        code: 'wrap-child',
        impact: 'lossless',
        inputs: [{ path, root: 'main' }],
        message: `Wrapped disallowed children inside ${parentType} into ${wrapperType}.`,
        outputs: [{ path, root: 'main' }],
        owner: 'grammar',
      });
    }

    return out;
  };

  const normalizeNode = (
    node: Descendant,
    path: readonly number[],
    repairs: SchemaRepairItem[]
  ): Descendant => {
    if (TextApi.isText(node)) return node;
    if (!ElementApi.isElement(node)) return node;
    const elDesc = element(node.type);
    const children: Descendant[] = node.children.map((child, idx) =>
      normalizeNode(child, [...path, idx], repairs)
    );
    const expectsBlocks =
      elDesc !== null &&
      !elDesc.behavior.void &&
      !elDesc.behavior.inline &&
      elDesc.content?.allowsText === false;
    const hadMergeableAdjacentText =
      !elDesc?.behavior.void &&
      !expectsBlocks &&
      children.some((child, idx) => {
        const prev = children[idx - 1];
        return (
          TextApi.isText(prev) &&
          TextApi.isText(child) &&
          sameTextMarks(prev, child)
        );
      });
    const normalizedChildren = elDesc?.behavior.void
      ? children.length > 0
        ? children
        : [{ text: '' }]
      : elDesc?.behavior.inline
        ? mergeAdjacentTextNodes(
            children.length > 0 ? children : [{ text: '' }]
          )
        : expectsBlocks
          ? fitBlockContainerChildren(node.type, children, path, repairs)
          : normalizeInlineBoundaries(children, isInline);

    if (hadMergeableAdjacentText) {
      repairs.push({
        code: 'merge-text',
        impact: 'lossless',
        inputs: [{ path, root: 'main' }],
        message: 'Merged adjacent text nodes.',
        outputs: [{ path, root: 'main' }],
        owner: 'grammar',
      });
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
          padded.push(createDefaultChildForElement(node.type));
        }
        repairs.push({
          code: 'content-min',
          impact: 'lossless',
          inputs: [{ path, root: 'main' }],
          message: `Padded ${node.type} to minimum ${min} children.`,
          outputs: [{ path, root: 'main' }],
          owner: 'grammar',
        });
        return {
          ...node,
          children: padded,
        };
      }
    }

    return {
      ...node,
      children: normalizedChildren,
    };
  };

  const resolveRequiredRootWrapperType = (): string | null => {
    const rawRoot = (schemaConfig as { readonly root?: unknown } | undefined)
      ?.root as
      | {
          readonly allowed?: { readonly kind?: string; readonly type?: string };
          readonly element?: unknown;
          readonly kind?: string;
          readonly type?: string;
        }
      | undefined;
    if (!rawRoot || typeof rawRoot !== 'object') return null;
    if (rawRoot.kind === 'element' || rawRoot.kind === 'type') {
      const target = rawRoot.type ?? resolvePluginKey(rawRoot.element);
      return typeof target === 'string' && target.length > 0 ? target : null;
    }
    if (
      rawRoot.allowed &&
      (rawRoot.allowed.kind === 'element' || rawRoot.allowed.kind === 'type') &&
      typeof rawRoot.allowed.type === 'string'
    ) {
      return rawRoot.allowed.type;
    }
    return null;
  };

  const fitDocumentWithReport = (
    doc: EditorDocumentValue
  ): Readonly<{
    document: EditorDocumentValue;
    repairs: readonly SchemaRepairItem[];
  }> => {
    const repairs: SchemaRepairItem[] = [];
    let children: ElementNode[] = [];
    for (let i = 0; i < doc.children.length; i += 1) {
      const raw = doc.children[i];
      if (!ElementApi.isElement(raw)) continue;
      children.push(normalizeNode(raw, [i], repairs) as ElementNode);
    }
    const wrapperType = resolveRequiredRootWrapperType();
    if (
      wrapperType &&
      children.some((child) => child.type !== wrapperType) &&
      children.every(
        (child) =>
          child.type === wrapperType ||
          compiledSchema.allowsElementType(wrapperType, child.type)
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
        } else {
          pending.push(child);
        }
      }
      if (pending.length > 0) {
        wrapped.push({ children: pending, type: wrapperType });
      }
      children = wrapped;
    }
    if (children.length === 0) {
      const def = createDefaultChild({ at: [0] });
      if (def) {
        children = [def];
      }
    }
    const deepFreeze = <T>(val: T): T => {
      if (val && typeof val === 'object' && !Object.isFrozen(val)) {
        Object.freeze(val);
        if (Array.isArray(val)) {
          for (const item of val) deepFreeze(item);
        } else {
          for (const k of Object.keys(val)) {
            deepFreeze((val as Record<string, unknown>)[k]);
          }
        }
      }
      return val;
    };
    return {
      document: deepFreeze({
        ...doc,
        children,
      }),
      repairs,
    };
  };

  const fitDocument = (doc: EditorDocumentValue): EditorDocumentValue =>
    fitDocumentWithReport(doc).document;

  const hasAdapterOnlyTypes = (nodes: readonly Descendant[]): boolean => {
    for (const n of nodes) {
      if (!ElementApi.isElement(n)) continue;
      if (n.type !== 'paragraph' && !compiledSchema.nodes.has(n.type)) {
        return true;
      }
      if (hasAdapterOnlyTypes(n.children)) return true;
    }
    return false;
  };

  const assertDocument = (doc: EditorDocumentValue): EditorDocumentValue => {
    if (!doc || !Array.isArray(doc.children)) {
      throw new EditorSchemaValidationError(
        'Document must have a children array.'
      );
    }
    if (compiledSchema.nodes.size > 0) {
      const validateList = (nodes: readonly Descendant[]): void => {
        for (const n of nodes) {
          if (ElementApi.isElement(n)) {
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
            validateList(n.children);
          }
        }
      };
      validateList(doc.children);
      compiledSchema.assertDocument(
        doc,
        hasAdapterOnlyTypes(doc.children) ? { unknown: 'preserve' } : undefined
      );
    }
    return doc;
  };

  const assertFragment = (
    nodes: readonly Descendant[]
  ): readonly Descendant[] => {
    if (!Array.isArray(nodes)) {
      throw new EditorSchemaValidationError('Fragment must be an array.');
    }
    if (compiledSchema.nodes.size > 0) {
      const validateList = (list: readonly Descendant[]): void => {
        for (const n of list) {
          if (ElementApi.isElement(n)) {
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
            validateList(n.children);
          }
        }
      };
      validateList(nodes);
      if (!hasAdapterOnlyTypes(nodes)) {
        compiledSchema.assertFragment(nodes);
      }
    }
    return nodes;
  };

  return {
    allowsElementType: (parentType, childType) =>
      compiledSchema.allowsElementType(parentType, childType),
    assertDocument,
    assertFragment,
    createDefaultChild,
    element,
    fitDocument,
    fitDocumentWithReport,
    getElementBehavior,
    getElementContentRoots: (el) => compiledSchema.getElementContentRoots(el),
    isBlock,
    isInline,
    isMarkableVoid,
    isObject,
    isVoid,
    property,
    raw: compiledSchema,
  };
};

/** Build a per-node model view object for `createEncodeContext` in markdownMappingsContext. */
export const createNodeFormatModelView = (
  document: EditorDocumentValue,
  node: Descendant,
  path: readonly number[],
  root: RootKey
) => ({
  document,
  node,
  path,
  root,
});

const createPluginFormatRegistry = (
  hasByKey: (key: string) => boolean,
  typeByKey: (key: string) => string | undefined
): PluginFormatRegistry => ({
  has: (pluginOrKey) => {
    const key = resolvePluginKey(pluginOrKey);
    return key ? hasByKey(key) : false;
  },
  type: (pluginOrKey) => {
    const key = resolvePluginKey(pluginOrKey);
    return key ? typeByKey(key) : undefined;
  },
});

export const createContentFormatDocument = (
  input:
    | readonly Descendant[]
    | Readonly<{
        content: readonly Descendant[];
        meta?: Readonly<Record<string, unknown>>;
        roots?: Readonly<Record<string, readonly Descendant[]>>;
      }>,
  meta?: Readonly<Record<string, unknown>>
): EditorDocumentValue => {
  if (Array.isArray(input)) {
    return {
      children: input as readonly ElementNode[],
      ...(meta ? { meta } : {}),
    };
  }
  const bag = input as Readonly<{
    content: readonly Descendant[];
    meta?: Readonly<Record<string, unknown>>;
    roots?: Readonly<Record<string, readonly Descendant[]>>;
  }>;
  return {
    children: bag.content,
    ...((bag.meta ?? meta) ? { meta: bag.meta ?? meta } : {}),
    ...(bag.roots ? { roots: bag.roots } : {}),
  };
};

/** Inspect whether a document contains any authored suggestions/revisions. */
const documentHasAuthoredSuggestions = (
  doc: DocumentValue | EditorDocumentValue
): boolean => {
  const visit = (nodes: readonly Descendant[]): boolean => {
    for (const node of nodes) {
      if (isTextNode(node)) {
        const rec = node as Record<string, unknown>;
        if (
          rec.authored !== undefined &&
          rec.authored !== null &&
          typeof rec.authored === 'object'
        ) {
          return true;
        }
        if (rec.suggestion === true) return true;
      } else if (isElementNode(node)) {
        const rec = node as Record<string, unknown>;
        if (
          rec.authored !== undefined &&
          rec.authored !== null &&
          typeof rec.authored === 'object'
        ) {
          return true;
        }
        if (visit(node.children)) return true;
      }
    }
    return false;
  };
  return visit(doc.children);
};

/** Project authored document for Markdown export, enforcing explicit projection law. */
export const projectDocumentForMarkdown = (
  doc: EditorDocumentValue,
  projection: FormatProjection | undefined
): Readonly<{
  diagnostics: readonly AuthoredProjectionDiagnostic[];
  document: EditorDocumentValue;
}> => {
  const hasSuggestions = documentHasAuthoredSuggestions(doc);
  if (!hasSuggestions) {
    return { diagnostics: [], document: doc };
  }
  if (!projection) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const result = projectAuthoredDocument(doc, { projection });
  if (!result.ok) {
    throw new TypeError(FORMAT_PROJECTION_REQUIRED_MESSAGE);
  }
  const projected = result.document as EditorDocumentValue;
  return {
    diagnostics: [
      Object.freeze({
        code: 'authored-lossy-projection',
        impact: 'lossy',
        message: `Exported the "${projection}" projection of an authored document; suggestion metadata was omitted.`,
        projection,
        severity: 'warning',
      }),
    ],
    document: {
      ...projected,
      ...(doc.meta ? { meta: doc.meta } : {}),
      ...(doc.roots ? { roots: doc.roots } : {}),
    },
  };
};

/** Extract runtime state for a given plugin key from a live Editor or detached CompiledKit. */
export const readPluginRuntimeState = (
  editor: Editor | undefined,
  kit: CompiledKit,
  pluginKey: string
): unknown => {
  if (editor) {
    try {
      const entry = kit.pluginsByKey.get(pluginKey);
      if (entry) {
        const inst = (
          editor as unknown as {
            readonly plugin?: (h: unknown) => {
              readonly installed?: boolean;
              readonly options?: unknown;
              readonly store?: { readonly get?: () => unknown };
            };
          }
        ).plugin?.(entry.handle);
        if (inst?.installed) {
          const storeVal = inst.store?.get?.();
          if (storeVal !== undefined) return storeVal;
          if (inst.options !== undefined) return inst.options;
        }
      }
    } catch {
      // fall through to kit options
    }
  }
  const entry = kit.pluginsByKey.get(pluginKey) as
    | {
        readonly handle?: {
          readonly spec?: {
            readonly initialState?: unknown;
            readonly options?: unknown;
            readonly stateFields?: (opts?: unknown) => unknown;
          };
        };
        readonly initialState?: unknown;
        readonly options?: unknown;
        readonly spec?: {
          readonly initialState?: unknown;
          readonly options?: unknown;
          readonly stateFields?: (opts?: unknown) => unknown;
        };
      }
    | undefined;
  if (!entry) return {};
  const spec = entry.spec ?? entry.handle?.spec;
  const opts = entry.options ?? spec?.options;
  const baseState =
    typeof spec?.stateFields === 'function'
      ? spec.stateFields(opts)
      : typeof spec?.initialState === 'function'
        ? (spec.initialState as () => unknown)()
        : spec?.initialState;
  const initOverride =
    opts &&
    typeof opts === 'object' &&
    'initialState' in opts &&
    typeof (opts as { readonly initialState?: unknown }).initialState ===
      'object' &&
    (opts as { readonly initialState?: unknown }).initialState !== null
      ? (opts as { readonly initialState: Record<string, unknown> })
          .initialState
      : undefined;
  if (
    (baseState && typeof baseState === 'object') ||
    (opts && typeof opts === 'object') ||
    initOverride
  ) {
    return {
      ...(baseState && typeof baseState === 'object' ? baseState : {}),
      ...(opts && typeof opts === 'object' ? opts : {}),
      ...initOverride,
    };
  }
  return opts ?? {};
};

const detachedKitCache = new WeakMap<readonly unknown[], CompiledKit>();

/** Compile (or retrieve cached) vNext CompiledKit for detached plugin arrays. */
const resolveDetachedKit = (
  plugins: readonly unknown[],
  schemaConfig?: unknown
): CompiledKit => {
  if (!schemaConfig) {
    const cached = detachedKitCache.get(plugins);
    if (cached) return cached;
  }
  const flat: unknown[] = [];
  const visit = (item: unknown): void => {
    if (!item) return;
    if (Array.isArray(item)) {
      for (const sub of item) visit(sub);
      return;
    }
    flat.push(item);
  };
  visit(plugins);
  const kit = createKit(
    flat as readonly AnyPlugin[],
    schemaConfig ? ({ schema: schemaConfig } as CreateKitOptions) : undefined
  );
  if (!schemaConfig) {
    detachedKitCache.set(plugins, kit);
  }
  return kit;
};

export interface CompiledMarkdownHost {
  readonly editor?: Editor;
  readonly fallbackMath?: boolean;
  readonly kit: CompiledKit;
  readonly markdownState: Readonly<{
    plainMarks: readonly string[] | null;
    remarkPlugins: readonly unknown[];
    remarkStringifyOptions: Record<string, unknown> | null;
  }>;
  readonly pluginsByKey: ReadonlyMap<string, unknown>;
  readonly registry: PluginFormatRegistry;
  readonly revisionKey: object;
  readonly schema: ReturnType<typeof createPluginFormatModelView>;
  readonly state: EditorCoreStateView;
}

const readMarkdownPluginStateFromHost = (
  editor: Editor | undefined,
  kit: CompiledKit
): Readonly<{
  plainMarks: readonly string[] | null;
  remarkPlugins: readonly unknown[];
  remarkStringifyOptions: Record<string, unknown> | null;
}> => {
  const raw = readPluginRuntimeState(editor, kit, 'markdown') as
    | {
        readonly plainMarks?: readonly string[] | null;
        readonly remarkPlugins?: readonly unknown[];
        readonly remarkStringifyOptions?: Record<string, unknown> | null;
      }
    | undefined;
  return {
    plainMarks: raw?.plainMarks ?? null,
    remarkPlugins: Array.isArray(raw?.remarkPlugins) ? raw.remarkPlugins : [],
    remarkStringifyOptions: raw?.remarkStringifyOptions ?? null,
  };
};

const buildKnownPropertyMap = (
  kit: CompiledKit
): ReadonlyMap<string, readonly KnownPropertyEntry[]> => {
  const map = new Map<string, KnownPropertyEntry[]>();
  const add = (
    owner: string,
    key: string,
    placement: 'element' | 'text',
    targetTypes?: readonly string[],
    value?: SchemaPropertyValueSpec
  ) => {
    let arr = map.get(owner);
    if (!arr) {
      arr = [];
      map.set(owner, arr);
    }
    arr.push({
      key,
      placement,
      role: placement === 'text' ? 'mark' : 'property',
      targetTypes,
      value,
    });
  };

  const has = (k: string) => kit.pluginsByKey.has(k);
  const allBlockTypes = [...kit.schema.nodes.keys()].filter(
    (t) => !kit.schema.isInline(t)
  );
  const paragraphDisabled = kit.disabledPluginKeys?.includes('paragraph');
  if (!paragraphDisabled && !allBlockTypes.includes('paragraph')) {
    allBlockTypes.push('paragraph');
  }
  const textBlockTypes = allBlockTypes.filter(
    (t) => !kit.schema.isVoid(t) && !kit.schema.isObject(t)
  );

  if (has('heading')) {
    add('heading', 'level', 'element', ['heading'], { kind: 'number' });
  }
  if (has('codeBlock')) {
    add('codeBlock', 'language', 'element', ['codeBlock'], { kind: 'string' });
    add('codeBlock', 'meta', 'element', ['codeBlock'], { kind: 'string' });
  }
  if (has('link')) {
    add('link', 'url', 'element', ['link'], { kind: 'string', required: true });
    add('link', 'title', 'element', ['link'], { kind: 'string' });
    add('link', 'target', 'element', ['link'], { kind: 'string' });
  }
  const targetTypes = (key: string) => {
    const configured = kit.pluginsByKey.get(key)?.options?.targetPlugins;
    if (Array.isArray(configured)) {
      return configured.flatMap((p) => {
        const name = resolvePluginKey(p);
        return name ? [resolvePluginElementType(kit, name) ?? name] : [];
      });
    }
    return [resolvePluginElementType(kit, 'paragraph') ?? 'paragraph'];
  };
  if (has('list')) {
    const targets = targetTypes('list');
    if (has('image')) {
      targets.push(resolvePluginElementType(kit, 'image') ?? 'image');
    }
    add('list', 'listType', 'element', targets, {
      kind: 'enum',
      values: ['bulleted', 'numbered', 'task'],
    });
    add('list', 'listId', 'element', targets, { kind: 'string' });
    add('list', 'listStart', 'element', targets, { kind: 'number' });
    add('list', 'listRestart', 'element', targets, { kind: 'number' });
    add('list', 'listStyle', 'element', targets, { kind: 'string' });
    add('list', 'checked', 'element', targets, { kind: 'boolean' });
    add('list', 'indent', 'element', targets, { kind: 'number' });
  }
  if (has('indent')) {
    add('indent', 'indent', 'element', targetTypes('indent'), {
      kind: 'number',
    });
  }
  if (has('textAlign')) {
    add('textAlign', 'textAlign', 'element', textBlockTypes, {
      kind: 'enum',
      values: ['left', 'center', 'right', 'justify'],
    });
  }
  if (has('callout')) {
    add('callout', 'variant', 'element', ['callout'], { kind: 'string' });
    add('callout', 'icon', 'element', ['callout'], { kind: 'string' });
    add('callout', 'backgroundColor', 'element', ['callout'], {
      kind: 'string',
    });
    add('callout', 'actions', 'element', ['callout'], { kind: 'json' });
  }
  if (has('column') || has('columnGroup')) {
    add('column', 'width', 'element', ['column'], { kind: 'number' });
  }
  if (has('date')) {
    add('date', 'value', 'element', ['date'], { kind: 'string' });
  }
  if (has('detailsSummary') || has('details')) {
    add('detailsSummary', 'level', 'element', ['summary'], { kind: 'number' });
  }
  if (has('footnote')) {
    add('footnote', 'ref', 'element', ['footnoteReference'], {
      kind: 'string',
    });
  }
  if (has('footnoteDefinition')) {
    add('footnoteDefinition', 'ref', 'element', ['footnoteDefinition'], {
      kind: 'string',
    });
  }
  if (has('image')) {
    add('image', 'url', 'element', ['image'], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('image'),
    });
    add('image', 'width', 'element', ['image'], { kind: 'json' });
    add('image', 'alt', 'element', ['image'], { kind: 'string' });
    add('image', 'naturalHeight', 'element', ['image'], { kind: 'number' });
    add('image', 'title', 'element', ['image'], { kind: 'string' });
    add('image', 'align', 'element', ['image'], { kind: 'string' });
    add('image', 'caption', 'element', ['image'], { kind: 'json' });
  }
  if (has('video')) {
    add('video', 'url', 'element', ['video'], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('media'),
    });
    add('video', 'sourceUrl', 'element', ['video'], {
      kind: 'string',
      validate: isStoredInterchangeUrl('navigation'),
    });
    add('video', 'provider', 'element', ['video'], { kind: 'string' });
    add('video', 'width', 'element', ['video'], { kind: 'json' });
  }
  if (has('audio')) {
    add('audio', 'url', 'element', ['audio'], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('media'),
    });
    add('audio', 'width', 'element', ['audio'], { kind: 'json' });
  }
  if (has('file')) {
    add('file', 'url', 'element', ['file'], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('file'),
    });
    add('file', 'name', 'element', ['file'], { kind: 'string' });
  }
  if (has('mediaEmbed')) {
    const embedType =
      resolvePluginElementType(kit, 'mediaEmbed') ?? 'mediaEmbed';
    add('mediaEmbed', 'url', 'element', [embedType], {
      kind: 'string',
      required: true,
      validate: isStoredInterchangeUrl('embed'),
    });
    add('mediaEmbed', 'sourceUrl', 'element', [embedType], {
      kind: 'string',
      validate: isStoredInterchangeUrl('navigation'),
    });
    add('mediaEmbed', 'provider', 'element', [embedType], { kind: 'string' });
  }
  if (has('mention')) {
    add('mention', 'ref', 'element', ['mention'], { kind: 'string' });
    add('mention', 'label', 'element', ['mention'], { kind: 'string' });
  }
  if (has('reference')) {
    for (const k of [
      'ref',
      'alias',
      'blockId',
      'heading',
      'label',
      'quote',
      'revision',
      'root',
    ]) {
      add('reference', k, 'element', ['reference'], { kind: 'string' });
    }
    add('reference', 'embed', 'element', ['reference'], { kind: 'boolean' });
  }
  if (has('equation')) {
    add('equation', 'latex', 'element', ['equation'], { kind: 'string' });
  }
  if (has('inlineEquation')) {
    add('inlineEquation', 'latex', 'element', ['inlineEquation'], {
      kind: 'string',
    });
  }
  if (has('tableCell') || has('table')) {
    add('tableCell', 'header', 'element', ['tableCell'], { kind: 'boolean' });
    add('tableCell', 'colSpan', 'element', ['tableCell'], { kind: 'number' });
    add('tableCell', 'rowSpan', 'element', ['tableCell'], { kind: 'number' });
    add('tableCell', 'background', 'element', ['tableCell'], {
      kind: 'string',
    });
  }
  if (has('tableRow') || has('table')) {
    add('tableRow', 'height', 'element', ['tableRow'], { kind: 'number' });
  }
  if (has('table')) {
    add('table', 'colSizes', 'element', ['table'], { kind: 'json' });
  }

  for (const markKey of [
    'bold',
    'italic',
    'underline',
    'strikethrough',
    'code',
    'highlight',
    'kbd',
  ]) {
    if (has(markKey)) {
      add(markKey, markKey, 'text', undefined, {
        default: false,
        kind: 'boolean',
        omitDefault: true,
      });
    }
  }
  if (has('script')) {
    add('script', 'script', 'text', undefined, {
      kind: 'enum',
      values: ['sub', 'sup'],
    });
  }
  for (const styleMarkKey of [
    'color',
    'backgroundColor',
    'fontFamily',
    'fontSize',
  ]) {
    if (has(styleMarkKey)) {
      add(styleMarkKey, styleMarkKey, 'text', undefined, { kind: 'string' });
    }
  }

  // Register declared element properties on custom plugins
  for (const [pluginKey, rawEntry] of kit.pluginsByKey) {
    if (map.has(pluginKey)) continue;
    const entry = rawEntry as {
      readonly handle?: {
        readonly spec?: {
          readonly schema?: {
            readonly element?: {
              readonly properties?: Record<string, Record<string, unknown>>;
            };
          };
        };
      };
      readonly spec?: {
        readonly schema?: {
          readonly element?: {
            readonly properties?: Record<string, Record<string, unknown>>;
          };
        };
      };
    };
    const props = (entry?.spec ?? entry?.handle?.spec)?.schema?.element
      ?.properties;
    if (!props || typeof props !== 'object') continue;
    const elType = resolvePluginElementType(kit, pluginKey) ?? pluginKey;
    for (const [propKey, propDesc] of Object.entries(props)) {
      const rawVal = (
        propDesc?.value && typeof propDesc.value === 'object'
          ? propDesc.value
          : propDesc
      ) as Record<string, unknown> | undefined;
      const kind =
        typeof rawVal?.kind === 'string'
          ? (rawVal.kind as SchemaPropertyValueSpec['kind'])
          : 'string';
      add(pluginKey, propKey, 'element', [elType], {
        kind,
        ...(rawVal && 'default' in rawVal ? { default: rawVal.default } : {}),
        ...(rawVal?.omitDefault === true ? { omitDefault: true } : {}),
        ...(rawVal?.required === true ? { required: true } : {}),
        ...(typeof rawVal?.validate === 'function'
          ? { validate: rawVal.validate as (v: unknown) => boolean }
          : {}),
        ...(Array.isArray(rawVal?.values)
          ? { values: rawVal.values as readonly string[] }
          : {}),
      });
    }
  }

  return map;
};

const augmentImplicitSubPlugins = (
  kit: CompiledKit
): ReadonlyMap<string, unknown> => {
  const map = new Map<string, unknown>();
  let anotherPluginOwnsParagraphType = false;
  for (const [key, entry] of kit.pluginsByKey) {
    if (key !== 'paragraph') {
      const rec = entry as {
        readonly handle?: {
          readonly spec?: {
            readonly node?: { readonly type?: string };
            readonly schema?: { readonly element?: { readonly type?: string } };
          };
        };
        readonly spec?: {
          readonly node?: { readonly type?: string };
          readonly schema?: { readonly element?: { readonly type?: string } };
        };
      };
      const spec = rec?.spec ?? rec?.handle?.spec;
      if (
        spec?.node?.type === 'paragraph' ||
        spec?.schema?.element?.type === 'paragraph'
      ) {
        anotherPluginOwnsParagraphType = true;
      }
    }
    map.set(key, entry);
  }
  if (
    !kit.disabledPluginKeys?.includes('paragraph') &&
    !anotherPluginOwnsParagraphType &&
    !map.has('paragraph')
  ) {
    map.set('paragraph', { key: 'paragraph' });
  }
  if (map.has('table')) {
    if (!map.has('tableRow')) map.set('tableRow', { key: 'tableRow' });
    if (!map.has('tableCell')) map.set('tableCell', { key: 'tableCell' });
  }
  if (map.has('details') && !map.has('detailsSummary')) {
    map.set('detailsSummary', { key: 'detailsSummary' });
  }
  if (map.has('columnGroup') && !map.has('column')) {
    map.set('column', { key: 'column' });
  }
  return map;
};

/** Resolve element type registered for a plugin key in a CompiledKit. */
const resolvePluginElementType = (
  kit: CompiledKit,
  pluginKey: string,
  activePlugins?: ReadonlyMap<string, unknown>
): string | undefined => {
  if (activePlugins && !activePlugins.has(pluginKey)) return undefined;
  if (kit.disabledPluginKeys?.includes(pluginKey)) return undefined;
  const overrideType = readSchemaOverrideElementTypes(kit.schemaConfig).get(
    pluginKey
  );
  if (overrideType) return overrideType;
  const elementType = kit.pluginsByKey.get(pluginKey)?.elementType;
  if (elementType) return elementType;
  const entry = kit.pluginsByKey.get(pluginKey) as
    | {
        readonly handle?: {
          readonly spec?: {
            readonly node?: { readonly type?: string };
            readonly schema?: {
              readonly element?: { readonly type?: string };
              readonly type?: string;
            };
          };
        };
        readonly spec?: {
          readonly node?: { readonly type?: string };
          readonly schema?: {
            readonly element?: { readonly type?: string };
            readonly type?: string;
          };
        };
      }
    | undefined;
  if (!entry) {
    if (
      pluginKey === 'paragraph' &&
      (!activePlugins || activePlugins.has('paragraph'))
    ) {
      return 'paragraph';
    }
    if (pluginKey === 'tableRow' && kit.pluginsByKey.has('table')) {
      return 'tableRow';
    }
    if (pluginKey === 'tableCell' && kit.pluginsByKey.has('table')) {
      return 'tableCell';
    }
    if (pluginKey === 'detailsSummary' && kit.pluginsByKey.has('details')) {
      return 'summary';
    }
    if (pluginKey === 'column' && kit.pluginsByKey.has('columnGroup')) {
      return 'column';
    }
    return undefined;
  }
  const spec = entry.spec ?? entry.handle?.spec;
  const explicit =
    spec?.node?.type ?? spec?.schema?.element?.type ?? spec?.schema?.type;
  if (typeof explicit === 'string' && explicit.length > 0) return explicit;
  if (kit.schema.element(pluginKey)) return pluginKey;
  if (pluginKey === 'detailsSummary' && kit.schema.element('summary')) {
    return 'summary';
  }
  if (pluginKey === 'footnote' && kit.schema.element('footnoteReference')) {
    return 'footnoteReference';
  }
  return undefined;
};

const fallbackMathRevisionKeys = new WeakMap<object, object>();

const getFallbackMathRevisionKey = (kit: object): object => {
  let key = fallbackMathRevisionKeys.get(kit);
  if (!key) {
    key = {};
    fallbackMathRevisionKeys.set(kit, key);
  }
  return key;
};

export const buildMarkdownHostFromEditor = (
  editor: Editor,
  options?: Readonly<{ fallbackMath?: boolean }>
): CompiledMarkdownHost => {
  const { kit } = editor;
  const pluginsByKey = augmentImplicitSubPlugins(kit);
  const useFallbackMath =
    options?.fallbackMath === true &&
    (!pluginsByKey.has('equation') || !pluginsByKey.has('inlineEquation'));
  const propMap = buildKnownPropertyMap(kit);
  const schema = createPluginFormatModelView(
    editor.read.schema,
    propMap,
    kit.schemaConfig,
    useFallbackMath ? { fallbackMath: true } : undefined
  );
  const registry = createPluginFormatRegistry(
    (k) => pluginsByKey.has(k),
    (k) => resolvePluginElementType(kit, k, pluginsByKey)
  );
  const markdownState = readMarkdownPluginStateFromHost(editor, kit);
  const readDoc = () => editor.read.value() as EditorDocumentValue;
  const document = readDoc();
  const state: EditorCoreStateView = {
    document,
    editor,
    pluginsByKey,
    schema,
    value: readDoc,
  };
  return {
    editor,
    ...(useFallbackMath ? { fallbackMath: true } : {}),
    kit,
    markdownState,
    pluginsByKey,
    registry,
    revisionKey: useFallbackMath ? getFallbackMathRevisionKey(kit) : kit,
    schema,
    state,
  };
};

export const buildMarkdownHostFromPlugins = (
  plugins: readonly unknown[],
  schemaConfig?: unknown
): CompiledMarkdownHost => {
  const kit = resolveDetachedKit(plugins, schemaConfig);
  const pluginsByKey = augmentImplicitSubPlugins(kit);
  const propMap = buildKnownPropertyMap(kit);
  const schema = createPluginFormatModelView(
    kit.schema,
    propMap,
    schemaConfig ?? kit.schemaConfig
  );
  const registry = createPluginFormatRegistry(
    (k) => pluginsByKey.has(k),
    (k) => resolvePluginElementType(kit, k, pluginsByKey)
  );
  const markdownState = readMarkdownPluginStateFromHost(undefined, kit);
  const emptyDoc: EditorDocumentValue = { children: [] };
  const state: EditorCoreStateView = {
    document: emptyDoc,
    pluginsByKey,
    schema,
    value: () => emptyDoc,
  };
  return {
    kit,
    markdownState,
    pluginsByKey,
    registry,
    revisionKey: kit,
    schema,
    state,
  };
};

type MarkdownFormatOperationContextFactory = (
  pluginKey: string,
  state?: unknown,
  operation?: object
) => Readonly<{
  pluginState: unknown;
  registry: PluginFormatRegistry;
  schema: ReturnType<typeof createPluginFormatModelView>;
}>;

export const createPluginFormatOperationContext = (
  host: CompiledMarkdownHost
): MarkdownFormatOperationContextFactory => {
  const byOperation = new WeakMap<object, Map<string, unknown>>();
  return (pluginKey: string, _state?: unknown, operation?: object) => {
    let opCache: Map<string, unknown> | undefined;
    if (operation && typeof operation === 'object') {
      opCache = byOperation.get(operation);
      if (!opCache) {
        opCache = new Map();
        byOperation.set(operation, opCache);
      }
      if (opCache.has(pluginKey)) {
        return {
          pluginState: opCache.get(pluginKey),
          registry: host.registry,
          schema: host.schema,
        };
      }
    }
    const pluginState = readPluginRuntimeState(
      host.editor,
      host.kit,
      pluginKey
    );
    opCache?.set(pluginKey, pluginState);
    return {
      pluginState,
      registry: host.registry,
      schema: host.schema,
    };
  };
};
