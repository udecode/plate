const escapedTextSpans = new WeakMap<
  object,
  Array<readonly [number, number]>
>();

export const recordEscapedTextSpan = (
  node: object,
  start: number,
  end: number
) => {
  if (end <= start) return;

  const spans = escapedTextSpans.get(node);

  if (spans) {
    spans.push([start, end]);
  } else {
    escapedTextSpans.set(node, [[start, end]]);
  }
};

export const copyEscapedTextSpans = (
  from: object,
  to: object,
  offset: number
) => {
  const spans = escapedTextSpans.get(from);

  if (!spans) return;

  for (const [start, end] of spans) {
    recordEscapedTextSpan(to, start + offset, end + offset);
  }
};

export const hasEscapedTextInRange = (
  node: object,
  start: number,
  end: number
): boolean => {
  const spans = escapedTextSpans.get(node);

  if (!spans) return false;

  return spans.some(
    ([spanStart, spanEnd]) => spanStart < end && spanEnd > start
  );
};
