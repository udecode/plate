import { decodeHtmlEntities, words } from '../core/render-values';
import { DEFAULT_TEXT_PARSE_LIMITS } from '../interchange/conversion-laws';
import { LightDocument, LightNode } from './engine/node';
import {
  parseHtmlAttrs,
  RAW_SKIP_HTML_TAGS,
  scanHtmlTokens,
} from './engine/write';
import { clipboardPlugin } from './stream';
import { HtmlLimitError, type HtmlTreeReader, sourceLocation } from './tree';
import type { HtmlWarningDiagnostic } from './types';

interface Parse5Attr {
  readonly name: string;
  readonly prefix?: string;
  readonly value: string;
}

interface Parse5Error {
  readonly code: string;
  readonly endOffset: number;
  readonly startOffset: number;
}

interface Parse5Module {
  readonly ErrorCodes: Readonly<{
    controlCharacterReference: string;
    missingDoctype: string;
  }>;
  readonly html: Readonly<{
    DOCUMENT_MODE: Readonly<{ NO_QUIRKS: string }>;
  }>;
  readonly parse: (html: string, options: Record<string, unknown>) => unknown;
  readonly parseFragment: (
    html: string,
    options: Record<string, unknown>
  ) => LightNode;
}

const [TEXT, COMMENT, DOCTYPE] = [3, 8, 10];
const nameOf = ({ name, prefix }: Parse5Attr) =>
  prefix ? `${prefix}:${name}` : name;

let cachedParse5: Parse5Module | null | undefined;
const loadParse5 = (): Parse5Module | null => {
  if (cachedParse5 !== undefined) return cachedParse5;
  try {
    const proc =
      typeof process !== 'undefined'
        ? (process as {
            cwd?: () => string;
            getBuiltinModule?: (id: string) => unknown;
          })
        : undefined;
    const mod = proc?.getBuiltinModule?.('node:module') as
      | { createRequire?: (url: string) => (id: string) => unknown }
      | undefined;
    if (mod?.createRequire) {
      const id = ['parse', '5'].join('');
      const roots = [import.meta.url];
      if (typeof proc?.cwd === 'function') {
        roots.push(`${proc.cwd()}/package.json`);
      }
      for (const root of roots) {
        try {
          const loaded = mod.createRequire(root)(id) as
            | Parse5Module
            | undefined;
          if (loaded && typeof loaded.parse === 'function') {
            return (cachedParse5 = loaded);
          }
        } catch {
          // Try next resolution root.
        }
      }
    }
  } catch {
    // Optional peer `parse5` is not installed; fall back to built-in HTML parser.
  }
  return (cachedParse5 = null);
};

const createAdapter = (
  p5: Parse5Module,
  page: LightDocument,
  maxNodes: number
) => {
  let made = 0;
  let mode = p5.html.DOCUMENT_MODE.NO_QUIRKS;
  let placed: { nodes: LightNode[]; parent: LightNode } | null = null;
  const make = (
    type: number,
    value?: string,
    name?: string,
    namespace?: string
  ): LightNode => {
    made += 1;
    if (made > maxNodes + 8) {
      throw new HtmlLimitError('maxNodes', maxNodes, maxNodes + 1);
    }
    return new LightNode({ document: page, name, namespace, type, value });
  };
  const addText = (
    parent: LightNode,
    text: string,
    next: LightNode | null
  ): void => {
    let node = next ? next.previousSibling : parent.lastChild;
    if (node?.nodeType === TEXT) node.data += text;
    else {
      node = make(TEXT, text);
      parent.place([node], next);
    }
    placed = { nodes: next ? [node, next] : [node], parent };
  };
  return {
    adoptAttributes: (el: LightNode, attrs: readonly Parse5Attr[]) => {
      for (const a of attrs) {
        const n = nameOf(a);
        if (!el.hasAttribute(n)) el.setAttribute(n, a.value);
      }
    },
    appendChild: (p: LightNode, n: LightNode) => {
      p.appendChild(n);
    },
    createCommentNode: (data: string) => make(COMMENT, data),
    createDocument: () => page,
    createDocumentFragment: () => page.createDocumentFragment(),
    createElement: (name: string, ns: string, attrs: readonly Parse5Attr[]) => {
      const el = make(1, undefined, name, ns);
      for (const a of attrs) el.setAttribute(nameOf(a), a.value);
      return el;
    },
    createTextNode: (v: string) => make(TEXT, v),
    detachNode: (n: LightNode) => n.remove(),
    getAttrList: (el: LightNode) => el.attributes,
    getChildNodes: (p: LightNode) => {
      const known = placed?.parent === p ? placed.nodes : null;
      placed = null;
      return known ?? p.childNodes;
    },
    getCommentNodeContent: (n: LightNode) => n.data,
    getDocumentMode: () => mode,
    getDocumentTypeNodeName: () => '',
    getDocumentTypeNodePublicId: () => '',
    getDocumentTypeNodeSystemId: () => '',
    getFirstChild: (p: LightNode) => p.firstChild,
    getNamespaceURI: (el: LightNode) => el.namespaceURI,
    getNodeSourceCodeLocation: (n: LightNode) => n.location,
    getParentNode: (n: LightNode) => n.parentNode,
    getTagName: (el: LightNode) => el.localName ?? '',
    getTemplateContent: (t: LightNode) => t.content ?? t,
    getTextNodeContent: (n: LightNode) => n.data,
    insertBefore: (p: LightNode, n: LightNode, next: LightNode | null) =>
      p.place([n], next),
    insertText: (p: LightNode, text: string) => addText(p, text, null),
    insertTextBefore: addText,
    isCommentNode: (n: LightNode): n is LightNode => n.nodeType === COMMENT,
    isDocumentTypeNode: (n: LightNode): n is LightNode =>
      n.nodeType === DOCTYPE,
    isElementNode: (n: LightNode): n is LightNode => n.nodeType === 1,
    isTextNode: (n: LightNode): n is LightNode => n.nodeType === TEXT,
    setDocumentMode: (_: LightNode, next: string) => {
      mode = next;
    },
    setDocumentType: (p: LightNode) => {
      p.appendChild(make(DOCTYPE));
    },
    setNodeSourceCodeLocation: (
      n: LightNode,
      loc: { endOffset: number; startOffset: number } | null
    ) => {
      n.location = loc;
    },
    setTemplateContent: (t: LightNode, c: LightNode) => {
      t.content = c;
    },
    updateNodeSourceCodeLocation: (
      n: LightNode,
      loc: { endOffset: number; startOffset: number }
    ) => {
      n.location = { ...n.location, ...loc };
    },
  };
};

