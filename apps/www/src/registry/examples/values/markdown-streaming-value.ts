import {
  type DocumentJSON,
  type Editor as PlateEditor,
  type ElementNode,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  point,
  replace,
  rootsReplace,
  valueOf,
  widthOf,
} from 'platejs';
import type {
  MarkdownSliceParseResult,
  MarkdownStream,
  MarkdownStreamSnapshot,
} from 'platejs/markdown';
import {
  useDeferredValue,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

// Model-like tokens: short word pieces, numbers and single symbols, each with
// its trailing whitespace, so tags such as <columnGroup> arrive in pieces.
const TOKEN_REGEX = /[A-Za-z]{1,6}\s*|\d{1,3}\s*|[^\sA-Za-z\d]\s*|\s+/g;
const TRAILING_NEWLINES_REGEX = /(\n+)$/;

export const scenarios = {
  columns: [
    '## Q3 Northstar Launch Brief',
    '',
    'Northstar Analytics Q3 rolls out self-serve cohort funnels and real-time billing alerts across every workspace plan.',
    '',
    '<columnGroup>',
    '  <column>',
    '    **Growth & conversion**',
    '',
    '    Trial signups rose 28% after onboarding dropped to two steps. Mid-market upgrades run 2.4x faster.',
    '  </column>',
    '  <column>',
    '    **Retention & scale**',
    '',
    '    Weekly active teams held 91% retention across the 60-day beta. Alerts land in under 5 seconds.',
    '  </column>',
    '</columnGroup>',
    '',
    '### Rollout',
    '',
    '1. Enable cohort funnels for all Business plans on Monday.',
    '2. Monitor alert delivery latency and support volume through Friday.',
    '3. Open general availability and publish the customer webinar replay.',
    '',
    '**Next step:** sign off on billing copy.',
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

export const scenarioOptions = [
  ['columns', 'Product launch brief'],
  ['table', 'Cloud regions'],
  ['code', 'Webhook handler'],
  ['lists', 'Launch checklist'],
] as const;

export const speedOptions = [
  [10, 'Fast'],
  [40, 'Normal'],
  [120, 'Slow'],
] as const;

// 0 streams model-like tokens; other sizes cut fixed character chunks.
export const chunkSizeOptions = [
  [0, 'Recorded tokens'],
  [16, '16 characters'],
  [64, '64 characters'],
  [256, '256 characters'],
] as const;

export const previewOptions = [
  ['editable', 'Editable'],
  ['static', 'Static'],
] as const;

export type Scenario = keyof typeof scenarios | 'custom';
export type StreamStatus =
  | 'finished'
  | 'idle'
  | 'paused'
  | 'stopped'
  | 'streaming';
export type PreviewMode = 'editable' | 'static';

export const statusLabels: Record<StreamStatus, string> = {
  finished: 'Complete',
  idle: 'Ready',
  paused: 'Paused',
  stopped: 'Stopped',
  streaming: 'Streaming',
};

type Stream = {
  controller: AbortController;
  draft: string;
  markdownStream: MarkdownStream;
  published: boolean;
  timer: ReturnType<typeof setTimeout> | null;
};

type LiveAdapterState = {
  keys: NodeKey[];
  nodes: readonly NodeJSON[];
  rowKeys: NodeKey[];
  stream: MarkdownStream | null;
};

export const toChunks = (source: string, chunkSize: number) => {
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
): readonly NodeJSON[] => {
  if (!snap.ok) return [];

  return 'slice' in snap ? snap.slice.content : snap.nodes;
};

const toBlocks = (nodes: readonly NodeJSON[]) =>
  nodes.filter((node): node is ElementNode => isElementNode(node));

const emptyAdapter = (): LiveAdapterState => ({
  keys: [],
  nodes: [],
  rowKeys: [],
  stream: null,
});

/** Parses the finished launch brief so the page opens on a real document. */
export const initialBrief = (oneShot: MarkdownStream) => {
  oneShot.set(scenarios.columns);
  const blocks = toBlocks(snapshotNodes(oneShot.finish())).map((block) =>
    'listId' in block ? { ...block, listId: 'initial-rollout' } : block
  );

  oneShot.reset();

  return blocks;
};

/**
 * Streams the chosen Markdown into an editable editor or a static document.
 * `openStream` returns a fresh Markdown stream for the requested preview.
 */
export function useMarkdownStreamPlayer({
  editor,
  openStream,
}: {
  editor: PlateEditor;
  openStream: (mode: PreviewMode) => MarkdownStream;
}) {
  const [scenario, setScenario] = useState<Scenario>('columns');
  const [source, setSource] = useState(scenarios.columns);
  const [chunkSize, setChunkSize] = useState(0);
  const [delay, setDelay] = useState(40);
  const [preview, setPreview] = useState<PreviewMode>('editable');
  const [position, setPosition] = useState(
    () => toChunks(scenarios.columns, 0).length
  );
  const [status, setStatus] = useState<StreamStatus>('finished');
  const [error, setError] = useState<string | null>(null);
  const [staticDocument, setStaticDocument] = useState<DocumentJSON>();
  const streamRef = useRef<Stream | null>(null);
  const liveAdapter = useRef<LiveAdapterState>(emptyAdapter());
  const pausedRef = useRef(false);
  const delayRef = useRef(delay);
  const latestOutput = useMemo(
    () => ({ document: staticDocument, error, status }),
    [staticDocument, error, status]
  );
  // A static render that falls behind the stream skips to the latest parse.
  // The status and error describe the rendered parse, so they come from the
  // same deferred state. The editable preview edits its editor at once.
  const deferredOutput = useDeferredValue(latestOutput);
  const output = preview === 'static' ? deferredOutput : latestOutput;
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
      const blocks = toBlocks(nodes);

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
    editor.update(
      (tx) => {
        rootsReplace(tx, undefined, []);
      },
      { save: false }
    );
    setStaticDocument(undefined);
    liveAdapter.current = emptyAdapter();
    setPosition(0);
    setStatus('idle');
    setError(null);
  };

  const run = async (from: number) => {
    cancel();

    const markdownStream = openStream(preview);
    const initialDraft = chunks.slice(0, from).join('');

    liveAdapter.current = { ...liveAdapter.current, rowKeys: [], stream: null };
    if (initialDraft) markdownStream.set(initialDraft);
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

  // Renders the first `index` chunks at once; the full list parses strictly.
  const navigate = (index: number, nextChunks = chunks, mode = preview) => {
    if (index < 0 || index > nextChunks.length) return;

    const complete = index === nextChunks.length;
    const prefix = nextChunks.slice(0, index).join('');
    const oneShot = openStream(mode);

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

  const resetForSource = (nextSource: string, nextChunkSize = chunkSize) => {
    setSource(nextSource);
    setChunkSize(nextChunkSize);
    reset();
  };

  return {
    chunks,
    chunkSize,
    delay,
    navigate,
    output,
    position,
    preview,
    reset,
    scenario,
    scenarioOptions:
      scenario === 'custom'
        ? [...scenarioOptions, ['custom', 'Custom Markdown'] as const]
        : scenarioOptions,
    source,
    status,
    editSource: (nextSource: string) => {
      setScenario('custom');
      resetForSource(nextSource);
    },
    selectChunkSize: (size: string) => resetForSource(source, Number(size)),
    selectDelay: (next: string) => {
      delayRef.current = Number(next);
      setDelay(delayRef.current);
    },
    selectPreview: (next: string) => {
      const mode = next === 'static' ? 'static' : 'editable';

      setPreview(mode);
      if (status === 'finished') navigate(chunks.length, chunks, mode);
      else reset();
    },
    selectScenario: (next: string) => {
      if (!isPreset(next)) return;

      const nextChunks = toChunks(scenarios[next], chunkSize);

      setScenario(next);
      setSource(scenarios[next]);
      navigate(nextChunks.length, nextChunks);
    },
    stop: () => {
      if (streamRef.current) finalize(streamRef.current, 'stopped');
    },
    togglePlay: () => {
      if (status === 'streaming') {
        pausedRef.current = true;
        setStatus('paused');
      } else if (status === 'paused') {
        pausedRef.current = false;
        setStatus('streaming');
      } else {
        void run(status === 'idle' && position < chunks.length ? position : 0);
      }
    },
  };
}

// How far from the bottom the reader may sit and still count as following.
const FOLLOW_SLACK = 40;
const SCROLLBAR_HIT_PX = 20;

const distanceToBottom = (scroller: HTMLElement) =>
  scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight;

const isScrollUpKey = (event: KeyboardEvent) =>
  event.key === 'ArrowUp' ||
  event.key === 'PageUp' ||
  event.key === 'Home' ||
  (event.key === ' ' && event.shiftKey);

const isScrollbarHit = (scroller: HTMLElement, event: MouseEvent) => {
  if (event.target !== scroller) return false;

  const rect = scroller.getBoundingClientRect();
  const scrollbarWidth = Math.max(
    scroller.offsetWidth - scroller.clientWidth,
    SCROLLBAR_HIT_PX
  );

  return getComputedStyle(scroller).direction === 'rtl'
    ? event.clientX <= rect.left + scrollbarWidth
    : event.clientX >= rect.right - scrollbarWidth;
};

// The editable preview scrolls its outer container (its inner `[data-editor]`
// computes `overflow-y: auto` from `overflow-x: hidden` without overflowing)
// and the static preview scrolls its root, so prefer the outermost scrollable
// box when nothing overflows yet.
const findScroller = (output: HTMLElement) => {
  let fallback: HTMLElement | null = null;

  for (
    let element = output.querySelector<HTMLElement>('[data-editor="true"]');
    element && element !== output;
    element = element.parentElement
  ) {
    const { overflowY } = getComputedStyle(element);

    if (overflowY !== 'auto' && overflowY !== 'scroll') continue;
    if (element.scrollHeight > element.clientHeight) return element;
    fallback = element;
  }

  return fallback;
};

// Live text runs may share one host without a per-text path, so the last
// non-empty text is found from the last block backward instead of by path.
const findLastText = (root: Element) => {
  for (
    let block = root.lastElementChild;
    block;
    block = block.previousElementSibling
  ) {
    const texts = block.querySelectorAll('[data-editor-node="text"]');

    for (let index = texts.length - 1; index >= 0; index--) {
      const text = texts[index];

      if (
        !text.closest('[data-editor-spacer]') &&
        text.textContent?.replaceAll(/[\u200B\uFEFF]/g, '')
      ) {
        return text;
      }
    }
  }

  return null;
};

const hasText = (element: Element) =>
  Boolean(element.textContent?.replaceAll(/[\u200B\uFEFF]/g, '').trim());

/**
 * Keeps a streaming preview at its end until the reader scrolls away. Marks
 * the last text with `data-editor-streaming-end` while streaming, and columns
 * still waiting for text with `data-stream-empty` while active.
 * `away` says the reader sits above the end, and `scrollToEnd` re-pins.
 */
export function useStreamFollow(status: StreamStatus) {
  const outputRef = useRef<HTMLDivElement>(null);
  const [away, setAway] = useState(false);
  // Our own writes fire scroll events too; `writtenTop` tells them apart.
  const follow = useRef<{
    lastTop: number;
    pinned: boolean;
    scroller: HTMLElement | null;
    writtenTop: number;
  }>({ lastTop: 0, pinned: true, scroller: null, writtenTop: 0 });
  const previousStatus = useRef(status);
  const streaming = status === 'streaming';
  const active = streaming || status === 'paused';

  // A layout effect, so the marker is gone before a finished preview paints.
  useLayoutEffect(() => {
    const output = outputRef.current;
    const state = follow.current;
    if (!output) return undefined;

    const win = output.ownerDocument.defaultView;
    let marked: Element | null = null;
    let touchY: number | null = null;
    let touchScrolledUp = false;
    let scrollbarDragging = false;
    let keyScrollUp = false;

    const isUserScrollActive = () => scrollbarDragging || keyScrollUp;
    const followTargetTop = (scroller: HTMLElement) => {
      const maxTop = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (!streaming || !marked) return maxTop;

      const scrollerRect = scroller.getBoundingClientRect();
      const cursorBottom =
        marked.getBoundingClientRect().bottom -
        scrollerRect.top +
        scroller.scrollTop;

      return Math.max(
        0,
        Math.min(maxTop, Math.ceil(cursorBottom + 24 - scroller.clientHeight))
      );
    };
    const distanceFromTarget = (scroller: HTMLElement) =>
      streaming
        ? Math.max(0, followTargetTop(scroller) - scroller.scrollTop)
        : distanceToBottom(scroller);
    const scrollToBottom = (scroller: HTMLElement) => {
      scroller.scrollTop = followTargetTop(scroller);
      state.writtenTop = scroller.scrollTop;
      state.lastTop = state.writtenTop;
    };
    const resolve = () => {
      const scroller = findScroller(output);

      if (scroller !== state.scroller) {
        state.scroller = scroller;
        state.writtenTop = scroller?.scrollTop ?? 0;
        state.lastTop = state.writtenTop;
      }

      return scroller;
    };
    const sync = () => {
      const scroller = resolve();

      if (streaming) {
        const root = output.querySelector('[data-editor="true"]');
        const last = root ? findLastText(root) : null;

        if (last !== marked) {
          marked?.removeAttribute('data-editor-streaming-end');
        }
        last?.setAttribute('data-editor-streaming-end', '');
        marked = last;
      }
      if (active) {
        for (const column of output.querySelectorAll('[data-slot="column"]')) {
          column.toggleAttribute('data-stream-empty', !hasText(column));
        }
      }
      if (!scroller) return;
      if (streaming && state.pinned) {
        // A reader scroll whose event has not arrived yet still wins, while
        // layout-induced scroll clamps during block replacement stay pinned.
        if (
          isUserScrollActive() &&
          scroller.scrollTop !== state.writtenTop &&
          distanceFromTarget(scroller) > FOLLOW_SLACK
        ) {
          state.pinned = false;
        } else {
          scrollToBottom(scroller);
        }
      }
      setAway(distanceFromTarget(scroller) > FOLLOW_SLACK);
    };
    const repin = () => {
      const scroller = resolve();
      if (!scroller) return;

      state.pinned = distanceFromTarget(scroller) <= FOLLOW_SLACK;
      setAway(!state.pinned);
    };
    const onScroll = (event: Event) => {
      const scroller = resolve();
      if (!scroller || event.target !== scroller) return;

      const top = scroller.scrollTop;
      const prevTop = state.lastTop;
      const distance = distanceFromTarget(scroller);

      state.lastTop = top;
      if (!streaming) {
        state.pinned = distance <= FOLLOW_SLACK;
        setAway(!state.pinned);
        return;
      }
      if (!state.pinned) {
        if (distance <= FOLLOW_SLACK && top > prevTop) {
          state.pinned = true;
          state.writtenTop = top;
          setAway(false);
        } else {
          setAway(distance > FOLLOW_SLACK);
        }
        return;
      }
      if (top === state.writtenTop) return;

      if (isUserScrollActive()) {
        if (distance > FOLLOW_SLACK || top < prevTop) {
          state.pinned = false;
          setAway(distance > FOLLOW_SLACK);
        }
      } else if (distance > FOLLOW_SLACK) {
        scrollToBottom(scroller);
        setAway(false);
      }
    };
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) state.pinned = false;
    };
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches[0]?.clientY ?? null;
      touchScrolledUp = false;
    };
    const onTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY ?? null;

      if (touchY === null || nextY === null || nextY >= touchY) {
        touchScrolledUp = true;
        state.pinned = false;
      } else {
        touchScrolledUp = false;
      }
      touchY = nextY;
    };
    const onTouchEnd = () => {
      touchY = null;
      if (!touchScrolledUp) repin();
    };
    const onMouseDown = (event: MouseEvent) => {
      const scroller = resolve();

      if (scroller && isScrollbarHit(scroller, event)) {
        scrollbarDragging = true;
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (isScrollUpKey(event)) keyScrollUp = true;
    };
    const clearKeyScroll = () => {
      keyScrollUp = false;
    };
    const clearUserScroll = () => {
      scrollbarDragging = false;
      keyScrollUp = false;
    };
    // Resuming a pause keeps the reader where they scrolled to.
    if (streaming && previousStatus.current !== 'paused') {
      state.pinned = true;
      state.writtenTop = resolve()?.scrollTop ?? 0;
      state.lastTop = state.writtenTop;
    }
    previousStatus.current = status;

    const observer = new MutationObserver(sync);

    observer.observe(output, {
      characterData: true,
      childList: true,
      subtree: true,
    });
    sync();
    // Scroll events do not bubble, so the output listens in the capture phase.
    output.addEventListener('scroll', onScroll, {
      capture: true,
      passive: true,
    });
    output.addEventListener('wheel', onWheel, { passive: true });
    output.addEventListener('touchstart', onTouchStart, { passive: true });
    output.addEventListener('touchmove', onTouchMove, { passive: true });
    output.addEventListener('touchend', onTouchEnd, { passive: true });
    output.addEventListener('touchcancel', onTouchEnd, { passive: true });
    output.addEventListener('mousedown', onMouseDown, { passive: true });
    output.addEventListener('keydown', onKeyDown, { passive: true });
    output.addEventListener('keyup', clearKeyScroll, { passive: true });
    win?.addEventListener('mouseup', clearUserScroll, { passive: true });
    win?.addEventListener('blur', clearUserScroll, { passive: true });

    return () => {
      observer.disconnect();
      marked?.removeAttribute('data-editor-streaming-end');
      for (const column of output.querySelectorAll('[data-stream-empty]')) {
        column.removeAttribute('data-stream-empty');
      }
      output.removeEventListener('scroll', onScroll, { capture: true });
      output.removeEventListener('wheel', onWheel);
      output.removeEventListener('touchstart', onTouchStart);
      output.removeEventListener('touchmove', onTouchMove);
      output.removeEventListener('touchend', onTouchEnd);
      output.removeEventListener('touchcancel', onTouchEnd);
      output.removeEventListener('mousedown', onMouseDown);
      output.removeEventListener('keydown', onKeyDown);
      output.removeEventListener('keyup', clearKeyScroll);
      win?.removeEventListener('mouseup', clearUserScroll);
      win?.removeEventListener('blur', clearUserScroll);
    };
  }, [active, status, streaming]);

  return {
    away,
    outputRef,
    scrollToEnd: () => {
      const state = follow.current;
      const { scroller } = state;
      if (!scroller) return;

      scroller.scrollTop = scroller.scrollHeight;
      state.writtenTop = scroller.scrollTop;
      state.lastTop = state.writtenTop;
      state.pinned = true;
      setAway(false);
    },
  };
}

const isPreset = (value: string): value is keyof typeof scenarios =>
  value in scenarios;

function sameElementProps(a: ElementNode, b: ElementNode): boolean {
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

function childKeysOf(
  editor: PlateEditor,
  nodes: readonly NodeJSON[],
  startOffset: number,
  depth: number
): NodeKey[] {
  const keys: NodeKey[] = [];
  let pos = startOffset;

  for (const child of nodes) {
    const entry = editor.doc.resolve(point(pos + 1))[depth];
    if (entry) keys.push(entry.key);
    pos += widthOf(editor.state, child);
  }

  return keys;
}

// Reconcile from frozen === object identity on committed blocks and table rows,
// verifying anchored NodeKeys so concurrent edits never mutate the wrong block.
function applyStreamSnapshot(
  editor: PlateEditor,
  prev: LiveAdapterState,
  owner: MarkdownStream,
  nodes: readonly NodeJSON[]
): LiveAdapterState {
  const currentChildren = valueOf(editor).children;
  const currentKeys = childKeysOf(editor, currentChildren, 0, 0);
  let start = 0;

  if (prev.stream === owner) {
    while (
      start < nodes.length &&
      start < currentChildren.length &&
      prev.nodes[start] === nodes[start] &&
      currentKeys[start] === prev.keys[start]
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
    currentKeys[start] === prev.keys[start]
  ) {
    const prevBlock = prev.nodes[start];
    const nextBlock = nodes[start];
    const currentBlock = currentChildren[start];
    let blockStart = 0;
    for (let i = 0; i < start; i += 1) {
      blockStart += widthOf(editor.state, currentChildren[i]);
    }
    const currentRowKeys = isElementNode(currentBlock)
      ? childKeysOf(editor, currentBlock.children, blockStart + 1, 1)
      : [];

    if (
      isElementNode(prevBlock) &&
      isElementNode(nextBlock) &&
      isElementNode(currentBlock) &&
      sameElementProps(prevBlock, nextBlock) &&
      currentBlock.type === nextBlock.type &&
      currentBlock.children.length === prev.rowKeys.length &&
      prev.rowKeys.every((key, index) => currentRowKeys[index] === key)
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
          let rowOffset = blockStart + 1;
          for (let i = 0; i < rowStart; i += 1) {
            rowOffset += widthOf(editor.state, currentBlock.children[i]);
          }
          const blockEnd = blockStart + widthOf(editor.state, currentBlock) - 1;
          editor.update(
            (tx) => {
              replace(
                tx,
                rowOffset,
                blockEnd,
                undefined,
                nextBlock.children.slice(rowStart)
              );
            },
            { save: false }
          );
        }
      }
    }
  }

  if (!updatedTableInPlace) {
    if (start === 0) {
      editor.update(
        (tx) => {
          rootsReplace(tx, undefined, nodes);
        },
        { save: false }
      );
    } else {
      let startPos = 0;
      for (let i = 0; i < start; i += 1) {
        startPos += widthOf(editor.state, currentChildren[i]);
      }
      editor.update(
        (tx) => {
          replace(
            tx,
            startPos,
            tx.state.doc.size(),
            undefined,
            nodes.slice(start)
          );
        },
        { save: false }
      );
    }
  }

  const nextChildren = valueOf(editor).children;
  const nextKeys = childKeysOf(editor, nextChildren, 0, 0);
  const lastChild = nextChildren.at(-1);
  let lastBlockStart = 0;
  for (let i = 0; i < nextChildren.length - 1; i += 1) {
    lastBlockStart += widthOf(editor.state, nextChildren[i]);
  }

  return {
    keys: nextKeys,
    nodes,
    rowKeys: isElementNode(lastChild)
      ? childKeysOf(editor, lastChild.children, lastBlockStart + 1, 1)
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

type TokenRow = Array<{ index: number; text: string }>;

/** Groups chunk indexes into rows that end at each streamed line break. */
export function splitChunksByLinebreak(chunks: readonly string[]) {
  const rows: TokenRow[] = [];
  let current: TokenRow = [];

  chunks.forEach((text, index) => {
    current.push({ index, text });
    if (TRAILING_NEWLINES_REGEX.test(text)) {
      rows.push(current);
      current = [];
    }
  });
  if (current.length > 0) rows.push(current);

  return rows;
}

export type MarkdownStreamPlayer = ReturnType<typeof useMarkdownStreamPlayer>;
