import type { ElementNode } from '../core';
import {
  type Descendant,
  isElementNode,
  isTextNode,
  MAIN_ROOT_KEY,
  type NodeEntry,
  type Path,
  pathHasPrevious,
  pathPrevious,
  type Point,
} from './detached.internal';
import type { Value } from './envelope.internal';
import {
  aliases,
  builtinsFor,
  describeValue,
  edgeTextPoint,
  isRecord,
  mapDocumentRoots,
  mapStage,
  pathKey,
  propertyOwnership,
  unchanged,
  withoutKeys,
  type NodeContext,
  type PointEdge,
  type ReplacementPoint,
  type StageInput,
  type StageResult,
} from './v54-context.internal';

const BULLETED_STYLES = new Set([
  'circle',
  'disc',
  'disclosure-closed',
  'disclosure-open',
  'square',
]);
const HEADING_RE = /^h([1-6])$/;

export const normalizeListIndent = (v: unknown) =>
  typeof v === 'number' ? v : 1;
export const normalizeListStyle = (listType: unknown, listStyle: unknown) =>
  (listType === 'numbered' && listStyle === 'decimal') ||
  (listType === 'bulleted' && listStyle === 'disc')
    ? undefined
    : listStyle;

const readListNum = (
  el: ElementNode,
  key: string,
  label: string,
  loc: string
): number | undefined => {
  if (!Object.hasOwn(el, key)) return undefined;
  const v = Reflect.get(el, key);
  if (v === undefined) return undefined;
  if (typeof v !== 'number' || !Number.isFinite(v)) {
    throw new Error(`${label} at ${loc} must be a finite number.`);
  }
  return v;
};

const migrateList = (
  el: ElementNode,
  loc: string,
  locs: Map<string, number | undefined>
): ElementNode => {
  const legacy = Reflect.get(el, 'listStyleType');
  if (typeof legacy !== 'string') {
    throw new Error(
      `Legacy list style at ${loc}.listStyleType must be a string.`
    );
  }
  const listType =
    legacy === 'todo'
      ? 'task'
      : BULLETED_STYLES.has(legacy)
        ? 'bulleted'
        : 'numbered';
  const listStyle =
    legacy === 'todo' || legacy === 'disc' || legacy === 'decimal'
      ? undefined
      : legacy;
  const eqDef =
    legacy === 'decimal' ? 'decimal' : legacy === 'disc' ? 'disc' : undefined;
  if (Object.hasOwn(el, 'listType') && el.listType !== listType) {
    throw new Error(
      `Plate v53 migration collision at ${loc}: listStyleType "${legacy}" conflicts with listType "${describeValue(el.listType)}".`
    );
  }
  if (
    Object.hasOwn(el, 'listStyle') &&
    el.listStyle !== undefined &&
    el.listStyle !== (listStyle ?? eqDef)
  ) {
    throw new Error(
      `Plate v53 migration collision at ${loc}: listStyleType "${legacy}" conflicts with listStyle "${describeValue(el.listStyle)}".`
    );
  }
  const restart = readListNum(el, 'listRestart', 'Legacy list restart', loc);
  const polite = readListNum(
    el,
    'listRestartPolite',
    'Legacy polite list restart',
    loc
  );
  locs.set(loc, readListNum(el, 'listStart', 'Legacy list start', loc));
  const {
    listRestart: _r,
    listRestartPolite: _p,
    listStart: _s,
    listStyle: _st,
    listStyleType: _lst,
    ...rest
  } = el;
  return {
    ...rest,
    listType,
    ...(listStyle !== undefined ? { listStyle } : {}),
    ...(restart !== undefined && restart !== 0 ? { listRestart: restart } : {}),
    ...(polite !== undefined && polite !== 0 ? { listStart: polite } : {}),
  };
};

