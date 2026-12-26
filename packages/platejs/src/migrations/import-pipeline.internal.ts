import { isSafeObjectKey } from '../core/clone';
import type { CompiledSchema } from '../core/schema';
import type {
  Descendant,
  DocumentValue,
  ElementNode,
  TextNode,
} from '../core/types';
import {
  IMPORT_META,
  INLINE_ELEMENT_RE,
  LIMIT_ERROR,
  createDiagnostic,
  extractPlainText,
  groupInlineRuns,
  isBlockElement,
  isElementNode,
  isRecord,
  isTextNode,
  readNonEmptyString,
  readPositiveNumber,
  recordDiagnostic,
  throwLimitExceeded,
  warnUnsafeKey,
} from './import-core.internal';
import {
  URL_ROLE_BY_TYPE,
  VOID_ELEMENT_RE,
  createEmptyTableCell,
  createParagraphElement,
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
  UnknownRecord,
} from './import-types.internal';

type S = ImportState;
type R = UnknownRecord;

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
  recordDiagnostic(s, 'fallback-block', p, t);
  const n = readPositiveNumber(lvl, true);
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
  if (type === 'codeBlock') return [{ text: extractPlainText(children, s) }];
  if (BLOCK_CONTAINER_RE.test(type)) {
    return hasBlock
      ? splitBlockAndInlineRuns(s, children)
      : [createParagraphElement(s, normalizeInlineChildren(s, children))];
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
      recordDiagnostic(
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
  rawNodes: readonly unknown[],
  parentType: string,
  depth: number,
  fbPath = '$',
  fbType = 'node'
): Descendant[] => {
  if (depth > s.maxDepth + 4) throwLimitExceeded(s, fbPath, fbType);

  const out: Descendant[] = [];
  const allowedMarks = schema?.nodes.get(parentType)?.marks;

  for (const raw of rawNodes) {
    if (!isRecord(raw)) {
      recordDiagnostic(
        s,
        'custom-node',
        fbPath,
        fbType,
        'lossy',
        'Invalid child node'
      );
      continue;
    }
    const meta = (raw as Record<PropertyKey, unknown>)[IMPORT_META] as
      | ImportMetaTuple
      | undefined;
    const p = meta?.[0] ?? fbPath;
    const t = meta?.[1] ?? (typeof raw.type === 'string' ? raw.type : fbType);
    const isLeaf = isTextNode(raw);
    if (!isLeaf && !isElementNode(raw)) {
      recordDiagnostic(s, 'custom-node', p, t, 'lossy', 'Invalid child node');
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
    if (type === 'mention' && readNonEmptyString(props.ref) === undefined) {
      const label = readNonEmptyString(props.label);
      if (label) {
        recordDiagnostic(s, 'fallback-block', p, t);
        out.push({ text: label });
      } else {
        recordDiagnostic(s, 'unsupported-node', p, t);
      }
      continue;
    }
    if (urlRole && !validUrl) {
      if (type === 'link') {
        out.push(...children);
      } else {
        const plain = extractPlainText(children, s);
        const fb =
          plain ||
          readNonEmptyString(props.alt) ||
          readNonEmptyString(props.name);
        if (fb) {
          out.push(
            createParagraphElement(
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
      recordDiagnostic(s, 'schema-repair', p, type);
      if (INLINE_ELEMENT_RE.test(type) || schema.isInline(type)) {
        out.push(...children);
      } else {
        const plain = extractPlainText(children, s);
        if (plain && schema.allowsElementType(parentType, 'paragraph')) {
          out.push(createParagraphElement(s, [{ text: plain }], raw.id));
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
            if (!extractPlainText(norm, s) && !norm.some(isElementNode)) {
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
            recordDiagnostic(
              s,
              'dropped-property',
              `${p}.link`,
              'link',
              'lossy',
              msg
            )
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
        recordDiagnostic(s, 'schema-repair', `${p}.${k}`, type);
      });
      const def = schema.applyNodePropertyDefaults?.(el as ElementNode);
      if (def && def !== el) {
        recordDiagnostic(s, 'schema-repair', p, type, 'lossless');
        el = def;
      }
    }

    if (wasCustomInline) s.inlineNodes.add(el);
    out.push(el as unknown as ElementNode);
  }
  return out;
};

const scanInputGraph = (
  s: S,
  format: ExternalDocumentFormat,
  input: unknown
): void => {
  if (!input || typeof input !== 'object') return;
  const active = new WeakSet<object>();
  const stack: Array<[object, number, boolean, string]> = [
    [input, 0, false, '$'],
  ];
  for (let visited = 0; stack.length > 0;) {
    const frame = stack.pop();
    if (!frame) break;
    const [cur, depth, isExit, curPath] = frame;
    if (isExit) {
      active.delete(cur);
      continue;
    }
    visited += 1;
    if (
      depth > s.maxDepth * 4 + 16 ||
      active.has(cur) ||
      visited > s.maxNodes * 8 + 64 ||
      (Array.isArray(cur) && cur.length > s.maxNodes)
    ) {
      throwLimitExceeded(s, curPath, format);
    }
    active.add(cur);
    stack.push([cur, depth, true, curPath]);
    if (Array.isArray(cur)) {
      for (let i = cur.length - 1; i >= 0; i -= 1) {
        const c = cur[i];
        if (c && typeof c === 'object') {
          stack.push([c, depth + 1, false, `${curPath}[${i}]`]);
        }
      }
    } else {
      for (const key in cur) {
        if (!Object.hasOwn(cur, key)) continue;
        if (!isSafeObjectKey(key)) {
          warnUnsafeKey(s, `${curPath}.${key}`, format, key);
        } else {
          const c = (cur as R)[key];
          if (c && typeof c === 'object') {
            stack.push([c, depth + 1, false, `${curPath}.${key}`]);
          }
        }
      }
    }
  }
};

const sanitizeLimit = (raw: unknown, fallback: number): number =>
  typeof raw === 'number' && Number.isFinite(raw) && raw >= 0
    ? Math.floor(raw)
    : fallback;

export const runImportPipeline = (
  format: ExternalDocumentFormat,
  input: unknown,
  options: ImportExternalDocumentOptions | undefined,
  validEnvelope: boolean,
  convert: (state: ImportState) => readonly Descendant[]
): ImportExternalDocumentResult => {
  if (!validEnvelope) {
    const diag = createDiagnostic(
      'unsupported-node',
      '$',
      format,
      'lossy',
      `Invalid ${format}`
    );
    return { diagnostics: [diag], ok: false };
  }

  const state: ImportState = {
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
    scanInputGraph(state, format, input);
    const schema = options?.schema;
    const wrapped = wrapBareRootInlineRuns(state, convert(state));
    const finalized = finalizeNodes(state, schema, wrapped, 'root', 0);
    const blocks = splitBlockAndInlineRuns(state, finalized);
    const doc: DocumentValue = {
      children: blocks.length > 0 ? blocks : [createParagraphElement(state)],
    };

    if (schema) {
      try {
        schema.assertDocument(doc);
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Schema invalid';
        recordDiagnostic(state, 'schema-repair', '$', format, 'lossy', msg);
        return { diagnostics: state.diagnostics, ok: false };
      }
    }

    return options?.lossPolicy === 'reject' && state.hasLossy
      ? { diagnostics: state.diagnostics, ok: false }
      : { diagnostics: state.diagnostics, document: doc, ok: true };
  } catch (error) {
    if (error === LIMIT_ERROR) {
      return { diagnostics: state.diagnostics, ok: false };
    }
    throw error;
  }
};
