import {
  createEditorView,
  type Editor,
  ElementApi,
  NodeApi,
  type Point,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseInkPlugin } from 'platejs/ink';

import {
  buildInkPreviewSvg,
  classifyInkSteerMarks,
  classifyInkSteerStroke,
  diffInkSteerWords,
  type InkSteerHunk,
} from './ink-steer-chat-geometry';
import {
  BaseInkSteerCardPlugin,
  createInitialInkSteerPlanValue,
  DEFAULT_PROSE,
  INK_STEER_CARD_ID,
  INK_STEER_CARD_TYPE,
  INK_STEER_DRAFT_CARD,
  type InkSteerByokConfig,
  type InkSteerCardData,
  type InkSteerGestureKind,
  inkSteerMonthlyRate,
  type InkSteerOutcome,
  type InkSteerPreview,
  type InkSteerProseRewrite,
  type InkSteerRewrites,
  type InkSteerSectionKey,
  type InkSteerTarget,
  type InkSteerTurn,
  isInkSteerCardData,
  isRecord,
  PROSE_KEYS,
  SECTION_LABELS,
  SECTION_OF_BLOCK,
  SECTION_ORDER,
  SECTIONS,
  STEERED_CARD,
} from './ink-steer-chat-plan';

export {
  BaseInkSteerCardPlugin,
  buildInkPreviewSvg,
  classifyInkSteerMarks,
  classifyInkSteerStroke,
  createInitialInkSteerPlanValue,
  diffInkSteerWords,
  INK_STEER_CARD_ID,
  INK_STEER_CARD_TYPE,
  INK_STEER_DRAFT_CARD,
  type InkSteerByokConfig,
  type InkSteerCardData,
  type InkSteerGestureKind,
  type InkSteerHunk,
  inkSteerMonthlyRate,
  type InkSteerOutcome,
  type InkSteerPreview,
  type InkSteerProseRewrite,
  type InkSteerRewrites,
  type InkSteerSectionKey,
  type InkSteerTarget,
  type InkSteerTurn,
  isInkSteerCardData,
  SECTION_LABELS,
  SECTION_OF_BLOCK,
};

const pointIn = (
  entry: Readonly<{ node: unknown; path: Point['path'] }> | null | undefined,
  offset: number
): Point | null => {
  if (!entry || !ElementApi.isElement(entry.node)) return null;

  let remaining = offset;
  let last: Point | null = null;

  for (const [text, path] of NodeApi.texts(entry.node)) {
    last = { offset: text.text.length, path: [...entry.path, ...path] };
    if (remaining <= text.text.length) {
      return { offset: remaining, path: [...entry.path, ...path] };
    }
    remaining -= text.text.length;
  }

  return last;
};

const textOf = (editor: Editor, blockId: string) => {
  const entry = editor.read.nodes.byId(blockId);

  return entry ? NodeApi.string(entry.node) : '';
};

const cardEntry = (editor: Editor) => {
  const entry = editor.read.nodes.byId(INK_STEER_CARD_ID);

  return entry &&
    ElementApi.isElement(entry.node) &&
    isInkSteerCardData(entry.node.card)
    ? {
        card: entry.node.card,
        path: entry.path,
        pending: isInkSteerCardData(entry.node.pendingSteer)
          ? entry.node.pendingSteer
          : null,
      }
    : null;
};

/** Read the card and its pending AI proposal from the document. */
export const readInkSteerCard = (editor: Editor) => cardEntry(editor);

const wantsCut = (instruction: string) =>
  /\b(?:delete|remove|cut (?:it )?(?:completely|entirely))\b/iu.test(
    instruction
  );

/**
 * Deterministic rewrites for the marked sections. The note can cut a prose
 * section outright and nudge the card with `monthly`, `blue` or a `$` price.
 */
export const planInkSteerRewrites = (
  targets: readonly InkSteerTarget[],
  instruction = ''
): InkSteerRewrites => {
  const rewrites: {
    -readonly [K in keyof InkSteerRewrites]: InkSteerRewrites[K];
  } = {};

  for (const target of targets) {
    if (target.section === 'card') {
      let card: InkSteerCardData = STEERED_CARD;

      if (/\bmonthly\b/iu.test(instruction)) {
        card = {
          ...card,
          badge: 'Monthly',
          interval: 'monthly',
          planName: 'Pro Plan',
        };
      }
      if (/\bblue\b/iu.test(instruction)) {
        card = { ...card, ctaStyle: 'blue-pill' };
      }

      const price = /\$\s?(\d{2,4})/u.exec(instruction)?.[1];

      if (price) card = { ...card, monthlyPrice: Number(price) };
      rewrites.card = card;
    } else {
      rewrites[target.section] = wantsCut(instruction)
        ? 'delete'
        : DEFAULT_PROSE[target.section];
    }
  }

  return rewrites;
};

