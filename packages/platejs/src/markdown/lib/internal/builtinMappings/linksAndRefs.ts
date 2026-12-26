import { type ElementNode, isTextNode } from '../../../../core';
import {
  decodeReferenceComponent,
  encodeReferenceComponent,
} from '../../../../interchange/reference-uri';
import type { Link, MdWikilink } from '../../mdast';
import { PLUGINS } from '../markdownHost';
import type {
  MarkdownDecodeContext,
  MarkdownEncodeContext,
} from '../markdownNodeMapping';
import {
  extractMarkedLinkLabel,
  getLeafMarkEntries,
  isNonBlankString,
  type MappingCollector,
} from './helpers';

const MENTION_URL_PREFIX = 'mention:';
const REFERENCE_URL_PREFIX = 'ref:';

const isValidReferenceString = (value: unknown): value is string =>
  typeof value === 'string' &&
  value.trim().length > 0 &&
  !value.includes('\u0000');

const normalizeReferenceQuote = (value: string): string =>
  value.replace(/\r\n?/g, '\n');

export const registerLinksAndRefsMappings = (collector: MappingCollector) => {
  const { has, pushElement, typeOf } = collector;

  if (has(PLUGINS.mention)) {
    const type = typeOf(PLUGINS.mention) ?? 'mention';
    pushElement(PLUGINS.mention, type, ['ref', 'label'], {
      decode: (ctx: MarkdownDecodeContext<Link>) => {
        if (!ctx.node.url.startsWith(MENTION_URL_PREFIX)) return undefined;
        const ref = decodeReferenceComponent(
          ctx.node.url.slice(MENTION_URL_PREFIX.length)
        );
        if (!isNonBlankString(ref)) return undefined;

        if (ctx.node.children.length === 0) {
          return { children: [{ ...ctx.marks, text: '' }], ref, type };
        }

        const { rawLabel, resolvedMarks } = extractMarkedLinkLabel(
          ctx,
          ctx.node.children,
          'mention'
        );

        return {
          ...(isNonBlankString(rawLabel) && rawLabel !== ref
            ? { label: rawLabel }
            : {}),
          children: [{ ...resolvedMarks, text: '' }],
          ref,
          type,
        };
      },
      encode: ({
        encodePhrasing,
        node,
        preserve,
      }: MarkdownEncodeContext<ElementNode>) => {
        const ref = typeof node.ref === 'string' ? node.ref : '';
        const label =
          typeof node.label === 'string' && node.label.trim().length > 0
            ? node.label
            : ref;
        const firstLeaf = isTextNode(node.children[0])
          ? node.children[0]
          : { text: '' };
        preserve('ref');
        preserve('label');
        return {
          children: encodePhrasing([{ ...firstLeaf, text: label }]),
          type: 'link',
          url: `${MENTION_URL_PREFIX}${encodeReferenceComponent(ref)}`,
        };
      },
      node: 'link',
      priority: 10,
    });
  }

  if (has(PLUGINS.reference)) {
    const type = typeOf(PLUGINS.reference) ?? 'reference';
    pushElement(
      PLUGINS.reference,
      type,
      [
        'ref',
        'alias',
        'blockId',
        'embed',
        'heading',
        'label',
        'quote',
        'revision',
        'root',
      ],
      [
        {
          decode: (ctx: MarkdownDecodeContext<Link>) => {
            const { marks, node } = ctx;
            if (!node.url.startsWith(REFERENCE_URL_PREFIX)) return undefined;
            const rest = node.url.slice(REFERENCE_URL_PREFIX.length);
            const hashIndex = rest.indexOf('#');
            const beforeHash =
              hashIndex === -1 ? rest : rest.slice(0, hashIndex);
            const rawFragment =
              hashIndex === -1 ? undefined : rest.slice(hashIndex + 1);
            const queryIndex = beforeHash.indexOf('?');
            const rawRef =
              queryIndex === -1 ? beforeHash : beforeHash.slice(0, queryIndex);
            const rawQuery =
              queryIndex === -1 ? undefined : beforeHash.slice(queryIndex + 1);

            const ref = decodeReferenceComponent(rawRef);
            if (ref === null || !isValidReferenceString(ref)) return undefined;

            let blockId: string | undefined;
            if (rawFragment !== undefined && rawFragment.length > 0) {
              const decodedFragment = decodeReferenceComponent(rawFragment);
              if (decodedFragment === null) return undefined;
              if (isValidReferenceString(decodedFragment)) {
                blockId = decodedFragment;
              }
            }

            let root: string | undefined;
            let revision: string | undefined;
            let queryLabel: string | undefined;
            let hasAliasFlag = false;
            let embed = false;
            let heading: string | undefined;
            let queryQuote: string | undefined;

            if (rawQuery !== undefined && rawQuery.length > 0) {
              for (const pair of rawQuery.split('&')) {
                if (pair.length === 0) continue;
                const eqIndex = pair.indexOf('=');
                const rawKey = eqIndex === -1 ? pair : pair.slice(0, eqIndex);
                const rawVal = eqIndex === -1 ? '' : pair.slice(eqIndex + 1);
                const k = decodeReferenceComponent(rawKey);
                const v = decodeReferenceComponent(rawVal);
                if (k === null || v === null) return undefined;
                switch (k) {
                  case 'root': {
                    if (isValidReferenceString(v)) root = v;
                    break;
                  }
                  case 'rev': {
                    if (isValidReferenceString(v)) revision = v;
                    break;
                  }
                  case 'label': {
                    if (isValidReferenceString(v)) queryLabel = v;
                    break;
                  }
                  case 'alias': {
                    if (v === '1') hasAliasFlag = true;
                    break;
                  }
                  case 'embed': {
                    if (v === '1' || v === 'true') embed = true;
                    break;
                  }
                  case 'heading': {
                    if (isValidReferenceString(v)) heading = v;
                    break;
                  }
                  case 'quote': {
                    const normalized = normalizeReferenceQuote(v);
                    if (isValidReferenceString(normalized)) {
                      queryQuote = normalized;
                    }
                    break;
                  }
                  default: {
                    break;
                  }
                }
              }
            }

            const titleQuote =
              typeof node.title === 'string'
                ? normalizeReferenceQuote(node.title)
                : undefined;
            const quote =
              queryQuote ??
              (isValidReferenceString(titleQuote) ? titleQuote : undefined);

            const buildNode = (
              leaf: Record<string, unknown>,
              resolvedAlias?: string,
              resolvedLabel?: string
            ) => ({
              ...(resolvedAlias ? { alias: resolvedAlias } : {}),
              ...(blockId ? { blockId } : {}),
              children: [{ ...leaf, text: '' }],
              ...(embed ? { embed: true } : {}),
              ...(heading ? { heading } : {}),
              ...(resolvedLabel ? { label: resolvedLabel } : {}),
              ...(quote ? { quote } : {}),
              ref,
              ...(revision ? { revision } : {}),
              ...(root ? { root } : {}),
              type,
            });

            if (node.children.length === 0) {
              return buildNode(marks, undefined, queryLabel);
            }

            const { rawLabel: rawDisplay, resolvedMarks } =
              extractMarkedLinkLabel(ctx, node.children, 'reference');

            let alias: string | undefined;
            let label: string | undefined;
            if (hasAliasFlag) {
              if (isValidReferenceString(rawDisplay)) alias = rawDisplay;
              label = queryLabel;
            } else {
              label =
                queryLabel ??
                (isValidReferenceString(rawDisplay) && rawDisplay !== ref
                  ? rawDisplay
                  : undefined);
            }
            return buildNode(resolvedMarks, alias, label);
          },
          encode: ({
            encodePhrasing,
            node,
            pluginState,
            preserve,
          }: MarkdownEncodeContext<ElementNode>) => {
            const markdownFormat = (
              pluginState as { readonly markdownFormat?: string } | undefined
            )?.markdownFormat;
            const leaf = isTextNode(node.children[0])
              ? node.children[0]
              : { text: '' };
            const hasMarks = getLeafMarkEntries(leaf).length > 0;
            const ref = typeof node.ref === 'string' ? node.ref : '';
            const alias =
              typeof node.alias === 'string' ? node.alias : undefined;
            const blockId =
              typeof node.blockId === 'string' ? node.blockId : undefined;
            const heading =
              typeof node.heading === 'string' ? node.heading : undefined;
            const label =
              typeof node.label === 'string' ? node.label : undefined;
            const quote =
              typeof node.quote === 'string' ? node.quote : undefined;
            const revision =
              typeof node.revision === 'string' ? node.revision : undefined;
            const root = typeof node.root === 'string' ? node.root : undefined;
            const embed = Boolean(node.embed);

            const canUseWikilink =
              markdownFormat === 'wikilink' &&
              !hasMarks &&
              !root &&
              !revision &&
              !label &&
              !quote &&
              !(heading && blockId) &&
              typeof node.ref === 'string' &&
              !/[\n\r|\]#[\\]/.test(ref) &&
              (!heading || !/[\n\r|\][#\\]/.test(heading)) &&
              (!blockId || !/[\n\r|\][#^\\]/.test(blockId)) &&
              (!alias || !/[\n\r|\][\\]/.test(alias));

            if (canUseWikilink) {
              preserve('ref');
              if (alias) preserve('alias');
              if (blockId) preserve('blockId');
              if (embed) preserve('embed');
              if (heading) preserve('heading');
              return {
                ...(alias ? { alias } : {}),
                ...(blockId ? { blockId } : {}),
                ...(embed ? { embed: true } : {}),
                ...(heading ? { heading } : {}),
                target: ref,
                type: 'wikilink',
              };
            }

            preserve('ref');
            const params: string[] = [];
            if (root) {
              preserve('root');
              params.push(`root=${encodeReferenceComponent(root)}`);
            }
            if (revision) {
              preserve('revision');
              params.push(`rev=${encodeReferenceComponent(revision)}`);
            }
            if (heading) {
              preserve('heading');
              params.push(`heading=${encodeReferenceComponent(heading)}`);
            }
            if (embed) {
              preserve('embed');
              params.push('embed=1');
            }
            if (alias) {
              preserve('alias');
              params.push('alias=1');
              if (label) {
                preserve('label');
                params.push(`label=${encodeReferenceComponent(label)}`);
              }
            } else if (label) {
              preserve('label');
              if (label === ref) {
                params.push(`label=${encodeReferenceComponent(label)}`);
              }
            }
            let title: string | undefined;
            if (quote) {
              preserve('quote');
              const normalized = normalizeReferenceQuote(quote);
              if (normalized.includes('\n')) {
                params.push(`quote=${encodeReferenceComponent(normalized)}`);
              } else title = normalized;
            }
            const encodedRef = encodeReferenceComponent(ref);
            const query = params.length > 0 ? `?${params.join('&')}` : '';
            const fragment = blockId
              ? `#${encodeReferenceComponent(blockId)}`
              : '';
            if (blockId) preserve('blockId');
            const text = alias ?? label ?? ref;
            const children = encodePhrasing([{ ...leaf, text }]);
            const url = `${REFERENCE_URL_PREFIX}${encodedRef}${query}${fragment}`;
            return {
              children,
              ...(title !== undefined ? { title } : {}),
              type: 'link',
              url,
            };
          },
          node: 'link',
          priority: 11,
        },
        {
          decode: ({ marks, node }: MarkdownDecodeContext<MdWikilink>) => {
            if (!isValidReferenceString(node.target)) return undefined;
            return {
              ...(isValidReferenceString(node.alias)
                ? { alias: node.alias }
                : {}),
              ...(isValidReferenceString(node.blockId)
                ? { blockId: node.blockId }
                : {}),
              children: [{ ...marks, text: '' }],
              ...(node.embed ? { embed: true } : {}),
              ...(isValidReferenceString(node.heading)
                ? { heading: node.heading }
                : {}),
              ref: node.target,
              type,
            };
          },
          node: 'wikilink',
          priority: 11,
        },
      ]
    );
  }
};
