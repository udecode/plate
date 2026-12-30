import type { ElementNode } from '../core';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type Path,
  pathEquals,
  type Point,
} from './detached.internal';
import type { Value } from './envelope.internal';
import { parseLegacyDateValue } from './schema-plugins.internal';
import {
  builtinsFor,
  forEachDocumentRoot,
  hasText,
  isRecord,
  mapDocumentRoots,
  mapStage,
  mappedPath,
  pathKey,
  propertyOwnership,
  v54Fail,
  withoutKeys,
  type NodeContext,
  type PointEdge,
  type PropertyOwnership,
  type ReplacementPoint,
  type StageInput,
  type StageResult,
} from './v54-context.internal';

const BORDER_DIRS = new Set(['bottom', 'left', 'right', 'top']);
const COL_WIDTH_RE = /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))%?$/;
const TEXT_ALIGNS = new Set([
  'center',
  'end',
  'justify',
  'left',
  'right',
  'start',
]);
const LINE_HEIGHT_RE =
  /^([+-]?(?:\d+(?:\.\d*)?|\.\d+))(?:e([+-]?\d+))?(%|em)?$/i;
const DETAILS_STYLE_PROPS = new Set([
  'checked',
  'indent',
  'listRestart',
  'listStart',
  'listStyle',
  'listType',
]);
type ClampMode = 'pos-fin' | 'pos-safe' | 'pos-trunc' | 'trunc';

const parseColWidth = (v: unknown): number | undefined => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const m = COL_WIDTH_RE.exec(v.trim());
  const n = m ? Number(m[1]) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const normColGroup = (
  el: ElementNode,
  colType: string | undefined,
  loc: string
): ElementNode => {
  let next = el;
  const layout = Reflect.get(next, 'layout');
  if (colType) {
    const isCol = (c: Descendant): c is ElementNode =>
      isElementNode(c) && c.type === colType;
    const colCount = next.children.filter(isCol).length;
    const hasLegacy =
      Array.isArray(layout) ||
      next.children.some((c) => isCol(c) && typeof c.width === 'string');
    const fb = hasLegacy ? 100 / Math.max(colCount, 1) : 1;
    const widths = next.children.map((c, i) => {
      if (!isCol(c)) return undefined;
      const rl: unknown = Array.isArray(layout) ? layout[i] : undefined;
      const lw =
        typeof rl === 'number' && Number.isFinite(rl) && rl > 0
          ? rl
          : undefined;
      const cw = parseColWidth(c.width);
      if (cw !== undefined && lw !== undefined && Math.abs(cw - lw) > 1e-6) {
        const widthDesc =
          typeof c.width === 'string' || typeof c.width === 'number'
            ? String(c.width)
            : JSON.stringify(c.width);
        v54Fail(
          `collision at ${loc}.children.${i}: layout width "${lw}%" conflicts with property "width" value "${widthDesc}".`
        );
      }
      return cw ?? lw ?? fb;
    });
    const nums = widths.filter((v): v is number => v !== undefined);
    const allEq =
      nums.length > 0 && nums.every((v) => Math.abs(v - nums[0]) < 1e-6);
    const kids = next.children.map((c, i) => {
      if (!isCol(c)) return c;
      const r = widths[i] ?? 1;
      const tw = allEq || Math.abs(r - 1) < 1e-9 ? undefined : r;
      return tw === undefined
        ? withoutKeys(c, ['width'])
        : c.width === tw
          ? c
          : { ...c, width: tw };
    });
    if (kids.some((c, i) => c !== next.children[i])) {
      next = { ...next, children: kids };
    }
  }
  return withoutKeys(next, ['layout']);
};

