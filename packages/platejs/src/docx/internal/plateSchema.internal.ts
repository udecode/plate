import {
  type CompiledSchema,
  type Descendant,
  type DocumentValue,
  EditorSchemaValidationError,
  type ElementNode,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  type Point,
  type RootKey,
  selectionRoot,
  type TextNode,
} from '../../core';
import { nanoid } from '../../core/nanoid';
import type {
  CompiledEditorSchema,
  InternalEditorSchemaApi,
  SchemaRepairEntry,
} from './plateAdapter.internal';
import { defined } from './units';

const TABLE_SUBTYPES = new Set(['tableRow', 'tr', 'tableCell', 'td', 'th']);
const GRID_ROLES: Readonly<Record<string, 'cell' | 'grid' | 'row'>> = {
  table: 'grid',
  'table-cell': 'cell',
  'table-row': 'row',
  tableCell: 'cell',
  tableRow: 'row',
  td: 'cell',
  th: 'cell',
  tr: 'row',
};

const isRec = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

const readRoot = (
  doc: DocumentValue,
  root: RootKey
): readonly Descendant[] | undefined =>
  root === MAIN_ROOT_KEY
    ? doc.children
    : doc.roots && Object.hasOwn(doc.roots, root)
      ? doc.roots[root]
      : undefined;

const deriveDoc = <D extends DocumentValue>(
  base: D,
  patch: Partial<Pick<DocumentValue, 'children' | 'meta' | 'records' | 'roots'>>
): D => {
  const next: Record<string, unknown> = {
    children: patch.children ?? base.children,
  };
  for (const key of ['meta', 'records', 'roots'] as const) {
    const val = patch[key] !== undefined ? patch[key] : base[key];
    if (val !== undefined && Object.keys(val).length > 0) next[key] = val;
  }
  return next as D;
};

export const resolveDefaultBlockType = (compiled: CompiledSchema): string => {
  if (compiled.element('paragraph')) return 'paragraph';
  if (compiled.element('p')) return 'p';
  for (const [type] of compiled.nodes) {
    const b = compiled.getElementBehavior(type);
    if (!b.inline && !b.void) return type;
  }
  return 'paragraph';
};

type ChildIndexMap = Map<string, readonly number[]>;

const normalizeNodeTree = (
  nodes: readonly Descendant[],
  compiled: CompiledEditorSchema,
  opts: Readonly<{
    defaultBlockType: string;
    elementIds?: 'keep' | 'mint';
    forceMintIds?: boolean;
    root: RootKey;
  }>,
  repairs: SchemaRepairEntry[],
  childIndexMaps?: ChildIndexMap,
  oldParent: Path = [],
  newParent: Path = []
): Descendant[] => {
  const out: Descendant[] = [];
  const mint =
    opts.elementIds === 'mint' &&
    (compiled.hasNodeId === true || opts.forceMintIds === true);
  const makeDefault = (): ElementNode =>
    defined({
      children: [{ text: '' }],
      id: mint ? nanoid(10) : undefined,
      type: opts.defaultBlockType,
    });

  for (let i = 0; i < nodes.length; i += 1) {
    const raw = nodes[i];
    const oldPath = [...oldParent, i];
    const newPath = [...newParent, out.length];
    if (isTextNode(raw)) {
      const leaf: Record<string, unknown> = { ...raw };
      if (!compiled.hasAuthored) delete leaf.authored;
      for (const group of compiled.exclusiveMarkGroups ?? []) {
        const present = group.filter(
          (k) => leaf[k] !== undefined && leaf[k] !== false
        );
        for (let pi = 1; pi < present.length; pi += 1) {
          const dropped = present[pi];
          delete leaf[dropped];
          repairs.push({
            code: 'resolve-exclusive-property',
            impact: 'lossy',
            inputs: [{ path: newPath, property: dropped, root: opts.root }],
            message: `Resolved exclusive property "${dropped}" in favor of "${present[0]}".`,
            outputs: [{ path: newPath, property: present[0], root: opts.root }],
            owner: 'property',
          });
        }
      }
      out.push(leaf as TextNode);
      continue;
    }
    if (!isElementNode(raw)) continue;
    const behavior = compiled.getElementBehavior(raw.type);
    const next: Record<string, unknown> = { ...raw };
    if (!compiled.hasAuthored) delete next.authored;
    if (mint && (typeof next.id !== 'string' || next.id.length === 0)) {
      next.id = nanoid(10);
    }
    let children = normalizeNodeTree(
      Array.isArray(raw.children) ? raw.children : [],
      compiled,
      opts,
      repairs,
      childIndexMaps,
      oldPath,
      newPath
    );
    if (children.length === 0) {
      children =
        !behavior.void &&
        !behavior.inline &&
        compiled.element(raw.type) &&
        !compiled.allowsElementType(raw.type, 'text') &&
        compiled.allowsElementType(raw.type, opts.defaultBlockType)
          ? [makeDefault()]
          : [{ text: '' }];
    }
    if (
      !behavior.inline &&
      !behavior.void &&
      children.some(
        (c) => isElementNode(c) && compiled.getElementBehavior(c.type).inline
      )
    ) {
      const flanked: Descendant[] = [];
      const indexMap: number[] = [];
      const pushSpacer = (side: 'after' | 'before') => {
        const sp = [...newPath, flanked.length];
        repairs.push({
          code: 'insert-inline-spacer',
          impact: 'lossless',
          inputs: [{ path: sp, root: opts.root }],
          message: `Inserted empty text spacer ${side} inline element.`,
          outputs: [{ path: sp, root: opts.root }],
          owner: 'grammar',
        });
        flanked.push({ text: '' });
      };
      for (let ci = 0; ci < children.length; ci += 1) {
        const child = children[ci];
        if (
          isElementNode(child) &&
          compiled.getElementBehavior(child.type).inline
        ) {
          if (!flanked.length || !isTextNode(flanked.at(-1))) {
            pushSpacer('before');
          }
          indexMap.push(flanked.length);
          flanked.push(child);
          if (!children[ci + 1] || !isTextNode(children[ci + 1])) {
            pushSpacer('after');
          }
        } else {
          indexMap.push(flanked.length);
          flanked.push(child);
        }
      }
      childIndexMaps?.set(JSON.stringify(newPath), indexMap);
      children = flanked;
    }
    next.children = children;
    if (compiled.hasPropertyValidators) {
      compiled.validateNodeProps?.(next as ElementNode);
    }
    out.push(next as ElementNode);
  }
  if (oldParent.length === 0 && out.length === 0) out.push(makeDefault());
  return out;
};

