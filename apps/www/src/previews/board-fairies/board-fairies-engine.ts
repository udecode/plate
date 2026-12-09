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

/** Stable identifier for one of the three board agent fairies. */
export type BoardFairyId = 'milo' | 'pip' | 'sera';

/** Lifecycle phase of a fairy on the board. */
export type BoardFairyPhase = 'done' | 'dragging' | 'flying' | 'idle';

/** Role specification and visual identity for a board agent fairy. */
export type BoardFairyProfile = Readonly<{
  accent: string;
  accentSoft: string;
  authorId: string;
  id: BoardFairyId;
  name: string;
  role: string;
  tagline: string;
}>;

/** Live animated pose of a fairy in board coordinates. */
export type BoardFairyPose = Readonly<{
  accent: string;
  activeShapeId: string | null;
  angle: number;
  id: BoardFairyId;
  lookX: number;
  lookY: number;
  phase: BoardFairyPhase;
  status: string;
  /** The status in a word, for a badge too narrow for its count or quote. */
  task: string;
  trail: readonly BoardPlace[];
  wingSpeed: number;
  x: number;
  y: number;
}>;

/** Temporary animated arrow preview while Milo flies between two notes. */
export type BoardFairyArrowPreview = Readonly<{
  color: string;
  from: BoardPlace;
  label: string;
  to: BoardPlace;
}>;

/** Sticky note snapshot read from a live Plate board root. */
export type BoardFairyNote = Readonly<{
  center: BoardPlace;
  fill: string;
  height: number;
  id: string;
  key: NodeKey;
  place: BoardPlace;
  text: string;
  width: number;
}>;

/** Planned target slot for a sticky note during Pip's cluster pass. */
export type BoardFairyClusterMove = Readonly<{
  column: 'launch' | 'ship';
  from: BoardPlace;
  noteId: string;
  to: BoardPlace;
}>;

/** Planned frame wrapping an organized lane of sticky notes. */
export type BoardFairyFramePlan = Readonly<{
  column: 'launch' | 'ship';
  height: number;
  name: string;
  width: number;
  x: number;
  y: number;
}>;

/** Complete spatial reorganization plan for Pip. */
export type BoardFairyClusterPlan = Readonly<{
  frames: readonly BoardFairyFramePlan[];
  moves: readonly BoardFairyClusterMove[];
}>;

/** Planned bound arrow connecting two sticky notes during Milo's pass. */
export type BoardFairyArrowPlan = Readonly<{
  endAnchor: readonly [number, number];
  endNoteId: string;
  label: string;
  startAnchor: readonly [number, number];
  startNoteId: string;
  strokeColor: 'blue' | 'green' | 'orange' | 'violet';
}>;

/** Structured summary synthesized from live sticky notes for Sera's pass. */
export type BoardFairySummaryPlan = Readonly<{
  changeId: string;
  noteIds: readonly string[];
  text: string;
  tokens: readonly string[];
}>;

/** Canonical profiles for the three board fairies. */
export const BOARD_FAIRIES: readonly BoardFairyProfile[] = [
  {
    accent: '#7c3aed',
    accentSoft: 'rgba(124, 58, 237, 0.14)',
    authorId: 'fairy-pip',
    id: 'pip',
    name: 'Pip',
    role: 'Cluster',
    tagline: 'Groups stickies into clean lanes',
  },
  {
    accent: '#ea580c',
    accentSoft: 'rgba(234, 88, 12, 0.14)',
    authorId: 'fairy-milo',
    id: 'milo',
    name: 'Milo',
    role: 'Connect',
    tagline: 'Wires bound arrows between notes',
  },
  {
    accent: '#059669',
    accentSoft: 'rgba(5, 150, 105, 0.14)',
    authorId: 'fairy-sera',
    id: 'sera',
    name: 'Sera',
    role: 'Summarize',
    tagline: 'Drafts a live Plate summary block',
  },
];

/** Default changeId used when Sera drafts the live document summary. */
export const FAIRY_SUMMARY_CHANGE_ID = 'fairy-sera-summary';

