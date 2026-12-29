import {
  isCompatibleLevelLabel,
  isCompatibleLevelStyle,
  type ListElement,
} from './listAndTableHelpers.internal';
import { defined } from './units';
import * as X from './xmlTree';

type DocxListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;
export type DocxListItem = Readonly<{
  checked?: boolean;
  indent: number;
  listId: string;
  listLevels?: Readonly<Record<string, DocxListLevel>>;
  listRestart?: number;
  listStyle?: string;
  listType: 'bulleted' | 'numbered' | 'task';
}>;
type WordLevel = Readonly<{
  format: string;
  label?: string;
  restart?: number;
  start: number;
  style?: string;
}>;
type WordNum = Readonly<{
  abstractId: string;
  id: string;
  levels: ReadonlyMap<number, WordLevel>;
  startOverrides: ReadonlyMap<number, number>;
}>;
type NumberedParagraph = Readonly<{ level: number; num: WordNum }>;
type StyleNumbering = Readonly<{ level?: number; numId?: string }>;

const FORMATS = [
  ['decimalZero', 'decimal-leading-zero'],
  ['lowerLetter', 'lower-alpha'],
  ['lowerRoman', 'lower-roman'],
  ['upperLetter', 'upper-alpha'],
  ['upperRoman', 'upper-roman'],
] as const;
const BULLETS = [
  ['\uF0B7', 'disc'],
  ['o', 'circle'],
  ['\uF0A7', 'square'],
] as const;
const CHECKED_BY_BULLET = new Map<string, boolean>([
  ['☐', false],
  ['☑', true],
  ['☒', true],
]);

const bulletStyleFor = (label: string | undefined) =>
  label === '•'
    ? 'disc'
    : label === '▪'
      ? 'square'
      : label === '◦'
        ? 'circle'
        : BULLETS.find(([g]) => g === label)?.[1];
const numberStyleFor = (format: string | undefined) =>
  FORMATS.find(([w]) => w === format)?.[1];
const integer = (v: string | undefined) => {
  if (!v?.trim()) return undefined;
  const n = Number(v);
  return Number.isSafeInteger(n) ? n : undefined;
};
const childVal = (el: X.XmlElement | undefined, name: string) =>
  X.xmlGetAttribute(X.xmlFindChild(el, name), 'val');

const readLevel = (
  element: X.XmlElement,
  override?: { base?: WordLevel }
): WordLevel => {
  const b = override?.base;
  return defined({
    format: childVal(element, 'numFmt') ?? b?.format ?? 'decimal',
    label: childVal(element, 'lvlText') ?? b?.label,
    restart: override ? b?.restart : integer(childVal(element, 'lvlRestart')),
    start: (override ? b?.start : integer(childVal(element, 'start'))) ?? 1,
    style: childVal(element, 'pStyle') ?? b?.style,
  });
};

const readLevels = (el: X.XmlElement | undefined) => {
  const levels = new Map<number, WordLevel>();
  for (const lvl of X.xmlFindChildren(el, 'lvl')) {
    const idx = integer(X.xmlGetAttribute(lvl, 'ilvl'));
    if (idx !== undefined) levels.set(idx, readLevel(lvl));
  }
  return levels;
};

export const buildNumPrXml = (
  lp: Readonly<{ level: number; numberingId: number }>
): X.XmlRaw =>
  X.raw(
    `<w:numPr><w:ilvl w:val="${lp.level}"/><w:numId w:val="${lp.numberingId}"/></w:numPr>`
  );

const readNumPr = (numPr: X.XmlElement): StyleNumbering => ({
  level: integer(childVal(numPr, 'ilvl')),
  numId: childVal(numPr, 'numId'),
});

const readStyles = (styles: X.XmlDocument | undefined) => {
  const byId = new Map<
    string,
    Readonly<{ basedOn?: string; numbering?: StyleNumbering }>
  >();
  if (!styles) return byId;
  for (const s of X.xmlElements(styles)) {
    if (s.local !== 'style') continue;
    const id = X.xmlGetAttribute(s, 'styleId');
    if (!id) continue;
    const numPr = X.xmlFindChild(X.xmlFindChild(s, 'pPr'), 'numPr');
    byId.set(id, {
      basedOn: childVal(s, 'basedOn'),
      numbering: numPr ? readNumPr(numPr) : undefined,
    });
  }
  return byId;
};

