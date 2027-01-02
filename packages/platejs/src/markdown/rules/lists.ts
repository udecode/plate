import {
  type ElementNode,
  isElementNode,
  isTextNode,
  type NodeJSON as Descendant,
} from '../../core';
import {
  omittedPropDiag,
  ReportedMarkdownFailureError,
  reportMarkdownDepthLimit,
} from '../diagnostics';
import { copyEscapes } from '../read';
import type { IrNode, IrRoot, MarkdownMarks } from '../types';
import {
  type DecodeRuleCtx,
  type DecodeSession,
  decodeIrNodes,
  type EncodedElement,
  type EncodeSession,
  encodeMarkdownParagraph,
  encodePlateNodes,
  getMarkdownParagraphType,
  groupInlineRuns,
  isWrittenBreak,
  reportOmittedProperties,
  type RuleDiagnosticInput,
  stripEmptyParagraphMarkers,
} from './codec';

let fallbackSeq = 0;
const createListId = (n?: IrNode) => {
  const s = n?.position?.start;
  if (typeof s?.offset === 'number') return `list-pos-${s.offset}`;
  if (typeof s?.line === 'number' && typeof s?.column === 'number') {
    return `list-pos-${s.line}-${s.column}`;
  }
  fallbackSeq += 1;
  return `list-seq-${fallbackSeq}`;
};

export const decodeListMarkdown = (
  ctx: Pick<
    DecodeRuleCtx,
    'decode' | 'isInline' | 'node' | 'registry' | 'report' | 'schema'
  >,
  listPropIds?: Readonly<
    Partial<Record<'checked' | 'listId' | 'listStart' | 'listType', string>>
  >
): ElementNode[] => {
  const pType = ctx.registry.type('paragraph');
  if (!pType) throw new Error('List Markdown decoding requires paragraphs.');
  const reported = new Set<string>();
  const reportOnce = (loss: string, d: RuleDiagnosticInput) => {
    if (!reported.has(loss)) {
      reported.add(loss);
      ctx.report(d);
    }
  };
  const fits = (key: string, blockType: string) => {
    const prop = ctx.schema.property({
      key,
      placement: 'element',
      type: blockType,
    });
    const owned = listPropIds?.[key as keyof typeof listPropIds];
    return !!prop && (owned === undefined || prop.id === owned);
  };
  const toBlocks = (nodes: readonly Descendant[]) =>
    groupInlineRuns(nodes, {
      isBlock: (c) => !ctx.isInline(c),
      paragraphType: pType,
    });
  const withProps = (
    block: ElementNode,
    props: Readonly<Record<string, unknown>>
  ): ElementNode =>
    ({
      ...block,
      ...Object.fromEntries(
        Object.entries(props).filter(([k]) => {
          if (fits(k, block.type)) return true;
          reportOnce(`${k}:${block.type}`, {
            key: k,
            message: `List Markdown omitted property "${k}" on "${block.type}": the schema does not allow it.`,
          });
          return false;
        })
      ),
    }) as ElementNode;
  const toItem = (
    block: ElementNode,
    indent: number,
    listProps: Record<string, unknown>
  ): ElementNode => {
    const props = { indent, ...listProps };
    if (block.type === pType || fits('listType', block.type)) {
      return withProps(block, props);
    }
    const desc = ctx.schema.element(block.type);
    const isText =
      !desc?.behavior?.void &&
      !desc?.behavior?.object &&
      block.children.length > 0 &&
      block.children.every(
        (c) =>
          !isElementNode(c) ||
          Boolean(ctx.schema.element(c.type)?.behavior?.inline)
      );
    reportOnce(`item:${block.type}`, {
      action: isText ? 'replaced' : 'unwrapped',
      kind: 'element',
      message: isText
        ? `List Markdown replaced "${block.type}" with "${pType}": the list cannot hold it.`
        : `List Markdown unwrapped "${block.type}" from its list item: the list cannot hold it.`,
      nodeType: ctx.node.type,
    });
    return isText
      ? withProps({ children: block.children, type: pType }, props)
      : indent > 1
        ? withProps(block, { indent })
        : block;
  };
  const parseList = (
    list: IrNode,
    indent: number,
    listId: string
  ): ElementNode[] => {
    const items: ElementNode[] = [];
    const ordered = Boolean(list.ordered);
    let pendingStart =
      ordered && (list.start ?? 1) !== 1 ? (list.start ?? 1) : undefined;
    for (const item of list.children ?? []) {
      const task = typeof item.checked === 'boolean';
      const [first, ...rest] = item.children ?? [];
      const opensList = first?.type === 'list';
      const [head = { children: [{ text: '' }], type: pType }, ...cont] =
        first && !opensList ? toBlocks(ctx.decode([first])) : [];
      const built = toItem(head, indent, {
        ...(task ? { checked: item.checked } : {}),
        listId,
        listType: task ? 'task' : ordered ? 'numbered' : 'bulleted',
        ...(pendingStart !== undefined ? { listStart: pendingStart } : {}),
      });
      if (pendingStart !== undefined && built.listType !== undefined) {
        pendingStart = undefined;
      }
      items.push(built);
      for (const b of cont) items.push(withProps(b, { indent: indent + 1 }));
      let subs = 0;
      for (const child of opensList ? (item.children ?? []) : rest) {
        if (child.type === 'list') {
          subs += 1;
          items.push(
            ...parseList(
              child,
              indent + 1,
              subs === 1 ? listId : createListId(child)
            )
          );
        } else {
          for (const b of toBlocks(ctx.decode([child]))) {
            items.push(withProps(b, { indent: indent + 1 }));
          }
        }
      }
    }
    return items;
  };
  return parseList(ctx.node, 1, createListId(ctx.node));
};

