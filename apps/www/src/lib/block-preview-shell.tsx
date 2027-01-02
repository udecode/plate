import type { Metadata } from 'next';
import * as React from 'react';

import { BLOCKS, FEATURED_SLUGS } from '@/app/(app)/blocks/blocks-catalog';
import { SiteHeader } from '@/components/site-header';
import { siteConfig } from '@/config/site';
import {
  BlockPreviewBar,
  type BlockPreviewBarProps,
} from '@/lib/block-preview-bar';
import { createOgImageUrl } from '@/lib/og-signature';
import { getRegistryInstallCommand } from '@/lib/registry-install';
import { getRegistryDefinition } from '@/lib/rehype-utils';
import { getRetiredDemoAlias } from '@/lib/retired-demo-aliases';
import { cn } from '@/lib/utils';
import { getAppPreviewMetadata, isAppPreview } from '@/previews/manifest';

const BLOCK_TITLE_TOKENS: Record<string, string> = {
  ai: 'AI',
  api: 'API',
  codemirror: 'CodeMirror',
  csv: 'CSV',
  dnd: 'DnD',
  docx: 'DOCX',
  gpt: 'GPT',
  html: 'HTML',
  mdx: 'MDX',
  pdf: 'PDF',
  pengpt: 'PenGPT',
  rtl: 'RTL',
  sql: 'SQL',
  svg: 'SVG',
  ui: 'UI',
  url: 'URL',
};

