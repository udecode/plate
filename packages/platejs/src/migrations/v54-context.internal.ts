import type { ElementNode } from '../core';
import {
  type Descendant,
  type DocumentValue,
  isElementNode,
  isNodeSelection,
  isRange,
  findEdgeText,
  nodeAt,
  isTextNode,
  MAIN_ROOT_KEY,
  type NodeSelection,
  type Path,
  pathCompare,
  pathEquals,
  pathIsAncestor,
  type Point,
  type Range,
  rangeEquals,
  mapStable,
  rangeIsBackward,
  sameValue,
  type Selection,
  selectionNodes,
  selectionRoot as plateSelectionRoot,
} from './detached.internal';
import type {
  DocumentMigrationContext,
  DocumentMigrationTarget,
} from './document-migrations';
import { deriveDocumentValue, type Value } from './envelope.internal';
import type { MigrationSchema, PropertyRule } from './schema-plugins.internal';

export const V53_VOID_ELEMENT_TYPES = new Set(
  'audio code_drawing date emoji_input equation excalidraw file footnote footnoteInput footnoteReference hr img inline_equation media_embed mention mention_input placeholder slash_input tag toc video'.split(
    ' '
  )
);
export const V53_RETIRED_TEXT_MARKS = ['ai', 'rawHtml'];
export const aliases = {
  a: 'link',
  'code-block': 'codeBlock',
  code_block: 'codeBlock',
  code_drawing: 'codeBlock',
  code_line: 'codeLine',
  column_group: 'columnGroup',
  footnote: 'footnote',
  footnote_definition: 'footnoteDefinition',
  footnoteReference: 'footnote',
  h1: 'heading',
  h2: 'heading',
  h3: 'heading',
  h4: 'heading',
  h5: 'heading',
  h6: 'heading',
  hr: 'horizontalRule',
  img: 'image',
  inline_equation: 'inlineEquation',
  media_embed: 'mediaEmbed',
  p: 'paragraph',
  'table-cell': 'tableCell',
  'table-header': 'tableCell',
  'table-row': 'tableRow',
  table_cell: 'tableCell',
  table_header_cell: 'tableCell',
  table_row: 'tableRow',
  tableCellHeader: 'tableCell',
  tableHeader: 'tableCell',
  tableHeaderCell: 'tableCell',
  td: 'tableCell',
  th: 'tableCell',
  tr: 'tableRow',
} as const;
/** The aliases of a cell that say it is a header. */
export const HEADER_CELL_TYPES = new Set([
  'table-header',
  'table_header_cell',
  'tableCellHeader',
  'tableHeader',
  'tableHeaderCell',
  'th',
]);
/** The block that held list items, or was one. A list is flat now, so it has no type to take. */
export const OLD_LIST_TYPE = 'list';
export const unchanged = [
  'aiChat',
  'audio',
  'blockquote',
  'callout',
  'column',
  'date',
  'equation',
  'excalidraw',
  'file',
  'footnoteDefinition',
  'mention',
  'table',
  'tag',
  'toc',
  'toggle',
  'video',
] as const;

type V53ElementOwner =
  | (typeof aliases)[keyof typeof aliases]
  | (typeof unchanged)[number];
const migrationSchemas = new WeakMap<object, MigrationSchema>();

export const registerMigrationBindings = (
  target: object,
  schema: MigrationSchema
) => {
  migrationSchemas.set(target, schema);
};
export const getMigrationSchema = (
  target: object
): MigrationSchema | undefined => migrationSchemas.get(target);

export const requireSchema = (target: object) => {
  const schema = migrationSchemas.get(target);
  if (!schema) {
    throw new Error(
      'A document migration requires the migration target from defineDocumentMigrations.'
    );
  }

  return schema;
};

export const isDeclaredMigrationTextProperty = (target: object, key: string) =>
  requireSchema(target).declaresText(key);

const retiredOwners = new Set([
  'aiChat',
  'codeLine',
  'excalidraw',
  'tag',
  'toggle',
]);
const MEDIA_OWNERS = [
  'audio',
  'file',
  'image',
  'mediaEmbed',
  'video',
] as const satisfies readonly V53ElementOwner[];

