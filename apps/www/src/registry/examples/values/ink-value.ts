import type { InitialValue, Value } from 'platejs';
import type { SavedComments } from 'platejs/comments';
import { CommentsPlugin } from 'platejs/comments/react';
import type { InkAnchoredSample } from 'platejs/ink/react';
import { InkPlugin } from 'platejs/ink/react';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { aiUser } from '@/registry/components/editor/use-chat';

export const VALUE_KEY = 'ink-demo-value';

export const USERS = {
  alice: { id: 'alice', name: 'Alice' },
  [aiUser.id]: aiUser,
};

export const EDITORIAL_PEN = {
  brush: { color: '#d55e00', opacity: 1, size: 2.5 },
  type: 'draw',
} as const;

const EDITORIAL_HIGHLIGHTER = {
  color: '#f59e0b',
  opacity: 0.35,
  size: 14,
} as const;

const EDITORIAL_CIRCLE_PEN = {
  color: '#009e73',
  opacity: 1,
  size: 2.5,
} as const;

export type SavedInkDemoState = {
  comments: SavedComments;
  document: InitialValue;
};

const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });

export const INITIAL_INK_DEMO_STATE: SavedInkDemoState = {
  comments: { anchors: {}, threads: [] },
  document: [
    {
      ...para('Afternoon light on Piazza Lazzarini'),
      level: 2,
      type: 'heading',
    },
    para(
      'Architectural Dispatch · Teatro Rossini, Pesaro · Mei Tanaka · Draft 3'
    ),
    para(
      'By four in the afternoon the sun clears the rooftops and lands square on the ochre facade of Teatro Rossini. The side street stays in shadow, so the theater seems to glow from inside, a stage lit before the curtain rises.'
    ),
    {
      children: [
        { text: '' },
        {
          children: [{ text: '' }],
          label: 'Dana Ortiz',
          ref: 'dana',
          type: 'mention',
        },
        {
          text: ' wants the opener tightened before layout locks on Friday. The second sentence still sounds like the tourist office, and the arcade detail belongs higher up.',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: '' }],
      type: 'image',
      url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=600&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
      width: '58%',
    },
    para(
      'Photo desk: keep the shadowed side-street walls in the crop. They frame the bright facade, and without them the light flattens into a postcard.'
    ),
  ] as Value,
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isBlockNode = (value: unknown): value is Value[number] =>
  isPlainRecord(value) &&
  typeof value.type === 'string' &&
  Array.isArray(value.children);

const sanitizeSavedDocument = (value: unknown): InitialValue | null => {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(isBlockNode) ? value : null;
  }
  if (!isPlainRecord(value) || !Array.isArray(value.children)) return null;
  if (value.children.length === 0 || !value.children.every(isBlockNode)) {
    return null;
  }
  if (value.records === undefined) return value as InitialValue;
  if (!isPlainRecord(value.records)) return null;
  if (!('ink-gone' in value.records)) return value as InitialValue;

  const { 'ink-gone': _dropped, ...records } = value.records;

  return { ...value, records } as InitialValue;
};

/** Raw saved draft, stable across renders for `useSyncExternalStore`. */
export const readSavedInkDemo = () => localStorage.getItem(VALUE_KEY);

export const parseSavedInkDemo = (raw: string | null): SavedInkDemoState => {
  try {
    const saved = JSON.parse(raw ?? '{}') as Partial<SavedInkDemoState> | null;
    const { comments, document } = saved ?? {};
    const safeDocument = sanitizeSavedDocument(document);

    return safeDocument &&
      Array.isArray(comments?.threads) &&
      isPlainRecord(comments.anchors)
      ? { comments, document: safeDocument }
      : INITIAL_INK_DEMO_STATE;
  } catch {
    return INITIAL_INK_DEMO_STATE;
  }
};

export const saveInkDemo = (state: SavedInkDemoState) =>
  localStorage.setItem(VALUE_KEY, JSON.stringify(state));

export const clearSavedInkDemo = () => localStorage.removeItem(VALUE_KEY);

export const persistInkDemo = (editor: Editor) => {
  const { api } = editor.plugin(CommentsPlugin);

  saveInkDemo({
    comments: { anchors: api.anchors(), threads: api.getThreads() },
    document: editor.read.value(),
  });
};

export const subscribeInkDemo = (editor: Editor) => {
  const { api } = editor.plugin(CommentsPlugin);
  const save = () => persistInkDemo(editor);
  const stops = [api.subscribeThreads(save), api.subscribeAnchors(save)];

  return () => stops.forEach((stop) => stop());
};

