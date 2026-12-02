import {
  type BaseInputRule,
  type ElementOf,
  type InsertDataInputRuleReadContext,
  type NodeInsertOptions,
  type Path,
  BaseLinkPlugin,
  defineInputRule,
  definePlugin,
  ElementApi,
  linkUrlValidation,
  locateAt,
  NodeApi,
  PathApi,
  property,
  RangeApi,
  TextApi,
  txLocate,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';

import {
  isCanonicalSmartChipUrl,
  parseSmartChipUrl,
} from './smart-chip-engine';

export const SMART_CHIP_TYPE = 'smartChip' as const;

const HTML_SMART_CHIP_ATTR = 'data-editor-html-smart-chip';

export type SmartChipInsertOptions = NodeInsertOptions & {
  /**
   * Insert a trailing space when inserting at the current selection at the end
   * of a block.
   */
  trailingSpace?: boolean;
};

type PasteSmartChipMatch = Readonly<{
  blockKey: string;
  canonicalUrl: string;
  hasLinkPlugin: boolean;
  hasLockPlugin: boolean;
  rawText: string;
  root?: string;
}>;

/**
 * Server-safe copied plugin for live external data smart chips (`smartChip`).
 *
 * Stores strictly canonical `{ type: 'smartChip', url, children: [{ text: '' }] }`
 * so no resolved external title, status, assignee, CI state, or CRM amount ever
 * enters the shared CRDT document JSON.
 */
export const BaseSmartChipPlugin = definePlugin(SMART_CHIP_TYPE, {
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: ({ node }) => {
          const parsed = parseSmartChipUrl(node.url);
          if (!parsed) {
            return { kind: 'text', text: node.url };
          }

          return {
            children: [{ kind: 'text', text: parsed.fallbackLabel }],
            kind: 'link',
            url: parsed.canonicalUrl,
          };
        },
      },
      html: {
        decode: ({ element, preserve }) => {
          const href = element.getAttribute('href');
          if (!href) return undefined;

          const parsed = parseSmartChipUrl(href);
          if (!parsed || !linkUrlValidation.validate(parsed.canonicalUrl)) {
            return undefined;
          }

          preserve('href', HTML_SMART_CHIP_ATTR);

          return {
            children: [{ text: '' }],
            url: parsed.canonicalUrl,
          };
        },
        encode: ({ content, node, preserve }) => {
          const parsed = parseSmartChipUrl(node.url);
          if (!parsed) {
            return {
              children: [content, { text: node.url }],
              tag: 'span',
            };
          }
          preserve('url');

          return {
            attributes: {
              [HTML_SMART_CHIP_ATTR]: 'true',
              href: parsed.canonicalUrl,
            },
            children: [content, { text: parsed.fallbackLabel }],
            tag: 'a',
          };
        },
        match: [{ attributes: { [HTML_SMART_CHIP_ATTR]: true }, tag: 'a' }],
        priority: 11,
      },
      markdown: {
        encode: ({ encodePhrasing, node, preserve }) => {
          const parsed = parseSmartChipUrl(node.url);
          const leaf = node.children[0] ?? { text: '' };
          if (!parsed) {
            return encodePhrasing([{ ...leaf, text: node.url }]);
          }
          preserve('url');

          return {
            children: encodePhrasing([{ ...leaf, text: parsed.fallbackLabel }]),
            type: 'link',
            url: parsed.canonicalUrl,
          };
        },
      },
      plainText: {
        encode: ({ node }) => {
          const parsed = parseSmartChipUrl(node.url);

          return parsed
            ? `${parsed.fallbackLabel} (${parsed.canonicalUrl})`
            : '';
        },
      },
    }),
  schema: {
    element: {
      properties: {
        url: property.string({
          required: true,
          validate: (value) =>
            linkUrlValidation.validate(value) && isCanonicalSmartChipUrl(value),
          validationVersion: 1,
        }),
      },
      void: 'markable-inline',
    },
  },
  update: ({ schema: { type }, tx }) => ({
    insert: txLocate(
      locateAt(1),
      (
        input: Readonly<{ url: string }>,
        options: SmartChipInsertOptions = {}
      ) => {
        const parsed = parseSmartChipUrl(input.url);
        if (!parsed || !linkUrlValidation.validate(parsed.canonicalUrl)) {
          return false;
        }

        const { trailingSpace, ...insertOptions } = options;
        const useCurrentSelection = insertOptions.at === undefined;
        const shouldSelect = insertOptions.select !== false;

        tx.nodes.insert(
          {
            children: [{ text: '' }],
            type,
            url: parsed.canonicalUrl,
          },
          insertOptions
        );

        if (!useCurrentSelection || !shouldSelect) {
          return true;
        }

        const selection = tx.selection();
        if (!selection) return true;

        const { root } = selection;
        const chipEntry = tx.nodes.above({
          at: selection.focus,
          ...(root ? { root } : {}),
          type,
        });

        if (chipEntry) {
          const [, chipPath] = chipEntry;
          const afterPoint = tx.points.after(
            root ? { path: chipPath, root } : chipPath
          );
          if (afterPoint) {
            tx.selection.set(root ? { ...afterPoint, root } : afterPoint);
          }
        }

        if (trailingSpace) {
          const nextSelection = tx.selection();
          if (nextSelection) {
            const nextRoot = nextSelection.root;
            const blockEntry = tx.nodes.above({
              at: nextSelection.focus,
              match: (node) =>
                ElementApi.isElement(node) && tx.schema.isBlock(node),
              ...(nextRoot ? { root: nextRoot } : {}),
            });
            if (blockEntry) {
              const [, blockPath] = blockEntry;
              const blockEnd = tx.points.end(
                nextRoot ? { path: blockPath, root: nextRoot } : blockPath
              );
              if (
                PathApi.equals(nextSelection.focus.path, blockEnd.path) &&
                nextSelection.focus.offset === blockEnd.offset
              ) {
                tx.text.insert(' ');
              }
            }
          }
        }

        return true;
      }
    ),
  }),
});

