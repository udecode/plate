import { ElementApi, type Path, type Point, TextApi } from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import type { Editor } from 'platejs/react';

import {
  type SpanMatch,
  type VoiceClauseAction,
  findSpokenSpanInText,
} from '@/registry/lib/spoken-feedback';

/** Editor surface the block-level voice actions write through: live or staged. */
export type VoiceDocEditor = Pick<Editor, 'plugin' | 'read' | 'update'>;

export type BlockTextRun = Readonly<{
  end: number;
  path: Path;
  start: number;
  text: string;
}>;

const FLAG_NOTE = ' (flagged for review)';
const NUMBER_TOKEN = /\d+(?:[.,]\d+)?%?/g;

export const collectElementTextRuns = (
  node: unknown,
  basePath: Path
): readonly BlockTextRun[] => {
  const runs: BlockTextRun[] = [];
  let cursor = 0;

  const visit = (current: unknown, path: Path) => {
    if (TextApi.isText(current)) {
      const start = cursor;
      const end = start + current.text.length;

      runs.push({ end, path, start, text: current.text });
      cursor = end;
      return;
    }

    if (ElementApi.isElement(current)) {
      current.children.forEach((child, index) => {
        visit(child, [...path, index]);
      });
    }
  };

  visit(node, basePath);

  return runs;
};

export const resolveOffsetToPoint = (
  runs: readonly BlockTextRun[],
  offset: number,
  edge: 'end' | 'start',
  root?: string
): Point | null => {
  if (runs.length === 0) return null;

  for (const run of runs) {
    const inside =
      edge === 'start'
        ? offset >= run.start && offset < run.end
        : offset > run.start && offset <= run.end;

    if (inside) {
      return {
        offset: offset - run.start,
        path: run.path,
        ...(root ? { root } : {}),
      };
    }
  }

  const last = runs.at(-1);

  if (!last) return null;

  return {
    offset: offset <= 0 ? 0 : last.text.length,
    path: offset <= 0 ? runs[0].path : last.path,
    ...(root ? { root } : {}),
  };
};

export const expandDeleteWithSpace = (
  source: string,
  span: SpanMatch
): Readonly<{ end: number; start: number }> => {
  let { end, start } = span;

  if (end < source.length && source[end] === ' ') {
    end += 1;
  } else if (start > 0 && source[start - 1] === ' ') {
    start -= 1;
  }

  return { end, start };
};

export const describeActionLabel = (action: VoiceClauseAction): string => {
  switch (action.kind) {
    case 'board-add-note': {
      return `Pin note “${action.text}”`;
    }
    case 'board-rename-frame': {
      return `Rename frame → “${action.nextName}”`;
    }
    case 'delete': {
      return `Delete “${action.find}”`;
    }
    case 'flag': {
      return `Flag “${action.find}”`;
    }
    case 'format': {
      return `${action.mark === 'bold' ? 'Bold' : 'Italicize'} “${action.find}”`;
    }
    case 'insert': {
      return `Add “${action.text}”`;
    }
    case 'replace': {
      return `“${action.find}” → “${action.replacement}”`;
    }
    case 'set-value': {
      return `${action.subject} → ${action.value}`;
    }
    default: {
      const unreachable: never = action;

      return String(unreachable);
    }
  }
};

// Spoken targets such as "tighten the SLA to 99.95%" name a subject, not the
// exact text, so pick the number token closest to the subject mention.
export const findValueSpan = (
  source: string,
  subject: string,
  value: string
): SpanMatch | null => {
  const wantsPercent = value.endsWith('%');
  const subjectIndex = source.toLowerCase().indexOf(subject.toLowerCase());
  let best: SpanMatch | null = null;
  let bestDistance = Number.POSITIVE_INFINITY;

  for (const match of source.matchAll(NUMBER_TOKEN)) {
    if (match.index === undefined) continue;
    if (match[0].endsWith('%') !== wantsPercent) continue;

    const distance =
      subjectIndex === -1 ? match.index : Math.abs(match.index - subjectIndex);

    if (distance < bestDistance) {
      bestDistance = distance;
      best = {
        end: match.index + match[0].length,
        matchedText: match[0],
        start: match.index,
      };
    }
  }

  return best;
};

