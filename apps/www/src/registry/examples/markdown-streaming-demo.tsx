'use client';
import { cn } from 'cn';
import {
  ChevronFirstIcon,
  ChevronLastIcon,
  Code2Icon,
  PauseIcon,
  PlayIcon,
  RotateCcwIcon,
  SquareIcon,
} from 'lucide-react';
import {
  type Descendant,
  type Editor as PlateEditor,
  type EditorDocumentValue,
  type Element as PlateElement,
  ElementApi,
  type NodeKey,
} from 'platejs';
import type {
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamSnapshot,
} from 'platejs/markdown';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import {
  type HTMLAttributes,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import { Button } from '@/components/ui/button';
import { Collapsible, CollapsibleContent } from '@/components/ui/collapsible';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { AlignKit } from '@/registry/components/editor/align';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { CalloutKit } from '@/registry/components/editor/callout';
import { CodeBlockKit } from '@/registry/components/editor/code-block';
import { ColumnKit } from '@/registry/components/editor/column';
import { DateKit } from '@/registry/components/editor/date';
import { DetailsKit } from '@/registry/components/editor/details';
import { DndKit } from '@/registry/components/editor/dnd';
import {
  Editor,
  EditorContainer,
  EditorFrame,
  EditorView,
} from '@/registry/components/editor/editor';
import { FontKit } from '@/registry/components/editor/font';
import { FootnoteKit } from '@/registry/components/editor/footnote';
import { LineHeightKit } from '@/registry/components/editor/line-height';
import { LinkKit } from '@/registry/components/editor/link';
import { ListKit } from '@/registry/components/editor/list';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MathKit } from '@/registry/components/editor/math';
import { MediaKit } from '@/registry/components/editor/media';
import { MentionKit } from '@/registry/components/editor/mention';
import { TableKit } from '@/registry/components/editor/table';
import { TocKit } from '@/registry/components/editor/toc';

import { BaseEditorKit } from '../components/editor/plugins-static';

// The editable preview holds streamed content only, like the static one. AI
// and suggestions record every node write as an authored change, so a preview
// editor with them could only replace its whole value. Columns, media and
// tables render drag handles, which need DndKit.
const PreviewKit = [
  ...DndKit,
  ...BasicBlocksKit,
  ...CodeBlockKit,
  ...TableKit,
  ...DetailsKit,
  ...TocKit,
  ...MediaKit,
  ...CalloutKit,
  ...ColumnKit,
  ...MathKit,
  ...DateKit,
  ...LinkKit,
  ...MentionKit,
  ...FootnoteKit,
  ...BasicMarksKit,
  ...FontKit,
  ...ListKit,
  ...AlignKit,
  ...LineHeightKit,
  ...MarkdownKit,
] as const;

// Model-like tokens: short word pieces, numbers and single symbols, each with
// its trailing whitespace, so tags such as <columnGroup> arrive in pieces.
const TOKEN_REGEX = /[A-Za-z]{1,6}\s*|\d{1,3}\s*|[^\sA-Za-z\d]\s*|\s+/g;
const TRAILING_NEWLINES_REGEX = /(\n+)$/;

