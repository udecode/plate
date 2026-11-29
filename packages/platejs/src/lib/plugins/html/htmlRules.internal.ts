import {
  EditorSchemaValidationError,
  schema as schemaDefinition,
  type EditorCoreStateView,
  type InternalEditorSchemaApi,
  type SchemaProperty,
  type SchemaTarget,
} from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import type {
  CompiledPlateModel,
  CompiledModelBinding,
} from '../../../internal/plugin/compilePlateModel';
import type { createPluginFormatOperationContext } from '../../../internal/plugin/pluginFormatOperation';
import {
  getHtmlMappingSchemaFamilies,
  getPluginSchemaFamily,
} from '../../../internal/utils/mergePlugins';
import { decideUrl } from '../../../internal/utils/urlPolicy';
import type { Editor } from '../../editor';
import type {
  AnyBasePlugin,
  ErasedPluginCallable,
  HtmlContentToken,
  HtmlMatcher,
} from '../../plugin';
import { createPluginContext } from '../../plugin/createPluginContext.internal';
import {
  compileMatcher,
  matches,
  normalizeStyleName,
} from './htmlMatcher.internal';
import type { HtmlUnsafeRemoval } from './htmlSafety';
import type {
  HtmlDiagnostic,
  HtmlErrorDiagnostic,
  HtmlModelLocation,
  HtmlSourceLocation,
} from './htmlTypes';

type HtmlRuleDeclaration = Readonly<{
  continuation?: (context: Record<string, unknown>) => unknown;
  createsElement?: true;
  decode: (context: Record<string, unknown>) => unknown;
  decodeOnly?: true;
  encode?: (context: Record<string, unknown>) => unknown;
  match: readonly HtmlMatcher[];
  prepareDocument?: (context: Record<string, unknown>) => void;
  priority?: number;
}>;

export type CompiledHtmlProperty = Readonly<{
  id: string;
  key: string;
  property: SchemaProperty;
}>;

export type CompiledHtmlRule = Readonly<{
  createsElement: boolean;
  declaration: HtmlRuleDeclaration;
  kind: 'element' | 'element-property' | 'mark';
  owner: string;
  plugin: AnyBasePlugin;
  properties: readonly CompiledHtmlProperty[];
  propertyIdsByKey: ReadonlyMap<string, string>;
  rulePriority: number;
  targetType: string | null;
}>;

export type MutableHtmlNode = {
  attributeWrites: Map<string, boolean | number | string | null>;
  children: Array<
    HtmlContentToken | MutableHtmlNode | Readonly<{ text: string }>
  >;
  patchTarget: boolean;
  styleWrites: Map<string, number | string | null>;
  tag: string;
};

type CompiledHtmlMatcherIndex = Readonly<{
  attributes: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  classes: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  styles: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  tags: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
}>;

export type CompiledHtmlSerializerIndex = Readonly<{
  elementPropertiesByType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  elementsByType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  elementWrappersByType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
  marksByParentType: ReadonlyMap<string, readonly CompiledHtmlRule[]>;
}>;

export type CompiledPlateHtmlArtifact = Readonly<{
  editor: Editor;
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>;
  matcherIndex: CompiledHtmlMatcherIndex;
  prepareDocument: readonly CompiledHtmlRule[];
  rules: readonly CompiledHtmlRule[];
  serializerIndex: CompiledHtmlSerializerIndex;
}>;

export type HtmlMappingLoss = Readonly<{
  action: 'dropped' | 'replaced' | 'unwrapped';
  kind: 'attribute' | 'element' | 'style';
  message: string;
  model?: HtmlModelLocation;
  occurrence?: number;
  owner: string;
  removal?: HtmlUnsafeRemoval;
  source?: HtmlSourceLocation;
}>;

export type HtmlUnsafeOutput = HtmlUnsafeRemoval &
  Readonly<{ model: HtmlModelLocation }>;

export type HtmlUnsafeReport = (removal: HtmlUnsafeRemoval) => void;

export type HtmlStateReader = <T>(read: (state: EditorCoreStateView) => T) => T;

export const HTML_FORMAT = 'text/html';

export const HTML_HOST_KEY = 'core:html';

export const HTML_PLUGIN_NAME = 'html';

export const HTML_CONTENT_TOKEN: HtmlContentToken = Object.freeze({
  __htmlContentToken: true,
});

