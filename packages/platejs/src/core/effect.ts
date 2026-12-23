type ExtraRec = { readonly [key: string]: unknown };

/** Typed token identifying a custom transaction effect and its history behavior. */
export interface EditorEffectType<
  TPayload = any,
  _TResult = any,
> extends ExtraRec {
  readonly __payload?: TPayload;
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
  readonly name: string;
}

type EffectSpec<TPayload> = ExtraRec & {
  readonly history?: any;
  readonly invert?: (step: TPayload) => TPayload;
  readonly key: string;
};

/** Creates a named or configured EditorEffectType token. */
export function defineEffect<TPayload = any>(
  name: string
): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(
  spec: EffectSpec<TPayload>
): EditorEffectType<TPayload>;
export function defineEffect<TPayload = any>(
  nameOrSpec: string | EffectSpec<TPayload>
): EditorEffectType<TPayload> {
  const isStr = typeof nameOrSpec === 'string';
  const key = isStr ? nameOrSpec : nameOrSpec.key;
  return Object.freeze({
    ...(isStr ? undefined : nameOrSpec),
    __payload: undefined as unknown as TPayload,
    key,
    name: key,
  });
}
