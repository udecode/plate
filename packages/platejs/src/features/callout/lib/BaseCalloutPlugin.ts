import type { Blockquote, Paragraph, PhrasingContent } from 'mdast';

import {
  BaseParagraphPlugin,
  type BlockUpsertOptions,
  definePlugin,
  ElementApi,
  type ElementOf,
  type Location,
  locateAt,
  type NodeKey,
  type NodeSelection,
  type Path,
  PathApi,
  PLUGINS,
  property,
  SelectionApi,
  type StructuralRuleContext,
  TextApi,
  txLocate,
} from '../../../core';
import {
  canPlaceBlocksAtPath,
  type EditorJsonValue,
  hasNonWritableAt,
  MAIN_ROOT_KEY,
  vetoesWrite,
} from '../../../facade';
import { applyBlockInsertion } from '../../../internal/plugin/blockInsertion';
import { hasEscapedTextInRange } from '../../../internal/plugin/markdownEscapes';
import {
  getMarkdownParagraphType,
  groupMarkdownInlineRuns,
} from '../../../internal/plugin/markdownParagraph';

const GFM_ALERT_VARIANTS = new Set([
  'caution',
  'important',
  'note',
  'tip',
  'warning',
] as const);

const GFM_ALERT_MARKER_RE =
  /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\](?:[ \t]*(?:\r?\n|$))/i;

const GFM_ALERT_EXACT_RE = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\][ \t]*$/i;

const CALLOUT_GFM_ALLOWED_KEYS = new Set(['children', 'id', 'type', 'variant']);

const MAX_CALLOUT_ACTIONS = 16;
const MAX_ACTION_ID_LENGTH = 64;
const MAX_ACTION_LABEL_LENGTH = 120;
const MAX_ACTION_KIND_LENGTH = 64;
const MAX_ACTION_CONFIRM_LENGTH = 500;
const MAX_PAYLOAD_DEPTH = 6;
const MAX_PAYLOAD_KEYS = 64;
const CALLOUT_ACTION_KEYS = new Set([
  'confirm',
  'id',
  'kind',
  'label',
  'payload',
]);
const FORBIDDEN_JSON_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

/** Declarative workflow action button attached to a callout block. */
export type CalloutAction = Readonly<{
  /** Optional confirmation prompt shown before invoking the action. */
  confirm?: string;
  /** Stable identifier unique within the callout's actions list. */
  id: string;
  /** Optional application-defined action intent discriminator. */
  kind?: string;
  /** Visible button label. */
  label: string;
  /** Optional JSON-serializable metadata forwarded to the application handler. */
  payload?: Readonly<Record<string, EditorJsonValue>>;
}>;

const isPlainObject = (value: unknown): value is Record<string, unknown> => {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    return false;
  }

  const proto = Object.getPrototypeOf(value);

  return proto === Object.prototype || proto === null;
};

const isNonEmptyBoundedString = (value: unknown, maxLength: number): boolean =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  value.length <= maxLength;

const isSafeJsonValue = (
  value: unknown,
  depth: number,
  budget: { remainingKeys: number }
): value is EditorJsonValue => {
  if (
    value === null ||
    typeof value === 'boolean' ||
    typeof value === 'string'
  ) {
    return true;
  }
  if (typeof value === 'number') {
    return Number.isFinite(value);
  }
  if (depth >= MAX_PAYLOAD_DEPTH) return false;
  if (Array.isArray(value)) {
    for (const item of value) {
      budget.remainingKeys -= 1;
      if (budget.remainingKeys < 0) return false;
      if (!isSafeJsonValue(item, depth + 1, budget)) return false;
    }

    return true;
  }
  if (!isPlainObject(value)) return false;

  for (const [key, entry] of Object.entries(value)) {
    if (FORBIDDEN_JSON_KEYS.has(key)) return false;
    budget.remainingKeys -= 1;
    if (budget.remainingKeys < 0) return false;
    if (!isSafeJsonValue(entry, depth + 1, budget)) return false;
  }

  return true;
};

const isSafeJsonObject = (
  value: unknown
): value is Readonly<Record<string, EditorJsonValue>> => {
  if (!isPlainObject(value)) return false;

  const budget = { remainingKeys: MAX_PAYLOAD_KEYS };

  return isSafeJsonValue(value, 0, budget);
};