/**
 * Turn the marked targets into one undoable AI turn: tracked word-level diffs
 * on the marked prose blocks only, a pending card proposal on the card, and the
 * steering strokes digitized so they dim behind the diff.
 */
export const applyScopedInkSteer = (
  editor: Editor,
  targets: readonly InkSteerTarget[],
  instruction = '',
  byokOverride?: InkSteerRewrites | null
): InkSteerOutcome => {
  const planned = planInkSteerRewrites(targets, instruction);
  const rewrites: InkSteerRewrites = byokOverride
    ? Object.fromEntries(
        Object.entries({ ...planned, ...byokOverride }).filter(
          ([key]) => key in planned
        )
      )
    : planned;
  const markIds = [...new Set(targets.flatMap((target) => target.markIds))];
  const card = cardEntry(editor);
  const cardChanged = Boolean(rewrites.card && card);
  const edits: Array<{ blockId: string; hunks: InkSteerHunk[] }> = [];

  for (const key of PROSE_KEYS) {
    const rewrite = rewrites[key];

    if (!rewrite) continue;

    for (const part of ['heading', 'body'] as const) {
      const blockId = SECTIONS[key][part];
      const hunks = diffInkSteerWords(
        textOf(editor, blockId),
        rewrite === 'delete' ? '' : rewrite[part]
      );

      if (hunks.length > 0) edits.push({ blockId, hunks });
    }
  }

  const aiView = createEditorView(editor, { authorId: 'ai' });

  aiView.update((tx) => {
    tx.history.newBatch();
    if (rewrites.card && card) {
      tx.nodes.set({ pendingSteer: rewrites.card }, { at: card.path });
    }
    if (markIds.length > 0) {
      const ink = tx.plugin(BaseInkPlugin);
      const round = ink.submitRound(markIds, { status: 'pending' });

      ink.setDigitized(markIds, {
        at: Date.now(),
        by: 'ai',
        ...(round ? { roundId: round.id } : {}),
      });
    }
  });

  if (edits.length > 0) {
    aiView.update((tx) => {
      tx.history.merge();
      tx.plugin(AuthoredPlugin).propose({
        data: { reason: instruction.trim() || 'Steered by ink' },
      });

      for (const { blockId, hunks } of edits) {
        // Right to left, so offsets left of each hunk never move. The draft
        // drops proposed deletions until commit restores them as marks, so
        // the insertion goes where the deleted span started.
        for (const hunk of [...hunks].reverse()) {
          const start = pointIn(tx.nodes.byId(blockId), hunk.start);
          const end = pointIn(tx.nodes.byId(blockId), hunk.end);

          if (!start || !end) continue;
          if (hunk.end > hunk.start) {
            tx.text.delete({ at: { anchor: start, focus: end } });
          }
          if (hunk.insert) {
            const at = pointIn(tx.nodes.byId(blockId), hunk.start);

            if (at) tx.text.insert(hunk.insert, { at });
          }
        }
      }
    });
  }

  const editedBlockIds = edits.map(({ blockId }) => blockId);

  if (cardChanged) editedBlockIds.push(INK_STEER_CARD_ID);

  const touched = new Set(
    targets
      .map((target) => target.section)
      .filter((section) =>
        section === 'card' ? cardChanged : rewrites[section]
      )
  );
  const untouchedSections = SECTION_ORDER.length - touched.size;
  const parts = [...touched].map((section) => {
    if (section === 'card') return 'switched the card to annual self-serve';

    const rewrite = rewrites[section];

    return rewrite === 'delete'
      ? `cut ${SECTION_LABELS[section]}`
      : `rewrote ${SECTION_LABELS[section]} as “${rewrite?.heading.replace(/^\d+\.\s*/u, '')}”`;
  });

  return {
    cardChanged,
    editedBlockIds,
    summary:
      parts.length > 0
        ? `${parts.join(', ').replace(/^./u, (c) => c.toUpperCase())}. Unmarked sections stay as drafted.`
        : 'Nothing marked, so nothing changed.',
    untouchedSections,
  };
};

/** Accept or reject the card's pending proposal on its own. */
export const decideCardSteer = (
  editor: Editor,
  action: 'accept' | 'reject'
): boolean => {
  const card = cardEntry(editor);

  if (!card?.pending) return false;

  const { pending } = card;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set(
      action === 'accept'
        ? { card: pending, pendingSteer: null }
        : { pendingSteer: null },
      { at: card.path }
    );
  });

  return true;
};

const decideAll = (editor: Editor, action: 'accept' | 'reject') => {
  const card = cardEntry(editor);
  const pending = card?.pending;

  editor.update((tx) => {
    tx.history.newBatch();
    tx.plugin(AuthoredPlugin).decide({ action, all: true });
    if (card && pending) {
      tx.nodes.set(
        action === 'accept'
          ? { card: pending, pendingSteer: null }
          : { pendingSteer: null },
        { at: card.path }
      );
    }
  });
};

