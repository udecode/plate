import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
  type TextNode,
} from '../../core';
import { isUnsafeCssValue, isUnsafeStyleAttr } from '../../html/engine/spec';
import { findTopLevelCssColon, splitCssDeclarations } from '../../interchange';
import { sameValue } from '../../interchange/json-helpers';
import { omittedPropDiag, unsafeDiag, unsupportedDiag } from '../diagnostics';
import { isGfmAlertText } from '../safety';
import type { IrNode, IrTagAttr, MarkdownDiagnostic } from '../types';
import {
  EMPTY_PARA_TEXT,
  encodeAttr,
  type EncodeSession,
  getMarkdownParagraphLanding,
  getMarkdownParagraphType,
  groupInlineRuns,
  isMarkdownRefusal,
  isPreserved,
  landsMarkdownParagraph,
  leavesOf,
  LONE_BR,
  readPluginRuntimeState,
  refuseMarkdown,
  type RuleDiagnosticInput,
  toJsxVal,
  toRuleDiag,
  TRAILING_BR,
  WRITTEN_BR,
} from './codec';
import {
  continueMarkdownList,
  encodeMarkdownLine,
  isListElement,
  isSameMarkdownList,
  listItemDepth,
  listToIrTree,
} from './lists';

type RootKey = string;

const encodeLiteralText = (value: string, allowEmpty = false): IrNode[] => {
  const escEmpty = !allowEmpty && value.trim() === EMPTY_PARA_TEXT;
  if (!escEmpty && !value.includes('\r')) return [{ type: 'text', value }];
  return value
    .split(escEmpty ? /(\r|\u200B)/ : /(\r)/)
    .filter(Boolean)
    .map((p): IrNode =>
      p === '\r'
        ? { type: 'html', value: '&#xD;' }
        : escEmpty && p === EMPTY_PARA_TEXT
          ? { type: 'html', value: '&#x200B;' }
          : { type: 'text', value: p }
    );
};

export const reportOmittedProperties = (
  node: ElementNode,
  claimed: ReadonlySet<string>,
  session: EncodeSession,
  owner: string
) => {
  const struct = session.structureKeys.get(node);
  for (const key of Object.keys(node).sort()) {
    if (
      key === 'children' ||
      key === 'id' ||
      key === 'type' ||
      node[key] === undefined ||
      claimed.has(key) ||
      struct?.has(key) ||
      isPreserved(node, key)
    ) {
      continue;
    }
    const prop = session.codec.schema.property({
      key,
      placement: 'element',
      type: node.type,
    });
    if (
      prop?.role === 'metadata' ||
      (prop?.value?.omitDefault && sameValue(prop.value.default, node[key]))
    ) {
      continue;
    }
    session.report(
      omittedPropDiag(
        key,
        `Plate element property "${key}" on "${node.type}" is not represented in Markdown and was omitted.`,
        owner,
        'serialize',
        'unsupported',
        { model: session.modelLocation(node) }
      )
    );
  }
};

export const encodeMarkdownParagraph = (
  node: ElementNode,
  session: EncodeSession
): IrNode => {
  const emptyLeaf =
    session.preserveEmptyParagraphs &&
    node.children.length === 1 &&
    isTextNode(node.children[0]) &&
    node.children[0].text === ''
      ? ({ ...node.children[0], text: EMPTY_PARA_TEXT } as TextNode)
      : undefined;
  const sub = emptyLeaf
    ? {
        ...session,
        emptyPlaceholder: emptyLeaf,
        modelLocation: (c: Descendant) =>
          session.modelLocation(c === emptyLeaf ? node.children[0] : c),
      }
    : session;
  const children = encodePlateNodes(
    emptyLeaf ? [emptyLeaf] : node.children,
    sub,
    { hardBreaks: true }
  );
  if (children.at(-1)?.type === 'break') {
    let i = children.length - 2;
    for (; i >= 0 && children[i].type === 'break'; i -= 1) {
      children[i] = { type: 'html', value: WRITTEN_BR };
    }
    children[children.length - 1] = {
      type: 'html',
      value: session.mdx ? WRITTEN_BR : TRAILING_BR,
    };
    if (i < 0) children[0] = { type: 'html', value: LONE_BR };
  }
  return { children, type: 'paragraph' };
};

