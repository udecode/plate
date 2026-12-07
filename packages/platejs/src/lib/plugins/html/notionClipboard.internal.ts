import type { DataTransferSnapshot } from '../../../dom/plite-dom.internal';

const NOTION_BLOCKS_MIME = 'text/_notion-blocks-v3-production';
const MAX_NOTION_BLOCKS = 10_000;
const BLOCK_TAG_RE =
  /^(UL|OL|P|DIV|BLOCKQUOTE|PRE|TABLE|DETAILS|ASIDE|HR|H[1-6])$/u;

type NotionUlItemKind = 'bulleted_list' | 'to_do' | 'toggle';

type NotionUlDescriptor = Readonly<{
  kind: NotionUlItemKind;
  title: string;
}>;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null;

const isWhitespaceTextNode = (node: globalThis.Node) =>
  node.nodeType === node.TEXT_NODE && !(node.textContent ?? '').trim();

const normalizeText = (value: string) => value.replace(/\s+/g, ' ').trim();

const unwrapNotionRecord = (entry: unknown): Record<string, unknown> | null => {
  if (!isRecord(entry)) return null;
  let current: unknown = entry;

  for (let depth = 0; depth < 3; depth += 1) {
    if (isRecord(current) && typeof current.type === 'string') {
      return current;
    }
    if (isRecord(current) && isRecord(current.value)) {
      current = current.value;
    } else {
      break;
    }
  }

  return null;
};

const extractNotionTitleText = (block: Record<string, unknown>) => {
  const properties = isRecord(block.properties) ? block.properties : null;
  const title =
    properties && Array.isArray(properties.title) ? properties.title : null;

  if (!title) return '';
  let out = '';

  for (const segment of title) {
    if (Array.isArray(segment) && typeof segment[0] === 'string') {
      out += segment[0];
    }
  }

  return out;
};

const collectNotionUlDescriptors = (rawJson: string): NotionUlDescriptor[] => {
  let parsed: unknown;

  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }

  if (!isRecord(parsed) || !Array.isArray(parsed.blocks)) return [];

  const descriptors: NotionUlDescriptor[] = [];
  let visitedCount = 0;

  const walkBlock = (
    blockMap: Record<string, unknown>,
    id: string,
    seen: Set<string>
  ) => {
    if (seen.has(id) || visitedCount >= MAX_NOTION_BLOCKS) return;
    seen.add(id);
    visitedCount += 1;

    const record = unwrapNotionRecord(blockMap[id]);

    if (!record) return;

    const { type } = record;

    if (type === 'toggle' || type === 'to_do' || type === 'bulleted_list') {
      descriptors.push({
        kind: type,
        title: normalizeText(extractNotionTitleText(record)),
      });
    }

    if (Array.isArray(record.content)) {
      for (const childId of record.content) {
        if (typeof childId === 'string') {
          walkBlock(blockMap, childId, seen);
        }
      }
    }
  };

  for (const entry of parsed.blocks) {
    if (!isRecord(entry) || typeof entry.blockId !== 'string') continue;
    const subtree = isRecord(entry.blockSubtree) ? entry.blockSubtree : null;
    const blockMap = subtree && isRecord(subtree.block) ? subtree.block : null;

    if (!blockMap) continue;
    walkBlock(blockMap, entry.blockId, new Set());
  }

  return descriptors;
};

const extractListItemTitle = (item: HTMLElement) => {
  const first = Array.from(item.childNodes).find(
    (child) => !isWhitespaceTextNode(child)
  );

  if (!first) return '';
  if (
    first.nodeType === first.ELEMENT_NODE &&
    (first as HTMLElement).tagName === 'P'
  ) {
    return normalizeText(first.textContent ?? '');
  }

  let out = '';

  for (const child of Array.from(item.childNodes)) {
    if (
      child.nodeType === child.ELEMENT_NODE &&
      BLOCK_TAG_RE.test((child as HTMLElement).tagName)
    ) {
      break;
    }
    out += child.textContent ?? '';
  }

  return normalizeText(out);
};

const matchesDescriptor = (
  descriptor: NotionUlDescriptor,
  itemTitle: string
) => {
  const candidate =
    descriptor.kind === 'to_do'
      ? itemTitle.replace(/^\[[ xX]\]\s*/, '')
      : itemTitle;

  if (candidate === descriptor.title) return true;
  // Notion inline mentions/equations serialize as placeholder glyphs in raw JSON titles.
  return /[‣⁍]/u.test(descriptor.title);
};