const LIST_KEYS = new Set(
  'checked indent listId listLevels listRestart listStart listStyle listType'.split(
    ' '
  )
);
const CONT_KEYS = new Set(['indent']);
const NO_KEYS: ReadonlySet<string> = new Set();
const MAX_LIST_MARKER = 999_999_999;

export const isListElement = (
  node: Descendant | undefined,
  session: EncodeSession
): node is ElementNode & { listType: string } =>
  !!node &&
  isElementNode(node) &&
  session.codec.pluginsByKey.has('list') &&
  (node.listType === 'bulleted' ||
    node.listType === 'numbered' ||
    node.listType === 'task');
export const listItemDepth = (n: ElementNode) =>
  typeof n.indent === 'number' && Number.isInteger(n.indent) && n.indent > 0
    ? n.indent
    : 1;
export const isSameMarkdownList = (a: ElementNode, b: ElementNode) =>
  a.listId && b.listId ? a.listId === b.listId : a.listType === b.listType;
export const continueMarkdownList = (
  session: EncodeSession,
  list: IrNode,
  from: IrNode
) => {
  session.listAudit.countsAs.set(list, from);
};

const isFlowIr = (n: IrNode) =>
  /^(?:blockquote|code|footnoteDefinition|heading|list|math|mdxFlowExpression|mdxJsxFlowElement|paragraph|table|thematicBreak)$/.test(
    n.type
  );