const normBorders = (el: ElementNode): ElementNode => {
  if (!Object.hasOwn(el, 'borders')) return el;
  const borders = Reflect.get(el, 'borders');
  if (!isRecord(borders)) return withoutKeys(el, ['borders']);
  let changed = false;
  const out = Object.fromEntries(
    Object.entries(borders).flatMap(([dir, b]) => {
      if (!BORDER_DIRS.has(dir) || !isRecord(b)) return ((changed = true), []);
      const nb: Record<string, unknown> = {};
      if (typeof b.color === 'string') nb.color = b.color;
      if (typeof b.style === 'string') nb.style = b.style;
      if (typeof b.width === 'number' && Number.isFinite(b.width)) {
        nb.width = Math.max(0, b.width);
      }
      if (
        Object.keys(b).length !== Object.keys(nb).length ||
        Object.entries(nb).some(([k, v]) => !Object.is(b[k], v))
      ) {
        changed = true;
      }
      return [[dir, nb]];
    })
  );
  return changed ? ({ ...el, borders: out } as ElementNode) : el;
};

const migrateLineHeight = (v: unknown) => {
  if (typeof v === 'number') return Number.isFinite(v) && v > 0 ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const m = LINE_HEIGHT_RE.exec(v.trim());
  if (!m) return undefined;
  const n = Number(`${m[1]}e${Number(m[2] ?? '0') - (m[3] === '%' ? 2 : 0)}`);
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const clampNum = (
  el: ElementNode,
  key: string,
  mode: ClampMode
): ElementNode => {
  if (!Object.hasOwn(el, key)) return el;
  const raw = Reflect.get(el, key);
  if (mode === 'pos-fin') {
    return typeof raw === 'number' && Number.isFinite(raw) && raw > 0
      ? el
      : withoutKeys(el, [key]);
  }
  if (mode === 'pos-safe') {
    return typeof raw === 'number' && Number.isSafeInteger(raw) && raw > 0
      ? el
      : withoutKeys(el, [key]);
  }
  const v =
    typeof raw === 'number' &&
    Number.isFinite(raw) &&
    Number.isSafeInteger(Math.trunc(raw))
      ? Math.trunc(raw)
      : undefined;
  return v === undefined || (mode === 'pos-trunc' && v <= 0)
    ? withoutKeys(el, [key])
    : v === raw
      ? el
      : { ...el, [key]: v };
};

const readPositiveInt = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 1;

const normalizeTableRows = (
  rows: readonly Descendant[],
  rowType: string,
  cellType: string,
  paragraphType: string | undefined
): readonly Descendant[] => {
  const isCell = (c: Descendant): c is ElementNode =>
    isElementNode(c) && c.type === cellType;
  const isCovered = (rowIndex: number) =>
    rows
      .slice(0, rowIndex)
      .some(
        (prev, prevIndex) =>
          isElementNode(prev) &&
          prev.type === rowType &&
          prev.children.some(
            (cell) =>
              isCell(cell) &&
              prevIndex + readPositiveInt(cell.rowSpan) > rowIndex
          )
      );

  let changed = false;
  const next: Descendant[] = [];
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i];
    if (
      !isElementNode(row) ||
      row.type !== rowType ||
      row.children.every(isCell)
    ) {
      next.push(row);
      continue;
    }
    if (row.children.some(isCell)) {
      changed = true;
      const repairedCells: Descendant[] = [];
      for (const child of row.children) {
        if (isCell(child)) {
          repairedCells.push(child);
        } else if (isTextNode(child)) {
          if (child.text.trim()) {
            const inner = paragraphType
              ? [{ children: [child], type: paragraphType }]
              : [child];
            repairedCells.push({ children: inner, type: cellType });
          }
        } else {
          repairedCells.push({ children: [child], type: cellType });
        }
      }
      next.push({ ...row, children: repairedCells });
      continue;
    }
    const isBlankTextOnly =
      row.children.length > 0 &&
      row.children.every((c) => isTextNode(c) && !c.text.trim());
    if (isBlankTextOnly) {
      changed = true;
      if (isCovered(i)) next.push({ ...row, children: [] });
      continue;
    }
    if (row.children.length > 0) {
      changed = true;
      const cellChildren =
        row.children.every(isTextNode) && paragraphType
          ? [{ children: row.children, type: paragraphType }]
          : row.children;
      next.push({
        ...row,
        children: [{ children: cellChildren, type: cellType }],
      });
      continue;
    }
    next.push(row);
  }
  if (!changed) return rows;
  return next.length > 0 ? next : [{ children: [], type: rowType }];
};

