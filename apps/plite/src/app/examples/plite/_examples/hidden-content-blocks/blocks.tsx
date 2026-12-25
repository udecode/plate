import { isElementNode } from 'platejs';
import { registryWidgetAdapter, type RenderElementProps } from 'platejs/react';
import React from 'react';

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from '@/components/ui/accordion';
import { Button } from '@/components/ui/button';
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';

import { HiddenBlocksContext, type HiddenBlocksState } from './state';

const HiddenContentChromeLabel = ({ label }: { label: string }) => (
  <span
    aria-hidden="true"
    className="editor-hidden-content-chrome-label"
    data-label={label}
  />
);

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

export const HIDDEN_CONTENT_STAGES = [
  registryWidgetAdapter({
    components: {
      'accordion-block': AccordionBlock,
      'collapsible-block': CollapsibleBlock,
      'tabs-block': TabsBlock,
    },
  }),
];
