import {
  type Descendant,
  type Editor,
  EditorHtmlApiPort,
  type EditorHtmlPortApi,
  type ElementNode,
  facet,
  formatFacet,
  hasPlugin,
  HtmlCodecPort,
  type HtmlCodecPortApi,
  injectFacet,
  isElementNode,
  isTextNode,
  pluginOptions,
  type PortToken,
  type InternalSession,
} from '../../core';
import {
  htmlSerialize,
  type HtmlDiagnostic as Diagnostic,
  type HtmlParseLimits,
} from '../../core/api-html';
import { getRawSession } from '../../core/commit-pipeline';
import { sanitizeUrl } from '../../core/render-spec';
import {
  escapeHtmlText,
  escapeHtmlAttr,
  words,
} from '../../core/render-values';
import {
  matchesSingleHtmlRule,
  type HtmlCodecDescriptor,
} from '../../html/html-parse.rules.internal';
import {
  prepare,
  HEADING_TAGS,
  block,
  carrier,
  latexAttr,
  indentAttr,
  source,
  isFormula,
  isCodeBlockHtmlElement,
} from './equationPaste.internal';
import {
  type HtmlTreeElement as Element,
  type HtmlTreeNode as Node,
  readTree,
  isElement,
} from './equationTree.internal';

export const parseMathmlElementFromHtml = (html: string) =>
  readTree(html, undefined, Infinity).first;
type Options = {
  limits?: Partial<HtmlParseLimits>;
  lossPolicy?: 'allow' | 'reject';
  maxDepth?: number;
};
type Props = Record<string, unknown>;
const containers = words(
  'p div article section main header footer aside blockquote pre ol ul table h1 h2 h3 h4 h5 h6'
);
const inlineNames = words(
  'inlineEquation inline_equation link mention footnoteReference date'
);
let listId = 0;
const BUILTIN_MARK_TAGS: Readonly<Record<string, string>> = {
  b: 'bold',
  code: 'code',
  del: 'strikethrough',
  em: 'italic',
  i: 'italic',
  mark: 'highlight',
  s: 'strikethrough',
  strong: 'bold',
  sub: 'subscript',
  sup: 'superscript',
  u: 'underline',
};

const getInjectTargetsFor = (
  editor: Editor,
  pluginKey: string
): readonly unknown[] | undefined => {
  const opts = pluginOptions<Readonly<Record<string, unknown>>>(
    editor,
    pluginKey
  );
  if (Array.isArray(opts?.targetPlugins)) return opts.targetPlugins;
  for (const entry of facet(editor, injectFacet)) {
    if (entry.pluginKey === pluginKey && Array.isArray(entry.targetPlugins)) {
      return entry.targetPlugins;
    }
  }
  return undefined;
};

function targets(editor: Editor, key: string) {
  const types = getInjectTargetsFor(editor, key);
  const set = new Set<string>();
  if (key === 'list') set.add('paragraph');
  else if (!types?.length) {
    return new Set(['paragraph', 'heading', 'blockquote', ...HEADING_TAGS]);
  }
  for (const t of types ?? []) {
    const name = t && typeof t === 'object' && 'key' in t ? t.key : t;
    if (typeof name === 'string') set.add(name);
  }
  return set;
}
function codecsFor(editor: Editor) {
  const seen = new Set<string>();
  const entries = [];
  for (const [id, raw] of facet(editor, formatFacet).get('html') ?? []) {
    const codec = raw as HtmlCodecDescriptor & { priority?: number };
    if (!codec?.decode && !codec?.deserialize) continue;
    const key = codec.__key ?? id;
    if (seen.has(key) || key === 'equation' || key === 'inlineEquation') {
      continue;
    }
    seen.add(key);
    const mark = !!(
      codec.__isMark || editor.state.schema.property({ key, placement: 'text' })
    );
    entries.push({ codec, key, mark });
  }
  return entries.sort(
    (a, b) => (b.codec.priority ?? 0) - (a.codec.priority ?? 0)
  );
}
function createCodecElementFacade(el: Element): Record<string, unknown> {
  const styleMap = el.getStyleMap();
  const styleProxy: Record<string, unknown> = {
    getPropertyValue: (prop: string) => styleMap[prop.toLowerCase()] ?? '',
  };
  for (const [k, v] of Object.entries(styleMap)) {
    styleProxy[k] = v;
    const camel = k.replace(/-([a-z])/g, (_, ch: string) => ch.toUpperCase());
    styleProxy[camel] = v;
  }
  return {
    attributes: el.attributes,
    classList: el.classList,
    getAttribute: (name: string) => el.getAttribute(name),
    hasAttribute: (name: string) => el.hasAttribute(name),
    localName: el.localName,
    nodeName: el.tagName,
    style: styleProxy,
    tagName: el.tagName,
    textContent: el.textContent,
  };
}

