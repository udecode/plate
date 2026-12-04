import {
  createEditorView,
  type Descendant,
  ElementApi,
  NodeApi,
  type Path,
  type Point,
  type Range,
} from 'platejs';
import { AuthoredPlugin, projectAuthoredDocument } from 'platejs/authored';
import type { Editor } from 'platejs/react';

import {
  MEETING_ANCHORS,
  MEETING_OWNERS_HEADING,
  MEETING_OWNERS_LINES,
  type MeetingAnchorId,
  type MeetingLensId,
  type MeetingSegment,
  type MeetingTurn,
  type MeetingVaultRef,
} from '@/registry/examples/values/meeting-to-spec-value';

/** Author and change id on every tracked Enhance suggestion. */
export const MEETING_ENHANCE_ID = 'meeting-enhance';

/** Stands in for one `[[wikilink]]` while the tail is diffed as text. */
const REF_MARK = '\uE000';

type Hunk = Readonly<{
  end: number;
  insert: string;
  start: number;
}>;

/** One shorthand bullet: the bold anchor stays, the tail after it gets rewritten. */
export type MeetingBullet = Readonly<{
  anchor: MeetingAnchorId;
  anchorText: string;
  blockId?: string;
  path: Path;
  tail: string;
  tailStart: number;
}>;

export type MeetingEnhanceResult = Readonly<{
  addedWords: number;
  bullets: number;
  hunks: number;
  links: number;
  removedWords: number;
}>;

const countWords = (text: string) =>
  text.replaceAll(REF_MARK, ' ').trim()
    ? text.replaceAll(REF_MARK, ' ').trim().split(/\s+/u).length
    : 0;

const tokenize = (text: string) =>
  text.match(/\s+|[\p{L}\p{N}$%<>.,/]+|[^\s]/gu) ?? [];

/** Word-level LCS diff of `before` into `after`, as hunks on `before` offsets. */
export const diffTail = (before: string, after: string): readonly Hunk[] => {
  const a = tokenize(before);
  const b = tokenize(after);
  const stride = b.length + 1;
  const lcs = new Uint16Array((a.length + 1) * stride);

  for (let i = a.length - 1; i >= 0; i -= 1) {
    for (let j = b.length - 1; j >= 0; j -= 1) {
      lcs[i * stride + j] =
        a[i] === b[j]
          ? lcs[(i + 1) * stride + j + 1] + 1
          : Math.max(lcs[(i + 1) * stride + j], lcs[i * stride + j + 1]);
    }
  }

  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  let offset = 0;
  let open: { end: number; insert: string; start: number } | null = null;

  const flush = () => {
    if (open && (open.end > open.start || open.insert)) hunks.push(open);
    open = null;
  };

  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      flush();
      offset += a[i].length;
      i += 1;
      j += 1;
      continue;
    }

    open ??= { end: offset, insert: '', start: offset };

    if (
      j >= b.length ||
      (i < a.length && lcs[(i + 1) * stride + j] >= lcs[i * stride + j + 1])
    ) {
      offset += a[i].length;
      open.end = offset;
      i += 1;
    } else {
      open.insert += b[j];
      j += 1;
    }
  }

  flush();

  // A lone space between two hunks reads as noise, so fold it into one phrase.
  const merged: Hunk[] = [];

  for (const hunk of hunks) {
    const prev = merged.at(-1);
    const gap = prev ? before.slice(prev.end, hunk.start) : '';

    if (prev && !gap.trim()) {
      merged[merged.length - 1] = {
        end: hunk.end,
        insert: prev.insert + gap + hunk.insert,
        start: prev.start,
      };
    } else {
      merged.push(hunk);
    }
  }

  return merged;
};

const projected = (editor: Editor, projection: 'accepted' | 'proposed') => {
  const raw = editor.read.value();
  const result = editor.plugin(AuthoredPlugin).installed
    ? projectAuthoredDocument(raw, { editor, projection })
    : null;
  const document = result?.ok ? result.document : raw;

  return Array.isArray(document) ? document : document.children;
};

const anchorFor = (text: string) =>
  MEETING_ANCHORS.find((anchor) => text.toLowerCase().includes(anchor.match));

/**
 * Reads the accepted document, so a bullet the user edited before Enhance is
 * expanded from its current tail and its current bold phrase.
 */