const SPANNING = new Set(['delete', 'emphasis', 'strong']);
const bareLeafOf = ({ children }: ElementNode): TextNode | null =>
  children.length === 1 && isTextNode(children[0]) && !children[0].text
    ? children[0]
    : null;
const sameContainer = (a: IrNode, b: IrNode) =>
  a.type === b.type &&
  a.name === b.name &&
  sameValue(a.attributes, b.attributes);

const takeEdgeWs = (children: IrNode[], end: 'end' | 'start'): IrNode[] => {
  const taken: IrNode[] = [];
  for (;;) {
    const idx = end === 'start' ? 0 : children.length - 1;
    const edge = children[idx];
    if (edge?.type === 'break') {
      children.splice(idx, 1);
      taken.push(edge);
      continue;
    }
    if (edge?.type !== 'text') break;
    const sp = (end === 'start' ? /^ +/ : / +$/).exec(edge.value ?? '')?.[0];
    if (!sp) break;
    taken.push({ type: 'text', value: sp });
    const rest =
      end === 'start'
        ? (edge.value ?? '').slice(sp.length)
        : (edge.value ?? '').slice(0, -sp.length);
    if (rest) children[idx] = { ...edge, value: rest };
    else children.splice(idx, 1);
  }
  return end === 'end' ? taken.reverse() : taken;
};

const withEdgesOutside = (nodes: IrNode[], own: WeakSet<IrNode>): IrNode[] =>
  nodes.flatMap((n) => {
    if (!own.has(n) || !SPANNING.has(n.type) || !n.children) return [n];
    const inner = withEdgesOutside(n.children, own);
    const before = takeEdgeWs(inner, 'start');
    const after = takeEdgeWs(inner, 'end');
    if (!inner.length) return [...before, ...after];
    const copy = { ...n, children: inner };
    own.add(copy);
    return [...before, copy, ...after];
  });

const coalescePhrasing = (nodes: IrNode[]): IrNode[] => {
  const out: IrNode[] = [];
  for (const item of nodes) {
    const n = item.children
      ? { ...item, children: coalescePhrasing(item.children) }
      : item;
    const prev = out.at(-1);
    if (
      (prev?.type === 'text' &&
        n.type === 'text' &&
        !isGfmAlertText(prev) &&
        !isGfmAlertText(n)) ||
      (prev?.type === 'inlineCode' && n.type === 'inlineCode')
    ) {
      prev.value = (prev.value ?? '') + (n.value ?? '');
    } else out.push(n);
  }
  return out;
};

const collectSplitCr = (
  nodes: readonly Descendant[],
  session: EncodeSession
): WeakSet<TextNode> => {
  const split = new WeakSet<TextNode>();
  let prev: TextNode | undefined;
  const walk = (list: readonly Descendant[]) => {
    for (const c of list) {
      if (isTextNode(c)) {
        if (!c.text) continue;
        if (prev?.text.endsWith('\r') && c.text.startsWith('\n')) {
          split.add(prev);
        }
        prev = c;
      } else if (
        session.codec.schema.isVoid(c) ||
        !leavesOf(c).some((l) => l.text.length > 0)
      ) {
        prev = undefined;
      } else walk(c.children);
    }
  };
  walk(nodes);
  return split;
};

type Mark = Readonly<{ container: IrNode; key: string }>;
type ResolvedMark =
  | Readonly<{ container: IrNode; kind: 'container' }>
  | Readonly<{ kind: 'inlineCode' }>
  | Readonly<{ kind: 'omitted'; owner: string; reason?: string }>
  | Readonly<{ kind: 'unsafe'; message: string; nodeType: string }>;
type CachedMark = Readonly<{
  diags: readonly MarkdownDiagnostic[];
  resolved: ResolvedMark;
}>;

