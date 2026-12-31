// Links to a place in the document. The browser finds only what is on the page.
import { provide } from '../core/facet';
import { viewFacet } from '../core/mounted';
import { plainText, point, span } from '../core/read';
import type { EditorState } from '../core/types';
import type { Mounted } from './focus';

/** What the address of a heading is made of. */
export const slugOf = (text: string) =>
  text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-|-$/g, '');

/** The block that `#name` means: the one with that id, or the first heading with that text. */
function placeOf(state: EditorState, name: string, root?: string) {
  const { doc } = state;
  const key = doc.byId(name, root);
  const at = key && doc.node(key)?.at;
  if (at) return at;
  for (const [, place, node] of doc.nodes(span(0, doc.size(root), root))) {
    if (node.type === 'heading' && slugOf(plainText(state, node)) === name) {
      return place;
    }
  }
  return null;
}
/**
 * Goes to the block that the address names, when the view opens and when the address changes. An address with
 * `#:~:text=` is the browser's own. It finds blocks that are not on the page through `nativeFind`.
 */
export const deepLinks = () =>
  provide(viewFacet, (mounted) => {
    const { editor, host, view, root } = mounted as Mounted;
    const win = host.ownerDocument.defaultView;
    if (!win) return undefined;
    const go = () => {
      let name = win.location.hash.slice(1);
      try {
        name = decodeURIComponent(name);
      } catch {
        // A lone percent sign is part of the name.
      }
      const at = name && placeOf(editor.state, name, root);
      if (at) void view.reveal(point(at.pos + 1, root));
    };
    const frame = win.requestAnimationFrame(go);
    win.addEventListener('hashchange', go);
    return () => {
      win.cancelAnimationFrame(frame);
      win.removeEventListener('hashchange', go);
    };
  });
