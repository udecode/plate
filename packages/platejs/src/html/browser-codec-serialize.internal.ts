import {
  type CompiledPlugins,
  type Descendant,
  type DocumentValue,
  type Editor,
  type ElementNode,
  HtmlCodecPort,
  isElementNode,
  isTextNode,
  type Path,
} from '../core';
import { isObj, isString } from '../core/plugin-utils';
import {
  defaultElementSpec,
  isUnsafeCssValue,
  sanitizeTag,
  sanitizeUrl,
  VOID_TAGS,
} from '../core/render-spec';
import { escapeHtmlAttr, escapeHtmlText } from '../core/render-values';
import {
  collectAnchorRefs,
  encodeBlockExtra,
  encodeTextLeaf,
  fmtAttrs,
  listItemAttrs,
  renderDesc,
  RootHtml,
  stripHtmlAttrs,
  stripMeta,
  wrapLeafMarks,
} from './browser-codec-format.internal';
import { elCodecOf, resolveCodecs } from './browser-codec-registry.internal';
import {
  A,
  CONTENT_SYM,
  hasIndent,
  NOOP,
  plainOf,
} from './browser-codec-shared.internal';
import { serializeAttrs } from './core-html';
import {
  decideSafeUrl,
  type HtmlUnsafeRemoval,
  unsafeContentDiagnostic,
} from './htmlSafety';
import { listKind } from './list-shared';
import { encodeHtmlTableNode } from './table.internal';
import type { HtmlDiagnostic, HtmlSerializeOptions } from './types';

export type SerializeCoreOptions = HtmlSerializeOptions & {
  readonly basePath?: Path;
  readonly clipboard?: boolean;
  readonly compiledPlugins?: CompiledPlugins;
  readonly editor?: Editor;
  readonly includeEditorAttrs?: boolean;
  readonly renderFallback?: (el: ElementNode, path: Path) => string;
  readonly root?: string;
  readonly serializeTable?: (
    el: ElementNode,
    path: Path,
    renderChildren: (children: readonly Descendant[], basePath: Path) => string
  ) => string | null | undefined;
};

