'use client';

import { cn } from 'cn';
import {
  BookOpenCheckIcon,
  FileTextIcon,
  ListTodoIcon,
  LockIcon,
  PaletteIcon,
  PenLineIcon,
  ShieldCheckIcon,
  TriangleAlertIcon,
  UserIcon,
} from 'lucide-react';
import {
  type Block,
  type Editor,
  elementOf,
  ends,
  hasPlugin,
  insertBlocks,
  isElementNode,
  isTextNode,
  type NodeJSON,
  rangeOf,
  replace,
  selectionOf,
  setProps,
  span,
  type Transaction,
  valueOf,
} from 'platejs';
import { AuthoredPlugin, authoredPropose } from 'platejs/authored';
import {
  type BuildingBlockDefinition,
  type DropdownPreset,
  type ExemplarBleedCategory,
  type FormatComposerDockMode,
  type SafeFormatTransferPrompt,
  type StyleBlueprint,
  type StyleBlueprintApplyPlan,
  type StyleCalloutTone,
  applyStyleBlueprint,
  BUILTIN_BUILDING_BLOCKS,
  BUILTIN_DROPDOWN_PRESETS,
  buildSafeFormatTransferPrompt,
  extractStyleBlueprint,
  FORMAT_TRANSFER_DEFAULT_AUTHOR_ID,
  sanitizeBuildingBlockNodes,
  scanTransferOutputForExemplarBleed,
} from 'platejs/labs/format-blocks';
import { useEditor } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import type { MentionContextSource } from '@/registry/components/editor/mention';
import { PlateAiIcon } from '@/registry/components/editor/plate-ai-icon';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/registry/components/editor/popover';

import { insertDropdownChip } from './dropdown-chip-plugin';
import { StyleBlueprintTokens } from './format-blocks-shell';

const nodeText = (node: NodeJSON): string =>
  isElementNode(node) ? node.children.map(nodeText).join('') : node.text;

const blocksOf = (reader: Editor | Transaction, root?: string): Block[] => {
  const { doc } = reader.state;
  const size = doc.size(root);
  if (size <= 0) return [];
  const out: Block[] = [];
  for (const [key, at] of doc.nodes(span(0, size, root))) {
    if (doc.resolve(at).length === 0) {
      const blk = elementOf(reader, key);
      if (blk) out.push(blk);
    }
  }
  return out;
};

type JsonNode = Record<string, unknown>;

const CALLOUT_VARIANT_BY_TONE: Readonly<
  Record<StyleCalloutTone, string | undefined>
> = {
  info: 'note',
  neutral: undefined,
  success: 'tip',
  warning: 'warning',
};

const LINE_HEIGHT_BY_TOKEN = { normal: 1.6, relaxed: 1.9, tight: 1.35 };

const LEGACY_HEADING = /^h([1-6])$/u;

type SchemaReader = Pick<Transaction['state']['schema'], 'marks' | 'nodes'>;

const KNOWN_ELEMENT_PROPS = new Set([
  'align',
  'indent',
  'level',
  'lineHeight',
  'listType',
  'presetId',
  'selectedValue',
  'url',
  'variant',
]);

const knows = (
  schema: SchemaReader,
  key: string,
  placement: 'element' | 'text',
  type?: string
) => {
  if (placement === 'text') {
    return Object.hasOwn(schema.marks, key);
  }
  if (type && Object.hasOwn(schema.nodes, type)) {
    const spec = schema.nodes[type];
    if (spec?.defaults && Object.hasOwn(spec.defaults, key)) return true;
  }
  return KNOWN_ELEMENT_PROPS.has(key);
};

const allowsContent = (
  schema: SchemaReader,
  type: string,
  kind: 'block' | 'text'
) => {
  const content = schema.nodes[type]?.content ?? '';
  if (kind === 'text') {
    return content.includes('inline') || content.includes('text');
  }
  return content.includes('block') || content.includes('paragraph');
};

/**
 * Maps engine block shapes (`p`, `h2`, callout `tone`) to Plate nodes
 * (`paragraph`, `heading` + `level`, callout `variant`). With a schema,
 * it also drops marks and properties the editor does not declare and turns
 * unknown block types into paragraphs, so the insert never fails validation.
 */
