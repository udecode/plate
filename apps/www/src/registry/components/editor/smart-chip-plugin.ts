import {
  blockOf,
  CodeBlockPlugin,
  CodePlugin,
  defineInputRule,
  definePlugin,
  docxRule,
  type Editor,
  editorOf,
  elementOf,
  type ElementNode,
  ends,
  findAbove,
  hasPlugin,
  htmlRule,
  type InputRule,
  InsertSlice,
  insertSlice,
  insertText,
  isCollapsed,
  isTextNode,
  lifecycleFacet,
  LinkPlugin,
  linkUrlValidation,
  markdownRule,
  marksAt,
  type NodeKey,
  override,
  plainTextRule,
  pluginElementType,
  point,
  type Point,
  provide,
  rangeOf,
  replace,
  schemaContribution,
  select,
  selectionOf,
  setProps,
  sliceOf,
  sliceText,
  span,
  type Span,
  type Transaction,
  widthOf,
} from 'platejs';
import { AuthoredPlugin, authoredView } from 'platejs/authored';
import {
  type SmartChipAppearance,
  isCanonicalSmartChipUrl,
  isValidSmartChipAppearance,
  parseSmartChipUrl,
} from 'platejs/labs/smart-chip';
import { isLocked, LockPlugin } from 'platejs/lock';

export const SMART_CHIP_TYPE = 'smartChip' as const;

const HTML_SMART_CHIP_ATTR = 'data-editor-html-smart-chip';
const HTML_SMART_CHIP_APPEARANCE_ATTR = 'data-editor-smart-chip-appearance';

export type SmartChipInsertOptions = Readonly<{
  at?: Point | Span;
  select?: boolean;
  /**
   * Insert a trailing space when inserting at the current selection at the end
   * of a block.
   */
  trailingSpace?: boolean;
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

  const { at, select: shouldSelect = true, trailingSpace } = options;
  const targetSpan =
    at === undefined ? undefined : 'pos' in at ? { anchor: at, focus: at } : at;

  insertSlice(
    tx,
    sliceOf([
      {
        ...(appearance ? { appearance } : {}),
        children: [{ text: '' }],
        type,
        url: parsed.canonicalUrl,
      },
    ]),
    targetSpan
  );

  if (at !== undefined || !shouldSelect) {
    return true;
  }

  const nextSelection = rangeOf(selectionOf(tx));
  if (trailingSpace && nextSelection) {
    const block = blockOf(tx, nextSelection.focus);
    if (block && nextSelection.focus.pos === block.end - 1) {
      insertText(tx, ' ');
    }
  }

  return true;
}

/** Updates a smart chip's appearance inside `tx`. */
export function setSmartChipAppearance(
  tx: Transaction,
  appearance: SmartChipAppearance,
  options?: Readonly<{ at?: NodeKey | Point }>,
  type: string = SMART_CHIP_TYPE
): boolean {
  if (!isValidSmartChipAppearance(appearance)) return false;
  let key: NodeKey | undefined;
  if (options?.at !== undefined) {
    if (typeof options.at === 'object' && 'pos' in options.at) {
      key = findAbove(tx, (node) => node.type === type, options.at)?.key;
    } else {
      const el = elementOf(tx, options.at);
      if (el?.node.type === type) ({ key } = el);
    }
  } else {
    const sel = selectionOf(tx);
    if (sel?.kind === 'node') {
      const [first] = sel.keys;
      if (first && elementOf(tx, first)?.node.type === type) key = first;
    } else {
      const r = rangeOf(sel);
      if (r) {
        key = findAbove(tx, (node) => node.type === type, r.anchor)?.key;
      }
    }
  }
  if (!key) return false;
  setProps(tx, key, {
    appearance: appearance === 'inline' ? null : appearance,
  });
  return true;
}

const pendingSmartChipPaste = new WeakMap<
  Editor,
  {
    readonly from: number;
    readonly root?: string;
    readonly to: number;
    readonly url: string;
  }
>();

const SMART_CHIP_PASTE_RULE_KEY = 'smartChip.paste';

export interface BaseSmartChipPluginOptions {
  readonly inputRules?: readonly InputRule[];
}