export const listToIrTree = (
  nodes: readonly ElementNode[],
  session: EncodeSession,
  encodeNode: (n: ElementNode, s: EncodeSession) => EncodedElement | undefined
): IrNode => {
  const { codec, listAudit } = session;
  const pType = getMarkdownParagraphType(codec.registry);
  const first = nodes.find((n) => isListElement(n, session)) ?? nodes[0];
  const makeList = (n: ElementNode): IrNode => {
    const ordered = n.listType === 'numbered';
    const start = ordered
      ? typeof n.listStart === 'number'
        ? n.listStart
        : typeof n.listRestart === 'number'
          ? n.listRestart
          : 1
      : undefined;
    const list: IrNode = {
      children: [],
      ordered,
      spread: session.spread,
      ...(ordered ? { start } : {}),
      type: 'list',
    };
    if (ordered) listAudit.firstItems.set(list, n);
    return list;
  };
  const root = makeList(first);
  const stack: Array<{
    depth: number;
    indent: number;
    item: ElementNode;
    list: IrNode;
    parent?: IrNode;
  }> = [{ depth: 0, indent: listItemDepth(first), item: first, list: root }];
  const unwind = (indent: number) => {
    while (stack.length > 1 && (stack.at(-1)?.indent ?? 0) > indent) {
      stack.pop();
    }
    return stack.at(-1) ?? stack[0];
  };
  const openNested = (
    parent: IrNode,
    frame: { depth: number; list: IrNode },
    parentIndent: number,
    next?: ElementNode
  ) => {
    if (
      !next ||
      !isListElement(next, session) ||
      listItemDepth(next) <= parentIndent
    ) {
      return;
    }
    const nested = makeList(next);
    (parent.children ??= []).push(nested);
    listAudit.countsAs.set(nested, frame.list);
    stack.push({
      depth: frame.depth + 1,
      indent: listItemDepth(next),
      item: next,
      list: nested,
      parent,
    });
  };
  const toContent = (
    n: ElementNode,
    structKeys: ReadonlySet<string>,
    rep: (isPara: boolean) => ReadonlySet<string>
  ): IrNode[] => {
    if (n.type === pType) {
      reportOmittedProperties(n, rep(true), session, 'list');
      return [encodeMarkdownParagraph(n, session)];
    }
    session.structureKeys.set(n, structKeys);
    const enc = encodeNode(n, session);
    if (!enc) return [];
    const content = enc.nodes.flatMap((c): IrNode[] =>
      isFlowIr(c) ? [c] : [{ children: [c], type: 'paragraph' }]
    );
    reportOmittedProperties(
      n,
      new Set([...enc.claimed, ...rep(content[0]?.type === 'paragraph')]),
      session,
      enc.owner
    );
    return content;
  };
  const repProps = (
    n: ElementNode,
    list: IrNode,
    depth: number,
    isPara: boolean
  ) => {
    const set = new Set<string>(['listId']);
    const task = n.listType === 'task';
    if (!task || (isPara && typeof n.checked === 'boolean')) {
      set.add('listType');
    }
    if (task && isPara) set.add('checked');
    if (listItemDepth(n) === depth + 1) set.add('indent');
    if (
      !list.children?.length &&
      list.ordered &&
      n.listStart === (list.start ?? 1)
    ) {
      set.add('listStart');
    }
    return set;
  };
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    const next = nodes[i + 1];
    if (!isListElement(node, session)) {
      const ownerIndent = Math.max(1, listItemDepth(node) - 1);
      const frame = unwind(ownerIndent);
      const owner = frame.list.children?.at(-1);
      if (owner) {
        const ok = listItemDepth(node) === frame.depth + 2;
        (owner.children ??= []).push(
          ...toContent(node, CONT_KEYS, () => (ok ? CONT_KEYS : NO_KEYS))
        );
        owner.spread = true;
        openNested(owner, frame, ownerIndent, next);
      }
      continue;
    }
    const indent = listItemDepth(node);
    let cur = unwind(indent);
    const restart =
      node.listType === 'numbered' &&
      typeof node.listRestart === 'number' &&
      (cur.list.children?.length ?? 0) > 0;
    const other = !isSameMarkdownList(cur.item, node);
    if (cur.indent === indent && (other || restart) && cur.parent) {
      const sibling = makeList(node);
      (cur.parent.children ??= []).push(sibling);
      if (!other) listAudit.countsAs.set(sibling, cur.list);
      cur = {
        depth: cur.depth,
        indent,
        item: node,
        list: sibling,
        parent: cur.parent,
      };
      stack[stack.length - 1] = cur;
    }
    const content = toContent(node, LIST_KEYS, (isPara) =>
      repProps(node, cur.list, cur.depth, isPara)
    );
    const item: IrNode = {
      ...(node.listType === 'task' && typeof node.checked === 'boolean'
        ? { checked: node.checked }
        : {}),
      children: content,
      spread: session.spread,
      type: 'listItem',
    };
    (cur.list.children ??= []).push(item);
    if (typeof node.listId === 'string') {
      listAudit.items.push({ id: node.listId, list: cur.list, node });
    }
    openNested(item, cur, indent, next);
    if (
      item.checked == null &&
      item.children?.[1]?.type === 'list' &&
      node.type === pType &&
      node.children.every((child) => isTextNode(child) && !child.text)
    ) {
      item.children.shift();
    }
  }
  return root;
};