export function toPlateBlockNodes(
  nodes: readonly unknown[],
  schema?: SchemaReader,
  parentType?: string
): NodeJSON[] {
  const types = schema ? new Set(Object.keys(schema.nodes)) : null;

  return nodes.flatMap((raw): NodeJSON[] => {
    if (!raw || typeof raw !== 'object') return [];
    const node = { ...(raw as JsonNode) };
    if (!Array.isArray(node.children)) {
      if (!schema) return [node as NodeJSON];
      return [
        Object.fromEntries(
          Object.entries(node).filter(
            ([key]) => key === 'text' || knows(schema, key, 'text', parentType)
          )
        ) as NodeJSON,
      ];
    }
    const heading =
      typeof node.type === 'string' ? LEGACY_HEADING.exec(node.type) : null;
    if (heading) {
      node.type = 'heading';
      node.level = Number(heading[1]);
    } else if (node.type === 'p') {
      node.type = 'paragraph';
    } else if (node.type === 'callout' && 'tone' in node) {
      const variant = CALLOUT_VARIANT_BY_TONE[node.tone as StyleCalloutTone];
      delete node.tone;
      if (variant) node.variant = variant;
    }
    if (types && !types.has(String(node.type))) {
      node.type = 'paragraph';
    }
    const type = String(node.type);
    // Container blocks such as callouts hold paragraphs, not bare text.
    const holdsText = node.children.some(
      (child) => !!child && typeof child === 'object' && 'text' in child
    );
    if (
      schema &&
      holdsText &&
      type !== 'paragraph' &&
      !allowsContent(schema, type, 'text') &&
      allowsContent(schema, type, 'block')
    ) {
      node.children = [{ children: node.children, type: 'paragraph' }];
    }
    node.children = toPlateBlockNodes(node.children as unknown[], schema, type);
    if (!schema) return [node as NodeJSON];

    return [
      Object.fromEntries(
        Object.entries(node).filter(
          ([key]) =>
            key === 'children' ||
            key === 'type' ||
            knows(schema, key, 'element', type)
        )
      ) as NodeJSON,
    ];
  });
}

const stripIds = (nodes: readonly unknown[]): unknown[] =>
  nodes.map((raw) => {
    if (!raw || typeof raw !== 'object') return raw;
    const { authored: _a, id: _id, ...rest } = raw as JsonNode;
    return Array.isArray(rest.children)
      ? { ...rest, children: stripIds(rest.children) }
      : rest;
  });

/** Ranks blocks by title, slug, category and description. */
export function searchBuildingBlocks(
  blocks: readonly BuildingBlockDefinition[],
  query: string
): BuildingBlockDefinition[] {
  const terms = query.trim().toLowerCase().split(/\s+/u).filter(Boolean);
  const visible = blocks.filter((block) => block.status !== 'deprecated');
  if (terms.length === 0) return [...visible];

  return visible
    .map((block) => {
      const title = block.title.toLowerCase();
      const haystack =
        `${title} ${block.slug} ${block.category} ${block.description}`.toLowerCase();
      if (!terms.every((term) => haystack.includes(term))) return null;
      const score = terms.reduce(
        (sum, term) => sum + (title.startsWith(term) ? 2 : 0),
        0
      );
      return { block, score };
    })
    .filter((hit) => hit !== null)
    .sort((a, b) => b.score - a.score)
    .map((hit) => hit.block);
}

/**
 * Inserts a sanitized Building Block after the current block, replacing it
 * when it is an empty paragraph. Refuses blocks that fail the allowlist.
 */
export function insertBuildingBlock(
  tx: Transaction,
  block: BuildingBlockDefinition,
  options: Readonly<{ at?: number }> = {}
): boolean {
  const sanitized = sanitizeBuildingBlockNodes(block.nodes);
  if (!sanitized.ok) return false;
  const nodes = toPlateBlockNodes(sanitized.nodes, tx.state.schema);
  const topBlocks = blocksOf(tx);

  if (options.at !== undefined) {
    if (topBlocks.length === 0) {
      replace(tx, 0, 0, 'main', nodes);
    } else if (options.at <= 0) {
      insertBlocks(tx, nodes, topBlocks[0].key, 'before');
    } else if (options.at >= topBlocks.length) {
      const lastTop = topBlocks.at(-1);
      if (lastTop) insertBlocks(tx, nodes, lastTop.key, 'after');
    } else {
      insertBlocks(tx, nodes, topBlocks[options.at].key, 'before');
    }
    return true;
  }

  const selRange = rangeOf(selectionOf(tx));
  const top = selRange
    ? topBlocks.find(
        (blk) =>
          selRange.anchor.pos >= blk.at && selRange.anchor.pos <= blk.end + 1
      )
    : undefined;

  if (
    top &&
    top.node.type === 'paragraph' &&
    top.node.children.every((child) => isTextNode(child) && child.text === '')
  ) {
    replace(tx, top.at, top.end + 1, top.root, nodes);
    return true;
  }

  if (top) {
    insertBlocks(tx, nodes, top.key, 'after');
  } else if (topBlocks.length > 0) {
    insertBlocks(tx, nodes, topBlocks[0].key, 'before');
  } else {
    replace(tx, 0, 0, 'main', nodes);
  }

  return true;
}

