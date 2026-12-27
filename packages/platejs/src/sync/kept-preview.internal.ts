import { type DocumentValue, sameValue, type Step } from '../core';
import { applyStep } from '../core/steps';

const MAX_KEPT_PREVIEW_CHARS = 160;

function collectPlainNodeText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') return rec.text;
  if (Array.isArray(rec.children)) {
    return rec.children.map(collectPlainNodeText).join('');
  }
  return '';
}

function collectPlainNodeLines(node: unknown, lines: string[]): void {
  if (!node || typeof node !== 'object') return;
  const rec = node as Record<string, unknown>;
  if (typeof rec.text === 'string') {
    if (rec.text.length > 0) lines.push(rec.text);
    return;
  }
  if (!Array.isArray(rec.children)) return;
  if (
    rec.children.some(
      (child) =>
        child &&
        typeof child === 'object' &&
        typeof (child as Record<string, unknown>).text === 'string'
    )
  ) {
    const inlineText = collectPlainNodeText(node);
    if (inlineText.length > 0) lines.push(inlineText);
    return;
  }
  for (const child of rec.children) {
    collectPlainNodeLines(child, lines);
  }
}

export function extractStepsText(steps: readonly Step[]): string {
  if (steps.length === 0) return '';
  const lines: string[] = [];
  let activeKey: string | null = null;
  let activeEndOffset: number | null = null;
  let activeParts: string[] = [];

  const flushActive = () => {
    if (activeParts.length > 0) {
      lines.push(activeParts.join(''));
      activeParts = [];
    }
    activeKey = null;
    activeEndOffset = null;
  };

  for (const step of steps) {
    if (step.kind === 'spliceText') {
      if (step.removed.length > 0) {
        flushActive();
      }
      if (step.insert.length === 0) {
        continue;
      }
      const targetKey = `${step.root ?? ''}::${step.path.join('.')}`;
      if (
        activeKey !== null &&
        (activeKey !== targetKey ||
          (activeEndOffset !== null && step.offset !== activeEndOffset))
      ) {
        flushActive();
      }
      activeKey = targetKey;
      activeParts.push(step.insert);
      activeEndOffset = step.offset + step.insert.length;
    } else if (step.kind === 'spliceChildren') {
      flushActive();
      for (const node of step.insert) {
        collectPlainNodeLines(node, lines);
      }
    } else if (
      step.kind === 'splitNode' ||
      step.kind === 'joinNodes' ||
      step.kind === 'setLeafMarks'
    ) {
      flushActive();
    }
  }
  flushActive();
  return lines.join('\n');
}

export function clipKeptPreview(text: string): string {
  const collapsed = text.replace(/\s+/g, ' ').trim();
  if (collapsed.length <= MAX_KEPT_PREVIEW_CHARS) return collapsed;
  return `${collapsed.slice(0, MAX_KEPT_PREVIEW_CHARS - 3).trimEnd()}...`;
}

export function previewKeptStepsDocuments(
  readBefore: () => DocumentValue,
  steps: readonly Step[]
): Readonly<{ after: DocumentValue; before: DocumentValue }> | null {
  const before = readBefore();
  try {
    let after = before;
    for (const s of steps) after = applyStep(after, s);
    return sameValue(before, after) ? null : { after, before };
  } catch {
    return null;
  }
}
