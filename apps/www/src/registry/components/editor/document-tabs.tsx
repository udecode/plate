'use client';

import {
  AlignJustify,
  ChevronDownIcon,
  ChevronRightIcon,
  CopyIcon,
  DownloadIcon,
  FileCodeIcon,
  FileTextIcon,
  OutdentIcon,
  Link2Icon,
  MoreHorizontalIcon,
  PencilIcon,
  PlusIcon,
  PrinterIcon,
  ScissorsIcon,
  SquareSplitHorizontal,
  Trash2Icon,
  XIcon,
} from 'lucide-react';
import type { EditorDocumentValue, Value } from 'platejs';
import { valueGet, hasPlugin, provide, slotFacet } from 'platejs';
import { MarkdownPlugin, markdownSerialize } from 'platejs/markdown';
import {
  PaginationContent,
  PaginationPlugin,
  usePageLayout,
} from 'platejs/pagination/react';
import {
  EditorContent,
  type WrapContentProps,
  useEditorSelector,
  useModelEditor,
  useRootEditor,
} from 'platejs/react';
import type { Heading } from 'platejs/toc';
import { useTocActiveHeading, useTocHeadings } from 'platejs/toc/react';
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
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { editorViewFeatures } from '@/registry/components/editor/editor';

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

const QUICK_EMOJIS = ['📄', '📐', '📋', '🚀', '📊', '🔒', '🧪', '📌'] as const;
const OUTLINE_TOP_OFFSET = 64;
const EMPTY_OUTLINE_HEADINGS: readonly Heading[] = Object.freeze([]);
const OUTLINE_FLASH_ATTRIBUTES = Object.freeze({
  className: '-mx-2 rounded-md bg-highlight/25 px-2',
});

const PAGE_PRESETS = [
  ['letter', 'US Letter'],
  ['a4', 'A4'],
] as const satisfies ReadonlyArray<readonly [DocumentTabPagePreset, string]>;