export type DropdownMentionSourceOptions = Readonly<{
  onInsert?: (preset: DropdownPreset) => void;
  presets?: readonly DropdownPreset[];
}>;

/** `@` source that inserts a status pill bound to an approved preset. */
export function createDropdownMentionSource({
  onInsert,
  presets = BUILTIN_DROPDOWN_PRESETS,
}: DropdownMentionSourceOptions = {}): MentionContextSource {
  return {
    icon: <ListTodoIcon className="size-4" />,
    id: 'dropdowns',
    items: presets
      .filter((preset) => preset.status === 'approved')
      .map((preset) => ({
        description: preset.options.map((option) => option.label).join(' · '),
        keywords: ['dropdown', 'status', 'chip', preset.presetId],
        label: `${preset.label} dropdown`,
        onSelect: (tx: Transaction) => {
          const inserted = insertDropdownChip(
            tx,
            { presetId: preset.presetId, selectedValue: preset.defaultValue },
            { trailingSpace: true }
          );
          if (inserted) onInsert?.(preset);
        },
        ref: `dropdown:${preset.presetId}`,
      })),
    label: 'Dropdowns',
  };
}

export type BuildingBlockMentionSourceOptions = Readonly<{
  blocks?: readonly BuildingBlockDefinition[];
  onInsert?: (block: BuildingBlockDefinition) => void;
}>;

/** `@` source that inserts a Building Block below the caret. */
export function createBuildingBlockMentionSource({
  blocks = BUILTIN_BUILDING_BLOCKS,
  onInsert,
}: BuildingBlockMentionSourceOptions = {}): MentionContextSource {
  return {
    icon: <FileTextIcon className="size-4" />,
    id: 'building-blocks',
    items: searchBuildingBlocks(blocks, '').map((block) => ({
      description: block.description,
      keywords: ['block', 'template', block.slug, block.category],
      label: block.title,
      onSelect: (tx: Transaction) => {
        if (insertBuildingBlock(tx, block)) onInsert?.(block);
      },
      ref: `block:${block.blockId}`,
    })),
    label: 'Building blocks',
  };
}

function BlockBadges({ block }: Readonly<{ block: BuildingBlockDefinition }>) {
  return (
    <span className="ms-auto flex shrink-0 items-center gap-1 text-xs text-muted-foreground">
      {block.scope === 'org' && block.status === 'approved' ? (
        <span className="inline-flex items-center gap-0.5 text-emerald-700 dark:text-emerald-400">
          <ShieldCheckIcon className="size-3" />
          Approved
        </span>
      ) : (
        <span className="inline-flex items-center gap-0.5">
          <UserIcon className="size-3" />
          {block.status === 'draft' ? 'Draft' : 'Personal'}
        </span>
      )}
      {block.locked && <LockIcon aria-label="Locked" className="size-3" />}
    </span>
  );
}

export type BuildingBlocksPickerProps = Readonly<{
  authorId?: string;
  blocks: readonly BuildingBlockDefinition[];
  onBlocksChange?: (blocks: BuildingBlockDefinition[]) => void;
}>;

/**
 * Inserts personal and org-approved Building Blocks, and saves the selected
 * blocks as a new personal draft block.
 */
