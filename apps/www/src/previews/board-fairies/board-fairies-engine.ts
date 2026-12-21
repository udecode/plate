import {
  createEditorView,
  type Editor,
  ElementApi,
  NodeApi,
  type NodeKey,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import {
  BaseBoardArrowPlugin,
  BaseBoardFramePlugin,
  BaseBoardPlugin,
  type BoardMemberEntry,
  type BoardPlace,
} from 'platejs/board';

import { paint } from '@/registry/components/editor/board-styles';

export type BoardFairyId = 'milo' | 'pip' | 'sera';

export type BoardFairyPose = Readonly<{
  lookX: number;
  lookY: number;
  phase: 'done' | 'flying' | 'idle';
  status: string;
  trail: readonly BoardPlace[];
  wingSpeed: number;
  x: number;
  y: number;
}>;

export type BoardFairyNote = Readonly<{
  fill: string;
  height: number;
  id: string;
  place: BoardPlace;
  text: string;
  width: number;
}>;

export type FairiesState = Readonly<{
  arrowPreview: Readonly<{
    color: string;
    from: BoardPlace;
    label: string;
    to: BoardPlace;
  }> | null;
  highlights: Readonly<Partial<Record<string, string>>>;
  poses: Readonly<Record<BoardFairyId, BoardFairyPose>>;
  streaming: boolean;
}>;

export const BOARD_FAIRIES = [
  {
    accent: '#7c3aed',
    id: 'pip',
    launchX: 132,
    name: 'Pip',
    perchX: 76,
    role: 'Cluster',
    tagline: 'Groups stickies into clean lanes',
  },
  {
    accent: '#ea580c',
    id: 'milo',
    launchX: 245,
    name: 'Milo',
    perchX: 250,
    role: 'Connect',
    tagline: 'Wires bound arrows between notes',
  },
  {
    accent: '#059669',
    id: 'sera',
    launchX: 356,
    name: 'Sera',
    perchX: 434,
    role: 'Summarize',
    tagline: 'Drafts a live Plate summary block',
  },
] as const;

export const FAIRY_BY_ID = {
  milo: BOARD_FAIRIES[1],
  pip: BOARD_FAIRIES[0],
  sera: BOARD_FAIRIES[2],
} as const;

export const FAIRY_SUMMARY_CHANGE_ID = 'fairy-sera-summary';
export const FAIRY_SUMMARY_BLOCK_ID = 'fairies-summary-body';
export const FAIRY_SUMMARY_PLACEHOLDER =
  'Drop Sera onto the sticky cluster to synthesize a live sprint summary here.';

const LAUNCH_FILLS = new Set(['green', 'orange', 'violet']);
const LAUNCH_KEYWORDS =
  /\b(block|cold|cut|export|gate|launch|pdf|perf|price|pricing|pro|unblock|worker)/i;
const CURATED_ARROWS = [
  ['note-perf', 'note-auth', 'speeds up', 'orange'],
  ['note-sync', 'note-export', 'feeds', 'blue'],
  ['note-mobile', 'note-pricing', 'unlocks', 'violet'],
] as const;
const CANCELLED = new Error('fairy-cancelled');

type ArrowColor = 'blue' | 'green' | 'orange' | 'violet';

const anchorOf = (n: BoardFairyNote, ax: number, ay: number): BoardPlace => ({
  x: n.place.x + n.width * ax,
  y: n.place.y + n.height * ay,
});
const centerOf = (n: BoardFairyNote) => anchorOf(n, 0.5, 0.5);
const distSq = (a: BoardPlace, b: BoardPlace) =>
  (a.x - b.x) ** 2 + (a.y - b.y) ** 2;
const easeInOut = (t: number) =>
  t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
const shapesOf = (editor: Editor, boardKey: NodeKey) =>
  editor.plugin(BaseBoardPlugin).read.shapes(boardKey);

export const findBoardBlockKey = (
  editor: Editor,
  preferredId?: string
): NodeKey | null => {
  const boardType = editor.plugin(BaseBoardPlugin).schema.type;
  const pref = preferredId ? editor.read.nodes.byId(preferredId)?.node : null;
  const target =
    pref && ElementApi.isElement(pref) && pref.type === boardType
      ? pref
      : editor.read
          .value()
          .children.find(
            (n) => ElementApi.isElement(n) && n.type === boardType
          );

  return target ? editor.key(target) : null;
};

const toFairyNote = (entry: BoardMemberEntry): BoardFairyNote | null =>
  entry.kind === 'shape' && entry.node.type === 'boardNote'
    ? {
        fill: typeof entry.node.fill === 'string' ? entry.node.fill : 'yellow',
        height: entry.size.height,
        id: entry.id,
        place: entry.place,
        text: NodeApi.string(entry.node).trim(),
        width: entry.size.width,
      }
    : null;

const readBoardNote = (editor: Editor, noteId: string) => {
  const entry = editor.plugin(BaseBoardPlugin).read.shape(noteId);

  return entry ? toFairyNote(entry) : null;
};

export const readBoardNotes = (editor: Editor, boardKey: NodeKey) =>
  shapesOf(editor, boardKey)
    .map(toFairyNote)
    .filter((n): n is BoardFairyNote => n !== null);

const classifyLane = (note: BoardFairyNote): 'launch' | 'ship' =>
  LAUNCH_FILLS.has(note.fill) || LAUNCH_KEYWORDS.test(note.text)
    ? 'launch'
    : 'ship';

const prioritizeNearest = (
  notes: readonly BoardFairyNote[],
  focus: BoardPlace | null
) => {
  if (!focus || notes.length <= 1) return [...notes];
  let best = 0;

  for (let i = 1; i < notes.length; i += 1) {
    if (
      distSq(centerOf(notes[i]), focus) < distSq(centerOf(notes[best]), focus)
    ) {
      best = i;
    }
  }
  const ordered = [...notes];

  return [...ordered.splice(best, 1), ...ordered];
};

export const planFairyCluster = (
  notes: readonly BoardFairyNote[],
  focusPoint: BoardPlace | null = null
) => {
  const lanes: Record<'launch' | 'ship', BoardFairyNote[]> = {
    launch: [],
    ship: [],
  };

  for (const note of notes) lanes[classifyLane(note)].push(note);
  while (lanes.ship.length > lanes.launch.length + 2) {
    const m = lanes.ship.pop();

    if (m) lanes.launch.push(m);
  }
  while (lanes.launch.length > lanes.ship.length + 2) {
    const m = lanes.launch.pop();

    if (m) lanes.ship.push(m);
  }

  const moveById = new Map<
    string,
    {
      column: 'launch' | 'ship';
      from: BoardPlace;
      noteId: string;
      to: BoardPlace;
    }
  >();
  const frames = (
    [
      ['ship', 'Ship Now', 40],
      ['launch', 'Unblock & Launch', 298],
    ] as const
  ).flatMap(([column, name, x]) => {
    if (lanes[column].length === 0) return [];
    let y = 48;
    let maxW = 152;

    for (const note of lanes[column]) {
      moveById.set(note.id, {
        column,
        from: note.place,
        noteId: note.id,
        to: { x, y },
      });
      maxW = Math.max(maxW, note.width);
      y += Math.max(note.height, 72) + 14;
    }

    return [
      { column, height: y - 34, name, width: maxW + 32, x: x - 16, y: 34 },
    ];
  });

  return {
    frames,
    moves: prioritizeNearest(notes, focusPoint)
      .map((n) => moveById.get(n.id))
      .filter((m) => m !== undefined),
  };
};

const hasBoundArrow = (
  members: readonly BoardMemberEntry[],
  a: string,
  b: string
) =>
  members.some(
    (e) =>
      e.kind === 'arrow' &&
      'shape' in e.start &&
      'shape' in e.end &&
      ((e.start.shape === a && e.end.shape === b) ||
        (e.start.shape === b && e.end.shape === a))
  );

const pickArrowAnchors = (start: BoardFairyNote, end: BoardFairyNote) => {
  const dx = centerOf(end).x - centerOf(start).x;
  const dy = centerOf(end).y - centerOf(start).y;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { endAnchor: [0, 0.5] as const, startAnchor: [1, 0.5] as const }
      : { endAnchor: [1, 0.5] as const, startAnchor: [0, 0.5] as const };
  }

  return dy >= 0
    ? { endAnchor: [0.5, 0] as const, startAnchor: [0.5, 1] as const }
    : { endAnchor: [0.5, 1] as const, startAnchor: [0.5, 0] as const };
};