export const BaseSmartChipPlugin = definePlugin<BaseSmartChipPluginOptions>({
  key: SMART_CHIP_TYPE,
  options: { inputRules: undefined },
  build: ({ options }) => {
    const hasPasteRule = (options.inputRules ?? []).some(
      (rule) =>
        rule.pluginKey === SMART_CHIP_PASTE_RULE_KEY ||
        rule.pluginKey === SMART_CHIP_TYPE
    );
    return [
      schemaContribution(
        {
          element: {
            properties: {
              appearance: {
                kind: 'string',
                validate: (value): value is SmartChipAppearance =>
                  isValidSmartChipAppearance(value),
              },
              url: {
                kind: 'string',
                required: true,
                validate: (value): value is string =>
                  typeof value === 'string' &&
                  linkUrlValidation.validate(value) &&
                  isCanonicalSmartChipUrl(value),
              },
            },
            inline: true,
            void: true,
          },
        },
        SMART_CHIP_TYPE
      ),
      ...(options.inputRules ?? []).map((rule) => defineInputRule(rule)),
      ...(hasPasteRule
        ? [
            override(
              InsertSlice,
              ({ input, next, tx }) => {
                const range = rangeOf(tx.state.selection);
                if (!range || !isCollapsed(range)) return next();
                const raw = sliceText(tx.state, input).trim();
                if (!raw || /\s/.test(raw)) return next();
                const parsed = parseSmartChipUrl(raw);
                if (
                  !parsed ||
                  !linkUrlValidation.validate(parsed.canonicalUrl)
                ) {
                  return next();
                }
                const editor = editorOf(tx);
                if (
                  hasPlugin(editor, AuthoredPlugin) &&
                  authoredView(editor).intent === 'propose'
                ) {
                  return next();
                }
                const block = blockOf(tx, range.anchor);
                if (!block) return next();
                if (hasPlugin(editor, LockPlugin) && isLocked(tx, block.key)) {
                  return next();
                }
                if (
                  hasPlugin(editor, CodeBlockPlugin) &&
                  (block.node.type ===
                    pluginElementType(editor, CodeBlockPlugin) ||
                    findAbove(
                      tx,
                      (n) =>
                        n.type === pluginElementType(editor, CodeBlockPlugin),
                      range.anchor
                    ))
                ) {
                  return next();
                }
                if (
                  hasPlugin(editor, CodePlugin) &&
                  marksAt(tx.state, range.anchor).code
                ) {
                  return next();
                }

                const { from: startPos, root } = ends(range);
                const beforeSize = tx.state.doc.size(root);
                const res = next();
                const afterSize = tx.state.doc.size(root);
                const delta = afterSize - beforeSize;
                if (delta > 0) {
                  // Check if LinkPlugin created a link wrapping the pasted URL, or plain text was inserted.
                  let from = startPos;
                  let to = startPos + delta;
                  if (hasPlugin(editor, LinkPlugin)) {
                    const linkEl = findAbove(
                      tx,
                      (n) => n.type === pluginElementType(editor, LinkPlugin),
                      point(startPos + 1, root)
                    );
                    if (linkEl && linkEl.at === startPos) {
                      from = linkEl.at;
                      to = linkEl.at + widthOf(tx.state, linkEl.node);
                    }
                  }
                  pendingSmartChipPaste.set(editor, {
                    from,
                    ...(root !== undefined ? { root } : {}),
                    to,
                    url: parsed.canonicalUrl,
                  });
                }
                return res;
              },
              { precedence: 'high' }
            ),
            provide(lifecycleFacet, {
              key: SMART_CHIP_TYPE,
              onCommit: ({ editor }) => {
                const pending = pendingSmartChipPaste.get(editor);
                if (!pending) return;
                pendingSmartChipPaste.delete(editor);
                editor.update(
                  (tx) => {
                    replace(tx, pending.from, pending.to, pending.root, [
                      {
                        children: [{ text: '' }],
                        type: SMART_CHIP_TYPE,
                        url: pending.url,
                      },
                    ]);
                    select(tx, point(pending.from + 1, pending.root));
                  },
                  { merge: false }
                );
              },
            }),
          ]
        : []),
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
      }),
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
        match: [
          { attributes: { [HTML_SMART_CHIP_ATTR]: true }, tag: 'a' },
          {
            attributes: {
              href: (value: string) => Boolean(parseSmartChipUrl(value)),
            },
            tag: 'a',
          },
        ],
        priority: 10,
      }),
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
          const leaf =
            rawLeaf && typeof rawLeaf === 'object' && isTextNode(rawLeaf)
              ? rawLeaf
              : { text: '' };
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
      }),
      plainTextRule(SMART_CHIP_TYPE, {
        encode: ({ node }) => {
          const url = typeof node.url === 'string' ? node.url : '';
          const parsed = parseSmartChipUrl(url);

          return parsed
            ? `${parsed.fallbackLabel} (${parsed.canonicalUrl})`
            : '';
        },
      }),
    ];
  },
});

/**
 * Input rules that turn a typed GitHub, Linear, or HubSpot URL followed by space
 * into a `smartChip`.
 */
export const SmartChipRules = {
  paste: (): InputRule => ({
    match: /(https?:\/\/\S+)\s$/,
    pluginKey: SMART_CHIP_TYPE,
    run: ({ match, range, tx }) => {
      const url = match[1];
      if (!url) return false;
      const parsed = parseSmartChipUrl(url);
      if (!parsed || !linkUrlValidation.validate(parsed.canonicalUrl)) {
        return false;
      }
      const { to, root } = ends(range);
      const from = to - match[0].length;
      insertSlice(
        tx,
        sliceOf([
          {
            children: [{ text: '' }],
            type: SMART_CHIP_TYPE,
            url: parsed.canonicalUrl,
          },
          { text: ' ' },
        ]),
        span(from, to, root)
      );
      select(tx, point(from + 3, root));
      return true;
    },
  }),
};

/** Smart chip element shape derived from {@link BaseSmartChipPlugin}. */
export type SmartChipElementNode = ElementNode & {
  readonly appearance?: SmartChipAppearance;
  readonly type: typeof SMART_CHIP_TYPE;
  readonly url: string;
};

export type SmartChipLinkConversionTarget = Readonly<{
  key: NodeKey;
  root?: string;
}>;