export const resolveSavedInkDemo = (
  candidate: SavedInkDemoState,
  validate: (state: SavedInkDemoState) => { destroy: () => void }
): SavedInkDemoState => {
  if (candidate === INITIAL_INK_DEMO_STATE) return candidate;

  let probe: { destroy: () => void } | null = null;

  try {
    probe = validate(candidate);

    return candidate;
  } catch {
    clearSavedInkDemo();

    return INITIAL_INK_DEMO_STATE;
  } finally {
    probe?.destroy();
  }
};

export const scheduleInkDemoSeed = (editor: Editor, onSeeded?: () => void) => {
  let cancelled = false;
  let rafId = 0;
  let attempts = 0;

  const trySeed = () => {
    if (cancelled) return;
    if (seedInkDemoMarkup(editor)) {
      onSeeded?.();

      return;
    }
    if (attempts >= 10) return;
    attempts += 1;
    rafId = requestAnimationFrame(trySeed);
  };

  rafId = requestAnimationFrame(trySeed);

  return () => {
    cancelled = true;
    cancelAnimationFrame(rafId);
  };
};

const ovalSamples = (): InkAnchoredSample[] =>
  Array.from({ length: 48 }, (_, index) => {
    const t = index / 47;
    const angle = -Math.PI * 0.78 + t * Math.PI * 2.1;
    const wobX = Math.sin(angle * 4) * 0.015;
    const wobY = Math.cos(angle * 3) * 0.05;

    return [
      0.5 + (0.55 + wobX) * Math.cos(angle),
      0.5 + (0.64 + wobY) * Math.sin(angle),
      0.52 + Math.sin(t * Math.PI) * 0.14,
    ];
  });

const underlineSamples = (): InkAnchoredSample[] =>
  Array.from({ length: 36 }, (_, index) => {
    const t = index / 35;

    return [0.01 + t * 0.98, 0.94 + Math.sin(t * 6) * 0.04, 0.58];
  });

const highlightSamples = (): InkAnchoredSample[] =>
  Array.from({ length: 24 }, (_, index) => {
    const t = index / 23;

    return [0.01 + t * 0.98, 0.52 + Math.sin(t * 4) * 0.02, 0.5];
  });

const marginSpanBarSamples = (): InkAnchoredSample[] =>
  Array.from({ length: 24 }, (_, index) => {
    const t = index / 23;

    return [0.58 + Math.sin(t * Math.PI) * 0.03, 0.1 + t * 0.78, 0.58];
  });

const interpolatePolyline = (
  joints: ReadonlyArray<readonly [number, number]>,
  stepsPerSeg = 6
): InkAnchoredSample[] => {
  const samples: InkAnchoredSample[] = [];

  for (let seg = 0; seg < joints.length - 1; seg += 1) {
    const [x0, y0] = joints[seg];
    const [x1, y1] = joints[seg + 1];

    for (let i = seg === 0 ? 0 : 1; i <= stepsPerSeg; i += 1) {
      const t = i / stepsPerSeg;

      samples.push([x0 + (x1 - x0) * t, y0 + (y1 - y0) * t, 0.56]);
    }
  }

  return samples;
};

const marginEditCueSamples = (
  midV: number,
  lineV: number
): readonly [InkAnchoredSample[], InkAnchoredSample[]] => [
  // Handwritten editorial "?" in the right margin beside the highlighted phrase
  interpolatePolyline(
    [
      [0.24, midV - lineV * 0.18],
      [0.34, midV - lineV * 0.36],
      [0.62, midV - lineV * 0.36],
      [0.72, midV - lineV * 0.18],
      [0.54, midV - lineV * 0.02],
      [0.44, midV + lineV * 0.08],
      [0.45, midV + lineV * 0.18],
    ],
    4
  ),
  interpolatePolyline(
    [
      [0.44, midV + lineV * 0.3],
      [0.48, midV + lineV * 0.34],
    ],
    3
  ),
];

const pickSingleLinePhrase = (
  editor: Editor,
  blockId: string,
  candidates: readonly string[]
) => {
  const ink = editor.plugin(InkPlugin);

  for (const text of candidates) {
    const layout = ink.api.measureAnchor({ blockId, kind: 'text', text });

    if (layout && layout.segmentBoxes.length === 1) {
      return { layout, text };
    }
  }

  return null;
};

