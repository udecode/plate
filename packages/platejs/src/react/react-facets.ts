import {
  defineFacet,
  type Facet,
  type Plugin,
  type PluginHandle,
  REACT_RENDER_FACET_NAME,
} from '../core';
import { ensureConfiguredBridge } from './legacy-configured';

/** Render metadata contributed by a React plugin (attributes, mark hooks, content attributes). */
export interface ReactRenderEntry {
  readonly pluginKey: string;
  readonly render: Readonly<{
    readonly attributes?: unknown;
    readonly contentAttributes?: Readonly<Record<string, unknown>> | null;
    readonly domSpec?: unknown;
    readonly mark?: Readonly<{
      readonly leafAttributes?: unknown;
      readonly placement?: string;
      readonly textAttributes?: unknown;
    }>;
    readonly readsDocument?: boolean;
    readonly useViewElementAttributes?: (ctx: any) =>
      | ReadonlyArray<{
          readonly attributes: Readonly<Record<string, unknown>>;
          readonly key: any;
        }>
      | Readonly<Record<string, Readonly<Record<string, unknown>>>>
      | null
      | undefined;
  }>;
  readonly type: string;
}

/** Facet collecting React render metadata (mark/element/content/view attributes). */
export const reactRenderFacet: Facet<ReactRenderEntry> =
  /*#__PURE__*/
  defineFacet(REACT_RENDER_FACET_NAME);

export const matchesInjectTargetPlugin = (
  targets: readonly unknown[] | undefined,
  nodeType: string
): boolean =>
  !targets?.length ||
  targets.some(
    (t) =>
      t === nodeType ||
      (typeof t === 'object' &&
        t !== null &&
        ((t as { node?: { type?: unknown }; key?: unknown }).node?.type ===
          nodeType ||
          (t as { key?: unknown }).key === nodeType))
  );

/**
 * Attaches React-side facet extensions onto an existing headless `PluginHandle`
 * without wrapping it in a proxy or creating a duplicate `definePlugin` key.
 * Preserves the exact option/store types, `.key`, and `.configure(...)` contract.
 */
export function withReactExtensions<TBase extends PluginHandle<any, any, any>>(
  base: TBase,
  build: () => readonly Plugin[]
): TBase {
  ensureConfiguredBridge();
  const ext = build().filter(Boolean);
  const attach = (disabled: boolean, overrides: readonly Plugin[]): TBase => {
    const wrapped = (disabled
      ? [base, ...overrides]
      : [base, ...ext, ...overrides]) as unknown as TBase;
    Object.defineProperties(wrapped, {
      configure: {
        enumerable: false,
        value: (options: Record<string, unknown>) => {
          const nextDisabled =
            options && typeof options.enabled === 'boolean'
              ? !options.enabled
              : disabled;
          return attach(nextDisabled, [
            ...overrides,
            base.configure(options as any),
          ]);
        },
      },
      ...(base.defaultOptions !== undefined
        ? { defaultOptions: { enumerable: false, value: base.defaultOptions } }
        : {}),
      key: { enumerable: false, value: base.key },
    });
    return Object.freeze(wrapped);
  };
  return attach(false, []);
}
