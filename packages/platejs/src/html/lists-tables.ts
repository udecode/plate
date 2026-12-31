import {
  type ElementNode,
  isElementNode,
  type Json,
  type NodeJSON as Descendant,
} from '../core';
import { getOrInit, isObj } from '../core/plugin-utils';
import {
  isPlainListLevels,
  listKind,
  type ListMarker,
  type ListMarkerReader,
  num,
  NUMBERED_ONLY_LIST_STYLES,
  type ResolvedListLevels,
} from './engine/list';
import { NO_CSS, type Scope, tagOf } from './engine/read';
import { isUnsafeCssValue } from './engine/spec';
import { type HtmlLook, type HtmlShape, writeElement } from './engine/write';
import { canvasWhite, type Css } from './style';

export const OWN = 'data-editor-html-';
export type Own = Readonly<Record<string, Json | undefined>>;
export type ListHost = Readonly<{ isCode: boolean; props: Own; type: string }>;
export interface ListPlace {
  readonly depth: number;
  readonly element: Element;
  readonly host?: ListHost;
  readonly id: string;
  isFirst: boolean;
  readonly isNew: boolean;
  readonly tag: string;
}
export interface ReadScope extends Scope {
  readonly depth: number;
  readonly heading: number;
  readonly isCode: boolean;
  readonly isPre: boolean;
  readonly isRtl: boolean;
  readonly isShaded: boolean;
  readonly listId?: string;
  readonly weight: number;
}

const CSS_STYLE_RE =
  /^(?:circle|decimal(?:-leading-zero)?|disc|(?:lower|upper)-(?:alpha|roman)|square)$/;
export const isListTag = (tag: string) => /^[ou]l$/.test(tag);
export const hasClass = (el: Element, name: string) =>
  el.getAttribute('class')?.split(/\s+/).includes(name) ?? false;
export const integerOf = (v?: string | null) => {
  const n = v ? Number(v) : Number.NaN;
  return Number.isSafeInteger(n) ? n : undefined;
};
export const positiveOf = (v?: string | null) => {
  const n = v ? Number(v) : Number.NaN;
  return Number.isFinite(n) && n > 0 ? n : undefined;
};

const isBlankText = (node: Node) =>
  node.nodeType === 3 && !node.nodeValue?.trim();
const levelsOf = (json: string | null): ResolvedListLevels | undefined => {
  try {
    const l: unknown = json ? JSON.parse(json) : undefined;
    return isPlainListLevels(l) ? l : undefined;
  } catch {
    return undefined;
  }
};

export const onlyChildOf = (parent: Element): Element | null => {
  let only: Element | null = null;
  for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
    if (isBlankText(kid) || kid.nodeType === 8) continue;
    if (only || kid.nodeType !== 1) return null;
    only = kid as Element;
  }
  return only;
};

export const listInside = (parent: Element): Element | null => {
  let inner = onlyChildOf(parent);
  while (inner && tagOf(inner) === 'code') inner = onlyChildOf(inner);
  return inner && isListTag(tagOf(inner)) ? inner : null;
};

const findCheckbox = (parent: Element): Element | null => {
  for (let kid = parent.firstElementChild; kid; kid = kid.nextElementSibling) {
    const tag = tagOf(kid);
    if (isListTag(tag)) continue;
    if (
      tag === 'input'
        ? kid.getAttribute('type')?.toLowerCase() === 'checkbox'
        : hasClass(kid, 'checkbox')
    ) {
      return kid;
    }
    const nested = findCheckbox(kid);
    if (nested) return nested;
  }
  return null;
};

const findLead = (parent: Element): Node | null => {
  for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
    if (kid.nodeType === 3 && !isBlankText(kid)) return kid;
    if (kid.nodeType !== 1) continue;
    const isBox = /^(?:div|label|p|span)$/.test(tagOf(kid as Element));
    const lead = isBox ? findLead(kid as Element) : null;
    if (lead || !isBox) return lead;
  }
  return null;
};

