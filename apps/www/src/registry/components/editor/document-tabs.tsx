'use client';

import {
  AlignJustify,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FileCodeIcon,
  FileTextIcon,
  Link2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  ScissorsIcon,
  SquareSplitHorizontal,
  Trash2Icon,
} from 'lucide-react';
import type { EditorDocumentValue, Value } from 'platejs';
import { BaseDetailsPlugin } from 'platejs/details';
import { MarkdownPlugin } from 'platejs/markdown';
import {
  PaginationContent,
  PaginationPlugin,
  usePageLayout,
} from 'platejs/pagination/react';
import {
  EditorContent,
  NavigationFeedbackPlugin,
  type WrapContentProps,
  useEditorSelector,
  useModelEditor,
  useRootEditor,
} from 'platejs/react';
import { BaseTocPlugin, type Heading, readTocHeadings } from 'platejs/toc';
import {
  buildTabBundlePath,
  buildZipArchive,
  canReparentTab,
  DOCUMENT_TAB_MAX_DEPTH,
  DOCUMENT_TABS_MANIFEST_ROOT,
  type DocumentTabLayoutMode,
  type DocumentTabNode,
  type DocumentTabPagePreset,
  type DocumentTabRecord,
  type DocumentTabsExtractionResult,
  extractDocumentTabs,
  formatTabUrl,
  isDocumentTabRoot,
  parseTabIdFromUrl,
  projectTabDocument,
  relativeBundlePath,
  resolveTabAncestry,
  rewriteCrossTabLinksInNodes,
  type TabBundleFile,
} from 'platejs/workspace/document-tabs';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';

import {
  BaseDocumentTabMainPlugin,
  BaseDocumentTabPlugin,
  createDocumentTab,
  deleteDocumentTab,
  duplicateDocumentTab,
  moveDocumentTab,
  readDocumentTabs,
  renameDocumentTab,
  setDocumentTabIcon,
  setDocumentTabLayout,
  splitDocumentIntoTabs,
} from './document-tabs-plugin';

const QUICK_EMOJIS = ['📄', '🧱', '📋', '🚀', '📊', '🔒', '🧪', '📌'] as const;
const OUTLINE_TOP_OFFSET = 64;

type DocumentTabsContextValue = Readonly<{
  activeTab: DocumentTabRecord | null;
  activeTabId: string;
  extracted: DocumentTabsExtractionResult;
  selectTab: (tabId: string) => void;
}>;

const DocumentTabsContext =
  React.createContext<DocumentTabsContextValue | null>(null);

/** Read the enclosing `<DocumentTabsWorkspace>` active tab and tab tree state. */
export function useDocumentTabs(): DocumentTabsContextValue {
  const ctx = React.useContext(DocumentTabsContext);
  if (!ctx) {
    throw new Error(
      'useDocumentTabs must be used inside <DocumentTabsWorkspace>.'
    );
  }

  return ctx;
}

/**
 * Stable module-level `slots.wrapContent` component for `PaginationPlugin`
 * inside `<DocumentTabsWorkspace>`. Keeps `<Editable>` mounted across
 * Pageless <-> Paged switches and paginates only `'main'` and `'tab:*'` roots.
 */
export function DocumentTabPaginationContent(props: WrapContentProps) {
  const tabsCtx = React.useContext(DocumentTabsContext);
  const activeTab = tabsCtx?.activeTab;
  const layout = usePageLayout();
  const paged = activeTab ? activeTab.layout === 'paged' : layout !== null;
  const containerRef = React.useRef<HTMLDivElement>(null);
  const contentRef = React.useRef<HTMLDivElement>(null);
  const [containerWidth, setContainerWidth] = React.useState(0);
  const [contentHeight, setContentHeight] = React.useState(0);

  const pageWidth =
    layout?.pages.reduce((max, item) => Math.max(max, item.width), 0) ||
    (activeTab?.page?.preset === 'a4' ? 794 : 816);
  const fitZoom =
    paged && containerWidth > 0 && containerWidth < pageWidth + 16
      ? Math.min(1, Math.max(0.2, (containerWidth - 16) / pageWidth))
      : 1;
  const isZoomed = paged && Math.abs(fitZoom - 1) > 1e-4;
  const unscaledWidth = isZoomed
    ? Math.max(pageWidth, Math.floor((containerWidth - 0.5) / fitZoom))
    : pageWidth;
  const scaledHeight =
    isZoomed && contentHeight > 0 ? Math.ceil(contentHeight * fitZoom) : 0;

  React.useLayoutEffect(() => {
    const container = containerRef.current;
    if (!container) return undefined;

    const update = () => {
      const next = container.clientWidth;
      setContainerWidth((prev) => (prev === next ? prev : next));
    };

    const observer = new ResizeObserver(update);
    observer.observe(container);
    update();

    return () => observer.disconnect();
  }, []);

  React.useLayoutEffect(() => {
    if (!isZoomed) return undefined;

    const content = contentRef.current;
    if (!content) return undefined;

    const update = () => {
      const next = content.offsetHeight;
      setContentHeight((prev) => (prev === next ? prev : next));
    };

    const observer = new ResizeObserver(update);
    observer.observe(content);
    update();

    return () => observer.disconnect();
  }, [isZoomed, layout?.pageCount, unscaledWidth]);

  return (
    <div className="relative mx-auto w-full min-w-0" ref={containerRef}>
      <div
        className="relative print:static! print:h-auto! print:w-full!"
        data-page-fit-sizer=""
        style={
          isZoomed
            ? {
                height: scaledHeight > 0 ? `${scaledHeight}px` : undefined,
                width: '100%',
              }
            : undefined
        }
      >
        <div
          className="print:static! print:w-full! print:transform-none!"
          data-page-fit-content=""
          data-page-zoom={String(fitZoom)}
          ref={contentRef}
          style={
            isZoomed
              ? {
                  left: 0,
                  position: 'absolute',
                  top: 0,
                  transform: `scale(${fitZoom})`,
                  transformOrigin: 'top left',
                  width: `${unscaledWidth}px`,
                }
              : undefined
          }
        >
          <PaginationContent
            {...props}
            enabled={activeTab ? activeTab.layout === 'paged' : undefined}
            matchRoot={isDocumentTabRoot}
            page={activeTab?.page}
          />
        </div>
      </div>
    </div>
  );
}

