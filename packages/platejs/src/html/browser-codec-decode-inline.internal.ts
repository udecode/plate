import { type Descendant, isSafeObjectKey, isTextNode } from '../core';
import { isObj, isString } from '../core/plugin-utils';
import { VOID_TAGS } from '../core/render-spec';
import type {
  DecodeHelpers,
  DState,
} from './browser-codec-decode-props.internal';
import type { Codec } from './browser-codec-registry.internal';
import {
  A,
  ga,
  INLINE_TAGS,
  isEl,
  isTxt,
  leaf,
  nonEmpty,
  tagOf,
  wrapEl,
} from './browser-codec-shared.internal';
import { decideSafeUrl } from './htmlSafety';

export function decodeCodecEl(
  h: DecodeHelpers,
  el: Element,
  tag: string,
  codec: Codec
) {
  const claimed = new Set<string>();
  const w = wrapEl(el);
  const dec = codec.decode
    ? codec.decode({
        decodeInline: (ch: Element) => h.decodeInline(ch, h.S0),
        element: w,
        html: h.source,
        pluginState: codec.pluginState,
        preserve: (...ks: string[]) => ks.forEach((k) => claimed.add(k)),
        report: (d: {
          action: 'dropped' | 'replaced' | 'unwrapped';
          kind: 'attribute' | 'element' | 'style';
          message: string;
        }) =>
          h.pushLoss(codec.propKey, d.kind, d.message, { action: d.action }),
        tag,
      })
    : codec.deserialize?.(w, { html: h.source, tag });
  if (dec === null) {
    h.droppedEl = true;
    return null;
  }
  if (!isObj(dec)) return undefined;
  if (!codec.continuation) {
    for (const a of el.getAttributeNames()) {
      if (
        a.startsWith(A) &&
        !claimed.has(a) &&
        !(h.hasInd && /^data-editor-html-indent(?:-start)?$/.test(a))
      ) {
        h.pushLoss(codec.propKey, 'attribute', `Dropped "${a}".`, {
          attribute: a,
          tag,
        });
      }
    }
  }
  const { contentRoots, ...props } = dec;
  if (!isObj(contentRoots)) return props;
  const childRoots: Record<string, string> = {};
  for (const [slot, c] of Object.entries(contentRoots)) {
    if (isSafeObjectKey(slot) && isObj(c)) {
      const rk = `root_${h.nextSeq()}`;
      childRoots[slot] = rk;
      h.roots[rk] = h.decodeBlocks(c as unknown as Element, h.S0);
    }
  }
  return { ...props, childRoots };
}

export function decodeMediaEl(
  h: DecodeHelpers,
  el: Element,
  tag: string,
  inline: boolean,
  marks: Readonly<Record<string, unknown>>
): Descendant[] | null {
  const { codecs, known } = h;
  if (tag === 'img') {
    const rawSrc = ga(el, 'src')?.trim();
    const d = rawSrc ? decideSafeUrl('image', rawSrc) : null;
    if ((known.has('image') || codecs?.imageType) && d?.ok) {
      const alt = ga(el, 'alt');
      return [
        {
          ...(alt && { alt }),
          children: [leaf()],
          type: codecs?.imageType ?? 'image',
          url: d.url,
        },
      ];
    }
    if (!known.has('image') && !codecs?.imageType) {
      h.droppedEl = true;
      h.pushLoss('core:html', 'element', 'No mapping for <img>.', { tag });
      return [];
    }
    const alt = ga(el, 'alt');
    return alt
      ? [
          inline
            ? { ...marks, text: alt }
            : { children: [leaf(alt)], type: 'paragraph' },
        ]
      : [];
  }
  if (
    (tag === 'iframe' && !codecs?.admitsIframe) ||
    tag === 'video' ||
    tag === 'audio'
  ) {
    h.droppedEl = true;
    h.pushLoss(
      'core:html',
      'element',
      tag === 'iframe'
        ? 'Removed unsafe HTML element <iframe>.'
        : `No mapping for <${tag}>.`,
      { tag }
    );
    return [];
  }
  if (tag === 'canvas') {
    h.pushLoss('core:html', 'element', 'Unwrapped <canvas>.', {
      action: 'unwrapped',
      tag,
    });
    return inline
      ? h.decodeInline(el, { ...h.S0, inhM: marks })
      : h.decodeBlocks(el, h.S0);
  }
  return null;
}

