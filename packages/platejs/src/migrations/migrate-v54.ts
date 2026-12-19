import {
  cloneValue,
  type Descendant,
  type DocumentValue,
  type ElementNode,
  isElementNode,
  isSafeObjectKey,
  isTextNode,
  type TextNode,
} from '../core';
import {
  type InterchangeUrlRole,
  isForbiddenCssProperty,
  isSafeInterchangeCssValue,
  sanitizeInterchangeStyleString,
  sanitizeInterchangeUrl,
} from '../interchange';
import {
  applyV4ChangeJsonToDocument,
  applyV4StepsToDocument,
  type V4ChangeJson,
  type V4Step,
} from './v4-lowering';

const V53_HEADING_LEVELS: Readonly<Record<string, number>> = {
  h1: 1,
  h2: 2,
  h3: 3,
  h4: 4,
  h5: 5,
  h6: 6,
};

const V53_ELEMENT_ALIASES: Readonly<Record<string, string>> = {
  a: 'link',
  blockquote: 'blockquote',
  callout: 'callout',
  code_block: 'code-block',
  code_line: 'codeLine',
  column: 'column',
  column_group: 'columnGroup',
  date: 'date',
  equation: 'equation',
  excalidraw: 'excalidraw',
  hr: 'hr',
  img: 'image',
  inline_equation: 'inlineEquation',
  li: 'listItem',
  lic: 'paragraph',
  media_embed: 'mediaEmbed',
  ol: 'orderedList',
  p: 'paragraph',
  table: 'table',
  td: 'tableCell',
  th: 'tableCell',
  toc: 'toc',
  toggle: 'toggle',
  tr: 'tableRow',
  ul: 'unorderedList',
};

const RETIRED_V53_MARKS = new Set(['ai', 'rawHtml']);
const MEDIA_TYPES = new Set([
  'audio',
  'file',
  'image',
  'img',
  'mediaEmbed',
  'media_embed',
  'video',
]);

/** Returns true when a URL uses an allowed safe scheme or relative path for `role`. */
export function isSafeMigrationUrl(
  raw: unknown,
  role: InterchangeUrlRole = 'navigation'
): raw is string {
  return typeof raw === 'string' && sanitizeInterchangeUrl(raw, role) !== null;
}

function resolveMigrationMediaRole(mappedType: string): InterchangeUrlRole {
  if (mappedType === 'image' || mappedType === 'img') return 'image';
  if (mappedType === 'mediaEmbed' || mappedType === 'media_embed') {
    return 'embed';
  }
  return 'media';
}

function isSafeCssValue(val: unknown, property?: string): boolean {
  if (typeof val !== 'string') return true;
  return isSafeInterchangeCssValue(val, property);
}

function extractPlainTextFromNodes(nodes: readonly Descendant[]): string {
  let out = '';
  for (const n of nodes) {
    if (isTextNode(n)) out += n.text;
    else if (isElementNode(n)) out += extractPlainTextFromNodes(n.children);
  }
  return out;
}

/** Options controlling node type names and suggestion conversion during v54 migration. */
export interface MigrateV54Options {
  readonly codeBlockType?: 'code-block' | 'codeBlock';
  readonly convertLegacySuggestions?: boolean;
  readonly hrType?: 'horizontalRule' | 'hr';
}

function extractPluginNames(plugin: unknown): string[] {
  if (!plugin || typeof plugin !== 'object') return [];
  const names: string[] = [];
  const p = plugin as Record<string, unknown>;
  const pushStr = (v: unknown) => {
    if (typeof v === 'string' && v.length > 0) names.push(v);
  };
  pushStr(p.key);
  pushStr(p.name);
  if (p.node && typeof p.node === 'object') {
    pushStr((p.node as Record<string, unknown>).type);
  }
  if (p.spec && typeof p.spec === 'object') {
    const spec = p.spec as Record<string, unknown>;
    pushStr(spec.key);
    pushStr(spec.name);
    if (spec.node && typeof spec.node === 'object') {
      pushStr((spec.node as Record<string, unknown>).type);
    }
  }
  if (p.handle && typeof p.handle === 'object') {
    names.push(...extractPluginNames(p.handle));
  }
  if (p.plugin && typeof p.plugin === 'object') {
    names.push(...extractPluginNames(p.plugin));
  }
  return names;
}

