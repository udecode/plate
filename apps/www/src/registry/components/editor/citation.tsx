'use client';

import { cn } from 'cn';
import {
  BookOpenCheck,
  Check,
  ExternalLink,
  Hash,
  Sparkles,
  TriangleAlert,
} from 'lucide-react';
import { defineIndex } from 'platejs';
import { FootnotePlugin } from 'platejs/footnote/react';
import {
  type EditableSiblingProps,
  type EditorElementProps,
  EditorElement,
  toReactPlugin,
  useEditor,
  useEditorIndex,
  useEditorReadOnly,
  useEditorSelector,
  useElementSelected,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  FloatingPopover,
  FloatingPopoverAnchor,
  FloatingPopoverContent,
} from '@/registry/components/editor/floating-popover';
import {
  InlineCombobox,
  InlineComboboxContent,
  InlineComboboxEmpty,
  InlineComboboxGroup,
  InlineComboboxGroupLabel,
  InlineComboboxItem,
  rankOptions,
  useInlineComboboxQuery,
} from '@/registry/components/editor/inline-combobox';

import {
  BaseCitationPlugin,
  BaseCitationTargetPlugin,
} from './citation-plugin';
import {
  type BibliographyEntry,
  type CitationDocumentLike,
  type CitationGroundingReport,
  type CitationStyleId,
  type DocumentCitationIndex,
  type GroundingCorpus,
  type GroundingFinding,
  CITATION_STYLES,
  evaluateCitationGrounding,
  formatBibliography,
  formatCitationCluster,
  indexDocumentCitations,
  isCitationTarget,
  isValidCitationKeys,
  parseBibTeX,
} from './citations-engine';

const citationDocumentIndex = defineIndex('citation.document', {
  compute: (ctx) => ctx.value() as CitationDocumentLike,
});

export const CitationTargetPlugin = toReactPlugin(
  BaseCitationTargetPlugin
).extend({
  render: {
    useViewElementAttributes() {
      return useEditorSelector(
        (editor) => {
          const items: Array<{
            attributes: Record<string, string>;
            key: NonNullable<ReturnType<typeof editor.key>>;
          }> = [];

          const walk = (
            nodes: readonly unknown[],
            basePath: readonly number[]
          ) => {
            for (let i = 0; i < nodes.length; i += 1) {
              const node = nodes[i];
              if (!node || typeof node !== 'object' || Array.isArray(node)) {
                continue;
              }
              const path = [...basePath, i];
              const record = node as Record<string, unknown>;
              if (isCitationTarget(record.citationTarget)) {
                const key = editor.key(path);
                if (key) {
                  items.push({
                    attributes: {
                      'data-citation-target': record.citationTarget.label,
                    },
                    key,
                  });
                }
              }
              if (Array.isArray(record.children)) {
                walk(record.children, path);
              }
            }
          };

          walk(editor.read.children(), []);
          return items;
        },
        { dependsOn: ['properties', 'structure'] }
      );
    },
  },
});
export const CitationPlugin = toReactPlugin(BaseCitationPlugin);

export type CitationWorkspaceContextValue = Readonly<{
  bibliography: readonly BibliographyEntry[];
  corpus?: GroundingCorpus;
  grounding: CitationGroundingReport | null;
  index: DocumentCitationIndex;
  onSelectSource?: (finding: GroundingFinding) => void;
  setBibliography: (entries: readonly BibliographyEntry[]) => void;
  setStyle: (style: CitationStyleId) => void;
  style: CitationStyleId;
}>;

const EMPTY_BIBLIOGRAPHY: readonly BibliographyEntry[] = [];
const EMPTY_KEYS: readonly string[] = [];
const EMPTY_INDEX = indexDocumentCitations(
  { children: [] },
  EMPTY_BIBLIOGRAPHY
);

const CitationWorkspaceContext =
  React.createContext<CitationWorkspaceContextValue>({
    bibliography: [],
    grounding: null,
    index: EMPTY_INDEX,
    setBibliography: () => {},
    setStyle: () => {},
    style: 'apa',
  });