/** A lone leading H1 is the tab's title, which the tab tree already shows. */
function omitTitleHeading(headings: readonly Heading[]): readonly Heading[] {
  const [first, ...sections] = headings;

  return first?.level === 1 &&
    sections.length > 0 &&
    sections.every((heading) => heading.level > 1)
    ? sections
    : headings;
}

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

  return (
    <PaginationContent
      {...props}
      enabled={activeTab ? activeTab.layout === 'paged' : undefined}
      fitToContainer
      matchRoot={isDocumentTabRoot}
      page={activeTab?.page}
    />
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
  }),
  provide(slotFacet, {
    component: DocumentTabPaginationContent,
    name: 'wrapContent',
    pluginKey: PaginationPlugin.key,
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
  const doc = valueGet(editor);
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
      const serialized = hasPlugin(editor, MarkdownPlugin)
        ? markdownSerialize(editor, { document: rewrittenDoc })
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
 * editor with collapsible tab tree, active-tab heading outline, per-tab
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
      const doc = valueGet(editor);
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
  const [canvasElement, setCanvasElement] =
    React.useState<HTMLDivElement | null>(null);

  const rawHeadings = useTocHeadings(activeEditor);
  const activeHeadings = React.useMemo(
    () => (activeTab ? omitTitleHeading(rawHeadings) : EMPTY_OUTLINE_HEADINGS),
    [activeTab, rawHeadings]
  );
  const outlineBaseLevel = Math.min(
    ...activeHeadings.map((heading) => heading.level)
  );

  const { activeKey: activeHeadingKey, navigate: navigateToOutlineHeading } =
    useTocActiveHeading(rawHeadings, {
      editor: activeEditor,
      enabled: showOutline,
      flashAttributes: OUTLINE_FLASH_ATTRIBUTES,
      scrollContainer: canvasElement,
      topOffset: OUTLINE_TOP_OFFSET,
    });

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

  React.useEffect(() => {
    if (!canvasElement) return undefined;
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
    canvasElement.addEventListener('click', onClick);

    return () => {
      canvasElement.removeEventListener('click', onClick);
    };
  }, [canvasElement, extracted.byId, selectTab]);

  const activeLayout: DocumentTabLayoutMode = activeTab?.layout ?? 'pageless';
  const activePreset: DocumentTabPagePreset =
    activeTab?.page?.preset ?? 'letter';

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
      : null;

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
            'group relative flex h-11 items-center gap-1 rounded-md pr-0.5 text-sm transition-colors md:h-8',
            isActive
              ? 'bg-accent font-medium text-accent-foreground'
              : 'text-muted-foreground hover:bg-accent/50 hover:text-foreground'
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
              'extend-touch-target flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground/70 hover:bg-muted hover:text-foreground md:size-5',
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
              className={cn(
                'h-6 flex-1 px-1.5 py-0 text-xs',
                !isActive && 'mr-5'
              )}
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
              className={cn(
                'flex h-full min-w-0 flex-1 items-center gap-2 truncate text-left outline-none focus-visible:underline',
                !isActive &&
                  'group-hover:pr-6 group-has-focus-visible:pr-6 group-has-aria-expanded:pr-6'
              )}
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

          {node.layout === 'paged' && !isActive && (
            <span
              className="mr-1 shrink-0 rounded px-1.5 text-[11px] leading-4 font-medium text-muted-foreground ring-1 ring-border ring-inset group-hover:hidden group-has-focus-visible:hidden group-has-aria-expanded:hidden [@media(pointer:coarse)]:hidden"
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
                className={cn(
                  'extend-touch-target flex size-8 shrink-0 items-center justify-center rounded text-muted-foreground transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 aria-expanded:bg-muted aria-expanded:opacity-100 md:size-6 [@media(pointer:coarse)]:opacity-100',
                  isActive
                    ? 'opacity-70 hover:opacity-100'
                    : 'pointer-events-none absolute inset-y-0 right-0.5 my-auto opacity-0 group-hover:pointer-events-auto group-hover:opacity-100 group-has-focus-visible:pointer-events-auto group-has-focus-visible:opacity-100 aria-expanded:pointer-events-auto [@media(pointer:coarse)]:pointer-events-auto [@media(pointer:coarse)]:relative [@media(pointer:coarse)]:right-0'
                )}
                data-slot="document-tab-actions"
                type="button"
              >
                <MoreHorizontalIcon className="size-3.5" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-52">
              {canAddSubtab && (
                <DropdownMenuItem onClick={() => handleAddTab(node.tabId)}>
                  <PlusIcon className="mr-2 size-3.5" />
                  Add subtab
                </DropdownMenuItem>
              )}
              <DropdownMenuItem
                finalFocus={false}
                onClick={() => {
                  // Mount the rename field only after the menu has closed, or
                  // the menu's focus handling pulls focus back and the field
                  // commits on blur before the user types.
                  window.setTimeout(() => {
                    setRenamingId(node.tabId);
                    setRenameDraft(node.title);
                  }, 0);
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
                Copy link to tab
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
                  <OutdentIcon className="mr-2 size-3.5" />
                  Promote up one level
                </DropdownMenuItem>
              )}
              <DropdownMenuSeparator />
              <DropdownMenuGroup aria-label="Tab icon">
                <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">
                  Tab icon
                </DropdownMenuLabel>
                <div
                  className="grid grid-cols-8 gap-0.5 px-1.5 pb-1"
                  data-slot="document-tab-icon-grid"
                >
                  {QUICK_EMOJIS.map((emoji) => (
                    <button
                      key={emoji}
                      aria-label={`Set tab icon ${emoji}`}
                      aria-pressed={node.iconEmoji === emoji}
                      className={cn(
                        'flex size-6 items-center justify-center rounded-md text-sm outline-none hover:bg-accent focus-visible:ring-1 focus-visible:ring-ring',
                        node.iconEmoji === emoji && 'bg-accent'
                      )}
                      onClick={() =>
                        setDocumentTabIcon(model, node.tabId, emoji)
                      }
                      type="button"
                    >
                      {emoji}
                    </button>
                  ))}
                </div>
              </DropdownMenuGroup>
              {node.iconEmoji && (
                <DropdownMenuItem
                  onClick={() =>
                    setDocumentTabIcon(model, node.tabId, undefined)
                  }
                >
                  <XIcon className="mr-2 size-3.5" />
                  Clear icon
                </DropdownMenuItem>
              )}
              {node.tabId !== 'main' && (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem
                    className="text-destructive focus:text-destructive"
                    onClick={() => deleteDocumentTab(model, node.tabId)}
                  >
                    <Trash2Icon className="mr-2 size-3.5 text-destructive" />
                    Delete tab
                  </DropdownMenuItem>
                </>
              )}
            </DropdownMenuContent>
          </DropdownMenu>
        </div>

        {hasChildren && !isCollapsed && (
          <div
            className="relative space-y-0.5 before:pointer-events-none before:absolute before:inset-y-0.5 before:left-(--tab-rail-left-mobile) before:w-px before:bg-border/70 md:before:left-(--tab-rail-left)"
            data-slot="document-tab-children"
            style={
              {
                '--tab-rail-left': `${14 + node.nestingLevel * 14}px`,
                '--tab-rail-left-mobile': `${20 + node.nestingLevel * 14}px`,
              } as React.CSSProperties
            }
          >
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
        <header className="relative flex min-h-11 shrink-0 items-center justify-between gap-2 border-b px-2 py-1.5">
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
              aria-expanded={mobileSidebarOpen}
              aria-label={`${activeTab?.title ?? 'Tabs'}, ${extracted.flat.length} ${
                extracted.flat.length === 1 ? 'tab' : 'tabs'
              }`}
              className="extend-touch-target h-10 min-w-0 shrink gap-1.5 px-2.5 has-[>svg]:px-2.5 md:hidden"
              onClick={() => setMobileSidebarOpen((open) => !open)}
              size="sm"
              variant="outline"
            >
              {activeTab?.iconEmoji && (
                <span className="text-xs max-[359px]:hidden">
                  {activeTab.iconEmoji}
                </span>
              )}
              <span className="truncate">{activeTab?.title ?? 'Tabs'}</span>
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums max-[359px]:hidden">
                {extracted.flat.length}
              </span>
              <ChevronDownIcon className="size-3.5 text-muted-foreground" />
            </Button>

            <nav
              aria-label="Tab breadcrumbs"
              className="hidden min-w-0 items-center gap-0.5 text-sm text-muted-foreground md:flex"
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
                        'max-w-64 shrink-0 font-medium text-foreground'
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
                    ? 'bg-destructive/10 text-destructive max-md:absolute max-md:top-full max-md:right-2 max-md:z-30 max-md:mt-2 max-md:border max-md:bg-background max-md:shadow-sm'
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
                <DropdownMenu>
                  <DropdownMenuTrigger>
                    <Button
                      aria-label={`Page size: ${activePreset === 'a4' ? 'A4' : 'US Letter'}`}
                      className="extend-touch-target h-10 gap-1 px-2.5 text-xs has-[>svg]:px-2.5 md:h-8 md:px-2 md:has-[>svg]:px-2"
                      size="sm"
                      variant="outline"
                    >
                      {activePreset === 'a4' ? 'A4' : 'Letter'}
                      <ChevronDownIcon className="size-3.5 text-muted-foreground" />
                    </Button>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="end" className="w-36">
                    {PAGE_PRESETS.map(([preset, label]) => (
                      <DropdownMenuCheckboxItem
                        checked={activePreset === preset}
                        key={preset}
                        onClick={() =>
                          setDocumentTabLayout(
                            model,
                            effectiveActiveTabId,
                            'paged',
                            {
                              margins: activeTab?.page?.margins ?? 72,
                              preset,
                            }
                          )
                        }
                      >
                        {label}
                      </DropdownMenuCheckboxItem>
                    ))}
                  </DropdownMenuContent>
                </DropdownMenu>
              </div>
            )}

            <div
              aria-label="Tab layout mode"
              className="inline-flex h-10 items-center rounded-lg bg-muted p-0.5 md:h-8"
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
                  aria-label={label}
                  aria-pressed={activeLayout === mode}
                  className={cn(
                    // The pair touches, so each hit area grows outward only.
                    'extend-touch-target h-9 w-10 text-xs has-[>svg]:px-0 sm:w-auto sm:has-[>svg]:px-2.5 md:h-7 pointer-coarse:first:after:right-0 pointer-coarse:last:after:left-0',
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
                  <span className="hidden sm:inline">{label}</span>
                </Button>
              ))}
            </div>

            {extracted.flat.length === 1 && (
              <Button
                aria-label="Split"
                className="extend-touch-target h-10 w-10 text-xs has-[>svg]:px-0 sm:w-auto sm:has-[>svg]:px-2 md:h-8"
                onClick={handleSplitHeadings}
                size="sm"
                title="Split headings into nested tabs"
                variant="ghost"
              >
                <ScissorsIcon />
                <span className="hidden sm:inline">Split</span>
              </Button>
            )}

            <DropdownMenu>
              <DropdownMenuTrigger>
                <Button
                  aria-label="Export"
                  className="extend-touch-target h-10 w-10 gap-1 text-xs has-[>svg]:px-0 sm:w-auto sm:has-[>svg]:px-2.5 md:h-8 pointer-coarse:after:-left-0.5"
                  size="sm"
                  variant="outline"
                >
                  <DownloadIcon />
                  <span className="hidden sm:inline">Export</span>
                  <ChevronDownIcon className="hidden size-3.5 text-muted-foreground sm:inline" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="truncate text-xs font-normal text-muted-foreground">
                    {activeTab?.title ?? 'Current tab'}
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onClick={() => handleExport('current', 'markdown')}
                  >
                    <FileTextIcon className="mr-2 size-3.5" />
                    Markdown (.md)
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => handleExport('current', 'html')}
                  >
                    <FileCodeIcon className="mr-2 size-3.5" />
                    HTML (.html)
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    onClick={() => {
                      if (typeof window !== 'undefined') window.print();
                    }}
                  >
                    <PrinterIcon className="mr-2 size-3.5" />
                    Print
                  </DropdownMenuItem>
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">
                    All {extracted.flat.length} tabs
                  </DropdownMenuLabel>
                  <DropdownMenuItem
                    onClick={() => handleExport('all', 'markdown')}
                  >
                    <DownloadIcon className="mr-2 size-3.5" />
                    Markdown (.zip)
                  </DropdownMenuItem>
                  <DropdownMenuItem onClick={() => handleExport('all', 'html')}>
                    <DownloadIcon className="mr-2 size-3.5" />
                    HTML (.zip)
                  </DropdownMenuItem>
                </DropdownMenuGroup>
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
                'w-68 max-w-[85%] shrink-0 flex-col border-r md:w-60',
                mobileSidebarOpen
                  ? 'absolute inset-y-0 left-0 z-20 flex bg-background shadow-lg md:static md:z-auto md:bg-muted/30 md:shadow-none dark:md:bg-muted/10'
                  : 'hidden bg-muted/30 md:flex dark:bg-muted/10',
                !sidebarOpen && 'md:hidden'
              )}
              data-slot="document-tabs-sidebar"
            >
              <div className="flex h-11 shrink-0 items-center justify-between pr-2.5 pl-4 md:h-10">
                <span className="text-xs font-medium text-muted-foreground">
                  Tabs
                </span>
                <Button
                  aria-label="Add top-level tab"
                  className="extend-touch-target size-8 text-muted-foreground hover:text-foreground md:size-6"
                  onClick={() => handleAddTab(null)}
                  size="icon-xs"
                  variant="ghost"
                >
                  <PlusIcon className="size-3.5" />
                </Button>
              </div>

              <div
                className={cn(
                  'space-y-0.5 overflow-y-auto overscroll-contain px-2 pb-2',
                  // Capped without regard to the outline's length, so switching
                  // tabs never moves a tab row.
                  showOutline ? 'max-h-3/5 shrink-0' : 'min-h-0'
                )}
                data-slot="document-tab-tree"
              >
                {extracted.tree.map((node) => renderTreeNode(node))}
              </div>

              <button
                aria-expanded={showOutline}
                className="flex h-11 shrink-0 items-center justify-between border-t pr-2.5 pl-4 text-xs font-medium text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground focus-visible:underline md:h-10"
                onClick={() => setShowOutline((open) => !open)}
                type="button"
              >
                Outline
                <span className="flex size-8 items-center justify-center md:size-6">
                  {showOutline ? (
                    <ChevronDownIcon className="size-3.5" />
                  ) : (
                    <ChevronRightIcon className="size-3.5" />
                  )}
                </span>
              </button>

              {showOutline && activeTab && (
                <nav
                  aria-label={`Outline for ${activeTab.title}`}
                  className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain px-2 pb-3"
                  data-slot="document-tab-outline"
                >
                  {activeHeadings.length === 0 && (
                    <p className="px-2 text-xs text-muted-foreground">
                      No headings in this tab
                    </p>
                  )}
                  {activeHeadings.map((heading) => {
                    const isHeadingActive =
                      heading.key === resolvedActiveHeadingKey;

                    return (
                      <button
                        key={heading.key}
                        aria-current={isHeadingActive ? 'location' : undefined}
                        className={cn(
                          'flex h-11 w-full cursor-pointer items-center truncate rounded-md pr-2 text-left text-xs transition-colors md:h-7',
                          isHeadingActive
                            ? 'bg-accent font-medium text-foreground'
                            : 'text-muted-foreground hover:text-foreground'
                        )}
                        data-active={isHeadingActive ? 'true' : undefined}
                        onClick={() => {
                          navigateToOutlineHeading(heading.key);
                          setMobileSidebarOpen(false);
                        }}
                        style={{
                          paddingLeft: `${8 + (heading.level - outlineBaseLevel) * 12}px`,
                        }}
                        title={heading.title}
                        type="button"
                      >
                        <span className="truncate">{heading.title}</span>
                      </button>
                    );
                  })}
                </nav>
              )}
            </aside>
          )}

          <div
            ref={setCanvasElement}
            className={cn(
              'min-w-0 flex-1 overflow-y-auto',
              activeLayout === 'paged'
                ? 'bg-muted/40 px-2 py-3 [--editor-page-shadow:0_1px_3px_rgb(0_0_0/0.08),0_0_0_1px_var(--border)] sm:px-6 sm:py-8 dark:bg-muted/20'
                : 'bg-background px-4 py-4 sm:px-10 sm:py-8'
            )}
            data-layout={activeLayout}
            data-slot="document-tabs-canvas"
          >
            {children ?? (
              <EditorContent
                features={editorViewFeatures}
                className={cn(
                  'min-h-[480px] outline-none [&>:first-child]:mt-0',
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
