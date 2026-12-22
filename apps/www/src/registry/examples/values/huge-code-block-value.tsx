/** @jsxRuntime classic */
/** @jsx jsx */

import { jsx } from '@platejs/test';

jsx;

export const HUGE_CODE_BLOCK_LINE_COUNT = 10_000;

export const codeBlockPreviewValue = createCodeBlockValue(
  1000,
  'Webhook Event Preview'
);

export const hugeCodeBlockValue = createCodeBlockValue(
  HUGE_CODE_BLOCK_LINE_COUNT,
  'Webhook Event Registry'
);

function createCodeBlockValue(lineCount: number, title: string) {
  const text = Array.from({ length: lineCount }, (_value, index) => {
    const id = String(index + 1).padStart(5, '0');

    return `export const route${id} = defineRoute('/v1/events/${id}', { retries: 3 });`;
  }).join('\n');

  return (
    <fragment>
      <hheading level={2}>{title}</hheading>
      <hp>{lineCount.toLocaleString()} lines of TypeScript.</hp>
      <hcodeblock
        language="typescript"
        meta='title="generated/event-registry.ts"'
      >
        {text}
      </hcodeblock>
      <hp>Generated from the event catalog.</hp>
    </fragment>
  );
}
