/** One deterministic offline rewrite option shown in the circle-to-edit popover. */
export type InkInlineSuggestion = Readonly<{
  description: string;
  label: string;
  replacement: string;
}>;

const CURATED_REWRITES: ReadonlyArray<
  readonly [pattern: RegExp, options: readonly InkInlineSuggestion[]]
> = [
  [
    /awkward lines/i,
    [
      {
        description: 'Crisper editorial wording',
        label: 'Tighten',
        replacement: 'rough spots',
      },
      {
        description: 'Product-focused phrasing',
        label: 'Sharper',
        replacement: 'clunky copy',
      },
    ],
  ],
  [
    /completely unnecessary legacy/i,
    [
      {
        description: 'Cut stacked modifiers',
        label: 'Tighten',
        replacement: 'legacy',
      },
      {
        description: 'Direct phrasing',
        label: 'Sharper',
        replacement: 'outdated',
      },
    ],
  ],
  [
    /legacy toolbar/i,
    [
      {
        description: 'Focus on the tablet canvas',
        label: 'Tighten',
        replacement: 'floating dock',
      },
      {
        description: 'Simpler wording',
        label: 'Sharper',
        replacement: 'minimal pen dock',
      },
    ],
  ],
  [
    /dense paragraphs/i,
    [
      {
        description: 'Shorter phrasing',
        label: 'Tighten',
        replacement: 'long blocks',
      },
      {
        description: 'Active rhythm',
        label: 'Sharper',
        replacement: 'walls of text',
      },
    ],
  ],
  [
    /mark up drafts/i,
    [
      {
        description: 'Direct action verb',
        label: 'Tighten',
        replacement: 'edit drafts',
      },
      {
        description: 'Tactile phrasing',
        label: 'Sharper',
        replacement: 'redline docs',
      },
    ],
  ],
  [
    /100% client-side/i,
    [
      {
        description: 'Zero-latency framing',
        label: 'Tighten',
        replacement: 'locally in the browser',
      },
      {
        description: 'Device-first phrasing',
        label: 'Sharper',
        replacement: 'on-device with zero server',
      },
    ],
  ],
];

const FILLER_WORDS =
  /\b(?:actually|basically|completely|extremely|just|literally|really|simply|totally|very)\s+/giu;

const preserveLeadingCase = (source: string, replacement: string): string => {
  const first = source[0];

  if (!first || !replacement) return replacement;
  if (first === first.toUpperCase() && first !== first.toLowerCase()) {
    return replacement[0].toUpperCase() + replacement.slice(1);
  }

  return replacement;
};

/**
 * Generate instant zero-server inline edit suggestions for a circled phrase.
 */
export const suggestInlineEdits = (
  selectedText: string
): readonly InkInlineSuggestion[] => {
  const trimmed = selectedText.trim();

  if (!trimmed) return [];

  for (const [pattern, options] of CURATED_REWRITES) {
    if (pattern.test(trimmed)) {
      return options.map((option) => ({
        ...option,
        replacement: preserveLeadingCase(trimmed, option.replacement),
      }));
    }
  }

  const tightened = trimmed
    .replace(FILLER_WORDS, '')
    .replace(/\s{2,}/g, ' ')
    .trim();

  if (tightened && tightened.toLowerCase() !== trimmed.toLowerCase()) {
    return [
      {
        description: 'Drop filler modifiers',
        label: 'Tighten',
        replacement: preserveLeadingCase(trimmed, tightened),
      },
    ];
  }

  return [
    {
      description: 'Uppercase emphasis',
      label: 'UPPERCASE',
      replacement: trimmed.toUpperCase(),
    },
  ];
};
