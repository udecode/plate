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
  getDocumentListMarker,
  getDocumentListOrdinal,
  isCompatibleLevelLabel,
  isCompatibleLevelStyle,
  isListLevels,
  isListOrdinal,
  isListType,
  type LIST_FIELDS,
  listItemDepth,
  normalizeListStyle,
  resolveDefaultListStyle,
  type ListStyleScheme,
} from './listIndex.internal';

const isHtmlList = (node: globalThis.Node) =>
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
  const rawIndent = item.getAttribute('data-editor-html-indent');
  const dataIndent =
    rawIndent !== null ? toIndentLevel(Number(rawIndent)) : undefined;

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
  pluginState,
  preserve,
}: {
  element: HTMLElement;
  pluginState?: Readonly<{ defaultLevelStyles?: ListStyleScheme }>;
  preserve: (...attributes: readonly string[]) => void;
}) => {
  const listParent = element.closest('ul, ol') as HTMLElement | null;
  const scheme = pluginState?.defaultLevelStyles;
  const readNumber = (value: null | string | undefined) => {
    if (!value) return undefined;
    const parsed = Number(value);

    return isListOrdinal(parsed) ? parsed : undefined;
  };
  const checkedValue = element.getAttribute('data-editor-html-checked');
  const checked =
    checkedValue === '' || checkedValue === 'true'
      ? true
      : checkedValue === 'false'
        ? false
        : undefined;
  const rawListType = element.getAttribute('data-editor-html-list-type');
  const encodedListType = isListType(rawListType) ? rawListType : undefined;
  const listStart = readNumber(
    element.getAttribute('data-editor-html-list-start')
  );
  const listRestart = readNumber(
    element.getAttribute('data-editor-html-list-restart')
  );
  const rawListStyle = element.getAttribute('data-editor-html-list-style');
  const cssListStyle =
    element.style.listStyleType || listParent?.style.listStyleType || undefined;
  const listLevels = readListLevels(
    element.getAttribute('data-editor-html-list-levels') ?? undefined
  );
  const encodedIndent = readNumber(
    element.getAttribute('data-editor-html-indent')
  );
  const depth =
    encodedIndent ?? (listParent ? getHtmlListDepth(listParent) : 1);
  const levelRule = listLevels?.[String(Math.max(1, depth))];
  const isCustomCssMarker =
    cssListStyle !== undefined &&
    (cssListStyle === 'none' ||
      cssListStyle.startsWith('"') ||
      cssListStyle.startsWith("'"));
  const listType = encodedListType
    ? encodedListType
    : checked !== undefined
      ? 'task'
      : listParent?.tagName === 'OL'
        ? 'numbered'
        : listParent?.tagName === 'UL'
          ? 'bulleted'
          : listParent
            ? undefined
            : (rawListStyle ||
                  (!isCustomCssMarker ? cssListStyle : undefined)) ===
                  undefined ||
                BULLETED_LIST_STYLES.some(
                  (style) =>
                    style ===
                    (rawListStyle ||
                      (!isCustomCssMarker ? cssListStyle : undefined))
                )
              ? 'bulleted'
              : 'numbered';
  const levelStyle =
    listType && isCompatibleLevelStyle(listType, levelRule?.style)
      ? levelRule?.style
      : undefined;
  const inheritedDefaultStyle = listType
    ? (levelStyle ?? resolveDefaultListStyle(listType, depth, scheme))
    : undefined;
  const inheritedCssStyle =
    isCustomCssMarker ||
    (encodedListType &&
      !rawListStyle &&
      inheritedDefaultStyle !== undefined &&
      cssListStyle === inheritedDefaultStyle)
      ? undefined
      : cssListStyle;
  const listStyle = rawListStyle || inheritedCssStyle || undefined;
  const keepExplicitOverBulletLabel =
    listType === 'bulleted' &&
    isCompatibleLevelLabel('bulleted', levelRule?.label);
  const normalizedListStyle =
    listType && !rawListStyle && !keepExplicitOverBulletLabel
      ? normalizeListStyle(listType, listStyle, inheritedDefaultStyle)
      : listStyle;
  const listId = element.getAttribute('data-editor-html-list-id');

  if (checked !== undefined) preserve('data-editor-html-checked');
  if (listRestart !== undefined) preserve('data-editor-html-list-restart');
  if (listStart !== undefined) preserve('data-editor-html-list-start');
  if (listId !== null) preserve('data-editor-html-list-id');
  if (listLevels !== undefined) preserve('data-editor-html-list-levels');
  if (rawListStyle) preserve('data-editor-html-list-style');
  if (encodedListType) preserve('data-editor-html-list-type');

  return {
    ...(checked === undefined ? {} : { checked }),
    // prepareDocument gave every list a fresh id for this conversion.
    ...(listId ? { listId } : {}),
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
    body.querySelectorAll<HTMLElement>('[data-editor-html-list-id]')
  )) {
    element.setAttribute(
      'data-editor-html-list-id',
      remapped(element.getAttribute('data-editor-html-list-id') ?? '')
    );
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
    const listId = list.getAttribute('data-editor-html-list-id');

    if (listId !== null && listItems.length > 0) {
      const listLevels = list.getAttribute('data-editor-html-list-levels');

      for (const item of listItems) {
        if (!item.hasAttribute('data-editor-html-list-id')) {
          item.setAttribute('data-editor-html-list-id', listId);
        }
        if (
          listLevels &&
          item.getAttribute('data-editor-html-list-id') === listId &&
          !item.hasAttribute('data-editor-html-list-levels')
        ) {
          item.setAttribute('data-editor-html-list-levels', listLevels);
        }
      }
      list.removeAttribute('data-editor-html-list-id');
      list.removeAttribute('data-editor-html-list-levels');
      continue;
    }

    const items = listItems.filter(
      (item) => !item.getAttribute('data-editor-html-list-id')
    );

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
      id = owner.getAttribute('data-editor-html-list-id') ?? undefined;
    } else if (continues) {
      ({ id } = previous);
    }
    id ??= createListId();
    if (
      list.tagName === 'OL' &&
      !continues &&
      start !== 1 &&
      isListOrdinal(start) &&
      !items[0].hasAttribute('data-editor-html-list-start')
    ) {
      items[0].setAttribute('data-editor-html-list-start', String(start));
    }
    for (const listItem of items) {
      listItem.setAttribute('data-editor-html-list-id', id);
    }
    if (list.tagName === 'OL') {
      previousByIndent.set(indent, {
        id,
        next: start + items.length,
      });
    }
  }
};

