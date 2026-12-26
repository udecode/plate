import {
  isCompatibleLevelLabel,
  isCompatibleLevelStyle,
} from '../../internal/listAndTableHelpers.internal';
import { el, xmlDocument, type XmlRaw } from '../../internal/xmlWriter';
import type { DocxListItem } from './compileAst';
import { NS } from './ooxmlStaticParts';

export type LevelRules = Readonly<{
  label?: string;
  restartAfter?: number;
  start?: number;
  style?: string;
}>;

/** Convert Plate 1-based `listLevels` record into a 0-based Word level rule map. */
export const toWordLevelRules = (
  listLevels: unknown
): Map<number, LevelRules> => {
  const rules = new Map<number, LevelRules>();

  if (typeof listLevels !== 'object' || listLevels === null) return rules;
  for (const [level, rule] of Object.entries(listLevels)) {
    if (/^[1-9]\d*$/.test(level) && typeof rule === 'object' && rule) {
      rules.set(Number(level) - 1, rule as LevelRules);
    }
  }

  return rules;
};

export const listTextIndent = (level: number) => level * 360 + 360;

const getBulletChar = (level: number): string => {
  const bullets = ['\uF0B7', 'o', '\uF0A7'];

  return bullets[level % bullets.length];
};

const toWordBullet = (
  style: string | undefined,
  label: string | undefined,
  level: number
): Readonly<{ font: string; text: string }> => {
  if (typeof label === 'string' && label.length > 0) {
    return { font: 'Segoe UI Symbol', text: label };
  }
  switch (style) {
    case 'disc': {
      return { font: 'Symbol', text: '\uF0B7' };
    }
    case 'circle': {
      return { font: 'Symbol', text: 'o' };
    }
    case 'square': {
      return { font: 'Symbol', text: '\uF0A7' };
    }
    default: {
      return { font: 'Symbol', text: getBulletChar(level) };
    }
  }
};

const toWordNumFmt = (style: string | undefined): string => {
  switch (style) {
    case 'upper-roman': {
      return 'upperRoman';
    }
    case 'lower-roman': {
      return 'lowerRoman';
    }
    case 'upper-alpha':
    case 'upper-alpha-bracket-end': {
      return 'upperLetter';
    }
    case 'lower-alpha':
    case 'lower-alpha-bracket-end': {
      return 'lowerLetter';
    }
    case 'decimal-leading-zero': {
      return 'decimalZero';
    }
    default: {
      return 'decimal';
    }
  }
};

export const toWordLvlText = (
  style: string | undefined,
  level: number
): string => {
  switch (style) {
    case 'upper-alpha-bracket-end':
    case 'lower-alpha-bracket-end': {
      return `%${level + 1})`;
    }
    default: {
      return `%${level + 1}.`;
    }
  }
};

type PlateListDefinition = Readonly<{
  explicitStyles: Map<number, string>;
  firstKindByLevel: Map<number, 'ol' | 'ul'>;
  rules: ReadonlyMap<number, LevelRules>;
  styles: Map<number, string | undefined>;
}>;

type OpenCounter = {
  next: number;
  readonly numberingId: number;
};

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

  private createSimple(
    type: 'ol' | 'ul',
    marker?: NumberingObject['marker']
  ): number {
    this.lastId += 1;
    this.objects.push({ marker, numberingId: this.lastId, type });

    return this.lastId;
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

  private taskNumberingId(checked: boolean): number {
    const existing = this.taskIds.get(checked);

    if (existing !== undefined) return existing;
    const id = this.createSimple('ul', {
      font: 'Segoe UI Symbol',
      text: checked ? '☑' : '☐',
    });

    this.taskIds.set(checked, id);

    return id;
  }

  allocate(
    item: DocxListItem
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
    const resetDeeperCounters = (state: PlateListNumbering | undefined) => {
      if (!state) return;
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
    };
    resetDeeperCounters(primaryState);
    resetDeeperCounters(this.plateListsOfOtherKind.get(`ol:${listId}`));
    resetDeeperCounters(this.plateListsOfOtherKind.get(`ul:${listId}`));

    const start = marker.kind === 'numbered' ? marker.number : 1;
    const restart = marker.kind === 'numbered' && marker.restart;
    const next =
      listState.counters[level]?.next ?? rules.get(level)?.start ?? 1;
    let numberingId =
      listState.counters[level]?.numberingId ?? listState.definitionId;

    if (type === 'ol' && (start !== next || restart)) {
      this.lastId += 1;
      numberingId = this.lastId;
      this.overrides.push({
        abstractId: listState.definitionId,
        level,
        numberingId,
        start,
      });
    }

    const counter: OpenCounter = { next: start + 1, numberingId };

    listState.counters[level] = counter;

    return { level, numberingId };
  }

  allocateStatic(
    item: DocxListItem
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
    let numberingId = listState.definitionId;

    if (type === 'ol' && marker.kind === 'numbered' && marker.number !== 1) {
      this.lastId += 1;
      numberingId = this.lastId;
      this.overrides.push({
        abstractId: listState.definitionId,
        level,
        numberingId,
        start: marker.number,
      });
    }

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
        const observedStyle = plateList?.styles.get(level);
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
        const style = explicitStyle ?? compatibleRuleStyle ?? observedStyle;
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
            el('w:start', { 'w:val': plateList ? (rules?.start ?? 1) : 1 }),
            el('w:numFmt', {
              'w:val': levelType === 'ol' ? toWordNumFmt(style) : 'bullet',
            }),
            rules?.restartAfter !== undefined
              ? el('w:lvlRestart', { 'w:val': rules.restartAfter })
              : null,
            el('w:lvlText', {
              'w:val':
                levelType === 'ol'
                  ? (compatibleRuleLabel ?? toWordLvlText(style, level))
                  : (bulletMarker?.text ?? getBulletChar(level)),
            }),
            el('w:lvlJc', { 'w:val': 'left' }),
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
          el('w:abstractNumId', { 'w:val': numberingId }),
        ])
      );
    }

    for (const { abstractId, level, numberingId, start } of this.overrides) {
      numNodes.push(
        el('w:num', { 'w:numId': numberingId }, [
          el('w:abstractNumId', { 'w:val': abstractId }),
          el('w:lvlOverride', { 'w:ilvl': level }, [
            el('w:startOverride', { 'w:val': start }),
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