const HTML_RULE_FIELDS = new Set([
  'continuation',
  'createsElement',
  'decode',
  'decodeOnly',
  'encode',
  'match',
  'prepareDocument',
  'priority',
]);

export const HTML_NODE_FIELDS = new Set([
  'attributes',
  'children',
  'patchTarget',
  'style',
  'tag',
]);

export const HTML_PATCH_FIELDS = new Set([
  'attributes',
  'children',
  'style',
  'tag',
]);

export const HTML_WRAPPER_FIELDS = new Set(['attributes', 'style', 'tag']);

export const HTML_VOID_TAGS = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'param',
  'source',
  'track',
  'wbr',
]);

export const HTML_TAG_RE = /^[a-z][a-z0-9-]*$/;

export const HTML_STYLE_NAME_RE =
  /^(?:--[A-Za-z_][A-Za-z0-9_-]*|-?[a-z][a-z0-9-]*)$/;

// A declaration value cannot open another declaration, block or comment, hide
// a function name behind an escape, or load through a function besides url().
const HTML_UNSAFE_STYLE_VALUE_RE =
  /[;{}\\]|\/\*|\*\/|\bimage-set\s*\(|\bsrc\s*\(/i;

const HTML_STYLE_URL_RE = /\burl *\(/gi;

const HTML_UNQUOTED_STYLE_URL_RE = /["'()\s]/;

// Unmapped embedded content is lost even when its fallback children survive.
// A <picture> is only a container: its <img> reports for itself. Mappings that
// decline one instance report their own loss.
export const EMBEDDED_HTML_CONTENT = new Set([
  'audio',
  'canvas',
  'iframe',
  'img',
  'video',
]);

/**
 * The attributes Plate's own HTML mappings write. Parsing reports each one no
 * decoder claims, so HTML moving between editors never drops Plate data
 * silently; other markup, such as `class`, `style` or `id`, belongs to its
 * source. HTML conformance checks this set against what the mappings emit.
 *
 * @internal
 */
export const PLATE_HTML_ATTRIBUTES: ReadonlySet<string> = new Set([
  'data-board',
  'data-board-auto-size',
  'data-board-dash',
  'data-board-end',
  'data-board-fill',
  'data-board-geo',
  'data-board-height',
  'data-board-name',
  'data-board-opacity',
  'data-board-place',
  'data-board-points',
  'data-board-shape-id',
  'data-board-size',
  'data-board-start',
  'data-board-stroke-color',
  'data-board-stroke-width',
  'data-board-text-size',
  'data-board-z-index',
  'data-checked',
  'data-code-trailing-newlines',
  'data-editor-footnote-ref',
  'data-editor-footnote-definition',
  'data-editor-footnote-chrome',
  'data-editor-equation',
  'data-editor-equation-latex',
  'data-editor-media-provider',
  'data-editor-media-source-url',
  'data-editor-media-url',
  'data-editor-media-width',
  'data-editor-mention',
  'data-editor-mention-label',
  'data-editor-mention-ref',
  'data-column',
  'data-column-group',
  'data-column-width',
  'data-editor-natural-height',
  'data-editor-natural-width',
  'data-field-condition',
  'data-field-id',
  'data-field-kind',
  'data-field-label',
  'data-field-max',
  'data-field-min',
  'data-field-name',
  'data-field-options',
  'data-field-required',
  'data-field-role',
  'data-field-value',
  'data-indent',
  'data-language',
  'data-list-id',
  'data-list-levels',
  'data-list-restart',
  'data-list-start',
  'data-list-style',
  'data-list-type',
  'data-locked',
  'data-meta',
]);

export const COMPILED_PLATE_HTML = new WeakMap<
  object,
  CompiledPlateHtmlArtifact
>();

export const COMPILED_PLATE_HTML_BY_SCHEMA = new WeakMap<
  object,
  CompiledPlateHtmlArtifact
>();

export const isContainerElement = (value: unknown): value is HTMLElement =>
  typeof value === 'object' &&
  value !== null &&
  'nodeType' in value &&
  value.nodeType === 1;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

const hasControlCharacter = (value: string) => {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);

    if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) return true;
  }

  return false;
};

// A CSS resource loads automatically, so each `url()` meets the image role.
export const isSafeStyleValue = (value: string) => {
  if (hasControlCharacter(value) || HTML_UNSAFE_STYLE_VALUE_RE.test(value)) {
    return false;
  }
  HTML_STYLE_URL_RE.lastIndex = 0;
  let match = HTML_STYLE_URL_RE.exec(value);

  while (match) {
    let offset = HTML_STYLE_URL_RE.lastIndex;

    while (value[offset] === ' ') offset += 1;
    const quote =
      value[offset] === '"' || value[offset] === "'" ? value[offset] : null;
    let url: string;

    if (quote) {
      const end = value.indexOf(quote, offset + 1);

      if (end === -1) return false;
      url = value.slice(offset + 1, end);
      offset = end + 1;
      while (value[offset] === ' ') offset += 1;
      if (value[offset] !== ')') return false;
    } else {
      const end = value.indexOf(')', offset);

      if (end === -1) return false;
      url = value.slice(offset, end).trim();
      if (HTML_UNQUOTED_STYLE_URL_RE.test(url)) return false;
      offset = end;
    }
    const decision = decideUrl('image', url);

    if (!decision.ok && decision.reason !== 'empty') return false;
    HTML_STYLE_URL_RE.lastIndex = offset + 1;
    match = HTML_STYLE_URL_RE.exec(value);
  }

  return true;
};

export const normalizeAttributeName = (name: string) => name.toLowerCase();

// Mapping-local priority owns HTML precedence; plugin application order does not.
export const compareRules = (left: CompiledHtmlRule, right: CompiledHtmlRule) =>
  right.rulePriority - left.rulePriority ||
  left.owner.localeCompare(right.owner);

const compileProperties = (
  owner: string,
  binding: CompiledModelBinding
): readonly CompiledHtmlProperty[] => {
  const byId = new Map<string, CompiledHtmlProperty>();

  binding.properties.forEach((property) => {
    if (typeof property.key !== 'string') {
      throw new Error(
        `Plate HTML mapping "${owner}" cannot claim prefix schema properties.`
      );
    }
    const { id } = schemaDefinition.handle.property(property);

    byId.set(
      id,
      Object.freeze({
        id,
        key: property.key,
        property,
      })
    );
  });

  return Object.freeze([...byId.values()]);
};

const targetMatchesElementType = (
  model: CompiledPlateModel,
  target: SchemaTarget,
  type: string
): boolean | null => {
  switch (target.kind) {
    case 'type': {
      return target.type === type;
    }
    case 'types': {
      return target.types.includes(type);
    }
    case 'group': {
      return (
        model.contribution.elements?.[type]?.groups?.includes(target.group) ??
        false
      );
    }
    case 'not': {
      const matched = targetMatchesElementType(model, target.target, type);

      return matched === null ? null : !matched;
    }
    case 'and': {
      const results = target.targets.map((child) =>
        targetMatchesElementType(model, child, type)
      );

      if (results.includes(false)) return false;

      return results.every((match) => match === true) ? true : null;
    }
    case 'or': {
      const results = target.targets.map((child) =>
        targetMatchesElementType(model, child, type)
      );

      if (results.includes(true)) return true;

      return results.every((match) => match === false) ? false : null;
    }
    case 'parent':
    case 'root': {
      return null;
    }
  }

  return failInvariant('Unexpected schema target while matching HTML');
};

export const compileRule = (
  editor: Editor,
  model: CompiledPlateModel,
  pluginsByName: ReadonlyMap<string, AnyBasePlugin>,
  ownerPlugin: AnyBasePlugin,
  target: string | null,
  factory: ErasedPluginCallable,
  defaultBlockType: string | null
): CompiledHtmlRule | null => {
  function assertDeclaration(
    value: unknown
  ): asserts value is HtmlRuleDeclaration {
    if (!isRecord(value)) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" callback must return an object.`
      );
    }
    Object.keys(value).forEach((field) => {
      if (!HTML_RULE_FIELDS.has(field)) {
        throw new Error(
          `Plate HTML mapping "${ownerPlugin.name}" has unknown field "${field}".`
        );
      }
    });
    if (!Array.isArray(value.match) || value.match.length === 0) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" match must be a non-empty array.`
      );
    }
    if (typeof value.decode !== 'function') {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" decode must be a function.`
      );
    }
    if (
      value.prepareDocument !== undefined &&
      typeof value.prepareDocument !== 'function'
    ) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" prepareDocument must be a function.`
      );
    }
    if (
      value.priority !== undefined &&
      (typeof value.priority !== 'number' || !Number.isFinite(value.priority))
    ) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" priority must be finite.`
      );
    }
    if (value.createsElement !== undefined && value.createsElement !== true) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" createsElement must be true when present.`
      );
    }
    if (
      value.continuation !== undefined &&
      typeof value.continuation !== 'function'
    ) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" continuation must be a function.`
      );
    }
    if (value.continuation !== undefined && value.createsElement !== true) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" can use continuation only with createsElement: true.`
      );
    }
    if (value.decodeOnly !== undefined && value.decodeOnly !== true) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" decodeOnly must be true when present.`
      );
    }
    if (value.decodeOnly === true) {
      if (value.encode !== undefined) {
        throw new Error(
          `Plate HTML mapping "${ownerPlugin.name}" cannot define encode with decodeOnly.`
        );
      }
    } else if (typeof value.encode !== 'function') {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" must define encode or decodeOnly: true.`
      );
    }
  }

  if (target === ownerPlugin.name) {
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" must use the self overload for its own schema.`
    );
  }
  const targetPlugin = target ? pluginsByName.get(target) : ownerPlugin;

  if (!targetPlugin || targetPlugin.enabled === false) {
    if (target) return null;
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" targets missing or disabled plugin "${target}".`
    );
  }
  const authoredFamilies = getHtmlMappingSchemaFamilies(factory);

  if (
    !authoredFamilies ||
    getPluginSchemaFamily(ownerPlugin) !== authoredFamilies.owner ||
    getPluginSchemaFamily(targetPlugin) !== authoredFamilies.target
  ) {
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" owner or target "${targetPlugin.name}" belongs to a different schema family than its authored descriptor.`
    );
  }
  const binding = model.byName[targetPlugin.name];

  if (!binding) {
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" target "${targetPlugin.name}" has no compiled model binding.`
    );
  }
  const declaration = Reflect.apply(factory, undefined, [
    createPluginContext(editor, ownerPlugin),
  ]);

  assertDeclaration(declaration);
  if (target && declaration.createsElement) {
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" cannot use createsElement for foreign target "${target}".`
    );
  }

  let kind: CompiledHtmlRule['kind'];
  let targetType: string | null = null;
  const ownerBinding = target ? model.byName[ownerPlugin.name] : undefined;
  const ownerProperties =
    ownerBinding && binding.kind === 'element' && binding.elementType
      ? compileProperties(ownerPlugin.name, ownerBinding).filter(
          ({ property }) =>
            property.placement === 'element' &&
            property.target !== undefined &&
            targetMatchesElementType(
              model,
              property.target,
              binding.elementType ??
                failInvariant('Expected value to be defined')
            ) === true
        )
      : [];
  const properties = Object.freeze([
    ...compileProperties(ownerPlugin.name, binding),
    ...ownerProperties,
  ]);

  if (
    binding.kind === 'element' &&
    properties.some(({ property }) => property.placement !== 'element')
  ) {
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" element targets cannot mix element and text property claims.`
    );
  }
  if (binding.kind === 'element') {
    kind = 'element';
    targetType = binding.elementType;
  } else if (
    properties.length > 0 &&
    properties.every(({ property }) => property.placement === 'text')
  ) {
    kind = 'mark';
  } else if (
    properties.length > 0 &&
    properties.every(({ property }) => property.placement === 'element')
  ) {
    kind = 'element-property';
  } else {
    throw new Error(
      `Plate HTML mapping "${ownerPlugin.name}" target "${targetPlugin.name}" must own one element or properties of one placement.`
    );
  }

  if (declaration.createsElement) {
    if (kind !== 'element-property' || target) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" can use createsElement only for self-owned element properties.`
      );
    }
    const targetNames = targetPlugin.targetPlugins.map((primaryTarget) =>
      typeof primaryTarget === 'string' ? primaryTarget : primaryTarget.name
    );
    // Target order is membership, not intent: bare HTML content belongs in the
    // schema's default block, while other targets may require properties the
    // mapping cannot supply.
    const primaryName =
      targetNames.find(
        (name) =>
          defaultBlockType !== null &&
          model.byName[name]?.elementType === defaultBlockType
      ) ?? targetNames[0];
    const primaryPlugin = primaryName
      ? pluginsByName.get(primaryName)
      : undefined;
    const primaryBinding = primaryName ? model.byName[primaryName] : undefined;

    if (
      !primaryName ||
      !primaryPlugin ||
      primaryPlugin.enabled === false ||
      primaryBinding?.kind !== 'element' ||
      !primaryBinding.elementType
    ) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" createsElement requires an installed element target.`
      );
    }
    targetType = primaryBinding.elementType;
    const unsupported = properties.find(
      ({ property }) =>
        property.placement !== 'element' ||
        targetMatchesElementType(
          model,
          property.target,
          targetType ?? failInvariant('Expected value to be defined')
        ) !== true
    );

    if (unsupported) {
      throw new Error(
        `Plate HTML mapping "${ownerPlugin.name}" configured primary "${targetType}" does not satisfy property "${unsupported.key}".`
      );
    }
  }

  return Object.freeze({
    createsElement: declaration.createsElement === true,
    declaration: Object.freeze({
      ...declaration,
      match: Object.freeze(
        declaration.match.map((matcher, index) =>
          compileMatcher(ownerPlugin.name, matcher, index)
        )
      ),
    }),
    kind,
    owner: ownerPlugin.name,
    plugin: ownerPlugin,
    properties,
    propertyIdsByKey: new Map(properties.map(({ id, key }) => [key, id])),
    rulePriority: declaration.priority ?? 0,
    targetType,
  });
};

