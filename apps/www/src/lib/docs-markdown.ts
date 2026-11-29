export type MarkdownChunk = {
  prose: boolean;
  text: string;
};

export type ComponentTagKind =
  | 'Installation'
  | 'Preview'
  | 'PreviewPro'
  | 'Source';

export type ComponentTagMatch = {
  attributes: string;
  kind: ComponentTagKind;
  name?: string;
  src?: string;
};

const FENCE_MARKER_REGEX = /^\s*(`{3,}|~{3,})/;
const COMPONENT_TAG_REGEX =
  /<Component(PreviewPro|Preview|Source|Installation)\b([\s\S]*?)\/>/g;

function readTagAttribute(attributes: string, name: string) {
  const match = new RegExp(`\\b${name}=(?:"([^"]+)"|'([^']+)')`).exec(
    attributes
  );

  return match?.[1] ?? match?.[2];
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

export function replaceComponentTags(
  markdown: string,
  render: (tag: ComponentTagMatch) => string
) {
  return proseChunks(markdown)
    .map(({ prose, text }) =>
      prose
        ? text.replace(
            COMPONENT_TAG_REGEX,
            (_match, kind: ComponentTagKind, attributes: string) =>
              render({
                attributes,
                kind,
                name: readTagAttribute(attributes, 'name'),
                src: readTagAttribute(attributes, 'src'),
              })
          )
        : text
    )
    .join('\n');
}
