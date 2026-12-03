import {
  definePlugin,
  type DefinitionOf,
  type ElementOf,
  locateAt,
  type NodeInsertOptions,
  PathApi,
  PLUGINS,
  property,
  type Text,
  TextApi,
  txLocate,
} from '../../../core';
import {
  getCaretInline,
  selectAfterInline,
} from '../../../internal/plugin/inlineInsertion';

const MENTION_URL_PREFIX = 'mention:';

const isNonBlankString = (value: unknown): value is string =>
  typeof value === 'string' && value.trim().length > 0;

/** Options for inserting a mention node through `BaseMentionPlugin`. */
export type MentionInsertOptions = NodeInsertOptions & {
  /**
   * Insert a trailing space when inserting at the current selection at the end
   * of a block.
   */
  trailingSpace?: boolean;
};

const getLeafMarkEntries = (leaf: Text) =>
  Object.entries(leaf).filter(
    ([key, value]) => key !== 'text' && value !== undefined
  );

/** Enables support for inline markable void @mentions. */
export const BaseMentionPlugin = definePlugin(PLUGINS.mention, {
  schema: {
    element: {
      properties: {
        label: property.string({
          validate: isNonBlankString,
          validationVersion: 1,
        }),
        ref: property.string({
          required: true,
          validate: isNonBlankString,
          validationVersion: 1,
        }),
      },
      void: 'markable-inline',
    },
  },
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        decode: ({ node }) => {
          if (node.kind !== 'mention' || !isNonBlankString(node.ref)) {
            return undefined;
          }

          return {
            children: [{ text: '' }],
            ...(isNonBlankString(node.label) ? { label: node.label } : {}),
            ref: node.ref,
            type,
          };
        },
        encode: ({ node }) => ({
          kind: 'mention',
          ...(isNonBlankString(node.label) ? { label: node.label } : {}),
          ref: node.ref,
        }),
        node: 'mention',
      },
      plainText: {
        encode: ({ node }) => `@${node.label ?? node.ref}`,
      },
      html: {
        decode: ({ element, preserve }) => {
          const ref = element.getAttribute('data-editor-html-mention-ref');

          if (!isNonBlankString(ref)) return undefined;

          const label = element.getAttribute('data-editor-html-mention-label');

          preserve(
            'data-editor-html-mention',
            'data-editor-html-mention-label',
            'data-editor-html-mention-ref'
          );

          return {
            children: [{ text: '' }],
            ...(isNonBlankString(label) ? { label } : {}),
            ref,
          };
        },
        encode: ({ content, node, preserve }) => {
          preserve('label', 'ref');

          return {
            attributes: {
              'data-editor-html-mention': true,
              'data-editor-html-mention-label': node.label,
              'data-editor-html-mention-ref': node.ref,
            },
            children: [content, { text: `@${node.label ?? node.ref}` }],
            tag: 'span',
          };
        },
        match: [
          { attributes: { 'data-editor-html-mention': true }, tag: 'span' },
        ],
        priority: 10,
      },

      markdown: {
        // `[label](mention:ref)` links; any other link falls through to Link.
        node: 'link',
        priority: 10,
        decode: ({ decode, marks, node, report }) => {
          if (!node.url.startsWith(MENTION_URL_PREFIX)) return undefined;
          let ref: string;

          try {
            ref = decodeURIComponent(node.url.slice(MENTION_URL_PREFIX.length));
          } catch {
            return undefined;
          }
          if (!isNonBlankString(ref)) return undefined;

          if (node.children.length === 0) {
            return {
              children: [{ ...marks, text: '' }],
              ref,
              type,
            };
          }

          const decoded = decode(node.children, marks);
          const leaves: Text[] = [];
          let hasNonText = false;

          for (const child of decoded) {
            if (TextApi.isText(child)) {
              leaves.push(child);
            } else {
              hasNonText = true;
            }
          }

          if (hasNonText) {
            report({
              action: 'dropped',
              kind: 'element',
              message:
                'Markdown mention link cannot contain non-text inline elements.',
              nodeType: 'link',
            });
          }

          const rawLabel = leaves.map((leaf) => leaf.text).join('');
          const nonEmptyLeaves = leaves.filter((leaf) => leaf.text.length > 0);
          let resolvedMarks: Record<string, unknown>;

          if (nonEmptyLeaves.length === 0) {
            resolvedMarks = { ...marks };
          } else {
            const firstEntries = getLeafMarkEntries(nonEmptyLeaves[0]);
            const shared: Record<string, unknown> = {};

            for (const [key, value] of firstEntries) {
              if (
                nonEmptyLeaves.every(
                  (leaf) =>
                    Object.hasOwn(leaf, key) && Object.is(leaf[key], value)
                )
              ) {
                shared[key] = value;
              }
            }

            const hasPartialMarks = nonEmptyLeaves.some((leaf) =>
              getLeafMarkEntries(leaf).some(
                ([key, value]) =>
                  !Object.hasOwn(shared, key) || !Object.is(shared[key], value)
              )
            );

            if (hasPartialMarks) {
              report({
                action: 'dropped',
                kind: 'property',
                message:
                  'Markdown mention link cannot preserve partial formatting across its label.',
                nodeType: 'link',
              });
            }

            resolvedMarks = shared;
          }

          return {
            ...(isNonBlankString(rawLabel) && rawLabel !== ref
              ? { label: rawLabel }
              : {}),
            children: [{ ...resolvedMarks, text: '' }],
            ref,
            type,
          };
        },
        encode: ({ encodePhrasing, node, preserve }) => {
          // Without a distinct label, the reference is the label.
          preserve('label', 'ref');
          const encodedId = encodeURIComponent(node.ref)
            .replace(/\(/g, '%28')
            .replace(/\)/g, '%29');
          const [leaf] = node.children;
          const text = node.label ?? node.ref;

          return {
            children: encodePhrasing([{ ...leaf, text }]),
            type: 'link',
            url: `${MENTION_URL_PREFIX}${encodedId}`,
          };
        },
      },
    }),
  update: ({ tx, schema: { type } }) => ({
    insert: txLocate(
      locateAt(1),
      (
        { label, ref }: { ref: string; label?: string },
        options: MentionInsertOptions = {}
      ) => {
        if (!isNonBlankString(ref)) {
          throw new TypeError('Mention ref must be a non-empty string.');
        }

        const { trailingSpace, ...insertOptions } = options;
        const mention = {
          children: [{ text: '' }],
          ...(isNonBlankString(label) ? { label } : {}),
          ref,
          type,
        };

        tx.nodes.insert(mention, insertOptions);

        if (
          insertOptions.at !== undefined ||
          insertOptions.select !== undefined
        ) {
          return;
        }

        const inline = getCaretInline(tx, type);

        if (!inline) return;

        const blockPath = tx.nodes.block({ at: inline })?.[1];
        const after = tx.points.after(inline);
        const isAtBlockEnd =
          Boolean(trailingSpace) &&
          blockPath !== undefined &&
          (!after ||
            !PathApi.isDescendant(after.path, blockPath) ||
            tx.points.isEnd(after, blockPath));

        selectAfterInline(tx, inline);

        if (isAtBlockEnd) {
          tx.text.insert(' ');
        }
      }
    ),
  }),
});

export type MentionDefinition = DefinitionOf<typeof BaseMentionPlugin>;
export type MentionElement = ElementOf<typeof BaseMentionPlugin>;