const createNormalizer = (
  allocFootnoteRef: (loc: string) => string,
  builtIns: ReturnType<typeof builtinsFor>,
  ownership: PropertyOwnership
) => {
  const { declared, elementType, equationTypes, mediaTypes } = builtIns;
  const { declares, ownsProperty } = ownership;
  const dateType = elementType('date');
  const mentionType = elementType('mention');
  const fnDefType = elementType('footnoteDefinition');
  const fnRefType = elementType('footnote');
  const colGroupType = elementType('columnGroup');
  const colType = elementType('column');
  const fileType = elementType('file');
  const imageType = elementType('image');
  const tableType = elementType('table');
  const rowType = elementType('tableRow');
  const cellType = elementType('tableCell');
  const paragraphType = elementType('paragraph');
  const typeClamps: ReadonlyArray<
    readonly [string | undefined, string, ClampMode]
  > = [
    [imageType, 'naturalHeight', 'pos-trunc'],
    [imageType, 'naturalWidth', 'pos-trunc'],
    [cellType, 'colSpan', 'pos-safe'],
    [cellType, 'rowSpan', 'pos-safe'],
    [rowType, 'height', 'pos-fin'],
  ];

  return (input: ElementNode, loc: string, ctx: NodeContext): Descendant => {
    let el: ElementNode = input;
    const drop = (...keys: string[]) => {
      el = withoutKeys(el, keys);
    };
    const setProp = (key: string, val: unknown, src: string) => {
      if (Object.hasOwn(el, key)) {
        if (!Object.is(Reflect.get(el, key), val)) {
          v54Fail(
            `collision at ${loc}: ${src} conflicts with property "${key}".`
          );
        }
        return;
      }
      el = { ...el, [key]: val } as ElementNode;
    };

    if (dateType && el.type === dateType) {
      const rawDate = hasText(Reflect.get(el, 'rawDate'))
        ? (Reflect.get(el, 'rawDate') as string)
        : undefined;
      const date = hasText(Reflect.get(el, 'date'))
        ? (Reflect.get(el, 'date') as string)
        : undefined;
      if (rawDate !== undefined && date !== undefined && rawDate !== date) {
        v54Fail(
          `collision at ${loc}: properties "rawDate" and "date" conflict.`
        );
      }
      const leg =
        rawDate ??
        (date === undefined ? undefined : (parseLegacyDateValue(date) ?? date));
      const ex = Reflect.get(el, 'value');
      if (!(leg ?? (hasText(ex) ? ex : undefined))) return { text: '' };
      if (Object.hasOwn(el, 'value') && (!hasText(ex) || ex === date)) {
        drop('value');
      }
      if (leg !== undefined) setProp('value', leg, '`date` / `rawDate`');
      drop('date', 'rawDate');
    }

    if (mentionType && el.type === mentionType) {
      const rk = Reflect.get(el, 'key');
      const lk = hasText(rk)
        ? rk
        : typeof rk === 'number' && Number.isFinite(rk)
          ? String(rk)
          : undefined;
      const lv = hasText(Reflect.get(el, 'value'))
        ? (Reflect.get(el, 'value') as string)
        : undefined;
      const exL = hasText(Reflect.get(el, 'label'))
        ? (Reflect.get(el, 'label') as string)
        : undefined;
      const exR = hasText(Reflect.get(el, 'ref'))
        ? (Reflect.get(el, 'ref') as string)
        : undefined;
      const legRef =
        exR !== undefined && lk === undefined ? undefined : (lk ?? lv);
      if (
        (Object.hasOwn(el, 'key') && lk === undefined && exR === undefined) ||
        !(legRef ?? exR)
      ) {
        return { text: `@${exL ?? lv ?? ''}` };
      }
      if (Object.hasOwn(el, 'ref') && exR === undefined) drop('ref');
      if (legRef !== undefined) setProp('ref', legRef, '`key` / `value`');
      const legLbl =
        (lk !== undefined || exR !== undefined) &&
        lv !== undefined &&
        lv !== (legRef ?? exR)
          ? lv
          : undefined;
      if (Object.hasOwn(el, 'label') && exL === undefined) drop('label');
      if (legLbl !== undefined) setProp('label', legLbl, '`value`');
      drop('key', 'value');
    }

    if (
      (fnDefType && el.type === fnDefType) ||
      (fnRefType && el.type === fnRefType)
    ) {
      const leg = hasText(Reflect.get(el, 'identifier'))
        ? (Reflect.get(el, 'identifier') as string)
        : undefined;
      const ex = hasText(Reflect.get(el, 'ref'))
        ? (Reflect.get(el, 'ref') as string)
        : undefined;
      if (Object.hasOwn(el, 'ref') && ex === undefined) drop('ref');
      if (leg !== undefined) setProp('ref', leg, '`identifier`');
      else if (ex === undefined) {
        setProp('ref', allocFootnoteRef(loc), 'missing footnote association');
      }
      drop('identifier');
    }

    if (colGroupType && el.type === colGroupType) {
      el = normColGroup(el, colType, loc);
    }
    if (
      colType &&
      el.type === colType &&
      !(colGroupType && ctx.ancestors[0] === colGroupType) &&
      Object.hasOwn(el, 'width')
    ) {
      const rw = Reflect.get(el, 'width');
      const p = parseColWidth(rw);
      el =
        p === undefined || Math.abs(p - 1) < 1e-9
          ? withoutKeys(el, ['width'])
          : p === rw
            ? el
            : { ...el, width: p };
    }
    if (
      mediaTypes.has(el.type) &&
      el.type !== fileType &&
      Object.hasOwn(el, 'name') &&
      !ownsProperty(el.type, 'name', ctx)
    ) {
      drop('name');
    }
    if (equationTypes.has(el.type)) {
      const leg = hasText(Reflect.get(el, 'texExpression'))
        ? (Reflect.get(el, 'texExpression') as string)
        : undefined;
      const rl = Reflect.get(el, 'latex');
      const ok = typeof rl === 'string' && (leg === undefined || hasText(rl));
      if (!ok && Object.hasOwn(el, 'latex')) drop('latex');
      if (leg !== undefined) setProp('latex', leg, '`texExpression`');
      else if (!ok) setProp('latex', '', 'missing equation source');
      drop('texExpression');
    }

    for (const k of ['listRestart', 'listStart'] as const) {
      if (declares(declared.list, el.type, k, ctx)) {
        el = clampNum(el, k, 'trunc');
      }
    }
    if (declares(declared.indent, el.type, 'indent', ctx)) {
      el = clampNum(el, 'indent', 'pos-trunc');
    }
    if (
      Object.hasOwn(el, 'textIndent') &&
      !ownsProperty(el.type, 'textIndent', ctx)
    ) {
      drop('textIndent');
    }
    if (
      declares(declared.textAlign, el.type, 'textAlign', ctx) &&
      Object.hasOwn(el, 'textAlign')
    ) {
      const align = Reflect.get(el, 'textAlign');
      if (typeof align !== 'string' || !TEXT_ALIGNS.has(align)) {
        drop('textAlign');
      }
    }
    if (
      declares(declared.lineHeight, el.type, 'lineHeight', ctx) &&
      Object.hasOwn(el, 'lineHeight')
    ) {
      const raw = Reflect.get(el, 'lineHeight');
      const lh = migrateLineHeight(raw);
      el =
        lh === undefined
          ? withoutKeys(el, ['lineHeight'])
          : lh !== raw
            ? { ...el, lineHeight: lh }
            : el;
    }
    for (const [t, k, mode] of typeClamps) {
      if (t && el.type === t) el = clampNum(el, k, mode);
    }
    if (cellType && el.type === cellType) el = normBorders(el);
    if (tableType && el.type === tableType) {
      const cw = Reflect.get(el, 'columnWidths');
      if (Array.isArray(cw)) {
        let ch = false;
        const next = cw.map((w) => {
          const n =
            typeof w === 'number' && Number.isFinite(w) && w > 0 ? w : null;
          if (!Object.is(n, w)) ch = true;
          return n;
        });
        if (ch) el = { ...el, columnWidths: next };
      } else if (Object.hasOwn(el, 'columnWidths')) drop('columnWidths');
      if (rowType && cellType) {
        const nextRows = normalizeTableRows(
          el.children,
          rowType,
          cellType,
          paragraphType
        );
        if (nextRows !== el.children) el = { ...el, children: nextRows };
      }
    }
    return el;
  };
};

