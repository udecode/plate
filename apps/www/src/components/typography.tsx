import * as React from 'react';

import { cn } from '@/lib/utils';

export { Pre } from './typography-code';
export { Table, TD, TH, TR } from './typography-table';

export const H1 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h1
    className={cn(
      'group mt-2 scroll-m-20 font-bold font-heading text-4xl text-balance',
      className
    )}
    {...props}
  >
    {children}
  </h1>
);

export const H2 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h2
    className={cn(
      'group mt-12 flex scroll-m-20 items-center font-heading font-semibold text-xl tracking-tight text-balance after:ml-3 after:h-px after:flex-1 after:bg-border/70 first:mt-0 sm:text-2xl',
      className
    )}
    {...props}
  >
    <span className="min-w-0">{children}</span>
  </h2>
);

export const H3 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h3
    className={cn(
      'group mt-8 scroll-m-20 font-heading font-semibold text-xl tracking-tight text-balance',
      className
    )}
    {...props}
  >
    {children}
  </h3>
);

export const H4 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h4
    className={cn(
      'group mt-8 scroll-m-20 font-heading font-semibold text-lg tracking-tight text-balance',
      className
    )}
    {...props}
  >
    {children}
  </h4>
);

export const H5 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h5
    className={cn(
      'group mt-8 scroll-m-20 font-semibold text-lg tracking-tight',
      className
    )}
    {...props}
  >
    {children}
  </h5>
);

export const H6 = ({
  children,
  className,
  ...props
}: React.HTMLAttributes<HTMLHeadingElement>) => (
  <h6
    className={cn(
      'group mt-8 scroll-m-20 font-semibold text-base tracking-tight',
      className
    )}
    {...props}
  >
    {children}
  </h6>
);

export const P = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLParagraphElement>) => (
  <p
    className={cn(
      'max-w-[75ch] not-first:mt-6 leading-7 text-pretty [overflow-wrap:anywhere] [&_code]:text-sm',
      className
    )}
    {...props}
  />
);

export const UL = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLUListElement>) => (
  <ul
    className={cn(
      'group not-prose !ml-6 first:!mt-0 my-4 max-w-[75ch] list-disc group-data-list:my-2',
      className
    )}
    data-list
    {...props}
  />
);

export const OL = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLOListElement>) => (
  <ol
    className={cn(
      'group first:!mt-0 my-4 ml-6 max-w-[75ch] list-decimal group-data-list:my-2',
      className
    )}
    data-list
    {...props}
  />
);

export const LI = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) => (
  <li
    className={cn(
      'mt-2 mb-0 leading-7 text-pretty [overflow-wrap:anywhere] *:[ul]:my-0',
      className
    )}
    {...props}
  />
);

export const Blockquote = ({
  className,
  ...props
}: React.HTMLAttributes<HTMLElement>) => (
  <blockquote
    className={cn(
      'mt-6 max-w-[75ch] border-l-2 pl-6 text-pretty italic',
      className
    )}
    {...props}
  />
);

export const Image = ({
  alt,
  className,
  ...props
}: React.ImgHTMLAttributes<HTMLImageElement>) => (
  // oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] MDX supplies arbitrary native image attributes and runtime sources that this generic renderer must forward unchanged.
  <img className={cn('rounded-md', className)} alt={alt} {...props} />
);

export const HR = ({ ...props }: React.HTMLAttributes<HTMLHRElement>) => (
  <hr className="my-4 md:my-8" {...props} />
);

export const Step = ({
  children,
  className,
  ...props
}: React.ComponentProps<'h3'>) => (
  <h3
    className={cn(
      'mt-8 scroll-m-20 font-heading font-semibold text-xl tracking-tight text-balance',
      'before:-indent-px mt-8 mb-4 font-semibold text-base [counter-increment:step] before:absolute before:mt-[-4px] before:ml-[-50px] before:inline-flex before:h-9 before:w-9 before:items-center before:justify-center before:rounded-full before:border-4 before:border-background before:bg-muted before:text-center before:font-medium before:font-mono before:text-base before:tabular-nums first-child:mt-0 before:[content:counter(step)]',
      className
    )}
    {...props}
  >
    {children}
  </h3>
);

export const Steps = ({ ...props }) => (
  <div
    className={cn(
      'mb-12 ml-4 border-l pl-8 [counter-reset:step]',
      '*:[h3,h4]:[counter-increment:step]',
      '*:[h3,h4]:first-child:mt-0',
      '*:[h3,h4]:mt-8',
      '*:[h3,h4]:mb-4',
      '*:[h3,h4]:text-base',
      '*:[h3,h4]:font-semibold',
      '*:[h3,h4]:before:absolute',
      '*:[h3,h4]:before:inline-flex',
      '*:[h3,h4]:before:h-9',
      '*:[h3,h4]:before:w-9',
      '*:[h3,h4]:before:items-center',
      '*:[h3,h4]:before:justify-center',
      '*:[h3,h4]:before:rounded-full',
      '*:[h3,h4]:before:border-4',
      '*:[h3,h4]:before:border-background',
      '*:[h3,h4]:before:bg-muted',
      '*:[h3,h4]:before:text-center',
      '*:[h3,h4]:before:-indent-px',
      '*:[h3,h4]:before:font-mono',
      '*:[h3,h4]:before:text-base',
      '*:[h3,h4]:before:font-medium',
      '*:[h3,h4]:before:tabular-nums',
      '*:[h3,h4]:before:mt-[-4px]',
      '*:[h3,h4]:before:ml-[-50px]',
      '*:[h3,h4]:before:[content:counter(step)]'
    )}
    {...props}
  />
);
