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
  SelectionApi,
  TextApi,
  txLocate,
} from 'platejs';
import { AuthoredPlugin } from 'platejs/authored';
import { BaseLockPlugin } from 'platejs/lock';
import {
  type SmartChipAppearance,
  isCanonicalSmartChipUrl,
  isValidSmartChipAppearance,
  parseSmartChipUrl,
} from 'platejs/smart-chip';

export const SMART_CHIP_TYPE = 'smartChip' as const;

const HTML_SMART_CHIP_ATTR = 'data-editor-html-smart-chip';
const HTML_SMART_CHIP_APPEARANCE_ATTR = 'data-editor-smart-chip-appearance';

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

          const rawAppearance = element.getAttribute(
            HTML_SMART_CHIP_APPEARANCE_ATTR
          );
          const appearance = isValidSmartChipAppearance(rawAppearance)
            ? rawAppearance
            : undefined;

          preserve('href', HTML_SMART_CHIP_ATTR);
          if (appearance) {
            preserve(HTML_SMART_CHIP_APPEARANCE_ATTR);
          }

          return {
            ...(appearance ? { appearance } : {}),
            children: [{ text: '' }],
            url: parsed.canonicalUrl,
          };
        },
        encode: ({ content, node, preserve }) => {
          const url = typeof node.url === 'string' ? node.url : '';
          const parsed = parseSmartChipUrl(url);
          if (!parsed) {
            return {
              children: [content, { text: url }],
              tag: 'span',
            };
          }
          preserve('url');
          const appearance = isValidSmartChipAppearance(node.appearance)
            ? node.appearance
            : undefined;
          if (appearance) {
            preserve('appearance');
          }

          return {
            attributes: {
              ...(appearance
                ? { [HTML_SMART_CHIP_APPEARANCE_ATTR]: appearance }
                : {}),
              [HTML_SMART_CHIP_ATTR]: 'true',
              href: parsed.canonicalUrl,
            },
            children: [content, { text: parsed.fallbackLabel }],
            tag: 'a',
          };
        },
        match: [{ attributes: { [HTML_SMART_CHIP_ATTR]: true }, tag: 'a' }],
        // Priority 14 avoids colliding with BaseInlineEquationPlugin (11) and BaseEquationPlugin (12).
        priority: 14,
      },
      markdown: {
        encode: ({ encodePhrasing, node, preserve }) => {
          const parsed = parseSmartChipUrl(node.url);
          const rawLeaf = node.children[0];
          const leaf = TextApi.isText(rawLeaf) ? rawLeaf : { text: '' };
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
        appearance: property.string({
          validate: (value): value is SmartChipAppearance =>
            isValidSmartChipAppearance(value),
          validationVersion: 1,
        }),
        url: property.string({
          required: true,
          validate: (value): value is string =>
            typeof value === 'string' &&
            linkUrlValidation.validate(value) &&
            isCanonicalSmartChipUrl(value),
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
        input: Readonly<{ appearance?: SmartChipAppearance; url: string }>,
        options: SmartChipInsertOptions = {}
      ) => {
        const parsed = parseSmartChipUrl(input.url);
        if (!parsed || !linkUrlValidation.validate(parsed.canonicalUrl)) {
          return false;
        }
        const appearance = isValidSmartChipAppearance(input.appearance)
          ? input.appearance
          : undefined;

        const { trailingSpace, ...insertOptions } = options;
        const useCurrentSelection = insertOptions.at === undefined;
        const shouldSelect = insertOptions.select !== false;

        tx.nodes.insert(
          {
            ...(appearance ? { appearance } : {}),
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

        const chipEntry = tx.nodes.above({
          at: selection.focus,
          type,
        });

        if (chipEntry) {
          const [chipNode] = chipEntry;
          const afterPoint = tx.points.after(chipNode);
          if (afterPoint) {
            tx.selection.set(afterPoint);
          }
        }

        if (trailingSpace) {
          const nextSelection = tx.selection();
          if (nextSelection) {
            const blockEntry = tx.nodes.above({
              at: nextSelection.focus,
              match: (node) =>
                ElementApi.isElement(node) && tx.schema.isBlock(node),
            });
            if (blockEntry) {
              const [blockNode] = blockEntry;
              const blockEnd = tx.points.end(blockNode);
              if (
                blockEnd &&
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
    setAppearance: txLocate(
      locateAt(1),
      (appearance: SmartChipAppearance, options?: Readonly<{ at?: Path }>) => {
        if (!isValidSmartChipAppearance(appearance)) return false;
        const targetAt = options?.at ?? tx.selection()?.anchor;
        if (!targetAt) return false;
        const chipEntry =
          (options?.at ? tx.nodes.get(options.at, { type }) : undefined) ??
          tx.nodes.above({ at: targetAt, type });
        if (!chipEntry) return false;
        const [, chipPath] = chipEntry;
        if (appearance === 'inline') {
          tx.nodes.unset('appearance', { at: chipPath });
        } else {
          tx.nodes.set({ appearance }, { at: chipPath });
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
        if (match.root !== SelectionApi.root(selection)) return;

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
          if (lock.isLocked(selection)) return;
        }

        if (match.hasLinkPlugin) {
          let linkEntry = tx.nodes.above({
            at: selection.anchor,
            type: BaseLinkPlugin,
          });
          if (
            !linkEntry &&
            selection.anchor.offset === 0 &&
            selection.anchor.path.length >= 2
          ) {
            const idx = selection.anchor.path.at(-1) ?? 0;
            if (idx > 0) {
              const prevPath = [...selection.anchor.path.slice(0, -1), idx - 1];
              const prevEntry = tx.nodes.get(prevPath, {
                type: BaseLinkPlugin,
              });
              if (prevEntry) linkEntry = prevEntry;
            }
          }
          if (linkEntry) {
            const [linkNode] = linkEntry;
            const linkParsed =
              typeof linkNode.url === 'string'
                ? parseSmartChipUrl(linkNode.url)
                : null;
            const linkText = NodeApi.string(linkNode).trim();
            if (
              linkParsed?.canonicalUrl === match.canonicalUrl &&
              (linkText === match.rawText || linkText === match.canonicalUrl)
            ) {
              const afterLink = tx.points.after(linkNode);
              if (!afterLink) return;
              tx.nodes.insert(
                {
                  children: [{ text: '' }],
                  type: SMART_CHIP_TYPE,
                  url: match.canonicalUrl,
                },
                { at: afterLink, select: true }
              );
              tx.nodes.remove({ at: linkNode });
              const nextSelection = tx.selection();
              if (nextSelection) {
                const chipEntry = tx.nodes.above({
                  at: nextSelection.focus,
                  type: SMART_CHIP_TYPE,
                });
                if (chipEntry) {
                  const afterPoint = tx.points.after(chipEntry[0]);
                  if (afterPoint) {
                    tx.selection.set(afterPoint);
                  }
                }
              }
              return;
            }
          }
        }

        const leafEntry = tx.nodes.get(selection.anchor);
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
          anchor: { ...selection.anchor, offset: startOffset },
          focus: { ...selection.anchor, offset: endOffset },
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
            type: SMART_CHIP_TYPE,
          });
          if (chipEntry) {
            const afterPoint = tx.points.after(chipEntry[0]);
            if (afterPoint) {
              tx.selection.set(afterPoint);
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
          root: SelectionApi.root(selection),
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