/** Default block id for the live summary paragraph under the board. */
export const FAIRY_SUMMARY_BLOCK_ID = 'fairies-summary-body';

/** Placeholder shown in the summary block before Sera drafts into it. */
export const FAIRY_SUMMARY_PLACEHOLDER =
  'Drop Sera onto the sticky cluster to synthesize a live sprint summary here.';

const SHIP_FRAME_NAME = 'Ship Now';
const LAUNCH_FRAME_NAME = 'Unblock & Launch';

const LANE_LAYOUT = {
  frameMarginX: 16,
  frameMarginY: 14,
  frameTop: 34,
  launchX: 298,
  noteGapY: 14,
  noteHeight: 72,
  noteWidth: 152,
  shipX: 40,
} as const;

const LAUNCH_KEYWORDS = [
  'block',
  'cold',
  'cut',
  'export',
  'gate',
  'launch',
  'pdf',
  'perf',
  'price',
  'pricing',
  'pro',
  'unblock',
  'worker',
];

/** A relation Milo draws between two sticky notes, by shape id. */
export type BoardFairyRelation = Readonly<{
  end: string;
  label: string;
  start: string;
  strokeColor: BoardFairyArrowPlan['strokeColor'];
}>;

/**
 * What a host answers for the fairies in place of their stock answers, as a
 * model behind them would.
 */
export type BoardFairyBrief = Readonly<{
  /** The relations Milo draws between notes. */
  relations?: readonly BoardFairyRelation[];
  /** Writes Sera's summary from the note texts of each lane. */
  summarize?: (
    lanes: Readonly<{ launch: readonly string[]; ship: readonly string[] }>
  ) => string;
}>;

const CURATED_ARROWS: readonly BoardFairyRelation[] = [
  {
    end: 'note-auth',
    label: 'speeds up',
    start: 'note-perf',
    strokeColor: 'orange',
  },
  {
    end: 'note-export',
    label: 'feeds',
    start: 'note-sync',
    strokeColor: 'blue',
  },
  {
    end: 'note-pricing',
    label: 'unlocks',
    start: 'note-mobile',
    strokeColor: 'violet',
  },
];

/** Find the first Plate board block key in the editor document. */
export const findBoardBlockKey = (
  editor: Editor,
  preferredId?: string
): NodeKey | null => {
  const boardType = editor.plugin(BaseBoardPlugin).schema.type;

  if (preferredId) {
    const entry = editor.read.nodes.byId(preferredId);

    if (
      entry &&
      ElementApi.isElement(entry.node) &&
      entry.node.type === boardType
    ) {
      return editor.key(entry.node);
    }
  }

  for (const node of editor.read.value().children) {
    if (ElementApi.isElement(node) && node.type === boardType) {
      return editor.key(node);
    }
  }

  return null;
};

/** Read all live sticky notes from a Plate board block. */
export const readBoardNotes = (
  editor: Editor,
  boardKey: NodeKey
): BoardFairyNote[] => {
  const members = editor.plugin(BaseBoardPlugin).read.shapes(boardKey);

  return members.flatMap((entry) => {
    if (entry.kind !== 'shape' || entry.node.type !== 'boardNote') return [];

    const text = NodeApi.string(entry.node).trim();
    const fill =
      typeof entry.node.fill === 'string' ? entry.node.fill : 'yellow';

    return [
      {
        center: {
          x: entry.place.x + entry.size.width / 2,
          y: entry.place.y + entry.size.height / 2,
        },
        fill,
        height: entry.size.height,
        id: entry.id,
        key: entry.key,
        place: entry.place,
        text,
        width: entry.size.width,
      },
    ];
  });
};

/** Classify whether a sticky note belongs in the Ship Now or Unblock & Launch lane. */
export const classifyNoteLane = (note: BoardFairyNote): 'launch' | 'ship' => {
  const lower = note.text.toLowerCase();

  if (
    note.fill === 'orange' ||
    note.fill === 'violet' ||
    note.fill === 'green'
  ) {
    return 'launch';
  }
  if (LAUNCH_KEYWORDS.some((keyword) => lower.includes(keyword))) {
    return 'launch';
  }

  return 'ship';
};

