'use client';

import { DownloadIcon } from 'lucide-react';
import { useTheme } from 'next-themes';
import type { EditorOptions } from 'platejs';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { Button, buttonVariants } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { Editor, EditorView } from '@/registry/components/editor/editor';
import { EditorKit } from '@/registry/components/editor/plugins';
import { useObjectUrl } from '@/registry/hooks/use-object-url';

import { FixedToolbarPlugin } from './fixed-toolbar-buttons';
import { FloatingToolbarPlugin } from './floating-toolbar-buttons';
import { BaseEditorKit } from './plugins-static';

const subscribeNever = () => () => {};

const stripDarkClass = (className: string) =>
  className
    .split(/\s+/)
    .filter((token) => token && token !== 'dark')
    .join(' ');

function useThemedHtml(html: string, serverTheme?: string) {
  const { resolvedTheme } = useTheme();
  const hydrated = React.useSyncExternalStore(
    subscribeNever,
    () => true,
    () => false
  );

  return React.useMemo(() => {
    if (!hydrated) return html;

    const doc = new DOMParser().parseFromString(html, 'text/html');
    const isDark = resolvedTheme === 'dark';

    // Static fragments exclude form controls. The standalone document can
    // use the same checkbox styling as the editor without enabling edits.
    for (const marker of doc.querySelectorAll(
      'li > div > span[data-slot="checkbox"][role="checkbox"]'
    )) {
      const checkbox = document.createElement('button');
      for (const attr of marker.attributes) {
        checkbox.setAttribute(attr.name, attr.value);
      }
      checkbox.type = 'button';
      checkbox.disabled = true;
      checkbox.append(...marker.childNodes);
      marker.replaceWith(checkbox);
    }

    doc.body.className = isDark
      ? document.body.className
      : stripDarkClass(document.body.className);
    if (serverTheme !== resolvedTheme) {
      doc.documentElement.classList.toggle('dark', isDark);
    }

    return `<!DOCTYPE html>\n${doc.documentElement.outerHTML}`;
  }, [html, hydrated, resolvedTheme, serverTheme]);
}

export function ExportHtmlButton({
  className,
  html,
  serverTheme,
}: {
  html: string;
  className?: string;
  serverTheme?: string;
}) {
  const themedHtml = useThemedHtml(html, serverTheme);
  const blob = React.useMemo(
    () => new Blob([themedHtml], { type: 'text/html' }),
    [themedHtml]
  );
  const url = useObjectUrl(blob);

  return (
    <a
      aria-label="Export HTML"
      className={cn(buttonVariants({ size: 'sm' }), className)}
      data-slot="button"
      download="editor-export.html"
      href={url ?? undefined}
      rel="noopener noreferrer"
    >
      <DownloadIcon aria-hidden />
      Export HTML
    </a>
  );
}

const PANES = [
  { label: 'Editor', name: 'editor', note: 'Read-only editor' },
  { label: 'EditorView', name: 'view', note: 'Static preview' },
  { label: 'HTML Iframe', name: 'html', note: 'Exported file' },
] as const;

type PaneName = (typeof PANES)[number]['name'];

/** Shows every pane side by side, or one at a time when they cannot fit. */
export function HtmlExportPanes(props: Record<PaneName, React.ReactNode>) {
  const [active, setActive] = React.useState<PaneName>('editor');

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div
        aria-label="Output"
        className="flex shrink-0 gap-1 border-b p-1.5 @4xl:hidden"
        role="group"
      >
        {PANES.map(({ label, name }) => (
          <Button
            key={name}
            aria-pressed={active === name}
            className="min-w-0 flex-1 px-2 text-muted-foreground aria-pressed:bg-muted aria-pressed:text-foreground pointer-coarse:h-10"
            size="sm"
            variant="ghost"
            onClick={() => setActive(name)}
          >
            {label}
          </Button>
        ))}
      </div>
      <div className="grid min-h-0 flex-1 @4xl:grid-cols-3 @4xl:divide-x">
        {PANES.map(({ label, name, note }) => (
          <section
            key={name}
            aria-label={label}
            className={cn(
              'flex min-h-0 min-w-0 flex-col',
              active !== name && '@max-4xl:hidden'
            )}
          >
            <div className="flex h-10 shrink-0 items-center gap-2 border-b bg-muted/30 px-4 text-xs @max-4xl:hidden">
              <h2 className="shrink-0 font-medium">{label}</h2>
              <span className="truncate text-muted-foreground">{note}</span>
            </div>
            <div
              className={cn(
                'min-h-0 flex-1 overflow-y-auto overscroll-contain',
                name !== 'html' && 'px-[clamp(24px,12.5%,64px)] pb-10'
              )}
            >
              {props[name]}
            </div>
          </section>
        ))}
      </div>
    </div>
  );
}

export function HtmlIframe({
  html,
  serverTheme,
  ...props
}: {
  html: string;
  serverTheme?: string;
} & React.ComponentProps<'iframe'>) {
  const content = useThemedHtml(html, serverTheme);

  return (
    <iframe
      title="Preview"
      sandbox="allow-same-origin"
      srcDoc={content}
      {...props}
    />
  );
}

export function EditorClient({
  value,
}: {
  value: EditorOptions['initialValue'];
}) {
  const editor = useCreateEditor({
    plugins: [
      ...EditorKit,
      FixedToolbarPlugin.configure({ enabled: false }),
      FloatingToolbarPlugin.configure({ enabled: false }),
    ],
    initialValue: value,
  });

  return (
    <EditorRoot readOnly editor={editor}>
      <Editor variant="none" />
    </EditorRoot>
  );
}

export const EditorViewClient = ({
  value,
}: {
  value: EditorOptions['initialValue'];
}) => {
  const editor = useCreateEditor({
    plugins: BaseEditorKit,
    initialValue: value,
  });

  return <EditorView variant="none" editor={editor} />;
};
