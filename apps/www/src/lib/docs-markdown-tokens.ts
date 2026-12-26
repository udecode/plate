export type MarkdownChunk = {
  prose: boolean;
  text: string;
};

const FENCE_MARKER_REGEX = /^\s*(`{3,}|~{3,})/;
const INLINE_CODE_REGEX = /(`+)([^\n]+?)\1/g;
const STRING_LITERAL_REGEX = /"([^"]+)"|'([^']+)'/g;

export function readTagAttribute(attributes: string, name: string) {
  const match = new RegExp(
    `\\b${name}\\s*=\\s*(?:"([^"]+)"|'([^']+)'|\\{\\s*(?:"([^"]+)"|'([^']+)')\\s*\\})`
  ).exec(attributes);

  return match?.[1] ?? match?.[2] ?? match?.[3] ?? match?.[4];
}

export function readTagBooleanAttribute(attributes: string, name: string) {
  if (new RegExp(`\\b${name}=\\{\\s*false\\s*\\}`).test(attributes)) {
    return false;
  }

  return new RegExp(`\\b${name}(?:=\\{\\s*true\\s*\\}|(?=[\\s/]|$))`).test(
    attributes
  );
}

export function readTagStringArrayAttribute(attributes: string, name: string) {
  const match = new RegExp(`\\b${name}=\\{\\s*\\[([\\s\\S]*?)\\]\\s*\\}`).exec(
    attributes
  );

  if (!match) return undefined;

  const items: string[] = [];

  for (const literal of match[1].matchAll(STRING_LITERAL_REGEX)) {
    const value = literal[1] ?? literal[2];

    if (value) items.push(value);
  }

  return items.length > 0 ? items : undefined;
}

export function proseChunks(text: string): MarkdownChunk[] {
  const chunks: MarkdownChunk[] = [];
  let fence: string | null = null;

  for (const line of text.split('\n')) {
    const marker = FENCE_MARKER_REGEX.exec(line)?.[1];
    const prose = !fence && !marker;

    if (!fence) {
      fence = marker ?? null;
    } else if (marker?.startsWith(fence[0]) && marker.length >= fence.length) {
      fence = null;
    }

    const last = chunks.at(-1);

    if (last?.prose === prose) {
      last.text += `\n${line}`;
    } else {
      chunks.push({ prose, text: line });
    }
  }

  return chunks;
}

export function maskFences(markdown: string) {
  const fences: string[] = [];
  const outLines: string[] = [];
  let activeFence: string | null = null;
  let currentBlock: string[] = [];

  for (const line of markdown.split('\n')) {
    const marker = FENCE_MARKER_REGEX.exec(line)?.[1];

    if (!activeFence) {
      if (marker) {
        activeFence = marker;
        currentBlock = [line];
      } else {
        outLines.push(line);
      }
    } else {
      currentBlock.push(line);
      if (
        marker?.startsWith(activeFence[0]) &&
        marker.length >= activeFence.length
      ) {
        const index = fences.length;
        fences.push(currentBlock.join('\n'));
        outLines.push(`\u0000FENCE_${index}\u0000`);
        activeFence = null;
        currentBlock = [];
      }
    }
  }

  if (currentBlock.length > 0) {
    const index = fences.length;
    fences.push(currentBlock.join('\n'));
    outLines.push(`\u0000FENCE_${index}\u0000`);
  }

  return {
    fences,
    masked: outLines.join('\n'),
  };
}

export function maskInlineCode(text: string) {
  const codes: string[] = [];
  const masked = text.replace(INLINE_CODE_REGEX, (match) => {
    const index = codes.length;
    codes.push(match);
    return `\u0000CODE_${index}\u0000`;
  });

  return { codes, masked };
}

export function unmaskTokens(text: string, prefix: string, items: string[]) {
  if (items.length === 0) return text;
  const regex = new RegExp(`\\u0000${prefix}_(\\d+)\\u0000`, 'g');
  return text.replace(regex, (_match, rawIndex: string) => {
    const index = Number(rawIndex);
    return items[index] ?? '';
  });
}