export const finishMarkdownLists = (tree: IrRoot, session: EncodeSession) => {
  const { listAudit } = session;
  if (!listAudit.firstItems.size && !listAudit.items.length) return;
  const reportLoss = (node: ElementNode, key: string, message: string) =>
    session.report(
      omittedPropDiag(key, message, 'list', 'serialize', 'unsupported', {
        model: session.modelLocation(node),
      })
    );
  const walk = (n: IrNode) => {
    if (n.type === 'list') {
      const first = listAudit.firstItems.get(n);
      if (
        first &&
        n.start != null &&
        (n.start < 0 ||
          n.start + (n.children?.length ?? 0) - 1 > MAX_LIST_MARKER)
      ) {
        reportLoss(
          first,
          'listStart',
          `Markdown cannot number a list from ${n.start}; it was written from 1.`
        );
        n.start = undefined;
      }
    }
    for (const c of n.children ?? []) walk(c);
  };
  walk(tree);
  const counted = (l: IrNode): IrNode => {
    let cur = l;
    for (let next = listAudit.countsAs.get(cur); next;) {
      cur = next;
      next = listAudit.countsAs.get(cur);
    }
    return cur;
  };
  const byId = new Map<string, { lists: Set<IrNode>; node: ElementNode }>();
  const byList = new Map<IrNode, Map<string, ElementNode>>();
  for (const { id, list, node } of listAudit.items) {
    const c = counted(list);
    const e = byId.get(id) ?? { lists: new Set(), node };
    e.lists.add(c);
    byId.set(id, e);
    const m = byList.get(c) ?? new Map<string, ElementNode>();
    if (!m.has(id)) m.set(id, node);
    byList.set(c, m);
  }
  for (const [id, { lists, node }] of byId) {
    if (lists.size > 1) {
      reportLoss(
        node,
        'listId',
        `Markdown cannot keep list "${id}" as one list; it reads back as ${lists.size} lists.`
      );
    }
  }
  for (const ids of byList.values()) {
    if (ids.size > 1) {
      reportLoss(
        [...ids.values()][1],
        'listId',
        `Markdown cannot keep ${ids.size} lists apart; they read back as one list.`
      );
    }
  }
};

type CellToken =
  | { checked: boolean; kind: 'checkbox' }
  | { kind: 'close'; ordered: boolean }
  | { kind: 'item-close' | 'item-open' }
  | { kind: 'open'; ordered: boolean; start?: number };
