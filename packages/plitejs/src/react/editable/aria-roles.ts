export const ARIA_MULTILINE_ROLES: ReadonlySet<string> = new Set([
  'searchbox',
  'textbox',
]);

export const ARIA_READONLY_ROLES: ReadonlySet<string> = new Set([
  'checkbox',
  'columnheader',
  'combobox',
  'grid',
  'gridcell',
  'listbox',
  'radiogroup',
  'rowheader',
  'searchbox',
  'slider',
  'spinbutton',
  'switch',
  'textbox',
  'treegrid',
]);

const WAI_ARIA_CONCRETE_ROLES: ReadonlySet<string> = new Set([
  'alert',
  'alertdialog',
  'application',
  'article',
  'banner',
  'blockquote',
  'button',
  'caption',
  'cell',
  'checkbox',
  'code',
  'columnheader',
  'combobox',
  'complementary',
  'contentinfo',
  'definition',
  'deletion',
  'dialog',
  'directory',
  'document',
  'emphasis',
  'feed',
  'figure',
  'form',
  'generic',
  'grid',
  'gridcell',
  'group',
  'heading',
  'img',
  'insertion',
  'link',
  'list',
  'listbox',
  'listitem',
  'log',
  'main',
  'marquee',
  'math',
  'menu',
  'menubar',
  'menuitem',
  'menuitemcheckbox',
  'menuitemradio',
  'meter',
  'navigation',
  'none',
  'note',
  'option',
  'paragraph',
  'presentation',
  'progressbar',
  'radio',
  'radiogroup',
  'region',
  'row',
  'rowgroup',
  'rowheader',
  'scrollbar',
  'search',
  'searchbox',
  'separator',
  'slider',
  'spinbutton',
  'status',
  'strong',
  'subscript',
  'superscript',
  'switch',
  'tab',
  'table',
  'tablist',
  'tabpanel',
  'term',
  'textbox',
  'time',
  'timer',
  'toolbar',
  'tooltip',
  'tree',
  'treegrid',
  'treeitem',
]);

export const resolveEffectiveRole = (
  role: string | undefined
): string | null => {
  if (role === undefined) return 'textbox';

  for (const token of role.trim().toLowerCase().split(/\s+/)) {
    if (WAI_ARIA_CONCRETE_ROLES.has(token)) {
      return token;
    }
  }

  return null;
};

export type VirtualizedFlowItemRole = 'article' | 'listitem';

/**
 * Resolve the W3C ARIA 1.3 item role for virtualized block-flow wrappers.
 * Only `feed -> article` and `list -> listitem` admit flat document blocks as
 * direct set-indexed children without additional cell or widget contracts.
 */
export const resolveVirtualizedFlowItemRole = (
  effectiveRole: string | null
): VirtualizedFlowItemRole | null => {
  if (effectiveRole === 'feed') return 'article';
  if (effectiveRole === 'list') return 'listitem';

  return null;
};