const encodePhrasing = (
  nodes: readonly Descendant[],
  baseSession: EncodeSession,
  hardBreaks: boolean
): IrNode[] => {
  const splitCrLeaves =
    baseSession.splitCrLeaves ?? collectSplitCr(nodes, baseSession);
  const session = baseSession.splitCrLeaves
    ? baseSession
    : { ...baseSession, splitCrLeaves };
  const markCache = (session.markCache ??
    new WeakMap<TextNode, Map<string, unknown>>()) as WeakMap<
    TextNode,
    Map<string, CachedMark>
  >;

  const resolveMark = (leaf: TextNode, key: string): CachedMark => {
    let byKey = markCache.get(leaf);
    const cached = byKey?.get(key);
    if (cached) return cached;
    const store = (
      resolved: ResolvedMark,
      diags: readonly MarkdownDiagnostic[] = []
    ): CachedMark => {
      const entry = { diags, resolved };
      if (!byKey) {
        byKey = new Map();
        markCache.set(leaf, byKey);
      }
      byKey.set(key, entry);
      return entry;
    };
    const val = leaf[key];
    for (const rule of session.codec.markWriters.get(key) ?? []) {
      const d = rule.declaration;
      if (d.value !== undefined && d.value !== val) continue;
      if (d.node === 'inlineCode') return store({ kind: 'inlineCode' });
      if (d.node && SPANNING.has(d.node)) {
        return store({
          container: { children: [], type: d.node },
          kind: 'container',
        });
      }
      if (d.style && d.tag) {
        const v =
          typeof val === 'string' ||
          typeof val === 'number' ||
          typeof val === 'boolean'
            ? String(val)
            : '';
        if (isUnsafeCssValue(v) || isUnsafeStyleAttr(`${d.style}: ${v}`)) {
          return store({
            kind: 'unsafe',
            message: `Markdown style "${d.style}" on <${d.tag}> is not safe and was removed.`,
            nodeType: d.tag,
          });
        }
        return store({
          container: {
            attributes: [
              {
                name: 'style',
                type: 'mdxJsxAttribute',
                value: `${d.style}: ${v};`,
              },
            ],
            children: [],
            name: d.tag,
            type: 'mdxJsxTextElement',
          },
          kind: 'container',
        });
      }
      if (d.wrap) {
        const pending: MarkdownDiagnostic[] = [];
        const w = d.wrap({
          node: leaf,
          pluginState: readPluginRuntimeState(
            session.codec.editor,
            session.codec.kit,
            rule.owner
          ),
          refuse: refuseMarkdown,
          report: (input) => {
            pending.push(
              toRuleDiag(
                input,
                rule.owner,
                'serialize',
                session.lossPolicy,
                key,
                { model: { ...session.modelLocation(leaf), property: key } }
              )
            );
          },
          value: val,
        });
        if (w === undefined) continue;
        if (isMarkdownRefusal(w)) {
          return store(
            { kind: 'omitted', owner: rule.owner, reason: w.reason },
            pending
          );
        }
        if (w.type === 'mdxJsxTextElement') {
          const tagName = w.name ?? 'span';
          for (const attr of w.attributes ?? []) {
            if (
              !attr ||
              typeof attr !== 'object' ||
              !('name' in attr) ||
              typeof attr.name !== 'string' ||
              attr.name.toLowerCase() !== 'style'
            ) {
              continue;
            }
            if (typeof attr.value !== 'string') {
              return store(
                {
                  kind: 'unsafe',
                  message: `Markdown style attribute on <${tagName}> is not safe and was removed.`,
                  nodeType: tagName,
                },
                pending
              );
            }
            let hasUnsafe = isUnsafeStyleAttr(attr.value);
            if (!hasUnsafe) {
              for (const decl of splitCssDeclarations(attr.value)) {
                const sep = findTopLevelCssColon(decl);
                if (sep === -1) continue;
                const cssVal = decl.slice(sep + 1).trim();
                if (isUnsafeCssValue(cssVal) || isUnsafeStyleAttr(decl)) {
                  hasUnsafe = true;
                  break;
                }
              }
            }
            if (hasUnsafe) {
              return store(
                {
                  kind: 'unsafe',
                  message: `Markdown style attribute on <${tagName}> is not safe and was removed.`,
                  nodeType: tagName,
                },
                pending
              );
            }
          }
        }
        return store(
          { container: { ...w, children: [] }, kind: 'container' },
          pending
        );
      }
      if (d.tag) {
        return store({
          container: {
            attributes: [],
            children: [],
            name: d.tag,
            type: 'mdxJsxTextElement',
          },
          kind: 'container',
        });
      }
    }
    return store({ kind: 'omitted', owner: key });
  };

  const skipMark = (leaf: TextNode, key: string) =>
    key === 'text' ||
    !leaf[key] ||
    session.plainMarks.has(key) ||
    Boolean(session.enclosedMarks.get(leaf)?.has(key));

  const marksOf = (leaf: TextNode, isBare = false) => {
    const marks: Mark[] = [];
    let code = false;
    for (const key of Object.keys(leaf).sort()) {
      if (
        skipMark(leaf, key) ||
        session.codec.schema.property({ key, placement: 'text' })?.role ===
          'metadata'
      ) {
        continue;
      }
      const { diags, resolved: r } = resolveMark(leaf, key);
      for (const d of diags) session.report(d);
      if (r.kind === 'inlineCode' && !isBare) {
        code = true;
      } else if (r.kind === 'container') {
        marks.push({ container: r.container, key });
      } else if (r.kind === 'unsafe') {
        session.report(
          unsafeDiag(
            'lossy',
            r.message,
            r.nodeType,
            'serialize',
            session.lossPolicy === 'allow' ? 'warning' : 'error',
            { model: { ...session.modelLocation(leaf), property: key } }
          )
        );
      } else {
        session.report(
          omittedPropDiag(
            key,
            (r.kind === 'omitted' && r.reason) ||
              `Plate text mark "${key}" is not represented in Markdown and was omitted.`,
            r.kind === 'omitted' ? r.owner : key,
            'serialize',
            'unsupported',
            { model: { ...session.modelLocation(leaf), property: key } }
          )
        );
      }
    }
    return { code, marks };
  };

  const spanningOf = (leaves: readonly TextNode[]): Mark[] => {
    const first = leaves[0];
    if (!first) return [];
    const out: Mark[] = [];
    for (const key of Object.keys(first).sort()) {
      if (skipMark(first, key)) continue;
      const { resolved: r } = resolveMark(first, key);
      if (r.kind !== 'container' || !SPANNING.has(r.container.type)) continue;
      if (
        leaves.every((l) => {
          if (skipMark(l, key)) return false;
          const { resolved: lr } = resolveMark(l, key);
          return (
            lr.kind === 'container' && lr.container.type === r.container.type
          );
        })
      ) {
        out.push({ container: r.container, key });
      }
    }
    return out;
  };

  const items: Array<{ content: readonly IrNode[]; marks: readonly Mark[] }> =
    [];
  for (const child of nodes) {
    if (isTextNode(child)) {
      const { code, marks } = marksOf(child);
      const breakMarks = marks.filter((m) => SPANNING.has(m.container.type));
      const allowEmpty = child === session.emptyPlaceholder;
      const rawText = splitCrLeaves.has(child)
        ? child.text.slice(0, -1)
        : child.text;
      const lines = hardBreaks && !code ? rawText.split(/\r?\n/) : [rawText];
      lines.forEach((part, idx) => {
        if (idx > 0) {
          items.push({ content: [{ type: 'break' }], marks: breakMarks });
        }
        if (part) {
          items.push({
            content: code
              ? [{ type: 'inlineCode', value: part }]
              : encodeLiteralText(part, allowEmpty),
            marks,
          });
        }
      });
      continue;
    }
    const leaves = leavesOf(child);
    const spanning = spanningOf(leaves);
    let sub = session;
    if (spanning.length) {
      const enclosedMarks = new WeakMap<TextNode, Set<string>>();
      for (const l of leaves) {
        enclosedMarks.set(
          l,
          new Set([
            ...(session.enclosedMarks.get(l) ?? []),
            ...spanning.map((m) => m.key),
          ])
        );
      }
      sub = { ...session, enclosedMarks };
    }
    const content = encodeElementWithReport(child, sub);
    const bare = bareLeafOf(child);
    const isLabel = content.some(
      (c) => c.type === 'link' && (c.children?.length ?? 0) > 0
    );
    items.push({
      content,
      marks: !bare ? spanning : isLabel ? [] : marksOf(bare, true).marks,
    });
  }

  const carries = (item: (typeof items)[number] | undefined, m: Mark) =>
    !!item?.marks.some(
      (o) => o.key === m.key && sameContainer(o.container, m.container)
    );
  const runEnds = items.map(() => new Map<string, number>());
  for (let i = items.length - 1; i >= 0; i -= 1) {
    for (const m of items[i].marks) {
      runEnds[i].set(
        m.key,
        carries(items[i + 1], m) ? (runEnds[i + 1].get(m.key) ?? i) : i
      );
    }
  }
  const root: IrNode[] = [];
  const own = new WeakSet<IrNode>();
  const open: Array<{ mark: Mark; node: IrNode }> = [];
  const target = () => open.at(-1)?.node.children ?? root;
  const orderOf = (m: Mark) =>
    m.container.type === 'emphasis' ? 0 : m.container.type === 'strong' ? 1 : 2;
  items.forEach((item, i) => {
    const cut = open.findIndex((e) => !carries(item, e.mark));
    if (cut !== -1) open.splice(cut);
    const opening = item.marks
      .filter((m) => !open.some((e) => e.mark.key === m.key))
      .sort(
        (a, b) =>
          (runEnds[i].get(b.key) ?? i) - (runEnds[i].get(a.key) ?? i) ||
          orderOf(a) - orderOf(b)
      );
    for (const mark of opening) {
      const node: IrNode = { ...mark.container, children: [] };
      own.add(node);
      target().push(node);
      open.push({ mark, node });
    }
    target().push(...item.content);
  });
  return coalescePhrasing(withEdgesOutside(root, own));
};

