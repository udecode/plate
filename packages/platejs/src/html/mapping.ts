import {
  type CompiledPluginEntry,
  type CompiledSchema,
  type Editor,
  type ElementNode,
  getPluginLineage,
  nodesPath,
} from '../core';
import { getEditorPluginRuntime } from '../core/editor-plugins';
import { reportTransferError } from '../core/transfer-formats';
import { compileMatcher, isRecord } from './htmlMatcher.internal';
import {
  assertStaticConflicts,
  compareRules,
  compileMatcherIndex,
  compileSerializerIndex,
  type CompiledHtmlProperty,
  type CompiledHtmlRule,
  type HtmlMappingLoss,
  validateMapping,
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
  default?: unknown;
  kind: string;
  omitDefault?: boolean;
  validate?: (value: unknown) => boolean;
};
export type SchemaProperty = {
  id: string;
  key: string;
  matches: (type: string) => boolean;
  placement: 'element' | 'text';
  role: string;
  value: PropertyValueDescriptor;
};
export type HtmlMappingContext = {
  nodes: Editor['read']['nodes'];
  properties: SchemaProperty[];
  property: (args: {
    key: string;
    placement: string;
    type?: string;
  }) => SchemaProperty | null;
  schema: CompiledSchema;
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
  cause: Error;
  editor: Editor;
  key: string;
  phase: string;
}) {
  const sink = getEditorPluginRuntime(error.editor)?.lifecycleErrorSink;
  if (sink) sink(error);
  else reportTransferError(error.cause);
}

const rec = (v: unknown) => (isRecord(v) ? v : {});

const applies = (
  target: unknown,
  type: string,
  schema: CompiledSchema
): boolean => {
  const t = rec(target);
  const k = t.kind;
  return k === 'type'
    ? type === t.type
    : k === 'types'
      ? Array.isArray(t.types) && t.types.includes(type)
      : k === 'group'
        ? typeof t.group === 'string' &&
          schema.isElementTypeInGroup(type, t.group)
        : k === 'and'
          ? Array.isArray(t.targets) &&
            t.targets.every((c) => applies(c, type, schema))
          : k === 'or'
            ? Array.isArray(t.targets) &&
              t.targets.some((c) => applies(c, type, schema))
            : true;
};

