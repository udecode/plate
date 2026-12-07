import {
  ALLOWED_SVG_TAGS,
  CANONICAL_SVG_ATTRS,
  decodeXmlEntities,
  encodeUtf8Base64,
  escapeXmlAttr,
  escapeXmlText,
  hasControlChar,
  LONE_SURROGATE_RE,
  MAX_EXPLAINER_DIAGRAM_BYTES,
  MAX_EXPLAINER_DIAGRAM_LINES,
  MAX_EXPLAINER_SVG_BYTES,
  MAX_EXPLAINER_SVG_DEPTH,
  MAX_EXPLAINER_SVG_NODES,
  SAFE_CSS_CUSTOM_PROP_RE,
  SAFE_CSS_PLAIN_VALUE_RE,
  SAFE_CSS_STYLE_PROPS,
  SAFE_CSS_VAR_RE,
  SAFE_STYLE_LIFT_PROPS,
  type SanitizeExplainerSvgOptions,
  type SanitizeExplainerSvgResult,
  type SvgAstNode,
  UNSAFE_CSS_OR_URI_RE,
  validateSafeSvgAttrValue,
} from './explainer-01';

/**
 * Pure, DOMParser-free, strict-allowlist XML tokenizer and AST re-serializer
 * for SVG markup. Normalizes harmless Graphviz XML prolog/DOCTYPE and Pele
 * local `#id` gradient/marker refs while rejecting `<!ENTITY>`, internal
 * DOCTYPE subsets, `<![CDATA[`, `<script>`, `<foreignObject>`, `<use>`,
 * `on*` handlers, unsafe `style`, and external/script URIs.
 */