const readNums = (
  numbering: X.XmlDocument | undefined,
  styles: ReturnType<typeof readStyles>
) => {
  const nums = new Map<string, WordNum>();
  if (!numbering) return nums;
  const abstracts = new Map<string, X.XmlElement>();
  const numEls = new Map<string, X.XmlElement>();
  for (const el of X.xmlElements(numbering)) {
    if (el.local === 'abstractNum') {
      const id = X.xmlGetAttribute(el, 'abstractNumId');
      if (id !== undefined) abstracts.set(id, el);
    } else if (el.local === 'num') {
      const id = X.xmlGetAttribute(el, 'numId');
      if (id !== undefined) numEls.set(id, el);
    }
  }
  const resolveStyleNumId = (styleId: string | undefined) => {
    const seen = new Set<string>();
    let cur = styleId;
    while (cur && !seen.has(cur)) {
      seen.add(cur);
      const st = styles.get(cur);
      if (!st) return undefined;
      if (st.numbering?.numId) return st.numbering.numId;
      cur = st.basedOn;
    }
    return undefined;
  };
  const resolveAbstract = (
    id: string,
    seen = new Set<string>()
  ): { element: X.XmlElement | undefined; id: string } => {
    const element = abstracts.get(id);
    if (!element || seen.has(id)) return { element, id };
    seen.add(id);
    const linkedNum = resolveStyleNumId(childVal(element, 'numStyleLink'));
    const linkedAbs = linkedNum
      ? childVal(numEls.get(linkedNum), 'abstractNumId')
      : undefined;
    return linkedAbs === undefined
      ? { element, id }
      : resolveAbstract(linkedAbs, seen);
  };
  for (const [id, el] of numEls) {
    const absRef = childVal(el, 'abstractNumId');
    if (absRef === undefined) continue;
    const abs = resolveAbstract(absRef);
    const levels = readLevels(abs.element);
    const startOverrides = new Map<number, number>();
    for (const ov of X.xmlFindChildren(el, 'lvlOverride')) {
      const idx = integer(X.xmlGetAttribute(ov, 'ilvl'));
      if (idx === undefined) continue;
      const lvl = X.xmlFindChild(ov, 'lvl');
      const start = integer(childVal(ov, 'startOverride'));
      if (lvl) levels.set(idx, readLevel(lvl, { base: levels.get(idx) }));
      if (start !== undefined) startOverrides.set(idx, start);
    }
    nums.set(id, { abstractId: abs.id, id, levels, startOverrides });
  }
  return nums;
};

const readPPrNumbering = (
  pPr: X.XmlElement | undefined,
  nums: ReadonlyMap<string, WordNum>,
  styles: ReturnType<typeof readStyles>
): NumberedParagraph | undefined => {
  const numPr = X.xmlFindChild(pPr, 'numPr');
  let { level, numId } = numPr ? readNumPr(numPr) : {};
  let styleId = childVal(pPr, 'pStyle');
  const pStyle = styleId;
  const seen = new Set<string>();
  while ((numId === undefined || level === undefined) && styleId) {
    if (seen.has(styleId)) break;
    seen.add(styleId);
    const st = styles.get(styleId);
    numId ??= st?.numbering?.numId;
    level ??= st?.numbering?.level;
    styleId = st?.basedOn;
  }
  const num = numId === undefined ? undefined : nums.get(numId);
  if (!num) return undefined;
  if (level === undefined && pStyle) {
    for (const [idx, cand] of num.levels) {
      if (cand.style === pStyle) level = idx;
    }
  }
  return { level: level ?? 0, num };
};

const toListLevels = (levels: ReadonlyMap<number, WordLevel>) => {
  const result: Record<string, DocxListLevel> = {};
  let hasDeeper = false;
  let hasCustomBullet = false;
  const bulletStyles = new Set<string>();
  for (const [idx, lvl] of levels) {
    if (lvl.format === 'bullet') {
      if (CHECKED_BY_BULLET.has(lvl.label ?? '')) continue;
      const bs = bulletStyleFor(lvl.label);
      if (bs) bulletStyles.add(bs);
      else if (lvl.label) hasCustomBullet = true;
    } else if (
      idx > 0 &&
      (numberStyleFor(lvl.format) !== undefined ||
        (lvl.label !== undefined && lvl.label !== `%${idx + 1}.`))
    ) {
      hasDeeper = true;
    }
  }
  const keepBullet = hasCustomBullet || bulletStyles.size > 1;
  for (const [idx, lvl] of levels) {
    if (lvl.format === 'bullet') {
      if (CHECKED_BY_BULLET.has(lvl.label ?? '')) continue;
      const bs = bulletStyleFor(lvl.label);
      const entry = defined({
        label: bs === undefined && lvl.label ? lvl.label : undefined,
        restartAfter: lvl.restart,
        style: keepBullet ? bs : undefined,
      });
      if (Object.keys(entry).length > 0) result[String(idx + 1)] = entry;
      continue;
    }
    const entry = defined({
      label: lvl.label === `%${idx + 1}.` ? undefined : lvl.label,
      restartAfter: lvl.restart,
      start: lvl.start === 1 ? undefined : lvl.start,
      style: hasDeeper ? (numberStyleFor(lvl.format) ?? 'decimal') : undefined,
    });
    if (Object.keys(entry).length > 0) result[String(idx + 1)] = entry;
  }
  return Object.keys(result).length > 0 ? result : undefined;
};

