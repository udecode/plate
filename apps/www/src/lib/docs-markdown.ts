import {
  BUSINESS_MODULES,
  getBusinessModuleInstallCommand,
  getProSliceInstallCommand,
  getProSliceSyncCommand,
  PRO_SLICES,
} from '../app/(app)/account/account-catalog.ts';
import {
  type EditorComparisonLocale,
  renderEditorComparisonMatrixMarkdown,
  renderEditorMythsComparisonMarkdown,
  renderEditorPricingComparisonMarkdown,
  renderEditorWorkspaceComparisonMarkdown,
} from './editor-comparison.ts';
import { DOCS_TIER_SCOPE, DOCS_TIERS, getDocsTier } from './pricing.ts';
import { getTemplateSpotlight, TEMPLATE_DEMOS } from './template-demos.ts';

export type MarkdownChunk = {
  prose: boolean;
  text: string;
};

export type ComponentTagKind = 'Installation' | 'Preview' | 'Source';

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

export type MdxPrimitiveRenderers = {
  releaseIndex?: () => string;
  toolbarButtonsCatalog?: () => string;
};

const FENCE_MARKER_REGEX = /^\s*(`{3,}|~{3,})/;
const INLINE_CODE_REGEX = /(`+)([^\n]+?)\1/g;
const COMPONENT_TAG_REGEX =
  /<Component(Preview|Source|Installation)\b([\s\S]*?)\/>/g;
const REFERENCE_TAG_REGEX =
  /<(ApiReference|ComponentProps|SpecList)\b([\s\S]*?)\/>/g;
const QUICKSTART_PROMPT_TAG_REGEX = /<QuickstartPrompt\b[^>]*\/>/g;
const DEVELOPMENT_ONLY_TAG_REGEX =
  /<DevelopmentOnly\b[^>]*>[\s\S]*?<\/DevelopmentOnly>/g;
