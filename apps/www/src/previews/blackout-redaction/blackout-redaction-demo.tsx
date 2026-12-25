'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  HighlighterIcon,
  LockIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  ScanIcon,
  XIcon,
} from 'lucide-react';
import {
  createEditor,
  type Decoration,
  type Descendant,
  definePlugin,
  type Editor as PlateEditor,
  type Path,
  type StateStore,
  type Value,
  isTextNode,
  nodeAt,
  nodeTexts,
  findEventRange,
  selectionGet,
  valueGet,
  decorationFacet,
  getPluginStore,
  pluginStoreFacet,
  provide,
  slotFacet,
} from 'platejs';
import { inkCopy, inkMarks } from 'platejs/ink';
import {
  InkContent,
  InkPlugin,
  inkSetTool,
  inkSetFingerDraws,
} from 'platejs/ink/react';
import {
  EditorLeaf,
  type EditorLeafProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
  useEditorSelector,
  useViewStore,
  markView,
} from 'platejs/react';
import {
  EditorLeaf as EditorStaticLeaf,
  type EditorLeafProps as EditorStaticLeafProps,
  renderStaticHtml,
} from 'platejs/static';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import { FixedToolbar } from '@/registry/components/editor/fixed-toolbar';
import {
  RedoToolbarButton,
  UndoToolbarButton,
} from '@/registry/components/editor/history-toolbar-button';
import {
  ToolbarButton,
  ToolbarGroup,
} from '@/registry/components/editor/toolbar';

import {
  applyBlackoutTargets,
  BaseRedactionPlugin,
  type ClientProjection,
  clearRedactionAt,
  projectClientDocument,
  REDACTION_MARK,
  redactSensitiveSpans,
  resolveBlackoutTargets,
  type SensitiveKind,
  type SensitiveSpan,
  scanSensitiveSpans,
  serializeClientPlainText,
  verifyClientZeroLeak,
} from './blackout-redaction-engine';

const BLACKOUT_MARKER_TOOL = {
  brush: { color: '#111111', opacity: 0.88, size: 18 },
  type: 'draw',
} as const;

const RedactionPlugin = BaseRedactionPlugin;

const MARKER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><g transform="rotate(-35 14 14)"><rect x="10" y="3" width="8" height="17" rx="2" fill="#27272a" stroke="#fafafa" stroke-width="1.2"/><path d="M10.5 20h7l-1.5 5h-4z" fill="#111" stroke="#fafafa" stroke-width="1"/></g></svg>'
)}") 7 25, crosshair`;

const SHEET_CLASS =
  'mx-auto max-w-2xl px-5 pt-12 pb-16 text-[15px] leading-[1.65] sm:px-12 sm:pt-14 sm:pb-24 sm:text-[16px] sm:leading-[1.8] [&_h2]:mt-0 [&_h2]:mb-1 [&_h2]:text-xl [&_h2]:font-semibold [&_h2]:tracking-tight sm:[&_h2]:text-2xl [&_h2+*]:mb-4 [&_h2+*]:text-sm [&_h2+*]:text-muted-foreground sm:[&_h2+*]:mb-6 [&_h2~*+*]:mb-2.5 sm:[&_h2~*+*]:mb-3.5 [&_[data-slate-node="text"]:not(:only-child)_[data-redacted="true"]]:mx-0.5';

const TOOL_BTN =
  'size-10 gap-1.5 p-0 text-xs font-medium sm:h-7 sm:w-auto sm:px-2';

const SENSITIVE_LABELS: Record<SensitiveKind, string> = {
  compensation: 'Amount',
  'credit-card': 'Card',
  email: 'Email',
  equity: 'Equity',
  iban: 'IBAN',
  note: 'Internal note',
  phone: 'Phone',
  privilege: 'Privilege',
  ssn: 'Tax ID',
};

const HIGH_RISK_KINDS: ReadonlySet<SensitiveKind> = new Set([
  'credit-card',
  'iban',
  'privilege',
  'ssn',
]);

const HIGHLIGHT_CLASSES = {
  high: [
    'rounded-[3px] bg-rose-500/12 underline decoration-rose-500/75 decoration-dashed underline-offset-4 transition-colors dark:bg-rose-500/20',
    'bg-rose-500/24 ring-1 ring-rose-500/60 dark:bg-rose-500/32',
  ],
  standard: [
    'rounded-[3px] bg-amber-500/14 underline decoration-amber-500/75 decoration-dashed underline-offset-4 transition-colors dark:bg-amber-500/22',
    'bg-amber-500/28 ring-1 ring-amber-500/65 dark:bg-amber-500/36',
  ],
} as const;

