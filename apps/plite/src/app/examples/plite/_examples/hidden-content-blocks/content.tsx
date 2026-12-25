import { useQueryStates } from 'nuqs';
import {
  nodeText,
  nodesGet,
  selectionSet,
  writeClipboardSelection,
} from 'platejs';
import type {
  DOMCoverageCopyPolicy,
  DOMCoverageSelectionPolicy,
} from 'platejs/dom';
import { EditorContent, useEditor } from 'platejs/react';
import { useCallback, useLayoutEffect, useMemo, useRef, useState } from 'react';

import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import { Separator } from '@/components/ui/separator';

import { replaceQueryOptions } from '../query-controls';
import { HIDDEN_CONTENT_STAGES } from './blocks';
import {
  HIDDEN_CONTENT_DOM_SPEC,
  HiddenBlocksContext,
  type HiddenBlocksState,
  copyPolicyOptions,
  hiddenContentQueryParsers,
  hiddenContentUrlKeys,
  selectionPolicyOptions,
} from './state';

const PolicyControls = <T extends string>({
  label,
  onChange,
  options,
  testId,
  value,
}: {
  label: string;
  onChange: (value: T) => void;
  options: readonly T[];
  testId: string;
  value: T;
}) => (
  <div className="flex flex-wrap items-center gap-1">
    <span className="mr-1 text-sm font-medium text-muted-foreground">
      {label}
    </span>
    {options.map((option) => (
      <Button
        aria-pressed={value === option}
        data-test-id={`${testId}-${option}`}
        key={option}
        onClick={() => {
          onChange(option);
        }}
        size="sm"
        type="button"
        variant={value === option ? 'default' : 'outline'}
      >
        {option}
      </Button>
    ))}
  </div>
);