export const sanitizeExplainerSvg = (
  rawSvg: unknown,
  options?: SanitizeExplainerSvgOptions
): SanitizeExplainerSvgResult => {
  if (typeof rawSvg !== 'string') {
    return { ok: false, reason: 'SVG must be a string.' };
  }
  const maxBytes = options?.maxBytes ?? MAX_EXPLAINER_SVG_BYTES;
  const maxNodes = options?.maxNodes ?? MAX_EXPLAINER_SVG_NODES;
  const maxDepth = options?.maxDepth ?? MAX_EXPLAINER_SVG_DEPTH;

  if (rawSvg.trim().length === 0) {
    return { ok: false, reason: 'SVG is empty.' };
  }
  if (hasControlChar(rawSvg, true) || LONE_SURROGATE_RE.test(rawSvg)) {
    return { ok: false, reason: 'SVG contains disallowed control characters.' };
  }
  if (new TextEncoder().encode(rawSvg).byteLength > maxBytes) {
    return {
      ok: false,
      reason: `SVG exceeds maximum size (${maxBytes} bytes).`,
    };
  }

  let input = rawSvg.trim();

  // Strip harmless leading <?xml ...?> prolog emitted by Graphviz/SVG tools.
  while (input.startsWith('<?')) {
    const end = input.indexOf('?>');
    if (end === -1) {
      return { ok: false, reason: 'Unterminated XML processing instruction.' };
    }
    const pi = input.slice(0, end + 2);
    if (!/^<\?xml\s+[^<>?]*\?>$/i.test(pi) || /stylesheet/i.test(pi)) {
      return {
        ok: false,
        reason: 'Disallowed XML processing instruction in SVG.',
      };
    }
    input = input.slice(end + 2).trimStart();
  }

  // Reject comments before or inside only? Strip XML comments cleanly after checking for malformed endings.
  // First reject <!ENTITY>, <![CDATA[, and internal DOCTYPE subsets anywhere.
  if (/<!\s*ENTITY\b/i.test(input)) {
    return { ok: false, reason: 'SVG <!ENTITY> declarations are forbidden.' };
  }
  if (/<!\[CDATA\[/i.test(input)) {
    return { ok: false, reason: 'SVG CDATA sections are forbidden.' };
  }

  // Strip harmless leading Graphviz <!DOCTYPE svg ...> without internal subset `[...]`.
  if (/^<!DOCTYPE\b/i.test(input)) {
    const gt = input.indexOf('>');
    if (gt === -1) {
      return { ok: false, reason: 'Unterminated DOCTYPE in SVG.' };
    }
    const doctype = input.slice(0, gt + 1);
    if (
      doctype.includes('[') ||
      !/^<!DOCTYPE\s+svg(?:\s+(?:PUBLIC|SYSTEM)\s+"[^"]*"(?:\s+"[^"]*")?)?\s*>$/i.test(
        doctype
      )
    ) {
      return { ok: false, reason: 'Disallowed DOCTYPE declaration in SVG.' };
    }
    input = input.slice(gt + 1).trimStart();
  }

  // Reject any remaining processing instructions or declarations (except <!-- comments -->).
  let idx = 0;
  const len = input.length;
  const stack: SvgAstNode[] = [];
  let root: SvgAstNode | null = null;
  let nodeCount = 0;

  while (idx < len) {
    const lt = input.indexOf('<', idx);
    if (lt === -1) {
      const trailing = input.slice(idx);
      if (trailing.trim().length > 0) {
        const parent = stack.at(-1);
        if (!parent) {
          return {
            ok: false,
            reason: 'Unexpected trailing text outside <svg>.',
          };
        }
        parent.children.push(decodeXmlEntities(trailing));
      }
      break;
    }

    if (lt > idx) {
      const textChunk = input.slice(idx, lt);
      const parent = stack.at(-1);
      if (!parent) {
        if (textChunk.trim().length > 0) {
          return { ok: false, reason: 'Unexpected text before <svg> root.' };
        }
      } else {
        parent.children.push(decodeXmlEntities(textChunk));
      }
    }

    if (input.startsWith('<!--', lt)) {
      const endComment = input.indexOf('-->', lt + 4);
      if (endComment === -1) {
        return { ok: false, reason: 'Unterminated XML comment in SVG.' };
      }
      idx = endComment + 3;
      continue;
    }

    if (input.startsWith('<?', lt) || input.startsWith('<!', lt)) {
      return {
        ok: false,
        reason: 'Disallowed XML declaration or processing instruction in SVG.',
      };
    }

    // Closing tag: </tag>
    if (input[lt + 1] === '/') {
      const gt = input.indexOf('>', lt + 2);
      if (gt === -1) {
        return { ok: false, reason: 'Unterminated closing tag in SVG.' };
      }
      const rawCloseName = input.slice(lt + 2, gt).trim();
      const closeLower = (
        rawCloseName.includes(':')
          ? (rawCloseName.split(':').pop() ?? rawCloseName)
          : rawCloseName
      ).toLowerCase();
      const expected = stack.pop();
      if (!expected || expected.tag.toLowerCase() !== closeLower) {
        return {
          ok: false,
          reason: `Mismatched closing tag </${rawCloseName}> in SVG.`,
        };
      }
      idx = gt + 1;
      continue;
    }

    // Opening or self-closing tag
    let cursor = lt + 1;
    while (cursor < len && /[A-Za-z0-9:_-]/.test(input[cursor])) {
      cursor += 1;
    }
    const rawTag = input.slice(lt + 1, cursor);
    if (!rawTag) {
      return { ok: false, reason: 'Malformed XML tag in SVG.' };
    }

    // Check namespace prefix: reject non-svg prefixes like <xhtml:script>
    let tagLocal = rawTag;
    if (rawTag.includes(':')) {
      const parts = rawTag.split(':');
      if (parts.length !== 2 || parts[0].toLowerCase() !== 'svg') {
        return {
          ok: false,
          reason: `Disallowed XML namespace tag <${rawTag}> in SVG.`,
        };
      }
      tagLocal = parts[1];
    }

    const canonicalTag = ALLOWED_SVG_TAGS[tagLocal.toLowerCase()];
    if (!canonicalTag) {
      return {
        ok: false,
        reason: `Disallowed SVG element <${rawTag}>.`,
      };
    }

    nodeCount += 1;
    if (nodeCount > maxNodes) {
      return {
        ok: false,
        reason: `SVG exceeds maximum element count (${maxNodes}).`,
      };
    }
    if (stack.length >= maxDepth) {
      return {
        ok: false,
        reason: `SVG exceeds maximum nesting depth (${maxDepth}).`,
      };
    }
    if (stack.length === 0) {
      if (root !== null) {
        return { ok: false, reason: 'SVG must have a single <svg> root.' };
      }
      if (canonicalTag !== 'svg') {
        return { ok: false, reason: 'Root element must be <svg>.' };
      }
    }

    const attrs = new Map<string, string>();
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      if (cursor >= len) {
        return { ok: false, reason: `Unterminated <${rawTag}> tag in SVG.` };
      }
      if (input[cursor] === '>') {
        cursor += 1;
        break;
      }
      if (input[cursor] === '/' && input[cursor + 1] === '>') {
        selfClosing = true;
        cursor += 2;
        break;
      }

      const attrStart = cursor;
      while (cursor < len && /[A-Za-z0-9:_-]/.test(input[cursor])) {
        cursor += 1;
      }
      const rawAttrName = input.slice(attrStart, cursor);
      if (!rawAttrName) {
        return { ok: false, reason: `Malformed attribute in <${rawTag}>.` };
      }
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      if (input[cursor] !== '=') {
        return {
          ok: false,
          reason: `Attribute "${rawAttrName}" in <${rawTag}> requires a quoted value.`,
        };
      }
      cursor += 1;
      while (cursor < len && /\s/.test(input[cursor])) cursor += 1;
      const quote = input[cursor];
      if (quote !== '"' && quote !== "'") {
        return {
          ok: false,
          reason: `Attribute "${rawAttrName}" in <${rawTag}> must be quoted.`,
        };
      }
      cursor += 1;
      const valStart = cursor;
      while (cursor < len && input[cursor] !== quote) {
        cursor += 1;
      }
      if (cursor >= len) {
        return {
          ok: false,
          reason: `Unterminated attribute value for "${rawAttrName}".`,
        };
      }
      const rawAttrValue = input.slice(valStart, cursor);
      cursor += 1;

      const attrLower = rawAttrName.toLowerCase();
      if (attrLower.startsWith('on')) {
        return {
          ok: false,
          reason: `Event handler attribute "${rawAttrName}" is forbidden in SVG.`,
        };
      }
      if (attrLower === 'href' || attrLower === 'xlink:href') {
        return {
          ok: false,
          reason: `Link/reference attribute "${rawAttrName}" is forbidden in SVG.`,
        };
      }
      if (attrLower.startsWith('xmlns:')) {
        // Allow harmless xmlns:xlink declaration on <svg> (dropped on emit), reject others.
        if (
          canonicalTag === 'svg' &&
          attrLower === 'xmlns:xlink' &&
          decodeXmlEntities(rawAttrValue).trim() ===
            'http://www.w3.org/1999/xlink'
        ) {
          continue;
        }
        return {
          ok: false,
          reason: `Disallowed namespace attribute "${rawAttrName}" in SVG.`,
        };
      }

      const decoded = decodeXmlEntities(rawAttrValue);

      // Lift harmless inline style declarations (e.g. Graphviz/Pele) into strict attributes
      // or safe re-serialized style declarations (CSS vars / layout props); reject unsafe CSS.
      if (attrLower === 'style') {
        if (UNSAFE_CSS_OR_URI_RE.test(decoded) || /url\s*\(/i.test(decoded)) {
          return {
            ok: false,
            reason: 'Unsafe CSS expression or url() in SVG style attribute.',
          };
        }
        const retainedStyle: string[] = [];
        const decls = decoded.split(';');
        for (const decl of decls) {
          const trimmed = decl.trim();
          if (!trimmed) continue;
          const colon = trimmed.indexOf(':');
          if (colon === -1) {
            return { ok: false, reason: 'Malformed SVG style declaration.' };
          }
          const rawPropKey = trimmed.slice(0, colon).trim();
          const propKey = rawPropKey.toLowerCase();
          const propVal = trimmed.slice(colon + 1).trim();
          if (
            !propVal ||
            propVal.length > 200 ||
            hasControlChar(propVal, true) ||
            UNSAFE_CSS_OR_URI_RE.test(propVal) ||
            /url\s*\(/i.test(propVal)
          ) {
            return {
              ok: false,
              reason: `Invalid SVG style value for "${rawPropKey}".`,
            };
          }
          if (SAFE_CSS_CUSTOM_PROP_RE.test(rawPropKey)) {
            if (
              !SAFE_CSS_VAR_RE.test(propVal) &&
              !SAFE_CSS_PLAIN_VALUE_RE.test(propVal)
            ) {
              return {
                ok: false,
                reason: `Invalid SVG style value for "${rawPropKey}".`,
              };
            }
            retainedStyle.push(`${rawPropKey}:${propVal}`);
            continue;
          }
          const liftedAttr = SAFE_STYLE_LIFT_PROPS[propKey];
          if (liftedAttr && !SAFE_CSS_VAR_RE.test(propVal)) {
            const validated = validateSafeSvgAttrValue(liftedAttr, propVal);
            if (validated === null) {
              return {
                ok: false,
                reason: `Invalid SVG style value for "${propKey}".`,
              };
            }
            attrs.set(liftedAttr, validated);
            continue;
          }
          if (SAFE_CSS_STYLE_PROPS.has(propKey)) {
            if (
              !SAFE_CSS_VAR_RE.test(propVal) &&
              !SAFE_CSS_PLAIN_VALUE_RE.test(propVal)
            ) {
              return {
                ok: false,
                reason: `Invalid SVG style value for "${propKey}".`,
              };
            }
            retainedStyle.push(`${propKey}:${propVal}`);
            continue;
          }
          return {
            ok: false,
            reason: `Disallowed SVG style property "${propKey}".`,
          };
        }
        if (retainedStyle.length > 0) {
          attrs.set('style', retainedStyle.join(';'));
        }
        continue;
      }

      const canonicalAttr = CANONICAL_SVG_ATTRS[attrLower];
      if (!canonicalAttr) {
        return {
          ok: false,
          reason: `Disallowed SVG attribute "${rawAttrName}" on <${canonicalTag}>.`,
        };
      }
      if (attrs.has(canonicalAttr)) {
        return {
          ok: false,
          reason: `Duplicate SVG attribute "${canonicalAttr}" on <${canonicalTag}>.`,
        };
      }
      const validated = validateSafeSvgAttrValue(canonicalAttr, decoded);
      if (validated === null) {
        return {
          ok: false,
          reason: `Invalid value for SVG attribute "${canonicalAttr}".`,
        };
      }
      attrs.set(canonicalAttr, validated);
    }

    if (canonicalTag === 'svg' && !attrs.has('xmlns')) {
      attrs.set('xmlns', 'http://www.w3.org/2000/svg');
    }

    const node: SvgAstNode = { attrs, children: [], tag: canonicalTag };
    const parent = stack.at(-1);
    if (!parent) {
      root = node;
    } else {
      parent.children.push(node);
    }
    if (!selfClosing) {
      stack.push(node);
    }
    idx = cursor;
  }

  const unclosed = stack.at(-1);
  if (unclosed) {
    return {
      ok: false,
      reason: `Unclosed SVG element <${unclosed.tag}>.`,
    };
  }
  if (!root) {
    return { ok: false, reason: 'No <svg> root element found.' };
  }

  const serialize = (node: SvgAstNode): string => {
    let attrsStr = '';
    for (const [k, v] of node.attrs.entries()) {
      attrsStr += ` ${k}="${escapeXmlAttr(v)}"`;
    }
    if (node.children.length === 0) {
      return `<${node.tag}${attrsStr}/>`;
    }
    let body = '';
    for (const child of node.children) {
      body +=
        typeof child === 'string' ? escapeXmlText(child) : serialize(child);
    }
    return `<${node.tag}${attrsStr}>${body}</${node.tag}>`;
  };

  return { ok: true, svg: serialize(root) };
};

/**
 * Sanitize an SVG string with `sanitizeExplainerSvg` and encode it into a
 * base64 `data:image/svg+xml;base64,...` URL suitable exclusively for `<img src>`.
 */
export const svgToSafeDataUrl = (
  rawSvg: unknown,
  options?: SanitizeExplainerSvgOptions
):
  | Readonly<{ ok: true; svg: string; url: string }>
  | Readonly<{ ok: false; reason: string }> => {
  const sanitized = sanitizeExplainerSvg(rawSvg, options);
  if (!sanitized.ok) return sanitized;
  return {
    ok: true,
    svg: sanitized.svg,
    url: `data:image/svg+xml;base64,${encodeUtf8Base64(sanitized.svg)}`,
  };
};

// Multi-grammar Mermaid safety validator

/** Discriminated union of 2 validate diagram source result shapes in the live explainer diagram, SVG, and binding engine. */
export type ValidateDiagramSourceResult =
  | Readonly<{ ok: true }>
  | Readonly<{ ok: false; reason: string }>;

const MERMAID_DIRECTIVE_RE = /%%\{[\s\S]*?\}%%/;

const MERMAID_CLICK_STMT_RE = /^click\s+[A-Za-z0-9_.:-]+\b/i;

const MERMAID_DANGEROUS_HTML_RE =
  /<\s*(?:script|iframe|foreignobject|object|embed|svg|img|link|meta|style|form|input|button)\b/i;

const MERMAID_EVENT_ATTR_RE = /\bon[a-z]{2,20}\s*=/i;

const MERMAID_UNSAFE_URI_RE =
  /(?:javascript|vbscript)\s*:|data\s*:\s*(?:text\/html|image\/svg\+xml)/i;

const MERMAID_UNSAFE_STYLE_RE =
  /^(?:style|classDef|linkStyle)\b.*(?:url\s*\(|@import|expression\s*\(|\\)/i;

export const splitMermaidStatements = (line: string): string[] => {
  const out: string[] = [];
  let current = '';
  let inDouble = false;
  let bracketDepth = 0;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"' && line[i - 1] !== '\\') {
      inDouble = !inDouble;
      current += ch;
      continue;
    }
    if (!inDouble) {
      if (ch === '[' || ch === '(' || ch === '{') bracketDepth += 1;
      else if (ch === ']' || ch === ')' || ch === '}') {
        bracketDepth = Math.max(0, bracketDepth - 1);
      } else if (ch === ';' && bracketDepth === 0) {
        out.push(current);
        current = '';
        continue;
      }
    }
    current += ch;
  }
  if (current.length > 0) out.push(current);
  return out;
};

/**
 * Validate diagram source (Mermaid of any grammar, or raw SVG) against script
 * sinks, Mermaid directives (`%%{init:...}%%`), statement-level `click`
 * directives, unsafe URIs, and embedded HTML tags without breaking legitimate
 * node labels such as `A[Click here]` or non-flowchart grammars (`sequenceDiagram`).
 */
export const validateExplainerDiagramSource = (
  source: unknown,
  kind: 'auto' | 'mermaid' | 'svg' = 'auto'
): ValidateDiagramSourceResult => {
  if (typeof source !== 'string') {
    return { ok: false, reason: 'Diagram source must be a string.' };
  }
  const trimmed = source.trim();
  if (trimmed.length === 0) {
    return { ok: true };
  }
  if (hasControlChar(source, true) || LONE_SURROGATE_RE.test(source)) {
    return {
      ok: false,
      reason: 'Diagram source contains disallowed control characters.',
    };
  }
  if (
    new TextEncoder().encode(source).byteLength > MAX_EXPLAINER_DIAGRAM_BYTES
  ) {
    return {
      ok: false,
      reason: `Diagram source exceeds ${MAX_EXPLAINER_DIAGRAM_BYTES} bytes.`,
    };
  }

  const looksLikeSvg =
    kind === 'svg' ||
    (kind === 'auto' &&
      (trimmed.startsWith('<svg') ||
        trimmed.startsWith('<?xml') ||
        trimmed.startsWith('<!DOCTYPE')));

  if (looksLikeSvg) {
    const res = sanitizeExplainerSvg(source);
    return res.ok ? { ok: true } : res;
  }

  const lines = source.split(/\r?\n/);
  if (lines.length > MAX_EXPLAINER_DIAGRAM_LINES) {
    return {
      ok: false,
      reason: `Diagram source exceeds ${MAX_EXPLAINER_DIAGRAM_LINES} lines.`,
    };
  }
  if (MERMAID_DIRECTIVE_RE.test(source)) {
    return {
      ok: false,
      reason: 'Mermaid %%{...}%% init directives are disallowed.',
    };
  }
  if (MERMAID_DANGEROUS_HTML_RE.test(source)) {
    return {
      ok: false,
      reason: 'Embedded HTML/script tags are disallowed in diagram source.',
    };
  }
  if (MERMAID_EVENT_ATTR_RE.test(source)) {
    return {
      ok: false,
      reason:
        'Inline event handler attributes are disallowed in diagram source.',
    };
  }
  if (MERMAID_UNSAFE_URI_RE.test(source)) {
    return {
      ok: false,
      reason: 'Unsafe URI scheme is disallowed in diagram source.',
    };
  }

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('%%')) continue;
    const statements = splitMermaidStatements(line);
    for (const stmt of statements) {
      const s = stmt.trim();
      if (!s) continue;
      if (MERMAID_CLICK_STMT_RE.test(s)) {
        return {
          ok: false,
          reason: 'Mermaid click directives are disallowed.',
        };
      }
      if (MERMAID_UNSAFE_STYLE_RE.test(s)) {
        return {
          ok: false,
          reason: 'Unsafe CSS expression or url() in Mermaid style directive.',
        };
      }
    }
  }

  return { ok: true };
};

