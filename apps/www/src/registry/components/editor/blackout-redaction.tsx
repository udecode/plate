'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  CopyIcon,
  DownloadIcon,
  ScanIcon,
  LockIcon,
} from 'lucide-react';
import { createEditor } from 'platejs';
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
import {
  applyBlackoutTargets,
  BaseRedactionPlugin,
  clearRedactionAt,
  projectClientDocument,
  redactAllSensitiveSpans,
  resolveBlackoutTargets,
  scanSensitiveSpans,
  type SensitiveKind,
  serializeClientPlainText,
  verifyClientZeroLeak,
} from '@/registry/components/editor/blackout-redaction-engine';
import { EditorStatic } from '@/registry/components/editor/editor-static';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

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
  email: 'Email',
  equity: 'Equity',
  note: 'Internal note',
  ssn: 'Tax ID',
};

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

/** Toolbar popover listing unredacted sensitive spans with one-click redaction. */
export function BlackoutPiiButton() {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);
  const value = useEditorSelector((current) => current.read.value(), {
    dependsOn: 'document',
  });
  const spans = React.useMemo(() => scanSensitiveSpans(value), [value]);

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger asChild>
        <ToolbarButton
          aria-label="Scan PII"
          className="gap-1.5 px-2 text-xs font-medium"
        >
          <ScanIcon className="size-3.5" />
          <span className="hidden sm:inline">Scan PII</span>
          {spans.length > 0 && (
            <span className="rounded-full bg-amber-500/15 px-1.5 text-xs font-semibold text-amber-700 tabular-nums dark:text-amber-300">
              {spans.length}
            </span>
          )}
        </ToolbarButton>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="flex w-72 flex-col gap-2 p-2 text-xs"
        data-slot="blackout-pii"
      >
        {spans.length === 0 ? (
          <p className="px-1 py-2 text-muted-foreground">
            No unredacted sensitive text left.
          </p>
        ) : (
          <ul className="flex max-h-56 flex-col gap-1 overflow-y-auto">
            {spans.map((span) => (
              <li
                className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent"
                key={`${span.blockId}:${span.start}`}
              >
                <span className="w-20 shrink-0 text-muted-foreground">
                  {SENSITIVE_LABELS[span.kind]}
                </span>
                <span className="truncate font-mono">{span.text}</span>
              </li>
            ))}
          </ul>
        )}
        <Button
          disabled={spans.length === 0}
          onClick={() => {
            redactAllSensitiveSpans(editor);
            setOpen(false);
          }}
          size="sm"
        >
          Redact all
        </Button>
      </PopoverContent>
    </Popover>
  );
}