export type EncodedElement = Readonly<{
  claimed: ReadonlySet<string>;
  nodes: readonly IrNode[];
  owner: string;
}>;

const readPlainInline = (nodes: readonly Descendant[]): string | null => {
  let out = '';
  for (const n of nodes) {
    if (
      !isTextNode(n) ||
      Object.keys(n).some((k) => k !== 'text' && Boolean(n[k]))
    ) {
      return null;
    }
    out += n.text;
  }
  return out;
};

const isSingleEmptyDefaultPara = (
  children: readonly Descendant[],
  pType: string
) =>
  children.length === 1 &&
  isElementNode(children[0]) &&
  children[0].type === pType &&
  Object.keys(children[0]).every(
    (k) => k === 'children' || k === 'id' || k === 'type'
  ) &&
  children[0].children.length === 1 &&
  isTextNode(children[0].children[0]) &&
  children[0].children[0].text === '' &&
  Object.keys(children[0].children[0]).length === 1;

const encodeElement = (
  node: ElementNode,
  session: EncodeSession
): EncodedElement | undefined => {
  const { codec } = session;
  const pType = getMarkdownParagraphType(codec.registry);
  for (const rule of codec.encodeByType.get(node.type) ?? []) {
    const claimed = new Set<string>();
    const aliases = rule.declaration.attributes ?? {};
    const owned = rule.ownedKeys.map((key) => ({
      attribute: aliases[key] ?? key,
      key,
    }));
    const writeAttr = (
      attrs: IrTagAttr[],
      attr: string,
      key: string,
      val: unknown
    ) => {
      if (val === undefined) return;
      const spec = codec.schema.property({
        key,
        placement: 'element',
        type: node.type,
      })?.value;
      if (spec?.omitDefault && sameValue(spec.default, val)) {
        claimed.add(key);
        return;
      }
      const enc = encodeAttr(spec, val);
      if (enc === undefined) return;
      attrs.push({
        name: attr,
        type: 'mdxJsxAttribute',
        value: toJsxVal(enc, val, session.mdx),
      });
      claimed.add(key);
    };
    const encodeNodeAttributes = (): IrTagAttr[] => {
      const attrs: IrTagAttr[] = [];
      const ownedNames = new Set(
        owned.flatMap(({ attribute, key }) => [attribute, key])
      );
      const struct = session.structureKeys.get(node);
      for (const { attribute, key } of owned) {
        if (!struct?.has(key)) writeAttr(attrs, attribute, key, node[key]);
      }
      for (const key of Object.keys(node).sort()) {
        if (
          key === 'children' ||
          key === 'id' ||
          key === 'type' ||
          ownedNames.has(key) ||
          struct?.has(key)
        ) {
          continue;
        }
        const prop = codec.schema.property({
          key,
          placement: 'element',
          type: node.type,
        });
        if (prop && prop.role !== 'metadata') {
          writeAttr(attrs, key, key, node[key]);
        }
      }
      return attrs;
    };
    if (rule.declaration.encode) {
      const localDiags: MarkdownDiagnostic[] = [];
      const localRoots = new Set<RootKey>();
      const localSession: EncodeSession = {
        ...session,
        readRoots: localRoots,
        report: (d) => {
          localDiags.push(d);
        },
      };
      const localReport = (input: RuleDiagnosticInput) => {
        localDiags.push(
          toRuleDiag(
            input,
            rule.owner,
            'serialize',
            session.lossPolicy,
            node.type,
            { model: session.modelLocation(node) }
          )
        );
      };
      const readRoot = (r: RootKey) => {
        localRoots.add(r);
        const rootsMap = session.document.roots;
        return rootsMap && Object.hasOwn(rootsMap, r) ? rootsMap[r] : undefined;
      };
      const res = rule.declaration.encode({
        contentRoot: (slot: string) => {
          const key = node.childRoots?.[slot];
          return key ? readRoot(key) : undefined;
        },
        document: session.document,
        encode: (n) => encodePlateNodes(n, localSession),
        encodeAttributes: (props) => {
          const attrs: IrTagAttr[] = [];
          for (const [k, v] of Object.entries(props)) {
            writeAttr(attrs, aliases[k] ?? k, k, v);
          }
          return attrs;
        },
        encodeFlow: (n) => encodePlateNodes(n, localSession),
        encodeLine: (n) => encodeMarkdownLine(n, localSession, localReport),
        encodeNodeAttributes,
        encodePhrasing: (n) => {
          const mapped =
            n.length === 1 &&
            isTextNode(n[0]) &&
            !localSession.modelLocation(n[0]) &&
            isTextNode(node.children[0])
              ? {
                  ...localSession,
                  modelLocation: (c: Descendant) =>
                    session.modelLocation(c === n[0] ? node.children[0] : c),
                }
              : localSession;
          return encodePhrasing(n, mapped, session.mdx);
        },
        isBlock: codec.schema.isBlock,
        isInline: codec.schema.isInline,
        node,
        path: session.modelLocation(node)?.path ?? [],
        pluginState: readPluginRuntimeState(
          codec.editor,
          codec.kit,
          rule.owner
        ),
        preserve: (...keys) => {
          for (const k of keys) claimed.add(k);
        },
        readPlainInline,
        readRoot,
        refuse: refuseMarkdown,
        registry: codec.registry,
        report: localReport,
        roots: session.document.roots,
        schema: codec.schema,
      });
      if (res === undefined) continue;
      for (const r of localRoots) session.readRoots.add(r);
      for (const d of localDiags) session.report(d);
      if (isMarkdownRefusal(res)) {
        session.report(
          unsupportedDiag(
            'dropped',
            'lossy',
            res.reason,
            node.type,
            'serialize',
            session.lossPolicy === 'allow' ? 'warning' : 'error',
            rule.owner,
            { model: session.modelLocation(node) }
          )
        );
        return { claimed, nodes: [], owner: rule.owner };
      }
      return {
        claimed,
        nodes: Array.isArray(res) ? res : [res],
        owner: rule.owner,
      };
    }
    if (rule.declaration.tag) {
      const el = codec.schema.element(node.type);
      const isInline = codec.schema.isInline(node);
      const isVoid = codec.schema.isVoid(node);
      const allowsText =
        !isVoid && !isInline && Boolean(el?.content?.allowsText);
      let children: IrNode[];
      if (isVoid) children = [];
      else if (isInline) {
        children = encodePhrasing(node.children, session, session.mdx);
        if (session.mdx) {
          children = children.map((c) =>
            c.type === 'break' ? { type: 'html', value: WRITTEN_BR } : c
          );
        }
      } else if (allowsText) {
        const phrasing = encodePhrasing(node.children, session, true);
        children = phrasing.length
          ? [{ children: phrasing, type: 'paragraph' }]
          : [];
      } else {
        children = isSingleEmptyDefaultPara(node.children, pType)
          ? []
          : encodePlateNodes(node.children, session);
      }
      return {
        claimed,
        nodes: [
          {
            attributes: encodeNodeAttributes(),
            children,
            name: rule.declaration.tag,
            type: isInline ? 'mdxJsxTextElement' : 'mdxJsxFlowElement',
          },
        ],
        owner: rule.owner,
      };
    }
  }
  const loc = session.modelLocation(node);
  const isLanded =
    landsMarkdownParagraph(codec.registry) &&
    loc?.root === undefined &&
    loc?.path?.length === 1 &&
    node.children.every((c) => isTextNode(c) || codec.schema.isInline(c)) &&
    getMarkdownParagraphLanding(codec.schema, loc.path[0])?.type === node.type;
  if (node.type === pType || isLanded) {
    return {
      claimed: new Set(),
      nodes: [encodeMarkdownParagraph(node, session)],
      owner: 'markdown',
    };
  }
  if (session.clipboardUnwrapTypes?.has(node.type)) {
    const blocks = codec.schema.isVoid(node)
      ? []
      : groupInlineRuns(node.children, {
          isBlock: codec.schema.isBlock,
          paragraphType: pType,
        });
    return {
      claimed: new Set(),
      nodes: encodePlateNodes(blocks, session),
      owner: 'markdown',
    };
  }
  session.report(
    unsupportedDiag(
      'dropped',
      'lossy',
      `Plate node "${node.type}" has no installed Markdown mapping.`,
      node.type,
      'serialize',
      session.lossPolicy === 'allow' ? 'warning' : 'error',
      'markdown',
      { model: loc }
    )
  );
  return undefined;
};

