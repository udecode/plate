import {
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
} from '../../core';
import { isUnsafeCssValue, isUnsafeStyleAttr } from '../../html/engine/spec';
import { findTopLevelCssColon, splitCssDeclarations } from '../../interchange';
import { unsafeDiag, unsupportedDiag } from '../diagnostics';
import {
  escapeMarkdownTagAttribute,
  getMarkdownTagRepair,
  getRepairImpact,
} from '../read';
import type { IrNode, MarkdownMarks } from '../types';
import {
  attrLiterals,
  type CompiledRule,
  decodeAttr,
  type DecodeRuleCtx,
  type DecodeSession,
  endsWithBr,
  extractCaption,
  getMarkdownParagraphType,
  groupInlineRuns,
  INVALID,
  isMarkdownRefusal,
  isMdxTag,
  isSingleBrHtml,
  isValidVal,
  leavesOf,
  MDX_COMMENT_RE,
  MDX_SEP,
  ONLY_BR_RE,
  readPluginRuntimeState,
  readTagRawAttributes,
  refuseMarkdown,
  reportLostTagAttrs,
  type RuleDiagnosticInput,
  STD_MEDIA,
  STD_WRAPPERS,
  stripEmptyParagraphMarkers,
  TAG_NAME_RE,
  toRuleDiag,
  withoutTrailingBr,
  WRITER_SEP,
  WRITTEN_BR,
} from './codec';
import { decodeMarkdownLine } from './lists';

const BR_TAG_RE = /<br\s*\/?>/gi;
/** Nodes with a value in a line of text. Those of other types are blocks. */
const INLINE_VALUES = new Set([
  'inlineCode',
  'inlineMath',
  'mdxTextExpression',
]);
/** Blocks with text in them, and no paragraph around it. */
const TEXT_BLOCKS = new Set(['heading', 'tableCell']);
const PARTS = new Set(['listItem', 'tableCell', 'tableRow']);
const HTML_COMMENT_RE = /^\s*<!--[\s\S]*?-->\s*$/;
const policySev = (s: DecodeSession) =>
  s.lossPolicy === 'allow' ? ('warning' as const) : ('error' as const);

type DecodedChildrenCache = { children?: Descendant[] };

const makeDecodeCtx = (
  rule: CompiledRule,
  node: IrNode,
  marks: MarkdownMarks,
  session: DecodeSession,
  decodedCache?: DecodedChildrenCache
): DecodeRuleCtx => {
  const { codec } = session;
  const aliases = rule.declaration.attributes ?? {};
  const owned = rule.ownedKeys.map((key) => ({
    attribute: aliases[key] ?? key,
    key,
  }));
  const report = (input: RuleDiagnosticInput) =>
    session.report(
      toRuleDiag(
        input,
        rule.owner,
        'parse',
        session.lossPolicy,
        node.name ?? node.type,
        { source: session.sourceLocation(node) }
      )
    );
  return {
    caption: (n) => extractCaption(n, codec),
    decode: (ch, m = marks) => {
      if (ch.length === 0) return [{ text: '' }];
      if (decodedCache && ch === node.children && m === marks) {
        return (decodedCache.children ??= decodeIrNodes(ch, m, session));
      }
      return decodeIrNodes(ch, m, session);
    },
    decodeLine: (ch, m = marks) => decodeMarkdownLine(ch, m, session),
    isBlock: codec.schema.isBlock,
    isInline: codec.schema.isInline,
    marks,
    node,
    pluginState: readPluginRuntimeState(codec.editor, codec.kit, rule.owner),
    readTagAttributes: (override = node) => {
      const attributes = readTagRawAttributes(override);
      const properties: Record<string, unknown> = {};
      const { targetType } = rule;
      if (targetType) {
        const ownedNames = new Set(
          owned.flatMap(({ attribute, key }) => [attribute, key])
        );
        const lit = attrLiterals.get(attributes);
        const readOne = (attribute: string, key: string) => {
          const raw = attributes[attribute];
          const spec = codec.schema.property({
            key,
            placement: 'element',
            type: targetType,
          })?.value;
          if (raw === undefined || !spec) return;
          const hasData = lit?.data.has(attribute);
          const typed = lit?.data.get(attribute);
          const val =
            hasData && isValidVal(spec, typed) ? typed : decodeAttr(spec, raw);
          if (val === INVALID) {
            report({
              key,
              message: `Markdown attribute "${attribute}" has an invalid value and was omitted.`,
              reason: 'invalid',
            });
            return;
          }
          if (hasData && val !== typed) lit?.read.converted.add(attribute);
          properties[key] = val;
        };
        for (const { attribute, key } of owned) readOne(attribute, key);
        for (const attr of Object.keys(attributes)) {
          if (!ownedNames.has(attr)) {
            const prop = codec.schema.property({
              key: attr,
              placement: 'element',
              type: targetType,
            });
            if (prop && prop.role !== 'metadata') readOne(attr, attr);
          }
        }
      }
      return { attributes, properties };
    },
    refuse: refuseMarkdown,
    registry: codec.registry,
    report,
    schema: codec.schema,
  };
};