const ENDS: ReadonlyMap<string, readonly [RegExp, RegExp]> = new Map([
  ['a', [/^a$/, /^(?:table|body|html)$/]],
  ['li', [/^li$/, /^(?:ol|ul)$/]],
  ['p', [/^p$/, /^(?!p$)/]],
  ['td', [/^t[dh]$/, /^t(?:able|r)$/]],
  ['th', [/^t[dh]$/, /^t(?:able|r)$/]],
  ['tr', [/^tr$/, /^table$/]],
]);
/*#__PURE__*/
const BLOCK_PLAIN = words(
  'address article aside blockquote body caption center col colgroup dd details dialog dir div dl dt fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr html legend li listing main menu nav ol optgroup option p plaintext pre search section summary table tbody td tfoot th thead tr ul xmp'
);
/*#__PURE__*/
const FALLBACK_SKIP_RAW = new Set(
  Array.from(RAW_SKIP_HTML_TAGS).filter((t) => t !== 'style')
);
const decodeText = (raw: string) =>
  decodeHtmlEntities(raw.replace(/&nbsp;?/g, '\u00A0'));

function readFallbackTree(
  source: string,
  kind: 'document' | 'slice',
  maxNodes: number,
  maxDepth: number
): LightDocument {
  const page = new LightDocument();
  const root = page.createElement('html');
  const head = page.createElement('head');
  const body = page.createElement('body');
  root.append(head, body);
  page.append(root);
  let made = 3;
  const check = () => {
    made += 1;
    if (made > maxNodes + 8) {
      throw new HtmlLimitError('maxNodes', maxNodes, maxNodes + 1);
    }
  };
  const open: LightNode[] = [body];
  let inHead = false;
  const end = (
    isEnded: (t: string) => boolean,
    isWall?: (t: string) => boolean
  ) => {
    for (let n = open.length - 1; n > 0; n -= 1) {
      const tag = open[n].localName ?? '';
      if (isEnded(tag)) {
        open.length = n;
        return;
      }
      if (isWall?.(tag)) return;
    }
  };
  const add = (tag: string, rawAttrs: string, isEmpty: boolean) => {
    check();
    const el = page.createElement(tag);
    for (const [k, v] of Object.entries(parseHtmlAttrs(rawAttrs))) {
      el.setAttribute(k, v);
    }
    const target = inHead && open.length === 1 ? head : open.at(-1);
    target?.append(el);
    if (!isEmpty && open.length < maxDepth + 8) open.push(el);
  };
  const skipRawTags = /<math\b/i.test(source)
    ? new Set(Array.from(FALLBACK_SKIP_RAW).filter((t) => t !== 'math'))
    : FALLBACK_SKIP_RAW;
  scanHtmlTokens(source, {
    onSkipRawTag: (tag, rawAttrs, isClose) => {
      if (!isClose) add(tag, rawAttrs, true);
    },
    onTag: (tag, rawAttrs, isClose, isVoid, isClosed) => {
      if (kind === 'document' && tag === 'html') {
        if (!isClose) {
          for (const [k, v] of Object.entries(parseHtmlAttrs(rawAttrs))) {
            if (!root.hasAttribute(k)) root.setAttribute(k, v);
          }
        }
        return;
      }
      if (kind === 'document' && tag === 'head') {
        inHead = !isClose;
        open.length = 1;
        return;
      }
      if (kind === 'document' && tag === 'body') {
        inHead = false;
        open.length = 1;
        if (!isClose) {
          for (const [k, v] of Object.entries(parseHtmlAttrs(rawAttrs))) {
            if (!body.hasAttribute(k)) body.setAttribute(k, v);
          }
        }
        return;
      }
      if (isClose) {
        end((own) => own === tag);
        return;
      }
      const ends = ENDS.get(tag);
      let reopen: LightNode[] | undefined;
      if (ends) {
        if (tag === 'a') {
          for (let n = open.length - 1; n > 0; n -= 1) {
            const o = open[n].localName ?? '';
            if (o === 'a') {
              reopen = open.slice(n + 1).filter((el) => {
                const t = el.localName ?? '';
                return !BLOCK_PLAIN.has(t) && t !== 'a';
              });
              open.length = n;
              break;
            }
            if (BLOCK_PLAIN.has(o) && ends[1].test(o)) break;
          }
        } else {
          end(
            (o) => ends[0].test(o),
            (o) => BLOCK_PLAIN.has(o) && ends[1].test(o)
          );
        }
      }
      if (reopen?.length) {
        for (const prev of reopen) {
          check();
          const clone = prev.cloneNode(false);
          open.at(-1)?.append(clone);
          if (open.length < maxDepth + 8) open.push(clone);
        }
      }
      add(
        tag,
        rawAttrs,
        isVoid ||
          (isClosed === true &&
            open.some(({ localName }) => localName === 'math'))
      );
    },
    onText: (text) => {
      check();
      const target = inHead && open.length === 1 ? head : open.at(-1);
      const value = target?.localName === 'style' ? text : decodeText(text);
      // HTML consumes the first line feed immediately after a pre start tag.
      const data =
        target?.localName === 'pre' && !target.firstChild
          ? value.replace(/^\r?\n/, '')
          : value;
      if (data) target?.append(page.createTextNode(data));
    },
    skipRawTags,
  });
  return page;
}

