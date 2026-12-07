import { createEditorView, type Editor } from 'platejs';
import { EditorStatic } from 'platejs/static';
import {
  extractDocumentTabs,
  formatTabUrl,
} from 'platejs/workspace/document-tabs';
import * as React from 'react';

import { cn } from '@/lib/utils';

/**
 * Server-safe static renderer for multi-tab Plate documents. Renders the tab
 * navigation bar (with `?tab=<id>` links) and the selected tab root via
 * `EditorStatic` + `createEditorView`.
 */
export function DocumentTabsStatic({
  activeTabId,
  baseUrl = '',
  className,
  editor,
}: Readonly<{
  activeTabId?: string;
  baseUrl?: string;
  className?: string;
  editor: Editor;
}>) {
  const extracted = extractDocumentTabs(editor.read.value());
  const selected =
    (activeTabId ? extracted.byId.get(activeTabId) : undefined) ??
    extracted.flat[0];

  if (!selected) {
    return null;
  }

  const rootView =
    selected.rootKey === 'main'
      ? editor
      : createEditorView(editor, { root: selected.rootKey });

  return (
    <div
      className={cn('flex flex-col gap-4 md:flex-row', className)}
      data-active-tab={selected.tabId}
      data-slot="document-tabs-static"
    >
      <nav
        aria-label="Document tabs"
        className="w-full shrink-0 space-y-1 md:w-56"
      >
        {extracted.flat.map((tab) => (
          <a
            key={tab.tabId}
            aria-current={tab.tabId === selected.tabId ? 'page' : undefined}
            className={cn(
              'block truncate rounded-md px-2.5 py-1.5 text-sm',
              tab.tabId === selected.tabId
                ? 'bg-accent font-medium text-accent-foreground'
                : 'text-muted-foreground hover:bg-muted/60 hover:text-foreground'
            )}
            href={formatTabUrl(baseUrl, tab.tabId)}
            style={{ paddingLeft: `${10 + tab.nestingLevel * 14}px` }}
          >
            {tab.iconEmoji ? `${tab.iconEmoji} ` : ''}
            {tab.title}
          </a>
        ))}
      </nav>

      <div
        className={cn(
          'min-w-0 flex-1',
          selected.layout === 'paged' &&
            'mx-auto max-w-[816px] rounded border p-8 shadow-xs'
        )}
        data-layout={selected.layout}
      >
        <EditorStatic
          className="break-words whitespace-break-spaces"
          editor={rootView}
        />
      </div>
    </div>
  );
}
