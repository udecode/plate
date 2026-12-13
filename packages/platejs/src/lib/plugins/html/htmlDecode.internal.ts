import { nanoid } from 'nanoid';

import {
  ElementApi,
  reportEditorLifecycleError,
  TextApi,
  type Descendant,
  type EditorCoreStateView,
  type Element as EditorElement,
  type PropertyValueDescriptor,
  type RootKey,
  type Text,
} from '../../../facade';
import { failInvariant } from '../../../internal/failInvariant';
import {
  type createPluginFormatOperationContext,
  isTextBlockElement,
} from '../../../internal/plugin/pluginFormatOperation';
import type { Editor } from '../../editor';
import type {
  HtmlMappingDiagnosticInput,
  HtmlPrepareDiagnosticInput,
} from '../../plugin';
import { isHtmlBlockElement, isHtmlElement } from './htmlDom';
import { withHtmlDocumentQuery } from './htmlMatcher.internal';
import {
  type CompiledHtmlProperty,
  type CompiledHtmlRule,
  type CompiledPlateHtmlArtifact,
  EMBEDDED_HTML_CONTENT,
  HTML_FORMAT,
  type HtmlMappingLoss,
  getMatchedRules,
  htmlTreeLocation,
  isContainerElement,
  isRecord,
  normalizeAttributeName,
} from './htmlRules.internal';
import type { HtmlSourceLocation } from './htmlTypes';
import {
  coalesceAdjacentText,
  fastJsonEqual,
  htmlBrToNewLine,
  htmlTextNodeToString,
  inferWhiteSpaceRule,
} from './htmlWhitespace.internal';

const reportDecodeError = (
  editor: Editor,
  rule: CompiledHtmlRule,
  element: HTMLElement,
  cause: unknown
) => {
  const outerHtml = element.outerHTML.slice(0, 512);

  reportEditorLifecycleError(
    Object.freeze({
      cause: new Error(
        `Plate HTML decode failed for owner "${rule.owner}" at <${element.tagName.toLowerCase()}>: ${outerHtml}`,
        { cause }
      ),
      editor,
      pluginName: 'core:html',
      mimeType: HTML_FORMAT,
      key: `${rule.owner}:html:decode`,
      phase: 'decode' as const,
      source: 'data-transfer-format' as const,
    })
  );
};

type ShallowElementSnapshot = Readonly<{
  attributes: readonly string[] | null;
  children: readonly Node[];
}>;

const shallowElementState = (element: HTMLElement): ShallowElementSnapshot => {
  const attrs = element.attributes;
  const attrLen = attrs.length;
  let attributes: string[] | null = null;

  if (attrLen > 0) {
    attributes = new Array<string>(attrLen * 2);
    for (let i = 0; i < attrLen; i++) {
      const attr = attrs[i];

      attributes[i * 2] = attr.name;
      attributes[i * 2 + 1] = attr.value;
    }
  }

  const { childNodes } = element;
  const childLen = childNodes.length;
  const children = new Array<Node>(childLen);

  for (let i = 0; i < childLen; i++) {
    children[i] = childNodes[i];
  }

  return { attributes, children };
};

const sameShallowElementState = (
  before: ShallowElementSnapshot,
  element: HTMLElement
): boolean => {
  const attrs = element.attributes;
  const attrLen = attrs.length;
  const beforeAttrs = before.attributes;

  if (beforeAttrs === null) {
    if (attrLen !== 0) return false;
  } else {
    if (attrLen * 2 !== beforeAttrs.length) return false;
    for (let i = 0; i < attrLen; i++) {
      const attr = attrs[i];

      if (
        attr.name !== beforeAttrs[i * 2] ||
        attr.value !== beforeAttrs[i * 2 + 1]
      ) {
        return false;
      }
    }
  }

  const { childNodes } = element;
  const beforeChildren = before.children;

  if (childNodes.length !== beforeChildren.length) return false;
  for (let i = 0; i < beforeChildren.length; i++) {
    if (childNodes[i] !== beforeChildren[i]) return false;
  }

  return true;
};

type StagedHtmlClaims = Map<Element, Set<string>>;

const addStagedClaim = (
  claims: StagedHtmlClaims,
  target: Element,
  attribute: string
) => {
  const existing = claims.get(target);

  if (existing) {
    existing.add(attribute);
  } else {
    claims.set(target, new Set([attribute]));
  }
};

const mergeStagedClaims = (
  target: StagedHtmlClaims,
  source: ReadonlyMap<Element, ReadonlySet<string>>
) => {
  for (const [element, attributes] of source) {
    if (attributes.size === 0) continue;
    const claimed = target.get(element) ?? new Set<string>();

    for (const attribute of attributes) claimed.add(attribute);
    target.set(element, claimed);
  }
};

const cloneStagedClaims = (
  source: ReadonlyMap<Element, ReadonlySet<string>>
): StagedHtmlClaims => {
  const copy: StagedHtmlClaims = new Map();

  mergeStagedClaims(copy, source);

  return copy;
};

const runHtmlDecodeCallback = <T>(
  editor: Editor,
  rule: CompiledHtmlRule,
  element: HTMLElement,
  state: EditorCoreStateView,
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>,
  operationKey: object,
  source: () => HtmlSourceLocation,
  onLoss: ((loss: HtmlMappingLoss) => void) | undefined,
  reportErrors: boolean,
  claims: StagedHtmlClaims,
  phase: 'continuation' | 'decode' | 'unwrap',
  invoke: (context: Readonly<Record<string, unknown>>) => unknown,
  normalize: (value: unknown) => T,
  extraContext?: Readonly<Record<string, unknown>>
): T | undefined => {
  try {
    const before = shallowElementState(element);
    let preserved: StagedHtmlClaims | null = null;
    const preserve = (...args: readonly unknown[]) => {
      if (args.length === 0) return;
      const [first, ...rest] = args;
      let target: Element = element;
      let attributes: readonly unknown[] = args;

      if (typeof first !== 'string') {
        if (
          !isContainerElement(first) ||
          (first !== element && !element.contains(first))
        ) {
          throw new Error(
            `Plate HTML mapping "${rule.owner}" ${phase} preserve target must be the matched element or one of its descendants.`
          );
        }
        target = first;
        attributes = rest;
      }
      for (const attribute of attributes) {
        if (typeof attribute !== 'string') {
          throw new Error(
            `Plate HTML mapping "${rule.owner}" ${phase} preserve attribute name must be a string.`
          );
        }
        preserved ??= new Map();
        addStagedClaim(preserved, target, normalizeAttributeName(attribute));
      }
    };
    const report = (diagnostic: HtmlMappingDiagnosticInput) => {
      if (!onLoss) {
        throw new Error(
          `Plate HTML format "${rule.owner}" reported unsupported content without a diagnostic collector.`
        );
      }
      onLoss(
        Object.freeze({
          ...diagnostic,
          owner: rule.owner,
          source: source(),
        })
      );
    };
    const result = invoke(
      Object.freeze({
        ...getFormatContext(rule.owner, state, operationKey),
        ...extraContext,
        element,
        preserve,
        report,
      })
    );

    if (!sameShallowElementState(before, element)) {
      throw new Error(
        `Plate HTML mapping "${rule.owner}" ${phase} must not mutate its element.`
      );
    }
    if (result === undefined) return undefined;
    const normalized = normalize(result);

    if (preserved) {
      mergeStagedClaims(claims, preserved);
    }

    return normalized;
  } catch (error) {
    if (!reportErrors) throw error;

    reportDecodeError(editor, rule, element, error);
  }

  return undefined;
};