export const HiddenContentBlocksContent = () => {
  const editor = useEditor();
  const [
    { accordionOpen, activeTab, collapsibleOpen, copyPolicy, selectionPolicy },
    setHiddenContentControls,
  ] = useQueryStates(hiddenContentQueryParsers, {
    ...replaceQueryOptions,
    urlKeys: hiddenContentUrlKeys,
  });
  const [copyPreview, setCopyPreview] = useState('');
  const editableRef = useRef<HTMLDivElement>(null);
  const [boundaryCount, setBoundaryCount] = useState(0);
  const setAccordionOpen = useCallback(
    (value: boolean) => {
      void setHiddenContentControls((current) => ({
        ...current,
        accordionOpen: value,
      }));
    },
    [setHiddenContentControls]
  );
  const setCollapsibleOpen = useCallback(
    (value: boolean) => {
      void setHiddenContentControls((current) => ({
        ...current,
        collapsibleOpen: value,
      }));
    },
    [setHiddenContentControls]
  );
  const setActiveTab = useCallback(
    (value: HiddenBlocksState['activeTab']) => {
      void setHiddenContentControls((current) => ({
        ...current,
        activeTab: value,
      }));
    },
    [setHiddenContentControls]
  );
  const setSelectionPolicy = useCallback(
    (value: DOMCoverageSelectionPolicy) => {
      void setHiddenContentControls((current) => ({
        ...current,
        selectionPolicy: value,
      }));
    },
    [setHiddenContentControls]
  );
  const setCopyPolicy = useCallback(
    (value: DOMCoverageCopyPolicy) => {
      void setHiddenContentControls((current) => ({
        ...current,
        copyPolicy: value,
      }));
    },
    [setHiddenContentControls]
  );
  const state = useMemo(
    () => ({
      accordionOpen,
      activeTab,
      collapsibleOpen,
      copyPolicy,
      selectionPolicy,
      setAccordionOpen,
      setActiveTab,
      setCollapsibleOpen,
    }),
    [
      accordionOpen,
      activeTab,
      collapsibleOpen,
      copyPolicy,
      setAccordionOpen,
      setActiveTab,
      setCollapsibleOpen,
      selectionPolicy,
    ]
  );

  useLayoutEffect(() => {
    const el = editableRef.current;
    const syncCount = () => {
      setBoundaryCount(
        el?.querySelectorAll('[data-editor-dom-coverage-boundary]').length ?? 0
      );
    };
    syncCount();
    if (!el || typeof MutationObserver === 'undefined') return undefined;
    const observer = new MutationObserver(syncCount);
    observer.observe(el, { childList: true, subtree: true });
    return () => observer.disconnect();
  }, [accordionOpen, activeTab, collapsibleOpen]);

  const selectAndCopy = useCallback(
    (path: number[]) => {
      editor.update((tx) => {
        const entry = nodesGet(tx, path);

        if (!entry) return;

        const [node] = entry;
        const text = nodeText(node);

        selectionSet(tx, {
          anchor: { offset: 0, path },
          focus: { offset: text.length, path },
        });
      });

      const data = new DataTransfer();

      writeClipboardSelection(editor, data);
      setCopyPreview(data.getData('text/plain'));
    },
    [editor]
  );

  return (
    <HiddenBlocksContext.Provider value={state}>
      <div className="flex flex-col gap-4">
        <Card contentEditable={false}>
          <CardHeader>
            <CardTitle>Hidden editor content</CardTitle>
            <CardDescription>
              Shadcn Accordion, Collapsible, and Tabs shells keep their UI
              mounted while Plite owns hidden editable descendants.
            </CardDescription>
          </CardHeader>
          <CardContent className="flex flex-wrap items-center gap-2">
            <Button
              data-test-id="toggle-accordion"
              onClick={() => {
                setAccordionOpen(!accordionOpen);
              }}
              size="sm"
              variant="outline"
            >
              Accordion
            </Button>
            <Button
              data-test-id="toggle-collapsible"
              onClick={() => {
                setCollapsibleOpen(!collapsibleOpen);
              }}
              size="sm"
              variant="outline"
            >
              Collapsible
            </Button>
            <Separator className="h-6" orientation="vertical" />
            <Button
              data-test-id="select-copy-accordion"
              onClick={() => {
                selectAndCopy([1, 0, 0]);
              }}
              size="sm"
              variant="secondary"
            >
              Copy accordion
            </Button>
            <Button
              data-test-id="select-copy-collapsible"
              onClick={() => {
                selectAndCopy([3, 0, 0]);
              }}
              size="sm"
              variant="secondary"
            >
              Copy collapsible
            </Button>
            <Button
              data-test-id="select-copy-details"
              onClick={() => {
                selectAndCopy([2, 1, 0]);
              }}
              size="sm"
              variant="secondary"
            >
              Copy details tab
            </Button>
            <Separator className="h-6" orientation="vertical" />
            <PolicyControls
              label="Selection"
              onChange={setSelectionPolicy}
              options={selectionPolicyOptions}
              testId="policy-selection"
              value={selectionPolicy}
            />
            <PolicyControls
              label="Copy"
              onChange={setCopyPolicy}
              options={copyPolicyOptions}
              testId="policy-copy"
              value={copyPolicy}
            />
          </CardContent>
        </Card>

        <EditorContent
          aria-label="Hidden content blocks editor"
          className="min-h-[220px] rounded-lg border border-border bg-background p-3"
          id="hidden-content-blocks-editor"
          placeholder="Write around hidden blocks..."
          ref={editableRef}
          domSpec={HIDDEN_CONTENT_DOM_SPEC}
          features={HIDDEN_CONTENT_STAGES}
          spellCheck
        />

        <div
          className="flex flex-wrap items-center gap-2"
          contentEditable={false}
        >
          <Badge variant="outline">
            <output data-test-id="hidden-content-copy-preview">
              {copyPreview || 'copy payload appears here'}
            </output>
          </Badge>
          <Badge variant="secondary">
            boundaries:{' '}
            <output data-test-id="hidden-content-boundary-count">
              {boundaryCount}
            </output>
          </Badge>
          <Badge variant="secondary">
            native:{' '}
            <output data-test-id="hidden-content-native-surface">
              {boundaryCount > 0 ? 'degraded' : 'complete'}
            </output>
          </Badge>
          <Badge variant="outline">
            selection:{' '}
            <output data-test-id="hidden-content-selection-policy">
              {selectionPolicy}
            </output>
          </Badge>
          <Badge variant="outline">
            copy:{' '}
            <output data-test-id="hidden-content-copy-policy">
              {copyPolicy}
            </output>
          </Badge>
        </div>
      </div>
    </HiddenBlocksContext.Provider>
  );
};