const distanceSq = (a: BoardPlace, b: BoardPlace): number => {
  const dx = a.x - b.x;
  const dy = a.y - b.y;

  return dx * dx + dy * dy;
};

const sortByFocusNote = (
  notes: readonly BoardFairyNote[],
  focusPoint: BoardPlace | null
): BoardFairyNote[] => {
  if (!focusPoint || notes.length <= 1) return [...notes];

  let nearestIndex = 0;
  let nearestDistance = Number.POSITIVE_INFINITY;

  for (let i = 0; i < notes.length; i += 1) {
    const dist = distanceSq(notes[i].center, focusPoint);

    if (dist < nearestDistance) {
      nearestDistance = dist;
      nearestIndex = i;
    }
  }

  const ordered = [...notes];
  const [first] = ordered.splice(nearestIndex, 1);

  return [first, ...ordered];
};

/** Plan Pip's cluster layout and enclosing frames for all notes on the board. */
export const planFairyCluster = (
  notes: readonly BoardFairyNote[],
  focusPoint: BoardPlace | null = null
): BoardFairyClusterPlan => {
  if (notes.length === 0) {
    return { frames: [], moves: [] };
  }

  const shipNotes: BoardFairyNote[] = [];
  const launchNotes: BoardFairyNote[] = [];

  for (const note of notes) {
    if (classifyNoteLane(note) === 'launch') launchNotes.push(note);
    else shipNotes.push(note);
  }

  // Keep two balanced visual columns even if a user adds custom notes.
  while (shipNotes.length > launchNotes.length + 2) {
    const moved = shipNotes.pop();

    if (moved) launchNotes.push(moved);
  }
  while (launchNotes.length > shipNotes.length + 2) {
    const moved = launchNotes.pop();

    if (moved) shipNotes.push(moved);
  }

  const buildLaneMoves = (
    laneNotes: readonly BoardFairyNote[],
    column: 'launch' | 'ship',
    x: number
  ): BoardFairyClusterMove[] => {
    let cursorY = LANE_LAYOUT.frameTop + LANE_LAYOUT.frameMarginY;

    return laneNotes.map((note) => {
      const target = { x, y: cursorY };

      cursorY +=
        Math.max(note.height, LANE_LAYOUT.noteHeight) + LANE_LAYOUT.noteGapY;

      return {
        column,
        from: note.place,
        noteId: note.id,
        to: target,
      };
    });
  };

  const shipMoves = buildLaneMoves(shipNotes, 'ship', LANE_LAYOUT.shipX);
  const launchMoves = buildLaneMoves(
    launchNotes,
    'launch',
    LANE_LAYOUT.launchX
  );
  const allMoves = [...shipMoves, ...launchMoves];
  const noteById = new Map(notes.map((note) => [note.id, note]));

  const orderedIds = new Set(
    sortByFocusNote(notes, focusPoint).map((note) => note.id)
  );
  const moves = [...orderedIds].flatMap((id) => {
    const match = allMoves.find((move) => move.noteId === id);

    return match ? [match] : [];
  });

  const buildFrame = (
    laneMoves: readonly BoardFairyClusterMove[],
    column: 'launch' | 'ship',
    name: string,
    laneX: number
  ): BoardFairyFramePlan | null => {
    if (laneMoves.length === 0) return null;

    const maxWidth = Math.max(
      LANE_LAYOUT.noteWidth,
      ...laneMoves.map((move) => noteById.get(move.noteId)?.width ?? 0)
    );
    const lastMove = laneMoves.at(-1);

    if (!lastMove) return null;
    const lastHeight =
      noteById.get(lastMove.noteId)?.height ?? LANE_LAYOUT.noteHeight;
    const bottomY = lastMove.to.y + lastHeight + LANE_LAYOUT.frameMarginY;

    return {
      column,
      height: bottomY - LANE_LAYOUT.frameTop,
      name,
      width: maxWidth + LANE_LAYOUT.frameMarginX * 2,
      x: laneX - LANE_LAYOUT.frameMarginX,
      y: LANE_LAYOUT.frameTop,
    };
  };

  const frames = [
    buildFrame(shipMoves, 'ship', SHIP_FRAME_NAME, LANE_LAYOUT.shipX),
    buildFrame(launchMoves, 'launch', LAUNCH_FRAME_NAME, LANE_LAYOUT.launchX),
  ].filter((frame): frame is BoardFairyFramePlan => frame !== null);

  return { frames, moves };
};

