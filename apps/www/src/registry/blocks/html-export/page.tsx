import fs from 'node:fs/promises';
import path from 'node:path';

import type { Metadata } from 'next';
import type { EditorDocumentValue } from 'platejs';
import { renderStaticHtml } from 'platejs/static';
import * as React from 'react';

import { htmlExportValue } from '@/registry/blocks/html-export/components/editor/html-export-value';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import {
  EditorClient,
  EditorViewClient,
  ExportHtmlButton,
  HtmlExportPanes,
  HtmlIframe,
} from '@/registry/components/editor/html-export';
import { BaseEditorKit } from '@/registry/components/editor/plugins-static';

export const metadata: Metadata = {
  title: 'HTML Export',
};

const getCachedTailwindCss = React.cache(async () => {
  const cssPath = path.join(process.cwd(), 'public', 'tailwind.css');

  try {
    return await fs.readFile(cssPath, 'utf-8');
  } catch (error) {
    if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
      return '';
    }

    throw error;
  }
});

const createHtmlDocument = ({
  editorHtml,
  katexCDN,
  tailwindCss,
  theme,
}: {
  editorHtml: string;
  tailwindCss: string;
  katexCDN?: string;
  theme?: string;
}) => `<!DOCTYPE html>
<html lang="en"${theme === 'dark' ? ' class="dark"' : ''}>
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="light dark" />
    ${tailwindCss ? `<style>${tailwindCss}</style>` : ''}
    ${katexCDN}
    <link rel="preconnect" href="https://fonts.googleapis.com" />
    <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
    <link
      href="https://fonts.googleapis.com/css2?family=Inter:wght@400;700&family=JetBrains+Mono:wght@400..700&display=swap"
      rel="stylesheet"
    />
    <style>
      :root {
        --font-sans: 'Inter', 'Inter Fallback';
        --font-heading: 'Inter', 'Inter Fallback';
        --font-mono: 'JetBrains Mono', 'JetBrains Mono Fallback';
      }
    </style>
  </head>
  <body>
    ${editorHtml}
  </body>
</html>`;

const createValue = (): EditorDocumentValue => ({
  children: structuredClone(htmlExportValue.children),
});

export default async function HtmlExportBlock() {
  const tailwindCss = await getCachedTailwindCss();
  const katexCDN = `<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/katex@0.19.1/dist/katex.css" integrity="sha384-dyEuTchRIWTUUS5esbTCpMfx+B+xfO8EoTt5SiUbKmafuP0Gilzcq4YNJuy9EkCC" crossorigin="anonymous">`;

  const theme = 'light';

  const { data: editorHtml } = await renderStaticHtml(createValue(), {
    component: EditorStatic,
    plugins: BaseEditorKit,
    props: {
      variant: 'export',
    },
  });

  const html = createHtmlDocument({
    editorHtml,
    katexCDN,
    tailwindCss,
    theme,
  });

  return (
    <div className="flex h-dvh min-w-0 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b px-4">
        <h1 className="truncate text-sm font-medium">
          One value, three outputs
        </h1>
        <ExportHtmlButton
          className="shrink-0"
          html={html}
          serverTheme={theme}
        />
      </header>
      <HtmlExportPanes
        editor={<EditorClient value={createValue()} />}
        html={
          <HtmlIframe
            className="block size-full"
            html={html}
            serverTheme={theme}
          />
        }
        view={<EditorViewClient value={createValue()} />}
      />
    </div>
  );
}
