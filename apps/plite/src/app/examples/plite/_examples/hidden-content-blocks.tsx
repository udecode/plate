import { parseAsBoolean, parseAsStringLiteral, useQueryStates } from 'nuqs';
import {
  definePlugin,
  schema,
  type ElementNode,
  isElementNode,
  nodeText,
  nodesGet,
  selectionSet,
  writeClipboardSelection,
  schemaContribution,
} from 'platejs';
import type {
  DOMCoverageCopyPolicy,
  DOMCoverageSelectionPolicy,
} from 'platejs/dom';
import { history } from 'platejs/history';
import {
  registryWidgetAdapter,
  EditorContent,
  type RenderElementProps,
  EditorRoot,
  useCreateEditor,
  useEditor,
} from 'platejs/react';
import React, {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Separator } from '@/components/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { replaceQueryOptions } from './query-controls';

type HiddenBlocksState = {
  accordionOpen: boolean;
  activeTab: 'details' | 'overview';
  collapsibleOpen: boolean;
  copyPolicy: DOMCoverageCopyPolicy;
  selectionPolicy: DOMCoverageSelectionPolicy;
  setAccordionOpen: (value: boolean) => void;
  setActiveTab: (value: 'details' | 'overview') => void;
  setCollapsibleOpen: (value: boolean) => void;
};

const tabOptions = ['overview', 'details'] as const;

const selectionPolicyOptions = [
  'skip',
  'model',
  'materialize',
] as const satisfies readonly DOMCoverageSelectionPolicy[];
const copyPolicyOptions = [
  'model',
  'exclude',
] as const satisfies readonly DOMCoverageCopyPolicy[];

const hiddenContentQueryParsers = {
  accordionOpen: parseAsBoolean.withDefault(false),
  activeTab: parseAsStringLiteral(tabOptions).withDefault('overview'),
  collapsibleOpen: parseAsBoolean.withDefault(false),
  copyPolicy: parseAsStringLiteral(copyPolicyOptions).withDefault('model'),
  selectionPolicy: parseAsStringLiteral(selectionPolicyOptions).withDefault(
    'skip'
  ),
};

const hiddenContentUrlKeys = {
  accordionOpen: 'accordion_open',
  activeTab: 'tab',
  collapsibleOpen: 'collapsible_open',
  copyPolicy: 'copy',
  selectionPolicy: 'selection',
};

const HiddenBlocksContext = React.createContext<HiddenBlocksState>({
  accordionOpen: false,
  activeTab: 'overview',
  collapsibleOpen: false,
  copyPolicy: 'model',
  selectionPolicy: 'skip',
  setAccordionOpen: () => {},
  setActiveTab: () => {},
  setCollapsibleOpen: () => {},
});

const HiddenContentChromeLabel = ({ label }: { label: string }) => (
  <span
    aria-hidden="true"
    className="editor-hidden-content-chrome-label"
    data-label={label}
  />
);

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

