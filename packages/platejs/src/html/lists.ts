import { type Descendant, type ElementNode, isElementNode } from '../core';
import { getOrInit } from '../core/plugin-utils';
import { tagOf } from './engine/read';
import { type HtmlLook, writeElement } from './engine/write';
import {
  isPlainListLevels,
  listKind,
  type ListMarker,
  type ListMarkerReader,
  num,
  NUMBERED_ONLY_LIST_STYLES,
  type ResolvedListLevels,
} from './list-shared';
import {
  hasClass,
  integerOf,
  type Own,
  OWN,
  type PropertyReader,
  type ReadScope,
} from './properties';

/** The block that a list stands in, as in `<h1><ul>…</ul></h1>`. */
export type ListHost = Readonly<{ isCode: boolean; props: Own; type: string }>;

/** A list whose items the reader walks. */
export interface ListPlace {
  readonly depth: number;
  readonly element: Element;
  readonly host?: ListHost;
  readonly id: string;
  isFirst: boolean;
  /** Whether no list around it has the same id. */
  readonly isNew: boolean;
  readonly tag: string;
}

const LIST = /^[ou]l$/;
const TYPES = /^(?:bulleted|numbered|task)$/;
/** The styles of Plate that CSS has too. */
const CSS_STYLE =
  /^(?:circle|decimal(?:-leading-zero)?|disc|(?:lower|upper)-(?:alpha|roman)|square)$/;

export const isListTag = (tag: string): boolean => LIST.test(tag);
const isBlankText = (node: Node): boolean =>
  node.nodeType === 3 && !node.nodeValue?.trim();

const levelsOf = (json: string | null): ResolvedListLevels | undefined => {
  try {
    const levels: unknown = json ? JSON.parse(json) : undefined;
    return isPlainListLevels(levels) ? levels : undefined;
  } catch {
    return undefined;
  }
};

/** The only element inside another, when nothing but spaces stand beside it. */
export const onlyChildOf = (parent: Element): Element | null => {
  let only: Element | null = null;
  for (let kid = parent.firstChild; kid; kid = kid.nextSibling) {
    if (isBlankText(kid) || kid.nodeType === 8) continue;
    if (only || kid.nodeType !== 1) return null;
    only = kid as Element;
  }
  return only;
};

/** The list that fills a heading or a code block. */
export const listInside = (parent: Element): Element | null => {
  let inner = onlyChildOf(parent);
  while (inner && tagOf(inner) === 'code') inner = onlyChildOf(inner);
  return inner && isListTag(tagOf(inner)) ? inner : null;
};

const findCheckbox = (parent: Element): Element | null => {
  let found: Element | null = null;
  for (
    let kid = parent.firstElementChild;
    kid && !found;
    kid = kid.nextElementSibling
  ) {
    const tag = tagOf(kid);
    if (isListTag(tag)) continue;
    const isBox =
      tag === 'input'
        ? kid.getAttribute('type')?.toLowerCase() === 'checkbox'
        : hasClass(kid, 'checkbox');
    found = isBox ? kid : findCheckbox(kid);
  }
  return found;
};
/** The text that an item starts with. */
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

/** Takes the checkbox of an item out of its text, and says whether it is checked. */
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

