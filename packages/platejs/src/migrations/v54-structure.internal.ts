import type { ElementNode } from '../core';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  visitElements,
  MAIN_ROOT_KEY,
  type Path,
  pathEquals,
} from './detached.internal';
import type { Value } from './envelope.internal';
import { parseLegacyDateValue } from './schema-plugins.internal';
import {
  builtinsFor,
  hasText,
  isRecord,
  mapDocumentRoots,
  OLD_LIST_TYPE,
  stagePositions,
  pathKey,
  positiveSpan,
  propertyOwnership,
  v54Fail,
  withoutKeys,
  type NodeContext,
  type PropertyOwnership,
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
const FOOTNOTE_REF_KEYS = ['identifier', 'footnoteId'] as const;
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
  const { layout } = next;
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
  const { borders } = el;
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

const normalizeTableRows = (
  rows: readonly Descendant[],
  rowType: string,
  cellType: string,
  paragraphType: string | undefined
): readonly Descendant[] => {
  const isCell = (node: Descendant): node is ElementNode =>
    isElementNode(node) && node.type === cellType;
  const cell = (children: readonly Descendant[]): ElementNode => ({
    children:
      paragraphType && children.every(isTextNode)
        ? [{ children, type: paragraphType }]
        : children,
    type: cellType,
  });
  const blank = (child: Descendant) => isTextNode(child) && !child.text.trim();
  let coveredUntil = 0;
  let changed = false;
  const next: Descendant[] = [];
  rows.forEach((row, i) => {
    if (!isElementNode(row) || row.type !== rowType) {
      next.push(row);
      return;
    }
    const cells = row.children.filter(isCell);
    for (const { rowSpan } of cells) {
      coveredUntil = Math.max(coveredUntil, i + positiveSpan(rowSpan));
    }
    if (cells.length === row.children.length) {
      next.push(row);
      return;
    }
    changed = true;
    if (cells.length) {
      const children = row.children
        .filter((c) => !blank(c))
        .map((c) => (isCell(c) ? c : cell([c])));
      next.push({ ...row, children });
    } else if (!row.children.every(blank)) {
      next.push({ ...row, children: [cell(row.children)] });
    } else if (i < coveredUntil) next.push({ ...row, children: [] });
  });
  if (!changed) return rows;
  return next.length ? next : [{ children: [], type: rowType }];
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
      const rawDate = hasText(el.rawDate) ? el.rawDate : undefined;
      const date = hasText(el.date) ? el.date : undefined;
      if (rawDate !== undefined && date !== undefined && rawDate !== date) {
        v54Fail(
          `collision at ${loc}: properties "rawDate" and "date" conflict.`
        );
      }
      const leg =
        rawDate ??
        (date === undefined ? undefined : (parseLegacyDateValue(date) ?? date));
      const ex = el.value;
      if (!(leg ?? (hasText(ex) ? ex : undefined))) return { text: '' };
      if (Object.hasOwn(el, 'value') && (!hasText(ex) || ex === date)) {
        drop('value');
      }
      if (leg !== undefined) setProp('value', leg, '`date` / `rawDate`');
      drop('date', 'rawDate');
    }

    if (mentionType && el.type === mentionType) {
      const rk = el.key;
      const lk = hasText(rk)
        ? rk
        : typeof rk === 'number' && Number.isFinite(rk)
          ? String(rk)
          : undefined;
      const lv = hasText(el.value) ? el.value : undefined;
      const exL = hasText(el.label) ? el.label : undefined;
      const exR = hasText(el.ref) ? el.ref : undefined;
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
      if (!hasText(el.ref)) drop('ref');
      for (const key of FOOTNOTE_REF_KEYS) {
        const old = el[key];
        if (hasText(old)) setProp('ref', old, `\`${key}\``);
      }
      if (!hasText(el.ref)) {
        setProp('ref', allocFootnoteRef(loc), 'missing footnote association');
      }
      drop(...FOOTNOTE_REF_KEYS);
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
      const rw = el.width;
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
      const leg = hasText(el.texExpression) ? el.texExpression : undefined;
      const rl = el.latex;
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
      const align = el.textAlign;
      if (typeof align !== 'string' || !TEXT_ALIGNS.has(align)) {
        drop('textAlign');
      }
    }
    if (
      declares(declared.lineHeight, el.type, 'lineHeight', ctx) &&
      Object.hasOwn(el, 'lineHeight')
    ) {
      const raw = el.lineHeight;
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
      const cw = el.columnWidths;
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
export const migrateAst = ({ document, target }: StageInput): StageResult => {
  const positions = stagePositions();
  const { leafTargets, elTargets, replacements } = positions;
  const builtIns = builtinsFor(target);
  const ownership = propertyOwnership(target);
  const { detailsSummaryType, detailsType, elementType } = builtIns;
  const calloutType = elementType('callout');
  const paragraphType = elementType('paragraph');
  const fnDefType = elementType('footnoteDefinition');
  const fnRefType = elementType('footnote');
  const usedFnRefs = new Set<string>();
  visitElements(document, (n) => {
    if (n.type === fnDefType || n.type === fnRefType) {
      for (const key of ['ref', ...FOOTNOTE_REF_KEYS]) {
        const ref = n[key];
        if (hasText(ref)) usedFnRefs.add(ref);
      }
    }
  });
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
  const { declares, ownsProperty } = ownership;
  const keepsList = !!target.schema.element(OLD_LIST_TYPE);

  /** Turns an old list block into the flat items that it held, or into the one item that it was. */
  const flatten = (item: AstItem, ctx: NodeContext): readonly AstItem[] => {
    const { from, location, node } = item;
    if (
      keepsList ||
      !paragraphType ||
      !isElementNode(node) ||
      node.type !== OLD_LIST_TYPE ||
      !declares(builtIns.declared.list, paragraphType, 'listType', ctx)
    ) {
      return [item];
    }
    const { children, ordered, type: _t, ...own } = node;
    const indent = typeof own.indent === 'number' ? own.indent : 1;
    const listType =
      own.listType ??
      (ordered === true
        ? 'numbered'
        : own.checked === undefined
          ? 'bulleted'
          : 'task');
    const isBlock = (child: Descendant) =>
      isElementNode(child) && !target.schema.isInline(child);
    if (!children.some(isBlock)) {
      const paragraph = { ...own, children, indent, listType };
      return [{ ...item, node: { ...paragraph, type: paragraphType } }];
    }
    elTargets.set(pathKey(ctx.root ?? MAIN_ROOT_KEY, from), null);
    // The items have the marks of a review as well, and an id names one block.
    let props = withoutKeys({ ...own, indent, listType }, ['authored', 'id']);
    return children.flatMap((child, i): readonly AstItem[] => {
      const at = { from: [...from, i], location: `${location}.children.${i}` };
      if (isTextNode(child) && !child.text.trim()) return [];
      if (!isElementNode(child) || !isBlock(child)) {
        return v54Fail(
          `cannot flatten the list at ${location}: it has text beside its blocks.`
        );
      }
      if (child.type === OLD_LIST_TYPE) {
        return flatten({ ...at, node: { indent: indent + 1, ...child } }, ctx);
      }
      const given = Object.hasOwn(child, 'listType') ? { indent } : props;
      props = withoutKeys(props, ['listRestart', 'listStart']);
      return [{ ...at, node: { ...given, ...child } }];
    });
  };

  const visitChildren = (
    source: readonly AstItem[],
    original: Value | null,
    toParent: Path,
    toStart: number,
    ctx: NodeContext
  ): Value => {
    const rk = ctx.root ?? MAIN_ROOT_KEY;
    const items = source.flatMap((item) => flatten(item, ctx));
    let changed = items.some((item, i) => item !== source[i]);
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
        first: { offset: 0, path: toPath },
        last: end,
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
  return positions.finish(migratedDoc, true);
};