const TAG_RE =
  /^<(\/?)([a-z]+)((?:\s+[a-z-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'|[^\s"'=<>`]+))?)*)\s*\/?>$/i;
const ATTR_RE = /([a-z-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/gi;

const readCellToken = (n: IrNode | undefined): CellToken | null => {
  const m = n?.type === 'html' ? TAG_RE.exec((n.value ?? '').trim()) : null;
  if (!m) return null;
  const [, closing, rawName, rawAttrs] = m;
  const name = rawName.toLowerCase();
  const attrs = new Map<string, string | true>();
  for (const [, k, dq, sq, b] of rawAttrs.matchAll(ATTR_RE)) {
    const a = k.toLowerCase();
    if (attrs.has(a)) return null;
    attrs.set(a, dq ?? sq ?? b ?? true);
  }
  if (closing) {
    return attrs.size
      ? null
      : name === 'li'
        ? { kind: 'item-close' }
        : name === 'ul' || name === 'ol'
          ? { kind: 'close', ordered: name === 'ol' }
          : null;
  }
  if (name === 'ul' || name === 'li') {
    return attrs.size
      ? null
      : name === 'ul'
        ? { kind: 'open', ordered: false }
        : { kind: 'item-open' };
  }
  if (name === 'ol') {
    const start = attrs.get('start');
    if (attrs.size > (start === undefined ? 0 : 1)) return null;
    if (start === undefined) return { kind: 'open', ordered: true };
    const num =
      start !== true && /^-?\d+$/.test(start) ? Number(start) : Number.NaN;
    return Number.isSafeInteger(num)
      ? { kind: 'open', ordered: true, start: num }
      : null;
  }
  if (
    name !== 'input' ||
    String(attrs.get('type')).toLowerCase() !== 'checkbox'
  ) {
    return null;
  }
  for (const [a, v] of attrs) {
    if (
      a !== 'type' &&
      ((a !== 'checked' && a !== 'disabled') ||
        (v !== true && v !== '' && v !== 'true' && v.toLowerCase() !== a))
    ) {
      return null;
    }
  }
  return { checked: attrs.has('checked'), kind: 'checkbox' };
};

const isBlankNode = (n: IrNode | undefined) =>
  n?.type === 'text' && /^[ \t\r\n]*$/.test(n.value ?? '');

const withoutSeparatorBreaks = (
  nodes: readonly Descendant[],
  isBlock: (n: Descendant) => boolean
): Descendant[] => {
  const merged: Descendant[] = [];
  for (const n of nodes) {
    const prev = merged.at(-1);
    if (
      isTextNode(prev) &&
      isTextNode(n) &&
      Object.keys(prev).length === 1 &&
      Object.keys(n).length === 1
    ) {
      merged[merged.length - 1] = { text: prev.text + n.text };
    } else merged.push(n);
  }
  return merged.flatMap((n, i) => {
    if (!isTextNode(n) || !n.text.includes('\n')) return [n];
    let { text } = n;
    const isBlk = (x: Descendant | undefined) =>
      !!x && isElementNode(x) && isBlock(x);
    if (isBlk(merged[i - 1]) && text.startsWith('\n')) text = text.slice(1);
    else if (isBlk(merged[i + 1]) && text.endsWith('\n')) {
      text = text.slice(0, -1);
    }
    return text ? [{ ...n, text }] : [];
  });
};

export const decodeMarkdownLine = (
  nodes: readonly IrNode[],
  marks: MarkdownMarks,
  session: DecodeSession
): Descendant[] => {
  const { codec } = session;
  const pType = getMarkdownParagraphType(codec.registry);
  const blocks: Descendant[] = [];
  let segStart = 0;
  const flush = (end: number) => {
    const seg = nodes.slice(segStart, end);
    if (seg.every(isBlankNode)) return;
    const decoded = withoutSeparatorBreaks(
      decodeIrNodes(stripEmptyParagraphMarkers(seg), marks, session),
      codec.schema.isBlock
    );
    if (decoded.length) {
      blocks.push(
        ...groupInlineRuns(decoded, {
          isBlock: codec.schema.isBlock,
          paragraphType: pType,
        })
      );
    }
  };
  if (codec.decodeByNode.has('list')) {
    const tokens = nodes.map(readCellToken);
    const close = new Map<number, number>();
    const depths = new Map<number, number>();
    const open: Array<{ deepest: number; idx: number; ordered: boolean }> = [];
    tokens.forEach((t, idx) => {
      if (t?.kind === 'open') {
        open.push({ deepest: 0, idx, ordered: t.ordered });
      } else if (t?.kind === 'close') {
        const run = open.pop();
        if (run?.ordered !== t.ordered) {
          open.length = 0;
          return;
        }
        const lvl = run.deepest + 1;
        close.set(run.idx, idx);
        depths.set(run.idx, lvl);
        const top = open.at(-1);
        if (top) top.deepest = Math.max(top.deepest, lvl);
      }
    });
    const parseHtmlList = (
      start: number
    ): { end: number; list: IrNode } | null => {
      const tok = tokens[start];
      const end = close.get(start);
      if (tok?.kind !== 'open' || end === undefined) return null;
      const items: IrNode[] = [];
      let i = start + 1;
      while (i < end) {
        while (i < end && isBlankNode(nodes[i])) i += 1;
        if (i === end) break;
        if (tokens[i]?.kind !== 'item-open') return null;
        i += 1;
        let checked: boolean | null = null;
        const inline: IrNode[] = [];
        const nested: IrNode[] = [];
        if (!tok.ordered && tokens[i]?.kind === 'checkbox') {
          ({ checked } = tokens[i] as { checked: boolean });
          i += 1;
          const t = nodes[i];
          if (t?.type === 'text' && t.value?.startsWith(' ')) {
            if (t.value.length > 1) {
              const sl = { ...t, value: t.value.slice(1) };
              copyEscapes(t, sl, -1);
              inline.push(sl);
            }
            i += 1;
          }
        }
        while (i < end && tokens[i]?.kind !== 'item-close') {
          if (tokens[i]?.kind === 'open') {
            const sub = parseHtmlList(i);
            if (!sub || sub.end > end) return null;
            nested.push(sub.list);
            i = sub.end;
          } else if (tokens[i]) return null;
          else if (nested.length) {
            if (isBlankNode(nodes[i])) i += 1;
            else return null;
          } else {
            inline.push(nodes[i]);
            i += 1;
          }
        }
        if (i >= end) return null;
        i += 1;
        items.push({
          checked,
          children: [{ children: inline, type: 'paragraph' }, ...nested],
          spread: false,
          type: 'listItem',
        });
      }
      return items.length
        ? {
            end: end + 1,
            list: {
              children: items,
              ordered: tok.ordered,
              spread: false,
              start: tok.ordered ? (tok.start ?? 1) : null,
              type: 'list',
            },
          }
        : null;
    };
    for (let i = 0; i < nodes.length; i += 1) {
      if (tokens[i]?.kind !== 'open') continue;
      const lvl = depths.get(i);
      const parsed = lvl !== undefined ? parseHtmlList(i) : null;
      if (parsed && lvl !== undefined) {
        if (2 * lvl + 1 > session.limits.maxDepth) {
          reportMarkdownDepthLimit(
            2 * lvl + 1,
            session.limits.maxDepth,
            session.report
          );
          throw new ReportedMarkdownFailureError();
        }
        flush(i);
        blocks.push(
          ...decodeListMarkdown({
            decode: (c) => decodeIrNodes(c, marks, session),
            isInline: codec.schema.isInline,
            node: parsed.list,
            registry: codec.registry,
            report: () => {},
            schema: codec.schema,
          })
        );
        segStart = parsed.end;
        i = parsed.end - 1;
      }
    }
  }
  flush(nodes.length);
  return blocks;
};

const TEX_TOKEN =
  /\\verb\*([^])(.*?)\1|\\verb([^*a-zA-Z])(.*?)\3|\\[A-Za-z]+|\\.|[{}|$]/g;
const TEXT_CMD = /^\\(?:text(?:bf|it|md|normal|rm|sf|tt|up)?|emph|hbox)$/;
const MATH_CMD =
  /^\\(?:[cdt]?frac|[dt]?binom|sqrt|(?:over|under)(?:line|brace|set)|wide(?:hat|tilde)|hat|tilde|bar|vec|dot|ddot|stackrel|boxed|math(?:bb|bf|cal|frak|it|rm|sf|tt)|boldsymbol|operatorname|textcolor)$/;
const VERB_DELIMS = '!+=:;/@#'.split('');
type TexMode = 'math' | 'nested-math' | 'text' | 'unknown';

const escapeTexPipes = (value: string): string | null => {
  const groups: Array<{ mode: TexMode; owner?: string }> = [];
  let prev = { end: 0, token: '' };
  let closedOwner: string | undefined;
  let ok = true;
  const escaped = value.replace(
    TEX_TOKEN,
    (
      tok: string,
      sd?: string,
      sb?: string,
      vd?: string,
      vb?: string,
      off = 0
    ) => {
      const delim = sd ?? vd;
      const body = sb ?? vb ?? '';
      const mode = groups.at(-1)?.mode ?? 'math';
      const gap = value.slice(prev.end, off);
      const before = prev.token;
      prev = { end: off + tok.length, token: tok };
      if (
        tok === '\\verb' ||
        (TEXT_CMD.test(tok) && !/^\s*\{/.test(value.slice(off + tok.length)))
      ) {
        ok = false;
      }
      if (tok === '{') {
        const script = /[_^]\s*$/.test(gap);
        const carried = !script && before === '}' && !gap.trim();
        const owner = script
          ? undefined
          : /^\\[A-Za-z]+$/.test(before)
            ? before
            : carried
              ? closedOwner
              : undefined;
        groups.push({
          mode:
            owner === undefined
              ? mode === 'nested-math'
                ? 'math'
                : mode
              : mode === 'unknown'
                ? 'unknown'
                : TEXT_CMD.test(owner)
                  ? carried
                    ? 'unknown'
                    : 'text'
                  : MATH_CMD.test(owner) && mode !== 'text'
                    ? 'math'
                    : 'unknown',
          owner,
        });
        return tok;
      }
      if (tok === '}') {
        closedOwner = groups.pop()?.owner;
        return tok;
      }
      if (tok === '$' || tok === '\\(' || tok === '\\)') {
        if (mode === 'nested-math') groups.pop();
        else if (mode === 'text') groups.push({ mode: 'nested-math' });
        return tok;
      }
      if (tok === '|' || tok === '\\|') {
        const op = value[off - 1] === '`';
        if (!op && (mode === 'math' || mode === 'nested-math')) {
          return tok === '|' ? '\\vert ' : '\\Vert ';
        }
        if (!op && mode === 'text' && tok === '|') return '\\textbar{}';
        ok = false;
        return tok;
      }
      if (delim === undefined) return tok;
      if (body.includes('|')) ok = false;
      if (delim !== '|') return tok;
      const free = VERB_DELIMS.find((c) => !body.includes(c));
      if (!free) {
        ok = false;
        return tok;
      }
      return `${tok.slice(0, tok.indexOf('|'))}${free}${body}${free}`;
    }
  );
  return ok ? escaped : null;
};