const createInitialValue = (): Value => [
  {
    children: [{ text: 'Offer of Employment — Maya Chen' }],
    id: 'offer-title',
    level: 2,
    type: 'heading',
  },
  ...(
    [
      [
        'offer-meta',
        'Meridian\u00A0Labs · San\u00A0Francisco,\u00A0CA · Dec\u00A03,\u00A02026',
      ],
      [
        'offer-role',
        'We are pleased to offer you the position of Staff Product Engineer on the Core Editor team, reporting to Elena Park (VP of Engineering), with an anticipated start date of January 12, 2027.',
      ],
      [
        'offer-comp',
        'Your annual base salary will be $285,000, paid semi-monthly, alongside a one-time signing bonus of $45,000 payable on your first payroll cycle. Subject to Board approval, you will receive 140,000 stock options (0.35% fully diluted) vesting over four years.',
      ],
      [
        'offer-internal',
        'Internal Comp Note: Board approved up to $315,000 base ceiling and accelerated 6-month cliff if candidate pushes back on Series B dilution.',
        true,
      ],
      [
        'offer-onboarding',
        'To complete onboarding verification, please confirm your personal email maya.chen@proton.me, direct line +1 (415) 555-0192, and tax identifier 194-82-4821 through our encrypted HR portal. Your first payroll wire goes to IBAN DE89 3704 0044 0532 0130 00 once verified.',
      ],
      [
        'offer-counsel',
        'Attorney-Client Privileged: Outside counsel flagged non-compete carve-outs for California hires; remove this note before sending externally.',
      ],
      [
        'offer-closing',
        'This offer remains open through December 18, 2026. Please sign below to accept and join the team.',
      ],
    ] as const
  ).map(([id, text, redacted]) => ({
    children: [redacted ? { redacted, text } : { text }],
    id,
    type: 'paragraph' as const,
  })),
];

function RedactionLeaf(props: EditorLeafProps<typeof RedactionPlugin>) {
  return (
    <EditorLeaf
      {...props}
      attributes={{ ...props.attributes, 'data-redacted': 'true' }}
      className="rounded-[3px] bg-zinc-950 [box-decoration-break:clone] px-1 py-px text-transparent transition-colors selection:bg-zinc-700 selection:text-zinc-100 hover:bg-zinc-900 hover:text-zinc-200 dark:bg-zinc-100 dark:text-transparent dark:hover:bg-zinc-200 dark:hover:text-zinc-900"
    >
      {props.children}
    </EditorLeaf>
  );
}

function RedactionStaticLeaf(
  props: EditorStaticLeafProps<typeof BaseRedactionPlugin>
) {
  return (
    <EditorStaticLeaf
      {...props}
      attributes={{ ...props.attributes, 'data-redacted': 'true' }}
      className="mx-0.5 inline-flex items-center rounded-[3px] bg-zinc-950 px-1.5 py-0.5 align-baseline font-mono text-[10px] font-semibold tracking-[0.12em] text-zinc-400 select-none dark:bg-zinc-100 dark:text-zinc-900"
    >
      {props.children}
    </EditorStaticLeaf>
  );
}

function BlackoutInkLayer(props: { children: React.ReactNode }) {
  const drawing = useViewStore(
    InkPlugin,
    (state) => state.tool?.type === 'draw'
  );

  return (
    <InkContent
      {...props}
      className="[--ink-highlight-blend:normal] dark:[&_svg]:drop-shadow-[0_0_1px_rgba(255,255,255,0.45)]"
      style={
        {
          '--ink-cursor': drawing ? MARKER_CURSOR : undefined,
        } as React.CSSProperties
      }
    />
  );
}

