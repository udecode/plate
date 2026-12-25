import type { RenderElementProps } from 'platejs/react';
import React from 'react';

import { CoverageContext, sectionBodyHidden } from './model';

const CoveragePlaceholder = ({
  children,
  label,
}: {
  children: React.ReactNode;
  label: string;
}) => (
  <span
    aria-label={label}
    className="editor-dom-coverage-placeholder"
    role="note"
  >
    {children}
  </span>
);

export const EdgeBoundary = ({ element, slots }: RenderElementProps) => {
  const { headerHidden, footerHidden } = React.useContext(CoverageContext);
  const header = element.type === 'header';
  return (
    <slots.contentBoundary
      boundaryId={header ? 'hidden-header' : 'hidden-footer'}
      mounted={header ? !headerHidden : !footerHidden}
      renderPlaceholder={() => (
        <CoveragePlaceholder
          label={
            header ? 'Hidden header placeholder' : 'Hidden footer placeholder'
          }
        >
          {header ? 'Header hidden' : 'Footer hidden'}
        </CoveragePlaceholder>
      )}
      scope={{ type: 'self' }}
    />
  );
};

export const SectionBoundary = ({
  attributes,
  children,
  element,
  slots,
}: RenderElementProps) => {
  const hidden = React.useContext(CoverageContext);
  const childNodes = React.Children.toArray(children);
  const name =
    element.type === 'section'
      ? 'Outer'
      : element.type === 'nested-section'
        ? 'Nested'
        : 'Deep';
  const id = name.toLowerCase();
  const key = sectionBodyHidden[element.type];

  return (
    <div {...attributes} style={{ position: 'relative' }}>
      <div className="editor-dom-coverage-summary" contentEditable={false}>
        {name} section
      </div>
      {childNodes[0]}
      <slots.contentBoundary
        boundaryId={`${id}-section-body`}
        mounted={!key || !hidden[key]}
        renderPlaceholder={() => (
          <CoveragePlaceholder label={`Collapsed ${id} section body`}>
            {name} body collapsed
          </CoveragePlaceholder>
        )}
        scope={{ from: 1, to: childNodes.length - 1, type: 'children' }}
      />
    </div>
  );
};