export function useCitationWorkspace() {
  return React.useContext(CitationWorkspaceContext);
}

/**
 * Provides reactive bibliography state, active CSL style, derived cross-ref
 * index, and optional deterministic corpus grounding over the live editor.
 */
export function CitationWorkspaceProvider({
  bibliography: controlledBibliography,
  children,
  corpus,
  defaultBibliography = EMPTY_BIBLIOGRAPHY,
  defaultStyle = 'apa',
  onBibliographyChange,
  onSelectSource,
  onStyleChange,
  style: controlledStyle,
}: {
  bibliography?: readonly BibliographyEntry[];
  children: React.ReactNode;
  corpus?: GroundingCorpus;
  defaultBibliography?: readonly BibliographyEntry[];
  defaultStyle?: CitationStyleId;
  onBibliographyChange?: (entries: readonly BibliographyEntry[]) => void;
  onSelectSource?: (finding: GroundingFinding) => void;
  onStyleChange?: (style: CitationStyleId) => void;
  style?: CitationStyleId;
}) {
  const [internalBib, setInternalBib] =
    React.useState<readonly BibliographyEntry[]>(defaultBibliography);
  const [internalStyle, setInternalStyle] =
    React.useState<CitationStyleId>(defaultStyle);

  const bibliography = controlledBibliography ?? internalBib;
  const style = controlledStyle ?? internalStyle;

  const setBibliography = React.useCallback(
    (entries: readonly BibliographyEntry[]) => {
      if (controlledBibliography === undefined) {
        setInternalBib(entries);
      }
      onBibliographyChange?.(entries);
    },
    [controlledBibliography, onBibliographyChange]
  );

  const setStyle = React.useCallback(
    (next: CitationStyleId) => {
      if (controlledStyle === undefined) {
        setInternalStyle(next);
      }
      onStyleChange?.(next);
    },
    [controlledStyle, onStyleChange]
  );

  const doc = useEditorIndex(citationDocumentIndex);

  const index = React.useMemo(
    () => indexDocumentCitations(doc, bibliography),
    [doc, bibliography]
  );

  const grounding = React.useMemo(() => {
    if (!corpus) return null;
    return evaluateCitationGrounding(doc, {
      ...corpus,
      bibliography,
    });
  }, [bibliography, corpus, doc]);

  const value = React.useMemo<CitationWorkspaceContextValue>(
    () => ({
      bibliography,
      corpus,
      grounding,
      index,
      onSelectSource,
      setBibliography,
      setStyle,
      style,
    }),
    [
      bibliography,
      corpus,
      grounding,
      index,
      onSelectSource,
      setBibliography,
      setStyle,
      style,
    ]
  );

  return (
    <CitationWorkspaceContext.Provider value={value}>
      {children}
    </CitationWorkspaceContext.Provider>
  );
}

const HOVER_OPEN_DELAY = 150;
const HOVER_CLOSE_DELAY = 200;