const normalizeLists = (
  inputChildren: Value,
  location: string,
  headingType: string | undefined,
  locs: ReadonlyMap<string, number | undefined>
): Value => {
  const elAt = (path: Path): NodeEntry<ElementNode> | undefined => {
    let kids: readonly Descendant[] = inputChildren;
    let node: Descendant | undefined;
    for (const idx of path) {
      node = kids[idx];
      if (!node) return undefined;
      kids = isElementNode(node) ? node.children : [];
    }
    return node && isElementNode(node) ? [node, path] : undefined;
  };
  const isH = (el: ElementNode) =>
    headingType !== undefined && el.type === headingType;
  const prevList = ([el, path]: NodeEntry<ElementNode>):
    | NodeEntry<ElementNode>
    | undefined => {
    const indent = normalizeListIndent(el.indent);
    let prev = pathHasPrevious(path) ? elAt(pathPrevious(path)) : undefined;
    while (prev) {
      const [pe, pp] = prev;
      const pi = normalizeListIndent(pe.indent);
      if (pi < indent) return undefined;
      if (pi === indent) {
        return pe.listType === el.listType &&
          normalizeListStyle(pe.listType, pe.listStyle) ===
            normalizeListStyle(el.listType, el.listStyle) &&
          isH(pe) === isH(el)
          ? prev
          : undefined;
      }
      prev = pathHasPrevious(pp) ? elAt(pathPrevious(pp)) : undefined;
    }
    return undefined;
  };
  let changed = false;
  const norm = (node: Descendant, path: Path, loc: string): Descendant => {
    if (!isElementNode(node)) return node;
    const kids = node.children.map((c, i) =>
      norm(c, [...path, i], `${loc}.children.${i}`)
    );
    let el = kids.some((c, i) => c !== node.children[i])
      ? ({ ...node, children: kids } as ElementNode)
      : node;
    const ds = locs.get(loc);
    if (
      locs.has(loc) &&
      el.listType === 'numbered' &&
      ds !== undefined &&
      ds !== 1 &&
      !Object.hasOwn(el, 'listRestart') &&
      !Object.hasOwn(el, 'listStart') &&
      !prevList([node, path])
    ) {
      el = { ...el, listStart: ds };
    }
    if (el !== node) changed = true;
    return el;
  };
  const out = inputChildren.map((c, i) =>
    norm(c, [i], `${location}.${i}`)
  ) as Value;
  return changed ? out : inputChildren;
};

const posInt = (v: unknown) =>
  typeof v === 'number' && Number.isSafeInteger(v) && v > 0 ? v : 1;

const deriveColWidths = (
  input: ElementNode,
  cellSizes: WeakMap<Descendant, unknown>
): number[] | undefined => {
  const widths: Array<number | undefined> = [];
  const occupied: number[] = [];
  let cols = 0;
  input.children.filter(isElementNode).forEach((row, ri) => {
    if (ri > 0) {
      for (let i = 0; i < occupied.length; i++) {
        occupied[i] = Math.max(0, occupied[i] - 1);
      }
    }
    let col = 0;
    for (const cell of row.children) {
      if (!isElementNode(cell)) continue;
      const cs = posInt(cell.colSpan);
      while (
        Array.from({ length: cs }, (_, o) => occupied[col + o] ?? 0).some(
          (r) => r > 0
        )
      ) {
        col += 1;
      }
      const rs = posInt(cell.rowSpan);
      const raw = cellSizes.get(cell);
      const size =
        typeof raw === 'number' && Number.isFinite(raw) ? raw : undefined;
      const span = Array.from({ length: cs }, (_, o) => col + o);
      const unk = span.filter((i) => widths[i] === undefined);
      const each =
        size !== undefined && unk.length
          ? Math.max(0, size - span.reduce((s, i) => s + (widths[i] ?? 0), 0)) /
            unk.length
          : undefined;
      for (const i of span) {
        if (each !== undefined && widths[i] === undefined) widths[i] = each;
        if (rs > 1) occupied[i] = Math.max(occupied[i] ?? 0, rs);
      }
      cols = Math.max(cols, (col += cs));
    }
  });
  const norm = Array.from({ length: cols }, (_, i) => widths[i]);
  return norm.some((w) => w !== undefined)
    ? norm.map((w) => w ?? 0)
    : undefined;
};

