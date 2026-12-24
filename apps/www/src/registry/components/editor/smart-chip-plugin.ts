import {
  type BaseInputRule,
  type CodecEntry,
  type ElementOf,
  type InsertDataInputRuleReadContext,
  type NodeInsertOptions,
  type Path,
  type PluginInputRule,
  BaseLinkPlugin,
  defineInputRule,
  definePlugin,
  docxRule,
  htmlRule,
  inputRuleFacet,
  linkUrlValidation,
  markdownRule,
  plainTextRule,
  property,
  provide,
  schemaContribution,
  type Transaction,
  isElementNode,
  isTextNode,
  nodeText,
  pathEquals,
  rangeIsCollapsed,
  selectionRoot,
  nodesAbove,
  nodesGet,
  nodesInsert,
  nodesRemove,
  nodesSet,
  nodesUnset,
  pointsAfter,
  pointsEnd,
  selectionSet,
  textDelete,
  textInsert,
  marksGet,
  selectionGet,
  hasPlugin,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import { BaseLockPlugin, isLocked } from 'platejs/lock';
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
/** Inserts a smart chip inline node inside `tx`. */
export function insertSmartChip(
  tx: Transaction,
  input: Readonly<{ appearance?: SmartChipAppearance; url: string }>,
  options: SmartChipInsertOptions = {},
  type: string = SMART_CHIP_TYPE
): boolean {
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

  nodesInsert(
    tx,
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

  const chipEntry = nodesAbove(tx, {
    at: selection.focus,
    type,
  });

  if (chipEntry) {
    const [chipNode] = chipEntry;
    const afterPoint = pointsAfter(tx, chipNode);
    if (afterPoint) {
      selectionSet(tx, afterPoint);
    }
  }

  if (trailingSpace) {
    const nextSelection = tx.selection();
    if (nextSelection?.kind === 'text') {
      const blockEntry = nodesAbove(tx, {
        at: nextSelection.focus,
        match: (node) => isElementNode(node) && tx.schema.isBlock(node),
      });
      if (blockEntry) {
        const [blockNode] = blockEntry;
        const blockEnd = pointsEnd(tx, blockNode);
        if (
          blockEnd &&
          pathEquals(nextSelection.focus.path, blockEnd.path) &&
          nextSelection.focus.offset === blockEnd.offset
        ) {
          textInsert(tx, ' ');
        }
      }
    }
  }

  return true;
}

/** Updates a smart chip's appearance inside `tx`. */
export function setSmartChipAppearance(
  tx: Transaction,
  appearance: SmartChipAppearance,
  options?: Readonly<{ at?: Path }>,
  type: string = SMART_CHIP_TYPE
): boolean {
  if (!isValidSmartChipAppearance(appearance)) return false;
  const targetAt = options?.at ?? tx.selection()?.anchor;
  if (!targetAt) return false;
  const chipEntry =
    (options?.at ? nodesGet(tx, options.at, { type }) : undefined) ??
    nodesAbove(tx, { at: targetAt, type });
  if (!chipEntry) return false;
  const [, chipPath] = chipEntry;
  if (appearance === 'inline') {
    nodesUnset(tx, 'appearance', { at: chipPath });
  } else {
    nodesSet(tx, { appearance }, { at: chipPath });
  }
  return true;
}

export interface BaseSmartChipPluginOptions {
  readonly inputRules?: ReadonlyArray<BaseInputRule | PluginInputRule>;
}

export const BaseSmartChipPlugin = definePlugin<BaseSmartChipPluginOptions>({
  key: SMART_CHIP_TYPE,
  options: { inputRules: undefined },
  build: ({ options }) => [
    schemaContribution(
      {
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
      SMART_CHIP_TYPE
    ),
    ...(options.inputRules ?? []).map((rule) =>
      provide(inputRuleFacet, {
        ...(rule as PluginInputRule),
        plugin: { key: SMART_CHIP_TYPE, name: SMART_CHIP_TYPE },
      })
    ),
    docxRule(SMART_CHIP_TYPE, {
      encode: ({ node }: Readonly<{ node: Readonly<{ url: string }> }>) => {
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
    } as unknown as CodecEntry),
    htmlRule(SMART_CHIP_TYPE, {
      decode: ({
        element,
        preserve,
      }: Readonly<{
        element: Readonly<{ getAttribute: (name: string) => string | null }>;
        preserve: (...attrs: string[]) => void;
      }>) => {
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
      encode: ({
        content,
        node,
        preserve,
      }: Readonly<{
        content: unknown;
        node: Readonly<{ appearance?: unknown; url?: unknown }>;
        preserve: (...keys: string[]) => void;
      }>) => {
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
    } as unknown as CodecEntry),
    markdownRule(SMART_CHIP_TYPE, {
      encode: ({
        encodePhrasing,
        node,
        preserve,
      }: Readonly<{
        encodePhrasing: (nodes: readonly unknown[]) => unknown;
        node: Readonly<{ children: readonly unknown[]; url: string }>;
        preserve: (...keys: string[]) => void;
      }>) => {
        const parsed = parseSmartChipUrl(node.url);
        const rawLeaf = node.children[0];
        const leaf = isTextNode(rawLeaf) ? rawLeaf : { text: '' };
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
    } as unknown as CodecEntry),
    plainTextRule(SMART_CHIP_TYPE, {
      encode: ({ node }: Readonly<{ node: Readonly<{ url: string }> }>) => {
        const parsed = parseSmartChipUrl(node.url);

        return parsed ? `${parsed.fallbackLabel} (${parsed.canonicalUrl})` : '';
      },
    } as unknown as CodecEntry),
  ],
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
        if (
          !selection ||
          selection.kind !== 'text' ||
          !rangeIsCollapsed(selection)
        ) {
          return;
        }
        if (match.root !== selectionRoot(selection)) return;

        const blockEntry = nodesAbove(tx, {
          at: selection.anchor,
          match: (node) => isElementNode(node) && tx.schema.isBlock(node),
        });
        if (!blockEntry) return;

        const [blockNode] = blockEntry;
        const blockId =
          'id' in blockNode && typeof blockNode.id === 'string'
            ? blockNode.id
            : undefined;
        if (blockId !== match.blockKey) return;

        if (match.hasLockPlugin && isLocked(tx, selection)) return;

        if (match.hasLinkPlugin) {
          let linkEntry = nodesAbove(tx, {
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
              const prevEntry = nodesGet(tx, prevPath, {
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
            const linkText = nodeText(linkNode).trim();
            if (
              linkParsed?.canonicalUrl === match.canonicalUrl &&
              (linkText === match.rawText || linkText === match.canonicalUrl)
            ) {
              const afterLink = pointsAfter(tx, linkNode);
              if (!afterLink) return;
              nodesInsert(
                tx,
                {
                  children: [{ text: '' }],
                  type: SMART_CHIP_TYPE,
                  url: match.canonicalUrl,
                },
                { at: afterLink, select: true }
              );
              nodesRemove(tx, { at: linkNode });
              const nextSelection = tx.selection();
              if (nextSelection) {
                const chipEntry = nodesAbove(tx, {
                  at: nextSelection.focus,
                  type: SMART_CHIP_TYPE,
                });
                if (chipEntry) {
                  const afterPoint = pointsAfter(tx, chipEntry[0]);
                  if (afterPoint) {
                    selectionSet(tx, afterPoint);
                  }
                }
              }
              return;
            }
          }
        }

        const leafEntry = nodesGet(tx, selection.anchor);
        if (!leafEntry || !isTextNode(leafEntry[0])) return;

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
        textDelete(tx, { at: deleteRange });
        nodesInsert(tx, {
          children: [{ text: '' }],
          type: SMART_CHIP_TYPE,
          url: match.canonicalUrl,
        });

        const nextSelection = tx.selection();
        if (nextSelection) {
          const chipEntry = nodesAbove(tx, {
            at: nextSelection.focus,
            type: SMART_CHIP_TYPE,
          });
          if (chipEntry) {
            const afterPoint = pointsAfter(tx, chipEntry[0]);
            if (afterPoint) {
              selectionSet(tx, afterPoint);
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

        const selection = selectionGet(context.editor);
        if (!selection || !rangeIsCollapsed(selection)) return undefined;

        const activeMarks = marksGet(context.editor);
        if (activeMarks && 'code' in activeMarks && activeMarks.code === true) {
          return undefined;
        }
        if (
          hasPlugin(context.editor, BaseLockPlugin) &&
          isLocked(context.editor, selection)
        ) {
          return undefined;
        }
        if (hasPlugin(context.editor, AuthoredPlugin)) {
          const view = authoredView(context.editor);
          if (view.intent === 'propose') return undefined;
          if (
            'projection' in view &&
            view.projection !== undefined &&
            view.projection !== 'working'
          ) {
            return undefined;
          }
        }
        if (
          hasPlugin(context.editor, BaseLinkPlugin) &&
          nodesAbove(context.editor, {
            at: selection.anchor,
            type: BaseLinkPlugin,
          })
        ) {
          return undefined;
        }

        const blockEntry = nodesAbove(context.editor, {
          at: selection.anchor,
          match: (node) =>
            isElementNode(node) && context.editor.state.schema.isBlock(node),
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
          hasLinkPlugin: hasPlugin(context.editor, BaseLinkPlugin),
          hasLockPlugin: hasPlugin(context.editor, BaseLockPlugin),
          rawText,
          root: selectionRoot(selection),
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