export const planFairyArrows = (
  notes: readonly BoardFairyNote[],
  existingMembers: readonly BoardMemberEntry[],
  focusPoint: BoardPlace | null = null
) => {
  if (notes.length < 2) return [];
  const byId = new Map(notes.map((n) => [n.id, n]));
  const curatedIds = new Set<string>(
    CURATED_ARROWS.flatMap(([s, e]) => [s, e])
  );
  const pairs: Array<readonly [string, string, string, ArrowColor]> = [
    ...CURATED_ARROWS,
  ];

  for (const n of notes) {
    if (curatedIds.has(n.id)) continue;
    const [closest] = notes
      .filter((c) => c.id !== n.id)
      .toSorted(
        (a, b) =>
          distSq(centerOf(n), centerOf(a)) - distSq(centerOf(n), centerOf(b))
      );

    if (closest) pairs.push([n.id, closest.id, 'relates', 'green']);
  }

  const seen = new Set<string>();
  const planned = pairs.flatMap(([sId, eId, label, strokeColor]) => {
    const start = byId.get(sId);
    const end = byId.get(eId);
    const key = sId < eId ? `${sId}::${eId}` : `${eId}::${sId}`;

    if (
      !start ||
      !end ||
      sId === eId ||
      seen.has(key) ||
      hasBoundArrow(existingMembers, sId, eId)
    ) {
      return [];
    }
    seen.add(key);

    return [
      {
        ...pickArrowAnchors(start, end),
        endNoteId: eId,
        label,
        startNoteId: sId,
        strokeColor,
      },
    ];
  });

  if (planned.length <= 1 || !focusPoint) return planned;

  return planned.toSorted((a, b) => {
    const sa = byId.get(a.startNoteId);
    const sb = byId.get(b.startNoteId);

    return (
      distSq(sa ? centerOf(sa) : focusPoint, focusPoint) -
      distSq(sb ? centerOf(sb) : focusPoint, focusPoint)
    );
  });
};

