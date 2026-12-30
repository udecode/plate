'use client';

import type { ComponentType } from 'react';

import CustomPlaceholderExample from '../_examples/custom-placeholder';
import EditableVoidsExample from '../_examples/editable-voids';
import PlainTextExample from '../_examples/plaintext';
import RichTextExample from '../_examples/richtext';
import SchemaReconfigurationExample from '../_examples/schema-reconfiguration';
import {
  EXAMPLE_NAMES_AND_PATHS,
  type PliteExampleId,
} from '../plite-example-registry';

const exampleLabels = new Map<PliteExampleId, string>(
  EXAMPLE_NAMES_AND_PATHS.map(([name, slug]) => [slug, name])
);

const exampleComponents: Record<PliteExampleId, ComponentType> = {
  'custom-placeholder': CustomPlaceholderExample,
  'editable-voids': EditableVoidsExample,
  plaintext: PlainTextExample,
  richtext: RichTextExample,
  'schema-reconfiguration': SchemaReconfigurationExample,
};

export function PliteExampleClient({
  exampleId,
}: {
  exampleId: PliteExampleId;
}) {
  const Example = exampleComponents[exampleId];
  const title = exampleLabels.get(exampleId) ?? exampleId;

  return (
    <main
      data-editor-example={exampleId}
      data-editor-scope="device-route"
      style={{ margin: '0 auto', maxWidth: 960, padding: '24px 16px' }}
    >
      <h1>{title}</h1>
      <Example />
    </main>
  );
}
