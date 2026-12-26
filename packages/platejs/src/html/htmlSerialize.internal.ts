import {
  type ContentSlice,
  type Descendant,
  type DocumentValue as EditorDocumentValue,
  type Editor,
  type ElementNode as EditorElement,
  getNodeAt,
  type Path,
  type RootKey,
  sameValue as isEqual,
  type TextNode,
  isElementNode,
  isTextNode,
} from '../core';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import {
  isSafeStyleAttribute,
  isSafeStyleValue,
} from '../interchange/css-safety';
import { VOID_HTML_TAGS, words } from './html-scan';
import { HTML_ATTRIBUTE_RE, normalizeStyleName } from './htmlMatcher.internal';
import {
  type CompiledHtmlProperty,
  type CompiledHtmlRule,
  type CompiledHtmlSerializerIndex,
  HTML_CONTENT_TOKEN,
  type HtmlMappingLoss,
  type HtmlUnsafeOutput,
  type HtmlUnsafeReport,
  isRecord,
  type MutableHtmlNode,
  ruleClaimKeys,
} from './htmlRules.internal';
import {
  decideHtmlAttribute,
  HTML_UNSAFE_TAGS,
  type HtmlUnsafeRemoval,
} from './htmlSafety';
import {
  failInvariant,
  type FormatContext,
  type HtmlContentToken,
  type HtmlMappingContext,
  type HtmlMappingDiagnosticInput,
  reportEditorLifecycleError,
} from './mapping';

export class ReportedHtmlEncodeError extends Error {
  override name = 'ReportedHtmlEncodeError';
}

const NODE_FIELDS = words('attributes children patchTarget style tag');
const PATCH_FIELDS = words('attributes children style tag');
const WRAPPER_FIELDS = words('attributes style tag');
const TAG_RE = /^[a-z][a-z0-9-]*$/;
const STYLE_NAME_RE = /^(?:--[A-Za-z_][A-Za-z0-9_-]*|-?[a-z][a-z0-9-]*)$/;

const normalizeHtmlValue = (
  value: unknown,
  label: string
): boolean | number | string | null => {
  if (value === undefined || value === null || value === false) return null;
  if (
    value !== true &&
    typeof value !== 'string' &&
    typeof value !== 'number'
  ) {
    throw new Error(`${label} invalid type`);
  }
  if (typeof value === 'number' && !Number.isFinite(value)) {
    throw new Error(`${label} non-finite`);
  }
  return value;
};

const setWrite = <T>(
  writes: Map<string, T>,
  key: string,
  value: T,
  label: string
) => {
  if (writes.has(key) && !isEqual(writes.get(key), value)) {
    throw new Error(`Conflicting ${label} "${key}"`);
  }
  writes.set(key, value);
};

const compileWrites = (
  value: Record<string, unknown>,
  label: string,
  tag: string,
  onUnsafe: HtmlUnsafeReport
): Pick<MutableHtmlNode, 'attributeWrites' | 'styleWrites'> => {
  const attributeWrites = new Map<string, boolean | number | string | null>();
  const styleWrites = new Map<string, number | string | null>();

  if (value.attributes !== undefined) {
    if (!isRecord(value.attributes)) throw new Error(`${label} attributes`);
    for (const [rawName, rawValue] of Object.entries(value.attributes)) {
      const name = rawName.toLowerCase();
      if (
        !HTML_ATTRIBUTE_RE.test(name) ||
        name.startsWith('on') ||
        name === 'srcdoc'
      ) {
        throw new Error(`${label} unsafe attr "${rawName}"`);
      }
      const normalized = normalizeHtmlValue(rawValue, `${label} ${name}`);
      if (name === 'style' && typeof normalized === 'string') {
        if (!isSafeStyleAttribute(normalized)) {
          onUnsafe({
            action: 'removed',
            impact: 'lossy',
            kind: 'style',
            message: `Removed unsafe HTML attribute "${rawName}" from <${tag}>.`,
          });
          continue;
        }
        setWrite(attributeWrites, name, normalized, 'attribute');
        continue;
      }
      const decision =
        typeof normalized === 'string'
          ? decideHtmlAttribute(tag, name, normalized)
          : undefined;
      if (decision && 'removal' in decision) {
        onUnsafe(decision.removal);
        continue;
      }
      setWrite(
        attributeWrites,
        name,
        decision && 'value' in decision ? decision.value : normalized,
        'attribute'
      );
    }
  }
  if (value.style !== undefined) {
    if (!isRecord(value.style) || attributeWrites.has('style')) {
      throw new Error(`${label} invalid style`);
    }
    for (const [rawName, rawValue] of Object.entries(value.style)) {
      const name = normalizeStyleName(rawName);
      if (!STYLE_NAME_RE.test(name)) {
        throw new Error(`${label} unsafe style "${rawName}"`);
      }
      const normalized = normalizeHtmlValue(rawValue, `${label} ${name}`);
      if (normalized === true) throw new Error(`${label} bool style`);
      if (typeof normalized === 'string' && !isSafeStyleValue(normalized)) {
        onUnsafe({
          action: 'removed',
          impact: 'lossy',
          kind: 'style',
          message: `Removed unsafe CSS value for "${name}" from <${tag}>.`,
        });
        continue;
      }
      setWrite(styleWrites, name, normalized, 'style');
    }
  }
  return { attributeWrites, styleWrites };
};

