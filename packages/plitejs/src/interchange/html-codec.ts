import {
  decodeSafeCodePoint,
  freezeSortedStringMap,
  isCssWhitespaceCode,
  isSafeObjectKey,
  serializeInlineCssDeclarations,
} from './css-safety';
import {
  createLimitErrorDiagnostic,
  rejectInterchangeResult,
  resolveInterchangeLimits,
  sanitizeHtmlCommentValue,
  sanitizeInterchangeTree,
} from './sanitize';
import type {
  InterchangeCommentNode,
  InterchangeElementNode,
  InterchangeErrorDiagnostic,
  InterchangeNamespace,
  InterchangeNode,
  InterchangeSanitizeResult,
  InterchangeSerializeHtmlResult,
  InterchangeTree,
  InterchangeWarningDiagnostic,
  ParseInterchangeHtmlOptions,
  SerializeInterchangeHtmlOptions,
} from './types';

const VOID_ELEMENTS: ReadonlySet<string> = new Set([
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

const RAW_TEXT_ELEMENTS: ReadonlySet<string> = new Set([
  'iframe',
  'noembed',
  'noframes',
  'noscript',
  'plaintext',
  'script',
  'style',
  'textarea',
  'title',
  'xmp',
]);

const P_AUTO_CLOSE_TAGS: ReadonlySet<string> = new Set([
  'address',
  'article',
  'aside',
  'blockquote',
  'details',
  'div',
  'dl',
  'fieldset',
  'figcaption',
  'figure',
  'footer',
  'form',
  'h1',
  'h2',
  'h3',
  'h4',
  'h5',
  'h6',
  'header',
  'hgroup',
  'hr',
  'main',
  'menu',
  'nav',
  'ol',
  'p',
  'pre',
  'section',
  'table',
  'ul',
]);

const NAMED_ENTITIES: Readonly<Record<string, string>> = Object.freeze({
  amp: '&',
  apos: "'",
  bsol: '\\',
  colon: ':',
  copy: '\u00A9',
  emdash: '\u2014',
  endash: '\u2013',
  gt: '>',
  hellip: '\u2026',
  laquo: '\u00AB',
  ldquo: '\u201C',
  lpar: '(',
  lsquo: '\u2018',
  lt: '<',
  mdash: '\u2014',
  nbsp: '\u00A0',
  ndash: '\u2013',
  newline: '\n',
  num: '#',
  quot: '"',
  raquo: '\u00BB',
  rdquo: '\u201D',
  reg: '\u00AE',
  rpar: ')',
  rsquo: '\u2019',
  semi: ';',
  sol: '/',
  tab: '\t',
  times: '\u00D7',
  trade: '\u2122',
});

const ENTITY_RE =
  /&(?:#x([0-9a-fA-F]{1,7});?|#([0-9]{1,8});?|([a-zA-Z][a-zA-Z0-9]{1,31});)/gu;

/** Compute UTF-8 byte length purely in JS (works on Hermes, Workers, Node, browsers). */
export const utf8ByteLength = (value: string): number => {
  let bytes = 0;

  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);

    if (code <= 0x7f) {
      bytes += 1;
    } else if (code <= 0x7_ff) {
      bytes += 2;
    } else if (code >= 0xd8_00 && code <= 0xdb_ff) {
      const next = value.charCodeAt(i + 1);

      if (next >= 0xdc_00 && next <= 0xdf_ff) {
        bytes += 4;
        i += 1;
      } else {
        bytes += 3;
      }
    } else {
      bytes += 3;
    }
  }

  return bytes;
};

/** Single-pass HTML entity decoding (never double-decodes). */
const decodeHtmlEntities = (raw: string): string => {
  if (!raw.includes('&')) return raw.replaceAll('\u0000', '\uFFFD');

  return raw
    .replaceAll('\u0000', '\uFFFD')
    .replaceAll(
      ENTITY_RE,
      (
        match,
        hex: string | undefined,
        dec: string | undefined,
        named: string | undefined
      ) => {
        if (hex !== undefined) {
          return decodeSafeCodePoint(Number.parseInt(hex, 16));
        }
        if (dec !== undefined) {
          return decodeSafeCodePoint(Number.parseInt(dec, 10));
        }
        if (named !== undefined) {
          const lower = named.toLowerCase();

          if (Object.hasOwn(NAMED_ENTITIES, lower)) {
            return NAMED_ENTITIES[lower];
          }
        }

        return match;
      }
    );
};

const isTagNameStart = (code: number): boolean =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

const isTagNameChar = (code: number): boolean =>
  isTagNameStart(code) ||
  (code >= 0x30 && code <= 0x39) ||
  code === 0x2d ||
  code === 0x3a;

const isAttrNameStop = (code: number): boolean =>
  isCssWhitespaceCode(code) || code === 0x3d || code === 0x3e || code === 0x2f;

const findRawTextCloseTag = (
  html: string,
  from: number,
  lowerTag: string
): number => {
  const len = html.length;
  const tagLen = lowerTag.length;
  let i = html.indexOf('</', from);

  while (i !== -1) {
    const afterTag = i + 2 + tagLen;

    if (afterTag <= len) {
      let matched = true;

      for (let k = 0; k < tagLen; k += 1) {
        const code = html.charCodeAt(i + 2 + k);
        const lowerCode = code >= 0x41 && code <= 0x5a ? code + 0x20 : code;

        if (lowerCode !== lowerTag.charCodeAt(k)) {
          matched = false;
          break;
        }
      }
      if (matched) {
        if (afterTag === len) return i;
        const delim = html.charCodeAt(afterTag);

        if (isCssWhitespaceCode(delim) || delim === 0x2f || delim === 0x3e) {
          return i;
        }
      }
    }
    i = html.indexOf('</', i + 2);
  }

  return -1;
};

type MutableTextNode = {
  endOffset: number;
  kind: 'mutable-text';
  startOffset: number;
  text: string;
};

type PendingChild = InterchangeNode | MutableTextNode;

type MutableElementFrame = {
  attributes: Readonly<Record<string, string>>;
  children: PendingChild[];
  namespace: InterchangeNamespace;
  startOffset: number;
  tag: string;
};

const freezePendingChildren = (
  children: readonly PendingChild[]
): readonly InterchangeNode[] =>
  Object.freeze(
    children.map((child): InterchangeNode =>
      child.kind === 'mutable-text'
        ? Object.freeze({
            kind: 'text',
            source: Object.freeze({
              endOffset: child.endOffset,
              startOffset: child.startOffset,
            }),
            text: child.text,
          })
        : child
    )
  );

const freezeFrame = (
  frame: MutableElementFrame,
  endOffset: number
): InterchangeElementNode =>
  Object.freeze({
    attributes: frame.attributes,
    children: freezePendingChildren(frame.children),
    kind: 'element',
    ...(frame.namespace !== 'html' ? { namespace: frame.namespace } : {}),
    source: Object.freeze({ endOffset, startOffset: frame.startOffset }),
    tag: frame.tag,
  });

/**
 * Parse an HTML fragment string into a strictly immutable `InterchangeTree`
 * purely in TypeScript with zero DOM globals and zero external dependencies.
 *
 * Enforces WHATWG rawtext/RCDATA states (`script`, `style`, `textarea`,
 * `title`, `xmp`, `iframe`, `noembed`, `noframes`, `noscript`, `plaintext`),
 * first-attribute-wins, single-pass entity decoding, byte/depth/node bounds,
 * and default allowlist sanitization (unless `sanitize: false`).
 */
export const parseInterchangeHtml = (
  html: string,
  options?: ParseInterchangeHtmlOptions
): InterchangeSanitizeResult => {
  if (typeof html !== 'string') {
    throw new TypeError('parseInterchangeHtml expects an HTML string.');
  }
  if (
    options !== undefined &&
    (typeof options !== 'object' || options === null || Array.isArray(options))
  ) {
    throw new TypeError('parseInterchangeHtml options must be a plain object.');
  }

  const sanitizePolicy =
    options?.sanitize === false ? undefined : options?.sanitize;
  const limits = resolveInterchangeLimits(
    options?.limits ?? sanitizePolicy?.limits
  );
  const byteLength = utf8ByteLength(html);

  if (byteLength > limits.maxBytes) {
    return rejectInterchangeResult(
      createLimitErrorDiagnostic('maxBytes', limits.maxBytes, byteLength)
    );
  }

  const preserveComments =
    options?.preserveComments ?? sanitizePolicy?.allowComments ?? false;

  const rootChildren: PendingChild[] = [];
  const stack: MutableElementFrame[] = [];
  let nodeCount = 0;
  let limitError: InterchangeErrorDiagnostic | null = null;

  const currentChildren = (): PendingChild[] =>
    stack.at(-1)?.children ?? rootChildren;

  const currentNamespace = (): InterchangeNamespace =>
    stack.at(-1)?.namespace ?? 'html';

  const countNode = (): boolean => {
    nodeCount += 1;
    if (nodeCount > limits.maxNodes) {
      limitError = createLimitErrorDiagnostic(
        'maxNodes',
        limits.maxNodes,
        nodeCount
      );

      return false;
    }

    return true;
  };

  const checkDepth = (): boolean => {
    if (stack.length + 1 > limits.maxDepth) {
      limitError = createLimitErrorDiagnostic(
        'maxDepth',
        limits.maxDepth,
        stack.length + 1
      );

      return false;
    }

    return true;
  };

  const pushText = (raw: string, startOffset: number, endOffset: number) => {
    if (raw.length === 0 || limitError) return;
    const text = decodeHtmlEntities(raw);
    const siblings = currentChildren();
    const prev = siblings.at(-1);

    if (prev && prev.kind === 'mutable-text') {
      prev.text += text;
      prev.endOffset = endOffset;

      return;
    }
    if (!countNode()) return;
    siblings.push({ endOffset, kind: 'mutable-text', startOffset, text });
  };

  const closeTop = (endOffset: number) => {
    const popped = stack.pop();

    if (popped) currentChildren().push(freezeFrame(popped, endOffset));
  };

  const len = html.length;
  let i = 0;

  while (i < len) {
    if (limitError) break;
    const lt = html.indexOf('<', i);

    if (lt === -1) {
      pushText(html.slice(i), i, len);
      break;
    }
    if (lt > i) {
      pushText(html.slice(i, lt), i, lt);
      if (limitError) break;
    }

    if (html.startsWith('<!--', lt)) {
      let endIdx = len;
      let nextPos = len;

      // WHATWG abrupt comment close `<!-->` and `<!--->`
      if (html.startsWith('<!-->', lt)) {
        endIdx = lt + 4;
        nextPos = lt + 5;
      } else if (html.startsWith('<!--->', lt)) {
        endIdx = lt + 4;
        nextPos = lt + 6;
      } else {
        const standardEnd = html.indexOf('-->', lt + 4);
        const bangEnd = html.indexOf('--!>', lt + 4);

        if (standardEnd !== -1 && (bangEnd === -1 || standardEnd <= bangEnd)) {
          endIdx = standardEnd;
          nextPos = standardEnd + 3;
        } else if (bangEnd !== -1) {
          endIdx = bangEnd;
          nextPos = bangEnd + 4;
        }
      }

      if (preserveComments && countNode()) {
        currentChildren().push(
          Object.freeze<InterchangeCommentNode>({
            kind: 'comment',
            source: Object.freeze({ endOffset: nextPos, startOffset: lt }),
            value: html
              .slice(lt + 4, Math.max(lt + 4, endIdx))
              .replaceAll('\u0000', '\uFFFD'),
          })
        );
      }
      i = nextPos;
      continue;
    }

    if (html.startsWith('<![CDATA[', lt)) {
      const cdataEnd = html.indexOf(']]>', lt + 9);
      const nextPos = cdataEnd === -1 ? len : cdataEnd + 3;

      if (currentNamespace() !== 'html') {
        pushText(
          html.slice(lt + 9, cdataEnd === -1 ? len : cdataEnd),
          lt,
          nextPos
        );
      }
      i = nextPos;
      continue;
    }

    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = html.indexOf('>', lt + 2);

      i = gt === -1 ? len : gt + 1;
      continue;
    }

    if (html[lt + 1] === '/') {
      let pos = lt + 2;

      if (pos < len && isTagNameStart(html.charCodeAt(pos))) {
        const nameStart = pos;

        while (pos < len && isTagNameChar(html.charCodeAt(pos))) pos += 1;
        const closeTag = html.slice(nameStart, pos).toLowerCase();
        const gt = html.indexOf('>', pos);
        const endPos = gt === -1 ? len : gt + 1;

        for (let s = stack.length - 1; s >= 0; s -= 1) {
          if (stack[s].tag.toLowerCase() === closeTag) {
            while (stack.length > s) closeTop(endPos);
            break;
          }
        }
        i = endPos;
        continue;
      }

      const gt = html.indexOf('>', pos);

      i = gt === -1 ? len : gt + 1;
      continue;
    }

    if (lt + 1 < len && isTagNameStart(html.charCodeAt(lt + 1))) {
      let pos = lt + 1;

      while (pos < len && isTagNameChar(html.charCodeAt(pos))) pos += 1;
      const rawTag = html.slice(lt + 1, pos);
      const lowerTag = rawTag.toLowerCase();
      const parentNs = currentNamespace();
      const namespace: InterchangeNamespace =
        lowerTag === 'svg' ? 'svg' : lowerTag === 'math' ? 'mathml' : parentNs;
      const tag = namespace === 'svg' ? rawTag : lowerTag;

      const top = stack.at(-1);

      if (
        namespace === 'html' &&
        top?.namespace === 'html' &&
        ((top.tag === 'p' && P_AUTO_CLOSE_TAGS.has(lowerTag)) ||
          (top.tag === 'li' && lowerTag === 'li'))
      ) {
        closeTop(lt);
      }

      // First-attribute-wins per HTML5.
      const attrMap = new Map<string, string>();
      let selfClosing = false;

      while (pos < len) {
        while (pos < len && isCssWhitespaceCode(html.charCodeAt(pos))) pos += 1;
        if (pos >= len) break;
        if (html[pos] === '>') {
          pos += 1;
          break;
        }
        if (html[pos] === '/') {
          if (html[pos + 1] === '>') {
            selfClosing = true;
            pos += 2;
            break;
          }
          pos += 1;
          continue;
        }

        const attrStart = pos;

        while (pos < len && !isAttrNameStop(html.charCodeAt(pos))) pos += 1;
        const rawAttrName = html.slice(attrStart, pos);

        while (pos < len && isCssWhitespaceCode(html.charCodeAt(pos))) pos += 1;

        let rawAttrValue = '';

        if (pos < len && html[pos] === '=') {
          pos += 1;
          while (pos < len && isCssWhitespaceCode(html.charCodeAt(pos))) {
            pos += 1;
          }
          if (pos < len && (html[pos] === '"' || html[pos] === "'")) {
            const quote = html[pos];

            pos += 1;
            const valStart = pos;
            const valEnd = html.indexOf(quote, pos);

            if (valEnd === -1) {
              rawAttrValue = html.slice(valStart);
              pos = len;
            } else {
              rawAttrValue = html.slice(valStart, valEnd);
              pos = valEnd + 1;
            }
          } else {
            const valStart = pos;

            while (
              pos < len &&
              !isCssWhitespaceCode(html.charCodeAt(pos)) &&
              html[pos] !== '>'
            ) {
              pos += 1;
            }
            rawAttrValue = html.slice(valStart, pos);
          }
        }

        const normalizedAttrName =
          namespace === 'svg' ? rawAttrName : rawAttrName.toLowerCase();

        if (
          normalizedAttrName.length > 0 &&
          isSafeObjectKey(normalizedAttrName) &&
          !attrMap.has(normalizedAttrName)
        ) {
          attrMap.set(normalizedAttrName, decodeHtmlEntities(rawAttrValue));
        }
      }

      if (!countNode() || !checkDepth()) break;

      const attributes = freezeSortedStringMap(attrMap);
      const isVoid = namespace === 'html' && VOID_ELEMENTS.has(lowerTag);
      const isRawText =
        namespace === 'html' && RAW_TEXT_ELEMENTS.has(lowerTag) && !selfClosing;

      if (isRawText) {
        let rawEnd = len;
        let nextPos = len;

        if (lowerTag !== 'plaintext') {
          const closeIdx = findRawTextCloseTag(html, pos, lowerTag);

          if (closeIdx !== -1) {
            rawEnd = closeIdx;
            const gt = html.indexOf('>', rawEnd + 2 + lowerTag.length);

            nextPos = gt === -1 ? len : gt + 1;
          }
        }

        const rawContent = html.slice(pos, rawEnd);
        const textContent =
          lowerTag === 'textarea' || lowerTag === 'title'
            ? decodeHtmlEntities(rawContent)
            : rawContent.replaceAll('\u0000', '\uFFFD');
        const children: PendingChild[] = [];

        if (textContent.length > 0 && countNode()) {
          children.push(
            Object.freeze({
              kind: 'text',
              source: Object.freeze({ endOffset: rawEnd, startOffset: pos }),
              text: textContent,
            })
          );
        }

        currentChildren().push(
          freezeFrame(
            { attributes, children, namespace, startOffset: lt, tag },
            nextPos
          )
        );
        i = nextPos;
        continue;
      }

      if (isVoid || (selfClosing && namespace !== 'html')) {
        currentChildren().push(
          freezeFrame(
            { attributes, children: [], namespace, startOffset: lt, tag },
            pos
          )
        );
        i = pos;
        continue;
      }

      stack.push({ attributes, children: [], namespace, startOffset: lt, tag });
      i = pos;
      continue;
    }

    pushText('<', lt, lt + 1);
    i = lt + 1;
  }

  while (stack.length > 0) closeTop(len);

  if (limitError) return rejectInterchangeResult(limitError);

  const rawTree: InterchangeTree = Object.freeze({
    nodes: freezePendingChildren(rootChildren),
    openEnd: 0,
    openStart: 0,
  });

  if (options?.sanitize === false) {
    return Object.freeze({
      diagnostics: Object.freeze([]),
      ok: true,
      tree: rawTree,
    });
  }

  return sanitizeInterchangeTree(rawTree, {
    ...sanitizePolicy,
    limits,
  });
};

