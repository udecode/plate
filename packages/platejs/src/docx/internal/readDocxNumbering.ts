import {
  xmlElements,
  xmlFindChild,
  xmlFindChildren,
  xmlGetAttribute,
  type XmlDocument,
  type XmlElement,
} from './xmlTree';

/** The list plugin's `ListLevel`, restated because `docx/import` cannot depend on the list feature. */
export type DocxListLevel = Readonly<{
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

const STYLE_BY_FORMAT: Readonly<Record<string, string>> = {
  decimalZero: 'decimal-leading-zero',
  lowerLetter: 'lower-alpha',
  lowerRoman: 'lower-roman',
  upperLetter: 'upper-alpha',
  upperRoman: 'upper-roman',
};

// Word draws these bullets from symbol fonts.
const STYLE_BY_BULLET: Readonly<Record<string, string>> = {
  o: 'circle',
  '': 'square',
  '': 'disc',
  '•': 'disc',
  '▪': 'square',
  '◦': 'circle',
};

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

const readLevel = (element: XmlElement): WordLevel => {
  const restart = integer(
    xmlGetAttribute(xmlFindChild(element, 'lvlRestart'), 'val')
  );
  const label = xmlGetAttribute(xmlFindChild(element, 'lvlText'), 'val');
  const style = xmlGetAttribute(xmlFindChild(element, 'pStyle'), 'val');

  return {
    format:
      xmlGetAttribute(xmlFindChild(element, 'numFmt'), 'val') ?? 'decimal',
    start: integer(xmlGetAttribute(xmlFindChild(element, 'start'), 'val')) ?? 1,
    ...(label === undefined ? {} : { label }),
    ...(restart === undefined ? {} : { restart }),
    ...(style === undefined ? {} : { style }),
  };
};

// Word ignores w:start and w:lvlRestart inside a level override (MS-OI29500
// 17.9.25 and 17.9.10).
const overrideLevel = (
  element: XmlElement,
  base: WordLevel | undefined
): WordLevel => {
  const format = xmlGetAttribute(xmlFindChild(element, 'numFmt'), 'val');
  const label = xmlGetAttribute(xmlFindChild(element, 'lvlText'), 'val');
  const style = xmlGetAttribute(xmlFindChild(element, 'pStyle'), 'val');

  return {
    ...base,
    format: format ?? base?.format ?? 'decimal',
    start: base?.start ?? 1,
    ...(label === undefined ? {} : { label }),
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
      basedOn: xmlGetAttribute(xmlFindChild(style, 'basedOn'), 'val'),
      numbering: numPr
        ? {
            level: integer(xmlGetAttribute(xmlFindChild(numPr, 'ilvl'), 'val')),
            numId: xmlGetAttribute(xmlFindChild(numPr, 'numId'), 'val'),
          }
        : undefined,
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

    const link = xmlGetAttribute(xmlFindChild(element, 'numStyleLink'), 'val');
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
      const start = integer(
        xmlGetAttribute(xmlFindChild(override, 'startOverride'), 'val')
      );

      if (level) levels.set(index, overrideLevel(level, levels.get(index)));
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
  let numId = xmlGetAttribute(xmlFindChild(numPr, 'numId'), 'val');
  let level = integer(xmlGetAttribute(xmlFindChild(numPr, 'ilvl'), 'val'));
  let styleId = xmlGetAttribute(xmlFindChild(properties, 'pStyle'), 'val');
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
    ? STYLE_BY_BULLET[rules?.label ?? '']
    : STYLE_BY_FORMAT[rules?.format ?? 'decimal'];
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
  let hasLevel0Format = false;
  let hasDeeperFormat = false;
  let hasAnyCustomNumberedLabel = false;
  let hasCustomBulletLabel = false;
  const bulletStyles = new Set<string>();

  for (const [index, level] of levels) {
    if (level.format === 'bullet') {
      if (CHECKED_BY_BULLET.has(level.label ?? '')) continue;
      const bulletStyle = STYLE_BY_BULLET[level.label ?? ''];

      if (bulletStyle) bulletStyles.add(bulletStyle);
      else if (level.label && level.label.length > 0) {
        hasCustomBulletLabel = true;
      }
      continue;
    }

    const mappedFormat = STYLE_BY_FORMAT[level.format];

    if (mappedFormat !== undefined) {
      if (index === 0) hasLevel0Format = true;
      else hasDeeperFormat = true;
    }
    if (level.label !== undefined && level.label !== `%${index + 1}.`) {
      hasAnyCustomNumberedLabel = true;
    }
  }

  const keepNumberedStyles =
    hasDeeperFormat || (hasLevel0Format && hasAnyCustomNumberedLabel);
  const keepBulletScheme = hasCustomBulletLabel || bulletStyles.size > 1;

  for (const [index, level] of levels) {
    if (level.format === 'bullet') {
      if (CHECKED_BY_BULLET.has(level.label ?? '')) continue;

      const bulletStyle = STYLE_BY_BULLET[level.label ?? ''];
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
      ? (STYLE_BY_FORMAT[level.format] ?? 'decimal')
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
