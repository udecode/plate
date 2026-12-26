import {
  domChildNodes,
  domCreateElement,
  domFirstChild,
  domNodeType,
  domOwnerDocument,
  domParentElement,
  domQuerySelectorAll,
  domRemove,
  domRemoveAttribute,
  domReplaceWith,
  domTagName,
  domTextContent,
  isHtmlElement,
} from './html-dom.internal';
import { isRecord } from './htmlMatcher.internal';

const NOTION_BLOCKS_MIME = 'text/_notion-blocks-v3-production';
const MAX_NOTION_BLOCKS = 10_000;
const BLOCK_TAG_RE =
  /^(UL|OL|P|DIV|BLOCKQUOTE|PRE|TABLE|DETAILS|ASIDE|HR|H[1-6])$/u;

type NotionUlDescriptor = Readonly<{
  kind: 'bulleted_list' | 'to_do' | 'toggle';
  title: string;
}>;

const isWsText = (n: globalThis.Node) =>
  domNodeType(n) === 3 && !(domTextContent(n) ?? '').trim();
const normText = (v: string) => v.replace(/\s+/g, ' ').trim();

const unwrapRec = (entry: unknown): Record<string, unknown> | null => {
  let cur: unknown = entry;
  for (let d = 0; d < 3 && isRecord(cur); d += 1) {
    if (typeof cur.type === 'string') return cur;
    cur = cur.value;
  }
  return null;
};

const collectNotionUlDescriptors = (rawJson: string): NotionUlDescriptor[] => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return [];
  }
  if (!isRecord(parsed) || !Array.isArray(parsed.blocks)) return [];
  const out: NotionUlDescriptor[] = [];
  let visited = 0;
  const walk = (
    map: Record<string, unknown>,
    id: string,
    seen: Set<string>
  ) => {
    if (seen.has(id) || visited >= MAX_NOTION_BLOCKS) return;
    seen.add(id);
    visited += 1;
    const rec = unwrapRec(map[id]);
    if (!rec) return;
    if (
      rec.type === 'toggle' ||
      rec.type === 'to_do' ||
      rec.type === 'bulleted_list'
    ) {
      const tp = isRecord(rec.properties) ? rec.properties.title : null;
      const title = Array.isArray(tp)
        ? tp
            .map((s) =>
              Array.isArray(s) && typeof s[0] === 'string' ? s[0] : ''
            )
            .join('')
        : '';
      out.push({ kind: rec.type, title: normText(title) });
    }
    if (Array.isArray(rec.content)) {
      for (const cid of rec.content) {
        if (typeof cid === 'string') walk(map, cid, seen);
      }
    }
  };
  for (const e of parsed.blocks) {
    if (!isRecord(e) || typeof e.blockId !== 'string') continue;
    const map =
      isRecord(e.blockSubtree) && isRecord(e.blockSubtree.block)
        ? e.blockSubtree.block
        : null;
    if (map) walk(map, e.blockId, new Set());
  }
  return out;
};

const itemTitle = (item: Element) => {
  const kids = Array.from(domChildNodes(item));
  const first = kids.find((c) => !isWsText(c));
  if (!first) return '';
  if (isHtmlElement(first) && domTagName(first) === 'P') {
    return normText(domTextContent(first) ?? '');
  }
  let out = '';
  for (const c of kids) {
    if (isHtmlElement(c) && BLOCK_TAG_RE.test(domTagName(c))) break;
    out += domTextContent(c) ?? '';
  }
  return normText(out);
};

const matchesDesc = (d: NotionUlDescriptor, title: string) =>
  (d.kind === 'to_do' ? title.replace(/^\[[ xX]\]\s*/, '') : title) ===
    d.title || /[‣⁍]/u.test(d.title);

const convertLiToDetails = (doc: Document, item: Element) => {
  const ul = domParentElement(item);
  if (!ul || domTagName(ul) !== 'UL') return;
  const details = domCreateElement(doc, 'details');
  const summary = domCreateElement(doc, 'summary');
  const kids = Array.from(domChildNodes(item));
  const first = kids.find((c) => !isWsText(c));

  if (first && isHtmlElement(first) && domTagName(first) === 'P') {
    for (
      let l = domFirstChild(item);
      l && l !== first;
      l = domFirstChild(item)
    ) {
      domRemove(l);
    }
    summary.append(...Array.from(domChildNodes(first)));
    domRemove(first);
    details.append(summary, ...Array.from(domChildNodes(item)));
  } else {
    let seenBlock = false;
    for (const c of kids) {
      if (!seenBlock && isHtmlElement(c) && BLOCK_TAG_RE.test(domTagName(c))) {
        seenBlock = true;
      }
      (seenBlock ? details : summary).append(c);
    }
    const last = summary.lastChild;
    if (last && domNodeType(last) === 3) {
      last.textContent = (domTextContent(last) ?? '').replace(/[\r\n]+$/, '');
    }
    details.prepend(summary);
  }

  const lis = Array.from(domChildNodes(ul)).filter(
    (c): c is Element => isHtmlElement(c) && domTagName(c) === 'LI'
  );
  const idx = lis.indexOf(item);
  const after = lis.slice(idx + 1);
  if (idx === 0 && !after.length) {
    domReplaceWith(ul, details);
  } else {
    domRemove(item);
    if (idx > 0 && after.length) {
      const afterUl = ul.cloneNode(false) as Element;
      domRemoveAttribute(afterUl, 'id');
      afterUl.append(...after);
      ul.after(details, afterUl);
    } else if (idx > 0) ul.after(details);
    else ul.before(details);
  }
};

export const prepareNotionClipboardHtml = (
  root: Element,
  snapshot: Pick<DataTransfer, 'getData' | 'types'> & { files?: unknown }
) => {
  const raw = snapshot.getData(NOTION_BLOCKS_MIME);
  if (!raw) return;
  const descs = collectNotionUlDescriptors(raw);
  if (!descs.some((d) => d.kind === 'toggle')) return;
  const items = Array.from(domQuerySelectorAll(root, 'ul > li'));
  const doc = items.length ? domOwnerDocument(root) : null;
  if (!doc) return;

  const toggles: Element[] = [];
  let liIdx = 0;
  for (let i = 0; i < descs.length && liIdx < items.length; i += 1) {
    const d = descs[i];
    const end =
      descs.length === items.length ? i + 1 : Math.min(items.length, liIdx + 4);
    const start = descs.length === items.length ? i : liIdx;
    let hit = -1;
    for (let c = start; c < end; c += 1) {
      if (matchesDesc(d, itemTitle(items[c]))) {
        hit = c;
        break;
      }
    }
    if (hit === -1) continue;
    if (d.kind === 'toggle') toggles.push(items[hit]);
    liIdx = hit + 1;
  }
  for (let i = toggles.length - 1; i >= 0; i -= 1) {
    convertLiToDetails(doc, toggles[i]);
  }
};
