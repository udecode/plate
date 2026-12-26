import { isObj } from '../core/plugin-utils';
import { domCall, domGet } from './html-dom.internal';

const BLK = /^(?:UL|OL|P|DIV|BLOCKQUOTE|PRE|TABLE|DETAILS|ASIDE|HR|H[1-6])$/;
const norm = (v: string) => v.replace(/\s+/g, ' ').trim();
const isEl = (n: Node): n is Element => domGet<number>(n, 'nodeType') === 1;
const tag = (e: Element) => domGet<string>(e, 'tagName');
const txt = (n: Node) => domGet<string | null>(n, 'textContent') ?? '';
const kidsOf = (n: Node) =>
  Array.from(domGet<NodeListOf<ChildNode>>(n, 'childNodes'));

export const prepareNotionClipboardHtml = (
  root: Element,
  snapshot: Pick<DataTransfer, 'getData' | 'types'> & { files?: unknown }
) => {
  const raw = snapshot.getData('text/_notion-blocks-v3-production');
  if (!raw) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return;
  }
  if (!isObj(parsed) || !Array.isArray(parsed.blocks)) return;
  const descs: Array<[string, string]> = [];
  let visited = 0;
  const walk = (
    map: Record<string, unknown>,
    id: string,
    seen: Set<string>
  ) => {
    visited += 1;
    if (seen.has(id) || visited > 10_000) return;
    seen.add(id);
    let cur: unknown = map[id];
    for (
      let d = 0;
      d < 3 && isObj(cur) && typeof cur.type !== 'string';
      d += 1
    ) {
      cur = cur.value;
    }
    if (!isObj(cur) || typeof cur.type !== 'string') return;
    if (/^(?:toggle|to_do|bulleted_list)$/.test(cur.type)) {
      const tp = isObj(cur.properties) ? cur.properties.title : null;
      descs.push([
        cur.type,
        norm(
          Array.isArray(tp)
            ? tp
                .map((s) =>
                  Array.isArray(s) && typeof s[0] === 'string' ? s[0] : ''
                )
                .join('')
            : ''
        ),
      ]);
    }
    if (Array.isArray(cur.content)) {
      for (const c of cur.content) {
        if (typeof c === 'string') walk(map, c, seen);
      }
    }
  };
  for (const e of parsed.blocks) {
    if (
      isObj(e) &&
      typeof e.blockId === 'string' &&
      isObj(e.blockSubtree) &&
      isObj(e.blockSubtree.block)
    ) {
      walk(e.blockSubtree.block, e.blockId, new Set());
    }
  }
  if (!descs.some(([k]) => k === 'toggle')) return;
  const items = Array.from(
    domCall<NodeListOf<Element>>(root, 'querySelectorAll', 'ul > li')
  );
  const doc = items.length
    ? domGet<Document | null>(root, 'ownerDocument')
    : null;
  if (!doc) return;
  const toggles: Element[] = [];
  for (let i = 0, li = 0; i < descs.length && li < items.length; i += 1) {
    const [kind, title] = descs[i];
    const [s, e] =
      descs.length === items.length
        ? [i, i + 1]
        : [li, Math.min(items.length, li + 4)];
    for (let c = s; c < e; c += 1) {
      const kids = kidsOf(items[c]);
      const first = kids.find(
        (k) => domGet<number>(k, 'nodeType') !== 3 || txt(k).trim()
      );
      let t = '';
      if (first && isEl(first) && tag(first) === 'P') t = norm(txt(first));
      else if (first) {
        for (const k of kids) {
          if (isEl(k) && BLK.test(tag(k))) break;
          t += txt(k);
        }
        t = norm(t);
      }
      if (
        (kind === 'to_do' ? t.replace(/^\[[ xX]\]\s*/, '') : t) === title ||
        /[‣⁍]/.test(title)
      ) {
        if (kind === 'toggle') toggles.push(items[c]);
        li = c + 1;
        break;
      }
    }
  }
  for (let i = toggles.length - 1; i >= 0; i -= 1) {
    const item = toggles[i];
    const ul = domGet<Element | null>(item, 'parentElement');
    if (!ul || tag(ul) !== 'UL') continue;
    const det = domCall<Element>(doc, 'createElement', 'details');
    const sum = domCall<Element>(doc, 'createElement', 'summary');
    const kids = kidsOf(item);
    const first = kids.find(
      (c) => domGet<number>(c, 'nodeType') !== 3 || txt(c).trim()
    );
    if (first && isEl(first) && tag(first) === 'P') {
      for (
        let l = domGet<ChildNode | null>(item, 'firstChild');
        l && l !== first;
        l = domGet<ChildNode | null>(item, 'firstChild')
      ) {
        domCall(l, 'remove');
      }
      sum.append(...kidsOf(first));
      domCall(first, 'remove');
      det.append(sum, ...kidsOf(item));
    } else {
      let blk = false;
      for (const c of kids) {
        if (!blk && isEl(c) && BLK.test(tag(c))) blk = true;
        (blk ? det : sum).append(c);
      }
      if (sum.lastChild && domGet<number>(sum.lastChild, 'nodeType') === 3) {
        sum.lastChild.textContent = txt(sum.lastChild).replace(/[\r\n]+$/, '');
      }
      det.prepend(sum);
    }
    const lis = kidsOf(ul).filter(
      (c): c is Element => isEl(c) && tag(c) === 'LI'
    );
    const idx = lis.indexOf(item);
    const after = lis.slice(idx + 1);
    if (!idx && !after.length) domCall(ul, 'replaceWith', det);
    else {
      domCall(item, 'remove');
      if (idx && after.length) {
        const aUl = ul.cloneNode(false) as Element;
        aUl.removeAttribute('id');
        aUl.append(...after);
        ul.after(det, aUl);
      } else if (idx) ul.after(det);
      else ul.before(det);
    }
  }
};
