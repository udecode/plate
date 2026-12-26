import {
  type Descendant,
  type ElementNode,
  isElementNode,
  isTextNode,
} from '../core';
import { isObj } from '../core/plugin-utils';
import type {
  DecodeHelpers,
  DState,
} from './browser-codec-decode-props.internal';
import { elCodecOf } from './browser-codec-registry.internal';
import {
  A,
  cssOf,
  decodePreBlock,
  emptyP,
  ga,
  isEl,
  isWs,
  leaf,
  nonEmpty,
  safeInt,
  stripLiCheckbox,
  tagOf,
} from './browser-codec-shared.internal';
import { NUMBERED_ONLY_LIST_STYLES, num } from './list-shared';

export type ListHostContext = {
  extra?: Record<string, unknown>;
  inCodeBlock?: boolean;
  type: string;
};

export function extractListProps(
  h: DecodeHelpers,
  el: Element,
  ctx?: {
    depth: number;
    fallbackId: string;
    isFirst: boolean;
    listEl: Element;
  }
): Record<string, unknown> | null {
  if (!h.hasList) return ctx ? h.decodeProps(el, 'li') : null;
  const isLi = tagOf(el) === 'li';
  const rawId =
    ga(el, `${A}list-id`) ||
    (ctx && ga(ctx.listEl, `${A}list-id`)) ||
    undefined;
  const rawType = ga(el, `${A}list-type`);
  const rawChk = ga(el, `${A}checked`) ?? (ctx ? ga(el, 'data-checked') : null);
  const rawSt = ga(el, `${A}list-style`);
  const cssListSt = (
    cssOf(el)['list-style-type'] ??
    (ctx ? cssOf(ctx.listEl)['list-style-type'] : undefined)
  )
    ?.trim()
    .toLowerCase();
  const validCss = cssListSt && cssListSt !== 'none' ? cssListSt : undefined;
  const rawAria = safeInt(ga(el, 'aria-level'));
  if (
    !ctx &&
    !rawType &&
    !rawId &&
    rawChk === null &&
    !el.hasAttribute(`${A}list-start`) &&
    !rawSt &&
    !(isLi && (validCss || (rawAria && rawAria > 0)))
  ) {
    return null;
  }
  const checked =
    rawChk === 'true' ? true : rawChk === 'false' ? false : undefined;
  const lt = ctx ? tagOf(ctx.listEl) : '';
  const stInf = rawSt || (isLi ? validCss : undefined);
  const listType =
    rawType === 'bulleted' || rawType === 'numbered' || rawType === 'task'
      ? rawType
      : checked !== undefined
        ? 'task'
        : lt === 'ol'
          ? 'numbered'
          : ctx
            ? 'bulleted'
            : stInf
              ? NUMBERED_ONLY_LIST_STYLES.has(stInf)
                ? 'numbered'
                : 'bulleted'
              : isLi && rawAria && rawAria > 0
                ? 'bulleted'
                : undefined;
  const hasM = Boolean(rawId || rawType || el.hasAttribute(`${A}list-start`));
  const aria = (ctx || isLi) && !hasM ? rawAria : undefined;
  const pInd =
    aria && aria > 0
      ? aria
      : (safeInt(ga(el, `${A}indent`)) ??
        (ctx ? Number(h.decodeProps(el, 'li').indent) : undefined));
  const olS =
    ctx && !rawId && ctx.isFirst && lt === 'ol'
      ? safeInt(ga(ctx.listEl, 'start'))
      : undefined;
  const rawLv =
    ga(el, `${A}list-levels`) ??
    (ctx && ga(ctx.listEl, `${A}list-id`) === rawId
      ? ga(ctx.listEl, `${A}list-levels`)
      : null);
  let listLevels: Record<string, unknown> | undefined;
  if (rawLv) {
    try {
      const p: unknown = JSON.parse(rawLv);
      if (isObj(p) && !Array.isArray(p)) listLevels = p;
    } catch {
      /* ignore */
    }
  }
  const cssSt = (ctx || isLi) && !hasM && !rawSt ? validCss : undefined;
  const css =
    cssSt &&
    !(listType === 'bulleted' && cssSt === 'disc') &&
    !(listType === 'numbered' && cssSt === 'decimal')
      ? cssSt
      : undefined;
  const listStyle =
    listType !== 'task'
      ? rawSt || css
      : rawSt === 'no-strikethrough'
        ? rawSt
        : undefined;
  const listStart =
    safeInt(ga(el, `${A}list-start`)) ?? (olS !== 1 ? olS : undefined);
  const listRestart = safeInt(ga(el, `${A}list-restart`));
  const indent =
    pInd && pInd > 0 ? pInd : ctx ? ctx.depth : listType ? 1 : undefined;
  const listId = ctx
    ? h.resId(rawId, ctx.fallbackId)
    : rawId
      ? h.resId(rawId, h.nextId())
      : undefined;
  const out: Record<string, unknown> = {
    ...(checked !== undefined && { checked }),
    ...(indent !== undefined && { indent }),
    ...(listId && { listId }),
    ...(listLevels && { listLevels }),
    ...(listRestart !== undefined && { listRestart }),
    ...(listStart !== undefined && { listStart }),
    ...(listStyle && { listStyle }),
    ...(listType && { listType }),
  };
  return ctx || Object.keys(out).length ? out : null;
}