/**
 * Apply one parsed text action to a block as a tracked `AuthoredPlugin`
 * proposal. Works on live editors and on `WorkspaceBranch` staged docs.
 */
export const applyBlockVoiceAction = (
  editor: VoiceDocEditor,
  blockId: string,
  action: VoiceClauseAction
): boolean => {
  let applied = false;

  editor.update((tx) => {
    const entry = tx.nodes.byId(blockId);

    if (!entry || !ElementApi.isElement(entry.node)) return;

    const runs = collectElementTextRuns(entry.node, entry.path);
    const fullText = runs.map((run) => run.text).join('');

    const replaceSpan = (span: SpanMatch, replacement: string) => {
      const start = resolveOffsetToPoint(runs, span.start, 'start');
      const end = resolveOffsetToPoint(runs, span.end, 'end');

      if (!start || !end) return;

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.text.delete({ at: { anchor: start, focus: end } });

      const updated = tx.nodes.byId(blockId);

      if (!updated || !ElementApi.isElement(updated.node)) return;

      const nextRuns = collectElementTextRuns(updated.node, updated.path);
      const insertAt = resolveOffsetToPoint(nextRuns, span.start, 'start');

      if (!insertAt) return;

      tx.text.insert(replacement, { at: insertAt });
      applied = true;
    };

    if (action.kind === 'replace') {
      const span = findSpokenSpanInText(fullText, action.find);

      if (span) replaceSpan(span, action.replacement);
      return;
    }

    if (action.kind === 'set-value') {
      const span = findValueSpan(fullText, action.subject, action.value);

      if (span && span.matchedText !== action.value) {
        replaceSpan(span, action.value);
      }
      return;
    }

    if (action.kind === 'delete') {
      const span = findSpokenSpanInText(fullText, action.find);

      if (!span) return;

      const expanded = expandDeleteWithSpace(fullText, span);
      const start = resolveOffsetToPoint(runs, expanded.start, 'start');
      const end = resolveOffsetToPoint(runs, expanded.end, 'end');

      if (!start || !end) return;

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.text.delete({ at: { anchor: start, focus: end } });
      applied = true;
      return;
    }

    if (action.kind === 'format' || action.kind === 'flag') {
      const span = findSpokenSpanInText(fullText, action.find);

      if (!span) return;

      const start = resolveOffsetToPoint(runs, span.start, 'start');
      const end = resolveOffsetToPoint(runs, span.end, 'end');

      if (!start || !end) return;

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.nodes.set(
        action.kind === 'format' && action.mark === 'italic'
          ? { italic: true }
          : { bold: true },
        {
          at: { anchor: start, focus: end },
          match: TextApi.isText,
          split: true,
        }
      );
      applied = true;

      if (action.kind === 'flag') {
        const updated = tx.nodes.byId(blockId);

        if (!updated || !ElementApi.isElement(updated.node)) return;

        const nextRuns = collectElementTextRuns(updated.node, updated.path);
        const insertAt = resolveOffsetToPoint(nextRuns, span.end, 'start');

        if (insertAt) tx.text.insert(FLAG_NOTE, { at: insertAt });
      }
      return;
    }

    if (action.kind === 'insert') {
      const offset = action.position === 'start' ? 0 : fullText.length;
      const insertAt = resolveOffsetToPoint(
        runs,
        offset,
        action.position === 'start' ? 'start' : 'end'
      );

      if (!insertAt) return;

      const prefix =
        action.position === 'end' &&
        fullText.length > 0 &&
        !/\s$/.test(fullText)
          ? ' '
          : '';
      const suffix =
        action.position === 'start' &&
        fullText.length > 0 &&
        !/^\s/.test(fullText)
          ? ' '
          : '';

      tx.plugin(AuthoredPlugin).propose({ data: { reason: action.reason } });
      tx.text.insert(`${prefix}${action.text}${suffix}`, { at: insertAt });
      applied = true;
    }
  });

  return applied;
};