const isAbsentCaption = (kids: readonly Descendant[]) =>
  !kids.length ||
  (kids.length === 1 &&
    isTextNode(kids[0]) &&
    kids[0].text === '' &&
    Object.keys(kids[0]).every((k) => k === 'text'));

export const migrateProfile = ({
  document,
  target,
}: StageInput): StageResult => {
  const capRepl = new Map<
    string,
    Readonly<{ first: ReplacementPoint; last: ReplacementPoint }>
  >();
  const { declares, ownsProperty, ownsTextProperty, renameElementProperty } =
    propertyOwnership(target);
  const { board, declared, elementType, mediaTypes, scriptKey } =
    builtinsFor(target);
  const tableCellType = elementType('tableCell');
  const codeBlockType = elementType('codeBlock');
  const headingType = elementType('heading');
  const imageType = elementType('image');
  const tableRowType = elementType('tableRow');
  const tableType = elementType('table');
  const videoType = elementType('video');
  const listLocs = new Map<string, number | undefined>();
  const typeMap = new Map<string, string>();
  const cellSizes = new WeakMap<Descendant, unknown>();
  const firstParty = new Set<string>();
  const renames: ReadonlyArray<readonly [string | undefined, string, string]> =
    [
      [codeBlockType, 'lang', 'language'],
      [tableType, 'colSizes', 'columnWidths'],
      [tableRowType, 'size', 'height'],
      [tableCellType, 'background', 'backgroundColor'],
      [imageType, 'initialHeight', 'naturalHeight'],
      [imageType, 'initialWidth', 'naturalWidth'],
    ];

  for (const name of unchanged) {
    const t = elementType(name);
    if (!t) continue;
    if (!target.schema.element(name)) firstParty.add(name);
    firstParty.add(t);
  }
  for (const [name, owner] of Object.entries(aliases)) {
    const t = elementType(owner);
    const keep = target.schema.element(name);
    if (t) {
      if (!keep) firstParty.add(name);
      firstParty.add(t);
    }
    const next = owner === 'codeLine' ? 'codeLine' : t;
    if (!keep && next) typeMap.set(name, next);
  }
  if (board.board) firstParty.add(board.board);

  const migrateText = (
    text: Descendant,
    loc: string,
    ctx: NodeContext
  ): Descendant => {
    const [parentType, ...rest] = ctx.ancestors;
    if (
      !isTextNode(text) ||
      !scriptKey ||
      !parentType ||
      !firstParty.has(parentType)
    ) {
      return text;
    }
    const pCtx = { ancestors: rest, root: ctx.root };
    const remove: string[] = [];
    const read = (k: string) => {
      if (!Object.hasOwn(text, k) || ownsTextProperty(parentType, k, pCtx)) {
        return undefined;
      }
      remove.push(k);
      const v = text[k];
      if (v !== undefined && typeof v !== 'boolean') {
        throw new Error(`Legacy script mark at ${loc}.${k} must be a boolean.`);
      }
      return v;
    };
    const sub = read('subscript');
    const sup = read('superscript');
    if (!remove.length) return text;
    if (sub === true && sup === true) {
      throw new Error(
        `Legacy script mark at ${loc} cannot be both subscript and superscript.`
      );
    }
    const migrated = sub === true ? 'sub' : sup === true ? 'sup' : undefined;
    const cur = Reflect.get(text, scriptKey);
    if (migrated !== undefined && cur !== undefined && cur !== migrated) {
      throw new Error(
        `Legacy script mark at ${loc} conflicts with ${scriptKey} "${describeValue(cur)}".`
      );
    }
    const next = withoutKeys(text, remove);
    return migrated === undefined ? next : { ...next, [scriptKey]: migrated };
  };

  const visit = (
    input: unknown,
    loc: string,
    path: Path,
    ctx: NodeContext
  ): Descendant => {
    if (isTextNode(input)) return migrateText(input, loc, ctx);
    if (!isElementNode(input)) {
      throw new Error(`Invalid Plate document node at ${loc}.`);
    }

    let changed = false;
    let { type } = input;
    const isTh =
      (type === 'th' || type === 'tableCellHeader') &&
      !target.schema.element(type) &&
      tableCellType;
    if (isTh) {
      if (Object.hasOwn(input, 'header') && input.header !== true) {
        throw new Error(
          `Legacy table header at ${loc} conflicts with header "${describeValue(input.header)}".`
        );
      }
      type = tableCellType;
      changed = true;
    } else {
      const mapped = typeMap.get(type);
      if (mapped !== undefined) {
        type = mapped;
        changed = true;
      }
    }

    const childCtx = { ancestors: [type, ...ctx.ancestors], root: ctx.root };
    const children = input.children.map((c, i) => {
      const m = visit(c, `${loc}.children.${i}`, [...path, i], childCtx);
      if (m !== c) changed = true;
      return m;
    });
    let el: ElementNode = changed ? { ...input, children, type } : input;
    if (isTh && el.header !== true) el = { ...el, header: true };
    if (firstParty.has(el.type)) {
      el = renameElementProperty(el, 'align', 'textAlign', loc, ctx);
    }
    for (const [t, from, to] of renames) {
      if (t && el.type === t) {
        el = renameElementProperty(el, from, to, loc, ctx);
      }
    }

    const lh = HEADING_RE.exec(input.type);
    if (headingType && el.type === headingType && lh) {
      const level = Number(lh[1]);
      if (Object.hasOwn(el, 'level') && el.level !== level) {
        throw new Error(
          `Plate v53 migration collision at ${loc}: heading "${input.type}" conflicts with level "${describeValue(el.level)}".`
        );
      }
      if (el.level !== level) el = { ...el, level };
    }
    if (
      tableType &&
      el.type === tableType &&
      !Object.hasOwn(el, 'columnWidths')
    ) {
      const cw = deriveColWidths(input, cellSizes);
      if (cw) el = { ...el, columnWidths: cw };
    }
    if (tableCellType && el.type === tableCellType) {
      if (Object.hasOwn(el, 'borders')) {
        const borders = Reflect.get(el, 'borders');
        if (!isRecord(borders)) {
          throw new Error(
            `Legacy table borders at ${loc}.borders must be an object.`
          );
        }
        let bc = false;
        const nb = Object.fromEntries(
          Object.entries(borders).map(([dir, b]) => {
            if (!isRecord(b) || !Object.hasOwn(b, 'size')) return [dir, b];
            if (Object.hasOwn(b, 'width')) {
              throw new Error(
                `Plate v53 migration collision at ${loc}.borders.${dir}: properties "size" and "width" are both present.`
              );
            }
            const { size, ...rest } = b;
            bc = true;
            return [dir, { ...rest, width: size }];
          })
        );
        if (bc) el = { ...el, borders: nb };
      }
      if (Object.hasOwn(el, 'size') && !ownsProperty(el.type, 'size', ctx)) {
        const { size, ...rest } = el;
        cellSizes.set(input, size);
        el = rest;
      }
    }
    if (
      declares(declared.list, el.type, 'listType', ctx) &&
      Object.hasOwn(el, 'listStyleType') &&
      !ownsProperty(el.type, 'listStyleType', ctx)
    ) {
      el = migrateList(el, loc, listLocs);
    }
    if (!mediaTypes.has(el.type)) return el;

    if (
      Object.hasOwn(el, 'isUpload') &&
      !ownsProperty(el.type, 'isUpload', ctx)
    ) {
      const up = Reflect.get(el, 'isUpload');
      if (typeof up !== 'boolean') {
        throw new Error(`Legacy media isUpload at ${loc} must be a boolean.`);
      }
      if (
        up &&
        videoType &&
        el.type === videoType &&
        Object.hasOwn(el, 'provider') &&
        el.provider !== 'file'
      ) {
        throw new Error(
          `Plate v53 migration collision at ${loc}: isUpload conflicts with provider "${describeValue(el.provider)}".`
        );
      }
      const stripped = withoutKeys(el, ['isUpload']);
      el =
        up && videoType && el.type === videoType
          ? { ...stripped, provider: 'file' }
          : stripped;
    }
    const dropPh =
      Object.hasOwn(el, 'placeholderId') &&
      !ownsProperty(el.type, 'placeholderId', ctx);
    if (!Object.hasOwn(el, 'url') || dropPh) {
      el = {
        ...(dropPh ? withoutKeys(el, ['placeholderId']) : el),
        ...(Object.hasOwn(el, 'url') ? {} : { url: '' }),
      };
    }
    if (
      !Object.hasOwn(el, 'caption') ||
      ownsProperty(el.type, 'caption', ctx)
    ) {
      return el;
    }

    const rawCap = Reflect.get(el, 'caption');
    if (!Array.isArray(rawCap)) {
      throw new Error(`Legacy media caption at ${loc} must be an array.`);
    }
    const isInlineChild = (c: Descendant) =>
      isTextNode(c) || (isElementNode(c) && target.schema.isInline(c));
    const migCap = rawCap.map((c, i) =>
      visit(c, `${loc}.caption.${i}`, [...path, i], childCtx)
    );
    const legacyCap = migCap.every(isInlineChild)
      ? migCap
      : migCap.length === 1 &&
          isElementNode(migCap[0]) &&
          migCap[0].children.every(isInlineChild)
        ? [...migCap[0].children]
        : null;
    if (!legacyCap) {
      throw new Error(
        `Legacy media caption at ${loc} must contain inline content or one block wrapper.`
      );
    }
    const direct = el.children;
    if (!direct.every(isInlineChild)) {
      throw new Error(
        `Media caption at ${loc}.children must contain inline content.`
      );
    }
    const sources = [direct, legacyCap].filter((s) => !isAbsentCaption(s));
    if (sources.length > 1) {
      throw new Error(
        `Media element at ${loc} has multiple non-empty caption sources.`
      );
    }

    const rk = ctx.root ?? MAIN_ROOT_KEY;
    let nextKids: readonly Descendant[];
    if (sources[0] === direct) nextKids = direct;
    else if (sources[0] === legacyCap) {
      nextKids = legacyCap;
      capRepl.set(pathKey(rk, path), {
        first: edgeTextPoint(legacyCap, path, 'first'),
        last: edgeTextPoint(legacyCap, path, 'last'),
      });
    } else if (
      direct.length === 1 &&
      isTextNode(direct[0]) &&
      direct[0].text === ''
    ) {
      nextKids = direct;
    } else {
      nextKids = [{ text: '' }];
      const start = { offset: 0, path: [...path, 0] };
      capRepl.set(pathKey(rk, path), { first: start, last: start });
    }
    return { ...withoutKeys(el, ['caption']), children: nextKids };
  };

  const migratedDoc = mapDocumentRoots(document, (rootKids, root) => {
    const loc = root === MAIN_ROOT_KEY ? 'main' : `roots.${root}`;
    const nodeRoot = root === MAIN_ROOT_KEY ? null : root;
    let changed = false;
    const next = rootKids.map((c, i) => {
      const m = visit(c, `${loc}.${i}`, [i], { ancestors: [], root: nodeRoot });
      if (m !== c) changed = true;
      return m;
    }) as Value;
    const norm = normalizeLists(next, loc, headingType, listLocs);
    return changed || norm !== next ? norm : rootKids;
  });
  if (!capRepl.size) return { document: migratedDoc };
  return {
    document: migratedDoc,
    ...mapStage((pt: Point, edge: PointEdge): Point => {
      const r = pt.root ?? MAIN_ROOT_KEY;
      for (let d = 1; d < pt.path.length; d++) {
        const rep = capRepl.get(pathKey(r, pt.path.slice(0, d)));
        if (rep) {
          const l = edge === 'start' ? rep.last : rep.first;
          return { ...pt, offset: l.offset, path: [...l.path] };
        }
      }
      return pt;
    }),
  };
};