export const builtinsFor = (target: DocumentMigrationTarget) => {
  const binding = (family: string) =>
    requireSchema(target).modelBindings.get(family);
  const typeOf = (family: string) => binding(family)?.elementType ?? undefined;
  const propIds = (family: string) => new Set(binding(family)?.propertyIds);
  const elementType = (owner: V53ElementOwner) =>
    retiredOwners.has(owner) ? undefined : typeOf(owner);
  const elementTypes = (owners: readonly V53ElementOwner[]) =>
    new Set(
      owners.map(elementType).filter((t): t is string => t !== undefined)
    );
  return {
    board: {
      arrow: typeOf('boardArrow'),
      board: typeOf('board'),
      frame: typeOf('boardFrame'),
      geo: typeOf('boardGeo'),
      image: typeOf('boardImage'),
      stroke: typeOf('boardStroke'),
      text: typeOf('boardText'),
    },
    declared: {
      indent: propIds('indent'),
      lineHeight: propIds('lineHeight'),
      list: propIds('list'),
      textAlign: propIds('textAlign'),
    },
    detailsSummaryType: typeOf('detailsSummary'),
    detailsType: typeOf('details'),
    elementType,
    equationTypes: elementTypes(['equation', 'inlineEquation']),
    mediaTypes: elementTypes(MEDIA_OWNERS),
    scriptKey: binding('script')?.propertyKey ?? undefined,
  };
};

export type NodeContext = Readonly<{
  ancestors: readonly string[];
  root: string | null;
}>;

export const propertyOwnership = (target: DocumentMigrationTarget) => {
  const prop = (
    type: string,
    key: string,
    ctx: NodeContext,
    placement: 'element' | 'text'
  ): PropertyRule | null =>
    target.schema.property({
      ancestors: ctx.ancestors,
      key,
      placement,
      root: ctx.root,
      type,
    });
  return {
    declares: (
      declared: ReadonlySet<string>,
      type: string,
      key: string,
      ctx: NodeContext
    ) => {
      const p = prop(type, key, ctx, 'element');
      return p !== null && declared.has(p.id);
    },
    ownsProperty: (type: string, key: string, ctx: NodeContext) =>
      prop(type, key, ctx, 'element') !== null,
    ownsTextProperty: (parentType: string, key: string, ctx: NodeContext) =>
      prop(parentType, key, ctx, 'text') !== null,
    renameElementProperty: (
      element: ElementNode,
      from: string,
      to: string,
      location: string,
      ctx: NodeContext
    ): ElementNode => {
      if (
        !Object.hasOwn(element, from) ||
        prop(element.type, from, ctx, 'element') !== null
      ) {
        return element;
      }

      if (Object.hasOwn(element, to)) {
        // Table commands of the beta wrote both names.
        if (sameValue(Reflect.get(element, from), Reflect.get(element, to))) {
          return withoutKeys(element, [from]);
        }
        throw new Error(
          `Plate v53 migration collision at ${location}: properties "${from}" and "${to}" are both present.`
        );
      }

      const next: Record<string, unknown> = { ...element };
      next[to] = next[from];
      delete next[from];
      return next as ElementNode;
    },
  };
};

export type PropertyOwnership = ReturnType<typeof propertyOwnership>;
export type PointEdge = 'caret' | 'end' | 'start';
export type ReplacementPoint = Readonly<{ offset: number; path: Path }>;
export interface Receipt {
  mapRange: (range: Range) => Range | null;
  mapSelection: (selection: Selection) => Selection | null;
}

export type StageResult = Readonly<{
  document: DocumentValue;
  receipt?: Receipt;
}>;
export type StageInput = Pick<DocumentMigrationContext, 'document' | 'target'>;

export function v54Fail(msg: string): never {
  throw new Error(`Plate v54 migration ${msg}`);
}
export const pathKey = (root: string, path: readonly number[]) =>
  `${root}:${path.join('.')}`;
export const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
export const positiveSpan = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 1;
export const hasText = (v: unknown): v is string =>
  typeof v === 'string' && v.trim().length > 0;