const BLOCK_OG_DESCRIPTIONS: Readonly<Record<string, string>> = {
  'agent-skills-tasks-demo':
    'Author reusable agent skills, tracked-change tasks, and thread forks.',
  'agent-starter-demo':
    'Agent workspace with prompt editor and live Docs, Board, Ink, and Table artifacts.',
  'approvals-demo':
    'Section sign-off locks with automatic re-approval when edited.',
  'blackout-redaction-demo':
    'Drag a blackout marker to redact an offer letter and export a zero-leak copy.',
  'board-demo':
    'Visual whiteboard with sticky notes, shapes, bound arrows, and pen strokes.',
  'board-fairies-demo':
    'Drop agent cursors onto a board to cluster sticky notes and draft a summary.',
  'book-demo':
    'Edit all 61 chapters of Pride and Prejudice in one live paginated book.',
  'branch-review-inbox-demo':
    'PR-style branch review inbox for docs and agents with metric diffs.',
  'citations-demo':
    'Academic and diligence citations with LaTeX, BibTeX, and a numeric claim verifier.',
  'context-chips-demo':
    'AI composer with @ context chips, $ skills, Tab slots, and a Cmd+K bar.',
  'cursor-chat-demo':
    'Live caret speech bubbles and cursor emote bursts in a shared doc and board.',
  'deck-demo':
    'Edit 16:9 slides inline with themes, speaker notes, Ink sketching, and AI layout fixes.',
  'deep-research-demo':
    'Draft a cited research brief where every [1] pill opens its verified quote.',
  'doc-audio-demo':
    'Synced read-aloud highlighting, 2-speaker audio overviews, and live voice dictation.',
  'doc-canvas-morph-demo':
    'Morph a spec into a live board, rearrange cards, and fold changes back as tracked diffs.',
  'doc-share-demo':
    'Role-based sharing with suggest-only locks, guest links, versions, and two-doc compare.',
  'document-tabs-demo':
    'Google Docs-style multi-tab paged and pageless documents.',
  'docx-demo':
    'Review Word .docx redlines with tracked changes, comments, and lossless export.',
  'editable-ai-reply-demo':
    'Edit an AI reply as Markdown to add a live switch on a teammate pane and lock the revision.',
  'editor-ai':
    'Full MIT AI document editor with slash commands, toolbars, comments, and suggestions.',
  'editor-basic':
    'Lightweight MIT rich-text editor field for forms, settings, and CMS content.',
  'editor-comment':
    'Compact MIT comment composer with @mentions, emoji picker, and inline attachments.',
  'editor-markdown':
    'Lossless CommonMark and GFM Markdown editor with live rich formatting.',
  'editor-paged':
    'Paginated Letter and A4 document editor with ruler, headers, footers, and export.',
  'editor-prompt':
    'MIT AI chat and agent prompt composer with @ context mentions and slash commands.',
  'emailpress-demo':
    'Write once and preview as inbox email, dark mode, web page, or plain text.',
  'field-demo':
    'Role-scoped fillable contract and form fields with validation and submission.',
  'gitsync-demo':
    'Two-way Git and PR docs-as-code sync with span-level diffs and secrets/link checks.',
  'guardrails-demo':
    'Linting, compliance guardrails, AI-slop Unslop linter, DLP, and Sentence Lens.',
  'ink-gestures-demo':
    'Copyedit with a pen: scratch out words, slice paragraphs, and circle to rewrite.',
  'ink-steer-chat-demo':
    'Mark up an AI response in red ink and tap Steer for scoped tracked diffs.',
  'live-explainer-demo':
    'Data-bound explainers, charts, KaTeX math, and Mermaid diagrams synced with Board.',
  'live-markdown-demo':
    'Plain-text Markdown that reveals syntax at your cursor, with Live, Source, and Read modes.',
  'local-sync-demo':
    'Offline causal oplogs with three-way merge and WebCrypto E2EE key rotation.',
  'magic-ink-demo':
    'Draw violet ink over a draft and press Play to compile tables, callouts, and rewrites.',
  'mcp-app-artifact-demo':
    'Sandboxed MCP Apps widget inside chat with scoped chips and security shield.',
  'merge-demo':
    'Visual three-way document merge with conflict resolution cards.',
  'pagination-demo':
    'Paged document with section headers, footers, watermarks, and a Pageless toggle.',
  'pengpt-demo':
    'Ask a field journal a question and watch the answer handwrite onto a ruled sheet.',
  'pins-demo':
    'Reading highlights, saved quotes, and edit-surviving AI review citations.',
  'playbook-demo':
    'Review a counterparty redline against a versioned clause playbook.',
  'procedure-demo':
    'Executable runbooks with stop-line gates and required inline fields.',
  'records-demo':
    'Calculated ledger and database workbook with formulas, AI Autofill, and CSV/XLSX.',
  'scrubbable-formatting-demo':
    'Press and drag B, I, U, or Align to scrub weight, slant, and spacing with one-step undo.',
  'smart-chip-demo':
    'Live GitHub, Linear, HubSpot, and Salesforce chips with guarded write-back.',
  'spaceink-demo':
    'Part live prose with handwritten note pockets that reflow and fold into a margin rail.',
  'sql-notebook-demo':
    'Query 50,000 CSV or Parquet rows with local DuckDB SQL inside a live Markdown notebook.',
  'supertags-demo':
    'Tana-style supertags and typed schemas synced to a multi-doc table.',
  'synced-block-demo':
    'Share one live launch gate, vote, and tracker across two documents.',
  'template-demo':
    'AI intake-to-contract template with field confidence bars and mail merge.',
  'timeline-demo':
    'Play or scrub a spotlight tour anchored to live text, buttons, and blocks.',
  'vault-bridge-workbench-demo':
    'Edit a Markdown vault beside raw .md files with CloudSafe privacy and BM25 search.',
  'voice-suggestions-demo':
    'Turn spoken feedback into anchored tracked suggestions with synced transcripts.',
  'writing-replay-demo':
    'Scrub a signed authorship timeline separating typed prose, pastes, and AI blocks.',
};

const BLOCKS_BY_SLUG = new Map(BLOCKS.map((block) => [block.slug, block]));

function formatBlockTitle(name: string): string {
  const baseName =
    name.endsWith('-demo') && name !== 'demo'
      ? name.slice(0, -'-demo'.length)
      : name;

  return baseName
    .split('-')
    .filter(Boolean)
    .map((part) => {
      const lower = part.toLowerCase();

      return (
        BLOCK_TITLE_TOKENS[lower] ??
        `${lower[0].toUpperCase()}${lower.slice(1)}`
      );
    })
    .join(' ');
}

