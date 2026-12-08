import {
  isCssWhitespaceCode,
  isSafeObjectKey,
  isSafeStyleValue,
  normalizeCssPropertyName,
  parseInlineCssDeclarations,
} from './css-safety';
import type {
  InterchangeCommentNode,
  InterchangeDiagnostic,
  InterchangeElementNode,
  InterchangeErrorDiagnostic,
  InterchangeLimits,
  InterchangeNamespace,
  InterchangeNode,
  InterchangeSanitizePolicy,
  InterchangeSanitizeResult,
  InterchangeSidecars,
  InterchangeTree,
  InterchangeUrlRole,
  InterchangeWarningDiagnostic,
  ResolvedInterchangeLimits,
} from './types';
import {
  decideInterchangeUrl,
  isScriptCapableUrl,
  isScriptUrl,
} from './url-policy';

/** Default resource limits aligned with Plate conversion laws. */
export const DEFAULT_INTERCHANGE_LIMITS: ResolvedInterchangeLimits =
  Object.freeze({
    maxBytes: 5_242_880,
    maxDepth: 256,
    maxNodes: 100_000,
  });

/** HTML elements removed with their entire subtree under the invariant safety floor. */
export const INTERCHANGE_UNSAFE_TAGS: ReadonlySet<string> = new Set([
  'base',
  'embed',
  'link',
  'meta',
  'noembed',
  'noframes',
  'noscript',
  'object',
  'plaintext',
  'script',
  'style',
  'xmp',
]);

/** Elements whose removal loses no visible reader text. */
const NON_RENDERING_TAGS: ReadonlySet<string> = new Set([
  'base',
  'link',
  'meta',
  'noembed',
  'noframes',
  'noscript',
  'script',
  'style',
  'template',
]);

/** Safe MathML presentation elements (excluding HTML integration points). */
export const INTERCHANGE_MATHML_ELEMENTS: ReadonlySet<string> = new Set([
  'annotation',
  'maction',
  'math',
  'menclose',
  'merror',
  'mfenced',
  'mfrac',
  'mi',
  'mlabeledtr',
  'mlongdiv',
  'mmultiscripts',
  'mn',
  'mo',
  'mover',
  'mpadded',
  'mphantom',
  'mprescripts',
  'mroot',
  'mrow',
  'ms',
  'mscarries',
  'mscarry',
  'msgroup',
  'msline',
  'mspace',
  'msqrt',
  'msrow',
  'mstack',
  'mstyle',
  'msub',
  'msubsup',
  'msup',
  'mtable',
  'mtd',
  'mtext',
  'mtr',
  'munder',
  'munderover',
  'none',
  'semantics',
]);

/** Safe SVG structural/shape elements when `allowSvg: true` (excludes foreignObject/script/animate/set/use). */
const SAFE_SVG_ELEMENTS: ReadonlySet<string> = new Set([
  'circle',
  'defs',
  'ellipse',
  'g',
  'line',
  'linearGradient',
  'path',
  'polygon',
  'polyline',
  'radialGradient',
  'rect',
  'stop',
  'svg',
  'text',
  'tspan',
]);

const MATHML_URL_ATTRIBUTES: ReadonlySet<string> = new Set([
  'altimg',
  'definitionurl',
  'href',
  'src',
  'xlink:href',
]);

const VALID_TAG_NAME_RE = /^[a-zA-Z][a-zA-Z0-9:-]*$/;
const VALID_ATTR_NAME_RE = /^[a-zA-Z_:][a-zA-Z0-9_.:-]*$/;

/** Trim leading and trailing ASCII whitespace from an interchange string. */
export const trimInterchangeWhitespace = (value: string): string => {
  let start = 0;
  let end = value.length;

  while (start < end && isCssWhitespaceCode(value.charCodeAt(start))) {
    start += 1;
  }
  while (end > start && isCssWhitespaceCode(value.charCodeAt(end - 1))) {
    end -= 1;
  }

  return start === 0 && end === value.length ? value : value.slice(start, end);
};

