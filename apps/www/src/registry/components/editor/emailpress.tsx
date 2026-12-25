'use client';

import {
  Code2Icon,
  Columns2Icon,
  CopyIcon,
  ExternalLinkIcon,
  EyeIcon,
  FileTextIcon,
  GlobeIcon,
  LockIcon,
  MailIcon,
  MoonIcon,
  SmartphoneIcon,
} from 'lucide-react';
import type { EditorDocumentValue, ElementNode, NodeTarget } from 'platejs';
import {
  nodesGet,
  nodesInsert,
  nodesSet,
  nodesUnset,
  selectionGet,
  valueGet,
  provide,
  editOnlyFacet,
  injectFacet,
  slotFacet,
} from 'platejs';
import { isComposingKeyEvent } from 'platejs/dom';
import {
  type BentoCardStyle,
  type BentoCardSurface,
  type EmailPressAudience,
  type EmailPressAudienceChannels,
  GMAIL_CLIP_LIMIT_BYTES,
  isBentoCardStyle,
  isEmailPressAudience,
  sanitizeCssColor,
  sanitizeEmailUrl,
} from 'platejs/emailpress';
import {
  type EditorElementProps,
  EditorElement,
  useEditor,
  useEditorReadOnly,
  useForeignSurface,
  withReactExtensions,
  nodeView,
} from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { cn } from '@/lib/utils';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/registry/components/editor/dropdown-menu';
import { ToolbarButton } from '@/registry/components/editor/toolbar';

import {
  BaseBentoCardPlugin,
  BaseCtaButtonPlugin,
  BaseEmailPressAudiencePlugin,
  BasePaywallPlugin,
  PAYWALL_TYPE,
  compileAcceptedEmailPressIssue,
  createCtaButtonNode,
  createPaywallNode,
} from './emailpress-plugin';

const SURFACE_EDITOR_CLASSES: Record<BentoCardSurface, string> = {
  accent:
    'rounded-xl border border-blue-200 bg-blue-50 p-3 dark:border-blue-800 dark:bg-blue-950/40',
  dark: 'rounded-xl border border-slate-800 bg-slate-900 p-3 text-slate-50',
  default: 'rounded-xl border border-border bg-background p-3',
  outline: 'rounded-xl border border-dashed border-border p-3',
  subtle: 'rounded-xl border border-border/80 bg-muted/40 p-3',
};

function formatAudienceLabel(audience: EmailPressAudience): string {
  const parts: string[] = [];
  if (audience.channels === 'web') parts.push('Web only');
  else if (audience.channels === 'email') parts.push('Email only');
  if (audience.minTier && audience.minTier !== 'public') {
    parts.push(`${audience.minTier}+`);
  }
  return parts.join(' · ') || 'All channels';
}

const AUDIENCE_EXCLUDED_TYPES = new Set([
  'column',
  'paywall',
  'summary',
  'tableCell',
  'tableHeaderCell',
  'tableRow',
]);

export const EmailPressAudiencePlugin = withReactExtensions(
  BaseEmailPressAudiencePlugin,
  () => [
    provide(editOnlyFacet, {
      key: BaseEmailPressAudiencePlugin.key,
      policy: { inject: true },
    }),
    provide(injectFacet, {
      inject: {
        isBlock: true,
        nodeProps: {
          nodeKey: 'audience',
          transformProps: ({
            element,
            nodeValue,
          }: {
            element?: { type: string };
            nodeValue?: unknown;
          }) => {
            if (
              !element ||
              AUDIENCE_EXCLUDED_TYPES.has(element.type) ||
              !isEmailPressAudience(nodeValue)
            ) {
              return {};
            }

            const label = formatAudienceLabel(nodeValue);
            const isPaid = nodeValue.minTier && nodeValue.minTier !== 'public';

            return {
              'aria-label': `Audience: ${label}`,
              className: cn(
                'my-3 rounded-r-md py-1.5 pr-2.5 pl-2.5 before:mb-0.5 before:block before:text-[10px] before:font-semibold before:tracking-wider before:uppercase before:select-none before:content-[attr(data-audience-label)]',
                isPaid
                  ? 'border-l-2 border-amber-500/70 bg-amber-500/5 before:text-amber-700 dark:before:text-amber-300'
                  : nodeValue.channels === 'email'
                    ? 'border-l-2 border-blue-500/70 bg-blue-500/5 before:text-blue-700 dark:before:text-blue-300'
                    : 'border-l-2 border-emerald-500/70 bg-emerald-500/5 before:text-emerald-700 dark:before:text-emerald-300'
              ),
              'data-audience-label': label,
            };
          },
        },
      },
      pluginKey: BaseEmailPressAudiencePlugin.key,
    }),
  ]
);

