/** Minimal searchable document menu action metadata used by menu filtering. */
export type WorkspaceSearchableMenuAction = {
  id: string;
  keywords?: readonly string[];
  label: string;
  section: string;
};

/** Declarative `when` / state predicate evaluated against menu context (VS Code `MenuRegistry` style). */
export type WorkspaceMenuCondition<TContext> =
  | ((context: TContext) => boolean)
  | boolean;

/** Target viewport surface controlling whether `mobileOnly` menu actions are included. */
export type WorkspaceMenuSurface = 'all' | 'desktop' | 'mobile';

/** Declarative specification for a workspace document menu action with `when` and state predicates. */
export type WorkspaceMenuActionSpec<
  TContext = undefined,
  TSection extends string = string,
  TIcon = unknown,
> = {
  checked?: WorkspaceMenuCondition<TContext>;
  destructive?: boolean;
  disabled?: WorkspaceMenuCondition<TContext>;
  icon?: ((context: TContext) => TIcon | undefined) | TIcon;
  id: string;
  keywords?: readonly string[];
  label: ((context: TContext) => string) | string;
  /** Opens a modal, panel, or popover, or navigates so editor caret restore should be skipped. */
  leavesEditor?: boolean;
  mobileOnly?: boolean;
  onSelect: (context: TContext) => void;
  preventClose?: boolean;
  section: TSection;
  shortcut?: ((context: TContext) => string | undefined) | string;
  switchChecked?: WorkspaceMenuCondition<TContext>;
  when?: WorkspaceMenuCondition<TContext>;
};

/** Evaluated document menu action descriptor ready for desktop menus, mobile sheets, and search lists. */
export type ResolvedWorkspaceMenuAction<
  TSection extends string = string,
  TIcon = unknown,
> = WorkspaceSearchableMenuAction & {
  checked?: boolean;
  destructive?: boolean;
  disabled?: boolean;
  icon?: TIcon;
  leavesEditor?: boolean;
  mobileOnly?: boolean;
  onSelect: () => void;
  preventClose?: boolean;
  section: TSection;
  shortcut?: string;
  switchChecked?: boolean;
};

/** Section-grouped and surface-filtered action sets returned by `resolveWorkspaceMenuActions`. */
export type WorkspaceMenuCatalog<
  TSection extends string = string,
  TIcon = unknown,
> = {
  all: Array<ResolvedWorkspaceMenuAction<TSection, TIcon>>;
  bySection: Record<
    TSection,
    Array<ResolvedWorkspaceMenuAction<TSection, TIcon>>
  >;
  desktop: Array<ResolvedWorkspaceMenuAction<TSection, TIcon>>;
  mobile: Array<ResolvedWorkspaceMenuAction<TSection, TIcon>>;
};

/** Lifecycle callbacks triggered when dispatching a resolved document menu action. */
export type DispatchWorkspaceMenuActionCallbacks = {
  onClose?: () => void;
  onLeaveEditor?: () => void;
};

/** Minimal page-AI policy snapshot evaluated when dispatching `Use with AI` document menu actions. */
export type WorkspaceMenuAiPolicyLike = {
  allowCopyForAi: boolean;
  allowExternalAi: boolean;
  cloudSafeBlocked?: boolean;
  copyMarkdown: string;
  providers: Readonly<Record<string, string | null | undefined>>;
  secretTaintBlocked?: boolean;
};

/** Result of evaluating a document menu AI action against the live page-AI policy. */
export type WorkspaceMenuAiResolution =
  | { allowed: false; message: string; reason: string }
  | { allowed: true; kind: 'copy'; markdown: string }
  | { allowed: true; kind: 'external'; providerId: string; url: string }
  | { allowed: true; kind: 'workspace' };

/** Document owner and current viewer records used to resolve footer attribution metadata. */
export type WorkspaceDocumentAuthorInput = {
  fallbackName?: string;
  owner?: { image?: string | null; name?: string | null } | null;
  viewer?: {
    image?: string | null;
    name?: string | null;
    username?: string | null;
  } | null;
};

