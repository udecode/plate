'use client';

import { PointerPlugin } from 'platejs/dnd';
import { FieldPlugin } from 'platejs/field/react';
import { EditorRoot, useCreateEditor } from 'platejs/react';
import * as React from 'react';

import { useLocale } from '@/hooks/useLocale';
import { BasicBlocksKit } from '@/registry/components/editor/basic-blocks';
import { BasicMarksKit } from '@/registry/components/editor/basic-marks';
import { DateKit } from '@/registry/components/editor/date';
import {
  FieldElement,
  type FieldElementProps,
} from '@/registry/components/editor/field';
import { MarkdownKit } from '@/registry/components/editor/markdown';
import { MentionKit } from '@/registry/components/editor/mention';
import { TableKit } from '@/registry/components/editor/table';

import { type FieldDemoTab, FieldWorkspace } from './field-demo-tabs';
import { submitLease as submitLeaseCn } from './values/cn/field-submit-value';
import {
  formatFieldDisplayValue,
  submitLease,
} from './values/field-submit-value';

function LeaseFieldEn(props: FieldElementProps) {
  return (
    <FieldElement
      {...props}
      formatValue={(el) => formatFieldDisplayValue(el, submitLease)}
    />
  );
}

function LeaseFieldCn(props: FieldElementProps) {
  return (
    <FieldElement
      {...props}
      formatValue={(el) => formatFieldDisplayValue(el, submitLeaseCn)}
    />
  );
}

export default function FieldDemo({
  defaultTab = 'fill',
}: {
  defaultTab?: FieldDemoTab;
}) {
  const isCn = useLocale() === 'cn';
  const lease = isCn ? submitLeaseCn : submitLease;
  const editor = useCreateEditor({
    initialValue: lease.value,
    plugins: [
      PointerPlugin,
      ...BasicBlocksKit,
      ...BasicMarksKit,
      ...TableKit,
      ...DateKit,
      ...MentionKit,
      FieldPlugin.configure({
        component: isCn ? LeaseFieldCn : LeaseFieldEn,
        initialState: {
          fillRole: defaultTab === 'authoring' ? null : lease.tenant,
        },
      }),
      ...MarkdownKit,
    ],
  });

  return (
    <div className="mx-auto w-full max-w-4xl p-3 sm:p-4" data-slot="field-demo">
      <EditorRoot editor={editor}>
        <FieldWorkspace defaultTab={defaultTab} lease={lease} />
      </EditorRoot>
    </div>
  );
}