const checkFields = (
  value: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  label: string
) => {
  for (const f of Object.keys(value)) {
    if (!allowed.has(f)) throw new Error(`Unknown ${label} field "${f}"`);
  }
};

const compileNodeSpec = (
  value: unknown,
  seen: WeakSet<object>,
  onUnsafe: HtmlUnsafeReport,
  rootTokens: ReadonlyMap<unknown, RootKey> = new Map()
): MutableHtmlNode => {
  const isToken = (c: unknown): c is HtmlContentToken =>
    c === HTML_CONTENT_TOKEN || rootTokens.has(c);
  if (!isRecord(value) || seen.has(value)) {
    throw new Error('Invalid or cyclic HTML node spec');
  }
  seen.add(value);
  checkFields(value, NODE_FIELDS, 'spec');
  if (typeof value.tag !== 'string') throw new Error('Spec tag must be string');
  const tag = value.tag.toLowerCase();
  if (!TAG_RE.test(tag) || HTML_UNSAFE_TAGS.has(tag)) {
    throw new Error(`Unsafe tag "${value.tag}"`);
  }
  if (value.patchTarget !== undefined && value.patchTarget !== true) {
    throw new Error('Invalid patchTarget');
  }
  const writes = compileWrites(value, 'HTML spec', tag, onUnsafe);
  const inputChildren =
    value.children === undefined
      ? VOID_HTML_TAGS.has(tag)
        ? []
        : [HTML_CONTENT_TOKEN]
      : isToken(value.children)
        ? [value.children]
        : value.children;
  if (!Array.isArray(inputChildren)) throw new Error('Invalid spec children');
  const children = inputChildren.map((child) => {
    if (isToken(child)) return child;
    if (isRecord(child) && Object.keys(child).length === 1 && 'text' in child) {
      if (typeof child.text !== 'string') {
        throw new Error('Invalid literal text');
      }
      return { text: child.text };
    }
    return compileNodeSpec(child, seen, onUnsafe, rootTokens);
  });
  return { ...writes, children, patchTarget: value.patchTarget === true, tag };
};

const findPatchTarget = (root: MutableHtmlNode) => {
  const targets: MutableHtmlNode[] = [];
  const visit = (node: MutableHtmlNode) => {
    if (node.patchTarget) targets.push(node);
    for (const c of node.children) {
      if (c !== HTML_CONTENT_TOKEN && 'tag' in c) visit(c);
    }
  };
  visit(root);
  if (targets.length > 1) throw new Error('Duplicate patchTarget');
  return targets[0] ?? root;
};

const applyPatch = (
  target: MutableHtmlNode,
  value: unknown,
  onUnsafe: HtmlUnsafeReport
) => {
  if (!isRecord(value)) throw new Error('Invalid patch');
  checkFields(value, PATCH_FIELDS, 'patch');
  if (value.tag !== undefined || value.children !== undefined) {
    throw new Error('Patch cannot set tag/children');
  }
  const writes = compileWrites(value, 'HTML patch', target.tag, onUnsafe);
  if (
    (target.attributeWrites.has('style') && writes.styleWrites.size) ||
    (target.styleWrites.size && writes.attributeWrites.has('style'))
  ) {
    throw new Error('Conflicting style channels');
  }
  for (const [k, v] of writes.attributeWrites) {
    setWrite(target.attributeWrites, k, v, 'attribute');
  }
  for (const [k, v] of writes.styleWrites) {
    setWrite(target.styleWrites, k, v, 'style');
  }
};

const escAttr = (v: string) => escapeHtmlAttr(v).replaceAll('\r', '&#13;');

