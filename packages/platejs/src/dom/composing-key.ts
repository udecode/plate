export const FORM_CONTROL_TAGS =
  /*#__PURE__*/
  new Set(['INPUT', 'SELECT', 'TEXTAREA']);

/** Guards against handling keydown shortcuts during IME composition (standard + Safari/Android keyCode 229). */
export function isComposingKeyEvent(
  event:
    | {
        readonly isComposing?: boolean;
        readonly key?: string;
        readonly keyCode?: number;
        readonly nativeEvent?: {
          readonly isComposing?: boolean;
          readonly keyCode?: number;
        };
      }
    | null
    | undefined,
  composing = false
): boolean {
  return Boolean(
    composing ||
    (event &&
      (event.isComposing ||
        event.nativeEvent?.isComposing ||
        event.key === 'Process' ||
        Reflect.get(event, 'keyCode') === 229 ||
        event.nativeEvent?.keyCode === 229))
  );
}