/** Seeds initial 1D + margin AI-redline markup using layout-relative anchors without polluting undo history. */
export const seedInkDemoMarkup = (editor: Editor): boolean => {
  const ink = editor.plugin(InkPlugin);

  if (ink.read.marks().length > 0) return true;

  const value = editor.read.value();
  const nodes = Array.isArray(value) ? value : value.children;
  const openerId = typeof nodes[2]?.id === 'string' ? nodes[2].id : null;
  const mentionId = typeof nodes[3]?.id === 'string' ? nodes[3].id : null;

  if (!openerId || !mentionId) return false;

  const openerBlock = ink.api.measureAnchor({
    blockId: openerId,
    kind: 'block',
  });
  const mentionBlock = ink.api.measureAnchor({
    blockId: mentionId,
    kind: 'block',
  });

  if (!openerBlock || !mentionBlock || openerBlock.box.width < 120) {
    return false;
  }

  const showMargins = openerBlock.box.width >= 420;
  const now = Date.now();
  const { brush } = EDITORIAL_PEN;

  const underline = pickSingleLinePhrase(editor, openerId, [
    'ochre facade of Teatro Rossini',
    'ochre facade',
  ]);

  if (underline) {
    ink.api.addAnchoredMark({
      at: now,
      brush,
      history: 'skip',
      samples: underlineSamples(),
      target: { blockId: openerId, kind: 'text', text: underline.text },
    });
  }

  const openerCircle = pickSingleLinePhrase(editor, openerId, [
    'the theater seems to glow from inside',
    'seems to glow from inside',
    'the theater seems to glow',
    'glow from inside',
    'stays in shadow',
  ]);

  if (openerCircle) {
    ink.api.addAnchoredMark({
      at: now + 30,
      brush,
      history: 'skip',
      samples: ovalSamples(),
      target: { blockId: openerId, kind: 'text', text: openerCircle.text },
    });
  }

  const highlight = pickSingleLinePhrase(editor, mentionId, [
    'sounds like the tourist office',
    'the tourist office',
    'sounds like the',
    'tourist office',
  ]);

  if (highlight) {
    ink.api.addAnchoredMark({
      at: now + 60,
      brush: EDITORIAL_HIGHLIGHTER,
      history: 'skip',
      samples: highlightSamples(),
      target: { blockId: mentionId, kind: 'text', text: highlight.text },
    });
  }

  const mentionCircle = pickSingleLinePhrase(editor, mentionId, [
    'arcade detail belongs higher up.',
    'arcade detail belongs',
  ]);

  if (mentionCircle) {
    ink.api.addAnchoredMark({
      at: now + 90,
      brush: EDITORIAL_CIRCLE_PEN,
      history: 'skip',
      samples: ovalSamples(),
      target: { blockId: mentionId, kind: 'text', text: mentionCircle.text },
    });
  }

  if (showMargins) {
    // Left-margin vertical span bar beside the opening paragraph
    ink.api.addAnchoredMark({
      at: now + 120,
      brush,
      history: 'skip',
      margin: { reach: 30, side: 'left' },
      samples: marginSpanBarSamples(),
      target: { blockId: openerId, kind: 'block' },
    });

    // Right-margin burst-grouped edit cue beside the highlighted sentence
    const cueAnchor =
      highlight?.layout ??
      ink.api.measureAnchor({
        blockId: mentionId,
        kind: 'text',
        text: 'wants the',
      });

    if (cueAnchor) {
      const midV =
        (cueAnchor.box.top +
          cueAnchor.box.height * 0.5 -
          mentionBlock.box.top) /
        mentionBlock.box.height;
      const lineV = cueAnchor.box.height / mentionBlock.box.height;
      const [strokeA, strokeB] = marginEditCueSamples(midV, lineV);

      ink.api.addAnchoredMark({
        at: now + 180,
        brush,
        history: 'skip',
        margin: { reach: 26, side: 'right' },
        samples: strokeA,
        target: { blockId: mentionId, kind: 'block' },
      });
      ink.api.addAnchoredMark({
        at: now + 240,
        brush,
        history: 'skip',
        margin: { reach: 26, side: 'right' },
        samples: strokeB,
        target: { blockId: mentionId, kind: 'block' },
      });
    }
  }

  return ink.read.marks().length > 0;
};

const INK_DEMO_COLUMN = {
  default: 560,
  max: 680,
  min: 260,
} as const;