/** Validate and resolve partial interchange resource limits against the defaults. */
export const resolveInterchangeLimits = (
  limits?: InterchangeLimits
): ResolvedInterchangeLimits => {
  if (limits === undefined) return DEFAULT_INTERCHANGE_LIMITS;
  if (typeof limits !== 'object' || limits === null || Array.isArray(limits)) {
    throw new TypeError('Interchange limits must be a plain object.');
  }

  const check = (name: keyof InterchangeLimits, fallback: number): number => {
    const value = limits[name];

    if (value === undefined) return fallback;
    if (
      typeof value !== 'number' ||
      !Number.isSafeInteger(value) ||
      value < 1
    ) {
      throw new TypeError(
        `Interchange limit "${name}" must be a positive safe integer.`
      );
    }

    return value;
  };

  return Object.freeze({
    maxBytes: check('maxBytes', DEFAULT_INTERCHANGE_LIMITS.maxBytes),
    maxDepth: check('maxDepth', DEFAULT_INTERCHANGE_LIMITS.maxDepth),
    maxNodes: check('maxNodes', DEFAULT_INTERCHANGE_LIMITS.maxNodes),
  });
};

const defaultUrlRole = (
  tag: string,
  attrName: string
): InterchangeUrlRole | undefined => {
  if (attrName === 'href' || attrName === 'xlink:href') return 'navigation';
  if (attrName === 'poster') return 'image';
  if (attrName !== 'src') return undefined;
  if (tag === 'img') return 'image';

  return tag === 'iframe' || tag === 'frame' ? 'embed' : 'media';
};

const isAttributeAllowedByPolicy = (
  tag: string,
  attrName: string,
  policy?: InterchangeSanitizePolicy
): boolean => {
  if (attrName.startsWith('data-')) {
    if (policy?.allowDataAttributes === false) return false;
    if (!policy?.allowedAttributes) return true;
  }

  if (!policy?.allowedAttributes) return true;

  if (policy.allowedAttributes instanceof Set) {
    return policy.allowedAttributes.has(attrName);
  }

  const record = policy.allowedAttributes as Readonly<
    Record<string, readonly string[]>
  >;
  const globalAllowed = Object.hasOwn(record, '*') ? record['*'] : undefined;
  const tagAllowed = Object.hasOwn(record, tag) ? record[tag] : undefined;

  return (
    (globalAllowed?.includes(attrName) ?? false) ||
    (tagAllowed?.includes(attrName) ?? false)
  );
};

export const createLimitErrorDiagnostic = (
  limit: keyof ResolvedInterchangeLimits,
  maximum: number,
  actual: number
): InterchangeErrorDiagnostic =>
  Object.freeze({
    action: 'rejected',
    code: 'interchange-limit-exceeded',
    impact: 'lossy',
    kind: 'limit',
    message: `Interchange ${limit} limit ${maximum} exceeded (${actual}).`,
    severity: 'error',
  });

const assertValidOpenDepthValue = (
  value: unknown,
  label: 'openEnd' | 'openStart'
): number => {
  if (
    typeof value !== 'number' ||
    !Number.isSafeInteger(value) ||
    Object.is(value, -0) ||
    value < 0
  ) {
    throw new TypeError(
      `InterchangeTree "${label}" must be a non-negative safe integer.`
    );
  }

  return value;
};

const normalizeNamespace = (
  raw: InterchangeNamespace | undefined,
  tag: string
): InterchangeNamespace => {
  if (raw === 'mathml' || raw === 'svg') return raw;
  if (raw === 'html' || raw === undefined) return 'html';
  throw new TypeError(
    `Invalid InterchangeElementNode namespace "${String(raw)}" on <${tag}>.`
  );
};

const isElementDecorative = (
  node: InterchangeElementNode,
  ancestorAriaHidden: boolean
): boolean => {
  if (ancestorAriaHidden) return true;
  const raw = Object.hasOwn(node.attributes, 'aria-hidden')
    ? node.attributes['aria-hidden']
    : undefined;

  return typeof raw === 'string' && raw.trim().toLowerCase() === 'true';
};