const hasExistingBoundArrow = (
  members: readonly BoardMemberEntry[],
  startNoteId: string,
  endNoteId: string
): boolean =>
  members.some(
    (entry) =>
      entry.kind === 'arrow' &&
      'shape' in entry.start &&
      'shape' in entry.end &&
      ((entry.start.shape === startNoteId && entry.end.shape === endNoteId) ||
        (entry.start.shape === endNoteId && entry.end.shape === startNoteId))
  );

const pickArrowAnchors = (
  start: BoardFairyNote,
  end: BoardFairyNote
): Readonly<{
  endAnchor: readonly [number, number];
  startAnchor: readonly [number, number];
}> => {
  const dx = end.center.x - start.center.x;
  const dy = end.center.y - start.center.y;

  if (Math.abs(dx) >= Math.abs(dy)) {
    return dx >= 0
      ? { endAnchor: [0, 0.5], startAnchor: [1, 0.5] }
      : { endAnchor: [1, 0.5], startAnchor: [0, 0.5] };
  }

  return dy >= 0
    ? { endAnchor: [0.5, 0], startAnchor: [0.5, 1] }
    : { endAnchor: [0.5, 1], startAnchor: [0.5, 0] };
};

/** Plan bound arrows Milo should draw between sticky notes on the board. */
export const planFairyArrows = (
  notes: readonly BoardFairyNote[],
  existingMembers: readonly BoardMemberEntry[],
  focusPoint: BoardPlace | null = null,
  relations: readonly BoardFairyRelation[] = CURATED_ARROWS
): BoardFairyArrowPlan[] => {
  if (notes.length < 2) return [];

  const noteById = new Map(notes.map((note) => [note.id, note]));
  const planned: BoardFairyArrowPlan[] = [];
  const plannedPairs = new Set<string>();

  const addPair = (
    start: BoardFairyNote,
    end: BoardFairyNote,
    label: string,
    strokeColor: BoardFairyArrowPlan['strokeColor']
  ) => {
    if (start.id === end.id) return;

    const pairKey = [start.id, end.id].sort().join('::');

    if (
      plannedPairs.has(pairKey) ||
      hasExistingBoundArrow(existingMembers, start.id, end.id)
    ) {
      return;
    }

    plannedPairs.add(pairKey);
    const { endAnchor, startAnchor } = pickArrowAnchors(start, end);

    planned.push({
      endAnchor,
      endNoteId: end.id,
      label,
      startAnchor,
      startNoteId: start.id,
      strokeColor,
    });
  };

  for (const curated of relations) {
    const start = noteById.get(curated.start);
    const end = noteById.get(curated.end);

    if (start && end) {
      addPair(start, end, curated.label, curated.strokeColor);
    }
  }

  // Also wire any custom user-added sticky note to its closest peer.
  const curatedIds = new Set(
    relations.flatMap((item) => [item.start, item.end])
  );
  const extraNotes = notes.filter((note) => !curatedIds.has(note.id));

  for (const extra of extraNotes) {
    let closest: BoardFairyNote | null = null;
    let bestDist = Number.POSITIVE_INFINITY;

    for (const candidate of notes) {
      if (candidate.id === extra.id) continue;

      const dist = distanceSq(extra.center, candidate.center);

      if (dist < bestDist) {
        bestDist = dist;
        closest = candidate;
      }
    }

    if (closest) {
      addPair(extra, closest, 'relates', 'green');
    }
  }

  if (planned.length <= 1 || !focusPoint) return planned;

  return [...planned].sort((a, b) => {
    const aStart = noteById.get(a.startNoteId)?.center ?? focusPoint;
    const bStart = noteById.get(b.startNoteId)?.center ?? focusPoint;

    return distanceSq(aStart, focusPoint) - distanceSq(bStart, focusPoint);
  });
};