/** Normalized document author avatar and display name for menu footers and page headers. */
export type WorkspaceDocumentAuthor = {
  image: string | null;
  name: string;
};

const noop = () => undefined;

const evaluateCondition = <TContext>(
  condition: WorkspaceMenuCondition<TContext> | undefined,
  context: TContext,
  fallback: boolean
): boolean => {
  if (condition === undefined) return fallback;

  return typeof condition === 'function' ? condition(context) : condition;
};

const evaluateOptionalCondition = <TContext>(
  condition: WorkspaceMenuCondition<TContext> | undefined,
  context: TContext
): boolean | undefined => {
  if (condition === undefined) return undefined;

  return typeof condition === 'function' ? condition(context) : condition;
};

/**
 * Evaluates declarative workspace document menu action specs against `context`,
 * applying `when` visibility clauses, `disabled` guards, and section grouping.
 */
export const resolveWorkspaceMenuActions = <
  TContext,
  TSection extends string = string,
  TIcon = unknown,
>(
  specs: ReadonlyArray<WorkspaceMenuActionSpec<TContext, TSection, TIcon>>,
  context: TContext,
  options?: {
    sections?: readonly TSection[];
    surface?: WorkspaceMenuSurface;
  }
): WorkspaceMenuCatalog<TSection, TIcon> => {
  const surface = options?.surface ?? 'all';
  const all: Array<ResolvedWorkspaceMenuAction<TSection, TIcon>> = [];
  const desktop: Array<ResolvedWorkspaceMenuAction<TSection, TIcon>> = [];
  const bySection = {} as Record<
    TSection,
    Array<ResolvedWorkspaceMenuAction<TSection, TIcon>>
  >;

  if (options?.sections) {
    for (const section of options.sections) {
      bySection[section] = [];
    }
  }

  for (const spec of specs) {
    if (!evaluateCondition(spec.when, context, true)) continue;

    const disabled = evaluateCondition(spec.disabled, context, false);
    const checked = evaluateOptionalCondition(spec.checked, context);
    const switchChecked = evaluateOptionalCondition(
      spec.switchChecked,
      context
    );
    const icon =
      typeof spec.icon === 'function'
        ? (spec.icon as (ctx: TContext) => TIcon | undefined)(context)
        : spec.icon;
    const label =
      typeof spec.label === 'function' ? spec.label(context) : spec.label;
    const shortcut =
      typeof spec.shortcut === 'function'
        ? spec.shortcut(context)
        : spec.shortcut;

    const resolved: ResolvedWorkspaceMenuAction<TSection, TIcon> = {
      id: spec.id,
      label,
      onSelect: disabled ? noop : () => spec.onSelect(context),
      section: spec.section,
      ...(checked !== undefined ? { checked } : {}),
      ...(spec.destructive ? { destructive: true } : {}),
      ...(disabled ? { disabled: true } : {}),
      ...(icon !== undefined ? { icon } : {}),
      ...(spec.keywords ? { keywords: spec.keywords } : {}),
      ...(spec.leavesEditor ? { leavesEditor: true } : {}),
      ...(spec.mobileOnly ? { mobileOnly: true } : {}),
      ...(spec.preventClose ? { preventClose: true } : {}),
      ...(shortcut !== undefined ? { shortcut } : {}),
      ...(switchChecked !== undefined ? { switchChecked } : {}),
    };

    all.push(resolved);
    if (!resolved.mobileOnly) {
      desktop.push(resolved);
    }

    if (surface === 'desktop' && resolved.mobileOnly) continue;

    let bucket = bySection[spec.section];
    if (!bucket) {
      bucket = [];
      bySection[spec.section] = bucket;
    }
    bucket.push(resolved);
  }

  return {
    all,
    bySection,
    desktop,
    mobile: all,
  };
};

