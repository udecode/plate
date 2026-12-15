import type { EditorJsonValue } from '../core/tree-api';
import {
  freezeSortedStringMap,
  isCssWhitespaceCode,
  isPlainObject,
  isSafeObjectKey,
  parseInlineCssDeclarations,
  validateCssStyleEntry,
} from './css-safety';
import type {
  InterchangeCommentNode,
  InterchangeDiagnostic,
  InterchangeDiagnosticAction,
  InterchangeDiagnosticCode,
  InterchangeDiagnosticImpact,
  InterchangeDiagnosticKind,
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

const DEFAULT_INTERCHANGE_LIMITS: ResolvedInterchangeLimits = Object.freeze({
  maxBytes: 5_242_880,
  maxDepth: 256,
  maxNodes: 100_000,
});

const INTERCHANGE_UNSAFE_TAGS: ReadonlySet<string> = new Set([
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

const INTERCHANGE_MATHML_ELEMENTS: ReadonlySet<string> = new Set([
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

// Safe SVG structural/shape elements when `allowSvg: true` (excludes foreignObject/script/animate/set/use).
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
const EMPTY_NODES: readonly InterchangeNode[] = Object.freeze([]);

export const warnDiag = (
  action: InterchangeDiagnosticAction,
  code: InterchangeDiagnosticCode,
  impact: InterchangeDiagnosticImpact,
  kind: InterchangeDiagnosticKind,
  message: string,
  nodePath?: readonly number[]
): InterchangeWarningDiagnostic =>
  Object.freeze({
    action,
    code,
    impact,
    kind,
    message,
    ...(nodePath ? { nodePath: Object.freeze([...nodePath]) } : {}),
    severity: 'warning',
  });

export const rejectInterchangeResult = (
  error: InterchangeErrorDiagnostic,
  warnings: readonly InterchangeDiagnostic[] = []
): Readonly<{
  diagnostics: readonly [
    InterchangeErrorDiagnostic,
    ...InterchangeDiagnostic[],
  ];
  ok: false;
}> =>
  Object.freeze({
    diagnostics: Object.freeze<
      readonly [InterchangeErrorDiagnostic, ...InterchangeDiagnostic[]]
    >([error, ...warnings]),
    ok: false,
  });

export const maxEdgeDepth = <T>(
  nodes: readonly T[],
  edge: 'end' | 'start',
  getChildren: (node: T) => readonly T[] | undefined
): number => {
  let depth = 0;
  let current = nodes;

  while (current.length > 0) {
    const candidate = edge === 'start' ? current[0] : current.at(-1);
    const children =
      candidate !== undefined ? getChildren(candidate) : undefined;

    if (!children) break;
    depth += 1;
    current = children;
  }

  return depth;
};

/** Prevent HTML5 comment breakout (`-->`, `--!>`, abrupt `<!-->` / `<!--->`, trailing `-` / `--!`). */
export const sanitizeHtmlCommentValue = (value: string): string => {
  let safe = value
    .replaceAll('\u0000', '\uFFFD')
    .replaceAll('-->', '-- >')
    .replaceAll('--!>', '--! >');

  if (safe.startsWith('>') || safe.startsWith('->')) {
    safe = ` ${safe}`;
  }
  if (safe.endsWith('-') || safe.endsWith('--!')) {
    safe = `${safe} `;
  }

  return safe;
};

const trimInterchangeWhitespace = (value: string): string => {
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

  return (
    (Object.hasOwn(record, '*') && record['*'].includes(attrName)) ||
    (Object.hasOwn(record, tag) && record[tag].includes(attrName))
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

const sanitizeForeignJsonValue = (
  value: EditorJsonValue,
  depth = 0
): EditorJsonValue => {
  if (value === null || typeof value !== 'object') return value;
  if (depth >= 64) return null;
  if (Array.isArray(value)) {
    return Object.freeze(
      value.map((item) => sanitizeForeignJsonValue(item, depth + 1))
    );
  }
  const out: Record<string, EditorJsonValue> = {};

  for (const [key, item] of Object.entries(value)) {
    if (!isSafeObjectKey(key)) continue;
    out[key] = sanitizeForeignJsonValue(item, depth + 1);
  }

  return Object.freeze(out);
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

  const remove = (
    code: InterchangeDiagnosticCode,
    impact: InterchangeDiagnosticImpact,
    kind: InterchangeDiagnosticKind,
    message: string
  ) => {
    diagnostics.push(
      warnDiag('removed', code, impact, kind, message, nodePath)
    );
  };

  if (rawStyles) {
    for (const [rawProp, rawVal] of Object.entries(rawStyles)) {
      const entry = validateCssStyleEntry(rawProp, rawVal, {
        allowedStyles: policy?.allowedStyles,
      });

      if (entry.ok) {
        styleMap.set(entry.property, entry.value);
      } else {
        remove(
          'interchange-sanitized-style',
          'lossy',
          'style',
          `Removed unsafe CSS style "${entry.property}" from <${tag}>.`
        );
      }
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
      remove(
        'interchange-sanitized-attribute',
        'lossless',
        'attribute',
        `Removed invalid attribute "${rawName.slice(0, 64)}" from <${tag}>.`
      );
      continue;
    }

    if (lowerName.startsWith('on')) {
      remove(
        'interchange-sanitized-attribute',
        'lossless',
        'attribute',
        `Removed event handler attribute "${rawName}" from <${tag}>.`
      );
      continue;
    }

    if (lowerName === 'srcdoc') {
      remove(
        'interchange-sanitized-attribute',
        'lossy',
        'attribute',
        `Removed unsafe attribute "srcdoc" from <${tag}>.`
      );
      continue;
    }

    if (
      lowerName === 'action' ||
      lowerName === 'formaction' ||
      lowerName === 'srcset'
    ) {
      remove(
        'interchange-sanitized-url',
        'lossless',
        'url',
        `Removed unsafe URL attribute "${rawName}" from <${tag}>.`
      );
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
        remove(
          'interchange-sanitized-style',
          'lossy',
          'style',
          `Removed unsafe CSS style "${rem.property}" from <${tag}>.`
        );
      }
      continue;
    }

    if (
      (namespace === 'mathml' || namespace === 'svg') &&
      MATHML_URL_ATTRIBUTES.has(lowerName)
    ) {
      remove(
        'interchange-sanitized-url',
        'lossless',
        'url',
        `Removed URL attribute "${rawName}" from <${tag}> in ${namespace}.`
      );
      continue;
    }

    if (!isAttributeAllowedByPolicy(tag, lowerName, policy)) {
      remove(
        'interchange-sanitized-attribute',
        'lossless',
        'attribute',
        `Removed disallowed attribute "${rawName}" from <${tag}>.`
      );
      continue;
    }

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

          diagnostics.push(
            warnDiag(
              isNav ? 'unwrapped' : 'removed',
              'interchange-sanitized-url',
              isNav
                ? isScriptCapableUrl(trimmedUrl)
                  ? 'lossless'
                  : 'lossy'
                : isScriptUrl(trimmedUrl)
                  ? 'lossless'
                  : 'lossy',
              'url',
              `Removed unsafe URL attribute "${rawName}" from <${tag}>.`,
              nodePath
            )
          );
          if (tag === 'img' && lowerName === 'src') removedImageSource = true;
        }
        continue;
      }

      if (!attrMap.has(normalizedName)) {
        attrMap.set(normalizedName, decision.url);
      }
      continue;
    }

    if (!attrMap.has(normalizedName)) attrMap.set(normalizedName, rawValue);
  }

  return Object.freeze({
    attributes: freezeSortedStringMap(attrMap),
    removedImageSource,
    styles: styleMap.size > 0 ? freezeSortedStringMap(styleMap) : undefined,
  });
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
    if (nodes.length === 0) return EMPTY_NODES;
    if (depth > limits.maxDepth) {
      limitError ??= createLimitErrorDiagnostic(
        'maxDepth',
        limits.maxDepth,
        depth
      );

      return EMPTY_NODES;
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
        out.push(
          Object.freeze({
            kind: 'text',
            ...(node.source
              ? { source: Object.freeze({ ...node.source }) }
              : {}),
            text: node.text.replaceAll('\u0000', '\uFFFD'),
          })
        );
        continue;
      }

      if (node.kind === 'comment') {
        if (!allowComments) {
          diagnostics.push(
            warnDiag(
              'removed',
              'interchange-sanitized-element',
              'lossless',
              'element',
              'Removed HTML comment node.',
              nodePath
            )
          );
          continue;
        }
        out.push(
          Object.freeze<InterchangeCommentNode>({
            kind: 'comment',
            ...(node.source
              ? { source: Object.freeze({ ...node.source }) }
              : {}),
            value: sanitizeHtmlCommentValue(node.value),
          })
        );
        continue;
      }

      const rawTag = typeof node.tag === 'string' ? node.tag.trim() : '';
      const namespace = normalizeNamespace(node.namespace, rawTag);
      const tag = namespace === 'svg' ? rawTag : rawTag.toLowerCase();
      const lowerTag = tag.toLowerCase();
      const decorative = isElementDecorative(node, ancestorAriaHidden);

      if (!VALID_TAG_NAME_RE.test(tag)) {
        diagnostics.push(
          warnDiag(
            'removed',
            'interchange-sanitized-element',
            'lossy',
            'element',
            `Removed invalid element tag "${rawTag.slice(0, 64)}".`,
            nodePath
          )
        );
        continue;
      }

      // HTML-namespace <svg>/<math> is always refused to prevent namespace-confusion mXSS.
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
          warnDiag(
            'removed',
            'interchange-sanitized-element',
            decorative || NON_RENDERING_TAGS.has(lowerTag)
              ? 'lossless'
              : 'lossy',
            'element',
            `Removed unsafe element <${tag}>.`,
            nodePath
          )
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

      if (lowerTag === 'img' && cleanedAttrs.removedImageSource) {
        const { alt } = cleanedAttrs.attributes;

        if (alt && alt.length > 0) {
          out.push(Object.freeze({ kind: 'text', text: alt }));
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

  if (limitError) return rejectInterchangeResult(limitError, diagnostics);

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
      if (limitError) return rejectInterchangeResult(limitError, diagnostics);
      hasRoots = true;
    }

    if (hasRoots) sanitizedRoots = Object.freeze(rootOut);
  }

  const getInterchangeChildren = (node: InterchangeNode) =>
    node.kind === 'element' ? node.children : undefined;
  const clampedStart = Math.min(
    openStart,
    maxEdgeDepth(sanitizedNodes, 'start', getInterchangeChildren)
  );
  const clampedEnd = Math.min(
    openEnd,
    maxEdgeDepth(sanitizedNodes, 'end', getInterchangeChildren)
  );

  if (clampedStart !== openStart || clampedEnd !== openEnd) {
    diagnostics.push(
      warnDiag(
        'clamped',
        'interchange-sanitized-element',
        'lossless',
        'content',
        `Clamped open slice depths from (${openStart}, ${openEnd}) to (${clampedStart}, ${clampedEnd}) after sanitization.`
      )
    );
  }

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
        const validTag =
          typeof bag.tag === 'string' && VALID_TAG_NAME_RE.test(bag.tag)
            ? bag.tag
            : undefined;
        const bagNs = normalizeNamespace(bag.namespace, validTag ?? 'div');
        const cleanedBag = sanitizeInterchangeElementAttributes(
          validTag ? validTag.toLowerCase() : 'div',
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
          ...(bag.namespace ? { namespace: bagNs } : {}),
          ...(cleanedBag.styles ? { styles: cleanedBag.styles } : {}),
          ...(validTag ? { tag: validTag } : {}),
        });
        hasBags = true;
      }

      if (hasBags) preservedByNodeId = Object.freeze(bagOut);
    }

    let safeForeign: Readonly<Record<string, EditorJsonValue>> | undefined;

    if (tree.sidecars.foreign && isPlainObject(tree.sidecars.foreign)) {
      const foreignOut: Record<string, EditorJsonValue> = {};

      for (const [k, v] of Object.entries(tree.sidecars.foreign)) {
        if (!isSafeObjectKey(k)) continue;
        foreignOut[k] = sanitizeForeignJsonValue(v);
      }
      safeForeign = Object.freeze(foreignOut);
    }

    sanitizedSidecars = Object.freeze({
      ...(tree.sidecars.anchors ? { anchors: tree.sidecars.anchors } : {}),
      ...(safeForeign ? { foreign: safeForeign } : {}),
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
