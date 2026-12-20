import {
  getPluginLineage,
  type CompiledPluginEntry,
  type Editor,
  type CompiledSchema,
  type ElementNode,
} from '../core';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { reportTransferError } from '../core/transfer-formats';
import { compileMatcher, isRecord } from './htmlMatcher.internal';
import {
  assertStaticConflicts,
  compareRules,
  compileMatcherIndex,
  compileSerializerIndex,
  validateMapping,
  type CompiledHtmlProperty,
  type CompiledHtmlRule,
  type HtmlMappingLoss,
} from './htmlRules.internal';

export type HtmlContentToken = Readonly<{ __htmlContentToken: true }>;
export type HtmlMappingDiagnosticInput = Pick<
  HtmlMappingLoss,
  'action' | 'kind' | 'message'
>;
export type HtmlPrepareDiagnosticInput = HtmlMappingDiagnosticInput & {
  element?: Element;
};
export type PropertyValueDescriptor = {
  kind: string;
  default?: unknown;
  omitDefault?: boolean;
  validate?: (value: unknown) => boolean;
};
export type SchemaProperty = {
  id: string;
  key: string;
  placement: 'text' | 'element';
  value: PropertyValueDescriptor;
  role: string;
  matches: (type: string) => boolean;
};
export type HtmlMappingContext = {
  schema: CompiledSchema;
  nodes: Editor['read']['nodes'];
  properties: SchemaProperty[];
  property: (args: {
    key: string;
    type?: string;
    placement: string;
  }) => SchemaProperty | null;
};
export type FormatContext = (
  owner: string,
  state: HtmlMappingContext,
  key: object
) => Record<string, unknown>;
export function failInvariant(message: string): never {
  throw new Error(message);
}
export function reportEditorLifecycleError(error: {
  editor: Editor;
  cause: Error;
  key: string;
  phase: string;
}) {
  const sink = getEditorPluginRuntime(error.editor)?.lifecycleErrorSink;
  if (sink) sink(error);
  else reportTransferError(error.cause);
}
const record = (v: unknown) => (isRecord(v) ? v : {});
function applies(
  target: unknown,
  type: string,
  schema: CompiledSchema
): boolean {
  const t = record(target);
  switch (t.kind) {
    case 'type': {
      return type === t.type;
    }
    case 'types': {
      return Array.isArray(t.types) && t.types.includes(type);
    }
    case 'group': {
      return (
        typeof t.group === 'string' &&
        schema.isElementTypeInGroup(type, t.group)
      );
    }
    case 'and': {
      return (
        Array.isArray(t.targets) &&
        t.targets.every((child) => applies(child, type, schema))
      );
    }
    case 'or': {
      return (
        Array.isArray(t.targets) &&
        t.targets.some((child) => applies(child, type, schema))
      );
    }
    default: {
      return true;
    }
  }
}
export function compileMappings(editor: Editor) {
  const { schema, pluginsOrdered, pluginsByKey } = editor.kit;
  const runtime = getEditorPluginRuntime(editor);
  const properties: SchemaProperty[] = [];
  const byKey = new Map<string, SchemaProperty[]>();
  const rules: CompiledHtmlRule[] = [];
  const types: string[] = schema.getVocabulary().elements;
  const bindings = new Map<
    string,
    { properties: CompiledHtmlProperty[]; type: string | null }
  >();
  function bind(
    key: string,
    type: string | null,
    fields: Record<string, unknown>,
    mark = false
  ) {
    const bound: CompiledHtmlProperty[] = [];
    for (const [name, field] of Object.entries(fields)) {
      const desc = record(field);
      const raw = record(
        desc.value ?? (mark ? desc.property : undefined) ?? desc
      );
      const placement = mark || desc.placement === 'text' ? 'text' : 'element';
      const id = JSON.stringify([key, name, placement]);
      const property: SchemaProperty = {
        id,
        key: name,
        placement,
        role: typeof desc.role === 'string' ? desc.role : 'content',
        value: {
          ...record(raw.opts),
          ...raw,
          kind: typeof raw.kind === 'string' ? raw.kind : 'boolean',
        },
        matches: (current) =>
          type ? type === current : applies(desc.target, current, schema),
      };
      properties.push(property);
      const lookup = `${placement}:${name}`;
      const bucket = byKey.get(lookup) ?? [];
      bucket.push(property);
      byKey.set(lookup, bucket);
      bound.push({ key: name, id, property });
    }
    bindings.set(key, { properties: bound, type });
  }
  bind('paragraph', 'paragraph', {});
  for (const entry of pluginsOrdered) {
    const { key, handle } = entry;
    const { spec } = handle;
    const declared = record(entry.schemaDeclaration);
    const element = record(declared.element);
    const type =
      entry.elementType ?? spec.node?.type ?? (declared.element ? key : null);
    if (declared.mark) {
      const mark = record(declared.mark);
      bind(
        key,
        null,
        { [typeof mark.key === 'string' ? mark.key : key]: mark },
        true
      );
    } else bind(key, type, record(element.properties ?? declared.properties));
  }
  function add(
    owner: string,
    target: string,
    value: unknown,
    primary?: unknown
  ) {
    const binding = bindings.get(target);
    if (!binding) return;
    validateMapping(owner, value);
    let targetType = binding.type;
    if (value.createsElement) {
      const name = typeof primary === 'string' ? primary : record(primary).key;
      targetType =
        typeof name === 'string' ? (bindings.get(name)?.type ?? null) : null;
      if (!targetType) {
        throw new Error('createsElement requires an installed element target');
      }
    }
    const props = binding.properties;
    rules.push({
      owner,
      kind: binding.type
        ? 'element'
        : props[0]?.property.placement === 'text'
          ? 'mark'
          : 'element-property',
      createsElement: !!value.createsElement,
      targetType,
      rulePriority: value.priority ?? 0,
      properties: props,
      propertyIdsByKey: new Map(props.map((p) => [p.key, p.id])),
      declaration: {
        ...value,
        match: value.match.map((matcher, i) =>
          compileMatcher(owner, matcher, i)
        ),
      },
    });
  }
  let custom = false;
  for (const entry of pluginsOrdered) {
    const { handle, key, options } = entry;
    const declarations = [
      ...(runtime?.extensionFormats(handle) ?? []),
      entry.formatDeclaration,
    ];

    for (const declaration of declarations) {
      const group = record(declaration);
      const { html } = record(group.formats ?? group);
      if (!html) continue;
      for (const rule of Array.isArray(html) ? html : [html]) {
        if (
          !isRecord(rule) ||
          rule.serialize ||
          !Array.isArray(rule.match) ||
          typeof rule.decode !== 'function'
        ) {
          continue;
        }
        const { target: localTarget, ...mapping } = rule;
        const handleTarget = localTarget ?? group.target;
        const foreign = record(handleTarget);
        const target = typeof foreign.key === 'string' ? foreign.key : key;
        if (target !== key) {
          const installed = pluginsByKey.get(target);
          if (!installed) continue;
          if (
            getPluginLineage(installed.handle) !==
            getPluginLineage(handleTarget as CompiledPluginEntry['handle'])
          ) {
            throw new Error(
              'HTML mapping belongs to a different schema family'
            );
          }
        }
        const targets =
          record(options).targetPlugins ?? record(handle.spec).targetPlugins;
        add(
          key,
          target,
          mapping,
          Array.isArray(targets) ? targets[0] : undefined
        );
        custom = true;
      }
    }
  }
  const paragraph = {
    match: [{ tag: 'p' }],
    priority: -1000,
    decode: () => ({}),
    encode: ({ content }: { content: unknown }) => ({
      tag: 'p',
      children: content,
    }),
  };
  if (
    !rules.some((r) => r.targetType === 'paragraph' && r.kind === 'element')
  ) {
    add('paragraph', 'paragraph', paragraph);
  }
  for (const [name, tag, style] of [
    ['bold', 'strong', 'fontWeight'],
    ['italic', 'em', 'fontStyle'],
    ['color', 'span', 'color'],
  ]) {
    if (!pluginsByKey.has(name) || rules.some((r) => r.owner === name)) {
      continue;
    }
    if (!bindings.get(name)?.properties.length) {
      bind(
        name,
        null,
        { [name]: { kind: name === 'color' ? 'string' : 'boolean' } },
        true
      );
    }
    add(name, name, {
      match: [
        ...(name === 'color'
          ? []
          : [{ tag: name === 'bold' ? ['strong', 'b'] : ['em', 'i'] }]),
        { style: { [style]: '*' } },
      ],
      priority: -1000,
      decode: ({ element }: { element: ElementCSSInlineStyle }) =>
        name === 'color'
          ? element.style.color || undefined
          : name === 'bold'
            ? !/^(?:normal|[1-4]00)$/.test(element.style.fontWeight)
            : true,
      encode: ({ value }: { value: unknown }) =>
        name === 'color' ? { tag, style: { color: value } } : { tag },
    });
  }
  if (pluginsByKey.has('link') && !rules.some((r) => r.owner === 'link')) {
    bind('link', 'link', { url: { kind: 'string' } });
    add('link', 'link', {
      match: [{ tag: 'a' }],
      decode: ({
        element,
        report,
      }: {
        element: Element;
        report: (loss: HtmlMappingDiagnosticInput) => void;
      }) => {
        const url = element.getAttribute('href');
        if (!url) return undefined;
        const { getAttributes } = editor.plugin({ key: 'link' }).api;
        if (getAttributes && !getAttributes({ url }).href) {
          report({
            action: 'unwrapped',
            kind: 'attribute',
            message: 'Link destination is not allowed.',
          });
          return undefined;
        }
        return { url };
      },
      encode: ({
        content,
        node,
        preserve,
      }: {
        content: unknown;
        node: ElementNode;
        preserve: (k: string) => void;
      }) => {
        preserve('url');
        return { tag: 'a', children: content, attributes: { href: node.url } };
      },
    });
  }
  for (const key of ['video', 'image']) {
    if (!pluginsByKey.has(key) || rules.some((r) => r.owner === key)) continue;
    bind(key, key, { url: { kind: 'string' }, alt: { kind: 'string' } });
    add(key, key, {
      match: [{ tag: key === 'image' ? 'img' : 'video' }],
      decode: ({ element }: { element: Element }) => {
        const url = element.getAttribute('src');
        const alt = element.getAttribute('alt');
        return url
          ? { url, ...(alt ? { alt } : {}), children: [{ text: '' }] }
          : undefined;
      },
      decodeOnly: true,
    });
  }
  rules.sort(compareRules);
  assertStaticConflicts(rules);
  const state: HtmlMappingContext = {
    schema,
    nodes: editor.read.nodes,
    properties,
    property: ({ key, type, placement }) => {
      const bucket = byKey.get(`${placement}:${key}`);
      if (!type && bucket?.length !== 1) return null;
      return bucket?.find((p) => !type || p.matches(type)) ?? null;
    },
  };
  const getFormatContext: FormatContext = (owner, _state, operationKey) => {
    const entry = pluginsByKey.get(owner);
    return {
      operationKey,
      editor,
      pluginState: entry ? editor.plugin(entry.handle).store.get() : undefined,
      schema,
    };
  };
  return {
    custom,
    state,
    getFormatContext,
    artifact: {
      rules,
      matcherIndex: compileMatcherIndex(rules),
      serializerIndex: compileSerializerIndex(types, rules),
      prepareDocument: rules.filter((r) => r.declaration.prepareDocument),
    },
  };
}