const runDecodeRule = (
  rule: CompiledRule,
  node: IrNode,
  marks: MarkdownMarks,
  session: DecodeSession,
  decodedCache: DecodedChildrenCache
): Descendant[] | undefined => {
  const { declaration, owner, targetKey, targetKind, targetType } = rule;
  const drop = (
    msg: string,
    type = node.name ?? node.type,
    action: 'dropped' | 'replaced' = 'dropped'
  ) =>
    session.report(
      unsupportedDiag(
        action,
        'lossy',
        msg,
        type,
        'parse',
        policySev(session),
        owner,
        {
          source: session.sourceLocation(node),
        }
      )
    );
  if (declaration.decode) {
    const res = declaration.decode(
      makeDecodeCtx(rule, node, marks, session, decodedCache)
    );
    if (res === undefined) return undefined;
    if (isMarkdownRefusal(res)) {
      const keepFallback = isMdxTag(node) && !declaration.nestedTags?.length;
      drop(
        res.reason,
        node.name ?? node.type,
        keepFallback ? 'replaced' : 'dropped'
      );
      return keepFallback
        ? fallbackUnknownTag(node, marks, session, decodedCache.children)
        : [];
    }
    if (isMdxTag(node)) reportLostTagAttrs(node, session);
    if (
      targetKind === 'mark' &&
      targetKey &&
      !Array.isArray(res) &&
      (typeof res !== 'object' ||
        res === null ||
        (!('text' in res) && !('type' in res)))
    ) {
      return decodeIrNodes(
        node.children ?? [],
        { ...marks, [targetKey]: res },
        session
      );
    }
    const out = Array.isArray(res) ? res : [res];
    if (session.mdx && isMdxTag(node) && Object.keys(marks).length > 0) {
      const leaves = out.flatMap(leavesOf);
      if (
        leaves.length > 0 &&
        Object.entries(marks).some(([k, v]) =>
          leaves.some((l) => !Object.is(l[k], v))
        )
      ) {
        drop(
          `Markdown tag <${node.name}> cannot carry surrounding marks; they were omitted.`
        );
      }
    }
    return out;
  }
  if (targetKind === 'mark' && targetKey) {
    if (declaration.node === 'inlineCode') {
      return [
        {
          ...marks,
          [targetKey]: declaration.value ?? true,
          text: node.value ?? '',
        } as Descendant,
      ];
    }
    if (declaration.style) return undefined;
    if (isMdxTag(node)) reportLostTagAttrs(node, session);
    return decodeIrNodes(
      node.children ?? [],
      { ...marks, [targetKey]: declaration.value ?? true },
      session
    );
  }
  if (targetKind === 'element' && targetType && declaration.tag) {
    const { properties } = makeDecodeCtx(
      rule,
      node,
      marks,
      session
    ).readTagAttributes();
    reportLostTagAttrs(node, session);
    const el = session.codec.schema.element(targetType);
    const isVoid = Boolean(el?.behavior.void);
    const isInline = Boolean(el?.behavior.inline);
    const allowsText = !isVoid && !isInline && Boolean(el?.content.allowsText);
    let children: Descendant[];
    if (isVoid) {
      if ((node.children?.length ?? 0) > 0) {
        drop(
          `<${node.name}> cannot have content.`,
          node.name ?? targetType,
          'replaced'
        );
        return fallbackUnknownTag(node, marks, session);
      }
      children = [{ ...marks, text: '' }];
    } else if (isInline && node.type === 'mdxJsxTextElement') {
      children = decodeIrNodes(node.children ?? [], marks, session);
    } else if (allowsText || isInline) {
      const list = node.children ?? [];
      const decoded = list.length
        ? (decodedCache.children ??= decodeIrNodes(list, marks, session))
        : [{ text: '' }];
      const caption = extractCaption(decoded, session.codec);
      if (!caption) {
        drop(
          `<${node.name}> content must be one Markdown paragraph.`,
          node.name ?? targetType,
          'replaced'
        );
        return fallbackUnknownTag(node, marks, session, decoded);
      }
      children = [...caption];
    } else {
      children = groupInlineRuns(
        decodeIrNodes(node.children ?? [], marks, session),
        {
          isBlock: session.codec.schema.isBlock,
          paragraphType: getMarkdownParagraphType(session.codec.registry),
        }
      );
    }
    if (session.mdx && isInline && !isVoid) {
      const leaves = children.flatMap(leavesOf);
      if (
        leaves.length > 0 &&
        Object.keys(marks).length > 0 &&
        Object.entries(marks).some(([k, v]) =>
          leaves.some((l) => !Object.is(l[k], v))
        )
      ) {
        drop(
          `Markdown tag <${node.name}> cannot carry surrounding marks; they were omitted.`
        );
      }
      const hasVisibleText = leaves.some((l) => l.text.trim().length > 0);
      if (
        leaves.length > 0 &&
        !hasVisibleText &&
        Object.keys(leaves[0]).some(
          (k) =>
            k !== 'text' &&
            !(k in marks) &&
            leaves[0][k] !== undefined &&
            leaves.every((l) => Object.is(l[k], leaves[0][k]))
        )
      ) {
        drop(
          `Markdown tag <${node.name}> cannot keep inner marks separate from the tag.`
        );
      }
    }
    return [
      {
        ...properties,
        children: children.length
          ? children
          : [{ ...(isInline ? marks : {}), text: '' }],
        type: targetType,
      },
    ];
  }
  return undefined;
};