const toDocxListItem = (
  { level, num }: NumberedParagraph,
  seen?: Set<string>
): DocxListItem => {
  const rules = num.levels.get(level);
  const bullet = rules?.format === 'bullet';
  const listStyle = bullet
    ? bulletStyleFor(rules?.label)
    : numberStyleFor(rules?.format);
  const checked = bullet
    ? CHECKED_BY_BULLET.get(rules?.label ?? '')
    : undefined;
  const listLevels = toListLevels(num.levels);
  const lr = listLevels?.[String(level + 1)];
  const covered =
    lr !== undefined &&
    ((listStyle !== undefined && lr.style === listStyle) ||
      (bullet && listStyle === undefined && lr.label !== undefined));
  const key = `${num.id}:${level}`;
  const restart = seen
    ? seen.has(key)
      ? undefined
      : num.startOverrides.get(level)
    : undefined;
  seen?.add(key);
  return defined({
    checked,
    indent: level + 1,
    listId: `abstract:${num.abstractId}`,
    listType:
      checked === undefined ? (bullet ? 'bulleted' : 'numbered') : 'task',
    listLevels,
    listStyle:
      listStyle === undefined || listStyle === 'disc' || covered
        ? undefined
        : listStyle,
    listRestart: bullet ? undefined : restart,
  });
};

export const createDocxNumberingResolver = (
  parts: Readonly<{ numbering?: X.XmlDocument; styles?: X.XmlDocument }>
) => {
  const styles = readStyles(parts.styles);
  const nums = readNums(parts.numbering, styles);
  return {
    forProperties: (pPr: X.XmlElement | undefined) => {
      if (nums.size === 0 || !pPr) return undefined;
      const n = readPPrNumbering(pPr, nums, styles);
      return n ? toDocxListItem(n) : undefined;
    },
  };
};

export const readDocxNumbering = (
  document: X.XmlDocument,
  parts: Readonly<{ numbering?: X.XmlDocument; styles?: X.XmlDocument }>
): ReadonlyMap<X.XmlElement, DocxListItem> => {
  const styles = readStyles(parts.styles);
  const nums = readNums(parts.numbering, styles);
  const items = new Map<X.XmlElement, DocxListItem>();
  if (nums.size === 0) return items;
  const seen = new Set<string>();
  for (const p of X.xmlElements(document)) {
    if (p.local !== 'p') continue;
    const n = readPPrNumbering(X.xmlFindChild(p, 'pPr'), nums, styles);
    if (n) items.set(p, toDocxListItem(n, seen));
  }
  return items;
};

export type NumberedListItem = Readonly<{
  level: number;
  levels?: ListElement['listLevels'];
  list: Readonly<{ id: string; root: string; story: string }>;
  marker:
    | Readonly<{ explicitStyle?: string; kind: 'bulleted'; style: string }>
    | Readonly<{
        explicitStyle?: string;
        kind: 'numbered';
        number: number;
        restart: boolean;
        style: string;
      }>
    | Readonly<{ checked: boolean; kind: 'task'; strikethrough: boolean }>;
}>;

export const toWordLevelRules = (
  listLevels: unknown
): Map<number, DocxListLevel> => {
  const rules = new Map<number, DocxListLevel>();
  if (typeof listLevels !== 'object' || listLevels === null) return rules;
  for (const [level, rule] of Object.entries(listLevels)) {
    if (/^[1-9]\d*$/.test(level) && typeof rule === 'object' && rule) {
      rules.set(Number(level) - 1, rule as DocxListLevel);
    }
  }
  return rules;
};

export const listTextIndent = (level: number) => level * 360 + 360;
const getBulletChar = (level: number) => BULLETS[level % BULLETS.length][0];
const toWordBullet = (
  style: string | undefined,
  label: string | undefined,
  level: number
) =>
  typeof label === 'string' && label.length > 0
    ? { font: 'Segoe UI Symbol', text: label }
    : {
        font: 'Symbol',
        text: BULLETS.find(([, k]) => k === style)?.[0] ?? getBulletChar(level),
      };