const remapPath = (path: Path, maps: ChildIndexMap | undefined): Path => {
  if (!maps?.size) return path;
  const out: number[] = [];
  for (const idx of path) {
    const pm = maps.get(JSON.stringify(out));
    out.push(pm && idx < pm.length ? pm[idx] : idx);
  }
  return out;
};

const walkToLeaf = (
  list: readonly Descendant[],
  path: readonly number[]
): { leaf: TextNode; path: Path } | null => {
  if (list.length === 0) return null;
  if (path.length === 0) {
    for (let i = 0; i < list.length; i += 1) {
      const item = list[i];
      if (isTextNode(item)) return { leaf: item, path: [i] };
      if (isElementNode(item)) {
        const found = walkToLeaf(item.children, []);
        if (found) return { leaf: found.leaf, path: [i, ...found.path] };
      }
    }
    return null;
  }
  const idx = Math.max(0, Math.min(path[0], list.length - 1));
  const node = list[idx];
  if (isTextNode(node)) return { leaf: node, path: [idx] };
  if (isElementNode(node)) {
    const sub =
      walkToLeaf(node.children, path.slice(1)) ?? walkToLeaf(node.children, []);
    if (sub) return { leaf: sub.leaf, path: [idx, ...sub.path] };
  }
  return null;
};

