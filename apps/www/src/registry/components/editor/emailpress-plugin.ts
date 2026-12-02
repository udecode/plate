import {
  type EditorDocumentValue,
  definePlugin,
  property,
  schema,
  target,
} from 'platejs';
import { projectAuthoredDocument } from 'platejs/authored';

import {
  type BentoCardStyle,
  type CompileEmailPressIssueOptions,
  type CompiledEmailPressIssue,
  type EmailPressAudience,
  type EmailPressDocument,
  compileEmailPressIssue,
  hasUnprojectedAuthoredMarks,
  isBentoCardStyle,
  isEmailPressAudience,
  sanitizeCssColor,
  sanitizeEmailUrl,
} from './emailpress-compiler';

export const EMAILPRESS_AUDIENCE_KEY = 'emailPressAudience' as const;
export const BENTO_CARD_KEY = 'bentoCard' as const;
export const PAYWALL_TYPE = 'paywall' as const;
export const CTA_BUTTON_TYPE = 'ctaButton' as const;

const HTML_AUDIENCE_ATTR = 'data-editor-html-audience';
const HTML_BENTO_CARD_ATTR = 'data-editor-html-bento-card';
const HTML_PAYWALL_ATTR = 'data-editor-html-paywall';
const HTML_CTA_BUTTON_ATTR = 'data-editor-html-cta-button';

const MEMBERS_ONLY_MD_RE = /^\s*<!--\s*members-only\s*-->\s*$/i;

/**
 * Server-safe copied plugin attaching per-block channel (`both` | `web` |
 * `email`) and subscriber-tier visibility (`minTier` / `tiers`) onto normal
 * block elements while excluding inline nodes and structural sub-blocks.
 */
export const BaseEmailPressAudiencePlugin = definePlugin(
  EMAILPRESS_AUDIENCE_KEY,
  {
    formats: ({ defineFormats }) =>
      defineFormats({
        docx: {
          dropped:
            'Newsletter channel and tier audience rules are evaluated before publication and are not written to .docx files.',
        },
        html: {
          decode: ({ element, preserve }) => {
            const raw = element.getAttribute(HTML_AUDIENCE_ATTR);
            if (!raw) return undefined;
            try {
              const parsed: unknown = JSON.parse(raw);
              if (!isEmailPressAudience(parsed)) return undefined;
              preserve(HTML_AUDIENCE_ATTR);
              return parsed;
            } catch {
              return undefined;
            }
          },
          encode: ({ value }) =>
            isEmailPressAudience(value)
              ? {
                  attributes: {
                    [HTML_AUDIENCE_ATTR]: JSON.stringify(value),
                  },
                }
              : null,
          match: [{ attributes: { [HTML_AUDIENCE_ATTR]: true } }],
        },
      }),
    schema: ({ targetElementTypes }) => ({
      properties: {
        audience: schema.elementProperty(
          property.json({
            validate: (value): value is EmailPressAudience =>
              isEmailPressAudience(value),
            validationVersion: 1,
          }),
          {
            copy: 'preserve',
            target:
              targetElementTypes.length > 0
                ? target.and(
                    target.not(target.group('inline')),
                    target.not(target.types(targetElementTypes))
                  )
                : target.not(target.group('inline')),
            typeChange: 'preserve-if-allowed',
          }
        ),
      },
    }),
    targetPlugins: [
      'column',
      'detailsSummary',
      'paywall',
      'tableCell',
      'tableHeaderCell',
      'tableRow',
    ],
  }
);

/**
 * Server-safe copied plugin attaching `bentoCard` surface, badge, padding,
 * radius, and accent color metadata strictly onto `column` and `callout`
 * blocks. Writes only its `data-editor-html-bento-card` attribute during HTML
 * serialization so `BaseColumnPlugin`'s inline flex style never collides.
 */
export const BaseBentoCardPlugin = definePlugin(BENTO_CARD_KEY, {
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        dropped:
          'Bento card surface styling applies to web and email publication and is not written to .docx files.',
      },
      html: {
        decode: ({ element, preserve }) => {
          const raw = element.getAttribute(HTML_BENTO_CARD_ATTR);
          if (!raw) return undefined;
          try {
            const parsed: unknown = JSON.parse(raw);
            if (!isBentoCardStyle(parsed)) return undefined;
            preserve(HTML_BENTO_CARD_ATTR);
            return parsed;
          } catch {
            return undefined;
          }
        },
        encode: ({ value }) =>
          isBentoCardStyle(value)
            ? {
                attributes: {
                  [HTML_BENTO_CARD_ATTR]: JSON.stringify(value),
                },
              }
            : null,
        match: [{ attributes: { [HTML_BENTO_CARD_ATTR]: true } }],
      },
    }),
  schema: ({ targetElementTypes }) => ({
    properties: {
      bentoCard: schema.elementProperty(
        property.json({
          validate: (value): value is BentoCardStyle => isBentoCardStyle(value),
          validationVersion: 1,
        }),
        {
          copy: 'preserve',
          target:
            targetElementTypes.length > 0
              ? target.types(targetElementTypes)
              : target.types(['column', 'callout']),
          typeChange: 'preserve-if-allowed',
        }
      ),
    },
  }),
  targetPlugins: ['column', 'callout'],
});