// Deterministic Mermaid Flowchart AST, Status Tinting, Sync SVG Renderer & Board Sync

/** Allowed mermaid flow direction values ('BT' | 'LR' | 'RL' | 'TB' | 'TD') in the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowDirection = 'BT' | 'LR' | 'RL' | 'TB' | 'TD';

/** Allowed mermaid node shape values ('diamond' | 'pill' | 'rect' | 'round') in the live explainer diagram, SVG, and binding engine. */
export type MermaidNodeShape = 'diamond' | 'pill' | 'rect' | 'round';

/** Allowed mermaid edge style values ('dashed' | 'solid' | 'thick') in the live explainer diagram, SVG, and binding engine. */
export type MermaidEdgeStyle = 'dashed' | 'solid' | 'thick';

/** Structured payload carrying `className`, `id`, `label`, `shape` for the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowNode = Readonly<{
  className?: string;
  id: string;
  label: string;
  shape: MermaidNodeShape;
}>;

/** Structured payload carrying `from`, `label`, `style`, `to` for the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowEdge = Readonly<{
  from: string;
  label?: string;
  style: MermaidEdgeStyle;
  to: string;
}>;

/** Structured payload carrying `caption`, `index`, `nodeIds`, `title` for the live explainer diagram, SVG, and binding engine. */
export type MermaidWalkthroughStep = Readonly<{
  caption: string;
  index: number;
  nodeIds: readonly string[];
  title: string;
}>;