const scenarios = {
  columns: [
    '## Q3 Northstar Launch Brief',
    '',
    'Northstar Analytics Q3 rolls out self-serve cohort funnels and real-time billing alerts across every workspace plan.',
    '',
    '<columnGroup>',
    '  <column>',
    '    **Conversion:** Self-serve trial signups rose 28% after cutting onboarding to two steps.',
    '  </column>',
    '  <column>',
    '    **Retention:** Weekly active teams held 91% retention across the 60-day beta cohort.',
    '  </column>',
    '  <column>',
    '    **Expansion:** Mid-market workspaces upgraded 2.4x faster once usage alerts went live.',
    '  </column>',
    '</columnGroup>',
    '',
    '### Rollout',
    '',
    '1. Enable cohort funnels for all Business plans on Monday.',
    '2. Monitor alert delivery latency and support volume through Friday.',
    '3. Open general availability and publish the customer webinar replay.',
    '',
    '**Next step:** sign off on final billing copy before Monday 09:00 UTC.',
  ].join('\n'),
  table: [
    '## Cloud Region Comparison',
    '',
    '| Region | Latency | Residency |',
    '| --- | --- | --- |',
    '| US East | 18 ms | United States |',
    '| EU Central | 24 ms | Frankfurt, EU |',
    '| AP Northeast | 31 ms | Tokyo, Japan |',
    '| SA East | 46 ms | Sao Paulo |',
    '',
    'Workspaces default to the nearest region and can pin EU residency at setup.',
  ].join('\n'),
  code: [
    '## Verify Webhook Signatures',
    '',
    'Check the `X-Northstar-Signature` header against the raw request body before handling any billing event.',
    '',
    '```ts',
    'export async function verifyWebhook(',
    '  payload: string,',
    '  signature: string,',
    '  secret: string',
    '): Promise<boolean> {',
    '  const encoder = new TextEncoder();',
    '  const key = await crypto.subtle.importKey(',
    "    'raw',",
    '    encoder.encode(secret),',
    "    { hash: 'SHA-256', name: 'HMAC' },",
    '    false,',
    "    ['sign']",
    '  );',
    "  const digest = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));",
    '  const expected = Array.from(new Uint8Array(digest))',
    "    .map((byte) => byte.toString(16).padStart(2, '0'))",
    "    .join('');",
    '',
    '  return expected === signature;',
    '}',
    '```',
    '',
    'Reject any request whose timestamp header is older than five minutes to block replay attempts.',
  ].join('\n'),
  lists: [
    '## Q3 Launch Checklist',
    '',
    '1. Freeze the release branch at 16:00 UTC on Friday.',
    '2. Run synthetic billing and funnel checks on staging.',
    '3. Publish customer release notes and flip the rollout flag.',
    '',
    'Links for the launch room:',
    '',
    '- Release notes live at [northstar.app/changelog](https://northstar.app/changelog).',
    '- Live incident status stays on [status.northstar.app](https://status.northstar.app).',
    '',
    '- [x] Verify EU residency migration',
    '- [x] Confirm support escalation rota',
    '- [ ] Send general availability announcement',
  ].join('\n'),
};

const scenarioLabels: Record<keyof typeof scenarios, string> = {
  columns: 'Product launch brief',
  table: 'Cloud regions',
  code: 'Webhook handler',
  lists: 'Launch checklist',
};

const speeds = [
  { delay: 10, label: 'Fast' },
  { delay: 40, label: 'Normal' },
  { delay: 120, label: 'Slow' },
];

type Scenario = keyof typeof scenarios | 'custom';
type StreamStatus = 'finished' | 'idle' | 'paused' | 'stopped' | 'streaming';
type PreviewMode = 'editable' | 'static';

