import { isSafeObjectKey, toWellFormed } from '../core/clone';
import type { CompiledSchema } from '../core/schema';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  TextNode,
} from '../core/types';
import {
  IMPORT_META,
  element,
  mapNodes,
  fallbackBlocks,
  withDepth,
  readArray,
  readBool,
  INLINE_ELEMENT_RE,
  LIMIT_ERROR,
  createDiagnostic,
  plainText,
  groupInlineRuns,
  isBlockElement,
  isElementNode,
  isRecord,
  isTextNode,
  nonEmpty,
  positive,
  diagnose,
  throwLimitExceeded,
  warnUnsafeKey,
} from './import-core.internal';
import { dispatchNode } from './import-custom-mappers.internal';
import {
  URL_ROLE_BY_TYPE,
  VOID_ELEMENT_RE,
  createEmptyTableCell,
  paragraphNode,
  mintNodeId,
  normalizeInlineChildren,
  sanitizeNodeProps,
  splitBlockAndInlineRuns,
  wrapBareRootInlineRuns,
} from './import-normalize.internal';
import type {
  ExternalDocumentFormat,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportMetaTuple,
  ImportState,
  Fields,
} from './import-types.internal';

type S = ImportState;
type R = Fields;

const MAX_SAFE_DEPTH = 512;
const BLOCK_CONTAINER_RE = /^(?:blockquote|callout|tableCell)$/u;

const hasChildOfType = (nodes: readonly Descendant[], type: string): boolean =>
  nodes.some((c) => isElementNode(c) && c.type === type);

const fallbackSummaryType = (
  s: S,
  lvl: unknown,
  p: string,
  t: string
): 'heading' | 'paragraph' => {
  diagnose(s, 'fallback-block', p, t);
  const n = positive(lvl, true);
  return n !== undefined && n <= 6 ? 'heading' : 'paragraph';
};

const finalizeElementChildren = (
  s: S,
  schema: CompiledSchema | undefined,
  type: string,
  children: readonly Descendant[],
  hasBlock: boolean,
  p: string,
  t: string
): Descendant[] => {
  if (schema?.isVoid(type) || VOID_ELEMENT_RE.test(type)) return [{ text: '' }];
  if (type === 'codeBlock') return [{ text: plainText(children, s) }];
  if (BLOCK_CONTAINER_RE.test(type)) {
    return hasBlock
      ? splitBlockAndInlineRuns(s, children)
      : [paragraphNode(s, normalizeInlineChildren(s, children))];
  }
  if (type === 'details') {
    const out: Descendant[] = [];
    const hasLead =
      children.length > 0 &&
      isElementNode(children[0]) &&
      children[0].type === 'summary';
    if (hasLead) {
      out.push(children[0]);
    } else {
      diagnose(
        s,
        'schema-repair',
        p,
        t,
        'lossy',
        'Synthesized missing details summary'
      );
      out.push({
        children: [{ text: '' }],
        id: mintNodeId(s),
        type: 'summary',
      });
    }
    const body = children.slice(hasLead ? 1 : 0).map((c) => {
      if (isElementNode(c) && c.type === 'summary') {
        const nextType = fallbackSummaryType(s, c.level, p, 'summary');
        const next: R = { ...c, type: nextType };
        if (nextType === 'paragraph') delete next.level;
        return next as unknown as ElementNode;
      }
      return c;
    });
    if (body.length > 0) out.push(...splitBlockAndInlineRuns(s, body));
    return out;
  }
  if (type === 'tableRow') {
    return hasChildOfType(children, 'tableCell')
      ? [...children]
      : [createEmptyTableCell(s)];
  }
  if (type === 'table') {
    return hasChildOfType(children, 'tableRow')
      ? [...children]
      : [
          {
            children: [createEmptyTableCell(s)],
            id: mintNodeId(s),
            type: 'tableRow',
          },
        ];
  }
  return hasBlock ? [...children] : normalizeInlineChildren(s, children);
};

