import {
  type CompiledSchema,
  type Descendant,
  type ElementNode,
  isElementNode,
} from '../../../core';
import type { EditorDocumentValue } from '../types';
import {
  assertMarkdownDocument,
  assertMarkdownFragment,
  createDefaultChildForSchema,
  fitMarkdownDocumentWithReport,
  type MarkdownSchemaRepairItem,
} from './markdownDocumentFit';
import {
  type KnownProp,
  type MarkdownPropertyValueSpec,
  resolvePluginKey,
} from './markdownKnownProperties';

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

export type MarkdownSchemaElementDescriptor = Readonly<{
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