/**
 * Run one decoder. The attributes it claims with `preserve` join `claims` only
 * when it returns a result.
 */
const invokeDecode = <T>(
  editor: Editor,
  rule: CompiledHtmlRule,
  element: HTMLElement,
  state: EditorCoreStateView,
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>,
  operationKey: object,
  source: () => HtmlSourceLocation,
  onLoss: ((loss: HtmlMappingLoss) => void) | undefined,
  normalize: (value: unknown) => T,
  reportErrors: boolean,
  claims: StagedHtmlClaims
): T | undefined =>
  runHtmlDecodeCallback(
    editor,
    rule,
    element,
    state,
    getFormatContext,
    operationKey,
    source,
    onLoss,
    reportErrors,
    claims,
    'decode',
    (context) => rule.declaration.decode(context),
    normalize
  );

const invokeContinuation = (
  editor: Editor,
  rule: CompiledHtmlRule,
  element: HTMLElement,
  block: Readonly<EditorElement>,
  properties: Readonly<Record<string, unknown>>,
  state: EditorCoreStateView,
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>,
  operationKey: object,
  source: () => HtmlSourceLocation,
  onLoss: ((loss: HtmlMappingLoss) => void) | undefined,
  reportErrors: boolean,
  claims: StagedHtmlClaims
): Readonly<Record<string, unknown>> | undefined => {
  const { continuation } = rule.declaration;

  if (!continuation) return undefined;

  return runHtmlDecodeCallback(
    editor,
    rule,
    element,
    state,
    getFormatContext,
    operationKey,
    source,
    onLoss,
    reportErrors,
    claims,
    'continuation',
    (context) => continuation(context),
    (value) => {
      if (!isRecord(value)) {
        throw new Error(
          `Plate HTML mapping "${rule.owner}" continuation must return an object.`
        );
      }

      return value;
    },
    {
      block: Object.freeze({ ...block }),
      properties: Object.freeze({ ...properties }),
    }
  );
};

const invokeUnwrap = (
  editor: Editor,
  rule: CompiledHtmlRule,
  element: HTMLElement,
  block: Readonly<EditorElement>,
  properties: Readonly<Record<string, unknown>>,
  state: EditorCoreStateView,
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>,
  operationKey: object,
  source: () => HtmlSourceLocation,
  onLoss: ((loss: HtmlMappingLoss) => void) | undefined,
  reportErrors: boolean,
  claims: StagedHtmlClaims
): Readonly<Record<string, unknown>> | undefined => {
  const { unwrap } = rule.declaration;

  if (!unwrap) return undefined;

  return runHtmlDecodeCallback(
    editor,
    rule,
    element,
    state,
    getFormatContext,
    operationKey,
    source,
    onLoss,
    reportErrors,
    claims,
    'unwrap',
    (context) => unwrap(context),
    (value) => {
      if (!isRecord(value)) {
        throw new Error(
          `Plate HTML mapping "${rule.owner}" unwrap must return an object.`
        );
      }

      return value;
    },
    {
      block: Object.freeze({ ...block }),
      properties: Object.freeze({ ...properties }),
    }
  );
};

const elementValuesFromDecode = (
  rule: CompiledHtmlRule,
  value: unknown
): Record<string, unknown> => {
  if (!isRecord(value)) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" element decode must return an object.`
    );
  }
  const fields = new Set([
    'children',
    'contentRoots',
    ...rule.properties.map(({ key }) => key),
  ]);
  const unknownField = Object.keys(value).find((field) => !fields.has(field));

  if (unknownField) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" element decode returned unowned field "${unknownField}".`
    );
  }
  if (Object.hasOwn(value, 'children') && !Array.isArray(value.children)) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" element decode children must be an array.`
    );
  }
  if (
    Object.hasOwn(value, 'contentRoots') &&
    (!isRecord(value.contentRoots) ||
      !Object.values(value.contentRoots).every(isContainerElement))
  ) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" element decode contentRoots must map slots to elements.`
    );
  }
  rule.properties.forEach((property) => {
    if (
      Object.hasOwn(value, property.key) &&
      !isValidPropertyValue(property, value[property.key])
    ) {
      throw new Error(
        `Plate HTML mapping "${rule.owner}" returned invalid property "${property.key}".`
      );
    }
  });

  return value;
};

const validateExplicitDecodedChildren = (
  rule: CompiledHtmlRule,
  value: Record<string, unknown>,
  state: EditorCoreStateView
) => {
  const declared = state.schema.element(
    rule.targetType ?? failInvariant('Expected value to be defined')
  )?.contentRoots;
  const undeclared = Object.keys(
    isRecord(value.contentRoots) ? value.contentRoots : {}
  ).find((slot) => !declared || !Object.hasOwn(declared, slot));

  if (undeclared !== undefined) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" decoded content root slot "${undeclared}", which "${rule.targetType}" does not declare.`
    );
  }
  if (!Object.hasOwn(value, 'children')) return value;
  const children = value.children as Descendant[];
  const properties = Object.fromEntries(
    rule.properties.flatMap(({ key }) =>
      Object.hasOwn(value, key) ? [[key, value[key]] as const] : []
    )
  );
  const parent = state.schema.create(
    rule.targetType ?? failInvariant('Expected value to be defined'),
    properties
  );
  try {
    state.schema.assertFragment([{ ...parent, children }]);
  } catch {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" returned children outside target "${rule.targetType}" schema.`
    );
  }

  return value;
};

const isJsonValue = (value: unknown): boolean => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) return value.every(isJsonValue);
  if (!isRecord(value)) return false;

  return Object.values(value).every(isJsonValue);
};

const isValidPropertyValue = (
  property: CompiledHtmlProperty,
  value: unknown
): boolean => {
  const descriptor = property.property.value;
  let valid: boolean;

  switch (descriptor.kind) {
    case 'boolean': {
      valid = typeof value === 'boolean';
      break;
    }
    case 'enum': {
      valid =
        typeof value === 'string' &&
        (
          descriptor as typeof descriptor & {
            values: readonly string[];
          }
        ).values.includes(value);
      break;
    }
    case 'counter': {
      valid = typeof value === 'number' && Number.isSafeInteger(value);
      break;
    }
    case 'json': {
      valid = isJsonValue(value);
      break;
    }
    case 'number': {
      valid = typeof value === 'number' && Number.isFinite(value);
      break;
    }
    case 'set': {
      const itemDescriptor = (
        descriptor as typeof descriptor & {
          item: PropertyValueDescriptor;
        }
      ).item;

      valid =
        Array.isArray(value) &&
        value.every((item) =>
          isValidPropertyValue(
            {
              ...property,
              property: {
                ...property.property,
                value: itemDescriptor,
              },
            },
            item
          )
        );
      break;
    }
    case 'string': {
      valid = typeof value === 'string';
      break;
    }
  }
  if (!valid || !descriptor.validate) return valid;

  try {
    return descriptor.validate(value);
  } catch {
    return false;
  }
};