const toWordNumFmt = (style: string | undefined) => {
  const canon =
    style === 'lower-alpha-bracket-end'
      ? 'lower-alpha'
      : style === 'upper-alpha-bracket-end'
        ? 'upper-alpha'
        : style;
  return FORMATS.find(([, name]) => name === canon)?.[0] ?? 'decimal';
};
export const toWordLvlText = (style: string | undefined, level: number) =>
  style === 'upper-alpha-bracket-end' || style === 'lower-alpha-bracket-end'
    ? `%${level + 1})`
    : `%${level + 1}.`;

type PlateListDef = Readonly<{
  explicitStyles: Map<number, string>;
  firstKindByLevel: Map<number, 'ol' | 'ul'>;
  rules: ReadonlyMap<number, DocxListLevel>;
  styles: Map<number, string | undefined>;
}>;
type PlateListNum = {
  counters: Array<{ next: number; readonly numberingId: number } | undefined>;
  readonly definition: PlateListDef;
  readonly definitionId: number;
};

const NUM_OPEN = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:numbering xmlns:o="${X.NS.o}" xmlns:r="${X.NS.r}" xmlns:v="${X.NS.v}" xmlns:ve="${X.NS.ve}" xmlns:w="${X.NS.w}" xmlns:w10="${X.NS.w10}" xmlns:wne="${X.NS.wne}" xmlns:wp="${X.NS.wp}">`;

export class DocxNumberingRegistry {
  private lastId: number;
  private readonly objects: Array<
    Readonly<{
      marker?: Readonly<{ font: string; text: string }>;
      numberingId: number;
      plateList?: PlateListDef;
      type: 'ol' | 'ul';
    }>
  > = [];
  private readonly overrides: Array<
    Readonly<{
      abstractId: number;
      level: number;
      numberingId: number;
      start: number;
    }>
  > = [];
  private readonly plateLists = new Map<string, PlateListNum>();
  private readonly plateListsOfOtherKind = new Map<string, PlateListNum>();
  private readonly taskIds = new Map<boolean, number>();

  constructor(initialId = 0) {
    this.lastId = initialId;
  }

  private createPlateList(type: 'ol' | 'ul', levels: unknown): PlateListNum {
    this.lastId += 1;
    const definition: PlateListDef = {
      explicitStyles: new Map(),
      firstKindByLevel: new Map(),
      rules: toWordLevelRules(levels),
      styles: new Map(),
    };
    this.objects.push({
      numberingId: this.lastId,
      plateList: definition,
      type,
    });
    return { counters: [], definition, definitionId: this.lastId };
  }

  private pushOverride(abstractId: number, level: number, start: number) {
    this.lastId += 1;
    this.overrides.push({ abstractId, level, numberingId: this.lastId, start });
    return this.lastId;
  }

  private taskNumberingId(checked: boolean) {
    const existing = this.taskIds.get(checked);
    if (existing !== undefined) return existing;
    this.lastId += 1;
    this.objects.push({
      marker: { font: 'Segoe UI Symbol', text: checked ? '☑' : '☐' },
      numberingId: this.lastId,
      type: 'ul',
    });
    this.taskIds.set(checked, this.lastId);
    return this.lastId;
  }

  allocate(
    item: NumberedListItem
  ): Readonly<{ level: number; numberingId: number }> {
    const { level, levels, list, marker } = item;
    if (marker.kind === 'task') {
      return { level, numberingId: this.taskNumberingId(marker.checked) };
    }
    const type: 'ol' | 'ul' = marker.kind === 'numbered' ? 'ol' : 'ul';
    const listId = `${list.story}\0${list.root}\0${list.id}`;
    let state = this.plateLists.get(listId);
    if (!state) {
      state = this.createPlateList(type, levels);
      this.plateLists.set(listId, state);
    }
    const primary = state;
    if ((state.definition.firstKindByLevel.get(level) ?? type) !== type) {
      const key = `${type}:${listId}`;
      let other = this.plateListsOfOtherKind.get(key);
      if (
        !other ||
        (other.definition.firstKindByLevel.get(level) ?? type) !== type
      ) {
        other = this.createPlateList(type, levels);
        this.plateListsOfOtherKind.set(key, other);
      }
      state = other;
    }
    const { explicitStyles, firstKindByLevel, rules, styles } =
      state.definition;
    if (!firstKindByLevel.has(level)) firstKindByLevel.set(level, type);
    if (!styles.has(level)) {
      styles.set(level, marker.style);
      if (marker.explicitStyle !== undefined) {
        explicitStyles.set(level, marker.explicitStyle);
      }
    }
    for (const st of [
      primary,
      this.plateListsOfOtherKind.get(`ol:${listId}`),
      this.plateListsOfOtherKind.get(`ul:${listId}`),
    ]) {
      if (!st) continue;
      for (let d = level + 1; d < st.counters.length; d += 1) {
        if (level + 1 <= (st.definition.rules.get(d)?.restartAfter ?? d)) {
          st.counters[d] = undefined;
        }
      }
    }
    const start = marker.kind === 'numbered' ? marker.number : 1;
    const next = state.counters[level]?.next ?? rules.get(level)?.start ?? 1;
    let numberingId = state.counters[level]?.numberingId ?? state.definitionId;
    if (marker.kind === 'numbered' && (start !== next || marker.restart)) {
      numberingId = this.pushOverride(state.definitionId, level, start);
    }
    state.counters[level] = { next: start + 1, numberingId };
    return { level, numberingId };
  }

  allocateStatic(
    item: NumberedListItem
  ): Readonly<{ level: number; numberingId: number }> {
    const { level, levels, marker } = item;
    if (marker.kind === 'task') {
      return { level, numberingId: this.taskNumberingId(marker.checked) };
    }
    const type: 'ol' | 'ul' = marker.kind === 'numbered' ? 'ol' : 'ul';
    const state = this.createPlateList(type, levels);
    state.definition.firstKindByLevel.set(level, type);
    state.definition.styles.set(level, marker.style);
    if (marker.explicitStyle !== undefined) {
      state.definition.explicitStyles.set(level, marker.explicitStyle);
    }
    const numberingId =
      type === 'ol' && marker.kind === 'numbered' && marker.number !== 1
        ? this.pushOverride(state.definitionId, level, marker.number)
        : state.definitionId;
    return { level, numberingId };
  }

  toXml(): string {
    let absXml = '';
    let numXml = '';
    for (const { marker, numberingId, plateList, type } of this.objects) {
      let lvls = '';
      for (let level = 0; level < 9; level += 1) {
        const lt = plateList?.firstKindByLevel.get(level) ?? type;
        const kind = lt === 'ol' ? 'numbered' : 'bulleted';
        const rules = plateList?.rules.get(level);
        const expStyle = plateList?.explicitStyles.get(level);
        const rStyle = isCompatibleLevelStyle(kind, rules?.style)
          ? rules?.style
          : undefined;
        const rLabel = isCompatibleLevelLabel(kind, rules?.label)
          ? rules?.label
          : undefined;
        const style = expStyle ?? rStyle ?? plateList?.styles.get(level);
        const bm =
          lt === 'ul'
            ? (marker ??
              toWordBullet(
                style,
                expStyle !== undefined ? undefined : rLabel,
                level
              ))
            : undefined;
        const indent = listTextIndent(level);
        const fmt = lt === 'ol' ? toWordNumFmt(style) : 'bullet';
        const txt = X.escapeXmlAttr(
          lt === 'ol'
            ? (rLabel ?? toWordLvlText(style, level))
            : (bm?.text ?? getBulletChar(level))
        );
        const font = X.escapeXmlAttr(bm?.font ?? 'Symbol');
        lvls +=
          `<w:lvl w:ilvl="${level}"><w:start w:val="${plateList ? (rules?.start ?? 1) : 1}"/><w:numFmt w:val="${fmt}"/>${
            rules?.restartAfter !== undefined
              ? `<w:lvlRestart w:val="${rules.restartAfter}"/>`
              : ''
          }<w:lvlText w:val="${txt}"/><w:lvlJc w:val="left"/>` +
          `<w:pPr><w:tabs><w:tab w:pos="${indent}" w:val="num"/></w:tabs><w:ind w:hanging="360" w:left="${indent}"/></w:pPr>${
            lt === 'ul'
              ? `<w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:hint="default"/></w:rPr>`
              : ''
          }</w:lvl>`;
      }
      absXml += `<w:abstractNum w:abstractNumId="${numberingId}">${lvls}</w:abstractNum>`;
      numXml += `<w:num w:numId="${numberingId}"><w:abstractNumId w:val="${numberingId}"/></w:num>`;
    }
    for (const { abstractId, level, numberingId, start } of this.overrides) {
      numXml += `<w:num w:numId="${numberingId}"><w:abstractNumId w:val="${abstractId}"/><w:lvlOverride w:ilvl="${level}"><w:startOverride w:val="${start}"/></w:lvlOverride></w:num>`;
    }
    return `${NUM_OPEN}${absXml}${numXml}</w:numbering>`;
  }
}
