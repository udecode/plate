export const formatWordFieldFallback = (
  instruction: string,
  keyword: string,
  value: unknown
): string => {
  if (typeof value === 'string' && value.trim().length > 0) return value;
  if (keyword === 'PAGE' || keyword === 'NUMPAGES') return '#';

  const argument = instruction
    .slice(keyword.length)
    .trim()
    .split(/\s+\\/u, 1)[0]
    ?.trim();

  return argument || keyword;
};