const ruleMatches = (rule: CompiledHtmlRule, element: HTMLElement) =>
  rule.declaration.match.some((matcher) => matches(element, matcher));

const addRuleBucket = (
  buckets: Map<string, CompiledHtmlRule[]>,
  key: string,
  rule: CompiledHtmlRule
) => {
  const bucket = buckets.get(key) ?? [];

  if (!bucket.includes(rule)) bucket.push(rule);
  buckets.set(key, bucket);
};

const freezeRuleBuckets = (
  buckets: Map<string, CompiledHtmlRule[]>
): ReadonlyMap<string, readonly CompiledHtmlRule[]> =>
  new Map([...buckets].map(([key, rules]) => [key, Object.freeze([...rules])]));

export const compileMatcherIndex = (
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlMatcherIndex => {
  const attributes = new Map<string, CompiledHtmlRule[]>();
  const classes = new Map<string, CompiledHtmlRule[]>();
  const styles = new Map<string, CompiledHtmlRule[]>();
  const tags = new Map<string, CompiledHtmlRule[]>();

  rules.forEach((rule) => {
    rule.declaration.match.forEach((matcher) => {
      const matcherTags =
        typeof matcher.tag === 'string' ? [matcher.tag] : matcher.tag;

      matcherTags?.forEach((tag) => {
        addRuleBucket(tags, tag, rule);
      });
      if (matcher.className) {
        addRuleBucket(classes, matcher.className, rule);
      }
      Object.keys(matcher.attributes ?? {}).forEach((attribute) => {
        addRuleBucket(attributes, attribute, rule);
      });
      Object.keys(matcher.style ?? {}).forEach((style) => {
        addRuleBucket(styles, style, rule);
      });
    });
  });

  return Object.freeze({
    attributes: freezeRuleBuckets(attributes),
    classes: freezeRuleBuckets(classes),
    styles: freezeRuleBuckets(styles),
    tags: freezeRuleBuckets(tags),
  });
};

export const tagClaim = (tag: string) => `tag:${tag}`;

export const styleClaim = (style: string) => `style:${style}`;

const formattingClaimsOf = (rule: CompiledHtmlRule, element: HTMLElement) => {
  let claims: string[] | undefined;

  for (const matcher of rule.declaration.match) {
    if (!matches(element, matcher)) continue;
    claims ??= [];
    if (matcher.tag) claims.push(tagClaim(element.tagName.toLowerCase()));
    for (const style of Object.keys(matcher.style ?? {})) {
      claims.push(styleClaim(normalizeStyleName(style)));
    }
  }

  return claims;
};

export const getMatchedRules = (
  index: CompiledHtmlMatcherIndex,
  element: HTMLElement,
  formattingClaims?: Map<CompiledHtmlRule, readonly string[]>
): readonly CompiledHtmlRule[] => {
  const candidates = new Set<CompiledHtmlRule>();
  const add = (rules: readonly CompiledHtmlRule[] | undefined) => {
    rules?.forEach((rule) => {
      candidates.add(rule);
    });
  };

  add(index.tags.get(element.tagName.toLowerCase()));
  element.getAttributeNames().forEach((attribute) => {
    add(index.attributes.get(attribute.toLowerCase()));
  });
  element.classList.forEach((className) => {
    add(index.classes.get(className));
  });
  for (const style of Array.from(element.style)) {
    add(index.styles.get(normalizeStyleName(style)));
  }

  const sorted = [...candidates].sort(compareRules);

  if (!formattingClaims) {
    return sorted.filter((rule) => ruleMatches(rule, element));
  }

  return sorted.filter((rule) => {
    const claims = formattingClaimsOf(rule, element);

    if (claims) formattingClaims.set(rule, claims);

    return claims !== undefined;
  });
};

const matcherConstraintsOverlap = (left: unknown, right: unknown): boolean => {
  if (left === undefined || right === undefined) return true;
  if (left === true || right === true) return true;
  if (left === '*' || right === '*') return true;

  const rightSet = new Set(right as readonly string[]);

  return (left as readonly string[]).some((value) => rightSet.has(value));
};

const matchersOverlap = (left: HtmlMatcher, right: HtmlMatcher) => {
  if (!matcherConstraintsOverlap(left.tag, right.tag)) return false;

  // Distinct classes can coexist on one element, so they do not prove
  // disjointness.
  for (const [name, leftValue] of Object.entries(left.attributes ?? {})) {
    const rightValue = right.attributes?.[name];

    if (
      rightValue !== undefined &&
      !matcherConstraintsOverlap(leftValue, rightValue)
    ) {
      return false;
    }
  }
  for (const [name, leftValue] of Object.entries(left.style ?? {})) {
    const rightValue = right.style?.[name];

    if (
      rightValue !== undefined &&
      !matcherConstraintsOverlap(leftValue, rightValue)
    ) {
      return false;
    }
  }

  return true;
};

const rulesMayOverlap = (left: CompiledHtmlRule, right: CompiledHtmlRule) =>
  left.declaration.match.some((leftMatcher) =>
    right.declaration.match.some((rightMatcher) =>
      matchersOverlap(leftMatcher, rightMatcher)
    )
  );

export const ruleClaimKeys = (rule: CompiledHtmlRule) => {
  const scope = rule.kind === 'element' ? `@${rule.targetType}` : '';
  const keys = rule.properties.map(({ id }) => `property:${id}${scope}`);

  if (rule.kind === 'element' || rule.createsElement) {
    keys.push(`element:${rule.targetType}`);
  }

  return keys;
};

export const assertStaticConflicts = (rules: readonly CompiledHtmlRule[]) => {
  for (let index = 0; index < rules.length; index++) {
    const left = rules[index];

    for (const right of rules.slice(index + 1)) {
      if (left.rulePriority !== right.rulePriority) {
        continue;
      }
      const decodeClaimsOverlap = rulesMayOverlap(left, right);
      const bothEncode =
        typeof left.declaration.encode === 'function' &&
        typeof right.declaration.encode === 'function';
      const leftElementCandidate =
        left.kind === 'element' || left.createsElement;
      const rightElementCandidate =
        right.kind === 'element' || right.createsElement;

      if (
        decodeClaimsOverlap &&
        leftElementCandidate &&
        rightElementCandidate
      ) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and overlapping element candidates.`
        );
      }
      const rightClaims = new Set(ruleClaimKeys(right));
      const overlap = ruleClaimKeys(left).find((claim) =>
        rightClaims.has(claim)
      );

      if (overlap && decodeClaimsOverlap) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and overlapping "${overlap}" match claims.`
        );
      }
      if (overlap && bothEncode) {
        throw new Error(
          `Plate HTML formats "${left.owner}" and "${right.owner}" have equal priority and competing encode claim "${overlap}".`
        );
      }
      if (
        bothEncode &&
        left.owner === right.owner &&
        left.kind === 'mark' &&
        right.kind === 'mark'
      ) {
        throw new Error(
          `Plate HTML mapping "${left.owner}" has unresolved wrapper ordering; assign distinct rule priorities.`
        );
      }
    }
  }
};