function BentoCardBadge({
  accent,
  badge,
  element,
  surface,
}: {
  accent: string | null;
  badge: string;
  element: NodeTarget;
  surface: BentoCardSurface;
}) {
  const { attach, surfaceProps } = useForeignSurface({
    at: element,
    exitOnEscape: false,
  });

  return (
    <div {...surfaceProps} ref={attach} className="mb-1.5">
      <span
        className={cn(
          'inline-block whitespace-nowrap rounded-full px-2 py-0.5 text-[10px] font-semibold tracking-wider uppercase',
          surface === 'accent' ? 'bg-blue-600 text-white' : 'bg-foreground/10'
        )}
        style={
          accent ? { backgroundColor: accent, color: '#ffffff' } : undefined
        }
      >
        {badge}
      </span>
    </div>
  );
}

export const BentoCardPlugin = withReactExtensions(BaseBentoCardPlugin, () => [
  provide(slotFacet, {
    component: ({ element }: { readonly element: ElementNode }) => {
      const raw = (element as Record<string, unknown>).bentoCard;
      if (!isBentoCardStyle(raw)) return undefined;
      const surface = raw.surface ?? 'default';
      const accent = sanitizeCssColor(raw.accentColor);
      return function BentoCardChildren({
        children,
      }: {
        readonly children?: React.ReactNode;
      }) {
        return (
          <div
            className={cn(
              'h-full [&_h1]:mt-2! [&_h2]:mt-2! [&_h3]:mt-2! [&_h4]:mt-2!',
              SURFACE_EDITOR_CLASSES[surface]
            )}
            data-slot="bento-card"
            style={accent ? { borderColor: accent } : undefined}
          >
            {raw.badge ? (
              <BentoCardBadge
                accent={accent}
                badge={raw.badge}
                element={element}
                surface={surface}
              />
            ) : null}
            {children}
          </div>
        );
      };
    },
    name: 'wrapNodeChildren',
    pluginKey: BaseBentoCardPlugin.key,
  }),
]);