export function decodeInlineNodes(
  h: DecodeHelpers,
  parent: Node | readonly Node[],
  st: DState,
  heading = 0
): Descendant[] {
  const out: Descendant[] = [];
  let trimSpace = false;
  const visit = (c: Node) => {
    if (isTxt(c)) {
      let t = c.nodeValue ?? '';
      if (!st.inCode && !st.wsPre) {
        if ((h.isClip || h.kind === 'slice') && t.includes('\u00A0')) {
          t = t.replaceAll('\u00A0', ' ');
        }
        t = t.replace(/[ \t\r\n]+/g, ' ');
      }
      if (trimSpace) {
        trimSpace = false;
        t = t.replace(/^[ \t]+/, '');
      }
      if (t) out.push({ ...st.inhM, text: t });
      return;
    }
    if (
      !isEl(c) ||
      c.hasAttribute('data-editor-prevent-deserialization') ||
      c.hasAttribute('data-editor-spacer')
    ) {
      return;
    }
    const tag = tagOf(c);
    if (tag === 'br') {
      trimSpace = false;
      if (ga(c, 'class') !== 'Apple-interchange-newline') {
        out.push({ ...st.inhM, text: '\n' });
      }
      return;
    }
    if (tag === 'input' && ga(c, 'type')?.toLowerCase() === 'checkbox') {
      return;
    }
    const cSt: DState = { ...st, wsPre: h.nextWsPre(c, st.wsPre) };
    const m = h.matchEl(c, tag);
    if (m && (m.decode || m.deserialize)) {
      const dec = decodeCodecEl(h, c, tag, m);
      if (dec === null) {
        if (tag === 'iframe' && !ga(c, 'src') && (c.textContent ?? '').trim()) {
          out.push(...decodeInlineNodes(h, c, cSt, heading));
          return;
        }
        const alt = tag === 'img' ? ga(c, 'alt') : null;
        if (alt) out.push({ ...st.inhM, text: alt });
        else {
          const prev = out.at(-1);
          trimSpace = Boolean(
            prev && isTextNode(prev) && /[ \t]$/.test(prev.text)
          );
        }
        return;
      }
      if (dec === undefined && m.decodeOnly) {
        if (!VOID_TAGS.has(tag)) {
          out.push(...decodeInlineNodes(h, c, cSt, heading));
        }
        return;
      }
      if (isObj(dec)) {
        const elType = (isString(dec.type) && dec.type) || m.propKey;
        let children: Descendant[];
        if (m.isInline && m.isVoid && m.isMarkableVoid) {
          let voidMarks: Record<string, unknown> = { ...st.inhM };
          if (elType === 'reference' && !Object.keys(voidMarks).length) {
            const firstIn = decodeInlineNodes(h, c, cSt, heading)[0];
            if (firstIn && isTextNode(firstIn)) {
              const { text: _t, ...rm } = firstIn;
              voidMarks = rm;
            }
          }
          children = [{ ...voidMarks, text: '' }];
        } else if (Array.isArray(dec.children)) {
          children = dec.children as Descendant[];
        } else if (m.isVoid) {
          children = [leaf()];
        } else {
          children = nonEmpty(decodeInlineNodes(h, c, cSt, heading));
        }
        out.push({ ...dec, children, type: elType });
        trimSpace = !INLINE_TAGS.has(tag) && !tag.includes('-');
        return;
      }
    }
    if (tag === 'a') {
      const rawHref = ga(c, 'href')?.trim();
      const d = rawHref ? decideSafeUrl('navigation', rawHref) : null;
      const sch = d?.ok
        ? /^([a-z][a-z0-9+.-]*):/i.exec(d.url)?.[1].toLowerCase()
        : undefined;
      const okSch =
        !sch || !h.codecs?.linkSchemes || h.codecs.linkSchemes.includes(sch);
      const inner = decodeInlineNodes(h, c, cSt, heading);
      if (d?.ok && okSch && h.known.has('link')) {
        const t = ga(c, 'target');
        out.push({
          children: nonEmpty(inner),
          ...(t && /^_(?:blank|parent|self|top)$/.test(t) && { target: t }),
          type: 'link',
          url: d.url,
        });
      } else {
        if (d?.ok && !okSch) {
          h.pushLoss('link', 'attribute', `Disallowed scheme "${sch}".`, {
            action: 'unwrapped',
            tag: 'a',
          });
        }
        out.push(...inner);
      }
      return;
    }
    const med = decodeMediaEl(h, c, tag, true, st.inhM);
    if (med) {
      if (!med.length) {
        const prev = out.at(-1);
        trimSpace = Boolean(
          prev && isTextNode(prev) && /[ \t]$/.test(prev.text)
        );
      }
      out.push(...med);
      return;
    }
    const is = h.inlineStyle(
      st.inhM,
      c,
      tag,
      st.inhW,
      heading,
      st.shaded,
      true,
      st.inCode
    );
    const kids = decodeInlineNodes(
      h,
      c,
      {
        ...cSt,
        inCode: st.inCode || tag === 'code',
        inhM: is.marks,
        inhW: is.computed,
        shaded: is.shaded,
      },
      heading
    );
    if (tag === 'code' && !kids.length && !out.length) trimSpace = true;
    out.push(...kids);
  };
  if (Array.isArray(parent)) for (const n of parent) visit(n);
  else {
    for (let c = (parent as Node).firstChild; c; c = c.nextSibling) visit(c);
  }
  return out;
}