const BlackoutScanHighlightPlugin = definePlugin({
  key: 'blackoutScanHighlight',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'blackoutScanHighlight',
        initialState: (): {
          activeId: string | null;
          spans: readonly SensitiveSpan[];
          visible: boolean;
        } => ({ activeId: null, spans: [], visible: false }),
      }),
      provide(decorationFacet, {
        decorate: {
          observe: ({
            refresh,
            store,
          }: {
            refresh: (opts: { nodeKeys: 'all' }) => void;
            store: StateStore<{
              activeId: string | null;
              spans: readonly SensitiveSpan[];
              visible: boolean;
            }>;
          }) => store.subscribe(() => refresh({ nodeKeys: 'all' })),
          read: ({
            editor,
            entry: [node, path],
            store,
          }: {
            editor: PlateEditor;
            entry: readonly [Descendant, Path];
            store: StateStore<{
              activeId: string | null;
              spans: readonly SensitiveSpan[];
              visible: boolean;
            }>;
          }) => {
            if (
              !isTextNode(node) ||
              !store.get('visible') ||
              node[REDACTION_MARK]
            ) {
              return [];
            }
            const block =
              path.length >= 2 ? valueGet(editor).children[path[0]] : null;
            if (!block || !('id' in block) || typeof block.id !== 'string') {
              return [];
            }

            const blockSpans = store
              .get('spans')
              .filter((span: SensitiveSpan) => span.blockId === block.id);
            if (blockSpans.length === 0) return [];

            let leafStart = 0;
            for (const [leaf] of nodeTexts(block)) {
              if (leaf === node) break;
              leafStart += leaf.text.length;
            }
            const leafEnd = leafStart + node.text.length;
            const activeId = store.get('activeId');
            const decorations: Decoration[] = [];

            for (const span of blockSpans) {
              const start = Math.max(leafStart, span.start) - leafStart;
              const end = Math.min(leafEnd, span.end) - leafStart;
              if (end <= start) continue;

              const risk = HIGH_RISK_KINDS.has(span.kind) ? 'high' : 'standard';
              const active = activeId === span.id;
              const [baseClass, activeClass] = HIGHLIGHT_CLASSES[risk];
              decorations.push({
                attributes: {
                  className: cn(baseClass, active && activeClass),
                  'data-blackout-active': active ? '' : undefined,
                  'data-blackout-risk': risk,
                },
                key: `${span.id}:${path.join(',')}:${start}-${end}`,
                range: {
                  anchor: { offset: start, path },
                  focus: { offset: end, path },
                },
              });
            }

            return decorations;
          },
          static: false,
        },
        pluginKey: 'blackoutScanHighlight',
      }),
    ];
  },
});

const BLACKOUT_KIT = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  RedactionPlugin,
  markView({ component: RedactionLeaf, mark: RedactionPlugin.key }),
  BlackoutScanHighlightPlugin,
  InkPlugin,
  provide(slotFacet, {
    component: BlackoutInkLayer,
    name: 'wrapContent',
    pluginKey: InkPlugin.key,
  }),
];

const CLIENT_KIT = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  BaseRedactionPlugin.configure({ component: RedactionStaticLeaf }),
];

type VerifiedProjection = ClientProjection &
  Readonly<{ leak: ReturnType<typeof verifyClientZeroLeak> }>;

const plural = (count: number, word: string) =>
  `${count} ${count === 1 ? word : `${word}s`}`;

function BlackoutExportPopover({
  projection,
}: {
  projection: VerifiedProjection;
}) {
  const [copied, setCopied] = React.useState(false);

  const copyText = async () => {
    await navigator.clipboard.writeText(
      serializeClientPlainText(projection.document)
    );
    setCopied(true);
    window.setTimeout(() => setCopied(false), 1600);
  };

  const exportHtml = async () => {
    const { data } = await renderStaticHtml(projection.document, {
      plugins: CLIENT_KIT,
    });
    const url = URL.createObjectURL(new Blob([data], { type: 'text/html' }));
    const link = window.document.createElement('a');
    link.href = url;
    link.download = 'client-copy.html';
    link.click();
    URL.revokeObjectURL(url);
  };

  return (
    <Popover>
      <PopoverTrigger asChild>
        <ToolbarButton aria-label="Clean export" className={TOOL_BTN}>
          <LockIcon className="size-3.5" />
          <span className="hidden sm:inline">Clean export</span>
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="flex w-80 flex-col gap-2.5 p-3 text-xs"
        data-slot="blackout-export"
      >
        <span
          className={cn(
            'inline-flex w-fit items-center gap-1.5 rounded-full px-2.5 py-1 font-medium whitespace-nowrap',
            projection.leak.ok
              ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
              : 'bg-destructive/10 text-destructive'
          )}
        >
          <CheckIcon className="size-3 shrink-0" />
          {projection.leak.ok
            ? '0 sensitive bytes'
            : `${projection.leak.leakedTokens.length} tokens leak`}
          {` · ${plural(projection.redactedSpanCount, 'span')} · ${plural(projection.droppedBlockCount, 'block')}`}
        </span>
        <div className="flex gap-1.5">
          <Button
            className="flex-1"
            onClick={copyText}
            size="sm"
            variant="outline"
          >
            {copied ? <CheckIcon /> : <CopyIcon />}
            {copied ? 'Copied' : 'Copy text'}
          </Button>
          <Button
            className="flex-1"
            onClick={exportHtml}
            size="sm"
            variant="outline"
          >
            <DownloadIcon />
            Export HTML
          </Button>
        </div>
        <p className="text-muted-foreground">
          Server-side sync enforces this redaction policy before bytes leave the
          server, and CI verification checks for zero leaks.
        </p>
      </PopoverContent>
    </Popover>
  );
}

