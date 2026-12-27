import {
  type ListElement,
  isCompatibleLevelLabel,
  isCompatibleLevelStyle,
} from './listAndTableHelpers.internal';
import {
  NS,
  wordVal,
  el,
  xmlDocument,
  type XmlRaw,
  xmlElements,
  xmlFindChild,
  xmlFindChildren,
  xmlGetAttribute,
  type XmlDocument,
  type XmlElement,
} from './xmlTree';

/** The list plugin's `ListLevel`, restated because `docx/import` cannot depend on the list feature. */
type DocxListLevel = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;

/** The list facts one numbered Word paragraph maps to. */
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
const bulletStyleFor = (label: string | undefined) => {
  if (label === '•') return 'disc';
  if (label === '▪') return 'square';
  if (label === '◦') return 'circle';
  return BULLETS.find(([glyph]) => glyph === label)?.[1];
};
const numberStyleFor = (format: string | undefined) =>
  FORMATS.find(([word]) => word === format)?.[1];

// Plate's export draws a to-do level's bullet as ☑ or ☐.
const CHECKED_BY_BULLET: ReadonlyMap<string, boolean> = new Map([
  ['☐', false],
  ['☑', true],
  ['☒', true],
]);

const integer = (value: string | undefined) => {
  if (value === undefined || value.trim() === '') return undefined;

  const parsed = Number(value);

  return Number.isSafeInteger(parsed) ? parsed : undefined;
};

const childVal = (element: XmlElement | undefined, name: string) =>
  xmlGetAttribute(xmlFindChild(element, name), 'val');

// Word ignores start and lvlRestart inside a level override (MS-OI29500 17.9.25 and 17.9.10).
const readLevel = (
  element: XmlElement,
  override?: { base?: WordLevel }
): WordLevel => {
  const base = override?.base;
  const restart = override
    ? base?.restart
    : integer(childVal(element, 'lvlRestart'));
  const label = childVal(element, 'lvlText') ?? base?.label;
  const style = childVal(element, 'pStyle') ?? base?.style;
  return {
    format: childVal(element, 'numFmt') ?? base?.format ?? 'decimal',
    start: (override ? base?.start : integer(childVal(element, 'start'))) ?? 1,
    ...(label === undefined ? {} : { label }),
    ...(restart === undefined ? {} : { restart }),
    ...(style === undefined ? {} : { style }),
  };
};
const readLevels = (element: XmlElement | undefined) => {
  const levels = new Map<number, WordLevel>();

  for (const level of xmlFindChildren(element, 'lvl')) {
    const index = integer(xmlGetAttribute(level, 'ilvl'));

    if (index !== undefined) levels.set(index, readLevel(level));
  }

  return levels;
};

type StyleNumbering = Readonly<{ level?: number; numId?: string }>;

export const buildNumPrXml = (
  listPlacement: Readonly<{ level: number; numberingId: number }>
): XmlRaw =>
  el('w:numPr', undefined, [
    wordVal('ilvl', listPlacement.level),
    wordVal('numId', listPlacement.numberingId),
  ]);

const readNumPr = (numPr: XmlElement): StyleNumbering => ({
  level: integer(childVal(numPr, 'ilvl')),
  numId: childVal(numPr, 'numId'),
});

const readStyles = (styles: XmlDocument | undefined) => {
  const byId = new Map<
    string,
    Readonly<{ basedOn?: string; numbering?: StyleNumbering }>
  >();

  for (const style of styles
    ? xmlElements(styles).filter((element) => element.local === 'style')
    : []) {
    const id = xmlGetAttribute(style, 'styleId');

    if (!id) continue;

    const numPr = xmlFindChild(xmlFindChild(style, 'pPr'), 'numPr');

    byId.set(id, {
      basedOn: childVal(style, 'basedOn'),
      numbering: numPr ? readNumPr(numPr) : undefined,
    });
  }

  return byId;
};

