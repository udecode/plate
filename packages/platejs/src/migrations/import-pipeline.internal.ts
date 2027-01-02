import type { EditorSchema } from '../core/schema';
import type { ElementNode, TextNode } from '../core/types';
import {
  type Descendant,
  type DocumentValue,
  isSafeObjectKey,
  isSchemaInline,
  isSchemaVoid,
  schemaAllowsElementType,
  schemaApplyNodeDefaults,
  schemaValidateNodes,
  toWellFormed,
} from './detached.internal';
import * as C from './import-core.internal';
import { dispatchNode } from './import-custom-mappers.internal';
import * as N from './import-normalize.internal';
import type {
  ExternalDocumentFormat,
  Fields,
  ImportExternalDocumentOptions,
  ImportExternalDocumentResult,
  ImportMetaTuple,
  ImportState,
} from './import-types.internal';

type S = ImportState;
type R = Fields;

const BLOCK_CONTAINER_RE = /^(?:blockquote|callout|tableCell)$/u;
const hasChildType = (nodes: readonly Descendant[], type: string) =>
  nodes.some((c) => C.isElementNode(c) && c.type === type);

const fallbackSummaryType = (
  s: S,
  lvl: unknown,
  p: string,
  t: string
): 'heading' | 'paragraph' => {
  C.fallback(s, p, t);
  const n = C.positive(lvl, true);
  return n !== undefined && n <= 6 ? 'heading' : 'paragraph';
};

const finalizeChildren = (
  s: S,
  schema: EditorSchema | undefined,
  type: string,
  children: readonly Descendant[],
  hasBlock: boolean,
  p: string,
  t: string
): Descendant[] => {
  if ((schema && isSchemaVoid(schema, type)) || N.VOID_ELEMENT_RE.test(type)) {
    return [{ text: '' }];
  }

  if (type === 'codeBlock') return [{ text: C.plainText(children, s) }];
  if (BLOCK_CONTAINER_RE.test(type)) {
    return hasBlock
      ? N.splitBlockAndInlineRuns(s, children)
      : [N.paragraphNode(s, N.normalizeInlineChildren(s, children))];
  }

  if (type === 'details') {
    const lead = C.isElementNode(children[0]) && children[0].type === 'summary';
    const out: Descendant[] = [
      lead
        ? children[0]
        : (C.diagnose(
            s,
            'schema-repair',
            p,
            t,
            'lossy',
            'Synthesized missing details summary'
          ),
          { children: [{ text: '' }], id: N.mintNodeId(s), type: 'summary' }),
    ];
    const body = children.slice(lead ? 1 : 0).map((c) => {
      if (!C.isElementNode(c) || c.type !== 'summary') return c;
      const nt = fallbackSummaryType(s, c.level, p, 'summary');
      const next: R = { ...c, type: nt };
      if (nt === 'paragraph') delete next.level;
      return next as unknown as ElementNode;
    });
    if (body.length) out.push(...N.splitBlockAndInlineRuns(s, body));
    return out;
  }
  if (type === 'tableRow') {
    return hasChildType(children, 'tableCell') ? [...children] : [];
  }

  if (type === 'table') {
    return hasChildType(children, 'tableRow')
      ? [...children]
      : [
          {
            children: [N.createEmptyTableCell(s)],
            id: N.mintNodeId(s),
            type: 'tableRow',
          },
        ];
  }

  return hasBlock ? [...children] : N.normalizeInlineChildren(s, children);
};