export const takeCheckbox = (
  item: Element,
  listTag: string
): boolean | undefined => {
  if (/^(?:true|false)$/.test(item.getAttribute(`${OWN}checked`) ?? '')) {
    return undefined;
  }
  const box = findCheckbox(item);
  if (box) {
    const isInput = tagOf(box) === 'input';
    const next = box.nextSibling;
    box.remove();
    if (isInput && next?.nodeType === 3) {
      next.nodeValue = (next.nodeValue ?? '').trimStart();
    }
    return isInput ? box.hasAttribute('checked') : hasClass(box, 'checkbox-on');
  }
  const lead = listTag === 'ul' ? findLead(item) : null;
  const mark = /^\s*\[([ x])\](?:\s+|$)/i.exec(lead?.nodeValue ?? '');
  if (!lead || !mark) return undefined;
  lead.nodeValue = (lead.nodeValue ?? '').slice(mark[0].length);
  return mark[1] !== ' ';
};

export const createListReader = (
  {
    cssOf,
    indentOf,
  }: Readonly<{
    cssOf: (el: Element) => Css;
    indentOf: (el: Element, s: ReadScope) => Own;
  }>,
  readMarker: ListMarkerReader | undefined
) => {
  const [ids, starts] = [new Map<string, string>(), new Set<Descendant>()];
  let count = 0;
  const newId = (kind: 'list' | 'root') => {
    count += 1;
    return `${kind}_${count}`;
  };

  const listPropsOf = (
    el: Element,
    scope: ReadScope,
    list?: ListPlace,
    isChecked?: boolean
  ): Own | null => {
    if (!list && isChecked === undefined && !el.hasAttributes()) return null;
    const own = (n: string) => el.getAttribute(`${OWN}${n}`);
    const from = list?.element;
    const isItem = tagOf(el) === 'li';
    const listId = from?.getAttribute(`${OWN}list-id`);
    const id = own('list-id') || listId || undefined;
    const type = isChecked === undefined ? own('list-type') : 'task';
    const mark =
      isChecked === undefined
        ? (own('checked') ?? (list ? el.getAttribute('data-checked') : null))
        : String(isChecked);
    const style = own('list-style');
    const cssStyle = (
      cssOf(el)['list-style-type'] ??
      (from && cssOf(from)['list-style-type'])
    )
      ?.trim()
      .toLowerCase();
    const drawn = cssStyle === 'none' ? undefined : cssStyle;
    const aria = integerOf(el.getAttribute('aria-level')) ?? 0;
    const start = own('list-start');
    const isMarked = Boolean(id || type || start !== null);
    if (
      !list &&
      !isMarked &&
      mark === null &&
      !style &&
      !(isItem && (drawn || aria > 0))
    ) {
      return null;
    }
    const checked =
      mark === 'true' ? true : mark === 'false' ? false : undefined;
    const look = style || (isItem ? drawn : undefined);
    const listType =
      type && /^(?:bulleted|numbered|task)$/.test(type)
        ? type
        : checked !== undefined
          ? 'task'
          : list
            ? list.tag === 'ol'
              ? 'numbered'
              : 'bulleted'
            : look
              ? NUMBERED_ONLY_LIST_STYLES.has(look)
                ? 'numbered'
                : 'bulleted'
              : isItem && aria > 0
                ? 'bulleted'
                : undefined;
    const readsLook = (list || isItem) && !isMarked;
    const given =
      (readsLook && aria > 0 ? aria : undefined) ??
      integerOf(own('indent')) ??
      (list ? num(indentOf(el, scope).indent) : 0);
    const indent =
      given > 0 ? given : (list?.depth ?? (listType ? 1 : undefined));
    const isDef =
      (listType === 'bulleted' && drawn === 'disc') ||
      (listType === 'numbered' && drawn === 'decimal');
    const listStyle =
      listType === 'task'
        ? style === 'no-strikethrough' && style
        : style || (readsLook && !isDef && drawn);
    const first =
      list?.isFirst && !id && list.tag === 'ol'
        ? integerOf(from?.getAttribute('start'))
        : undefined;
    const listStart = integerOf(start) ?? (first === 1 ? undefined : first);
    const listRestart = integerOf(own('list-restart'));
    const listLevels = levelsOf(
      own('list-levels') ??
        (from && listId === id ? from.getAttribute(`${OWN}list-levels`) : null)
    );
    const name = id ? getOrInit(ids, id, () => newId('list')) : list?.id;
    const { indent: _, ...measures } = isMarked ? indentOf(el, scope) : {};
    const out = {
      ...measures,
      ...(checked !== undefined && { checked }),
      ...(indent !== undefined && { indent }),
      ...(name && { listId: name }),
      ...(listLevels && { listLevels }),
      ...(listRestart !== undefined && { listRestart }),
      ...(listStart !== undefined && { listStart }),
      ...(listStyle && { listStyle }),
      ...(listType && { listType }),
    };
    return list || Object.keys(out).length ? out : null;
  };

  const noteStart = (block: ElementNode, list: ListPlace) => {
    if (
      list.isNew &&
      list.tag === 'ol' &&
      block.listType === 'numbered' &&
      block.listStart &&
      block.listId === list.id &&
      list.element.getAttribute('start')
    ) {
      starts.add(block);
    }
  };

  const joinLists = (blocks: Descendant[]): Descendant[] => {
    if (!readMarker || !starts.size) return blocks;
    const [last, names, isJoined] = [
      new Map<unknown, ElementNode>(),
      new Map<unknown, unknown>(),
      new Set<Descendant>(),
    ];
    for (const block of blocks) {
      if (!isElementNode(block) || block.listType !== 'numbered') continue;
      const before = starts.has(block) ? last.get(block.indent) : undefined;
      if (
        before &&
        readMarker(blocks, before)?.ordinal === num(block.listStart) - 1
      ) {
        isJoined.add(block);
        names.set(block.listId, names.get(before.listId) ?? before.listId);
      }
      last.set(block.indent, block);
    }
    if (!names.size) return blocks;
    return blocks.map((b) => {
      if (!isElementNode(b) || !names.has(b.listId)) return b;
      const { listStart, ...rest } = b;
      const nextId = names.get(b.listId);
      return {
        ...rest,
        ...(listStart !== undefined && !isJoined.has(b) && { listStart }),
        ...(typeof nextId === 'string' ? { listId: nextId } : {}),
      };
    });
  };
  return { joinLists, listPropsOf, newId, noteStart };
};