/** Structured payload carrying `classDefs`, `direction`, `edges`, `nodes`, `steps` for the live explainer diagram, SVG, and binding engine. */
export type MermaidFlowchartAst = Readonly<{
  classDefs: Readonly<Record<string, string>>;
  direction: MermaidFlowDirection;
  edges: readonly MermaidFlowEdge[];
  nodes: readonly MermaidFlowNode[];
  steps: readonly MermaidWalkthroughStep[];
}>;

export const HEADER_RE = /^(?:flowchart|graph)\s+(TD|TB|LR|RL|BT)\b/i;

export const STEP_COMMENT_RE = /^%%\s*step(?:\s*\d+)?\s*:\s*(.+)$/i;

export const CLASS_DEF_RE = /^classDef\s+([A-Za-z_][A-Za-z0-9_-]*)\s+(.+)$/;

export const CLASS_ASSIGN_RE =
  /^class\s+([A-Za-z0-9_,-]+)\s+([A-Za-z_][A-Za-z0-9_-]*)$/;

export const EDGE_OP_RE =
  /^(.+?)\s*(?:-->\|([^|]+)\||-\.->\|([^|]+)\||==>\|([^|]+)\||--\s+([^->]+?)\s+-->|-->|-\.->|==>)\s*(.+)$/;