/**
 * Input rules that turn a bare pasted GitHub, Linear, or HubSpot URL into a
 * `smartChip` in a separate `history-isolate` commit so one Undo reverts to the
 * plain `link` node (when `LinkKit` is installed) or bare URL text.
 */
export const SmartChipRules = {
  paste: (options?: BaseInputRule<InsertDataInputRuleReadContext>) =>
    defineInputRule(BaseSmartChipPlugin, {
      ...options,
      followUp: ({ tx }, match: PasteSmartChipMatch) => {
        const selection = tx.selection();
        if (!selection || !RangeApi.isCollapsed(selection)) return;
        if (match.root !== selection.root) return;

        const blockEntry = tx.nodes.above({
          at: selection.anchor,
          match: (node) =>
            ElementApi.isElement(node) && tx.schema.isBlock(node),
        });
        if (!blockEntry) return;

        const [blockNode] = blockEntry;
        const blockId =
          'id' in blockNode && typeof blockNode.id === 'string'
            ? blockNode.id
            : undefined;
        if (blockId !== match.blockKey) return;

        if (match.hasLockPlugin) {
          const lock = tx.plugin(BaseLockPlugin);
          if (lock.read.isLocked(selection)) return;
        }

        if (match.hasLinkPlugin) {
          const linkEntry = tx.nodes.above({
            at: selection.anchor,
            type: BaseLinkPlugin,
          });
          if (linkEntry) {
            const [linkNode, linkPath] = linkEntry;
            const linkParsed =
              typeof linkNode.url === 'string'
                ? parseSmartChipUrl(linkNode.url)
                : null;
            const linkText = NodeApi.string(linkNode).trim();
            if (
              linkParsed?.canonicalUrl === match.canonicalUrl &&
              (linkText === match.rawText || linkText === match.canonicalUrl)
            ) {
              const targetAt = selection.root
                ? { path: linkPath, root: selection.root }
                : linkPath;
              tx.nodes.remove({ at: targetAt });
              tx.nodes.insert(
                {
                  children: [{ text: '' }],
                  type: SMART_CHIP_TYPE,
                  url: match.canonicalUrl,
                },
                { at: targetAt }
              );
              const afterPoint = tx.points.after(
                selection.root
                  ? { path: linkPath, root: selection.root }
                  : linkPath
              );
              if (afterPoint) {
                tx.selection.set(
                  selection.root
                    ? { ...afterPoint, root: selection.root }
                    : afterPoint
                );
              }
              return;
            }
          }
        }

        const leafEntry = tx.nodes.get(selection.anchor.path, {
          root: selection.root,
        });
        if (!leafEntry || !TextApi.isText(leafEntry[0])) return;

        const leafText = leafEntry[0].text;
        const endOffset = selection.anchor.offset;
        const startOffset = endOffset - match.rawText.length;
        if (
          startOffset < 0 ||
          leafText.slice(startOffset, endOffset) !== match.rawText
        ) {
          return;
        }

        const deleteRange = {
          anchor: { offset: startOffset, path: selection.anchor.path },
          focus: { offset: endOffset, path: selection.anchor.path },
          ...(selection.root ? { root: selection.root } : {}),
        };
        tx.text.delete({ at: deleteRange });
        tx.nodes.insert({
          children: [{ text: '' }],
          type: SMART_CHIP_TYPE,
          url: match.canonicalUrl,
        });

        const nextSelection = tx.selection();
        if (nextSelection) {
          const chipEntry = tx.nodes.above({
            at: nextSelection.focus,
            root: nextSelection.root,
            type: SMART_CHIP_TYPE,
          });
          if (chipEntry) {
            const afterPoint = tx.points.after(
              nextSelection.root
                ? { path: chipEntry[1], root: nextSelection.root }
                : chipEntry[1]
            );
            if (afterPoint) {
              tx.selection.set(
                nextSelection.root
                  ? { ...afterPoint, root: nextSelection.root }
                  : afterPoint
              );
            }
          }
        }
      },
      resolve: (context): PasteSmartChipMatch | undefined => {
        if (context.data.getData('text/html')) return undefined;

        const rawText = context.data.getData('text/plain').trim();
        if (!rawText || /\s/.test(rawText)) return undefined;

        const parsed = parseSmartChipUrl(rawText);
        if (!parsed || !linkUrlValidation.validate(parsed.canonicalUrl)) {
          return undefined;
        }

        const selection = context.editor.read.selection();
        if (!selection || !RangeApi.isCollapsed(selection)) return undefined;

        const activeMarks = context.editor.read.marks();
        if (activeMarks && 'code' in activeMarks && activeMarks.code === true) {
          return undefined;
        }

        const lock = context.editor.plugin(BaseLockPlugin);
        if (lock.installed && lock.read.isLocked(selection)) return undefined;

        const authored = context.editor.plugin(AuthoredPlugin);
        if (authored.installed) {
          const view = authored.read.view();
          if (view.intent === 'propose') return undefined;
          if (
            'projection' in view &&
            view.projection !== undefined &&
            view.projection !== 'working'
          ) {
            return undefined;
          }
        }

        const linkPlugin = context.editor.plugin(BaseLinkPlugin);
        if (
          linkPlugin.installed &&
          context.editor.read.nodes.above({
            at: selection.anchor,
            type: BaseLinkPlugin,
          })
        ) {
          return undefined;
        }

        const blockEntry = context.editor.read.nodes.above({
          at: selection.anchor,
          match: (node) =>
            ElementApi.isElement(node) &&
            context.editor.read.schema.isBlock(node),
        });
        if (!blockEntry) return undefined;

        const [blockNode] = blockEntry;
        const blockKey =
          'id' in blockNode && typeof blockNode.id === 'string'
            ? blockNode.id
            : undefined;
        if (!blockKey) return undefined;

        return {
          blockKey,
          canonicalUrl: parsed.canonicalUrl,
          hasLinkPlugin: linkPlugin.installed,
          hasLockPlugin: lock.installed,
          rawText,
          root: selection.root,
        };
      },
      target: 'insertData',
    }),
};

/** Smart chip element shape derived from {@link BaseSmartChipPlugin}. */
export type SmartChipElementNode = ElementOf<typeof BaseSmartChipPlugin>;

export type SmartChipLinkConversionTarget = Readonly<{
  path: Path;
  root?: string;
}>;