const formatList = (items: readonly string[]) =>
  items.length <= 2
    ? items.join(' and ')
    : `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;

export const planFairySummary = (
  notes: readonly BoardFairyNote[],
  focusPoint: BoardPlace | null = null
) => {
  const ship: string[] = [];
  const launch: string[] = [];

  for (const note of notes) {
    const clean = note.text.replace(/[.!?]+$/, '').trim();

    if (clean) (classifyLane(note) === 'launch' ? launch : ship).push(clean);
  }
  const text =
    [
      ship.length > 0 && `Ship first: ${formatList(ship)}.`,
      launch.length > 0 && `Unblock before launch: ${formatList(launch)}.`,
    ]
      .filter(Boolean)
      .join(' ') ||
    'Add sticky notes to the board and drop Sera to synthesize a summary.';

  return {
    changeId: FAIRY_SUMMARY_CHANGE_ID,
    noteIds: prioritizeNearest(notes, focusPoint).map((n) => n.id),
    text,
    tokens: text
      .split(/\s+/)
      .filter(Boolean)
      .map((w, i) => (i === 0 ? w : ` ${w}`)),
  };
};

export const moveBoardNoteTo = (
  editor: Editor,
  noteId: string,
  target: BoardPlace,
  historyMode: 'merge' | 'newBatch' = 'newBatch'
): boolean => {
  const cur = editor.plugin(BaseBoardPlugin).read.shape(noteId);

  if (cur?.kind !== 'shape') return false;
  const delta = { x: target.x - cur.place.x, y: target.y - cur.place.y };

  if (Math.abs(delta.x) < 0.5 && Math.abs(delta.y) < 0.5) return false;
  editor.update((tx) => {
    if (historyMode === 'merge') tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(BaseBoardPlugin).move([noteId], delta);
  });

  return true;
};

export const ensureBoardClusterFrame = (
  editor: Editor,
  boardKey: NodeKey,
  {
    height,
    name,
    width,
    x,
    y,
  }: ReturnType<typeof planFairyCluster>['frames'][number]
): string | null => {
  const existing = shapesOf(editor, boardKey).find(
    (e) => e.kind === 'frame' && e.node.name === name
  );
  const rect = { height, width, x, y };
  let id: string | undefined;

  editor.update((tx) => {
    tx.history.merge();
    if (existing?.kind === 'frame') {
      ({ id } = existing);
      tx.plugin(BaseBoardPlugin).resize(id, rect);
    } else {
      id = tx
        .plugin(BaseBoardFramePlugin)
        .insert({ ...rect, name }, { board: boardKey });
    }
  });

  return id ?? null;
};

export const commitFairyArrow = (
  editor: Editor,
  boardKey: NodeKey,
  plan: ReturnType<typeof planFairyArrows>[number]
): string | null => {
  if (
    hasBoundArrow(shapesOf(editor, boardKey), plan.startNoteId, plan.endNoteId)
  ) {
    return null;
  }
  let arrowId: string | undefined;

  editor.update((tx) => {
    tx.history.newBatch();
    arrowId = tx.plugin(BaseBoardArrowPlugin).insert(
      {
        children: [{ children: [{ text: plan.label }], type: 'paragraph' }],
        end: { anchor: plan.endAnchor, shape: plan.endNoteId },
        start: { anchor: plan.startAnchor, shape: plan.startNoteId },
        strokeColor: plan.strokeColor,
        strokeWidth: 'm',
        textSize: 's',
      },
      { board: boardKey }
    );
  });

  return arrowId ?? null;
};

export const decideFairySummary = (
  editor: Editor,
  action: 'accept' | 'reject',
  changeId = FAIRY_SUMMARY_CHANGE_ID
): boolean => {
  const authored = editor.plugin(AuthoredPlugin);
  const existing = authored.installed ? authored.read.change(changeId) : null;

  if (!existing) return false;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [existing] }]);
  });

  return true;
};

export const resetSummaryBlockForDraft = (
  editor: Editor,
  blockId = FAIRY_SUMMARY_BLOCK_ID
): boolean => {
  if (!editor.read.nodes.byId(blockId)) return false;
  decideFairySummary(editor, 'reject');
  const entry = editor.read.nodes.byId(blockId);

  if (!entry || !ElementApi.isElement(entry.node)) return false;
  if (NodeApi.string(entry.node).length === 0) return true;
  const anchor = editor.read.points.start(entry.path);
  const focus = editor.read.points.end(entry.path);

  if (!anchor || !focus) return false;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.text.delete({ at: { anchor, focus } });
  });

  return true;
};

export const appendSummaryDraftToken = (
  editor: Editor,
  token: string,
  options: Readonly<{
    authorId?: string;
    blockId?: string;
    changeId?: string;
    mergeHistory?: boolean;
    noteCount?: number;
  }> = {}
): boolean => {
  const path = editor.read.nodes.byId(
    options.blockId ?? FAIRY_SUMMARY_BLOCK_ID
  )?.path;
  const at = path ? editor.read.points.end(path) : null;

  if (!at) return false;
  createEditorView(editor, {
    authorId: options.authorId ?? 'fairy-sera',
  }).update((tx) => {
    if (options.mergeHistory) tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(AuthoredPlugin).propose({
      changeId: options.changeId ?? FAIRY_SUMMARY_CHANGE_ID,
      data: {
        reason: `Synthesized from ${options.noteCount ?? 6} board stickies`,
      },
    });
    tx.text.insert(token, { at });
  });

  return true;
};

export async function runFairyFlight({
  boardId,
  editor,
  fairyId,
  isCancelled,
  patch,
  startPoint,
  summaryBlockId,
}: Readonly<{
  boardId: string;
  editor: Editor;
  fairyId: BoardFairyId;
  isCancelled: () => boolean;
  patch: (fn: (s: FairiesState) => Partial<FairiesState>) => void;
  startPoint: BoardPlace;
  summaryBlockId: string;
}>): Promise<void> {
  const boardKey = findBoardBlockKey(editor, boardId);

  if (!boardKey) return;
  const profile = FAIRY_BY_ID[fairyId];
  const perch = { x: profile.perchX, y: 342 };
  let cursor = startPoint;
  let trail: BoardPlace[] = [startPoint];
  let activeHighlight: string | null = null;

  const animate = (
    durationMs: number,
    onFrame?: (progress: number, now: number) => void
  ) =>
    new Promise<void>((resolve, reject) => {
      const start = performance.now();
      const tick = (now: number) => {
        if (isCancelled()) {
          reject(CANCELLED);

          return;
        }
        const p = Math.min(1, (now - start) / Math.max(16, durationMs));

        onFrame?.(p, now);
        if (p >= 1) {
          resolve();

          return;
        }
        requestAnimationFrame(tick);
      };

      requestAnimationFrame(tick);
    });

  const highlight = (shapeId: string | null) => {
    const prevId = activeHighlight;

    activeHighlight = shapeId;
    if (!prevId && !shapeId) return;
    patch((s) => {
      const next = { ...s.highlights };

      if (prevId && prevId !== shapeId) delete next[prevId];
      if (shapeId) next[shapeId] = profile.accent;

      return { highlights: next };
    });
  };

  const setPose = (update: Partial<BoardFairyPose>) =>
    patch((s) => ({
      poses: { ...s.poses, [fairyId]: { ...s.poses[fairyId], ...update } },
    }));

  const fly = async (
    to: BoardPlace,
    status: string,
    durationMs: number,
    opts?: Readonly<{
      arcLift?: number;
      onStep?: (point: BoardPlace, progress: number) => void;
      wingSpeed?: number;
    }>
  ) => {
    const from = cursor;
    const lift = Math.min(
      opts?.arcLift ?? 32,
      Math.max(12, Math.hypot(to.x - from.x, to.y - from.y) * 0.22)
    );
    const cx = (from.x + to.x) / 2;
    const cy = (from.y + to.y) / 2 - lift;
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    let lastTrail = 0;

    await animate(durationMs, (p, now) => {
      const e = easeInOut(p);
      const inv = 1 - e;
      const pt = {
        x: inv * inv * from.x + 2 * inv * e * cx + e * e * to.x,
        y: inv * inv * from.y + 2 * inv * e * cy + e * e * to.y,
      };

      if (now - lastTrail >= 36 || p >= 1) {
        lastTrail = now;
        trail = [...trail.slice(-6), pt];
      }
      setPose({
        lookX: Math.cos(angle) * 2.2,
        lookY: Math.sin(angle) * 1.6,
        phase: 'flying',
        status,
        trail,
        wingSpeed: opts?.wingSpeed ?? 2.6,
        x: pt.x,
        y: pt.y,
      });
      opts?.onStep?.(pt, p);
    });
    cursor = to;
  };

  const finish = (status: string, lookX = 0, lookY = 0) =>
    setPose({
      lookX,
      lookY,
      phase: 'done',
      status,
      trail: [],
      wingSpeed: 1,
      x: perch.x,
      y: perch.y,
    });

  try {
    if (fairyId === 'pip') {
      const plan = planFairyCluster(
        readBoardNotes(editor, boardKey),
        startPoint
      );
      let batchStarted = false;

      for (const [i, move] of plan.moves.entries()) {
        const note = readBoardNote(editor, move.noteId);

        if (!note) continue;
        const settled =
          Math.hypot(note.place.x - move.to.x, note.place.y - move.to.y) < 3;

        await fly(
          anchorOf(note, 0.5, 0.74),
          `sorting ${i + 1}/${plan.moves.length}`,
          settled ? 140 : 210
        );
        if (settled) continue;

        highlight(note.id);
        const origin = note.place;
        let lastCommit = 0;

        await fly(
          {
            x: move.to.x + note.width * 0.5,
            y: move.to.y + note.height * 0.74,
          },
          move.column === 'ship' ? 'lane: Ship Now' : 'lane: Unblock',
          250,
          {
            arcLift: 14,
            onStep: (_pt, p) => {
              if (p - lastCommit < 0.16 && p < 1) return;
              lastCommit = p;
              const e = easeInOut(p);

              moveBoardNoteTo(
                editor,
                note.id,
                {
                  x: origin.x + (move.to.x - origin.x) * e,
                  y: origin.y + (move.to.y - origin.y) * e,
                },
                batchStarted ? 'merge' : 'newBatch'
              );
              batchStarted = true;
            },
            wingSpeed: 3.2,
          }
        );
        highlight(null);
      }

      for (const frame of plan.frames) {
        await fly(
          { x: frame.x + frame.width - 14, y: frame.y + 8 },
          `framing ${frame.name}`,
          220
        );
        ensureBoardClusterFrame(editor, boardKey, frame);
      }
      await fly(perch, 'grouped', 240, { arcLift: 20, wingSpeed: 1.6 });
      finish('grouped', 0, 0.4);
    } else if (fairyId === 'milo') {
      const plans = planFairyArrows(
        readBoardNotes(editor, boardKey),
        shapesOf(editor, boardKey),
        startPoint
      );
      let drawn = 0;

      for (const [i, plan] of plans.entries()) {
        const a = readBoardNote(editor, plan.startNoteId);
        const b = readBoardNote(editor, plan.endNoteId);

        if (!a || !b) continue;
        const from = anchorOf(a, plan.startAnchor[0], plan.startAnchor[1]);
        const to = anchorOf(b, plan.endAnchor[0], plan.endAnchor[1]);

        await fly(from, `linking ${i + 1}/${plans.length}`, 230);
        highlight(a.id);
        const color = paint(plan.strokeColor);

        await fly(to, `arrow: "${plan.label}"`, 360, {
          arcLift: 12,
          onStep: (pt) =>
            patch(() => ({
              arrowPreview: { color, from, label: plan.label, to: pt },
            })),
          wingSpeed: 3.1,
        });
        patch(() => ({ arrowPreview: null }));
        highlight(null);

        const freshA = readBoardNote(editor, plan.startNoteId);
        const freshB = readBoardNote(editor, plan.endNoteId);

        if (
          commitFairyArrow(
            editor,
            boardKey,
            freshA && freshB
              ? { ...plan, ...pickArrowAnchors(freshA, freshB) }
              : plan
          )
        ) {
          drawn += 1;
        }
      }
      const status = drawn > 0 ? `${drawn} arrows` : 'linked';

      await fly(perch, status, 240, { arcLift: 22, wingSpeed: 1.6 });
      finish(status);
    } else {
      const initial = planFairySummary(
        readBoardNotes(editor, boardKey),
        startPoint
      );

      for (const [i, id] of initial.noteIds.entries()) {
        const note = readBoardNote(editor, id);

        if (!note) continue;
        await fly(
          { x: note.place.x + note.width * 0.5, y: note.place.y - 4 },
          `reading ${i + 1}/${initial.noteIds.length}`,
          185,
          { arcLift: 24, wingSpeed: 2.8 }
        );
        highlight(note.id);
        await animate(90);
        highlight(null);
      }

      const freshNotes = readBoardNotes(editor, boardKey);
      const summary = planFairySummary(freshNotes, startPoint);

      await fly(perch, 'drafting summary…', 260, {
        arcLift: 24,
        wingSpeed: 2.4,
      });
      patch(() => ({ streaming: true }));
      resetSummaryBlockForDraft(editor, summaryBlockId);

      for (const [i, token] of summary.tokens.entries()) {
        if (isCancelled()) throw CANCELLED;
        appendSummaryDraftToken(editor, token, {
          blockId: summaryBlockId,
          changeId: summary.changeId,
          mergeHistory: i > 0,
          noteCount: freshNotes.length,
        });
        setPose({
          lookX: -0.6,
          lookY: 1.8,
          phase: 'flying',
          status: 'drafting summary…',
          wingSpeed: 2.2,
          x: perch.x - (i % 2 === 0 ? 4 : -4),
          y: perch.y + (i % 2 === 0 ? 2 : -2),
        });
        await animate(58);
      }

      patch(() => ({ streaming: false }));
      finish('drafted', -0.4, 1.4);
    }
  } catch (error) {
    if (error !== CANCELLED) throw error;
  } finally {
    highlight(null);
    if (fairyId === 'milo') patch(() => ({ arrowPreview: null }));
    if (fairyId === 'sera') patch(() => ({ streaming: false }));
  }
}