const finalizeNodes = (
  s: S,
  schema: CompiledSchema | undefined,
  nodes: readonly unknown[],
  parentType: string,
  depth: number,
  fbPath = '$',
  fbType = 'node'
): Descendant[] => {
  if (depth > s.maxDepth + 4) throwLimitExceeded(s, fbPath, fbType);

  const out: Descendant[] = [];
  const allowedMarks = schema?.nodes.get(parentType)?.marks;

  for (const raw of nodes) {
    if (!isRecord(raw)) {
      diagnose(s, 'custom-node', fbPath, fbType, 'lossy', 'Invalid child node');
      continue;
    }
    const meta = (raw as Record<PropertyKey, unknown>)[IMPORT_META] as
      | ImportMetaTuple
      | undefined;
    const p = meta?.[0] ?? fbPath;
    const t = meta?.[1] ?? (typeof raw.type === 'string' ? raw.type : fbType);
    const isLeaf = isTextNode(raw);
    if (!isLeaf && !isElementNode(raw)) {
      diagnose(s, 'custom-node', p, t, 'lossy', 'Invalid child node');
      continue;
    }

    let type = isLeaf ? '' : raw.type;
    const wasCustomInline = !isLeaf && s.inlineNodes.has(raw);
    if (!isLeaf && type === 'summary' && parentType !== 'details') {
      type = fallbackSummaryType(s, raw.level, p, t);
    }

    const urlRole = Object.hasOwn(URL_ROLE_BY_TYPE, type)
      ? URL_ROLE_BY_TYPE[type]
      : undefined;
    const invalidForSchema =
      !isLeaf &&
      Boolean(
        schema &&
        ((schema.nodes.size > 0 && !schema.nodes.has(type)) ||
          !schema.allowsElementType(parentType, type))
      );

    const children = isLeaf
      ? []
      : finalizeNodes(
          s,
          schema,
          raw.children,
          invalidForSchema ? parentType : type,
          depth + 1,
          p,
          t
        );

    const { props, validUrl } = sanitizeNodeProps(
      s,
      raw,
      isLeaf,
      type,
      parentType,
      p,
      t,
      meta?.[2],
      allowedMarks,
      urlRole,
      depth
    );

    if (isLeaf) {
      out.push(props as TextNode);
      continue;
    }
    if (type === 'mention' && nonEmpty(props.ref) === undefined) {
      const label = nonEmpty(props.label);
      if (label) {
        diagnose(s, 'fallback-block', p, t);
        out.push({ text: label });
      } else {
        diagnose(s, 'unsupported-node', p, t);
      }
      continue;
    }
    if (urlRole && !validUrl) {
      if (type === 'link') {
        out.push(...children);
      } else {
        const plain = plainText(children, s);
        const fb = plain || nonEmpty(props.alt) || nonEmpty(props.name);
        if (fb) {
          out.push(
            paragraphNode(
              s,
              plain ? normalizeInlineChildren(s, children) : [{ text: fb }],
              raw.id
            )
          );
        }
      }
      continue;
    }
    if (invalidForSchema && schema) {
      diagnose(s, 'schema-repair', p, type);
      if (INLINE_ELEMENT_RE.test(type) || schema.isInline(type)) {
        out.push(...children);
      } else {
        const plain = plainText(children, s);
        if (plain && schema.allowsElementType(parentType, 'paragraph')) {
          out.push(paragraphNode(s, [{ text: plain }], raw.id));
        }
      }
      continue;
    }

    if (type === 'heading' && !props.level) props.level = 1;
    const hasBlock = children.some((c) => isBlockElement(c, s));

    if (type === 'link' && hasBlock) {
      const msg = 'Dropped link wrapper around block element';
      out.push(
        ...groupInlineRuns(
          children,
          (c) => !isBlockElement(c, s),
          (run) => {
            const norm = normalizeInlineChildren(s, run);
            if (!plainText(norm, s) && !norm.some(isElementNode)) {
              return undefined;
            }

            return {
              ...props,
              children: norm,
              id: mintNodeId(s),
              type: 'link',
            };
          },
          () =>
            diagnose(s, 'dropped-property', `${p}.link`, 'link', 'lossy', msg)
        )
      );
      continue;
    }
    if ((type === 'paragraph' || type === 'heading') && hasBlock) {
      out.push(...splitBlockAndInlineRuns(s, children, type, props, raw.id));
      continue;
    }

    const finalKids = finalizeElementChildren(
      s,
      schema,
      type,
      children,
      hasBlock,
      p,
      t
    );
    let el: R = {
      ...props,
      children: finalKids.length > 0 ? finalKids : [{ text: '' }],
      id: mintNodeId(s, raw.id),
      type,
    };

    if (schema) {
      schema.validateNodeProps?.(el as ElementNode, (k) => {
        delete el[k];
        diagnose(s, 'schema-repair', `${p}.${k}`, type);
      });
      const def = schema.applyNodePropertyDefaults?.(el as ElementNode);
      if (def && def !== el) {
        diagnose(s, 'schema-repair', p, type, 'lossless');
        el = def;
      }
    }

    if (wasCustomInline) s.inlineNodes.add(el);
    out.push(el as unknown as ElementNode);
  }
  return out;
};