export function BuildingBlocksPicker({
  authorId = 'me',
  blocks,
  onBlocksChange,
}: BuildingBlocksPickerProps) {
  const editor = useEditor();
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState('');
  const [title, setTitle] = React.useState('');
  const [error, setError] = React.useState<string | null>(null);
  const hits = searchBuildingBlocks(blocks, query);

  const insert = (block: BuildingBlockDefinition) => {
    const at = selectionOf(editor)
      ? undefined
      : valueOf(editor).children.length;
    editor.update((tx) => {
      insertBuildingBlock(tx, block, { at });
    });
    setOpen(false);
  };

  const saveSelection = () => {
    const selRange = rangeOf(selectionOf(editor));
    const name = title.trim();
    if (!selRange || !name) {
      setError(name ? 'Select the blocks to save first.' : 'Name the block.');
      return;
    }
    const { from, root, to } = ends(selRange);
    const topBlocks = blocksOf(editor, root);
    const startIdx = topBlocks.findIndex(
      (blk) => from >= blk.at && from <= blk.end + 1
    );
    const endIdx = topBlocks.findIndex(
      (blk) => to >= blk.at && to <= blk.end + 1
    );
    const start = Math.max(0, Math.min(startIdx, endIdx));
    const end = Math.max(start, startIdx, endIdx);
    const nodes = stripIds(valueOf(editor).children.slice(start, end + 1));
    const sanitized = sanitizeBuildingBlockNodes(nodes);
    if (!sanitized.ok) {
      setError(`Can't save: ${sanitized.code ?? 'unsupported content'}.`);
      return;
    }
    const now = Date.now();
    const slug = name.toLowerCase().replaceAll(/[^a-z0-9]+/gu, '-');
    onBlocksChange?.([
      ...blocks,
      {
        authorId,
        blockId: `bb-${slug}-${now}`,
        category: 'Personal',
        contentDigestSha256: '',
        contributorIds: [authorId],
        description: `${sanitized.nodes.length} blocks saved from this doc.`,
        locked: false,
        nodes: sanitized.nodes,
        revision: 1,
        scope: 'personal',
        slug,
        status: 'draft',
        title: name,
        updatedAtMs: now,
        updatedBy: authorId,
      },
    ]);
    setTitle('');
    setError(null);
  };

  return (
    <Popover onOpenChange={setOpen} open={open}>
      <PopoverTrigger
        render={
          <Button
            data-slot="building-blocks-trigger"
            size="sm"
            variant="outline"
          />
        }
      >
        <FileTextIcon />
        <span className="hidden sm:inline">Blocks</span>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-80 p-0">
        <div className="border-b p-2">
          <Input
            aria-label="Search building blocks"
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search blocks…"
            value={query}
          />
        </div>
        <ul
          className="max-h-64 overflow-y-auto p-1"
          data-slot="building-blocks-list"
        >
          {hits.map((block) => (
            <li key={block.blockId}>
              <button
                className="flex w-full flex-col items-start gap-0.5 rounded-md px-2 py-1.5 text-start hover:bg-accent focus-visible:bg-accent focus-visible:outline-none"
                onClick={() => insert(block)}
                type="button"
              >
                <span className="flex w-full items-center gap-2 text-sm font-medium">
                  {block.title}
                  <BlockBadges block={block} />
                </span>
                <span className="line-clamp-1 text-xs text-muted-foreground">
                  {block.description}
                </span>
              </button>
            </li>
          ))}
          {hits.length === 0 && (
            <li className="px-2 py-3 text-center text-xs text-muted-foreground">
              No blocks match.
            </li>
          )}
        </ul>
        <form
          className="flex flex-col gap-1.5 border-t p-2"
          onSubmit={(event) => {
            event.preventDefault();
            saveSelection();
          }}
        >
          <span className="text-xs font-medium">Save selection as block</span>
          <div className="flex gap-1.5">
            <Input
              aria-label="Block name"
              onChange={(event) => setTitle(event.target.value)}
              placeholder="Block name"
              value={title}
            />
            <Button size="sm" type="submit">
              Save
            </Button>
          </div>
          {error && (
            <span className="text-xs text-destructive" role="alert">
              {error}
            </span>
          )}
        </form>
      </PopoverContent>
    </Popover>
  );
}

const sameJson = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);

/**
 * Applies a `match-format` plan as one tracked proposal. Each operation only
 * restyles existing blocks or inserts an empty status row, so the target's
 * text is unchanged. Returns the change id, or `null` when nothing changed.
 */
