export type TemplateAppId = 'agent' | 'paper' | 'space';

export type TemplateDemoInfo = Readonly<{
  darkImage: string;
  demoHref: string;
  embedOrigin: string;
  embedUrl: string;
  id: TemplateAppId;
  lightImage: string;
  name: string;
  shortName: string;
  windowTitle: string;
}>;

export const TEMPLATE_DEMOS: Record<TemplateAppId, TemplateDemoInfo> = {
  agent: {
    darkImage: '/images/templates/agent-dark.png',
    demoHref: 'https://agent.platejs.org',
    embedOrigin: 'https://agent.platejs.org',
    embedUrl: 'https://agent.platejs.org/?embed=1',
    id: 'agent',
    lightImage: '/images/templates/agent-light.png',
    name: 'Plate Agent',
    shortName: 'Plate Agent',
    windowTitle: 'agent.platejs.org',
  },
  paper: {
    darkImage: '/images/templates/paper-dark.png',
    demoHref: 'https://paper.platejs.org/templates/project-proposal',
    embedOrigin: 'https://paper.platejs.org',
    embedUrl: 'https://paper.platejs.org/templates/project-proposal?embed=1',
    id: 'paper',
    lightImage: '/images/templates/paper-light.png',
    name: 'Paper',
    shortName: 'Paper',
    windowTitle: 'paper.platejs.org/templates/project-proposal',
  },
  space: {
    darkImage: '/images/templates/space-dark.png',
    demoHref: 'https://space.platejs.org/templates/product-spec',
    embedOrigin: 'https://space.platejs.org',
    embedUrl: 'https://space.platejs.org/templates/product-spec?embed=1',
    id: 'space',
    lightImage: '/images/templates/space-light.png',
    name: 'Plate Space',
    shortName: 'Space',
    windowTitle: 'space.platejs.org/templates/product-spec',
  },
};

export type TemplateSpotlightId =
  | 'ai'
  | 'comment'
  | 'docx'
  | 'live-block'
  | 'pagination'
  | 'prompt-editor'
  | 'suggestion'
  | 'sync';

export type TemplateSpotlightItem = Readonly<{
  app: TemplateAppId;
  demoHref: string;
  description: string;
  embedUrl: string;
  id: TemplateSpotlightId;
  title: string;
}>;

export const TEMPLATE_SPOTLIGHTS: Record<
  TemplateSpotlightId,
  TemplateSpotlightItem
> = {
  ai: {
    app: 'space',
    demoHref: 'https://space.platejs.org/editor',
    description:
      'Try inline Ask AI commands, slash menus, and a docked Workspace AI panel inside the full Space template.',
    embedUrl: 'https://space.platejs.org/editor?embed=1',
    id: 'ai',
    title: 'See AI editing live in Plate Space',
  },
  comment: {
    app: 'paper',
    demoHref: 'https://paper.platejs.org/templates/technical-spec',
    description:
      'Try anchored margin comments alongside paginated layout and tracked review inside the Paper template.',
    embedUrl: 'https://paper.platejs.org/templates/technical-spec?embed=1',
    id: 'comment',
    title: 'See margin comments live in Paper',
  },
  docx: {
    app: 'paper',
    demoHref: 'https://paper.platejs.org/templates/project-proposal',
    description:
      'Try paginated editing paired with lossless DOCX round-trip and print-accurate PDF export in the Paper template.',
    embedUrl: 'https://paper.platejs.org/templates/project-proposal?embed=1',
    id: 'docx',
    title: 'See DOCX and PDF workflows live in Paper',
  },
  'live-block': {
    app: 'agent',
    demoHref: 'https://agent.platejs.org',
    description:
      'Try agent-authored Live Blocks, sandboxed MCP Apps, and multi-artifact streaming inside the Plate Agent template.',
    embedUrl: 'https://agent.platejs.org/?embed=1',
    id: 'live-block',
    title: 'See Live Blocks and MCP Apps live in Plate Agent',
  },
  pagination: {
    app: 'paper',
    demoHref: 'https://paper.platejs.org/templates/project-proposal',
    description:
      'Try native DOM page breaks, a live margin ruler, headers and footers, and zoom controls inside the Paper template.',
    embedUrl: 'https://paper.platejs.org/templates/project-proposal?embed=1',
    id: 'pagination',
    title: 'See native DOM pagination live in Paper',
  },
  'prompt-editor': {
    app: 'agent',
    demoHref: 'https://agent.platejs.org',
    description:
      'Try rich PromptEditor mentions driving live Doc, Board, Ink, and Table artifacts side by side in Plate Agent.',
    embedUrl: 'https://agent.platejs.org/?embed=1',
    id: 'prompt-editor',
    title: 'See PromptEditor and live artifacts in Plate Agent',
  },
  suggestion: {
    app: 'paper',
    demoHref: 'https://paper.platejs.org/templates/technical-spec',
    description:
      'Try multi-author tracked suggestions, inline redlines, and accept/reject controls inside the Paper template.',
    embedUrl: 'https://paper.platejs.org/templates/technical-spec?embed=1',
    id: 'suggestion',
    title: 'See tracked suggestions live in Paper',
  },
  sync: {
    app: 'space',
    demoHref: 'https://space.platejs.org/templates/product-spec',
    description:
      'See how Plate Space pairs nested pages, slash commands, and Cloudflare Durable Object real-time sync in one self-hosted template.',
    embedUrl: 'https://space.platejs.org/templates/product-spec?embed=1',
    id: 'sync',
    title: 'See collaborative workspace sync in Plate Space',
  },
};

export function getTemplateSpotlight(
  id: string | undefined
): TemplateSpotlightItem | undefined {
  if (!id || !(id in TEMPLATE_SPOTLIGHTS)) return undefined;

  return TEMPLATE_SPOTLIGHTS[id as TemplateSpotlightId];
}

export function withEmbedTheme(
  embedUrl: string,
  theme: 'dark' | 'light'
): string {
  const separator = embedUrl.includes('?') ? '&' : '?';

  return `${embedUrl}${separator}theme=${theme}`;
}