export function CitationElement(
  props: EditorElementProps<typeof CitationPlugin>
) {
  const { element } = props;
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const selected = useElementSelected();
  const { index, style } = useCitationWorkspace();

  const [open, setOpen] = React.useState(false);
  const [anchorEl, setAnchorEl] = React.useState<HTMLSpanElement | null>(null);
  const openTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(null);
  const closeTimerRef = React.useRef<ReturnType<typeof setTimeout> | null>(
    null
  );

  React.useEffect(
    () => () => {
      if (openTimerRef.current) clearTimeout(openTimerRef.current);
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current);
    },
    []
  );

  const keys = React.useMemo(
    () => (isValidCitationKeys(element.keys) ? element.keys : EMPTY_KEYS),
    [element.keys]
  );
  const form = element.form === 'narrative' ? 'narrative' : 'parenthetical';
  const formatted = React.useMemo(
    () =>
      formatCitationCluster(
        {
          form,
          keys,
          locator: element.locator,
          prefix: element.prefix,
          suffix: element.suffix,
        },
        index,
        { style }
      ),
    [element.locator, element.prefix, element.suffix, form, index, keys, style]
  );

  const scheduleOpen = () => {
    if (closeTimerRef.current) {
      clearTimeout(closeTimerRef.current);
      closeTimerRef.current = null;
    }
    if (open) return;
    openTimerRef.current = setTimeout(() => {
      setOpen(true);
    }, HOVER_OPEN_DELAY);
  };

  const scheduleClose = () => {
    if (openTimerRef.current) {
      clearTimeout(openTimerRef.current);
      openTimerRef.current = null;
    }
    closeTimerRef.current = setTimeout(() => {
      setOpen(false);
    }, HOVER_CLOSE_DELAY);
  };

  const jumpToKey = (key: string) => {
    const target = index.targets.get(key);
    const scopeRoot =
      anchorEl?.closest('[data-slot="tufte-sidenote-layout"]') ??
      anchorEl?.closest('[role="textbox"]')?.parentElement ??
      document;
    if (target) {
      const el = scopeRoot.querySelector(
        `[data-citation-target="${CSS.escape(target.label)}"]`
      );
      if (el instanceof HTMLElement) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        setOpen(false);
        return;
      }
      if (!readOnly) {
        const startPoint = editor.read.points.start(target.path);
        if (startPoint) {
          editor.update((tx) => {
            tx.selection.set({
              anchor: startPoint,
              focus: startPoint,
            });
          });
        }
      }
      setOpen(false);
      return;
    }
    const bibEl = document.getElementById(`bib-${key}`);
    if (bibEl) {
      bibEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
      setOpen(false);
    }
  };

  const isWarning = formatted.hasUnresolved || formatted.hasCollision;

  return (
    <EditorElement {...props} as="span" className="inline" data-slot="citation">
      {props.children}
      <span
        className={cn(
          'mx-0.5 inline-flex cursor-pointer items-baseline gap-1 rounded px-1.5 py-0.5 text-[0.875em] font-medium transition-colors select-none',
          isWarning
            ? 'border border-dashed border-amber-500/80 bg-amber-500/10 text-amber-800 hover:bg-amber-500/20 dark:text-amber-300'
            : 'bg-primary/10 text-primary hover:bg-primary/20',
          selected && 'ring-2 ring-ring'
        )}
        contentEditable={false}
        data-citation-keys={keys.join(',')}
        data-slot="citation-chip"
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault();
            setOpen((v) => !v);
          }
        }}
        onMouseEnter={scheduleOpen}
        onMouseLeave={scheduleClose}
        ref={setAnchorEl}
        role="button"
        tabIndex={0}
      >
        {isWarning && <TriangleAlert className="size-3 shrink-0 self-center" />}
        <span>{formatted.text}</span>
      </span>
      <FloatingPopover
        insideElement={anchorEl}
        onOpenChange={setOpen}
        open={open}
      >
        <FloatingPopoverAnchor element={anchorEl} />
        <FloatingPopoverContent
          className="w-80 space-y-2.5 p-3 text-xs"
          onMouseEnter={scheduleOpen}
          onMouseLeave={scheduleClose}
        >
          {formatted.items.map((item) => {
            const target = index.targets.get(item.key);
            const bib = index.bibliography.get(item.key);
            return (
              <div
                className="space-y-1 border-b border-border/60 pb-2 last:border-none last:pb-0"
                key={item.key}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    {item.kind === 'cross-ref' && target
                      ? target.displayLabel
                      : item.kind === 'bibliography' && bib
                        ? bib.title
                        : `@${item.key}`}
                  </span>
                  {(target || bib) && (
                    <Button
                      className="h-6 px-2 text-xs"
                      onClick={() => jumpToKey(item.key)}
                      size="sm"
                      type="button"
                      variant="ghost"
                    >
                      Jump
                    </Button>
                  )}
                </div>
                {item.kind === 'cross-ref' && target && (
                  <p className="text-muted-foreground">
                    {target.caption || `Labeled block (${target.label})`}
                  </p>
                )}
                {item.kind === 'bibliography' && bib && (
                  <p className="text-muted-foreground">
                    {bib.authors
                      .map((a) => a.family ?? a.literal ?? a.given)
                      .filter(Boolean)
                      .join(', ')}
                    {bib.year ? ` (${bib.year})` : ''}
                    {bib.containerTitle ? ` · ${bib.containerTitle}` : ''}
                    {bib.court ? ` · ${bib.court}` : ''}
                  </p>
                )}
                {item.kind === 'unresolved' && (
                  <p className="text-amber-700 dark:text-amber-300">
                    Unresolved key. Label a figure, table, equation, or heading
                    with <code>{item.key}</code> or add a matching BibTeX entry.
                  </p>
                )}
                {item.kind === 'collision' && (
                  <p className="text-amber-700 dark:text-amber-300">
                    Ambiguous key matches both a document cross-reference label
                    and a bibliography entry.
                  </p>
                )}
              </div>
            );
          })}
        </FloatingPopoverContent>
      </FloatingPopover>
    </EditorElement>
  );
}

