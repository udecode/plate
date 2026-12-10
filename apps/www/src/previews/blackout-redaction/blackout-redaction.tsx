'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  LockIcon,
  RotateCcwIcon,
  ScanIcon,
  XIcon,
} from 'lucide-react';
import { createEditor, type EditorDocumentValue, NodeApi } from 'platejs';
import type { InkMark } from 'platejs/ink';
import { InkContent, InkPlugin } from 'platejs/ink/react';
import {
  EditorLeaf,
  type EditorLeafProps,
  toReactPlugin,
  useEditor,
  useEditorScrollElement,
  useEditorSelector,
  usePath,
  useViewStore,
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
import { BaseBasicBlocksKit } from '@/registry/components/editor/basic-blocks-static';
import { BaseBasicMarksKit } from '@/registry/components/editor/basic-marks-static';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import {
  applyBlackoutTargets,
  BaseRedactionPlugin,
  clearRedactionAt,
  projectClientDocument,
  REDACTION_MARK,
  redactSensitiveSpans,
  resolveBlackoutTargets,
  type SensitiveAiScanner,
  type SensitiveKind,
  type SensitiveSpan,
  scanSensitiveSpans,
  scanSensitiveSpansAsync,
  serializeClientPlainText,
  verifyClientZeroLeak,
} from './blackout-redaction-engine';

/** Chisel-tip black marker that turns a drag into a redaction. */
export const BLACKOUT_MARKER_TOOL = {
  brush: { color: '#111111', opacity: 0.88, size: 18 },
  type: 'draw',
} as const;

/** React `redacted` mark plugin. */
export const RedactionPlugin = toReactPlugin(BaseRedactionPlugin);

const MARKER_CURSOR = `url("data:image/svg+xml,${encodeURIComponent(
  '<svg xmlns="http://www.w3.org/2000/svg" width="28" height="28" viewBox="0 0 28 28"><g transform="rotate(-35 14 14)"><rect x="10" y="3" width="8" height="17" rx="2" fill="#27272a" stroke="#fafafa" stroke-width="1.2"/><path d="M10.5 20h7l-1.5 5h-4z" fill="#111" stroke="#fafafa" stroke-width="1"/></g></svg>'
)}") 7 25, crosshair`;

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

/** Live-editor redaction bar. In Select mode a click unredacts the run. */
export function RedactionLeaf(props: EditorLeafProps<typeof RedactionPlugin>) {
  const editor = useEditor();
  const parentPath = usePath();
  const selecting = useViewStore(InkPlugin, (state) => state.tool === null);

  return (
    <EditorLeaf
      {...props}
      attributes={{
        ...props.attributes,
        'data-redacted': 'true',
        onClick: selecting
          ? () => clearRedactionAt(editor, parentPath, props.text)
          : undefined,
        title: selecting ? 'Click to unredact' : undefined,
      }}
      className={cn(
        'rounded-[3px] bg-zinc-950 px-1 py-px text-zinc-400/70 transition-colors hover:bg-zinc-900 hover:text-zinc-200 dark:bg-zinc-900 dark:text-zinc-400/80 dark:ring-1 dark:ring-zinc-700/80 dark:hover:text-zinc-100',
        selecting && 'cursor-pointer'
      )}
    >
      {props.children}
    </EditorLeaf>
  );
}

/** Static redaction bar for client copies; it only ever holds the sentinel. */
export function RedactionStaticLeaf(
  props: EditorStaticLeafProps<typeof BaseRedactionPlugin>
) {
  return (
    <EditorStaticLeaf
      {...props}
      attributes={{ ...props.attributes, 'data-redacted': 'true' }}
      className="inline-flex items-center rounded-[3px] bg-zinc-950 px-1.5 py-0.5 align-baseline font-mono text-[10px] font-semibold tracking-[0.12em] text-zinc-400 select-none dark:bg-zinc-100 dark:text-zinc-900"
    >
      {props.children}
    </EditorStaticLeaf>
  );
}

/** Ink layer with an unblended black marker and a chisel cursor. */
export function BlackoutInkLayer(props: { children: React.ReactNode }) {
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

/** Redaction mark plus the black-marker ink layer, without the ink dock. */
export const BlackoutRedactionKit = [
  RedactionPlugin.configure({ component: RedactionLeaf }),
  InkPlugin.configure({ slots: { wrapContent: BlackoutInkLayer } }),
];

const CLIENT_KIT = [
  ...BaseBasicBlocksKit,
  ...BaseBasicMarksKit,
  BaseRedactionPlugin.configure({ component: RedactionStaticLeaf }),
];

const useClientProjection = () => {
  const value = useEditorSelector((editor) => editor.read.value(), {
    dependsOn: 'document',
  });

  return React.useMemo(() => {
    const projection = projectClientDocument(value);

    return {
      ...projection,
      leak: verifyClientZeroLeak(value, projection.document),
    };
  }, [value]);
};

type Ghost = Readonly<{ d: string; id: string; width: number }>;

const ghostOf = (mark: InkMark, offsetX: number, offsetY: number) =>
  mark.samples
    .map(
      ([x, y], index) =>
        `${index === 0 ? 'M' : 'L'} ${(x + offsetX).toFixed(1)} ${(y + offsetY).toFixed(1)}`
    )
    .join(' ');

/**
 * Converts each committed black-marker stroke into `redacted` marks across
 * every block it touched, leaving a 200ms ink-settle ghost behind.
 */
export function BlackoutMarkerController({
  onRedact,
}: {
  onRedact?: (spanCount: number) => void;
}) {
  const editor = useEditor();
  const scrollElement = useEditorScrollElement(editor);
  const [ghosts, setGhosts] = React.useState<readonly Ghost[]>([]);
  const seenRef = React.useRef<Set<string> | null>(null);

  const spawnGhost = React.useEffectEvent((mark: InkMark) => {
    const [first] = mark.blocks;
    const copy = first && editor.plugin(InkPlugin).read.copy(first.copy);
    const entry = copy && editor.read.nodes.byId(copy.block);
    const blockEl = entry && editor.api.dom.resolveDOMNode(entry.key);

    if (!(first && scrollElement && blockEl instanceof HTMLElement)) return;

    const blockRect = blockEl.getBoundingClientRect();
    const box = scrollElement.getBoundingClientRect();
    const ghost = {
      d: ghostOf(
        mark,
        blockRect.left - box.left + scrollElement.scrollLeft - first.left,
        blockRect.top - box.top + scrollElement.scrollTop - first.top
      ),
      id: mark.id,
      width: mark.brush.size,
    };

    setGhosts((current) => [...current, ghost]);
    window.setTimeout(() => {
      setGhosts((current) => current.filter((item) => item.id !== mark.id));
    }, 200);
  });

  const handleCommit = React.useEffectEvent(() => {
    const ink = editor.plugin(InkPlugin);
    const seen = seenRef.current ?? new Set<string>();
    const added = ink.read.marks().filter((mark) => !seen.has(mark.id));

    seenRef.current = seen;
    for (const mark of added) seen.add(mark.id);

    const [mark] = added;

    if (
      added.length !== 1 ||
      mark.brush.color !== BLACKOUT_MARKER_TOOL.brush.color
    ) {
      return;
    }

    const targets = resolveBlackoutTargets(mark, (id) => ink.read.copy(id));

    queueMicrotask(() => {
      spawnGhost(mark);
      onRedact?.(applyBlackoutTargets(editor, mark.id, targets));
    });
  });

  React.useEffect(() => {
    seenRef.current = new Set(
      editor
        .plugin(InkPlugin)
        .read.marks()
        .map((mark) => mark.id)
    );

    return editor.subscribeCommit(handleCommit);
  }, [editor]);

  if (ghosts.length === 0) return null;

  return (
    <svg
      aria-hidden
      className="pointer-events-none absolute inset-0 z-[55] size-full overflow-visible"
      data-slot="blackout-ghost"
    >
      {ghosts.map((ghost) => (
        <path
          className="animate-out fade-out-0 fill-mode-forwards [animation-duration:200ms]"
          d={ghost.d}
          fill="none"
          key={ghost.id}
          stroke="#111111"
          strokeLinecap="square"
          strokeLinejoin="round"
          strokeOpacity={0.55}
          strokeWidth={ghost.width}
        />
      ))}
    </svg>
  );
}

/** Read-only client copy: hidden blocks dropped, every redaction a sentinel bar. */
export function BlackoutClientView({ className }: { className?: string }) {
  const { document } = useClientProjection();
  const staticEditor = React.useMemo(
    () => createEditor({ plugins: CLIENT_KIT }),
    []
  );

  return (
    <EditorStatic
      className={className}
      data-slot="blackout-client-view"
      document={document}
      editor={staticEditor}
      variant="none"
    />
  );
}

/** Redaction counts and leak verdict for the current client projection. */
export function useBlackoutSummary() {
  const projection = useClientProjection();

  return {
    droppedBlockCount: projection.droppedBlockCount,
    ok: projection.leak.ok,
    redactedSpanCount: projection.redactedSpanCount,
  };
}

/** Toolbar popover that copies or downloads the verified client copy. */
export function BlackoutExportPopover() {
  const projection = useClientProjection();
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
        <ToolbarButton
          aria-label="Clean export"
          className="gap-1.5 px-2 text-xs font-medium"
        >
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
          {` · ${projection.redactedSpanCount} ${projection.redactedSpanCount === 1 ? 'span' : 'spans'} · ${projection.droppedBlockCount} ${projection.droppedBlockCount === 1 ? 'block' : 'blocks'}`}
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
          Business sync applies this policy with computeRedactionPlan before
          bytes leave the server, and the verify command checks it in CI.
        </p>
      </PopoverContent>
    </Popover>
  );
}

// AI proposals outlive the scan that produced them, so each render keeps only
// the ones whose text still sits unredacted at the same offsets.
const isOpenSpan = (document: EditorDocumentValue, span: SensitiveSpan) => {
  const block = document.children.find((node) => node.id === span.blockId);

  if (
    !block ||
    NodeApi.string(block).slice(span.start, span.end) !== span.text
  ) {
    return false;
  }

  let offset = 0;

  return Array.from(NodeApi.texts(block)).some(([leaf]) => {
    const leafStart = offset;

    offset += leaf.text.length;

    return (
      !leaf[REDACTION_MARK] &&
      /\S/u.test(
        leaf.text.slice(
          Math.max(0, span.start - leafStart),
          Math.max(0, span.end - leafStart)
        )
      )
    );
  });
};

const mergeProposals = (
  document: EditorDocumentValue,
  aiSpans: readonly SensitiveSpan[]
): readonly SensitiveSpan[] => {
  const deterministic = scanSensitiveSpans(document);
  const ai = aiSpans.filter(
    (span) =>
      isOpenSpan(document, span) &&
      !deterministic.some(
        (other) =>
          other.blockId === span.blockId &&
          other.start < span.end &&
          other.end > span.start
      )
  );
  const order = new Map(
    document.children.map((node, index) => [node.id, index])
  );

  return [...deterministic, ...ai].sort(
    (a, b) =>
      Number(HIGH_RISK_KINDS.has(b.kind)) -
        Number(HIGH_RISK_KINDS.has(a.kind)) ||
      Number(b.wholeBlock) - Number(a.wholeBlock) ||
      (order.get(a.blockId) ?? 0) - (order.get(b.blockId) ?? 0) ||
      a.start - b.start
  );
};

function PiiProposalRow({
  onAccept,
  onDismiss,
  span,
}: {
  onAccept: () => void;
  onDismiss: () => void;
  span: SensitiveSpan;
}) {
  return (
    <li
      className="flex items-start gap-2 rounded-md px-2 py-1.5 hover:bg-accent/60"
      data-slot="blackout-pii-item"
    >
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className={cn(
              'rounded px-1.5 py-px text-xs font-medium',
              HIGH_RISK_KINDS.has(span.kind)
                ? 'bg-rose-500/10 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                : 'bg-muted text-foreground/80'
            )}
          >
            {SENSITIVE_LABELS[span.kind]}
          </span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {Math.round(span.confidence * 100)}%
          </span>
          {span.source === 'ai' && (
            <span className="inline-flex items-center gap-0.5 rounded bg-violet-500/10 px-1 py-px text-xs font-semibold text-violet-700 dark:bg-violet-500/15 dark:text-violet-300">
              <PlateAiIcon className="size-2.5" />
              AI
            </span>
          )}
          {span.wholeBlock && (
            <span className="rounded border px-1 text-xs text-muted-foreground">
              Whole block
            </span>
          )}
        </div>
        <span className="truncate font-mono text-xs text-foreground">
          {span.text}
        </span>
        <span className="truncate text-xs text-muted-foreground">
          {span.rationale}
        </span>
      </div>
      <div className="flex shrink-0 items-center gap-1 pt-0.5">
        <Button
          aria-label={`Redact ${span.text}`}
          className="size-7 bg-zinc-950 text-zinc-50 hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-300"
          onClick={onAccept}
          size="icon-xs"
          title="Redact"
        >
          <CheckIcon className="size-3.5" />
        </Button>
        <Button
          aria-label={`Dismiss ${span.text}`}
          className="size-7 text-muted-foreground hover:text-foreground"
          onClick={onDismiss}
          size="icon-xs"
          title="Dismiss"
          variant="ghost"
        >
          <XIcon className="size-3.5" />
        </Button>
      </div>
    </li>
  );
}

/**
 * Toolbar popover that reviews PII and privilege proposals one by one: each
 * accept is one undoable transaction and a dismiss never touches the document.
 */
export function BlackoutPiiButton({
  aiScanner,
}: {
  aiScanner?: SensitiveAiScanner;
} = {}) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);
  const [aiSpans, setAiSpans] = React.useState<readonly SensitiveSpan[]>([]);
  const [aiStatus, setAiStatus] = React.useState<'error' | 'idle' | 'scanning'>(
    'idle'
  );
  const [dismissed, setDismissed] = React.useState<ReadonlySet<string>>(
    () => new Set()
  );
  const abortRef = React.useRef<AbortController | null>(null);
  const value = useEditorSelector((current) => current.read.value(), {
    dependsOn: 'document',
  });
  const proposals = React.useMemo(
    () => mergeProposals(value, aiSpans),
    [value, aiSpans]
  );
  const active = proposals.filter((span) => !dismissed.has(span.id));
  const dismissedCount = proposals.length - active.length;

  React.useEffect(() => () => abortRef.current?.abort(), []);

  const runAiScan = async () => {
    if (!aiScanner) return;

    abortRef.current?.abort();
    const controller = new AbortController();

    abortRef.current = controller;
    setAiStatus('scanning');
    try {
      const spans = await scanSensitiveSpansAsync(editor.read.value(), {
        aiScanner,
        signal: controller.signal,
      });

      if (controller.signal.aborted) return;
      setAiSpans(spans.filter((span) => span.source === 'ai'));
      setAiStatus('idle');
    } catch {
      if (!controller.signal.aborted) setAiStatus('error');
    }
  };

  const dismiss = (id: string) => {
    setDismissed((current) => new Set(current).add(id));
  };

  const restoreDismissed = () => setDismissed(new Set());

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <ToolbarButton
          aria-label="Scan for PII & privilege"
          className="gap-1.5 px-2 text-xs font-medium"
        >
          <ScanIcon className="size-3.5" />
          <span className="hidden md:inline">Scan PII & privilege</span>
          <span className="hidden sm:inline md:hidden">Scan</span>
          {active.length > 0 && (
            <span className="rounded-full bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300">
              {active.length}
            </span>
          )}
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-[min(24rem,calc(100vw-1.5rem))] flex-col p-0 text-xs"
        collisionPadding={12}
        data-slot="blackout-pii"
      >
        <div
          className="flex flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2.5"
          data-slot="blackout-pii-header"
        >
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="text-sm font-semibold">PII & privilege scan</span>
            <span aria-live="polite" className="text-muted-foreground">
              {aiStatus === 'error'
                ? 'AI scan failed · showing offline findings'
                : `${active.length} pending`}
            </span>
          </div>
          {dismissedCount > 0 && active.length > 0 && (
            <Button
              className="text-muted-foreground"
              onClick={restoreDismissed}
              size="xs"
              variant="ghost"
            >
              <RotateCcwIcon />
              Restore {dismissedCount} dismissed
            </Button>
          )}
          {aiScanner && (
            <Button
              disabled={aiStatus === 'scanning'}
              onClick={runAiScan}
              size="xs"
              variant="outline"
            >
              <PlateAiIcon
                state={
                  aiStatus === 'scanning'
                    ? 'thinking'
                    : aiStatus === 'error'
                      ? 'blocked'
                      : 'idle'
                }
              />
              {aiStatus === 'scanning' ? 'Scanning…' : 'Run AI scan'}
            </Button>
          )}
        </div>

        {active.length === 0 ? (
          <div
            className="flex flex-col items-center gap-1.5 px-4 py-6 text-center"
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
                onClick={restoreDismissed}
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
            className="flex max-h-[min(20rem,50vh)] flex-col gap-0.5 overflow-y-auto p-1.5"
            data-slot="blackout-pii-list"
          >
            {active.map((span) => (
              <PiiProposalRow
                key={span.id}
                onAccept={() => redactSensitiveSpans(editor, [span])}
                onDismiss={() => dismiss(span.id)}
                span={span}
              />
            ))}
          </ul>
        )}

        <div
          className="flex items-center gap-2 border-t px-3 py-2"
          data-slot="blackout-pii-footer"
        >
          <span className="flex-1 text-muted-foreground">
            Each redaction is undoable (⌘Z)
          </span>
          <Button
            disabled={active.length === 0}
            onClick={() => {
              redactSensitiveSpans(editor, active);
              setOpen(false);
            }}
            size="sm"
          >
            Redact all ({active.length})
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