const formatList = (items: readonly string[]): string => {
  if (items.length === 0) return '';
  if (items.length === 1) return items[0];
  if (items.length === 2) return `${items[0]} and ${items[1]}`;

  return `${items.slice(0, -1).join(', ')}, and ${items.at(-1)}`;
};

/** Synthesize a concise live summary from current board sticky notes for Sera. */
export const planFairySummary = (
  notes: readonly BoardFairyNote[],
  focusPoint: BoardPlace | null = null,
  summarize?: BoardFairyBrief['summarize']
): BoardFairySummaryPlan => {
  const ordered = sortByFocusNote(notes, focusPoint);
  const shipItems: string[] = [];
  const launchItems: string[] = [];

  for (const note of notes) {
    const clean = note.text.replace(/[.!?]+$/, '').trim();

    if (!clean) continue;
    if (classifyNoteLane(note) === 'launch') launchItems.push(clean);
    else shipItems.push(clean);
  }

  const parts: string[] = [];

  if (shipItems.length > 0) {
    parts.push(`Ship first: ${formatList(shipItems)}.`);
  }
  if (launchItems.length > 0) {
    parts.push(`Unblock before launch: ${formatList(launchItems)}.`);
  }

  const text =
    parts.length === 0
      ? 'Add sticky notes to the board and drop Sera to synthesize a summary.'
      : (summarize?.({ launch: launchItems, ship: shipItems }) ??
        parts.join(' '));

  const tokens = text
    .split(/\s+/)
    .filter(Boolean)
    .map((word, index) => (index === 0 ? word : ` ${word}`));

  return {
    changeId: FAIRY_SUMMARY_CHANGE_ID,
    noteIds: ordered.map((note) => note.id),
    text,
    tokens,
  };
};

/** Smooth quadratic flight interpolation between two board coordinates. */
export const interpolateFairyFlight = (
  from: BoardPlace,
  to: BoardPlace,
  progress: number,
  arcLift = 36
): Readonly<{ angle: number; point: BoardPlace }> => {
  const t = Math.max(0, Math.min(1, progress));
  // Smooth ease-in-out cubic curve.
  const eased = t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const dist = Math.hypot(dx, dy);
  const lift = Math.min(arcLift, Math.max(12, dist * 0.22));
  const control: BoardPlace = {
    x: (from.x + to.x) / 2,
    y: (from.y + to.y) / 2 - lift,
  };
  const inv = 1 - eased;
  const x =
    inv * inv * from.x + 2 * inv * eased * control.x + eased * eased * to.x;
  const y =
    inv * inv * from.y + 2 * inv * eased * control.y + eased * eased * to.y;
  const tangentX =
    2 * inv * (control.x - from.x) + 2 * eased * (to.x - control.x);
  const tangentY =
    2 * inv * (control.y - from.y) + 2 * eased * (to.y - control.y);
  const angle =
    Math.hypot(tangentX, tangentY) > 0.01 ? Math.atan2(tangentY, tangentX) : 0;

  return { angle, point: { x, y } };
};

/** Move a sticky note on the Plate board to an absolute board coordinate. */
export const moveBoardNoteTo = (
  editor: Editor,
  noteId: string,
  target: BoardPlace,
  historyMode: 'merge' | 'newBatch' = 'newBatch'
): boolean => {
  const current = editor.plugin(BaseBoardPlugin).read.shape(noteId);

  if (current?.kind !== 'shape') return false;

  const deltaX = target.x - current.place.x;
  const deltaY = target.y - current.place.y;

  if (Math.abs(deltaX) < 0.5 && Math.abs(deltaY) < 0.5) return false;

  editor.update((tx) => {
    if (historyMode === 'merge') tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(BaseBoardPlugin).move([noteId], { x: deltaX, y: deltaY });
  });

  return true;
};

