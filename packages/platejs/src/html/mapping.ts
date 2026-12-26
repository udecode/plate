import {
  type CompiledPlugins,
  type CompiledSchema,
  type Editor,
  type ElementNode,
  formatFacet,
  getPluginStore,
  nodesPath,
  type Path,
  pluginOptions,
  schemaFacet,
} from '../core';
import { getRawSession } from '../core/commit-pipeline';
import { reportTransferError } from '../core/transfer-formats';
import { collectSchemaContributions } from '../core/validate';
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
  nodes: { readonly path: (target: any) => Path | null };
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
  const host = (
    getRawSession(error.editor) as {
      readonly getActiveHost?: () => {
        readonly reportError?: (err: unknown) => unknown;
      } | null;
    } | null
  )?.getActiveHost?.();
  if (host?.reportError && host.reportError(error) !== false) {
    return;
  }
  reportTransferError(error.cause);
}

const rec = (v: unknown) => (isRecord(v) ? v : {});

const TARGET_LOWER_SYMBOL =
  /*#__PURE__*/
  Symbol.for('platejs.targetLower');

export function evaluateRawSchema(
  schemaDef: unknown,
  pluginKey: string,
  plugins: CompiledPlugins,
  aliases: ReadonlyMap<string, string>
): Record<string, unknown> | null {
  if (typeof schemaDef === 'function') {
    try {
      const opts = plugins.pluginOptions.get(pluginKey) ?? {};
      const keyOfRef = (ref: unknown): string | undefined =>
        typeof ref === 'string'
          ? ref
          : isRecord(ref)
            ? typeof ref.key === 'string'
              ? ref.key
              : typeof ref.name === 'string'
                ? ref.name
                : undefined
            : undefined;
      const resolveRefType = (ref: unknown): string | undefined => {
        const k = keyOfRef(ref);
        if (!k || !plugins.pluginKeys.has(k)) return undefined;
        return aliases.get(k) ?? k;
      };
      const evaluated = (schemaDef as (c: Record<string, unknown>) => unknown)({
        initialState: isRecord(opts.initialState) ? opts.initialState : {},
        name: pluginKey,
        options: opts,
        plugins: {
          blockContent: () => ({ allowed: { kind: 'openBlocks' } }),
          elementType: resolveRefType,
          has: (ref: unknown) => {
            const k = keyOfRef(ref);
            return Boolean(k && plugins.pluginKeys.has(k));
          },
          inlineContent: () => ({ allowed: { kind: 'inline' } }),
          options: (ref: unknown) => {
            const k = keyOfRef(ref);
            return k ? plugins.pluginOptions.get(k) : undefined;
          },
          targetType: resolveRefType,
          type: resolveRefType,
          types: (refs?: readonly unknown[]) =>
            (refs ?? [])
              .map(resolveRefType)
              .filter((t): t is string => t !== undefined),
        },
        targetElementTypes: Array.isArray(opts.targetPlugins)
          ? opts.targetPlugins.map((p: any) =>
              typeof p === 'string' ? p : (aliases.get(p?.key) ?? p?.key ?? '')
            )
          : [],
      });
      return isRecord(evaluated) ? evaluated : null;
    } catch {
      return null;
    }
  }
  return isRecord(schemaDef) ? schemaDef : null;
}

export function collectSchemaMarkKeys(
  plugins: CompiledPlugins,
  aliases: ReadonlyMap<string, string> = new Map()
): ReadonlySet<string> {
  const markKeys = new Set<string>();
  for (const contrib of plugins.getFacet(schemaFacet)) {
    if (contrib.kind === 'mark') {
      markKeys.add(contrib.key);
      if (isRecord(contrib.schema) && typeof contrib.schema.key === 'string') {
        markKeys.add(contrib.schema.key);
      }
    } else if (contrib.kind === 'raw') {
      const k = contrib.pluginKey ?? '';
      const declared = evaluateRawSchema(contrib.schema, k, plugins, aliases);
      if (declared && isRecord(declared.mark)) {
        if (k) markKeys.add(k);
        if (typeof declared.mark.key === 'string') {
          markKeys.add(declared.mark.key);
        }
      }
    }
  }
  return markKeys;
}