const renderNodeSpec = (
  root: MutableHtmlNode,
  content: string,
  allowVoidRoot = false,
  rootContent: ReadonlyMap<unknown, string> = new Map()
) => {
  let contentTokens = 0;
  const placedRoots = new Set<unknown>();
  const render = (node: MutableHtmlNode): string => {
    const attrs = [...node.attributeWrites.entries()]
      .filter(([, v]) => v !== null)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, v]) =>
        v === true ? ` ${name}` : ` ${name}="${escAttr(String(v))}"`
      );
    const styles = [...node.styleWrites.entries()]
      .filter(([, v]) => v !== null)
      .sort(([a], [b]) => a.localeCompare(b));
    if (styles.length) {
      attrs.push(
        ` style="${escAttr(styles.map(([n, v]) => `${n}: ${String(v)}`).join('; '))}"`
      );
    }
    const open = `<${node.tag}${attrs.join('')}>`;
    if (VOID_HTML_TAGS.has(node.tag)) {
      if (node.children.length) {
        throw new Error(`Void "${node.tag}" has children`);
      }
      return open;
    }
    const children = node.children
      .map((child) => {
        if (child === HTML_CONTENT_TOKEN) {
          contentTokens += 1;
          return content;
        }
        const rooted = rootContent.get(child);
        if (rooted !== undefined) {
          if (placedRoots.has(child)) throw new Error('Duplicate content root');
          placedRoots.add(child);
          return rooted;
        }
        if ('text' in child) return escapeHtmlText(child.text);
        if ('tag' in child) return render(child);
        throw new Error('Invalid spec child');
      })
      .join('');
    return `${open}${children}</${node.tag}>`;
  };
  const html = render(root);
  if (VOID_HTML_TAGS.has(root.tag) && !allowVoidRoot) {
    throw new Error(`Non-void element encoded as void "${root.tag}"`);
  }
  if (!VOID_HTML_TAGS.has(root.tag) && contentTokens !== 1) {
    throw new Error('Spec must consume content token once');
  }
  return html;
};

const readEffectiveProp = (
  node: EditorElement | TextNode,
  key: string,
  property: Pick<
    NonNullable<ReturnType<HtmlMappingContext['property']>>,
    'role' | 'value'
  >
) => {
  const d = property.value;
  const value =
    node[key] === undefined && 'default' in d ? d.default : node[key];
  return value === undefined ||
    (d.omitDefault && 'default' in d && isEqual(value, d.default))
    ? undefined
    : value;
};

const propVal = (
  node: EditorElement | TextNode,
  property: CompiledHtmlProperty,
  state: HtmlMappingContext,
  parentType: string | null
) => {
  const type = isElementNode(node) ? node.type : parentType;
  const compiled = state.property({
    key: property.key,
    placement: property.property.placement,
    ...(type ? { type } : {}),
  });
  return !compiled ||
    compiled.id !== property.id ||
    compiled.role === 'metadata'
    ? undefined
    : readEffectiveProp(node, property.key, compiled);
};

const readNamedChildren = (doc: EditorDocumentValue, root: string) =>
  doc.roots && Object.hasOwn(doc.roots, root) ? doc.roots[root] : [];

type HtmlEncodeOperation = Readonly<{
  document?: EditorDocumentValue;
  getFormatContext: FormatContext;
  onLoss?: (loss: HtmlMappingLoss) => void;
  onUnsafe: (removal: HtmlUnsafeOutput) => void;
  operationKey: object;
  readRoots?: Set<RootKey>;
  reportMappingErrors?: boolean;
}>;

const reportUnclaimedProperties = (
  node: EditorElement | TextNode,
  parentType: string | null,
  claimed: ReadonlySet<string>,
  state: HtmlMappingContext,
  path: Path,
  root: RootKey,
  onLoss?: (loss: HtmlMappingLoss) => void
) => {
  const isEl = isElementNode(node);
  const placement = isEl ? 'element' : 'text';
  const type = isEl ? node.type : parentType;
  const reported = new Set<string>();
  const check = (
    key: string,
    property: NonNullable<ReturnType<HtmlMappingContext['property']>>
  ) => {
    if (
      claimed.has(property.id) ||
      reported.has(property.id) ||
      property.role !== 'content' ||
      readEffectiveProp(node, key, property) === undefined
    ) {
      return;
    }
    reported.add(property.id);
    const message = `No HTML mapping represents content property "${key}" on ${isEl ? `"${node.type}"` : 'text'}; it was omitted.`;
    if (!onLoss) throw new Error(message);
    onLoss({
      action: 'dropped',
      kind: 'attribute',
      message,
      model: { path, property: key, root },
      owner: 'core:html',
    });
  };
  for (const key of Object.keys(node)) {
    if (key === 'children' || key === 'text' || key === 'type') continue;
    const p = state.property({ key, placement, ...(type ? { type } : {}) });
    if (p) check(key, p);
  }
  for (const p of state.properties) {
    if (
      p.placement !== placement ||
      typeof p.key !== 'string' ||
      (type && !p.matches(type)) ||
      (!isEl &&
        state.property({
          key: p.key,
          placement: 'text',
          ...(parentType ? { type: parentType } : {}),
        })?.id !== p.id)
    ) {
      continue;
    }
    check(p.key, p);
  }
};