export const createMarkerReader = (
  nodes: readonly Descendant[],
  read: ListMarkerReader | undefined
): ((node: ElementNode) => ListMarker | undefined) => {
  if (read) return (node) => read(nodes, node);
  let ordinals: ReadonlyMap<ElementNode, number> | undefined;
  return (node) => {
    const type = listKind(node);
    if (!type) return undefined;
    if (!ordinals) {
      const [lists, map] = [
        new Map<unknown, Map<number, number>>(),
        new Map<ElementNode, number>(),
      ];
      const visit = (kids: readonly Descendant[]) => {
        for (const n of kids) {
          if (!isElementNode(n)) continue;
          const k = listKind(n);
          if (k) {
            const depth = Math.max(1, num(n.indent, 1));
            const counts = getOrInit(lists, n.listId, () => new Map());
            for (const other of [...counts.keys()]) {
              if (other > depth) counts.delete(other);
            }
            if (k === 'numbered') {
              const last = counts.get(depth);
              const ord = num(
                n.listRestart,
                last === undefined ? num(n.listStart, 1) : last + 1
              );
              counts.set(depth, ord);
              map.set(n, ord);
            }
          }
          visit(n.children);
        }
      };
      visit(nodes);
      ordinals = map;
    }
    const rawStyle = node.listStyle ?? node.listStyleType;
    const style = typeof rawStyle === 'string' ? rawStyle : '';
    return {
      cssStyle: CSS_STYLE_RE.test(style) ? style : '',
      ordinal: ordinals.get(node),
      type,
    };
  };
};

export const readPlacement = (
  node: ElementNode,
  marker: ListMarker | undefined,
  { offset, unit }: Readonly<{ offset: number; unit: string }>
): HtmlLook & Readonly<{ says: readonly string[] }> => {
  const [attributes, css, says]: [
    Record<string, string>,
    Record<string, string>,
    string[],
  ] = [{}, {}, []];
  const note = (key: string, name: string, given: unknown = node[key]) => {
    if (
      typeof given === 'string' ||
      typeof given === 'number' ||
      typeof given === 'boolean'
    ) {
      says.push(key);
      attributes[`${OWN}${name}`] = `${given}`;
    }
  };
  const measure = (name: string, length: unknown) => {
    const ok =
      typeof length === 'number' &&
      Number.isFinite(length) &&
      /^[a-z%]+$/i.test(unit);
    if (ok) css[name] = `${length}${unit}`;
    return ok;
  };
  if (typeof node.indent === 'number') note('indent', 'indent');
  if (typeof node.indentStart === 'number') note('indentStart', 'indent-start');
  measure(
    'margin-left',
    node.indentStart ??
      (num(node.indent) ? num(node.indent) * offset : undefined)
  );
  if (measure('margin-right', node.indentEnd)) says.push('indentEnd');
  if (measure('text-indent', node.firstLineIndent)) {
    says.push('firstLineIndent');
  }
  if (!marker) return { attributes, css, says };
  says.push('listStyleType');
  note('listType', 'list-type', marker.type);
  note('listId', 'list-id', node.listId ?? 'default');
  note('listStart', 'list-start');
  note('listRestart', 'list-restart');
  note('checked', 'checked');
  note('listStyle', 'list-style');
  note(
    'listLevels',
    'list-levels',
    node.listLevels ? JSON.stringify(node.listLevels) : undefined
  );
  if (/^[a-z\d-]+$/i.test(marker.cssStyle)) {
    css['list-style-type'] = marker.cssStyle;
  }
  return { attributes, css, says };
};