const lowerSchemaTarget = (
  target: unknown,
  aliases: ReadonlyMap<string, string>
): unknown => {
  if (!isRecord(target)) return target;
  const fn = (
    target as Record<
      PropertyKey,
      ((resolve: (source: unknown) => string | undefined) => object) | undefined
    >
  )[TARGET_LOWER_SYMBOL];
  return typeof fn === 'function'
    ? fn((source) => {
        const sk =
          isRecord(source) && typeof source.key === 'string'
            ? source.key
            : undefined;
        return sk ? aliases.get(sk) : undefined;
      })
    : target;
};

const pluginLineage = (p: unknown): unknown => {
  if (!isRecord(p)) return p;
  return 'definition' in p && isRecord(p.definition) ? p.definition : p;
};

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
  const { plugins, schema } = editor.state;
  const pluginsByKey = plugins.pluginKeys;
  const schemaInputs = collectSchemaContributions(
    plugins.getFacet(schemaFacet),
    undefined,
    plugins.pluginKeys,
    plugins.pluginOptions
  );
  const { aliases } = schemaInputs;
  const installedByKey = new Map<string, unknown>();
  const collectInstalled = (list: readonly unknown[]) => {
    for (const item of list) {
      if (!item) continue;
      if (Array.isArray(item)) {
        collectInstalled(item);
        continue;
      }
      if (!isRecord(item)) continue;
      const def = pluginLineage(item);
      const spec = isRecord(def) && isRecord(def.spec) ? def.spec : null;
      if (spec && Array.isArray(spec.requires)) {
        collectInstalled(spec.requires);
      }
      if (typeof item.key === 'string') {
        installedByKey.set(item.key, def);
      }
    }
  };
  collectInstalled(plugins.rawPlugins);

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
      const loweredTarget = lowerSchemaTarget(desc.target, aliases);
      const id = JSON.stringify([key, name, placement]);
      const property: SchemaProperty = {
        id,
        key: name,
        matches: (current) =>
          type ? type === current : applies(loweredTarget, current, schema),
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
    const entry = { properties: bound, type };
    bindings.set(key, entry);
    if (type && type !== key && !bindings.has(type)) {
      bindings.set(type, entry);
    }
  };

  bind('paragraph', 'paragraph', {});
  for (const contrib of plugins.getFacet(schemaFacet)) {
    if (contrib.kind === 'node') {
      const key = contrib.pluginKey ?? contrib.node.type;
      const resolvedType = aliases.get(key) ?? contrib.node.type;
      bind(key, resolvedType, rec(contrib.node.properties));
    } else if (contrib.kind === 'mark') {
      const mark = rec(contrib.schema);
      bind(
        contrib.key,
        null,
        { [typeof mark.key === 'string' ? mark.key : contrib.key]: mark },
        true
      );
    } else if (contrib.kind === 'property') {
      const key = contrib.pluginKey ?? contrib.key;
      bind(
        key,
        null,
        {
          [contrib.key]: { ...contrib.property, placement: contrib.placement },
        },
        contrib.placement === 'text'
      );
    } else if (contrib.kind === 'raw') {
      const key = contrib.pluginKey ?? '<schema>';
      const declared = rec(
        evaluateRawSchema(contrib.schema, key, plugins, aliases)
      );
      const element = rec(declared.element);
      const type =
        aliases.get(key) ??
        (typeof element.type === 'string'
          ? element.type
          : declared.element
            ? key
            : null);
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
  }
  for (const [type, nodeDef] of schema.nodes) {
    if (!bindings.has(type)) {
      bind(type, type, rec(nodeDef.properties));
    }
  }
  for (const key of plugins.pluginOrder) {
    if (!bindings.has(key)) {
      const opts = plugins.pluginOptions.get(key);
      const nodeType =
        aliases.get(key) ?? (typeof opts?.type === 'string' ? opts.type : null);
      bind(key, nodeType ?? (schema.nodes.has(key) ? key : null), {});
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
  const rawFormatEntries = plugins.facetValues.get(formatFacet) as
    | ReadonlyArray<{
        readonly codec: unknown;
        readonly format: string;
        readonly key: string;
      }>
    | undefined;
  const htmlRuleEntries: Array<readonly [string, unknown]> = rawFormatEntries
    ? rawFormatEntries
        .filter((e) => e.format === 'html' && e.key !== 'html')
        .map((e) => [e.key, e.codec] as const)
    : [...(plugins.getFacet(formatFacet).get('html') ?? [])].filter(
        ([key]) => key !== 'html'
      );
  for (const [key, codec] of htmlRuleEntries) {
    const ruleList = Array.isArray(codec) ? codec : [codec];
    for (const rule of ruleList) {
      if (
        !isRecord(rule) ||
        rule.serialize ||
        rule.parse ||
        rule.deserialize ||
        rule.compilerCodec ||
        (rule.decode === undefined &&
          rule.decodeOnly !== true &&
          !Array.isArray(rule.match)) ||
        (rule.decode === undefined &&
          rule.decodeOnly !== true &&
          typeof rule.encode === 'function')
      ) {
        continue;
      }
      const { target: localTarget, ...mapping } = rule;
      const foreign = rec(localTarget);
      const target = typeof foreign.key === 'string' ? foreign.key : key;
      if (target !== key) {
        if (!pluginsByKey.has(target)) continue;
        const installedDef = installedByKey.get(target);
        const targetDef = pluginLineage(localTarget);
        if (installedDef && targetDef && installedDef !== targetDef) {
          throw new Error('HTML mapping belongs to a different schema family');
        }
      }
      const opts = plugins.pluginOptions.get(key);
      const targets = rec(opts).targetPlugins;
      add(
        key,
        target,
        mapping,
        Array.isArray(targets) ? targets[0] : undefined
      );
      custom = true;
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
      decode: ({ element }: { element: ElementCSSInlineStyle }) => {
        if (name === 'color') {
          const { color } = element.style;
          if (!color) return undefined;
          const norm = color.toLowerCase().replaceAll(/\s/g, '');
          const computedStyle =
            element.style.getPropertyValue('-webkit-text-stroke-width') ||
            element.style.getPropertyValue('font-variant-ligatures');
          if (computedStyle && norm === 'rgb(0,0,0)') return undefined;
          return color;
        }
        return name === 'bold'
          ? !/^(?:normal|[1-4]00)$/.test(element.style.fontWeight)
          : element.style.fontStyle !== 'normal';
      },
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
        const linkOpts = pluginOptions<{
          readonly allowedSchemes?: readonly string[];
          readonly getAttributes?: (link: Readonly<{ url: string }>) => {
            readonly href?: string;
          };
          readonly initialState?: {
            readonly allowedSchemes?: readonly string[];
          };
        }>(editor, 'link');
        if (linkOpts?.getAttributes && !linkOpts.getAttributes({ url }).href) {
          report({
            action: 'unwrapped',
            kind: 'attribute',
            message: 'Link destination is not allowed.',
          });
          return undefined;
        }
        const linkState = pluginsByKey.has('link')
          ? (getPluginStore(editor, 'link').get() as
              | { readonly allowedSchemes?: readonly string[] }
              | undefined)
          : undefined;
        const allowedSchemes =
          linkState?.allowedSchemes ??
          linkOpts?.allowedSchemes ??
          linkOpts?.initialState?.allowedSchemes;
        if (Array.isArray(allowedSchemes)) {
          const schemeMatch = /^([a-z][a-z\d+.-]*):/i.exec(url.trim());
          if (
            schemeMatch &&
            !allowedSchemes.some(
              (s) => s.toLowerCase() === schemeMatch[1].toLowerCase()
            )
          ) {
            report({
              action: 'unwrapped',
              kind: 'attribute',
              message: 'Link destination is not allowed.',
            });
            return undefined;
          }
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
    },
    properties,
    property: ({ key, placement, type }) => {
      const bucket = byKey.get(`${placement}:${key}`);
      if (!type && bucket?.length !== 1) return null;
      return bucket?.find((p) => !type || p.matches(type)) ?? null;
    },
    schema,
  };
  return {
    aliases,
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
    getFormatContext: ((owner, _state, operationKey) => ({
      editor,
      operationKey,
      pluginState: pluginsByKey.has(owner)
        ? getPluginStore(editor, owner).get()
        : undefined,
      schema,
    })) as FormatContext,
    state,
  };
}