const LINE_END = /\r\n|\r|\n/;
const htmlIr = (value: string): IrNode => ({ type: 'html', value });
const splitOnBr = (n: IrNode): IrNode[] =>
  !LINE_END.test(n.value ?? '')
    ? [n]
    : (n.value ?? '')
        .split(LINE_END)
        .flatMap((p, i): IrNode[] => [
          ...(i > 0 ? [htmlIr('<br/>')] : []),
          ...(p ? [{ ...n, value: p }] : []),
        ]);

const lowerPhrasing = (
  nodes: readonly IrNode[],
  report: (d: RuleDiagnosticInput) => void
): IrNode[] =>
  nodes.flatMap((c): IrNode[] => {
    if (c.type === 'break') return [htmlIr('<br/>')];
    if (c.type === 'text' || c.type === 'inlineCode') {
      if (!c.value) return [];
      if (c.type === 'inlineCode' && c.value.includes('\\|')) {
        report({
          action: 'replaced',
          kind: 'property',
          message:
            'Markdown writes this content on one line; inline code holding "\\|" became text.',
          nodeType: 'inlineCode',
        });
        return splitOnBr({ type: 'text', value: c.value });
      }
      return splitOnBr(c);
    }
    if (c.type === 'inlineMath') {
      const v = (c.value ?? '').replace(/\r\n|\r|\n/g, ' ');
      if (!v.includes('|')) return [{ ...c, value: v }];
      const esc = escapeTexPipes(v);
      report({
        action: 'replaced',
        kind: 'property',
        message:
          esc === null
            ? 'Markdown writes this content on one line; inline math holding "|" became text.'
            : 'Markdown writes this content on one line; "|" in inline math was rewritten.',
        nodeType: 'inlineMath',
      });
      return [esc === null ? { type: 'text', value: v } : { ...c, value: esc }];
    }
    if (c.type === 'html') {
      return isWrittenBreak(c.value ?? '')
        ? [htmlIr('<br />')]
        : [
            {
              ...c,
              value: (c.value ?? '')
                .replace(/\r\n|\r|\n/g, ' ')
                .replaceAll('|', '&#124;'),
            },
          ];
    }
    return c.children
      ? [{ ...c, children: lowerPhrasing(c.children, report) }]
      : [c];
  });