const clampInkColumn = (width: number, frameWidth: number) => {
  const maxWidth = Math.min(
    INK_DEMO_COLUMN.max,
    Math.max(INK_DEMO_COLUMN.min, Math.floor(frameWidth - 144))
  );

  return Math.round(Math.min(maxWidth, Math.max(INK_DEMO_COLUMN.min, width)));
};

const easeInOut = (t: number) =>
  t < 0.5 ? 2 * t * t : 1 - (-2 * t + 2) ** 2 / 2;

const stepInkColumn = (
  key: string,
  width: number,
  frame: HTMLElement | null
) => {
  const step = key === 'ArrowRight' ? 24 : key === 'ArrowLeft' ? -24 : 0;

  return step ? clampInkColumn(width + step, frame?.clientWidth ?? 900) : null;
};

const startInkColumnDrag = ({
  event,
  frame,
  initialWidth,
  onEnd,
  onWidth,
}: {
  event: {
    clientX: number;
    currentTarget: Element;
    pointerId: number;
    preventDefault: () => void;
    stopPropagation: () => void;
  };
  frame: HTMLElement | null;
  initialWidth: number;
  onEnd: () => void;
  onWidth: (width: number) => void;
}) => {
  event.preventDefault();
  event.stopPropagation();

  const frameWidth = frame?.clientWidth ?? 900;
  const startX = event.clientX;
  const startW = clampInkColumn(initialWidth, frameWidth);
  const target = event.currentTarget;

  target.setPointerCapture(event.pointerId);

  const onMove = (moveEvent: Event) => {
    const pointer = moveEvent as PointerEvent;

    onWidth(
      clampInkColumn(
        startW + (pointer.clientX - startX) * 2,
        frame?.clientWidth ?? frameWidth
      )
    );
  };
  const finish = () => {
    onEnd();
    target.removeEventListener('pointermove', onMove);
    target.removeEventListener('pointerup', finish);
    target.removeEventListener('pointercancel', finish);
  };

  target.addEventListener('pointermove', onMove);
  target.addEventListener('pointerup', finish);
  target.addEventListener('pointercancel', finish);
};

const startInkAutoReflow = ({
  frameWidth,
  initialDelayMs,
  initialWidth,
  onDone,
  onWidth,
}: {
  frameWidth: number;
  initialDelayMs: number;
  initialWidth: number;
  onDone: () => void;
  onWidth: (width: number) => void;
}) => {
  if (frameWidth < 540) return undefined;

  const restW = clampInkColumn(INK_DEMO_COLUMN.default, frameWidth);
  const startW = clampInkColumn(initialWidth, frameWidth);
  const narrowW = INK_DEMO_COLUMN.min;
  const wideW = clampInkColumn(660, frameWidth);

  if (wideW - narrowW < 60) return undefined;

  const segments: Array<readonly [number, number, number]> = [
    ...(initialDelayMs > 0
      ? ([[startW, startW, initialDelayMs]] as const)
      : []),
    [startW, narrowW, 1800],
    [narrowW, narrowW, 1800],
    [narrowW, wideW, 1800],
    [wideW, wideW, 900],
    [wideW, restW, 1200],
  ];
  let index = 0;
  let segStart = performance.now();
  let lastWidth = startW;
  let rafId = 0;
  let stopped = false;

  const step = (now: number) => {
    if (stopped) return;
    if (document.hidden) {
      segStart = now;
      rafId = requestAnimationFrame(step);

      return;
    }

    const [from, to, duration] = segments[index];
    const t = Math.min(1, (now - segStart) / duration);
    const next = Math.round(from + (to - from) * easeInOut(t));

    if (next !== lastWidth) {
      lastWidth = next;
      onWidth(next);
    }

    if (t >= 1) {
      index += 1;
      if (index >= segments.length) {
        onDone();

        return;
      }
      segStart = now;
    }

    rafId = requestAnimationFrame(step);
  };

  rafId = requestAnimationFrame(step);

  return () => {
    stopped = true;
    cancelAnimationFrame(rafId);
  };
};

const subscribeReducedMotion = (onChange: () => void) => {
  if (typeof window === 'undefined' || !window.matchMedia) return () => {};
  const mq = window.matchMedia('(prefers-reduced-motion: reduce)');

  mq.addEventListener('change', onChange);

  return () => mq.removeEventListener('change', onChange);
};

const readReducedMotion = () =>
  typeof window !== 'undefined' &&
  Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);

const readFalse = () => false;