/** Reads list properties, and names the lists. */
export const createListReader = (
  { cssOf, indentOf }: PropertyReader,
  readMarker: ListMarkerReader | undefined
) => {
  const ids = new Map<string, string>();
  const starts = new Set<Descendant>();
  let count = 0;
  const newId = (kind: 'list' | 'root'): string => {
    count += 1;
    return `${kind}_${count}`;
  };

  /** The list properties of an element: of an item, or of a block with Plate's own. */
  const listPropsOf = (
    element: Element,
    scope: ReadScope,
    list?: ListPlace,
    isChecked?: boolean
  ): Own | null => {
    const own = (name: string) => element.getAttribute(`${OWN}${name}`);
    const from = list?.element;
    const isItem = tagOf(element) === 'li';
    const listId = from?.getAttribute(`${OWN}list-id`);
    const id = own('list-id') || listId || undefined;
    const type = isChecked === undefined ? own('list-type') : 'task';
    const mark =
      isChecked === undefined
        ? (own('checked') ??
          (list ? element.getAttribute('data-checked') : null))
        : String(isChecked);
    const style = own('list-style');
    const cssStyle = (
      cssOf(element)['list-style-type'] ??
      (from && cssOf(from)['list-style-type'])
    )
      ?.trim()
      .toLowerCase();
    const drawn = cssStyle === 'none' ? undefined : cssStyle;
    const aria = integerOf(element.getAttribute('aria-level')) ?? 0;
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
      type && TYPES.test(type)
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
      (list ? num(indentOf(element, scope).indent) : 0);
    const indent =
      given > 0 ? given : (list?.depth ?? (listType ? 1 : undefined));
    const isDefault =
      (listType === 'bulleted' && drawn === 'disc') ||
      (listType === 'numbered' && drawn === 'decimal');
    const listStyle =
      listType === 'task'
        ? style === 'no-strikethrough' && style
        : style || (readsLook && !isDefault && drawn);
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
    // Other apps say with these where the marker stands, and Plate where the text does.
    const { indent: _, ...measures } = isMarked ? indentOf(element, scope) : {};
    const props = {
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
    return list || Object.keys(props).length ? props : null;
  };

  /** Remembers the first item of `<ol start>`, which may go on with a list before it. */
  const noteStart = (block: ElementNode, list: ListPlace): void => {
    const { element, id, isNew, tag } = list;
    if (
      isNew &&
      tag === 'ol' &&
      block.listType === 'numbered' &&
      block.listStart &&
      block.listId === id &&
      element.getAttribute('start')
    ) {
      starts.add(block);
    }
  };

  /** Makes one list of two when the second starts at the number after the first. */
  const joinLists = (blocks: Descendant[]): Descendant[] => {
    if (!readMarker || !starts.size) return blocks;
    const last = new Map<unknown, ElementNode>();
    const names = new Map<unknown, unknown>();
    const isJoined = new Set<Descendant>();
    for (const block of blocks) {
      if (!isElementNode(block) || block.listType !== 'numbered') continue;
      const { indent, listId } = block;
      const before = starts.has(block) ? last.get(indent) : undefined;
      if (
        before &&
        readMarker(blocks, before)?.ordinal === num(block.listStart) - 1
      ) {
        isJoined.add(block);
        names.set(listId, names.get(before.listId) ?? before.listId);
      }
      last.set(indent, block);
    }
    if (!names.size) return blocks;
    return blocks.map((block) => {
      if (!isElementNode(block) || !names.has(block.listId)) return block;
      const { listStart, ...rest } = block;
      return {
        ...rest,
        ...(listStart !== undefined && !isJoined.has(block) && { listStart }),
        listId: names.get(block.listId),
      };
    });
  };

  return { joinLists, listPropsOf, newId, noteStart };
};

/** Counts the items of numbered lists, for documents without a list plugin. */
const countItems = (
  nodes: readonly Descendant[]
): ReadonlyMap<ElementNode, number> => {
  const lists = new Map<unknown, Map<number, number>>();
  const ordinals = new Map<ElementNode, number>();
  const visit = (kids: readonly Descendant[]): void => {
    for (const node of kids) {
      if (!isElementNode(node)) continue;
      const kind = listKind(node);
      if (kind) {
        const depth = Math.max(1, num(node.indent, 1));
        const counts = getOrInit(lists, node.listId, () => new Map());
        for (const other of [...counts.keys()]) {
          if (other > depth) counts.delete(other);
        }
        if (kind === 'numbered') {
          const last = counts.get(depth);
          const next = last === undefined ? num(node.listStart, 1) : last + 1;
          const ordinal = num(node.listRestart, next);
          counts.set(depth, ordinal);
          ordinals.set(node, ordinal);
        }
      }
      visit(node.children);
    }
  };
  visit(nodes);
  return ordinals;
};

/** Reads the marker of each block in a root, with the list plugin if there is one. */
export const createMarkerReader = (
  nodes: readonly Descendant[],
  read: ListMarkerReader | undefined
): ((node: ElementNode) => ListMarker | undefined) => {
  if (read) return (node) => read(nodes, node);
  let ordinals: ReadonlyMap<ElementNode, number> | undefined;
  return (node) => {
    const type = listKind(node);
    if (!type) return undefined;
    ordinals ??= countItems(nodes);
    const style = String(node.listStyle ?? node.listStyleType);
    return {
      cssStyle: CSS_STYLE.test(style) ? style : '',
      ordinal: ordinals.get(node),
      type,
    };
  };
};

/** What the indents and the list of a block say, on the block or on its list item. */
export const readPlacement = (
  node: ElementNode,
  marker: ListMarker | undefined,
  { offset, unit }: Readonly<{ offset: number; unit: string }>
): HtmlLook & Readonly<{ says: readonly string[] }> => {
  const attributes: Record<string, string> = {};
  const css: Record<string, string> = {};
  const says: string[] = [];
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
  const measure = (name: string, length: unknown): boolean => {
    const isLength =
      typeof length === 'number' &&
      Number.isFinite(length) &&
      /^[a-z%]+$/i.test(unit);
    if (isLength) css[name] = `${length}${unit}`;
    return isLength;
  };
  const { indent, indentEnd, indentStart, listLevels } = node;
  if (typeof indent === 'number') note('indent', 'indent');
  if (typeof indentStart === 'number') note('indentStart', 'indent-start');
  measure(
    'margin-left',
    indentStart ?? (num(indent) ? num(indent) * offset : undefined)
  );
  if (measure('margin-right', indentEnd)) says.push('indentEnd');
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
    listLevels ? JSON.stringify(listLevels) : undefined
  );
  if (/^[a-z\d-]+$/i.test(marker.cssStyle)) {
    css['list-style-type'] = marker.cssStyle;
  }
  return { attributes, css, says };
};

/** Puts a block in a list of its own. Plate keeps lists flat, and joins them on reading. */
export const writeListItem = (
  { ordinal, type }: ListMarker,
  { attributes, css }: HtmlLook,
  block: string
): string => {
  const start = ordinal === undefined ? undefined : String(ordinal);
  const item = writeElement('li', attributes, css, block);
  const tag = type === 'numbered' ? 'ol' : 'ul';
  return writeElement(tag, { start }, {}, item);
};
