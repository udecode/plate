import { decodeHtmlEntities } from '../core/render-values';
import type { Descendant } from '../core/types';
import {
  createImportedElement,
  incrementNodeCount,
  readNonEmptyString,
  recordDiagnostic,
  throwLimitExceeded,
  warnUnsafeRel,
} from './import-core.internal';
import { applyCustomMarkMapper } from './import-custom-mappers.internal';
import { applyStandardMark } from './import-marks.internal';
import type { ImportState, UnknownRecord } from './import-types.internal';

const STRIP_HTML_TAG_RE = /^(?:embed|iframe|object|script|style|svg)$/u;
const VOID_HTML_TAG_RE =
  /^(?:area|base|br|col|embed|hr|img|input|link|meta|param|source|track|wbr)$/u;

const CHAR_SLASH = 47;
const CHAR_EQ = 61;
const CHAR_GT = 62;

const isAsciiLetter = (code: number): boolean =>
  (code >= 65 && code <= 90) || (code >= 97 && code <= 122);

const isTagNameChar = (code: number): boolean =>
  isAsciiLetter(code) || (code >= 48 && code <= 57) || code === 45;

const isAsciiSpace = (code: number): boolean =>
  code === 32 || code === 9 || code === 10 || code === 13 || code === 12;

const findTagClose = (html: string, start: number): number => {
  let quote = 0;
  for (let i = start; i < html.length; i += 1) {
    const code = html.charCodeAt(i);
    if (quote) {
      if (code === quote) quote = 0;
    } else if (code === 34 || code === 39) {
      quote = code;
    } else if (code === CHAR_GT) {
      return i;
    }
  }
  return -1;
};

const parseTagBody = (
  html: string,
  nameStart: number,
  closeIndex: number
): { attrs: Record<string, string>; selfClosing: boolean; tag: string } => {
  let cursor = nameStart;
  while (cursor < closeIndex && isTagNameChar(html.charCodeAt(cursor))) {
    cursor += 1;
  }
  const tag = html.slice(nameStart, cursor).toLowerCase();
  const attrs: Record<string, string> = Object.create(null);
  let selfClosing = false;

  while (cursor < closeIndex) {
    while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    if (cursor >= closeIndex) break;
    if (html.charCodeAt(cursor) === CHAR_SLASH) {
      cursor += 1;
      while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor >= closeIndex) selfClosing = true;
      continue;
    }
    const attrStart = cursor;
    while (
      cursor < closeIndex &&
      !isAsciiSpace(html.charCodeAt(cursor)) &&
      html.charCodeAt(cursor) !== CHAR_EQ &&
      html.charCodeAt(cursor) !== CHAR_SLASH
    ) {
      cursor += 1;
    }
    if (cursor === attrStart) {
      cursor += 1;
      continue;
    }
    const attrName = html.slice(attrStart, cursor).toLowerCase();
    while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
      cursor += 1;
    }
    let attrValue = '';
    if (cursor < closeIndex && html.charCodeAt(cursor) === CHAR_EQ) {
      cursor += 1;
      while (cursor < closeIndex && isAsciiSpace(html.charCodeAt(cursor))) {
        cursor += 1;
      }
      if (cursor < closeIndex) {
        const quote = html.charCodeAt(cursor);
        if (quote === 34 || quote === 39) {
          cursor += 1;
          const valStart = cursor;
          while (cursor < closeIndex && html.charCodeAt(cursor) !== quote) {
            cursor += 1;
          }
          attrValue = decodeHtmlEntities(html.slice(valStart, cursor));
          if (cursor < closeIndex && html.charCodeAt(cursor) === quote) {
            cursor += 1;
          }
        } else {
          const valStart = cursor;
          while (
            cursor < closeIndex &&
            !isAsciiSpace(html.charCodeAt(cursor))
          ) {
            cursor += 1;
          }
          attrValue = decodeHtmlEntities(html.slice(valStart, cursor));
        }
      }
    }
    attrs[attrName] = attrValue;
  }

  return { attrs, selfClosing, tag };
};

const findClosingStripTagEnd = (
  html: string,
  tag: string,
  fromIndex: number
): number => {
  const tagLen = tag.length;
  let pos = fromIndex;
  while (pos < html.length) {
    const idx = html.indexOf('</', pos);
    if (idx === -1) return html.length;
    const nameStart = idx + 2;
    const nameEnd = nameStart + tagLen;
    if (
      nameEnd <= html.length &&
      html.slice(nameStart, nameEnd).toLowerCase() === tag
    ) {
      const nextCode = html.charCodeAt(nameEnd);
      if (nextCode === CHAR_GT) return nameEnd + 1;
      if (isAsciiSpace(nextCode) || nextCode === CHAR_SLASH) {
        const gt = html.indexOf('>', nameEnd);
        return gt === -1 ? html.length : gt + 1;
      }
    }
    pos = idx + 2;
  }
  return html.length;
};

interface HtmlTagFrame {
  href?: string;
  marks: UnknownRecord;
  ownHref?: string;
  ownMarks?: UnknownRecord;
  ownTarget?: string;
  tag: string;
  target?: string;
}

const recomputeTagFrames = (frames: HtmlTagFrame[], fromIndex: number) => {
  for (let i = fromIndex; i < frames.length; i += 1) {
    const prev = i > 0 ? frames[i - 1] : undefined;
    const frame = frames[i];
    frame.marks = prev
      ? frame.ownMarks
        ? { ...prev.marks, ...frame.ownMarks }
        : { ...prev.marks }
      : frame.ownMarks
        ? { ...frame.ownMarks }
        : {};
    frame.href = frame.ownHref !== undefined ? frame.ownHref : prev?.href;
    frame.target = frame.ownHref !== undefined ? frame.ownTarget : prev?.target;
  }
};

