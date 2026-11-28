import type { EditorDocumentValue, Element, RootKey } from '../../../core';
import {
  getHtmlPluginState,
  isHtmlContainerBoundary,
} from '../../../lib/plugins/html/htmlMatcher.internal';
import {
  readHtmlMarginIndent,
  toIndentLevel,
} from '../../indent/lib/indentHtml.internal';
import { createListId } from './listIdentity.internal';
import {
  getDocumentListOrdinal,
  isListLevels,
  isListOrdinal,
  isListType,
  type LIST_FIELDS,
  normalizeListStyle,
} from './listIndex.internal';

export const isHtmlList = (node: globalThis.Node) =>
  node.nodeName === 'UL' || node.nodeName === 'OL';

const getHtmlListDepth = (list: globalThis.Element) => {
  let depth = 0;

  for (
    let current: globalThis.Element | null = list;
    current && !isHtmlContainerBoundary(current);
    current = current.parentElement
  ) {
    if (isHtmlList(current)) depth += 1;
  }

  return depth || 1;
};

const findHtmlListBoundary = (list: globalThis.Element) => {
  for (
    let current = list.parentElement;
    current;
    current = current.parentElement
  ) {
    if (
      current.tagName === 'LI' ||
      isHtmlList(current) ||
      isHtmlContainerBoundary(current)
    ) {
      return current;
    }
  }

  return null;
};

const DEFAULT_MARGIN_INDENT_STATE = { offset: 24, unit: 'px' } as const;

const readIndentConfig = (document: Document | null) => {
  const indentState = getHtmlPluginState(document, 'indent');

  if (!indentState) return DEFAULT_MARGIN_INDENT_STATE;

  return {
    offset:
      typeof indentState.offset === 'number'
        ? indentState.offset
        : DEFAULT_MARGIN_INDENT_STATE.offset,
    unit:
      typeof indentState.unit === 'string'
        ? indentState.unit
        : DEFAULT_MARGIN_INDENT_STATE.unit,
  };
};

const readHtmlListItemIndentKey = (
  item: HTMLElement,
  list: HTMLElement,
  indentConfig: Readonly<{ offset: number; unit: string }>
): string => {
  const dataIndent =
    item.dataset.indent !== undefined
      ? toIndentLevel(Number(item.dataset.indent))
      : undefined;

  if (dataIndent !== undefined) return String(dataIndent);
  const ariaLevel = item.getAttribute('aria-level');
  const parsedAria =
    ariaLevel !== null ? toIndentLevel(Number(ariaLevel)) : undefined;

  if (parsedAria !== undefined) return String(parsedAria);
  const marginIndent = readHtmlMarginIndent(item, indentConfig);

  if (marginIndent !== undefined) return String(marginIndent);

  return String(getHtmlListDepth(list));
};

const BULLETED_LIST_STYLES = [
  'disc',
  'circle',
  'square',
  'disclosure-open',
  'disclosure-closed',
] as const;