export const readMeetingBullets = (
  editor: Editor
): readonly MeetingBullet[] => {
  const bullets: MeetingBullet[] = [];
  const seen = new Set<MeetingAnchorId>();

  projected(editor, 'accepted').forEach((block, index) => {
    if (!ElementApi.isElement(block)) return;

    let offset = 0;
    let tailStart = -1;
    let anchorText = '';

    for (const [leaf] of NodeApi.texts(block)) {
      offset += leaf.text.length;
      if (leaf.bold && leaf.text.trim()) {
        anchorText += leaf.text;
        tailStart = offset;
      }
    }

    const anchor = tailStart === -1 ? undefined : anchorFor(anchorText);

    if (!anchor || seen.has(anchor.id)) return;

    seen.add(anchor.id);
    bullets.push({
      anchor: anchor.id,
      anchorText,
      blockId: typeof block.id === 'string' ? block.id : undefined,
      path: [index],
      tail: NodeApi.string(block).slice(tailStart),
      tailStart,
    });
  });

  return bullets;
};

/** Point at `offset` inside a block, biased past leaf boundaries, plus whether it sits in bold text. */
const pointAt = (
  children: readonly Descendant[],
  blockIndex: number,
  offset: number
): { bold: boolean; point: Point } | null => {
  const block = children[blockIndex];

  if (!block || !ElementApi.isElement(block)) return null;

  let remaining = offset;
  let last: { bold: boolean; point: Point } | null = null;

  for (const [leaf, path] of NodeApi.texts(block)) {
    const bold = leaf.bold === true;

    if (remaining < leaf.text.length) {
      return {
        bold,
        point: { offset: remaining, path: [blockIndex, ...path] },
      };
    }
    remaining -= leaf.text.length;
    last = {
      bold,
      point: { offset: leaf.text.length, path: [blockIndex, ...path] },
    };
  }

  return last;
};

const toTarget = (segments: readonly MeetingSegment[]) => ({
  refs: segments.flatMap((segment) =>
    typeof segment === 'string' ? [] : [segment]
  ),
  text: segments
    .map((segment) => (typeof segment === 'string' ? segment : REF_MARK))
    .join(''),
});

const referenceNode = (segment: Readonly<{ label: string; ref: string }>) => ({
  children: [{ text: '' }],
  label: segment.label,
  ref: segment.ref,
  type: 'reference',
});

/** The pending Enhance change, if any. */
export const readMeetingChange = (editor: Editor) =>
  editor.plugin(AuthoredPlugin).installed
    ? editor.plugin(AuthoredPlugin).read.change(MEETING_ENHANCE_ID)
    : undefined;

/**
 * Proposes the expanded spec as one tracked `AuthoredPlugin` change: red
 * deletes on each shorthand tail, green inserts around the untouched bold
 * anchor, real `reference` wikilinks and, for the PRD lens, an owners block.
 */
