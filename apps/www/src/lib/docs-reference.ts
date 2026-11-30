import apiReferenceData from '@/generated/api-reference-manifest.json';
import componentPropsData from '@/generated/component-props-manifest.json';
import specEvidenceData from '@/generated/spec-evidence-manifest.json';

export type ApiReferenceSymbol = {
  aliases: string[];
  documentation: string;
  entrypoint: string;
  kind: string;
  name: string;
  runtime: boolean;
  signature: string;
  source: string | null;
  typeParameters: string[];
};

type ApiReferenceManifest = {
  packages: {
    platejs: {
      symbols: Record<string, ApiReferenceSymbol>;
    };
  };
};

export type ExtractedProp = {
  default?: string;
  deprecated?: boolean;
  description?: string;
  experimental?: boolean;
  name: string;
  required: boolean;
  type: string;
};

export type ExtractedDataAttribute = {
  name: string;
  values?: string[];
};

export type ExtractedComponentExport = {
  dataAttributes?: ExtractedDataAttribute[];
  description?: string;
  extends?: string[];
  name: string;
  props: ExtractedProp[];
  source: string;
};

type ComponentPropsManifest = {
  components: Record<string, ExtractedComponentExport[]>;
  schemaVersion: 1;
};

export type SpecEvidenceItem = {
  id: string;
  text: string;
};

export type SpecEvidenceGroup = {
  items: SpecEvidenceItem[];
  title: string;
};

export type SpecEvidenceDomain = {
  count: number;
  groups: SpecEvidenceGroup[];
};

type SpecEvidenceManifest = {
  schemaVersion: 1;
  specs: Record<string, SpecEvidenceDomain>;
};

export type ApiReferenceQuery = {
  entrypoint?: string;
  kind?: string;
  prefix?: string;
  runtimeOnly?: boolean;
  symbols?: string[];
};

const apiManifest = apiReferenceData as ApiReferenceManifest;
const componentManifest = componentPropsData as ComponentPropsManifest;
const specManifest = specEvidenceData as SpecEvidenceManifest;

const ALL_API_SYMBOLS = Object.values(apiManifest.packages.platejs.symbols);
const PIPE_REGEX = /\|/g;
const NEWLINE_REGEX = /\r?\n/g;
const DEPRECATED_TAG_REGEX = /@deprecated\b/i;
const EXPERIMENTAL_TAG_REGEX = /@experimental\b/i;

function escapeMarkdownCell(value: string) {
  return value.replace(PIPE_REGEX, '\\|').replace(NEWLINE_REGEX, ' ').trim();
}

export function getApiSymbolFlags(symbol: ApiReferenceSymbol) {
  return {
    deprecated: DEPRECATED_TAG_REGEX.test(symbol.documentation),
    experimental: EXPERIMENTAL_TAG_REGEX.test(symbol.documentation),
  };
}

export function queryApiReferenceSymbols({
  entrypoint,
  kind,
  prefix,
  runtimeOnly = false,
  symbols,
}: ApiReferenceQuery): ApiReferenceSymbol[] {
  const symbolSet = symbols?.length ? new Set(symbols) : null;

  const filtered = ALL_API_SYMBOLS.filter((entry) => {
    if (entrypoint && entry.entrypoint !== entrypoint) return false;
    if (kind && entry.kind !== kind) return false;
    if (runtimeOnly && !entry.runtime) return false;
    if (prefix && !entry.name.startsWith(prefix)) return false;
    if (symbolSet && !symbolSet.has(entry.name)) return false;

    return true;
  });

  if (symbols?.length) {
    const order = new Map(symbols.map((name, index) => [name, index]));

    return filtered.sort((a, b) => {
      const diff = (order.get(a.name) ?? 0) - (order.get(b.name) ?? 0);

      return diff !== 0 ? diff : a.entrypoint.localeCompare(b.entrypoint);
    });
  }

  return filtered.sort((a, b) => {
    if (a.runtime !== b.runtime) return a.runtime ? -1 : 1;

    return a.name.localeCompare(b.name);
  });
}