export const parseInlineHtml = (
  state: ImportState,
  html: string,
  path: string,
  sourceType: string
): Descendant[] => {
  if (!html) return [{ text: '' }];
  const converted: Descendant[] = [];
  const openTags: HtmlTagFrame[] = [];

  const pushText = (text: string) => {
    if (!text) return;
    incrementNodeCount(state, path, 'htmlText');
    const top = openTags.at(-1);
    const leaf = (
      top && Object.keys(top.marks).length > 0
        ? { ...top.marks, text }
        : { text }
    ) as Descendant;
    converted.push(
      top?.href !== undefined
        ? createImportedElement(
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
  for (let cursor = 0; cursor < html.length;) {
    const openIndex = html.indexOf('<', cursor);
    if (openIndex === -1) {
      pushText(decodeHtmlEntities(html.slice(textStart)));
      break;
    }

    const isComment = html.startsWith('<!--', openIndex);
    const nextCode = html.charCodeAt(openIndex + 1);
    const isCloseTag =
      nextCode === CHAR_SLASH && isAsciiLetter(html.charCodeAt(openIndex + 2));
    const isStartTag = isAsciiLetter(nextCode);

    if (!isComment && !isCloseTag && !isStartTag) {
      cursor = openIndex + 1;
      continue;
    }

    if (openIndex > textStart) {
      pushText(decodeHtmlEntities(html.slice(textStart, openIndex)));
    }

    if (isComment) {
      const commentEnd = html.indexOf('-->', openIndex + 4);
      cursor = commentEnd === -1 ? html.length : commentEnd + 3;
      textStart = cursor;
      continue;
    }

    const closeIndex = findTagClose(html, openIndex + 1);
    if (closeIndex === -1) {
      pushText(decodeHtmlEntities(html.slice(openIndex)));
      break;
    }

    incrementNodeCount(state, path, 'htmlTag');
    cursor = closeIndex + 1;
    textStart = cursor;

    if (isCloseTag) {
      let nameEnd = openIndex + 2;
      while (nameEnd < closeIndex && isTagNameChar(html.charCodeAt(nameEnd))) {
        nameEnd += 1;
      }
      const closingTag = html.slice(openIndex + 2, nameEnd).toLowerCase();
      for (
        let stackIndex = openTags.length - 1;
        stackIndex >= 0;
        stackIndex -= 1
      ) {
        if (openTags[stackIndex].tag === closingTag) {
          openTags.splice(stackIndex, 1);
          if (stackIndex < openTags.length) {
            recomputeTagFrames(openTags, stackIndex);
          }
          break;
        }
      }
      continue;
    }

    const {
      attrs,
      selfClosing: parsedSelfClosing,
      tag,
    } = parseTagBody(html, openIndex + 1, closeIndex);
    const isVoid = parsedSelfClosing || VOID_HTML_TAG_RE.test(tag);

    if (STRIP_HTML_TAG_RE.test(tag)) {
      recordDiagnostic(
        state,
        'unsafe-url',
        path,
        sourceType,
        'lossless',
        `<${tag}>`
      );
      if (!isVoid) {
        cursor = findClosingStripTagEnd(html, tag, cursor);
        textStart = cursor;
      }
      continue;
    }

    if (tag === 'br') {
      pushText('\n');
      continue;
    }

    if (!isVoid && openTags.length >= state.maxDepth) {
      throwLimitExceeded(state, path, tag);
    }

    const prev = openTags.at(-1);
    if (tag === 'a') {
      for (const attrKey in attrs) {
        if (attrKey === 'href' || attrKey === 'target') continue;
        if (attrKey === 'rel') {
          warnUnsafeRel(state, attrs.rel, `${path}.a.rel`, 'a');
          continue;
        }
        recordDiagnostic(
          state,
          'dropped-property',
          `${path}.a.${attrKey}`,
          'a'
        );
      }
      if (!isVoid) {
        const ownHref = attrs.href ?? '';
        const ownTarget = readNonEmptyString(attrs.target);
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

    const customMark = applyCustomMarkMapper(
      state,
      tag,
      { attrs: { ...attrs }, type: tag },
      path
    );
    const addedMarks: UnknownRecord = customMark ? { ...customMark } : {};
    if (!customMark) {
      if (!applyStandardMark(addedMarks, tag)) {
        recordDiagnostic(state, 'dropped-mark', path, tag);
      } else {
        if (
          addedMarks.script &&
          prev?.marks.script &&
          prev.marks.script !== addedMarks.script
        ) {
          recordDiagnostic(state, 'dropped-mark', path, tag);
        }
        for (const attrKey in attrs) {
          if (
            attrKey === 'class' &&
            ((tag === 'mark' && attrs.class === 'cdx-marker') ||
              (tag === 'code' && attrs.class === 'inline-code'))
          ) {
            continue;
          }
          recordDiagnostic(
            state,
            'dropped-property',
            `${path}.${tag}.${attrKey}`,
            tag
          );
        }
      }
    }
    if (!isVoid) {
      openTags.push({
        href: prev?.href,
        marks: prev ? { ...prev.marks, ...addedMarks } : addedMarks,
        ownMarks: addedMarks,
        tag,
        target: prev?.target,
      });
    }
  }

  return converted.length > 0 ? converted : [{ text: '' }];
};