/** Checks the size of the input. A copy without lone surrogates replaces a malformed one. */
const readInput = (
  s: S,
  format: ExternalDocumentFormat,
  input: unknown
): unknown => {
  const active = new WeakSet<object>();
  let visited = 0;
  let isMalformed = false;
  const readText = (text: string, path: string): string => {
    const fixed = toWellFormed(text);
    if (fixed !== text && !isMalformed) {
      isMalformed = true;
      diagnose(s, 'malformed-text', path, format);
    }
    return fixed;
  };
  const read = (value: unknown, depth: number, path: string): unknown => {
    if (typeof value === 'string') return readText(value, path);
    if (!value || typeof value !== 'object') return value;
    visited += 1;
    if (
      depth > s.maxDepth * 4 + 16 ||
      active.has(value) ||
      visited > s.maxNodes * 8 + 64 ||
      (Array.isArray(value) && value.length > s.maxNodes)
    ) {
      throwLimitExceeded(s, path, format);
    }
    active.add(value);
    const isList = Array.isArray(value);
    const copy = (isList ? [] : {}) as R;
    for (const [key, item] of Object.entries(value)) {
      const name = readText(key, path);
      const at = isList ? `${path}[${key}]` : `${path}.${name}`;
      if (isSafeObjectKey(key)) copy[name] = read(item, depth + 1, at);
      else warnUnsafeKey(s, at, format, key);
    }
    active.delete(value);
    return copy;
  };
  const copy = read(input, 0, '$');
  return isMalformed ? copy : input;
};

const sanitizeLimit = (raw: unknown, fallback: number): number =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? Math.floor(raw)
    : fallback;

type Walk = (
  nodes: unknown,
  path: string,
  indent?: number,
  inline?: boolean
) => Descendant[];
type Root = {
  nodes: unknown;
  path: string;
  check?: (s: ImportState, format: ExternalDocumentFormat) => void;
};
export type Frame = {
  childKey: Dialect['childKey'];
  kind: string;
  s: ImportState;
  raw: Fields;
  p: string;
  t: string;
  kids: readonly unknown[];
  cp: string;
  indent: number;
  inline?: boolean;
  walk: Walk;
  visit: Walk;
  children: (indent?: number, inline?: boolean) => Descendant[];
  emit: (
    type: string,
    props?: Fields,
    children?: readonly unknown[],
    keys?: Readonly<Record<string, string>>
  ) => Descendant;
};
type Source = {
  markMap?: Readonly<Record<string, string>>;
  root: (input: unknown) => Root | undefined;
};
export type Dialect = Source & {
  typeMap?: Readonly<Record<string, string>>;
  defaultType?: string;
  childKey: 'children' | 'content';
  trimEmpty?: boolean;
  leaf?: (
    s: ImportState,
    input: unknown,
    p: string,
    inline?: boolean
  ) => Descendant[] | undefined;
  custom?: (
    s: ImportState,
    nodes: readonly unknown[],
    raw: Fields,
    p: string,
    t: string,
    walk: Walk,
    indent: number,
    inline?: boolean
  ) => Descendant[];
  convert: (frame: Frame) => Descendant[] | undefined;
};

