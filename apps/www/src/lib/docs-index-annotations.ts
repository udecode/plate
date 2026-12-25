const DOCS_SUBPATH_OVERRIDES: Record<string, string[]> = {
  'agent-automations': ['platejs/ai/automations'],
  'agent-memory': ['platejs/ai/memory'],
  'api/core/plate-components': ['platejs/react'],
  'api/core/plate-store': ['platejs/react'],
  'api/dom': ['platejs/dom'],
  'api/react-hooks': ['platejs/react'],
  'authored-changes': ['platejs/authored', 'platejs/authored/react'],
  'basic-blocks': ['platejs/react'],
  'basic-marks': ['platejs/react'],
  'block-placeholder': ['platejs/react'],
  'code-block': ['platejs/react', 'platejs/code-block/codemirror'],
  combobox: ['platejs/react'],
  comment: ['platejs/comments', 'platejs/comments/react'],
  'deep-research': ['platejs/ai/research'],
  discussion: ['platejs/comments', 'platejs/comments/react'],
  docx: ['platejs/docx'],
  equation: ['platejs/math'],
  font: ['platejs/react'],
  'format-painter': ['platejs/react'],
  indent: ['platejs/react'],
  'line-height': ['platejs/react'],
  link: ['platejs/react'],
  list: ['platejs/react'],
  'live-block': ['platejs/ai/blocks'],
  'local-sync': ['platejs/sync'],
  'non-printing': ['platejs', 'platejs/non-printing/react'],
  'paragraph-borders': ['platejs/react'],
  resizable: ['platejs/react'],
  'slash-command': ['platejs/react'],
  suggestion: ['platejs/authored', 'platejs/authored/react'],
  'text-align': ['platejs/react'],
};

const DOCS_REGISTRY_OVERRIDES: Record<string, string> = {
  equation: 'math',
  'slash-command': 'slash',
  'text-align': 'align',
};

const SKIP_DIRECT_REGISTRY_SLUGS = new Set(['editor']);

export function summarizeDescription(
  description: string | undefined,
  maxLength = 120
): string {
  if (!description) return '';

  const collapsed = description.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';

  const sentenceMatch = /^(.+?[.!?])(?:\s|$)/.exec(collapsed);
  const firstSentence = sentenceMatch?.[1] ?? collapsed;

  if (firstSentence.length <= maxLength) return firstSentence;

  const clipped = firstSentence.slice(0, maxLength - 3).trimEnd();
  const lastSpace = clipped.lastIndexOf(' ');
  const clean =
    lastSpace > Math.floor((maxLength - 3) * 0.6)
      ? clipped.slice(0, lastSpace).replace(/[,;:\s]+$/, '')
      : clipped;

  return `${clean}...`;
}

export function formatDocsIndexAnnotation(
  slug: string,
  {
    entrypoints,
    packageName = 'platejs',
    registryNames,
  }: {
    entrypoints: ReadonlySet<string>;
    packageName?: string;
    registryNames?: ReadonlySet<string>;
  }
): string {
  const cleanSlug = slug.replace(/^\/+|\/+$/g, '');
  if (!cleanSlug) return '';

  const hints: string[] = [];

  if (packageName === 'platejs') {
    const candidates = DOCS_SUBPATH_OVERRIDES[cleanSlug] ?? [
      `platejs/${cleanSlug}`,
      `platejs/${cleanSlug}/react`,
    ];
    const matched = candidates.filter((entry) => entrypoints.has(entry));

    for (const entry of matched) {
      hints.push(`\`${entry}\``);
    }

    if (registryNames) {
      let uiName: string | undefined;

      if (cleanSlug.startsWith('components/')) {
        const comp = cleanSlug.slice('components/'.length);
        if (registryNames.has(comp)) uiName = comp;
      } else if (!SKIP_DIRECT_REGISTRY_SLUGS.has(cleanSlug)) {
        const override = DOCS_REGISTRY_OVERRIDES[cleanSlug];
        if (override && registryNames.has(override)) {
          uiName = override;
        } else if (registryNames.has(`${cleanSlug}-kit`)) {
          uiName = `${cleanSlug}-kit`;
        } else if (registryNames.has(cleanSlug)) {
          uiName = cleanSlug;
        }
      }

      if (uiName) {
        hints.push(`\`@plate/${uiName}\``);
      }
    }
  } else if (entrypoints.has(`${packageName}/${cleanSlug}`)) {
    hints.push(`\`${packageName}/${cleanSlug}\``);
  }

  return hints.length > 0 ? `(${hints.join(', ')})` : '';
}