function condenseOgDescription(raw: string, maxChars = 105): string {
  const normalized = raw.trim().replaceAll(/\s+/g, ' ');

  if (normalized.length <= maxChars) return normalized;

  const firstSentenceEnd = normalized.indexOf('. ');

  if (firstSentenceEnd !== -1 && firstSentenceEnd + 1 <= maxChars) {
    return normalized.slice(0, firstSentenceEnd + 1);
  }

  const slice = normalized.slice(0, maxChars - 1);
  const lastSpace = slice.lastIndexOf(' ');
  const cutoff =
    lastSpace >= Math.floor(maxChars * 0.6) ? lastSpace : maxChars - 1;

  return `${slice.slice(0, cutoff).replace(/[\s,.;:-]+$/, '')}…`;
}

export function getBlockPreviewMetadata(
  name: string,
  options?: { includeOgImage?: boolean }
): Metadata {
  const resolvedName = getRetiredDemoAlias(name)?.target ?? name;
  const catalogBlock = BLOCKS_BY_SLUG.get(resolvedName);
  const item = getRegistryDefinition(resolvedName);
  const preview = item ? undefined : getAppPreviewMetadata(resolvedName);

  if (!catalogBlock && !item && !preview) {
    return {};
  }

  const title =
    catalogBlock?.title ??
    ((item?.title ?? preview?.title)?.trim() ||
      formatBlockTitle(item?.name ?? preview?.name ?? resolvedName));
  const rawDescription =
    BLOCK_OG_DESCRIPTIONS[resolvedName] ??
    catalogBlock?.description ??
    (item?.description ?? preview?.description)?.trim() ??
    getRegistryInstallCommand(item?.name ?? resolvedName);
  const description = condenseOgDescription(rawDescription);
  const includeOgImage = options?.includeOgImage ?? true;
  const ogImageUrl = includeOgImage
    ? createOgImageUrl(title, description)
    : undefined;

  return {
    alternates: { canonical: `${siteConfig.url}/blocks/${resolvedName}` },
    description,
    openGraph: {
      description,
      ...(ogImageUrl
        ? {
            images: [
              {
                alt: title,
                height: 628,
                url: ogImageUrl,
                width: 1200,
              },
            ],
          }
        : {}),
      title,
      type: 'website',
    },
    title,
    twitter: {
      card: 'summary_large_image',
      description,
      ...(ogImageUrl ? { images: [ogImageUrl] } : {}),
      title,
    },
  };
}

function resolveNextDemo(slug: string): { slug: string; title: string } {
  const featuredIndex = FEATURED_SLUGS.indexOf(
    slug as (typeof FEATURED_SLUGS)[number]
  );

  if (featuredIndex !== -1) {
    const nextSlug =
      FEATURED_SLUGS[(featuredIndex + 1) % FEATURED_SLUGS.length];
    const nextBlock = BLOCKS_BY_SLUG.get(nextSlug);

    return {
      slug: nextSlug,
      title: nextBlock?.title ?? formatBlockTitle(nextSlug),
    };
  }

  const blockIndex = BLOCKS.findIndex((block) => block.slug === slug);

  if (blockIndex !== -1) {
    const nextBlock = BLOCKS[(blockIndex + 1) % BLOCKS.length];

    return { slug: nextBlock.slug, title: nextBlock.title };
  }

  const firstSlug = FEATURED_SLUGS[0];
  const firstBlock = BLOCKS_BY_SLUG.get(firstSlug);

  return {
    slug: firstSlug,
    title: firstBlock?.title ?? formatBlockTitle(firstSlug),
  };
}

