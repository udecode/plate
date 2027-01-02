import {
  createBlockInputRule,
  createMarkInputRule,
  type Editor,
  editorOf,
  ends,
  findAbove,
  type InputRule,
  insertBlocks,
  isTextNode,
  point,
  replace,
  runsIn,
  select,
  setBlock,
  setMark,
  span,
  wrap,
} from '../../core';
import { getLinkHref } from '../../interchange/link-url';
import { sanitizeInterchangeUrl } from '../../interchange/policy';
import { headingCanSetLevel, headingSetLevel } from './heading';
import { readLinkPluginStateValue } from './link';

const escapeRegExp = (text: string): string =>
  text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const md = <F>(markdown: F) => Object.freeze({ markdown });

const MARK_COMBOS: Record<string, readonly [string, readonly string[]]> = {
  boldItalicUnderline: ['___***', ['bold', 'italic', 'underline']],
  boldUnderline: ['__**', ['bold', 'underline']],
  italicUnderline: ['__*', ['italic', 'underline']],
};

const MARK_COMBO_END: Record<string, string> = {
  boldItalicUnderline: '***___',
  boldUnderline: '**__',
  italicUnderline: '*__',
};

function trimLinkTail(token: string): string {
  const balance = [0, 0, 0, 0];
  for (const ch of token) {
    const o = '([{<'.indexOf(ch);
    const c = ')]}>'.indexOf(ch);
    if (o !== -1) balance[o] = (balance[o] ?? 0) + 1;
    if (c !== -1) balance[c] = (balance[c] ?? 0) - 1;
  }
  let end = token.length;
  while (end > 0) {
    const ch = token[end - 1] ?? '';
    const c = ')]}>'.indexOf(ch);
    if (c !== -1 && (balance[c] ?? 0) < 0) {
      balance[c] = (balance[c] ?? 0) + 1;
    } else if (!'.,;:!?"\''.includes(ch)) {
      break;
    }
    end -= 1;
  }
  return token.slice(0, end);
}

/** Markdown input rule builders for applying bold marks. */
export const BoldRules =
  /*#__PURE__*/
  md((opts?: { readonly variant?: '*' | '_' }): InputRule =>
    createMarkInputRule({
      marks: ['bold'],
      pluginKey: 'bold',
      start: opts?.variant === '_' ? '__' : '**',
    })
  );

/** Markdown input rule builders for applying italic marks. */
export const ItalicRules =
  /*#__PURE__*/
  md((opts?: { readonly variant?: '*' | '_' }): InputRule =>
    createMarkInputRule({
      marks: ['italic'],
      pluginKey: 'italic',
      start: opts?.variant === '_' ? '_' : '*',
    })
  );

/** Markdown input rule builders for applying inline code marks. */
export const CodeRules =
  /*#__PURE__*/
  md((opts?: Pick<InputRule, 'enabled'>): InputRule => ({
    ...createMarkInputRule({
      marks: ['code'],
      pluginKey: 'code',
      start: '`',
    }),
    ...opts,
  }));

/** Markdown input rule builders for applying strikethrough marks. */
export const StrikethroughRules =
  /*#__PURE__*/
  md((): InputRule =>
    createMarkInputRule({
      marks: ['strikethrough'],
      pluginKey: 'strikethrough',
      start: '~~',
    })
  );

/** Markdown input rule builders for applying text highlight marks. */
export const HighlightRules =
  /*#__PURE__*/
  md((_opts?: { readonly variant?: string }): InputRule =>
    createMarkInputRule({
      marks: ['highlight'],
      pluginKey: 'highlight',
      start: '==',
    })
  );

/** Markdown input rule builders for applying subscript and superscript marks. */
export const ScriptRules =
  /*#__PURE__*/
  md((opts?: { readonly value?: 'sub' | 'sup' }): InputRule => {
    const val = opts?.value === 'sup' ? 'sup' : 'sub';
    const delim = val === 'sup' ? '^' : '~';
    return {
      match:
        val === 'sup'
          ? /(?<![^a-zA-Z0-9)\s])\^([a-zA-Z0-9]+[+-]?)\^$/
          : /(?<![^a-zA-Z0-9)\s])~([a-zA-Z0-9]+[+-]?)~$/,
      pluginKey: 'script',
      run({ match, range, tx }) {
        const inner = match[1] ?? '';
        if (!inner) return false;
        const { from, to, root } = ends(range);
        replace(tx, to - delim.length, to, root, [], 'precise');
        replace(tx, from, from + delim.length, root, [], 'precise');
        const last = from + inner.length;
        setMark(tx, 'script', val, span(from, last, root));
        select(tx, point(last, root));
        tx.marks({ script: null });
        return true;
      },
    };
  });