const HiddenContentBlocksContent = () => {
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
          stages={HIDDEN_CONTENT_STAGES}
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

const HiddenContentBlocksExample = () => {
  const editor = useCreateEditor({
    plugins: [history(), hiddenContentBlocks()],
    initialValue: [
      {
        type: 'paragraph',
        children: [{ text: 'Intro visible before hidden blocks.' }],
      },
      {
        type: 'accordion-block',
        children: [
          {
            type: 'paragraph',
            children: [{ text: 'Accordion secret alpha' }],
          },
          {
            type: 'paragraph',
            children: [{ text: 'Accordion secret beta' }],
          },
        ],
      },
      {
        type: 'tabs-block',
        children: [
          {
            tab: 'overview',
            type: 'tab-panel',
            children: [{ text: 'Overview tab visible text' }],
          },
          {
            tab: 'details',
            type: 'tab-panel',
            children: [{ text: 'Details tab hidden text' }],
          },
        ],
      },
      {
        type: 'collapsible-block',
        children: [
          {
            type: 'paragraph',
            children: [{ text: 'Collapsible hidden note' }],
          },
        ],
      },
      {
        type: 'paragraph',
        children: [{ text: 'Outro visible after hidden blocks.' }],
      },
    ] as ElementNode[],
  });

  return (
    <EditorRoot editor={editor}>
      <HiddenContentBlocksContent />
    </EditorRoot>
  );
};

const hiddenContentBlocks = () =>
  definePlugin({
    key: 'hiddenContentBlocks',
    build() {
      return [
        schemaContribution(
          {
            elements: {
              'accordion-block': {
                content: schema.content.openBlocks(),
                isolating: true,
              },
              'collapsible-block': {
                content: schema.content.openBlocks(),
                isolating: true,
              },
              'tab-panel': schema.element.textBlock({ isolating: true }),
              'tabs-block': {
                content: schema.content.openBlocks(),
                isolating: true,
              },
            },
          },
          'hiddenContentBlocks'
        ),
      ];
    },
  });

const AccordionBlock = ({
  attributes,
  children,
  slots,
}: RenderElementProps) => {
  const { accordionOpen, setAccordionOpen, copyPolicy, selectionPolicy } =
    React.useContext(HiddenBlocksContext);
  return (
    <div {...attributes} style={{ position: 'relative' }}>
      <Accordion
        collapsible
        onValueChange={(value) => {
          setAccordionOpen(value === 'body');
        }}
        type="single"
        value={accordionOpen ? 'body' : ''}
      >
        <AccordionItem value="body">
          <div contentEditable={false}>
            <AccordionTrigger
              aria-label="Accordion body"
              className="select-none"
              contentEditable={false}
              data-test-id="accordion-trigger"
            >
              <HiddenContentChromeLabel label="Accordion body" />
            </AccordionTrigger>
          </div>
          <AccordionContent forceMount>
            <slots.contentBoundary
              copyPolicy={copyPolicy}
              mounted={accordionOpen}
              onMaterialize={() => {
                setAccordionOpen(true);
              }}
              scope={{
                from: 0,
                to: React.Children.count(children) - 1,
                type: 'children',
              }}
              selectionPolicy={selectionPolicy}
            />
          </AccordionContent>
        </AccordionItem>
      </Accordion>
    </div>
  );
};

const CollapsibleBlock = ({
  attributes,
  children,
  slots,
}: RenderElementProps) => {
  const { collapsibleOpen, setCollapsibleOpen, copyPolicy, selectionPolicy } =
    React.useContext(HiddenBlocksContext);
  return (
    <div {...attributes} style={{ position: 'relative' }}>
      <Collapsible onOpenChange={setCollapsibleOpen} open={collapsibleOpen}>
        <div contentEditable={false}>
          <CollapsibleTrigger asChild>
            <Button
              aria-label="Collapsible note"
              className="my-2 select-none"
              contentEditable={false}
              data-test-id="collapsible-trigger"
              variant="outline"
            >
              <HiddenContentChromeLabel label="Collapsible note" />
            </Button>
          </CollapsibleTrigger>
        </div>
        <CollapsibleContent forceMount>
          <slots.contentBoundary
            copyPolicy={copyPolicy}
            mounted={collapsibleOpen}
            onMaterialize={() => {
              setCollapsibleOpen(true);
            }}
            scope={{
              from: 0,
              to: React.Children.count(children) - 1,
              type: 'children',
            }}
            selectionPolicy={selectionPolicy}
          />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
};

const TabsBlock = ({
  attributes,
  children,
  element,
  slots,
}: RenderElementProps) => {
  const { activeTab, setActiveTab, copyPolicy, selectionPolicy } =
    React.useContext(HiddenBlocksContext);
  const childNodes = React.Children.toArray(children);
  return (
    <div {...attributes} style={{ position: 'relative' }}>
      <Tabs
        onValueChange={(value) => {
          setActiveTab(value as HiddenBlocksState['activeTab']);
        }}
        value={activeTab}
      >
        <div contentEditable={false}>
          <TabsList className="select-none" contentEditable={false}>
            <TabsTrigger
              aria-label="Overview"
              className="select-none"
              contentEditable={false}
              data-test-id="tab-overview"
              value="overview"
            >
              <HiddenContentChromeLabel label="Overview" />
            </TabsTrigger>
            <TabsTrigger
              aria-label="Details"
              className="select-none"
              contentEditable={false}
              data-test-id="tab-details"
              value="details"
            >
              <HiddenContentChromeLabel label="Details" />
            </TabsTrigger>
          </TabsList>
        </div>
        {childNodes.map((child, index) => {
          const childElement = element.children[index];
          const tab =
            isElementNode(childElement) && childElement.tab === 'details'
              ? 'details'
              : 'overview';

          return (
            <TabsContent
              className="data-[state=inactive]:hidden"
              forceMount
              key={tab}
              value={tab}
            >
              {activeTab === tab ? (
                child
              ) : (
                <slots.contentBoundary
                  copyPolicy={copyPolicy}
                  mounted={false}
                  onMaterialize={({
                    rangeRole,
                    reason,
                  }: {
                    readonly rangeRole?: 'anchor' | 'focus';
                    readonly reason: 'input' | 'reveal' | 'selection';
                  }) => {
                    if (reason !== 'selection' || rangeRole === 'focus') {
                      setActiveTab(tab);
                    }
                  }}
                  scope={{ from: index, type: 'children' }}
                  selectionPolicy={selectionPolicy}
                />
              )}
            </TabsContent>
          );
        })}
      </Tabs>
    </div>
  );
};

const HIDDEN_CONTENT_DOM_SPEC = {
  element: ({ type }: { type: string }) =>
    type === 'paragraph' || type === 'tab-panel'
      ? { className: 'relative', tag: 'div' }
      : null,
};

const HIDDEN_CONTENT_STAGES = [
  registryWidgetAdapter({
    components: {
      'accordion-block': AccordionBlock,
      'collapsible-block': CollapsibleBlock,
      'tabs-block': TabsBlock,
    },
  }),
];

export default HiddenContentBlocksExample;