export const useSavedInkDemo = () =>
  React.useSyncExternalStore(
    () => () => {},
    readSavedInkDemo,
    () => undefined
  );

export const useInkDemoReflow = ({
  frameRef,
  rootRef,
  seededInitially,
}: {
  frameRef: React.RefObject<HTMLDivElement | null>;
  rootRef: React.RefObject<HTMLDivElement | null>;
  seededInitially: boolean;
}) => {
  const [columnWidth, setColumnWidth] = React.useState<number>(
    INK_DEMO_COLUMN.default
  );
  const columnWidthRef = React.useRef(columnWidth);
  const [resizing, setResizing] = React.useState(false);
  const reducedMotion = React.useSyncExternalStore(
    subscribeReducedMotion,
    readReducedMotion,
    readFalse
  );
  const [autoReflow, setAutoReflow] = React.useState<'idle' | 'intro' | 'play'>(
    'intro'
  );
  const playing = autoReflow !== 'idle' && !reducedMotion;
  const [inView, setInView] = React.useState(true);
  const [seeded, setSeeded] = React.useState(seededInitially);

  React.useEffect(() => {
    columnWidthRef.current = columnWidth;
  }, [columnWidth]);

  React.useEffect(() => {
    const el = rootRef.current;

    if (!el || typeof IntersectionObserver === 'undefined') return undefined;

    const observer = new IntersectionObserver(
      ([entry]) => entry && setInView(entry.isIntersecting),
      { threshold: 0.15 }
    );

    observer.observe(el);

    return () => observer.disconnect();
  }, [rootRef]);

  React.useEffect(() => {
    if (!playing || !inView || !seeded) return undefined;

    return startInkAutoReflow({
      frameWidth: frameRef.current?.clientWidth ?? 0,
      initialDelayMs: autoReflow === 'intro' ? 1200 : 0,
      initialWidth: columnWidthRef.current,
      onDone: () => setAutoReflow('idle'),
      onWidth: setColumnWidth,
    });
  }, [autoReflow, frameRef, inView, playing, seeded]);

  const pause = React.useCallback(() => setAutoReflow('idle'), []);
  const toggle = React.useCallback(
    () => setAutoReflow((value) => (value === 'idle' ? 'play' : 'idle')),
    []
  );
  const markSeeded = React.useCallback(() => setSeeded(true), []);

  const handleProps = {
    'aria-label': 'Resize column width',
    'aria-orientation': 'vertical' as const,
    'aria-valuemax': INK_DEMO_COLUMN.max,
    'aria-valuemin': INK_DEMO_COLUMN.min,
    'aria-valuenow': columnWidth,
    'data-ink-passthrough': 'true',
    'data-slot': 'ink-demo-resize-handle',
    'data-state': resizing ? 'resizing' : 'idle',
    onKeyDown: (event: React.KeyboardEvent) => {
      const next = stepInkColumn(event.key, columnWidth, frameRef.current);

      if (next === null) return;
      event.preventDefault();
      pause();
      setColumnWidth(next);
    },
    onPointerDown: (event: React.PointerEvent) => {
      pause();
      setResizing(true);
      startInkColumnDrag({
        event,
        frame: frameRef.current,
        initialWidth: columnWidth,
        onEnd: () => setResizing(false),
        onWidth: setColumnWidth,
      });
    },
    role: 'separator' as const,
    tabIndex: 0,
  };

  return { columnWidth, handleProps, markSeeded, pause, playing, toggle };
};

export const useInkDemoChat = <T extends { id: number }>(
  onInteract: () => void
) => {
  const nextIdRef = React.useRef(0);
  const [open, setOpen] = React.useState(false);
  const [pending, setPending] = React.useState<T[]>([]);

  const send = React.useCallback(
    (request: Omit<T, 'id'>) => {
      onInteract();
      nextIdRef.current += 1;
      setPending((items) => [
        ...items,
        { id: nextIdRef.current, ...request } as T,
      ]);
    },
    [onInteract]
  );

  const close = React.useCallback(() => {
    setOpen(false);
    setPending([]);
  }, []);

  const toggle = React.useCallback(() => {
    onInteract();
    setOpen((was) => {
      if (was) setPending([]);

      return !was;
    });
  }, [onInteract]);

  const handled = React.useCallback((id: number) => {
    setOpen(true);
    setPending((items) => items.filter((item) => item.id !== id));
  }, []);

  return { close, handled, open, pending, send, toggle };
};