/**
 * Server-safe copied void block marking a subscriber-tier paywall boundary.
 * All subsequent document content is pruned for viewers below `minTier` before
 * web, email, or RSS compilation.
 */
export const BasePaywallPlugin = definePlugin(PAYWALL_TYPE, {
  formats: ({ defineFormats, schema: { type } }) =>
    defineFormats({
      docx: {
        encode: ({ node }) => ({
          children: [
            {
              bold: true,
              kind: 'text' as const,
              text: `[Paywall: ${node.minTier ?? 'paid'}] ${node.heading ?? 'Paid subscribers only'}`,
            },
          ],
          kind: 'paragraph' as const,
        }),
      },
      html: {
        decode: ({ element, preserve }) => {
          const raw = element.getAttribute(HTML_PAYWALL_ATTR);
          if (!raw) return undefined;
          try {
            const parsed: unknown = JSON.parse(raw);
            if (
              !parsed ||
              typeof parsed !== 'object' ||
              Array.isArray(parsed)
            ) {
              return undefined;
            }
            const record = parsed as Record<string, unknown>;
            preserve(HTML_PAYWALL_ATTR);
            return {
              body: typeof record.body === 'string' ? record.body : '',
              children: [{ text: '' }],
              ctaLabel:
                typeof record.ctaLabel === 'string' ? record.ctaLabel : '',
              ctaUrl: typeof record.ctaUrl === 'string' ? record.ctaUrl : '',
              heading: typeof record.heading === 'string' ? record.heading : '',
              minTier:
                typeof record.minTier === 'string' && record.minTier.length > 0
                  ? record.minTier
                  : 'paid',
            };
          } catch {
            return undefined;
          }
        },
        encode: ({ node, preserve }) => {
          preserve('minTier', 'heading', 'body', 'ctaLabel', 'ctaUrl');
          const payload = {
            body: node.body ?? '',
            ctaLabel: node.ctaLabel ?? '',
            ctaUrl: node.ctaUrl ?? '',
            heading: node.heading ?? '',
            minTier: node.minTier ?? 'paid',
          };
          return {
            attributes: {
              [HTML_PAYWALL_ATTR]: JSON.stringify(payload),
            },
            tag: 'hr',
          };
        },
        match: [{ attributes: { [HTML_PAYWALL_ATTR]: true }, tag: 'hr' }],
        priority: 10,
      },
      markdown: {
        decode: ({ node }) => {
          if (typeof node.value !== 'string') return undefined;
          if (!MEMBERS_ONLY_MD_RE.test(node.value)) return undefined;
          return {
            body: 'Upgrade your subscription to unlock the rest of this issue.',
            children: [{ text: '' }],
            ctaLabel: 'Upgrade subscription',
            ctaUrl: '',
            heading: 'Paid subscribers only',
            minTier: 'paid',
            type,
          };
        },
        encode: ({ preserve }) => {
          preserve('minTier', 'heading', 'body', 'ctaLabel', 'ctaUrl');
          return {
            type: 'html',
            value: '<!--members-only-->',
          };
        },
        node: 'html',
        priority: 10,
      },
      plainText: {
        encode: ({ node }) => `--- Paywall (${node.minTier ?? 'paid'}) ---`,
      },
    }),
  schema: {
    element: {
      properties: {
        body: property.string({ default: '' }),
        ctaLabel: property.string({ default: '' }),
        ctaUrl: property.string({ default: '' }),
        heading: property.string({ default: '' }),
        minTier: property.string({ default: 'paid' }),
      },
      void: 'block',
    },
  },
});

/**
 * Server-safe copied void block for newsletter & web call-to-action buttons
 * compiling to MSO-safe hair-space table buttons in email HTML.
 */