/** Filters document menu actions case-insensitively across `label`, `section`, and `keywords`. */
export const filterWorkspaceMenuActions = <
  T extends WorkspaceSearchableMenuAction,
>(
  actions: readonly T[],
  query: string
): T[] => {
  const normalized = query.trim().toLowerCase();

  if (!normalized) return [...actions];

  return actions.filter((action) => {
    const haystack = [action.label, action.section, ...(action.keywords ?? [])]
      .join(' ')
      .toLowerCase();

    return haystack.includes(normalized);
  });
};

/**
 * Dispatches a resolved document menu action with unified disabled-guard,
 * caret-leave, and menu-close lifecycle semantics.
 */
export const dispatchWorkspaceMenuAction = (
  action: Pick<
    ResolvedWorkspaceMenuAction,
    'disabled' | 'leavesEditor' | 'onSelect' | 'preventClose'
  >,
  callbacks?: DispatchWorkspaceMenuActionCallbacks
): boolean => {
  if (action.disabled) return false;
  if (action.leavesEditor) callbacks?.onLeaveEditor?.();

  action.onSelect();

  if (!action.preventClose) callbacks?.onClose?.();

  return true;
};

/**
 * Evaluates a `Use with AI` action (`'workspace'`, `'copy'`, or external provider ID)
 * against a live page-AI policy snapshot and returns either the executable target
 * or a human-readable block reason.
 */
export const resolveWorkspaceMenuAiAction = (
  kind: string,
  policy: WorkspaceMenuAiPolicyLike
): WorkspaceMenuAiResolution => {
  const blocked = (): WorkspaceMenuAiResolution => {
    const reason = policy.cloudSafeBlocked
      ? 'CloudSafe-private page'
      : policy.secretTaintBlocked
        ? 'Page contains a secret'
        : 'This page';

    return {
      allowed: false,
      message: `${reason}: AI sharing is off.`,
      reason,
    };
  };

  if (kind === 'workspace') {
    return policy.allowCopyForAi
      ? { allowed: true, kind: 'workspace' }
      : blocked();
  }

  if (kind === 'copy') {
    return policy.allowCopyForAi
      ? { allowed: true, kind: 'copy', markdown: policy.copyMarkdown }
      : blocked();
  }

  const url = policy.allowExternalAi ? (policy.providers[kind] ?? null) : null;

  if (!url) return blocked();

  return {
    allowed: true,
    kind: 'external',
    providerId: kind,
    url,
  };
};

/** Resolves document author avatar and display name with viewer and fallback resolution. */
export const resolveWorkspaceDocumentAuthor = ({
  fallbackName = 'Unknown',
  owner,
  viewer,
}: WorkspaceDocumentAuthorInput): WorkspaceDocumentAuthor => ({
  image: owner?.image ?? viewer?.image ?? null,
  name: owner?.name ?? viewer?.name ?? viewer?.username ?? fallbackName,
});

/** Canonical section keys used by `buildWorkspaceDocumentMenuCatalog`. */
export type WorkspaceDocumentMenuSection =
  | 'Appearance & layout'
  | 'More'
  | 'Page'
  | 'Protection'
  | 'Review'
  | 'TextStyle'
  | 'Use with AI';

/** Standard document menu action identifiers supported by `buildWorkspaceDocumentMenuCatalog`. */
export type WorkspaceDocumentMenuActionId =
  | 'askExternalAi'
  | 'askWorkspaceAi'
  | 'comments'
  | 'copyLink'
  | 'copyMarkdownForAi'
  | 'copyPageContents'
  | 'duplicate'
  | 'export'
  | 'favorite'
  | 'import'
  | 'lockPage'
  | 'moveTo'
  | 'moveToTrash'
  | 'notifyMe'
  | 'pageCover'
  | 'pageIcon'
  | 'redo'
  | 'repositionCover'
  | 'saveAsTemplate'
  | 'suggestEdits'
  | 'undo'
  | 'versionHistory';

