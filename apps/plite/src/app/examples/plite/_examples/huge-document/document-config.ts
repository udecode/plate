import { faker } from '@faker-js/faker';
import { parseAsBoolean, parseAsString, parseAsStringLiteral } from 'nuqs';
import type { Value } from 'platejs';

import { parseAsBoundedInteger } from '../query-controls';

export interface Config {
  blocks: number;
  contentVisibilityMode: 'none' | 'element';
  documentSeed: string;
  editorHeight: number;
  renderingMode: 'complete' | 'virtualized';
  virtualizedOverscan: number;
  showSelectedHeadings: boolean;
  strictMode: boolean;
  virtualizedEstimatedBlockSize: number;
}

export type SetConfig = (partialConfig: Partial<Config>) => void;

export const blocksOptions = [
  2, 1000, 2500, 5000, 7500, 10_000, 15_000, 20_000, 25_000, 30_000, 40_000,
  50_000, 100_000, 200_000,
];

export const formatBlocksOption = (blocks: number) =>
  new Intl.NumberFormat('en-US').format(blocks);

const contentVisibilityModeOptions = ['none', 'element'] as const;
const renderingModeOptions = ['complete', 'virtualized'] as const;

export const toContentVisibilityMode = (
  value: string
): Config['contentVisibilityMode'] =>
  value === 'element' ? 'element' : 'none';

export const hugeDocumentQueryParsers = {
  blocks: parseAsBoundedInteger(1, 200_000).withDefault(10_000),
  contentVisibilityMode: parseAsStringLiteral(
    contentVisibilityModeOptions
  ).withDefault('none'),
  documentSeed: parseAsString.withDefault('default'),
  renderingMode: parseAsStringLiteral(renderingModeOptions)
    .withDefault('virtualized')
    .withOptions({ clearOnDefault: false }),
  virtualizedOverscan: parseAsBoundedInteger(0, 1000).withDefault(0),
  editorHeight: parseAsBoundedInteger(120, 2000).withDefault(420),
  showSelectedHeadings: parseAsBoolean.withDefault(false),
  strictMode: parseAsBoolean.withDefault(false),
  virtualizedEstimatedBlockSize: parseAsBoundedInteger(1, 1000).withDefault(48),
};

export const hugeDocumentUrlKeys = {
  contentVisibilityMode: 'content_visibility',
  documentSeed: 'seed',
  renderingMode: 'rendering',
  virtualizedOverscan: 'overscan',
  editorHeight: 'editor_height',
  showSelectedHeadings: 'selected_headings',
  strictMode: 'strict',
  virtualizedEstimatedBlockSize: 'estimated_block_size',
};

const cachedInitialValueBySeed = new Map<string, Value>();
const maxCachedInitialValueBlocks = 50_000;

const getNumericDocumentSeed = (seed: string) =>
  seed === 'default'
    ? 1
    : Array.from(seed).reduce(
        (value, character) =>
          (Math.imul(value, 31) + character.charCodeAt(0)) >>> 0,
        0
      );

const generateInitialValue = (blocks: number, seed: string) => {
  const initialValue: Array<Value[number]> = [];
  faker.seed(getNumericDocumentSeed(seed));

  for (let i = 0; i < blocks; i++) {
    if (i % 100 === 0) {
      initialValue.push({
        type: 'heading-one',
        children: [{ text: faker.lorem.sentence() }],
      });
    } else {
      initialValue.push({
        type: 'paragraph',
        children: [{ text: faker.lorem.paragraph() }],
      });
    }
  }

  return initialValue;
};

export const getInitialValue = (blocks: number, seed: string) => {
  if (blocks > maxCachedInitialValueBlocks) {
    return generateInitialValue(blocks, seed);
  }

  const cachedInitialValue = cachedInitialValueBySeed.get(seed);

  if (cachedInitialValue && cachedInitialValue.length >= blocks) {
    return cachedInitialValue.slice(0, blocks);
  }

  const initialValue = generateInitialValue(blocks, seed);

  cachedInitialValueBySeed.set(seed, initialValue);

  return initialValue.slice();
};

export const fallbackInitialValue: Value = [
  {
    type: 'paragraph',
    children: [{ text: '' }],
  },
];