function preText(nodes: Node[]) {
  let text = '';
  for (const [i, n] of nodes.entries()) {
    if (!isElement(n)) {
      text += n.textContent;
      continue;
    }
    const tag = n.localName;
    if (tag === 'select') continue;
    const line = /^(div|h[1-6]|li|p)$/.test(tag);
    if (line && text && !text.endsWith('\n')) text += '\n';
    text += tag === 'br' ? '\n' : preText(n.nodes);
    if (line && i + 1 < nodes.length && !text.endsWith('\n')) text += '\n';
  }
  return text;
}

function decode(
  body: Element,
  editor: Editor,
  diagnostics: Diagnostic[],
  has: (key: string) => boolean,
  accepted: Map<Element, string>
) {
  const { schema } = editor.state;
  const codecs = codecsFor(editor);
  const indentTargets = hasPlugin(editor, 'indent')
    ? targets(editor, 'indent')
    : null;
  const listTargets = targets(editor, 'list');
  const splitInline = new Set<ElementNode>();
  const inline = (n: Descendant) =>
    isTextNode(n) || inlineNames.has(n.type) || schema.isInline(n.type);
  const indent = (el: Element, type: string) => {
    const value = Number.parseInt(el.attrs[indentAttr], 10);
    return indentTargets?.has(type) && value > 0 && Number.isFinite(value)
      ? { indent: value }
      : {};
  };
  const reportRepair = (repair: string) =>
    diagnostics.push({
      action: 'replaced',
      code: 'html-schema-repair',
      impact: 'lossless',
      inputs: [],
      outputs: [],
      message: `HTML schema repair "${repair}" was lossless.`,
      owner: 'grammar',
      repair,
      severity: 'warning',
    });
  function unclaimed(el: Element) {
    for (const attr of [carrier, latexAttr]) {
      if (el.hasAttribute(attr)) {
        diagnostics.push({
          action: 'dropped',
          code: 'html-unsupported-content',
          impact: 'lossy',
          kind: 'attribute',
          message: `No HTML mapping represents attribute "${attr}" on <${el.localName}>; it was omitted.`,
          owner: 'html',
          phase: 'parse',
          severity: 'warning',
          source: source(el),
        });
      }
    }
  }
  function normalize(items: Descendant[], trim: boolean) {
    const out: Descendant[] = [];
    const spacer = () => {
      out.push({ text: '' });
      reportRepair('insert-inline-spacer');
    };
    for (const item of items) {
      const prev = out.at(-1);
      if (!isTextNode(item)) {
        if (!prev || !isTextNode(prev)) spacer();
        out.push(item);
        continue;
      }
      let text = item.text.replace(/[\t\n\f\r ]+/gu, ' ');
      if (!prev || (isTextNode(prev) && prev.text.endsWith(' '))) {
        text = text.replace(/^ /, '');
      }
      if (!text) continue;
      if (
        prev &&
        isTextNode(prev) &&
        Object.keys(item).length === Object.keys(prev).length &&
        Object.keys(item).every((k) => k === 'text' || prev[k] === item[k])
      ) {
        out[out.length - 1] = { ...prev, text: prev.text + text };
      } else out.push({ ...item, text });
    }
    const last = out.at(-1);
    if (last && !isTextNode(last)) spacer();
    else if (trim && last?.text.endsWith(' ')) {
      if (last.text === ' ' && out.length > 1) out.pop();
      else out[out.length - 1] = { ...last, text: last.text.slice(0, -1) };
    }
    return out.length ? out : [{ text: '' }];
  }
  function blocks(el: Element, marks: Props, depth: number): ElementNode[] {
    const heading = HEADING_TAGS.has(el.localName);
    const type = heading && has('heading') ? 'heading' : 'paragraph';
    const props = {
      ...indent(el, type),
      ...(type === 'heading' ? { level: Number(el.localName[1]) } : {}),
    };
    const out: ElementNode[] = [];
    let buffer: Descendant[] = [];
    function flush(beforeBlock = false) {
      if (buffer.some((n) => !isTextNode(n) || n.text.trim())) {
        if (el === body && (out.length || buffer.some(isElementNode))) {
          reportRepair('wrap-content');
        }
        out.push({
          ...props,
          children: normalize(buffer, el === body || !beforeBlock),
          type,
        });
      }
      buffer = [];
    }
    for (const item of walk(el, marks, depth, heading, true)) {
      if (isElementNode(item) && !inline(item)) {
        flush(
          heading ||
            el.localName === 'p' ||
            el.localName === 'li' ||
            splitInline.has(item)
        );
        out.push(
          props.indent &&
            item.indent === undefined &&
            indentTargets?.has(item.type)
            ? { ...item, indent: props.indent }
            : item
        );
      } else buffer.push(item);
    }
    flush();
    return out;
  }
  function list(el: Element, marks: Props, depth: number) {
    listId += 1;
    const id = `list_${listId}`;
    const listType = el.localName === 'ol' ? 'numbered' : 'bulleted';
    const out: ElementNode[] = [];
    for (const li of el.nodes) {
      if (!isElement(li)) continue;
      if (li.localName === 'ol' || li.localName === 'ul') {
        out.push(...list(li, marks, depth + 1));
      }
      if (li.localName !== 'li') continue;
      let head = true;
      for (const node of blocks(li, marks, depth + 1)) {
        if (node.listId === undefined) {
          if (head && listTargets.has(node.type)) {
            head = false;
            out.push({ ...node, indent: depth + 1, listId: id, listType });
            continue;
          }
          if (indentTargets?.has(node.type)) {
            out.push({ ...node, indent: depth + 2 });
            continue;
          }
        }
        out.push(node);
      }
    }
    return out;
  }
  function walk(
    parent: Element,
    marks: Props,
    depth: number,
    heading = false,
    container = false
  ): Descendant[] {
    const out: Descendant[] = [];
    let trim = false;
    for (const el of parent.nodes) {
      if (!isElement(el)) {
        if (el.nodeType === 3) {
          const text = trim
            ? el.nodeValue.replace(/^[\t\n\f\r ]+/u, '')
            : el.nodeValue;
          trim = false;
          if (text) out.push({ ...marks, text });
        }
        continue;
      }
      const tag = el.localName;
      if (tag === 'br') {
        trim = false;
        if (!el.classList.contains('Apple-interchange-newline')) {
          out.push({ ...marks, text: '\n' });
        }
        continue;
      }
      if (el.hasAttribute('data-editor-spacer')) continue;
      let facade: Props | undefined;
      let node: ElementNode | undefined;
      const next = { ...marks };
      const builtin = BUILTIN_MARK_TAGS[tag];
      if (builtin && hasPlugin(editor, builtin)) next[builtin] = true;
      for (const { codec, key, mark } of codecs) {
        if (mark && (accepted.has(el) || containers.has(tag))) continue;
        const { match } = codec;
        if (
          match
            ? !(Array.isArray(match) ? match : [match]).some(
                (rule) =>
                  (typeof rule.className !== 'string' ||
                    el.classList.contains(rule.className)) &&
                  matchesSingleHtmlRule(rule, tag, el.attrs, el.getStyleMap())
              )
            : codec.tag?.toLowerCase() !== tag
        ) {
          continue;
        }
        facade ??= createCodecElementFacade(el);
        let value: unknown;
        try {
          value = codec.decode
            ? codec.decode({ element: facade, tag, preserve: () => {} })
            : codec.deserialize?.(facade, { tag });
        } catch {
          continue;
        }
        if (mark) {
          if (value != null && value !== false) next[key] = value;
        } else if (
          value &&
          typeof value === 'object' &&
          !Array.isArray(value)
        ) {
          const record = value as Props;
          node = {
            ...record,
            type: (typeof record.type === 'string' && record.type) || key,
            children: Array.isArray(record.children)
              ? record.children
              : [{ text: '' }],
          };
          break;
        }
      }
      const latex = accepted.get(el);
      if (!node && latex !== undefined) {
        const type =
          has('equation') && block(el) ? 'equation' : 'inlineEquation';
        node = {
          children: [{ text: '' }],
          latex,
          type,
          ...(type === 'equation' ? indent(el, type) : {}),
        };
      }
      if (node) {
        if (!container && !inline(node)) splitInline.add(node);
        trim = tag === 'div' && inline(node);
        if (
          container &&
          !heading &&
          parent.localName !== 'p' &&
          (containers.has(tag) || block(el)) &&
          inline(node)
        ) {
          reportRepair('wrap-content');
          out.push({ type: 'paragraph', children: normalize([node], true) });
        } else out.push(node);
        continue;
      }
      if (isFormula(el)) unclaimed(el);
      if (tag === 'img' && (has('image') || has('img'))) {
        const url = el.attrs.src && sanitizeUrl(el.attrs.src);
        if (url) {
          out.push({
            children: [{ text: '' }],
            type: schema.nodes.has('image') ? 'image' : 'img',
            url,
          });
        }
        continue;
      }
      if (tag === 'a' && has('link') && el.attrs.href) {
        const url = sanitizeUrl(el.attrs.href);
        if (url) {
          const children = walk(el, marks, depth, heading);
          if (children.every(inline)) {
            out.push({
              type: 'link',
              url,
              children: children.length ? children : [{ text: '' }],
            });
          } else out.push(...children);
          continue;
        }
      }
      if (heading && tag === 'div') {
        out.push(...walk(el, marks, depth, true));
        trim = true;
      } else if (containers.has(tag)) {
        if (isCodeBlockHtmlElement(el, has('codeBlock'))) {
          for (const n of el.queryAll(
            (child) =>
              child.hasAttribute(carrier) || child.hasAttribute(latexAttr)
          )) {
            unclaimed(n);
          }
          out.push({
            children: [{ text: preText(el.nodes) }],
            type: 'codeBlock',
          });
        } else if ((tag === 'ol' || tag === 'ul') && has('list')) {
          out.push(...list(el, marks, depth));
        } else if (tag === 'table') {
          const text = el.textContent.trim();
          if (text) out.push({ children: [{ text }], type: 'paragraph' });
        } else out.push(...blocks(el, marks, depth));
      } else out.push(...walk(el, next, depth, heading));
    }
    return out;
  }
  return blocks(body, {}, 0);
}
export function parseEquationHtml(
  html: string,
  editor: Editor,
  options?: Options
) {
  const maximum = options?.limits?.maxDepth ?? options?.maxDepth ?? 256;
  const diagnostics: Diagnostic[] = [];
  const { body, head, depth } = readTree(
    html,
    () => {
      diagnostics.push({
        code: 'html-parser-recovery',
        impact: 'lossless',
        message: 'The HTML parser recovered from control-character-reference.',
        parserCode: 'control-character-reference',
        severity: 'warning',
      });
    },
    maximum
  );
  const has = (key: string) =>
    hasPlugin(editor, key) || editor.state.schema.nodes.has(key);
  if (depth > maximum) {
    diagnostics.length = 0;
    diagnostics.push({
      actual: depth,
      code: 'html-limit-exceeded',
      limit: 'maxDepth',
      maximum,
      message: `HTML maxDepth limit ${maximum} was exceeded by ${depth}.`,
      severity: 'error',
    });
  } else {
    const accepted = prepare(
      head,
      body,
      has,
      diagnostics,
      options?.lossPolicy !== 'allow'
    );
    if (!diagnostics.some((d) => d.severity === 'error')) {
      const nodes = decode(body, editor, diagnostics, has, accepted);
      return {
        ok: true as const,
        nodes,
        diagnostics: Object.freeze(diagnostics),
      };
    }
  }
  return { ok: false as const, diagnostics: Object.freeze(diagnostics) };
}
/** Serializes a block or inline equation node to Plate's carrier HTML. */
export function serializeEquationNodeHtml(
  latex: string,
  isBlock: boolean
): string {
  const attrLatex = escapeHtmlAttr(latex).replaceAll('\r', '&#13;');
  const textLatex = escapeHtmlText(latex);
  if (isBlock) {
    return `<div data-editor-html-equation="block" data-editor-html-equation-latex="${attrLatex}">$$${textLatex}$$</div>`;
  }
  return `<span data-editor-html-equation data-editor-html-equation-latex="${attrLatex}">$${textLatex}$</span>`;
}

