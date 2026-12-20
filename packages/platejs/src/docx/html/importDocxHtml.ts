import type { Descendant } from '../../core';
import { compileHtmlToNodes } from '../../html/html-parse';

/** Strips MS Office downlevel-hidden conditionals while preserving downlevel-revealed HTML content. */
function stripWordConditionalComments(html: string): string {
  return html
    .replace(/<!--\[if\s+!mso\]><!-->([\s\S]*?)<!--<!\[endif\]-->/gi, '$1')
    .replace(/<!\[if[^\]]*\]>/gi, '')
    .replace(/<!\[endif\]>/gi, '')
    .replace(/<!--\[if[^\]]*\]>[\s\S]*?<!\[endif\]-->/gi, '');
}

/** Imports Word HTML clipboard markup into Plate descendant nodes. */
export function importDocxHtml(html: string): readonly Descendant[] {
  return compileHtmlToNodes(stripWordConditionalComments(html));
}
