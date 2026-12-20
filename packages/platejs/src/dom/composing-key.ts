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
  if (!event) return Boolean(composing);
  return Boolean(
    event.isComposing ||
    event.nativeEvent?.isComposing ||
    event.key === 'Process' ||
    Reflect.get(event, 'keyCode') === 229 ||
    event.nativeEvent?.keyCode === 229 ||
    composing
  );
}