function PaywallElement(props: EditorElementProps<typeof BasePaywallPlugin>) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [editing, setEditing] = React.useState(false);
  const { body, ctaLabel, ctaUrl, heading, minTier } = props.element;
  const {
    attach: attachSurface,
    exit: exitSurface,
    surfaceProps,
  } = useForeignSurface({
    at: props.element,
    exitOnEscape: readOnly ? false : 'block',
    onExit: () => {
      if (editing) {
        setEditing(false);
      }
      return false;
    },
    onFocusChange: (focused) => {
      if (!focused) setEditing(false);
    },
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });

  const updateField = (patch: Record<string, string>) => {
    if (readOnly) return;
    const entry = nodesGet(editor, props.element);
    if (!entry) return;
    editor.update((tx) => {
      nodesSet(tx, patch, { at: entry[1] });
    });
  };

  const handleInputKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>
  ) => {
    if (isComposingKeyEvent(e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setEditing(false);
      exitSurface('block');
    }
  };

  const activeTier = minTier || 'paid';
  const fieldId = React.useId();

  return (
    <EditorElement {...props} className="group/selected my-5">
      <div
        {...surfaceProps}
        ref={attachSurface}
        className="rounded-xl border border-dashed border-amber-500/60 bg-amber-500/5 px-5 py-4 transition-colors group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-amber-500/40"
        data-slot="paywall-divider"
      >
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2 text-xs font-medium tracking-wider text-amber-700 uppercase dark:text-amber-300">
            <LockIcon className="size-3.5" />
            <span>Paywall break · {minTier || 'paid'}+ subscribers below</span>
          </div>
          {!readOnly ? (
            <Button
              onClick={() => setEditing((v) => !v)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {editing ? 'Done' : 'Edit CTA'}
            </Button>
          ) : null}
        </div>

        <div className="mt-2 text-center">
          <div className="text-sm font-semibold text-foreground">
            {heading || 'Paid subscribers only'}
          </div>
          <p className="mt-0.5 text-xs text-muted-foreground">
            {body ||
              'Upgrade your subscription to read the rest of this issue.'}
          </p>
        </div>

        {editing && !readOnly ? (
          <div className="mt-3 grid gap-3 border-t border-border/60 pt-3 sm:grid-cols-2">
            <div className="grid gap-1">
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={`${fieldId}-heading`}
              >
                Headline
              </label>
              <Input
                aria-label="Paywall heading"
                className="bg-background"
                id={`${fieldId}-heading`}
                onChange={(e) => updateField({ heading: e.target.value })}
                onKeyDown={handleInputKeyDown}
                placeholder="Paywall heading"
                value={heading ?? ''}
              />
            </div>
            <div className="grid gap-1">
              <span className="text-xs font-medium text-muted-foreground">
                Required tier
              </span>
              <div
                aria-label="Required tier"
                className="inline-flex h-9 w-full items-center rounded-md bg-muted p-0.5"
                role="group"
              >
                {(['public', 'free', 'paid'] as const).map((t) => (
                  <Button
                    aria-pressed={activeTier === t}
                    className={cn(
                      'h-8 flex-1 text-xs capitalize',
                      activeTier === t ? SEGMENT_ACTIVE : SEGMENT_IDLE
                    )}
                    key={t}
                    onClick={() => updateField({ minTier: t })}
                    size="sm"
                    type="button"
                    variant="ghost"
                  >
                    {t}
                  </Button>
                ))}
              </div>
            </div>
            <div className="grid gap-1 sm:col-span-2">
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={`${fieldId}-body`}
              >
                Description
              </label>
              <textarea
                aria-label="Paywall body"
                className="w-full resize-none rounded-md border border-input bg-background px-3 py-2 text-sm leading-snug text-foreground shadow-xs outline-none placeholder:text-muted-foreground focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50"
                id={`${fieldId}-body`}
                onChange={(e) => updateField({ body: e.target.value })}
                onKeyDown={handleInputKeyDown}
                placeholder="Upgrade prompt copy"
                rows={2}
                value={body ?? ''}
              />
            </div>
            <div className="grid gap-1">
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={`${fieldId}-cta-label`}
              >
                Button label
              </label>
              <Input
                aria-label="CTA button label"
                className="bg-background"
                id={`${fieldId}-cta-label`}
                onChange={(e) => updateField({ ctaLabel: e.target.value })}
                onKeyDown={handleInputKeyDown}
                placeholder="Upgrade to Paid"
                value={ctaLabel ?? ''}
              />
            </div>
            <div className="grid gap-1">
              <label
                className="text-xs font-medium text-muted-foreground"
                htmlFor={`${fieldId}-cta-url`}
              >
                Button URL
              </label>
              <Input
                aria-label="CTA button URL"
                className="bg-background"
                id={`${fieldId}-cta-url`}
                onChange={(e) => updateField({ ctaUrl: e.target.value })}
                onKeyDown={handleInputKeyDown}
                placeholder="https://..."
                value={ctaUrl ?? ''}
              />
            </div>
          </div>
        ) : null}
      </div>
      {props.children}
    </EditorElement>
  );
}

function CtaButtonElement(
  props: EditorElementProps<typeof BaseCtaButtonPlugin>
) {
  const editor = useEditor();
  const readOnly = useEditorReadOnly();
  const [editing, setEditing] = React.useState(false);
  const { align, label, url, variant } = props.element;
  const {
    attach: attachSurface,
    exit: exitSurface,
    surfaceProps,
  } = useForeignSurface({
    at: props.element,
    exitOnEscape: readOnly ? false : 'block',
    onExit: () => {
      if (editing) {
        setEditing(false);
      }
      return false;
    },
    onFocusChange: (focused) => {
      if (!focused) setEditing(false);
    },
    undo: readOnly ? undefined : { focusPolicy: 'preserve', mode: 'host' },
  });

  const updateField = (patch: Record<string, string>) => {
    if (readOnly) return;
    const entry = nodesGet(editor, props.element);
    if (!entry) return;
    editor.update((tx) => {
      nodesSet(tx, patch, { at: entry[1] });
    });
  };

  const alignClass =
    align === 'left'
      ? 'justify-start'
      : align === 'right'
        ? 'justify-end'
        : 'justify-center';
  const safeHref = sanitizeEmailUrl(url, {
    allowHttp: true,
    allowMailto: true,
  });

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (isComposingKeyEvent(e)) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      setEditing(false);
      exitSurface('block');
    }
  };

  return (
    <EditorElement {...props} className="group/selected my-4">
      <div
        {...surfaceProps}
        ref={attachSurface}
        className="rounded-lg p-1 transition-colors group-data-[editor-selected=true]/selected:ring-2 group-data-[editor-selected=true]/selected:ring-primary/30"
        data-slot="cta-button-block"
      >
        <div className={cn('flex items-center gap-2', alignClass)}>
          <button
            className={cn(
              'inline-flex items-center gap-2 rounded-lg px-5 py-2.5 font-semibold text-sm transition-opacity hover:opacity-90',
              variant === 'secondary' || variant === 'outline'
                ? 'border border-border bg-muted text-foreground'
                : 'bg-blue-600 text-white'
            )}
            onClick={() => {
              if (!readOnly) setEditing((v) => !v);
            }}
            type="button"
          >
            <span>{label || 'Continue reading'}</span>
          </button>
          {!safeHref ? (
            <span className="text-xs text-destructive">Invalid URL</span>
          ) : null}
        </div>
        {editing && !readOnly ? (
          <div className="mt-2.5 grid gap-2 rounded-lg border border-border bg-muted/30 p-3 sm:grid-cols-2">
            <Input
              aria-label="Button label"
              onChange={(e) => updateField({ label: e.target.value })}
              onKeyDown={handleInputKeyDown}
              placeholder="Button label"
              value={label ?? ''}
            />
            <Input
              aria-label="Button URL"
              onChange={(e) => updateField({ url: e.target.value })}
              onKeyDown={handleInputKeyDown}
              placeholder="https://..."
              value={url ?? ''}
            />
          </div>
        ) : null}
      </div>
      {props.children}
    </EditorElement>
  );
}