const finalizeNodes = (
  s: S,
  schema: EditorSchema | undefined,
  nodes: readonly unknown[],
  parentType: string,
  depth: number,
  fbPath = '$',
  fbType = 'node'
): Descendant[] => {
  if (depth > s.maxDepth + 4) C.throwLimitExceeded(s, fbPath, fbType);
  const out: Descendant[] = [];
  const allowedMarks = schema?.nodes.get(parentType)?.marks;

  for (const raw of nodes) {
    if (!C.isRecord(raw)) {
      C.diagnose(
        s,
        'custom-node',
        fbPath,
        fbType,
        'lossy',
        'Invalid child node'
      );
      continue;
    }
    const meta = (raw as Record<PropertyKey, unknown>)[C.IMPORT_META] as
      | ImportMetaTuple
      | undefined;
    const p = meta?.[0] ?? fbPath;
    const t = meta?.[1] ?? (typeof raw.type === 'string' ? raw.type : fbType);
    const isLeaf = C.isTextNode(raw);
    if (!isLeaf && !C.isElementNode(raw)) {
      C.diagnose(s, 'custom-node', p, t, 'lossy', 'Invalid child node');
      continue;
    }

    let type = isLeaf ? '' : raw.type;
    const wasCustomInline = !isLeaf && s.inlineNodes.has(raw);
    if (!isLeaf && type === 'summary' && parentType !== 'details') {
      type = fallbackSummaryType(s, raw.level, p, t);
    }

    const urlRole = Object.hasOwn(N.URL_ROLE_BY_TYPE, type)
      ? N.URL_ROLE_BY_TYPE[type]
      : undefined;
    const invalidForSchema =
      !isLeaf &&
      Boolean(
        schema &&
        ((schema.nodes.size > 0 && !schema.nodes.has(type)) ||
          !schemaAllowsElementType(schema, parentType, type))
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
    const { props, validUrl } = N.sanitizeNodeProps(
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
    if (type === 'mention' && C.nonEmpty(props.ref) === undefined) {
      const label = C.nonEmpty(props.label);
      if (label) {
        C.fallback(s, p, t);
        out.push({ text: label });
      } else C.unsupported(s, p, t);
      continue;
    }
    if (urlRole && !validUrl) {
      if (type === 'link') out.push(...children);
      else {
        const plain = C.plainText(children, s);
        const fb = plain || C.nonEmpty(props.alt) || C.nonEmpty(props.name);
        if (fb) {
          out.push(
            N.paragraphNode(
              s,
              plain ? N.normalizeInlineChildren(s, children) : [{ text: fb }],
              raw.id
            )
          );
        }
      }
      continue;
    }
    if (invalidForSchema && schema) {
      C.diagnose(s, 'schema-repair', p, type);
      if (C.INLINE_ELEMENT_RE.test(type) || isSchemaInline(schema, type)) {
        out.push(...children);
      } else {
        const plain = C.plainText(children, s);
        if (plain && schemaAllowsElementType(schema, parentType, 'paragraph')) {
          out.push(N.paragraphNode(s, [{ text: plain }], raw.id));
        }
      }
      continue;
    }

    if (type === 'heading' && !props.level) props.level = 1;
    const hasBlock = children.some((c) => C.isBlockElement(c, s));
    if (type === 'link' && hasBlock) {
      out.push(
        ...C.groupInlineRuns(
          s,
          children,
          (run) => {
            const norm = N.normalizeInlineChildren(s, run);
            return !C.plainText(norm, s) && !norm.some(C.isElementNode)
              ? undefined
              : { ...props, children: norm, id: N.mintNodeId(s), type: 'link' };
          },
          () =>
            C.diagnose(
              s,
              'dropped-property',
              `${p}.link`,
              'link',
              'lossy',
              'Dropped link wrapper around block element'
            )
        )
      );
      continue;
    }
    if ((type === 'paragraph' || type === 'heading') && hasBlock) {
      out.push(...N.splitBlockAndInlineRuns(s, children, type, props, raw.id));
      continue;
    }

    const finalKids = finalizeChildren(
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
      children:
        finalKids.length || type === 'tableRow' ? finalKids : [{ text: '' }],
      id: N.mintNodeId(s, raw.id),
      type,
    };
    if (schema) {
      for (const k of schema.invalid(schema, el as ElementNode)) {
        if (Object.hasOwn(el, k)) {
          delete el[k];
          C.diagnose(s, 'schema-repair', `${p}.${k}`, type);
        }
      }
      const def = schemaApplyNodeDefaults(schema, el as ElementNode);
      if (def !== el) {
        C.diagnose(s, 'schema-repair', p, type, 'lossless');
        el = { ...def };
      }
    }
    if (wasCustomInline) s.inlineNodes.add(el);
    out.push(el as unknown as ElementNode);
  }
  return out;
};

const readInput = (
  s: S,
  format: ExternalDocumentFormat,
  input: unknown
): unknown => {
  const active = new WeakSet<object>();
  const segs: Array<string | number> = [];
  const maxD = s.maxDepth * 4 + 16;
  const maxV = s.maxNodes * 8 + 64;
  let visited = 0;
  let isMalformed = false;
  const at = () =>
    segs.reduce<string>(
      (o, seg) =>
        o + (typeof seg === 'number' ? `[${seg}]` : `.${toWellFormed(seg)}`),
      '$'
    );
  const checkStr = (text: string) => {
    if (!isMalformed && toWellFormed(text) !== text) {
      isMalformed = true;
      C.diagnose(s, 'malformed-text', at(), format);
    }
  };
  const scan = (v: unknown, d: number): void => {
    if (typeof v === 'string') {
      checkStr(v);
      return;
    }
    if (!v || typeof v !== 'object') return;
    const list = Array.isArray(v);
    visited += 1;
    if (
      visited > maxV ||
      d > maxD ||
      active.has(v) ||
      (list && v.length > s.maxNodes)
    ) {
      C.throwLimitExceeded(s, at(), format);
    }
    active.add(v);
    if (list) {
      for (let i = 0; i < v.length; i += 1) {
        if (!Object.hasOwn(v, i)) continue;
        segs.push(i);
        scan(v[i], d + 1);
        segs.pop();
      }
    } else {
      for (const k of Object.keys(v)) {
        checkStr(k);
        segs.push(k);
        if (isSafeObjectKey(k)) scan((v as R)[k], d + 1);
        else C.warnUnsafeKey(s, at(), format, k);
        segs.pop();
      }
    }
    active.delete(v);
  };
  scan(input, 0);
  return isMalformed ? C.copyWellFormed(input, true) : input;
};

const sanitizeLimit = (raw: unknown, fb: number) =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? Math.floor(raw)
    : fb;

export type Walk = (
  nodes: unknown,
  path: string,
  indent?: number,
  inline?: boolean
) => Descendant[];
type Root = {
  check?: (s: ImportState, format: ExternalDocumentFormat) => void;
  nodes: unknown;
  path: string;
};
export type Frame = {
  childKey: Dialect['childKey'];
  children: (indent?: number, inline?: boolean) => Descendant[];
  cp: string;
  emit: (
    type: string,
    props?: Fields,
    children?: readonly unknown[],
    keys?: Readonly<Record<string, string>>
  ) => Descendant;
  indent: number;
  inline?: boolean;
  kids: readonly unknown[];
  kind: string;
  p: string;
  r: C.Props;
  raw: Fields;
  s: ImportState;
  t: string;
  visit: Walk;
  walk: Walk;
};
type Source = {
  markMap?: Readonly<Record<string, string>>;
  root: (input: unknown) => Root | undefined;
};
export type Dialect = Source & {
  childKey: 'children' | 'content';
  convert: (frame: Frame) => Descendant | Descendant[] | undefined;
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
  defaultType?: string;
  leaf?: (
    s: ImportState,
    input: unknown,
    p: string,
    inline?: boolean
  ) => Descendant[] | undefined;
  trimEmpty?: boolean;
  typeMap?: Readonly<Record<string, string>>;
};
type Stream = Source & {
  stream: (s: ImportState, nodes: unknown, path: string) => Descendant[];
};

function readTree(s: ImportState, dialect: Dialect, root: Root) {
  const { childKey, custom, defaultType, typeMap } = dialect;
  const walk: Walk = (nodes, path, indent, inline) =>
    C.mapNodes(nodes, path, (node, p) => visit(node, p, indent, inline));
  const visit: Walk = (node, p, depth, inline) => {
    const indent = depth ?? 0;
    const leaf = dialect.leaf?.(s, node, p, inline);
    if (leaf) return leaf;
    const cp = `${p}.${childKey}`;
    const descend = (
      nodes: readonly unknown[],
      t: string,
      d: number,
      ci?: boolean
    ) => C.withDepth(s, p, t, () => walk(nodes, cp, d, ci));
    return dispatchNode(
      s,
      node,
      p,
      (nodes, raw, t) =>
        custom
          ? C.withDepth(s, p, t, () =>
              custom(s, nodes, raw, p, t, walk, indent, inline)
            )
          : descend(nodes, t, indent, inline),
      (raw, t) => {
        const kids: readonly unknown[] = Array.isArray(raw[childKey])
          ? (raw[childKey] as unknown[])
          : [];
        const children = (d = 0, ci?: boolean) => descend(kids, t, d, ci);
        const out = dialect.convert({
          childKey,
          children,
          cp,
          emit: (type, props, nodes, keys) =>
            C.element(type, p, t, props, nodes, keys),
          indent,
          inline,
          kids,
          kind: typeMap && Object.hasOwn(typeMap, t) ? typeMap[t] : t,
          p,
          r: new C.Props(s, raw, p, t),
          raw,
          s,
          t,
          visit,
          walk,
        });
        if (out) return Array.isArray(out) ? out : [out];
        if (kids.length) {
          const inner = children(0, inline);
          if (!inline) return C.fallbackBlocks(s, t, p, inner);
          C.fallback(s, p, t);
          return inner;
        }
        if (
          childKey === 'content' &&
          typeof raw.text === 'string' &&
          raw.text
        ) {
          return C.fallbackBlocks(s, t, p, [{ text: raw.text }]);
        }

        C.unsupported(s, p, t);
        return [];
      },
      {
        defaultType,
        inlineContext: inline,
        requireChildrenArray: defaultType !== undefined,
      }
    );
  };
  const out = walk(root.nodes, root.path);
  return dialect.trimEmpty &&
    out.length === 1 &&
    C.isTextNode(out[0]) &&
    !out[0].text
    ? []
    : out;
}

export function codeText(
  { s, kids, cp, childKey }: Frame,
  fallback: string,
  decode: (part: C.Props) => string | undefined
) {
  return kids
    .map((node, i) => {
      const at = `${cp}[${i}]`;
      if (!C.isRecord(node)) {
        C.unsupported(s, at, 'unknown');
        return '';
      }
      const type = typeof node.type === 'string' ? node.type : fallback;
      C.countNode(s, at, type);
      const text = decode(new C.Props(s, node, at, type));
      if (text !== undefined) return text;
      C.fallback(s, at, type);
      return C.sourceText(node, childKey);
    })
    .join('');
}

export function listItems(
  list: C.Props,
  items: readonly unknown[],
  key: 'content' | 'children',
  convert: (nodes: readonly unknown[], path: string) => Descendant[],
  item: (reader: C.Props, childPath: string) => Descendant[],
  defaultType?: string
) {
  const { st: s, p } = list;
  return items.flatMap((raw, i) => {
    const at = `${p}.${key}[${i}]`;
    const path = `${at}.${key}`;
    return dispatchNode(
      s,
      raw,
      at,
      (nodes, _raw, t) => C.withDepth(s, at, t, () => convert(nodes, path)),
      (node, t) => item(new C.Props(s, node, at, t), path),
      defaultType
        ? { defaultType, requireChildrenArray: true, unknownType: defaultType }
        : undefined
    );
  });
}

type TablePart = (
  node: Fields,
  path: string,
  type: string,
  kids: readonly unknown[],
  widths: Array<number | null>
) => Fields | undefined;
type TableRules = {
  cell: TablePart;
  cellKeys?: (raw: Fields) => Record<string, string>;
  inline?: (nodes: readonly unknown[]) => boolean;
  preserveId?: boolean;
  row: TablePart;
  widths?: () => ReadonlyArray<number | null> | undefined;
  wrap?: (raw: Fields, p: string, t: string) => boolean;
};

export function importTable(
  { childKey: key, cp, emit, kids, p, raw, s, t, walk }: Frame,
  rules: TableRules
) {
  const { preserveId } = rules;
  const extra: Descendant[] = [];
  return C.withDepth(s, p, t, () => {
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
          C.withDepth(s, path, type, () => walk(nodes, next)),
        (value, type) => {
          const nested: readonly unknown[] = Array.isArray(value[key])
            ? (value[key] as unknown[])
            : [];
          const props = (row ? rules.row : rules.cell)(
            value,
            path,
            type,
            nested,
            widths
          );
          if (!props) {
            extra.push(...C.fallbackBlocks(s, type, path, walk(nested, next)));
            return [];
          }
          if (!row) {
            return [
              C.element(
                slot,
                path,
                type,
                props,
                walk(nested, next, 0, rules.inline?.(nested)),
                rules.cellKeys?.(value)
              ),
            ];
          }

          const cells =
            preserveId && nested.every((c) => C.isTextNode(c) && !c.text.trim())
              ? []
              : C.mapNodes(nested, next, (cell, at) =>
                  part(cell, at, false, widths)
                );
          if (!columnWidths && widths.some((w) => w !== null)) {
            columnWidths = widths;
          }
          return [C.element(slot, path, type, props, cells)];
        },
        preserveId
          ? { defaultType: slot, requireChildrenArray: true, unknownType: slot }
          : undefined
      );
    };
    const rows = (nodes: readonly unknown[], path: string): Descendant[] =>
      C.mapNodes(nodes, path, (node, at) =>
        rules.wrap &&
        C.isRecord(node) &&
        Array.isArray(node.children) &&
        rules.wrap(node, at, typeof node.type === 'string' ? node.type : '')
          ? rows(node.children, `${at}.children`)
          : part(node, at, true, [])
      );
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

export const importer =
  (format: ExternalDocumentFormat, dialect: Dialect | Stream) =>
  (
    input: unknown,
    options?: ImportExternalDocumentOptions
  ): ImportExternalDocumentResult => {
    let root = dialect.root(input);
    if (!root) {
      return {
        diagnostics: [
          C.createDiagnostic(
            'unsupported-node',
            '$',
            format,
            'lossy',
            `Invalid ${format}`
          ),
        ],
        ok: false,
      };
    }

    const s: ImportState = {
      depth: 0,
      diagnostics: [],
      hasLossy: false,
      idCounters: new Map(),
      inlineNodes: new WeakSet(),
      markMap: dialect.markMap,
      maxDepth: Math.min(sanitizeLimit(options?.maxDepth, 64), 512),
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
      const blocks = N.splitBlockAndInlineRuns(
        s,
        finalizeNodes(s, schema, N.wrapBareRootInlineRuns(s, nodes), 'root', 0)
      );
      const doc: DocumentValue = {
        children: blocks.length ? blocks : [N.paragraphNode(s)],
      };
      const schemaError = schema && schemaValidateNodes(schema, doc.children);
      if (schemaError) {
        C.diagnose(s, 'schema-repair', '$', format, 'lossy', schemaError);
        return { diagnostics: s.diagnostics, ok: false };
      }
      return options?.lossPolicy === 'reject' && s.hasLossy
        ? { diagnostics: s.diagnostics, ok: false }
        : { diagnostics: s.diagnostics, document: doc, ok: true };
    } catch (error) {
      if (error === C.LIMIT_ERROR) {
        return { diagnostics: s.diagnostics, ok: false };
      }

      throw error;
    }
  };

export function collapsible(
  { childKey, cp, emit, kids, p, s, t, visit, walk }: Frame,
  spec: {
    checkPart: (child: Fields, path: string, type: string) => void;
    contentType: string;
    open: unknown;
    openPath: string;
    summaryType: string;
  }
): Descendant {
  const summary: Descendant[] = [];
  const body: Descendant[] = [];
  C.withDepth(s, p, t, () => {
    kids.forEach((child, i) => {
      const path = `${cp}[${i}]`;
      if (!C.isRecord(child)) {
        C.unsupported(s, path, 'unknown');
        return;
      }
      const { type } = child;
      if (type !== spec.summaryType && type !== spec.contentType) {
        body.push(...visit(child, path));
        return;
      }
      spec.checkPart(child, path, type);
      const at = `${path}.${childKey}`;
      const nodes = C.readArray(s, child[childKey], at, type);
      if (type === spec.summaryType) summary.push(...walk(nodes, at, 0, true));
      else body.push(...walk(nodes, at));
    });
  });
  return emit('details', { open: C.readBool(s, spec.open, spec.openPath, t) }, [
    C.element('summary', p, spec.summaryType, undefined, summary),
    ...body,
  ]);
}