function detectPluginTargetTypes(
  plugins: readonly unknown[] | undefined
): MigrateV54Options {
  if (!plugins) return {};
  let codeBlockType: 'code-block' | 'codeBlock' | undefined;
  let hrType: 'horizontalRule' | 'hr' | undefined;
  for (const plugin of plugins) {
    for (const id of extractPluginNames(plugin)) {
      if (id === 'codeBlock') codeBlockType = 'codeBlock';
      else if (id === 'code-block' && codeBlockType === undefined) {
        codeBlockType = 'code-block';
      }
      if (id === 'horizontalRule') hrType = 'horizontalRule';
      else if (id === 'hr' && hrType === undefined) hrType = 'hr';
    }
  }
  return {
    ...(codeBlockType ? { codeBlockType } : {}),
    ...(hrType ? { hrType } : {}),
  };
}

function extractLegacySuggestionMarks(
  src: Readonly<Record<string, unknown>>
): Array<Record<string, unknown>> {
  const marks: Array<Record<string, unknown>> = [];
  for (const [k, v] of Object.entries(src)) {
    if (
      !k.startsWith('suggestion_') ||
      !v ||
      typeof v !== 'object' ||
      Array.isArray(v)
    ) {
      continue;
    }
    const data = v as Record<string, unknown>;
    const id =
      typeof data.id === 'string' && data.id.length > 0
        ? data.id
        : k.slice('suggestion_'.length);
    const author =
      typeof data.userId === 'string' && data.userId.length > 0
        ? data.userId
        : typeof data.authorId === 'string' && data.authorId.length > 0
          ? data.authorId
          : typeof data.author === 'string' && data.author.length > 0
            ? data.author
            : 'anon';
    const createdAt =
      typeof data.createdAt === 'number' && Number.isFinite(data.createdAt)
        ? data.createdAt
        : typeof data.at === 'number' && Number.isFinite(data.at)
          ? data.at
          : 0;
    const rawType = data.type;
    if (rawType === 'insert') {
      marks.push({
        at: createdAt,
        author,
        authorId: author,
        change: id,
        createdAt,
        id,
        kind: data.isLineBreak ? 'split' : 'insert',
      });
    } else if (rawType === 'remove' || rawType === 'delete') {
      marks.push({
        at: createdAt,
        author,
        authorId: author,
        change: id,
        createdAt,
        id,
        kind: data.isLineBreak ? 'join' : 'delete',
      });
    } else if (rawType === 'update') {
      const before =
        data.properties && typeof data.properties === 'object'
          ? (data.properties as Record<string, unknown>)
          : {};
      const after =
        data.newProperties && typeof data.newProperties === 'object'
          ? (data.newProperties as Record<string, unknown>)
          : {};
      const keys = [
        ...new Set([...Object.keys(before), ...Object.keys(after)]),
      ].sort();
      for (const propKey of keys) {
        if (!isSafeObjectKey(propKey)) continue;
        const afterVal = after[propKey];
        marks.push({
          at: createdAt,
          author,
          authorId: author,
          ...(Object.hasOwn(before, propKey)
            ? { before: cloneValue(before[propKey]) }
            : {}),
          change: id,
          createdAt,
          id: `${id}:${propKey}`,
          key: propKey,
          kind: 'format',
          write:
            afterVal === undefined || afterVal === null
              ? { kind: 'remove' }
              : { kind: 'set', value: cloneValue(afterVal) },
        });
      }
    }
  }
  return marks;
}

