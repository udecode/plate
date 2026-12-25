'use client';

import { Label } from '@/components/ui/label';
import {
  NativeSelect,
  NativeSelectOption,
} from '@/components/ui/native-select';
import { Separator } from '@/components/ui/separator';
import { Switch } from '@/components/ui/switch';

import { BoundedNumberInput } from '../bounded-number-input';
import {
  MAX_MEDIA_HEIGHT,
  MAX_STRESS_PAGES,
  MAX_TABLE_ROW_HEIGHT,
  MAX_TABLE_ROWS,
  type PaginationControls,
  type SetPaginationControls,
} from './controls';

export const PaginationControlsToolbar = ({
  controls,
  setControls,
}: {
  controls: PaginationControls;
  setControls: SetPaginationControls;
}) => (
  <div className="editor-pagination-toolbar">
    <div className="editor-pagination-toolbar-group">
      <span className="editor-pagination-switch-group">
        Paged
        <Switch
          aria-label="Paged"
          checked={controls.paged}
          onCheckedChange={(checked) =>
            setControls({ paged: Boolean(checked) })
          }
          onMouseDown={(event) => event.preventDefault()}
        />
      </span>
      <Separator className="h-6" orientation="vertical" />
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-preset">Preset</Label>
        <NativeSelect
          className="w-24"
          id="pagination-preset"
          onChange={(event) =>
            setControls({
              preset: event.currentTarget.value as PaginationControls['preset'],
            })
          }
          value={controls.preset}
        >
          <NativeSelectOption value="a4">A4</NativeSelectOption>
          <NativeSelectOption value="letter">Letter</NativeSelectOption>
        </NativeSelect>
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-margins">Margins</Label>
        <BoundedNumberInput
          className="w-20"
          id="pagination-margins"
          max={240}
          min={48}
          onValueChange={(margins) => {
            setControls({ margins });
          }}
          step={12}
          value={controls.margins}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-rows">Rows</Label>
        <BoundedNumberInput
          className="w-24"
          id="pagination-rows"
          max={MAX_TABLE_ROWS}
          min={8}
          onValueChange={(tableRows) => {
            setControls({ tableRows });
          }}
          value={controls.tableRows}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-row-height">Row px</Label>
        <BoundedNumberInput
          className="w-20"
          id="pagination-row-height"
          max={MAX_TABLE_ROW_HEIGHT}
          min={28}
          onValueChange={(tableRowHeight) => {
            setControls({ tableRowHeight });
          }}
          step={4}
          value={controls.tableRowHeight}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-media-height">Media px</Label>
        <BoundedNumberInput
          className="w-24"
          id="pagination-media-height"
          max={MAX_MEDIA_HEIGHT}
          min={120}
          onValueChange={(mediaHeight) => {
            setControls({ mediaHeight });
          }}
          step={40}
          value={controls.mediaHeight}
        />
      </span>
      <span className="editor-pagination-label">
        <Label htmlFor="pagination-rich-stress">Stress pages</Label>
        <BoundedNumberInput
          className="w-24"
          id="pagination-rich-stress"
          max={MAX_STRESS_PAGES}
          min={0}
          onValueChange={(stressPages) => {
            setControls({ stressPages });
          }}
          step={10}
          value={controls.stressPages}
        />
      </span>
    </div>
    <div className="editor-pagination-toolbar-group">
      <Separator className="h-6" orientation="vertical" />
      <span className="editor-pagination-switch-group">
        Debug
        <Switch
          aria-label="Debug"
          checked={controls.debugFrames}
          onCheckedChange={(checked) =>
            setControls({ debugFrames: Boolean(checked) })
          }
        />
      </span>
    </div>
  </div>
);
