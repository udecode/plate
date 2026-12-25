import { parseAsBoolean } from 'nuqs';
import {
  InsertBreak,
  definePlugin,
  definePluginCompartment,
  isElementNode,
  nodesAbove,
  nodesGet,
  nodesInsert,
  nodesParent,
  override,
  pathNext,
  pointsStart,
  rangeIsCollapsed,
  schema,
  schemaContribution,
  selectionGet,
  selectionSet,
} from 'platejs';
import { createContext } from 'react';

export const hiddenBodyPath = [2, 1, 0];

export type HiddenBoundaryState = {
  deepHidden: boolean;
  footerHidden: boolean;
  headerHidden: boolean;
  innerHidden: boolean;
  outerHidden: boolean;
};

export const hiddenBoundaryQueryParsers = {
  deepHidden: parseAsBoolean.withDefault(true),
  footerHidden: parseAsBoolean.withDefault(true),
  headerHidden: parseAsBoolean.withDefault(true),
  innerHidden: parseAsBoolean.withDefault(true),
  outerHidden: parseAsBoolean.withDefault(true),
};

export const hiddenBoundaryUrlKeys = {
  deepHidden: 'deep_hidden',
  footerHidden: 'footer_hidden',
  headerHidden: 'header_hidden',
  innerHidden: 'inner_hidden',
  outerHidden: 'outer_hidden',
};

export const sectionBodyHidden: Partial<
  Record<string, keyof HiddenBoundaryState>
> = {
  'deep-section': 'deepHidden',
  'nested-section': 'innerHidden',
  section: 'outerHidden',
};

export const CoverageContext = createContext<HiddenBoundaryState>({
  deepHidden: true,
  footerHidden: true,
  headerHidden: true,
  innerHidden: true,
  outerHidden: true,
});

export const isolateHiddenContent = definePlugin({
  key: 'domCoverageIsolating',
  build() {
    return [
      schemaContribution(
        {
          elements: {
            'deep-section': {
              content: schema.content.openBlocks(),
              isolating: true,
            },
            footer: schema.element.textBlock({ isolating: true }),
            header: schema.element.textBlock({ isolating: true }),
            'nested-section': {
              content: schema.content.openBlocks(),
              isolating: true,
            },
            section: { content: schema.content.openBlocks(), isolating: true },
          },
        },
        'domCoverageIsolating'
      ),
    ];
  },
});

export const hiddenSectionEnterSlot = definePluginCompartment(
  'domCoverageHiddenEnter'
);

export const exitHiddenSectionOnEnter = (hidden: HiddenBoundaryState) =>
  definePlugin({
    key: 'domCoverageHiddenEnter',
    build: () => [
      override(InsertBreak, ({ next, tx }) => {
        const selection = selectionGet(tx);

        if (!selection || !rangeIsCollapsed(selection)) return next();

        const summary = nodesAbove(tx, {
          match: (node) => isElementNode(node) && node.type === 'summary',
        });
        const section = summary && nodesParent(tx, summary[1]);
        const hiddenKey =
          section && isElementNode(section[0])
            ? sectionBodyHidden[section[0].type]
            : undefined;

        if (!section || !hiddenKey || !hidden[hiddenKey]) return next();

        const nextPath = pathNext(section[1]);
        const point = nodesGet(tx, nextPath)
          ? pointsStart(tx, nextPath)
          : undefined;

        if (point) {
          selectionSet(tx, point);
          return true;
        }

        nodesInsert(
          tx,
          { children: [{ text: '' }], type: 'paragraph' },
          { at: nextPath, select: true }
        );
        return true;
      }),
    ],
  });
