// Where the browser paints highlights, a match is a range over the text, and the page needs no element for each one.
import type { ViewScope } from '../../core';
import type { MountedHost } from '../../core/mounted';

/** The entries of `CSS.highlights` for the active match and for the others. */
export const CURRENT_HIGHLIGHT = 'editor-search-current';
export const MATCH_HIGHLIGHT = 'editor-search';

/**
 * The colors of a `<mark>`. The layer lets any rule of the app outside of one replace them. The active match is a `<mark>`
 * already, and a color painted over it would cover the ones that an app gives that element.
 */
const STYLE = `@layer platejs{::highlight(${MATCH_HIGHLIGHT}){background-color:Mark;color:MarkText}}`;

const painting =
  /*#__PURE__*/
  new WeakSet<ViewScope>();
const styled =
  /*#__PURE__*/
  new WeakSet<object>();

/** Whether a view paints matches itself. A static render and a browser without highlights need marks. */
export const paintsMatches = (scope: ViewScope): boolean => painting.has(scope);

/** Lets a view paint matches if its browser can, and tells whether it does. */
export function startPainting({ scope, view: { host } }: MountedHost): boolean {
  const { defaultView: win } = host.ownerDocument;
  if (!win?.CSS?.highlights || !win.Highlight) return false;
  painting.add(scope);
  // A shadow root does not take the styles of the page around it.
  const root = host.getRootNode();
  const tree = 'adoptedStyleSheets' in root ? root : host.ownerDocument;
  if (!styled.has(tree)) {
    styled.add(tree);
    const sheet = new win.CSSStyleSheet();
    sheet.replaceSync(STYLE);
    const sheets = (tree as { adoptedStyleSheets: unknown[] })
      .adoptedStyleSheets;
    (tree as { adoptedStyleSheets: unknown[] }).adoptedStyleSheets = [
      ...sheets,
      sheet,
    ];
  }
  return true;
}
