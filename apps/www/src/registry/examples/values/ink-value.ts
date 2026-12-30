import type { UIMessage } from 'ai';
import {
  byId,
  deleteRange,
  type DocumentJSON,
  type EditorOptions,
  insertText,
  isElementNode,
  isTextNode,
  type NodeJSON,
  span,
  valueOf,
} from 'platejs';
import { authoredPropose } from 'platejs/authored';
import type { SavedComments } from 'platejs/comments';
import {
  commentsAnchors,
  commentsGetThreads,
  commentsSubscribeAnchors,
  commentsSubscribeThreads,
} from 'platejs/comments';
import {
  type InkBrush,
  type InkRun,
  type InkSample,
  inkAdd,
  inkMarks,
} from 'platejs/labs/ink';
import {
  inkAddAnchoredMark,
  type InkAnchoredSample,
  inkMeasureAnchor,
  inkSetTool,
} from 'platejs/labs/ink/react';
import type { Editor } from 'platejs/react';
import * as React from 'react';

import { aiUser } from '@/registry/components/editor/use-chat';

export const VALUE_KEY = 'ink-demo-value';

export const USERS = {
  alice: { id: 'alice', name: 'Alice' },
  [aiUser.id]: aiUser,
};

export const EDITORIAL_PEN = {
  brush: { color: '#d55e00', opacity: 1, size: 2 },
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
  size: 2,
} as const;

export type SavedInkDemoState = {
  comments: SavedComments;
  document: EditorOptions['initialValue'];
};

const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });

export const INITIAL_INK_DEMO_STATE: SavedInkDemoState = {
  comments: { anchors: {}, threads: [] },
  document: [
    {
      ...para('Afternoon light on Via Teatro Ristori'),
      level: 2,
      type: 'heading',
    },
    para('Teatro Ristori, Verona · Mei Tanaka · Draft 3'),
    para(
      'By four in the afternoon the sun clears the rooftops and lands square on the limestone facade of Teatro Ristori. The side street stays in shadow, so the theater seems to glow from inside, a stage lit before the curtain rises.'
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
  ] as readonly NodeJSON[],
};

export const INITIAL_INK_DEMO_MESSAGES: UIMessage[] = [
  {
    id: 'ink-demo-msg-user',
    parts: [
      {
        text: 'Review my redlines on the Teatro Ristori opener.',
        type: 'text',
      },
    ],
    role: 'user',
  },
  {
    id: 'ink-demo-msg-assistant',
    parts: [
      {
        text: 'Swapped "rises" for "lifts" as a pending suggestion in paragraph 1 to sharpen the opener. Click Done, then click the suggestion in the draft to accept or reject it, or draw more notes and press Send.',
        type: 'text',
      },
    ],
    role: 'assistant',
  },
];

export const seedInkDemoSuggestion = (
  createAiEditor: (state: SavedInkDemoState) => Editor
): SavedInkDemoState => {
  const probe = createAiEditor(INITIAL_INK_DEMO_STATE);

  try {
    const phrase = 'rises';
    const value = valueOf(probe);
    const nodes = Array.isArray(value) ? value : value.children;
    const opener = nodes[2];
    const firstLeaf =
      opener && 'children' in opener && Array.isArray(opener.children)
        ? opener.children[0]
        : null;
    const text =
      firstLeaf && 'text' in firstLeaf && typeof firstLeaf.text === 'string'
        ? firstLeaf.text
        : '';
    const start = text.indexOf(phrase);

    if (start !== -1) {
      authoredPropose(
        probe,
        (tx) => {
          const a = tx.state.doc.point([2, 0], start);
          const f = tx.state.doc.point([2, 0], start + phrase.length);
          if (f) insertText(tx, 'lifts', span(f.pos));
          if (a && f) deleteRange(tx, span(a.pos, f.pos));
        },
        {
          data: { reason: 'Sharpen the opener closing verb per redline' },
          id: 'ink-demo-opener-tighten',
          save: false,
        }
      );
    }

    return {
      comments: INITIAL_INK_DEMO_STATE.comments,
      document: valueOf(probe),
    };
  } finally {
    probe.destroy();
  }
};

const isPlainRecord = (value: unknown): value is Record<string, unknown> =>
  Boolean(value) && typeof value === 'object' && !Array.isArray(value);

const isBlockNode = (value: unknown): value is NodeJSON =>
  isPlainRecord(value) &&
  typeof value.type === 'string' &&
  Array.isArray(value.children);

const sanitizeSavedDocument = (
  value: unknown
): EditorOptions['initialValue'] | null => {
  if (Array.isArray(value)) {
    return value.length > 0 && value.every(isBlockNode) ? value : null;
  }
  if (!isPlainRecord(value) || !Array.isArray(value.children)) return null;
  if (value.children.length === 0 || !value.children.every(isBlockNode)) {
    return null;
  }
  if (value.records === undefined) return value as unknown as DocumentJSON;
  if (!isPlainRecord(value.records)) return null;
  if (!('ink-gone' in value.records)) return value as unknown as DocumentJSON;

  const { 'ink-gone': _dropped, ...records } = value.records;

  return { ...value, records } as unknown as DocumentJSON;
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
  saveInkDemo({
    comments: {
      anchors: commentsAnchors(editor),
      threads: commentsGetThreads(editor),
    },
    document: valueOf(editor),
  });
};

export const subscribeInkDemo = (editor: Editor) => {
  const save = () => persistInkDemo(editor);
  const stops = [
    commentsSubscribeThreads(editor, save),
    commentsSubscribeAnchors(editor, save),
  ];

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

export const prepareInkDemoState = (
  initialState: SavedInkDemoState,
  buildEditor: (state: SavedInkDemoState, userId: string) => Editor,
  aiUserId: string
): { isDefaultDraft: boolean; state: SavedInkDemoState } => {
  const resolved = resolveSavedInkDemo(initialState, (state) =>
    buildEditor(state, 'alice')
  );
  const isDefaultDraft = resolved === INITIAL_INK_DEMO_STATE;

  return {
    isDefaultDraft,
    state: isDefaultDraft
      ? seedInkDemoSuggestion((state) => buildEditor(state, aiUserId))
      : resolved,
  };
};

export const setupInkDemoEditor = (
  editor: Editor,
  { onSeeded, seedInitial }: { onSeeded: () => void; seedInitial: boolean }
) => {
  inkSetTool(editor, EDITORIAL_PEN);
  const stopPersist = subscribeInkDemo(editor);
  const stopSeed = seedInitial
    ? scheduleInkDemoSeed(editor, onSeeded)
    : undefined;

  return () => {
    stopSeed?.();
    stopPersist();
  };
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

const ovalSamples = (padU = 0.011): InkAnchoredSample[] =>
  Array.from({ length: 48 }, (_, index) => {
    const t = index / 47;
    const angle = -Math.PI * 0.78 + t * Math.PI * 2;
    const cos = Math.cos(angle);
    const sin = Math.sin(angle);
    const sx = Math.sign(cos) * Math.abs(cos) ** 0.22;
    const sy = Math.sign(sin) * Math.abs(sin) ** 0.28;
    const wobX = Math.sin(angle * 4) * 0.0015;
    const wobY = Math.cos(angle * 3) * 0.02;

    return [
      0.5 + (0.5 + padU + wobX) * sx,
      0.5 + (0.64 + wobY) * sy,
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

    return [0.58 + Math.sin(t * Math.PI) * 0.03, 0.05 + t * 0.9, 0.58];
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
  lineV: number,
  uMin = 0.24,
  uMax = 0.72
): readonly [InkAnchoredSample[], InkAnchoredSample[]] => {
  const mapU = (norm: number) =>
    uMin + ((norm - 0.24) / (0.72 - 0.24)) * (uMax - uMin);

  return [
    interpolatePolyline(
      [
        [mapU(0.24), midV - lineV * 0.18],
        [mapU(0.34), midV - lineV * 0.36],
        [mapU(0.62), midV - lineV * 0.36],
        [mapU(0.72), midV - lineV * 0.18],
        [mapU(0.54), midV - lineV * 0.02],
        [mapU(0.44), midV + lineV * 0.08],
        [mapU(0.45), midV + lineV * 0.18],
      ],
      4
    ),
    interpolatePolyline(
      [
        [mapU(0.44), midV + lineV * 0.3],
        [mapU(0.48), midV + lineV * 0.34],
      ],
      3
    ),
  ];
};

const INK_VOID = '\uFFFC';

const roundCoord = (value: number) => Math.round(value * 100) / 100;

const readBlockInkText = (editor: Editor, block: NodeJSON): string => {
  const { schema } = editor.state;
  let text = '';

  const walk = (node: NodeJSON) => {
    if (isTextNode(node)) {
      text += node.text;

      return;
    }
    if (!isElementNode(node)) return;
    for (const child of node.children) {
      const spec = isElementNode(child) ? schema.nodes[child.type] : null;
      if (spec?.inline && spec.void) {
        text += INK_VOID;
      } else {
        walk(child);
      }
    }
  };

  walk(block);

  return text;
};

const addSeededPhraseMark = ({
  at,
  blockId,
  blockNode,
  brush,
  editor,
  samples,
  text,
}: {
  at: number;
  blockId: string;
  blockNode: NodeJSON;
  brush: InkBrush;
  editor: Editor;
  samples: readonly InkAnchoredSample[];
  text: string;
}) => {
  const layout = inkMeasureAnchor(editor, { blockId, kind: 'text', text });

  if (!layout || layout.segmentBoxes.length === 0) return null;

  if (layout.segmentBoxes.length === 1) {
    inkAddAnchoredMark(editor, {
      at,
      brush,
      history: 'skip',
      samples,
      target: { blockId, kind: 'text', text },
    });

    return layout;
  }

  // On narrow viewports where the phrase already wraps, author the mark on an
  // unwrapped single-line baseline so Plate's reflow engine renders the same
  // multi-line split strokes and field contours as desktop column reflow.
  const blockText = readBlockInkText(editor, blockNode);
  const phraseStart = blockText.indexOf(text);

  if (phraseStart === -1) return null;

  const totalWidth = layout.segmentBoxes.reduce(
    (sum, seg) => sum + seg.width,
    0
  );
  const lineHeight = layout.segmentBoxes[0].height;

  if (totalWidth <= 0 || lineHeight <= 0) return null;

  const runs: InkRun[] = [];

  for (const match of text.matchAll(/\S+/gu)) {
    const localStart = match.index;
    const localEnd = localStart + match[0].length;

    runs.push({
      end: phraseStart + localEnd,
      left: roundCoord((localStart / text.length) * totalWidth),
      start: phraseStart + localStart,
      width: Math.max(
        1,
        roundCoord(((localEnd - localStart) / text.length) * totalWidth)
      ),
    });
  }

  if (runs.length === 0) return null;

  const { left: blockLeft, top: blockTop, width: liveWidth } = layout.blockBox;
  const lineWidth = Math.max(totalWidth, liveWidth);
  const rawSamples: InkSample[] = samples.map(
    ([u, v, pressure = 0.5, time], index) => [
      roundCoord(blockLeft + u * totalWidth),
      roundCoord(blockTop + v * lineHeight),
      pressure,
      time ?? index * 16,
    ]
  );

  editor.update(
    (tx) => {
      if (!byId(tx, blockId)) return;

      inkAdd(tx, {
        at,
        blocks: [
          {
            block: blockId,
            height: lineHeight,
            left: blockLeft,
            lines: [
              {
                end: blockText.length,
                height: lineHeight,
                left: 0,
                top: 0,
                width: lineWidth,
              },
            ],
            runs,
            text: blockText,
            top: blockTop,
            width: lineWidth,
          },
        ],
        brush,
        direction: 'ltr',
        samples: rawSamples,
      });
    },
    { save: false }
  );

  return layout;
};

/** Seeds initial 1D + margin AI-redline markup using layout-relative anchors without polluting undo history. */
export const seedInkDemoMarkup = (editor: Editor): boolean => {
  if (inkMarks(editor).length > 0) return true;

  const value = valueOf(editor);
  const nodes = Array.isArray(value) ? value : value.children;
  const openerNode = nodes[2];
  const mentionNode = nodes[3];
  const openerId = typeof openerNode?.id === 'string' ? openerNode.id : null;
  const mentionId = typeof mentionNode?.id === 'string' ? mentionNode.id : null;

  if (!openerId || !mentionId || !openerNode || !mentionNode) return false;

  const openerBlock = inkMeasureAnchor(editor, {
    blockId: openerId,
    kind: 'block',
  });
  const mentionBlock = inkMeasureAnchor(editor, {
    blockId: mentionId,
    kind: 'block',
  });

  if (!openerBlock || !mentionBlock || openerBlock.box.width < 120) {
    return false;
  }

  const wideMargins = openerBlock.box.width >= 420;
  const now = Date.now();
  const { brush } = EDITORIAL_PEN;

  addSeededPhraseMark({
    at: now,
    blockId: openerId,
    blockNode: openerNode,
    brush,
    editor,
    samples: underlineSamples(),
    text: 'limestone facade of Teatro Ristori',
  });

  addSeededPhraseMark({
    at: now + 5000,
    blockId: openerId,
    blockNode: openerNode,
    brush,
    editor,
    samples: ovalSamples(0.009),
    text: 'the theater seems to glow from inside,',
  });

  addSeededPhraseMark({
    at: now + 10_000,
    blockId: mentionId,
    blockNode: mentionNode,
    brush: EDITORIAL_HIGHLIGHTER,
    editor,
    samples: highlightSamples(),
    text: 'sounds like the tourist office',
  });

  // Burst-group the circled arcade phrase with its right-margin "?" cue so
  // the margin cue tracks the phrase's final line across every reflow width.
  const mentionCircleAt = now + 20_000;
  const mentionCircleLayout = addSeededPhraseMark({
    at: mentionCircleAt,
    blockId: mentionId,
    blockNode: mentionNode,
    brush: EDITORIAL_CIRCLE_PEN,
    editor,
    samples: ovalSamples(0.015),
    text: 'arcade detail belongs higher up.',
  });

  inkAddAnchoredMark(editor, {
    at: now + 30_000,
    brush,
    history: 'skip',
    margin: { reach: wideMargins ? 56 : 36, side: 'left' },
    samples: marginSpanBarSamples(),
    target: { blockId: openerId, kind: 'block' },
  });

  const cueAnchor =
    mentionCircleLayout ??
    inkMeasureAnchor(editor, {
      blockId: mentionId,
      kind: 'text',
      text: 'wants the',
    });

  if (cueAnchor) {
    const cueBox = cueAnchor.segmentBoxes.at(-1) ?? cueAnchor.box;
    const midV =
      (cueBox.top + cueBox.height * 0.5 - mentionBlock.box.top) /
      mentionBlock.box.height;
    const lineV = cueBox.height / mentionBlock.box.height;
    const [strokeA, strokeB] = wideMargins
      ? marginEditCueSamples(midV, lineV, 0.5, 0.76)
      : marginEditCueSamples(midV, lineV);
    const rightReach = wideMargins ? 50 : 20;

    inkAddAnchoredMark(editor, {
      at: mentionCircleAt + 60,
      brush,
      history: 'skip',
      margin: { reach: rightReach, side: 'right' },
      samples: strokeA,
      target: { blockId: mentionId, kind: 'block' },
    });
    inkAddAnchoredMark(editor, {
      at: mentionCircleAt + 120,
      brush,
      history: 'skip',
      margin: { reach: rightReach, side: 'right' },
      samples: strokeB,
      target: { blockId: mentionId, kind: 'block' },
    });
  }

  return inkMarks(editor).length > 0;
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
  const manualWidthRef = React.useRef(false);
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
      initialDelayMs: autoReflow === 'intro' ? 2200 : 0,
      initialWidth: columnWidthRef.current,
      onDone: () => setAutoReflow('idle'),
      onWidth: setColumnWidth,
    });
  }, [autoReflow, frameRef, inView, playing, seeded]);

  const pause = React.useCallback(() => setAutoReflow('idle'), []);
  const restore = React.useCallback(() => {
    setAutoReflow('idle');
    if (!manualWidthRef.current) {
      setColumnWidth(INK_DEMO_COLUMN.default);
    }
  }, []);
  const toggle = React.useCallback(() => {
    setAutoReflow((value) => {
      if (value === 'idle') {
        manualWidthRef.current = false;

        return 'play';
      }

      return 'idle';
    });
  }, []);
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
      manualWidthRef.current = true;
      pause();
      setColumnWidth(next);
    },
    onPointerDown: (event: React.PointerEvent) => {
      manualWidthRef.current = true;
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

  return {
    columnWidth,
    handleProps,
    markSeeded,
    pause,
    playing,
    restore,
    toggle,
  };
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
