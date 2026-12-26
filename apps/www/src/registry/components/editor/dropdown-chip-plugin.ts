import {
  type CodecEntry,
  type ElementOf,
  type NodeInsertOptions,
  type Path,
  definePlugin,
  docxRule,
  htmlRule,
  markdownRule,
  plainTextRule,
  property,
  schemaContribution,
  type Transaction,
  isElementNode,
  isTextNode,
  pathEquals,
  nodesAbove,
  nodesGet,
  nodesInsert,
  nodesSet,
  pointsAfter,
  pointsEnd,
  selectionSet,
  textInsert,
} from 'platejs';
import {
  type DropdownChipNodeData,
  type DropdownOption,
  type DropdownPreset,
  BUILTIN_DROPDOWN_PRESETS,
  DROPDOWN_CHIP_TYPE,
  isPresetBoundDropdownChip,
  normalizeDropdownOptions,
  parseDropdownChipNodeData,
} from 'platejs/labs/format-blocks';

export { DROPDOWN_CHIP_TYPE };

const HTML_DROPDOWN_CHIP_ATTR = 'data-editor-html-dropdown-chip';
const HTML_DROPDOWN_CHIP_DATA_ATTR = 'data-editor-dropdown-chip-data';
const MARKDOWN_URL_PREFIX = 'dropdown:';
const PRESET_ID_PATTERN = /^[a-zA-Z0-9._:-]{1,80}$/u;

export type DropdownChipInsertOptions = NodeInsertOptions & {
  /** Insert a trailing space when the chip lands at the end of a block. */
  trailingSpace?: boolean;
};

export type ResolvedDropdownChip = Readonly<{
  label?: string;
  /** True when a locked org preset backs the chip (no custom values). */
  locked: boolean;
  options: readonly DropdownOption[];
  preset?: DropdownPreset;
  selected?: DropdownOption;
  selectedValue: string;
}>;

/** JSON-shaped twin of `DropdownOption` for the schema's JSON guard. */
type DropdownOptionJson = Readonly<{
  label: string;
  tone: DropdownOption['tone'];
  value: string;
}>;

const isDropdownOptionList = (
  value: unknown
): value is readonly DropdownOptionJson[] =>
  Array.isArray(value) &&
  value.length > 0 &&
  normalizeDropdownOptions(value).length === value.length;

const readChipData = (node: Readonly<Record<string, unknown>>) =>
  parseDropdownChipNodeData({
    label: node.label,
    options: node.options,
    presetId: node.presetId,
    selectedValue: node.selectedValue,
  });

/**
 * Resolves a chip's visible options. Preset-bound chips read the live preset
 * list; an unknown preset shows the raw value with no options.
 */
export function resolveDropdownChip(
  node: Readonly<Record<string, unknown>>,
  presets: readonly DropdownPreset[] = BUILTIN_DROPDOWN_PRESETS
): ResolvedDropdownChip {
  const data = readChipData(node);
  const selectedValue =
    typeof node.selectedValue === 'string' ? node.selectedValue : '';
  if (!data) return { locked: false, options: [], selectedValue };

  if (isPresetBoundDropdownChip(data)) {
    const preset = presets.find((p) => p.presetId === data.presetId);
    return {
      label: preset?.label,
      locked: preset?.locked === true,
      options: preset?.options ?? [],
      preset,
      selected: preset?.options.find((o) => o.value === data.selectedValue),
      selectedValue: data.selectedValue,
    };
  }

  return {
    label: data.label,
    locked: false,
    options: data.options,
    selected: data.options.find((o) => o.value === data.selectedValue),
    selectedValue: data.selectedValue,
  };
}

/** `Label: Option` (or just the option) for text exports. */
export function formatDropdownChipText(chip: ResolvedDropdownChip): string {
  const option = chip.selected?.label ?? chip.selectedValue;
  return chip.label ? `${chip.label}: ${option}` : option;
}