/**
 * Unified `[@` combobox inserting cross-references (`fig-`, `tbl-`, `eq-`,
 * `sec-`) and BibTeX bibliography citations without colliding with
 * `MentionCombobox`'s `@` trigger.
 */
export function CitationCombobox({
  editableRef,
  trigger = '[@',
}: EditableSiblingProps & { trigger?: string }) {
  return (
    <InlineCombobox
      editableRef={editableRef}
      maxQueryLength={120}
      trigger={trigger}
      triggerPreviousCharPattern={null}
    >
      <CitationComboboxContent />
    </InlineCombobox>
  );
}

type CitationComboboxOption = Readonly<{
  key: string;
  keywords: readonly string[];
  label: string;
  subtitle: string;
}>;

function CitationComboboxContent() {
  const query = useInlineComboboxQuery();
  const { index } = useCitationWorkspace();

  const targetOptions = React.useMemo(
    () =>
      rankOptions<CitationComboboxOption>(
        index.targetsList.map((t) => ({
          key: t.label,
          keywords: [t.label, t.displayLabel, t.caption],
          label: `${t.displayLabel} (@${t.label})`,
          subtitle: t.caption || t.label,
        })),
        query
      ),
    [index.targetsList, query]
  );

  const bibOptions = React.useMemo(() => {
    const entries = Array.from(index.bibliography.values());
    return rankOptions<CitationComboboxOption>(
      entries.map((e) => ({
        key: e.id,
        keywords: [
          e.id,
          e.title,
          ...e.authors.map((a) => a.family ?? a.literal ?? ''),
          e.year ?? '',
        ],
        label: e.title,
        subtitle: `${e.authors
          .map((a) => a.family ?? a.literal ?? '')
          .filter(Boolean)
          .slice(0, 2)
          .join(', ')}${e.year ? ` (${e.year})` : ''}`,
      })),
      query
    );
  }, [index.bibliography, query]);

  return (
    <InlineComboboxContent>
      <InlineComboboxEmpty>
        No matching targets or citations
      </InlineComboboxEmpty>
      {targetOptions.length > 0 && (
        <InlineComboboxGroup>
          <InlineComboboxGroupLabel>Cross-references</InlineComboboxGroupLabel>
          {targetOptions.map((item) => (
            <InlineComboboxItem
              key={item.key}
              onSelect={(tx) => {
                tx.plugin(CitationPlugin).insertCitation(
                  { keys: [item.key] },
                  { trailingSpace: true }
                );
              }}
            >
              <Hash className="mr-2 size-3.5 text-muted-foreground" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{item.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {item.subtitle}
                </span>
              </div>
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      )}
      {bibOptions.length > 0 && (
        <InlineComboboxGroup>
          <InlineComboboxGroupLabel>Bibliography</InlineComboboxGroupLabel>
          {bibOptions.map((item) => (
            <InlineComboboxItem
              key={item.key}
              onSelect={(tx) => {
                tx.plugin(CitationPlugin).insertCitation(
                  { keys: [item.key] },
                  { trailingSpace: true }
                );
              }}
            >
              <BookOpenCheck className="mr-2 size-3.5 text-muted-foreground" />
              <div className="flex min-w-0 flex-col">
                <span className="truncate font-medium">{item.label}</span>
                <span className="truncate text-xs text-muted-foreground">
                  @{item.key} · {item.subtitle}
                </span>
              </div>
            </InlineComboboxItem>
          ))}
        </InlineComboboxGroup>
      )}
    </InlineComboboxContent>
  );
}

/**
 * Tufte margin sidenote layout over live `BaseFootnotePlugin` definitions.
 *
 * Keeps editable `FootnoteDefinitionElement` blocks intact at the document root
 * (`slice: { endMatter: true }`) and projects a collision-free right-margin rail
 * on `lg+` aligned to each note's first reference anchor (`layoutMarginEls` bump).
 */
export function TufteSidenoteLayout({
  children,
  enabled = true,
  className,
}: {
  children: React.ReactNode;
  className?: string;
  enabled?: boolean;
}) {
  const editor = useEditor();
  const containerRef = React.useRef<HTMLDivElement | null>(null);
  const cardRefs = React.useRef<Map<string, HTMLDivElement>>(new Map());
  const [positions, setPositions] = React.useState<
    Readonly<Record<string, number>>
  >({});
  const [railMinHeight, setRailMinHeight] = React.useState(0);
  const [editingFootnotes, setEditingFootnotes] = React.useState(false);

  const definitions = useEditorSelector(
    () => {
      const fn = editor.plugin(FootnotePlugin);
      if (!fn.installed) return [] as Array<{ ref: string; text: string }>;
      const defs = fn.read.definitions();
      const seen = new Set<string>();
      const out: Array<{ ref: string; text: string }> = [];
      for (const [node] of defs) {
        const ref = typeof node.ref === 'string' ? node.ref : '';
        if (!ref || seen.has(ref)) continue;
        seen.add(ref);
        const text = extractPlainText(node).trim();
        out.push({ ref, text });
      }
      return out;
    },
    {
      dependsOn: ['document', 'authored'],
      equalityFn: (a, b) =>
        a.length === b.length &&
        a.every(
          (item, i) => item.ref === b[i]?.ref && item.text === b[i]?.text
        ),
    }
  );

  const recomputePositions = React.useCallback(() => {
    const container = containerRef.current;
    if (!container || !enabled) return;
    const containerRect = container.getBoundingClientRect();
    const measured = definitions.map((def, idx) => {
      const anchorEl = container.querySelector(
        `[data-editor-html-footnote-ref="${CSS.escape(def.ref)}"], button[aria-label="Footnote [${CSS.escape(def.ref)}]"]`
      );
      let desiredTop = Number.POSITIVE_INFINITY;
      if (anchorEl instanceof HTMLElement) {
        const rect = anchorEl.getBoundingClientRect();
        desiredTop = Math.max(0, Math.round(rect.top - containerRect.top - 4));
      }
      return { def, desiredTop, idx };
    });
    measured.sort((a, b) =>
      a.desiredTop !== b.desiredTop
        ? a.desiredTop - b.desiredTop
        : a.idx - b.idx
    );

    const next: Record<string, number> = {};
    let lastBottom = 0;

    for (const { def, desiredTop } of measured) {
      const targetTop = Number.isFinite(desiredTop) ? desiredTop : lastBottom;
      const placedTop = Math.max(targetTop, lastBottom);
      next[def.ref] = placedTop;
      const cardEl = cardRefs.current.get(def.ref);
      const height = cardEl ? cardEl.getBoundingClientRect().height : 64;
      lastBottom = placedTop + height + 12;
    }

    setRailMinHeight(Math.max(0, Math.ceil(lastBottom)));
    setPositions((prev) => {
      const prevKeys = Object.keys(prev);
      const nextKeys = Object.keys(next);
      if (
        prevKeys.length === nextKeys.length &&
        nextKeys.every((k) => prev[k] === next[k])
      ) {
        return prev;
      }
      return next;
    });
  }, [definitions, enabled]);

  React.useLayoutEffect(() => {
    if (!enabled) return undefined;
    recomputePositions();
    const container = containerRef.current;
    if (!container || typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(() => recomputePositions());
    observer.observe(container);
    return () => observer.disconnect();
  }, [enabled, recomputePositions]);

  return (
    <div
      className={cn(
        'relative',
        enabled && 'lg:grid lg:grid-cols-[minmax(0,1fr)_240px] lg:gap-8',
        enabled &&
          !editingFootnotes &&
          'lg:[&_div:has(>div>[data-slot="footnote-backlink"])]:hidden lg:[&_div:has(>div>[data-slot="footnote-definition-label"])]:hidden',
        className
      )}
      data-slot="tufte-sidenote-layout"
      ref={containerRef}
    >
      <div className="min-w-0">{children}</div>
      {enabled && definitions.length > 0 && (
        <aside
          aria-label="Margin sidenotes"
          className="relative hidden lg:block"
          data-slot="tufte-sidenote-rail"
          style={{ minHeight: railMinHeight > 0 ? railMinHeight : undefined }}
        >
          {definitions.map((def) => {
            const top = positions[def.ref] ?? 0;
            return (
              <div
                className="absolute inset-x-0 rounded-md border border-border/70 bg-muted/40 p-2.5 text-xs leading-relaxed text-muted-foreground transition-[top] duration-150 hover:border-border hover:text-foreground"
                data-sidenote-ref={def.ref}
                key={def.ref}
                ref={(el) => {
                  if (el) cardRefs.current.set(def.ref, el);
                  else cardRefs.current.delete(def.ref);
                }}
                style={{ top }}
              >
                <div className="mb-1 flex items-center justify-between gap-2">
                  <span className="font-semibold text-foreground">
                    [{def.ref}]
                  </span>
                  <div className="flex items-center gap-1">
                    <button
                      className="rounded px-1 text-xs text-muted-foreground hover:bg-accent hover:text-foreground"
                      onClick={() => {
                        const fn = editor.plugin(FootnotePlugin);
                        if (fn.installed) {
                          fn.api.focusReference({ index: 0, ref: def.ref });
                        }
                      }}
                      title="Back to text"
                      type="button"
                    >
                      ↩
                    </button>
                    <button
                      className="rounded px-1 text-xs text-primary hover:bg-primary/10"
                      onClick={() => {
                        if (editingFootnotes) {
                          setEditingFootnotes(false);
                          return;
                        }
                        setEditingFootnotes(true);
                        requestAnimationFrame(() => {
                          const fn = editor.plugin(FootnotePlugin);
                          if (fn.installed) {
                            fn.api.focusDefinition({ ref: def.ref });
                          }
                        });
                      }}
                      type="button"
                    >
                      {editingFootnotes ? 'Done' : 'Edit'}
                    </button>
                  </div>
                </div>
                <p className="break-words">{def.text || 'Empty note'}</p>
              </div>
            );
          })}
        </aside>
      )}
    </div>
  );
}

function extractPlainText(node: unknown): string {
  if (typeof node !== 'object' || node === null) return '';
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (!Array.isArray(rec.children)) return '';
  return rec.children.map(extractPlainText).join('');
}

const STYLE_LABELS: Readonly<Record<CitationStyleId, string>> = {
  apa: 'APA 7th',
  bluebook: 'Bluebook',
  'chicago-author-date': 'Chicago',
  ieee: 'IEEE',
};

/**
 * Live bibliography and BibTeX import panel synced to `CitationWorkspaceProvider`.
 */
export function BibliographyPanel({ className }: { className?: string }) {
  const { bibliography, index, setBibliography, setStyle, style } =
    useCitationWorkspace();
  const [bibInput, setBibInput] = React.useState('');
  const [importOpen, setImportOpen] = React.useState(false);
  const [importNotice, setImportNotice] = React.useState<string | null>(null);

  const formattedEntries = React.useMemo(
    () => formatBibliography(index, { style }),
    [index, style]
  );

  const issueDiagnostics = React.useMemo(
    () => index.diagnostics.filter((d) => d.code !== 'uncited-entry'),
    [index.diagnostics]
  );

  const handleImport = () => {
    const parsed = parseBibTeX(bibInput);
    if (parsed.entries.length === 0) {
      setImportNotice(
        parsed.diagnostics[0]?.message ?? 'No valid BibTeX entries found.'
      );
      return;
    }
    const existing = new Set(bibliography.map((e) => e.id));
    const merged = [
      ...bibliography,
      ...parsed.entries.filter((e) => !existing.has(e.id)),
    ];
    const addedCount = merged.length - bibliography.length;
    setBibliography(merged);
    setBibInput('');
    setImportOpen(false);
    setImportNotice(
      addedCount === 0
        ? 'All imported BibTeX entries already exist.'
        : `Added ${addedCount} BibTeX ${addedCount === 1 ? 'entry' : 'entries'}.`
    );
  };

  return (
    <section
      className={cn(
        'rounded-lg border border-border bg-card p-4 text-sm',
        className
      )}
      data-slot="bibliography-panel"
    >
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-border/70 pb-3">
        <div className="flex items-center gap-2">
          <BookOpenCheck className="size-4 text-primary" />
          <h3 className="font-semibold text-foreground">
            References ({formattedEntries.length})
          </h3>
        </div>
        <div className="flex flex-wrap items-center gap-1.5">
          {CITATION_STYLES.map((s) => (
            <Button
              className="h-7 px-2.5 text-xs"
              key={s}
              onClick={() => setStyle(s)}
              size="sm"
              type="button"
              variant={style === s ? 'default' : 'outline'}
            >
              {STYLE_LABELS[s]}
            </Button>
          ))}
          <Button
            className="h-7 px-2.5 text-xs"
            onClick={() => setImportOpen((v) => !v)}
            size="sm"
            type="button"
            variant="ghost"
          >
            {importOpen ? 'Close .bib' : '+ BibTeX'}
          </Button>
        </div>
      </div>

      {importOpen && (
        <div className="mt-3 space-y-2 rounded-md border border-border bg-muted/40 p-3">
          <textarea
            className="w-full rounded border border-border bg-background p-2 font-mono text-xs"
            onChange={(e) => setBibInput(e.target.value)}
            placeholder="@article{key2025, author={Smith, Jane}, title={...}, year={2025}}"
            rows={4}
            value={bibInput}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-muted-foreground">
              Parsed with pure zero-dep BibTeX scanner
            </span>
            <Button onClick={handleImport} size="sm" type="button">
              Import entries
            </Button>
          </div>
        </div>
      )}

      {importNotice && (
        <p className="mt-2 text-xs text-muted-foreground">{importNotice}</p>
      )}

      {issueDiagnostics.length > 0 && (
        <div className="mt-3 space-y-1 rounded-md border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-800 dark:text-amber-300">
          {issueDiagnostics.map((d) => (
            <div
              className="flex items-center gap-1.5"
              key={`${d.code}-${d.key ?? 'none'}-${d.message}`}
            >
              <TriangleAlert className="size-3.5 shrink-0" />
              <span>{d.message}</span>
            </div>
          ))}
        </div>
      )}

      {formattedEntries.length === 0 ? (
        <p className="mt-3 text-xs text-muted-foreground">
          No bibliography entries cited yet. Type <code>[@</code> to cite a
          reference.
        </p>
      ) : (
        <ol className="mt-3 space-y-2 text-xs leading-relaxed text-foreground">
          {formattedEntries.map((item) => (
            <li
              className="rounded px-2 py-1 transition-colors hover:bg-muted/50"
              id={`bib-${item.id}`}
              key={item.id}
            >
              {item.text}
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

/**
 * Deterministic corpus-grounding verification panel highlighting verified,
 * drifted, and unverified/mismatched span citations side by side.
 */
export function DiligenceGroundingPanel({
  canFixFinding,
  className,
  onFixFinding,
}: {
  canFixFinding?: (finding: GroundingFinding) => boolean;
  className?: string;
  onFixFinding?: (finding: GroundingFinding) => void;
}) {
  const { grounding, onSelectSource } = useCitationWorkspace();

  if (!grounding) return null;

  const spanFindings = grounding.findings.filter((f) => f.kind === 'reference');
  const flaggedSpanCount = spanFindings.filter(
    (f) => f.status !== 'verified' && f.status !== 'unpinned'
  ).length;
  const spansOk = flaggedSpanCount === 0;

  return (
    <section
      className={cn(
        'rounded-lg border border-border bg-card p-4 text-xs',
        className
      )}
      data-slot="diligence-grounding-panel"
    >
      <div className="flex items-center justify-between gap-2 border-b border-border/70 pb-2.5">
        <div className="flex items-center gap-2">
          <Sparkles className="size-4 text-primary" />
          <h3 className="text-sm font-semibold text-foreground">
            Corpus Grounding
          </h3>
        </div>
        <span
          className={cn(
            'inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-medium',
            spansOk
              ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
              : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
          )}
        >
          {spansOk ? (
            <>
              <Check className="size-3" />
              All verified
            </>
          ) : (
            <>
              <TriangleAlert className="size-3" />
              {flaggedSpanCount} flagged
            </>
          )}
        </span>
      </div>

      <div className="mt-3 space-y-2">
        {spanFindings.map((finding) => {
          const isOk = finding.status === 'verified';
          const isDrifted = finding.status === 'drifted';
          const isNeutral = finding.status === 'unpinned';
          const canFix =
            !isOk &&
            Boolean(onFixFinding) &&
            (!canFixFinding || canFixFinding(finding));
          const statusLabel = isOk
            ? 'Verified'
            : isDrifted
              ? 'Drifted'
              : finding.status === 'numeric-mismatch'
                ? 'Number mismatch'
                : finding.status === 'quote-mismatch'
                  ? 'Quote mismatch'
                  : finding.status === 'unpinned'
                    ? 'Unpinned'
                    : finding.status === 'unverified'
                      ? 'Unverified'
                      : finding.status === 'unavailable'
                        ? 'Unavailable'
                        : 'Unlisted source';
          return (
            <div
              className="rounded-md border border-border/70 bg-muted/30 p-2.5"
              key={`${finding.root}-${finding.targetRef}-${finding.path.join('-')}-${finding.blockId ?? 'doc'}`}
            >
              <div className="flex items-center justify-between gap-2">
                <span className="truncate font-medium text-foreground">
                  {finding.targetRef}
                  {finding.blockId ? `#${finding.blockId}` : ''}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded-full px-2 py-0.5 text-xs font-medium',
                    isOk
                      ? 'bg-emerald-500/15 text-emerald-700 dark:text-emerald-300'
                      : isDrifted || isNeutral
                        ? 'bg-amber-500/15 text-amber-800 dark:text-amber-300'
                        : 'bg-rose-500/15 text-rose-700 dark:text-rose-300'
                  )}
                >
                  {statusLabel}
                </span>
              </div>
              {(finding.detail ?? finding.reason) && (
                <p className="mt-1 text-muted-foreground">
                  {finding.detail ?? finding.reason}
                </p>
              )}
              <div className="mt-2 flex items-center gap-2">
                {onSelectSource && (
                  <Button
                    className="h-6 px-2 text-xs"
                    onClick={() => onSelectSource(finding)}
                    size="sm"
                    type="button"
                    variant="outline"
                  >
                    <ExternalLink className="mr-1 size-3" />
                    Inspect span
                  </Button>
                )}
                {canFix && onFixFinding && (
                  <Button
                    className="h-6 px-2 text-xs"
                    onClick={() => onFixFinding(finding)}
                    size="sm"
                    type="button"
                    variant="secondary"
                  >
                    Align to source
                  </Button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

export const CitationKit = [
  CitationTargetPlugin,
  CitationPlugin.configure({
    component: CitationElement,
    slots: { afterEditable: CitationCombobox },
  }),
];
