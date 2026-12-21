import { nanoid } from 'nanoid';

import {
  type Descendant,
  type Editor,
  ElementApi,
  type ElementNode as EditorElement,
  type RootKey,
  TextApi,
  type TextNode,
} from '../core';
import { isHtmlBlockElement, isHtmlElement } from './html-dom.internal';
import {
  type CompiledHtmlProperty,
  type CompiledHtmlRule,
  type CompiledPlateHtmlArtifact,
  EMBEDDED_HTML_CONTENT,
  getMatchedRules,
  type HtmlMappingLoss,
  htmlTreeLocation,
  isContainerElement,
  isRecord,
} from './htmlRules.internal';
import {
  coalesceAdjacentText,
  fastJsonEqual,
  htmlBrToNewLine,
  htmlTextNodeToString,
  inferWhiteSpaceRule,
} from './htmlWhitespace.internal';
import {
  failInvariant,
  type FormatContext,
  type HtmlMappingContext,
  type HtmlMappingDiagnosticInput,
  type HtmlPrepareDiagnosticInput,
  type PropertyValueDescriptor,
  reportEditorLifecycleError,
} from './mapping';
import type { HtmlSourceLocation } from './types';

type StagedHtmlClaims = Map<Element, Set<string>>;
type DecodedHtmlProperty = Readonly<{
  property: CompiledHtmlProperty;
  value: unknown;
}>;
type HtmlDecodeOperation = Readonly<{
  getFormatContext: FormatContext;
  onLoss?: (loss: HtmlMappingLoss) => void;
  operationKey: object;
  reportMappingErrors?: boolean;
}>;
type HtmlDecodedContent = Readonly<{
  children: readonly Descendant[];
  roots: Readonly<Record<RootKey, readonly Descendant[]>>;
}>;

const COLLAPSIBLE_SPACE_RE = /^[ \t\r\f]+$/;
const LEADING_COLLAPSIBLE_SPACE_RE = /^[ \t\r\f]+/;

const mapErr = (owner: string, msg: string) =>
  new Error(`Plate HTML mapping "${owner}" ${msg}`);

const snapshotEl = (el: Element) => ({
  attrs: Array.from(el.attributes, (a) => `${a.name}\0${a.value}`).join(
    '\u0001'
  ),
  children: Array.from(el.childNodes),
});

const sameSnapshot = (
  before: ReturnType<typeof snapshotEl>,
  el: Element
): boolean =>
  before.children.length === el.childNodes.length &&
  before.children.every((c, i) => el.childNodes[i] === c) &&
  before.attrs ===
    Array.from(el.attributes, (a) => `${a.name}\0${a.value}`).join('\u0001');

const pickEntries = (
  obj: Readonly<Record<string, unknown>>,
  pred: (key: string, value: unknown) => boolean
): Record<string, unknown> => {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(obj)) if (pred(k, v)) out[k] = v;
  return out;
};

const mergeClaims = (
  target: StagedHtmlClaims,
  source: ReadonlyMap<Element, ReadonlySet<string>>
) => {
  for (const [el, attrs] of source) {
    if (!attrs.size) continue;
    let set = target.get(el);
    if (!set) target.set(el, (set = new Set()));
    for (const a of attrs) set.add(a);
  }
};

const isJsonValue = (v: unknown): boolean =>
  v === null ||
  typeof v === 'boolean' ||
  typeof v === 'string' ||
  (typeof v === 'number' && Number.isFinite(v)) ||
  (Array.isArray(v)
    ? v.every(isJsonValue)
    : isRecord(v) && Object.values(v).every(isJsonValue));

const isValidDesc = (d: PropertyValueDescriptor, v: unknown): boolean => {
  const k = d.kind;
  const ok =
    k === 'boolean'
      ? typeof v === 'boolean'
      : k === 'string'
        ? typeof v === 'string'
        : k === 'number'
          ? typeof v === 'number' && Number.isFinite(v)
          : k === 'counter'
            ? typeof v === 'number' && Number.isSafeInteger(v)
            : k === 'enum'
              ? typeof v === 'string' &&
                (
                  d as PropertyValueDescriptor & { values: readonly string[] }
                ).values.includes(v)
              : k === 'json'
                ? isJsonValue(v)
                : k === 'set' &&
                  Array.isArray(v) &&
                  v.every((item) =>
                    isValidDesc(
                      (
                        d as PropertyValueDescriptor & {
                          item: PropertyValueDescriptor;
                        }
                      ).item,
                      item
                    )
                  );
  if (!ok || !d.validate) return ok;
  try {
    return d.validate(v);
  } catch {
    return false;
  }
};

const checkProps = (
  rule: CompiledHtmlRule,
  value: Record<string, unknown>,
  extra: readonly string[]
) => {
  const fields = new Set([...extra, ...rule.properties.map(({ key }) => key)]);
  const unknown = Object.keys(value).find((f) => !fields.has(f));
  if (unknown) throw mapErr(rule.owner, `unowned field "${unknown}"`);
  for (const p of rule.properties) {
    if (
      Object.hasOwn(value, p.key) &&
      !isValidDesc(p.property.value, value[p.key])
    ) {
      throw mapErr(rule.owner, `invalid property "${p.key}"`);
    }
  }
};