const fallbackUnknownTag = (
  node: IrNode,
  marks: MarkdownMarks,
  session: DecodeSession,
  predecoded?: Descendant[]
): Descendant[] => {
  const name = node.name ?? '';
  const attrs = (node.attributes ?? [])
    .map((a) =>
      a.type === 'mdxJsxExpressionAttribute'
        ? ` {${a.value}}`
        : a.value == null
          ? ` ${a.name}`
          : typeof a.value === 'object'
            ? ` ${a.name}={${a.value.value}}`
            : ` ${a.name}="${escapeMarkdownTagAttribute(a.value)}"`
    )
    .join('');
  if (!node.children?.length) {
    return [{ ...marks, text: `<${name}${attrs} />` }];
  }
  const inner = predecoded ?? decodeIrNodes(node.children, marks, session);
  const pType = getMarkdownParagraphType(session.codec.registry);
  return node.type === 'mdxJsxFlowElement'
    ? [
        { children: [{ text: `<${name}${attrs}>` }], type: pType },
        ...groupInlineRuns(inner, {
          isBlock: session.codec.schema.isBlock,
          paragraphType: pType,
        }),
        { children: [{ text: `</${name}>` }], type: pType },
      ]
    : [
        { ...marks, text: `<${name}${attrs}>` },
        ...inner,
        { ...marks, text: `</${name}>` },
      ];
};

