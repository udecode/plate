import imageExtensions from 'image-extensions';
import isUrl from 'is-url';
import { parseAsStringLiteral, useQueryState } from 'nuqs';
import {
  InsertData,
  definePlugin,
  lifecycleFacet,
  nodesInsert,
  nodesPath,
  override,
  provide,
  RemoveNodes,
  schemaContribution,
} from 'platejs';
import { PointerPlugin } from 'platejs/dnd';
import { history } from 'platejs/history';
import { HtmlPlugin } from 'platejs/html';
import {
  nodeViews,
  PlateView,
  type Editor,
  type EditorElementProps,
  EditorRoot,
  useEditor,
  useEditorFocused,
  useElementSelected,
  useCreateEditor,
} from 'platejs/react';
import type { PointerEvent } from 'react';

import { failInvariant } from '@/lib/failInvariant';
import { cn } from '@/utils/cn';

import { Button, Icon, Toolbar } from './components';
import type { CustomElement, ImageElement } from './custom-types.d';
import { replaceQueryOptions } from './query-controls';
import { richTextBlock } from './rich-text-dom';

const imageExampleCases = ['default', 'adjacent-voids', 'edge-voids'] as const;

type ImageExampleCase = (typeof imageExampleCases)[number];

const firstExampleImageUrl = 'https://picsum.photos/id/1015/160/90.jpg';
const secondExampleImageUrl = 'https://picsum.photos/id/1025/160/90.jpg';
const thirdExampleImageUrl = 'https://picsum.photos/id/1069/160/90.jpg';

const createInitialValue = (exampleCase: ImageExampleCase): CustomElement[] => {
  if (exampleCase === 'adjacent-voids') {
    return [
      {
        type: 'paragraph',
        children: [{ text: 'Before adjacent images.' }],
      },
      {
        type: 'image',
        url: firstExampleImageUrl,
        children: [{ text: '' }],
      },
      {
        type: 'image',
        url: secondExampleImageUrl,
        children: [{ text: '' }],
      },
      {
        type: 'image',
        url: thirdExampleImageUrl,
        children: [{ text: '' }],
      },
      {
        type: 'paragraph',
        children: [{ text: 'After adjacent images.' }],
      },
    ];
  }

  if (exampleCase === 'edge-voids') {
    return [
      {
        type: 'image',
        url: firstExampleImageUrl,
        children: [{ text: '' }],
      },
      {
        type: 'paragraph',
        children: [{ text: 'Between edge images.' }],
      },
      {
        type: 'image',
        url: secondExampleImageUrl,
        children: [{ text: '' }],
      },
    ];
  }

  return [
    {
      type: 'paragraph',
      children: [
        {
          text: 'In addition to nodes that contain editable text, you can also create other types of nodes, like images or videos.',
        },
      ],
    },
    {
      type: 'image',
      url: firstExampleImageUrl,
      children: [{ text: '' }],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'This example shows images in action. It features two ways to add images. You can either add an image via the toolbar icon above, or if you want in on a little secret, copy an image URL to your clipboard and paste it anywhere in the editor!',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'You can delete images with the cross in the top left. Try deleting this image:',
        },
      ],
    },
    {
      type: 'image',
      url: secondExampleImageUrl,
      children: [{ text: '' }],
    },
  ];
};

const ImagesExample = () => {
  const [exampleCase] = useQueryState(
    'case',
    parseAsStringLiteral(imageExampleCases)
      .withDefault('default')
      .withOptions(replaceQueryOptions)
  );

  return <ImagesEditor exampleCase={exampleCase} key={exampleCase} />;
};

const ImagesEditor = ({ exampleCase }: { exampleCase: ImageExampleCase }) => {
  const editor = useCreateEditor({
    plugins: [HtmlPlugin, history(), PointerPlugin, image()],
    initialValue: createInitialValue(exampleCase),
  });

  return (
    <EditorRoot editor={editor}>
      <Toolbar>
        <InsertImageButton />
      </Toolbar>
      <PlateView
        placeholder="Enter some text..."
        domSpec={{
          element: (element) =>
            element.type === 'image' ? null : richTextBlock(element),
        }}
        features={[nodeViews({ components: { image: Image } })]}
      />
    </EditorRoot>
  );
};

const image = () => {
  const objectUrls: string[] = [];

  return definePlugin({
    key: 'image',
    build: () => [
      provide(lifecycleFacet, {
        mount: () => () => {
          for (const url of objectUrls.splice(0)) {
            URL.revokeObjectURL(url);
          }
        },
      }),
      override(InsertData, ({ input, next, tx }) => {
        const imageFiles = Array.from<File>(
          (input.files as Iterable<File> | undefined) ?? []
        ).filter((file) => file.type.split('/')[0] === 'image');
        let urls: string[] | null = null;

        if (imageFiles.length > 0) {
          urls = imageFiles.map((file) => {
            const url = URL.createObjectURL(file);
            objectUrls.push(url);
            return url;
          });
        } else {
          const text = input.getData?.('text/plain') ?? '';

          if (isImageUrl(text)) {
            urls = [text];
          }
        }

        if (!urls) return next();

        for (const url of urls) {
          nodesInsert(tx, { type: 'image', url, children: [{ text: '' }] });
          nodesInsert(tx, { type: 'paragraph', children: [{ text: '' }] });
        }
        return true;
      }),
      schemaContribution({ elements: { image: { void: 'block' } } }, 'image'),
    ],
  });
};

const insertImage = (editor: Editor, url: string) => {
  editor.update((tx) => {
    nodesInsert(tx, { type: 'image', url, children: [{ text: '' }] });
    nodesInsert(tx, { type: 'paragraph', children: [{ text: '' }] });
  });
};

const Image = ({ attributes, element }: EditorElementProps<ImageElement>) => {
  const editor = useEditor();
  const focused = useEditorFocused();
  const selected = useElementSelected({ mode: 'collapsed' });

  return (
    <div {...attributes}>
      <div className="editor-images-figure">
        {/* oxlint-disable-next-line nextjs/no-img-element -- [P1 local-invariant] This editor example renders the document-owned image URL as a native selected void node. */}
        <img
          alt=""
          className={cn(
            'editor-images-image',
            selected && focused && 'is-selected'
          )}
          height={90}
          src={element.url}
          width={160}
        />
        <Button
          active
          className={cn(
            'editor-images-remove-button',
            selected && focused && 'is-visible'
          )}
          onClick={() => {
            const path = nodesPath(editor, element);

            if (!path) {
              return;
            }

            editor.update((tx) => {
              tx.run(RemoveNodes, { options: { at: path, voids: true } });
            });
          }}
          onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
            event.preventDefault();
          }}
        >
          <Icon>delete</Icon>
        </Button>
      </div>
    </div>
  );
};

const InsertImageButton = () => {
  const editor = useEditor();
  return (
    <Button
      onClick={() => {
        const url = window.prompt.bind(window)('Enter the URL of the image:');
        if (url && !isImageUrl(url)) {
          window.alert.bind(window)('URL is not an image');
          return;
        }
        if (url) insertImage(editor, url);
      }}
      onPointerDown={(event: PointerEvent<HTMLButtonElement>) => {
        event.preventDefault();
      }}
    >
      <Icon>image</Icon>
    </Button>
  );
};

const isImageUrl = (url: string): boolean => {
  if (!url) return false;
  if (!isUrl(url)) return false;
  const ext = new URL(url).pathname.split('.').pop();
  return imageExtensions.includes(
    ext ?? failInvariant('Expected value to be defined')
  );
};

export default ImagesExample;
