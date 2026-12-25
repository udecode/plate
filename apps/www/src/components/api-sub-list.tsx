'use client';

import * as React from 'react';

import { apiItemAnchor } from '@/lib/docs-anchors';

import { APIAnchor, APIContext } from './api-list-anchor';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from './ui/accordion';
import { Card } from './ui/card';

export function APISubListItem({
  children,
  name,
  optional,
  parent,
  required,
  type,
}: {
  children: React.ReactNode;
  name: string;
  parent: string;
  type: string;
  optional?: boolean;
  required?: boolean;
}) {
  const { listType, name: contextName } = React.useContext(APIContext);

  const id = contextName
    ? apiItemAnchor(contextName, listType, parent, name)
    : undefined;

  return (
    <div className="border-t border-t-border p-3">
      <h4 className="relative min-w-0 py-2 font-mono leading-snug font-semibold tracking-tight wrap-anywhere">
        {id && <APIAnchor className="top-2.5" id={id} />}
        <span className="font-semibold text-muted-foreground">{parent}.</span>
        <span className="font-semibold">{name}</span>
        {required && (
          <span className="ml-1 font-mono text-xs text-orange-500">
            {' '}
            REQUIRED
          </span>
        )}
        <span className="text-left font-mono text-sm font-medium text-muted-foreground [@media(hover:hover)]:[.group:hover_&]:no-underline">
          {!required && optional && ' optional'} {type}
        </span>
      </h4>
      <div>{children}</div>
    </div>
  );
}

export function APISubList({
  children,
  open,
}: {
  children: React.ReactNode;
  open?: boolean;
}) {
  const [value, setValue] = React.useState(open ? '1' : '');

  return (
    <Card className="my-2 p-0">
      <Accordion
        className="w-full py-0"
        defaultValue={open ? '1' : ''}
        onValueChange={setValue}
        type="single"
        collapsible
      >
        <AccordionItem className="border-none" value="1">
          <AccordionTrigger className="group px-3 py-2" iconVariant="plus">
            {value ? 'Hide' : 'Show'} child attributes
          </AccordionTrigger>
          <AccordionContent>{children}</AccordionContent>
        </AccordionItem>
      </Accordion>
    </Card>
  );
}
