import type {
  GoldenDescendant,
  GoldenDriver,
  GoldenElementNode,
  GoldenTextNode,
} from './types';

export interface GoldenTestCase {
  readonly group: string;
  readonly name: string;
  readonly run: (driver: GoldenDriver) => Promise<void> | void;
}

export type AddGoldenCase = (
  group: string,
  name: string,
  run: (driver: GoldenDriver) => Promise<void> | void
) => void;

export const p = (
  text: string,
  extra?: Record<string, unknown>
): GoldenElementNode => ({
  children: [{ text }],
  type: 'paragraph',
  ...extra,
});

export const getText = (
  nodes: readonly GoldenDescendant[],
  blockIdx = 0,
  leafIdx = 0
): string => {
  const block = nodes[blockIdx] as GoldenElementNode | undefined;
  if (!block || !Array.isArray(block.children)) return '';
  const leaf = block.children[leafIdx] as GoldenTextNode | undefined;
  return leaf?.text ?? '';
};

export const allText = (nodes: readonly GoldenDescendant[]): string =>
  nodes
    .map((n) => {
      if ('text' in n && typeof n.text === 'string') return n.text;
      if ('children' in n && Array.isArray(n.children)) {
        return allText(n.children);
      }
      return '';
    })
    .join('\n');

export const mulberry32 = (seed: number) => {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d_2b_79_f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t ^= t + Math.imul(t ^ (t >>> 7), 61 | t);
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
};