const convertListItemToDetails = (document: Document, item: HTMLElement) => {
  const ul = item.parentElement;

  if (!ul || ul.tagName !== 'UL') return;

  const details = document.createElement('details');
  const summary = document.createElement('summary');
  const first = Array.from(item.childNodes).find(
    (child) => !isWhitespaceTextNode(child)
  );

  if (
    first &&
    first.nodeType === first.ELEMENT_NODE &&
    (first as HTMLElement).tagName === 'P'
  ) {
    while (item.firstChild && item.firstChild !== first) {
      item.firstChild.remove();
    }
    summary.append(...Array.from(first.childNodes));
    first.remove();
    details.append(summary, ...Array.from(item.childNodes));
  } else {
    let seenBlock = false;

    for (const child of Array.from(item.childNodes)) {
      if (
        !seenBlock &&
        child.nodeType === child.ELEMENT_NODE &&
        BLOCK_TAG_RE.test((child as HTMLElement).tagName)
      ) {
        seenBlock = true;
      }
      if (seenBlock) {
        details.append(child);
      } else {
        summary.append(child);
      }
    }
    const lastSummaryNode = summary.lastChild;

    if (
      lastSummaryNode &&
      lastSummaryNode.nodeType === lastSummaryNode.TEXT_NODE
    ) {
      lastSummaryNode.textContent = (lastSummaryNode.textContent ?? '').replace(
        /[\r\n]+$/,
        ''
      );
    }
    details.prepend(summary);
  }

  const children = Array.from(ul.children).filter(
    (child): child is HTMLElement => child.tagName === 'LI'
  );
  const index = children.indexOf(item);
  const before = children.slice(0, index);
  const after = children.slice(index + 1);

  if (before.length === 0 && after.length === 0) {
    ul.replaceWith(details);
  } else if (before.length > 0 && after.length > 0) {
    const afterUl = ul.cloneNode(false) as HTMLElement;

    afterUl.removeAttribute('id');
    item.remove();
    afterUl.append(...after);
    ul.after(details, afterUl);
  } else if (before.length > 0) {
    item.remove();
    ul.after(details);
  } else {
    item.remove();
    ul.before(details);
  }
};

// Notion's clipboard text/html flattens toggles into ordinary `<ul><li>` items,
// while `text/_notion-blocks-v3-production` preserves the exact block types.
export const prepareNotionClipboardHtml = (
  root: HTMLElement,
  snapshot: DataTransferSnapshot
) => {
  const rawNotion = snapshot.getData(NOTION_BLOCKS_MIME);

  if (!rawNotion) return;

  const descriptors = collectNotionUlDescriptors(rawNotion);

  if (!descriptors.some((descriptor) => descriptor.kind === 'toggle')) return;

  const listItems = Array.from(root.querySelectorAll<HTMLElement>('ul > li'));

  if (listItems.length === 0) return;

  const togglesToConvert: HTMLElement[] = [];

  if (descriptors.length === listItems.length) {
    for (let i = 0; i < descriptors.length; i += 1) {
      if (
        descriptors[i].kind === 'toggle' &&
        matchesDescriptor(descriptors[i], extractListItemTitle(listItems[i]))
      ) {
        togglesToConvert.push(listItems[i]);
      }
    }
  } else {
    let liIndex = 0;

    for (const descriptor of descriptors) {
      if (liIndex >= listItems.length) break;
      const windowEnd = Math.min(listItems.length, liIndex + 4);
      let matched = -1;

      for (let candidate = liIndex; candidate < windowEnd; candidate += 1) {
        if (
          matchesDescriptor(
            descriptor,
            extractListItemTitle(listItems[candidate])
          )
        ) {
          matched = candidate;
          break;
        }
      }
      if (matched === -1) continue;
      if (descriptor.kind === 'toggle') {
        togglesToConvert.push(listItems[matched]);
      }
      liIndex = matched + 1;
    }
  }

  // Convert bottom-up so nested toggles transform before their enclosing `<li>`.
  for (let i = togglesToConvert.length - 1; i >= 0; i -= 1) {
    convertListItemToDetails(root.ownerDocument, togglesToConvert[i]);
  }
};
