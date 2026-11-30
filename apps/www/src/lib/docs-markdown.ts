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
  caption?: string;
  kind: ComponentTagKind;
  name?: string;
  src?: string;
};

export type ReferenceTagKind = 'ApiReference' | 'ComponentProps' | 'SpecList';

export type ReferenceTagMatch = {
  attributes: string;
  entrypoint?: string;
  kind: ReferenceTagKind;
  name?: string;
  prefix?: string;
  runtimeOnly?: boolean;
  spec?: string;
  symbolKind?: string;
  symbols?: string[];
};

const FENCE_MARKER_REGEX = /^\s*(`{3,}|~{3,})/;
const COMPONENT_TAG_REGEX =
  /<Component(PreviewPro|Preview|Source|Installation)\b([\s\S]*?)\/>/g;
const REFERENCE_TAG_REGEX =
  /<(ApiReference|ComponentProps|SpecList)\b([\s\S]*?)\/>/g;
const QUICKSTART_PROMPT_TAG_REGEX = /<QuickstartPrompt\b[^>]*\/>/g;
const STRING_LITERAL_REGEX = /"([^"]+)"|'([^']+)'/g;

const DEFAULT_QUICKSTART_MARKDOWN = [
  '```text',
  'Set up Plate UI in this Next.js project. It needs React 19.2+, Tailwind CSS v4, and shadcn/ui.',
  'If the folder is empty, scaffold the starter first: npx shadcn@latest create @plate/editor-basic --preset b0 --base base --template next',
  '',
  '1. In an existing project, keep any already-installed platejs version, configure @plate in components.json, and add the basic editor: npx shadcn@latest add @plate/editor-basic',
  '   If this is a new Plate v2 beta project, install platejs@beta so node_modules/platejs/dist/docs/llms.txt is available, and point @plate in components.json to "https://beta.platejs.org/r/{style}/{name}.json".',
  '2. Add a note to AGENTS.md, creating it if needed: before writing Plate editor code, read node_modules/platejs/dist/docs/llms.txt and the pages it lists so you target the installed version.',
  '3. If you support skills, run: npx skills add udecode/plate --skill plate',
  '4. Run the project typecheck and build and make sure both pass.',
  '',
  "When you're done, ask me what editor features I'd like to build.",
  '```',
].join('\n');

function readTagAttribute(attributes: string, name: string) {
  const match = new RegExp(`\\b${name}=(?:"([^"]+)"|'([^']+)')`).exec(
    attributes
  );

  return match?.[1] ?? match?.[2];
}

function readTagBooleanAttribute(attributes: string, name: string) {
  if (new RegExp(`\\b${name}=\\{\\s*false\\s*\\}`).test(attributes)) {
    return false;
  }

  return new RegExp(`\\b${name}(?:=\\{\\s*true\\s*\\}|(?=[\\s/]|$))`).test(
    attributes
  );
}

function readTagStringArrayAttribute(attributes: string, name: string) {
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

export function replaceComponentTags(
  markdown: string,
  render: (tag: ComponentTagMatch) => string
) {
  return proseChunks(markdown)
    .map(({ prose, text }) =>
      prose
        ? text
            .replace(
              COMPONENT_TAG_REGEX,
              (_match, kind: ComponentTagKind, attributes: string) =>
                render({
                  attributes,
                  caption: readTagAttribute(attributes, 'caption'),
                  kind,
                  name: readTagAttribute(attributes, 'name'),
                  src: readTagAttribute(attributes, 'src'),
                })
            )
            .replace(QUICKSTART_PROMPT_TAG_REGEX, DEFAULT_QUICKSTART_MARKDOWN)
        : text
    )
    .join('\n');
}

export function replaceReferenceTags(
  markdown: string,
  render: (tag: ReferenceTagMatch) => string
) {
  return proseChunks(markdown)
    .map(({ prose, text }) =>
      prose
        ? text.replace(
            REFERENCE_TAG_REGEX,
            (_match, kind: ReferenceTagKind, attributes: string) =>
              render({
                attributes,
                entrypoint: readTagAttribute(attributes, 'entrypoint'),
                kind,
                name: readTagAttribute(attributes, 'name'),
                prefix: readTagAttribute(attributes, 'prefix'),
                runtimeOnly: readTagBooleanAttribute(attributes, 'runtimeOnly'),
                spec: readTagAttribute(attributes, 'spec'),
                symbolKind: readTagAttribute(attributes, 'kind'),
                symbols: readTagStringArrayAttribute(attributes, 'symbols'),
              })
          )
        : text
    )
    .join('\n');
}
