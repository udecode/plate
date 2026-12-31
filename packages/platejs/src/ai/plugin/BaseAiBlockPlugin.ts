import {
  blockOf,
  correctionFacet,
  definePlugin,
  type Doc,
  type Editor,
  type ElementNode,
  findAbove,
  htmlRule,
  insertBlocks,
  isElementNode,
  lifecycleFacet,
  markdownRule,
  type NodeJSON,
  type NodeKey,
  type Point,
  point,
  provide,
  type Receipt,
  replace,
  schemaContribution,
  select,
  setProps,
  sliceOf,
  span,
  type Step,
  type Transaction,
} from '../../core';
import {
  AI_BLOCK_MAX_PROMPT_CHARS,
  AI_BLOCK_TYPE,
  type AiBlockContextScope,
} from '../blocks';
import { blocksByMatch, isElementType } from './aiTree.internal';

const PARAGRAPH_TYPE = 'paragraph';

export { AI_BLOCK_TYPE } from '../blocks';

const CONTEXT_SCOPES = new Set<AiBlockContextScope>(['page', 'section', 'tab']);

const isContextScope = (value: unknown): value is AiBlockContextScope =>
  typeof value === 'string' && CONTEXT_SCOPES.has(value as AiBlockContextScope);

const BLOCK_ID_RE = /^aib-[A-Za-z0-9_-]{4,64}$/;

/** Mints an opaque `aib-*` id from the platform CSPRNG. */
export const mintAiBlockId = (): string =>
  `aib-${crypto.randomUUID().replaceAll('-', '').slice(0, 16)}`;

const deterministicAiBlockId = (
  baseId: string,
  salt: string,
  taken: ReadonlySet<string>
): string => {
  for (let attempt = 0; ; attempt += 1) {
    const seed = `${baseId}\0${salt}\0${attempt}`;
    let h1 = 0x81_1c_9d_c5;
    let h2 = 0x9e_37_79_b9;
    for (let i = 0; i < seed.length; i += 1) {
      const ch = seed.charCodeAt(i);
      h1 = Math.imul(h1 ^ ch, 0x01_00_01_93);
      h2 = Math.imul(h2 ^ ch, 0x85_eb_ca_6b);
    }
    const candidate = `aib-${(h1 >>> 0).toString(16).padStart(8, '0')}${(h2 >>> 0).toString(16).padStart(8, '0')}`;
    if (!taken.has(candidate)) return candidate;
  }
};

const mintUniqueAiBlockId = (taken: ReadonlySet<string>): string => {
  let candidate = mintAiBlockId();
  while (taken.has(candidate)) {
    candidate = mintAiBlockId();
  }
  return candidate;
};

type MarkdownAiBlockTracker = {
  lastOffset: number;
  seenIds: Set<string>;
};

const markdownTrackerByRegistry =
  /*#__PURE__*/
  new WeakMap<object, MarkdownAiBlockTracker>();

export const isAiBlock = (node: unknown): node is AiBlockElement =>
  isElementType(node, AI_BLOCK_TYPE);