const readListLevels = (value: string | undefined) => {
  try {
    const parsed: unknown = JSON.parse(value ?? '');

    return isListLevels(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
};

export const decodeListHtmlProperties = ({
  element,
  preserve,
}: {
  element: HTMLElement;
  preserve: (...attributes: readonly string[]) => void;
}) => {
  const listParent = element.closest('ul, ol') as HTMLElement | null;
  const readNumber = (value: null | string | undefined) => {
    if (!value) return undefined;
    const parsed = Number(value);

    return isListOrdinal(parsed) ? parsed : undefined;
  };
  const checkedValue = element.dataset.checked;
  const checked =
    checkedValue === '' || checkedValue === 'true'
      ? true
      : checkedValue === 'false'
        ? false
        : undefined;
  const encodedListType = isListType(element.dataset.listType)
    ? element.dataset.listType
    : undefined;
  const listStart = readNumber(element.dataset.listStart);
  const listRestart = readNumber(element.dataset.listRestart);
  const listStyle =
    element.dataset.listStyle ||
    element.style.listStyleType ||
    listParent?.style.listStyleType ||
    undefined;
  const standaloneListType = listParent
    ? undefined
    : listStyle === undefined ||
        BULLETED_LIST_STYLES.some((style) => style === listStyle)
      ? 'bulleted'
      : 'numbered';
  const listType = encodedListType
    ? encodedListType
    : checked !== undefined
      ? 'task'
      : listParent?.tagName === 'OL'
        ? 'numbered'
        : listParent?.tagName === 'UL'
          ? 'bulleted'
          : standaloneListType;
  const normalizedListStyle = listType
    ? normalizeListStyle(listType, listStyle)
    : listStyle;
  const listLevels = readListLevels(element.dataset.listLevels);

  if (checked !== undefined) preserve('data-checked');
  if (listRestart !== undefined) preserve('data-list-restart');
  if (listStart !== undefined) preserve('data-list-start');
  if (element.dataset.listId !== undefined) preserve('data-list-id');
  if (listLevels !== undefined) preserve('data-list-levels');
  if (element.dataset.listStyle) preserve('data-list-style');
  if (encodedListType) preserve('data-list-type');

  return {
    ...(checked === undefined ? {} : { checked }),
    // prepareDocument gave every list a fresh id for this conversion.
    ...(element.dataset.listId ? { listId: element.dataset.listId } : {}),
    ...(listLevels === undefined ? {} : { listLevels }),
    // An encoded start stays on any kind, latent until the item numbers.
    ...(listRestart === undefined ? {} : { listRestart }),
    ...(listStart === undefined ? {} : { listStart }),
    ...(normalizedListStyle ? { listStyle: normalizedListStyle } : {}),
    ...(listType ? { listType } : {}),
  };
};

// One fresh id per source list in each conversion, so a paste never joins
// an unrelated list that shares an id.
const assignHtmlListIds = (body: HTMLElement) => {
  const fresh = new Map<string, string>();
  const remapped = (source: string) => {
    let id = fresh.get(source);

    if (!id) {
      id = createListId();
      fresh.set(source, id);
    }

    return id;
  };

  for (const element of Array.from(
    body.querySelectorAll<HTMLElement>('[data-list-id]')
  )) {
    element.dataset.listId = remapped(element.dataset.listId ?? '');
  }

  const indentConfig = readIndentConfig(body.ownerDocument);
  const nestedOwners = new Set<globalThis.Element>();
  const previousByOwner = new Map<
    globalThis.Element | null,
    Map<string, { id: string; next: number }>
  >();

  for (const list of Array.from(body.querySelectorAll<HTMLElement>('ol, ul'))) {
    const listItems = Array.from(list.children).filter(
      (child): child is HTMLElement => child.tagName === 'LI'
    );

    if (list.dataset.listId !== undefined && listItems.length > 0) {
      for (const { dataset } of listItems) {
        dataset.listId ??= list.dataset.listId;
        if (list.dataset.listLevels && dataset.listId === list.dataset.listId) {
          dataset.listLevels ??= list.dataset.listLevels;
        }
      }
      delete list.dataset.listId;
      delete list.dataset.listLevels;
      continue;
    }

    const items = listItems.filter(({ dataset }) => !dataset.listId);

    if (items.length === 0) continue;

    const boundary = findHtmlListBoundary(list);
    let owner: globalThis.Element | null =
      boundary?.tagName === 'UL' || boundary?.tagName === 'OL'
        ? list.previousElementSibling
        : boundary;

    if (boundary?.tagName === 'UL' || boundary?.tagName === 'OL') {
      while (owner && owner.tagName !== 'LI' && !isHtmlList(owner)) {
        owner = owner.previousElementSibling;
      }
    }

    const start = Number(list.getAttribute('start') ?? 1);
    const indent = readHtmlListItemIndentKey(items[0], list, indentConfig);
    let previousByIndent = previousByOwner.get(owner);

    if (!previousByIndent) {
      previousByIndent = new Map();
      previousByOwner.set(owner, previousByIndent);
    }
    const previous = previousByIndent.get(indent);
    const continues =
      list.tagName === 'OL' &&
      previous !== undefined &&
      start === previous.next;
    let id: string | undefined;

    if (owner?.tagName === 'LI' && !nestedOwners.has(owner)) {
      nestedOwners.add(owner);
      id = (owner as HTMLElement).dataset.listId;
    } else if (continues) {
      ({ id } = previous);
    }
    id ??= createListId();
    if (
      list.tagName === 'OL' &&
      !continues &&
      start !== 1 &&
      isListOrdinal(start)
    ) {
      items[0].dataset.listStart ??= String(start);
    }
    for (const listItem of items) listItem.dataset.listId = id;
    if (list.tagName === 'OL') {
      previousByIndent.set(indent, {
        id,
        next: start + items.length,
      });
    }
  }
};

export const prepareListHtmlDocument = ({
  document,
}: {
  document: Document;
}) => {
  const { body } = document;

  if (!body.querySelector('ul, ol, li, [data-list-id]')) return;

  // The registry static kit draws an item's list inside its block,
  // as h2 > ol > li or pre > code > ol > li.
  const moveOut = (list: globalThis.Element) => {
    const host = list.parentElement;
    const item = list.firstElementChild;

    if (
      !host ||
      !item ||
      !(host.tagName === 'CODE'
        ? host.parentElement?.tagName === 'PRE'
        : /^(BLOCKQUOTE|H[1-6]|PRE)$/u.test(host.tagName)) ||
      Array.from(host.childNodes).some(
        (node) =>
          node !== list &&
          (node.nodeName !== '#text' || node.textContent?.trim())
      )
    ) {
      return undefined;
    }
    host.replaceWith(list);
    host.replaceChildren(...Array.from(item.childNodes));
    item.append(host);

    return host;
  };

  for (const list of Array.from(
    body.querySelectorAll('ul[data-list-id], ol[data-list-id]')
  )) {
    if (
      list.children.length !== 1 ||
      list.firstElementChild?.tagName !== 'LI'
    ) {
      continue;
    }
    if (
      moveOut(list)?.tagName === 'CODE' &&
      list.parentElement?.tagName === 'PRE'
    ) {
      moveOut(list);
    }
  }

  assignHtmlListIds(body);
};

export const encodeListHtml = <TContent>({
  content,
  document,
  node,
  preserve,
  root,
}: {
  content: TContent;
  document: EditorDocumentValue;
  node: Element;
  preserve: (...keys: ReadonlyArray<(typeof LIST_FIELDS)[number]>) => void;
  root: RootKey;
}) => {
  preserve(
    'checked',
    'listId',
    'listLevels',
    'listRestart',
    'listStart',
    'listStyle',
    'listType'
  );
  const checked = typeof node.checked === 'boolean' ? node.checked : undefined;
  const listRestart = isListOrdinal(node.listRestart)
    ? node.listRestart
    : undefined;
  const listStart = isListOrdinal(node.listStart) ? node.listStart : undefined;
  const listStyle =
    typeof node.listStyle === 'string' ? node.listStyle : undefined;
  const listType = isListType(node.listType) ? node.listType : undefined;
  const ordinal = getDocumentListOrdinal(document, root, node);

  return {
    attributes: {
      start:
        listType === 'numbered'
          ? (ordinal ?? listRestart ?? listStart)
          : undefined,
    },
    children: [
      {
        attributes: {
          'data-checked': checked === undefined ? undefined : String(checked),
          'data-indent':
            typeof node.indent === 'number' ? node.indent : undefined,
          // An empty id marks the root's default list, so a paste keeps
          // those items in one list instead of regrouping them by element.
          'data-list-id': typeof node.listId === 'string' ? node.listId : '',
          'data-list-levels': isListLevels(node.listLevels)
            ? JSON.stringify(node.listLevels)
            : undefined,
          'data-list-restart': listRestart,
          'data-list-start': listStart,
          'data-list-style': listStyle,
          'data-list-type': listType,
        },
        children: content,
        patchTarget: true as const,
        tag: 'li' as const,
      },
    ],
    style: {
      listStyleType: listStyle,
    },
    tag: listType === 'numbered' ? ('ol' as const) : ('ul' as const),
  };
};