function mergeAuthoredMarks(
  existing: unknown,
  added: ReadonlyArray<Record<string, unknown>>
): Array<Record<string, unknown>> | undefined {
  const base = Array.isArray(existing)
    ? (cloneValue(existing) as Array<Record<string, unknown>>)
    : [];
  for (const m of added) {
    base.push(m);
  }
  return base.length > 0 ? base : undefined;
}

function sanitizeTextNode(node: TextNode, opts: MigrateV54Options): TextNode {
  const next: Record<string, unknown> = { text: node.text };
  const legacyMarks =
    opts.convertLegacySuggestions !== false
      ? extractLegacySuggestionMarks(node)
      : [];
  for (const [k, v] of Object.entries(node)) {
    if (k === 'text' || !isSafeObjectKey(k)) continue;
    if (
      RETIRED_V53_MARKS.has(k) ||
      k === 'suggestion' ||
      k.startsWith('suggestion_')
    ) {
      continue;
    }
    if (
      (k === 'color' || k === 'backgroundColor' || k === 'fontFamily') &&
      !isSafeCssValue(v, k)
    ) {
      continue;
    }
    next[k] = cloneValue(v);
  }
  if (legacyMarks.length > 0) {
    const merged = mergeAuthoredMarks(next.authored, legacyMarks);
    if (merged) next.authored = merged;
  }
  return next as TextNode;
}

function normalizeElementChildren(
  nodes: readonly Descendant[],
  opts: MigrateV54Options
): Descendant[] {
  const out: Descendant[] = [];
  for (const node of nodes) {
    if (isTextNode(node)) {
      out.push(sanitizeTextNode(node, opts));
      continue;
    }
    const migrated = migrateNode(node, opts);
    if (Array.isArray(migrated)) {
      out.push(...migrated);
    } else {
      out.push(migrated);
    }
  }
  return out;
}