export const isServerParser = true;

/** Server/Worker HTML tree reader using optional `parse5` when installed, or built-in W2 HTML parser otherwise. */
export const readTree: HtmlTreeReader = (
  source,
  kind,
  { limits, recovery }
) => {
  const p5 = loadParse5();
  if (!p5) {
    const page = readFallbackTree(
      source,
      kind,
      limits.maxNodes,
      limits.maxDepth
    );
    return { document: page as unknown as Document };
  }
  const page = new LightDocument();
  const recovered: HtmlWarningDiagnostic[] = [];
  const onParseError = ({ code, endOffset, startOffset }: Parse5Error) => {
    if (
      code === p5.ErrorCodes.missingDoctype ||
      (code === p5.ErrorCodes.controlCharacterReference &&
        source
          .slice(Math.max(0, startOffset - 5), endOffset + 2)
          .includes('&#13;'))
    ) {
      return;
    }
    recovered.push({
      code: 'html-parser-recovery',
      impact: 'lossless',
      message: `The HTML parser recovered from ${code}.`,
      parserCode: code,
      severity: 'warning',
      source: sourceLocation(source, startOffset, endOffset),
    });
  };
  const options = {
    onParseError: recovery ? onParseError : null,
    scriptingEnabled: false,
    sourceCodeLocationInfo: true,
    treeAdapter: createAdapter(p5, page, limits.maxNodes),
  };
  if (kind === 'document') p5.parse(source, options);
  else {
    const [root, body] = [
      page.createElement('html'),
      page.createElement('body'),
    ];
    body.append(p5.parseFragment(source, options));
    root.append(page.createElement('head'), body);
    page.append(root);
  }
  return {
    document: page as unknown as Document,
    locate: (el) => {
      const { localName, location } = el as unknown as LightNode;
      return location
        ? sourceLocation(
            source,
            location.startOffset,
            location.endOffset,
            localName
          )
        : null;
    },
    recovery: recovered,
  };
};

export const createDefaultHtmlPlugin = () =>
  clipboardPlugin(
    (source) =>
      readTree(source, 'slice', {
        limits: DEFAULT_TEXT_PARSE_LIMITS,
        recovery: false,
      }).document.body
  );