const sanitizePreservedStyles = (
  rawStyles: Readonly<Record<string, string>> | undefined,
  policy?: InterchangeSanitizePolicy
): Readonly<{
  removed: ReadonlyArray<Readonly<{ property: string; reason: string }>>;
  styles: Readonly<Record<string, string>>;
}> => {
  if (!rawStyles) {
    return Object.freeze({
      removed: Object.freeze([]),
      styles: Object.freeze({}),
    });
  }

  const out = new Map<string, string>();
  const removed: Array<Readonly<{ property: string; reason: string }>> = [];

  for (const [rawProp, rawVal] of Object.entries(rawStyles)) {
    if (!isSafeObjectKey(rawProp) || typeof rawVal !== 'string') {
      removed.push(
        Object.freeze({
          property: String(rawProp).slice(0, 64),
          reason: 'Invalid CSS property entry.',
        })
      );
      continue;
    }

    const prop = normalizeCssPropertyName(rawProp);

    if (!prop) {
      removed.push(
        Object.freeze({
          property: rawProp.slice(0, 64),
          reason: `Invalid CSS property "${rawProp.slice(0, 64)}".`,
        })
      );
      continue;
    }

    if (policy?.allowedStyles && !policy.allowedStyles.has(prop)) {
      removed.push(
        Object.freeze({
          property: prop,
          reason: `Disallowed CSS property "${prop}".`,
        })
      );
      continue;
    }

    const trimmed = rawVal.trim();

    if (!trimmed || !isSafeStyleValue(trimmed)) {
      removed.push(
        Object.freeze({
          property: prop,
          reason: `Unsafe CSS value for "${prop}".`,
        })
      );
      continue;
    }

    out.set(prop, trimmed);
  }

  const sorted: Record<string, string> = {};

  for (const key of [...out.keys()].sort()) {
    const val = out.get(key);

    if (val !== undefined) sorted[key] = val;
  }

  return Object.freeze({
    removed: Object.freeze(removed),
    styles: Object.freeze(sorted),
  });
};

