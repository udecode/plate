import { sha256HexSync } from '../../internal/edge-crypto';
import {
  type Fence,
  matchFenceClose,
  matchFenceOpen,
  splitLinesPreservingOffsets,
} from './markdown';
import { parseGitSourceDocument } from './parse';
import type {
  ParseGitSourceOptions,
  RfcChecklistItem,
  RfcReadinessSummary,
} from './types';

const CHECKLIST_LINE_RE =
  /^([ \t]*)([-*+]|\d{1,9}[.)])([ \t]+)\[([ xX])\]([ \t]+)(.*)$/;

export function normalizeChecklistText(text: string): string {
  return text.trim().replace(/\s+/g, ' ');
}

/**
 * Extracts GFM RFC spec checklist items across markdown units while skipping frontmatter,
 * fenced code (including fences opening after list markers), 4-space indented code, MDX islands, and HTML comments.
 * Assigns stable IDs from `(sectionPath, normalizedText, occurrence)`.
 */
export function extractRfcChecklists(
  source: string,
  options?: ParseGitSourceOptions
): readonly RfcChecklistItem[] {
  const items: RfcChecklistItem[] = [];
  const occurrenceCounts = new Map<string, number>();

  for (const unit of parseGitSourceDocument(source, options).units) {
    const { editabilityReason, id: unitId, raw, sectionPath } = unit;
    const isCode = editabilityReason === 'indented-code-block';
    if (unit.kind !== 'markdown' || isCode) continue;
    let fence: Fence | null = null;
    let isComment = false;
    for (const [unitLineOffset, rawLine] of raw.split(/\r?\n/).entries()) {
      const line = rawLine.trimStart();
      if (isComment) {
        isComment = !line.includes('-->');
        continue;
      }
      if (fence) {
        if (matchFenceClose(line, fence)) fence = null;
        continue;
      }
      const item = line.replace(/^(?:[-*+]|\d{1,9}[.)])[ \t]+/, '');
      fence = matchFenceOpen(line) ?? matchFenceOpen(item);
      isComment = line.startsWith('<!--') && !line.includes('-->');
      // The first line of a unit is code when its indent is deep. Behind it, a list item can be that deep.
      const isIndented =
        unitLineOffset === 0 && rawLine.length - line.length >= 4;
      const match = CHECKLIST_LINE_RE.exec(rawLine);
      if (!match || fence || isIndented) continue;

      const [, indent, marker, , mark, , text] = match;
      const normalizedText = normalizeChecklistText(text);
      const key = `${sectionPath.join(' > ')}\0${normalizedText}`;
      const occurrence = occurrenceCounts.get(key) ?? 0;
      occurrenceCounts.set(key, occurrence + 1);
      const findRefs = (pattern: RegExp) =>
        Array.from(text.matchAll(pattern), ([, ref]) => ref);
      items.push({
        checked: mark !== ' ',
        fileRefs: findRefs(/@file:([^\s`'")\]]+)/g),
        id: `chk_${sha256HexSync(`${key}\0${occurrence}`).slice(0, 12)}`,
        indent,
        issueRefs: findRefs(/(?:^|[\s(])(#[0-9]+)/g),
        line: unit.startLine + unitLineOffset,
        marker,
        normalizedText,
        occurrence,
        ownerRefs: findRefs(/owner:(@[A-Za-z0-9_-]+)/g),
        rawLine,
        sectionPath,
        text,
        unitId,
        unitLineOffset,
      });
    }
  }
  return items;
}

/** Evaluates compute rfc readiness in the GitSync markdown span, conflict, and vault sync engine. */
export function computeRfcReadiness(
  items: readonly RfcChecklistItem[]
): RfcReadinessSummary {
  const total = items.length;
  const checked = items.filter((item) => item.checked).length;
  const open = total - checked;
  return {
    checked,
    completionPercent: total === 0 ? 100 : Math.round((checked / total) * 100),
    open,
    ready: total > 0 && open === 0,
    total,
  };
}

export function toggleChecklistLineInUnit(
  unitRaw: string,
  unitLineOffset: number,
  checked: boolean
): string {
  return splitLinesPreservingOffsets(unitRaw)
    .map(({ eol, text }, index) => {
      const match = CHECKLIST_LINE_RE.exec(text);
      if (index !== unitLineOffset || !match) return text + eol;
      const [, indent, marker, space, mark, gap, rest] = match;
      // An `X` stays an `X` when the item is already checked.
      const next = (mark !== ' ') === checked ? mark : checked ? 'x' : ' ';
      return `${indent}${marker}${space}[${next}]${gap}${rest}${eol}`;
    })
    .join('');
}