const readNums = (
  numbering: XmlDocument | undefined,
  styles: ReturnType<typeof readStyles>
) => {
  const nums = new Map<string, WordNum>();

  if (!numbering) return nums;

  const abstracts = new Map<string, XmlElement>();
  const numElements = new Map<string, XmlElement>();

  for (const element of xmlElements(numbering)) {
    if (element.local === 'abstractNum') {
      const id = xmlGetAttribute(element, 'abstractNumId');

      if (id !== undefined) abstracts.set(id, element);
    } else if (element.local === 'num') {
      const id = xmlGetAttribute(element, 'numId');

      if (id !== undefined) numElements.set(id, element);
    }
  }

  const resolveStyleNumId = (
    styleId: string | undefined
  ): string | undefined => {
    const visited = new Set<string>();
    let current = styleId;

    while (current && !visited.has(current)) {
      visited.add(current);
      const style = styles.get(current);

      if (!style) return undefined;
      if (style.numbering?.numId) return style.numbering.numId;
      current = style.basedOn;
    }

    return undefined;
  };

  // A list style's abstract definition holds no levels; it links to a style
  // whose numbering names the definition that does.
  const resolveAbstract = (
    id: string,
    seen = new Set<string>()
  ): { element: XmlElement | undefined; id: string } => {
    const element = abstracts.get(id);

    if (!element || seen.has(id)) return { element, id };
    seen.add(id);

    const link = childVal(element, 'numStyleLink');
    const linkedNum = resolveStyleNumId(link);
    const linkedAbstract = linkedNum
      ? xmlGetAttribute(
          xmlFindChild(numElements.get(linkedNum), 'abstractNumId'),
          'val'
        )
      : undefined;

    return linkedAbstract === undefined
      ? { element, id }
      : resolveAbstract(linkedAbstract, seen);
  };

  for (const [id, element] of numElements) {
    const abstractRef = xmlGetAttribute(
      xmlFindChild(element, 'abstractNumId'),
      'val'
    );

    if (abstractRef === undefined) continue;

    const abstract = resolveAbstract(abstractRef);
    const levels = readLevels(abstract.element);
    const startOverrides = new Map<number, number>();

    for (const override of xmlFindChildren(element, 'lvlOverride')) {
      const index = integer(xmlGetAttribute(override, 'ilvl'));

      if (index === undefined) continue;

      const level = xmlFindChild(override, 'lvl');
      const start = integer(childVal(override, 'startOverride'));

      if (level) {
        levels.set(index, readLevel(level, { base: levels.get(index) }));
      }
      if (start !== undefined) startOverrides.set(index, start);
    }
    nums.set(id, { abstractId: abstract.id, id, levels, startOverrides });
  }

  return nums;
};

const readParagraphPropertiesNumbering = (
  properties: XmlElement | undefined,
  nums: ReadonlyMap<string, WordNum>,
  styles: ReturnType<typeof readStyles>
): NumberedParagraph | undefined => {
  const numPr = xmlFindChild(properties, 'numPr');
  let { numId, level } = numPr ? readNumPr(numPr) : {};
  let styleId = childVal(properties, 'pStyle');
  const paragraphStyle = styleId;
  const seen = new Set<string>();

  while ((numId === undefined || level === undefined) && styleId) {
    if (seen.has(styleId)) break;
    seen.add(styleId);

    const style = styles.get(styleId);

    numId ??= style?.numbering?.numId;
    level ??= style?.numbering?.level;
    styleId = style?.basedOn;
  }

  const num = numId === undefined ? undefined : nums.get(numId);

  if (!num) return undefined;
  if (level === undefined && paragraphStyle) {
    for (const [index, candidate] of num.levels) {
      if (candidate.style === paragraphStyle) level = index;
    }
  }

  return { level: level ?? 0, num };
};

const toDocxListItem = (
  numbered: NumberedParagraph,
  seen?: Set<string>
): DocxListItem => {
  const { level, num } = numbered;
  const rules = num.levels.get(level);
  const bullet = rules?.format === 'bullet';
  const listStyle = bullet
    ? bulletStyleFor(rules?.label)
    : numberStyleFor(rules?.format);
  const checked = bullet
    ? CHECKED_BY_BULLET.get(rules?.label ?? '')
    : undefined;
  const listLevels = toListLevels(num.levels);
  const levelRule = listLevels?.[String(level + 1)];
  const styleCoveredByLevel =
    levelRule !== undefined &&
    ((listStyle !== undefined && levelRule.style === listStyle) ||
      (bullet && listStyle === undefined && levelRule.label !== undefined));
  // Word counts every instance of a definition in one sequence per level,
  // and an instance's start override resets it at the instance's first
  // paragraph there (MS-DOC 2.4.6.4), which a restart on that item counts.
  const key = `${num.id}:${level}`;
  const restart = seen
    ? seen.has(key)
      ? undefined
      : num.startOverrides.get(level)
    : undefined;

  seen?.add(key);

  return {
    ...(checked === undefined ? {} : { checked }),
    indent: level + 1,
    listId: `abstract:${num.abstractId}`,
    listType:
      checked === undefined ? (bullet ? 'bulleted' : 'numbered') : 'task',
    ...(listLevels ? { listLevels } : {}),
    ...(listStyle === undefined || listStyle === 'disc' || styleCoveredByLevel
      ? {}
      : { listStyle }),
    ...(restart === undefined || bullet ? {} : { listRestart: restart }),
  };
};