type LineSeg = Readonly<{
  kind: 'block' | 'list' | 'text';
  phrasing: IrNode[];
}>;
const PHRASING = new Set(
  'break delete emphasis footnoteReference html image inlineCode inlineMath link mdxJsxTextElement mdxTextExpression strong text wikilink'.split(
    ' '
  )
);
const GFM_ALERT = /^\[!(?:NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\n?$/;
const joinSegs = (segs: readonly LineSeg[]): IrNode[] =>
  segs.flatMap((s, i) =>
    !segs[i - 1] || segs[i - 1].kind === 'list' || s.kind === 'list'
      ? s.phrasing
      : [htmlIr('<br/>'), ...s.phrasing]
  );

const lowerBlock = (
  b: IrNode,
  mdx: boolean,
  report: (d: RuleDiagnosticInput) => void
): LineSeg[] => {
  if (b.type === 'paragraph' || b.type === 'heading') {
    const p = lowerPhrasing(b.children ?? [], report);
    return p.length
      ? [
          {
            kind:
              b.type === 'paragraph' &&
              b.children?.length === 1 &&
              b.children[0].type === 'image'
                ? 'block'
                : 'text',
            phrasing: p,
          },
        ]
      : [];
  }
  if (b.type === 'list') {
    return [{ kind: 'list', phrasing: listToHtml(b, mdx, report) }];
  }
  if (b.type === 'blockquote') {
    return (b.children ?? []).flatMap((c, i) => {
      if (
        i === 0 &&
        c.type === 'paragraph' &&
        c.children?.[0] &&
        GFM_ALERT.test(c.children[0].value ?? '')
      ) {
        const rest = c.children.slice(1);
        return rest.length
          ? lowerBlock({ ...c, children: rest }, mdx, report)
          : [];
      }
      return lowerBlock(c, mdx, report);
    });
  }
  if (b.type === 'code' || b.type === 'math') {
    const p = lowerPhrasing([{ type: 'text', value: b.value ?? '' }], report);
    return p.length ? [{ kind: 'text', phrasing: p }] : [];
  }
  if (b.type === 'mdxJsxFlowElement') {
    const [only, more] = b.children ?? [];
    const ch =
      mdx && !more && only?.type === 'paragraph' ? (only.children ?? []) : [];
    if (!only || ch.length) {
      return [
        {
          kind: 'block',
          phrasing: lowerPhrasing(
            [{ ...b, children: ch, type: 'mdxJsxTextElement' }],
            report
          ),
        },
      ];
    }
  }
  if (PHRASING.has(b.type)) {
    return [
      {
        kind: b.type === 'image' ? 'block' : 'text',
        phrasing: lowerPhrasing([b], report),
      },
    ];
  }
  report({
    action: 'dropped',
    kind: 'element',
    message: `Markdown cannot write "${b.type}" on one line; it was omitted.`,
    nodeType: b.type,
  });
  return [];
};

const listToHtml = (
  list: IrNode,
  mdx: boolean,
  report: (d: RuleDiagnosticInput) => void
): IrNode[] => {
  const tag = list.ordered ? 'ol' : 'ul';
  const open =
    list.ordered && list.start != null && list.start !== 1
      ? `<ol start="${list.start}">`
      : `<${tag}>`;
  const inner = (list.children ?? []).flatMap((item): IrNode[] => {
    const cb =
      !list.ordered && typeof item.checked === 'boolean'
        ? [
            htmlIr(
              `<input type="checkbox"${item.checked ? ' checked' : ''} disabled /> `
            ),
          ]
        : [];
    const segs: LineSeg[] = [];
    let hasSub = false;
    for (const c of item.children ?? []) {
      if (c.type === 'list') {
        hasSub = true;
        segs.push({ kind: 'list', phrasing: listToHtml(c, mdx, report) });
      } else if (!hasSub) segs.push(...lowerBlock(c, mdx, report));
    }
    return [htmlIr('<li>'), ...cb, ...joinSegs(segs), htmlIr('</li>')];
  });
  return [htmlIr(open), ...inner, htmlIr(`</${tag}>`)];
};

export const encodeMarkdownLine = (
  nodes: readonly Descendant[],
  session: EncodeSession,
  report: (d: RuleDiagnosticInput) => void
): IrNode[] =>
  joinSegs(
    encodePlateNodes(nodes, session, { hardBreaks: false }).flatMap((b) =>
      lowerBlock(b, session.mdx, report)
    )
  );
