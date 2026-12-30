'use client';

import { cn } from 'cn';
import {
  CheckIcon,
  MousePointer2Icon,
  RotateCcwIcon,
  ScanIcon,
  StickyNoteIcon,
  Undo2Icon,
  XIcon,
} from 'lucide-react';
import {
  byId,
  definePlugin,
  deleteRange,
  type Editor as PlateEditor,
  elementOf,
  getPluginStore,
  hasPlugin,
  HeadingPlugin,
  innerText,
  insertText,
  isElementNode,
  type NodeJSON,
  type NodeKey,
  nodeOf,
  pluginStoreFacet,
  provide,
  rootsReplace,
  span,
} from 'platejs';
import {
  AuthoredPlugin,
  authoredAccept,
  authoredChange,
  authoredPropose,
  authoredReject,
} from 'platejs/authored';
import {
  type BoardMemberEntry,
  type BoardPlace,
  type BoardShapeEntry,
  boardArrowInsert,
  boardFrameInsert,
  boardMove,
  boardResize,
  boardShape,
  boardShapes,
} from 'platejs/labs/board';
import {
  BoardPlugin,
  BoardSurface,
  useBoardActions,
  useBoardView,
} from 'platejs/labs/board/react';
import {
  EditorElement,
  type EditorElementProps,
  EditorRoot,
  nodeView,
  useCreateEditor,
  useEditor,
  useEditorHistory,
  useEditorSelector,
  usePluginStore,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import {
  boardMessages,
  BoardShapeKit,
} from '@/registry/components/editor/board';
import { BOARD_COLORS, paint } from '@/registry/components/editor/board-styles';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { HeadingElement } from '@/registry/components/editor/heading';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import { SuggestionKit } from '@/registry/components/editor/suggestion';
import { Toolbar, ToolbarButton } from '@/registry/components/editor/toolbar';
import { UserDirectoryProvider } from '@/registry/components/editor/user-directory';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

export type BoardFairyId = 'milo' | 'pip' | 'sera';
type Phase = 'done' | 'flying' | 'idle';
type Pose = readonly [number, number, Phase, string, number];
type Box = readonly [number, number, number, number];
type ArrowDraw = readonly [string, string, string, number, number];
type Pt = BoardPlace;
type Rt = {
  alive: boolean;
  timers: number[];
  tok: Record<BoardFairyId, number>;
};

const MIME = 'text/x-board-fairy';
const CANCELLED = new Error('fairy-cancelled');
export const FAIRY_SUMMARY_CHANGE_ID = 'fairy-sera-summary';
export const FAIRY_SUMMARY_BLOCK_ID = 'fairies-summary-body';
export const FAIRY_SUMMARY_PLACEHOLDER =
  'Drop Sera onto the sticky cluster to synthesize a live sprint summary here.';

const IDS = ['pip', 'milo', 'sera'] as const;
const FAIRY = {
  milo: { c: '#ea580c', l: 245, n: 'Milo', p: 250, r: 'Connect' },
  pip: { c: '#7c3aed', l: 132, n: 'Pip', p: 96, r: 'Cluster' },
  sera: { c: '#059669', l: 356, n: 'Sera', p: 404, r: 'Summarize' },
} as const;
const LAUNCH_RE =
  /\b(block|cold|cut|export|gate|launch|pdf|perf|price|pricing|pro|unblock|worker)/i;
const CURATED_ARROWS = [
  ['note-perf', 'note-auth', 'speeds', 'orange'],
  ['note-sync', 'note-export', 'feeds', 'blue'],
  ['note-mobile', 'note-pricing', 'unlocks', 'violet'],
] as const;
const SEEDED_NOTES = [
  ['note-auth', 'One-click OAuth', 'yellow', 20, 30],
  ['note-perf', 'Cut cold start 40%', 'orange', 214, 14],
  ['note-sync', 'Live room presence', 'blue', 408, 40],
  ['note-export', 'PDF export worker', 'violet', 34, 152],
  ['note-mobile', 'Touch swipe review', 'yellow', 226, 168],
  ['note-pricing', 'Publish Pro pricing', 'green', 418, 156],
] as const;
const USERS = {
  'fairy-milo': { id: 'fairy-milo', name: 'Milo (Connect)' },
  'fairy-pip': { id: 'fairy-pip', name: 'Pip (Cluster)' },
  'fairy-sera': { id: 'fairy-sera', name: 'Sera (Summarize)' },
  you: { id: 'you', name: 'You' },
};
const KEYFRAMES =
  '@keyframes bf-wl{0%,100%{transform:rotate(-16deg) scaleY(1)}50%{transform:rotate(22deg) scaleY(.84)}}@keyframes bf-wr{0%,100%{transform:rotate(16deg) scaleY(1)}50%{transform:rotate(-22deg) scaleY(.84)}}@keyframes bf-hv{0%,100%{transform:translateY(0)}50%{transform:translateY(-4px)}}@keyframes bf-draw{from{stroke-dashoffset:1}to{stroke-dashoffset:0}}.bf-w{fill-opacity:.34;stroke-opacity:.65}.bf-wl{transform-origin:17px 19px;animation:bf-wl var(--f,.42s) ease-in-out infinite}.bf-wr{transform-origin:23px 19px;animation:bf-wr var(--f,.42s) ease-in-out infinite}.bf-hv{animation:bf-hv 2.4s ease-in-out infinite}.bf-draw{stroke-dasharray:1;stroke-width:2.5;stroke-linecap:round;animation:bf-draw 340ms ease-in-out forwards}.bf-fly{transition:left var(--t,0ms) cubic-bezier(.4,0,.2,1),top var(--t,0ms) cubic-bezier(.4,0,.2,1)}';
const PILL =
  'border bg-background/95 shadow-[inset_0_1px_0_rgba(255,255,255,0.7),0_1px_2px_rgba(0,0,0,0.06),0_6px_16px_rgba(0,0,0,0.08)] backdrop-blur-md dark:shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_2px_8px_rgba(0,0,0,0.35),0_8px_20px_rgba(0,0,0,0.28)]';
const CHIP =
  'flex min-w-0 items-center gap-1 rounded-full border px-1.5 py-1 text-left transition-transform duration-150 select-none active:scale-[0.97] focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none sm:gap-1.5 sm:px-2.5';
const listFmt = new Intl.ListFormat('en');
const para = (text: string) => ({ children: [{ text }], type: 'paragraph' });
const isFairy = (v?: string | null): v is BoardFairyId =>
  v === 'pip' || v === 'milo' || v === 'sera';

const initState = (fitSeq = 0) => ({
  arrow: null as ArrowDraw | null,
  fitSeq,
  hl: {} as Partial<Record<BoardFairyId, Box>>,
  poses: Object.fromEntries(
    IDS.map((id) => [id, [240, 320, 'idle', FAIRY[id].r, 0] as Pose])
  ) as Record<BoardFairyId, Pose>,
  streaming: false,
});

const BaseBoardFairiesPlugin = definePlugin({
  key: 'boardFairies',
  build() {
    return [
      provide(pluginStoreFacet, {
        key: 'boardFairies',
        initialState: initState(),
      }),
    ];
  },
});

export const BoardFairiesPlugin =
  BaseBoardFairiesPlugin as typeof BaseBoardFairiesPlugin & {
    readonly __store?: ReturnType<typeof initState>;
  };

const initialDoc = () => ({
  children: [
    {
      childRoots: { shapes: 'board:fairies' },
      children: [{ text: '' }],
      height: 416,
      id: 'fairies-board',
      type: 'board',
    },
    {
      children: [{ text: 'Sprint Summary' }],
      id: 'fairies-summary-heading',
      level: 3,
      type: 'heading',
    },
    { ...para(FAIRY_SUMMARY_PLACEHOLDER), id: FAIRY_SUMMARY_BLOCK_ID },
  ],
  roots: {
    'board:fairies': SEEDED_NOTES.map(([shapeId, text, fill, x, y], i) => ({
      children: [para(text)],
      fill,
      place: { x, y },
      shapeId,
      size: { height: 78, width: 162 },
      textSize: 'l',
      type: 'boardNote',
      zIndex: `a${i}`,
    })),
  },
});

const ptOf = (n: BoardShapeEntry, ax = 0.5, ay = 0.5): Pt => ({
  x: n.place.x + n.size.width * ax,
  y: n.place.y + n.size.height * ay,
});
const d2 = (a: Pt, b: Pt) => (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const shapesOf = (ed: PlateEditor, k: NodeKey) => boardShapes(ed, k);
const isNote = (e: BoardMemberEntry | null): e is BoardShapeEntry =>
  e?.kind === 'shape' && e.node.type === 'boardNote';
const readNote = (ed: PlateEditor, id: string) => {
  const e = boardShape(ed, id);
  return isNote(e) ? e : null;
};
const isLaunch = (n: BoardShapeEntry) =>
  ['green', 'orange', 'violet'].includes(
    typeof n.node.fill === 'string' ? n.node.fill : ''
  ) || LAUNCH_RE.test(nodeText(n.node));
const hasArrow = (ms: readonly BoardMemberEntry[], a: string, b: string) =>
  ms.some(
    (e) =>
      e.kind === 'arrow' &&
      'shape' in e.start &&
      'shape' in e.end &&
      e.start.shape !== e.end.shape &&
      (e.start.shape === a || e.start.shape === b) &&
      (e.end.shape === a || e.end.shape === b)
  );
const sortByPt = <T,>(xs: readonly T[], f: Pt | null, get: (x: T) => Pt) =>
  f ? xs.toSorted((a, b) => d2(get(a), f) - d2(get(b), f)) : [...xs];
const anchors = (a: BoardShapeEntry, b: BoardShapeEntry) => {
  const [dx, dy] = [ptOf(b).x - ptOf(a).x, ptOf(b).y - ptOf(a).y];
  const s = (
    Math.abs(dx) >= Math.abs(dy)
      ? [dx >= 0 ? 1 : 0, 0.5]
      : [0.5, dy >= 0 ? 1 : 0]
  ) as readonly [number, number];
  return { endAnchor: [1 - s[0], 1 - s[1]] as const, startAnchor: s };
};

export const findBoardBlockKey = (ed: PlateEditor) => byId(ed, 'fairies-board');
export const readBoardNotes = (ed: PlateEditor, k: NodeKey) =>
  shapesOf(ed, k).filter(isNote);

export const planFairyCluster = (
  notes: readonly BoardShapeEntry[],
  focus: Pt | null = null
) => {
  const ship = notes.filter((n) => !isLaunch(n));
  const launch = notes.filter(isLaunch);
  while (ship.length > launch.length + 2) launch.push(...ship.splice(-1));
  while (launch.length > ship.length + 2) ship.push(...launch.splice(-1));
  const frames = [];
  const moves = [];
  for (const [name, x, list] of [
    ['Ship Now', 40, ship],
    ['Unblock & Launch', 298, launch],
  ] as const) {
    if (!list.length) continue;
    let [y, w] = [48, 152];
    for (const note of list) {
      moves.push({ note, noteId: note.id, to: { x, y } });
      w = Math.max(w, note.size.width);
      y += Math.max(note.size.height, 72) + 14;
    }
    frames.push({ height: y - 34, name, width: w + 32, x: x - 16, y: 34 });
  }
  return { frames, moves: sortByPt(moves, focus, (m) => ptOf(m.note)) };
};

export const planFairyArrows = (
  notes: readonly BoardShapeEntry[],
  members: readonly BoardMemberEntry[],
  focus: Pt | null = null
) => {
  if (notes.length < 2) return [];
  const noteById = new Map(notes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const extras = notes
    .filter((n) => !CURATED_ARROWS.some(([s, e]) => s === n.id || e === n.id))
    .flatMap((n) => {
      const c = sortByPt(notes, ptOf(n), ptOf).find((x) => x.id !== n.id);
      return c ? [[n.id, c.id, 'relates', 'green'] as const] : [];
    });
  const out = [...CURATED_ARROWS, ...extras].flatMap(
    ([a, b, label, strokeColor]) => {
      const k = a < b ? `${a}:${b}` : `${b}:${a}`;
      if (
        a === b ||
        !noteById.has(a) ||
        !noteById.has(b) ||
        seen.has(k) ||
        hasArrow(members, a, b)
      ) {
        return [];
      }
      seen.add(k);
      return [{ endNoteId: b, label, startNoteId: a, strokeColor }];
    }
  );
  return sortByPt(out, focus, (p) =>
    ptOf(noteById.get(p.startNoteId) ?? notes[0])
  );
};

export const planFairySummary = (
  notes: readonly BoardShapeEntry[],
  focus: Pt | null = null
) => {
  const clean = (n: BoardShapeEntry) =>
    nodeText(n.node)
      .trim()
      .replace(/[.!?]+$/, '');
  const ship = notes
    .filter((n) => !isLaunch(n))
    .map(clean)
    .filter(Boolean);
  const launch = notes.filter(isLaunch).map(clean).filter(Boolean);
  const parts = [
    ship.length && `Ship first: ${listFmt.format(ship)}.`,
    launch.length && `Unblock before launch: ${listFmt.format(launch)}.`,
  ].filter(Boolean);
  const text =
    parts.join(' ') ||
    'Add sticky notes to the board and drop Sera to synthesize a summary.';
  return {
    noteIds: sortByPt(notes, focus, ptOf).map((n) => n.id),
    text,
    tokens: text.split(/\s+/).map((w, i) => (i ? ` ${w}` : w)),
  };
};

export const upsertClusterFrame = (
  ed: PlateEditor,
  k: NodeKey,
  f: ReturnType<typeof planFairyCluster>['frames'][number]
) => {
  const cur = shapesOf(ed, k).find(
    (e) => e.kind === 'frame' && e.node.name === f.name
  );
  let id = cur?.kind === 'frame' ? cur.id : null;
  ed.update(
    (tx) => {
      if (id) boardResize(tx, id, f);
      else id = boardFrameInsert(tx, f, { board: k }) ?? null;
    },
    { merge: true }
  );
  return id;
};

export const commitFairyArrow = (
  ed: PlateEditor,
  k: NodeKey,
  p: ReturnType<typeof planFairyArrows>[number]
) => {
  const [a, b] = [readNote(ed, p.startNoteId), readNote(ed, p.endNoteId)];
  if (!a || !b || hasArrow(shapesOf(ed, k), p.startNoteId, p.endNoteId)) {
    return null;
  }
  let id: string | null = null;
  ed.update((tx) => {
    id =
      boardArrowInsert(
        tx,
        {
          children: [para(p.label)],
          end: { anchor: [0.5, 0.5], shape: p.endNoteId },
          start: { anchor: [0.5, 0.5], shape: p.startNoteId },
          strokeColor: p.strokeColor,
          strokeWidth: 'm',
          textSize: 's',
        },
        { board: k }
      ) ?? null;
  });
  return id;
};

export const decideFairySummary = (
  ed: PlateEditor,
  action: 'accept' | 'reject'
) => {
  const c = hasPlugin(ed, AuthoredPlugin)
    ? authoredChange(ed, FAIRY_SUMMARY_CHANGE_ID)
    : null;
  if (!c) return false;
  if (action === 'accept') authoredAccept(ed, c);
  else authoredReject(ed, c);
  return true;
};

export const writeSummaryDraft = (
  ed: PlateEditor,
  token: string | null,
  merge = false,
  noteCount = 6
) => {
  if (token === null) {
    decideFairySummary(ed, 'reject');
    const key = byId(ed, FAIRY_SUMMARY_BLOCK_ID);
    const blk = key ? elementOf(ed, key) : null;
    if (blk && innerText(ed.state, blk)) {
      ed.update((tx) => {
        deleteRange(tx, span(blk.start, blk.end, blk.root));
      });
    }
    return Boolean(blk);
  }
  const key = byId(ed, FAIRY_SUMMARY_BLOCK_ID);
  const blk = key ? elementOf(ed, key) : null;
  if (!key || !blk) return false;
  const reason = `Synthesized from ${noteCount} board stickies`;
  authoredPropose(
    ed,
    (tx) => {
      const liveBlk = elementOf(tx, key);
      if (!liveBlk) return;
      insertText(tx, token, span(liveBlk.end, liveBlk.end, liveBlk.root));
    },
    {
      data: { authorId: 'ai', reason },
      id: FAIRY_SUMMARY_CHANGE_ID,
      lens: { ids: [FAIRY_SUMMARY_CHANGE_ID], kind: 'proposed' },
      merge,
    }
  );
  return true;
};

const runtimes = new WeakMap<PlateEditor, Rt>();
const rtOf = (ed: PlateEditor) => {
  const rt = runtimes.get(ed) ?? {
    alive: true,
    timers: [],
    tok: { milo: 0, pip: 0, sera: 0 },
  };
  runtimes.set(ed, rt);
  return rt;
};
const stopFairies = (ed: PlateEditor, stop = true, reset = false) => {
  const rt = rtOf(ed);
  for (const t of rt.timers) window.clearTimeout(t);
  rt.timers = [];
  if (stop) for (const id of IDS) rt.tok[id] += 1;
  if (reset) {
    const store = getPluginStore(ed, BoardFairiesPlugin);
    store.set(initState(store.get('fitSeq') + 1));
  }
};

async function runFlight(
  ed: PlateEditor,
  id: BoardFairyId,
  start: Pt,
  tok: number
) {
  const bk = findBoardBlockKey(ed);
  if (!bk) return;
  const rt = rtOf(ed);
  const store = getPluginStore(ed, BoardFairiesPlugin);
  const [px, py] = [FAIRY[id].p, -18];
  const patch = (v: Partial<ReturnType<typeof initState>>) => {
    if (rt.alive) store.set(v);
  };
  const pose = (p: Pose) =>
    patch({ poses: { ...store.get('poses'), [id]: p } });
  const hl = (n?: BoardShapeEntry) => {
    const b: Box | undefined = n && [
      n.place.x - 4,
      n.place.y - 4,
      n.size.width + 8,
      n.size.height + 8,
    ];
    patch({ hl: { ...store.get('hl'), [id]: b } });
  };
  const pause = async (ms: number) => {
    await new Promise<void>((resolve) => {
      window.setTimeout(resolve, ms);
    });
    if (!rt.alive || rt.tok[id] !== tok) throw CANCELLED;
  };
  const fly = async (
    to: Pt,
    label: string,
    ms: number,
    hi?: BoardShapeEntry
  ) => {
    hl(hi);
    pose([to.x, to.y, 'flying', label, ms]);
    await pause(ms);
  };

  try {
    await pause(16);
    const notes = readBoardNotes(ed, bk);
    let doneStatus = 'grouped';
    if (id === 'pip') {
      const plan = planFairyCluster(notes, start);
      for (const [i, mv] of plan.moves.entries()) {
        const n = readNote(ed, mv.noteId);
        if (!n) continue;
        const done = Math.hypot(n.place.x - mv.to.x, n.place.y - mv.to.y) < 3;
        const msg = `sorting ${i + 1}/${plan.moves.length}`;
        await fly(ptOf(n, 0.5, 0.74), msg, done ? 130 : 190);
        if (done) continue;
        const lane = mv.to.x === 40 ? 'lane: Ship Now' : 'lane: Unblock';
        const to = {
          x: mv.to.x + n.size.width * 0.5,
          y: mv.to.y + n.size.height * 0.74,
        };
        await fly(to, lane, 220, n);
        const delta = { x: mv.to.x - n.place.x, y: mv.to.y - n.place.y };
        ed.update((tx) => boardMove(tx, [n.id], delta));
      }
      for (const f of plan.frames) {
        const pt = { x: f.x + f.width - 14, y: f.y + 8 };
        await fly(pt, `framing ${f.name}`, 200);
        upsertClusterFrame(ed, bk, f);
      }
      patch({ fitSeq: store.get('fitSeq') + 1 });
    } else if (id === 'milo') {
      const plans = planFairyArrows(notes, shapesOf(ed, bk), start);
      let drawn = 0;
      for (const [i, p] of plans.entries()) {
        const [a, b] = [readNote(ed, p.startNoteId), readNote(ed, p.endNoteId)];
        if (!a || !b) continue;
        const { endAnchor, startAnchor } = anchors(a, b);
        const [from, to] = [ptOf(a, ...startAnchor), ptOf(b, ...endAnchor)];
        await fly(from, `linking ${i + 1}/${plans.length}`, 210);
        const d = `M${from.x} ${from.y}L${to.x} ${to.y}`;
        const [mx, my] = [(from.x + to.x) / 2, (from.y + to.y) / 2 - 14];
        patch({ arrow: [paint(p.strokeColor), d, p.label, mx, my] });
        await fly(to, `arrow: "${p.label}"`, 330, a);
        patch({ arrow: null });
        if (commitFairyArrow(ed, bk, p)) drawn += 1;
      }
      doneStatus = drawn > 0 ? `${drawn} arrows` : 'linked';
    } else {
      const out = planFairySummary(notes, start);
      for (const [i, nId] of out.noteIds.entries()) {
        const n = readNote(ed, nId);
        if (!n) continue;
        const msg = `reading ${i + 1}/${out.noteIds.length}`;
        await fly(ptOf(n, 0.5, -0.05), msg, 170);
        hl(n);
        await pause(75);
      }
      await fly({ x: px, y: py }, 'drafting summary…', 220);
      patch({ streaming: true });
      writeSummaryDraft(ed, null);
      for (const [i, w] of out.tokens.entries()) {
        writeSummaryDraft(ed, w, i > 0, notes.length);
        const j = i % 2 ? 1 : -1;
        pose([px + j * 4, py - j * 2, 'flying', 'drafting summary…', 55]);
        await pause(55);
      }
      patch({ streaming: false });
      doneStatus = 'drafted';
    }
    if (id !== 'sera') await fly({ x: px, y: py }, doneStatus, 220);
    pose([px, py, 'done', doneStatus, 0]);
  } finally {
    hl();
    if (id === 'milo') patch({ arrow: null });
    if (id === 'sera') patch({ streaming: false });
  }
}

const dropFairy = (ed: PlateEditor, id: BoardFairyId, pt?: Pt | null) => {
  const rt = rtOf(ed);
  rt.tok[id] += 1;
  const start = pt ?? { x: FAIRY[id].l, y: 318 };
  const store = getPluginStore(ed, BoardFairiesPlugin);
  const next: Pose = [start.x, start.y, 'flying', 'launching…', 0];
  store.set({ poses: { ...store.get('poses'), [id]: next } });
  void runFlight(ed, id, start, rt.tok[id]).catch((error: unknown) => {
    if (error !== CANCELLED) throw error;
  });
};

const PillBtn = ({
  className,
  variant = 'ghost',
  ...p
}: React.ComponentProps<typeof Button>) => (
  <Button
    className={cn(
      'h-6 shrink-0 gap-1 rounded-full px-2.5 text-xs',
      variant === 'ghost' && 'text-muted-foreground',
      className
    )}
    size="xs"
    type="button"
    variant={variant}
    {...p}
  />
);

const FairySprite = ({
  c,
  className,
  flying,
}: {
  c: string;
  className?: string;
  flying?: boolean;
}) => (
  <svg
    aria-hidden
    className={cn('overflow-visible select-none', className)}
    fill={c}
    stroke={c}
    style={{ '--f': flying ? '.15s' : '.42s' } as React.CSSProperties}
    viewBox="0 0 40 40"
  >
    <ellipse className="bf-w bf-wl" cx="11" cy="17" rx="8.5" ry="5" />
    <ellipse className="bf-w bf-wr" cx="29" cy="17" rx="8.5" ry="5" />
    <circle cx="20" cy="21" fillOpacity=".18" r="13.5" stroke="none" />
    <circle cx="20" cy="21" r="9.2" stroke="#fff" strokeWidth="2" />
    <path
      d="M15.8 21.2a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0-2.8 0M21.4 21.2a1.4 1.4 0 1 0 2.8 0a1.4 1.4 0 1 0-2.8 0"
      fill="#0f172a"
      stroke="#fff"
    />
    <path
      d="M20 7.5 21.4 10.6 24.5 12 21.4 13.4 20 16.5 18.6 13.4 15.5 12 18.6 10.6Z"
      fill="#fff"
      fillOpacity=".92"
      strokeWidth=".9"
    />
  </svg>
);

const MINI_TOOLS = [
  ['Select tool', 'Select (V)', MousePointer2Icon, 'select'],
  ['Add sticky note', 'Sticky Note (N)', StickyNoteIcon, 'note'],
  ['Fit board in view', 'Fit all (Shift+1)', ScanIcon, 'fit'],
] as const;

function FairiesToolbar() {
  const ed = useEditor();
  const tool = useBoardView((v) => v.tool);
  const { fit, setTool } = useBoardActions();
  const poses = usePluginStore(BoardFairiesPlugin, 'poses');
  const anyFlying = IDS.some((id) => poses[id][2] === 'flying');
  const allDone = IDS.every((id) => poses[id][2] === 'done');

  return (
    <>
      <Toolbar
        aria-label="Board tools"
        className={cn(
          'absolute top-2.5 right-2.5 z-20 flex items-center gap-0.5 rounded-full px-1.5 py-1',
          PILL
        )}
      >
        {MINI_TOOLS.map(([label, tip, Icon, id]) => (
          <ToolbarButton
            key={id}
            aria-label={label}
            className="size-7 rounded-full p-0"
            pressed={tool === id}
            tooltip={tip}
            onClick={() => (id === 'fit' ? fit() : setTool(id))}
          >
            <Icon className="size-3.5" />
          </ToolbarButton>
        ))}
      </Toolbar>
      <div
        aria-label="Agent fairies dock"
        className={cn(
          'absolute inset-x-0 bottom-2.5 z-20 mx-auto flex w-max max-w-[calc(100%-1rem)] items-center gap-1 rounded-full px-1.5 py-1 sm:gap-1.5 sm:px-2 sm:py-1.5',
          PILL
        )}
        role="group"
      >
        {IDS.map((id) => {
          const [{ c, n, r }, phase] = [FAIRY[id], poses[id][2]];
          const cls = cn(
            CHIP,
            phase !== 'idle'
              ? 'border-border/80 bg-muted/60 hover:bg-muted'
              : 'cursor-grab border-border bg-background shadow-xs active:cursor-grabbing [@media(hover:hover)_and_(pointer:fine)]:hover:-translate-y-0.5'
          );
          return (
            <button
              key={id}
              aria-label={`Drop ${n} (${r}) onto board`}
              className={cls}
              data-fairy={id}
              draggable
              type="button"
              onClick={() => dropFairy(ed, id)}
              onDragStart={(e) => {
                e.dataTransfer.effectAllowed = 'copy';
                e.dataTransfer.setData(MIME, id);
              }}
            >
              <FairySprite
                c={c}
                className="size-6 shrink-0 rounded-full p-0.5 sm:size-7"
                flying={phase === 'flying'}
              />
              <span className="flex flex-col leading-none">
                <span className="text-xs font-semibold">{n}</span>
                <span className="mt-0.5 hidden text-xs text-muted-foreground sm:block">
                  {phase === 'idle' ? r : phase}
                </span>
              </span>
            </button>
          );
        })}
        <div className="mx-0.5 h-5 w-px shrink-0 bg-border sm:h-6" />
        <PillBtn
          className="h-7 font-medium sm:h-8 sm:gap-1.5 sm:px-3"
          variant={anyFlying || allDone ? 'outline' : 'default'}
          onClick={() => {
            if (anyFlying) {
              stopFairies(ed, true, true);
              return;
            }
            stopFairies(ed, false);
            rtOf(ed).timers = IDS.map((id, i) =>
              window.setTimeout(
                () => dropFairy(ed, id, { x: FAIRY[id].l, y: 290 }),
                i * 320
              )
            );
          }}
        >
          {!anyFlying && <PlateAiIcon className="size-3.5" />}
          {anyFlying ? 'Recall' : allDone ? 'Run again' : 'Drop all 3'}
        </PillBtn>
      </div>
    </>
  );
}

function FairiesOverlay() {
  const ed = useEditor();
  const cam = useBoardView((v) => v.camera);
  const { fit } = useBoardActions();
  const { arrow, fitSeq, hl, poses } = usePluginStore(
    BoardFairiesPlugin,
    (s) => s
  );
  const ref = React.useRef<HTMLDivElement>(null);
  const camRef = React.useRef(cam);
  React.useEffect(() => {
    camRef.current = cam;
  }, [cam]);

  React.useEffect(() => {
    const frame = requestAnimationFrame(fit);
    return () => cancelAnimationFrame(frame);
  }, [fit, fitSeq]);

  React.useEffect(() => {
    const el = ref.current?.closest<HTMLElement>('[data-board]');
    if (!el) return undefined;
    const onDnd = (e: DragEvent) => {
      if (e.type === 'dragover') {
        if (e.dataTransfer?.types.includes(MIME)) {
          e.preventDefault();
          e.stopPropagation();
        }
        return;
      }
      const id = e.dataTransfer?.getData(MIME);
      if (!isFairy(id)) return;
      e.preventDefault();
      e.stopPropagation();
      const [r, c] = [el.getBoundingClientRect(), camRef.current];
      const x = c.x + (e.clientX - r.left - el.clientLeft) / c.zoom;
      const y = c.y + (e.clientY - r.top - el.clientTop) / c.zoom;
      dropFairy(ed, id, { x, y });
    };
    el.addEventListener('dragover', onDnd, true);
    el.addEventListener('drop', onDnd, true);
    return () => {
      el.removeEventListener('dragover', onDnd, true);
      el.removeEventListener('drop', onDnd, true);
    };
  }, [ed]);

  const tx = `translate(${-cam.x * cam.zoom}px,${-cam.y * cam.zoom}px) scale(${cam.zoom})`;
  return (
    <div
      ref={ref}
      className="pointer-events-none absolute inset-0 z-15 overflow-hidden"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      <div
        className="absolute top-0 left-0 origin-top-left"
        style={{ transform: tx }}
      >
        {IDS.map((fid) => {
          const b = hl[fid];
          return (
            b && (
              <div
                key={fid}
                className="absolute rounded-md border-2 border-current ring-4 ring-current/15"
                style={{
                  color: FAIRY[fid].c,
                  height: b[3],
                  left: b[0],
                  top: b[1],
                  width: b[2],
                }}
              />
            )
          );
        })}
        {arrow && (
          <>
            <svg
              aria-hidden
              className="absolute top-0 left-0 size-px overflow-visible"
            >
              <path
                className="bf-draw"
                d={arrow[1]}
                pathLength={1}
                stroke={arrow[0]}
              />
            </svg>
            <span
              className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full border border-current bg-background/92 px-2 py-0.5 text-xs leading-none font-semibold whitespace-nowrap"
              style={{ color: arrow[0], left: arrow[3], top: arrow[4] }}
            >
              {arrow[2]}
            </span>
          </>
        )}
        {IDS.map((id) => {
          const [[x, y, phase, status, ms], { c, n }] = [poses[id], FAIRY[id]];
          if (phase === 'idle') return null;
          return (
            <button
              key={id}
              aria-label={`${n}: ${status}. Click to run again.`}
              className={cn(
                'bf-fly pointer-events-auto absolute flex -translate-x-1/2 -translate-y-1/2 cursor-pointer items-center focus-visible:outline-none',
                phase === 'done' && 'bf-hv'
              )}
              data-fairy-sprite={id}
              style={
                { '--t': `${ms}ms`, left: x, top: y } as React.CSSProperties
              }
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                dropFairy(ed, id, { x, y });
              }}
              onPointerDown={(e) => e.stopPropagation()}
            >
              <FairySprite
                c={c}
                className="size-9"
                flying={phase === 'flying'}
              />
              <span
                className="ml-0.5 flex items-center gap-1 rounded-full border border-white/75 px-2 py-0.5 text-xs font-semibold whitespace-nowrap text-white shadow-md"
                style={{ backgroundColor: c }}
              >
                {n} <span className="font-normal opacity-90">· {status}</span>
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function SummaryHeaderControls() {
  const editor = useEditor();
  const streaming = usePluginStore(BoardFairiesPlugin, 'streaming');
  const seraPhase = usePluginStore(BoardFairiesPlugin, (s) => s.poses.sera[2]);
  const status = useEditorSelector(
    (cur) => {
      const key = byId(cur, FAIRY_SUMMARY_BLOCK_ID);
      const block = key ? nodeOf(cur, key) : null;
      const text = block ? nodeText(block).trim() : '';
      return authoredChange(cur, FAIRY_SUMMARY_CHANGE_ID)
        ? 'Tracked suggestion'
        : !text
          ? 'Dismissed'
          : text === FAIRY_SUMMARY_PLACEHOLDER
            ? 'Live Plate block'
            : 'Accepted into doc';
    },
    { editor }
  );
  const busy = streaming || seraPhase === 'flying';

  return (
    <div
      className="flex min-w-0 flex-1 items-center gap-2"
      contentEditable={false}
      data-editor-root-chrome-ignore="true"
    >
      <span
        aria-hidden
        className={cn(
          'size-2 shrink-0 rounded-full bg-emerald-600 ring-4 ring-emerald-600/15',
          busy && 'animate-pulse'
        )}
      />
      <span className="hidden truncate rounded-full bg-muted/70 px-2.5 py-0.5 text-xs font-medium text-muted-foreground min-[500px]:inline-flex">
        {busy ? (streaming ? 'Sera is drafting…' : 'Sera is reading…') : status}
      </span>
      <div className="ml-auto flex shrink-0 items-center gap-1.5">
        {status === 'Tracked suggestion' && !busy ? (
          <>
            <PillBtn
              variant="default"
              onClick={() => decideFairySummary(editor, 'accept')}
            >
              <CheckIcon className="size-3" />
              Accept
            </PillBtn>
            <PillBtn
              className="px-2"
              onClick={() => decideFairySummary(editor, 'reject')}
            >
              <XIcon className="size-3" />
              Dismiss
            </PillBtn>
          </>
        ) : (
          <PillBtn disabled={busy} onClick={() => dropFairy(editor, 'sera')}>
            {status === 'Accepted into doc' ? 'Redraft' : 'Draft with Sera'}
          </PillBtn>
        )}
      </div>
    </div>
  );
}

function SummaryHeadingElement(props: EditorElementProps) {
  if (props.element.id !== 'fairies-summary-heading') {
    return <HeadingElement {...props} />;
  }
  return (
    <EditorElement
      {...props}
      as="div"
      className="mt-3 mb-1.5 flex items-center gap-2"
    >
      <h3 className="shrink-0 text-base font-semibold tracking-tight">
        {props.children}
      </h3>
      <SummaryHeaderControls />
    </EditorElement>
  );
}

const FAIRY_TOOLBAR = <FairiesToolbar />;
const BoardFairiesKit = [
  ...BasicBlocksKit,
  ...BasicMarksKit,
  ...SuggestionKit,
  nodeView({
    component: SummaryHeadingElement,
    type: HeadingPlugin.key,
  }),
  BoardFairiesPlugin,
  BoardPlugin,
  nodeView({
    component: (props: EditorElementProps) => (
      <BoardSurface
        {...props}
        className={cn(
          '@container relative rounded-xl border bg-muted/30 bg-[radial-gradient(var(--border)_1px,transparent_1px)] bg-size-[16px_16px]',
          BOARD_COLORS
        )}
        height="clamp(360px, 62dvh, 580px)"
        messages={boardMessages}
        toolbar={FAIRY_TOOLBAR}
      >
        <FairiesOverlay />
      </BoardSurface>
    ),
    type: BoardPlugin.key,
  }),
  ...BoardShapeKit,
];

export default function BoardFairiesDemo() {
  const editor = useCreateEditor({
    initialValue: initialDoc(),
    plugins: BoardFairiesKit,
    userId: 'you',
  });
  const { canUndo, undo } = useEditorHistory({ editor });
  const stats = useEditorSelector(
    (cur) => {
      const k = findBoardBlockKey(cur);
      const ss = k ? shapesOf(cur, k) : [];
      const n = ss.filter(isNote).length;
      const f = ss.filter((s) => s.kind === 'frame').length;
      const a = ss.filter((s) => s.kind === 'arrow').length;
      return `${n} notes${f ? ` · ${f} frames` : ''}${a ? ` · ${a} arrows` : ''}`;
    },
    { dependsOn: ['document'], editor }
  );

  React.useEffect(() => {
    const rt = rtOf(editor);
    rt.alive = true;
    return () => {
      rt.alive = false;
      stopFairies(editor);
    };
  }, [editor]);

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-background">
      <style>{KEYFRAMES}</style>
      <UserDirectoryProvider initialUsers={USERS}>
        <EditorRoot editor={editor}>
          <header className="flex shrink-0 items-center gap-2 border-b bg-background/95 px-4 py-2 backdrop-blur-xs">
            <span className="truncate text-sm font-semibold tracking-tight">
              Board Fairies
            </span>
            <span
              aria-live="polite"
              className="mr-auto shrink-0 rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-muted-foreground tabular-nums"
            >
              {stats}
            </span>
            <PillBtn
              aria-label="Undo"
              className="h-7"
              disabled={!canUndo}
              onClick={undo}
            >
              <Undo2Icon className="size-3.5" />
              <span className="hidden min-[440px]:inline">Undo</span>
            </PillBtn>
            <PillBtn
              aria-label="Reset"
              className="h-7"
              onClick={() => {
                stopFairies(editor, true, true);
                const next = initialDoc();
                editor.update((tx) => {
                  rootsReplace(tx, undefined, next.children);
                  for (const [name, children] of Object.entries(next.roots)) {
                    rootsReplace(tx, name, children);
                  }
                });
              }}
            >
              <RotateCcwIcon className="size-3.5" />
              <span className="hidden min-[440px]:inline">Reset</span>
            </PillBtn>
          </header>
          <EditorFrame className="min-h-0 flex-1">
            <EditorContainer className="h-full overflow-y-auto overscroll-contain bg-background">
              <Editor
                aria-label="Board Fairies workspace"
                className="mx-auto max-w-5xl px-3 pt-2.5 pb-4 text-base sm:px-6"
                variant="none"
              />
            </EditorContainer>
          </EditorFrame>
        </EditorRoot>
      </UserDirectoryProvider>
    </div>
  );
}