export const describeValue = (v: unknown): string =>
  typeof v === 'string' ? v : (JSON.stringify(v) ?? 'unknown');

export const withoutKeys = <T extends Readonly<Record<string, unknown>>>(
  obj: T,
  keys: readonly string[]
): T => {
  if (!keys.some((k) => Object.hasOwn(obj, k))) return obj;
  const next: Record<string, unknown> = { ...obj };
  for (const k of keys) delete next[k];
  return next as T;
};

export const forEachDocumentRoot = (
  doc: DocumentValue,
  visit: (children: Value, root: string) => void
): void => {
  visit(doc.children, MAIN_ROOT_KEY);
  for (const [root, children] of Object.entries(doc.roots ?? {})) {
    visit(children, root);
  }
};

export function ancestorAt<T>(
  map: ReadonlyMap<string, T>,
  root: string,
  path: Path,
  includeSelf = false
) {
  for (let i = 1; i < path.length + Number(includeSelf); i++) {
    const found = map.get(pathKey(root, path.slice(0, i)));
    if (found !== undefined) return found;
  }
  return undefined;
}

export const mappedPath = (
  targets: ReadonlyMap<string, Path | null>,
  root: string,
  source: Path
): Path | null => {
  const key = pathKey(root, source);
  return targets.has(key) ? (targets.get(key) ?? null) : source;
};

export const edgeTextPoint = (
  children: readonly Descendant[],
  parentPath: Path,
  edge: 'first' | 'last'
): ReplacementPoint => {
  const path = [...parentPath];
  let cur = children;
  while (cur.length > 0) {
    const idx = edge === 'first' ? 0 : cur.length - 1;
    const node = cur[idx];
    path.push(idx);
    if (isTextNode(node)) {
      return { offset: edge === 'first' ? 0 : node.text.length, path };
    }

    if (!isElementNode(node)) break;
    cur = node.children;
  }
  return { offset: 0, path };
};

export const adjacentTextPoint = (
  rootChildren: readonly Descendant[],
  parentPath: readonly number[],
  index: number,
  direction: 'backward' | 'forward'
): ReplacementPoint | null => {
  let curParent = parentPath;
  let curIndex = index;
  const back = direction === 'backward';
  for (;;) {
    const parent = nodeAt(rootChildren, curParent);
    const siblings =
      curParent.length === 0
        ? rootChildren
        : isElementNode(parent)
          ? parent.children
          : [];
    const found = findEdgeText(
      siblings,
      curParent,
      back,
      back ? curIndex - 1 : curIndex
    );
    if (found) return found;
    const parentIdx = curParent.at(-1);
    if (parentIdx === undefined) return null;
    curParent = curParent.slice(0, -1);
    curIndex = back ? parentIdx : parentIdx + 1;
  }
};

export const mapDocumentRoots = (
  doc: DocumentValue,
  migrateRoot: (children: Value, root: string) => Value
): DocumentValue => {
  const children = migrateRoot(doc.children, MAIN_ROOT_KEY);
  let { roots } = doc;
  if (roots) {
    let changed = false;
    const next = Object.fromEntries(
      Object.entries(roots).map(([r, rc]) => {
        const m = migrateRoot(rc, r);
        if (m !== rc) changed = true;
        return [r, m];
      })
    );
    if (changed) roots = next;
  }
  return children === doc.children && roots === doc.roots
    ? doc
    : deriveDocumentValue(doc, { children, ...(roots ? { roots } : {}) });
};