export const compileSerializerIndex = (
  model: CompiledPlateModel,
  rules: readonly CompiledHtmlRule[]
): CompiledHtmlSerializerIndex => {
  const elementTypes = model.bindings.flatMap((binding) =>
    binding.kind === 'element' && binding.elementType
      ? [binding.elementType]
      : []
  );
  const elementsByType = new Map<string, readonly CompiledHtmlRule[]>();
  const elementPropertiesByType = new Map<
    string,
    readonly CompiledHtmlRule[]
  >();
  const elementWrappersByType = new Map<string, readonly CompiledHtmlRule[]>();
  const marksByParentType = new Map<string, readonly CompiledHtmlRule[]>();
  const encodableRules = rules.filter(
    (rule) => typeof rule.declaration.encode === 'function'
  );
  const targetsType = (rule: CompiledHtmlRule, type: string) =>
    rule.properties.some(
      ({ property }) =>
        !property.target ||
        targetMatchesElementType(model, property.target, type) !== false
    );

  elementTypes.forEach((type) => {
    elementsByType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) =>
            (rule.kind === 'element' || rule.createsElement) &&
            rule.targetType === type
        )
      )
    );
    elementPropertiesByType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) =>
            rule.kind === 'element-property' &&
            !rule.createsElement &&
            targetsType(rule, type)
        )
      )
    );
    // A mapping that creates its primary target wraps its other targets.
    elementWrappersByType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) =>
            rule.createsElement &&
            rule.targetType !== type &&
            targetsType(rule, type)
        )
      )
    );
    marksByParentType.set(
      type,
      Object.freeze(
        encodableRules.filter(
          (rule) => rule.kind === 'mark' && targetsType(rule, type)
        )
      )
    );
  });

  return Object.freeze({
    elementPropertiesByType,
    elementsByType,
    elementWrappersByType,
    marksByParentType,
  });
};

