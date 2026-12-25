// Runtime layout and surface-inset probe for Plate www hand-drive visits.
// Runs in dev when PLATE_WWW_DRIVE is enabled; reports concrete visual defects
// (option overflow/collision, flush controls/text against container borders,
// and page horizontal overflow) into visits.jsonl.

import {
  describe,
  hiddenByStyle,
  isInClosedDetails,
  isVisibleElement,
} from './drive-layout-dom';
import { collectSurfaceInsetIssues } from './drive-layout-surface-probe';

const MAX_LAYOUT_ISSUES = 12;
const MAX_ISSUE_LENGTH = 240;

const OPTION_CONTAINER_SELECTOR = '[role="listbox"], [role="menu"]';
const OPTION_ITEM_SELECTOR =
  '[role="option"], [role="menuitem"], [role="menuitemcheckbox"], [role="menuitemradio"]';

function effectiveContentBottom(
  element: Element,
  rect: DOMRect,
  style: CSSStyleDeclaration,
  getStyle: (el: Element) => CSSStyleDeclaration
): number {
  let { bottom } = rect;
  if (style.overflowY !== 'visible') return bottom;

  const doc = element.ownerDocument;
  const walker = doc.createTreeWalker(element, NodeFilter.SHOW_TEXT);
  const range = doc.createRange();
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    if (!node.nodeValue?.trim()) continue;
    const parent = node.parentElement;
    if (
      !parent ||
      hiddenByStyle(getStyle(parent)) ||
      isInClosedDetails(parent)
    ) {
      continue;
    }
    range.selectNodeContents(node);
    const { bottom: textBottom, height } = range.getBoundingClientRect();
    if (height > 0 && textBottom > bottom) {
      bottom = textBottom;
    }
  }
  return bottom;
}

function collectOptionIssues(
  root: Document | HTMLElement,
  getStyle: (el: Element) => CSSStyleDeclaration,
  win: Window,
  push: (issue: string) => void
) {
  const containers = root.querySelectorAll(OPTION_CONTAINER_SELECTOR);
  for (const container of containers) {
    if (!isVisibleElement(container, getStyle, win)) continue;
    const items = [...container.querySelectorAll(OPTION_ITEM_SELECTOR)].filter(
      (item) => isVisibleElement(item, getStyle, win)
    );
    if (items.length === 0) continue;

    let prevItem: Element | null = null;
    let prevRect: DOMRect | null = null;
    let prevBottom = 0;

    for (const item of items) {
      const style = getStyle(item);
      const rect = item.getBoundingClientRect();
      const contentBottom = effectiveContentBottom(item, rect, style, getStyle);

      if (style.overflowY !== 'auto' && style.overflowY !== 'scroll') {
        const scrollOverflow = item.scrollHeight - item.clientHeight;
        const paintedOverflow = contentBottom - rect.bottom;
        const overflow = Math.max(scrollOverflow, paintedOverflow);
        if (overflow > 2) {
          push(
            `option-overflow: ${describe(item)} overflows vertically by ${Math.round(overflow)}px`
          );
        }
      }

      if (prevItem && prevRect) {
        const horizontalOverlap =
          Math.min(prevRect.right, rect.right) -
          Math.max(prevRect.left, rect.left);
        if (horizontalOverlap > 2 && prevBottom > rect.top + 1) {
          push(
            `option-overlap: ${describe(prevItem)} overlaps ${describe(item)} by ${Math.round(prevBottom - rect.top)}px`
          );
        }
      }

      prevItem = item;
      prevRect = rect;
      prevBottom = contentBottom;
    }
  }
}

export function collectDriveLayoutIssues(
  root: Document | HTMLElement = document
): string[] {
  const doc = root.nodeType === 9 ? (root as Document) : root.ownerDocument;
  const win = doc?.defaultView;
  if (!doc || !win) return [];

  const issues: string[] = [];
  const seen = new Set<string>();
  const push = (raw: string) => {
    const issue = raw.slice(0, MAX_ISSUE_LENGTH);
    if (issues.length >= MAX_LAYOUT_ISSUES || seen.has(issue)) return;
    seen.add(issue);
    issues.push(issue);
  };

  const styles = new Map<Element, CSSStyleDeclaration>();
  const getStyle = (element: Element) => {
    let cached = styles.get(element);
    if (!cached) {
      cached = win.getComputedStyle(element);
      styles.set(element, cached);
    }
    return cached;
  };

  try {
    if (root === doc) {
      const { scrollWidth } = doc.documentElement;
      if (scrollWidth > win.innerWidth + 2) {
        push(`page-overflow-x: ${scrollWidth}px > ${win.innerWidth}px`);
      }
    }
    collectOptionIssues(root, getStyle, win, push);
    collectSurfaceInsetIssues(root, getStyle, win, push);
  } catch {
    // Return findings collected before any unexpected DOM read failure.
  }

  return issues;
}