function migrateNode(
  node: ElementNode,
  opts: MigrateV54Options
): Descendant | Descendant[] {
  const src = node as Record<string, unknown>;
  const rawType = typeof node.type === 'string' ? node.type : 'paragraph';

  let mappedType: string;
  let extraProps: Record<string, unknown> = {};

  if (Object.hasOwn(V53_HEADING_LEVELS, rawType)) {
    mappedType = 'heading';
    extraProps = { level: V53_HEADING_LEVELS[rawType] };
  } else if (rawType === 'th') {
    mappedType = 'tableCell';
    extraProps = { header: true };
  } else if (rawType === 'hr' || rawType === 'horizontalRule') {
    mappedType = opts.hrType ?? 'hr';
  } else if (
    rawType === 'code_block' ||
    rawType === 'codeBlock' ||
    rawType === 'code-block'
  ) {
    mappedType = opts.codeBlockType ?? 'code-block';
  } else if (Object.hasOwn(V53_ELEMENT_ALIASES, rawType)) {
    mappedType = V53_ELEMENT_ALIASES[rawType];
  } else {
    mappedType = rawType;
  }

  const nextProps: Record<string, unknown> = { ...extraProps };
  const legacyElementMarks =
    opts.convertLegacySuggestions !== false
      ? extractLegacySuggestionMarks(src)
      : [];
  for (const [k, v] of Object.entries(src)) {
    if (k === 'children' || k === 'type' || !isSafeObjectKey(k)) continue;
    if (k === 'suggestion' || k.startsWith('suggestion_')) continue;
    if (k === 'style') {
      if (typeof v === 'string') {
        const safeCss = sanitizeInterchangeStyleString(v);
        if (safeCss.length > 0) nextProps[k] = safeCss;
        continue;
      }
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        const cleanStyle: Record<string, unknown> = {};
        for (const [sk, sv] of Object.entries(v as Record<string, unknown>)) {
          if (!isSafeObjectKey(sk) || isForbiddenCssProperty(sk)) continue;
          if (typeof sv === 'string' && !isSafeCssValue(sv, sk)) continue;
          cleanStyle[sk] = cloneValue(sv);
        }
        if (Object.keys(cleanStyle).length > 0) nextProps[k] = cleanStyle;
        continue;
      }
    }
    if (
      (k === 'color' || k === 'backgroundColor' || k === 'fontFamily') &&
      !isSafeCssValue(v, k)
    ) {
      continue;
    }
    nextProps[k] = cloneValue(v);
  }
  if (legacyElementMarks.length > 0) {
    const merged = mergeAuthoredMarks(nextProps.authored, legacyElementMarks);
    if (merged) nextProps.authored = merged;
  }

  if (Array.isArray(nextProps.caption)) {
    nextProps.caption = normalizeElementChildren(
      nextProps.caption as readonly Descendant[],
      opts
    );
  }

  // Normalize mention value/key -> ref/label matching migratePlateV54Ast.internal.ts:235-295
  if (mappedType === 'mention') {
    const isNonEmpty = (v: unknown): v is string =>
      typeof v === 'string' && v.length > 0;
    const hasLegacyKey = Object.hasOwn(src, 'key');
    const rawLegacyKey = nextProps.key;
    const legacyKey = isNonEmpty(rawLegacyKey)
      ? rawLegacyKey
      : typeof rawLegacyKey === 'number' && Number.isFinite(rawLegacyKey)
        ? String(rawLegacyKey)
        : undefined;
    const legacyValue = isNonEmpty(nextProps.value)
      ? nextProps.value
      : undefined;
    const existingLabel = isNonEmpty(nextProps.label)
      ? nextProps.label
      : undefined;
    const existingRef = isNonEmpty(nextProps.ref) ? nextProps.ref : undefined;

    if (hasLegacyKey && legacyKey === undefined && existingRef === undefined) {
      return { text: `@${existingLabel ?? legacyValue ?? ''}` };
    }

    const legacyRef =
      existingRef !== undefined && legacyKey === undefined
        ? undefined
        : (legacyKey ?? legacyValue);
    const ref = legacyRef ?? existingRef;
    if (!ref) {
      return { text: `@${existingLabel ?? legacyValue ?? ''}` };
    }
    if (Object.hasOwn(src, 'ref') && existingRef === undefined) {
      delete nextProps.ref;
    }
    if (legacyRef !== undefined) nextProps.ref = legacyRef;

    const legacyLabel =
      (legacyKey !== undefined || existingRef !== undefined) &&
      legacyValue !== undefined &&
      legacyValue !== ref
        ? legacyValue
        : undefined;
    if (Object.hasOwn(src, 'label') && existingLabel === undefined) {
      delete nextProps.label;
    }
    if (legacyLabel !== undefined) nextProps.label = legacyLabel;
    delete nextProps.key;
    delete nextProps.value;
  }

  // Normalize footnoteDefinition / footnoteReference identifier -> ref
  if (
    mappedType === 'footnoteDefinition' ||
    mappedType === 'footnoteReference'
  ) {
    if (
      typeof nextProps.identifier === 'string' &&
      nextProps.identifier.length > 0 &&
      (typeof nextProps.ref !== 'string' || nextProps.ref.length === 0)
    ) {
      nextProps.ref = nextProps.identifier;
    }
    delete nextProps.identifier;
  }

  // Normalize Excalidraw legacy data wrapper
  if (
    mappedType === 'excalidraw' &&
    nextProps.data &&
    typeof nextProps.data === 'object'
  ) {
    const data = nextProps.data as Record<string, unknown>;
    if (Array.isArray(data.elements) && nextProps.elements === undefined) {
      nextProps.elements = cloneValue(data.elements);
    }
  }

  // Normalize list identity props (v53 listStyleType -> listType)
  if (
    typeof nextProps.listStyleType === 'string' &&
    nextProps.listType === undefined
  ) {
    nextProps.listType = nextProps.listStyleType;
  }

  const rawChildren = Array.isArray(node.children) ? node.children : [];

  // Flatten code_line / codeLine children when targeting either code-block or codeBlock
  if (mappedType === 'code-block' || mappedType === 'codeBlock') {
    const hasCodeLines = rawChildren.some(
      (c) =>
        isElementNode(c) && (c.type === 'code_line' || c.type === 'codeLine')
    );
    if (hasCodeLines) {
      const lines = rawChildren.map((c) =>
        isElementNode(c) ? extractPlainTextFromNodes(c.children) : c.text
      );
      return {
        ...nextProps,
        children: [{ text: lines.join('\n') }],
        type: mappedType,
      };
    }
  }

  const migratedChildren = normalizeElementChildren(rawChildren, opts);

  // Sanitize links: check BOTH url and href independently so dual-attribute bypasses cannot survive.
  if (mappedType === 'link') {
    const hasUnsafeUrl =
      nextProps.url !== undefined && !isSafeMigrationUrl(nextProps.url);
    const hasUnsafeHref =
      nextProps.href !== undefined && !isSafeMigrationUrl(nextProps.href);
    if (hasUnsafeUrl || hasUnsafeHref) {
      return migratedChildren.length > 0 ? migratedChildren : [{ text: '' }];
    }
    if (typeof nextProps.href === 'string') {
      if (nextProps.url === undefined) nextProps.url = nextProps.href;
      delete nextProps.href;
    }
  } else if (MEDIA_TYPES.has(mappedType)) {
    // Sanitize media nodes: check BOTH url and src independently with the node's media role.
    const mediaRole = resolveMigrationMediaRole(mappedType);
    const hasUnsafeUrl =
      nextProps.url !== undefined &&
      !isSafeMigrationUrl(nextProps.url, mediaRole);
    const hasUnsafeSrc =
      nextProps.src !== undefined &&
      !isSafeMigrationUrl(nextProps.src, mediaRole);
    if (hasUnsafeUrl || hasUnsafeSrc) {
      const fallbackText =
        (typeof nextProps.alt === 'string' && nextProps.alt) ||
        (typeof nextProps.name === 'string' && nextProps.name) ||
        (Array.isArray(nextProps.caption)
          ? extractPlainTextFromNodes(
              nextProps.caption as readonly Descendant[]
            )
          : '') ||
        '';
      return {
        ...(typeof nextProps.id === 'string' ? { id: nextProps.id } : {}),
        children: [{ text: fallbackText }],
        type: 'paragraph',
      };
    }
    if (typeof nextProps.src === 'string') {
      if (nextProps.url === undefined) nextProps.url = nextProps.src;
      delete nextProps.src;
    }
  } else {
    // Strip unsafe url/href/src attributes on any non-link/non-media element type.
    for (const attr of ['url', 'href', 'src'] as const) {
      if (
        nextProps[attr] !== undefined &&
        !isSafeMigrationUrl(nextProps[attr])
      ) {
        delete nextProps[attr];
      }
    }
  }

  return {
    ...nextProps,
    children: migratedChildren,
    type: mappedType,
  };
}