/** Live React kit for Document Tabs with zero-remount per-tab PaginationPlugin wiring. */
export const DocumentTabsKit = [
  BaseDocumentTabMainPlugin,
  BaseDocumentTabPlugin,
  PaginationPlugin.configure({
    initialState: {
      enabled: false,
      page: { margins: 72, preset: 'letter' },
      pageGap: 24,
    },
    slots: {
      wrapContent: DocumentTabPaginationContent,
    },
  }),
];

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

function sanitizeExportHref(rawHref: string): string {
  const trimmed = rawHref.trim();
  if (
    trimmed.startsWith('#') ||
    trimmed.startsWith('?') ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('./') ||
    trimmed.startsWith('../')
  ) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    if (
      parsed.protocol === 'http:' ||
      parsed.protocol === 'https:' ||
      parsed.protocol === 'mailto:'
    ) {
      return trimmed;
    }
  } catch {
    return '#';
  }

  return '#';
}

function renderSimpleNodesHtml(nodes: readonly unknown[]): string {
  const renderInline = (node: unknown): string => {
    if (typeof node !== 'object' || node === null) return '';
    const rec = node as Record<string, unknown>;
    if (typeof rec.text === 'string') {
      let html = escapeHtml(rec.text);
      if (rec.code) html = `<code>${html}</code>`;
      if (rec.bold) html = `<strong>${html}</strong>`;
      if (rec.italic) html = `<em>${html}</em>`;
      if (rec.underline) html = `<u>${html}</u>`;

      return html;
    }
    const inner = Array.isArray(rec.children)
      ? rec.children.map(renderInline).join('')
      : '';
    if (rec.type === 'a' || rec.type === 'link') {
      const rawHref = typeof rec.url === 'string' ? rec.url : '#';

      return `<a href="${escapeHtml(sanitizeExportHref(rawHref))}">${inner}</a>`;
    }

    return inner;
  };

  const renderBlock = (node: unknown): string => {
    if (typeof node !== 'object' || node === null) return '';
    const rec = node as Record<string, unknown>;
    const type = typeof rec.type === 'string' ? rec.type : 'paragraph';
    const children = Array.isArray(rec.children) ? rec.children : [];
    const inner = children.map(renderInline).join('');

    if (type === 'heading' || /^h[1-6]$/.test(type)) {
      const level =
        type === 'heading' && typeof rec.level === 'number'
          ? Math.min(6, Math.max(1, rec.level))
          : Number(type.slice(1)) || 1;
      const idAttr =
        typeof rec.id === 'string' ? ` id="heading-${escapeHtml(rec.id)}"` : '';

      return `<h${level}${idAttr}>${inner}</h${level}>`;
    }
    if (type === 'blockquote') return `<blockquote>${inner}</blockquote>`;
    if (type === 'code_block' || type === 'codeBlock') {
      return `<pre><code>${escapeHtml(
        children
          .map((c) =>
            typeof c === 'object' && c !== null && 'children' in c
              ? ((c as { children?: unknown[] }).children ?? [])
                  .map((t) => {
                    const text =
                      typeof t === 'object' && t !== null && 'text' in t
                        ? (t as { text?: unknown }).text
                        : '';

                    return typeof text === 'string' ? text : '';
                  })
                  .join('')
              : ''
          )
          .join('\n')
      )}</code></pre>`;
    }

    return `<p>${inner}</p>`;
  };

  return nodes.map(renderBlock).join('\n');
}

function triggerDownload(blob: Blob, filename: string): void {
  if (
    typeof window === 'undefined' ||
    typeof URL.createObjectURL !== 'function'
  ) {
    return;
  }
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  URL.revokeObjectURL(url);
}

/**
 * Build scoped export artifacts for either the active tab or all tabs in the
 * document (with cross-tab `?tab=` links rewritten to relative bundle paths).
 */