const childIndexCache = new WeakMap<Node, number>();

const childIndex = (parent: ParentNode, child: Node) => {
  const known = childIndexCache.get(child);

  if (known !== undefined && parent.childNodes[known] === child) return known;

  let index = 0;

  for (let at = parent.firstChild; at; at = at.nextSibling) {
    childIndexCache.set(at, index);
    index += 1;
  }

  return childIndexCache.get(child) ?? -1;
};

export const htmlTreeLocation = (
  root: Element,
  element: Element
): HtmlSourceLocation => {
  const path: number[] = [];
  let current: Node | null = element;

  while (current && current !== root) {
    const parent: ParentNode | null = current.parentNode;

    if (!parent) break;
    path.unshift(childIndex(parent, current));
    current = parent;
  }

  return Object.freeze({
    kind: 'tree' as const,
    path: Object.freeze(path),
    tag: element.tagName.toLowerCase(),
  });
};

export const htmlMappingDiagnostics = (
  losses: readonly HtmlMappingLoss[],
  phase: 'parse' | 'serialize',
  lossPolicy: 'allow' | 'reject'
): readonly HtmlDiagnostic[] => {
  const seen = new Set<string>();
  const diagnostics: HtmlDiagnostic[] = [];

  losses.forEach(({ occurrence, ...loss }) => {
    const key = JSON.stringify([
      phase,
      loss.owner,
      'html-unsupported-content',
      loss.source ?? null,
      loss.model ?? null,
      loss.action,
      occurrence ?? null,
    ]);

    if (seen.has(key)) return;
    seen.add(key);
    diagnostics.push(
      Object.freeze({
        ...loss,
        code: 'html-unsupported-content' as const,
        impact: 'lossy' as const,
        phase,
        // A lost property warns under every policy; lost elements follow it.
        severity:
          lossPolicy === 'reject' && loss.kind === 'element'
            ? 'error'
            : 'warning',
      })
    );
  });

  return Object.freeze(diagnostics);
};

