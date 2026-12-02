'use client';

import type { EditorDocumentValue } from 'platejs';
import { EditorRoot, useCreateEditor, useEditorSelector } from 'platejs/react';
import * as React from 'react';

import { Button } from '@/components/ui/button';
import {
  Editor,
  EditorContainer,
  EditorFrame,
} from '@/registry/components/editor/editor';
import { FieldToolbarButton } from '@/registry/components/editor/field-toolbar-button';
import {
  TemplateIntakeView,
  TemplateKit,
  TemplateMailMergePanel,
  TemplateToolbarButton,
} from '@/registry/components/editor/template';
import type {
  TemplateDocumentInput,
  TemplateMergeRow,
} from '@/registry/components/editor/template-compiler';
import { Toolbar } from '@/registry/components/editor/toolbar';

const INITIAL_MSA_TEMPLATE: EditorDocumentValue = {
  children: [
    {
      children: [{ text: 'Master Service Agreement: {{company_name}}' }],
      id: 'msa-title',
      level: 1,
      type: 'heading',
    },
    {
      children: [
        { text: 'Prepared for ' },
        {
          children: [{ text: '' }],
          fieldId: 'f-company',
          kind: 'text',
          label: 'Company Name',
          name: 'company_name',
          required: true,
          role: 'app',
          type: 'field',
        },
        { text: ' · Effective Date: {{effective_date}} · Governing Region: ' },
        { bold: true, text: '{{jurisdiction}}' },
      ],
      id: 'msa-header',
      locked: true,
      type: 'paragraph',
    },
    {
      children: [
        {
          children: [{ text: 'EU Customers: GDPR Data Processing Addendum' }],
          id: 'msa-gdpr-summary',
          type: 'summary',
        },
        {
          children: [
            {
              text: 'Processor handles personal data exclusively under GDPR Article 28 Standard Contractual Clauses for {{company_name}}.',
            },
          ],
          id: 'msa-gdpr-body',
          type: 'paragraph',
        },
      ],
      id: 'msa-gdpr-clause',
      locked: true,
      templateRule: {
        if: { op: 'equals', value: 'EU', var: 'jurisdiction' },
      },
      type: 'details',
    },
    {
      children: [
        {
          children: [
            {
              text: 'Standard Terms: This Agreement is governed by the laws of the State of Delaware without regard to conflict-of-laws rules.',
            },
          ],
          id: 'msa-us-body',
          type: 'paragraph',
        },
      ],
      id: 'msa-us-clause',
      locked: true,
      templateRule: {
        else: true,
      },
      type: 'blockquote',
    },
    {
      children: [{ text: 'Order Schedule' }],
      id: 'msa-pricing-h2',
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          children: [
            {
              children: [
                { children: [{ text: 'Deliverable' }], type: 'paragraph' },
              ],
              header: true,
              type: 'tableCell',
            },
            {
              children: [
                { children: [{ text: 'Annual Fee' }], type: 'paragraph' },
              ],
              header: true,
              type: 'tableCell',
            },
            {
              children: [{ children: [{ text: 'Seats' }], type: 'paragraph' }],
              header: true,
              type: 'tableCell',
            },
          ],
          id: 'msa-tbl-head',
          type: 'tableRow',
        },
        {
          children: [
            {
              children: [
                {
                  children: [{ text: '{{item.description}}' }],
                  id: 'msa-row-desc',
                  type: 'paragraph',
                },
              ],
              id: 'msa-td-desc',
              type: 'tableCell',
            },
            {
              children: [
                {
                  children: [{ text: '{{item.price}}' }],
                  id: 'msa-row-price',
                  type: 'paragraph',
                },
              ],
              id: 'msa-td-price',
              type: 'tableCell',
            },
            {
              children: [
                {
                  children: [
                    { text: '' },
                    {
                      children: [{ text: '' }],
                      fieldId: 'f-seats',
                      kind: 'number',
                      label: 'Approved Seats',
                      name: 'seats',
                      required: true,
                      role: 'client',
                      type: 'field',
                    },
                    { text: '' },
                  ],
                  id: 'msa-row-seats',
                  type: 'paragraph',
                },
              ],
              id: 'msa-td-seats',
              type: 'tableCell',
            },
          ],
          id: 'msa-tbl-repeat-row',
          templateRule: { as: 'item', repeat: 'line_items' },
          type: 'tableRow',
        },
      ],
      id: 'msa-pricing-table',
      type: 'table',
    },
    {
      children: [
        { text: 'Vendor Signer: ' },
        {
          children: [{ text: '' }],
          fieldId: 'f-vendor-sig',
          kind: 'signature',
          label: 'Vendor Signer',
          name: 'vendor_signature',
          required: true,
          role: 'vendor',
          type: 'field',
        },
        { text: '   Client Signer: ' },
        {
          children: [{ text: '' }],
          fieldId: 'f-client-sig',
          kind: 'signature',
          label: 'Client Signer',
          name: 'client_signature',
          required: true,
          role: 'client',
          type: 'field',
        },
      ],
      id: 'msa-signatures',
      locked: true,
      type: 'paragraph',
    },
  ],
};