const mapNodeSelection = (
  sel: NodeSelection,
  resolvePath: (root: string, path: Path) => Path | null
): Selection | null => {
  const selRoot = plateSelectionRoot(sel);
  const root = selRoot ?? MAIN_ROOT_KEY;
  const entries = sel.paths.map((source) => ({
    mapped: resolvePath(root, source),
    source,
  }));
  const paths = entries.flatMap(({ mapped }) => (mapped ? [[...mapped]] : []));
  if (!paths.length) return null;
  const rootOpts = selRoot === undefined ? ({} as const) : { root: selRoot };
  const canonical = selectionNodes(paths, {
    mode: 'block',
    ...rootOpts,
  });
  const aSrc = sel.anchorPath ?? sel.paths[0];
  const fSrc = sel.focusPath ?? sel.paths.at(-1) ?? aSrc;
  const back = pathCompare(aSrc, fSrc) > 0;
  const first = canonical.paths[0];
  const last = canonical.paths.at(-1) ?? first;
  const endOf = (src: Path, fb: Path) => {
    const m = entries.find((e) => pathEquals(e.source, src))?.mapped;
    return (
      (m &&
        canonical.paths.find(
          (p) => pathEquals(p, m) || pathIsAncestor(p, m)
        )) ||
      fb
    );
  };
  return {
    ...(sel.anchorPath !== undefined || sel.focusPath !== undefined
      ? {
          anchorPath: endOf(aSrc, back ? last : first),
          focusPath: endOf(fSrc, back ? first : last),
        }
      : {}),
    kind: 'node',
    ...(sel.mode !== undefined ? { mode: sel.mode } : {}),
    paths: canonical.paths,
    ...rootOpts,
  };
};

export const receipt = (
  mapPoint: (point: Point, edge: PointEdge) => Point | null,
  resolveNodePath?: (root: string, path: Path) => Path | null
): Receipt => ({
  mapRange: (range: Range) => {
    const back = rangeIsBackward(range);
    const anchor = mapPoint(range.anchor, back ? 'end' : 'start');
    const focus = mapPoint(range.focus, back ? 'start' : 'end');
    return anchor && focus ? { anchor, focus } : null;
  },
  mapSelection: (sel) => {
    if (!sel) return sel;
    if (isRange(sel)) {
      const anchor = mapPoint(sel.anchor, 'caret');
      const focus = mapPoint(sel.focus, 'caret');
      if (!anchor || !focus) return null;
      return rangeEquals(sel, { anchor, focus })
        ? sel
        : { ...sel, anchor, focus };
    }
    return resolveNodePath && isNodeSelection(sel)
      ? mapNodeSelection(sel, resolveNodePath)
      : sel;
  },
});

type Replacement = Readonly<{
  first: ReplacementPoint;
  last: ReplacementPoint;
  caret?: ReplacementPoint;
}>;

export function stagePositions() {
  const leafTargets = new Map<string, Path>();
  const elTargets = new Map<string, Path | null>();
  const replacements = new Map<string, Replacement>();
  function finish(document: DocumentValue, mapNodes = false): StageResult {
    if (!leafTargets.size && !elTargets.size && !replacements.size) {
      return { document };
    }
    const mapPoint = (pt: Point, edge: PointEdge) => {
      const root = pt.root ?? MAIN_ROOT_KEY;
      const rep = ancestorAt(replacements, root, pt.path, mapNodes);
      if (rep) {
        const at =
          edge === 'start'
            ? rep.last
            : edge === 'caret' && rep.caret
              ? rep.caret
              : rep.first;
        return { ...pt, offset: at.offset, path: [...at.path] };
      }
      const path = leafTargets.get(pathKey(root, pt.path));
      return path ? { ...pt, path: [...path] } : pt;
    };
    return {
      document,
      receipt: receipt(
        mapPoint,
        mapNodes ? (r, p) => mappedPath(elTargets, r, p) : undefined
      ),
    };
  }
  return { leafTargets, elTargets, replacements, finish };
}

export const mapElements = (
  doc: DocumentValue,
  visit: (
    node: ElementNode,
    path: Path,
    root: string,
    ancestors: readonly string[]
  ) => ElementNode | undefined
) => {
  const walk = (
    nodes: Value,
    parent: Path,
    root: string,
    ancestors: readonly string[]
  ): Value =>
    mapStable(nodes, (node, i) => {
      if (!isElementNode(node)) return node;
      const path = [...parent, i];
      let res = visit(node, path, root, ancestors);
      if (!res) {
        const children = walk(node.children, path, root, [
          node.type,
          ...ancestors,
        ]);
        res = children === node.children ? node : { ...node, children };
      }
      return res;
    });
  return mapDocumentRoots(doc, (nodes, root) => walk(nodes, [], root, []));
};