/** Replaces any `ai_block` inside `nodes`, at any depth, with its content. */
export const flattenNestedAiBlocks = (nodes: readonly NodeJSON[]): NodeJSON[] =>
  nodes.flatMap((node): NodeJSON[] => {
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

/** Element node shape for `BaseAiBlockPlugin`. */
export type AiBlockElement = ElementNode &
  AiBlockConfig &
  Readonly<{
    blockId?: string;
    type: typeof AI_BLOCK_TYPE;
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
  const block = blockOf(tx);
  if (!block || findAbove(tx, AI_BLOCK_TYPE, point(block.start, block.root))) {
    return false;
  }

  const existingIds = new Set(
    blocksByMatch(tx, (node) => isAiBlock(node))
      .map((entry) => entry.node.blockId)
      .filter((id): id is string => typeof id === 'string' && id.length > 0)
  );
  const { blockId: _ignored, ...props } = sanitizeAiBlockProps(config);
  const node: ElementNode = {
    ...props,
    blockId: mintUniqueAiBlockId(existingIds),
    children: [{ children: [{ text: '' }], type: PARAGRAPH_TYPE }],
    prompt: props.prompt ?? '',
    type: AI_BLOCK_TYPE,
  };

  const isEmpty = block.start === block.end;
  if (isEmpty) {
    replace(tx, block.at, block.end + 1, block.root, [node]);
    if (options.select ?? true) {
      select(tx, point(block.at + 2, block.root));
    }
    return true;
  }

  insertBlocks(tx, [node], block.key, 'after');
  if (options.select ?? true) {
    select(tx, point(block.end + 3, block.root));
  }
  return true;
}

/** Updates the prompt, scope, or schedule of the AI block with `blockId`. */
export function setAiBlockConfig(
  tx: Transaction,
  blockId: string,
  config: AiBlockConfig
): boolean {
  const entry = blocksByMatch(
    tx,
    (node) => isAiBlock(node) && node.blockId === blockId
  ).at(0);

  if (!entry) return false;

  const { blockId: _ignored, ...props } = sanitizeAiBlockProps({
    ...entry.node,
    ...config,
  });

  setProps(tx, entry.key, {
    contextTargetId: null,
    scheduleCron: null,
    ...props,
  });

  return true;
}

const widthOf = (node: NodeJSON): number =>
  isElementNode(node)
    ? node.children.reduce((width, child) => width + widthOf(child), 2)
    : node.text.length;

/** Takes an AI block out of the one around it, the last in the document first. Only a changed block can have come to be inside another. */
const unnestAiBlock = (
  old: Doc,
  next: Doc,
  dirty: readonly NodeKey[]
): Step[] => {
  let last: { readonly at: Point; readonly node: AiBlockElement } | undefined;
  const keep = (at: Point, node: NodeJSON) => {
    if (isAiBlock(node) && at.pos > (last?.at.pos ?? -1)) last = { at, node };
  };
  for (const key of dirty) {
    const found = next.node(key);
    if (!found || !isAiBlock(found.value)) continue;
    const { at, value } = found;
    const isInside = next
      .resolve(at)
      .some((around) => isAiBlock(next.node(around.key)?.value));
    if (isInside) keep(at, value);
    if (isAiBlock(old.node(key)?.value)) continue;
    // The block turned into an AI block, so the ones it had in it are nested now without a change of their own.
    const range = span(at.pos, at.pos + widthOf(value), at.root);
    for (const [, inner, node] of next.nodes(range)) {
      if (inner.pos > at.pos) keep(inner, node);
    }
  }
  if (!last) return [];
  const { at, node } = last;
  const children = flattenNestedAiBlocks(node.children);
  return [
    {
      fit: 'fit',
      insert: sliceOf(
        children.length > 0
          ? children
          : [{ children: [], type: PARAGRAPH_TYPE }]
      ),
      kind: 'replace',
      range: span(at.pos, at.pos + widthOf(node), at.root),
    },
  ];
};

/** The editors whose AI blocks were all checked for one id each. */
const settledEditors = new WeakSet<Editor>();

const hasNewAiBlockId = ({ after, before, dirty }: Receipt): boolean =>
  dirty.some((key) => {
    const node = after.doc.node(key)?.value;
    if (!isAiBlock(node)) return false;
    const was = before.doc.node(key)?.value;
    return !isAiBlock(was) || was.blockId !== node.blockId;
  });

const collectAiBlockIdRepairs = (
  beforeDoc: Doc,
  afterDoc: Doc,
  isRemote: boolean
): Array<{ readonly key: NodeKey; readonly blockId: string }> => {
  const roots: ReadonlyArray<string | undefined> = [
    undefined,
    ...afterDoc.roots().filter((name) => name !== 'main'),
  ];
  const entries: Array<{
    readonly atPos: number;
    readonly key: NodeKey;
    readonly node: AiBlockElement;
    readonly validId: string | null;
  }> = [];
  const allExistingIds = new Set<string>();

  for (const root of roots) {
    const size = afterDoc.size(root);
    if (size === 0) continue;
    const seenKeys = new Set<string>();
    for (const [key, at, node] of afterDoc.nodes(span(0, size, root))) {
      if (seenKeys.has(key) || !isAiBlock(node)) continue;
      seenKeys.add(key);
      const rawBlockId = typeof node.blockId === 'string' ? node.blockId : null;
      const validId =
        rawBlockId && BLOCK_ID_RE.test(rawBlockId) ? rawBlockId : null;
      if (validId) allExistingIds.add(validId);
      entries.push({ atPos: at.pos, key, node, validId });
    }
  }

  const repairs: Array<{ readonly key: NodeKey; readonly blockId: string }> =
    [];

  if (isRemote) {
    // Pure document order + deterministic replacement IDs guarantee all synced peers
    // choose the exact same winner and exact same replacement ID without ping-pong.
    const seenIds = new Set<string>();
    for (const { atPos, key, node, validId } of entries) {
      if (validId) {
        if (!seenIds.has(validId)) {
          seenIds.add(validId);
          continue;
        }
        const salt =
          typeof node.id === 'string' && node.id.length > 0
            ? node.id
            : String(atPos);
        const fresh = deterministicAiBlockId(validId, salt, allExistingIds);
        allExistingIds.add(fresh);
        seenIds.add(fresh);
        repairs.push({ blockId: fresh, key });
      } else if (!isAiBlock(beforeDoc.node(key)?.value)) {
        const salt =
          typeof node.id === 'string' && node.id.length > 0
            ? node.id
            : String(atPos);
        const fresh = deterministicAiBlockId('missing', salt, allExistingIds);
        allExistingIds.add(fresh);
        seenIds.add(fresh);
        repairs.push({ blockId: fresh, key });
      }
    }
    return repairs;
  }

  // Local commits: untouched existing owners win first so newly added duplicates
  // always yield without mutating unrelated sibling blocks (locality invariant).
  const claimedIds = new Set<string>();
  const untouchedWinners = new Set<NodeKey>();
  for (const { key, node, validId } of entries) {
    const oldNode = beforeDoc.node(key)?.value;
    if (
      isAiBlock(oldNode) &&
      oldNode.blockId === node.blockId &&
      validId &&
      !claimedIds.has(validId)
    ) {
      claimedIds.add(validId);
      untouchedWinners.add(key);
    }
  }

  for (const { key, node, validId } of entries) {
    if (untouchedWinners.has(key)) continue;
    const oldNode = beforeDoc.node(key)?.value;
    const isUntouched = isAiBlock(oldNode) && oldNode.blockId === node.blockId;
    if (isUntouched && !validId) continue;

    if (validId && !claimedIds.has(validId)) {
      claimedIds.add(validId);
    } else {
      const fresh = mintUniqueAiBlockId(allExistingIds);
      allExistingIds.add(fresh);
      claimedIds.add(fresh);
      repairs.push({ blockId: fresh, key });
    }
  }

  return repairs;
};

type HtmlAttrReader = Readonly<{
  getAttribute: (name: string) => string | null;
}>;

type HtmlDomNodeLike = {
  before: (node: unknown) => void;
  readonly firstChild: unknown;
  getAttribute: (name: string) => string | null;
  remove: () => void;
  setAttribute: (name: string, value: string) => void;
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
        ...schemaContribution(
          {
            element: {
              content: 'block+',
              defaults: {
                contextScope: 'page',
                prompt: '',
              },
              properties: {
                blockId: { kind: 'string' },
                contextScope: {
                  kind: 'enum',
                  validate: isContextScope,
                  values: ['page', 'section', 'tab'],
                },
                contextTargetId: { kind: 'string' },
                prompt: { kind: 'string' },
                scheduleCron: { kind: 'string' },
              },
              type: AI_BLOCK_TYPE,
            },
          },
          'aiBlock'
        ),
        provide(correctionFacet, {
          check: unnestAiBlock,
          id: 'ai-block-normalize',
          type: AI_BLOCK_TYPE,
        }),
        provide(lifecycleFacet, {
          key: 'ai-block-unique-id',
          onCommit: ({ editor, receipt }) => {
            if (
              editor.readOnly ||
              receipt.change.origin === 'undo' ||
              receipt.change.origin === 'redo' ||
              receipt.changes.some(
                (change) => change.origin === 'undo' || change.origin === 'redo'
              )
            ) {
              settledEditors.delete(editor);
              return;
            }
            if (settledEditors.has(editor) && !hasNewAiBlockId(receipt)) return;
            settledEditors.add(editor);
            const isRemote =
              receipt.change.origin === 'remote' ||
              receipt.changes.some((change) => change.origin === 'remote');
            const repairs = collectAiBlockIdRepairs(
              receipt.before.doc,
              receipt.after.doc,
              isRemote
            );
            if (repairs.length === 0) return;
            editor.update(
              (tx) => {
                for (const repair of repairs) {
                  setProps(tx, repair.key, { blockId: repair.blockId });
                }
              },
              isRemote ? { save: false } : { merge: true }
            );
          },
        }),
        ...htmlRule(AI_BLOCK_TYPE, {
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

            const blocks = Array.from(
              document.querySelectorAll('[data-ai-block]')
            );
            const allIds = new Set<string>();
            for (const block of blocks) {
              const raw = block.getAttribute('data-ai-block-id');
              if (raw && BLOCK_ID_RE.test(raw)) allIds.add(raw);
            }
            const seenIds = new Set<string>();
            for (let index = 0; index < blocks.length; index += 1) {
              const block = blocks[index];
              const raw = block.getAttribute('data-ai-block-id');
              const valid = raw && BLOCK_ID_RE.test(raw) ? raw : null;
              if (valid && !seenIds.has(valid)) {
                seenIds.add(valid);
              } else if (valid) {
                const fresh = deterministicAiBlockId(
                  valid,
                  `html:${index}`,
                  allIds
                );
                allIds.add(fresh);
                seenIds.add(fresh);
                block.setAttribute('data-ai-block-id', fresh);
              }
            }
          },
          priority: 27,
        }),
        ...markdownRule(AI_BLOCK_TYPE, {
          decode: ({
            decode,
            marks,
            node,
            readTagAttributes,
            registry,
          }: {
            decode: (children: unknown, marks: unknown) => readonly NodeJSON[];
            marks: unknown;
            node: {
              readonly children?: unknown;
              readonly position?: Readonly<{
                start?: Readonly<{ offset?: number }>;
              }>;
            };
            readTagAttributes: () => {
              readonly attributes: Readonly<Record<string, unknown>>;
              readonly properties: Readonly<Record<string, unknown>>;
            };
            registry?: object;
          }) => {
            const { attributes, properties } = readTagAttributes();
            const children = flattenNestedAiBlocks(
              decode(node.children, marks)
            );
            const sanitized = sanitizeAiBlockProps({
              ...attributes,
              ...properties,
            });
            let { blockId } = sanitized;
            if (registry && blockId) {
              let tracker = markdownTrackerByRegistry.get(registry);
              const offset = node.position?.start?.offset;
              if (!tracker) {
                tracker = { lastOffset: -1, seenIds: new Set() };
                markdownTrackerByRegistry.set(registry, tracker);
              } else if (
                typeof offset === 'number' &&
                offset <= tracker.lastOffset
              ) {
                tracker.seenIds.clear();
              }
              if (typeof offset === 'number') tracker.lastOffset = offset;
              if (tracker.seenIds.has(blockId)) {
                blockId = deterministicAiBlockId(
                  blockId,
                  `md:${tracker.seenIds.size}`,
                  tracker.seenIds
                );
              }
              tracker.seenIds.add(blockId);
            }

            return {
              ...sanitized,
              ...(blockId ? { blockId } : {}),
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
            encodeFlow: (children: readonly NodeJSON[]) => unknown;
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
        }),
      ];
    },
    key: 'aiBlock',
  });