export function proposeStyleBlueprintPlan(
  editor: Editor,
  plan: StyleBlueprintApplyPlan,
  targetNodes: readonly JsonNode[]
): string | null {
  if (!hasPlugin(editor, AuthoredPlugin)) return null;
  const changeId = `format-transfer:${crypto.randomUUID()}`;
  let changed = false;

  authoredPropose(
    editor,
    (tx) => {
      const topBlocks = blocksOf(tx);
      const set = (at: number, props: JsonNode) => {
        const current = targetNodes[at];
        const blk = topBlocks[at];
        if (!current || !blk) return;
        const next = Object.fromEntries(
          Object.entries(props).filter(([key, value]) => current[key] !== value)
        );
        const type = String(current.type);
        for (const key of Object.keys(next)) {
          if (!knows(tx.state.schema, key, 'element', type)) delete next[key];
        }
        if (Object.keys(next).length === 0) return;
        setProps(
          tx,
          blk.key,
          next as Readonly<Record<string, string | number | boolean | null>>
        );
        changed = true;
      };

      for (const op of plan.operations) {
        if (op.kind === 'normalize-heading') {
          set(op.nodeIndex, { level: op.level });
        } else if (op.kind === 'harmonize-callout') {
          const variant = CALLOUT_VARIANT_BY_TONE[op.tone];
          if (variant) set(op.nodeIndex, { variant });
        } else if (op.kind === 'set-block-style') {
          const { align, lineHeight } = op.props;
          const height =
            LINE_HEIGHT_BY_TOKEN[
              lineHeight as keyof typeof LINE_HEIGHT_BY_TOKEN
            ];
          set(op.nodeIndex, {
            ...(align === 'justify' ? { align } : {}),
            ...(typeof height === 'number' ? { lineHeight: height } : {}),
          });
        }
      }

      // The engine puts the status row after a leading heading, else first.
      const first = targetNodes[0]?.type;
      const row =
        first === 'heading' || LEGACY_HEADING.test(String(first)) ? 1 : 0;
      const rowNode = plan.operations.some(
        (op) => op.kind === 'insert-neutral-dropdown-row'
      )
        ? plan.proposedNodes[row]
        : undefined;
      if (rowNode) {
        const plated = toPlateBlockNodes([rowNode], tx.state.schema);
        const liveBlocks = blocksOf(tx);
        const anchor = liveBlocks[row];
        const lastLive = liveBlocks.at(-1);
        if (anchor) {
          insertBlocks(tx, plated, anchor.key, 'before');
        } else if (lastLive) {
          insertBlocks(tx, plated, lastLive.key, 'after');
        } else {
          replace(tx, 0, 0, 'main', plated);
        }
        changed = true;
      }
    },
    {
      data: {
        authorId: FORMAT_TRANSFER_DEFAULT_AUTHOR_ID,
        kind: 'format-transfer',
        mode: 'match-format',
      },
      id: changeId,
      merge: false,
    }
  );

  return changed ? changeId : null;
}

/** Proposes top-level blocks whose text a style rewrite changed. */
function proposeRewrite(
  editor: Editor,
  candidate: readonly JsonNode[],
  targetNodes: readonly JsonNode[]
): number {
  let count = 0;
  authoredPropose(
    editor,
    (tx) => {
      for (let index = candidate.length - 1; index >= 0; index -= 1) {
        const node = candidate[index];
        const target = targetNodes[index];
        if (!target || target.type !== node.type) continue;
        if (!Array.isArray(node.children)) continue;
        if (sameJson(node.children, target.children)) continue;
        const blk = blocksOf(tx)[index];
        if (!blk) continue;
        replace(
          tx,
          blk.start,
          blk.end,
          blk.root,
          toPlateBlockNodes(node.children, tx.state.schema, String(node.type))
        );
        count += 1;
      }
    },
    {
      data: {
        authorId: FORMAT_TRANSFER_DEFAULT_AUTHOR_ID,
        kind: 'format-transfer',
        mode: 'match-style',
      },
      id: `format-transfer:${crypto.randomUUID()}`,
      merge: false,
    }
  );
  return count;
}

export type FormatExemplar = Readonly<{
  /** Extra strings the bleed scan must never see in a rewrite. */
  canaries?: readonly string[];
  id: string;
  label: string;
  nodes: readonly JsonNode[];
}>;

/**
 * Rewrites the target's prose. It receives only the exemplar-free prompt and
 * the target blocks, and returns the same blocks with rewritten text.
 */
export type FormatStyleRewriter = (
  input: Readonly<{
    prompt: SafeFormatTransferPrompt;
    targetNodes: readonly JsonNode[];
  }>
) => Promise<readonly JsonNode[]>;

