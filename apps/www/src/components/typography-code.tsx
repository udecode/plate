import * as React from 'react';

import { CodeBlockCommand } from '@/components/code-block-command';
import { CodeCollapsiblePre } from '@/components/code-block-wrapper';
import type { Event } from '@/lib/events';
import { getNpmCommands } from '@/lib/npm-command';
import { cn } from '@/lib/utils';
import type { NpmCommands } from '@/types/unist';

import { CopyButton } from './copy-button';

export const Pre = ({
  __bunCommand__,
  __event__,
  __npmCommand__,
  __pnpmCommand__,
  __rawString__,
  __showLineNumbers__,
  __src__,
  __withMeta__,
  __yarnCommand__,
  className,
  ...props
}: {
  __event__?: Event['name'];
  __rawString__?: string;
  __showLineNumbers__?: boolean;
  __src__?: string;
  __withMeta__?: boolean;
} & NpmCommands &
  React.HTMLAttributes<HTMLPreElement>) => {
  const rawCommands = getNpmCommands(__rawString__);
  const npmCommands = {
    __bunCommand__: __bunCommand__ ?? rawCommands?.__bunCommand__,
    __npmCommand__: __npmCommand__ ?? rawCommands?.__npmCommand__,
    __pnpmCommand__: __pnpmCommand__ ?? rawCommands?.__pnpmCommand__,
    __yarnCommand__: __yarnCommand__ ?? rawCommands?.__yarnCommand__,
  };
  const isNpmCommand =
    npmCommands.__npmCommand__ &&
    npmCommands.__pnpmCommand__ &&
    npmCommands.__yarnCommand__ &&
    npmCommands.__bunCommand__;

  if (isNpmCommand) {
    const dataProps = props as React.HTMLAttributes<HTMLPreElement> & {
      'data-language'?: string;
      'data-theme'?: string;
    };

    return (
      <CodeBlockCommand
        className={className}
        data-language={dataProps['data-language']}
        data-theme={dataProps['data-theme']}
        __bunCommand__={npmCommands.__bunCommand__}
        __npmCommand__={npmCommands.__npmCommand__}
        __pnpmCommand__={npmCommands.__pnpmCommand__}
        __yarnCommand__={npmCommands.__yarnCommand__}
      />
    );
  }

  const showLineNumbers =
    __showLineNumbers__ ?? Boolean(__rawString__?.trimEnd().includes('\n'));
  const children = showLineNumbers
    ? React.Children.map(props.children, (child) => {
        if (!React.isValidElement(child) || child.type !== 'code') {
          return child;
        }

        return React.cloneElement(
          child as React.ReactElement<React.HTMLAttributes<HTMLElement>>,
          { 'data-line-numbers': '' } as React.HTMLAttributes<HTMLElement> &
            Record<'data-line-numbers', string>
        );
      })
    : props.children;

  const Comp = 'data-collapsible' in props ? CodeCollapsiblePre : 'pre';

  return (
    <Comp
      className={cn(
        'w-full min-w-0 max-w-full overflow-x-auto bg-code py-4 text-[0.8125rem] leading-[1.6] text-code-foreground sm:text-sm *:[code]:border-0 *:[code]:bg-inherit *:[code]:p-0 *:[code]:[font-size:inherit] [&_[data-line]]:py-0',
        __rawString__ ? 'pr-12 pl-4' : 'px-4',
        'has-[[data-highlighted-line]]:px-0 has-[[data-line-numbers]_[data-line]]:px-0',
        'data-prompt' in props && 'pr-10 pl-3',
        __withMeta__ ? 'mb-0 rounded-none' : 'relative mt-6 mb-4 rounded-lg',
        className
      )}
      {...props}
    >
      {children}

      {__rawString__ && (
        <CopyButton
          variant="ghost"
          className={cn(
            'absolute top-3 right-2 size-7 bg-code text-code-foreground/70 hover:bg-muted hover:text-code-foreground focus-visible:text-code-foreground',
            !__withMeta__ &&
              'shadow-[-10px_0_8px_2px_var(--color-code),10px_0_0_2px_var(--color-code)]'
          )}
          value={__rawString__}
          data-slot="copy-button"
          event={__event__}
          src={__src__}
        />
      )}
    </Comp>
  );
};