const propertyValuesFromDecode = (rule: CompiledHtmlRule, value: unknown) => {
  if (rule.properties.length === 1) {
    if (!isValidPropertyValue(rule.properties[0], value)) {
      throw new Error(
        `Plate HTML mapping "${rule.owner}" returned invalid property "${rule.properties[0].key}".`
      );
    }

    return new Map([[rule.properties[0].key, value]]);
  }
  if (!isRecord(value)) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" multi-property decode must return an object.`
    );
  }
  const fields = new Set(rule.properties.map(({ key }) => key));
  const unknownField = Object.keys(value).find((field) => !fields.has(field));

  if (unknownField) {
    throw new Error(
      `Plate HTML mapping "${rule.owner}" multi-property decode returned unowned field "${unknownField}".`
    );
  }
  rule.properties.forEach((property) => {
    if (
      Object.hasOwn(value, property.key) &&
      !isValidPropertyValue(property, value[property.key])
    ) {
      throw new Error(
        `Plate HTML mapping "${rule.owner}" returned invalid property "${property.key}".`
      );
    }
  });

  return new Map(
    rule.properties.flatMap(({ key }) =>
      Object.hasOwn(value, key) ? [[key, value[key]] as const] : []
    )
  );
};

const propertyAppliesToType = (
  property: CompiledHtmlProperty,
  state: EditorCoreStateView,
  type: string | null
) =>
  state.schema.property({
    key: property.key,
    placement: property.property.placement,
    ...(type ? { type } : {}),
  })?.id === property.id;

type DecodedHtmlProperty = Readonly<{
  property: CompiledHtmlProperty;
  value: unknown;
}>;

const getDefaultRootType = (state: EditorCoreStateView) => {
  const fallback = state.schema.createDefaultChild({ at: [0] });

  return ElementApi.isElement(fallback) ? fallback.type : null;
};

const descendantsHaveApplicableText = (
  descendants: readonly Descendant[],
  properties: readonly CompiledHtmlProperty[],
  state: EditorCoreStateView,
  parentType: string | null
): boolean =>
  descendants.some((node) => {
    if (TextApi.isText(node)) {
      return properties.some((property) =>
        propertyAppliesToType(property, state, parentType)
      );
    }
    if (!ElementApi.isElement(node)) return false;

    return descendantsHaveApplicableText(
      node.children,
      properties,
      state,
      node.type
    );
  });

const applyTextProperties = (
  descendants: readonly Descendant[],
  properties: ReadonlyMap<string, DecodedHtmlProperty>,
  state: EditorCoreStateView,
  parentType: string | null,
  onClone?: (from: EditorElement, to: EditorElement) => void,
  onTextClone?: (from: Text, to: Text) => void
): Descendant[] =>
  descendants.map((node) => {
    if (TextApi.isText(node)) {
      const applicable = [...properties.values()].flatMap(
        ({ property, value }) =>
          propertyAppliesToType(property, state, parentType) &&
          !Object.hasOwn(node, property.key)
            ? [[property.key, value] as const]
            : []
      );

      if (applicable.length === 0) return node;
      const clonedText = { ...node, ...Object.fromEntries(applicable) };

      onTextClone?.(node, clonedText);

      return clonedText;
    }
    if (!ElementApi.isElement(node)) return node;

    const cloned: EditorElement = {
      ...node,
      children: applyTextProperties(
        node.children,
        properties,
        state,
        node.type,
        onClone,
        onTextClone
      ),
    };

    onClone?.(node, cloned);

    return cloned;
  });

const isInlineDescendant = (node: Descendant, state: EditorCoreStateView) => {
  if (TextApi.isText(node)) return true;
  if (!ElementApi.isElement(node)) return false;

  return state.schema.element(node.type)?.behavior.inline === true;
};

const shouldBrBecomeEmptyParagraph = (node: HTMLElement) => {
  if (node.nodeName !== 'BR') return false;
  if ((node as HTMLBRElement).className === 'Apple-interchange-newline') {
    return false;
  }
  const parent = node.parentElement;

  if (!parent || parent.tagName === 'P' || parent.tagName === 'SPAN') {
    return false;
  }
  let sibling: Node | null = node.previousSibling;

  while (sibling) {
    if (sibling.nodeType === 3 && sibling.textContent?.trim()) {
      return false;
    }
    sibling = sibling.previousSibling;
  }
  sibling = node.nextSibling;
  while (sibling) {
    if (sibling.nodeType === 3 && sibling.textContent?.trim()) {
      return false;
    }
    sibling = sibling.nextSibling;
  }

  return true;
};

type HtmlDecodeOperation = Readonly<{
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>;
  onLoss?: (loss: HtmlMappingLoss) => void;
  operationKey: object;
  reportMappingErrors?: boolean;
}>;

type HtmlDecodedContent = Readonly<{
  children: readonly Descendant[];
  hasExplicitForeignChildren: boolean;
  roots: Readonly<Record<RootKey, readonly Descendant[]>>;
}>;

const COLLAPSIBLE_SPACE_RE = /^[ \t\r\f]+$/;

const LEADING_COLLAPSIBLE_SPACE_RE = /^[ \t\r\f]+/;

const createHtmlDocumentQuery = (
  artifact: CompiledPlateHtmlArtifact,
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>,
  state: EditorCoreStateView,
  operationKey: object
) => {
  const ruleOwners = new Set(artifact.rules.map((rule) => rule.owner));
  const boundaryCache = new WeakMap<Element, boolean>();
  const noop = () => undefined;

  return {
    getPluginState: (pluginName: string) => {
      if (!ruleOwners.has(pluginName)) return undefined;
      const context = getFormatContext(pluginName, state, operationKey);

      return isRecord(context.pluginState) ? context.pluginState : undefined;
    },
    isContainerBoundary: (element: Element) => {
      const cached = boundaryCache.get(element);

      if (cached !== undefined) return cached;
      if (
        element.tagName === 'BLOCKQUOTE' ||
        element.tagName === 'TD' ||
        element.tagName === 'TH'
      ) {
        boundaryCache.set(element, true);

        return true;
      }

      const matched = getMatchedRules(
        artifact.matcherIndex,
        element as HTMLElement
      ).filter(
        (rule) =>
          rule.kind === 'element' && !rule.createsElement && rule.targetType
      );
      let isBoundary = false;

      for (const rule of matched) {
        if (!rule.targetType) continue;
        const elementSchema = state.schema.element(rule.targetType);

        if (!elementSchema || elementSchema.behavior?.inline) continue;
        const allowsBlocks =
          Object.keys(elementSchema.contentRoots ?? {}).length > 0 ||
          (!elementSchema.behavior?.void &&
            (elementSchema.content?.allowedElementTypes.some(
              (childType) =>
                state.schema.element(childType)?.behavior?.inline !== true
            ) ??
              false));

        if (!allowsBlocks) continue;
        try {
          const decoded = rule.declaration.decode(
            Object.freeze({
              ...getFormatContext(rule.owner, state, operationKey),
              element: element as HTMLElement,
              preserve: noop,
              report: noop,
            })
          );

          if (decoded !== undefined) {
            isBoundary = true;
            break;
          }
        } catch {
          // A declining or throwing decoder does not claim a container boundary.
        }
      }
      boundaryCache.set(element, isBoundary);

      return isBoundary;
    },
    isMappedBlock: (element: Element) =>
      getMatchedRules(artifact.matcherIndex, element as HTMLElement).some(
        (rule) =>
          rule.kind === 'element' &&
          !rule.createsElement &&
          typeof rule.targetType === 'string' &&
          state.schema.element(rule.targetType)?.behavior?.inline !== true
      ),
  };
};

