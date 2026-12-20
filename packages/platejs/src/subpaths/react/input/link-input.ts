import {
  isElementNode,
  isTextNode,
  type Point,
  type TextSelection,
} from '../../../core';
import type { InputClipboardContext } from '../../../dom/input/clipboard-types';
import { parseClipboardHtmlDoc } from './html-input';

export function extractSingleUrlMatchingHtml(
  doc: Document,
  html: string,
  text: string
): string | null {
  const trimmed = text.trim();
  if (!trimmed || !/^https?:\/\/\S+$/i.test(trimmed)) return null;
  if (!html || !/<[a-z!/]/i.test(html)) return trimmed;
  try {
    const parsed = parseClipboardHtmlDoc(doc, html);
    const body = parsed?.body;
    if (!body || body.textContent?.trim() !== trimmed) return null;
    if (body.children.length === 0) return trimmed;
    if (body.children.length === 1) {
      const only = body.children[0];
      if (only.tagName === 'A') return trimmed;
      if (
        only.tagName === 'P' ||
        only.tagName === 'DIV' ||
        only.tagName === 'SPAN'
      ) {
        if (only.children.length === 0) return trimmed;
        if (only.children.length === 1 && only.children[0].tagName === 'A') {
          return trimmed;
        }
      }
    }
  } catch {
    // Ignore DOMParser errors.
  }
  return null;
}

export function tryPasteSingleUrl(
  ctx: InputClipboardContext,
  event: ClipboardEvent,
  html: string,
  text: string,
  alreadyPrevented: boolean,
  activeSelForPaste: TextSelection | null,
  targetPtForPaste: Point | null
): boolean {
  const singleUrlFromHtml = extractSingleUrlMatchingHtml(ctx.doc, html, text);
  if (!singleUrlFromHtml || !targetPtForPaste) return false;
  const leaf = ctx.readNode(targetPtForPaste.path);
  const ownBefore =
    leaf && isTextNode(leaf) ? leaf.text.slice(0, targetPtForPaste.offset) : '';
  const parentPath = targetPtForPaste.path.slice(0, -1);
  const leafIdx = targetPtForPaste.path.at(-1) ?? 0;
  const parentNode = ctx.readNode(parentPath);
  let prefix = '';
  if (parentNode && isElementNode(parentNode) && leafIdx > 0) {
    for (let i = 0; i < leafIdx; i += 1) {
      const sib = parentNode.children[i];
      if (isTextNode(sib)) prefix += sib.text;
    }
  }
  if (/\[[^\]\n]+\]\($/.test(prefix + ownBefore)) {
    // native-override: insert pasted URL into markdown link syntax through model transaction
    if (!alreadyPrevented) event.preventDefault();
    ctx.commitInsertText(
      singleUrlFromHtml,
      ctx.ORIGIN_PASTE,
      false,
      activeSelForPaste,
      targetPtForPaste
    );
    ctx.syncSelectionToDOM();
    ctx.maybeScrollForSoftKeyboard();
    return true;
  }
  if (ctx.runInputRules(targetPtForPaste, 'paste', singleUrlFromHtml)) {
    // native-override: paste input rule transformed pasted URL so suppress native browser paste
    if (!alreadyPrevented) event.preventDefault();
    ctx.maybeScrollForSoftKeyboard();
    return true;
  }
  return false;
}