export const createDetachedEditorSchema = (
  compiled: CompiledEditorSchema,
  _document?: DocumentValue
): InternalEditorSchemaApi => {
  const defaultBlockType = resolveDefaultBlockType(compiled);
  const typeOf = (n: Descendant | string) =>
    typeof n === 'string' ? n : isElementNode(n) ? n.type : null;

  const fitWithMaps = (
    document: DocumentValue,
    options?: Readonly<{
      elementIds?: 'keep' | 'mint';
      forceMintIds?: boolean;
    }>,
    trackMaps = false
  ) => {
    const repairs: SchemaRepairEntry[] = [];
    const mapsByRoot = trackMaps
      ? new Map<RootKey, ChildIndexMap>()
      : undefined;
    const fitNodes = (nodes: readonly Descendant[], root: RootKey) => {
      const rm = trackMaps ? new Map<string, readonly number[]>() : undefined;
      if (rm) mapsByRoot?.set(root, rm);
      return normalizeNodeTree(
        nodes,
        compiled,
        {
          defaultBlockType,
          elementIds: options?.elementIds,
          forceMintIds: options?.forceMintIds,
          root,
        },
        repairs,
        rm
      );
    };
    const roots = document.roots
      ? Object.fromEntries(
          Object.entries(document.roots).map(([k, v]) => [k, fitNodes(v, k)])
        )
      : undefined;
    return {
      document: deriveDoc(
        document,
        defined({ children: fitNodes(document.children, MAIN_ROOT_KEY), roots })
      ),
      mapsByRoot,
      repairs,
    };
  };

  const fitDocumentWithReport = (
    document: DocumentValue,
    options?: Readonly<{ elementIds?: 'keep' | 'mint'; forceMintIds?: boolean }>
  ) => {
    const { document: doc, repairs } = fitWithMaps(document, options, false);
    return { document: doc, repairs };
  };

  const fitDocumentAndMapPositions: InternalEditorSchemaApi['fitDocumentAndMapPositions'] =
    (document, options) => {
      const {
        document: fittedDoc,
        mapsByRoot,
        repairs,
      } = fitWithMaps(document, options, Boolean(options?.ranges?.length));
      const mapPt = (
        rootNodes: readonly Descendant[],
        root: RootKey,
        pt: Point
      ) => {
        if (pt.path.length === 0) return null;
        const res = walkToLeaf(
          rootNodes,
          remapPath(pt.path, mapsByRoot?.get(root))
        );
        return res
          ? defined({
              offset: Math.max(0, Math.min(pt.offset, res.leaf.text.length)),
              path: res.path,
              root: pt.root,
            })
          : null;
      };
      const ranges = (options?.ranges ?? []).map((r) => {
        const root = selectionRoot(r) ?? MAIN_ROOT_KEY;
        const rootNodes = readRoot(fittedDoc, root) ?? fittedDoc.children;
        const anchor = mapPt(rootNodes, root, r.anchor);
        const focus = mapPt(rootNodes, root, r.focus);
        return anchor && focus ? { anchor, focus } : null;
      });
      return { document: fittedDoc, ranges, repairs };
    };

  const assertDocument = (document: DocumentValue): void => {
    if (!document || !Array.isArray(document.children)) {
      throw new Error(
        'Invalid document: expected an object with a "children" array'
      );
    }
    const hasTable = compiled.element('table') !== undefined;
    const check = (nodes: readonly Descendant[]): void => {
      for (const node of nodes) {
        if (!isElementNode(node)) continue;
        const known = compiled.element(node.type) !== undefined;
        if (
          node.type !== 'paragraph' &&
          !known &&
          !(hasTable && TABLE_SUBTYPES.has(node.type))
        ) {
          throw new EditorSchemaValidationError(
            `Unknown element type "${node.type}"`
          );
        }
        if (
          compiled.hasPropertyValidators &&
          known &&
          compiled.validateNodeProps
        ) {
          let badKey: string | undefined;
          if (
            !compiled.validateNodeProps(node, (k) => {
              badKey = k;
            })
          ) {
            throw new EditorSchemaValidationError(
              badKey
                ? `Invalid node property "${badKey}" on element type "${node.type}"`
                : `Invalid node properties on element type "${node.type}"`
            );
          }
        }
        if (node.children.length > 0) check(node.children);
      }
    };
    check(document.children);
    for (const rootNodes of Object.values(document.roots ?? {})) {
      if (Array.isArray(rootNodes)) check(rootNodes);
    }
  };

  return {
    allowsElementType: (p, c) => compiled.allowsElementType(p, c),
    assertDocument,
    element: (type) => {
      const el = compiled.element(type);
      const role = GRID_ROLES[type];
      return !el && !role
        ? null
        : {
            ...el,
            behavior: compiled.getElementBehavior(type),
            ...(role ? { structure: { kind: 'grid', role } } : {}),
          };
    },
    fitDocument: <D extends DocumentValue>(doc: D): D =>
      fitDocumentWithReport(doc).document as D,
    fitDocumentAndMapPositions,
    fitDocumentWithReport,
    getElementBehavior: (t) => compiled.getElementBehavior(t),
    getElementContentRoots: (el) => {
      const t = typeOf(el);
      if (!t) return {};
      const rawRoots = compiled.getElementContentRoots(t);
      const slots = Array.isArray(rawRoots)
        ? (rawRoots as ReadonlyArray<{ key?: string; slot?: string }>)
            .map((s) => s.slot ?? s.key)
            .filter((k): k is string => typeof k === 'string')
        : isRec(rawRoots)
          ? Object.keys(rawRoots)
          : [];
      if (slots.length === 0) return {};
      const rec = isRec(el) ? el : undefined;
      const childRoots = isRec(rec?.childRoots) ? rec.childRoots : undefined;
      const out: Record<string, string> = {};
      for (const slot of slots) {
        const val =
          (childRoots && Object.hasOwn(childRoots, slot)
            ? childRoots[slot]
            : undefined) ??
          (rec && Object.hasOwn(rec, slot) ? rec[slot] : undefined);
        if (typeof val === 'string' && val.length > 0) out[slot] = val;
      }
      return out;
    },
    getProperty: (k) => compiled.property(k),
    getVocabulary: (...args) => compiled.getVocabulary(...args),
    identity: compiled.identity,
    isInline: (n) => {
      const t = typeOf(n);
      return t !== null && compiled.isInline(t);
    },
    isMarkableVoid: (n) => {
      const t = typeOf(n);
      return (
        t !== null &&
        (Boolean(compiled.markableVoidTypes?.has(t)) ||
          compiled.getElementBehavior(t).markableVoid === true)
      );
    },
    isObject: (n) => {
      const t = typeOf(n);
      return t !== null && compiled.isObject(t);
    },
    isVoid: (n) => {
      const t = typeOf(n);
      return t !== null && compiled.isVoid(t);
    },
    property: (k) => compiled.property(k),
  };
};