const EQUATION_HTML_INSTALLED = new WeakSet<object>();
const READ_TO_EDITOR = new WeakMap<object, Editor>();

export function resolveEquationEditorFromTransfer(state: unknown) {
  return state && typeof state === 'object'
    ? READ_TO_EDITOR.get(state)
    : undefined;
}

export function installEquationHtmlRuntime(editor: Editor) {
  READ_TO_EDITOR.set(editor, editor);
  READ_TO_EDITOR.set(editor.state, editor);
  if (EQUATION_HTML_INSTALLED.has(editor) || !hasPlugin(editor, 'html')) {
    return () => {};
  }
  EQUATION_HTML_INSTALLED.add(editor);
  const host = getRawSession(editor) as InternalSession;
  const prior = host.getPort(HtmlCodecPort);
  const api = host.getPort(EditorHtmlApiPort);
  function install<T>(token: PortToken<T>, value: T) {
    const previous = host.getPort(token);
    host.replacePort(token, value);
    return () => {
      if (host.getPort(token) !== value) return;
      if (previous) host.replacePort(token, previous);
      else host.unregisterPort(token, value);
    };
  }
  const deserialize = (html: string) => {
    const result = parseEquationHtml(html, editor, { lossPolicy: 'allow' });
    return result.ok ? result.nodes : [];
  };
  const parse = (html: string, options?: Options) => {
    const result = parseEquationHtml(html, editor, options);
    if (!result.ok) return result;
    const document = { children: result.nodes };
    return {
      ok: true,
      diagnostics: result.diagnostics,
      data: document,
      document,
    };
  };
  const codec: HtmlCodecPortApi = {
    parse: deserialize,
    serialize(nodes) {
      if (prior) return prior.serialize(nodes);
      host.unregisterPort(HtmlCodecPort, codec);
      try {
        try {
          const result = htmlSerialize(editor, { children: nodes });
          return result.ok ? result.data : '';
        } catch {
          const result = htmlSerialize(editor, {
            document: { children: nodes },
            projection: 'accepted',
          });
          return result.ok ? result.data : '';
        }
      } finally {
        host.replacePort(HtmlCodecPort, codec);
      }
    },
  };
  const restoreCodec = install(HtmlCodecPort, codec);
  const htmlApi: EditorHtmlPortApi = {
    ...api,
    [Symbol.for('platejs.vnext.listAwareHtml')]: true,
    deserialize,
    parse,
    parseDocument: parse,
    parseSlice(html, options) {
      const result = parseEquationHtml(html, editor, options);
      if (!result.ok) return result;
      const slice = { content: result.nodes, openEnd: 0, openStart: 0 };
      return { ok: true, diagnostics: result.diagnostics, data: slice, slice };
    },
    serialize:
      api?.serialize ?? (() => ({ data: '', diagnostics: [], ok: false })),
  };
  const restoreApi = install(EditorHtmlApiPort, htmlApi);
  return () => {
    EQUATION_HTML_INSTALLED.delete(editor);
    restoreApi();
    restoreCodec();
  };
}