/** Commit every pending prose and card change in one undo step. */
export const acceptAllSteerChanges = (editor: Editor) =>
  decideAll(editor, 'accept');

/** Revert every pending prose and card change in one undo step. */
export const rejectAllSteerChanges = (editor: Editor) =>
  decideAll(editor, 'reject');

/** Update the committed card, e.g. from its interval toggle or seat stepper. */
export const updateInkSteerCard = (
  editor: Editor,
  patch: Partial<Pick<InkSteerCardData, 'interval' | 'seats'>>
) => {
  const card = cardEntry(editor);

  if (!card) return;

  const next = { ...card.card, ...patch };

  if (!isInkSteerCardData(next)) return;
  editor.update((tx) => {
    tx.history.newBatch();
    tx.nodes.set({ card: next }, { at: card.path });
  });
};

/** Count pending tracked changes plus a pending card proposal. */
export const countPendingSteer = (editor: Editor) =>
  editor.plugin(AuthoredPlugin).read.changes().items.length +
  (cardEntry(editor)?.pending ? 1 : 0);

const BYOK_SYSTEM_PROMPT = `You edit a billing launch plan. The user marked sections with a red pen. Rewrite ONLY the sections listed in "targets". Reply with a JSON object whose keys are a subset of the targets: "billing" | "failover" | "metrics" map to {"heading": string, "body": string} or the string "delete"; "card" maps to {"badge","ctaLabel","ctaStyle":"muted-rect"|"emerald-pill"|"blue-pill","interval":"monthly"|"annual","monthlyPrice":number,"planName","seats":integer,"subtitle","variant":"steered"}. Keep headings numbered like the originals. No prose outside the JSON.`;

const parseProse = (value: unknown): InkSteerProseRewrite | 'delete' | null => {
  if (value === 'delete') return 'delete';
  if (
    isRecord(value) &&
    typeof value.heading === 'string' &&
    typeof value.body === 'string' &&
    value.heading.trim() &&
    value.body.trim()
  ) {
    return { body: value.body.trim(), heading: value.heading.trim() };
  }

  return null;
};

/** Validate a model reply into rewrites for the requested sections only. */
export const validateInkSteerRewrites = (
  raw: unknown,
  sections: readonly InkSteerSectionKey[]
): InkSteerRewrites | null => {
  let value: unknown = raw;

  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (!isRecord(value)) return null;

  const out: {
    -readonly [K in keyof InkSteerRewrites]: InkSteerRewrites[K];
  } = {};

  for (const section of sections) {
    if (section === 'card') {
      const { card } = value;

      if (isInkSteerCardData(card)) out.card = { ...card, variant: 'steered' };
    } else {
      const prose = parseProse(value[section]);

      if (prose) out[section] = prose;
    }
  }

  return Object.keys(out).length > 0 ? out : null;
};

/**
 * Ask an OpenAI-compatible endpoint to rewrite the marked sections. The reply
 * passes the same validator as the offline plan and never runs as code.
 */
export const requestByokInkSteer = async (
  config: InkSteerByokConfig,
  editor: Editor,
  targets: readonly InkSteerTarget[],
  instruction: string,
  signal?: AbortSignal
): Promise<InkSteerRewrites | null> => {
  const sections = targets.map((target) => target.section);
  const context = Object.fromEntries(
    sections.map((section) =>
      section === 'card'
        ? ['card', cardEntry(editor)?.card ?? null]
        : [
            section,
            {
              body: textOf(editor, SECTIONS[section].body),
              heading: textOf(editor, SECTIONS[section].heading),
            },
          ]
    )
  );
  const response = await fetch(
    `${config.endpoint.replace(/\/+$/u, '')}/chat/completions`,
    {
      body: JSON.stringify({
        messages: [
          { content: BYOK_SYSTEM_PROMPT, role: 'system' },
          {
            content: JSON.stringify({
              current: context,
              note: instruction,
              targets: targets.map(({ gesture, section }) => ({
                gesture,
                section,
              })),
            }),
            role: 'user',
          },
        ],
        model: config.model,
        response_format: { type: 'json_object' },
        temperature: 0,
      }),
      headers: {
        Authorization: `Bearer ${config.apiKey}`,
        'Content-Type': 'application/json',
      },
      method: 'POST',
      signal,
    }
  );

  if (!response.ok) throw new Error(`AI request failed (${response.status})`);

  const payload: unknown = await response.json();
  const content =
    isRecord(payload) &&
    Array.isArray(payload.choices) &&
    isRecord(payload.choices[0]) &&
    isRecord(payload.choices[0].message)
      ? payload.choices[0].message.content
      : null;

  return validateInkSteerRewrites(content, sections);
};
