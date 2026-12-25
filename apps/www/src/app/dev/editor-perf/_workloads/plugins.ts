import { definePlugin, property, schema, schemaContribution } from 'platejs';

import type { EditorPerfPluginSetId } from '../plugin-census';
import type { EditorPerfWorkloadId } from '../workloads';

const BenchmarkHeadingSchema = definePlugin({
  key: 'benchmarkHeadingSchema',
  build() {
    return [
      schemaContribution(
        {
          element: {
            ...schema.element.textBlock(),
            properties: {
              level: property.number({ default: 1 }),
            },
            type: 'heading',
          },
        },
        'benchmarkHeadingSchema'
      ),
    ];
  },
});

const BenchmarkBlockquoteSchema = definePlugin({
  key: 'benchmarkBlockquoteSchema',
  build() {
    return [
      schemaContribution(
        { element: { ...schema.element.textBlock(), type: 'blockquote' } },
        'benchmarkBlockquoteSchema'
      ),
    ];
  },
});

const BenchmarkFallbackSchema = definePlugin({
  key: 'benchmarkFallbackSchema',
  build() {
    return [
      schemaContribution(
        { element: { ...schema.element.textBlock(), type: 'quote' } },
        'benchmarkFallbackSchema'
      ),
    ];
  },
});

const BenchmarkCodeSchema = definePlugin({
  key: 'benchmarkCodeSchema',
  build() {
    return [
      schemaContribution(
        { properties: { code: schema.textProperty(property.boolean()) } },
        'benchmarkCodeSchema'
      ),
    ];
  },
});

const BenchmarkDenseInlinePropsSchema = definePlugin({
  key: 'benchmarkDenseInlineProps',
  build() {
    return [
      schemaContribution(
        {
          properties: {
            commentId: schema.textProperty(property.string()),
            search: schema.textProperty(property.string()),
            tokenCount: schema.textProperty(property.number()),
          },
        },
        'benchmarkDenseInlineProps'
      ),
    ];
  },
});

export function getEditorPerfWorkloadPlugins(
  workloadId: EditorPerfWorkloadId,
  plugins: EditorPerfPluginSetId = 'none'
) {
  const workloadPlugins = [];

  // Minimal editor lanes still validate the same document as plugin lanes.
  if (
    (workloadId === 'huge-mixed-block' ||
      workloadId === 'huge-heading' ||
      workloadId === 'huge-paragraph-fallback') &&
    plugins !== 'basic' &&
    plugins !== 'basic-aligned' &&
    plugins !== 'heading-only'
  ) {
    workloadPlugins.push(BenchmarkHeadingSchema);
  }
  if (
    workloadId === 'huge-blockquote' &&
    plugins !== 'basic' &&
    plugins !== 'basic-aligned' &&
    plugins !== 'blockquote-only'
  ) {
    workloadPlugins.push(BenchmarkBlockquoteSchema);
  }
  if (workloadId === 'huge-paragraph-fallback') {
    workloadPlugins.push(BenchmarkFallbackSchema);
  }
  if (
    workloadId === 'huge-code' &&
    plugins !== 'basic' &&
    plugins !== 'basic-aligned' &&
    plugins !== 'code-only'
  ) {
    workloadPlugins.push(BenchmarkCodeSchema);
  }
  if (workloadId === 'huge-dense-inline-props') {
    workloadPlugins.push(BenchmarkDenseInlinePropsSchema);
  }

  return workloadPlugins;
}