const decodeIrNode = (
  node: IrNode,
  marks: MarkdownMarks,
  session: DecodeSession,
  prev: IrNode | null = null
): Descendant[] => {
  const loc = { source: session.sourceLocation(node) };
  const rep = (
    action: 'dropped' | 'replaced' | 'unwrapped',
    msg: string,
    type = node.type,
    lossless = false
  ) =>
    session.report(
      unsupportedDiag(
        action,
        lossless ? 'lossless' : 'lossy',
        msg,
        type,
        'parse',
        lossless ? 'warning' : policySev(session),
        'markdown',
        loc
      )
    );
  if (isMdxTag(node)) {
    const tag = node.name ?? '';
    const repair = getMarkdownTagRepair(node);
    if (repair && !(session.isUnfinished && repair.atEnd)) {
      session.report({
        ...getRepairImpact(session),
        code: 'markdown-tag-repair',
        message: `Markdown tag <${tag}> is ${repair.repair} and was closed at the end of its container.`,
        reason: repair.repair,
        ...loc,
        tag,
      });
    }
    if (node.type === 'mdxJsxFlowElement' && tag === 'block') {
      const { id } = readTagRawAttributes(node);
      reportLostTagAttrs(node, session);
      const children = decodeIrNodes(node.children ?? [], marks, session);
      if (
        typeof id === 'string' &&
        id.length > 0 &&
        children.length === 1 &&
        isElementNode(children[0])
      ) {
        return [{ ...children[0], id }];
      }
      rep(
        'unwrapped',
        'Markdown block identity must wrap one block with a non-empty id; the id was omitted.',
        'block',
        true
      );
      return children;
    }
  }

  const decodedCache: DecodedChildrenCache = {};
  const rules = isMdxTag(node)
    ? session.codec.decodeByTag.get(node.name ?? '')
    : session.codec.decodeByNode.get(node.type);
  if (rules) {
    if (
      isMdxTag(node) &&
      !rules[0]?.declaration.decode &&
      rules.some((r) => r.targetKind === 'mark' && r.declaration.style)
    ) {
      const rawStyle = readTagRawAttributes(node).style;
      if (typeof rawStyle === 'string' && rawStyle) {
        const nextMarks: Record<string, unknown> = { ...marks };
        let matched = false;
        let sawUnsafe = false;
        const decls = new Map<string, string>();
        for (const d of splitCssDeclarations(rawStyle)) {
          const sep = findTopLevelCssColon(d);
          if (sep === -1) continue;
          const prop = d.slice(0, sep).trim().toLowerCase();
          const val = d.slice(sep + 1).trim();
          if (isUnsafeCssValue(val) || isUnsafeStyleAttr(d)) sawUnsafe = true;
          else if (val) decls.set(prop, val);
        }
        for (const r of rules) {
          const val =
            r.targetKind === 'mark' && r.declaration.style && r.targetKey
              ? decls.get(r.declaration.style.toLowerCase())
              : undefined;
          if (val !== undefined && r.targetKey) {
            nextMarks[r.targetKey] = val;
            matched = true;
          }
        }
        if (matched || sawUnsafe) {
          if (sawUnsafe) {
            session.report(
              unsafeDiag(
                'lossy',
                `Unsafe CSS style on <${node.name}> was removed.`,
                node.name ?? 'span',
                'parse',
                policySev(session),
                loc
              )
            );
          }
          reportLostTagAttrs(node, session);
          return decodeIrNodes(node.children ?? [], nextMarks, session);
        }
      }
    }
    for (const rule of rules) {
      const decoded = runDecodeRule(rule, node, marks, session, decodedCache);
      if (decoded !== undefined) {
        if (
          isMdxTag(node) &&
          session.misplacedTags?.has(node) &&
          decoded.some((n) => session.codec.schema.isBlock(n))
        ) {
          const tag = node.name ?? '';
          rep(
            'replaced',
            `Markdown tag <${tag}> is a block in the document, so the content around it was split.`,
            tag
          );
        }
        return decoded;
      }
    }
  }

  const pType = getMarkdownParagraphType(session.codec.registry);
  if (node.type === 'text') {
    const val =
      endsWithBr(prev) && node.value?.startsWith('\n')
        ? node.value.slice(1)
        : (node.value ?? '');
    return val.includes('\n')
      ? val
          .split(/(\n)/)
          .filter(Boolean)
          .map((p) => (p === '\n' ? { text: p } : { ...marks, text: p }))
      : [{ ...marks, text: val }];
  }
  if (node.type === 'break') return [{ ...marks, text: '\n' }];
  if (node.type === 'paragraph') {
    const filtered = stripEmptyParagraphMarkers(
      withoutTrailingBr(
        (node.children ?? []).filter(
          (c, i, a) =>
            !(
              ((c.type === 'html' && c.value === WRITER_SEP) ||
                (c.type === 'mdxTextExpression' && c.value === MDX_SEP)) &&
              a[i - 1]?.type === 'html' &&
              a[i - 1]?.value === WRITTEN_BR
            )
        )
      )
    );
    const children = filtered.length
      ? decodeIrNodes(filtered, marks, session)
      : [{ text: '' }];
    const out: Descendant[] = [];
    let run: Descendant[] = [];
    const flush = (below: boolean) => {
      const says = (n: Descendant) =>
        !isTextNode(n) || /[^ \t\r\n]/.test(n.text);
      const nl = (n: Descendant) => isTextNode(n) && /[\r\n]/.test(n.text);
      const first = run.findIndex(says);
      const end = run.findLastIndex(says) + 1;
      const kept =
        end === 0
          ? out.length > 0 || below
            ? []
            : run
          : run.slice(
              out.length > 0 && run.slice(0, first).some(nl) ? first : 0,
              below && run.slice(end).some(nl) ? end : undefined
            );
      if (kept.length) out.push({ children: kept, type: pType });
      run = [];
    };
    for (const c of children) {
      if (isElementNode(c) && session.codec.schema.isBlock(c)) {
        flush(true);
        out.push(c);
      } else run.push(c);
    }
    flush(false);
    return out;
  }
  if (node.type === 'html') {
    const val = node.value ?? '';
    const repair = getMarkdownTagRepair(node);
    if (repair) {
      if (repair.reported) {
        session.report({
          ...getRepairImpact(session),
          code: 'markdown-tag-repair',
          message: `Markdown tag ${val} is ${repair.repair} and was kept as text.`,
          reason: repair.repair,
          ...loc,
          tag: TAG_NAME_RE.exec(val)?.[1] ?? val,
        });
      }
      return [{ ...marks, text: val }];
    }
    if (ONLY_BR_RE.test(val)) return [{ text: val.replace(BR_TAG_RE, '\n') }];
    if (HTML_COMMENT_RE.test(val)) {
      rep('dropped', 'Markdown HTML comment was omitted.', 'html', true);
      return [];
    }
    rep(
      'replaced',
      'Markdown raw HTML has no installed mapping and was kept as text.',
      'html',
      true
    );
    const leaf = { ...marks, text: val };
    return session.flowHtmlBlocks?.has(node)
      ? [{ children: [leaf], type: pType }]
      : [leaf];
  }
  if (
    (node.type === 'mdxFlowExpression' || node.type === 'mdxTextExpression') &&
    MDX_COMMENT_RE.test(node.value ?? '')
  ) {
    rep('dropped', 'MDX comment was omitted.', node.type, true);
    return [];
  }
  if (isMdxTag(node)) {
    const tag = node.name || node.type;
    if (STD_WRAPPERS.has(tag)) {
      rep(
        'unwrapped',
        `Markdown HTML wrapper <${tag}> was not accepted by an installed mapping and was unwrapped.`,
        tag,
        true
      );
      readTagRawAttributes(node);
      reportLostTagAttrs(node, session);
      return (
        decodedCache.children ??
        decodeIrNodes(node.children ?? [], marks, session)
      );
    }
    rep(
      'replaced',
      rules
        ? `Markdown tag <${tag}> was not accepted by an installed mapping and was preserved as source text.`
        : `Markdown node "${tag}" has no installed mapping and was preserved as source text.`,
      tag,
      STD_MEDIA.has(tag)
    );
    return fallbackUnknownTag(node, marks, session, decodedCache.children);
  }
  const missing = `Markdown node "${node.type}" has no installed mapping`;
  const text = /^mdx(?:Flow|Text)Expression$/.test(node.type)
    ? `{${node.value ?? ''}}`
    : node.value;
  if (text) {
    rep('replaced', `${missing} and was kept as text.`);
    const leaf = { ...marks, text };
    return INLINE_VALUES.has(node.type)
      ? [leaf]
      : [{ children: [leaf], type: pType }];
  }
  const isEmpty = !node.children?.length;
  // The list or the table that a part is in has told it already.
  if (!PARTS.has(node.type)) {
    rep(
      isEmpty ? 'dropped' : 'unwrapped',
      isEmpty ? `${missing}.` : `${missing}, so only its content was kept.`
    );
  }
  if (isEmpty) return [];
  return TEXT_BLOCKS.has(node.type)
    ? decodeIrNode({ ...node, type: 'paragraph' }, marks, session)
    : decodeIrNodes(node.children ?? [], marks, session);
};

export const decodeIrNodes = (
  nodes: readonly IrNode[],
  marks: MarkdownMarks,
  session: DecodeSession,
  prev: IrNode | null = null
): Descendant[] =>
  nodes.flatMap((n, i) =>
    decodeIrNode(n, marks, session, i === 0 ? prev : nodes[i - 1])
  );

export type MarkdownPart = Readonly<{
  nodes: readonly Descendant[];
  root: IrNode;
}>;

export const decodeIrRoots = (
  roots: readonly IrNode[],
  session: DecodeSession,
  previous: IrNode | null = null
): MarkdownPart[] => {
  let before = previous;
  return roots.map((child) => {
    const root: IrNode = isSingleBrHtml(child)
      ? {
          children: [{ type: 'text', value: '' }],
          position: child.position,
          type: 'paragraph',
        }
      : child;
    const nodes = decodeIrNode(root, {}, session, before);
    before = root;
    return { nodes, root };
  });
};