const isWhitespaceTextNode = (node: globalThis.Node) =>
  node.nodeType === node.TEXT_NODE && !(node.textContent ?? '').trim();

const findFirstSignificantChild = (
  parent: globalThis.Element
): globalThis.Node | null => {
  for (const child of Array.from(parent.childNodes)) {
    if (!isWhitespaceTextNode(child)) return child;
  }

  return null;
};

const isCheckboxInput = (node: globalThis.Node | null): node is HTMLElement =>
  node !== null &&
  node.nodeType === node.ELEMENT_NODE &&
  (node as HTMLElement).tagName === 'INPUT' &&
  (node as HTMLElement).getAttribute('type')?.toLowerCase() === 'checkbox';

const trimLeadingSingleSpace = (node: globalThis.Node | null) => {
  if (!node || node.nodeType !== node.TEXT_NODE) return;
  const text = node.textContent ?? '';

  if (text.startsWith(' ') || text.startsWith('\u00A0')) {
    node.textContent = text.slice(1);
  }
};

const removeCheckboxAndCleanup = (checkbox: HTMLElement) => {
  const parent = checkbox.parentElement;
  const { nextSibling } = checkbox;

  checkbox.remove();
  trimLeadingSingleSpace(nextSibling);

  if (parent && parent.tagName === 'LABEL') {
    const remaining = Array.from(parent.childNodes).filter(
      (child) => !isWhitespaceTextNode(child)
    );

    if (remaining.length === 0) {
      const labelNext = parent.nextSibling;

      parent.remove();
      trimLeadingSingleSpace(labelNext);
    } else {
      parent.replaceWith(...Array.from(parent.childNodes));
    }
  }
};

const findLeadingCheckboxInput = (item: HTMLElement): HTMLElement | null => {
  const first = findFirstSignificantChild(item);

  if (isCheckboxInput(first)) return first;
  if (
    first &&
    first.nodeType === first.ELEMENT_NODE &&
    ((first as HTMLElement).tagName === 'P' ||
      (first as HTMLElement).tagName === 'LABEL' ||
      (first as HTMLElement).tagName === 'SPAN')
  ) {
    const nested = findFirstSignificantChild(first as HTMLElement);

    if (isCheckboxInput(nested)) return nested;
    if (
      nested &&
      nested.nodeType === nested.ELEMENT_NODE &&
      (nested as HTMLElement).tagName === 'LABEL'
    ) {
      const inner = findFirstSignificantChild(nested as HTMLElement);

      if (isCheckboxInput(inner)) return inner;
    }
  }

  return null;
};

