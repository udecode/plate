import { sha256HexSync } from '../../internal/edge-crypto';
import {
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
  const parsed = parseGitSourceDocument(source, options);
  const items: RfcChecklistItem[] = [];
  const occurrenceCounts = new Map<string, number>();

  for (const unit of parsed.units) {
    if (unit.kind !== 'markdown') continue;
    const unitLines = unit.raw.split(/\r?\n/);
    let fence: { char: '`' | '~'; length: number } | null = null;
    let inHtmlComment = false;

    for (let offset = 0; offset < unitLines.length; offset += 1) {
      const rawLine = unitLines[offset];
      if (inHtmlComment) {
        if (rawLine.includes('-->')) inHtmlComment = false;
        continue;
      }
      if (fence) {
        if (matchFenceClose(rawLine.trimStart(), fence)) fence = null;
        continue;
      }
      const trimmedLead = rawLine.trimStart();
      const leadSpaces = rawLine.length - trimmedLead.length;
      const listStripped = trimmedLead.replace(
        /^(?:[-*+]|\d{1,9}[.)])[ \t]+/,
        ''
      );
      const openedFence =
        matchFenceOpen(trimmedLead) ??
        (listStripped !== trimmedLead ? matchFenceOpen(listStripped) : null);
      if (openedFence) {
        fence = openedFence;
        continue;
      }
      if (trimmedLead.startsWith('<!--')) {
        if (!trimmedLead.includes('-->')) inHtmlComment = true;
        continue;
      }
      // Skip 4-space indented code blocks at top-level (not nested list items).
      if (
        unit.editabilityReason === 'indented-code-block' ||
        (offset === 0 && leadSpaces >= 4)
      ) {
        continue;
      }

      const match = CHECKLIST_LINE_RE.exec(rawLine);
      if (!match) continue;

      const indent = match[1];
      const marker = match[2];
      const checked = match[4].toLowerCase() === 'x';
      const text = match[6];
      const normalizedText = normalizeChecklistText(text);
      const sectionKey = `${unit.sectionPath.join(' > ')}\0${normalizedText}`;
      const occurrence = occurrenceCounts.get(sectionKey) ?? 0;
      occurrenceCounts.set(sectionKey, occurrence + 1);

      const id = `chk_${sha256HexSync(`${sectionKey}\0${occurrence}`).slice(0, 12)}`;
      const fileRefs = Array.from(text.matchAll(/@file:([^\s`'")\]]+)/g)).map(
        (m) => m[1]
      );
      const issueRefs = Array.from(text.matchAll(/(?:^|[\s(])(#[0-9]+)/g)).map(
        (m) => m[1]
      );
      const ownerRefs = Array.from(
        text.matchAll(/owner:(@[A-Za-z0-9_-]+)/g)
      ).map((m) => m[1]);

      items.push({
        checked,
        fileRefs,
        id,
        indent,
        issueRefs,
        line: unit.startLine + offset,
        marker,
        normalizedText,
        occurrence,
        ownerRefs,
        rawLine,
        sectionPath: unit.sectionPath,
        text,
        unitId: unit.id,
        unitLineOffset: offset,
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
  const split = splitLinesPreservingOffsets(unitRaw);
  const target = split[unitLineOffset];
  if (!target) return unitRaw;
  const match = CHECKLIST_LINE_RE.exec(target.text);
  if (!match) return unitRaw;
  const currentChecked = match[4].toLowerCase() === 'x';
  if (currentChecked === checked) return unitRaw;
  const mark = checked ? 'x' : ' ';
  const nextText = `${match[1]}${match[2]}${match[3]}[${mark}]${match[5]}${match[6]}`;
  return split
    .map(
      (line, idx) => (idx === unitLineOffset ? nextText : line.text) + line.eol
    )
    .join('');
}