/**
 * Portable ad-hoc form for HTML and Markdown. It never carries `presetId`, so
 * exported content cannot claim an org preset when pasted elsewhere.
 */
const toPortableChipData = (
  chip: ResolvedDropdownChip
): DropdownChipNodeData | null =>
  chip.options.length > 0 && chip.selected
    ? parseDropdownChipNodeData({
        label: chip.label,
        options: chip.options,
        selectedValue: chip.selectedValue,
      })
    : null;

/**
 * Untrusted input decodes only to an ad-hoc chip: any `presetId` is dropped,
 * and data that fails validation falls back to the visible text.
 */
export function decodeUntrustedDropdownChip(
  raw: unknown
): DropdownChipNodeData | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const { presetId: _presetId, ...rest } = raw as Record<string, unknown>;
  const data = parseDropdownChipNodeData(rest);
  return data && !isPresetBoundDropdownChip(data) ? data : null;
}

const parseJson = (raw: string | null | undefined): unknown => {
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
};

const decodeUriComponentSafe = (value: string): string | null => {
  try {
    return decodeURIComponent(value);
  } catch {
    return null;
  }
};

/**
 * Server-safe copied plugin for inline color-toned status pills
 * (`dropdownChip`). A chip is either preset-bound `{ presetId, selectedValue }`
 * or ad-hoc `{ label?, options, selectedValue }`. It never stores `locked`,
 * which belongs to `BaseLockPlugin`.
 */
/** Inserts a dropdown chip inline node inside `tx`. */
export function insertDropdownChip(
  tx: Transaction,
  input: DropdownChipNodeData,
  options: DropdownChipInsertOptions = {},
  type: string = DROPDOWN_CHIP_TYPE
): boolean {
  const data = parseDropdownChipNodeData(input);
  if (!data) return false;
  const { trailingSpace, ...insertOptions } = options;
  nodesInsert(tx, { ...data, children: [{ text: '' }], type }, insertOptions);

  if (insertOptions.at !== undefined || insertOptions.select === false) {
    return true;
  }
  const caret = tx.selection();
  const chip = caret && nodesAbove(tx, { at: caret.focus, type });
  const after = chip && pointsAfter(tx, chip[0]);
  if (!after) return true;
  selectionSet(tx, after);

  const block = nodesAbove(tx, {
    at: after,
    match: (node) => isElementNode(node) && tx.schema.isBlock(node),
  });
  const blockEnd = block && pointsEnd(tx, block[0]);
  if (
    trailingSpace &&
    blockEnd &&
    pathEquals(after.path, blockEnd.path) &&
    after.offset === blockEnd.offset
  ) {
    textInsert(tx, ' ');
  }

  return true;
}

/** Updates the selected value of a dropdown chip node inside `tx`. */
export function setDropdownChipValue(
  tx: Transaction,
  selectedValue: string,
  options: Readonly<{ at: Path }>,
  type: string = DROPDOWN_CHIP_TYPE
): boolean {
  const entry = nodesGet(tx, options.at, { type });
  if (!entry) return false;
  const [node] = entry;
  const data = readChipData(node);
  if (!data || data.selectedValue === selectedValue) return false;
  if (
    !isPresetBoundDropdownChip(data) &&
    !data.options.some((o) => o.value === selectedValue)
  ) {
    return false;
  }
  nodesSet(tx, { selectedValue }, { at: options.at });

  return true;
}

