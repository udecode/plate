/** How many colors a theme has for users: `--remote-0` to `--remote-7`, and the numbers in `data-suggestion-color`. */
export const USER_COLOR_COUNT = 8;
/** What paints one of them. A page without such a theme gets a hue for each. */
export const paintOf = (color: number) =>
  `var(--remote-${color}, hsl(${(color * 360) / USER_COLOR_COUNT} 65% 40%))`;
/**
 * Which of the theme's colors a user gets, for suggestions and cursors alike. It is the same everywhere, because it
 * depends on the id alone. With `self`, the first color is for that user and nobody else.
 */
export function userColorOf(
  user: string,
  {
    count = USER_COLOR_COUNT,
    self,
  }: Readonly<{ count?: number; self?: string }> = {}
): number {
  if (user === self) return 0;
  let hash = 0x81_1c_9d_c5;
  for (let at = 0; at < user.length; at += 1) {
    hash = Math.imul(hash ^ user.charCodeAt(at), 0x01_00_01_93) >>> 0;
  }
  return self === undefined ? hash % count : 1 + (hash % (count - 1));
}