const encodeElementWithReport = (
  node: ElementNode,
  session: EncodeSession
): readonly IrNode[] => {
  const res = encodeElement(node, session);
  if (!res) return [];
  reportOmittedProperties(node, res.claimed, session, res.owner);
  return res.nodes;
};

const isListCont = (
  open: readonly ElementNode[],
  node: Descendant | undefined,
  session: EncodeSession
): node is ElementNode => {
  if (
    !node ||
    !isElementNode(node) ||
    isListElement(node, session) ||
    typeof node.indent !== 'number' ||
    node.indent < 2
  ) {
    return false;
  }
  const ownerIndent = node.indent - 1;
  const owner = open.findLast((b) => listItemDepth(b) <= ownerIndent);
  return (
    !!owner &&
    listItemDepth(owner) === ownerIndent &&
    isListElement(owner, session)
  );
};

export const encodePlateNodes = (
  nodes: readonly Descendant[],
  session: EncodeSession,
  { hardBreaks = session.mdx }: { hardBreaks?: boolean } = {}
): IrNode[] => {
  const out: IrNode[] = [];
  let phrasing: Descendant[] = [];
  const listBlock: ElementNode[] = [];
  let openBlocks: ElementNode[] = [];
  let restartedFrom: IrNode | undefined;
  for (let i = 0; i <= nodes.length; i += 1) {
    const node = nodes[i];
    if (node && (isTextNode(node) || session.codec.schema.isInline(node))) {
      phrasing.push(node);
      continue;
    }
    if (phrasing.length) {
      out.push(...encodePhrasing(phrasing, session, hardBreaks));
      phrasing = [];
    }
    if (!node || !isElementNode(node)) continue;
    if (isListElement(node, session) || isListCont(openBlocks, node, session)) {
      const depth = listItemDepth(node);
      const end = openBlocks.findLastIndex((b) => listItemDepth(b) < depth);
      listBlock.push(node);
      openBlocks = [...openBlocks.slice(0, end + 1), node];
      const next = nodes[i + 1];
      const isNext =
        isListElement(next, session) || isListCont(openBlocks, next, session);
      const first = listBlock.find((b) => isListElement(b, session));
      const sameIndent =
        isListElement(next, session) &&
        !!first &&
        (next.indent ?? 1) === (first.indent ?? 1);
      const otherList = sameIndent && !isSameMarkdownList(next, first);
      const restart =
        sameIndent &&
        next.listType === 'numbered' &&
        typeof next.listRestart === 'number';
      if (!isNext || otherList || restart) {
        const list = listToIrTree(listBlock, session, encodeElement);
        if (restartedFrom) continueMarkdownList(session, list, restartedFrom);
        restartedFrom = restart && !otherList ? list : undefined;
        out.push(list);
        listBlock.length = 0;
        openBlocks = [];
      }
    } else out.push(...encodeElementWithReport(node, session));
  }
  return out;
};