export function compileMappings(editor: Editor) {
  const { pluginsByKey, pluginsOrdered, schema } = editor.kit;
  const runtime = getEditorPluginRuntime(editor);
  const properties: SchemaProperty[] = [];
  const byKey = new Map<string, SchemaProperty[]>();
  const rules: CompiledHtmlRule[] = [];
  const bindings = new Map<
    string,
    { properties: CompiledHtmlProperty[]; type: string | null }
  >();

  const bind = (
    key: string,
    type: string | null,
    fields: Record<string, unknown>,
    mark = false
  ) => {
    const bound: CompiledHtmlProperty[] = [];
    for (const [name, field] of Object.entries(fields)) {
      const desc = rec(field);
      const raw = rec(desc.value ?? (mark ? desc.property : undefined) ?? desc);
      const placement = mark || desc.placement === 'text' ? 'text' : 'element';
      const id = JSON.stringify([key, name, placement]);
      const property: SchemaProperty = {
        id,
        key: name,
        matches: (current) =>
          type ? type === current : applies(desc.target, current, schema),
        placement,
        role: typeof desc.role === 'string' ? desc.role : 'content',
        value: {
          ...rec(raw.opts),
          ...raw,
          kind: typeof raw.kind === 'string' ? raw.kind : 'boolean',
        },
      };
      properties.push(property);
      const lookup = `${placement}:${name}`;
      let bucket = byKey.get(lookup);
      if (!bucket) byKey.set(lookup, (bucket = []));
      bucket.push(property);
      bound.push({ id, key: name, property });
    }
    bindings.set(key, { properties: bound, type });
  };

  bind('paragraph', 'paragraph', {});
  for (const entry of pluginsOrdered) {
    const { handle, key } = entry;
    const declared = rec(entry.schemaDeclaration);
    const element = rec(declared.element);
    const type =
      entry.elementType ??
      handle.spec.node?.type ??
      (declared.element ? key : null);
    if (declared.mark) {
      const mark = rec(declared.mark);
      bind(
        key,
        null,
        { [typeof mark.key === 'string' ? mark.key : key]: mark },
        true
      );
    } else {
      bind(key, type, rec(element.properties ?? declared.properties));
    }
  }

  const add = (
    owner: string,
    target: string,
    value: unknown,
    primary?: unknown
  ) => {
    const binding = bindings.get(target);
    if (!binding) return;
    validateMapping(owner, value);
    let targetType = binding.type;
    if (value.createsElement) {
      const name = typeof primary === 'string' ? primary : rec(primary).key;
      targetType =
        typeof name === 'string' ? (bindings.get(name)?.type ?? null) : null;
      if (!targetType) {
        throw new Error('createsElement requires an installed element target');
      }
    }
    const props = binding.properties;
    rules.push({
      createsElement: !!value.createsElement,
      declaration: {
        ...value,
        match: value.match.map((m, i) => compileMatcher(owner, m, i)),
      },
      kind: binding.type
        ? 'element'
        : props[0]?.property.placement === 'text'
          ? 'mark'
          : 'element-property',
      owner,
      properties: props,
      propertyIdsByKey: new Map(props.map((p) => [p.key, p.id])),
      rulePriority: value.priority ?? 0,
      targetType,
    });
  };

  let custom = false;
  for (const entry of pluginsOrdered) {
    const { handle, key, options } = entry;
    for (const declaration of [
      ...(runtime?.extensionFormats(handle) ?? []),
      entry.formatDeclaration,
    ]) {
      const group = rec(declaration);
      const { html } = rec(group.formats ?? group);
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
        const foreign = rec(handleTarget);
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
          rec(options).targetPlugins ?? rec(handle.spec).targetPlugins;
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

  if (
    !rules.some((r) => r.targetType === 'paragraph' && r.kind === 'element')
  ) {
    add('paragraph', 'paragraph', {
      decode: () => ({}),
      encode: ({ content }: { content: unknown }) => ({
        children: content,
        tag: 'p',
      }),
      match: [{ tag: 'p' }],
      priority: -1000,
    });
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
      decode: ({ element }: { element: ElementCSSInlineStyle }) =>
        name === 'color'
          ? element.style.color || undefined
          : name === 'bold'
            ? !/^(?:normal|[1-4]00)$/.test(element.style.fontWeight)
            : true,
      encode: ({ value }: { value: unknown }) =>
        name === 'color' ? { style: { color: value }, tag } : { tag },
      match: [
        ...(name === 'color'
          ? []
          : [{ tag: name === 'bold' ? ['strong', 'b'] : ['em', 'i'] }]),
        { style: { [style]: '*' } },
      ],
      priority: -1000,
    });
  }
  if (pluginsByKey.has('link') && !rules.some((r) => r.owner === 'link')) {
    bind('link', 'link', { url: { kind: 'string' } });
    add('link', 'link', {
      decode: ({
        element,
        report,
      }: {
        element: Element;
        report: (loss: HtmlMappingDiagnosticInput) => void;
      }) => {
        const url = element.getAttribute('href');
        if (!url) return undefined;
        const linkEntry = editor.kit.pluginsByKey.get('link');
        const getLinkAttrs = (
          linkEntry && Reflect.get(editor.plugin(linkEntry.handle), 'api')
        )?.getAttributes as
          | ((link: Readonly<{ url: string }>) => { readonly href?: string })
          | undefined;
        if (getLinkAttrs && !getLinkAttrs({ url }).href) {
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
        return { attributes: { href: node.url }, children: content, tag: 'a' };
      },
      match: [{ tag: 'a' }],
    });
  }
  for (const key of ['video', 'image']) {
    if (!pluginsByKey.has(key) || rules.some((r) => r.owner === key)) continue;
    bind(key, key, { alt: { kind: 'string' }, url: { kind: 'string' } });
    add(key, key, {
      decode: ({ element }: { element: Element }) => {
        const url = element.getAttribute('src');
        const alt = element.getAttribute('alt');
        return url
          ? { ...(alt ? { alt } : {}), children: [{ text: '' }], url }
          : undefined;
      },
      decodeOnly: true,
      match: [{ tag: key === 'image' ? 'img' : 'video' }],
    });
  }

  rules.sort(compareRules);
  assertStaticConflicts(rules);
  const state: HtmlMappingContext = {
    nodes: {
      path: (target: any) => nodesPath(editor, target),
    } as Editor['read']['nodes'],
    properties,
    property: ({ key, placement, type }) => {
      const bucket = byKey.get(`${placement}:${key}`);
      if (!type && bucket?.length !== 1) return null;
      return bucket?.find((p) => !type || p.matches(type)) ?? null;
    },
    schema,
  };
  return {
    artifact: {
      matcherIndex: compileMatcherIndex(rules),
      prepareDocument: rules.filter((r) => r.declaration.prepareDocument),
      rules,
      serializerIndex: compileSerializerIndex(
        schema.getVocabulary().elements,
        rules
      ),
    },
    custom,
    getFormatContext: ((owner, _state, operationKey) => {
      const entry = pluginsByKey.get(owner);
      return {
        editor,
        operationKey,
        pluginState: entry
          ? editor.plugin(entry.handle).store.get()
          : undefined,
        schema,
      };
    }) as FormatContext,
    state,
  };
}
