import {
  isSafeObjectKey,
  parseInlineCssDeclarations,
  serializeInlineCssDeclarations,
} from './css-safety';
import {
  createLimitErrorDiagnostic,
  resolveInterchangeLimits,
  sanitizeInterchangeTree,
} from './sanitize';
import type {
  InterchangeCommentNode,
  InterchangeDiagnostic,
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

const safeCodePoint = (codePoint: number): string => {
  if (
    !Number.isFinite(codePoint) ||
    codePoint <= 0 ||
    codePoint > 0x10_ff_ff ||
    (codePoint >= 0xd8_00 && codePoint <= 0xdf_ff)
  ) {
    return '\uFFFD';
  }

  return String.fromCodePoint(codePoint);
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
          return safeCodePoint(Number.parseInt(hex, 16));
        }
        if (dec !== undefined) {
          return safeCodePoint(Number.parseInt(dec, 10));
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

const isAsciiWhitespace = (code: number): boolean =>
  code === 0x20 ||
  code === 0x09 ||
  code === 0x0a ||
  code === 0x0c ||
  code === 0x0d;

const isTagNameStart = (code: number): boolean =>
  (code >= 0x41 && code <= 0x5a) || (code >= 0x61 && code <= 0x7a);

const isTagNameChar = (code: number): boolean =>
  isTagNameStart(code) ||
  (code >= 0x30 && code <= 0x39) ||
  code === 0x2d ||
  code === 0x3a;

const isAttrNameStop = (code: number): boolean =>
  isAsciiWhitespace(code) || code === 0x3d || code === 0x3e || code === 0x2f;

type MutableElementFrame = {
  attributes: Record<string, string>;
  children: InterchangeNode[];
  namespace: InterchangeNamespace;
  startOffset: number;
  styles: Readonly<Record<string, string>> | undefined;
  tag: string;
};

const freezeFrame = (
  frame: MutableElementFrame,
  endOffset: number
): InterchangeElementNode =>
  Object.freeze({
    attributes: Object.freeze(frame.attributes),
    children: Object.freeze(frame.children),
    kind: 'element',
    ...(frame.namespace !== 'html' ? { namespace: frame.namespace } : {}),
    source: Object.freeze({ endOffset, startOffset: frame.startOffset }),
    ...(frame.styles ? { styles: frame.styles } : {}),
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
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([createLimitErrorDiagnostic('maxBytes', limits.maxBytes, byteLength)]),
      ok: false,
    });
  }

  const preserveComments =
    options?.preserveComments ?? sanitizePolicy?.allowComments ?? false;

  const rootChildren: InterchangeNode[] = [];
  const stack: MutableElementFrame[] = [];
  let nodeCount = 0;
  let limitError: InterchangeErrorDiagnostic | null = null;

  const currentChildren = (): InterchangeNode[] =>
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

  const pushText = (raw: string, startOffset: number, endOffset: number) => {
    if (raw.length === 0 || limitError) return;
    const text = decodeHtmlEntities(raw);
    const siblings = currentChildren();
    const prev = siblings.at(-1);

    if (prev && prev.kind === 'text') {
      siblings[siblings.length - 1] = Object.freeze({
        kind: 'text',
        source: Object.freeze({
          endOffset,
          startOffset: prev.source?.startOffset ?? startOffset,
        }),
        text: prev.text + text,
      });

      return;
    }

    if (!countNode()) return;
    siblings.push(
      Object.freeze({
        kind: 'text',
        source: Object.freeze({ endOffset, startOffset }),
        text,
      })
    );
  };

  const closeTop = (endOffset: number) => {
    const popped = stack.pop();

    if (!popped) return;
    currentChildren().push(freezeFrame(popped, endOffset));
  };

  const len = html.length;
  let i = 0;

  while (i < len && !limitError) {
    const lt = html.indexOf('<', i);

    if (lt === -1) {
      pushText(html.slice(i), i, len);
      break;
    }
    if (lt > i) {
      pushText(html.slice(i, lt), i, lt);
      if (limitError) break;
    }

    // Comment or DOCTYPE/CDATA/bogus declaration.
    if (html.startsWith('<!--', lt)) {
      let endIdx = -1;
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
        } else {
          endIdx = len;
          nextPos = len;
        }
      }

      if (preserveComments && countNode()) {
        const commentValue = html
          .slice(lt + 4, Math.max(lt + 4, endIdx))
          .replaceAll('\u0000', '\uFFFD');

        currentChildren().push(
          Object.freeze<InterchangeCommentNode>({
            kind: 'comment',
            source: Object.freeze({ endOffset: nextPos, startOffset: lt }),
            value: commentValue,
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
        const raw = html.slice(lt + 9, cdataEnd === -1 ? len : cdataEnd);

        pushText(raw, lt, nextPos);
      }
      i = nextPos;
      continue;
    }

    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const gt = html.indexOf('>', lt + 2);

      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Closing tag `</tag...>`.
    if (html[lt + 1] === '/') {
      let pos = lt + 2;

      if (pos < len && isTagNameStart(html.charCodeAt(pos))) {
        const nameStart = pos;

        while (pos < len && isTagNameChar(html.charCodeAt(pos))) pos += 1;
        const closeTag = html.slice(nameStart, pos).toLowerCase();
        const gt = html.indexOf('>', pos);
        const endPos = gt === -1 ? len : gt + 1;

        // Find nearest matching open tag on stack.
        let matchIdx = -1;

        for (let s = stack.length - 1; s >= 0; s -= 1) {
          if (stack[s].tag.toLowerCase() === closeTag) {
            matchIdx = s;
            break;
          }
        }
        if (matchIdx !== -1) {
          while (stack.length > matchIdx) {
            closeTop(endPos);
          }
        }
        i = endPos;
        continue;
      }

      const gt = html.indexOf('>', pos);

      i = gt === -1 ? len : gt + 1;
      continue;
    }

    // Opening tag `<tag ...>`.
    if (lt + 1 < len && isTagNameStart(html.charCodeAt(lt + 1))) {
      let pos = lt + 1;

      while (pos < len && isTagNameChar(html.charCodeAt(pos))) pos += 1;
      const rawTag = html.slice(lt + 1, pos);
      const lowerTag = rawTag.toLowerCase();
      const parentNs = currentNamespace();
      const namespace: InterchangeNamespace =
        lowerTag === 'svg' ? 'svg' : lowerTag === 'math' ? 'mathml' : parentNs;
      const tag = namespace === 'svg' ? rawTag : lowerTag;

      // Auto-close open `<p>` before block-level HTML tags (matching HTML5).
      const topBeforeOpen = stack.at(-1);

      if (
        namespace === 'html' &&
        P_AUTO_CLOSE_TAGS.has(lowerTag) &&
        topBeforeOpen?.namespace === 'html' &&
        topBeforeOpen.tag === 'p'
      ) {
        closeTop(lt);
      }

      // Auto-close `<li>` when sibling `<li>` starts directly inside `<li>`.
      const topBeforeLi = stack.at(-1);

      if (
        namespace === 'html' &&
        lowerTag === 'li' &&
        topBeforeLi?.namespace === 'html' &&
        topBeforeLi.tag === 'li'
      ) {
        closeTop(lt);
      }

      // Parse attributes (first-attribute-wins per HTML5).
      const attrMap = new Map<string, string>();
      let selfClosing = false;

      while (pos < len) {
        while (pos < len && isAsciiWhitespace(html.charCodeAt(pos))) pos += 1;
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

        while (pos < len && isAsciiWhitespace(html.charCodeAt(pos))) pos += 1;

        let rawAttrValue = '';

        if (pos < len && html[pos] === '=') {
          pos += 1;
          while (pos < len && isAsciiWhitespace(html.charCodeAt(pos))) pos += 1;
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
              !isAsciiWhitespace(html.charCodeAt(pos)) &&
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

      if (!countNode()) break;

      const attrs: Record<string, string> = {};
      let parsedStyles: Readonly<Record<string, string>> | undefined;

      for (const key of [...attrMap.keys()].sort()) {
        const attrVal = attrMap.get(key) ?? '';

        if (key.toLowerCase() === 'style' && options?.sanitize !== false) {
          const parsedCss = parseInlineCssDeclarations(attrVal, {
            allowedStyles: sanitizePolicy?.allowedStyles,
          });

          if (Object.keys(parsedCss.styles).length > 0) {
            parsedStyles = parsedCss.styles;
          }
          // Preserve raw `style` inside attributes when we still need sanitizer
          // diagnostics to report removed unsafe declarations.
          if (parsedCss.removed.length > 0) {
            attrs[key] = attrVal;
          }
          continue;
        }
        attrs[key] = attrVal;
      }

      const isVoid = namespace === 'html' && VOID_ELEMENTS.has(lowerTag);
      const isRawText =
        namespace === 'html' && RAW_TEXT_ELEMENTS.has(lowerTag) && !selfClosing;

      if (isRawText) {
        let rawEnd = len;
        let nextPos = len;

        if (lowerTag !== 'plaintext') {
          const closePattern = new RegExp(`</${lowerTag}(?:[\\s/>]|$)`, 'iu');
          const rest = html.slice(pos);
          const match = closePattern.exec(rest);

          if (match) {
            rawEnd = pos + match.index;
            const gt = html.indexOf('>', rawEnd + 2 + lowerTag.length);

            nextPos = gt === -1 ? len : gt + 1;
          }
        }

        const rawContent = html.slice(pos, rawEnd);
        const textContent =
          lowerTag === 'textarea' || lowerTag === 'title'
            ? decodeHtmlEntities(rawContent)
            : rawContent.replaceAll('\u0000', '\uFFFD');
        const children: InterchangeNode[] = [];

        if (textContent.length > 0 && countNode()) {
          children.push(
            Object.freeze({
              kind: 'text',
              source: Object.freeze({ endOffset: rawEnd, startOffset: pos }),
              text: textContent,
            })
          );
        }

        if (stack.length + 1 > limits.maxDepth) {
          limitError = createLimitErrorDiagnostic(
            'maxDepth',
            limits.maxDepth,
            stack.length + 1
          );
          break;
        }

        currentChildren().push(
          freezeFrame(
            {
              attributes: attrs,
              children,
              namespace,
              startOffset: lt,
              styles: parsedStyles,
              tag,
            },
            nextPos
          )
        );
        i = nextPos;
        continue;
      }

      if (isVoid || (selfClosing && namespace !== 'html')) {
        if (stack.length + 1 > limits.maxDepth) {
          limitError = createLimitErrorDiagnostic(
            'maxDepth',
            limits.maxDepth,
            stack.length + 1
          );
          break;
        }

        currentChildren().push(
          freezeFrame(
            {
              attributes: attrs,
              children: [],
              namespace,
              startOffset: lt,
              styles: parsedStyles,
              tag,
            },
            pos
          )
        );
        i = pos;
        continue;
      }

      if (stack.length + 1 > limits.maxDepth) {
        limitError = createLimitErrorDiagnostic(
          'maxDepth',
          limits.maxDepth,
          stack.length + 1
        );
        break;
      }

      stack.push({
        attributes: attrs,
        children: [],
        namespace,
        startOffset: lt,
        styles: parsedStyles,
        tag,
      });
      i = pos;
      continue;
    }

    // Lone `<` that does not start a valid tag.
    pushText('<', lt, lt + 1);
    i = lt + 1;
  }

  while (stack.length > 0) {
    closeTop(len);
  }

  if (limitError) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([limitError]),
      ok: false,
    });
  }

  const rawTree: InterchangeTree = Object.freeze({
    nodes: Object.freeze(rootChildren),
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
        const safe = node.value
          .replaceAll('\u0000', '\uFFFD')
          .replaceAll('-->', '-- >')
          .replaceAll('--!>', '--! >');

        parts.push(`<!--${safe}-->`);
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

  if (limitError) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([limitError, ...diagnostics]),
      ok: false,
    });
  }

  const html = parts.join('');
  const byteLength = utf8ByteLength(html);

  if (byteLength > limits.maxBytes) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([
        createLimitErrorDiagnostic('maxBytes', limits.maxBytes, byteLength),
        ...diagnostics,
      ]),
      ok: false,
    });
  }

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    html,
    ok: true,
  });
};
