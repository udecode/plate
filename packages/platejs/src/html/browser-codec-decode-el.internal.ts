import { type Descendant, type ElementNode, isElementNode } from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { VOID_TAGS } from '../core/render-spec';
import {
  decodeCodecEl,
  decodeMediaEl,
} from './browser-codec-decode-inline.internal';
import {
  decodeListEl,
  extractListProps,
  findSingleListWrapper,
} from './browser-codec-decode-list.internal';
import type {
  DecodeHelpers,
  DState,
} from './browser-codec-decode-props.internal';
import {
  A,
  cssOf,
  decodePreBlock,
  emptyP,
  flattenCols,
  ga,
  hasShadeBg,
  isEl,
  isTxt,
  isWs,
  leaf,
  mergeLeaves,
  MONO_RE,
  nonEmpty,
  posNum,
  safeInt,
  tagOf,
  wrapEl,
} from './browser-codec-shared.internal';
import { canvasWhite } from './html-inline-style';
import { decodeHtmlTable } from './table.internal';

export function decodeElNode(
  h: DecodeHelpers,
  cur: Element,
  st: DState
): Descendant[] {
  const {
    checkUnknownHtmlAttrs,
    codecs,
    contTargets,
    decodeBlocks,
    decodeInline,
    decodeProps,
    docs,
    hasBlockDesc,
    hasList,
    inlineStyle,
    isClip,
    isOnlyBrOrWs,
    known,
    matchEl,
    nextWsPre,
    pushLoss,
    source,
    splitBlocks,
  } = h;
  const tag = tagOf(cur);
  const curSt: DState = { ...st, wsPre: nextWsPre(cur, st.wsPre) };
  if (docs && tag === 'b' && ga(cur, 'id')?.startsWith('docs-internal-guid')) {
    return decodeBlocks(cur, curSt);
  }
  const m = matchEl(cur, tag);
  if (m && (m.decode || m.deserialize)) {
    h.sawBlock = true;
    const extra = decodeProps(cur, tag);
    const dec = decodeCodecEl(h, cur, tag, m);
    if (dec === null) {
      if (
        tag === 'iframe' &&
        !ga(cur, 'src') &&
        (cur.textContent ?? '').trim()
      ) {
        return decodeBlocks(cur, curSt);
      }
      const cap = tag === 'figure' ? cur.querySelector('figcaption') : null;
      return cap
        ? splitBlocks(
            decodeInline(cap, {
              ...curSt,
              inCode: false,
              inhM: {},
              inhW: 400,
            }),
            'paragraph'
          )
        : [];
    }
    if (dec === undefined && m.decodeOnly) {
      return VOID_TAGS.has(tag) ? [] : decodeBlocks(cur, curSt);
    }
    if (isObj(dec)) {
      if (m.createsElement) {
        const type = (isString(dec.type) && dec.type) || 'paragraph';
        if (Array.isArray(dec.children)) {
          return [
            {
              ...extra,
              ...dec,
              children: nonEmpty(dec.children as Descendant[]),
              type,
            },
          ];
        }
        const blocks = decodeBlocks(cur, curSt);
        if (!blocks.length) {
          return [{ ...extra, ...dec, children: [leaf()], type }];
        }
        const first = blocks[0];
        const adopt =
          isElementNode(first) &&
          first.type === 'paragraph' &&
          Object.keys(first).every(
            (k) => k === 'type' || k === 'children' || !(k in dec)
          );
        const out: Descendant[] = [
          adopt
            ? { ...extra, ...dec, ...first }
            : { ...extra, ...dec, children: [leaf()], type },
        ];
        for (const b of adopt ? blocks.slice(1) : blocks) {
          if (isElementNode(b) && m.continuation) {
            const cc = new Set<string>();
            const cr = m.continuation({
              block: b,
              element: wrapEl(cur),
              html: source,
              pluginState: m.pluginState,
              preserve: (...ks: string[]) => ks.forEach((k) => cc.add(k)),
              tag,
            });
            if (isObj(cr)) {
              if (contTargets.has(b.type)) {
                for (const k of cc) cur.removeAttribute(k);
                out.push({ ...b, ...cr });
              } else {
                for (const k of cc) {
                  if (cur.hasAttribute(k)) {
                    pushLoss(m.propKey, 'attribute', `Dropped "${k}".`, {
                      attribute: k,
                      tag,
                    });
                  }
                }
                out.push(b);
              }
              continue;
            }
          }
          out.push(b);
        }
        return out;
      }
      const type = (isString(dec.type) && dec.type) || m.propKey;
      let imgDims: Record<string, number> | undefined;
      if (hasList && tag === 'figure' && (type === 'image' || type === 'img')) {
        const ie = cur.querySelector('img');
        const nw =
          dec.naturalWidth === undefined
            ? safeInt(ie ? ga(ie, 'width') : null)
            : undefined;
        const nh =
          dec.naturalHeight === undefined
            ? safeInt(ie ? ga(ie, 'height') : null)
            : undefined;
        imgDims = {
          ...(nh && nh > 0 && { naturalHeight: nh }),
          ...(nw && nw > 0 && { naturalWidth: nw }),
        };
      }
      const children = Array.isArray(dec.children)
        ? (dec.children as Descendant[])
        : m.isVoid
          ? [leaf()]
          : m.isBlockOnly || hasBlockDesc(cur)
            ? decodeBlocks(cur, curSt)
            : mergeLeaves(
                decodeInline(cur, {
                  ...curSt,
                  inCode: false,
                  inhM: {},
                  inhW: 400,
                })
              );
      return [
        { ...extra, ...dec, ...imgDims, children: nonEmpty(children), type },
      ];
    }
  }
  h.sawBlock = true;
  const med = decodeMediaEl(h, cur, tag, false, st.inhM);
  if (med) return med;
  const bList = tag !== 'ul' && tag !== 'ol' ? extractListProps(h, cur) : null;
  const extra = decodeProps(
    cur,
    tag,
    tag !== 'table' && bList?.indent === undefined
  );

  if (tag === 'ul' || tag === 'ol') {
    return decodeListEl(h, cur, curSt);
  }

  if (tag === 'li') {
    const ps = inlineStyle(
      docs ? {} : st.inhM,
      cur,
      'li',
      st.inhW,
      0,
      st.shaded,
      false
    );
    const ns: DState = {
      ...curSt,
      inhM: ps.marks,
      inhW: ps.computed,
      shaded: ps.shaded,
    };
    return !hasList && hasBlockDesc(cur)
      ? decodeBlocks(cur, ns)
      : splitBlocks(
          decodeInline(cur, ns),
          'paragraph',
          hasList ? { ...extra, ...bList } : extra,
          true
        );
  }

  if (tag === 'details' && known.has('details')) {
    let sumEl: Element | null = null;
    const detailsBody: Descendant[] = [];
    const dSt: DState = { ...curSt, ld: 1, pid: undefined };
    for (let c = cur.firstChild; c; c = c.nextSibling) {
      if (isEl(c) && tagOf(c) === 'summary' && !sumEl) sumEl = c;
      else if (isEl(c)) {
        if (tagOf(c) === 'summary') {
          const ss = inlineStyle(
            st.inhM,
            c,
            'summary',
            st.inhW,
            0,
            st.shaded,
            false
          );
          detailsBody.push(
            ...decodeBlocks(c, {
              ...dSt,
              inhM: ss.marks,
              inhW: ss.computed,
              shaded: ss.shaded,
            })
          );
        } else detailsBody.push(...decodeElNode(h, c, dSt));
      } else if (isTxt(c) && (c.nodeValue ?? '').trim()) {
        detailsBody.push({
          children: [leaf(c.nodeValue ?? '')],
          type: 'paragraph',
        });
      }
    }
    const sig = sumEl ? [...sumEl.childNodes].filter((c) => !isWs(c)) : [];
    const hc =
      sig.length === 1 && isEl(sig[0]) && /^h[1-6]$/.test(tagOf(sig[0]))
        ? sig[0]
        : null;
    const sumTarget = hc ?? sumEl;
    const sKids = sumTarget
      ? decodeInline(sumTarget, {
          ...curSt,
          inCode: false,
          inhM: {},
          inhW: 400,
        })
      : [leaf()];
    const summary: ElementNode = {
      ...(hc && known.has('heading') && { level: Number(tagOf(hc)[1]) }),
      children: nonEmpty(sKids),
      type: 'summary',
    };
    return [{ ...extra, children: [summary, ...detailsBody], type: 'details' }];
  }

  if (
    tag === 'div' &&
    known.has('columnGroup') &&
    (cur.hasAttribute(`${A}column-group`) || cur.hasAttribute(`${A}column`))
  ) {
    if (cur.hasAttribute(`${A}column-group`)) {
      return [
        {
          ...extra,
          children: nonEmpty(decodeBlocks(cur, curSt)),
          type: 'columnGroup',
        },
      ];
    }
    const rw = ga(cur, `${A}column-width`);
    const w = posNum(rw);
    if (rw !== null && !w) {
      pushLoss(
        'column',
        'attribute',
        'HTML column width is not a positive finite number.'
      );
    }
    const colKids = nonEmpty(flattenCols(decodeBlocks(cur, curSt)));
    return [
      {
        ...extra,
        ...(w && w !== 1 && { width: w }),
        children: colKids,
        type: 'column',
      },
    ];
  }

  if (tag === 'table' && known.has('table')) {
    const useCell = codecs?.useTableSchema ?? true;
    const decoded = decodeHtmlTable(
      cur,
      (cell) => {
        const cellShaded = st.shaded || hasShadeBg(cssOf(cell));
        const cs = inlineStyle(
          st.inhM,
          cell,
          tagOf(cell),
          st.inhW,
          0,
          cellShaded,
          false
        );
        return decodeBlocks(cell, {
          inCode: false,
          inhM: cs.marks,
          inhW: cs.computed,
          ld: 1,
          shaded: cellShaded,
          wsPre: nextWsPre(cell, curSt.wsPre),
        });
      },
      {
        cellType: useCell ? 'tableCell' : 'td',
        clipboard: isClip,
        rowType: (codecs?.useTableRow ?? true) ? 'tableRow' : 'tr',
      }
    );
    const children = useCell
      ? decoded.children
      : decoded.children.map((row) =>
          isElementNode(row)
            ? {
                ...row,
                children: row.children.map((c) =>
                  isElementNode(c) && c.header ? { ...c, type: 'th' } : c
                ),
              }
            : row
        );
    return [{ ...extra, ...decoded, children }];
  }

  if (tag === 'pre') {
    const wrapped = hasList ? findSingleListWrapper(cur) : null;
    if (wrapped) {
      const codeEl = cur.querySelector('code');
      const langOf = (e: Element) =>
        ga(e, `${A}language`) ||
        ga(e, 'data-lang') ||
        ga(e, 'class')?.match(/(?:^|\s)language-([^\s]+)/)?.[1] ||
        undefined;
      const language = langOf(cur) ?? (codeEl ? langOf(codeEl) : undefined);
      const meta = ga(cur, `${A}code-meta`);
      return decodeListEl(h, wrapped, curSt, {
        extra: {
          ...(language && { language }),
          ...(meta && { meta }),
        },
        inCodeBlock: true,
        type: 'codeBlock',
      });
    }
    const lp = contTargets.has('codeBlock') ? (bList ?? undefined) : undefined;
    return [decodePreBlock(cur, lp)];
  }

  if (tag === 'hr') {
    const type =
      known.has('horizontalRule') && !known.has('hr') ? 'horizontalRule' : 'hr';
    return [{ ...extra, children: [leaf()], type }];
  }

  if (/^h[1-6]$/.test(tag)) {
    const l = Number(tag[1]);
    const hasH = known.has('heading') || known.has(tag);
    const useH = codecs?.useH ?? known.has('heading');
    const hType = hasH ? (useH ? 'heading' : tag) : 'paragraph';
    const hBase = {
      ...extra,
      ...(hasH && useH && { level: l }),
    };
    const wrapped = hasList ? findSingleListWrapper(cur) : null;
    if (wrapped) {
      return decodeListEl(h, wrapped, curSt, { extra: hBase, type: hType });
    }
    const hExtra = {
      ...hBase,
      ...(contTargets.has(hType) ? bList : undefined),
    };
    return splitBlocks(
      decodeInline(cur, { ...curSt, inCode: false, inhW: 700 }, hasH ? l : -1),
      hType,
      hExtra,
      true
    );
  }

  if (tag === 'blockquote') {
    const inner = decodeBlocks(cur, { ...curSt, ld: 1, pid: undefined });
    const bqExtra = contTargets.has('blockquote') ? bList : undefined;
    return [
      {
        ...extra,
        ...bqExtra,
        children: inner.length ? inner : [emptyP()],
        type: 'blockquote',
      },
    ];
  }

  if (tag === 'p') {
    if (
      hasList &&
      known.has('codeBlock') &&
      (/(?:^|\s)SourceCode(?:\s|$)/i.test(ga(cur, 'class') ?? '') ||
        /consolas/i.test(cssOf(cur)['font-family'] ?? ''))
    ) {
      return [
        decodePreBlock(
          cur,
          contTargets.has('codeBlock') ? (bList ?? undefined) : undefined
        ),
      ];
    }
    checkUnknownHtmlAttrs(cur, tag);
    const ff = cssOf(cur)['font-family'];
    const isMonoP = Boolean(ff && MONO_RE.test(ff.trim()));
    const ps = inlineStyle(
      st.inhM,
      cur,
      tag,
      st.inhW,
      0,
      st.shaded,
      true,
      isMonoP
    );
    const inhShade =
      known.has('paragraphShading') &&
      extra.paragraphShading === undefined &&
      isString(st.inhM.backgroundColor) &&
      !(isClip && canvasWhite(st.inhM.backgroundColor))
        ? { paragraphShading: st.inhM.backgroundColor }
        : undefined;
    return splitBlocks(
      decodeInline(cur, {
        ...curSt,
        inCode: isMonoP,
        inhM: ps.marks,
        inhW: ps.computed,
        shaded: ps.shaded,
      }),
      'paragraph',
      { ...inhShade, ...extra, ...bList },
      true
    );
  }

  if (/^(?:article|body|div|html|section)$/.test(tag)) {
    checkUnknownHtmlAttrs(cur, tag);
    const cs = inlineStyle(st.inhM, cur, tag, st.inhW, 0, st.shaded, false);
    const ns: DState = {
      ...curSt,
      inhM: cs.marks,
      inhW: cs.computed,
      shaded: cs.shaded,
    };
    if (ga(cur, 'data-editor') === 'true' || hasBlockDesc(cur)) {
      return decodeBlocks(cur, ns);
    }
    const kids = Array.from(cur.childNodes);
    return !curSt.wsPre && kids.length && isOnlyBrOrWs(kids)
      ? kids.filter(isEl).map(() => emptyP())
      : splitBlocks(
          decodeInline(cur, ns),
          'paragraph',
          { ...extra, ...bList },
          Boolean(Object.keys(extra).length || bList)
        );
  }

  return decodeBlocks(cur, curSt);
}