export const BaseDropdownChipPlugin = definePlugin({
  key: DROPDOWN_CHIP_TYPE,
  build() {
    return [
      schemaContribution(
        {
          element: {
            properties: {
              label: property.string({
                validate: (value): value is string =>
                  typeof value === 'string' && value.length <= 64,
                validationVersion: 1,
              }),
              options: property.json({
                validate: isDropdownOptionList,
                validationVersion: 1,
              }),
              presetId: property.string({
                validate: (value): value is string =>
                  typeof value === 'string' && PRESET_ID_PATTERN.test(value),
                validationVersion: 1,
              }),
              selectedValue: property.string({
                required: true,
                validate: (value): value is string =>
                  typeof value === 'string' &&
                  value.trim().length > 0 &&
                  value.length <= 64,
                validationVersion: 1,
              }),
            },
            type: DROPDOWN_CHIP_TYPE,
            void: 'markable-inline',
          },
        },
        DROPDOWN_CHIP_TYPE
      ),
      docxRule(DROPDOWN_CHIP_TYPE, {
        encode: ({ node }: { node: any }) => ({
          kind: 'text' as const,
          text: formatDropdownChipText(resolveDropdownChip(node)),
        }),
      } as unknown as CodecEntry),
      htmlRule(DROPDOWN_CHIP_TYPE, {
        decode: ({ element, preserve }: { element: any; preserve: any }) => {
          const data = decodeUntrustedDropdownChip(
            parseJson(element.getAttribute(HTML_DROPDOWN_CHIP_DATA_ATTR))
          );
          if (!data) return undefined;
          preserve(HTML_DROPDOWN_CHIP_ATTR, HTML_DROPDOWN_CHIP_DATA_ATTR);

          return { ...data, children: [{ text: '' }] };
        },
        encode: ({
          content,
          node,
          preserve,
        }: {
          content: any;
          node: any;
          preserve: any;
        }) => {
          const chip = resolveDropdownChip(node);
          const text = formatDropdownChipText(chip);
          const portable = toPortableChipData(chip);
          if (!portable) return { children: [content, { text }], tag: 'span' };
          preserve('selectedValue');
          if (chip.label) preserve('label');
          if (node.options) preserve('options');

          return {
            attributes: {
              [HTML_DROPDOWN_CHIP_ATTR]: '',
              [HTML_DROPDOWN_CHIP_DATA_ATTR]: JSON.stringify(portable),
            },
            children: [content, { text }],
            tag: 'span',
          };
        },
        match: [
          { attributes: { [HTML_DROPDOWN_CHIP_ATTR]: true }, tag: 'span' },
        ],
        priority: 16,
      } as unknown as CodecEntry),
      markdownRule(DROPDOWN_CHIP_TYPE, {
        decode: ({ marks, node }: { marks: any; node: any }) => {
          if (!node.url.startsWith(MARKDOWN_URL_PREFIX)) return undefined;
          const json = decodeUriComponentSafe(
            node.url.slice(MARKDOWN_URL_PREFIX.length)
          );
          const data = decodeUntrustedDropdownChip(parseJson(json));
          if (!data) return undefined;

          return {
            ...data,
            children: [{ ...marks, text: '' }],
            type: DROPDOWN_CHIP_TYPE,
          };
        },
        encode: ({
          encodePhrasing,
          node,
          preserve,
        }: {
          encodePhrasing: any;
          node: any;
          preserve: any;
        }) => {
          const chip = resolveDropdownChip(node);
          const text = formatDropdownChipText(chip);
          const first = node.children[0];
          const leaf = isTextNode(first) ? { ...first, text } : { text };
          const portable = toPortableChipData(chip);
          if (!portable) return encodePhrasing([leaf]);
          preserve('selectedValue');
          if (chip.label) preserve('label');
          if (node.options) preserve('options');

          return {
            children: encodePhrasing([leaf]),
            type: 'link' as const,
            url: `${MARKDOWN_URL_PREFIX}${encodeURIComponent(JSON.stringify(portable))}`,
          };
        },
        node: 'link',
        priority: 13,
      } as unknown as CodecEntry),
      plainTextRule(DROPDOWN_CHIP_TYPE, {
        encode: ({ node }: { node: any }) =>
          formatDropdownChipText(resolveDropdownChip(node)),
      } as unknown as CodecEntry),
    ];
  },
});

/** Dropdown chip element shape derived from {@link BaseDropdownChipPlugin}. */
export type DropdownChipElementNode = ElementOf<typeof BaseDropdownChipPlugin>;