export const PaywallPlugin = withReactExtensions(BasePaywallPlugin, () => [
  nodeView({
    component: PaywallElement,
    hydrate: 'eager',
    type: BasePaywallPlugin.key,
  }),
]);

export const CtaButtonPlugin = withReactExtensions(BaseCtaButtonPlugin, () => [
  nodeView({
    component: CtaButtonElement,
    hydrate: 'eager',
    type: BaseCtaButtonPlugin.key,
  }),
]);

export const EmailPressKit = [
  EmailPressAudiencePlugin,
  BentoCardPlugin,
  PaywallPlugin,
  CtaButtonPlugin,
];

export function EmailPressToolbar() {
  const editor = useEditor();

  const insertBentoRow = (preset: '1-1' | '1-1-1' | '2-1') => {
    const columns =
      preset === '2-1'
        ? [
            {
              bentoCard: {
                badge: 'HIGHLIGHT',
                padding: 'md',
                radius: 'lg',
                surface: 'accent',
              } satisfies BentoCardStyle,
              children: [
                {
                  children: [{ text: 'Featured story' }],
                  level: 3,
                  type: 'heading',
                },
                {
                  children: [
                    {
                      text: 'Summarize the key insight for web and inbox readers.',
                    },
                  ],
                  type: 'paragraph',
                },
              ],
              type: 'column',
              width: 2,
            },
            {
              bentoCard: {
                badge: 'METRIC',
                padding: 'md',
                radius: 'lg',
                surface: 'subtle',
              } satisfies BentoCardStyle,
              children: [
                { children: [{ text: '99.4%' }], level: 2, type: 'heading' },
                {
                  children: [{ text: 'Inbox render fidelity' }],
                  type: 'paragraph',
                },
              ],
              type: 'column',
              width: 1,
            },
          ]
        : preset === '1-1-1'
          ? [1, 2, 3].map((idx) => ({
              bentoCard: {
                badge: `CARD ${idx}`,
                padding: 'sm',
                radius: 'lg',
                surface: 'subtle',
              } satisfies BentoCardStyle,
              children: [
                {
                  children: [{ text: `Point ${idx}` }],
                  type: 'paragraph',
                },
              ],
              type: 'column',
              width: 1,
            }))
          : [1, 2].map((idx) => ({
              bentoCard: {
                badge: idx === 1 ? 'WEB' : 'EMAIL',
                padding: 'md',
                radius: 'lg',
                surface: idx === 1 ? 'default' : 'subtle',
              } satisfies BentoCardStyle,
              children: [
                {
                  children: [{ text: `Card ${idx}` }],
                  type: 'paragraph',
                },
              ],
              type: 'column',
              width: 1,
            }));

    editor.update((tx) => {
      nodesInsert(tx, { children: columns, type: 'columnGroup' });
    });
  };

  const setSelectedAudience = (
    patch: { channels?: EmailPressAudienceChannels; minTier?: string } | null
  ) => {
    const selection = selectionGet(editor);
    if (!selection) return;
    const blockIndex = selection.anchor.path[0] ?? 0;
    const blockPath = [blockIndex];
    const currentBlock = valueGet(editor).children[blockIndex] as
      | { audience?: EmailPressAudience; type?: string }
      | undefined;
    if (currentBlock?.type === PAYWALL_TYPE) return;
    editor.update((tx) => {
      if (patch === null) {
        nodesUnset(tx, 'audience', { at: blockPath });
      } else {
        const merged: EmailPressAudience = {
          ...currentBlock?.audience,
          ...patch,
        };
        nodesSet(tx, { audience: merged }, { at: blockPath });
      }
    });
  };

  const insertPaywall = () => {
    editor.update((tx) => {
      nodesInsert(tx, createPaywallNode());
    });
  };

  const insertCta = () => {
    editor.update((tx) => {
      nodesInsert(tx, createCtaButtonNode());
    });
  };

  return (
    <div className="flex min-w-0 items-center gap-0.5 sm:gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger>
          <ToolbarButton className="px-1.5 sm:px-2" tooltip="Insert Bento Row">
            <Columns2Icon className="size-4" />
            <span className="ml-1 hidden text-xs sm:inline">Bento</span>
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Bento Grid Presets</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => insertBentoRow('2-1')}>
            2 : 1 Hero + Metric
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => insertBentoRow('1-1')}>
            1 : 1 Split Cards
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => insertBentoRow('1-1-1')}>
            1 : 1 : 1 Trio Row
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <ToolbarButton
        className="px-1.5 sm:px-2"
        onClick={insertCta}
        tooltip="Insert CTA Button"
      >
        <ExternalLinkIcon className="size-4" />
        <span className="ml-1 hidden text-xs sm:inline">CTA</span>
      </ToolbarButton>

      <ToolbarButton
        className="px-1.5 sm:px-2"
        onClick={insertPaywall}
        tooltip="Insert Paywall Break"
      >
        <LockIcon className="size-4" />
        <span className="ml-1 hidden text-xs sm:inline">Paywall</span>
      </ToolbarButton>

      <DropdownMenu>
        <DropdownMenuTrigger>
          <ToolbarButton
            className="px-1.5 sm:px-2"
            tooltip="Block Audience Visibility"
          >
            <EyeIcon className="size-4" />
            <span className="ml-1 hidden text-xs sm:inline">Audience</span>
          </ToolbarButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="start">
          <DropdownMenuLabel>Selected Block Visibility</DropdownMenuLabel>
          <DropdownMenuItem onClick={() => setSelectedAudience(null)}>
            All channels · Public
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setSelectedAudience({ channels: 'email' })}
          >
            Email only (hide on web & RSS)
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setSelectedAudience({ channels: 'web' })}
          >
            Web only (hide in inbox)
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem
            onClick={() => setSelectedAudience({ minTier: 'free' })}
          >
            Free subscribers & above
          </DropdownMenuItem>
          <DropdownMenuItem
            onClick={() => setSelectedAudience({ minTier: 'paid' })}
          >
            Paid subscribers only
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}

