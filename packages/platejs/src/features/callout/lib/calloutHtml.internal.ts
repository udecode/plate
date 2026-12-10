const isWhitespaceNode = (node: globalThis.Node) =>
  node.nodeType === node.TEXT_NODE && !(node.textContent ?? '').trim();

const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', {
  granularity: 'grapheme',
});
const EMOJI_BASE_RE = /\p{Extended_Pictographic}|^\p{Regional_Indicator}{2}$/u;
const KEYCAP_EMOJI_RE = /^[0-9#*]\uFE0F?\u20E3$/;
const NON_EMOJI_TEXT_RE = /[\p{L}\p{N}\s]/u;

const isEmojiLikeIcon = (text: string) => {
  const trimmed = text.trim();

  if (!trimmed) return false;

  const segments = Array.from(GRAPHEME_SEGMENTER.segment(trimmed));

  if (segments.length !== 1) return false;
  if (KEYCAP_EMOJI_RE.test(trimmed)) return true;

  return EMOJI_BASE_RE.test(trimmed) && !NON_EMOJI_TEXT_RE.test(trimmed);
};

const extractLeadingEmojiToken = (
  text: string
): Readonly<{ icon: string; rest: string }> | null => {
  const match =
    /^[\s\u00A0]*(\S+)(?:([ \t\u00A0]+)([\s\S]*)|(\r?\n)([\s\S]*))$/.exec(text);

  if (!match) return null;

  const icon = match[1];
  const rest = match[3] ?? match[5] ?? '';

  if (!icon || !isEmojiLikeIcon(icon) || !rest.trim()) return null;

  return { icon, rest };
};

const findFirstSignificant = (parent: globalThis.Element) => {
  for (const child of Array.from(parent.childNodes)) {
    if (!isWhitespaceNode(child)) return child;
  }

  return null;
};

const findLastSignificant = (parent: globalThis.Element) => {
  for (let i = parent.childNodes.length - 1; i >= 0; i -= 1) {
    const child = parent.childNodes[i];

    if (!isWhitespaceNode(child)) return child;
  }

  return null;
};

const findLeadingAsideText = (
  paragraph: globalThis.Element
): {
  matchLength: number;
  nextBr: globalThis.Element | null;
  node: globalThis.Text;
} | null => {
  if (paragraph.tagName !== 'P') return null;
  const first = findFirstSignificant(paragraph);

  if (!first || first.nodeType !== first.TEXT_NODE) return null;
  const text = first.textContent ?? '';
  const match = /^[\s\u00A0]*<aside>(?:[ \t\u00A0]*(?:\r?\n|$))/i.exec(text);

  if (!match) return null;
  const hasNewline = match[0].includes('\n');
  let nextBr: globalThis.Element | null = null;

  if (match[0].length === text.length) {
    let sibling = first.nextSibling;

    while (sibling && isWhitespaceNode(sibling)) {
      sibling = sibling.nextSibling;
    }
    if (
      sibling &&
      sibling.nodeType === sibling.ELEMENT_NODE &&
      (sibling as HTMLElement).tagName === 'BR'
    ) {
      nextBr = sibling as HTMLElement;
    } else if (!hasNewline && sibling) {
      return null;
    }
  }

  return {
    matchLength: match[0].length,
    nextBr,
    node: first as globalThis.Text,
  };
};

const findTrailingClosingAsideText = (
  element: globalThis.Element
): {
  matchIndex: number;
  node: globalThis.Text;
  prevBr: globalThis.Element | null;
} | null => {
  if (element.tagName === 'PRE' || element.tagName === 'CODE') {
    return null;
  }
  let current: globalThis.Element = element;

  for (let depth = 0; depth < 16; depth += 1) {
    const last = findLastSignificant(current);

    if (!last) return null;
    if (last.nodeType === last.TEXT_NODE) {
      const text = last.textContent ?? '';
      const match = /(?:^|\r?\n)[ \t\u00A0]*<\/aside>[\s\u00A0]*$/i.exec(text);

      if (!match) return null;
      let prevBr: globalThis.Element | null = null;

      if (match.index === 0) {
        let sibling = last.previousSibling;

        while (sibling && isWhitespaceNode(sibling)) {
          sibling = sibling.previousSibling;
        }
        if (
          sibling &&
          sibling.nodeType === sibling.ELEMENT_NODE &&
          (sibling as HTMLElement).tagName === 'BR'
        ) {
          prevBr = sibling as HTMLElement;
        } else if (!match[0].includes('\n') && sibling) {
          return null;
        }
      }

      return {
        matchIndex: match.index,
        node: last as globalThis.Text,
        prevBr,
      };
    }
    if (last.nodeType === last.ELEMENT_NODE) {
      const lastEl = last as HTMLElement;

      if (lastEl.tagName === 'PRE' || lastEl.tagName === 'CODE') {
        return null;
      }
      current = lastEl;
      continue;
    }

    return null;
  }

  return null;
};

const hasSignificantParagraphContent = (element: globalThis.Element) => {
  if (element.tagName !== 'P') return true;
  return Array.from(element.childNodes).some(
    (child) =>
      !isWhitespaceNode(child) &&
      !(
        child.nodeType === child.ELEMENT_NODE &&
        (child as HTMLElement).tagName === 'BR'
      )
  );
};

const materializeEscapedAsideCallouts = (
  document: Document,
  container: globalThis.Element
) => {
  for (const child of [...container.children]) {
    if (
      child.tagName !== 'PRE' &&
      child.tagName !== 'CODE' &&
      child.tagName !== 'ASIDE'
    ) {
      materializeEscapedAsideCallouts(document, child);
    }
  }

  const children = [...container.children];

  for (let i = 0; i < children.length; i += 1) {
    const openMatch = findLeadingAsideText(children[i]);

    if (!openMatch) continue;

    let closeIndex = -1;

    for (let j = i; j < children.length; j += 1) {
      if (j > i && findLeadingAsideText(children[j])) break;
      if (findTrailingClosingAsideText(children[j])) {
        closeIndex = j;
        break;
      }
    }

    if (closeIndex === -1) continue;

    const openRemainder = (openMatch.node.textContent ?? '').slice(
      openMatch.matchLength
    );

    if (openRemainder.length > 0) {
      openMatch.node.textContent = openRemainder;
    } else {
      openMatch.node.remove();
    }
    openMatch.nextBr?.remove();

    const closeMatch = findTrailingClosingAsideText(children[closeIndex]);

    if (closeMatch) {
      const closePrefix = (closeMatch.node.textContent ?? '').slice(
        0,
        closeMatch.matchIndex
      );

      if (closePrefix.length > 0) {
        closeMatch.node.textContent = closePrefix;
      } else {
        closeMatch.node.remove();
      }
      closeMatch.prevBr?.remove();
    }

    const aside = document.createElement('aside');

    children[i].before(aside);
    for (let k = i; k <= closeIndex; k += 1) {
      const member = children[k];

      if (hasSignificantParagraphContent(member)) {
        aside.append(member);
      } else {
        member.remove();
      }
    }
    if (aside.children.length === 0) {
      aside.append(document.createElement('p'));
    }

    i = closeIndex;
  }
};

const ALERT_VARIANTS = [
  'note',
  'tip',
  'important',
  'warning',
  'caution',
] as const;

export const prepareCalloutHtmlDocument = ({
  document,
}: {
  document: Document;
}) => {
  materializeEscapedAsideCallouts(document, document.body);

  for (const aside of [...document.body.querySelectorAll('aside')]) {
    if (aside.hasAttribute('data-editor-html-callout')) continue;
    aside.setAttribute('data-editor-html-callout', 'true');

    const significant = [...aside.childNodes].filter(
      (node) => !isWhitespaceNode(node)
    );
    const first = significant[0];

    let handledDedicatedIcon = false;

    if (
      first &&
      first.nodeType === first.ELEMENT_NODE &&
      significant.length > 1
    ) {
      const firstEl = first as HTMLElement;
      const text = (firstEl.textContent ?? '').trim();

      if (
        (firstEl.classList.contains('icon') &&
          text.length > 0 &&
          text.length <= 8) ||
        isEmojiLikeIcon(text)
      ) {
        aside.setAttribute('data-editor-html-callout-icon', text);
        firstEl.remove();
        handledDedicatedIcon = true;
      }
    }

    if (
      !handledDedicatedIcon &&
      first &&
      first.nodeType === first.ELEMENT_NODE &&
      (first as HTMLElement).tagName === 'P'
    ) {
      const paragraph = first as HTMLElement;
      const leading = findFirstSignificant(paragraph);

      if (leading && leading.nodeType === leading.TEXT_NODE) {
        const rawText = leading.textContent ?? '';
        const iconText = rawText.trim();
        let sibling = leading.nextSibling;

        while (sibling && isWhitespaceNode(sibling)) {
          sibling = sibling.nextSibling;
        }
        if (
          isEmojiLikeIcon(iconText) &&
          sibling &&
          sibling.nodeType === sibling.ELEMENT_NODE &&
          (sibling as HTMLElement).tagName === 'BR'
        ) {
          aside.setAttribute('data-editor-html-callout-icon', iconText);
          leading.remove();
          sibling.remove();
        } else {
          const inlineLeading = extractLeadingEmojiToken(rawText);

          if (inlineLeading) {
            aside.setAttribute(
              'data-editor-html-callout-icon',
              inlineLeading.icon
            );
            leading.textContent = inlineLeading.rest;
          }
        }
      }
    } else if (first && first.nodeType === first.TEXT_NODE) {
      const rawText = first.textContent ?? '';
      const inlineLeading = extractLeadingEmojiToken(rawText);

      if (inlineLeading) {
        aside.setAttribute('data-editor-html-callout-icon', inlineLeading.icon);
        first.textContent = inlineLeading.rest;
      } else if (significant.length > 1 && isEmojiLikeIcon(rawText)) {
        aside.setAttribute('data-editor-html-callout-icon', rawText.trim());
        first.remove();
      }
    }
  }

  for (const alert of [
    ...document.body.querySelectorAll('div.markdown-alert'),
  ]) {
    if (alert.hasAttribute('data-editor-html-callout')) continue;
    const variant = ALERT_VARIANTS.find((name) =>
      alert.classList.contains(`markdown-alert-${name}`)
    );

    alert.setAttribute('data-editor-html-callout', 'true');
    if (variant) {
      alert.setAttribute('data-editor-html-callout-variant', variant);
    }

    const title = alert.querySelector(':scope > p.markdown-alert-title');

    if (
      title &&
      variant &&
      (title.textContent ?? '').trim().toLowerCase() === variant &&
      alert.children.length > 1
    ) {
      title.remove();
    }
  }
};
