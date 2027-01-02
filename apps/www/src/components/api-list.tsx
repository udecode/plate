'use client';

import * as React from 'react';

import { Separator } from '@/components/ui/separator';
import { apiItemAnchor, apiListAnchor } from '@/lib/docs-anchors';
import { cn } from '@/lib/utils';

import { APIAnchor, APIContext } from './api-list-anchor';
import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from './ui/accordion';
import { Card, CardContent } from './ui/card';

export { APISubList, APISubListItem } from './api-sub-list';

type APIListProps = {
  children: React.ReactNode;
  collapsed?: boolean;
  listType?: string;
  type?: string;
};

const LIST_TYPES: Record<string, { badge: string; label: string }> = {
  api: {
    badge: 'bg-pink-50 text-pink-700 dark:bg-pink-950 dark:text-pink-300',
    label: 'API',
  },
  attributes: {
    badge: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950 dark:text-cyan-300',
    label: 'Attributes',
  },
  methods: {
    badge: 'bg-cyan-50 text-cyan-700 dark:bg-cyan-950 dark:text-cyan-300',
    label: 'Methods',
  },
  options: {
    badge: 'bg-gray-100 text-gray-700 dark:bg-gray-800 dark:text-gray-300',
    label: 'Options',
  },
  parameters: {
    badge: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300',
    label: 'Parameters',
  },
  props: {
    badge: 'bg-red-50 text-red-700 dark:bg-red-950 dark:text-red-300',
    label: 'Props',
  },
  returns: {
    badge: 'bg-green-50 text-green-700 dark:bg-green-950 dark:text-green-300',
    label: 'Returns',
  },
  state: {
    badge:
      'bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300',
    label: 'State',
  },
  transforms: {
    badge:
      'bg-purple-50 text-purple-700 dark:bg-purple-950 dark:text-purple-300',
    label: 'Transforms',
  },
};

export function API({
  children,
  name,
}: {
  children: React.ReactNode;
  name: string;
}) {
  const contextValue = React.useMemo(() => ({ name }), [name]);

  return (
    <APIContext.Provider value={contextValue}>
      <Card className="mt-6 mb-16 p-0">
        <CardContent className="space-y-6 py-6">{children}</CardContent>
      </Card>
    </APIContext.Provider>
  );
}

export function APIItem({
  children,
  name,
  optional,
  required,
  type,
  value,
}: {
  children: React.ReactNode;
  name: string;
  type: string;
  default?: boolean | string;
  description?: string;
  optional?: boolean;
  required?: boolean;
  value?: string;
}) {
  const { listType, name: contextName } = React.useContext(APIContext);

  const id = contextName
    ? apiItemAnchor(contextName, listType, name)
    : undefined;

  return (
    <AccordionItem className="border-none select-text" value={value ?? name}>
      <AccordionTrigger className="group p-0 hover:no-underline">
        <li className="min-w-0 scroll-mt-20" id={id}>
          <h4 className="relative py-1.5 text-start leading-snug font-semibold tracking-tight wrap-anywhere">
            {id && <APIAnchor className="top-2" id={id} />}
            <span className="font-mono text-sm font-semibold [@media(hover:hover)]:[.group:hover_&]:underline">
              {name}
            </span>
            {required && (
              <span className="font-mono text-xs text-orange-500">
                {' '}
                REQUIRED
              </span>
            )}
            <span className="font-mono text-sm font-medium text-muted-foreground">
              {!required && optional && ' optional'} {type}
            </span>
          </h4>
        </li>
      </AccordionTrigger>
      <AccordionContent className="pt-2 pb-0">{children}</AccordionContent>
    </AccordionItem>
  );
}

export function APIList({
  children,
  collapsed = false,
  listType = 'parameters',
  type,
}: APIListProps) {
  const { name } = React.useContext(APIContext);
  const childCount = React.Children.count(children);
  const contextValue = React.useMemo(
    () => ({ listType, name }),
    [listType, name]
  );
  const allValues = Array.from({ length: childCount }, (_, i) => i.toString());
  const [values, setValues] = React.useState<string[]>(
    collapsed ? [] : allValues
  );

  if (listType === 'returns' && !childCount) return null;

  const id = name ? apiListAnchor(name, listType) : undefined;
  const allOpen = values.length === childCount;

  return (
    <APIContext.Provider value={contextValue}>
      <section className="w-full">
        <div className="flex items-center justify-between gap-4 pb-4">
          <h3
            className="group relative min-w-0 scroll-mt-20 text-lg leading-snug font-medium tracking-tight wrap-anywhere"
            id={id}
          >
            {id && <APIAnchor className="top-1.5" id={id} />}
            <span
              className={cn(
                'inline-flex items-center rounded-md px-2 py-0.5 font-medium text-base',
                'ring-1 ring-black/5 ring-inset dark:ring-white/5',
                LIST_TYPES[listType]?.badge
              )}
            >
              {LIST_TYPES[listType]?.label}
            </span>
            {type && (
              <span className="ml-2 font-mono text-sm font-medium text-muted-foreground">
                {type}
              </span>
            )}
          </h3>

          {childCount > 0 && (
            <button
              className="shrink-0 cursor-pointer text-sm text-muted-foreground select-none"
              onClick={() => {
                setValues(allOpen ? [] : allValues);
              }}
              type="button"
            >
              {allOpen ? 'Collapse all' : 'Expand all'}
            </button>
          )}
        </div>

        <ul className="m-0 list-none p-0">
          <Separator />

          {childCount > 0 ? (
            <Accordion
              className="w-full space-y-2 py-4"
              onValueChange={setValues}
              type="multiple"
              value={values}
            >
              {React.Children.map(children, (child, i) =>
                React.isValidElement<{ className?: string; value?: string }>(
                  child
                )
                  ? React.cloneElement(child, {
                      className: 'pt-4',
                      value: i.toString(),
                    })
                  : child
              )}
            </Accordion>
          ) : (
            <div className="py-4 text-sm text-muted-foreground">
              No parameters.
            </div>
          )}
        </ul>
      </section>
    </APIContext.Provider>
  );
}

const typedList = (listType: string) =>
  function TypedAPIList(props: APIListProps) {
    return <APIList listType={listType} {...props} />;
  };

export const APIAttributes = typedList('attributes');
export const APIOptions = typedList('options');
export const APIProps = typedList('props');
export const APIState = typedList('state');
export const APIReturns = typedList('returns');
export const APIParameters = typedList('parameters');
export const APIListAPI = typedList('api');
export const APITransforms = typedList('transforms');
export const APIMethods = typedList('methods');