const sanitizeInterchangeElementAttributes = (
  tag: string,
  namespace: InterchangeNamespace,
  rawAttributes: Readonly<Record<string, string>>,
  rawStyles: Readonly<Record<string, string>> | undefined,
  policy: InterchangeSanitizePolicy | undefined,
  nodePath: readonly number[],
  diagnostics: InterchangeWarningDiagnostic[]
): Readonly<{
  attributes: Readonly<Record<string, string>>;
  removedImageSource: boolean;
  styles: Readonly<Record<string, string>> | undefined;
}> => {
  const attrMap = new Map<string, string>();
  const styleMap = new Map<string, string>();
  let removedImageSource = false;

  const pushDiag = (
    diag: Omit<InterchangeWarningDiagnostic, 'nodePath' | 'severity'>
  ) => {
    diagnostics.push(
      Object.freeze({
        ...diag,
        nodePath: Object.freeze([...nodePath]),
        severity: 'warning',
      })
    );
  };

  // First extract any existing canonical styles.
  if (rawStyles) {
    const cleaned = sanitizePreservedStyles(rawStyles, policy);

    for (const [k, v] of Object.entries(cleaned.styles)) {
      styleMap.set(k, v);
    }
    for (const rem of cleaned.removed) {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-style',
        impact: 'lossy',
        kind: 'style',
        message: `Removed unsafe CSS style "${rem.property}" from <${tag}>.`,
      });
    }
  }

  for (const [rawName, rawValue] of Object.entries(rawAttributes)) {
    if (typeof rawValue !== 'string') continue;
    const normalizedName =
      namespace === 'svg' ? rawName.trim() : rawName.trim().toLowerCase();
    const lowerName = normalizedName.toLowerCase();

    if (
      !isSafeObjectKey(normalizedName) ||
      !isSafeObjectKey(lowerName) ||
      !VALID_ATTR_NAME_RE.test(normalizedName)
    ) {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-attribute',
        impact: 'lossless',
        kind: 'attribute',
        message: `Removed invalid attribute "${rawName.slice(0, 64)}" from <${tag}>.`,
      });
      continue;
    }

    // Invariant safety floor: event handlers, srcdoc, form targets, srcset.
    if (lowerName.startsWith('on')) {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-attribute',
        impact: 'lossless',
        kind: 'attribute',
        message: `Removed event handler attribute "${rawName}" from <${tag}>.`,
      });
      continue;
    }

    if (lowerName === 'srcdoc') {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-attribute',
        impact: 'lossy',
        kind: 'attribute',
        message: `Removed unsafe attribute "srcdoc" from <${tag}>.`,
      });
      continue;
    }

    if (
      lowerName === 'action' ||
      lowerName === 'formaction' ||
      lowerName === 'srcset'
    ) {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-url',
        impact: 'lossless',
        kind: 'url',
        message: `Removed unsafe URL attribute "${rawName}" from <${tag}>.`,
      });
      continue;
    }

    // Canonical style extraction: `attributes` never retains `'style'`.
    if (lowerName === 'style') {
      const parsed = parseInlineCssDeclarations(rawValue, {
        allowedStyles: policy?.allowedStyles,
      });

      for (const [k, v] of Object.entries(parsed.styles)) {
        if (!styleMap.has(k)) styleMap.set(k, v);
      }
      for (const rem of parsed.removed) {
        pushDiag({
          action: 'removed',
          code: 'interchange-sanitized-style',
          impact: 'lossy',
          kind: 'style',
          message: `Removed unsafe CSS style "${rem.property}" from <${tag}>.`,
        });
      }
      continue;
    }

    // MathML and SVG never retain URL-bearing attributes.
    if (
      (namespace === 'mathml' || namespace === 'svg') &&
      MATHML_URL_ATTRIBUTES.has(lowerName)
    ) {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-url',
        impact: 'lossless',
        kind: 'url',
        message: `Removed URL attribute "${rawName}" from <${tag}> in ${namespace}.`,
      });
      continue;
    }

    // Policy attribute allowlist.
    if (!isAttributeAllowedByPolicy(tag, lowerName, policy)) {
      pushDiag({
        action: 'removed',
        code: 'interchange-sanitized-attribute',
        impact: 'lossless',
        kind: 'attribute',
        message: `Removed disallowed attribute "${rawName}" from <${tag}>.`,
      });
      continue;
    }

    // URL sink enforcement.
    const role =
      policy?.resolveUrlRole?.(tag, lowerName) ??
      defaultUrlRole(tag, lowerName);

    if (role) {
      const trimmedUrl = trimInterchangeWhitespace(rawValue);
      const decision = decideInterchangeUrl(role, trimmedUrl, {
        allowedSchemes:
          role === 'navigation' ? policy?.allowedNavigationSchemes : undefined,
      });

      if (!decision.ok) {
        if (decision.reason !== 'empty') {
          const isNav = role === 'navigation';

          pushDiag({
            action: isNav ? 'unwrapped' : 'removed',
            code: 'interchange-sanitized-url',
            impact: isNav
              ? isScriptCapableUrl(trimmedUrl)
                ? 'lossless'
                : 'lossy'
              : isScriptUrl(trimmedUrl)
                ? 'lossless'
                : 'lossy',
            kind: 'url',
            message: `Removed unsafe URL attribute "${rawName}" from <${tag}>.`,
          });
          if (tag === 'img' && lowerName === 'src') {
            removedImageSource = true;
          }
        }
        continue;
      }

      if (!attrMap.has(normalizedName)) {
        attrMap.set(normalizedName, decision.url);
      }
      continue;
    }

    // First-attribute-wins if duplicate names differ only by case.
    if (!attrMap.has(normalizedName)) {
      attrMap.set(normalizedName, rawValue);
    }
  }

  const sortedAttrs: Record<string, string> = {};

  for (const key of [...attrMap.keys()].sort()) {
    const val = attrMap.get(key);

    if (val !== undefined) sortedAttrs[key] = val;
  }

  let finalStyles: Readonly<Record<string, string>> | undefined;

  if (styleMap.size > 0) {
    const sortedStyles: Record<string, string> = {};

    for (const key of [...styleMap.keys()].sort()) {
      const val = styleMap.get(key);

      if (val !== undefined) sortedStyles[key] = val;
    }
    finalStyles = Object.freeze(sortedStyles);
  }

  return Object.freeze({
    attributes: Object.freeze(sortedAttrs),
    removedImageSource,
    styles: finalStyles,
  });
};

