/** Minimal searchable document menu action metadata used by menu filtering. */
export type WorkspaceSearchableMenuAction = {
  id: string;
  keywords?: readonly string[];
  label: string;
  section: string;
};

/** Declarative `when` / state predicate evaluated against menu context. */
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
  icon?: TIcon;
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

const noop = () => undefined;

const evalCondition = <TContext>(
  condition: WorkspaceMenuCondition<TContext> | undefined,
  context: TContext
): boolean | undefined =>
  condition === undefined
    ? undefined
    : typeof condition === 'function'
      ? condition(context)
      : condition;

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
  const mobile: Array<ResolvedWorkspaceMenuAction<TSection, TIcon>> = [];
  const bySection = Object.create(null) as Record<
    TSection,
    Array<ResolvedWorkspaceMenuAction<TSection, TIcon>>
  >;

  if (options?.sections) {
    for (const section of options.sections) {
      bySection[section] = [];
    }
  }

  for (const spec of specs) {
    if (evalCondition(spec.when, context) === false) continue;
    if (surface === 'desktop' && spec.mobileOnly) continue;

    const disabled = evalCondition(spec.disabled, context) === true;
    const checked = evalCondition(spec.checked, context);
    const switchChecked = evalCondition(spec.switchChecked, context);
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
      ...(spec.icon !== undefined ? { icon: spec.icon } : {}),
      ...(spec.keywords ? { keywords: spec.keywords } : {}),
      ...(spec.leavesEditor ? { leavesEditor: true } : {}),
      ...(spec.mobileOnly ? { mobileOnly: true } : {}),
      ...(spec.preventClose ? { preventClose: true } : {}),
      ...(shortcut !== undefined ? { shortcut } : {}),
      ...(switchChecked !== undefined ? { switchChecked } : {}),
    };

    all.push(resolved);
    mobile.push(resolved);
    if (!resolved.mobileOnly) {
      desktop.push(resolved);
    }

    if (!Object.hasOwn(bySection, spec.section)) {
      bySection[spec.section] = [];
    }
    bySection[spec.section].push(resolved);
  }

  return { all, bySection, desktop, mobile };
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