export const writeListItem = (
  { ordinal, type }: ListMarker,
  { attributes, css }: HtmlLook,
  block: string
) =>
  writeElement(
    type === 'numbered' ? 'ol' : 'ul',
    { start: ordinal === undefined ? undefined : String(ordinal) },
    {},
    writeElement('li', attributes, css, block)
  );

type SpannedWidth = readonly [start: number, count: number, width: number];
type Border = Readonly<{ color?: string; style?: string; width?: number }>;
const [MAX_COLUMNS, MAX_ROWS, MAX_WORK] = [1000, 65_534, 10_000];
const SIDES = ['top', 'right', 'bottom', 'left'] as const;
const TABLE_LOOKS = [
  ['borderStyle', 'border-style', ['horizontal', 'none']],
  ['density', 'density', ['compact']],
  ['layout', 'layout', ['wide', 'full']],
  ['stickyHeader', 'sticky-header', ['true']],
  ['stickyColumn', 'sticky-column', ['true']],
  ['striped', 'striped', ['true']],
] as const;

const isPos = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v) && v > 0;
const isSafeCss = (v?: string): v is string =>
  Boolean(v && !isUnsafeCssValue(v));
const pixelsOf = (style?: string, attr?: string | null) => {
  const px = Number(/^([\d.]+)px$/i.exec(style ?? '')?.[1] ?? attr);
  return isPos(px) ? px : undefined;
};
const spanOf = (v: string | null, max: number, all = 1) => {
  const d = /^[\t\n\f\r ]*\+?(\d+)/.exec(v ?? '')?.[1];
  return d ? Math.min(Number(d) || all, max) : 1;
};
const kidsMatching = (parent: Element, tags: RegExp) => {
  const out: Element[] = [];
  for (let k = parent.firstElementChild; k; k = k.nextElementSibling) {
    if (tags.test(tagOf(k))) out.push(k);
  }
  return out;
};

const solveWidths = (
  exact: Array<number | null>,
  spans: SpannedWidth[]
): Array<number | null> => {
  if (!spans.length) return exact;
  const [widths, known] = [[...exact], exact.map(Boolean)];
  spans.sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
  for (let found = true; found;) {
    found = false;
    for (const [start, count, width] of spans) {
      const open: number[] = [];
      let rest = width;
      for (let at = start; at < start + count; at += 1) {
        if (known[at]) rest -= widths[at] ?? 0;
        else open.push(at);
      }
      if (open.length === 1 && rest > 0) {
        widths[open[0]] = rest;
        known[open[0]] = true;
        found = true;
      }
    }
  }
  for (let round = 0; round <= Math.max(64, widths.length); round += 1) {
    let solved = true;
    for (const [start, count, width] of spans) {
      let [open, rest] = [0, width];
      for (let at = start; at < start + count; at += 1) {
        rest -= widths[at] ?? 0;
        if (!exact[at]) open += 1;
      }
      if (!open || Math.abs(rest) < 1e-7) continue;
      solved = false;
      for (let at = start; at < start + count; at += 1) {
        if (!exact[at]) widths[at] = (widths[at] ?? 0) + rest / open;
      }
    }
    if (solved) {
      return widths.some((w) => w !== null && !isPos(w)) ? exact : widths;
    }
  }
  return exact;
};

