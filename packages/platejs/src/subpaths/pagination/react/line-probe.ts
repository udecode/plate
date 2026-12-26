import type { FlowLineBox } from '../../../pagination/solver';
import { isFragmentArtifactNode } from './fragment-port';

interface ProbedInlineCitation {
  readonly id: string;
  readonly originOffset: number;
}

/** Cached line-probe result for one mounted prose or code block. */
export interface ProbedBlockLines {
  readonly citations: readonly ProbedInlineCitation[];
  readonly lines: readonly FlowLineBox[];
  readonly textLength: number;
}

const isWordChar = (ch: string): boolean => /[\p{L}\p{N}]/u.test(ch);

function isIgnoredProbeSubtree(node: Node, root: HTMLElement): boolean {
  let cur: Node | null = node;
  while (cur && cur !== root) {
    if (cur.nodeType === 1) {
      const el = cur as Element;
      if (
        isFragmentArtifactNode(el) ||
        el.getAttribute('data-editor-root-chrome-ignore') === 'true' ||
        el.getAttribute('contenteditable') === 'false'
      ) {
        return true;
      }
    }
    cur = cur.parentNode;
  }
  return false;
}

function usesPreNewlineLines(blockEl: HTMLElement): boolean {
  const win = blockEl.ownerDocument?.defaultView;
  if (!win?.getComputedStyle) return blockEl.tagName === 'PRE';
  const ws = win.getComputedStyle(blockEl).whiteSpace;
  return ws === 'pre' || ws === 'nowrap';
}

function clusterLinesFromRects(
  blockTop: number,
  zoom: number,
  segments: ReadonlyArray<{
    readonly bottom: number;
    readonly endChar: string;
    readonly offset: number;
    readonly startChar: string;
    readonly top: number;
  }>,
  fullText: string,
  checkHyphens: boolean
): FlowLineBox[] {
  if (segments.length === 0) return [];

  const lines: Array<{
    bottom: number;
    breakOffset: number;
    endOffset: number;
    top: number;
  }> = [];

  for (const seg of segments) {
    const segH = Math.max(1, seg.bottom - seg.top);
    const prev = lines.at(-1);
    if (prev) {
      const overlap =
        Math.min(prev.bottom, seg.bottom) - Math.max(prev.top, seg.top);
      const minH = Math.min(prev.bottom - prev.top, segH);
      // CJK-safe overlap clustering (`overlap >= minH / 2`) keeps tall glyphs on one line.
      if (overlap >= minH * 0.5) {
        if (seg.top < prev.top) prev.top = seg.top;
        if (seg.bottom > prev.bottom) prev.bottom = seg.bottom;
        prev.endOffset = seg.offset;
        continue;
      }
    }
    lines.push({
      bottom: seg.bottom,
      breakOffset: seg.offset,
      endOffset: seg.offset,
      top: seg.top,
    });
  }

  return lines.map((line, idx) => {
    const nextLine = lines[idx + 1];
    let hyphenated = false;
    if (checkHyphens && nextLine && nextLine.breakOffset > 0) {
      const before = fullText[nextLine.breakOffset - 1] ?? '';
      const after = fullText[nextLine.breakOffset] ?? '';
      if (isWordChar(before) && isWordChar(after)) {
        hyphenated = true;
      }
    }
    return {
      breakOffset: line.breakOffset,
      height: Math.max(1, (line.bottom - line.top) / zoom),
      ...(hyphenated ? { hyphenated: true } : {}),
      top: Math.max(0, (line.top - blockTop) / zoom),
    };
  });
}

/**
 * Lazily probes exact visual line boxes (`FlowLineBox[]`) and inline footnote
 * citation offsets for a mounted block element using `Range.getClientRects()`.
 * Handles `hyphens: auto` soft breaks, CJK tall glyphs, BiDi logical-offset anchoring,
 * and `white-space: pre` `\n`-only code blocks.
 */