export function renderApiReferenceMarkdown(query: ApiReferenceQuery): string {
  const entries = queryApiReferenceSymbols(query);

  if (entries.length === 0) return '';

  const rows = [
    '| Symbol | Kind | Signature | Description |',
    '| --- | --- | --- | --- |',
  ];

  for (const entry of entries) {
    const flags = getApiSymbolFlags(entry);
    const badges = [
      flags.deprecated ? '_(deprecated)_' : '',
      flags.experimental ? '_(experimental)_' : '',
    ]
      .filter(Boolean)
      .join(' ');
    const nameCell = badges
      ? `\`${entry.name}\` ${badges}`
      : `\`${entry.name}\``;
    const signature = entry.signature.split('\n')[0];
    const desc = escapeMarkdownCell(entry.documentation || '—');

    rows.push(
      `| ${nameCell} | \`${entry.kind}\` | \`${escapeMarkdownCell(signature)}\` | ${desc} |`
    );
  }

  const header = query.entrypoint
    ? `Exports from \`${query.entrypoint}\`:\n\n`
    : '';

  return `${header}${rows.join('\n')}`;
}

export function getComponentPropsExports(
  name: string
): ExtractedComponentExport[] {
  return componentManifest.components[name] ?? [];
}

export function renderComponentPropsMarkdown(name: string): string {
  const exportsList = getComponentPropsExports(name);

  if (exportsList.length === 0) return '';

  const blocks: string[] = ['## Props'];

  for (const exp of exportsList) {
    const lines: string[] = [`### ${exp.name}`];

    if (exp.description) {
      lines.push('', exp.description);
    }

    if (exp.extends?.length) {
      lines.push(
        '',
        `Extends: ${exp.extends.map((item) => `\`${item}\``).join(', ')}`
      );
    }

    if (exp.props.length > 0) {
      lines.push(
        '',
        '| Prop | Type | Default | Description |',
        '| --- | --- | --- | --- |'
      );

      for (const prop of exp.props) {
        const badges = [
          prop.required ? '_(required)_' : '',
          prop.deprecated ? '_(deprecated)_' : '',
          prop.experimental ? '_(experimental)_' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const propCell = badges
          ? `\`${prop.name}\` ${badges}`
          : `\`${prop.name}\``;
        const typeCell = `\`${escapeMarkdownCell(prop.type)}\``;
        const defaultCell = prop.default
          ? `\`${escapeMarkdownCell(prop.default)}\``
          : '—';
        const descCell = escapeMarkdownCell(prop.description || '—');

        lines.push(
          `| ${propCell} | ${typeCell} | ${defaultCell} | ${descCell} |`
        );
      }
    }

    if (exp.dataAttributes?.length) {
      lines.push('', '| Data attribute | Values |', '| --- | --- |');

      for (const attr of exp.dataAttributes) {
        const valuesCell = attr.values?.length
          ? attr.values.map((v) => `\`${escapeMarkdownCell(v)}\``).join(' \\| ')
          : '_present / dynamic_';

        lines.push(`| \`[${attr.name}]\` | ${valuesCell} |`);
      }
    }

    blocks.push(lines.join('\n'));
  }

  return blocks.join('\n\n');
}

export function getSpecEvidenceDomain(
  spec: string
): SpecEvidenceDomain | undefined {
  return specManifest.specs[spec];
}

export function renderSpecListMarkdown(spec: string): string {
  const domain = getSpecEvidenceDomain(spec);

  if (!domain || domain.groups.length === 0) return '';

  const sections: string[] = [
    `_Verified by ${domain.count} automated test${domain.count === 1 ? '' : 's'}._`,
  ];

  for (const group of domain.groups) {
    const items = group.items.map(
      (item) => `- [x] ${item.text} (\`${item.id}\`)`
    );

    sections.push(`### ${group.title}\n\n${items.join('\n')}`);
  }

  return sections.join('\n\n');
}