function getBlockPreviewBarProps(name?: string): BlockPreviewBarProps | null {
  if (!name) return null;

  const resolvedName = getRetiredDemoAlias(name)?.target ?? name;
  const catalogBlock = BLOCKS_BY_SLUG.get(resolvedName);
  const item = getRegistryDefinition(resolvedName);
  const preview = item ? undefined : getAppPreviewMetadata(resolvedName);

  if (!catalogBlock && !item && !preview) return null;

  const title =
    catalogBlock?.title ??
    ((item?.title ?? preview?.title)?.trim() || formatBlockTitle(resolvedName));
  const tier =
    catalogBlock?.tier ?? (isAppPreview(resolvedName) ? 'Demo' : 'MIT');
  const docHref =
    catalogBlock?.docHref ?? item?.meta?.docs?.[0]?.route ?? '/docs';
  const hasSource = Boolean(item?.files?.length || preview?.files?.length);
  const canInstall =
    tier === 'MIT' &&
    Boolean(item) &&
    !isAppPreview(resolvedName) &&
    !catalogBlock?.proPack;

  return {
    canInstall,
    docHref,
    hasSource,
    nextDemo: resolveNextDemo(resolvedName),
    proPack: catalogBlock?.proPack,
    slug: resolvedName,
    tier,
    title,
  };
}

export function isEmbeddedPreviewSearchParams(
  resolved?: Record<string, string | string[] | undefined>
): boolean {
  const rawEmbed = resolved?.embed;
  const rawIframe = resolved?.iframe;
  const embed = Array.isArray(rawEmbed) ? rawEmbed[0] : rawEmbed;
  const iframe = Array.isArray(rawIframe) ? rawIframe[0] : rawIframe;

  return (
    embed === '1' || embed === 'true' || iframe === 'true' || iframe === '1'
  );
}

async function StandaloneShellContent({
  children,
  containerClassName,
  name,
  searchParams,
}: {
  children: React.ReactNode;
  containerClassName: string;
  name?: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
}) {
  const resolved = searchParams ? await searchParams : undefined;
  const barProps = getBlockPreviewBarProps(name);

  return (
    <>
      {!isEmbeddedPreviewSearchParams(resolved) && (
        <div
          className="shrink-0 border-b border-border/50 print:hidden"
          data-slot="block-preview-header"
        >
          <SiteHeader />
          {barProps && <BlockPreviewBar {...barProps} />}
        </div>
      )}
      <div
        data-block-preview=""
        className={cn(
          'themes-wrapper min-h-0 flex-1 overflow-y-auto bg-background **:data-block-hide:hidden print:h-auto! print:overflow-visible! print:[&>div]:h-auto!',
          containerClassName
        )}
      >
        {children}
      </div>
    </>
  );
}

export function BlockPreviewShell({
  children,
  containerClassName,
  name,
  searchParams,
  showSiteHeader = false,
}: {
  children: React.ReactNode;
  containerClassName?: string;
  name?: string;
  searchParams?: Promise<Record<string, string | string[] | undefined>>;
  showSiteHeader?: boolean;
}) {
  if (!showSiteHeader) {
    return (
      <div
        data-block-preview=""
        className={cn(
          'themes-wrapper bg-background **:data-block-hide:hidden print:h-auto! print:overflow-visible! print:[&>div]:h-auto!',
          containerClassName ?? 'h-dvh w-full [&>div]:h-full!'
        )}
      >
        <React.Suspense fallback={null}>{children}</React.Suspense>
      </div>
    );
  }

  const standaloneContainerClassName = containerClassName
    ? containerClassName
        .replace(/\bmin-h-dvh\b/gu, 'min-h-full')
        .replace(/\bh-dvh\b/gu, 'h-full')
    : 'h-full w-full [&>div]:h-full! [&>div.min-h-dvh]:h-auto! [&>div.min-h-dvh]:min-h-full!';

  return (
    <div className="flex h-dvh w-full flex-col overflow-hidden bg-background [--block-preview-height:100dvh] has-[[data-slot=block-preview-bar]]:[--block-preview-height:calc(100dvh_-_var(--header-height)_-_2.5rem_-_2px)] has-[[data-slot=block-preview-header]]:[--block-preview-height:calc(100dvh_-_var(--header-height)_-_1px)] print:block print:h-auto print:overflow-visible">
      <React.Suspense fallback={null}>
        <StandaloneShellContent
          containerClassName={standaloneContainerClassName}
          name={name}
          searchParams={searchParams}
        >
          {children}
        </StandaloneShellContent>
      </React.Suspense>
    </div>
  );
}