const TASK_TEXT_MARKER_RE =
  /^[\s\u00A0]*\[([ xX])\](?:[ \t\u00A0]+|(?=[ \t\r\n\u00A0]*$))/;

const isListBlockBoundary = (node: globalThis.Node) =>
  node.nodeType === node.ELEMENT_NODE &&
  /^(UL|OL|BR|P|DIV|BLOCKQUOTE|PRE|TABLE|DETAILS|ASIDE|HR|H[1-6])$/u.test(
    (node as HTMLElement).tagName
  );

const findLeadingTaskTextNode = (item: HTMLElement): globalThis.Text | null => {
  let current: globalThis.Element = item;

  for (let depth = 0; depth < 3; depth += 1) {
    const first = findFirstSignificantChild(current);

    if (!first) return null;
    if (first.nodeType === first.TEXT_NODE) return first as globalThis.Text;
    if (
      first.nodeType === first.ELEMENT_NODE &&
      /^(P|DIV|SPAN)$/u.test((first as HTMLElement).tagName)
    ) {
      current = first as HTMLElement;
      continue;
    }

    return null;
  }

  return null;
};

const findLeadingInlineTextNode = (
  node: globalThis.Node
): globalThis.Text | null => {
  let current: globalThis.Node | null = node;

  while (current) {
    if (current.nodeType === current.TEXT_NODE) {
      return current as globalThis.Text;
    }
    if (
      current.nodeType === current.ELEMENT_NODE &&
      !isListBlockBoundary(current)
    ) {
      current = current.firstChild;
      continue;
    }

    return null;
  }

  return null;
};

const extractLeadingTextTaskMarker = (item: HTMLElement): boolean | null => {
  if (item.parentElement?.tagName !== 'UL') return null;
  const textNode = findLeadingTaskTextNode(item);

  if (!textNode) return null;
  const text = textNode.textContent ?? '';
  const match = TASK_TEXT_MARKER_RE.exec(text);

  if (!match) return null;

  const remainder = text.slice(match[0].length);
  const hadTrailingSpace = /[ \t\u00A0]$/.test(match[0]);

  if (!hadTrailingSpace) {
    // Walk up through any inline wrappers (e.g. <span>[ ]</span><strong>NoSpace</strong>)
    // to check whether non-boundary content immediately follows without whitespace.
    let current: globalThis.Node | null = textNode;

    while (current && current !== item) {
      let sibling = current.nextSibling;

      if (sibling) {
        const leadingText = findLeadingInlineTextNode(sibling);

        if (
          leadingText &&
          /^[ \t\r\n\u00A0]/.test(leadingText.textContent ?? '')
        ) {
          if (isWhitespaceTextNode(leadingText)) {
            leadingText.remove();
          } else {
            leadingText.textContent = (leadingText.textContent ?? '').replace(
              /^[ \t\r\n\u00A0]+/,
              ''
            );
          }
          break;
        }
        while (sibling && isWhitespaceTextNode(sibling)) {
          sibling = sibling.nextSibling;
        }
        if (sibling) {
          if (!isListBlockBoundary(sibling)) return null;
          break;
        }
      }
      current = current.parentNode;
    }
  }

  const trimmedRemainder = hadTrailingSpace ? remainder : remainder.trimStart();

  if (trimmedRemainder.length > 0) {
    textNode.textContent = trimmedRemainder;
  } else {
    textNode.remove();
  }

  return match[1].toLowerCase() === 'x';
};