// A link keeps its label when it loses a destination (`unwrapped`), so that
// loss warns under every policy; other lossy removals follow `lossPolicy`.
export const followsLossPolicy = ({
  action,
  impact,
}: Readonly<{ action: string; impact: string }>) =>
  impact === 'lossy' && action === 'removed';

export const isRejectedRemoval = (
  removal: Readonly<{ action: string; impact: string }>,
  lossPolicy: 'allow' | 'reject'
) => lossPolicy === 'reject' && followsLossPolicy(removal);

export const unsafeContentDiagnostic = (
  removal: HtmlUnsafeRemoval,
  location:
    | Readonly<{ model: HtmlModelLocation }>
    | Readonly<{ source: HtmlSourceLocation }>,
  lossPolicy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const base = {
    ...location,
    action: removal.action,
    code: 'html-unsafe-content' as const,
    impact: removal.impact,
    kind: removal.kind,
    message: removal.message,
  };

  return isRejectedRemoval(removal, lossPolicy)
    ? Object.freeze({ ...base, severity: 'error' as const })
    : Object.freeze({ ...base, severity: 'warning' as const });
};

export const unsafeMappingLoss = (
  root: Element,
  element: Element,
  removal: HtmlUnsafeRemoval
): HtmlMappingLoss =>
  Object.freeze({
    action:
      removal.action === 'unwrapped'
        ? ('unwrapped' as const)
        : ('dropped' as const),
    kind: removal.kind === 'url' ? ('attribute' as const) : removal.kind,
    message: removal.message,
    owner: 'core:html',
    removal,
    source: htmlTreeLocation(root, element),
  });

