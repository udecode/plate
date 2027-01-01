import { CHANNELS, highlightName } from './facets';

/** The fill and the line of each channel, in order. Light text has a contrast of 4.5 on all those of comments together. */
const LOOKS =
  '7d9bff52 1ea05a2e/1ea05a ffd4003d/e6b400 ffbe0030/d29600 d2960040/d29600 d2500066/b45309 ffdc0080 ff9632 /3c82f0 /e69600 /dc2828 7d9bff73'.split(
    ' '
  );
/**
 * How highlights look when the app says nothing, as the text of a style sheet. The layer lets any rule of the app outside
 * of one replace a look. On paper an element stands for a highlight.
 */
export function looks(): string {
  const names = CHANNELS.map(
    (channel) => `::highlight(${highlightName(channel)})`
  );
  // Safari 18 ignores a shorthand that says more than where the line is (WebKit bug 287114), so each part of it has a name.
  const rules = CHANNELS.map((channel, i) => {
    const [fill, line] = (LOOKS[i] ?? '').split('/');
    return `${names[i]},[data-highlight=${channel}]{print-color-adjust:exact;${fill && `background-color:#${fill};`}${
      line
        ? `text-decoration-line:underline;text-decoration-style:${fill ? 'solid' : 'wavy'};text-decoration-color:#${line};text-decoration-thickness:2px`
        : ''
    }}`;
  });
  return `@layer platejs{${rules.join('')}@media (forced-colors:active){${names}{background-color:Mark;color:MarkText}}}`;
}