/** Markdown input rule builders for combined bold-italic marks. */
export const MarkComboRules =
  /*#__PURE__*/
  md((opts?: { readonly variant?: string }): InputRule => {
    const variant = opts?.variant ?? '';
    const entry = MARK_COMBOS[variant];
    if (entry) {
      return createMarkInputRule({
        end: MARK_COMBO_END[variant] ?? entry[0],
        marks: entry[1],
        start: entry[0],
      });
    }
    return createMarkInputRule({
      marks: ['bold', 'italic'],
      start: '***',
    });
  });

/** Markdown input rule builders converting leading hash prefixes into headings. */
export const HeadingRules =
  /*#__PURE__*/
  md((_opts?: Record<string, unknown>): InputRule =>
    createBlockInputRule({
      enabled: ({ editor }) => headingCanSetLevel(editor, 1),
      match: /(#{1,6})\s/,
      pluginKey: 'heading',
      run: ({ block, match, tx }) => {
        const level = Math.min(6, Math.max(1, match[1]?.length ?? 1));
        return headingSetLevel(tx, level, { at: block.key });
      },
    })
  );

/** Markdown input rule builders converting leading quote prefixes into blockquotes. */
export const BlockquoteRules =
  /*#__PURE__*/
  md((_opts?: Record<string, unknown>): InputRule =>
    createBlockInputRule({
      match: '> ',
      pluginKey: 'blockquote',
      run: ({ block, tx }) => {
        if (findAbove(tx, 'blockquote', point(block.start, block.root))) {
          return false;
        }
        wrap(
          tx,
          { type: 'blockquote' },
          span(block.start, block.end, block.root)
        );
        return true;
      },
    })
  );

/** Markdown input rule builders converting divider tokens into horizontal rules. */
export const HorizontalRuleRules =
  /*#__PURE__*/
  Object.freeze({
    markdown: (_opts?: Record<string, unknown>): InputRule => ({
      match: /^(?:---|—-|___ |\*\*\* )$/,
      pluginKey: 'horizontalRule',
      run: ({ block, match, range, tx }) => {
        const full = match[0];
        if (!full || block.node.type === 'summary') return false;
        const variant = full.startsWith('—') ? '-' : full[0];
        if (
          Array.isArray(_opts?.variants) &&
          !_opts.variants.includes(variant)
        ) {
          return false;
        }
        const { from, to, root } = ends(range);
        if (from !== block.start || to !== block.end) return false;
        replace(tx, block.at, block.end + 1, root, [
          { children: [], type: 'horizontalRule' },
          { children: [{ text: '' }], type: 'paragraph' },
        ]);
        select(tx, point(block.at + 2, root));
        return true;
      },
    }),
  });

/** Markdown input rule builders for fenced code blocks and inline auto-images. */
export const CodeBlockRules =
  /*#__PURE__*/
  Object.freeze({
    autoImage: (_opts?: Record<string, unknown>): InputRule => ({
      match: /^!\[([^\]]*)\]\(([^)]+)\)$/,
      pluginKey: 'image',
      run: ({ block, match, range, tx }) => {
        const safeUrl = sanitizeInterchangeUrl(match[2] ?? '');
        if (!safeUrl) return false;
        const { from, to, root } = ends(range);
        replace(tx, from, to, root, []);
        setBlock(
          tx,
          { alt: match[1] ?? '', type: 'image', url: safeUrl },
          span(block.start, block.start, root)
        );
        return true;
      },
    }),
    markdown: (opts?: Record<string, unknown>): InputRule => {
      const normalizeLanguage =
        typeof opts?.normalizeLanguage === 'function'
          ? (opts.normalizeLanguage as (lang: string) => string | undefined)
          : undefined;
      const escaped = escapeRegExp(
        typeof opts?.fence === 'string' ? opts.fence : '```'
      );
      const pattern = new RegExp(`^${escaped}([a-z0-9_+#.-]*)$`, 'i');
      const matchFence = (value: string) => {
        const match = pattern.exec(value);
        if (!match) return undefined;
        const lang =
          match[1] &&
          (normalizeLanguage ? normalizeLanguage(match[1]) : match[1])?.trim();
        return { type: 'codeBlock', ...(lang ? { language: lang } : {}) };
      };
      const isPlainPara = (blockNode: {
        readonly type: string;
        readonly children: readonly unknown[];
      }) =>
        blockNode.type === 'paragraph' &&
        blockNode.children.every((child) => isTextNode(child));

      if (opts?.on === 'break') {
        return {
          match: pattern,
          on: 'break',
          pluginKey: 'codeBlock',
          priority: 100,
          run: ({ block, match, range, tx }) => {
            if (!isPlainPara(block.node)) return false;
            const props = matchFence(match[0]);
            if (!props) return false;
            const { from, to, root } = ends(range);
            replace(tx, from, to, root, [], 'precise');
            setBlock(tx, props, span(block.start, block.start, root));
            return true;
          },
        };
      }

      return createBlockInputRule({
        match:
          opts?.on === 'match'
            ? new RegExp(escaped)
            : new RegExp(`${escaped}([a-z0-9_+#.-]*)\\s`, 'i'),
        pluginKey: 'codeBlock',
        priority: 100,
        run: ({ block, match, tx }) => {
          if (!isPlainPara(block.node)) return false;
          const props = matchFence(match[0].trimEnd()) ?? { type: 'codeBlock' };
          setBlock(tx, props, span(block.start, block.start, block.root));
          return true;
        },
      });
    },
  });