type HtmlSchemaRepair = ReturnType<
  InternalEditorSchemaApi['fitDocumentWithReport']
>['repairs'][number];

const failedHtml = (
  diagnostic: HtmlErrorDiagnostic,
  diagnostics: readonly HtmlDiagnostic[] = []
) => {
  const ordered = [diagnostic, ...diagnostics];
  const partitioned = [
    ...ordered.filter((item) => item.severity === 'error'),
    ...ordered.filter((item) => item.severity === 'warning'),
  ] as [HtmlErrorDiagnostic, ...HtmlDiagnostic[]];

  return Object.freeze({
    diagnostics: Object.freeze(partitioned),
    ok: false as const,
  });
};

export const failedHtmlDiagnostics = (
  diagnostics: readonly HtmlDiagnostic[]
) => {
  const error = diagnostics.find(
    (diagnostic): diagnostic is HtmlErrorDiagnostic =>
      diagnostic.severity === 'error'
  );

  if (!error) {
    throw new Error('Failed HTML result requires at least one error.');
  }

  return failedHtml(
    error,
    diagnostics.filter((diagnostic) => diagnostic !== error)
  );
};

const schemaDiagnostic = (
  error: EditorSchemaValidationError
): HtmlErrorDiagnostic => {
  const schema = error.diagnostics[0];

  if (!schema) throw error;

  return Object.freeze({
    code: 'html-schema-invalid' as const,
    message: schema.message,
    model: Object.freeze({
      path: schema.path,
      ...(schema.property ? { property: schema.property.key } : {}),
      ...(schema.root === null ? {} : { root: schema.root }),
    }),
    schema,
    severity: 'error' as const,
  });
};