export const decodeCompiledHtml = (
  editor: Editor,
  root: HTMLElement,
  artifact: CompiledPlateHtmlArtifact,
  state: EditorCoreStateView,
  operation: HtmlDecodeOperation
): HtmlDecodedContent =>
  withHtmlDocumentQuery(
    root.ownerDocument,
    createHtmlDocumentQuery(
      artifact,
      operation.getFormatContext,
      state,
      operation.operationKey
    ),
    () => {
      const reportMappingErrors = operation.reportMappingErrors ?? true;
      let hasExplicitForeignChildren = false;
      const roots: Record<RootKey, Descendant[]> = {};
      const contentRootContainers = new Set<Node>();
      // Attributes each source element's kept results represent.
      const claimedAttributes: StagedHtmlClaims = new Map();
      const claim = (claims: ReadonlyMap<Element, ReadonlySet<string>>) => {
        mergeStagedClaims(claimedAttributes, claims);
      };
      // A lost element reports once; its attributes are lost with it.
      const lostElements = new Set<Element>();
      const ownedByCreatesElement = new WeakMap<
        EditorElement,
        CompiledHtmlRule
      >();
      const blockOriginElement = new WeakMap<EditorElement, HTMLElement>();
      const preservedWhiteSpaceText = new WeakSet<Text>();
      const propagateBlockTracking = (
        from: EditorElement,
        to: EditorElement
      ) => {
        const owner = ownedByCreatesElement.get(from);

        if (owner) ownedByCreatesElement.set(to, owner);
        const origin = blockOriginElement.get(from);

        if (origin) blockOriginElement.set(to, origin);
      };
      const propagateTextTracking = (from: Text, to: Text) => {
        if (preservedWhiteSpaceText.has(from)) preservedWhiteSpaceText.add(to);
      };
      let defaultRootChildTypeResolved = false;
      let cachedDefaultRootChildType: string | null = null;
      const getFallbackRootElementType = (): string | null => {
        if (!defaultRootChildTypeResolved) {
          defaultRootChildTypeResolved = true;
          const fallback = state.schema.createDefaultChild({ at: [0] });

          cachedDefaultRootChildType = ElementApi.isElement(fallback)
            ? fallback.type
            : null;
        }

        return cachedDefaultRootChildType;
      };
      const tryCreateElement = (
        type: string,
        props?: Readonly<Record<string, unknown>>
      ): EditorElement | null => {
        try {
          return state.schema.create(type, props);
        } catch {
          return null;
        }
      };
      let nextInheritedLossOccurrence = 0;
      const lossAt = (element: Element) =>
        operation.onLoss &&
        ((loss: HtmlMappingLoss) => {
          if (loss.kind === 'element') lostElements.add(element);
          operation.onLoss?.(loss);
        });
      const isEmbeddedContent = (_element: Element, tag: string) =>
        EMBEDDED_HTML_CONTENT.has(tag);
      const decodeElementProperties = (
        element: HTMLElement,
        matched: readonly CompiledHtmlRule[],
        targetType: string,
        source: () => HtmlSourceLocation,
        initial: Readonly<Record<string, unknown>>,
        claims: StagedHtmlClaims
      ) => {
        let properties: Record<string, unknown> | null = null;

        for (const rule of matched) {
          if (rule.kind !== 'element-property' || rule.createsElement) continue;
          const currentProps = properties ?? initial;
          const hasUnresolvedApplicableProperty = rule.properties.some(
            (property) =>
              propertyAppliesToType(property, state, targetType) &&
              !Object.hasOwn(currentProps, property.key)
          );

          if (!hasUnresolvedApplicableProperty) continue;
          const ruleClaims: StagedHtmlClaims = new Map();
          const decoded = invokeDecode(
            editor,
            rule,
            element,
            state,
            operation.getFormatContext,
            operation.operationKey,
            source,
            lossAt(element),
            (value) => propertyValuesFromDecode(rule, value),
            reportMappingErrors,
            ruleClaims
          );

          if (decoded === undefined) continue;
          let applied = false;

          for (const [key, value] of decoded) {
            const property =
              rule.properties.find((candidate) => candidate.key === key) ??
              failInvariant('Expected value to be defined');

            if (
              propertyAppliesToType(property, state, targetType) &&
              !Object.hasOwn(properties ?? initial, key)
            ) {
              properties ??= { ...initial };
              properties[key] = value;
              applied = true;
            }
          }
          if (applied) {
            mergeStagedClaims(claims, ruleClaims);
          }
        }

        return properties ?? initial;
      };
      const decodeChildren = (
        parent: HTMLElement,
        parentType: string | null,
        preservesWhiteSpace: boolean
      ): Descendant[] => {
        if (contentRootContainers.has(parent)) return [];
        const result: Descendant[] = [];
        for (let child = parent.firstChild; child; child = child.nextSibling) {
          if (contentRootContainers.has(child)) continue;
          const decoded = decodeNode(child, parentType, preservesWhiteSpace);

          if (isHtmlElement(child)) {
            for (const item of decoded) {
              if (ElementApi.isElement(item) && !blockOriginElement.has(item)) {
                blockOriginElement.set(item, child as HTMLElement);
              }
            }
          }
          for (const item of decoded) {
            result.push(item);
          }
        }

        return result;
      };
      const decodeContentRoots = (
        type: string,
        decoded: Readonly<Record<string, unknown>>,
        preservesWhiteSpace: boolean
      ) => {
        const declared = Object.keys(
          state.schema.element(type)?.contentRoots ?? {}
        );

        if (declared.length === 0) return undefined;
        const containersBySlot = isRecord(decoded.contentRoots)
          ? decoded.contentRoots
          : {};

        return Object.fromEntries(
          declared.map((slot) => {
            const container = containersBySlot[slot];
            const name = `${type}:${nanoid()}`;

            roots[name] = isContainerElement(container)
              ? Array.from(container.childNodes).flatMap((child) =>
                  decodeNode(child, null, preservesWhiteSpace)
                )
              : [];

            return [slot, name];
          })
        );
      };

      const decodeNode = (
        node: ChildNode,
        parentType: string | null,
        parentPreservesWhiteSpace = false
      ): Descendant[] => {
        const text = htmlTextNodeToString(node);

        if (text !== undefined) {
          if (!text) return [];
          const leaf: Text = { text };

          if (parentPreservesWhiteSpace) preservedWhiteSpaceText.add(leaf);

          return [leaf];
        }
        if (!isHtmlElement(node)) return [];
        const element = node as HTMLElement;
        const ownWhiteSpaceRule = inferWhiteSpaceRule(element);
        const preservesWhiteSpace = ownWhiteSpaceRule
          ? ownWhiteSpaceRule === 'pre'
          : parentPreservesWhiteSpace;

        if (element.hasAttribute('data-editor-spacer')) return [];
        if (shouldBrBecomeEmptyParagraph(element)) {
          const fallback = state.schema.createDefaultChild({ at: [0] });

          return ElementApi.isElement(fallback) ? [fallback] : [];
        }
        if (
          node.nodeName === 'BR' &&
          (node as HTMLBRElement).className === 'Apple-interchange-newline'
        ) {
          return [];
        }
        const breakLine = htmlBrToNewLine(node);

        if (breakLine) return [{ text: breakLine }];

        const matched = getMatchedRules(artifact.matcherIndex, element);
        let location: HtmlSourceLocation | undefined;
        // A tree path costs a sibling scan, so only a reported element pays it.
        const source = () => (location ??= htmlTreeLocation(root, element));
        let hasElementRules = false;
        let hasMarkRules = false;
        let hasElementPropertyRules = false;

        for (const rule of matched) {
          if (rule.kind === 'element' || rule.createsElement) {
            hasElementRules = true;
          } else if (rule.kind === 'mark') {
            hasMarkRules = true;
          } else if (rule.kind === 'element-property') {
            hasElementPropertyRules = true;
          }
        }

        let structural:
          | Readonly<{
              claims: ReadonlyMap<Element, ReadonlySet<string>>;
              result: Record<string, unknown>;
              rule: CompiledHtmlRule;
            }>
          | undefined;

        if (hasElementRules) {
          for (const rule of matched) {
            if (rule.kind !== 'element' && !rule.createsElement) continue;
            if (
              rule.createsElement &&
              !rule.properties.some((property) =>
                propertyAppliesToType(property, state, rule.targetType)
              )
            ) {
              continue;
            }
            const claims: StagedHtmlClaims = new Map();
            const result = invokeDecode(
              editor,
              rule,
              element,
              state,
              operation.getFormatContext,
              operation.operationKey,
              source,
              lossAt(element),
              (value) =>
                validateExplicitDecodedChildren(
                  rule,
                  elementValuesFromDecode(rule, value),
                  state
                ),
              reportMappingErrors,
              claims
            );

            if (result === undefined) continue;
            if (isRecord(result.contentRoots)) {
              for (const container of Object.values(result.contentRoots)) {
                if (isContainerElement(container)) {
                  contentRootContainers.add(container);
                }
              }
            }
            structural = { claims, result, rule };
            break;
          }
        }

        if (!structural && element.tagName.toLowerCase() === 'math') {
          lossAt(element)?.(
            Object.freeze({
              action: 'dropped' as const,
              kind: 'element' as const,
              message: 'Plate HTML decode has no mapping for <math>.',
              owner: 'core:html',
              source: source(),
            })
          );

          return [];
        }

        const fallbackType = getFallbackRootElementType();
        const isDefinitionListBlock =
          element.tagName === 'DL' ||
          element.tagName === 'DT' ||
          element.tagName === 'DD';
        const canWrapFallbackInParent =
          fallbackType !== null &&
          (parentType === null ||
            (isDefinitionListBlock &&
              !state.schema.element(parentType)?.behavior?.void &&
              state.schema.allowsElementType(parentType, fallbackType)));
        const fallbackRootType =
          !structural && isHtmlBlockElement(element) && canWrapFallbackInParent
            ? fallbackType
            : null;
        const createdType =
          structural?.rule.targetType ?? fallbackRootType ?? parentType;
        const childParentType = structural?.rule.createsElement
          ? null
          : (structural?.rule.targetType ?? parentType);
        const hasExplicitChildren =
          structural !== undefined &&
          Object.hasOwn(structural.result, 'children');

        if (hasExplicitChildren) {
          hasExplicitForeignChildren = true;
        }
        const decodedChildren = hasExplicitChildren
          ? (structural?.result.children as Descendant[])
          : decodeChildren(element, childParentType, preservesWhiteSpace);
        const hasDecodedChildren =
          hasExplicitChildren || decodedChildren.length > 0;
        let markValues: Map<string, DecodedHtmlProperty> | null = null;

        if (hasMarkRules) {
          const propertyParentType = createdType ?? getDefaultRootType(state);

          for (const rule of matched) {
            if (rule.kind !== 'mark') continue;
            const existingMarks = markValues;
            const unresolvedProperties = existingMarks
              ? rule.properties.filter(
                  (property) => !existingMarks.has(property.id)
                )
              : rule.properties;

            if (
              !descendantsHaveApplicableText(
                decodedChildren,
                unresolvedProperties,
                state,
                propertyParentType
              )
            ) {
              continue;
            }
            const ruleClaims: StagedHtmlClaims = new Map();
            const decoded = invokeDecode(
              editor,
              rule,
              element,
              state,
              operation.getFormatContext,
              operation.operationKey,
              source,
              lossAt(element),
              (value) => propertyValuesFromDecode(rule, value),
              reportMappingErrors,
              ruleClaims
            );

            if (decoded === undefined) continue;
            let applied = false;

            for (const [key, value] of decoded) {
              const property =
                rule.properties.find((candidate) => candidate.key === key) ??
                failInvariant('Expected value to be defined');

              markValues ??= new Map();
              if (!markValues.has(property.id)) {
                markValues.set(property.id, Object.freeze({ property, value }));
                applied = true;
              }
            }
            if (applied) {
              claim(ruleClaims);
            }
          }
        }
        const markedChildren =
          markValues && markValues.size > 0
            ? applyTextProperties(
                decodedChildren,
                markValues,
                state,
                createdType ?? getDefaultRootType(state),
                propagateBlockTracking,
                propagateTextTracking
              )
            : decodedChildren;

        const initialProperties: Record<string, unknown> = {};

        if (structural && structural.rule.properties.length > 0) {
          for (const property of structural.rule.properties) {
            if (
              propertyAppliesToType(
                property,
                state,
                structural.rule.targetType
              ) &&
              Object.hasOwn(structural.result, property.key)
            ) {
              initialProperties[property.key] = structural.result[property.key];
            }
          }
        }
        let propertyClaims: StagedHtmlClaims | null = null;
        const properties =
          createdType && hasElementPropertyRules
            ? decodeElementProperties(
                element,
                matched,
                createdType,
                source,
                initialProperties,
                (propertyClaims = new Map())
              )
            : initialProperties;

        if (!structural) {
          const tag = element.tagName.toLowerCase();

          if (!hasElementRules && isEmbeddedContent(element, tag)) {
            lossAt(element)?.(
              Object.freeze({
                action:
                  markedChildren.length === 0
                    ? ('dropped' as const)
                    : ('replaced' as const),
                kind: 'element' as const,
                message:
                  markedChildren.length === 0
                    ? `Plate HTML decode has no mapping for <${tag}>.`
                    : `Plate HTML decode has no mapping for <${tag}>; kept its fallback content.`,
                owner: 'core:html',
                source: source(),
              })
            );

            if (markedChildren.length === 0) return [];
          }
          if (markedChildren.length === 0 && isHtmlBlockElement(element)) {
            return [];
          }
          if (
            fallbackRootType &&
            markedChildren.every((child) => isInlineDescendant(child, state))
          ) {
            const createdElement = state.schema.create(
              fallbackRootType,
              properties
            );

            if (propertyClaims) claim(propertyClaims);

            return [
              {
                ...createdElement,
                ...properties,
                children: [...markedChildren],
              },
            ];
          }

          return markedChildren;
        }

        const structuralType =
          structural.rule.targetType ??
          failInvariant('Expected value to be defined');

        if (structural.rule.createsElement && !hasExplicitChildren) {
          const defaultBlockType = getDefaultRootType(state);
          const hasBlockChildren = markedChildren.some(
            (child) =>
              ElementApi.isElement(child) && !isInlineDescendant(child, state)
          );
          const isCollapsibleSpaceLeaf = (child: Descendant) =>
            TextApi.isText(child) &&
            !preservedWhiteSpaceText.has(child) &&
            COLLAPSIBLE_SPACE_RE.test(child.text);
          const blocks: EditorElement[] = [];
          let inlineRun: Descendant[] = [];
          const flushInlineRun = (followedByBlock: boolean) => {
            if (inlineRun.length === 0) return;
            if (!preservesWhiteSpace && hasBlockChildren) {
              if (inlineRun.every(isCollapsibleSpaceLeaf)) {
                inlineRun = [];

                return;
              }
              if (blocks.length > 0) {
                while (
                  inlineRun.length > 0 &&
                  isCollapsibleSpaceLeaf(inlineRun[0])
                ) {
                  inlineRun.shift();
                }
                const first = inlineRun[0];

                if (
                  TextApi.isText(first) &&
                  !preservedWhiteSpaceText.has(first) &&
                  LEADING_COLLAPSIBLE_SPACE_RE.test(first.text)
                ) {
                  inlineRun[0] = {
                    ...first,
                    text: first.text.replace(LEADING_COLLAPSIBLE_SPACE_RE, ''),
                  };
                }
              }
              if (followedByBlock) {
                while (inlineRun.length > 0) {
                  const last = inlineRun.at(-1);

                  if (last && isCollapsibleSpaceLeaf(last)) {
                    inlineRun.pop();
                  } else {
                    break;
                  }
                }
              }
              if (inlineRun.length === 0) return;
            }
            const runElement =
              (blocks.length === 0 ? tryCreateElement(structuralType) : null) ??
              state.schema.create(defaultBlockType ?? structuralType);

            blocks.push({ ...runElement, children: [...inlineRun] });
            inlineRun = [];
          };

          for (const child of markedChildren) {
            if (isInlineDescendant(child, state)) {
              inlineRun.push(child);
            } else if (ElementApi.isElement(child)) {
              flushInlineRun(true);
              blocks.push(child);
            }
          }
          flushInlineRun(false);

          const carried = structural.rule.properties.filter(({ key }) =>
            Object.hasOwn(structural.result, key)
          );
          const ownedKeys = new Set(
            structural.rule.properties.map(({ key }) => key)
          );
          const childRoots = decodeContentRoots(
            structuralType,
            structural.result,
            preservesWhiteSpace
          );
          let head: EditorElement;
          let tail: readonly EditorElement[];
          let headProperties: Readonly<Record<string, unknown>> = properties;

          if (
            blocks.length === 0 ||
            ownedByCreatesElement.get(blocks[0]) === structural.rule
          ) {
            const emptyHead =
              tryCreateElement(structuralType, properties) ??
              state.schema.create(defaultBlockType ?? structuralType);

            if (emptyHead.type === structuralType) {
              claim(structural.claims);
              if (propertyClaims) claim(propertyClaims);
              head = {
                ...emptyHead,
                ...properties,
                ...(childRoots ? { childRoots } : {}),
              };
            } else {
              lossAt(element)?.(
                Object.freeze({
                  action: 'unwrapped' as const,
                  kind: 'element' as const,
                  message: `Plate HTML mapping "${structural.rule.owner}" unwrapped <${element.tagName.toLowerCase()}>: "${structuralType}" requires additional properties.`,
                  owner: structural.rule.owner,
                  source: source(),
                })
              );
              head = emptyHead;
            }
            tail = blocks;
          } else {
            const firstBlock = blocks[0];

            tail = blocks.slice(1);
            if (
              carried.every((property) =>
                propertyAppliesToType(property, state, firstBlock.type)
              )
            ) {
              const blockClaims = cloneStagedClaims(structural.claims);
              const blockProperties = decodeElementProperties(
                element,
                matched,
                firstBlock.type,
                source,
                Object.fromEntries(
                  carried.map(({ key }) => [key, structural.result[key]])
                ),
                blockClaims
              );
              const mergedHeadProperties = Object.fromEntries(
                Object.entries(blockProperties).filter(
                  ([key]) =>
                    ownedKeys.has(key) || !Object.hasOwn(firstBlock, key)
                )
              );

              claim(blockClaims);
              head = { ...firstBlock, ...mergedHeadProperties };
              headProperties = { ...properties, ...blockProperties };
            } else {
              const replacementElement = isTextBlockElement(
                firstBlock,
                state.schema
              )
                ? tryCreateElement(structuralType, properties)
                : null;

              if (replacementElement) {
                const children = [...firstBlock.children];
                const replacedElement =
                  blockOriginElement.get(firstBlock) ?? element;

                lossAt(replacedElement)?.(
                  Object.freeze({
                    action: 'replaced' as const,
                    kind: 'element' as const,
                    message: `Plate HTML mapping "${structural.rule.owner}" replaced "${firstBlock.type}" with "${structuralType}": the target cannot hold it.`,
                    owner: structural.rule.owner,
                    source: htmlTreeLocation(root, replacedElement),
                  })
                );
                claim(structural.claims);
                if (propertyClaims) claim(propertyClaims);
                head = {
                  ...replacementElement,
                  ...properties,
                  ...(childRoots ? { childRoots } : {}),
                  children,
                };
              } else {
                const candidateProperties = Object.fromEntries(
                  Object.entries(properties).filter(
                    ([key, value]) =>
                      !ownedKeys.has(key) &&
                      value !== undefined &&
                      !Object.hasOwn(firstBlock, key) &&
                      state.schema.property({
                        key,
                        placement: 'element',
                        type: firstBlock.type,
                      }) !== null
                  )
                );
                const unwrapClaims: StagedHtmlClaims = new Map();
                let extraEntries: Array<[string, unknown]>;

                if (structural.rule.declaration.unwrap) {
                  const unwrappedProperties = invokeUnwrap(
                    editor,
                    structural.rule,
                    element,
                    firstBlock,
                    candidateProperties,
                    state,
                    operation.getFormatContext,
                    operation.operationKey,
                    source,
                    lossAt(element),
                    reportMappingErrors,
                    unwrapClaims
                  );

                  extraEntries = unwrappedProperties
                    ? Object.entries(unwrappedProperties).filter(
                        ([key, value]) =>
                          Object.hasOwn(candidateProperties, key) &&
                          value !== undefined &&
                          state.schema.property({
                            key,
                            placement: 'element',
                            type: firstBlock.type,
                          }) !== null
                      )
                    : [];
                } else {
                  extraEntries = Object.entries(candidateProperties);
                }

                lossAt(element)?.(
                  Object.freeze({
                    action: 'unwrapped' as const,
                    kind: 'element' as const,
                    message: `Plate HTML mapping "${structural.rule.owner}" unwrapped "${firstBlock.type}" from <${element.tagName.toLowerCase()}>: the target cannot hold it.`,
                    owner: structural.rule.owner,
                    source: source(),
                  })
                );
                if (extraEntries.length > 0) {
                  if (propertyClaims) claim(propertyClaims);
                  claim(unwrapClaims);
                }
                head =
                  extraEntries.length > 0
                    ? { ...firstBlock, ...Object.fromEntries(extraEntries) }
                    : firstBlock;
              }
            }
          }

          const inheritedTailEntries = Object.entries(headProperties).filter(
            ([key, value]) => !ownedKeys.has(key) && value !== undefined
          );
          const reportedOmittedInherited = new Set<string>();
          const emitted: EditorElement[] = [head];

          for (const block of tail) {
            if (ownedByCreatesElement.get(block) === structural.rule) {
              emitted.push(block);
              continue;
            }
            const blockContinuationClaims: StagedHtmlClaims = new Map();
            const continuationProperties = invokeContinuation(
              editor,
              structural.rule,
              element,
              block,
              headProperties,
              state,
              operation.getFormatContext,
              operation.operationKey,
              source,
              lossAt(element),
              reportMappingErrors,
              blockContinuationClaims
            );
            const appliedEntries = continuationProperties
              ? Object.entries(continuationProperties).filter(
                  ([key, value]) =>
                    value !== undefined &&
                    state.schema.property({
                      key,
                      placement: 'element',
                      type: block.type,
                    }) !== null
                )
              : [];

            if (appliedEntries.length > 0 && blockContinuationClaims.size > 0) {
              claim(blockContinuationClaims);
            }

            const continuationKeys = new Set(
              Object.keys(continuationProperties ?? {})
            );
            const inheritedEntries: Array<[string, unknown]> = [];

            for (const [key, value] of inheritedTailEntries) {
              if (continuationKeys.has(key) || Object.hasOwn(block, key)) {
                continue;
              }
              if (
                state.schema.property({
                  key,
                  placement: 'element',
                  type: block.type,
                }) !== null
              ) {
                inheritedEntries.push([key, value]);
              } else if (!reportedOmittedInherited.has(key)) {
                const occurrence = nextInheritedLossOccurrence;

                nextInheritedLossOccurrence += 1;
                reportedOmittedInherited.add(key);
                lossAt(element)?.(
                  Object.freeze({
                    action: 'dropped' as const,
                    kind: 'attribute' as const,
                    message: `Plate HTML mapping "${structural.rule.owner}" omitted property "${key}" on continuation "${block.type}".`,
                    model: Object.freeze({ property: key }),
                    occurrence,
                    owner: structural.rule.owner,
                    source: source(),
                  })
                );
              }
            }

            const mergedEntries = [...inheritedEntries, ...appliedEntries];

            emitted.push(
              mergedEntries.length > 0
                ? { ...block, ...Object.fromEntries(mergedEntries) }
                : block
            );
          }

          for (const block of emitted) {
            ownedByCreatesElement.set(block, structural.rule);
          }

          return emitted;
        }

        claim(structural.claims);
        if (propertyClaims) claim(propertyClaims);
        const createdElement = state.schema.create(structuralType, properties);
        const childRoots = decodeContentRoots(
          structuralType,
          structural.result,
          preservesWhiteSpace
        );
        let structuralChildren = hasDecodedChildren
          ? markedChildren
          : createdElement.children;

        // Propagate container-level block properties (such as `text-align` or
        // `align` on `<th>`/`<td>`) to child blocks that accept them.
        if (
          !hasExplicitChildren &&
          hasElementPropertyRules &&
          fallbackType !== null &&
          !state.schema.element(structuralType)?.behavior?.void &&
          state.schema.allowsElementType(structuralType, fallbackType)
        ) {
          const inheritedClaims: StagedHtmlClaims = new Map();
          const inheritedProps = decodeElementProperties(
            element,
            matched,
            fallbackType,
            source,
            {},
            inheritedClaims
          );
          const inheritedEntries = Object.entries(inheritedProps).filter(
            ([key]) => !Object.hasOwn(properties, key)
          );

          if (inheritedEntries.length > 0) {
            let appliedToChild = false;
            const applyInherited = (block: EditorElement): EditorElement => {
              let next: Record<string, unknown> | null = null;

              for (const [key, value] of inheritedEntries) {
                if (
                  !Object.hasOwn(block, key) &&
                  state.schema.property({
                    key,
                    placement: 'element',
                    type: block.type,
                  }) !== null
                ) {
                  next ??= { ...block };
                  next[key] = value;
                  appliedToChild = true;
                }
              }

              return (next ?? block) as EditorElement;
            };

            const hasBlockChildren = structuralChildren.some(
              (child) =>
                ElementApi.isElement(child) && !isInlineDescendant(child, state)
            );
            const propagated: Descendant[] = [];
            let inlineRun: Descendant[] = [];
            const flushInline = () => {
              if (inlineRun.length === 0) return;
              if (
                !preservesWhiteSpace &&
                hasBlockChildren &&
                inlineRun.every(
                  (child) =>
                    TextApi.isText(child) &&
                    !preservedWhiteSpaceText.has(child) &&
                    COLLAPSIBLE_SPACE_RE.test(child.text)
                )
              ) {
                inlineRun = [];

                return;
              }
              const wrapped = state.schema.create(fallbackType);

              propagated.push(
                applyInherited({ ...wrapped, children: [...inlineRun] })
              );
              inlineRun = [];
            };

            for (const child of structuralChildren) {
              if (isInlineDescendant(child, state)) {
                inlineRun.push(child);
              } else if (ElementApi.isElement(child)) {
                flushInline();
                propagated.push(applyInherited(child));
              }
            }
            flushInline();

            if (appliedToChild) {
              claim(inheritedClaims);
              structuralChildren = propagated;
            }
          }
        }

        const lifted = liftDisallowedBlocks(
          {
            ...createdElement,
            ...properties,
            ...(childRoots ? { childRoots } : {}),
            children: structuralChildren,
          },
          preservesWhiteSpace
        );

        if (structural.rule.createsElement) {
          for (const item of lifted) {
            if (ElementApi.isElement(item)) {
              ownedByCreatesElement.set(item, structural.rule);
            }
          }
        }

        return lifted;
      };

      // HTML permits block content such as images inside text blocks; the editor
      // grammar does not, so each disallowed block child becomes a sibling.
      const liftDisallowedBlocks = (
        element: EditorElement,
        preservesWhiteSpace = false
      ): Descendant[] => {
        const isDisallowedBlock = (child: Descendant) =>
          ElementApi.isElement(child) &&
          !isInlineDescendant(child, state) &&
          !state.schema.allowsElementType(element.type, child.type);

        if (!element.children.some(isDisallowedBlock)) return [element];
        const result: Descendant[] = [];
        let run: Descendant[] = [];
        const flush = () => {
          if (
            run.some(
              (child) =>
                !TextApi.isText(child) ||
                (preservesWhiteSpace || preservedWhiteSpaceText.has(child)
                  ? child.text !== ''
                  : !COLLAPSIBLE_SPACE_RE.test(child.text))
            )
          ) {
            result.push({ ...element, children: run });
          }
          run = [];
        };

        for (const child of element.children) {
          if (isDisallowedBlock(child)) {
            flush();
            result.push(child);
          } else {
            run.push(child);
          }
        }
        flush();

        return result;
      };

      const rootPreservesWhiteSpace = inferWhiteSpaceRule(root) === 'pre';
      const decoded =
        root.tagName === 'BODY'
          ? decodeChildren(root, null, rootPreservesWhiteSpace)
          : decodeNode(root, null, rootPreservesWhiteSpace);

      reportUnclaimedAttributes(
        root,
        claimedAttributes,
        lostElements,
        operation.onLoss
      );

      const marked = dropOmittedTextDefaults(decoded, state);

      return Object.freeze({
        children: coalesceAdjacentText(marked),
        hasExplicitForeignChildren,
        roots: Object.fromEntries(
          Object.entries(roots).map(([name, blocks]) => [
            name,
            coalesceAdjacentText(dropOmittedTextDefaults(blocks, state)),
          ])
        ),
      });
    }
  );