const PREVIEW_MODES: ReadonlyArray<{
  icon: React.ReactNode;
  label: string;
  mode:
    | 'email-dark'
    | 'email-desktop'
    | 'email-mobile'
    | 'html'
    | 'text'
    | 'web';
}> = [
  {
    icon: <MailIcon className="size-3.5" />,
    label: 'Email',
    mode: 'email-desktop',
  },
  {
    icon: <SmartphoneIcon className="size-3.5" />,
    label: 'Mobile',
    mode: 'email-mobile',
  },
  {
    icon: <MoonIcon className="size-3.5" />,
    label: 'Dark',
    mode: 'email-dark',
  },
  {
    icon: <GlobeIcon className="size-3.5" />,
    label: 'Web Page',
    mode: 'web',
  },
  {
    icon: <FileTextIcon className="size-3.5" />,
    label: 'Plain Text',
    mode: 'text',
  },
  { icon: <Code2Icon className="size-3.5" />, label: 'HTML', mode: 'html' },
];

type PreviewMode = (typeof PREVIEW_MODES)[number]['mode'];

const SEGMENT_ACTIVE =
  'bg-background text-foreground shadow-xs hover:bg-background dark:bg-input/50 dark:hover:bg-input/50';
const SEGMENT_IDLE = 'text-muted-foreground';