const normalizeExternalTaskListItems = (body: HTMLElement) => {
  for (const item of Array.from(body.querySelectorAll<HTMLElement>('li'))) {
    if (
      item.hasAttribute('data-editor-html-checked') ||
      item.hasAttribute('data-editor-html-list-type')
    ) {
      continue;
    }

    const checkbox = findLeadingCheckboxInput(item);

    if (checkbox) {
      const checked =
        checkbox.hasAttribute('checked') ||
        checkbox.getAttribute('aria-checked') === 'true';

      item.setAttribute('data-editor-html-list-type', 'task');
      item.setAttribute('data-editor-html-checked', String(checked));
      removeCheckboxAndCleanup(checkbox);
      continue;
    }

    const parentList = item.parentElement;
    const isNotionTodo = parentList?.classList.contains('to-do-list') ?? false;
    const first = findFirstSignificantChild(item);

    if (
      first &&
      first.nodeType === first.ELEMENT_NODE &&
      (first as HTMLElement).classList.contains('checkbox') &&
      (isNotionTodo ||
        (first as HTMLElement).classList.contains('checkbox-on') ||
        (first as HTMLElement).classList.contains('checkbox-off'))
    ) {
      const marker = first as HTMLElement;
      const checked =
        marker.classList.contains('checkbox-on') ||
        marker.getAttribute('aria-checked') === 'true';

      item.setAttribute('data-editor-html-list-type', 'task');
      item.setAttribute('data-editor-html-checked', String(checked));
      marker.remove();
      continue;
    }

    const dataChecked = item.getAttribute('data-checked');

    if (dataChecked === 'true' || dataChecked === 'false') {
      item.setAttribute('data-editor-html-list-type', 'task');
      item.setAttribute('data-editor-html-checked', dataChecked);
      continue;
    }

    const textChecked = extractLeadingTextTaskMarker(item);

    if (textChecked !== null) {
      item.setAttribute('data-editor-html-list-type', 'task');
      item.setAttribute('data-editor-html-checked', String(textChecked));
    }
  }
};

export const prepareListHtmlDocument = ({
  document,
}: {
  document: Document;
}) => {
  const { body } = document;

  if (!body.querySelector('ul, ol, li, [data-editor-html-list-id]')) return;

  normalizeExternalTaskListItems(body);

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
    body.querySelectorAll(
      'ul[data-editor-html-list-id], ol[data-editor-html-list-id]'
    )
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
  pluginState,
  preserve,
  root,
}: {
  content: TContent;
  document: EditorDocumentValue;
  node: Element;
  pluginState?: Readonly<{ defaultLevelStyles?: ListStyleScheme }>;
  preserve: (...keys: ReadonlyArray<(typeof LIST_FIELDS)[number]>) => void;
  root: RootKey;
}) => {
  preserve('checked', 'listLevels', 'listRestart', 'listStart', 'listType');
  const checked = typeof node.checked === 'boolean' ? node.checked : undefined;
  const listId =
    typeof node.listId === 'string' && node.listId.length > 0
      ? node.listId
      : undefined;
  const listRestart = isListOrdinal(node.listRestart)
    ? node.listRestart
    : undefined;
  const listStart = isListOrdinal(node.listStart) ? node.listStart : undefined;
  const listStyle =
    typeof node.listStyle === 'string' && node.listStyle.length > 0
      ? node.listStyle
      : undefined;

  if (listId !== undefined) preserve('listId');
  if (listStyle !== undefined) preserve('listStyle');

  const listType = isListType(node.listType) ? node.listType : undefined;
  const scheme = pluginState?.defaultLevelStyles;
  const ordinal = getDocumentListOrdinal(document, root, node);
  const resolvedMarker = listType
    ? getDocumentListMarker(document, root, node, scheme)
    : undefined;
  const levelRule = isListLevels(node.listLevels)
    ? node.listLevels[String(Math.max(1, listItemDepth(node)))]
    : undefined;
  const defaultFlatStyle =
    listType === 'numbered'
      ? 'decimal'
      : listType === 'bulleted'
        ? 'disc'
        : 'none';
  const htmlListStyleType =
    resolvedMarker &&
    (listStyle !== undefined ||
      resolvedMarker.label !== undefined ||
      levelRule?.style !== undefined ||
      resolvedMarker.cssStyle !== defaultFlatStyle)
      ? resolvedMarker.cssStyle
      : listStyle;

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
          'data-editor-html-checked':
            checked === undefined ? undefined : String(checked),
          'data-editor-html-indent':
            typeof node.indent === 'number' ? node.indent : undefined,
          // An empty id marks the root's default list, so a paste keeps
          // those items in one list instead of regrouping them by element.
          'data-editor-html-list-id': listId ?? '',
          'data-editor-html-list-levels': isListLevels(node.listLevels)
            ? JSON.stringify(node.listLevels)
            : undefined,
          'data-editor-html-list-restart': listRestart,
          'data-editor-html-list-start': listStart,
          'data-editor-html-list-style': listStyle,
          'data-editor-html-list-type': listType,
        },
        children: content,
        patchTarget: true as const,
        tag: 'li' as const,
      },
    ],
    style: {
      listStyleType: htmlListStyleType,
    },
    tag: listType === 'numbered' ? ('ol' as const) : ('ul' as const),
  };
};