const writesHtml = (patch: unknown) =>
  isRecord(patch) &&
  [patch.attributes, patch.style].some(
    (w) =>
      isRecord(w) &&
      Object.values(w).some((v) => v !== undefined && v !== null && v !== false)
  );

const compileWrapperSpec = (
  value: unknown,
  onUnsafe: HtmlUnsafeReport
): MutableHtmlNode => {
  if (!isRecord(value)) throw new Error('Invalid wrapper');
  checkFields(value, WRAPPER_FIELDS, 'wrapper');
  return compileNodeSpec(
    { ...value, children: HTML_CONTENT_TOKEN },
    new WeakSet(),
    onUnsafe
  );
};

export const encodeCompiledHtml = (
  editor: Editor,
  slice: ContentSlice,
  serializerIndex: CompiledHtmlSerializerIndex,
  state: HtmlMappingContext,
  operation: HtmlEncodeOperation
) => {
  const reportMappingErrors = operation.reportMappingErrors ?? true;
  const document = operation.document ?? {
    children: slice.content,
    ...(slice.roots ? { roots: slice.roots } : {}),
  };

  const withRule = <T>(
    rule: CompiledHtmlRule,
    node: EditorElement | TextNode,
    parentType: string | null,
    run: () => T
  ): T => {
    try {
      return run();
    } catch (error) {
      if (!reportMappingErrors) throw error;
      reportEditorLifecycleError({
        cause: new Error(
          `Plate HTML encode failed for "${rule.owner}", node "${isTextNode(node) ? (parentType ?? 'text') : node.type}", claims "${ruleClaimKeys(rule).join(', ')}".`,
          { cause: error }
        ),
        editor,
        key: `${rule.owner}:html:encode`,
        phase: 'encode',
      });
      throw new ReportedHtmlEncodeError();
    }
  };

  const reportLoss = (path: Path, root: RootKey) =>
    operation.onLoss
      ? (loss: HtmlMappingLoss) =>
          operation.onLoss?.(
            loss.model ? loss : { ...loss, model: { path, root } }
          )
      : undefined;

  const makeCtx = (
    rule: CompiledHtmlRule,
    node: EditorElement | TextNode,
    parentType: string | null,
    path: Path,
    root: RootKey,
    contentRoot: (slot: string) => HtmlContentToken,
    onLoss?: (loss: HtmlMappingLoss) => void
  ) => {
    const values = new Map<string, unknown>();
    for (const p of rule.properties) {
      const v = propVal(node, p, state, parentType);
      if (v !== undefined) values.set(p.key, v);
    }
    const baseCtx = {
      ...operation.getFormatContext(rule.owner, state, operation.operationKey),
      document,
      node,
      parent:
        path.length > 1
          ? getNodeAt(
              root === 'main'
                ? document.children
                : readNamedChildren(document, root),
              path.slice(0, -1)
            )
          : null,
      path,
      report: (diagnostic: HtmlMappingDiagnosticInput) => {
        if (!onLoss) {
          throw new Error(`Format "${rule.owner}" has no diagnostic collector`);
        }
        onLoss({ ...diagnostic, model: { path, root }, owner: rule.owner });
      },
      root,
    };
    const preserved = new Set<string>();
    const preserve = (...keys: readonly string[]) => {
      for (const key of keys) {
        const id = rule.propertyIdsByKey.get(key);
        if (id === undefined) {
          throw new Error(
            `Plate HTML mapping "${rule.owner}" cannot preserve "${key}": it is not a property of its target.`
          );
        }
        preserved.add(id);
      }
    };
    const structural = rule.kind === 'element' || rule.createsElement;
    return {
      context: structural
        ? { ...baseCtx, content: HTML_CONTENT_TOKEN, contentRoot, preserve }
        : rule.properties.length === 1
          ? { ...baseCtx, value: values.get(rule.properties[0].key) }
          : { ...baseCtx, preserve, values: Object.fromEntries(values) },
      hasValues: values.size > 0,
      retain: (claimed: Set<string>) => {
        for (const id of !structural && rule.properties.length === 1
          ? [rule.properties[0].id]
          : preserved) {
          claimed.add(id);
        }
      },
    };
  };

  const renderWrappers = (
    initialHtml: string,
    wrappers: ReadonlyArray<
      Readonly<{ root: MutableHtmlNode; rule: CompiledHtmlRule }>
    >,
    node: EditorElement | TextNode,
    parentType: string | null
  ) => {
    let html = initialHtml;
    for (let i = wrappers.length - 1; i >= 0; i -= 1) {
      const w = wrappers[i];
      html = withRule(w.rule, node, parentType, () =>
        renderNodeSpec(w.root, html)
      );
    }
    return html;
  };

  const encodeRoot = (root: RootKey) =>
    readNamedChildren(document, root)
      .map((n, i) => encodeNode(n, null, [i], [i], root))
      .join('');

  const encodeNode = (
    node: Descendant,
    parentType: string | null,
    modelPath: Path,
    sourcePath: Path,
    root: RootKey
  ): string => {
    const path = state.nodes.path(node) ?? sourcePath;
    const onLoss = reportLoss(path, root);
    const makeUnsafe = (p: Path) => (removal: HtmlUnsafeRemoval) =>
      operation.onUnsafe({ ...removal, model: { path: p, root } });
    const onUnsafe = makeUnsafe(path);
    const rootTokens = new Map<unknown, RootKey>();
    const contentRoot = (slot: string) => {
      const named = isElementNode(node)
        ? state.schema.getElementContentRoots(node)[slot]
        : undefined;
      if (named === undefined) {
        throw new Error(`Unknown content root "${slot}"`);
      }
      const token: HtmlContentToken = { __htmlContentToken: true };
      rootTokens.set(token, named);
      return token;
    };
    const placedRoots = (spec: MutableHtmlNode): Array<[unknown, RootKey]> =>
      spec.children.flatMap((c) => {
        const named = rootTokens.get(c);
        return named !== undefined
          ? [[c, named]]
          : 'tag' in c
            ? placedRoots(c)
            : [];
      });

    const runEncode = (
      rule: CompiledHtmlRule,
      target: EditorElement | TextNode,
      targetParent: string | null,
      inv: ReturnType<typeof makeCtx>
    ) =>
      withRule(rule, target, targetParent, () =>
        (rule.declaration.encode ?? failInvariant('Missing encode'))(
          inv.context
        )
      );

    const collectTextWrappers = (
      textNode: TextNode,
      textParentType: string | null,
      textModelPath: Path,
      textSourcePath: Path
    ) => {
      const textPath = state.nodes.path(textNode) ?? textSourcePath;
      const textOnLoss = reportLoss(textPath, root);
      const textOnUnsafe = makeUnsafe(textPath);
      const collected: Array<
        Readonly<{ root: MutableHtmlNode; rule: CompiledHtmlRule }>
      > = [];
      const handled = new Set<string>();
      const claimed = new Set<string>();
      for (const rule of textParentType
        ? (serializerIndex.marksByParentType.get(textParentType) ?? [])
        : []) {
        const pending = rule.properties.filter(
          (p) =>
            !handled.has(p.id) &&
            propVal(textNode, p, state, textParentType) !== undefined
        );
        if (!pending.length) continue;
        const inv = makeCtx(
          rule,
          textNode,
          textParentType,
          textModelPath,
          root,
          contentRoot,
          textOnLoss
        );
        const wrapperRoot = withRule(rule, textNode, textParentType, () => {
          const val = (
            rule.declaration.encode ?? failInvariant('Missing encode')
          )(inv.context);
          return val === null ? null : compileWrapperSpec(val, textOnUnsafe);
        });
        for (const { id } of pending) handled.add(id);
        if (wrapperRoot !== null) {
          collected.push({ root: wrapperRoot, rule });
          inv.retain(claimed);
        }
      }
      reportUnclaimedProperties(
        textNode,
        textParentType,
        claimed,
        state,
        textPath,
        root,
        textOnLoss
      );
      return collected;
    };

    if (isTextNode(node)) {
      return renderWrappers(
        escapeHtmlText(node.text),
        collectTextWrappers(node, parentType, modelPath, sourcePath),
        node,
        parentType
      );
    }
    if (!isElementNode(node)) return '';
    const encodeChildren = () =>
      node.children
        .map((c, i) =>
          encodeNode(c, node.type, [...modelPath, i], [...path, i], root)
        )
        .join('');
    let structuralRule: CompiledHtmlRule | undefined;
    let structural: ReturnType<typeof makeCtx> | undefined;
    for (const rule of serializerIndex.elementsByType.get(node.type) ?? []) {
      const inv = makeCtx(
        rule,
        node,
        parentType,
        modelPath,
        root,
        contentRoot,
        onLoss
      );
      if (rule.createsElement && !inv.hasValues) continue;
      structuralRule = rule;
      structural = inv;
      break;
    }
    if (!structuralRule || !structural || !structuralRule.declaration.encode) {
      const content = encodeChildren();
      const message = `No HTML encoder for element "${node.type}".`;
      if (!onLoss) throw new Error(message);
      onLoss({
        action: 'unwrapped',
        kind: 'element',
        message,
        owner: 'core:html',
      });
      return content;
    }
    const encoded = withRule(structuralRule, node, parentType, () => {
      const spec = (
        structuralRule.declaration.encode ?? failInvariant('Missing encode')
      )(structural.context);
      if (spec === null) return null;
      const innerRoot = compileNodeSpec(
        spec,
        new WeakSet(),
        onUnsafe,
        rootTokens
      );
      return { patchTarget: findPatchTarget(innerRoot), root: innerRoot };
    });
    if (encoded === null) return '';

    const { patchTarget, root: innerSpec } = encoded;
    const claimed = new Set<string>();
    const handledProps = new Set(structuralRule.properties.map(({ id }) => id));
    structural.retain(claimed);
    for (const rule of serializerIndex.elementPropertiesByType.get(node.type) ??
      []) {
      const pending = rule.properties.filter(
        (p) =>
          !handledProps.has(p.id) &&
          propVal(node, p, state, parentType) !== undefined
      );
      if (!pending.length) continue;
      const inv = makeCtx(
        rule,
        node,
        parentType,
        modelPath,
        root,
        contentRoot,
        onLoss
      );
      const patch = runEncode(rule, node, parentType, inv);
      if (patch !== null) {
        applyPatch(patchTarget, patch, onUnsafe);
        if (writesHtml(patch)) inv.retain(claimed);
      }
      for (const { id } of pending) handledProps.add(id);
    }

    const wrappers: Array<
      Readonly<{ root: MutableHtmlNode; rule: CompiledHtmlRule }>
    > = [];
    for (const rule of serializerIndex.elementWrappersByType.get(node.type) ??
      []) {
      const inv = makeCtx(
        rule,
        node,
        parentType,
        modelPath,
        root,
        contentRoot,
        onLoss
      );
      if (!inv.hasValues) continue;
      const spec = runEncode(rule, node, parentType, inv);
      const wrapper =
        spec === null
          ? null
          : withRule(rule, node, parentType, () =>
              compileNodeSpec(spec, new WeakSet(), onUnsafe)
            );
      if (wrapper !== null) {
        wrappers.push({ root: wrapper, rule });
        inv.retain(claimed);
      }
    }
    reportUnclaimedProperties(
      node,
      parentType,
      claimed,
      state,
      path,
      root,
      onLoss
    );

    const markableVoidChild =
      state.schema.isVoid(node) &&
      state.schema.isInline(node) &&
      node.children.length === 1 &&
      isTextNode(node.children[0])
        ? node.children[0]
        : undefined;
    const markableVoidWrappers = markableVoidChild
      ? collectTextWrappers(
          markableVoidChild,
          node.type,
          [...modelPath, 0],
          [...path, 0]
        )
      : [];
    const rootContent = new Map(
      placedRoots(innerSpec).map(([token, named]) => {
        operation.readRoots?.add(named);
        return [token, encodeRoot(named)] as const;
      })
    );
    let html = withRule(structuralRule, node, parentType, () =>
      renderNodeSpec(
        innerSpec,
        markableVoidChild ? '' : encodeChildren(),
        state.schema.element(node.type)?.behavior.void === true,
        rootContent
      )
    );
    html = renderWrappers(html, wrappers, node, parentType);
    return markableVoidChild
      ? renderWrappers(html, markableVoidWrappers, markableVoidChild, node.type)
      : html;
  };

  return slice.content
    .map((n, i) => encodeNode(n, null, [i], [i], 'main'))
    .join('');
};