export function buildScopedTabExport(
  editor: ReturnType<typeof useModelEditor>,
  options: Readonly<{
    activeTabId: string;
    format: 'html' | 'markdown';
    scope: 'all' | 'current';
  }>
): Readonly<{
  files: readonly TabBundleFile[];
  zipBytes?: Uint8Array;
}> {
  const doc = editor.read.value();
  const extracted = extractDocumentTabs(doc);
  const targets =
    options.scope === 'current'
      ? [extracted.byId.get(options.activeTabId) ?? extracted.flat[0]].filter(
          (tab): tab is DocumentTabRecord => Boolean(tab)
        )
      : [...extracted.flat];

  const ext = options.format === 'markdown' ? 'md' : 'html';
  const pathByTabId = new Map<string, string>();
  for (const tab of extracted.flat) {
    pathByTabId.set(tab.tabId, buildTabBundlePath(extracted, tab.tabId, ext));
  }

  const markdownApi = editor.plugin(MarkdownPlugin);
  const files: TabBundleFile[] = [];

  for (const tab of targets) {
    const projected = projectTabDocument(doc, tab.tabId);
    if (!projected) continue;

    const currentPath =
      pathByTabId.get(tab.tabId) ?? `tabs/${tab.tabId}.${ext}`;
    const rewrittenChildren =
      options.scope === 'all'
        ? rewriteCrossTabLinksInNodes(projected.children, (targetId) => {
            const targetPath = pathByTabId.get(targetId);

            return targetPath
              ? relativeBundlePath(currentPath, targetPath)
              : null;
          })
        : projected.children;

    const rewrittenDoc: EditorDocumentValue = {
      ...projected,
      children: rewrittenChildren as Value,
    };

    if (options.format === 'markdown') {
      const serialized = markdownApi.installed
        ? markdownApi.api.serialize({ document: rewrittenDoc })
        : null;
      const md =
        serialized && serialized.ok
          ? serialized.data
          : rewrittenChildren
              .map((node) => renderSimpleNodesHtml([node]))
              .join('\n\n');
      files.push({ content: md, path: currentPath });
    } else {
      const pageSize = tab.page?.preset === 'a4' ? 'A4' : 'Letter';
      const marginsPt = tab.page?.margins ?? 72;
      const pageRule =
        tab.layout === 'paged'
          ? `@page { size: ${pageSize}; margin: ${marginsPt}pt; }`
          : '@page { margin: 16mm; }';
      const bodyHtml = renderSimpleNodesHtml(rewrittenChildren);
      const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>${escapeHtml(tab.title)}</title>
  <style>${pageRule} body { font-family: system-ui, sans-serif; max-width: ${tab.layout === 'paged' ? '720px' : '960px'}; margin: 2rem auto; padding: 0 1.5rem; line-height: 1.6; }</style>
</head>
<body>
${bodyHtml}
</body>
</html>`;
      files.push({ content: html, path: currentPath });
    }
  }

  if (options.scope === 'all') {
    const manifestJson = JSON.stringify(
      {
        format: options.format,
        tabs: targets.map((tab) => ({
          iconEmoji: tab.iconEmoji ?? null,
          layout: tab.layout,
          nestingLevel: tab.nestingLevel,
          page: tab.page ?? null,
          parentTabId: tab.parentTabId,
          path: pathByTabId.get(tab.tabId) ?? null,
          tabId: tab.tabId,
          title: tab.title,
        })),
      },
      null,
      2
    );
    files.push({ content: manifestJson, path: 'manifest.json' });

    return {
      files,
      zipBytes: buildZipArchive(files),
    };
  }

  return { files };
}

/**
 * Interactive 3-level nested Document Tabs workspace wrapping a single Plate
 * editor with collapsible tab tree, inline per-tab heading outline, per-tab
 * Pageless/Paged layout toggle, `?tab=` URL sync, and scoped Current/All export.
 */
export function DocumentTabsWorkspace({
  children,
  className,
  initialTabId,
  onExport,
  syncUrl = true,
}: Readonly<{
  children?: React.ReactNode;
  className?: string;
  initialTabId?: string;
  onExport?: (
    summary: Readonly<{ fileCount: number; format: string; scope: string }>
  ) => void;
  syncUrl?: boolean;
}>) {
  const model = useModelEditor();
  const manifestSnapshot = useEditorSelector(
    (editor) => {
      const doc = editor.read.value();
      const { roots } = doc;
      const hasManifest =
        roots !== undefined &&
        Object.hasOwn(roots, DOCUMENT_TABS_MANIFEST_ROOT);

      return {
        hasManifest,
        manifestNodes: hasManifest ? roots[DOCUMENT_TABS_MANIFEST_ROOT] : null,
        tabRootKeys: roots
          ? Object.keys(roots)
              .filter((k) => k.startsWith('tab:'))
              .sort()
          : [],
      };
    },
    {
      dependsOn: 'document',
      equalityFn: (left, right) =>
        left.hasManifest === right.hasManifest &&
        left.manifestNodes === right.manifestNodes &&
        left.tabRootKeys.length === right.tabRootKeys.length &&
        left.tabRootKeys.every((key, idx) => key === right.tabRootKeys[idx]),
    }
  );

  const extracted = React.useMemo(() => {
    const stubRoots: Record<string, readonly unknown[]> = {};
    for (const rootKey of manifestSnapshot.tabRootKeys) {
      stubRoots[rootKey] = [];
    }
    if (manifestSnapshot.hasManifest) {
      stubRoots[DOCUMENT_TABS_MANIFEST_ROOT] =
        (manifestSnapshot.manifestNodes as readonly unknown[] | null) ?? [];
    }

    return extractDocumentTabs({
      children: [],
      ...(Object.keys(stubRoots).length > 0 ? { roots: stubRoots } : {}),
    });
  }, [manifestSnapshot]);

  const [activeTabId, setActiveTabId] = React.useState<string>(() => {
    if (initialTabId && extracted.byId.has(initialTabId)) return initialTabId;
    if (syncUrl && typeof window !== 'undefined') {
      const fromUrl = parseTabIdFromUrl(window.location.href);
      if (fromUrl && extracted.byId.has(fromUrl)) return fromUrl;
    }

    return extracted.flat[0]?.tabId ?? 'main';
  });

  // Fall back to first visible tab whenever active tab is removed or redacted.
  const effectiveActiveTabId = extracted.byId.has(activeTabId)
    ? activeTabId
    : (extracted.flat[0]?.tabId ?? 'main');
  const activeTab = extracted.byId.get(effectiveActiveTabId) ?? null;

  const [sidebarOpen, setSidebarOpen] = React.useState(true);
  const [mobileSidebarOpen, setMobileSidebarOpen] = React.useState(false);

  const selectTab = React.useCallback(
    (nextTabId: string) => {
      const currentTabs = readDocumentTabs(model);
      if (!currentTabs.byId.has(nextTabId)) return;
      setActiveTabId(nextTabId);
      setMobileSidebarOpen(false);
      if (syncUrl && typeof window !== 'undefined') {
        const nextUrl = formatTabUrl(window.location.href, nextTabId);
        window.history.replaceState(null, '', nextUrl);
      }
    },
    [model, syncUrl]
  );

  React.useEffect(() => {
    if (!syncUrl || typeof window === 'undefined') return undefined;
    const onPopState = () => {
      const fromUrl = parseTabIdFromUrl(window.location.href);
      if (fromUrl && extracted.byId.has(fromUrl)) {
        setActiveTabId(fromUrl);
      }
    };
    window.addEventListener('popstate', onPopState);

    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, [extracted.byId, syncUrl]);

  const [collapsedIds, setCollapsedIds] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [showOutline, setShowOutline] = React.useState(true);

  const contextValue = React.useMemo<DocumentTabsContextValue>(
    () => ({
      activeTab,
      activeTabId: effectiveActiveTabId,
      extracted,
      selectTab,
    }),
    [activeTab, effectiveActiveTabId, extracted, selectTab]
  );

  const activeRoot =
    activeTab && activeTab.rootKey !== 'main' ? activeTab.rootKey : undefined;
  const activeEditor = useRootEditor(activeRoot);
  const [renamingId, setRenamingId] = React.useState<string | null>(null);
  const [renameDraft, setRenameDraft] = React.useState('');
  const [statusMessage, setStatusMessage] = React.useState<{
    error: boolean;
    text: string;
  } | null>(null);
  const [activeHeadingKey, setActiveHeadingKey] = React.useState<
    Heading['key'] | null
  >(null);
  const pinnedHeadingRef = React.useRef<Heading['key'] | null>(null);

  const activeHeadings: readonly Heading[] = useEditorSelector(
    activeEditor,
    (innerEditor) => {
      if (!activeTab) return [];
      if (innerEditor.plugin(BaseTocPlugin).installed) {
        return innerEditor.read((state) =>
          readTocHeadings({ editor: innerEditor, state })
        );
      }
      const fallback: Heading[] = [];
      const nodes = innerEditor.read.children();
      for (const node of nodes) {
        if (typeof node !== 'object' || node === null) continue;
        const rec = node as Record<string, unknown>;
        const type = typeof rec.type === 'string' ? rec.type : '';
        const level =
          type === 'heading' && typeof rec.level === 'number'
            ? rec.level
            : /^h([1-6])$/.test(type)
              ? Number(type.slice(1))
              : null;
        if (level && level >= 1 && level <= 6) {
          const title = (Array.isArray(rec.children) ? rec.children : [])
            .map((c) => {
              const text =
                typeof c === 'object' && c !== null && 'text' in c
                  ? (c as { text?: unknown }).text
                  : '';

              return typeof text === 'string' ? text : '';
            })
            .join('')
            .trim();
          if (title) {
            fallback.push({
              key: (typeof rec.id === 'string'
                ? rec.id
                : title) as Heading['key'],
              level: level as Heading['level'],
              title,
            });
          }
        }
      }

      return fallback;
    },
    {
      dependsOn: 'document',
      equalityFn: (left, right) =>
        left.length === right.length &&
        left.every(
          (item, idx) =>
            item.key === right[idx]?.key &&
            item.level === right[idx]?.level &&
            item.title === right[idx]?.title
        ),
    }
  );

  const pageLayout = usePageLayout();

  const flashStatus = React.useCallback((text: string, error = false) => {
    const message = { error, text };

    setStatusMessage(message);
    window.setTimeout(() => {
      setStatusMessage((prev) => (prev === message ? null : prev));
    }, 2200);
  }, []);

  const handleAddTab = React.useCallback(
    (parentTabId: string | null) => {
      const nextId = createDocumentTab(model, {
        layout: 'pageless',
        parentTabId,
        title: parentTabId ? 'New subtab' : `Tab ${extracted.flat.length + 1}`,
      });
      if (parentTabId) {
        setCollapsedIds((prev) => {
          const copy = new Set(prev);
          copy.delete(parentTabId);

          return copy;
        });
      }
      selectTab(nextId);
    },
    [extracted.flat.length, model, selectTab]
  );

  const handleCopyLink = React.useCallback(
    async (tabId: string) => {
      const base =
        typeof window !== 'undefined'
          ? window.location.href
          : 'https://platejs.org';
      const url = formatTabUrl(base, tabId);

      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        flashStatus('Could not copy link: clipboard is unavailable', true);
        return;
      }
      try {
        await navigator.clipboard.writeText(url);
        flashStatus(`Copied link for ?tab=${tabId}`);
      } catch (error) {
        flashStatus(
          error instanceof Error && error.message
            ? `Could not copy link: ${error.message}`
            : 'Could not copy link',
          true
        );
      }
    },
    [flashStatus]
  );

  const handleExport = React.useCallback(
    (scope: 'all' | 'current', format: 'html' | 'markdown') => {
      const result = buildScopedTabExport(model, {
        activeTabId: effectiveActiveTabId,
        format,
        scope,
      });

      if (scope === 'all' && result.zipBytes) {
        triggerDownload(
          new Blob([result.zipBytes as BlobPart], { type: 'application/zip' }),
          `document-tabs-${format}.zip`
        );
        flashStatus(`Exported ${result.files.length} files (${format} ZIP)`);
      } else if (result.files[0]) {
        const mime = format === 'markdown' ? 'text/markdown' : 'text/html';
        const ext = format === 'markdown' ? 'md' : 'html';
        triggerDownload(
          new Blob([result.files[0].content], { type: mime }),
          `${effectiveActiveTabId}.${ext}`
        );
        flashStatus(`Exported ${effectiveActiveTabId}.${ext}`);
      }

      onExport?.({ fileCount: result.files.length, format, scope });
    },
    [effectiveActiveTabId, flashStatus, model, onExport]
  );

  const handleSplitHeadings = React.useCallback(() => {
    if (readDocumentTabs(model).flat.length > 1) return;
    const count = splitDocumentIntoTabs(model, { includeSubheadings: true });
    if (count > 1) {
      flashStatus(`Split document into ${count} tabs`);
    } else {
      flashStatus('Add H1/H2 headings on Tab 1 to split into tabs');
    }
  }, [flashStatus, model]);

  const navigateToOutlineHeading = React.useCallback(
    (key: Heading['key']) => {
      pinnedHeadingRef.current = key;
      setActiveHeadingKey(key);

      const navigate = () => {
        const entry = activeEditor.read.nodes.get(key);
        if (!entry) return;

        activeEditor.api.dom.scrollIntoView(entry[1], {
          behavior:
            typeof window !== 'undefined' &&
            window.matchMedia?.('(prefers-reduced-motion: reduce)').matches
              ? 'auto'
              : 'smooth',
          block: 'start',
          scrollMargin: { top: OUTLINE_TOP_OFFSET },
          scrollMode: 'always',
        });

        const navigation = activeEditor.plugin(NavigationFeedbackPlugin);
        if (navigation.installed) {
          navigation.api.flashTarget({
            attributes: { className: 'rounded-md bg-highlight/25' },
            key,
          });
        }
      };

      const details = activeEditor.plugin(BaseDetailsPlugin);
      if (details.installed && details.api.reveal(key)) {
        requestAnimationFrame(navigate);
      } else {
        navigate();
      }
    },
    [activeEditor]
  );

  const canvasRef = React.useRef<HTMLDivElement | null>(null);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    const onClick = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      const anchor = target?.closest('a[href]') as HTMLAnchorElement | null;
      if (!anchor) return;
      const href = anchor.getAttribute('href') ?? '';
      if (/^[a-zA-Z][a-zA-Z0-9+.-]*:/.test(href.trim())) {
        try {
          if (new URL(href).origin !== window.location.origin) return;
        } catch {
          return;
        }
      }
      const targetTabId = parseTabIdFromUrl(href);
      if (targetTabId && extracted.byId.has(targetTabId)) {
        event.preventDefault();
        selectTab(targetTabId);
      }
    };
    canvas.addEventListener('click', onClick);

    return () => {
      canvas.removeEventListener('click', onClick);
    };
  }, [extracted.byId, selectTab]);

  const activeLayout: DocumentTabLayoutMode = activeTab?.layout ?? 'pageless';
  const activePreset: DocumentTabPagePreset =
    activeTab?.page?.preset ?? 'letter';

  React.useEffect(() => {
    pinnedHeadingRef.current = null;
  }, [effectiveActiveTabId]);

  React.useEffect(() => {
    const canvas = canvasRef.current;
    let frame = 0;

    if (
      pinnedHeadingRef.current &&
      !activeHeadings.some(
        (heading) => heading.key === pinnedHeadingRef.current
      )
    ) {
      pinnedHeadingRef.current = null;
    }

    const update = () => {
      frame = 0;

      if (pinnedHeadingRef.current) {
        setActiveHeadingKey(pinnedHeadingRef.current);
        return;
      }

      const scrolls = Boolean(
        canvas && canvas.scrollHeight > canvas.clientHeight
      );
      const top =
        (scrolls && canvas ? canvas.getBoundingClientRect().top : 0) +
        OUTLINE_TOP_OFFSET;
      let nextKey = activeHeadings[0]?.key ?? null;

      for (const heading of activeHeadings) {
        const entry = activeEditor.read.nodes.get(heading.key);
        const element = entry && activeEditor.api.dom.resolveDOMNode(entry[0]);

        if (!element) continue;
        if (element.getBoundingClientRect().top > top + 1) break;
        nextKey = heading.key;
      }

      setActiveHeadingKey(nextKey);
    };

    const schedule = () => {
      if (!frame) frame = requestAnimationFrame(update);
    };

    const clearPinAndSchedule = () => {
      if (pinnedHeadingRef.current) {
        pinnedHeadingRef.current = null;
      }
      schedule();
    };

    schedule();
    canvas?.addEventListener('scroll', schedule, { passive: true });
    canvas?.addEventListener('wheel', clearPinAndSchedule, { passive: true });
    canvas?.addEventListener('touchstart', clearPinAndSchedule, {
      passive: true,
    });
    canvas?.addEventListener('pointerdown', clearPinAndSchedule, {
      passive: true,
    });
    window.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('wheel', clearPinAndSchedule, { passive: true });
    window.addEventListener('touchstart', clearPinAndSchedule, {
      passive: true,
    });
    window.addEventListener('resize', schedule);

    return () => {
      cancelAnimationFrame(frame);
      canvas?.removeEventListener('scroll', schedule);
      canvas?.removeEventListener('wheel', clearPinAndSchedule);
      canvas?.removeEventListener('touchstart', clearPinAndSchedule);
      canvas?.removeEventListener('pointerdown', clearPinAndSchedule);
      window.removeEventListener('scroll', schedule);
      window.removeEventListener('wheel', clearPinAndSchedule);
      window.removeEventListener('touchstart', clearPinAndSchedule);
      window.removeEventListener('resize', schedule);
    };
  }, [activeEditor, activeHeadings, activeLayout, effectiveActiveTabId]);

  const breadcrumbs = React.useMemo(() => {
    const chain = resolveTabAncestry(extracted, effectiveActiveTabId);
    if (!chain) return [];

    return [...chain]
      .reverse()
      .map((id) => extracted.byId.get(id))
      .filter((tab): tab is DocumentTabRecord => Boolean(tab));
  }, [effectiveActiveTabId, extracted]);

  const resolvedActiveHeadingKey =
    activeHeadingKey &&
    activeHeadings.some((heading) => heading.key === activeHeadingKey)
      ? activeHeadingKey
      : (activeHeadings[0]?.key ?? null);

  const renderTreeNode = (node: DocumentTabNode): React.ReactNode => {
    const isActive = node.tabId === effectiveActiveTabId;
    const isCollapsed = collapsedIds.has(node.tabId);
    const hasChildren = node.children.length > 0;
    const canAddSubtab = node.nestingLevel < DOCUMENT_TAB_MAX_DEPTH - 1;
    const canOutdent =
      node.tabId !== 'main' &&
      node.parentTabId !== null &&
      canReparentTab(
        extracted,
        node.tabId,
        extracted.byId.get(node.parentTabId)?.parentTabId ?? null
      );

    return (
      <div key={node.tabId} data-slot="document-tab-branch">
        <div
          className={cn(
            'group flex h-8 items-center gap-1 rounded-md pr-1 text-sm transition-colors',
            isActive
              ? 'bg-background font-medium text-foreground shadow-xs ring-1 ring-border/70 dark:bg-accent dark:ring-0'
              : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
          )}
          data-active={isActive ? 'true' : undefined}
          data-nesting-level={node.nestingLevel}
          data-slot="document-tab-item"
          data-tab-id={node.tabId}
          style={{ paddingLeft: `${4 + node.nestingLevel * 14}px` }}
        >
          <button
            aria-label={isCollapsed ? 'Expand tab' : 'Collapse tab'}
            className={cn(
              'flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-muted hover:text-foreground',
              !hasChildren && 'invisible'
            )}
            onClick={(e) => {
              e.stopPropagation();
              setCollapsedIds((prev) => {
                const next = new Set(prev);
                if (next.has(node.tabId)) next.delete(node.tabId);
                else next.add(node.tabId);

                return next;
              });
            }}
            type="button"
          >
            {isCollapsed ? (
              <ChevronRightIcon className="size-3.5" />
            ) : (
              <ChevronDownIcon className="size-3.5" />
            )}
          </button>

          {renamingId === node.tabId ? (
            <Input
              aria-label="Rename tab"
              autoFocus
              className="h-6 flex-1 px-1.5 py-0 text-xs"
              onBlur={() => {
                renameDocumentTab(model, node.tabId, renameDraft);
                setRenamingId(null);
              }}
              onChange={(e) => setRenameDraft(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  renameDocumentTab(model, node.tabId, renameDraft);
                  setRenamingId(null);
                } else if (e.key === 'Escape') {
                  setRenamingId(null);
                }
              }}
              value={renameDraft}
            />
          ) : (
            <button
              className="flex h-full min-w-0 flex-1 items-center gap-2 truncate text-left outline-none focus-visible:underline"
              onClick={() => selectTab(node.tabId)}
              onDoubleClick={() => {
                setRenamingId(node.tabId);
                setRenameDraft(node.title);
              }}
              type="button"
            >
              <span
                className="flex size-4 shrink-0 items-center justify-center text-sm leading-none"
                aria-hidden="true"
              >
                {node.iconEmoji ?? (
                  <FileTextIcon className="size-3.5 opacity-70" />
                )}
              </span>
              <span className="truncate">{node.title}</span>
            </button>
          )}

          {node.layout === 'paged' && (
            <span
              className={cn(
                'shrink-0 rounded px-1 text-[10px] leading-4 font-medium text-muted-foreground ring-1 ring-border transition-opacity ring-inset',
                isActive ? 'opacity-100' : 'opacity-70 group-hover:opacity-100'
              )}
              data-slot="document-tab-page-tag"
              title={`Paged · ${node.page?.preset === 'a4' ? 'A4' : 'US Letter'}`}
            >
              {node.page?.preset === 'a4' ? 'A4' : 'Letter'}
            </span>
          )}

          <DropdownMenu>
            <DropdownMenuTrigger>
              <button
                aria-label={`Tab actions for ${node.title}`}
                className="flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground opacity-0 group-hover:opacity-100 hover:bg-muted hover:text-foreground focus-visible:opacity-100 data-[state=open]:opacity-100"
                type="button"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-48">
              {canAddSubtab && (
                <DropdownMenuItem onClick={() => handleAddTab(node.tabId)}>
                  <PlusIcon className="mr-2 size-3.5" />
                  Add subtab
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                onClick={() => {
                  setRenamingId(node.tabId);
                  setRenameDraft(node.title);
                }}
              >
                <PencilIcon className="mr-2 size-3.5" />
                Rename
              </DropdownMenuItem>
              <DropdownMenuItem
                onClick={() => {
                  const duplicated = duplicateDocumentTab(model, node.tabId);
                  if (duplicated) selectTab(duplicated);
                }}
              >
                <CopyIcon className="mr-2 size-3.5" />
                Duplicate
              </DropdownMenuItem>
              <DropdownMenuItem onClick={() => void handleCopyLink(node.tabId)}>
                <Link2Icon className="mr-2 size-3.5" />
                Copy link
              </DropdownMenuItem>
              {canOutdent && (
                <DropdownMenuItem
                  onClick={() => {
                    const grandParent = node.parentTabId
                      ? (extracted.byId.get(node.parentTabId)?.parentTabId ??
                        null)
                      : null;
                    moveDocumentTab(model, node.tabId, {
                      parentTabId: grandParent,
                    });
                  }}
                >
                  Promote up one level
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                Tab icon
              </DropdownMenuLabel>
              <div className="flex flex-wrap gap-1 px-2 py-1">
                {QUICK_EMOJIS.map((emoji) => (
                  <button
                    key={emoji}
                    className="rounded p-1 text-xs hover:bg-accent"
                    onClick={() => setDocumentTabIcon(model, node.tabId, emoji)}
                    type="button"
                  >
                    {emoji}
                  </button>
                ))}
              </div>
              {node.tabId !== 'main' && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onClick={() => deleteDocumentTab(model, node.tabId)}
                  >
                    <Trash2Icon className="mr-2 size-3.5" />
                    Delete tab
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {isActive &&
          showOutline &&
          !isCollapsed &&
          activeHeadings.length > 0 && (
            <nav
              aria-label={`Outline for ${node.title}`}
              className="my-1 border-l border-border pl-1.5"
              data-slot="document-tab-outline"
              style={{ marginLeft: `${14 + node.nestingLevel * 14}px` }}
            >
              {activeHeadings.map((heading) => {
                const isHeadingActive =
                  heading.key === resolvedActiveHeadingKey;

                return (
                  <button
                    key={heading.key}
                    aria-current={isHeadingActive ? 'location' : undefined}
                    className={cn(
                      'block h-6 w-full cursor-pointer truncate rounded px-1.5 text-left text-xs transition-colors',
                      isHeadingActive
                        ? 'bg-accent/80 font-medium text-foreground'
                        : 'text-muted-foreground hover:bg-accent/60 hover:text-foreground'
                    )}
                    data-active={isHeadingActive ? 'true' : undefined}
                    onClick={() => navigateToOutlineHeading(heading.key)}
                    style={{
                      paddingLeft: `${6 + Math.max(0, heading.level - 1) * 10}px`,
                    }}
                    type="button"
                  >
                    {heading.title}
                  </button>
                );
              })}
            </nav>
          )}

        {hasChildren && !isCollapsed && (
          <div className="space-y-0.5">
            {node.children.map((child) => renderTreeNode(child))}
          </div>
        )}
      </div>
    );
  };

  return (
    <DocumentTabsContext value={contextValue}>
      <div
        className={cn(
          'flex min-h-0 w-full min-w-0 flex-col overflow-hidden rounded-lg border bg-background',
          className
        )}
        data-active-tab={effectiveActiveTabId}
        data-slot="document-tabs-workspace"
      >
        <header className="flex min-h-11 shrink-0 flex-wrap items-center justify-between gap-x-2 gap-y-1.5 border-b px-2 py-1.5">
          <div className="flex min-w-0 items-center gap-1">
            <Button
              aria-label={
                sidebarOpen ? 'Hide document tabs' : 'Show document tabs'
              }
              aria-pressed={sidebarOpen}
              className="hidden text-muted-foreground hover:text-foreground md:inline-flex"
              onClick={() => setSidebarOpen((open) => !open)}
              size="icon-sm"
              variant="ghost"
            >
              <SquareSplitHorizontal className="size-4" />
            </Button>
            <Button
              aria-label={
                mobileSidebarOpen ? 'Hide document tabs' : 'Show document tabs'
              }
              aria-pressed={mobileSidebarOpen}
              className="text-muted-foreground hover:text-foreground md:hidden"
              onClick={() => setMobileSidebarOpen((open) => !open)}
              size="icon-sm"
              variant="ghost"
            >
              <SquareSplitHorizontal className="size-4" />
            </Button>

            <nav
              aria-label="Tab breadcrumbs"
              className="flex min-w-0 items-center gap-0.5 text-sm text-muted-foreground"
            >
              {breadcrumbs.map((crumb, idx) => (
                <React.Fragment key={crumb.tabId}>
                  {idx > 0 && (
                    <ChevronRightIcon
                      aria-hidden="true"
                      className="size-3.5 shrink-0 opacity-50"
                    />
                  )}
                  <button
                    className={cn(
                      'flex min-w-0 items-center gap-1.5 truncate rounded-md px-1.5 py-1 transition-colors hover:bg-accent hover:text-foreground',
                      idx === breadcrumbs.length - 1 &&
                        'font-medium text-foreground'
                    )}
                    onClick={() => selectTab(crumb.tabId)}
                    type="button"
                  >
                    {crumb.iconEmoji && (
                      <span aria-hidden="true" className="text-xs">
                        {crumb.iconEmoji}
                      </span>
                    )}
                    <span className="truncate">{crumb.title}</span>
                  </button>
                </React.Fragment>
              ))}
            </nav>
          </div>

          <div className="flex shrink-0 items-center gap-2">
            {statusMessage && (
              <span
                className={cn(
                  'max-w-64 truncate rounded-full px-2.5 py-0.5 text-xs',
                  statusMessage.error
                    ? 'inline-block bg-destructive/10 text-destructive'
                    : 'hidden bg-muted text-muted-foreground md:inline'
                )}
                role={statusMessage.error ? 'alert' : 'status'}
              >
                {statusMessage.text}
              </span>
            )}

            {activeLayout === 'paged' && (
              <div className="flex items-center gap-1.5">
                {pageLayout && (
                  <span
                    className="hidden text-xs text-muted-foreground tabular-nums sm:inline"
                    data-slot="document-tab-page-count"
                  >
                    {pageLayout.pageCount}{' '}
                    {pageLayout.pageCount === 1 ? 'page' : 'pages'}
                  </span>
                )}
                <Button
                  className="h-7 px-2 text-xs"
                  onClick={() =>
                    setDocumentTabLayout(model, effectiveActiveTabId, 'paged', {
                      margins: activeTab?.page?.margins ?? 72,
                      preset: activePreset === 'letter' ? 'a4' : 'letter',
                    })
                  }
                  size="sm"
                  title="Switch page size"
                  variant="outline"
                >
                  {activePreset === 'a4' ? 'A4' : 'Letter'}
                </Button>
              </div>
            )}

            <div
              aria-label="Tab layout mode"
              className="inline-flex rounded-lg bg-muted p-0.5"
              data-slot="document-tab-layout-toggle"
              role="group"
            >
              {(
                [
                  ['pageless', <AlignJustify key="pageless" />, 'Pageless'],
                  ['paged', <FileTextIcon key="paged" />, 'Paged'],
                ] as const
              ).map(([mode, icon, label]) => (
                <Button
                  aria-pressed={activeLayout === mode}
                  className={cn(
                    'h-7 px-2.5 text-xs',
                    activeLayout === mode
                      ? 'bg-background shadow-xs hover:bg-background dark:bg-input/50 dark:hover:bg-input/50'
                      : 'text-muted-foreground'
                  )}
                  key={mode}
                  onClick={() =>
                    mode === 'paged'
                      ? setDocumentTabLayout(
                          model,
                          effectiveActiveTabId,
                          'paged',
                          {
                            margins: activeTab?.page?.margins ?? 72,
                            preset: activePreset,
                          }
                        )
                      : setDocumentTabLayout(
                          model,
                          effectiveActiveTabId,
                          'pageless',
                          activeTab?.page
                        )
                  }
                  size="sm"
                  type="button"
                  variant="ghost"
                >
                  {icon}
                  {label}
                </Button>
              ))}
            </div>

            {extracted.flat.length === 1 && (
              <Button
                className="h-7 px-2 text-xs"
                onClick={handleSplitHeadings}
                size="sm"
                title="Split headings into nested tabs"
                variant="ghost"
              >
                <ScissorsIcon />
                Split
              </Button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger>
                <Button
                  className="h-7 px-2.5 text-xs"
                  size="sm"
                  variant="outline"
                >
                  <DownloadIcon />
                  Export
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-60">
                <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">
                  {activeTab?.title ?? 'Current tab'}
                </DropdownMenuLabel>
                <DropdownMenuItem
                  onClick={() => handleExport('current', 'markdown')}
                >
                  <FileTextIcon className="mr-2 size-3.5" />
                  Current tab as Markdown (.md)
                </DropdownMenuItem>
                <DropdownMenuItem
                  onClick={() => handleExport('current', 'html')}
                >
                  <FileCodeIcon className="mr-2 size-3.5" />
                  Current tab as HTML (.html)
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                  All {extracted.flat.length} tabs
                </DropdownMenuLabel>
                <DropdownMenuItem
                  onClick={() => handleExport('all', 'markdown')}
                >
                  <DownloadIcon className="mr-2 size-3.5" />
                  All tabs Markdown bundle (.zip)
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => handleExport('all', 'html')}>
                  <DownloadIcon className="mr-2 size-3.5" />
                  All tabs HTML bundle (.zip)
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  onClick={() => {
                    if (typeof window !== 'undefined') window.print();
                  }}
                >
                  <FileTextIcon className="mr-2 size-3.5" />
                  Print current tab
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>

        <div className="relative flex min-h-0 flex-1">
          {mobileSidebarOpen && (
            <button
              aria-label="Close document tabs"
              className="absolute inset-0 z-10 bg-black/25 md:hidden"
              onClick={() => setMobileSidebarOpen(false)}
              type="button"
            />
          )}
          {(sidebarOpen || mobileSidebarOpen) && (
            <aside
              aria-label="Document tabs"
              className={cn(
                'w-60 max-w-[85%] shrink-0 flex-col border-r',
                mobileSidebarOpen
                  ? 'absolute inset-y-0 left-0 z-20 flex bg-background shadow-lg md:static md:z-auto md:bg-muted/30 md:shadow-none dark:md:bg-muted/10'
                  : 'hidden bg-muted/30 md:flex dark:bg-muted/10',
                !sidebarOpen && 'md:hidden'
              )}
              data-slot="document-tabs-sidebar"
            >
              <div className="flex h-10 shrink-0 items-center justify-between pr-2 pl-3">
                <span className="text-xs font-medium text-muted-foreground">
                  Tabs
                </span>
                <div className="flex items-center gap-0.5">
                  <Button
                    aria-label="Toggle outline"
                    aria-pressed={showOutline}
                    className={cn(
                      'text-[11px]',
                      showOutline ? 'text-foreground' : 'text-muted-foreground'
                    )}
                    onClick={() => setShowOutline((v) => !v)}
                    size="xs"
                    variant="ghost"
                  >
                    Outline
                  </Button>
                  <Button
                    aria-label="Add top-level tab"
                    className="text-muted-foreground hover:text-foreground"
                    onClick={() => handleAddTab(null)}
                    size="icon-xs"
                    variant="ghost"
                  >
                    <PlusIcon className="size-3.5" />
                  </Button>
                </div>
              </div>

              <div className="flex-1 space-y-0.5 overflow-y-auto px-2 pb-3">
                {extracted.tree.map((node) => renderTreeNode(node))}
              </div>
            </aside>
          )}

          <div
            ref={canvasRef}
            className={cn(
              'min-w-0 flex-1 overflow-y-auto',
              activeLayout === 'paged'
                ? 'bg-muted/40 px-2 py-4 [--editor-page-shadow:0_1px_3px_rgb(0_0_0/0.08),0_0_0_1px_var(--border)] sm:px-6 sm:py-8 dark:bg-muted/20'
                : 'bg-background px-4 py-6 sm:px-10 sm:py-8'
            )}
            data-layout={activeLayout}
            data-slot="document-tabs-canvas"
          >
            {children ?? (
              <EditorContent
                className={cn(
                  'min-h-[480px] outline-none',
                  activeLayout === 'pageless' && 'mx-auto max-w-3xl'
                )}
                root={activeRoot}
              />
            )}
          </div>
        </div>
      </div>
    </DocumentTabsContext>
  );
}