export const parseNodeToken = (
  rawToken: string
): Readonly<{
  className?: string;
  id: string;
  label?: string;
  shape?: MermaidNodeShape;
}> | null => {
  let token = rawToken.trim();
  if (!token) return null;

  let className: string | undefined;
  const classMatch = token.match(/:::([A-Za-z_][A-Za-z0-9_-]*)$/);
  if (classMatch) {
    className = classMatch[1];
    token = token.slice(0, classMatch.index).trim();
  }

  const idMatch = token.match(/^([A-Za-z_][A-Za-z0-9_-]*)(.*)$/);
  if (!idMatch) return null;
  const id = idMatch[1];
  const rest = idMatch[2].trim();

  if (!rest) {
    return { ...(className ? { className } : {}), id };
  }

  const unquote = (s: string) => {
    const t = s.trim();
    if (t.length >= 2 && t.startsWith('"') && t.endsWith('"')) {
      return t.slice(1, -1);
    }
    return t;
  };

  if (rest.startsWith('([') && rest.endsWith('])')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(2, -2)),
      shape: 'pill',
    };
  }
  if (rest.startsWith('((') && rest.endsWith('))')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(2, -2)),
      shape: 'pill',
    };
  }
  if (rest.startsWith('[') && rest.endsWith(']')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'rect',
    };
  }
  if (rest.startsWith('(') && rest.endsWith(')')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'round',
    };
  }
  if (rest.startsWith('{') && rest.endsWith('}')) {
    return {
      ...(className ? { className } : {}),
      id,
      label: unquote(rest.slice(1, -1)),
      shape: 'diamond',
    };
  }
  return { ...(className ? { className } : {}), id };
};