type Stream = Source & {
  stream: (s: ImportState, nodes: unknown, path: string) => Descendant[];
};
function readTree(s: ImportState, dialect: Dialect, root: Root) {
  const { custom, childKey, defaultType, typeMap } = dialect;
  const walk: Walk = (nodes, path, indent, inline) =>
    mapNodes(nodes, path, (node, p) => visit(node, p, indent, inline));
  const visit: Walk = (node, p, depth, inline) => {
    const indent = depth ?? 0;
    const leaf = dialect.leaf?.(s, node, p, inline);
    if (leaf) return leaf;
    const cp = `${p}.${childKey}`;
    const descend = (
      nodes: readonly unknown[],
      t: string,
      d: number,
      childInline?: boolean
    ) => withDepth(s, p, t, () => walk(nodes, cp, d, childInline));
    return dispatchNode(
      s,
      node,
      p,
      (nodes, raw, t) =>
        custom
          ? withDepth(s, p, t, () =>
              custom(s, nodes, raw, p, t, walk, indent, inline)
            )
          : descend(nodes, t, indent, inline),
      (raw, t) => {
        const value = raw[childKey];
        const kids: readonly unknown[] = Array.isArray(value) ? value : [];
        const children = (d = 0, childInline?: boolean) =>
          descend(kids, t, d, childInline);
        const out = dialect.convert({
          childKey,
          kind: typeMap && Object.hasOwn(typeMap, t) ? typeMap[t] : t,
          s,
          raw,
          p,
          t,
          kids,
          cp,
          indent,
          inline,
          walk,
          visit,
          children,
          emit: (type, props, nodes, keys) =>
            element(type, p, t, props, nodes, keys),
        });
        if (out) return out;
        if (kids.length) {
          const inner = children(0, inline);
          if (!inline) return fallbackBlocks(s, t, p, inner);
          diagnose(s, 'fallback-block', p, t);
          return inner;
        }
        if (
          childKey === 'content' &&
          typeof raw.text === 'string' &&
          raw.text
        ) {
          return fallbackBlocks(s, t, p, [{ text: raw.text }]);
        }
        diagnose(s, 'unsupported-node', p, t);
        return [];
      },
      {
        defaultType,
        requireChildrenArray: defaultType !== undefined,
        inlineContext: inline,
      }
    );
  };
  const out = walk(root.nodes, root.path);
  return dialect.trimEmpty &&
    out.length === 1 &&
    isTextNode(out[0]) &&
    !out[0].text
    ? []
    : out;
}

type TablePart = (
  node: Fields,
  path: string,
  type: string,
  kids: readonly unknown[],
  widths: Array<number | null>
) => Fields | undefined;
type TableRules = {
  row: TablePart;
  cell: TablePart;
  preserveId?: boolean;
  wrap?: (raw: Fields, p: string, t: string) => boolean;
  cellKeys?: (raw: Fields) => Record<string, string>;
  inline?: (nodes: readonly unknown[]) => boolean;
  widths?: () => ReadonlyArray<number | null> | undefined;
};
export function importTable(
  { s, raw, p, t, kids, cp, walk, emit, childKey: key }: Frame,
  rules: TableRules
) {
  const { preserveId } = rules;
  const extra: Descendant[] = [];
  return withDepth(s, p, t, () => {
    let columnWidths = preserveId ? undefined : rules.widths?.();
    const part = (
      node: unknown,
      path: string,
      row: boolean,
      widths: Array<number | null>
    ): Descendant[] => {
      const slot = row ? 'tableRow' : 'tableCell';
      const next = `${path}.${key}`;
      return dispatchNode(
        s,
        node,
        path,
        (nodes, _raw, type) =>
          withDepth(s, path, type, () => walk(nodes, next)),
        (value, type) => {
          const list = value[key];
          const nested: readonly unknown[] = Array.isArray(list) ? list : [];
          const props = (row ? rules.row : rules.cell)(
            value,
            path,
            type,
            nested,
            widths
          );
          if (!props) {
            extra.push(...fallbackBlocks(s, type, path, walk(nested, next)));
            return [];
          }
          if (!row) {
            return [
              element(
                slot,
                path,
                type,
                props,
                walk(nested, next, 0, rules.inline?.(nested)),
                rules.cellKeys?.(value)
              ),
            ];
          }
          const cells = mapNodes(nested, next, (cell, at) =>
            part(cell, at, false, widths)
          );
          if (!columnWidths && widths.some((w) => w !== null)) {
            columnWidths = widths;
          }
          return [element(slot, path, type, props, cells)];
        },
        preserveId
          ? { defaultType: slot, requireChildrenArray: true, unknownType: slot }
          : undefined
      );
    };
    const rows = (nodes: readonly unknown[], path: string): Descendant[] =>
      mapNodes(nodes, path, (node, at) => {
        if (
          rules.wrap &&
          isRecord(node) &&
          Array.isArray(node.children) &&
          rules.wrap(node, at, typeof node.type === 'string' ? node.type : '')
        ) {
          return rows(node.children, `${at}.children`);
        }
        return part(node, at, true, []);
      });
    const body = rows(kids, cp);
    if (preserveId) columnWidths = rules.widths?.();
    return [
      emit(
        'table',
        preserveId ? { columnWidths, id: raw.id } : { columnWidths },
        body
      ),
      ...extra,
    ];
  });
}

