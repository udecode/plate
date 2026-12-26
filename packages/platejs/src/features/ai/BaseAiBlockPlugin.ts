import {
  AI_BLOCK_MAX_PROMPT_CHARS,
  AI_BLOCK_TYPE,
  type AiBlockContextScope,
} from '../../ai/blocks';
import {
  blocksInsert,
  type CodecEntry,
  correctionFacet,
  definePlugin,
  type Descendant,
  type ElementNode,
  htmlRule,
  isElementNode,
  isElementType,
  markdownRule,
  nodesAbove,
  nodesBlock,
  nodesReplaceChildren,
  nodesSet,
  nodesSome,
  nodesToArray,
  type Path,
  pathIsBefore,
  pathParent,
  provide,
  schemaContribution,
  type Transaction,
} from '../../core';
import type { ElementOf } from '../../core/public-types';
import { property, schema } from '../../core/schema-dsl';

const PARAGRAPH_TYPE = 'paragraph';

export { AI_BLOCK_TYPE } from '../../ai/blocks';

const CONTEXT_SCOPES = new Set<AiBlockContextScope>(['page', 'section', 'tab']);

const isContextScope = (value: unknown): value is AiBlockContextScope =>
  typeof value === 'string' && CONTEXT_SCOPES.has(value as AiBlockContextScope);

const BLOCK_ID_RE = /^aib-[A-Za-z0-9_-]{4,64}$/;