export const schemaFailure = (
  error: unknown,
  diagnostics: readonly HtmlDiagnostic[]
) => {
  if (!(error instanceof EditorSchemaValidationError)) throw error;

  return failedHtmlDiagnostics([...diagnostics, schemaDiagnostic(error)]);
};

const repairAction = (
  code: HtmlSchemaRepair['code']
): 'dropped' | 'replaced' | 'unwrapped' => {
  switch (code) {
    case 'drop-unplaceable-text':
    case 'omit-empty-text-property':
    case 'remove-empty-text':
    case 'remove-noncanonical-child': {
      return 'dropped';
    }
    case 'flatten-block-content': {
      return 'unwrapped';
    }
    default: {
      return 'replaced';
    }
  }
};

const repairLocation = (location: HtmlSchemaRepair['inputs'][number]) =>
  Object.freeze({
    path: location.path,
    ...(location.property ? { property: location.property } : {}),
    root: location.root,
  });

export const repairDiagnostic = (
  repair: HtmlSchemaRepair,
  lossPolicy: 'allow' | 'reject'
): HtmlDiagnostic => {
  const base = {
    action: repairAction(repair.code),
    code: 'html-schema-repair' as const,
    impact: repair.impact,
    inputs: Object.freeze(repair.inputs.map(repairLocation)),
    message: `HTML schema repair "${repair.code}" was ${repair.impact}.`,
    outputs: Object.freeze(repair.outputs.map(repairLocation)),
    owner: repair.owner,
    repair: repair.code,
  };

  return repair.impact === 'lossy' && lossPolicy === 'reject'
    ? Object.freeze({ ...base, severity: 'error' as const })
    : Object.freeze({ ...base, severity: 'warning' as const });
};