const INITIAL_INTAKE_DATA: Readonly<Record<string, unknown>> = {
  company_name: 'Acme GmbH',
  effective_date: '2026-12-15',
  jurisdiction: 'EU',
  line_items: [
    { description: 'Plate Business Security Kernel', price: '$4,990/yr' },
    { description: 'plate verify CI Suite', price: 'Included' },
  ],
};

const SAMPLE_MERGE_ROWS: readonly TemplateMergeRow[] = [
  {
    data: {
      company_name: 'Acme GmbH',
      effective_date: '2026-12-15',
      jurisdiction: 'EU',
      line_items: [
        { description: 'Plate Business Security Kernel', price: '$4,990/yr' },
      ],
    },
    recipientId: 'Acme GmbH',
  },
  {
    data: {
      company_name: 'Northwind Labs Inc.',
      effective_date: '2026-12-20',
      jurisdiction: 'US',
      line_items: [
        { description: 'Plate Pro Blueprints', price: '$1,490/yr' },
        { description: 'Cloudflare Worker Deploy Pack', price: 'Included' },
      ],
    },
    recipientId: 'Northwind Labs',
  },
  {
    data: {
      company_name: 'Kestrel Systems GmbH',
      effective_date: '2027-01-05',
      jurisdiction: 'EU',
      line_items: [
        { description: 'Plate Enterprise Suite', price: '$6,400/yr' },
        { description: 'Dedicated Support SLA', price: '$1,200/yr' },
      ],
    },
    recipientId: 'Kestrel Systems',
  },
];

type DemoTab = 'author' | 'intake' | 'merge';

const DEMO_TABS: ReadonlyArray<{ id: DemoTab; label: string }> = [
  { id: 'author', label: 'Author' },
  { id: 'intake', label: 'Fill & sign' },
  { id: 'merge', label: 'Mail merge' },
];

function TemplateDemoTabs({
  activeTab,
  onTabChange,
}: {
  activeTab: DemoTab;
  onTabChange: (tab: DemoTab) => void;
}) {
  const liveTemplate = useEditorSelector(
    (editor) => editor.read.value() as TemplateDocumentInput,
    { dependsOn: 'document' }
  );

  return (
    <EditorFrame
      className="overflow-hidden rounded-lg border bg-background"
      data-slot="template-demo"
    >
      <Toolbar className="flex flex-wrap items-center justify-between gap-2 border-b bg-muted/30 px-2.5 py-1.5">
        <div
          aria-label="Template workflow views"
          className="flex flex-wrap items-center gap-1"
          role="tablist"
        >
          {DEMO_TABS.map((tab) => (
            <Button
              key={tab.id}
              aria-selected={activeTab === tab.id}
              className="h-7 px-2.5 text-xs"
              role="tab"
              size="sm"
              type="button"
              variant={activeTab === tab.id ? 'secondary' : 'ghost'}
              onClick={() => onTabChange(tab.id)}
            >
              {tab.label}
            </Button>
          ))}
        </div>

        {activeTab === 'author' && (
          <div className="ms-auto flex items-center gap-1">
            <TemplateToolbarButton />
            <FieldToolbarButton />
          </div>
        )}
      </Toolbar>

      {activeTab === 'author' && (
        <EditorContainer className="h-[520px]">
          <Editor variant="demo" />
        </EditorContainer>
      )}

      {activeTab === 'intake' && (
        <div className="p-4">
          <TemplateIntakeView
            initialData={INITIAL_INTAKE_DATA}
            template={liveTemplate}
          />
        </div>
      )}

      {activeTab === 'merge' && (
        <div className="p-4">
          <TemplateMailMergePanel
            initialRows={SAMPLE_MERGE_ROWS}
            template={liveTemplate}
          />
        </div>
      )}
    </EditorFrame>
  );
}

export default function TemplateDemo() {
  const [activeTab, setActiveTab] = React.useState<DemoTab>('author');
  const editor = useCreateEditor({
    initialValue: INITIAL_MSA_TEMPLATE,
    plugins: TemplateKit,
  });

  return (
    <div className="mx-auto max-w-6xl p-4">
      <EditorRoot editor={editor}>
        <TemplateDemoTabs activeTab={activeTab} onTabChange={setActiveTab} />
      </EditorRoot>
    </div>
  );
}