export const applyMeetingEnhance = (
  editor: Editor,
  lens: MeetingLensId = 'prd',
  overrides: Readonly<
    Partial<Record<MeetingAnchorId, readonly MeetingSegment[]>>
  > = {}
): MeetingEnhanceResult => {
  const bullets = readMeetingBullets(editor);
  const existing = readMeetingChange(editor);
  let addedWords = 0;
  let removedWords = 0;
  let hunkCount = 0;
  let links = 0;

  const plans = bullets.map((bullet) => {
    const segments =
      overrides[bullet.anchor] ??
      MEETING_ANCHORS.find((anchor) => anchor.id === bullet.anchor)?.expansions[
        lens
      ] ??
      [];
    const target = toTarget(segments);
    const hunks = diffTail(bullet.tail, target.text);
    let refIndex = 0;

    links += target.refs.length;
    hunkCount += hunks.length;

    return {
      bullet,
      hunks: hunks.map((hunk) => {
        removedWords += countWords(bullet.tail.slice(hunk.start, hunk.end));
        addedWords += countWords(hunk.insert);
        const pieces = hunk.insert.split(REF_MARK);
        const refs = target.refs.slice(refIndex, refIndex + pieces.length - 1);
        refIndex += pieces.length - 1;
        return { ...hunk, pieces, refs };
      }),
    };
  });

  const lastBullet = bullets.at(-1);
  const hasOwners = projected(editor, 'accepted').some(
    (block) =>
      ElementApi.isElement(block) &&
      NodeApi.string(block) === MEETING_OWNERS_HEADING
  );
  const owners = lens === 'prd' && lastBullet && !hasOwners ? lastBullet : null;

  if (hunkCount === 0 && !owners) {
    return { addedWords, bullets: 0, hunks: 0, links: 0, removedWords };
  }

  createEditorView(editor, { authorId: MEETING_ENHANCE_ID }).update((tx) => {
    tx.history.newBatch();
    if (existing) tx.plugin(AuthoredPlugin).withdraw([existing]);
    tx.plugin(AuthoredPlugin).propose({
      changeId: MEETING_ENHANCE_ID,
      data: { reason: `Enhance · ${lens}` },
    });

    if (owners) {
      const source = projected(editor, 'accepted')[owners.path[0]];
      const listProps =
        source && ElementApi.isElement(source)
          ? {
              indent: source.indent,
              listId: source.listId,
              listType: source.listType,
            }
          : {};
      tx.nodes.insert(
        [
          {
            children: [{ text: MEETING_OWNERS_HEADING }],
            level: 2,
            type: 'heading',
          },
          ...MEETING_OWNERS_LINES.map((line) => ({
            ...listProps,
            children: [{ text: line }],
            type: 'paragraph',
          })),
        ],
        { at: [owners.path[0] + 1] }
      );
      hunkCount += 1;
      addedWords += MEETING_OWNERS_LINES.reduce(
        (sum, line) => sum + countWords(line),
        countWords(MEETING_OWNERS_HEADING)
      );
    }

    // A propose view reads the proposed projection, where struck text is
    // hidden. Walking end-to-start keeps every earlier offset exact.
    for (const plan of plans.toReversed()) {
      const blockIndex = plan.bullet.path[0];
      const base = plan.bullet.tailStart;
      const at = (offset: number) =>
        pointAt(tx.value().children, blockIndex, base + offset);

      for (const hunk of plan.hunks.toReversed()) {
        const anchor = at(hunk.start);
        const focus = at(hunk.end);

        if (hunk.end > hunk.start && anchor && focus) {
          tx.text.delete({ at: { anchor: anchor.point, focus: focus.point } });
        }

        let cursor = hunk.start;

        hunk.pieces.forEach((piece, index) => {
          const ref = index > 0 ? hunk.refs[index - 1] : undefined;
          const target = at(cursor);

          if (!target) return;
          // The text after a wikilink rides in the same insert: mid-update,
          // the void has no trailing leaf yet to type into.
          if (ref) {
            tx.nodes.insert(
              piece
                ? [referenceNode(ref), { text: piece }]
                : referenceNode(ref),
              { at: target.point }
            );
          } else if (target.bold) {
            // Typing into the anchor's leaf would make the expansion bold too.
            tx.nodes.insert({ text: piece }, { at: target.point });
          } else if (piece) {
            tx.text.insert(piece, { at: target.point });
          }
          cursor += piece.length;
        });
      }
    }
  });

  return {
    addedWords,
    bullets: bullets.length,
    hunks: hunkCount,
    links,
    removedWords,
  };
};

/**
 * Accepts or rejects the whole Enhance change in one undoable step. Reject
 * withdraws Enhance's own proposal, so the shorthand returns with no held
 * verdict marks on it.
 */
export const decideMeetingEnhance = (
  editor: Editor,
  action: 'accept' | 'reject'
) => {
  const change = readMeetingChange(editor);

  if (!change) return false;

  const view =
    action === 'accept'
      ? editor
      : createEditorView(editor, { authorId: MEETING_ENHANCE_ID });

  view.update((tx) => {
    tx.history.newBatch();
    if (action === 'accept') {
      tx.plugin(AuthoredPlugin).decide([{ action, changes: [change] }]);
    } else {
      tx.plugin(AuthoredPlugin).withdraw([change]);
    }
  });

  return true;
};

/** Range over a bullet's bold anchor, for focusing it from the transcript. */
export const readAnchorRange = (
  editor: Editor,
  anchorId: MeetingAnchorId
): Range | null => {
  const bullet = readMeetingBullets(editor).find(
    (item) => item.anchor === anchorId
  );
  const block = bullet && editor.read.value().children[bullet.path[0]];

  if (!bullet || !block || !ElementApi.isElement(block)) return null;

  let anchor: Point | null = null;
  let focus: Point | null = null;

  for (const [leaf, path] of NodeApi.texts(block)) {
    if (!leaf.bold || !leaf.text) continue;
    anchor ??= { offset: 0, path: [bullet.path[0], ...path] };
    focus = { offset: leaf.text.length, path: [bullet.path[0], ...path] };
  }

  return anchor && focus ? { anchor, focus } : null;
};

