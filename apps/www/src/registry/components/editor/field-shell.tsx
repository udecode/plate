'use no memo';

import {
  type FieldElement as FieldElementNode,
  FieldPlugin,
  fillsField,
} from 'platejs/field';
import { type EditorElementProps, EditorElement } from 'platejs/static';
import * as React from 'react';

import { formatWordFieldFallback } from './word-field-format';

const optionLabel = (
  options:
    | ReadonlyArray<Readonly<{ label: string; value: string }>>
    | undefined,
  entry: unknown
) => {
  if (!options) return undefined;

  const index = options.findIndex((option) => option.value === entry);

  if (index === -1) return undefined;

  const { label } = options[index];

  return label.trim().length > 0 ? label : `Option ${index + 1}`;
};

export type FieldElementStaticProps = EditorElementProps & {
  renderFieldStatic?: (
    element: EditorElementProps['element']
  ) => React.ReactNode | undefined;
};

export function FieldElementStatic({
  renderFieldStatic,
  ...props
}: FieldElementStaticProps) {
  const { element } = props;
  const fieldElement = element as unknown as FieldElementNode;
  const { kind, options, value, wordInstruction } = fieldElement;
  const custom = renderFieldStatic?.(element);
  let shown: React.ReactNode = custom;

  if (shown === undefined) {
    shown = (
      <span
        aria-label="Blank"
        className="inline-block h-4 w-24 border-b border-current"
        role="img"
      />
    );

    if (kind === 'checkbox') {
      shown = (
        <span
          aria-label={value === true ? 'Ticked' : 'Not ticked'}
          className="inline-flex size-3.5 items-center justify-center rounded-[3px] border border-current align-middle"
          role="img"
        >
          {value === true && (
            <svg
              aria-hidden="true"
              className="size-3"
              fill="none"
              stroke="currentColor"
              strokeLinecap="round"
              strokeLinejoin="round"
              strokeWidth={2}
              viewBox="0 0 24 24"
            >
              <path d="M20 6 9 17l-5-5" />
            </svg>
          )}
        </span>
      );
    } else if (fillsField(fieldElement, value)) {
      shown = Array.isArray(value) ? (
        value.map((entry) => optionLabel(options, entry) ?? entry).join(', ')
      ) : kind === 'choice' ? (
        optionLabel(options, value)
      ) : kind === 'signature' || kind === 'initials' ? (
        <span className="font-serif italic">{String(value)}</span>
      ) : (
        String(value)
      );
    } else if (typeof wordInstruction === 'string' && wordInstruction.trim()) {
      const trimmed = wordInstruction.trim();
      const keyword = trimmed.split(/\s+/u, 1)[0]?.toUpperCase() ?? '';
      shown = formatWordFieldFallback(trimmed, keyword, value);
    }
  }

  return (
    <EditorElement as="span" className="inline-block" {...props}>
      <span>{shown}</span>
      {props.children}
    </EditorElement>
  );
}

export const BaseFieldKit = [
  FieldPlugin.configure({ component: FieldElementStatic }),
];
