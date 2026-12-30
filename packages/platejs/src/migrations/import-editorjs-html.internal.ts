import { decodeHtmlEntities } from '../core/render-values';
import type { Descendant } from './detached.internal';
import * as C from './import-core.internal';
import { customMarkFor } from './import-custom-mappers.internal';
import { applyStandardMark } from './import-marks.internal';
import type { Fields, ImportState } from './import-types.internal';

const STRIP_TAG_RE = /^(?:embed|iframe|object|script|style|svg)$/u;
const VOID_TAG_RE =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/u;
const isLetter = (c: number) => (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isName = (c: number) => isLetter(c) || (c >= 48 && c <= 57) || c === 45;
const isSpace = (c: number) =>
  c === 32 || c === 9 || c === 10 || c === 13 || c === 12;

const findClose = (html: string, start: number): number => {
  let q = 0;
  for (let i = start; i < html.length; i += 1) {
    const c = html.charCodeAt(i);
    if (q) {
      if (c === q) q = 0;
    } else if (c === 34 || c === 39) q = c;
    else if (c === 62) return i;
  }
  return -1;
};

const parseTagBody = (html: string, start: number, close: number) => {
  let i = start;
  while (i < close && isName(html.charCodeAt(i))) i += 1;
  const tag = html.slice(start, i).toLowerCase();
  const attrs: Record<string, string> = Object.create(null);
  let selfClosing = false;
  const skipWs = () => {
    while (i < close && isSpace(html.charCodeAt(i))) i += 1;
  };
  while (i < close) {
    skipWs();
    if (i >= close) break;
    if (html.charCodeAt(i) === 47) {
      i += 1;
      skipWs();
      if (i >= close) selfClosing = true;
      continue;
    }
    const aStart = i;
    while (i < close) {
      const c = html.charCodeAt(i);
      if (isSpace(c) || c === 61 || c === 47) break;
      i += 1;
    }
    if (i === aStart) {
      i += 1;
      continue;
    }
    const name = html.slice(aStart, i).toLowerCase();
    skipWs();
    let val = '';
    if (i < close && html.charCodeAt(i) === 61) {
      i += 1;
      skipWs();
      if (i < close) {
        const q = html.charCodeAt(i);
        if (q === 34 || q === 39) {
          i += 1;
          const vStart = i;
          while (i < close && html.charCodeAt(i) !== q) i += 1;
          val = decodeHtmlEntities(html.slice(vStart, i));
          if (i < close && html.charCodeAt(i) === q) i += 1;
        } else {
          const vStart = i;
          while (i < close && !isSpace(html.charCodeAt(i))) i += 1;
          val = decodeHtmlEntities(html.slice(vStart, i));
        }
      }
    }
    attrs[name] = val;
  }
  return { attrs, selfClosing, tag };
};

const findStripEnd = (html: string, tag: string, from: number): number => {
  let pos = from;
  while (pos < html.length) {
    const idx = html.indexOf('</', pos);
    if (idx === -1) return html.length;
    const end = idx + 2 + tag.length;
    if (end <= html.length && html.slice(idx + 2, end).toLowerCase() === tag) {
      const next = html.charCodeAt(end);
      if (next === 62) return end + 1;
      if (isSpace(next) || next === 47) {
        const gt = html.indexOf('>', end);
        return gt === -1 ? html.length : gt + 1;
      }
    }
    pos = idx + 2;
  }
  return html.length;
};

interface TagFrame {
  href?: string;
  marks: Fields;
  ownHref?: string;
  ownMarks?: Fields;
  ownTarget?: string;
  tag: string;
  target?: string;
}

const recomputeFrames = (frames: TagFrame[], from: number) => {
  for (let i = from; i < frames.length; i += 1) {
    const prev = i > 0 ? frames[i - 1] : undefined;
    const f = frames[i];
    f.marks = prev ? { ...prev.marks, ...f.ownMarks } : { ...f.ownMarks };
    f.href = f.ownHref ?? prev?.href;
    f.target = f.ownHref !== undefined ? f.ownTarget : prev?.target;
  }
};

export const parseInlineHtml = (
  s: ImportState,
  html: string,
  path: string,
  t: string
): Descendant[] => {
  if (!html) return [{ text: '' }];
  const out: Descendant[] = [];
  const openTags: TagFrame[] = [];
  const pushText = (text: string) => {
    if (!text) return;
    C.countNode(s, path, 'htmlText');
    const top = openTags.at(-1);
    const leaf = (
      top && Object.keys(top.marks).length ? { ...top.marks, text } : { text }
    ) as Descendant;
    out.push(
      top?.href !== undefined
        ? C.element(
            'link',
            path,
            'a',
            { target: top.target, url: top.href },
            [leaf],
            { url: '' }
          )
        : leaf
    );
  };

  let textStart = 0;
  let cursor = 0;
  while (cursor < html.length) {
    const open = html.indexOf('<', cursor);
    if (open === -1) {
      pushText(decodeHtmlEntities(html.slice(textStart)));
      break;
    }
    const isComment = html.startsWith('<!--', open);
    const next = html.charCodeAt(open + 1);
    const isClose = next === 47 && isLetter(html.charCodeAt(open + 2));
    const isStart = isLetter(next);
    if (!isComment && !isClose && !isStart) {
      cursor = open + 1;
      continue;
    }
    if (open > textStart) {
      pushText(decodeHtmlEntities(html.slice(textStart, open)));
    }
    if (isComment) {
      const end = html.indexOf('-->', open + 4);
      cursor = end === -1 ? html.length : end + 3;
      textStart = cursor;
      continue;
    }
    const close = findClose(html, open + 1);
    if (close === -1) {
      pushText(decodeHtmlEntities(html.slice(open)));
      break;
    }
    C.countNode(s, path, 'htmlTag');
    cursor = close + 1;
    textStart = cursor;
    if (isClose) {
      let nEnd = open + 2;
      while (nEnd < close && isName(html.charCodeAt(nEnd))) nEnd += 1;
      const closing = html.slice(open + 2, nEnd).toLowerCase();
      for (let i = openTags.length - 1; i >= 0; i -= 1) {
        if (openTags[i].tag === closing) {
          openTags.splice(i, 1);
          if (i < openTags.length) recomputeFrames(openTags, i);
          break;
        }
      }
      continue;
    }
    const { attrs, selfClosing, tag } = parseTagBody(html, open + 1, close);
    const isVoid = selfClosing || VOID_TAG_RE.test(tag);
    if (STRIP_TAG_RE.test(tag)) {
      C.diagnose(s, 'unsafe-url', path, t, 'lossless', `<${tag}>`);
      if (!isVoid) {
        cursor = findStripEnd(html, tag, cursor);
        textStart = cursor;
      }
      continue;
    }
    if (tag === 'br') {
      pushText('\n');
      continue;
    }
    if (!isVoid && openTags.length >= s.maxDepth) {
      C.throwLimitExceeded(s, path, tag);
    }
    const prev = openTags.at(-1);
    if (tag === 'a') {
      for (const k in attrs) {
        if (k === 'href' || k === 'target') continue;
        if (k === 'rel') {
          C.warnUnsafeRel(s, attrs.rel, `${path}.a.rel`, 'a');
          continue;
        }
        C.diagnose(s, 'dropped-property', `${path}.a.${k}`, 'a');
      }
      if (!isVoid) {
        const ownHref = attrs.href ?? '';
        const ownTarget = C.nonEmpty(attrs.target);
        openTags.push({
          href: ownHref,
          marks: prev ? { ...prev.marks } : {},
          ownHref,
          ownTarget,
          tag,
          target: ownTarget,
        });
      }
      continue;
    }
    const custom = customMarkFor(
      s,
      tag,
      { attrs: { ...attrs }, type: tag },
      path
    );
    const added: Fields = custom ? { ...custom } : {};
    if (!custom) {
      if (!applyStandardMark(added, tag)) {
        C.diagnose(s, 'dropped-mark', path, tag);
      } else {
        if (
          added.script &&
          prev?.marks.script &&
          prev.marks.script !== added.script
        ) {
          C.diagnose(s, 'dropped-mark', path, tag);
        }
        for (const k in attrs) {
          if (
            k === 'class' &&
            ((tag === 'mark' && attrs.class === 'cdx-marker') ||
              (tag === 'code' && attrs.class === 'inline-code'))
          ) {
            continue;
          }
          C.diagnose(s, 'dropped-property', `${path}.${tag}.${k}`, tag);
        }
      }
    }
    if (!isVoid) {
      openTags.push({
        href: prev?.href,
        marks: prev ? { ...prev.marks, ...added } : added,
        ownMarks: added,
        tag,
        target: prev?.target,
      });
    }
  }
  return out.length ? out : [{ text: '' }];
};