const toggleIndent = ({ indent }: ElementNode, loc: string) => {
  if (indent === undefined) return 0;
  if (typeof indent !== 'number' || !Number.isFinite(indent)) {
    v54Fail(
      `cannot group legacy Toggle at ${loc}: indentation must be finite.`
    );
  }
  return Math.trunc(indent);
};
const toggleDepth = (el: ElementNode, loc: string) => {
  const ind = toggleIndent(el, loc);
  return el.listType === undefined || ind <= 0 ? ind : ind - 1;
};
const consumeDepth = (input: Descendant, loc: string): Descendant => {
  if (isTextNode(input)) return input;
  const kids = input.children.map((c, i) =>
    consumeDepth(c, `${loc}.children.${i}`)
  );
  const nextInd = toggleIndent(input, loc) - 1;
  const { indent: _i, ...rest } = input;
  return {
    ...rest,
    ...(nextInd > 0 ? { indent: nextInd } : {}),
    children: kids,
  };
};

const splitToggleProps = (
  input: ElementNode,
  loc: string,
  ctx: NodeContext,
  detailsType: string,
  summaryType: string,
  owns: (t: string, k: string, c: NodeContext) => boolean
) => {
  const detailsProps: Record<string, unknown> = {};
  const summaryProps: Record<string, unknown> = {};
  const sumCtx = { ancestors: [detailsType, ...ctx.ancestors], root: ctx.root };
  for (const [k, v] of Object.entries(input)) {
    if (k === 'children' || k === 'type' || (k === 'indent' && v === 0)) {
      continue;
    }
    if (k === 'id') detailsProps.id = v;
    else if (DETAILS_STYLE_PROPS.has(k)) {
      if (!owns(detailsType, k, ctx)) {
        v54Fail(
          `cannot convert legacy Toggle at ${loc}: Details does not own property "${k}".`
        );
      }
      detailsProps[k] = v;
    } else if (owns(summaryType, k, sumCtx)) summaryProps[k] = v;
    else if (owns(detailsType, k, ctx)) detailsProps[k] = v;
    else if (k !== 'textIndent') {
      v54Fail(
        `cannot convert legacy Toggle at ${loc}: neither Details nor Summary owns property "${k}".`
      );
    }
  }
  return { detailsProps, summaryProps };
};