/** Structured input payload for migrating a v54 document and pending v4 changes. */
export interface MigrateV54Input {
  readonly document: DocumentValue;
  readonly from?: number;
  readonly legacy?: Readonly<Record<string, unknown>>;
  readonly pendingChanges?: readonly V4ChangeJson[];
  readonly pendingSteps?: readonly V4Step[];
  readonly plugins?: readonly unknown[];
  readonly target?: {
    readonly plugins?: readonly unknown[];
    readonly schema?: {
      readonly element?: (type: string) => unknown;
    };
  };
  readonly to?: number;
}

/** Result of a v54 migration with the upgraded document and range remappers. */
export interface MigrateV54Result {
  readonly document: DocumentValue;
  readonly legacy?: Readonly<Record<string, unknown>>;
  readonly mapRanges?: (input: {
    readonly ranges: ReadonlyArray<{
      readonly anchor: {
        readonly offset: number;
        readonly path: readonly number[];
      };
      readonly focus: {
        readonly offset: number;
        readonly path: readonly number[];
      };
    }>;
  }) => ReadonlyArray<{
    readonly anchor: {
      readonly offset: number;
      readonly path: readonly number[];
    };
    readonly focus: {
      readonly offset: number;
      readonly path: readonly number[];
    };
  } | null>;
}