type CachedOmitDefault = Readonly<{
  defaultValue: unknown;
  omit: boolean;
}>;

const dropOmittedTextDefaults = (
  descendants: readonly Descendant[],
  state: EditorCoreStateView,
  cache = new Map<string, CachedOmitDefault>()
): readonly Descendant[] => {
  let next: Descendant[] | null = null;

  for (let index = 0; index < descendants.length; index += 1) {
    const node = descendants[index];
    const dropped = dropOmittedTextDefault(node, state, cache);

    if (dropped !== node) {
      next ??= descendants.slice(0, index);
      next.push(dropped);
    } else if (next) {
      next.push(node);
    }
  }

  return next ?? descendants;
};

const dropOmittedTextDefault = (
  node: Descendant,
  state: EditorCoreStateView,
  cache: Map<string, CachedOmitDefault>
): Descendant => {
  if (ElementApi.isElement(node)) {
    const children = dropOmittedTextDefaults(node.children, state, cache);

    return children === node.children ? node : { ...node, children };
  }
  if (!TextApi.isText(node)) return node;

  let kept: Record<string, unknown> | null = null;

  for (const key in node) {
    if (key === 'text' || !Object.hasOwn(node, key)) continue;

    let cached = cache.get(key);

    if (cached === undefined) {
      const soleOwner = state.schema.property({
        key,
        placement: 'text',
      })?.value;

      cached =
        soleOwner?.omitDefault && 'default' in soleOwner
          ? { defaultValue: soleOwner.default, omit: true }
          : { defaultValue: undefined, omit: false };
      cache.set(key, cached);
    }

    if (cached.omit && fastJsonEqual(node[key], cached.defaultValue)) {
      kept ??= { ...node };
      delete kept[key];
    }
  }

  return (kept ?? node) as Descendant;
};