const propApplies = (
  property: CompiledHtmlProperty,
  state: HtmlMappingContext,
  type: string | null
) =>
  state.property({
    key: property.key,
    placement: property.property.placement,
    ...(type ? { type } : {}),
  })?.id === property.id;

const hasApplicableText = (
  descendants: readonly Descendant[],
  properties: readonly CompiledHtmlProperty[],
  state: HtmlMappingContext,
  parentType: string | null
): boolean =>
  descendants.some((n) =>
    TextApi.isText(n)
      ? properties.some((p) => propApplies(p, state, parentType))
      : ElementApi.isElement(n) &&
        hasApplicableText(n.children, properties, state, n.type)
  );

const applyTextProps = (
  descendants: readonly Descendant[],
  properties: ReadonlyMap<string, DecodedHtmlProperty>,
  state: HtmlMappingContext,
  parentType: string | null,
  onClone: (from: EditorElement, to: EditorElement) => void,
  onTextClone: (from: TextNode, to: TextNode) => void
): Descendant[] =>
  descendants.map((node) => {
    if (TextApi.isText(node)) {
      const add: Record<string, unknown> = {};
      let any = false;
      for (const { property, value } of properties.values()) {
        if (
          propApplies(property, state, parentType) &&
          !Object.hasOwn(node, property.key)
        ) {
          add[property.key] = value;
          any = true;
        }
      }
      if (!any) return node;
      const cloned = { ...node, ...add };
      onTextClone(node, cloned);
      return cloned;
    }
    if (!ElementApi.isElement(node)) return node;
    const cloned: EditorElement = {
      ...node,
      children: applyTextProps(
        node.children,
        properties,
        state,
        node.type,
        onClone,
        onTextClone
      ),
    };
    onClone(node, cloned);
    return cloned;
  });

const isInlineDesc = (node: Descendant, state: HtmlMappingContext) =>
  TextApi.isText(node) ||
  (ElementApi.isElement(node) &&
    state.schema.element(node.type)?.behavior.inline === true);

const shouldBrBecomeEmptyParagraph = (node: Element) => {
  if (
    node.nodeName !== 'BR' ||
    (node as HTMLBRElement).className === 'Apple-interchange-newline'
  ) {
    return false;
  }
  const p = node.parentElement;
  if (!p || p.tagName === 'P' || p.tagName === 'SPAN') return false;
  for (const dir of ['previousSibling', 'nextSibling'] as const) {
    for (let sib: Node | null = node[dir]; sib; sib = sib[dir]) {
      if (sib.nodeType === 3 && sib.textContent?.trim()) return false;
    }
  }
  return true;
};