export function importDialect(
  format: ExternalDocumentFormat,
  input: unknown,
  options: ImportExternalDocumentOptions | undefined,
  dialect: Dialect | Stream
): ImportExternalDocumentResult {
  let root = dialect.root(input);
  if (!root) {
    const diag = createDiagnostic(
      'unsupported-node',
      '$',
      format,
      'lossy',
      `Invalid ${format}`
    );
    return { diagnostics: [diag], ok: false };
  }

  const s: ImportState = {
    markMap: dialect.markMap,
    depth: 0,
    diagnostics: [],
    hasLossy: false,
    idCounters: new Map(),
    inlineNodes: new WeakSet(),
    maxDepth: Math.min(sanitizeLimit(options?.maxDepth, 64), MAX_SAFE_DEPTH),
    maxNodes: sanitizeLimit(options?.maxNodes, 50_000),
    nextId: 1,
    nodeCount: 0,
    options,
    urlCache: new Map(),
    usedIds: new Set(),
  };

  try {
    root = dialect.root(readInput(s, format, input)) ?? root;
    const schema = options?.schema;
    root.check?.(s, format);
    const nodes =
      'stream' in dialect
        ? dialect.stream(s, root.nodes, root.path)
        : readTree(s, dialect, root);
    const wrapped = wrapBareRootInlineRuns(s, nodes);
    const finalized = finalizeNodes(s, schema, wrapped, 'root', 0);
    const blocks = splitBlockAndInlineRuns(s, finalized);
    const doc: DocumentValue = {
      children: blocks.length > 0 ? blocks : [paragraphNode(s)],
    };

    if (schema) {
      try {
        schema.assertDocument(doc);
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Schema invalid';
        diagnose(s, 'schema-repair', '$', format, 'lossy', msg);
        return { diagnostics: s.diagnostics, ok: false };
      }
    }

    return options?.lossPolicy === 'reject' && s.hasLossy
      ? { diagnostics: s.diagnostics, ok: false }
      : { diagnostics: s.diagnostics, document: doc, ok: true };
  } catch (error) {
    if (error === LIMIT_ERROR) return { diagnostics: s.diagnostics, ok: false };

    throw error;
  }
}
export function collapsible(
  { s, p, t, kids, cp, childKey, walk, visit, emit }: Frame,
  spec: {
    checkPart: (child: Fields, path: string, type: string) => void;
    contentType: string;
    open: unknown;
    openPath: string;
    summaryType: string;
  }
): Descendant[] {
  const summary: Descendant[] = [];
  const body: Descendant[] = [];
  withDepth(s, p, t, () => {
    for (let i = 0; i < kids.length; i++) {
      const child = kids[i];
      const path = `${cp}[${i}]`;
      if (!isRecord(child)) {
        diagnose(s, 'unsupported-node', path, 'unknown');
        continue;
      }
      const { type } = child;
      if (type !== spec.summaryType && type !== spec.contentType) {
        body.push(...visit(child, path));
        continue;
      }
      spec.checkPart(child, path, type);
      const at = `${path}.${childKey}`;
      const nodes = readArray(s, child[childKey], at, type);
      if (type === spec.summaryType) summary.push(...walk(nodes, at, 0, true));
      else body.push(...walk(nodes, at));
    }
  });
  const open = readBool(s, spec.open, spec.openPath, t);
  return [
    emit('details', { open }, [
      element('summary', p, spec.summaryType, undefined, summary),
      ...body,
    ]),
  ];
}
