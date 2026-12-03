'use client';

import * as React from 'react';

import { TableIoWorkbench } from '@/registry/components/editor/records-tableio';
import {
  TABLEIO_COLUMN_FORMATS,
  TABLEIO_SOURCES,
  TABLEIO_WORKBOOK_NAME,
  TABLEIO_WORKSPACE,
} from '@/registry/examples/values/tableio-presets';

export default function TableIoDemo() {
  return (
    <div className="w-full" data-slot="table-io-demo">
      <div className="mx-auto w-full max-w-6xl p-4">
        <TableIoWorkbench
          baseline={TABLEIO_WORKSPACE}
          columnFormats={TABLEIO_COLUMN_FORMATS}
          sources={TABLEIO_SOURCES}
          title={TABLEIO_WORKBOOK_NAME}
        />
      </div>
    </div>
  );
}