const STEPS_TAG_REGEX = /<Steps\b[^>]*>([\s\S]*?)<\/Steps>/g;
const PACKAGE_INFO_TAG_REGEX = /<PackageInfo\b[^>]*>([\s\S]*?)<\/PackageInfo>/g;
const CALLOUT_TAG_REGEX = /<Callout\b([^>]*)>([\s\S]*?)<\/Callout>/g;
const CARDS_TAG_REGEX = /<Cards\b[^>]*>([\s\S]*?)<\/Cards>/g;
const CARD_SELF_CLOSING_TAG_REGEX = /<Card\b((?:[^>"']|"[^"]*"|'[^']*')*?)\/>/g;
const CARD_BLOCK_TAG_REGEX =
  /<Card\b((?:[^>"']|"[^"]*"|'[^']*')*?)(?<!\/)>([\s\S]*?)<\/Card>/g;
const KEY_TABLE_TAG_REGEX = /<KeyTable\b[^>]*>([\s\S]*?)<\/KeyTable>/g;
const KEY_TABLE_ITEM_REGEX =
  /<KeyTableItem\b([^>]*)>([\s\S]*?)<\/KeyTableItem>/g;
const CODE_BLOCK_COMMAND_REGEX = /<CodeBlockCommand\b([\s\S]*?)\/>/g;
const RELEASE_INDEX_TAG_REGEX = /<ReleaseIndex\b[^>]*\/>/g;
const TOOLBAR_BUTTONS_CATALOG_TAG_REGEX = /<ToolbarButtonsCatalog\b[^>]*\/>/g;
const EDITOR_COMPARISON_TAG_REGEX =
  /<Editor(ComparisonMatrix|WorkspaceComparison|PricingComparison|MythsComparison)\b([^>]*?)\/>/g;
const PRO_SLICE_INFO_TAG_REGEX = /<ProSliceInfo\b([^>]*?)\/>/g;
const BUSINESS_MODULE_INFO_TAG_REGEX = /<BusinessModuleInfo\b([^>]*?)\/>/g;
const TIER_CALLOUT_TAG_REGEX = /<TierCallout\b([^>]*?)\/>/g;
const TIER_TABLE_TAG_REGEX = /<TierTable\s*\/>/g;
const TEMPLATE_SPOTLIGHT_TAG_REGEX = /<TemplateSpotlight\b([^>]*?)\/>/g;
const EDITOR_COMPARISON_RENDERERS = {
  ComparisonMatrix: renderEditorComparisonMatrixMarkdown,
  MythsComparison: renderEditorMythsComparisonMarkdown,
  PricingComparison: renderEditorPricingComparisonMarkdown,
  WorkspaceComparison: renderEditorWorkspaceComparisonMarkdown,
};
const RAW_JSX_TAG_REGEX = /<\/?([A-Z][A-Za-z0-9]*)\b[^>]*>/g;
const STRING_LITERAL_REGEX = /"([^"]+)"|'([^']+)'/g;

const DEFAULT_QUICKSTART_MARKDOWN = [
  '```text',
  'Set up Plate UI in this Next.js project. It needs React 19.2+, Tailwind CSS v4, and shadcn/ui.',
  'If the folder is empty, scaffold the starter first: npx shadcn@latest create https://beta.platejs.org/r/ui-sdk-nova/editor-basic.json --preset b0 --base ui-sdk --template next',
  '',
  '1. In an existing project, keep any already-installed platejs version, configure @plate in components.json, and add the basic editor: npx shadcn@latest add @plate/editor-basic',
  '   If this is a new Plate beta project, install platejs@beta so node_modules/platejs/dist/docs/llms.txt is available, and point @plate in components.json to "https://beta.platejs.org/r/{style}/{name}.json".',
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

function maskFences(markdown: string) {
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

function maskInlineCode(text: string) {
  const codes: string[] = [];
  const masked = text.replace(INLINE_CODE_REGEX, (match) => {
    const index = codes.length;
    codes.push(match);
    return `\u0000CODE_${index}\u0000`;
  });

  return { codes, masked };
}

function unmaskTokens(text: string, prefix: string, items: string[]) {
  if (items.length === 0) return text;
  const regex = new RegExp(`\\u0000${prefix}_(\\d+)\\u0000`, 'g');
  return text.replace(regex, (_match, rawIndex: string) => {
    const index = Number(rawIndex);
    return items[index] ?? '';
  });
}

function renderCardMarkdown(attributes: string, inner?: string) {
  const title = readTagAttribute(attributes, 'title') ?? '';
  const href = readTagAttribute(attributes, 'href');
  const description = (
    readTagAttribute(attributes, 'description') ??
    inner ??
    ''
  )
    .replace(/\s+/g, ' ')
    .trim();
  const label = href ? `[${title || href}](${href})` : `**${title}**`;

  return description ? `- ${label}: ${description}` : `- ${label}`;
}

function renderKeyTableMarkdown(inner: string) {
  const rows: string[] = [];

  for (const match of inner.matchAll(KEY_TABLE_ITEM_REGEX)) {
    const hotkey = readTagAttribute(match[1], 'hotkey') ?? '';
    const action = match[2].replace(/\s+/g, ' ').trim().replace(/\|/g, '\\|');
    rows.push(`| \`${hotkey.replace(/\|/g, '\\|')}\` | ${action} |`);
  }

  if (rows.length === 0) return '';

  return ['| Shortcut | Action |', '| --- | --- |', ...rows].join('\n');
}

function renderProSliceInfoMarkdown(name: string | undefined) {
  const slice = PRO_SLICES.find((item) => item.name === name);

  if (!slice) return '';

  const deps =
    slice.registryDependencies.length > 0
      ? slice.registryDependencies.map((dep) => `\`${dep}\``).join(', ')
      : 'None (standalone)';
  const files = slice.files.map((file) => `\`${file}\``).join(', ');

  return [
    `- **Package:** \`@plate-pro/${slice.name}\` (Plate Pro)`,
    `- **Infrastructure:** ${slice.infra}`,
    `- **Registry dependencies:** ${deps}`,
    `- **Installed files:** ${files}`,
    `- **Install:** \`${getProSliceInstallCommand(slice.name)}\``,
    `- **3-way upgrade:** \`${getProSliceSyncCommand(slice.name)}\``,
    '- **Setup & pricing:** [Pro Installation](/docs/pro/installation), [Pricing](/pricing), [Account](/account)',
  ].join('\n');
}

function renderBusinessModuleInfoMarkdown(name: string | undefined) {
  const mod = BUSINESS_MODULES.find((item) => item.name === name);

  if (!mod) return '';

  const deps =
    mod.registryDependencies.length > 0
      ? mod.registryDependencies.map((dep) => `\`${dep}\``).join(', ')
      : 'None (standalone)';
  const files = mod.files.map((file) => `\`${file}\``).join(', ');

  return [
    `- **Module:** \`@plate-business/${mod.name}\` (Plate Business)`,
    `- **Infrastructure:** ${mod.infra}`,
    `- **Registry dependencies:** ${deps}`,
    `- **Installed files:** ${files}`,
    `- **Install / sync:** \`${getBusinessModuleInstallCommand(mod.name)}\``,
    '- **Setup & pricing:** [Pro Installation](/docs/pro/installation), [Pricing](/pricing), [Account](/account)',
  ].join('\n');
}

function renderTemplateSpotlightMarkdown(id: string | undefined) {
  const item = getTemplateSpotlight(id);

  if (!item) return '';

  const template = TEMPLATE_DEMOS[item.app];

  return [
    `**${item.title}** (${template.name}, Plate Pro)`,
    '',
    item.description,
    '',
    `- [Try live demo](${item.demoHref})`,
    '- [Pro templates](/docs/pro/templates) · [Pricing](/pricing)',
  ].join('\n');
}

export function replaceMdxPrimitives(
  markdown: string,
  renderers?: MdxPrimitiveRenderers
) {
  const { fences, masked: fenceMasked } = maskFences(markdown);
  const { codes, masked: codeMasked } = maskInlineCode(fenceMasked);

  const transformed = codeMasked
    .replace(DEVELOPMENT_ONLY_TAG_REGEX, '')
    .replace(STEPS_TAG_REGEX, (_match, inner: string) => inner.trim())
    .replace(PACKAGE_INFO_TAG_REGEX, (_match, inner: string) => inner.trim())
    .replace(CALLOUT_TAG_REGEX, (_match, attributes: string, inner: string) => {
      const title = readTagAttribute(attributes, 'title');
      const type = readTagAttribute(attributes, 'type');
      const body = unmaskTokens(inner.trim(), 'FENCE', fences);
      const header = title
        ? `**${title}**`
        : type === 'warning'
          ? '**Warning**'
          : undefined;
      const lines = body.split('\n').map((line) => (line ? `> ${line}` : '>'));

      return header ? `> ${header}\n>\n${lines.join('\n')}` : lines.join('\n');
    })
    .replace(CARDS_TAG_REGEX, (_match, inner: string) => {
      const cards = inner
        .replace(CARD_SELF_CLOSING_TAG_REGEX, (_cardMatch, attrs: string) =>
          renderCardMarkdown(attrs)
        )
        .replace(
          CARD_BLOCK_TAG_REGEX,
          (_cardMatch, attrs: string, cardInner: string) =>
            renderCardMarkdown(attrs, cardInner)
        )
        .split('\n')
        .map((line) => line.trim())
        .filter(Boolean);

      return cards.join('\n');
    })
    .replace(CARD_SELF_CLOSING_TAG_REGEX, (_match, attrs: string) =>
      renderCardMarkdown(attrs)
    )
    .replace(CARD_BLOCK_TAG_REGEX, (_match, attrs: string, cardInner: string) =>
      renderCardMarkdown(attrs, cardInner)
    )
    .replace(KEY_TABLE_TAG_REGEX, (_match, inner: string) =>
      renderKeyTableMarkdown(inner)
    )
    .replace(CODE_BLOCK_COMMAND_REGEX, (_match, attrs: string) => {
      const command =
        readTagAttribute(attrs, '__pnpmCommand__') ??
        readTagAttribute(attrs, '__npmCommand__') ??
        readTagAttribute(attrs, '__bunCommand__') ??
        readTagAttribute(attrs, '__yarnCommand__');

      return command ? `\`\`\`bash\n${command}\n\`\`\`` : '';
    })
    .replace(
      RELEASE_INDEX_TAG_REGEX,
      () =>
        renderers?.releaseIndex?.() ??
        'See [Plate Releases](https://github.com/udecode/plate/releases) for the full release history.'
    )
    .replace(
      TOOLBAR_BUTTONS_CATALOG_TAG_REGEX,
      () => renderers?.toolbarButtonsCatalog?.() ?? ''
    )
    .replace(
      EDITOR_COMPARISON_TAG_REGEX,
      (
        _match,
        kind: keyof typeof EDITOR_COMPARISON_RENDERERS,
        attributes: string
      ) => {
        const locale: EditorComparisonLocale =
          readTagAttribute(attributes, 'locale') === 'cn' ? 'cn' : 'en';

        return EDITOR_COMPARISON_RENDERERS[kind](locale);
      }
    )
    .replace(TIER_CALLOUT_TAG_REGEX, (_match, attributes: string) => {
      const tier = readTagAttribute(attributes, 'tier');
      if (tier !== 'business' && tier !== 'pro') {
        throw new Error(`Invalid TierCallout tier: ${tier}`);
      }
      const { monthly, name, price } = getDocsTier(tier);
      return [
        `**${name}** ${price} (~$${monthly}/mo equiv., no monthly plan, excl. VAT)`,
        DOCS_TIER_SCOPE,
        '[View pricing](/pricing) · [Setup & install](/docs/pro/installation)',
      ].join('\n\n');
    })
    .replace(TIER_TABLE_TAG_REGEX, () =>
      [
        '| Plan | Price | Included |',
        '| --- | --- | --- |',
        ...DOCS_TIERS.map(
          ({ href, includes, name, price }) =>
            `| [${name}](${href}) | ${price} | ${includes} |`
        ),
      ].join('\n')
    )
    .replace(PRO_SLICE_INFO_TAG_REGEX, (_match, attributes: string) =>
      renderProSliceInfoMarkdown(readTagAttribute(attributes, 'name'))
    )
    .replace(BUSINESS_MODULE_INFO_TAG_REGEX, (_match, attributes: string) =>
      renderBusinessModuleInfoMarkdown(readTagAttribute(attributes, 'name'))
    )
    .replace(TEMPLATE_SPOTLIGHT_TAG_REGEX, (_match, attributes: string) =>
      renderTemplateSpotlightMarkdown(readTagAttribute(attributes, 'id'))
    )
    .replace(/\n{3,}/g, '\n\n');

  const unmaskedCodes = unmaskTokens(transformed, 'CODE', codes);
  return unmaskTokens(unmaskedCodes, 'FENCE', fences);
}

export function findRawJsxTags(markdown: string): string[] {
  const { masked: fenceMasked } = maskFences(markdown);
  const { masked: codeMasked } = maskInlineCode(fenceMasked);
  const found = new Set<string>();

  for (const match of codeMasked.matchAll(RAW_JSX_TAG_REGEX)) {
    if (match[1]) found.add(match[1]);
  }

  return [...found].sort();
}