export function probeBlockLineBoxes(
  blockEl: HTMLElement,
  zoom = 1
): ProbedBlockLines {
  const doc = blockEl.ownerDocument;
  if (
    !doc ||
    typeof doc.createTreeWalker !== 'function' ||
    typeof doc.createRange !== 'function'
  ) {
    return { citations: [], lines: [], textLength: 0 };
  }
  const blockRect = blockEl.getBoundingClientRect();
  const safeZoom = Number.isFinite(zoom) && zoom > 0.05 ? zoom : 1;
  const win = doc?.defaultView;
  const cs = win?.getComputedStyle ? win.getComputedStyle(blockEl) : null;
  const checkHyphens = cs?.hyphens === 'auto';
  const preNewlineOnly = usesPreNewlineLines(blockEl);

  const citations: ProbedInlineCitation[] = [];
  const textNodes: Array<{ readonly node: Text; readonly start: number }> = [];
  let totalOffset = 0;
  let fullText = '';

  // NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT === 5
  const walker = doc.createTreeWalker(blockEl, 5);
  let cur = walker.nextNode();
  while (cur) {
    if (cur.nodeType === 1) {
      const el = cur as Element;
      const fnDefKey =
        el.getAttribute('data-footnote-definition-key') ??
        el.getAttribute('data-footnote-ref');
      if (fnDefKey) {
        citations.push({ id: fnDefKey, originOffset: totalOffset });
      }
    } else if (cur.nodeType === 3 && !isIgnoredProbeSubtree(cur, blockEl)) {
      const textNode = cur as Text;
      const { data } = textNode;
      if (data.length > 0) {
        textNodes.push({ node: textNode, start: totalOffset });
        totalOffset += data.length;
        fullText += data;
      }
    }
    cur = walker.nextNode();
  }

  if (totalOffset === 0) {
    return { citations, lines: [], textLength: 0 };
  }

  const range = doc.createRange();

  if (preNewlineOnly) {
    // Unwrapped `white-space: pre` code blocks break strictly on `\n` boundaries.
    const lines: FlowLineBox[] = [];
    let lineStart = 0;
    const findNodeAt = (offset: number) => {
      for (const entry of textNodes) {
        if (
          offset >= entry.start &&
          offset < entry.start + entry.node.data.length
        ) {
          return { local: offset - entry.start, node: entry.node };
        }
      }
      return null;
    };
    const recordPreLine = (startOff: number, endOff: number) => {
      const pos = findNodeAt(startOff);
      if (!pos) return;
      const endPos = findNodeAt(Math.max(startOff, endOff - 1)) ?? pos;
      range.setStart(pos.node, pos.local);
      range.setEnd(
        endPos.node,
        Math.min(endPos.node.data.length, endPos.local + 1)
      );
      const r = range.getBoundingClientRect();
      if (r.height > 0) {
        lines.push({
          breakOffset: startOff,
          height: Math.max(1, r.height / safeZoom),
          top: Math.max(0, (r.top - blockRect.top) / safeZoom),
        });
      }
    };

    for (let i = 0; i < fullText.length; i += 1) {
      if (fullText[i] === '\n') {
        recordPreLine(lineStart, i);
        lineStart = i + 1;
      }
    }
    if (lineStart < fullText.length) {
      recordPreLine(lineStart, fullText.length);
    }
    return { citations, lines, textLength: totalOffset };
  }

  const segments: Array<{
    readonly bottom: number;
    readonly endChar: string;
    readonly offset: number;
    readonly startChar: string;
    readonly top: number;
  }> = [];

  for (const { node, start } of textNodes) {
    const str = node.data;
    let i = 0;
    while (i < str.length) {
      let next = i + 1;
      if (str[i] !== ' ' && str[i] !== '\t' && str[i] !== '\n') {
        // Step word-by-word unless `hyphens: auto` can split inside a long word.
        while (
          next < str.length &&
          str[next] !== ' ' &&
          str[next] !== '\t' &&
          str[next] !== '\n' &&
          next - i < (checkHyphens ? 12 : 32)
        ) {
          next += 1;
        }
      }
      range.setStart(node, i);
      range.setEnd(node, next);
      const rects = range.getClientRects();
      if (rects.length === 1) {
        const r = rects[0];
        if (r.height > 0) {
          segments.push({
            bottom: r.bottom,
            endChar: str[next - 1] ?? '',
            offset: start + i,
            startChar: str[i] ?? '',
            top: r.top,
          });
        }
      } else if (rects.length > 1) {
        // Word itself wrapped (e.g. `hyphens: auto` or overflow-wrap): probe exact char split!
        for (let c = i; c < next; c += 1) {
          range.setStart(node, c);
          range.setEnd(node, c + 1);
          const cr = range.getBoundingClientRect();
          if (cr.height > 0) {
            segments.push({
              bottom: cr.bottom,
              endChar: str[c] ?? '',
              offset: start + c,
              startChar: str[c] ?? '',
              top: cr.top,
            });
          }
        }
      }
      i = next;
    }
  }

  return {
    citations,
    lines: clusterLinesFromRects(
      blockRect.top,
      safeZoom,
      segments,
      fullText,
      checkHyphens
    ),
    textLength: totalOffset,
  };
}