export function findSingleListWrapper(el: Element): Element | null {
  const sig = Array.from(el.childNodes).filter((c) => !isWs(c));
  if (sig.length !== 1 || !isEl(sig[0])) return null;
  const t = tagOf(sig[0]);
  return t === 'ul' || t === 'ol'
    ? sig[0]
    : t === 'code'
      ? findSingleListWrapper(sig[0])
      : null;
}

export function decodeListEl(
  h: DecodeHelpers,
  listEl: Element,
  listSt: DState,
  host?: ListHostContext
): Descendant[] {
  const {
    codecs,
    contTargets,
    decodeBlocks,
    decodeEl,
    decodeInline,
    decodeProps,
    docs,
    hasBlockDesc,
    hasList,
    inlineStyle,
    isInlineDom,
    isOnlyBrOrWs,
    known,
    listTargets,
    nextId,
    nextWsPre,
    pushLoss,
    splitBlocks,
  } = h;
  const lTag = tagOf(listEl);
  if (!hasList) {
    return decodeBlocks(listEl, docs ? { ...listSt, inhM: {} } : listSt);
  }
  const out: ElementNode[] = [];
  const listId = listSt.pid ?? nextId();
  const isTog = ga(listEl, 'class')?.split(/\s+/).includes('toggle');
  let first = true;
  let hadLi = false;
  for (let li = listEl.firstChild; li; li = li.nextSibling) {
    if (!isEl(li)) continue;
    const lt = tagOf(li);
    if (lt === 'ul' || lt === 'ol') {
      out.push(
        ...(decodeListEl(
          h,
          li,
          {
            ...listSt,
            ld: listSt.ld + 1,
            pid: listId,
          },
          host
        ) as ElementNode[])
      );
      continue;
    }
    if (lt !== 'li') continue;
    hadLi = true;
    if (isTog && known.has('details')) {
      const kids = decodeBlocks(li, { ...listSt, ld: 1, pid: undefined });
      if (
        kids.length &&
        kids.every((k) => isElementNode(k) && k.type === 'details')
      ) {
        out.push(...(kids as ElementNode[]));
        first = false;
        continue;
      }
    }
    stripLiCheckbox(lTag, li);
    const liPre = nextWsPre(li, listSt.wsPre);
    const lp = extractListProps(h, li, {
      depth: listSt.ld,
      fallbackId: listId,
      isFirst: first,
      listEl,
    });
    const liInd = lp ? num(lp.indent, listSt.ld) : listSt.ld;
    const liSt = decodeProps(li, 'li', !lp);
    if (host?.inCodeBlock) {
      const props = { ...lp };
      if (!contTargets.has(host.type)) delete props.indent;
      out.push(
        decodePreBlock(li, {
          ...host.extra,
          ...liSt,
          ...props,
        })
      );
      first = false;
      continue;
    }
    const liIn = docs
      ? { computed: listSt.inhW, marks: {}, shaded: listSt.shaded }
      : inlineStyle(
          listSt.inhM,
          li,
          'li',
          listSt.inhW,
          0,
          listSt.shaded,
          false
        );
    const liDSt: DState = {
      inCode: false,
      inhM: liIn.marks,
      inhW: liIn.computed,
      ld: liInd + 1,
      pid: listId,
      shaded: liIn.shaded,
      wsPre: liPre,
    };
    const seqOut: Array<
      { kind: 'b'; node: ElementNode } | { kind: 'n'; nodes: ElementNode[] }
    > = [];
    let run: Node[] = [];
    let afterBlock = false;
    const fl = () => {
      if (!run.length) return;
      const runPre = liPre || run.some((n) => isEl(n) && nextWsPre(n, false));
      if (!runPre && isOnlyBrOrWs(run)) {
        for (const n of run) {
          if (isEl(n) && ga(n, 'class') !== 'Apple-interchange-newline') {
            seqOut.push({ kind: 'b', node: emptyP() });
          }
        }
      } else {
        const d = decodeInline(run, liDSt);
        if (!runPre && d.length && afterBlock && isTextNode(d[0])) {
          d[0] = { ...d[0], text: d[0].text.replace(/^[ \t]+/, '') };
          if (!d[0].text) d.shift();
        }
        if (
          d.some(
            (n) =>
              isElementNode(n) ||
              n.text.includes('\n') ||
              (runPre ? n.text.length > 0 : n.text.trim())
          )
        ) {
          for (const b of splitBlocks(d, 'paragraph')) {
            seqOut.push({ kind: 'b', node: b });
          }
        }
      }
      run = [];
    };
    for (let ch = li.firstChild; ch; ch = ch.nextSibling) {
      if (isEl(ch) && (tagOf(ch) === 'ul' || tagOf(ch) === 'ol')) {
        if (!liPre) {
          while (run.length && isWs(run.at(-1) as Node)) run.pop();
        }
        fl();
        afterBlock = true;
        seqOut.push({
          kind: 'n',
          nodes: decodeEl(ch, {
            ...liDSt,
            pid: typeof lp?.listId === 'string' ? lp.listId : listId,
          }) as ElementNode[],
        });
      } else if (isEl(ch) && (!isInlineDom(ch) || hasBlockDesc(ch))) {
        fl();
        afterBlock = true;
        for (const b of decodeEl(ch, liDSt)) {
          if (isElementNode(b)) {
            seqOut.push({
              kind: 'b',
              node: elCodecOf(codecs, b.type)?.isInline
                ? { children: [leaf(), b, leaf()], type: 'paragraph' }
                : b,
            });
          }
        }
      } else run.push(ch);
    }
    fl();
    let headDone = false;
    if (!seqOut.some((e) => e.kind === 'b')) {
      out.push({
        ...host?.extra,
        ...liSt,
        ...lp,
        children: [leaf()],
        type: host?.type ?? 'paragraph',
      });
      headDone = true;
    }
    for (const e of seqOut) {
      if (e.kind === 'n') {
        out.push(...e.nodes);
        continue;
      }
      let b = e.node;
      if (!headDone) {
        headDone = true;
        if (host && b.type === 'paragraph') {
          b = { ...host.extra, ...b, type: host.type };
        }
        if (b.listId || (b.type === 'details' && isTog)) {
          out.push(b);
          continue;
        }
        if (!listTargets.has(b.type)) {
          if (
            (b.type === 'heading' || /^h[1-6]$/.test(b.type)) &&
            listTargets.has('paragraph')
          ) {
            pushLoss('list', 'element', 'Heading replaced in list.', {
              action: 'replaced',
              tag: `h${num(b.level, 1)}`,
            });
            b = { children: nonEmpty(b.children), type: 'paragraph' };
          } else {
            pushLoss('list', 'element', `List cannot hold "${b.type}".`, {
              action: 'unwrapped',
              tag: 'li',
            });
            out.push(b);
            continue;
          }
        }
        const props = { ...lp };
        if (!contTargets.has(b.type)) delete props.indent;
        out.push({
          ...liSt,
          ...b,
          ...props,
          children: nonEmpty(b.children),
        });
      } else if (!contTargets.has(b.type)) {
        for (const key of Object.keys(liSt)) {
          pushLoss('list', 'attribute', `Omitted "${key}" on "${b.type}".`, {
            attribute: key,
            tag: 'li',
          });
        }
        out.push(b);
      } else if (!Number.isSafeInteger(liInd + 1)) {
        pushLoss('list', 'attribute', 'Indent overflow.', {
          attribute: 'indent',
          tag: 'li',
        });
        out.push(b);
      } else {
        out.push({
          ...liSt,
          ...b,
          indent: Math.max(liInd + 1, num(b.indent)),
        });
      }
    }
    first = false;
  }
  if (!hadLi) {
    const listBody = decodeBlocks(listEl, listSt);
    if (listBody.length && isElementNode(listBody[0]) && !listBody[0].listId) {
      listBody[0] = {
        ...listBody[0],
        ...extractListProps(h, listEl, {
          depth: listSt.ld,
          fallbackId: listId,
          isFirst: true,
          listEl,
        }),
      };
    }
    return listBody;
  }
  return out;
}