/** Option entry describing a font/text-style choice in the document menu. */
export type WorkspaceDocumentTextStyleOption = {
  key: string;
  label: string;
  tooltip?: string;
};

/** Option entry describing an appearance boolean switch in the document menu. */
export type WorkspaceDocumentAppearanceSwitch = {
  checked: boolean;
  id: string;
  keywords?: readonly string[];
  label: string;
};

/** External AI provider link descriptor for the `Use with AI` submenu. */
export type WorkspaceDocumentAiProviderOption = {
  id: string;
  label: string;
};

/** Capability and toggle flags driving `when` / `disabled` clauses in `buildWorkspaceDocumentMenuCatalog`. */
export type WorkspaceDocumentMenuState = {
  aiAllowCopy?: boolean;
  aiAllowExternal?: boolean;
  canEditOwned: boolean;
  canMoveTo?: boolean;
  canRedo: boolean;
  canSuggest: boolean;
  canUndo: boolean;
  canVersionHistory?: boolean;
  hasCover?: boolean;
  hasCustomCover?: boolean;
  hasIcon?: boolean;
  isDatabase?: boolean;
  isDuplicatePending?: boolean;
  isFavorite?: boolean;
  isSuggesting?: boolean;
  isTemplate?: boolean;
  lockPage?: boolean;
  notifyAvailable?: boolean;
  notifyEnabled?: boolean;
  textStyle?: string;
};

/** Action handler map passed to `buildWorkspaceDocumentMenuCatalog`; omitted handlers hide their action. */
export type WorkspaceDocumentMenuHandlers = {
  askExternalAi?: (providerId: string) => void;
  askWorkspaceAi?: () => void;
  comments?: () => void;
  copyLink?: () => void;
  copyMarkdownForAi?: () => void;
  copyPageContents?: () => void;
  duplicate?: () => void;
  export?: () => void;
  favorite?: () => void;
  import?: () => void;
  lockPage?: () => void;
  moveTo?: () => void;
  moveToTrash?: () => void;
  notifyMe?: () => void;
  pageCover?: () => void;
  pageIcon?: () => void;
  redo?: () => void;
  repositionCover?: () => void;
  saveAsTemplate?: () => void;
  selectTextStyle?: (key: string) => void;
  suggestEdits?: () => void;
  toggleAppearance?: (id: string, nextChecked: boolean) => void;
  undo?: () => void;
  versionHistory?: () => void;
};

/** Inputs configuring `buildWorkspaceDocumentMenuCatalog`. */
export type BuildWorkspaceDocumentMenuCatalogOptions<TIcon = unknown> = {
  aiProviders?: readonly WorkspaceDocumentAiProviderOption[];
  appearanceSwitches?: readonly WorkspaceDocumentAppearanceSwitch[];
  extraSpecs?: ReadonlyArray<
    WorkspaceMenuActionSpec<undefined, WorkspaceDocumentMenuSection, TIcon>
  >;
  handlers: WorkspaceDocumentMenuHandlers;
  icons?: Partial<Record<WorkspaceDocumentMenuActionId, TIcon>>;
  shortcuts?: Partial<
    Record<
      'copyLink' | 'duplicate' | 'moveTo' | 'redo' | 'suggestEdits' | 'undo',
      string
    >
  >;
  state: WorkspaceDocumentMenuState;
  textStyles?: readonly WorkspaceDocumentTextStyleOption[];
};

/** Grouped document menu action lists produced by `buildWorkspaceDocumentMenuCatalog`. */
export type WorkspaceDocumentMenuCatalog<TIcon = unknown> = {
  aiActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  allSearchableActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  appearanceSwitchActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  moreActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  pageActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  protectionActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  reviewActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
  textStyleActions: Array<
    ResolvedWorkspaceMenuAction<WorkspaceDocumentMenuSection, TIcon>
  >;
};