const isCalloutActions = (
  value: unknown
): value is readonly CalloutAction[] => {
  if (
    !Array.isArray(value) ||
    value.length === 0 ||
    value.length > MAX_CALLOUT_ACTIONS
  ) {
    return false;
  }

  const seenIds = new Set<string>();

  for (const item of value) {
    if (!isPlainObject(item)) return false;

    for (const key of Object.keys(item)) {
      if (!CALLOUT_ACTION_KEYS.has(key) || FORBIDDEN_JSON_KEYS.has(key)) {
        return false;
      }
    }

    const { confirm, id, kind, label, payload } = item;

    if (!isNonEmptyBoundedString(id, MAX_ACTION_ID_LENGTH)) return false;
    const trimmedId = (id as string).trim();
    if (id !== trimmedId || seenIds.has(trimmedId)) return false;
    seenIds.add(trimmedId);

    if (!isNonEmptyBoundedString(label, MAX_ACTION_LABEL_LENGTH)) return false;
    if (
      kind !== undefined &&
      !isNonEmptyBoundedString(kind, MAX_ACTION_KIND_LENGTH)
    ) {
      return false;
    }
    if (
      confirm !== undefined &&
      !isNonEmptyBoundedString(confirm, MAX_ACTION_CONFIRM_LENGTH)
    ) {
      return false;
    }
    if (payload !== undefined && !isSafeJsonObject(payload)) return false;
  }

  return true;
};

type CalloutProps = Readonly<{
  actions?: readonly CalloutAction[];
  backgroundColor?: string;
  icon?: string;
  variant?: string;
}>;

type CalloutWrapOptions = CalloutProps &
  Readonly<{
    at?: Location | NodeSelection;
  }>;

const pickCalloutProps = ({
  actions,
  backgroundColor,
  icon,
  variant,
}: CalloutProps): CalloutProps => ({
  ...(actions !== undefined ? { actions } : {}),
  ...(backgroundColor !== undefined ? { backgroundColor } : {}),
  ...(icon !== undefined ? { icon } : {}),
  ...(variant !== undefined ? { variant } : {}),
});

const isDirectCalloutParagraph = ({
  editor,
  node,
  path,
  schema,
  state,
}: StructuralRuleContext) => {
  if (
    node.type !== editor.plugin(BaseParagraphPlugin).schema.type ||
    node.listType
  ) {
    return null;
  }

  const parent = state.nodes.parent(path);

  return parent &&
    ElementApi.isElement(parent[0]) &&
    parent[0].type === schema.type
    ? ([parent[0], parent[1]] as const)
    : null;
};

const PLAIN_PARAGRAPH_KEYS = new Set(['children', 'id', 'type']);

const isPlainEmptyParagraph = (
  node: unknown,
  paragraphType: string
): boolean => {
  if (!ElementApi.isElementType(node, paragraphType)) return false;

  for (const [key, value] of Object.entries(node)) {
    if (!PLAIN_PARAGRAPH_KEYS.has(key) && value !== undefined) return false;
  }

  return node.children.every(
    (child) =>
      TextApi.isText(child) &&
      child.text === '' &&
      Object.entries(child).every(
        ([key, value]) => key === 'text' || value === undefined
      )
  );
};

const extractGfmAlert = (
  blockquote: Blockquote
): Readonly<{
  remaining: Blockquote['children'];
  variant: string;
}> | null => {
  const first = blockquote.children[0];

  if (!first || first.type !== 'paragraph') return null;

  const firstChild = first.children[0];

  if (!firstChild || firstChild.type !== 'text') return null;

  const exactMatch = GFM_ALERT_EXACT_RE.exec(firstChild.value);

  if (exactMatch && first.children[1]?.type === 'break') {
    const markerEnd = firstChild.value.indexOf(']') + 1;

    if (hasEscapedTextInRange(firstChild, 0, markerEnd)) return null;

    const restInline = first.children.slice(2);

    return {
      remaining:
        restInline.length > 0
          ? [
              { ...first, children: restInline },
              ...blockquote.children.slice(1),
            ]
          : blockquote.children.slice(1),
      variant: exactMatch[1].toLowerCase(),
    };
  }

  const match = GFM_ALERT_MARKER_RE.exec(firstChild.value);

  if (!match) return null;
  if (!match[0].includes('\n') && first.children.length > 1) return null;

  const markerEnd = match[0].indexOf(']') + 1;

  if (hasEscapedTextInRange(firstChild, 0, markerEnd)) return null;

  const remainder = firstChild.value.slice(match[0].length);
  const restInline: PhrasingContent[] =
    remainder.length > 0
      ? [{ ...firstChild, value: remainder }, ...first.children.slice(1)]
      : first.children.slice(1);

  return {
    remaining:
      restInline.length > 0
        ? [{ ...first, children: restInline }, ...blockquote.children.slice(1)]
        : blockquote.children.slice(1),
    variant: match[1].toLowerCase(),
  };
};