/**
 * Report each `data-editor-html-*` attribute that no kept decoder result
 * claims on its owning element, except on an element already reported lost.
 */
const reportUnclaimedAttributes = (
  root: Element,
  claimedAttributes: ReadonlyMap<Element, ReadonlySet<string>>,
  lostElements: ReadonlySet<Element>,
  onLoss: ((loss: HtmlMappingLoss) => void) | undefined
) => {
  if (!onLoss) return;
  const visit = (element: Element) => {
    const attrs = element.attributes;

    if (attrs.length > 0 && !lostElements.has(element)) {
      const claimed = claimedAttributes.get(element);
      for (const attr of attrs) {
        const attribute = attr.name.toLowerCase();

        if (
          !attribute.startsWith('data-editor-html-') ||
          claimed?.has(attribute)
        ) {
          continue;
        }

        onLoss(
          Object.freeze({
            action: 'dropped' as const,
            kind: 'attribute' as const,
            message: `No HTML mapping represents attribute "${attribute}" on <${element.tagName.toLowerCase()}>; it was omitted.`,
            owner: 'core:html',
            source: Object.freeze({
              ...htmlTreeLocation(root, element),
              attribute,
            }),
          })
        );
      }
    }
    for (let child = element.firstChild; child; child = child.nextSibling) {
      if (isHtmlElement(child)) visit(child);
    }
  };

  visit(root);
};

