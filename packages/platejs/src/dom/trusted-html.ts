type Policy = { readonly createHTML: (input: string) => unknown };
type TTFactory = {
  readonly createPolicy?: (
    name: string,
    rules: { readonly createHTML: (input: string) => string }
  ) => Policy;
};

const POLICIES =
  /*#__PURE__*/
  new WeakMap<object, Policy | null>();

/** Wraps an HTML string with the cached Trusted Types policy for inert parser sinks. */
export function toTrustedHtml(html: string, host?: object | null): string {
  const tt = ((host ?? globalThis) as Record<string, unknown> | null)
    ?.trustedTypes as TTFactory | undefined;
  if (!tt || typeof tt.createPolicy !== 'function') return html;
  let policy = POLICIES.get(tt);
  if (policy === undefined) {
    try {
      policy = tt.createPolicy('platejs-html', { createHTML: (s) => s });
    } catch {
      policy = null;
    }
    POLICIES.set(tt, policy);
  }
  return (policy ? policy.createHTML(html) : html) as string;
}