export const createDocxNumberingResolver = (
  parts: Readonly<{ numbering?: XmlDocument; styles?: XmlDocument }>
): Readonly<{
  forProperties: (
    properties: XmlElement | undefined
  ) => DocxListItem | undefined;
}> => {
  const styles = readStyles(parts.styles);
  const nums = readNums(parts.numbering, styles);

  return {
    forProperties: (properties) => {
      if (nums.size === 0 || !properties) return undefined;
      const numbered = readParagraphPropertiesNumbering(
        properties,
        nums,
        styles
      );

      return numbered ? toDocxListItem(numbered) : undefined;
    },
  };
};

const readParagraphNumbering = (
  paragraph: XmlElement,
  nums: ReadonlyMap<string, WordNum>,
  styles: ReturnType<typeof readStyles>
): NumberedParagraph | undefined =>
  readParagraphPropertiesNumbering(
    xmlFindChild(paragraph, 'pPr'),
    nums,
    styles
  );

const toListLevels = (levels: ReadonlyMap<number, WordLevel>) => {
  const result: Record<string, DocxListLevel> = {};
  let hasDeeperFormat = false;
  let hasCustomBulletLabel = false;
  const bulletStyles = new Set<string>();

  for (const [index, level] of levels) {
    if (level.format === 'bullet') {
      if (CHECKED_BY_BULLET.has(level.label ?? '')) continue;
      const bulletStyle = bulletStyleFor(level.label);

      if (bulletStyle) bulletStyles.add(bulletStyle);
      else if (level.label && level.label.length > 0) {
        hasCustomBulletLabel = true;
      }
      continue;
    }

    if (
      index > 0 &&
      (numberStyleFor(level.format) !== undefined ||
        (level.label !== undefined && level.label !== `%${index + 1}.`))
    ) {
      hasDeeperFormat = true;
    }
  }

  const keepNumberedStyles = hasDeeperFormat;
  const keepBulletScheme = hasCustomBulletLabel || bulletStyles.size > 1;

  for (const [index, level] of levels) {
    if (level.format === 'bullet') {
      if (CHECKED_BY_BULLET.has(level.label ?? '')) continue;

      const bulletStyle = bulletStyleFor(level.label);
      const customBulletLabel =
        bulletStyle === undefined && level.label && level.label.length > 0
          ? level.label
          : undefined;
      const entry: DocxListLevel = {
        ...(customBulletLabel === undefined
          ? {}
          : { label: customBulletLabel }),
        ...(level.restart === undefined ? {} : { restartAfter: level.restart }),
        ...(keepBulletScheme && bulletStyle !== undefined
          ? { style: bulletStyle }
          : {}),
      };

      if (Object.keys(entry).length > 0) result[String(index + 1)] = entry;
      continue;
    }

    // A level's own `%N.` adds nothing to the marker Plate draws.
    const label = level.label === `%${index + 1}.` ? undefined : level.label;
    const style = keepNumberedStyles
      ? (numberStyleFor(level.format) ?? 'decimal')
      : undefined;
    const entry: DocxListLevel = {
      ...(label === undefined ? {} : { label }),
      ...(level.restart === undefined ? {} : { restartAfter: level.restart }),
      ...(level.start === 1 ? {} : { start: level.start }),
      ...(style === undefined ? {} : { style }),
    };

    if (Object.keys(entry).length > 0) result[String(index + 1)] = entry;
  }

  return Object.keys(result).length > 0 ? result : undefined;
};