/** Internal core serializer shared by `HtmlPlugin`, `serialize.ts`, and `html-clipboard.ts`. */
export function serializeHtmlCore(
  source: DocumentValue | readonly Descendant[],
  options: SerializeCoreOptions | undefined,
  diagnostics: HtmlDiagnostic[],
  policy: 'allow' | 'reject'
): string {
  const incEd = options?.includeEditorAttrs === true;
  const clip = options?.clipboard === true;
  const codecs = resolveCodecs(options);
  const known = codecs?.known;
  const doc: DocumentValue = Array.isArray(source)
    ? { children: source as readonly Descendant[] }
    : (source as DocumentValue);
  const { roots } = doc;
  const active = new Set<string>();
  const visited = new Set<string>();
  const port = options?.editor?.getPort(HtmlCodecPort) ?? null;

  const renderRoot = (rk: string): string => {
    if (
      active.has(rk) ||
      (rk !== 'main' && (!roots || !Object.hasOwn(roots, rk)))
    ) {
      return '';
    }
    active.add(rk);
    visited.add(rk);
    const raw =
      rk !== 'main' && roots && Object.hasOwn(roots, rk) && roots[rk]
        ? roots[rk]
        : doc.children;
    const nodes = incEd ? raw : stripMeta(raw);
    const refs = collectAnchorRefs(nodes);

    const serNode = (
      node: Descendant,
      path: readonly number[],
      pre = false,
      listPos = 1
    ): string => {
      const onUnsafe = (r: HtmlUnsafeRemoval) =>
        diagnostics.push(
          unsafeContentDiagnostic(r, { model: { path, root: rk } }, policy)
        );
      const onUnmapped = (p: readonly number[]) =>
        !incEd && !clip
          ? (k: string) =>
              diagnostics.push({
                action: 'dropped',
                code: 'html-unsupported-content',
                impact: 'lossy',
                kind: 'attribute',
                message: `No HTML encoder for mark "${k}".`,
                model: { path: [...p], property: k, root: rk },
                owner: k,
                phase: 'serialize',
                severity: policy === 'reject' ? 'error' : 'warning',
              })
          : undefined;
      if (isTextNode(node)) {
        return encodeTextLeaf(
          node,
          clip,
          pre,
          codecs,
          known,
          onUnsafe,
          onUnmapped(path)
        );
      }
      const rec = node as Record<string, unknown>;
      const extra = encodeBlockExtra(node, known, codecs);
      const { tag } = defaultElementSpec(node);
      const serKids = (
        list: readonly Descendant[] = node.children,
        base: readonly number[] = path
      ) => {
        let lp = 0;
        let pid: unknown;
        return list
          .map((ch, idx) => {
            const cid = isElementNode(ch) ? ch.listId : undefined;
            lp = cid && cid === pid ? lp + 1 : 1;
            pid = cid;
            const disp =
              node.type === 'reference'
                ? (node.alias ?? node.label ?? node.ref)
                : undefined;
            return serNode(
              typeof disp === 'string' && isTextNode(ch)
                ? { ...ch, text: disp }
                : ch,
              [...base, idx],
              pre || tag === 'pre',
              lp
            );
          })
          .join('');
      };
      const tblCustom = options?.serializeTable?.(node, [...path], (c, p) =>
        serKids(c, p)
      );
      if (tblCustom != null) return tblCustom;
      const ec = elCodecOf(codecs, node.type);
      const mvChild =
        ec?.isInline &&
        ec?.isVoid &&
        node.type !== 'reference' &&
        node.children.length === 1 &&
        isTextNode(node.children[0])
          ? node.children[0]
          : undefined;
      const kids = mvChild ? '' : serKids();
      const wrapMv = (html: string) =>
        mvChild
          ? wrapLeafMarks(
              mvChild,
              html,
              clip,
              codecs,
              known,
              onUnsafe,
              onUnmapped([...path, 0])
            )
          : html;
      if (ec?.encode) {
        const enc = ec.encode({
          childrenHtml: kids,
          content: CONTENT_SYM,
          contentRoot: (s: string) => {
            const t =
              isObj(rec.childRoots) && Object.hasOwn(rec.childRoots, s)
                ? rec.childRoots[s]
                : undefined;
            return isString(t) ? new RootHtml(renderRoot(t)) : null;
          },
          element: node,
          node: rec,
          pluginState: ec.pluginState,
          preserve: NOOP,
          renderChildren: () => kids,
        });
        if (enc === null) return '';
        if (enc) return wrapMv(renderDesc(enc, kids, { extra, onUnsafe }));
      }
      if (ec?.serialize) {
        const s = ec.serialize(node, { childrenHtml: kids });
        if (typeof s === 'string') {
          const a = fmtAttrs('div', extra);
          const i = a ? s.indexOf('>') : -1;
          const out =
            i > 0
              ? `${s.slice(0, s[i - 1] === '/' ? i - 1 : i)}${a}${s.slice(s[i - 1] === '/' ? i - 1 : i)}`
              : s;
          return wrapMv(out);
        }
      }
      const { type } = node;
      if (
        type === 'paragraph' &&
        (node.listType === 'bulleted' || node.listType === 'numbered') &&
        isString(node.listId)
      ) {
        const ind =
          typeof node.indent === 'number' && Number.isFinite(node.indent)
            ? node.indent
            : 1;
        const li = `<li${fmtAttrs('li', listItemAttrs(node, node.listType), { style: { 'margin-left': `${ind * 24}px` } })}>${kids}</li>`;
        return node.listType === 'numbered'
          ? `<ol start="${listPos}">${li}</ol>`
          : `<ul>${li}</ul>`;
      }
      const hasTblExtra = Object.keys(node).some(
        (k) => k !== 'type' && k !== 'children'
      );
      if (
        !incEd &&
        (codecs?.useTableSchema || type !== 'table' || hasTblExtra)
      ) {
        const th = encodeHtmlTableNode(
          node,
          kids,
          Boolean(codecs?.useTableSchema || hasTblExtra)
        );
        if (th !== undefined) return th;
      }
      if (type === 'summary') {
        const l = node.level;
        return typeof l === 'number' && Number.isInteger(l) && l >= 1 && l <= 6
          ? `<summary><h${l}>${kids}</h${l}></summary>`
          : `<summary>${kids}</summary>`;
      }
      if (type === 'columnGroup' || type === 'column') {
        const w = node.width;
        return `<div ${A}${type === 'columnGroup' ? 'column-group=""' : `column=""${typeof w === 'number' && Number.isFinite(w) && w > 0 && w !== 1 ? ` ${A}column-width="${w}"` : ''}`}${fmtAttrs('div', extra)}>${kids}</div>`;
      }
      if (type === 'link' || type === 'a') {
        const href = isString(node.url)
          ? decideSafeUrl('navigation', node.url).ok
            ? node.url.trim()
            : sanitizeUrl(node.url)
          : null;
        return `<a${href ? ` href="${escapeHtmlAttr(href)}"` : ''}${serializeAttrs({ rel: isString(node.rel) ? node.rel : undefined, target: isString(node.target) && node.target ? node.target : undefined })}>${kids}</a>`;
      }
      if (
        type === 'codeBlock' ||
        type === 'code_block' ||
        type === 'code-block'
      ) {
        const rawText = plainOf(node);
        const tr = rawText.match(/\n+$/)?.[0].length ?? 0;
        return `<pre${serializeAttrs(undefined, undefined, undefined, {
          [`${A}code-meta`]: isString(node.meta) ? node.meta : undefined,
          [`${A}code-trailing-newlines`]: tr > 0 ? String(tr) : undefined,
          [`${A}language`]:
            (isString(node.language) && node.language) ||
            (isString(node.lang) && node.lang) ||
            undefined,
        })}><code>${clip ? kids : escapeHtmlText(rawText)}</code></pre>`;
      }
      if (type === 'image' || type === 'img') {
        const src = isString(node.url) ? sanitizeUrl(node.url) : null;
        if (!src) return '';
        const img = `<img${serializeAttrs({ alt: isString(node.alt) ? node.alt : undefined, height: typeof node.naturalHeight === 'number' ? String(node.naturalHeight) : undefined, src, width: typeof node.naturalWidth === 'number' ? String(node.naturalWidth) : undefined })}>`;
        const w =
          typeof node.width === 'number' && Number.isFinite(node.width)
            ? `${node.width}px`
            : isString(node.width) && !isUnsafeCssValue(node.width)
              ? node.width
              : undefined;
        return known?.has('image') || clip
          ? `<figure${serializeAttrs(undefined, 'editor-image', w ? { width: w } : undefined)}>${img}<figcaption>${kids}</figcaption></figure>`
          : img;
      }
      if (type === 'heading' || /^h[1-6]$/.test(type)) {
        const l =
          type === 'heading' &&
          typeof node.level === 'number' &&
          node.level >= 1 &&
          node.level <= 6
            ? Math.floor(node.level)
            : Number(type[1]) || 1;
        const hid =
          !extra.id && isString(node.id) && !/^fill\.\d+$/.test(node.id)
            ? refs.has(`heading-${node.id}`)
              ? `heading-${node.id}`
              : refs.has(node.id)
                ? node.id
                : undefined
            : undefined;
        return `<h${l}${fmtAttrs(`h${l}`, { ...extra, ...(hid && { id: hid }) })}>${kids}</h${l}>`;
      }
      const st =
        {
          'block-quote': 'blockquote',
          blockquote: 'blockquote',
          details: 'details',
          hr: 'hr',
          horizontalRule: 'hr',
          p: 'p',
          paragraph: 'p',
        }[type] ?? sanitizeTag(tag, 'div');
      if (st === 'div' && options?.renderFallback) {
        return options.renderFallback(node, [...path]);
      }
      if (st === 'div' && !incEd && !clip) {
        diagnostics.push({
          action: 'replaced',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'element',
          message: `No HTML encoder for "${type}".`,
          model: { path },
          owner: type,
          phase: 'serialize',
          severity: policy === 'reject' ? 'error' : 'warning',
        });
      }
      const nt =
        incEd && !/^(?:p|blockquote|hr|table|details)$/.test(st)
          ? ` data-node-type="${escapeHtmlAttr(type)}"`
          : '';
      const a = /^(?:hr|table|details)$/.test(st) ? '' : fmtAttrs(st, extra);
      return VOID_TAGS.has(st)
        ? `<${st}${nt}${a}>`
        : `<${st}${nt}${a}>${kids}</${st}>`;
    };

    const parts: string[] = [];
    for (let i = 0; i < nodes.length;) {
      const node = nodes[i];
      if (clip && port && hasIndent(node)) {
        const s = i;
        do i += 1;
        while (i < nodes.length && hasIndent(nodes[i]));
        parts.push(port.serialize(nodes.slice(s, i)));
        continue;
      }
      if (clip && isElementNode(node) && listKind(node)) {
        const lt = listKind(node) === 'numbered' ? 'ol' : 'ul';
        const items: string[] = [];
        while (i < nodes.length && isElementNode(nodes[i])) {
          const it = nodes[i] as ElementNode;
          const k = listKind(it);
          if (!k || (k === 'numbered' ? 'ol' : 'ul') !== lt) break;
          items.push(
            `<li${serializeAttrs(undefined, undefined, undefined, listItemAttrs(it, k))}>${it.children.map((c, ci) => serNode(c, [i, ci])).join('')}</li>`
          );
          i += 1;
        }
        parts.push(`<${lt}>${items.join('')}</${lt}>`);
        continue;
      }
      parts.push(serNode(node, [...(options?.basePath ?? []), i]));
      i += 1;
    }
    active.delete(rk);
    return parts.join('');
  };

  const out = renderRoot(options?.root ?? 'main');
  if (roots && !options?.root) {
    for (const r of Object.keys(roots)) {
      if (!visited.has(r)) {
        diagnostics.push({
          code: 'html-unsupported-root',
          impact: 'lossy',
          message: `Omitted root "${r}".`,
          root: r,
          severity: 'warning',
        });
      }
    }
  }
  return incEd ? out : stripHtmlAttrs(out);
}

export const serEditorNodes = (
  editor: Editor,
  nodes: readonly Descendant[],
  opts?: SerializeCoreOptions
) =>
  serializeHtmlCore(
    nodes,
    {
      ...opts,
      compiledPlugins: editor.state.plugins,
      editor,
      schema: editor.state.schema,
    },
    [],
    'allow'
  );

/** Shared clipboard HTML serializer used by `html-clipboard.ts`. */
export const serializeEditorNodesToHtml = (
  editor: Editor,
  nodes: readonly Descendant[],
  basePath: Path = [],
  richOptions?: Readonly<{
    readonly renderFallback: (el: ElementNode, path: Path) => string;
    readonly serializeTable?: SerializeCoreOptions['serializeTable'];
  }>
): string => {
  const port = !basePath.length ? editor.getPort(HtmlCodecPort) : null;
  if (!richOptions && port) return port.serialize(nodes);
  return serEditorNodes(editor, nodes, {
    basePath,
    clipboard: Boolean(richOptions),
    renderFallback: richOptions?.renderFallback,
    serializeTable: richOptions?.serializeTable,
  });
};