export function EmailPressPreviewPanel({
  canonicalUrl = 'https://dispatch.example/issues/42',
  className,
  document,
  footerAddress = 'Systems Notes Press · 42 Rue Royale, Brussels',
  onTierChange,
  publicationName,
  subject,
  tier: controlledTier,
  unsubscribeUrl = 'https://dispatch.example/unsubscribe?token=preview',
}: Readonly<{
  canonicalUrl?: string;
  className?: string;
  document: EditorDocumentValue;
  footerAddress?: string;
  onTierChange?: (tier: 'free' | 'paid' | 'public') => void;
  publicationName: string;
  subject: string;
  tier?: 'free' | 'paid' | 'public';
  unsubscribeUrl?: string;
}>) {
  const [internalTier, setInternalTier] = React.useState<
    'free' | 'paid' | 'public'
  >('free');
  const tier = controlledTier ?? internalTier;
  const setTier = onTierChange ?? setInternalTier;
  const [mode, setMode] = React.useState<PreviewMode>('email-desktop');
  const [copied, setCopied] = React.useState(false);

  const compiled = React.useMemo(
    () =>
      compileAcceptedEmailPressIssue(document, {
        canonicalUrl,
        footerAddress,
        publicationName,
        subject,
        tier,
        unsubscribeUrl,
      }),
    [
      canonicalUrl,
      document,
      footerAddress,
      publicationName,
      subject,
      tier,
      unsubscribeUrl,
    ]
  );

  const emailKb = (compiled.email.byteLength / 1024).toFixed(1);
  const clipPct = Math.min(
    100,
    Math.round((compiled.email.byteLength / GMAIL_CLIP_LIMIT_BYTES) * 100)
  );

  const iframeSrcDoc = React.useMemo(() => {
    if (mode === 'web') return compiled.web.html;
    if (mode === 'email-dark') {
      return compiled.email.html.replace(
        '<body ',
        '<body data-ogsb="1" data-ogsc="1" '
      );
    }
    return compiled.email.html;
  }, [compiled.email.html, compiled.web.html, mode]);

  const handleCopyHtml = async () => {
    try {
      await navigator.clipboard.writeText(
        mode === 'web' ? compiled.web.html : compiled.email.html
      );
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      // Clipboard unavailable in restricted context
    }
  };

  return (
    <div
      className={cn(
        'flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-border bg-card',
        className
      )}
      data-slot="emailpress-preview"
    >
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-2.5 py-2 sm:px-3">
        <div
          aria-label="Preview format"
          className="inline-flex max-w-full flex-nowrap overflow-x-auto rounded-lg bg-muted p-0.5"
          role="group"
        >
          {PREVIEW_MODES.map(({ icon, label, mode: value }) => (
            <Button
              aria-pressed={mode === value}
              className={cn(
                'h-7 shrink-0 px-2 text-xs',
                mode === value ? SEGMENT_ACTIVE : SEGMENT_IDLE
              )}
              key={value}
              onClick={() => setMode(value)}
              size="sm"
              type="button"
              variant="ghost"
            >
              {icon}
              {label}
            </Button>
          ))}
        </div>

        <div className="flex w-full items-center justify-between gap-1.5 sm:w-auto sm:justify-end sm:gap-2">
          <div
            className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted/60 px-2 py-1 text-xs sm:px-2.5"
            title="Gmail clips emails above 100 KB"
          >
            <div className="hidden h-1.5 w-10 overflow-hidden rounded-full bg-muted sm:block">
              <div
                className={cn(
                  'h-full rounded-full transition-[width]',
                  compiled.email.clippedByGmail
                    ? 'bg-destructive'
                    : 'bg-emerald-500'
                )}
                style={{ width: `${clipPct}%` }}
              />
            </div>
            <span className="font-medium text-foreground tabular-nums">
              {emailKb} KB
            </span>
            <span
              className={cn(
                'font-semibold',
                compiled.email.clippedByGmail
                  ? 'text-destructive'
                  : 'text-emerald-700 dark:text-emerald-300'
              )}
            >
              {compiled.email.clippedByGmail ? 'Clipped' : 'Safe'}
            </span>
          </div>

          <div
            aria-label="Subscriber tier preview"
            className="inline-flex shrink-0 rounded-lg bg-muted p-0.5"
            role="group"
          >
            {(['public', 'free', 'paid'] as const).map((t) => (
              <Button
                aria-pressed={tier === t}
                className={cn(
                  'h-7 px-2 text-xs capitalize',
                  tier === t ? SEGMENT_ACTIVE : SEGMENT_IDLE
                )}
                key={t}
                onClick={() => setTier(t)}
                size="sm"
                type="button"
                variant="ghost"
              >
                {t}
              </Button>
            ))}
          </div>

          <Button
            className="h-7 shrink-0 px-2 text-xs sm:px-2.5"
            onClick={handleCopyHtml}
            size="sm"
            type="button"
            variant="outline"
          >
            <CopyIcon />
            {copied ? (
              'Copied'
            ) : (
              <>
                Copy<span className="hidden sm:inline"> HTML</span>
              </>
            )}
          </Button>
        </div>
      </div>

      <div className="flex min-h-0 flex-1 flex-col bg-muted/40 p-2.5 sm:p-3 dark:bg-muted/20">
        {mode === 'text' ? (
          <pre className="min-h-[600px] flex-1 overflow-auto rounded-lg border border-border bg-background p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap">
            {compiled.email.text}
          </pre>
        ) : mode === 'html' ? (
          <pre className="min-h-[600px] flex-1 overflow-auto rounded-lg bg-slate-950 p-4 font-mono text-xs leading-relaxed whitespace-pre-wrap text-slate-100 ring-1 ring-border">
            {compiled.email.html}
          </pre>
        ) : (
          <div className="flex min-h-0 flex-1 flex-col items-center">
            <iframe
              className={cn(
                'min-h-[600px] flex-1 rounded-lg bg-white shadow-sm ring-1 ring-border transition-[width]',
                mode === 'email-mobile' ? 'w-[375px] max-w-full' : 'w-full'
              )}
              sandbox=""
              srcDoc={iframeSrcDoc}
              title={`EmailPress ${mode} preview (${tier})`}
            />
          </div>
        )}
      </div>
    </div>
  );
}