/** Ensure a named cluster frame exists on the board without creating duplicates. */
export const ensureBoardClusterFrame = (
  editor: Editor,
  boardKey: NodeKey,
  frame: BoardFairyFramePlan
): string | null => {
  const existing = editor
    .plugin(BaseBoardPlugin)
    .read.shapes(boardKey)
    .find((entry) => entry.kind === 'frame' && entry.node.name === frame.name);

  if (existing?.kind === 'frame') {
    editor.update((tx) => {
      tx.history.merge();
      tx.plugin(BaseBoardPlugin).resize(existing.id, {
        height: frame.height,
        width: frame.width,
        x: frame.x,
        y: frame.y,
      });
    });

    return existing.id;
  }

  let createdId: string | undefined;

  editor.update((tx) => {
    tx.history.merge();
    createdId = tx.plugin(BaseBoardFramePlugin).insert(
      {
        height: frame.height,
        name: frame.name,
        width: frame.width,
        x: frame.x,
        y: frame.y,
      },
      { board: boardKey }
    );
  });

  return createdId ?? null;
};

/** Commit a real bound arrow between two sticky notes on the Plate board. */
export const commitFairyArrow = (
  editor: Editor,
  boardKey: NodeKey,
  plan: BoardFairyArrowPlan
): string | null => {
  const members = editor.plugin(BaseBoardPlugin).read.shapes(boardKey);

  if (hasExistingBoundArrow(members, plan.startNoteId, plan.endNoteId)) {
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

const findSummaryBlockPath = (
  editor: Editor,
  blockId: string
): readonly number[] | null => editor.read.nodes.byId(blockId)?.path ?? null;

/** Clear any prior summary text and begin Sera's authored suggestion stream. */
export const resetSummaryBlockForDraft = (
  editor: Editor,
  blockId = FAIRY_SUMMARY_BLOCK_ID
): boolean => {
  const path = findSummaryBlockPath(editor, blockId);

  if (!path) return false;

  const authored = editor.plugin(AuthoredPlugin);

  if (authored.installed) {
    const existing = authored.read.change(FAIRY_SUMMARY_CHANGE_ID);

    if (existing) {
      editor.update((tx) => {
        tx.history.newBatch();
        tx.plugin(AuthoredPlugin).decide([
          { action: 'reject', changes: [existing] },
        ]);
      });
    }
  }

  const nextPath = findSummaryBlockPath(editor, blockId);

  if (!nextPath) return false;

  const block = editor.read.nodes.get(nextPath)?.[0];

  if (!block || !ElementApi.isElement(block)) return false;

  const currentText = NodeApi.string(block);

  if (currentText.length === 0) return true;

  const blockStart = editor.read.points.start(nextPath);
  const blockEnd = editor.read.points.end(nextPath);

  if (!blockStart || !blockEnd) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.text.delete({ at: { anchor: blockStart, focus: blockEnd } });
  });

  return true;
};

/** Accept or reject Sera's pending authored summary proposal in one step. */
export const decideFairySummary = (
  editor: Editor,
  action: 'accept' | 'reject',
  changeId = FAIRY_SUMMARY_CHANGE_ID
): boolean => {
  const authored = editor.plugin(AuthoredPlugin);

  if (!authored.installed) return false;

  const existing = authored.read.change(changeId);

  if (!existing) return false;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide([{ action, changes: [existing] }]);
  });

  return true;
};

/** Append one streamed token to Sera's authored summary paragraph. */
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
  const blockId = options.blockId ?? FAIRY_SUMMARY_BLOCK_ID;
  const path = findSummaryBlockPath(editor, blockId);

  if (!path) return false;

  const endPoint = editor.read.points.end(path);

  if (!endPoint) return false;

  const authorId = options.authorId ?? 'fairy-sera';
  const changeId = options.changeId ?? FAIRY_SUMMARY_CHANGE_ID;

  createEditorView(editor, { authorId }).update((tx) => {
    if (options.mergeHistory) tx.history.merge();
    else tx.history.newBatch();
    tx.plugin(AuthoredPlugin).propose({
      changeId,
      data: {
        reason: `Synthesized from ${options.noteCount ?? 6} board stickies`,
      },
    });
    tx.text.insert(token, { at: endPoint });
  });

  return true;
};