/** Enables multi-block callout containers with optional icon, variant, and background color. */
export const BaseCalloutPlugin = definePlugin(PLUGINS.callout, {
  dependencies: [BaseParagraphPlugin],
  schema: ({ plugins }) => ({
    element: {
      content: plugins.blockContent({
        default: BaseParagraphPlugin,
        min: 1,
      }),
      properties: {
        actions: property.json({
          validate: isCalloutActions,
          validationVersion: 1,
        }),
        backgroundColor: property.string(),
        icon: property.string(),
        variant: property.string(),
      },
    },
  }),
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ encodeBlocks, node, report }) => {
          const encodedChildren = encodeBlocks();

          if (node.actions && node.actions.length > 0) {
            report({
              action: 'replaced',
              code: 'lossy-content',
              feature: 'callout.actions',
              impact: 'lossy',
              message:
                'Word export renders workflow callout actions as plain labels and drops interactive handlers.',
            });
          }

          return {
            ...(node.backgroundColor
              ? { backgroundColor: node.backgroundColor }
              : {}),
            ...(node.icon ? { icon: node.icon } : {}),
            ...(node.variant ? { variant: node.variant } : {}),
            children:
              node.actions && node.actions.length > 0
                ? [
                    ...encodedChildren,
                    {
                      children: [
                        {
                          kind: 'text',
                          text: `Actions: ${node.actions.map((action) => `[${action.label}]`).join(' ')}`,
                        },
                      ],
                      kind: 'paragraph',
                    },
                  ]
                : encodedChildren,
            kind: 'callout',
          };
        },
      },
      html: {
        prepareDocument: ({ document }) => {
          const isEmojiLikeIcon = (text: string) => {
            const trimmed = text.trim();

            if (!trimmed || trimmed.length > 8) return false;
            return /\p{Extended_Pictographic}/u.test(trimmed);
          };

          for (const aside of [...document.body.querySelectorAll('aside')]) {
            if (aside.hasAttribute('data-editor-html-callout')) continue;
            aside.setAttribute('data-editor-html-callout', 'true');

            const significant = [...aside.childNodes].filter(
              (node) =>
                node.nodeType !== node.TEXT_NODE ||
                Boolean(node.textContent?.trim())
            );
            const first = significant[0];

            if (
              first &&
              first.nodeType === first.ELEMENT_NODE &&
              significant.length > 1
            ) {
              const firstEl = first as HTMLElement;
              const text = (firstEl.textContent ?? '').trim();

              if (
                (firstEl.classList.contains('icon') &&
                  text.length > 0 &&
                  text.length <= 8) ||
                isEmojiLikeIcon(text)
              ) {
                aside.setAttribute('data-editor-html-callout-icon', text);
                firstEl.remove();
              }
            }
          }

          const alertVariants = [
            'note',
            'tip',
            'important',
            'warning',
            'caution',
          ] as const;

          for (const alert of [
            ...document.body.querySelectorAll('div.markdown-alert'),
          ]) {
            if (alert.hasAttribute('data-editor-html-callout')) continue;
            const variant = alertVariants.find((name) =>
              alert.classList.contains(`markdown-alert-${name}`)
            );

            alert.setAttribute('data-editor-html-callout', 'true');
            if (variant) {
              alert.setAttribute('data-editor-html-callout-variant', variant);
            }

            const title = alert.querySelector(
              ':scope > p.markdown-alert-title'
            );

            if (
              title &&
              variant &&
              (title.textContent ?? '').trim().toLowerCase() === variant &&
              alert.children.length > 1
            ) {
              title.remove();
            }
          }
        },
        decode: ({ element, preserve }) => {
          preserve(
            'data-editor-html-callout',
            'data-editor-html-callout-background-color',
            'data-editor-html-callout-icon',
            'data-editor-html-callout-variant'
          );
          const rawActions = element.getAttribute(
            'data-editor-html-callout-actions'
          );
          let actions: readonly CalloutAction[] | undefined;

          if (rawActions !== null) {
            try {
              const parsed: unknown = JSON.parse(rawActions);

              if (isCalloutActions(parsed)) {
                preserve('data-editor-html-callout-actions');
                actions = parsed;
              }
            } catch {
              // Malformed action JSON stays unclaimed and is omitted on decode.
            }
          }

          const backgroundColor = element.getAttribute(
            'data-editor-html-callout-background-color'
          );
          const icon = element.getAttribute('data-editor-html-callout-icon');
          const variant = element.getAttribute(
            'data-editor-html-callout-variant'
          );

          return {
            ...(actions !== undefined ? { actions } : {}),
            ...(backgroundColor !== null ? { backgroundColor } : {}),
            ...(icon !== null ? { icon } : {}),
            ...(variant !== null ? { variant } : {}),
          };
        },
        encode: ({ content, node, preserve }) => {
          preserve('actions', 'backgroundColor', 'icon', 'variant');

          return {
            attributes: {
              'data-editor-html-callout': 'true',
              'data-editor-html-callout-actions': node.actions
                ? JSON.stringify(node.actions)
                : undefined,
              'data-editor-html-callout-background-color': node.backgroundColor,
              'data-editor-html-callout-icon': node.icon,
              'data-editor-html-callout-variant': node.variant,
            },
            children: content,
            tag: 'div',
          };
        },
        match: [
          { attributes: { 'data-editor-html-callout': true }, tag: 'div' },
          { attributes: { 'data-editor-html-callout': true }, tag: 'aside' },
        ],
        priority: 24,
      },
      markdown: [
        {
          decode: ({ decode, isBlock, isInline, marks, node, registry }) => {
            const alert = extractGfmAlert(node);

            if (!alert) return undefined;

            const children = groupMarkdownInlineRuns(
              alert.remaining.length === 0
                ? []
                : decode(alert.remaining, marks),
              {
                defaultEmpty: true,
                isBlock: (child) => !isInline(child) && isBlock(child),
                paragraphType: getMarkdownParagraphType(registry),
              }
            );

            return {
              children,
              type,
              variant: alert.variant,
            };
          },
          encode: ({ encodeFlow, node, preserve, registry }) => {
            const { variant } = node;

            if (
              typeof variant !== 'string' ||
              !GFM_ALERT_VARIANTS.has(
                variant as typeof GFM_ALERT_VARIANTS extends Set<infer T>
                  ? T
                  : never
              )
            ) {
              return undefined;
            }

            for (const key of Object.keys(node)) {
              if (
                !CALLOUT_GFM_ALLOWED_KEYS.has(key) &&
                (node as Record<string, unknown>)[key] !== undefined
              ) {
                return undefined;
              }
            }

            const paragraphType = getMarkdownParagraphType(registry);
            const firstIsEmpty = isPlainEmptyParagraph(
              node.children[0],
              paragraphType
            );

            if (node.children.length > 1 && firstIsEmpty) {
              return undefined;
            }

            const marker = `[!${variant.toUpperCase()}]`;

            if (node.children.length === 1 && firstIsEmpty) {
              preserve('variant');

              return {
                children: [
                  {
                    children: [{ type: 'html', value: marker }],
                    type: 'paragraph',
                  },
                ],
                type: 'blockquote',
              };
            }

            const blocks = encodeFlow(node.children);
            const firstBlock = blocks[0];

            preserve('variant');

            if (
              firstBlock?.type === 'paragraph' &&
              firstBlock.children.length > 0 &&
              firstBlock.children[0]?.type !== 'html' &&
              firstBlock.children[0]?.type !== 'break'
            ) {
              const mergedFirst: Paragraph = {
                ...firstBlock,
                children: [
                  { type: 'html', value: `${marker}\n` },
                  ...firstBlock.children,
                ],
              };

              return {
                children: [mergedFirst, ...blocks.slice(1)],
                type: 'blockquote',
              };
            }

            return {
              children: [
                {
                  children: [{ type: 'html', value: marker }],
                  type: 'paragraph',
                },
                ...blocks,
              ],
              type: 'blockquote',
            };
          },
          node: 'blockquote',
          priority: 5,
        },
        {
          decode: ({
            decode,
            isBlock,
            isInline,
            marks,
            node,
            readTagAttributes,
            registry,
          }) => {
            const { properties } = readTagAttributes();
            const children = groupMarkdownInlineRuns(
              decode(node.children, marks),
              {
                defaultEmpty: true,
                isBlock: (child) => !isInline(child) && isBlock(child),
                paragraphType: getMarkdownParagraphType(registry),
              }
            );

            return {
              ...properties,
              children,
              type,
            };
          },
          encode: ({ encodeFlow, encodeNodeAttributes, node }) => ({
            attributes: encodeNodeAttributes(),
            children: encodeFlow(node.children),
            name: type,
            type: 'mdxJsxFlowElement',
          }),
          priority: 0,
          tag: type,
        },
      ],
    }),
  rules: {
    break: {
      empty: (context) => {
        const parent = isDirectCalloutParagraph(context);

        if (!parent) return undefined;

        const index = context.path.at(-1);

        return index === parent[0].children.length - 1 ? 'lift' : 'default';
      },
    },
    delete: {
      start: (context) => {
        const parent = isDirectCalloutParagraph(context);

        if (!parent) return undefined;

        return PathApi.hasPrevious(context.path) ? 'default' : 'lift';
      },
    },
  },
  update: ({ editor, plugin, schema: { type }, tx }) => {
    const unwrapCallouts = ({
      at,
    }: { at?: Location | NodeSelection } = {}): boolean => {
      const selected = at === undefined ? tx.selection.nodes() : [];
      const target = at ?? tx.selection();
      let sources: ReturnType<typeof tx.nodes.toArray>;

      if (SelectionApi.isNode(at)) {
        sources = tx.nodes.toArray({ at });
      } else if (selected.length > 0) {
        sources = [...selected];
      } else if (PathApi.isPath(target)) {
        const entry = tx.nodes.get(target);
        sources = entry ? [entry] : [];
      } else {
        sources = target ? tx.nodes.blocks({ at: target, mode: 'lowest' }) : [];
      }

      const calloutPaths = new Map<NodeKey, Path>();

      for (const [node, path] of sources) {
        if (!ElementApi.isElement(node)) continue;

        const entry = ElementApi.isElementType(node, type)
          ? tx.nodes.get(path, { type: plugin })
          : tx.nodes.above({ at: path, type: plugin });
        const key = entry ? tx.key(entry[1]) : undefined;

        if (entry && key) calloutPaths.set(key, entry[1]);
      }

      let outer: Path | undefined;
      const targets = [...calloutPaths]
        .toSorted(
          ([, left], [, right]) =>
            PathApi.compare(left, right) || left.length - right.length
        )
        .filter(([, path]) => {
          if (outer && PathApi.isAncestor(outer, path)) return false;

          outer = path;

          return true;
        });

      if (targets.length === 0) return false;

      const root = tx.view.root();
      const rootKey = root ?? MAIN_ROOT_KEY;

      for (const [key, path] of targets) {
        const entry = tx.nodes.get(path, { type: plugin });

        if (
          !entry ||
          !canPlaceBlocksAtPath(tx.schema, path, entry[0].children, {
            removing: [path.at(-1) ?? 0],
            root,
          }) ||
          hasNonWritableAt(editor, key) ||
          hasNonWritableAt(editor, path, { root }) ||
          vetoesWrite(editor, {
            kind: 'unwrap',
            node: entry[0],
            path,
            root: rootKey,
          })
        ) {
          return false;
        }
      }

      let changed = false;

      for (const [, path] of targets.toReversed()) {
        if (
          tx.nodes.unwrap({
            at: path,
            match: (_node, candidatePath) =>
              PathApi.equals(candidatePath, path),
          })
        ) {
          changed = true;
        }
      }

      return changed;
    };

    const getTargetBlocks = (at?: Location | NodeSelection) => {
      if (PathApi.isPath(at)) {
        const entry = tx.nodes.get(at);

        return entry &&
          ElementApi.isElement(entry[0]) &&
          tx.schema.isBlock(entry[0])
          ? [[entry[0], entry[1]] as const]
          : [];
      }

      return tx.nodes.blocks({ at });
    };

    const wrapCallouts = ({
      at,
      ...rest
    }: CalloutWrapOptions = {}): boolean => {
      const calloutProps = pickCalloutProps(rest);
      const blocks = getTargetBlocks(at);

      if (blocks.length === 0) return false;

      const runs: Array<[Path, ...Path[]]> = [];

      for (const [node, path] of blocks) {
        if (node.type === type || tx.nodes.above({ at: path, type: plugin })) {
          return false;
        }

        const run = runs.at(-1);
        const last = run?.at(-1);

        if (run && last && PathApi.equals(PathApi.next(last), path)) {
          run.push(path);
        } else {
          runs.push([path]);
        }
      }

      if (runs.length === 0) return false;

      const root = tx.view.root();
      const rootKey = root ?? MAIN_ROOT_KEY;
      const namedRoot = root && root !== MAIN_ROOT_KEY ? root : undefined;

      for (const run of runs) {
        for (const path of run) {
          const entry = tx.nodes.get(path);

          if (
            !entry ||
            !ElementApi.isElement(entry[0]) ||
            hasNonWritableAt(editor, path, { root }) ||
            vetoesWrite(editor, {
              kind: 'wrap',
              node: entry[0],
              path,
              root: rootKey,
            }) ||
            !tx.schema.canWrap(
              {
                ...calloutProps,
                children: [entry[0]],
                type,
              },
              { at: path, ...(namedRoot ? { root: namedRoot } : {}) }
            )
          ) {
            return false;
          }
        }
      }

      let changed = false;

      for (const run of runs.toReversed()) {
        if (
          tx.nodes.wrap(
            { ...calloutProps, children: [], type },
            {
              at: PathApi.parent(run[0]),
              match: (_node, path) =>
                run.some((member) => PathApi.equals(member, path)),
            }
          )
        ) {
          changed = true;
        }
      }

      return changed;
    };

    return {
      toggle: txLocate(locateAt(0), (options: CalloutWrapOptions = {}) => {
        const blocks = getTargetBlocks(options.at);

        if (blocks.length === 0) return false;

        const allInCallout = blocks.every(
          ([node, path]) =>
            node.type === type || !!tx.nodes.above({ at: path, type: plugin })
        );

        return allInCallout
          ? unwrapCallouts({ at: options.at })
          : wrapCallouts(options);
      }),
      unwrap: txLocate(locateAt(0), unwrapCallouts),
      upsert: txLocate(
        locateAt(1, 'after', 'before'),
        (data: CalloutProps = {}, options: BlockUpsertOptions = {}) => {
          if (
            !tx.selection() &&
            options.after === undefined &&
            options.before === undefined &&
            !('at' in options && options.at !== undefined)
          ) {
            return false;
          }

          const calloutProps = pickCalloutProps(data);
          const element = tx.schema.create(type, calloutProps);

          return applyBlockInsertion({
            editor,
            insert: (blockOptions) =>
              tx.blocks.insert(element, blockOptions) !== undefined,
            matches: (source) => {
              if (source.type === type) return true;
              if (source.listType) return false;

              const sourceKey = tx.key(source);
              const parent = sourceKey ? tx.nodes.parent(sourceKey) : undefined;

              return (
                !!parent &&
                ElementApi.isElementType(parent[0], type) &&
                parent[0].children.length === 1
              );
            },
            mode: 'upsert',
            onReuse: (source, sourceKey) => {
              if (Object.keys(calloutProps).length === 0) return;

              if (source.type === type) {
                tx.nodes.set(calloutProps, { at: sourceKey });

                return;
              }

              const parent = tx.nodes.parent(sourceKey);

              if (parent && ElementApi.isElementType(parent[0], type)) {
                tx.nodes.set(calloutProps, { at: parent[1] });
              }
            },
            options,
            tx,
          });
        }
      ),
      wrap: txLocate(locateAt(0), wrapCallouts),
    };
  },
});

export type CalloutElement = ElementOf<typeof BaseCalloutPlugin>;