export const readDocxNumbering = (
  document: XmlDocument,
  parts: Readonly<{ numbering?: XmlDocument; styles?: XmlDocument }>
): ReadonlyMap<XmlElement, DocxListItem> => {
  const styles = readStyles(parts.styles);
  const nums = readNums(parts.numbering, styles);
  const items = new Map<XmlElement, DocxListItem>();
  const seen = new Set<string>();

  if (nums.size === 0) return items;

  for (const paragraph of xmlElements(document)) {
    if (paragraph.local !== 'p') continue;

    const numbered = readParagraphNumbering(paragraph, nums, styles);

    if (!numbered) continue;

    items.set(paragraph, toDocxListItem(numbered, seen));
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

/** Convert Plate 1-based `listLevels` record into a 0-based Word level rule map. */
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
): Readonly<{ font: string; text: string }> =>
  typeof label === 'string' && label.length > 0
    ? { font: 'Segoe UI Symbol', text: label }
    : {
        font: 'Symbol',
        text:
          BULLETS.find(([, key]) => key === style)?.[0] ?? getBulletChar(level),
      };

const toWordNumFmt = (style: string | undefined) => {
  const canonical =
    style === 'lower-alpha-bracket-end'
      ? 'lower-alpha'
      : style === 'upper-alpha-bracket-end'
        ? 'upper-alpha'
        : style;
  return FORMATS.find(([, name]) => name === canonical)?.[0] ?? 'decimal';
};
export const toWordLvlText = (
  style: string | undefined,
  level: number
): string =>
  style === 'upper-alpha-bracket-end' || style === 'lower-alpha-bracket-end'
    ? `%${level + 1})`
    : `%${level + 1}.`;

type PlateListDefinition = Readonly<{
  explicitStyles: Map<number, string>;
  firstKindByLevel: Map<number, 'ol' | 'ul'>;
  rules: ReadonlyMap<number, DocxListLevel>;
  styles: Map<number, string | undefined>;
}>;

type OpenCounter = { next: number; readonly numberingId: number };

type PlateListNumbering = {
  counters: Array<OpenCounter | undefined>;
  readonly definition: PlateListDefinition;
  readonly definitionId: number;
};

type NumberingObject = Readonly<{
  marker?: Readonly<{ font: string; text: string }>;
  numberingId: number;
  plateList?: PlateListDefinition;
  type: 'ol' | 'ul';
}>;

type NumberingOverride = Readonly<{
  abstractId: number;
  level: number;
  numberingId: number;
  start: number;
}>;

export class DocxNumberingRegistry {
  private lastId: number;
  private readonly objects: NumberingObject[] = [];
  private readonly overrides: NumberingOverride[] = [];
  private readonly plateLists = new Map<string, PlateListNumbering>();
  private readonly plateListsOfOtherKind = new Map<
    string,
    PlateListNumbering
  >();
  private readonly taskIds = new Map<boolean, number>();

  constructor(initialId = 0) {
    this.lastId = initialId;
  }

  private createPlateList(
    type: 'ol' | 'ul',
    levels: unknown
  ): PlateListNumbering {
    this.lastId += 1;
    const definition: PlateListDefinition = {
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

  private taskNumberingId(checked: boolean): number {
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
    const listId = [list.story, list.root, list.id].join('\0');
    let listState = this.plateLists.get(listId);

    if (!listState) {
      listState = this.createPlateList(type, levels);
      this.plateLists.set(listId, listState);
    }
    const primaryState = listState;

    if ((listState.definition.firstKindByLevel.get(level) ?? type) !== type) {
      const otherKey = `${type}:${listId}`;
      let other = this.plateListsOfOtherKind.get(otherKey);

      if (
        !other ||
        (other.definition.firstKindByLevel.get(level) ?? type) !== type
      ) {
        other = this.createPlateList(type, levels);
        this.plateListsOfOtherKind.set(otherKey, other);
      }
      listState = other;
    }

    const { explicitStyles, firstKindByLevel, rules, styles } =
      listState.definition;

    if (!firstKindByLevel.has(level)) firstKindByLevel.set(level, type);
    if (!styles.has(level)) {
      styles.set(level, marker.style);
      if (marker.explicitStyle !== undefined) {
        explicitStyles.set(level, marker.explicitStyle);
      }
    }
    for (const state of [
      primaryState,
      this.plateListsOfOtherKind.get(`ol:${listId}`),
      this.plateListsOfOtherKind.get(`ul:${listId}`),
    ]) {
      if (!state) continue;
      for (
        let deeper = level + 1;
        deeper < state.counters.length;
        deeper += 1
      ) {
        if (
          level + 1 <=
          (state.definition.rules.get(deeper)?.restartAfter ?? deeper)
        ) {
          state.counters[deeper] = undefined;
        }
      }
    }

    const start = marker.kind === 'numbered' ? marker.number : 1;
    const restart = marker.kind === 'numbered' && marker.restart;
    const next =
      listState.counters[level]?.next ?? rules.get(level)?.start ?? 1;
    let numberingId =
      listState.counters[level]?.numberingId ?? listState.definitionId;

    if (type === 'ol' && (start !== next || restart)) {
      numberingId = this.pushOverride(listState.definitionId, level, start);
    }
    listState.counters[level] = { next: start + 1, numberingId };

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
    const listState = this.createPlateList(type, levels);

    listState.definition.firstKindByLevel.set(level, type);
    listState.definition.styles.set(level, marker.style);
    if (marker.explicitStyle !== undefined) {
      listState.definition.explicitStyles.set(level, marker.explicitStyle);
    }
    const numberingId =
      type === 'ol' && marker.kind === 'numbered' && marker.number !== 1
        ? this.pushOverride(listState.definitionId, level, marker.number)
        : listState.definitionId;

    return { level, numberingId };
  }

  toXml(): string {
    const abstractNodes: XmlRaw[] = [];
    const numNodes: XmlRaw[] = [];

    for (const { marker, numberingId, plateList, type } of this.objects) {
      const levels: XmlRaw[] = [];

      for (let level = 0; level < 9; level += 1) {
        const levelType = plateList?.firstKindByLevel.get(level) ?? type;
        const listKind = levelType === 'ol' ? 'numbered' : 'bulleted';
        const rules = plateList?.rules.get(level);
        const explicitStyle = plateList?.explicitStyles.get(level);
        const compatibleRuleStyle = isCompatibleLevelStyle(
          listKind,
          rules?.style
        )
          ? rules?.style
          : undefined;
        const compatibleRuleLabel = isCompatibleLevelLabel(
          listKind,
          rules?.label
        )
          ? rules?.label
          : undefined;
        const style =
          explicitStyle ?? compatibleRuleStyle ?? plateList?.styles.get(level);
        const bulletMarker =
          levelType === 'ul'
            ? (marker ??
              toWordBullet(
                style,
                explicitStyle !== undefined ? undefined : compatibleRuleLabel,
                level
              ))
            : undefined;
        const indent = listTextIndent(level);

        levels.push(
          el('w:lvl', { 'w:ilvl': level }, [
            wordVal('start', plateList ? (rules?.start ?? 1) : 1),
            el('w:numFmt', {
              'w:val': levelType === 'ol' ? toWordNumFmt(style) : 'bullet',
            }),
            rules?.restartAfter !== undefined
              ? wordVal('lvlRestart', rules.restartAfter)
              : null,
            el('w:lvlText', {
              'w:val':
                levelType === 'ol'
                  ? (compatibleRuleLabel ?? toWordLvlText(style, level))
                  : (bulletMarker?.text ?? getBulletChar(level)),
            }),
            wordVal('lvlJc', 'left'),
            el('w:pPr', undefined, [
              el('w:tabs', undefined, [
                el('w:tab', { 'w:pos': indent, 'w:val': 'num' }),
              ]),
              el('w:ind', { 'w:hanging': '360', 'w:left': indent }),
            ]),
            levelType === 'ul'
              ? el('w:rPr', undefined, [
                  el('w:rFonts', {
                    'w:ascii': bulletMarker?.font ?? 'Symbol',
                    'w:hAnsi': bulletMarker?.font ?? 'Symbol',
                    'w:hint': 'default',
                  }),
                ])
              : null,
          ])
        );
      }

      abstractNodes.push(
        el('w:abstractNum', { 'w:abstractNumId': numberingId }, levels)
      );
      numNodes.push(
        el('w:num', { 'w:numId': numberingId }, [
          wordVal('abstractNumId', numberingId),
        ])
      );
    }

    for (const { abstractId, level, numberingId, start } of this.overrides) {
      numNodes.push(
        el('w:num', { 'w:numId': numberingId }, [
          wordVal('abstractNumId', abstractId),
          el('w:lvlOverride', { 'w:ilvl': level }, [
            wordVal('startOverride', start),
          ]),
        ])
      );
    }

    return xmlDocument(
      el(
        'w:numbering',
        {
          'xmlns:o': NS.o,
          'xmlns:r': NS.r,
          'xmlns:v': NS.v,
          'xmlns:ve': NS.ve,
          'xmlns:w': NS.w,
          'xmlns:w10': NS.w10,
          'xmlns:wne': NS.wne,
          'xmlns:wp': NS.wp,
        },
        [...abstractNodes, ...numNodes]
      )
    );
  }
}