type ComposerStatus =
  | Readonly<{ kind: 'blocked'; message: string }>
  | Readonly<{ kind: 'done'; message: string }>
  | Readonly<{ kind: 'idle' }>
  | Readonly<{ kind: 'running' }>;

const BLEED_LABELS: Readonly<Record<ExemplarBleedCategory, string>> = {
  canary: 'a protected codename',
  'encoded-canary': 'an encoded codename',
  identifier: 'an exemplar identifier',
  'secret-pattern': 'a secret-like value',
  shingle: 'copied exemplar phrasing',
  'target-subset-violation': 'text from outside this doc',
};

export type FormatAiComposerProps = Readonly<{
  blocks?: readonly BuildingBlockDefinition[];
  className?: string;
  dockMode: FormatComposerDockMode;
  exemplar: FormatExemplar | null;
  onDockModeChange?: (mode: FormatComposerDockMode) => void;
  rewriteStyle?: FormatStyleRewriter;
}>;

/**
 * Format AI composer docked below the editor (`bottom-bar`) or beside it
 * (`side-panel`). The bottom bar takes its own space, so its container needs
 * `flex-col`. Every result lands as a tracked suggestion by
 * `agent:format-transfer` for Accept or Reject.
 */
export function FormatAiComposer({
  blocks = BUILTIN_BUILDING_BLOCKS,
  className,
  dockMode,
  exemplar,
  onDockModeChange,
  rewriteStyle,
}: FormatAiComposerProps) {
  const editor = useEditor();
  const [status, setStatus] = React.useState<ComposerStatus>({ kind: 'idle' });
  const blueprint: StyleBlueprint | null = React.useMemo(
    () => (exemplar ? extractStyleBlueprint(exemplar.nodes) : null),
    [exemplar]
  );
  const busy = status.kind === 'running';
  const readTarget = () => valueOf(editor).children as readonly JsonNode[];

  const matchFormat = () => {
    if (!blueprint) return;
    const targetNodes = readTarget();
    const plan = applyStyleBlueprint({
      blueprint,
      includeNeutralStatusRow: true,
      targetNodes,
    });
    const changeId = proposeStyleBlueprintPlan(editor, plan, targetNodes);
    setStatus({
      kind: 'done',
      message: changeId
        ? 'Format suggestions ready to review.'
        : 'This doc already matches the format.',
    });
  };

  const matchStyle = async () => {
    if (!blueprint || !exemplar || !rewriteStyle) return;
    const targetNodes = readTarget();
    const prompt = buildSafeFormatTransferPrompt({
      blueprint,
      mode: 'match-style',
      targetText: targetNodes
        .map((node) => nodeText(node as NodeJSON))
        .join('\n'),
    });
    if (!prompt) {
      setStatus({
        kind: 'blocked',
        message: 'The style blueprint is invalid.',
      });
      return;
    }
    setStatus({ kind: 'running' });
    try {
      const candidate = await rewriteStyle({ prompt, targetNodes });
      const scan = await scanTransferOutputForExemplarBleed({
        candidateNodes: candidate,
        exemplarNodes: exemplar.nodes,
        extraCanaries: exemplar.canaries,
        mode: 'match-style',
        targetNodes,
      });
      if (scan.bleedDetected) {
        const reasons = scan.categories.map((c) => BLEED_LABELS[c]).join(', ');
        setStatus({
          kind: 'blocked',
          message: `Blocked: the rewrite contained ${reasons}. Nothing was applied.`,
        });
        return;
      }
      const count = proposeRewrite(editor, candidate, readTarget());
      setStatus({
        kind: 'done',
        message:
          count > 0
            ? `${count} rewrites ready to review.`
            : 'No rewrites needed.',
      });
    } catch {
      setStatus({ kind: 'blocked', message: 'The style rewrite failed.' });
    }
  };

  const insertBlock = (slug: string) => {
    const block = blocks.find((candidate) => candidate.slug === slug);
    if (!block) return;
    const at = selectionOf(editor) ? undefined : readTarget().length;
    authoredPropose(
      editor,
      (tx) => {
        insertBuildingBlock(tx, block, { at });
      },
      {
        data: {
          authorId: FORMAT_TRANSFER_DEFAULT_AUTHOR_ID,
          kind: 'building-block',
          slug,
        },
        id: `format-transfer:${crypto.randomUUID()}`,
        merge: false,
      }
    );
    setStatus({ kind: 'done', message: `${block.title} suggested.` });
  };

  const starters: Array<{
    icon: React.ReactNode;
    label: string;
    needsExemplar?: boolean;
    run: () => void;
  }> = [
    {
      icon: <PaletteIcon className="size-3.5" />,
      label: 'Match doc format',
      needsExemplar: true,
      run: matchFormat,
    },
    {
      icon: <PenLineIcon className="size-3.5" />,
      label: 'Match writing style',
      needsExemplar: true,
      run: () => void matchStyle(),
    },
    {
      icon: <FileTextIcon className="size-3.5" />,
      label: 'Meeting notes',
      run: () => insertBlock('meeting-notes'),
    },
    {
      icon: <BookOpenCheckIcon className="size-3.5" />,
      label: 'Decision log',
      run: () => insertBlock('decision-log'),
    },
  ];
  const side = dockMode === 'side-panel';

  return (
    <div
      aria-label="Format AI"
      className={cn(
        'flex gap-2 bg-background text-sm',
        side
          ? 'w-80 shrink-0 flex-col border-s p-3 max-md:absolute max-md:inset-y-0 max-md:end-0 max-md:z-10 max-md:shadow-lg'
          : 'w-full shrink-0 flex-col border-t p-2',
        className
      )}
      data-dock={dockMode}
      data-slot="format-ai-composer"
      role="region"
    >
      <div className="flex min-w-0 items-center gap-1.5 px-1 text-xs font-medium">
        <PlateAiIcon className="size-3.5 shrink-0 text-violet-600 dark:text-violet-400" />
        <span className="shrink-0 whitespace-nowrap">Format with AI</span>
        {exemplar && !side && (
          <span className="@container/exemplar block min-w-0 flex-1">
            <span
              className="hidden truncate font-normal text-muted-foreground @[6rem]/exemplar:block"
              title={`from ${exemplar.label}`}
            >
              · from {exemplar.label}
            </span>
          </span>
        )}
        {!side && blueprint && (
          <Popover>
            <PopoverTrigger
              className="ms-auto shrink-0"
              render={<Button size="xs" variant="ghost" />}
            >
              Blueprint
            </PopoverTrigger>
            <PopoverContent align="end" className="w-80">
              <StyleBlueprintTokens blueprint={blueprint} />
            </PopoverContent>
          </Popover>
        )}
        {onDockModeChange && (
          <Button
            className={cn('shrink-0', (side || !blueprint) && 'ms-auto')}
            data-action="toggle-dock"
            onClick={() => onDockModeChange(side ? 'bottom-bar' : 'side-panel')}
            size="xs"
            variant="ghost"
          >
            {side ? 'Dock bottom' : 'Open panel'}
          </Button>
        )}
      </div>
      {exemplar && side && (
        <p
          className="truncate px-1 text-xs font-normal text-muted-foreground"
          title={`From ${exemplar.label}`}
        >
          From {exemplar.label}
        </p>
      )}
      <div className={cn('flex gap-1.5', side ? 'flex-col' : 'flex-wrap')}>
        {starters.map(({ icon, label, needsExemplar, run }) => (
          <Button
            key={label}
            className={cn('rounded-full', side && 'justify-start')}
            disabled={
              busy ||
              (needsExemplar && !blueprint) ||
              (label === 'Match writing style' && !rewriteStyle)
            }
            onClick={run}
            size="sm"
            variant="outline"
          >
            {icon}
            {label}
          </Button>
        ))}
      </div>
      {side && blueprint && (
        <div className="flex flex-col gap-2 rounded-lg border p-2">
          <span className="text-xs font-medium text-muted-foreground">
            Style blueprint · structure only
          </span>
          <StyleBlueprintTokens blueprint={blueprint} />
        </div>
      )}
      {status.kind !== 'idle' && (
        <p
          aria-live="polite"
          className={cn(
            'flex items-start gap-1.5 px-1 text-xs',
            status.kind === 'blocked'
              ? 'text-destructive'
              : 'text-muted-foreground'
          )}
          data-slot="format-ai-status"
          data-state={status.kind}
        >
          {status.kind === 'blocked' && (
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
          )}
          {status.kind === 'running' ? 'Rewriting…' : status.message}
        </p>
      )}
    </div>
  );
}