function BlackoutPiiPanel(props: {
  active: readonly SensitiveSpan[];
  dismissedCount: number;
  onClose: () => void;
  onDismiss: (id: string) => void;
  onHoverSpan: (id: string | null) => void;
  onRedactAll: () => void;
  onRedactOne: (span: SensitiveSpan) => void;
  onRestoreDismissed: () => void;
}) {
  const { active, dismissedCount, onHoverSpan } = props;

  return (
    <aside
      aria-label="PII & privilege scan"
      className="absolute inset-x-3 top-3 z-40 flex max-h-[calc(100%-1.5rem)] flex-col rounded-lg border bg-popover text-xs shadow-lg lg:static lg:inset-auto lg:z-auto lg:max-h-none lg:w-80 lg:shrink-0 lg:rounded-none lg:border-0 lg:border-l lg:bg-background lg:shadow-none"
      data-slot="blackout-pii"
    >
      <div
        className="flex items-center gap-2 border-b px-3 py-2.5"
        data-slot="blackout-pii-header"
      >
        <div className="flex min-w-0 flex-1 flex-col">
          <span className="text-sm font-semibold">PII & privilege scan</span>
          <span aria-live="polite" className="text-muted-foreground">
            {active.length} pending
          </span>
        </div>
        {dismissedCount > 0 && active.length > 0 && (
          <Button
            className="text-muted-foreground"
            onClick={props.onRestoreDismissed}
            size="xs"
            variant="ghost"
          >
            <RotateCcwIcon />
            Restore {dismissedCount}
          </Button>
        )}
        <Button
          aria-label="Close scan panel"
          className="size-7 text-muted-foreground hover:text-foreground"
          onClick={props.onClose}
          size="icon-xs"
          variant="ghost"
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>

      {active.length === 0 ? (
        <div
          className="flex flex-1 flex-col items-center justify-center gap-1.5 px-4 py-6 text-center"
          data-slot="blackout-pii-empty"
        >
          <span className="mb-1 flex size-8 items-center justify-center rounded-full bg-emerald-500/10 text-emerald-700 dark:text-emerald-300">
            <CheckIcon className="size-4" />
          </span>
          <p className="text-sm font-medium">Nothing left to review</p>
          <p className="text-muted-foreground">
            {dismissedCount > 0
              ? `${dismissedCount} dismissed ${dismissedCount === 1 ? 'finding stays' : 'findings stay'} visible.`
              : 'Every detected span is blacked out.'}
          </p>
          {dismissedCount > 0 && (
            <Button
              className="mt-1"
              onClick={props.onRestoreDismissed}
              size="xs"
              variant="outline"
            >
              <RotateCcwIcon />
              Restore dismissed
            </Button>
          )}
        </div>
      ) : (
        <ul
          className="flex min-h-0 flex-1 flex-col gap-0.5 overflow-y-auto p-1.5"
          data-slot="blackout-pii-list"
        >
          {active.map((span) => (
            <li
              className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60"
              data-slot="blackout-pii-item"
              key={span.id}
              onPointerEnter={() => onHoverSpan(span.id)}
              onPointerLeave={() => onHoverSpan(null)}
            >
              <div className="flex min-w-0 flex-1 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-1.5">
                  <span
                    className={cn(
                      'rounded px-1.5 py-px text-xs font-medium',
                      HIGH_RISK_KINDS.has(span.kind)
                        ? 'bg-rose-500/10 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                        : 'bg-amber-500/15 text-amber-700 dark:bg-amber-500/20 dark:text-amber-300'
                    )}
                  >
                    {SENSITIVE_LABELS[span.kind]}
                  </span>
                  <span className="text-xs text-muted-foreground tabular-nums">
                    {Math.round(span.confidence * 100)}%
                  </span>
                  {span.wholeBlock && (
                    <span className="rounded border px-1 text-xs text-muted-foreground">
                      Whole block
                    </span>
                  )}
                </div>
                <span className="truncate font-mono text-xs text-foreground">
                  {span.text}
                </span>
                <span className="line-clamp-2 text-xs text-muted-foreground">
                  {span.rationale}
                </span>
              </div>
              <div className="flex shrink-0 items-center gap-1 pt-0.5">
                <Button
                  aria-label={`Redact ${span.text}`}
                  className="size-7 text-foreground"
                  onBlur={() => onHoverSpan(null)}
                  onClick={() => props.onRedactOne(span)}
                  onFocus={() => onHoverSpan(span.id)}
                  size="icon-xs"
                  title="Redact"
                  variant="outline"
                >
                  <CheckIcon className="size-3.5" />
                </Button>
                <Button
                  aria-label={`Dismiss ${span.text}`}
                  className="size-7 text-muted-foreground hover:text-foreground"
                  onClick={() => props.onDismiss(span.id)}
                  size="icon-xs"
                  title="Dismiss"
                  variant="ghost"
                >
                  <XIcon className="size-3.5" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}

      <div
        className="flex items-center gap-2 border-t px-3 py-2.5"
        data-slot="blackout-pii-footer"
      >
        <span className="flex-1 text-muted-foreground">Undoable (⌘Z)</span>
        <Button
          disabled={active.length === 0}
          onClick={props.onRedactAll}
          size="sm"
        >
          Redact all ({active.length})
        </Button>
      </div>
    </aside>
  );
}

export default function BlackoutRedactionDemo() {
  const [resetKey, setResetKey] = React.useState(0);
  return (
    <BlackoutRedactionEditor
      key={resetKey}
      onReset={() => setResetKey((current) => current + 1)}
    />
  );
}

function BlackoutRedactionEditor({ onReset }: { onReset: () => void }) {
  const editor = useCreateEditor({
    initialValue: createInitialValue(),
    plugins: BLACKOUT_KIT,
  });

  return (
    <div
      className="flex h-full flex-col bg-background"
      data-slot="blackout-redaction-demo"
    >
      <EditorRoot editor={editor}>
        <BlackoutWorkspace onReset={onReset} />
      </EditorRoot>
    </div>
  );
}

function BlackoutWorkspace({ onReset }: { onReset: () => void }) {
  const editor = useEditor();
  const value = useEditorSelector((current) => valueGet(current), {
    dependsOn: 'document',
  });
  const marking = useViewStore(InkPlugin, (state) => state.tool !== null);
  const [view, setView] = React.useState<'author' | 'client'>('author');
  const [interacted, setInteracted] = React.useState(false);
  const [scanOpen, setScanOpen] = React.useState(false);
  const [hoveredSpanId, setHoveredSpanId] = React.useState<string | null>(null);
  const [dismissed, setDismissed] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const seenMarksRef = React.useRef<Set<string> | null>(null);

  const staticEditor = React.useMemo(
    () => createEditor({ plugins: CLIENT_KIT }),
    []
  );

  const projection = React.useMemo<VerifiedProjection>(() => {
    const client = projectClientDocument(value);
    return { ...client, leak: verifyClientZeroLeak(value, client.document) };
  }, [value]);

  const proposals = React.useMemo(() => {
    const order = new Map(
      value.children.map((node, index) => [node.id, index])
    );
    return [...scanSensitiveSpans(value)].sort(
      (a, b) =>
        Number(HIGH_RISK_KINDS.has(b.kind)) -
          Number(HIGH_RISK_KINDS.has(a.kind)) ||
        Number(b.wholeBlock) - Number(a.wholeBlock) ||
        (order.get(a.blockId) ?? 0) - (order.get(b.blockId) ?? 0) ||
        a.start - b.start
    );
  }, [value]);

  const active = React.useMemo(
    () => proposals.filter((span) => !dismissed.has(span.id)),
    [dismissed, proposals]
  );
  const dismissedCount = proposals.length - active.length;
  const redactions =
    projection.redactedSpanCount + projection.droppedBlockCount;
  const showingScan = scanOpen && view === 'author';

  const handleMarkerCommit = React.useEffectEvent(() => {
    const seen = seenMarksRef.current ?? new Set<string>();
    seenMarksRef.current = seen;
    const added = inkMarks(editor).filter((mark) => !seen.has(mark.id));
    for (const mark of added) seen.add(mark.id);

    const [mark] = added;
    if (
      added.length !== 1 ||
      mark.brush.color !== BLACKOUT_MARKER_TOOL.brush.color
    ) {
      return;
    }

    const targets = resolveBlackoutTargets(mark, (id) => inkCopy(editor, id));
    queueMicrotask(() => {
      if (applyBlackoutTargets(editor, mark.id, targets) > 0) {
        setInteracted(true);
      }
    });
  });

  // Arm the marker on first paint so a drag blacks out text on first contact,
  // and turn each committed black stroke directly into redacted marks.
  React.useEffect(() => {
    inkSetTool(editor, BLACKOUT_MARKER_TOOL);
    inkSetFingerDraws(editor, true);
    seenMarksRef.current = new Set(inkMarks(editor).map((mark) => mark.id));
    return editor.subscribeCommit(handleMarkerCommit);
  }, [editor]);

  React.useEffect(() => {
    getPluginStore(editor, BlackoutScanHighlightPlugin).set({
      activeId: hoveredSpanId,
      spans: active,
      visible: showingScan,
    });
  }, [active, editor, hoveredSpanId, showingScan]);

  const setMarker = (on: boolean) => {
    inkSetTool(editor, on ? BLACKOUT_MARKER_TOOL : null);
  };

  const handleEditorClick = (event: React.MouseEvent<HTMLDivElement>) => {
    if (view !== 'author' || marking || !(event.target instanceof Element)) {
      return;
    }
    if (!event.target.closest('[data-redacted="true"]')) return;

    const sel = selectionGet(editor);
    for (const path of [
      findEventRange(editor, event.nativeEvent)?.anchor.path,
      sel?.kind === 'text' ? sel.anchor.path : undefined,
    ]) {
      if (!path || path.length < 2) continue;
      const leaf = nodeAt(valueGet(editor), path);
      if (leaf && clearRedactionAt(editor, path.slice(0, -1), leaf)) return;
    }
  };

  return (
    <>
      <FixedToolbar className="h-12 justify-start gap-0.5 rounded-none border-b px-1.5 sm:h-11 sm:gap-1 sm:px-3">
        <fieldset className="contents" disabled={view === 'client'}>
          <ToolbarGroup>
            <ToolbarButton
              className={TOOL_BTN}
              disabled={view === 'client'}
              onClick={() => setMarker(true)}
              pressed={view === 'author' && marking}
              tooltip="Marker"
            >
              <HighlighterIcon className="size-3.5" />
              <span className="hidden sm:inline">Marker</span>
            </ToolbarButton>
            <ToolbarButton
              className={TOOL_BTN}
              disabled={view === 'client'}
              onClick={() => setMarker(false)}
              pressed={view === 'author' && !marking}
              tooltip="Select · click a bar to unredact"
            >
              <MousePointer2Icon className="size-3.5" />
              <span className="hidden sm:inline">Select</span>
            </ToolbarButton>
          </ToolbarGroup>

          <ToolbarGroup>
            <UndoToolbarButton
              aria-label="Undo"
              className="hidden sm:inline-flex"
            />
            <RedoToolbarButton
              aria-label="Redo"
              className="hidden sm:inline-flex"
            />
            <ToolbarButton
              aria-expanded={showingScan}
              aria-label="Scan for PII & privilege"
              className="h-10 gap-1.5 px-2.5 text-xs font-medium sm:h-7 sm:px-2"
              disabled={view === 'client'}
              onClick={() => setScanOpen((open) => !open)}
              pressed={showingScan}
            >
              <ScanIcon className="size-3.5" />
              <span className="hidden md:inline">Scan PII & privilege</span>
              <span className="md:hidden">Scan</span>
              {active.length > 0 && (
                <span className="rounded-full bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300">
                  {active.length}
                </span>
              )}
            </ToolbarButton>
          </ToolbarGroup>
        </fieldset>

        <div className="ms-auto flex shrink-0 items-center gap-1 sm:gap-2">
          <span
            className="hidden min-w-[4.75rem] text-right text-xs text-muted-foreground tabular-nums md:inline"
            data-slot="blackout-redaction-count"
          >
            {redactions} redacted
          </span>
          <div
            aria-label="Document view"
            className="flex h-10 items-center rounded-md border bg-muted/60 p-0.5 text-xs font-medium sm:h-7"
            role="group"
          >
            {(['author', 'client'] as const).map((option) => (
              <button
                aria-pressed={view === option}
                className={cn(
                  'inline-flex h-full items-center rounded-[calc(var(--radius-md)-2px)] px-2.5 text-muted-foreground transition-colors',
                  view === option &&
                    'bg-background text-foreground shadow-xs ring-1 ring-border/70'
                )}
                key={option}
                onClick={() => {
                  setView(option);
                  if (option === 'client') {
                    setScanOpen(false);
                    setHoveredSpanId(null);
                  }
                }}
                type="button"
              >
                {option === 'author' ? 'Author' : 'Client'}
              </button>
            ))}
          </div>
          <BlackoutExportPopover projection={projection} />
          <ToolbarButton
            aria-label="Reset draft"
            className="hidden sm:inline-flex"
            onClick={onReset}
            tooltip="Reset draft"
          >
            <RotateCcwIcon />
          </ToolbarButton>
        </div>
      </FixedToolbar>

      <div className="relative flex min-h-0 min-w-0 flex-1">
        <div className="relative min-h-0 min-w-0 flex-1">
          <EditorFrame className="h-full">
            <EditorContainer
              className="bg-background"
              onClick={handleEditorClick}
            >
              {view === 'author' ? (
                <Editor
                  aria-label="Offer letter"
                  className={cn(
                    SHEET_CLASS,
                    !marking && '[&_[data-redacted="true"]]:cursor-pointer'
                  )}
                  variant="none"
                />
              ) : (
                <EditorStatic
                  className={SHEET_CLASS}
                  data-slot="blackout-client-view"
                  document={projection.document}
                  editor={staticEditor}
                  variant="none"
                />
              )}
            </EditorContainer>
          </EditorFrame>

          {view === 'client' ? (
            <span
              aria-live="polite"
              className="pointer-events-none absolute top-3 left-1/2 z-30 inline-flex -translate-x-1/2 items-center gap-1.5 rounded-full border border-emerald-500/30 bg-background/95 px-3 py-1 text-xs font-medium whitespace-nowrap text-emerald-700 shadow-sm backdrop-blur-md dark:text-emerald-300"
              data-slot="blackout-status"
            >
              <LockIcon className="size-3.5" />
              Client view · {projection.leak.ok ? '0' : 'some'} sensitive bytes
              · {plural(projection.droppedBlockCount, 'block')} hidden
            </span>
          ) : marking && !interacted && !showingScan ? (
            <span
              className="pointer-events-none absolute top-3 left-1/2 z-30 -translate-x-1/2 rounded-full bg-foreground/90 px-3 py-1 text-xs font-medium whitespace-nowrap text-background shadow-sm"
              data-slot="blackout-status"
            >
              <span className="hidden sm:inline">
                Drag marker across sensitive lines
              </span>
              <span className="sm:hidden">Tap Scan to find PII</span>
            </span>
          ) : null}
        </div>

        {showingScan && (
          <BlackoutPiiPanel
            active={active}
            dismissedCount={dismissedCount}
            onClose={() => {
              setScanOpen(false);
              setHoveredSpanId(null);
            }}
            onDismiss={(id) => {
              setDismissed((current) => new Set(current).add(id));
              setHoveredSpanId(null);
            }}
            onHoverSpan={setHoveredSpanId}
            onRedactAll={() => {
              redactSensitiveSpans(editor, active);
              setHoveredSpanId(null);
              setInteracted(true);
              setScanOpen(false);
            }}
            onRedactOne={(span) => {
              redactSensitiveSpans(editor, [span]);
              setHoveredSpanId(null);
              setInteracted(true);
            }}
            onRestoreDismissed={() => setDismissed(new Set())}
          />
        )}
      </div>
    </>
  );
}