const maxInterchangeElementDepth = (
  nodes: readonly InterchangeNode[],
  edge: 'end' | 'start'
): number => {
  let depth = 0;
  let current = nodes;

  while (current.length > 0) {
    const candidate = edge === 'start' ? current[0] : current.at(-1);

    if (!candidate || candidate.kind !== 'element') break;
    depth += 1;
    current = candidate.children;
  }

  return depth;
};

/**
 * Sanitize an `InterchangeTree` purely in TypeScript against an invariant
 * security floor and optional allowlist policy.
 *
 * Guarantees:
 * - Idempotence: `sanitizeInterchangeTree(res.tree, policy)` produces an
 *   equal tree with zero new diagnostics.
 * - Single canonical style owner: `attributes` never retains `'style'`.
 * - Zero DOM globals and zero regex HTML sanitization.
 */
export const sanitizeInterchangeTree = (
  tree: InterchangeTree,
  policy?: InterchangeSanitizePolicy
): InterchangeSanitizeResult => {
  if (typeof tree !== 'object' || tree === null || Array.isArray(tree)) {
    throw new TypeError('InterchangeTree must be a plain object.');
  }
  if (!Array.isArray(tree.nodes)) {
    throw new TypeError('InterchangeTree "nodes" must be an array.');
  }

  const openStart = assertValidOpenDepthValue(tree.openStart, 'openStart');
  const openEnd = assertValidOpenDepthValue(tree.openEnd, 'openEnd');
  const limits = resolveInterchangeLimits(policy?.limits);
  const allowComments = policy?.allowComments === true;
  const allowMathml = policy?.allowMathml === true;
  const allowSvg = policy?.allowSvg === true;

  const diagnostics: InterchangeWarningDiagnostic[] = [];
  let nodeCount = 0;
  let limitError: InterchangeErrorDiagnostic | null = null;

  const sanitizeList = (
    nodes: readonly InterchangeNode[],
    depth: number,
    parentPath: readonly number[],
    ancestorAriaHidden: boolean,
    inMathml: boolean,
    inSvg: boolean
  ): readonly InterchangeNode[] => {
    if (depth > limits.maxDepth) {
      limitError ??= createLimitErrorDiagnostic(
        'maxDepth',
        limits.maxDepth,
        depth
      );

      return Object.freeze([]);
    }

    const out: InterchangeNode[] = [];

    for (let index = 0; index < nodes.length; index += 1) {
      if (limitError) break;
      const node = nodes[index];
      const nodePath = [...parentPath, index];

      nodeCount += 1;
      if (nodeCount > limits.maxNodes) {
        limitError = createLimitErrorDiagnostic(
          'maxNodes',
          limits.maxNodes,
          nodeCount
        );
        break;
      }

      if (node.kind === 'text') {
        const cleanText = node.text.replaceAll('\u0000', '\uFFFD');

        out.push(
          Object.freeze({
            kind: 'text',
            ...(node.source
              ? { source: Object.freeze({ ...node.source }) }
              : {}),
            text: cleanText,
          })
        );
        continue;
      }

      if (node.kind === 'comment') {
        if (!allowComments) {
          diagnostics.push(
            Object.freeze({
              action: 'removed',
              code: 'interchange-sanitized-element',
              impact: 'lossless',
              kind: 'element',
              message: 'Removed HTML comment node.',
              nodePath: Object.freeze(nodePath),
              severity: 'warning',
            })
          );
          continue;
        }
        // Prevent comment breakout (`-->`, `--!>`, `<!--`) on serialization.
        const safeComment = node.value
          .replaceAll('\u0000', '\uFFFD')
          .replaceAll('-->', '-- >')
          .replaceAll('--!>', '--! >');

        out.push(
          Object.freeze<InterchangeCommentNode>({
            kind: 'comment',
            ...(node.source
              ? { source: Object.freeze({ ...node.source }) }
              : {}),
            value: safeComment,
          })
        );
        continue;
      }

      // Element node.
      const rawTag = typeof node.tag === 'string' ? node.tag.trim() : '';
      const namespace = normalizeNamespace(node.namespace, rawTag);
      const tag = namespace === 'svg' ? rawTag : rawTag.toLowerCase();
      const lowerTag = tag.toLowerCase();
      const decorative = isElementDecorative(node, ancestorAriaHidden);

      if (!VALID_TAG_NAME_RE.test(tag)) {
        diagnostics.push(
          Object.freeze({
            action: 'removed',
            code: 'interchange-sanitized-element',
            impact: 'lossy',
            kind: 'element',
            message: `Removed invalid element tag "${rawTag.slice(0, 64)}".`,
            nodePath: Object.freeze(nodePath),
            severity: 'warning',
          })
        );
        continue;
      }

      // Invariant foreign-namespace & mXSS defense:
      // HTML-namespace <svg> or <math> is ALWAYS refused (prevents parser/serializer
      // namespace-confusion mXSS). Foreign subtrees are admitted only when explicitly
      // enabled AND within the safe element allowlist (blocking foreignObject,
      // annotation-xml, script, style, animate, use, etc.).
      const isUnsafeForeign =
        (namespace === 'html' && (lowerTag === 'svg' || lowerTag === 'math')) ||
        (namespace === 'mathml' &&
          (!allowMathml || !INTERCHANGE_MATHML_ELEMENTS.has(lowerTag))) ||
        (namespace === 'svg' && (!allowSvg || !SAFE_SVG_ELEMENTS.has(tag))) ||
        (inMathml &&
          namespace === 'html' &&
          !INTERCHANGE_MATHML_ELEMENTS.has(lowerTag)) ||
        (inSvg && namespace === 'html');

      const isUnsafeHtml =
        namespace === 'html' &&
        (INTERCHANGE_UNSAFE_TAGS.has(lowerTag) ||
          (policy?.allowedTags !== undefined &&
            !policy.allowedTags.has(lowerTag)));

      if (isUnsafeForeign || isUnsafeHtml) {
        diagnostics.push(
          Object.freeze({
            action: 'removed',
            code: 'interchange-sanitized-element',
            impact:
              decorative || NON_RENDERING_TAGS.has(lowerTag)
                ? 'lossless'
                : 'lossy',
            kind: 'element',
            message: `Removed unsafe element <${tag}>.`,
            nodePath: Object.freeze(nodePath),
            severity: 'warning',
          })
        );
        continue;
      }

      const cleanedAttrs = sanitizeInterchangeElementAttributes(
        lowerTag,
        namespace,
        node.attributes,
        node.styles,
        policy,
        nodePath,
        diagnostics
      );

      // Image whose `src` was stripped falls back to its `alt` text (matching browser & htmlSafety.ts).
      if (lowerTag === 'img' && cleanedAttrs.removedImageSource) {
        const { alt } = cleanedAttrs.attributes;

        if (alt && alt.length > 0) {
          out.push(
            Object.freeze({
              kind: 'text',
              text: alt,
            })
          );
        }
        continue;
      }

      const children = sanitizeList(
        node.children,
        depth + 1,
        nodePath,
        decorative,
        inMathml || namespace === 'mathml',
        inSvg || namespace === 'svg'
      );

      if (limitError) break;

      out.push(
        Object.freeze<InterchangeElementNode>({
          attributes: cleanedAttrs.attributes,
          children,
          kind: 'element',
          ...(namespace !== 'html' ? { namespace } : {}),
          ...(node.source ? { source: Object.freeze({ ...node.source }) } : {}),
          ...(cleanedAttrs.styles ? { styles: cleanedAttrs.styles } : {}),
          tag,
        })
      );
    }

    return Object.freeze(out);
  };

  const sanitizedNodes = sanitizeList(tree.nodes, 1, [], false, false, false);

  if (limitError) {
    return Object.freeze({
      diagnostics: Object.freeze<
        readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
      >([limitError, ...diagnostics]),
      ok: false,
    });
  }

  let sanitizedRoots:
    | Readonly<Record<string, readonly InterchangeNode[]>>
    | undefined;

  if (tree.roots) {
    const rootOut: Record<string, readonly InterchangeNode[]> = {};
    let hasRoots = false;

    for (const [rootKey, rootNodes] of Object.entries(tree.roots)) {
      if (!isSafeObjectKey(rootKey) || rootKey === 'main') {
        throw new TypeError(
          `InterchangeTree root key "${rootKey}" is invalid.`
        );
      }
      if (!Array.isArray(rootNodes)) {
        throw new TypeError(
          `InterchangeTree root "${rootKey}" must be an array.`
        );
      }
      rootOut[rootKey] = sanitizeList(rootNodes, 1, [], false, false, false);
      if (limitError) {
        return Object.freeze({
          diagnostics: Object.freeze<
            readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
          >([limitError, ...diagnostics]),
          ok: false,
        });
      }
      hasRoots = true;
    }

    if (hasRoots) {
      sanitizedRoots = Object.freeze(rootOut);
    }
  }

  const maxStart = maxInterchangeElementDepth(sanitizedNodes, 'start');
  const maxEnd = maxInterchangeElementDepth(sanitizedNodes, 'end');
  const clampedStart = Math.min(openStart, maxStart);
  const clampedEnd = Math.min(openEnd, maxEnd);

  if (clampedStart !== openStart || clampedEnd !== openEnd) {
    diagnostics.push(
      Object.freeze({
        action: 'clamped',
        code: 'interchange-sanitized-element',
        impact: 'lossless',
        kind: 'content',
        message: `Clamped open slice depths from (${openStart}, ${openEnd}) to (${clampedStart}, ${clampedEnd}) after sanitization.`,
        severity: 'warning',
      })
    );
  }

  // Sidecars are preserved structurally, filtering prototype keys on bags.
  let sanitizedSidecars: InterchangeSidecars | undefined;

  if (tree.sidecars) {
    let preservedByNodeId:
      | Readonly<
          Record<
            string,
            NonNullable<InterchangeSidecars['preservedByNodeId']>[string]
          >
        >
      | undefined;

    if (tree.sidecars.preservedByNodeId) {
      const bagOut: Record<
        string,
        NonNullable<InterchangeSidecars['preservedByNodeId']>[string]
      > = {};
      let hasBags = false;

      for (const [nodeId, bag] of Object.entries(
        tree.sidecars.preservedByNodeId
      )) {
        if (!isSafeObjectKey(nodeId) || !bag) continue;
        const bagTag = bag.tag?.toLowerCase() ?? 'div';
        const bagNs = bag.namespace ?? 'html';
        const cleanedBag = sanitizeInterchangeElementAttributes(
          bagTag,
          bagNs,
          bag.attributes ?? {},
          bag.styles,
          policy,
          [],
          diagnostics
        );
        const safeClasses = bag.classes?.filter(
          (cls) => typeof cls === 'string' && cls.trim().length > 0
        );

        bagOut[nodeId] = Object.freeze({
          ...(Object.keys(cleanedBag.attributes).length > 0
            ? { attributes: cleanedBag.attributes }
            : {}),
          ...(safeClasses && safeClasses.length > 0
            ? { classes: Object.freeze([...safeClasses]) }
            : {}),
          ...(bag.namespace ? { namespace: bag.namespace } : {}),
          ...(cleanedBag.styles ? { styles: cleanedBag.styles } : {}),
          ...(bag.tag && VALID_TAG_NAME_RE.test(bag.tag)
            ? { tag: bag.tag }
            : {}),
        });
        hasBags = true;
      }

      if (hasBags) preservedByNodeId = Object.freeze(bagOut);
    }

    sanitizedSidecars = Object.freeze({
      ...(tree.sidecars.anchors ? { anchors: tree.sidecars.anchors } : {}),
      ...(tree.sidecars.foreign ? { foreign: tree.sidecars.foreign } : {}),
      ...(preservedByNodeId ? { preservedByNodeId } : {}),
      ...(tree.sidecars.review ? { review: tree.sidecars.review } : {}),
    });
  }

  return Object.freeze({
    diagnostics: Object.freeze(diagnostics),
    ok: true,
    tree: Object.freeze({
      nodes: sanitizedNodes,
      openEnd: clampedEnd,
      openStart: clampedStart,
      ...(sanitizedRoots ? { roots: sanitizedRoots } : {}),
      ...(sanitizedSidecars ? { sidecars: sanitizedSidecars } : {}),
    }),
  });
};