export const decodeCompiledHtml = (
  editor: Editor,
  root: Element,
  artifact: CompiledPlateHtmlArtifact,
  state: HtmlMappingContext,
  operation: HtmlDecodeOperation
): HtmlDecodedContent => {
  const reportMappingErrors = operation.reportMappingErrors ?? true;
  const roots: Record<RootKey, Descendant[]> = {};
  const contentRootContainers = new Set<Node>();
  const claimedAttributes: StagedHtmlClaims = new Map();
  const claim = (claims: ReadonlyMap<Element, ReadonlySet<string>>) =>
    mergeClaims(claimedAttributes, claims);
  const lostElements = new Set<Element>();
  const ownedByCreates = new WeakMap<EditorElement, CompiledHtmlRule>();
  const blockOrigin = new WeakMap<EditorElement, Element>();
  const preservedWs = new WeakSet<TextNode>();
  const hasElProp = (type: string, key: string) =>
    state.property({ key, placement: 'element', type }) !== null;

  const propagateBlock = (from: EditorElement, to: EditorElement) => {
    const owner = ownedByCreates.get(from);
    if (owner) ownedByCreates.set(to, owner);
    const origin = blockOrigin.get(from);
    if (origin) blockOrigin.set(to, origin);
  };
  const propagateText = (from: TextNode, to: TextNode) => {
    if (preservedWs.has(from)) preservedWs.add(to);
  };

  let defaultRootResolved = false;
  let cachedDefaultRootType: string | null = null;
  const getDefaultRootType = (): string | null => {
    if (!defaultRootResolved) {
      defaultRootResolved = true;
      const fb = state.schema.createDefaultChild();
      cachedDefaultRootType = ElementApi.isElement(fb) ? fb.type : null;
    }
    return cachedDefaultRootType;
  };
  const tryCreate = (
    type: string,
    props?: Readonly<Record<string, unknown>>
  ): EditorElement | null => {
    try {
      return state.schema.create(type, props);
    } catch {
      return null;
    }
  };
  let nextInheritedOcc = 0;
  const emitLoss = (element: Element, loss: HtmlMappingLoss) => {
    if (loss.kind === 'element') lostElements.add(element);
    operation.onLoss?.(loss);
  };
  const isCollapsibleSpace = (child: Descendant) =>
    TextApi.isText(child) &&
    !preservedWs.has(child) &&
    COLLAPSIBLE_SPACE_RE.test(child.text);

  const runCb = <T>(
    rule: CompiledHtmlRule,
    element: Element,
    source: () => HtmlSourceLocation,
    claims: StagedHtmlClaims,
    phase: 'continuation' | 'decode' | 'unwrap',
    invoke: (context: Readonly<Record<string, unknown>>) => unknown,
    normalize: (value: unknown) => T,
    extraContext?: Readonly<Record<string, unknown>>
  ): T | undefined => {
    try {
      const before = snapshotEl(element);
      let preserved: StagedHtmlClaims | null = null;
      const preserve = (...args: readonly unknown[]) => {
        if (!args.length) return;
        const [first, ...rest] = args;
        let target: Element = element;
        let attributes: readonly unknown[] = args;
        if (typeof first !== 'string') {
          if (
            !isContainerElement(first) ||
            (first !== element && !element.contains(first))
          ) {
            throw mapErr(
              rule.owner,
              `${phase} preserve target must be the matched element or one of its descendants`
            );
          }
          target = first;
          attributes = rest;
        }
        for (const attr of attributes) {
          if (typeof attr !== 'string') {
            throw mapErr(rule.owner, `${phase} preserve attr must be string`);
          }
          preserved ??= new Map();
          let set = preserved.get(target);
          if (!set) preserved.set(target, (set = new Set()));
          set.add(attr.toLowerCase());
        }
      };
      const report = (diagnostic: HtmlMappingDiagnosticInput) => {
        if (!operation.onLoss) {
          throw new Error(
            `Plate HTML format "${rule.owner}" reported without diagnostic collector.`
          );
        }
        emitLoss(element, {
          ...diagnostic,
          owner: rule.owner,
          source: source(),
        });
      };
      const result = invoke({
        ...operation.getFormatContext(
          rule.owner,
          state,
          operation.operationKey
        ),
        ...extraContext,
        element,
        preserve,
        report,
      });
      if (!sameSnapshot(before, element)) {
        throw mapErr(rule.owner, `${phase} must not mutate its element`);
      }
      if (result === undefined) return undefined;
      const normalized = normalize(result);
      if (preserved) mergeClaims(claims, preserved);
      return normalized;
    } catch (error) {
      if (!reportMappingErrors) throw error;
      reportEditorLifecycleError({
        cause: new Error(
          `Plate HTML decode failed for "${rule.owner}" at ${element.outerHTML.slice(0, 120)}`,
          { cause: error }
        ),
        editor,
        key: `${rule.owner}:html:decode`,
        phase: 'decode',
      });
      return undefined;
    }
  };

  const normalizeElementDecode = (rule: CompiledHtmlRule, value: unknown) => {
    if (!isRecord(value)) {
      throw mapErr(rule.owner, 'element decode must return object');
    }
    if (Object.hasOwn(value, 'children') && !Array.isArray(value.children)) {
      throw mapErr(rule.owner, 'children must be array');
    }
    if (
      Object.hasOwn(value, 'contentRoots') &&
      (!isRecord(value.contentRoots) ||
        !Object.values(value.contentRoots).every(isContainerElement))
    ) {
      throw mapErr(rule.owner, 'invalid contentRoots');
    }
    checkProps(rule, value, ['children', 'contentRoots']);
    const targetType = rule.targetType ?? failInvariant('Missing targetType');
    const declared = state.schema.element(targetType)?.contentRoots;
    if (
      isRecord(value.contentRoots) &&
      Object.keys(value.contentRoots).some(
        (slot) => !declared || !Object.hasOwn(declared, slot)
      )
    ) {
      throw mapErr(rule.owner, 'undeclared content root slot');
    }
    if (Object.hasOwn(value, 'children')) {
      const props = Object.fromEntries(
        rule.properties.flatMap(({ key }) =>
          Object.hasOwn(value, key) ? [[key, value[key]] as const] : []
        )
      );
      try {
        state.schema.assertFragment([
          {
            ...state.schema.create(targetType, props),
            children: value.children as Descendant[],
          },
        ]);
      } catch {
        throw mapErr(rule.owner, 'children outside target schema');
      }
    }
    return value;
  };

  const normalizePropDecode = (rule: CompiledHtmlRule, value: unknown) => {
    if (rule.properties.length === 1) {
      if (!isValidDesc(rule.properties[0].property.value, value)) {
        throw mapErr(
          rule.owner,
          `invalid property "${rule.properties[0].key}"`
        );
      }
      return new Map([[rule.properties[0].key, value]]);
    }
    if (!isRecord(value)) {
      throw mapErr(rule.owner, 'multi-property decode must return object');
    }
    checkProps(rule, value, []);
    return new Map(
      rule.properties.flatMap(({ key }) =>
        Object.hasOwn(value, key) ? [[key, value[key]] as const] : []
      )
    );
  };

  const runBlockHook = (
    phase: 'continuation' | 'unwrap',
    rule: CompiledHtmlRule,
    element: Element,
    block: Readonly<EditorElement>,
    properties: Readonly<Record<string, unknown>>,
    source: () => HtmlSourceLocation,
    claims: StagedHtmlClaims
  ) => {
    const hook = rule.declaration[phase];
    return hook
      ? runCb(
          rule,
          element,
          source,
          claims,
          phase,
          hook,
          (v) => {
            if (!isRecord(v)) {
              throw mapErr(rule.owner, `${phase} must return object`);
            }
            return v;
          },
          { block: { ...block }, properties: { ...properties } }
        )
      : undefined;
  };

  const decodeElementProps = (
    element: Element,
    matched: readonly CompiledHtmlRule[],
    targetType: string,
    source: () => HtmlSourceLocation,
    initial: Readonly<Record<string, unknown>>,
    claims: StagedHtmlClaims
  ) => {
    let props: Record<string, unknown> | null = null;
    for (const rule of matched) {
      if (rule.kind !== 'element-property' || rule.createsElement) continue;
      const cur = props ?? initial;
      if (
        !rule.properties.some(
          (p) => propApplies(p, state, targetType) && !Object.hasOwn(cur, p.key)
        )
      ) {
        continue;
      }
      const ruleClaims: StagedHtmlClaims = new Map();
      const decoded = runCb(
        rule,
        element,
        source,
        ruleClaims,
        'decode',
        rule.declaration.decode,
        (v) => normalizePropDecode(rule, v)
      );
      if (decoded === undefined) continue;
      let applied = false;
      for (const [key, value] of decoded) {
        const p =
          rule.properties.find((c) => c.key === key) ??
          failInvariant('Missing property');
        if (
          propApplies(p, state, targetType) &&
          !Object.hasOwn(props ?? initial, key)
        ) {
          props ??= { ...initial };
          props[key] = value;
          applied = true;
        }
      }
      if (applied) mergeClaims(claims, ruleClaims);
    }
    return props ?? initial;
  };

  const decodeChildren = (
    parent: Element,
    parentType: string | null,
    preservesWs: boolean
  ): Descendant[] => {
    if (contentRootContainers.has(parent)) return [];
    const result: Descendant[] = [];
    for (let child = parent.firstChild; child; child = child.nextSibling) {
      if (contentRootContainers.has(child)) continue;
      const decoded = decodeNode(child, parentType, preservesWs);
      if (isHtmlElement(child)) {
        for (const item of decoded) {
          if (ElementApi.isElement(item) && !blockOrigin.has(item)) {
            blockOrigin.set(item, child);
          }
        }
      }
      result.push(...decoded);
    }
    return result;
  };

  const decodeContentRoots = (
    type: string,
    decoded: Readonly<Record<string, unknown>>,
    preservesWs: boolean
  ) => {
    const declared = Object.keys(
      state.schema.element(type)?.contentRoots ?? {}
    );
    if (!declared.length) return undefined;
    const bySlot = isRecord(decoded.contentRoots) ? decoded.contentRoots : {};
    return Object.fromEntries(
      declared.map((slot) => {
        const container = bySlot[slot];
        const name = `${type}:${nanoid()}`;
        roots[name] = isContainerElement(container)
          ? Array.from(container.childNodes).flatMap((c) =>
              decodeNode(c, null, preservesWs)
            )
          : [];
        return [slot, name];
      })
    );
  };

  const splitInlineRuns = (
    children: readonly Descendant[],
    preservesWs: boolean,
    trimEdges: boolean,
    wrapRun: (run: Descendant[], index: number) => EditorElement,
    onBlock: (block: EditorElement) => EditorElement
  ): EditorElement[] => {
    const hasBlocks = children.some(
      (c) => ElementApi.isElement(c) && !isInlineDesc(c, state)
    );
    const out: EditorElement[] = [];
    let run: Descendant[] = [];
    const flush = (followedByBlock: boolean) => {
      if (!run.length) return;
      if (!preservesWs && hasBlocks) {
        if (run.every(isCollapsibleSpace)) {
          run = [];
          return;
        }
        if (trimEdges && out.length) {
          while (run.length && isCollapsibleSpace(run[0])) run.shift();
          const first = run[0];
          if (
            TextApi.isText(first) &&
            !preservedWs.has(first) &&
            LEADING_COLLAPSIBLE_SPACE_RE.test(first.text)
          ) {
            run[0] = {
              ...first,
              text: first.text.replace(LEADING_COLLAPSIBLE_SPACE_RE, ''),
            };
          }
        }
        if (trimEdges && followedByBlock) {
          while (run.length && isCollapsibleSpace(run.at(-1) as Descendant)) {
            run.pop();
          }
        }
        if (!run.length) return;
      }
      out.push(wrapRun(run, out.length));
      run = [];
    };
    for (const child of children) {
      if (isInlineDesc(child, state)) run.push(child);
      else if (ElementApi.isElement(child)) {
        flush(true);
        out.push(onBlock(child));
      }
    }
    flush(false);
    return out;
  };

  const decodeNode = (
    node: ChildNode,
    parentType: string | null,
    parentPreservesWs = false
  ): Descendant[] => {
    const text = htmlTextNodeToString(node);
    if (text !== undefined) {
      if (!text) return [];
      const leaf: TextNode = { text };
      if (parentPreservesWs) preservedWs.add(leaf);
      return [leaf];
    }
    if (!isHtmlElement(node)) return [];
    const element = node;
    const ownWs = inferWhiteSpaceRule(element);
    const preservesWs = ownWs ? ownWs === 'pre' : parentPreservesWs;

    if (element.hasAttribute('data-editor-spacer')) return [];
    if (shouldBrBecomeEmptyParagraph(element)) {
      const fb = state.schema.createDefaultChild();
      return ElementApi.isElement(fb) ? [fb] : [];
    }
    if (
      node.nodeName === 'BR' &&
      (node as HTMLBRElement).className === 'Apple-interchange-newline'
    ) {
      return [];
    }
    const br = htmlBrToNewLine(node);
    if (br) return [{ text: br }];

    const matched = getMatchedRules(artifact.matcherIndex, element);
    let location: HtmlSourceLocation | undefined;
    const source = () => (location ??= htmlTreeLocation(root, element));
    let hasElRules = false;
    let hasMarkRules = false;
    let hasPropRules = false;
    for (const r of matched) {
      if (r.kind === 'element' || r.createsElement) hasElRules = true;
      else if (r.kind === 'mark') hasMarkRules = true;
      else if (r.kind === 'element-property') hasPropRules = true;
    }

    let structural:
      | Readonly<{
          claims: ReadonlyMap<Element, ReadonlySet<string>>;
          result: Record<string, unknown>;
          rule: CompiledHtmlRule;
        }>
      | undefined;
    if (hasElRules) {
      for (const rule of matched) {
        if (rule.kind !== 'element' && !rule.createsElement) continue;
        if (
          rule.createsElement &&
          !rule.properties.some((p) => propApplies(p, state, rule.targetType))
        ) {
          continue;
        }
        const claims: StagedHtmlClaims = new Map();
        const result = runCb(
          rule,
          element,
          source,
          claims,
          'decode',
          rule.declaration.decode,
          (v) => normalizeElementDecode(rule, v)
        );
        if (result === undefined) continue;
        if (isRecord(result.contentRoots)) {
          for (const c of Object.values(result.contentRoots)) {
            if (isContainerElement(c)) contentRootContainers.add(c);
          }
        }
        structural = { claims, result, rule };
        break;
      }
    }

    const lowerTag = element.tagName.toLowerCase();
    if (!structural && lowerTag === 'math') {
      emitLoss(element, {
        action: 'dropped',
        kind: 'element',
        message: 'Plate HTML decode has no mapping for <math>.',
        owner: 'core:html',
        source: source(),
      });
      return [];
    }

    const fallbackType = getDefaultRootType();
    const fallbackRootType =
      !structural &&
      isHtmlBlockElement(element) &&
      fallbackType !== null &&
      (parentType === null ||
        (/^(?:DL|DT|DD)$/.test(element.tagName) &&
          !state.schema.element(parentType)?.behavior?.void &&
          state.schema.allowsElementType(parentType, fallbackType)))
        ? fallbackType
        : null;
    const createdType =
      structural?.rule.targetType ?? fallbackRootType ?? parentType;
    const hasExplicitChildren =
      structural !== undefined && Object.hasOwn(structural.result, 'children');
    const decodedChildren = hasExplicitChildren
      ? (structural?.result.children as Descendant[])
      : decodeChildren(
          element,
          structural?.rule.createsElement
            ? null
            : (structural?.rule.targetType ?? parentType),
          preservesWs
        );

    let markValues: Map<string, DecodedHtmlProperty> | null = null;
    if (hasMarkRules) {
      const propParentType = createdType ?? fallbackType;
      for (const rule of matched) {
        if (rule.kind !== 'mark') continue;
        const unresolved = markValues
          ? rule.properties.filter((p) => !markValues?.has(p.id))
          : rule.properties;
        if (
          !hasApplicableText(decodedChildren, unresolved, state, propParentType)
        ) {
          continue;
        }
        const ruleClaims: StagedHtmlClaims = new Map();
        const decoded = runCb(
          rule,
          element,
          source,
          ruleClaims,
          'decode',
          rule.declaration.decode,
          (v) => normalizePropDecode(rule, v)
        );
        if (decoded === undefined) continue;
        let applied = false;
        for (const [key, value] of decoded) {
          const property =
            rule.properties.find((c) => c.key === key) ??
            failInvariant('Missing property');
          markValues ??= new Map();
          if (!markValues.has(property.id)) {
            markValues.set(property.id, { property, value });
            applied = true;
          }
        }
        if (applied) claim(ruleClaims);
      }
    }

    const markedChildren =
      markValues && markValues.size
        ? applyTextProps(
            decodedChildren,
            markValues,
            state,
            createdType ?? fallbackType,
            propagateBlock,
            propagateText
          )
        : decodedChildren;

    const initialProps: Record<string, unknown> = {};
    if (structural) {
      for (const p of structural.rule.properties) {
        if (
          propApplies(p, state, structural.rule.targetType) &&
          Object.hasOwn(structural.result, p.key)
        ) {
          initialProps[p.key] = structural.result[p.key];
        }
      }
    }
    let propClaims: StagedHtmlClaims | null = null;
    const properties =
      createdType && hasPropRules
        ? decodeElementProps(
            element,
            matched,
            createdType,
            source,
            initialProps,
            (propClaims = new Map())
          )
        : initialProps;

    if (!structural) {
      if (!hasElRules && EMBEDDED_HTML_CONTENT.has(lowerTag)) {
        emitLoss(element, {
          action: !markedChildren.length ? 'dropped' : 'replaced',
          kind: 'element',
          message: !markedChildren.length
            ? `Plate HTML decode has no mapping for <${lowerTag}>.`
            : `Plate HTML decode has no mapping for <${lowerTag}>; kept its fallback content.`,
          owner: 'core:html',
          source: source(),
        });
        if (!markedChildren.length) return [];
      }
      if (!markedChildren.length && isHtmlBlockElement(element)) return [];
      if (
        fallbackRootType &&
        markedChildren.every((c) => isInlineDesc(c, state))
      ) {
        if (propClaims) claim(propClaims);
        return [
          {
            ...state.schema.create(fallbackRootType, properties),
            ...properties,
            children: [...markedChildren],
          },
        ];
      }
      return markedChildren;
    }

    const structuralType =
      structural.rule.targetType ?? failInvariant('Missing targetType');

    if (structural.rule.createsElement && !hasExplicitChildren) {
      const blocks = splitInlineRuns(
        markedChildren,
        preservesWs,
        true,
        (run, idx) => ({
          ...((idx === 0 ? tryCreate(structuralType) : null) ??
            state.schema.create(fallbackType ?? structuralType)),
          children: [...run],
        }),
        (b) => b
      );
      const carried = structural.rule.properties.filter(({ key }) =>
        Object.hasOwn(structural.result, key)
      );
      const ownedKeys = new Set(
        structural.rule.properties.map(({ key }) => key)
      );
      const childRoots = decodeContentRoots(
        structuralType,
        structural.result,
        preservesWs
      );
      let head: EditorElement;
      let tail: readonly EditorElement[];
      let headProps: Readonly<Record<string, unknown>> = properties;

      if (!blocks.length || ownedByCreates.get(blocks[0]) === structural.rule) {
        const emptyHead =
          tryCreate(structuralType, properties) ??
          state.schema.create(fallbackType ?? structuralType);
        if (emptyHead.type === structuralType) {
          claim(structural.claims);
          if (propClaims) claim(propClaims);
          head = {
            ...emptyHead,
            ...properties,
            ...(childRoots ? { childRoots } : {}),
          };
        } else {
          emitLoss(element, {
            action: 'unwrapped',
            kind: 'element',
            message: `Unwrapped <${lowerTag}>: "${structuralType}" requires additional properties.`,
            owner: structural.rule.owner,
            source: source(),
          });
          head = emptyHead;
        }
        tail = blocks;
      } else {
        const firstBlock = blocks[0];
        tail = blocks.slice(1);
        if (carried.every((p) => propApplies(p, state, firstBlock.type))) {
          const blockClaims: StagedHtmlClaims = new Map();
          mergeClaims(blockClaims, structural.claims);
          const blockProps = decodeElementProps(
            element,
            matched,
            firstBlock.type,
            source,
            Object.fromEntries(
              carried.map(({ key }) => [key, structural.result[key]])
            ),
            blockClaims
          );
          claim(blockClaims);
          head = {
            ...firstBlock,
            ...pickEntries(
              blockProps,
              (k) => ownedKeys.has(k) || !Object.hasOwn(firstBlock, k)
            ),
          };
          headProps = { ...properties, ...blockProps };
        } else {
          const replacement = state.schema.element(firstBlock.type)?.content
            ?.allowsText
            ? tryCreate(structuralType, properties)
            : null;
          if (replacement) {
            const replacedEl = blockOrigin.get(firstBlock) ?? element;
            emitLoss(replacedEl, {
              action: 'replaced',
              kind: 'element',
              message: `Replaced "${firstBlock.type}" with "${structuralType}".`,
              owner: structural.rule.owner,
              source: htmlTreeLocation(root, replacedEl),
            });
            claim(structural.claims);
            if (propClaims) claim(propClaims);
            head = {
              ...replacement,
              ...properties,
              ...(childRoots ? { childRoots } : {}),
              children: [...firstBlock.children],
            };
          } else {
            const candProps = pickEntries(
              properties,
              (k, v) =>
                !ownedKeys.has(k) &&
                v !== undefined &&
                !Object.hasOwn(firstBlock, k) &&
                hasElProp(firstBlock.type, k)
            );
            const unwrapClaims: StagedHtmlClaims = new Map();
            const unwrapped = structural.rule.declaration.unwrap
              ? runBlockHook(
                  'unwrap',
                  structural.rule,
                  element,
                  firstBlock,
                  candProps,
                  source,
                  unwrapClaims
                )
              : candProps;
            const extra = unwrapped
              ? pickEntries(
                  unwrapped,
                  (k, v) =>
                    Object.hasOwn(candProps, k) &&
                    v !== undefined &&
                    hasElProp(firstBlock.type, k)
                )
              : {};
            emitLoss(element, {
              action: 'unwrapped',
              kind: 'element',
              message: `Unwrapped "${firstBlock.type}" from <${lowerTag}>.`,
              owner: structural.rule.owner,
              source: source(),
            });
            const hasExtra = Object.keys(extra).length > 0;
            if (hasExtra) {
              if (propClaims) claim(propClaims);
              claim(unwrapClaims);
            }
            head = hasExtra ? { ...firstBlock, ...extra } : firstBlock;
          }
        }
      }

      const inheritedTail = Object.entries(headProps).filter(
        ([k, v]) => !ownedKeys.has(k) && v !== undefined
      );
      const reportedOmitted = new Set<string>();
      const emitted: EditorElement[] = [head];
      for (const block of tail) {
        if (ownedByCreates.get(block) === structural.rule) {
          emitted.push(block);
          continue;
        }
        const contClaims: StagedHtmlClaims = new Map();
        const contProps = runBlockHook(
          'continuation',
          structural.rule,
          element,
          block,
          headProps,
          source,
          contClaims
        );
        const applied = contProps
          ? Object.entries(contProps).filter(
              ([k, v]) => v !== undefined && hasElProp(block.type, k)
            )
          : [];
        if (applied.length && contClaims.size) claim(contClaims);
        const contKeys = new Set(Object.keys(contProps ?? {}));
        const inherited: Array<[string, unknown]> = [];
        for (const [k, v] of inheritedTail) {
          if (contKeys.has(k) || Object.hasOwn(block, k)) continue;
          if (hasElProp(block.type, k)) {
            inherited.push([k, v]);
          } else if (!reportedOmitted.has(k)) {
            const occurrence = nextInheritedOcc;
            nextInheritedOcc += 1;
            reportedOmitted.add(k);
            emitLoss(element, {
              action: 'dropped',
              kind: 'attribute',
              message: `Omitted property "${k}" on continuation "${block.type}".`,
              model: { property: k },
              occurrence,
              owner: structural.rule.owner,
              source: source(),
            });
          }
        }
        const merged = [...inherited, ...applied];
        emitted.push(
          merged.length ? { ...block, ...Object.fromEntries(merged) } : block
        );
      }
      for (const b of emitted) ownedByCreates.set(b, structural.rule);
      return emitted;
    }

    claim(structural.claims);
    if (propClaims) claim(propClaims);
    const createdElement = state.schema.create(structuralType, properties);
    const childRoots = decodeContentRoots(
      structuralType,
      structural.result,
      preservesWs
    );
    let structuralChildren =
      hasExplicitChildren || decodedChildren.length
        ? markedChildren
        : createdElement.children;

    if (
      !hasExplicitChildren &&
      hasPropRules &&
      fallbackType !== null &&
      !state.schema.element(structuralType)?.behavior?.void &&
      state.schema.allowsElementType(structuralType, fallbackType)
    ) {
      const inheritedClaims: StagedHtmlClaims = new Map();
      const inheritedEntries = Object.entries(
        decodeElementProps(
          element,
          matched,
          fallbackType,
          source,
          {},
          inheritedClaims
        )
      ).filter(([k]) => !Object.hasOwn(properties, k));
      if (inheritedEntries.length) {
        let appliedToChild = false;
        const applyInherited = (block: EditorElement): EditorElement => {
          let next: Record<string, unknown> | null = null;
          for (const [k, v] of inheritedEntries) {
            if (!Object.hasOwn(block, k) && hasElProp(block.type, k)) {
              next ??= { ...block };
              next[k] = v;
              appliedToChild = true;
            }
          }
          return (next ?? block) as EditorElement;
        };
        const propagated = splitInlineRuns(
          structuralChildren,
          preservesWs,
          false,
          (run) =>
            applyInherited({
              ...state.schema.create(fallbackType),
              children: [...run],
            }),
          applyInherited
        );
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
      preservesWs
    );
    if (structural.rule.createsElement) {
      for (const item of lifted) {
        if (ElementApi.isElement(item)) {
          ownedByCreates.set(item, structural.rule);
        }
      }
    }
    return lifted;
  };

  const liftDisallowedBlocks = (
    element: EditorElement,
    preservesWs = false
  ): Descendant[] => {
    const isDisallowed = (child: Descendant) =>
      ElementApi.isElement(child) &&
      !isInlineDesc(child, state) &&
      (element.type === 'paragraph' ||
        !state.schema.allowsElementType(element.type, child.type));
    if (!element.children.some(isDisallowed)) return [element];
    const result: Descendant[] = [];
    let run: Descendant[] = [];
    const flush = () => {
      if (
        run.some(
          (c) =>
            !TextApi.isText(c) ||
            (preservesWs || preservedWs.has(c)
              ? c.text !== ''
              : !COLLAPSIBLE_SPACE_RE.test(c.text))
        )
      ) {
        result.push({ ...element, children: run });
      }
      run = [];
    };
    for (const child of element.children) {
      if (isDisallowed(child)) {
        flush();
        result.push(child);
      } else {
        run.push(child);
      }
    }
    flush();
    return result;
  };

  const rootWs = inferWhiteSpaceRule(root) === 'pre';
  const decoded =
    root.tagName === 'BODY'
      ? decodeChildren(root, null, rootWs)
      : decodeNode(root, null, rootWs);

  if (operation.onLoss) {
    const visit = (el: Element) => {
      if (el.attributes.length && !lostElements.has(el)) {
        const claimed = claimedAttributes.get(el);
        for (const attr of el.attributes) {
          const attribute = attr.name.toLowerCase();
          if (
            attribute.startsWith('data-editor-html-') &&
            !claimed?.has(attribute)
          ) {
            operation.onLoss?.({
              action: 'dropped',
              kind: 'attribute',
              message: `No HTML mapping represents attribute "${attribute}" on <${el.tagName.toLowerCase()}>; it was omitted.`,
              owner: 'core:html',
              source: { ...htmlTreeLocation(root, el), attribute },
            });
          }
        }
      }
      for (let c = el.firstChild; c; c = c.nextSibling) {
        if (isHtmlElement(c)) visit(c);
      }
    };
    visit(root);
  }

  return {
    children: coalesceAdjacentText(dropOmittedTextDefaults(decoded, state)),
    roots: Object.fromEntries(
      Object.entries(roots).map(([name, blocks]) => [
        name,
        coalesceAdjacentText(dropOmittedTextDefaults(blocks, state)),
      ])
    ),
  };
};

type CachedOmitDefault = Readonly<{ defaultValue: unknown; omit: boolean }>;

const dropOmittedTextDefaults = (
  descendants: readonly Descendant[],
  state: HtmlMappingContext,
  cache = new Map<string, CachedOmitDefault>()
): readonly Descendant[] => {
  let next: Descendant[] | null = null;
  for (let i = 0; i < descendants.length; i += 1) {
    const node = descendants[i];
    let dropped: Descendant = node;
    if (ElementApi.isElement(node)) {
      const children = dropOmittedTextDefaults(node.children, state, cache);
      if (children !== node.children) dropped = { ...node, children };
    } else if (TextApi.isText(node)) {
      let kept: Record<string, unknown> | null = null;
      for (const key in node) {
        if (key === 'text' || !Object.hasOwn(node, key)) continue;
        let cached = cache.get(key);
        if (cached === undefined) {
          const soleOwner = state.property({ key, placement: 'text' })?.value;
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
      if (kept) dropped = kept as Descendant;
    }
    if (dropped !== node) {
      next ??= descendants.slice(0, i);
      next.push(dropped);
    } else if (next) {
      next.push(node);
    }
  }
  return next ?? descendants;
};

export const prepareHtmlDocument = (
  artifact: CompiledPlateHtmlArtifact,
  getFormatContext: FormatContext,
  root: Element,
  state: HtmlMappingContext,
  operationKey: object,
  onLoss?: (loss: HtmlMappingLoss) => void
) => {
  const occurrences = new Map<Element, number>();
  for (const rule of artifact.prepareDocument) {
    const prepare =
      rule.declaration.prepareDocument ??
      failInvariant('Missing prepareDocument');
    prepare({
      ...getFormatContext(rule.owner, state, operationKey),
      document: root.ownerDocument,
      report: ({ element, ...diagnostic }: HtmlPrepareDiagnosticInput) => {
        if (!onLoss) {
          throw new Error(
            `Plate HTML format "${rule.owner}" reported without diagnostic collector.`
          );
        }
        let extra: Partial<HtmlMappingLoss> = {};
        if (element) {
          const occurrence = occurrences.get(element) ?? occurrences.size;
          occurrences.set(element, occurrence);
          extra = root.contains(element)
            ? { occurrence, source: htmlTreeLocation(root, element) }
            : { occurrence };
        }
        onLoss({ ...diagnostic, ...extra, owner: rule.owner });
      },
    });
  }
};