/** Distinct `[[wikilink]]` targets in the proposed document. */
export const readMeetingLinks = (editor: Editor): readonly string[] => {
  const refs = new Set<string>();

  for (const block of projected(editor, 'proposed')) {
    if (!ElementApi.isElement(block)) continue;
    for (const [node] of NodeApi.elements(block)) {
      if (node.type === 'reference' && typeof node.ref === 'string') {
        refs.add(node.ref);
      }
    }
  }

  return [...refs];
};

const CITATION = /· \d{2}:\d{2}/u;

/** Anchors whose bullet now cites the transcript, pending or accepted. */
export const readGroundedAnchors = (editor: Editor) => {
  const grounded = new Set<MeetingAnchorId>();

  for (const block of projected(editor, 'proposed')) {
    const text = ElementApi.isElement(block) ? NodeApi.string(block) : '';
    const anchor = CITATION.test(text) ? anchorFor(text) : undefined;

    if (anchor) grounded.add(anchor.id);
  }

  return grounded;
};

const WIKILINK = /\[\[([a-z0-9-]+)(?:\|([^\]]+))?\]\]/gu;

const parseSegments = (
  text: string,
  labels: Readonly<Record<MeetingVaultRef, string>>
): MeetingSegment[] => {
  const segments: MeetingSegment[] = [];
  let cursor = 0;

  for (const match of text.matchAll(WIKILINK)) {
    const ref = match[1] as MeetingVaultRef;

    if (!(ref in labels)) continue;
    segments.push(text.slice(cursor, match.index));
    segments.push({ label: match[2] ?? labels[ref], ref });
    cursor = match.index + match[0].length;
  }
  segments.push(text.slice(cursor));

  return segments.filter((segment) => segment !== '');
};

/**
 * Optional bring-your-own-key expansion through any OpenAI-compatible
 * `/chat/completions` endpoint, called straight from the browser. Returns
 * only tails it could parse, so missing anchors fall back to the lens copy.
 */
export const fetchMeetingExpansions = async ({
  apiKey,
  bullets,
  endpoint,
  labels,
  lens,
  model,
  signal,
  transcript,
}: Readonly<{
  apiKey: string;
  bullets: readonly MeetingBullet[];
  endpoint: string;
  labels: Readonly<Record<MeetingVaultRef, string>>;
  lens: MeetingLensId;
  model: string;
  signal?: AbortSignal;
  transcript: readonly MeetingTurn[];
}>): Promise<Partial<Record<MeetingAnchorId, MeetingSegment[]>>> => {
  const response = await fetch(
    `${endpoint.replace(/\/$/, '')}/chat/completions`,
    {
      body: JSON.stringify({
        messages: [
          {
            content: `Expand meeting shorthand into a ${lens} spec. For each bullet, rewrite only the text after the bold phrase. Keep every number. Cite one transcript timestamp as " · mm:ss". Link vault notes as [[slug]] using only: ${Object.keys(labels).join(', ')}. Reply with a JSON object mapping bullet id to the new tail, starting with a space or colon.`,
            role: 'system',
          },
          {
            content: JSON.stringify({
              bullets: bullets.map((bullet) => ({
                bold: bullet.anchorText,
                id: bullet.anchor,
                tail: bullet.tail,
              })),
              transcript: transcript.map(
                (turn) => `${turn.at} ${turn.speaker}: ${turn.text}`
              ),
            }),
            role: 'user',
          },
        ],
        model,
        response_format: { type: 'json_object' },
      }),
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
      },
      method: 'POST',
      signal,
    }
  );

  if (!response.ok) throw new Error(`Model returned ${response.status}`);

  const body: { choices?: Array<{ message?: { content?: string } }> } =
    await response.json();
  const parsed: unknown = JSON.parse(
    body.choices?.[0]?.message?.content ?? '{}'
  );
  const result: Partial<Record<MeetingAnchorId, MeetingSegment[]>> = {};

  if (!parsed || typeof parsed !== 'object') return result;

  for (const bullet of bullets) {
    const tail = Reflect.get(parsed, bullet.anchor);

    if (typeof tail === 'string' && tail.trim()) {
      result[bullet.anchor] = parseSegments(tail, labels);
    }
  }

  return result;
};
