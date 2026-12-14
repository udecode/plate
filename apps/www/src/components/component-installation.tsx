'use client';

import * as React from 'react';
import type { RegistryItem } from 'shadcn/schema';

import { Index } from '@/__registry__';
import { BlockCode, type BlockViewerContext } from '@/components/block-viewer';
import {
  createRegistryItemFallback,
  generatedPropSchemas,
  parseGeneratedItem,
  parseGeneratedProp,
  parseRegistryItem,
} from '@/lib/generated-props';
import { getNpmCommands } from '@/lib/npm-command';
import {
  toShellPackageArguments,
  getRegistryClipboardInstallCommand,
  getRegistryInstallCommand,
} from '@/lib/registry-install';
import { getRegistryTitle } from '@/lib/registry-utils';

import { CodeBlockCommand } from './code-block-command';
import { CodeBlock } from './codeblock';
import { ComponentPreview } from './component-preview';
import { H2, Step, Steps } from './typography';
import { Tabs, TabsContent, TabsList, TabsTrigger } from './ui/tabs';

type RegistryExample = Omit<RegistryItem, 'item'> &
  Partial<Pick<BlockViewerContext, 'highlightedFiles' | 'item' | 'tree'>>;

export function ComponentInstallation({
  __dependencies__: __registryDependencies__ = '[]',
  __highlightedFiles__: __highlightedFilesProp__ = '[]',
  __item__: __itemProp__ = '[]',
  __tree__: __treeProp__ = '[]',
  examples,
  inline,
  name,
  usage,
  ...props
}: {
  __dependencies__?: string;
  __highlightedFiles__?: string;
  __item__?: string;
  __tree__?: string;
  dependencies?: string[];
  examples?: RegistryExample[];
  highlightedFiles?: BlockViewerContext['highlightedFiles'];
  inline?: boolean;
  item?: BlockViewerContext['item'];
  name: string;
  tree?: BlockViewerContext['tree'];
  usage?: string[];
}) {
  const dependencies =
    props.dependencies ??
    parseGeneratedProp(
      __registryDependencies__,
      generatedPropSchemas.dependencies
    ) ??
    [];

  // Let React Compiler optimize these - no manual memoization needed
  const registryEntry: unknown = Index[name];
  const item =
    props.item ??
    parseGeneratedItem(__itemProp__) ??
    parseRegistryItem(registryEntry) ??
    createRegistryItemFallback(name);
  const highlightedFiles =
    props.highlightedFiles ??
    parseGeneratedProp(
      __highlightedFilesProp__,
      generatedPropSchemas.highlightedFiles
    );
  const tree =
    props.tree ?? parseGeneratedProp(__treeProp__, generatedPropSchemas.tree);

  const dependenciesString = toShellPackageArguments(dependencies);
  const installCommand = getRegistryInstallCommand(name);
  const clipboardInstallCommand = getRegistryClipboardInstallCommand(name);
  const installCommands = getNpmCommands(installCommand);
  const clipboardInstallCommands = getNpmCommands(clipboardInstallCommand);

  return (
    <div className="mt-4 mb-12">
      {!inline && <H2>Installation</H2>}

      <Tabs className="relative mt-6 w-full" defaultValue="cli">
        <TabsList className="w-full justify-start rounded-none border-b bg-transparent p-0">
          <TabsTrigger
            className="relative h-9 flex-none rounded-none border-b-2 border-b-transparent bg-transparent px-4 pt-2 pb-3 font-semibold text-muted-foreground shadow-none transition-none data-[state=active]:border-b-primary data-[state=active]:text-foreground data-[state=active]:shadow-none"
            value="cli"
          >
            CLI
          </TabsTrigger>
          <TabsTrigger
            className="relative h-9 flex-none rounded-none border-b-2 border-b-transparent bg-transparent px-4 pt-2 pb-3 font-semibold text-muted-foreground shadow-none transition-none data-[state=active]:border-b-primary data-[state=active]:text-foreground data-[state=active]:shadow-none"
            value="manual"
          >
            Manual
          </TabsTrigger>
        </TabsList>
        <TabsContent value="cli">
          {installCommands ? (
            <CodeBlockCommand
              className="mt-6 mb-4"
              {...installCommands}
              copyCommands={clipboardInstallCommands ?? undefined}
            />
          ) : (
            <CodeBlock
              className="mt-6 mb-4"
              value={installCommand}
              copyValue={clipboardInstallCommand}
              language="text"
            />
          )}
        </TabsContent>
        <TabsContent value="manual">
          <Steps>
            {dependenciesString && (
              <>
                <Step>Install the following dependencies:</Step>
                <CodeBlock value={dependenciesString} language="bash" npm />
              </>
            )}
            <Step>Copy and paste the following code into your project.</Step>

            <BlockCode
              dependencies={dependencies}
              highlightedFiles={highlightedFiles}
              item={item}
              tree={tree}
            />

            <Step>Update the import paths to match your project setup.</Step>
          </Steps>
        </TabsContent>
      </Tabs>

      {usage?.length && (
        <>
          <H2>Usage</H2>

          {usage.map((value) => (
            <CodeBlock key={value} value={value} language="tsx" />
          ))}
        </>
      )}

      {!!examples?.length && (
        <>
          <H2>Examples</H2>

          <div className="mb-12">
            {examples.map((example) => (
              <ComponentPreview
                id={example.name.replace('-demo', '')}
                name={example.name}
                key={example.name}
                dependencies={example.dependencies}
                highlightedFiles={example.highlightedFiles}
                item={
                  example.item
                    ? {
                        ...example.item,
                        description: getRegistryTitle(example),
                      }
                    : undefined
                }
                tree={example.tree}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}