/** Mints an opaque `aib-*` id from the platform CSPRNG. */
export const mintAiBlockId = (): string =>
  `aib-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

const isAiBlock = (node: unknown): node is ElementNode =>
  isElementType(node, AI_BLOCK_TYPE);

/** Replaces any `ai_block` inside `nodes`, at any depth, with its content. */
export const flattenNestedAiBlocks = (
  nodes: readonly Descendant[]
): Descendant[] =>
  nodes.flatMap((node): Descendant[] => {
    if (!isElementNode(node)) return [node];
    if (node.type === AI_BLOCK_TYPE) {
      return flattenNestedAiBlocks(node.children);
    }

    return [
      {
        ...node,
        children: flattenNestedAiBlocks(node.children),
      },
    ];
  });

/** Serializable configuration stored on an `ai_block` element. */
export type AiBlockConfig = Readonly<{
  contextScope?: AiBlockContextScope;
  contextTargetId?: string;
  prompt?: string;
  scheduleCron?: string;
}>;

/**
 * Keeps only the AI block's own config props, bounded and typed. Approval and
 * attribution fields belong to the server, so decoders drop them here and the
 * closed schema refuses them on the document.
 */
export const sanitizeAiBlockProps = (
  raw: Readonly<Record<string, unknown>>
): AiBlockConfig & { blockId?: string } => {
  const blockId =
    typeof raw.blockId === 'string' && BLOCK_ID_RE.test(raw.blockId)
      ? raw.blockId
      : undefined;
  const prompt =
    typeof raw.prompt === 'string'
      ? raw.prompt.slice(0, AI_BLOCK_MAX_PROMPT_CHARS)
      : undefined;

  return {
    ...(blockId ? { blockId } : {}),
    contextScope: isContextScope(raw.contextScope) ? raw.contextScope : 'page',
    ...(typeof raw.contextTargetId === 'string' && raw.contextTargetId
      ? { contextTargetId: raw.contextTargetId.slice(0, 128) }
      : {}),
    ...(prompt !== undefined ? { prompt } : {}),
    ...(typeof raw.scheduleCron === 'string' && raw.scheduleCron
      ? { scheduleCron: raw.scheduleCron.slice(0, 64) }
      : {}),
  };
};

/** Inserts an AI block with a fresh id. Refuses inside another AI block. */
export function insertAiBlock(
  tx: Transaction,
  config: AiBlockConfig = {},
  options: Readonly<{ select?: boolean }> = {}
): boolean {
  const block = nodesBlock(tx);

  if (!block || nodesAbove(tx, { at: block[1], type: AI_BLOCK_TYPE })) {
    return false;
  }

  const { blockId: _ignored, ...props } = sanitizeAiBlockProps(config);
  const inserted = blocksInsert(
    tx,
    {
      ...props,
      blockId: mintAiBlockId(),
      children: [{ children: [{ text: '' }], type: PARAGRAPH_TYPE }],
      prompt: props.prompt ?? '',
      type: AI_BLOCK_TYPE,
    },
    {
      after: block[1],
      replaceEmpty: true,
      select: options.select ?? true,
    }
  );

  return inserted !== undefined;
}

/** Updates the prompt, scope, or schedule of the AI block with `blockId`. */
export function setAiBlockConfig(
  tx: Transaction,
  blockId: string,
  config: AiBlockConfig
): boolean {
  const entry = nodesToArray(tx, {
    at: [],
    match: (node: Descendant) => isAiBlock(node) && node.blockId === blockId,
  }).at(0);

  if (!entry) return false;

  const { blockId: _ignored, ...props } = sanitizeAiBlockProps({
    ...entry[0],
    ...config,
  });

  nodesSet(
    tx,
    {
      contextTargetId: undefined,
      schedule: undefined,
      ...props,
    },
    { at: entry[1] }
  );

  return true;
}

type HtmlAttrReader = Readonly<{
  getAttribute: (name: string) => string | null;
}>;

type HtmlDomNodeLike = {
  before: (node: unknown) => void;
  readonly firstChild: unknown;
  remove: () => void;
};

type HtmlDocQueryLike = Readonly<{
  querySelectorAll: (selector: string) => Iterable<HtmlDomNodeLike>;
}>;

/**
 * Headless plugin declaring the persistent `ai_block` element, its closed
 * config schema, non-nesting/unique-id corrections, and HTML/Markdown codecs.
 */
export const BaseAiBlockPlugin =
  /*#__PURE__*/
  definePlugin({
    build() {
      return [
        schemaContribution(
          ({
            plugins,
          }: {
            plugins: {
              blockContent: () => unknown;
            };
          }) => ({
            element: {
              content: schema.content.all(
                [
                  plugins.blockContent(),
                  schema.content.not(schema.content.types([AI_BLOCK_TYPE])),
                ],
                { default: { type: PARAGRAPH_TYPE }, min: 1 }
              ),
              properties: {
                blockId: property.string(),
                contextScope: property.string({
                  default: 'page',
                  validate: isContextScope,
                  validationVersion: 1,
                }),
                contextTargetId: property.string(),
                prompt: property.string(),
                scheduleCron: property.string(),
              },
              type: AI_BLOCK_TYPE,
            },
          }),
          'aiBlock'
        ),
        provide(correctionFacet, {
          correct({ entry: [node, path], tx }) {
            if (!isAiBlock(node)) return;

            if (nodesAbove(tx, { at: path, type: AI_BLOCK_TYPE })) {
              nodesReplaceChildren(
                tx,
                flattenNestedAiBlocks(node.children as Descendant[]),
                {
                  at: pathParent(path),
                  count: 1,
                  index: path.at(-1) ?? 0,
                }
              );

              return;
            }

            const blockId = node.blockId as string | undefined;
            const isDuplicate =
              !blockId ||
              nodesSome(tx, {
                at: [],
                match: (candidate: Descendant, candidatePath: Path) =>
                  isAiBlock(candidate) &&
                  candidate.blockId === blockId &&
                  pathIsBefore(candidatePath, path),
              });

            if (isDuplicate) {
              nodesSet(tx, { blockId: mintAiBlockId() }, { at: path });
            }
          },
          pluginKey: 'aiBlock',
        }),
        htmlRule(AI_BLOCK_TYPE, {
          decode: ({
            element,
            preserve,
          }: {
            element: HtmlAttrReader;
            preserve: (...attrs: string[]) => void;
          }) => {
            preserve(
              'data-ai-block',
              'data-ai-block-id',
              'data-ai-block-prompt',
              'data-ai-block-scope',
              'data-ai-block-target',
              'data-ai-block-cron'
            );

            return sanitizeAiBlockProps({
              blockId: element.getAttribute('data-ai-block-id'),
              contextScope: element.getAttribute('data-ai-block-scope'),
              contextTargetId: element.getAttribute('data-ai-block-target'),
              prompt: element.getAttribute('data-ai-block-prompt') ?? '',
              scheduleCron: element.getAttribute('data-ai-block-cron'),
            });
          },
          encode: ({
            content,
            node,
            preserve,
          }: {
            content: unknown;
            node: Readonly<Record<string, unknown>>;
            preserve: (...keys: string[]) => void;
          }) => {
            preserve(
              'blockId',
              'contextScope',
              'contextTargetId',
              'prompt',
              'scheduleCron'
            );

            return {
              attributes: {
                'data-ai-block': 'true',
                'data-ai-block-cron': node.scheduleCron,
                'data-ai-block-id': node.blockId,
                'data-ai-block-prompt': node.prompt ?? '',
                'data-ai-block-scope': node.contextScope ?? 'page',
                'data-ai-block-target': node.contextTargetId,
              },
              children: content,
              tag: 'div',
            };
          },
          match: [{ attributes: { 'data-ai-block': true }, tag: 'div' }],
          prepareDocument: ({ document }: { document: HtmlDocQueryLike }) => {
            const nested = Array.from(
              document.querySelectorAll('[data-ai-block] [data-ai-block]')
            ).reverse();

            for (const block of nested) {
              while (block.firstChild) block.before(block.firstChild);
              block.remove();
            }
          },
          priority: 27,
        } as unknown as CodecEntry),
        markdownRule(AI_BLOCK_TYPE, {
          decode: ({
            decode,
            marks,
            node,
            readTagAttributes,
          }: {
            decode: (
              children: unknown,
              marks: unknown
            ) => readonly Descendant[];
            marks: unknown;
            node: { readonly children?: unknown };
            readTagAttributes: () => {
              readonly attributes: Readonly<Record<string, unknown>>;
              readonly properties: Readonly<Record<string, unknown>>;
            };
          }) => {
            const { attributes, properties } = readTagAttributes();
            const children = flattenNestedAiBlocks(
              decode(node.children, marks)
            );

            return {
              ...sanitizeAiBlockProps({ ...attributes, ...properties }),
              children:
                children.length > 0
                  ? children
                  : [{ children: [{ text: '' }], type: PARAGRAPH_TYPE }],
              type: AI_BLOCK_TYPE,
            };
          },
          encode: ({
            encodeFlow,
            encodeNodeAttributes,
            node,
          }: {
            encodeFlow: (children: readonly Descendant[]) => unknown;
            encodeNodeAttributes: () => unknown;
            node: ElementNode;
          }) => ({
            attributes: encodeNodeAttributes(),
            children: encodeFlow(node.children),
            name: AI_BLOCK_TYPE,
            type: 'mdxJsxFlowElement',
          }),
          priority: 0,
          tag: AI_BLOCK_TYPE,
        } as unknown as CodecEntry),
      ];
    },
    key: 'aiBlock',
  });

/** Headless kit containing `BaseAiBlockPlugin`. */
export const BaseAiBlockKit = [BaseAiBlockPlugin] as const;

/** Element node shape for `BaseAiBlockPlugin`. */
export type AiBlockElement = ElementOf<typeof BaseAiBlockPlugin>;
