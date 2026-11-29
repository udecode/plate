import type { EditorCommandDispatch } from '../interfaces/editor';

type UpdateMethod = (...args: any[]) => unknown;
type SemanticUpdateLowering = (
  dispatch: EditorCommandDispatch<any>,
  args: readonly unknown[],
  primitive: UpdateMethod
) => unknown;

const SEMANTIC_UPDATE_METHODS = new WeakMap<
  UpdateMethod,
  SemanticUpdateLowering
>();

/** Attach one-shot semantic lowering to its primitive transaction method. */
export const defineSemanticUpdateMethod = <TMethod extends UpdateMethod>(
  method: (...args: Parameters<TMethod>) => ReturnType<TMethod>,
  lower: (
    dispatch: EditorCommandDispatch<any>,
    args: Parameters<TMethod>,
    primitive: TMethod
  ) => ReturnType<TMethod>
): TMethod => {
  SEMANTIC_UPDATE_METHODS.set(method, lower as SemanticUpdateLowering);

  return method as TMethod;
};

/**
 * Resolve semantic lowering for one declared update method.
 *
 * @internal
 */
export const getSemanticUpdateLowering = (
  method: UpdateMethod
): SemanticUpdateLowering | undefined => SEMANTIC_UPDATE_METHODS.get(method);

/**
 * Map one update method's arguments without bypassing its command lowering.
 *
 * @internal
 */
export const mapSemanticUpdateMethodArguments = <TMethod extends UpdateMethod>(
  method: TMethod,
  mapArguments: (args: readonly unknown[]) => readonly unknown[]
): TMethod => {
  const mapped = ((...args: unknown[]) =>
    Reflect.apply(method, undefined, mapArguments(args))) as TMethod;
  const lower = getSemanticUpdateLowering(method);

  if (lower) {
    SEMANTIC_UPDATE_METHODS.set(mapped, (dispatch, args) =>
      lower(dispatch, mapArguments(args), method)
    );
  }

  return mapped;
};

/**
 * Copy semantic one-shot command lowering from `source` onto `wrapped` when
 * `wrapped` forwards its arguments unchanged.
 *
 * @internal
 */
export const preserveSemanticUpdateMethod = <TMethod extends UpdateMethod>(
  source: TMethod,
  wrapped: TMethod
): TMethod => {
  const lower = SEMANTIC_UPDATE_METHODS.get(source);

  if (lower) {
    SEMANTIC_UPDATE_METHODS.set(wrapped, lower);
  }

  return wrapped;
};

/**
 * Copy semantic one-shot command lowering from each function property of
 * `source` onto the matching function property of `wrapped`.
 *
 * @internal
 */
export const preserveSemanticUpdateGroup = <TGroup extends object>(
  source: TGroup,
  wrapped: TGroup
): TGroup => {
  if (typeof source === 'function' && typeof wrapped === 'function') {
    preserveSemanticUpdateMethod(
      source as unknown as UpdateMethod,
      wrapped as unknown as UpdateMethod
    );
  }
  for (const key of Object.keys(wrapped) as Array<keyof TGroup>) {
    const baseMethod = source[key];
    const wrappedMethod = wrapped[key];

    if (
      typeof baseMethod === 'function' &&
      typeof wrappedMethod === 'function'
    ) {
      preserveSemanticUpdateMethod(
        baseMethod as UpdateMethod,
        wrappedMethod as UpdateMethod
      );
    }
  }

  return Object.freeze(wrapped);
};