export const prepareHtmlDocument = (
  artifact: CompiledPlateHtmlArtifact,
  getFormatContext: ReturnType<typeof createPluginFormatOperationContext>,
  root: Element,
  state: EditorCoreStateView,
  operationKey: object,
  onLoss?: (loss: HtmlMappingLoss) => void
) =>
  withHtmlDocumentQuery(
    root.ownerDocument,
    createHtmlDocumentQuery(artifact, getFormatContext, state, operationKey),
    () => {
      const occurrences = new Map<Element, number>();
      const locate = (element: Element) => {
        const occurrence = occurrences.get(element) ?? occurrences.size;

        occurrences.set(element, occurrence);

        return root.contains(element)
          ? { occurrence, source: htmlTreeLocation(root, element) }
          : { occurrence };
      };

      artifact.prepareDocument.forEach((rule) => {
        const prepare =
          rule.declaration.prepareDocument ??
          failInvariant('Expected value to be defined');
        const report = ({
          element,
          ...diagnostic
        }: HtmlPrepareDiagnosticInput) => {
          if (!onLoss) {
            throw new Error(
              `Plate HTML format "${rule.owner}" reported unsupported content without a diagnostic collector.`
            );
          }
          onLoss(
            Object.freeze({
              ...diagnostic,
              ...(element ? locate(element) : {}),
              owner: rule.owner,
            })
          );
        };

        prepare(
          Object.freeze({
            ...getFormatContext(rule.owner, state, operationKey),
            document: root.ownerDocument,
            report,
          })
        );
      });
    }
  );
