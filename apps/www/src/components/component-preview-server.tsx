import * as React from 'react';

import AIDemo from '@/registry/examples/ai-demo';
import CommentDemo from '@/registry/examples/comment-demo';

import { ComponentPreview } from './component-preview';

const EAGER_DEMOS: Readonly<
  Record<string, React.ComponentType<Record<string, unknown>>>
> = {
  'ai-demo': AIDemo as React.ComponentType<Record<string, unknown>>,
  'comment-demo': CommentDemo as React.ComponentType<Record<string, unknown>>,
};

export function ServerComponentPreview(
  props: React.ComponentProps<typeof ComponentPreview>
) {
  let eagerPreview: React.ReactNode;

  if (props.eager && Object.hasOwn(EAGER_DEMOS, props.name)) {
    const Demo = EAGER_DEMOS[props.name];
    const {
      __dependencies__: _dependenciesRaw,
      __highlightedFiles__: _highlightedFilesRaw,
      __item__: _itemRaw,
      __tree__: _treeRaw,
      align: _align,
      caption: _caption,
      children: _children,
      className: _className,
      console: _console,
      dependencies: _dependencies,
      description: _description,
      eager: _eager,
      eagerPreview: _eagerPreview,
      extractClassname: _extractClassname,
      extractedClassNames: _extractedClassNames,
      height: _height,
      hideCode: _hideCode,
      highlightedFiles: _highlightedFiles,
      item: _item,
      mobileHeight: _mobileHeight,
      name,
      padding: _padding,
      tree: _tree,
      type: _type,
      ...demoProps
    } = props;

    eagerPreview = (
      <Demo {...demoProps} id={demoProps.id ?? name.replace('-demo', '')} />
    );
  }

  return <ComponentPreview {...props} eagerPreview={eagerPreview} />;
}