export const BaseCtaButtonPlugin = definePlugin(CTA_BUTTON_TYPE, {
  formats: ({ defineFormats }) =>
    defineFormats({
      docx: {
        encode: ({ node }) => ({
          children: [
            {
              bold: true,
              kind: 'text' as const,
              text: node.url
                ? `${node.label || 'Read more'} (${node.url})`
                : node.label || 'Read more',
            },
          ],
          kind: 'paragraph' as const,
        }),
      },
      html: {
        decode: ({ element, preserve }) => {
          const raw = element.getAttribute(HTML_CTA_BUTTON_ATTR);
          if (!raw) return undefined;
          try {
            const parsed: unknown = JSON.parse(raw);
            if (
              !parsed ||
              typeof parsed !== 'object' ||
              Array.isArray(parsed)
            ) {
              return undefined;
            }
            const record = parsed as Record<string, unknown>;
            const safeUrl = sanitizeEmailUrl(record.url, {
              allowHttp: true,
              allowMailto: true,
            });
            preserve(HTML_CTA_BUTTON_ATTR);
            return {
              align:
                record.align === 'left' ||
                record.align === 'right' ||
                record.align === 'center'
                  ? record.align
                  : 'center',
              backgroundColor: sanitizeCssColor(record.backgroundColor) ?? '',
              children: [{ text: '' }],
              label: typeof record.label === 'string' ? record.label : '',
              textColor: sanitizeCssColor(record.textColor) ?? '',
              url: safeUrl ?? '',
              variant:
                record.variant === 'secondary' || record.variant === 'outline'
                  ? record.variant
                  : 'primary',
            };
          } catch {
            return undefined;
          }
        },
        encode: ({ content, node, preserve }) => {
          preserve(
            'label',
            'url',
            'align',
            'variant',
            'backgroundColor',
            'textColor'
          );
          const safeUrl = sanitizeEmailUrl(node.url, {
            allowHttp: true,
            allowMailto: true,
          });
          const payload = {
            align: node.align ?? 'center',
            backgroundColor: node.backgroundColor ?? '',
            label: node.label ?? '',
            textColor: node.textColor ?? '',
            url: safeUrl ?? '',
            variant: node.variant ?? 'primary',
          };
          return {
            attributes: {
              [HTML_CTA_BUTTON_ATTR]: JSON.stringify(payload),
            },
            children: [
              {
                attributes: safeUrl ? { href: safeUrl } : {},
                children: [{ text: node.label || 'Read more' }],
                tag: 'a',
              },
              content,
            ],
            tag: 'div',
          };
        },
        match: [{ attributes: { [HTML_CTA_BUTTON_ATTR]: true }, tag: 'div' }],
        priority: 10,
      },
      markdown: {
        encode: ({ node, preserve }) => {
          preserve(
            'label',
            'url',
            'align',
            'variant',
            'backgroundColor',
            'textColor'
          );
          const safeUrl = sanitizeEmailUrl(node.url, {
            allowHttp: true,
            allowMailto: true,
          });
          const label = node.label || 'Read more';
          return {
            children: safeUrl
              ? [
                  {
                    children: [{ type: 'text', value: label }],
                    type: 'link',
                    url: safeUrl,
                  },
                ]
              : [{ type: 'text', value: label }],
            type: 'paragraph',
          };
        },
      },
      plainText: {
        encode: ({ node }) =>
          node.url
            ? `${node.label || 'Read more'}: ${node.url}`
            : node.label || 'Read more',
      },
    }),
  schema: {
    element: {
      properties: {
        align: property.string({ default: 'center' }),
        backgroundColor: property.string({ default: '' }),
        label: property.string({ default: 'Continue reading' }),
        textColor: property.string({ default: '' }),
        url: property.string({ default: '' }),
        variant: property.string({ default: 'primary' }),
      },
      void: 'block',
    },
  },
});

export const BaseEmailPressPlugins = [
  BaseEmailPressAudiencePlugin,
  BaseBentoCardPlugin,
  BasePaywallPlugin,
  BaseCtaButtonPlugin,
] as const;

export function createPaywallNode(
  options?: Readonly<{
    body?: string;
    ctaLabel?: string;
    ctaUrl?: string;
    heading?: string;
    minTier?: string;
  }>
) {
  return {
    body:
      options?.body ??
      'Upgrade your subscription to read the full teardown and benchmarks.',
    children: [{ text: '' }],
    ctaLabel: options?.ctaLabel ?? 'Upgrade to Paid',
    ctaUrl: options?.ctaUrl ?? 'https://platejs.org/pricing',
    heading: options?.heading ?? 'Paid subscribers only',
    minTier: options?.minTier ?? 'paid',
    type: PAYWALL_TYPE,
  };
}

export function createCtaButtonNode(
  options?: Readonly<{
    align?: 'center' | 'left' | 'right';
    backgroundColor?: string;
    label?: string;
    textColor?: string;
    url?: string;
    variant?: 'outline' | 'primary' | 'secondary';
  }>
) {
  return {
    align: options?.align ?? 'center',
    backgroundColor: options?.backgroundColor ?? '',
    children: [{ text: '' }],
    label: options?.label ?? 'Read the full issue',
    textColor: options?.textColor ?? '',
    url: options?.url ?? 'https://platejs.org',
    variant: options?.variant ?? 'primary',
    type: CTA_BUTTON_TYPE,
  };
}

/**
 * Projects accepted authored content through Plate's real `projectAuthoredDocument`
 * before delegating to the zero-import EmailPress dual-target compiler.
 */
export function compileAcceptedEmailPressIssue(
  document: EditorDocumentValue,
  options?: CompileEmailPressIssueOptions
): CompiledEmailPressIssue {
  let baseDoc: EmailPressDocument = document;
  if (hasUnprojectedAuthoredMarks(document)) {
    const projected = projectAuthoredDocument(document, {
      projection: 'accepted',
    });
    if (!projected.ok) {
      throw new Error(
        `Failed to project accepted document for EmailPress publication: ${projected.reason ?? 'unknown error'}`
      );
    }
    baseDoc = projected.document;
  }
  return compileEmailPressIssue(baseDoc, options);
}