/** Input rule builders for automatic link detection on space, break, or markdown syntax. */
export const LinkRules =
  /*#__PURE__*/
  Object.freeze({
    autolink: (opts?: Record<string, unknown>): InputRule => {
      const variant =
        opts?.variant === 'break' || opts?.variant === 'space'
          ? opts.variant
          : 'space';
      const customIsUrl =
        typeof opts?.isUrl === 'function'
          ? (opts.isUrl as (url: string) => boolean)
          : undefined;
      const resolveUrl = (
        editor: Editor,
        token: string
      ): string | undefined => {
        if (customIsUrl && !customIsUrl(token)) return undefined;
        const parse = (value: string) => {
          const www = /^www\./i.test(value);
          const url = www ? `https://${value}` : value;
          const scheme = /^([a-z][a-z\d+.-]*):(\S+)$/i.exec(url);
          if (!scheme) return undefined;
          if (!scheme[2]?.startsWith('//')) {
            return /^https?$/i.test(scheme[1] ?? '') ? undefined : url;
          }
          const host = URL.parse(url)?.hostname;
          if (!host || !/[^.]/.test(host)) return undefined;
          if (www) {
            const labels = host.split('.');
            if (
              labels.length < 3 ||
              labels.includes('') ||
              !/[a-z]/i.test(labels.at(-1) ?? '')
            ) {
              return undefined;
            }
          }
          return url;
        };
        const custom = readLinkPluginStateValue<
          (
            value: string,
            fallback: (value: string) => string | undefined
          ) => string | undefined
        >(editor, 'parseUrl');
        return getLinkHref(custom ? custom(token, parse) : parse(token), {
          allowedSchemes: readLinkPluginStateValue<readonly string[]>(
            editor,
            'allowedSchemes'
          ),
        });
      };

      const onBreak = variant === 'break';
      const pattern = onBreak
        ? /(?:^|\s)[([{<'"]*([^\s([{<'"]\S*)$/
        : /(?:^|\s)[([{<'"]*([^\s([{<'"]\S*)\s$/;

      return {
        match: pattern,
        ...(onBreak ? { on: 'break' as const } : {}),
        pluginKey: 'link',
        run: ({ block, match, range, tx }) => {
          const token = match[1];
          if (!token) return false;
          const { to, root } = ends(range);
          if (findAbove(tx, 'link', point(to, root))) return false;
          const label = trimLinkTail(token);
          if (!label) return false;
          const url = resolveUrl(editorOf(tx), label);
          if (!url) return false;
          const tailLen = token.length - label.length + (onBreak ? 0 : 1);
          const linkStart = to - tailLen - label.length;
          const linkEnd = linkStart + label.length;
          if (linkStart < block.start) return false;
          const linkSpan = span(linkStart, linkEnd, root);
          const children = [...runsIn(tx.state.doc, linkSpan)].map(
            ({ marks, text }) => ({ ...marks, text })
          );
          replace(tx, linkStart, linkEnd, root, [
            {
              children: children.length > 0 ? children : [{ text: label }],
              type: 'link',
              url,
            },
          ]);
          select(tx, point(to + 2, root));
          if (onBreak) {
            insertBlocks(
              tx,
              [{ children: [{ text: '' }], type: 'paragraph' }],
              block.key,
              'after'
            );
          }
          return true;
        },
      };
    },
    markdown: (_opts?: Record<string, unknown>): InputRule => ({
      match: /(?<!!)\[([^[\]]+)\]\(((?:[^()\s]|\([^()\s]*\))+)\)$/,
      pluginKey: 'link',
      run: ({ match, range, tx }) => {
        const label = match[1];
        const rawUrl = match[2];
        if (!label || !rawUrl) return false;
        const { from, to, root } = ends(range);
        if (findAbove(tx, 'link', point(from, root))) return false;
        const url = getLinkHref(rawUrl);
        if (!url) return false;
        replace(tx, from, to, root, [
          { children: [{ text: label }], type: 'link', url },
        ]);
        select(tx, point(from + label.length + 2, root));
        return true;
      },
    }),
  });