type Stream = {
  controller: AbortController;
  draft: string;
  markdownStream: MarkdownStream;
  published: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

type LiveAdapterState = {
  keys: NodeKey[];
  nodes: readonly Descendant[];
  rowKeys: NodeKey[];
  stream: MarkdownStream | null;
};

const statusLabels: Record<StreamStatus, string> = {
  finished: 'Complete',
  idle: 'Ready',
  paused: 'Paused',
  stopped: 'Stopped',
  streaming: 'Streaming',
};

const toChunks = (source: string, chunkSize: number) => {
  if (chunkSize === 0) return source.match(TOKEN_REGEX) ?? [];

  const characters = Array.from(source);

  return Array.from(
    { length: Math.ceil(characters.length / chunkSize) },
    (_, index) =>
      characters.slice(index * chunkSize, (index + 1) * chunkSize).join('')
  );
};

const snapshotNodes = (
  snap: MarkdownStreamSnapshot | MarkdownSliceParseResult
): readonly Descendant[] => {
  if (!snap.ok) return [];

  return 'slice' in snap ? snap.slice.content : snap.nodes;
};

const emptyAdapter = (): LiveAdapterState => ({
  keys: [],
  nodes: [],
  rowKeys: [],
  stream: null,
});

export default function MarkdownStreamingDemo() {
  const [scenario, setScenario] = useState<Scenario>('columns');
  const [source, setSource] = useState(scenarios.columns);
  // 0 streams model-like tokens; other sizes cut fixed character chunks.
  const [chunkSize, setChunkSize] = useState(0);
  const [delay, setDelay] = useState(40);
  const [preview, setPreview] = useState<PreviewMode>('editable');
  const [position, setPosition] = useState(
    () => toChunks(scenarios.columns, 0).length
  );
  const [status, setStatus] = useState<StreamStatus>('finished');
  const [error, setError] = useState<string | null>(null);
  const [inspectorOpen, setInspectorOpen] = useState(false);
  const streamRef = useRef<Stream | null>(null);
  const liveAdapter = useRef<LiveAdapterState>(emptyAdapter());
  const pausedRef = useRef(false);
  const delayRef = useRef(delay);

  // Opens on the finished brief so the page starts on a real document.
  const editor = useCreateEditor(
    {
      plugins: PreviewKit,
      initialValue: ({ editor: created }) => {
        const oneShot = created.api.markdown.stream();

        oneShot.set(scenarios.columns);
        const blocks = snapshotNodes(oneShot.finish())
          .filter((node): node is PlateElement => ElementApi.isElement(node))
          .map((block) =>
            'listId' in block ? { ...block, listId: 'initial-rollout' } : block
          );

        oneShot.reset();

        return blocks;
      },
    },
    []
  );
  const editorStatic = useCreateEditor({ plugins: BaseEditorKit }, []);
  const [staticDocument, setStaticDocument] = useState<EditorDocumentValue>();
  const latestOutput = useMemo(
    () => ({ document: staticDocument, error, status }),
    [staticDocument, error, status]
  );
  // A static render that falls behind the stream skips to the latest parse.
  // The status and error describe the rendered parse, so they come from the
  // same deferred state. The editable preview edits its editor at once.
  const deferredOutput = useDeferredValue(latestOutput);
  const output = preview === 'static' ? deferredOutput : latestOutput;
  // Rendering reads every block's decorations, so the static output renders
  // only for a new parse, not for chunk arrivals or each parse's urgent pass.
  const staticOutput = useMemo(
    () => (
      <EditorView
        className="h-full overflow-y-auto"
        document={output.document}
        editor={editorStatic}
      />
    ),
    [editorStatic, output.document]
  );

  const chunks = useMemo(
    () => toChunks(source, chunkSize),
    [chunkSize, source]
  );

  useEffect(() => () => cancelStream(streamRef), []);

  const publishSnapshot = (
    snap: MarkdownStreamSnapshot | MarkdownSliceParseResult,
    owner: MarkdownStream,
    mode = preview
  ) => {
    const nodes = snapshotNodes(snap);

    if (mode === 'static') {
      const blocks = nodes.filter((node): node is PlateElement =>
        ElementApi.isElement(node)
      );

      setStaticDocument(blocks.length > 0 ? { children: blocks } : undefined);
    } else {
      liveAdapter.current = applyStreamSnapshot(
        editor,
        liveAdapter.current,
        owner,
        nodes
      );
    }
    setError(snap.ok ? null : (snap.diagnostics[0]?.message ?? null));
  };

  const cancel = () => {
    cancelStream(streamRef);
    pausedRef.current = false;
  };

  const finalize = (stream: Stream, nextStatus: 'finished' | 'stopped') => {
    if (streamRef.current !== stream) return;

    streamRef.current = null;
    pausedRef.current = false;
    stream.controller.abort();
    if (stream.timer) clearTimeout(stream.timer);
    if (stream.markdownStream.source !== stream.draft) {
      stream.markdownStream.set(stream.draft);
    }
    publishSnapshot(stream.markdownStream.finish(), stream.markdownStream);
    stream.markdownStream.reset();
    setStatus(nextStatus);
  };

  const reset = () => {
    cancel();
    editor.update({ history: 'skip' }).value.replace({ children: [] });
    setStaticDocument(undefined);
    liveAdapter.current = emptyAdapter();
    setPosition(0);
    setStatus('idle');
    setError(null);
  };

  const run = async (from: number) => {
    cancel();

    const target = preview === 'static' ? editorStatic : editor;
    const markdownStream = target.api.markdown.stream();
    const initialDraft = chunks.slice(0, from).join('');

    liveAdapter.current = {
      ...liveAdapter.current,
      rowKeys: [],
      stream: null,
    };
    if (initialDraft) {
      markdownStream.set(initialDraft);
    }
    const stream: Stream = {
      controller: new AbortController(),
      draft: initialDraft,
      markdownStream,
      published: false,
      timer: null,
    };
    const { signal } = stream.controller;
    const publishPreview = () => {
      stream.timer = null;
      if (!signal.aborted) {
        publishSnapshot(
          stream.markdownStream.set(stream.draft),
          stream.markdownStream
        );
      }
    };

    streamRef.current = stream;
    setStatus('streaming');
    setError(null);

    for (let index = from; index < chunks.length; index++) {
      if (index > from) await waitForChunk(delayRef.current, signal);
      while (pausedRef.current && !signal.aborted) {
        await waitForChunk(100, signal);
      }
      if (signal.aborted) return;

      stream.draft += chunks[index];
      setPosition(index + 1);
      if (stream.published) {
        stream.timer ??= setTimeout(publishPreview, 32);
      } else {
        stream.published = true;
        publishPreview();
      }
    }

    finalize(stream, 'finished');
  };

  const stop = () => {
    const stream = streamRef.current;

    if (stream) finalize(stream, 'stopped');
  };

  // Renders the first `index` chunks at once; the full list parses strictly.
  const navigate = (index: number, nextChunks = chunks, mode = preview) => {
    if (index < 0 || index > nextChunks.length) return;

    const complete = index === nextChunks.length;
    const target = mode === 'static' ? editorStatic : editor;
    const prefix = nextChunks.slice(0, index).join('');
    const oneShot = target.api.markdown.stream();

    cancel();
    liveAdapter.current = emptyAdapter();
    const snap = complete
      ? (oneShot.set(prefix), oneShot.finish())
      : oneShot.set(prefix);

    publishSnapshot(snap, oneShot, mode);
    oneShot.reset();
    setPosition(index);
    setStatus(complete ? 'finished' : 'idle');
  };

  const showSource = (nextSource: string, nextChunkSize = chunkSize) => {
    const nextChunks = toChunks(nextSource, nextChunkSize);

    setSource(nextSource);
    setChunkSize(nextChunkSize);
    navigate(nextChunks.length, nextChunks);
  };

  const resetForSource = (nextSource: string, nextChunkSize = chunkSize) => {
    setSource(nextSource);
    setChunkSize(nextChunkSize);
    reset();
  };

  const onPlay = () => {
    if (status === 'streaming') {
      pausedRef.current = true;
      setStatus('paused');
    } else if (status === 'paused') {
      pausedRef.current = false;
      setStatus('streaming');
    } else {
      void run(status === 'idle' && position < chunks.length ? position : 0);
    }
  };

  const active = status === 'streaming' || status === 'paused';
  const replay = status === 'finished' || status === 'stopped';
  const play =
    status === 'streaming'
      ? { icon: <PauseIcon />, label: 'Pause', name: 'Pause streaming' }
      : status === 'paused'
        ? { icon: <PlayIcon />, label: 'Resume', name: 'Resume streaming' }
        : {
            icon: <PlayIcon />,
            label: replay ? 'Replay' : 'Stream',
            name: 'Start streaming',
          };

  return (
    <section className="flex h-full flex-col gap-3 overflow-y-auto p-4">
      <div className="overflow-hidden rounded-xl border bg-background shadow-xs">
        <div className="relative flex flex-wrap items-center gap-2 border-b px-3 py-2">
          <NativeSelect
            aria-label="Scenario"
            className="w-52"
            size="sm"
            value={scenario}
            onChange={(e) => {
              const next = e.target.value as Scenario;

              if (next === 'custom') return;

              setScenario(next);
              showSource(scenarios[next]);
            }}
          >
            {Object.entries(scenarioLabels).map(([key, label]) => (
              <NativeSelectOption key={key} value={key}>
                {label}
              </NativeSelectOption>
            ))}
            {scenario === 'custom' && (
              <NativeSelectOption value="custom">
                Custom Markdown
              </NativeSelectOption>
            )}
          </NativeSelect>

          <div className="ms-auto flex items-center gap-2">
            <span
              className="inline-flex items-center gap-1.5 rounded-full border border-border/60 px-2 py-0.5 text-xs text-muted-foreground"
              data-stream-status={output.status}
            >
              <span
                aria-hidden="true"
                className={cn(
                  'size-1.5 rounded-full bg-muted-foreground/50',
                  output.status === 'streaming' && 'animate-pulse bg-primary',
                  output.status === 'finished' && 'bg-emerald-500'
                )}
              />
              {statusLabels[output.status]}
            </span>
            {output.error && (
              <span
                className="max-w-48 truncate text-xs text-destructive"
                data-stream-error=""
                title={output.error}
              >
                {output.error}
              </span>
            )}

            <NativeSelect
              aria-label="Chunk delay"
              size="sm"
              value={delay}
              onChange={(e) => {
                delayRef.current = Number(e.target.value);
                setDelay(delayRef.current);
              }}
            >
              {speeds.map((speed) => (
                <NativeSelectOption key={speed.delay} value={speed.delay}>
                  {speed.label}
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <Button aria-label={play.name} size="sm" onClick={onPlay}>
              {play.icon}
              {play.label}
            </Button>

            <Button
              aria-label="Reset streaming"
              size="icon-sm"
              title="Reset"
              variant="ghost"
              onClick={reset}
            >
              <RotateCcwIcon />
            </Button>

            <Button
              aria-expanded={inspectorOpen}
              size="sm"
              variant={inspectorOpen ? 'secondary' : 'ghost'}
              onClick={() => setInspectorOpen((open) => !open)}
            >
              <Code2Icon />
              Inspect
            </Button>
          </div>

          {active && (
            <div
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 h-0.5 translate-y-px bg-border/40"
            >
              <div
                className="h-full bg-primary transition-[width] duration-150"
                style={{
                  width: `${(position / (chunks.length || 1)) * 100}%`,
                }}
              />
            </div>
          )}
        </div>

        {preview === 'static' ? (
          <div className="h-[600px]" data-stream-output="">
            {staticOutput}
          </div>
        ) : (
          <div data-stream-output="">
            <EditorRoot editor={editor}>
              <EditorFrame className="h-[600px]">
                <EditorContainer>
                  <Editor
                    variant="demo"
                    className="pt-8 pb-24"
                    placeholder="Press Stream to generate a response"
                    spellCheck={false}
                  />
                </EditorContainer>
              </EditorFrame>
            </EditorRoot>
          </div>
        )}
      </div>

      <Collapsible open={inspectorOpen} onOpenChange={setInspectorOpen}>
        <CollapsibleContent className="rounded-xl border bg-background p-3 shadow-xs">
          <div className="mb-3 flex flex-wrap items-center gap-2">
            <NativeSelect
              aria-label="Preview"
              size="sm"
              value={preview}
              onChange={(e) => {
                const mode =
                  e.target.value === 'static' ? 'static' : 'editable';

                setPreview(mode);
                if (status === 'finished') {
                  navigate(chunks.length, chunks, mode);
                } else {
                  reset();
                }
              }}
            >
              <NativeSelectOption value="editable">Editable</NativeSelectOption>
              <NativeSelectOption value="static">Static</NativeSelectOption>
            </NativeSelect>

            <NativeSelect
              aria-label="Chunk size"
              size="sm"
              value={chunkSize}
              onChange={(e) => resetForSource(source, Number(e.target.value))}
            >
              <NativeSelectOption value={0}>Recorded tokens</NativeSelectOption>
              {[16, 64, 256].map((size) => (
                <NativeSelectOption key={size} value={size}>
                  {size} characters
                </NativeSelectOption>
              ))}
            </NativeSelect>

            <div className="flex items-center gap-1">
              <Button
                aria-label="Previous chunk"
                size="icon-sm"
                variant="outline"
                onClick={() => navigate(position - 1)}
              >
                <ChevronFirstIcon />
              </Button>
              <Button
                aria-label="Stop streaming"
                disabled={!active}
                size="icon-sm"
                variant="outline"
                onClick={stop}
              >
                <SquareIcon />
              </Button>
              <Button
                aria-label="Next chunk"
                size="icon-sm"
                variant="outline"
                onClick={() => navigate(position + 1)}
              >
                <ChevronLastIcon />
              </Button>
            </div>

            <span className="ms-auto text-xs text-muted-foreground tabular-nums">
              Chunks ({position}/{chunks.length})
            </span>
          </div>

          <Tabs defaultValue="source">
            <TabsList>
              <TabsTrigger value="source">Source</TabsTrigger>
              <TabsTrigger value="tokens">Token stream</TabsTrigger>
            </TabsList>
            <TabsContent className="mt-2" value="source">
              <textarea
                aria-label="Markdown source"
                className="h-[260px] w-full resize-y rounded-lg border bg-muted/30 p-3 font-mono text-xs leading-relaxed outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                spellCheck={false}
                value={source}
                onChange={(e) => {
                  setScenario('custom');
                  resetForSource(e.target.value);
                }}
              />
            </TabsContent>
            <TabsContent className="mt-2" value="tokens">
              <Tokens
                activeIndex={position}
                aria-label="Tokens"
                chunkClick={navigate}
                chunks={splitChunksByLinebreak(chunks)}
              />
            </TabsContent>
          </Tabs>
        </CollapsibleContent>
      </Collapsible>
    </section>
  );
}

function sameElementProps(a: PlateElement, b: PlateElement): boolean {
  const aKeys = Object.keys(a);
  const bKeys = Object.keys(b);

  if (aKeys.length !== bKeys.length) return false;

  for (const key of aKeys) {
    if (key === 'children') continue;
    if (
      (a as Record<string, unknown>)[key] !==
      (b as Record<string, unknown>)[key]
    ) {
      return false;
    }
  }

  return true;
}

// Reconcile from frozen === object identity on committed blocks and table rows,
// verifying anchored NodeKeys so concurrent edits never mutate the wrong block.
function applyStreamSnapshot(
  editor: PlateEditor,
  prev: LiveAdapterState,
  owner: MarkdownStream,
  nodes: readonly Descendant[]
): LiveAdapterState {
  const currentChildren = editor.read.children();
  let start = 0;

  if (prev.stream === owner) {
    while (
      start < nodes.length &&
      start < currentChildren.length &&
      prev.nodes[start] === nodes[start] &&
      editor.key(currentChildren[start]) === prev.keys[start]
    ) {
      start += 1;
    }
  }

  if (start === nodes.length && start === currentChildren.length) {
    return { keys: prev.keys, nodes, rowKeys: prev.rowKeys, stream: owner };
  }

  let updatedTableInPlace = false;

  if (
    prev.stream === owner &&
    start === nodes.length - 1 &&
    currentChildren.length === nodes.length &&
    currentChildren.length === prev.keys.length &&
    editor.key(currentChildren[start]) === prev.keys[start]
  ) {
    const prevBlock = prev.nodes[start];
    const nextBlock = nodes[start];
    const currentBlock = currentChildren[start];

    if (
      ElementApi.isElement(prevBlock) &&
      ElementApi.isElement(nextBlock) &&
      ElementApi.isElement(currentBlock) &&
      sameElementProps(prevBlock, nextBlock) &&
      currentBlock.type === nextBlock.type &&
      currentBlock.children.length === prev.rowKeys.length &&
      prev.rowKeys.every(
        (key, index) => editor.key(currentBlock.children[index]) === key
      )
    ) {
      let rowStart = 0;

      while (
        rowStart < nextBlock.children.length &&
        rowStart < prevBlock.children.length &&
        prevBlock.children[rowStart] === nextBlock.children[rowStart]
      ) {
        rowStart += 1;
      }

      if (rowStart > 0) {
        updatedTableInPlace = true;
        if (
          rowStart < currentBlock.children.length ||
          nextBlock.children.length > rowStart
        ) {
          editor.update({ history: 'skip' }, (tx) => {
            tx.nodes.replaceChildren(nextBlock.children.slice(rowStart), {
              at: [start],
              index: rowStart,
            });
          });
        }
      }
    }
  }

  if (!updatedTableInPlace) {
    if (start === 0) {
      editor.update({ history: 'skip' }).value.replace({ children: nodes });
    } else {
      editor.update({ history: 'skip' }, (tx) => {
        tx.nodes.replaceChildren(nodes.slice(start), { at: [], index: start });
      });
    }
  }

  const nextChildren = editor.read.children();
  const lastChild = nextChildren.at(-1);

  return {
    keys: nextChildren.map((child) => editor.key(child)),
    nodes,
    rowKeys: ElementApi.isElement(lastChild)
      ? lastChild.children.map((row) => editor.key(row))
      : [],
    stream: owner,
  };
}

function cancelStream(streamRef: { current: Stream | null }) {
  const stream = streamRef.current;

  streamRef.current = null;
  if (!stream) return;
  stream.controller.abort();
  stream.markdownStream.reset();
  if (stream.timer) clearTimeout(stream.timer);
}

function waitForChunk(delay: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) {
      resolve();
      return;
    }
    const timeout = setTimeout(done, delay);
    function done() {
      clearTimeout(timeout);
      signal.removeEventListener('abort', done);
      resolve();
    }
    signal.addEventListener('abort', done, { once: true });
  });
}

type TChunks = {
  chunks: Array<{
    index: number;
    text: string;
  }>;
};

function splitChunksByLinebreak(chunks: readonly string[]) {
  const result: TChunks[] = [];
  let current: Array<{ index: number; text: string }> = [];

  for (let i = 0; i < chunks.length; i++) {
    const chunk = chunks[i];
    current.push({ index: i, text: chunk });

    if (TRAILING_NEWLINES_REGEX.test(chunk)) {
      result.push({ chunks: [...current] });
      current = [];
    }
  }

  if (current.length > 0) {
    result.push({ chunks: [...current] });
  }

  return result;
}

const Tokens = ({
  activeIndex,
  chunkClick,
  chunks,
  ...props
}: {
  activeIndex: number;
  chunks: TChunks[];
  chunkClick?: (index: number) => void;
} & HTMLAttributes<HTMLDivElement>) => (
  <div
    className="h-[260px] overflow-y-auto rounded-lg border bg-muted/30 p-2 font-mono text-xs"
    {...props}
  >
    {chunks.map((chunk) => (
      <div
        key={chunk.chunks[0]?.index ?? 'empty'}
        className="flex flex-wrap gap-1 py-0.5"
      >
        {chunk.chunks.map((c) => {
          const lineBreak = c.text.replaceAll('\n', '⤶');
          const space = lineBreak.replaceAll(' ', '␣');

          return (
            <button
              key={c.index}
              className={cn(
                'rounded-md border border-transparent bg-muted px-1.5 py-0.5 text-muted-foreground transition-colors hover:border-border hover:text-foreground',
                c.index < activeIndex &&
                  'border-primary/30 bg-primary/15 text-primary'
              )}
              onClick={() => chunkClick?.(c.index + 1)}
              type="button"
            >
              {space}
            </button>
          );
        })}
      </div>
    ))}
  </div>
);
