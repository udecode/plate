import { parseAsBoolean, parseAsStringLiteral } from 'nuqs';
import { definePlugin, schema, schemaContribution } from 'platejs';
import { createContext } from 'react';

export type DOMCoverageCopyPolicy = 'exclude' | 'model';
export type DOMCoverageSelectionPolicy = 'materialize' | 'model' | 'skip';

export type HiddenBlocksState = {
  accordionOpen: boolean;
  activeTab: 'details' | 'overview';
  collapsibleOpen: boolean;
  copyPolicy: DOMCoverageCopyPolicy;
  selectionPolicy: DOMCoverageSelectionPolicy;
  setAccordionOpen: (value: boolean) => void;
  setActiveTab: (value: 'details' | 'overview') => void;
  setCollapsibleOpen: (value: boolean) => void;
};

export const tabOptions = ['overview', 'details'] as const;

export const selectionPolicyOptions = [
  'skip',
  'model',
  'materialize',
] as const satisfies readonly DOMCoverageSelectionPolicy[];

export const copyPolicyOptions = [
  'model',
  'exclude',
] as const satisfies readonly DOMCoverageCopyPolicy[];

export const hiddenContentQueryParsers = {
  accordionOpen: parseAsBoolean.withDefault(false),
  activeTab: parseAsStringLiteral(tabOptions).withDefault('overview'),
  collapsibleOpen: parseAsBoolean.withDefault(false),
  copyPolicy: parseAsStringLiteral(copyPolicyOptions).withDefault('model'),
  selectionPolicy: parseAsStringLiteral(selectionPolicyOptions).withDefault(
    'skip'
  ),
};

export const hiddenContentUrlKeys = {
  accordionOpen: 'accordion_open',
  activeTab: 'tab',
  collapsibleOpen: 'collapsible_open',
  copyPolicy: 'copy',
  selectionPolicy: 'selection',
};

export const HiddenBlocksContext = createContext<HiddenBlocksState>({
  accordionOpen: false,
  activeTab: 'overview',
  collapsibleOpen: false,
  copyPolicy: 'model',
  selectionPolicy: 'skip',
  setAccordionOpen: () => {},
  setActiveTab: () => {},
  setCollapsibleOpen: () => {},
});

export const hiddenContentBlocks = () =>
  definePlugin({
    key: 'hiddenContentBlocks',
    build() {
      return [
        schemaContribution(
          {
            elements: {
              'accordion-block': {
                content: schema.content.openBlocks(),
                isolating: true,
              },
              'collapsible-block': {
                content: schema.content.openBlocks(),
                isolating: true,
              },
              'tab-panel': schema.element.textBlock({ isolating: true }),
              'tabs-block': {
                content: schema.content.openBlocks(),
                isolating: true,
              },
            },
          },
          'hiddenContentBlocks'
        ),
      ];
    },
  });

export const HIDDEN_CONTENT_DOM_SPEC = {
  element: ({ type }: { type: string }) =>
    type === 'paragraph' || type === 'tab-panel'
      ? { className: 'relative', tag: 'div' }
      : null,
};