const DOCUMENT_MENU_SECTIONS: readonly WorkspaceDocumentMenuSection[] = [
  'Page',
  'TextStyle',
  'Appearance & layout',
  'Use with AI',
  'Review',
  'Protection',
  'More',
];

/**
 * Builds the canonical section-grouped workspace document action menu catalog
 * using declarative `when` / `disabled` clauses so apps supply only capability
 * flags, icons, shortcuts, and handlers.
 */
export const buildWorkspaceDocumentMenuCatalog = <TIcon = unknown>({
  aiProviders = [],
  appearanceSwitches = [],
  extraSpecs = [],
  handlers,
  icons = {},
  shortcuts = {},
  state,
  textStyles = [],
}: BuildWorkspaceDocumentMenuCatalogOptions<TIcon>): WorkspaceDocumentMenuCatalog<TIcon> => {
  const isDatabase = Boolean(state.isDatabase);
  const lockPage = Boolean(state.lockPage);
  const canEditUnlocked = state.canEditOwned && !lockPage;
  const specs: Array<
    WorkspaceMenuActionSpec<undefined, WorkspaceDocumentMenuSection, TIcon>
  > = [
    {
      disabled: !state.canEditOwned,
      icon: icons.favorite,
      id: 'favorite',
      keywords: ['favorite', 'star', 'pin', 'bookmark'],
      label: state.isFavorite ? 'Remove from Favorites' : 'Add to Favorites',
      mobileOnly: true,
      onSelect: () => handlers.favorite?.(),
      section: 'Page',
      when: Boolean(handlers.favorite),
    },
    {
      disabled: isDatabase,
      icon: icons.comments,
      id: 'comments',
      keywords: ['comments', 'discussion', 'threads'],
      label: 'Comments',
      leavesEditor: true,
      mobileOnly: true,
      onSelect: () => handlers.comments?.(),
      section: 'Page',
      when: Boolean(handlers.comments),
    },
    {
      icon: icons.pageIcon,
      id: 'page-icon',
      keywords: ['icon', 'emoji', 'image', 'logo', 'svg'],
      label: state.hasIcon ? 'Change icon' : 'Add icon',
      leavesEditor: true,
      mobileOnly: true,
      onSelect: () => handlers.pageIcon?.(),
      section: 'Page',
      when: canEditUnlocked && Boolean(handlers.pageIcon),
    },
    {
      icon: icons.pageCover,
      id: 'page-cover',
      keywords: ['cover', 'banner', 'header', 'image'],
      label: state.hasCover ? 'Change cover' : 'Add cover',
      leavesEditor: true,
      mobileOnly: true,
      onSelect: () => handlers.pageCover?.(),
      section: 'Page',
      when: canEditUnlocked && Boolean(handlers.pageCover),
    },
    {
      icon: icons.repositionCover,
      id: 'reposition-cover',
      keywords: ['cover', 'position', 'move', 'crop'],
      label: 'Reposition cover',
      leavesEditor: true,
      mobileOnly: true,
      onSelect: () => handlers.repositionCover?.(),
      section: 'Page',
      when:
        canEditUnlocked &&
        Boolean(state.hasCustomCover) &&
        Boolean(handlers.repositionCover),
    },
    {
      icon: icons.copyLink,
      id: 'copy-link',
      keywords: ['url', 'share', 'permalink'],
      label: 'Copy link',
      onSelect: () => handlers.copyLink?.(),
      section: 'Page',
      shortcut: shortcuts.copyLink,
      when: Boolean(handlers.copyLink),
    },
    {
      disabled: isDatabase,
      icon: icons.copyPageContents,
      id: 'copy-page-contents',
      keywords: ['markdown', 'md', 'clipboard', 'text'],
      label: 'Copy page contents',
      onSelect: () => handlers.copyPageContents?.(),
      section: 'Page',
      when: Boolean(handlers.copyPageContents),
    },
    {
      disabled: !state.canEditOwned || Boolean(state.isDuplicatePending),
      icon: icons.duplicate,
      id: 'duplicate',
      keywords: ['clone', 'copy page'],
      label: 'Duplicate',
      leavesEditor: true,
      onSelect: () => handlers.duplicate?.(),
      section: 'Page',
      shortcut: shortcuts.duplicate,
      when: Boolean(handlers.duplicate),
    },
    {
      disabled: !state.canEditOwned || state.canMoveTo === false,
      icon: icons.moveTo,
      id: 'move-to',
      keywords: ['parent', 'folder', 'relocate'],
      label: 'Move to',
      leavesEditor: true,
      onSelect: () => handlers.moveTo?.(),
      section: 'Page',
      shortcut: shortcuts.moveTo,
      when: Boolean(handlers.moveTo),
    },
    {
      disabled: isDatabase || state.canVersionHistory === false,
      icon: icons.versionHistory,
      id: 'version-history',
      keywords: ['revisions', 'snapshots', 'versions', 'restore'],
      label: 'Version history',
      leavesEditor: true,
      onSelect: () => handlers.versionHistory?.(),
      section: 'Page',
      when: Boolean(handlers.versionHistory),
    },
    ...textStyles.map(
      (
        item
      ): WorkspaceMenuActionSpec<
        undefined,
        WorkspaceDocumentMenuSection,
        TIcon
      > => ({
        checked: item.key === state.textStyle,
        id: `font-${item.key.toLowerCase()}`,
        keywords: [
          'appearance',
          'layout',
          'font',
          'style',
          'typography',
          ...(item.tooltip ? [item.tooltip] : []),
        ],
        label: `Font: ${item.label}`,
        onSelect: () => handlers.selectTextStyle?.(item.key),
        preventClose: true,
        section: 'TextStyle',
        when: Boolean(handlers.selectTextStyle),
      })
    ),
    ...appearanceSwitches.map(
      (
        item
      ): WorkspaceMenuActionSpec<
        undefined,
        WorkspaceDocumentMenuSection,
        TIcon
      > => ({
        id: item.id,
        keywords: item.keywords,
        label: item.label,
        onSelect: () => handlers.toggleAppearance?.(item.id, !item.checked),
        preventClose: true,
        section: 'Appearance & layout',
        switchChecked: item.checked,
        when: Boolean(handlers.toggleAppearance),
      })
    ),
    {
      disabled: state.aiAllowCopy === false,
      icon: icons.askWorkspaceAi,
      id: 'ask-workspace-ai',
      keywords: ['ai', 'assistant', 'chat', 'workspace'],
      label: 'Ask Workspace AI',
      leavesEditor: true,
      onSelect: () => handlers.askWorkspaceAi?.(),
      section: 'Use with AI',
      when: !isDatabase && Boolean(handlers.askWorkspaceAi),
    },
    ...aiProviders.map(
      (
        provider
      ): WorkspaceMenuActionSpec<
        undefined,
        WorkspaceDocumentMenuSection,
        TIcon
      > => ({
        disabled: state.aiAllowExternal === false,
        icon: icons.askExternalAi,
        id: `ask-${provider.id}`,
        keywords: ['ai', 'assistant', 'external', provider.id],
        label: provider.label,
        onSelect: () => handlers.askExternalAi?.(provider.id),
        section: 'Use with AI',
        when: !isDatabase && Boolean(handlers.askExternalAi),
      })
    ),
    {
      disabled: state.aiAllowCopy === false,
      icon: icons.copyMarkdownForAi,
      id: 'copy-markdown-for-ai',
      keywords: ['ai', 'markdown', 'md', 'clipboard', 'prompt'],
      label: 'Copy Markdown for AI',
      onSelect: () => handlers.copyMarkdownForAi?.(),
      section: 'Use with AI',
      when: !isDatabase && Boolean(handlers.copyMarkdownForAi),
    },
    {
      disabled: !state.canSuggest,
      icon: icons.suggestEdits,
      id: 'suggest-edits',
      keywords: ['suggestion', 'propose', 'review', 'track changes'],
      label: 'Suggest edits',
      onSelect: () => handlers.suggestEdits?.(),
      preventClose: true,
      section: 'Review',
      shortcut: shortcuts.suggestEdits,
      switchChecked: Boolean(state.isSuggesting),
      when: Boolean(handlers.suggestEdits),
    },
    {
      disabled: !state.notifyAvailable,
      icon: icons.notifyMe,
      id: 'notify-me',
      keywords: ['notifications', 'inbox', 'mute', 'follow', 'watch'],
      label: 'Notify me',
      onSelect: () => handlers.notifyMe?.(),
      preventClose: true,
      section: 'Review',
      switchChecked: Boolean(state.notifyEnabled),
      when: Boolean(handlers.notifyMe),
    },
    {
      icon: icons.lockPage,
      id: 'lock-page',
      keywords: ['readonly', 'protect', 'unlock'],
      label: 'Lock page',
      onSelect: () => handlers.lockPage?.(),
      preventClose: true,
      section: 'Protection',
      switchChecked: lockPage,
      when: Boolean(handlers.lockPage),
    },
    {
      destructive: true,
      icon: icons.moveToTrash,
      id: 'move-to-trash',
      keywords: ['delete', 'archive', 'remove'],
      label: 'Move to Trash',
      leavesEditor: true,
      onSelect: () => handlers.moveToTrash?.(),
      section: 'Protection',
      when: Boolean(handlers.moveToTrash),
    },
    {
      disabled: !state.canUndo,
      icon: icons.undo,
      id: 'undo',
      keywords: ['revert', 'back'],
      label: 'Undo',
      onSelect: () => handlers.undo?.(),
      section: 'More',
      shortcut: shortcuts.undo,
      when: Boolean(handlers.undo),
    },
    {
      disabled: !state.canRedo,
      icon: icons.redo,
      id: 'redo',
      keywords: ['forward', 'repeat'],
      label: 'Redo',
      onSelect: () => handlers.redo?.(),
      section: 'More',
      shortcut: shortcuts.redo,
      when: Boolean(handlers.redo),
    },
    {
      disabled: !state.canEditOwned || isDatabase,
      icon: icons.saveAsTemplate,
      id: 'save-as-template',
      keywords: ['template', 'reusable', 'gallery'],
      label: state.isTemplate ? 'Remove from templates' : 'Save as template',
      onSelect: () => handlers.saveAsTemplate?.(),
      section: 'More',
      when: Boolean(handlers.saveAsTemplate),
    },
    {
      icon: icons.import,
      id: 'import',
      keywords: ['html', 'markdown', 'docx', 'upload'],
      label: 'Import',
      leavesEditor: true,
      onSelect: () => handlers.import?.(),
      section: 'More',
      when: Boolean(handlers.import),
    },
    {
      icon: icons.export,
      id: 'export',
      keywords: ['pdf', 'html', 'markdown', 'docx', 'download'],
      label: 'Export',
      leavesEditor: true,
      onSelect: () => handlers.export?.(),
      section: 'More',
      when: Boolean(handlers.export),
    },
    ...extraSpecs,
  ];

  const catalog = resolveWorkspaceMenuActions(specs, undefined, {
    sections: DOCUMENT_MENU_SECTIONS,
  });

  return {
    aiActions: catalog.bySection['Use with AI'],
    allSearchableActions: catalog.all,
    appearanceSwitchActions: catalog.bySection['Appearance & layout'],
    moreActions: catalog.bySection.More,
    pageActions: catalog.bySection.Page,
    protectionActions: catalog.bySection.Protection,
    reviewActions: catalog.bySection.Review,
    textStyleActions: catalog.bySection.TextStyle,
  };
};