const NO_BORDERS: Record<string, Border> = {};
const bordersOf = (css: Css, isClipboard: boolean): Record<string, Border> => {
  if (css === NO_CSS) return NO_BORDERS;
  const borders: Record<string, Border> = {};
  for (const s of SIDES) {
    const short = /^([\d.]+)px\s+(solid|dashed|dotted|double)\s+(.+)$/i.exec(
      css[`border-${s}`] ?? css.border ?? ''
    );
    const given = Number(short?.[1]);
    if (
      short &&
      (given > 0 || (given === 0 && !isClipboard)) &&
      isSafeCss(short[3])
    ) {
      borders[s] = { color: short[3], style: short[2], width: given };
      continue;
    }
    const [style, width, color] = [
      css[`border-${s}-style`]?.toLowerCase() ?? '',
      pixelsOf(css[`border-${s}-width`]),
      css[`border-${s}-color`],
    ];
    if (
      width &&
      /^(?:solid|dashed|dotted|double|groove|ridge|inset|outset)$/.test(style)
    ) {
      borders[s] = { ...(isSafeCss(color) && { color }), style, width };
    }
  }
  return borders;
};

export const readHtmlTable = (
  table: Element,
  {
    cellTypeOf,
    contentOf,
    cssOf,
    isClipboard,
    rowType,
  }: Readonly<{
    cellTypeOf: (isHeader: boolean) => string;
    contentOf: (cell: Element) => Descendant[];
    cssOf: (element: Element) => Css;
    isClipboard: boolean;
    rowType: string;
  }>
): ElementNode => {
  const [groups, columns]: [Element[][], Element[]] = [[], []];
  let loose: Element[] | null = null;
  for (const part of kidsMatching(
    table,
    /^(?:col|colgroup|t(?:body|foot|head|r))$/
  )) {
    const tag = tagOf(part);
    if (tag === 'col') columns.push(part);
    else if (tag === 'colgroup') columns.push(...kidsMatching(part, /^col$/));
    else if (tag === 'tr') {
      if (!loose) groups.push((loose = []));
      loose.push(part);
    } else {
      groups.push(kidsMatching(part, /^tr$/));
      loose = null;
    }
  }
  const widths: Array<number | null> = [];
  for (const col of columns) {
    const w = pixelsOf(cssOf(col).width, col.getAttribute('width'));
    const c = spanOf(col.getAttribute('span'), MAX_COLUMNS - widths.length);
    for (let i = 0; i < c && widths.length < MAX_COLUMNS; i += 1) {
      widths.push(w ?? null);
    }
  }
  const [spans, rows]: [SpannedWidth[], ElementNode[]] = [[], []];
  let work = 0;
  for (const group of groups) {
    const taken: number[] = [];
    const cellsOf = group.map((r) => kidsMatching(r, /^t[dh]$/));
    for (const [at, row] of group.entries()) {
      const cells: ElementNode[] = [];
      let col = 0;
      for (const [idx, cell] of cellsOf[at].entries()) {
        const hasAttrs = cell.hasAttributes();
        const css = hasAttrs ? cssOf(cell) : NO_CSS;
        const rowSpan = hasAttrs
          ? spanOf(
              cell.getAttribute('rowspan'),
              group === groups.at(-1) ? MAX_ROWS : group.length - at,
              group.length - at
            )
          : 1;
        const wanted = hasAttrs
          ? Math.max(
              1,
              Math.min(
                spanOf(cell.getAttribute('colspan'), MAX_COLUMNS),
                MAX_COLUMNS -
                  col -
                  (rowSpan > 1 && cellsOf[at + 1]?.length ? 1 : 0)
              )
            )
          : 1;
        let free = 0;
        while (col + free < MAX_COLUMNS && free < wanted) {
          if (taken[col + free] > at) {
            col += free + 1;
            free = 0;
          } else free += 1;
        }
        if (!free) break;
        const colSpan = Math.min(
          free,
          Math.max(1, MAX_COLUMNS - col - (cellsOf[at].length - idx - 1))
        );
        for (let next = col; next < col + colSpan; next += 1) {
          taken[next] = at + rowSpan;
        }
        while (widths.length < col + colSpan) widths.push(null);
        const w = hasAttrs
          ? pixelsOf(css.width, cell.getAttribute('width'))
          : undefined;
        if (w && colSpan === 1) widths[col] ??= w;
        else if (w && work <= MAX_WORK) {
          work += colSpan;
          spans.push([col, colSpan, w]);
        }
        const content = contentOf(cell);
        const isH = tagOf(cell) === 'th';
        if (!hasAttrs) {
          cells.push({
            children: content.length
              ? content
              : [{ children: [{ text: '' }], type: 'paragraph' }],
            type: cellTypeOf(isH),
            ...(isH && { header: true }),
          });
          col += colSpan;
          continue;
        }
        const [align, color, borders] = [
          css['vertical-align'],
          css['background-color'],
          bordersOf(css, isClipboard),
        ];
        cells.push({
          children: content.length
            ? content
            : [{ children: [{ text: '' }], type: 'paragraph' }],
          type: cellTypeOf(isH),
          ...(isH && { header: true }),
          ...(colSpan > 1 && { colSpan }),
          ...(rowSpan > 1 && { rowSpan }),
          ...((align === 'middle' || align === 'bottom') && {
            verticalAlign: align,
          }),
          ...(!(isClipboard && color && canvasWhite(color)) &&
            isSafeCss(color) && { backgroundColor: color }),
          ...(Object.keys(borders).length && { borders }),
        });
        col += colSpan;
      }
      const height = row.hasAttributes()
        ? pixelsOf(cssOf(row).height, row.getAttribute('height'))
        : undefined;
      rows.push({ children: cells, type: rowType, ...(height && { height }) });
    }
  }
  const colWidths = work > MAX_WORK ? widths : solveWidths(widths, spans);
  const marginLeft = pixelsOf(cssOf(table)['margin-left']);
  const looks: Record<string, unknown> = {};
  for (const [k, name, vals] of TABLE_LOOKS) {
    const v = table.getAttribute(`${OWN}${name}`);
    if (vals.some((x) => x === v)) looks[k] = v === 'true' || v;
  }
  return {
    children: rows,
    type: 'table',
    ...looks,
    ...(marginLeft && { marginLeft }),
    ...(colWidths.some(isPos) && { columnWidths: colWidths }),
  };
};

