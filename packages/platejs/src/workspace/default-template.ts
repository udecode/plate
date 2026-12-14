/** Origin of a template entry in a workspace template gallery. */
export type WorkspaceTemplateKind = 'builtin' | 'custom';

/** Persisted selection identifying a workspace's default template for newly created documents. */
export type WorkspaceDefaultTemplateSelection = {
  icon?: string | null;
  id: string;
  kind: WorkspaceTemplateKind;
  title: string;
};

/** Returns `true` when `selection` matches the given template `kind` and `id`. */
export const isWorkspaceDefaultTemplate = (
  selection: WorkspaceDefaultTemplateSelection | null | undefined,
  kind: WorkspaceTemplateKind,
  id: string
): boolean => selection?.kind === kind && selection.id === id;

/** Safely parses a JSON-serialized `WorkspaceDefaultTemplateSelection`, returning `null` on invalid input. */
export const parseWorkspaceDefaultTemplate = (
  raw: string | null | undefined
): WorkspaceDefaultTemplateSelection | null => {
  if (!raw) return null;

  try {
    const parsed: unknown = JSON.parse(raw);

    if (typeof parsed !== 'object' || parsed === null) return null;

    const record = parsed as Record<string, unknown>;

    if (
      typeof record.id !== 'string' ||
      record.id.length === 0 ||
      (record.kind !== 'builtin' && record.kind !== 'custom') ||
      typeof record.title !== 'string'
    ) {
      return null;
    }

    const icon =
      record.icon === undefined || record.icon === null
        ? (record.icon ?? null)
        : typeof record.icon === 'string'
          ? record.icon
          : null;

    return {
      icon,
      id: record.id,
      kind: record.kind,
      title: record.title,
    };
  } catch {
    return null;
  }
};