type AstItem = Readonly<{ from: Path; location: string; node: Descendant }>;
type AstRepl = Readonly<{
  caret: ReplacementPoint;
  endEdge: ReplacementPoint;
  startEdge: ReplacementPoint;
}>;

export const migrateAst = ({ document, target }: StageInput): StageResult => {
  const leafTargets = new Map<string, Path>();
  const elTargets = new Map<string, Path | null>();
  const replacements = new Map<string, AstRepl>();
  const builtIns = builtinsFor(target);
  const ownership = propertyOwnership(target);
  const { detailsSummaryType, detailsType, elementType } = builtIns;
  const calloutType = elementType('callout');
  const paragraphType = elementType('paragraph');
  const fnDefType = elementType('footnoteDefinition');
  const fnRefType = elementType('footnote');
  const usedFnRefs = new Set<string>();
  const collectFn = (n: Descendant) => {
    if (isTextNode(n)) return;
    if (n.type === fnDefType || n.type === fnRefType) {
      if (hasText(n.identifier)) usedFnRefs.add(n.identifier);
      if (hasText(n.ref)) usedFnRefs.add(n.ref);
    }
    n.children.forEach(collectFn);
  };
  forEachDocumentRoot(document, (kids) => kids.forEach(collectFn));
  const allocFn = (loc: string) => {
    let cand = `unresolved:${loc}`;
    let s = 1;
    while (usedFnRefs.has(cand)) {
      cand = `unresolved:${loc}:${s}`;
      s += 1;
    }
    usedFnRefs.add(cand);
    return cand;
  };
  const normalize = createNormalizer(allocFn, builtIns, ownership);
  const { ownsProperty } = ownership;

  const visitChildren = (
    items: readonly AstItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    ctx: NodeContext
  ): Value => {
    const rk = ctx.root ?? MAIN_ROOT_KEY;
    let changed = false;
    const next: Descendant[] = [];
    for (let i = 0; i < items.length; i++) {
      const item = items[i];
      const child = item?.node;
      if (!item || !child) continue;
      const toPath = [...toParent, toStart + next.length];
      if (isElementNode(child) && child.type === 'toggle') {
        const depth = toggleDepth(child, item.location);
        let end = i + 1;
        for (; end < items.length; end++) {
          const cand = items[end];
          if (!cand) break;
          if (!isElementNode(cand.node)) {
            v54Fail(
              `cannot group legacy Toggle at ${item.location}: sibling ${cand.location} is not an element.`
            );
          }
          if (toggleDepth(cand.node, cand.location) <= depth) break;
        }
        if (!detailsType || !detailsSummaryType) {
          v54Fail(
            `cannot convert legacy Toggle at ${item.location}: Details and DetailsSummary must be installed.`
          );
        }
        const { detailsProps, summaryProps } = splitToggleProps(
          child,
          item.location,
          ctx,
          detailsType,
          detailsSummaryType,
          ownsProperty
        );
        if (!pathEquals(item.from, toPath)) {
          elTargets.set(pathKey(rk, item.from), toPath);
        }
        const sumLoc = `${item.location}.children.0`;
        const sumCtx = {
          ancestors: [detailsType, ...ctx.ancestors],
          root: ctx.root,
        };
        const sumKids = visitChildren(
          child.children.map((sc, si) => ({
            from: [...item.from, si],
            location: `${sumLoc}.children.${si}`,
            node: sc,
          })),
          null,
          [...toPath, 0],
          0,
          {
            ancestors: [detailsSummaryType, detailsType, ...ctx.ancestors],
            root: ctx.root,
          }
        );
        const summary = normalize(
          { ...summaryProps, children: sumKids, type: detailsSummaryType },
          sumLoc,
          sumCtx
        );
        const body = visitChildren(
          items.slice(i + 1, end).map((c, off) => ({
            from: c.from,
            location: `${item.location}.children.${1 + off}`,
            node: consumeDepth(c.node, c.location),
          })),
          null,
          toPath,
          1,
          sumCtx
        );
        next.push(
          normalize(
            {
              ...detailsProps,
              children: [summary, ...body],
              type: detailsType,
            },
            item.location,
            ctx
          )
        );
        i = end - 1;
        changed = true;
        continue;
      }
      const migrated = visitNode(child, item.from, toPath, item.location, ctx);
      if (migrated !== child) changed = true;
      next.push(migrated);
    }
    return changed || original === null ? next : original;
  };

  const visitNode = (
    input: Descendant,
    fromPath: Path,
    toPath: Path,
    loc: string,
    ctx: NodeContext
  ): Descendant => {
    const rk = ctx.root ?? MAIN_ROOT_KEY;
    if (isTextNode(input)) {
      if (!pathEquals(fromPath, toPath)) {
        leafTargets.set(pathKey(rk, fromPath), toPath);
      }
      return input;
    }
    if (calloutType && paragraphType && input.type === calloutType) {
      const isInline = (c: Descendant) =>
        isTextNode(c) ||
        target.schema.element(c.type)?.behavior.inline === true;
      const cCtx: NodeContext = {
        ancestors: [input.type, ...ctx.ancestors],
        root: ctx.root,
      };
      const cProps: Record<string, unknown> = {};
      const pProps: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(input)) {
        if (k === 'type' || k === 'children') continue;
        if (
          !ownsProperty(calloutType, k, ctx) &&
          ownsProperty(paragraphType, k, cCtx)
        ) {
          pProps[k] = v;
        } else cProps[k] = v;
      }
      if (input.children.some(isInline) || Object.keys(pProps).length) {
        const nextKids: Descendant[] = [];
        let pending: AstItem[] = [];
        const flush = () => {
          if (!pending.length) return;
          const pi = nextKids.length;
          const kids = visitChildren(
            pending,
            pending.map((x) => x.node),
            [...toPath, pi],
            0,
            { ancestors: [paragraphType, ...cCtx.ancestors], root: ctx.root }
          );
          nextKids.push(
            normalize(
              { ...pProps, children: kids, type: paragraphType },
              `${loc}.children.${pi}`,
              cCtx
            )
          );
          pending = [];
        };
        input.children.forEach((c, idx) => {
          const item: AstItem = {
            from: [...fromPath, idx],
            location: `${loc}.children.${idx}`,
            node: c,
          };
          if (isInline(c)) pending.push(item);
          else {
            flush();
            nextKids.push(
              ...visitChildren(
                [item],
                [c] as Value,
                toPath,
                nextKids.length,
                cCtx
              )
            );
          }
        });
        flush();
        if (!pathEquals(fromPath, toPath)) {
          elTargets.set(pathKey(rk, fromPath), toPath);
        }
        return normalize(
          { ...cProps, children: nextKids, type: calloutType },
          loc,
          ctx
        );
      }
    }
    const kids = visitChildren(
      input.children.map((c, idx) => ({
        from: [...fromPath, idx],
        location: `${loc}.children.${idx}`,
        node: c,
      })),
      input.children,
      toPath,
      0,
      { ancestors: [input.type, ...ctx.ancestors], root: ctx.root }
    );
    const norm = normalize(
      kids === input.children ? input : { ...input, children: kids },
      loc,
      ctx
    );
    if (isTextNode(norm)) {
      const end = { offset: norm.text.length, path: toPath };
      replacements.set(pathKey(rk, fromPath), {
        caret: end,
        endEdge: { offset: 0, path: toPath },
        startEdge: end,
      });
      elTargets.set(pathKey(rk, fromPath), null);
      return norm;
    }
    if (!pathEquals(fromPath, toPath)) {
      elTargets.set(pathKey(rk, fromPath), toPath);
    }
    return norm;
  };

  const migratedDoc = mapDocumentRoots(document, (rc, r) => {
    const loc = r === MAIN_ROOT_KEY ? 'main' : `roots.${r}`;
    return visitChildren(
      rc.map((node, i) => ({ from: [i], location: `${loc}.${i}`, node })),
      rc,
      [],
      0,
      { ancestors: [], root: r === MAIN_ROOT_KEY ? null : r }
    );
  });
  if (!leafTargets.size && !elTargets.size && !replacements.size) {
    return { document: migratedDoc };
  }
  return {
    document: migratedDoc,
    ...mapStage(
      (pt: Point, edge: PointEdge): Point => {
        const r = pt.root ?? MAIN_ROOT_KEY;
        for (let d = 1; d <= pt.path.length; d++) {
          const rep = replacements.get(pathKey(r, pt.path.slice(0, d)));
          if (rep) {
            const l =
              edge === 'caret'
                ? rep.caret
                : edge === 'start'
                  ? rep.startEdge
                  : rep.endEdge;
            return { ...pt, offset: l.offset, path: [...l.path] };
          }
        }
        const lt = leafTargets.get(pathKey(r, pt.path));
        return lt ? { ...pt, path: [...lt] } : pt;
      },
      (r, src) => mappedPath(elTargets, r, src)
    ),
  };
};
