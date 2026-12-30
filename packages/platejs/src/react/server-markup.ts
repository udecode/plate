import { toHTML } from '../core/draw';
import type { Editor } from '../core/editor';
import { span } from '../core/read';

/** The content of a root as HTML, so that a page from a server shows it before its scripts run. */
export function markupOf(editor: Editor, root?: string): string {
  const { doc } = editor;
  const all = doc.slice(span(0, doc.size(root), root));
  return toHTML(editor, all.value.children);
}