function isPointValidInDoc(
  doc: DocumentValue,
  point: { readonly offset: number; readonly path: readonly number[] }
): boolean {
  let nodes: readonly Descendant[] = doc.children;
  for (let i = 0; i < point.path.length; i += 1) {
    const idx = point.path[i];
    if (!Number.isSafeInteger(idx) || idx < 0 || idx >= nodes.length) {
      return false;
    }
    const cur = nodes[idx];
    if (i === point.path.length - 1) {
      return (
        isTextNode(cur) &&
        Number.isSafeInteger(point.offset) &&
        point.offset >= 0 &&
        point.offset <= cur.text.length
      );
    }
    if (!isElementNode(cur)) return false;
    nodes = cur.children;
  }
  return false;
}

function resolveV54Options(input: MigrateV54Input): MigrateV54Options {
  const fromPlugins = detectPluginTargetTypes(
    input.plugins ?? input.target?.plugins
  );
  const schema = input.target?.schema;
  const codeBlockType =
    fromPlugins.codeBlockType ??
    (schema?.element?.('codeBlock') ? 'codeBlock' : undefined);
  const hrType =
    fromPlugins.hrType ??
    (schema?.element?.('horizontalRule') ? 'horizontalRule' : undefined);
  return {
    ...(codeBlockType ? { codeBlockType } : {}),
    ...(hrType ? { hrType } : {}),
  };
}

/**
 * Real historical v53 -> v54 document migration.
 * Replays any pending v4 changes accurately via the single v4 lowering engine,
 * sanitizes unsafe URLs/CSS, strips retired marks, and normalizes elements across all roots.
 */
export function migrateV54(input: MigrateV54Input): MigrateV54Result {
  if (!input || typeof input !== 'object' || !input.document) {
    throw new Error('migrateV54 requires an input object with a document');
  }

  let doc: DocumentValue = cloneValue(input.document);

  if (input.pendingChanges) {
    for (const change of input.pendingChanges) {
      doc = applyV4ChangeJsonToDocument(doc, change);
    }
  }
  if (input.pendingSteps && input.pendingSteps.length > 0) {
    doc = applyV4StepsToDocument(doc, input.pendingSteps);
  }

  const opts = resolveV54Options(input);
  const nextChildren = normalizeElementChildren(doc.children, opts);
  let nextRoots: Record<string, readonly Descendant[]> | undefined;
  if (doc.roots) {
    nextRoots = {};
    for (const rootName of Object.keys(doc.roots)) {
      if (!isSafeObjectKey(rootName) || !Object.hasOwn(doc.roots, rootName)) {
        continue;
      }
      nextRoots[rootName] = normalizeElementChildren(doc.roots[rootName], opts);
    }
  }

  const migratedDoc: DocumentValue = {
    children: nextChildren,
    ...(doc.meta ? { meta: cloneValue(doc.meta) } : {}),
    ...(doc.records ? { records: cloneValue(doc.records) } : {}),
    ...(nextRoots ? { roots: nextRoots } : {}),
  };

  return {
    document: migratedDoc,
    ...(input.legacy ? { legacy: cloneValue(input.legacy) } : {}),
    mapRanges: ({ ranges }) =>
      ranges.map((r) =>
        isPointValidInDoc(migratedDoc, r.anchor) &&
        isPointValidInDoc(migratedDoc, r.focus)
          ? r
          : null
      ),
  };
}