export const tableShapeOf = (node: ElementNode): HtmlShape | null => {
  if (node.type === 'table') {
    const attributes: Record<string, string> = {};
    for (const [k, name, vals] of TABLE_LOOKS) {
      const raw = node[k];
      const v =
        typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
      if (v && vals.some((x) => x === v)) attributes[`${OWN}${name}`] = v;
    }
    const cols = (Array.isArray(node.columnWidths) ? node.columnWidths : [])
      .slice(0, MAX_COLUMNS)
      .map((w) => (isPos(w) ? `<col style="width: ${w}px">` : '<col>'))
      .join('');
    return {
      attributes,
      css: isPos(node.marginLeft)
        ? { 'margin-left': `${node.marginLeft}px` }
        : {},
      inner: (c) =>
        `${cols && `<colgroup>${cols}</colgroup>`}<tbody>${c}</tbody>`,
      says: ['columnWidths', 'marginLeft', ...TABLE_LOOKS.map(([k]) => k)],
      tag: 'table',
    };
  }
  if (node.type === 'tableRow' || node.type === 'tr') {
    return {
      css: isPos(node.height) ? { height: `${node.height}px` } : {},
      says: ['height'],
      tag: 'tr',
    };
  }
  if (node.type === 'tableCell' || node.type === 'td' || node.type === 'th') {
    const [attributes, css]: [Record<string, string>, Record<string, string>] =
      [{}, {}];
    if (
      typeof node.backgroundColor === 'string' &&
      isSafeCss(node.backgroundColor)
    ) {
      css['background-color'] = node.backgroundColor;
    }
    if (node.verticalAlign === 'middle' || node.verticalAlign === 'bottom') {
      css['vertical-align'] = node.verticalAlign;
    }
    for (const s of isObj(node.borders) ? SIDES : []) {
      const b = (node.borders as Readonly<Record<string, Border>>)[s];
      if (!isObj(b)) continue;
      const line = `${b.width ?? 1}px ${b.style ?? 'solid'} ${b.color ?? 'currentColor'}`;
      if (isSafeCss(line)) css[`border-${s}`] = line;
    }
    if (isPos(node.colSpan) && node.colSpan > 1) {
      attributes.colspan = String(Math.min(MAX_COLUMNS, node.colSpan));
    }
    if (isPos(node.rowSpan) && node.rowSpan > 1) {
      attributes.rowspan = String(Math.min(MAX_ROWS, node.rowSpan));
    }
    return {
      attributes,
      css,
      says: [
        'backgroundColor',
        'borders',
        'colSpan',
        'header',
        'rowSpan',
        'verticalAlign',
      ],
      tag: node.header === true || node.type === 'th' ? 'th' : 'td',
    };
  }
  return null;
};