const escapeHtmlText = (value: string): string =>
  value
    .replaceAll('\u0000', '\uFFFD')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;');

const escapeHtmlAttr = (value: string): string =>
  escapeHtmlText(value).replaceAll('"', '&quot;');

/**
 * Serialize an `InterchangeTree` into canonical HTML purely in TypeScript.
 *
 * Runs allowlist sanitization by default (`sanitize !== false`), enforces
 * resource limits, escapes text/attributes/comments safely, and returns a
 * discriminated result carrying every warning or error diagnostic.
 */
export const serializeInterchangeHtml = (
  tree: InterchangeTree,
  options?: SerializeInterchangeHtmlOptions
): InterchangeSerializeHtmlResult => {
  if (typeof tree !== 'object' || tree === null || Array.isArray(tree)) {
    throw new TypeError('serializeInterchangeHtml expects an InterchangeTree.');
  }
  if (
    options !== undefined &&
    (typeof options !== 'object' || options === null || Array.isArray(options))
  ) {
    throw new TypeError(
      'serializeInterchangeHtml options must be a plain object.'
    );
  }

  const sanitizePolicy =
    options?.sanitize === false ? undefined : options?.sanitize;
  const limits = resolveInterchangeLimits(
    options?.limits ?? sanitizePolicy?.limits
  );

  let effectiveTree = tree;
  const diagnostics: InterchangeWarningDiagnostic[] = [];

  if (options?.sanitize !== false) {
    const sanitized = sanitizeInterchangeTree(tree, {
      ...sanitizePolicy,
      limits,
    });

    if (!sanitized.ok) return sanitized;
    effectiveTree = sanitized.tree;
    diagnostics.push(...sanitized.diagnostics);
  }

  const parts: string[] = [];
  let nodeCount = 0;
  let limitError: InterchangeErrorDiagnostic | null = null;

  const emitNodes = (nodes: readonly InterchangeNode[], depth: number) => {
    if (nodes.length === 0) return;
    if (depth > limits.maxDepth) {
      limitError ??= createLimitErrorDiagnostic(
        'maxDepth',
        limits.maxDepth,
        depth
      );

      return;
    }

    for (const node of nodes) {
      if (limitError) return;
      nodeCount += 1;
      if (nodeCount > limits.maxNodes) {
        limitError = createLimitErrorDiagnostic(
          'maxNodes',
          limits.maxNodes,
          nodeCount
        );

        return;
      }

      if (node.kind === 'text') {
        parts.push(escapeHtmlText(node.text));
        continue;
      }

      if (node.kind === 'comment') {
        parts.push(`<!--${sanitizeHtmlCommentValue(node.value)}-->`);
        continue;
      }

      const lowerTag = node.tag.toLowerCase();
      const attrParts: string[] = [];
      const attrKeys = Object.keys(node.attributes)
        .filter((key) => isSafeObjectKey(key) && key.toLowerCase() !== 'style')
        .sort();

      for (const key of attrKeys) {
        attrParts.push(`${key}="${escapeHtmlAttr(node.attributes[key])}"`);
      }

      if (node.styles && Object.keys(node.styles).length > 0) {
        const styleText = serializeInlineCssDeclarations(node.styles);

        if (styleText.length > 0) {
          attrParts.push(`style="${escapeHtmlAttr(styleText)}"`);
        }
      }

      const openTag =
        attrParts.length > 0
          ? `<${node.tag} ${attrParts.join(' ')}>`
          : `<${node.tag}>`;

      if (
        (node.namespace === undefined || node.namespace === 'html') &&
        VOID_ELEMENTS.has(lowerTag)
      ) {
        parts.push(openTag);
        continue;
      }

      parts.push(openTag);
      emitNodes(node.children, depth + 1);
      parts.push(`</${node.tag}>`);
    }
  };

  if (
    options?.includeOpenDepthAttributes &&
    (effectiveTree.openStart > 0 || effectiveTree.openEnd > 0)
  ) {
    parts.push(
      `<div data-interchange-open-start="${effectiveTree.openStart}" data-interchange-open-end="${effectiveTree.openEnd}">`
    );
    emitNodes(effectiveTree.nodes, 1);
    parts.push('</div>');
  } else {
    emitNodes(effectiveTree.nodes, 1);
  }

  if (limitError) return rejectInterchangeResult(limitError, diagnostics);

  const html = parts.join('');
  const byteLength = utf8ByteLength(html);

  if (byteLength > limits.maxBytes) {
    return rejectInterchangeResult(
      createLimitErrorDiagnostic('maxBytes', limits.maxBytes, byteLength),
      diagnostics
    );
  }

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    html,
    ok: true,
  });
};
