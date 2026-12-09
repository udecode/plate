import type { EditorDocumentValue } from 'platejs';

export const imageValue = {
  children: [
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Image',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Add images by either uploading them or providing the image URL:',
        },
      ],
    },
    {
      type: 'image',
      textAlign: 'center',
      url: 'https://images.unsplash.com/photo-1712688930249-98e1963af7bd?q=80&w=2070&auto=format&fit=crop&ixlib=rb-4.0.3&ixid=M3wxMjA3fDB8MHxwaG90by1wYWdlfHx8fGVufDB8fHx8fA%3D%3D',
      width: '55%',
      children: [
        {
          text: 'Image caption',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Customize image captions and resize images.',
        },
      ],
    },
  ],
};

export const mediaPlaceholderValue = {
  children: [
    {
      type: 'heading',
      level: 2,
      children: [
        {
          text: 'Upload',
        },
      ],
    },
    {
      type: 'paragraph',
      children: [
        {
          text: 'Our editor supports various media types for upload, including images, videos, audio, and files.',
        },
      ],
    },
    {
      type: 'file',
      name: 'sample.pdf',
      url: 'https://s26.q4cdn.com/900411403/files/doc_downloads/test.pdf',
      width: '80%',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Real-time upload status and progress tracking',
        },
      ],
    },
    {
      type: 'audio',
      textAlign: 'center',
      url: 'https://samplelib.com/lib/preview/mp3/sample-3s.mp3',
      width: '80%',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Configurable file size limits and batch upload settings',
        },
      ],
    },
    {
      type: 'video',
      textAlign: 'center',
      url: 'https://videos.pexels.com/video-files/6769791/6769791-uhd_2560_1440_24fps.mp4',
      width: '80%',
      provider: 'file',
      children: [
        {
          text: '',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Clear error messages for any upload issues',
        },
      ],
    },
    {
      type: 'paragraph',
      indent: 1,
      listType: 'bulleted',
      children: [
        {
          text: 'Try it now - drag an image from your desktop or click the upload button in the toolbar',
        },
      ],
    },
  ],
};

export const mediaValue: EditorDocumentValue = {
  children: [
    ...imageValue.children,
    ...mediaPlaceholderValue.children,
    {
      children: [{ text: 'Embed' }],
      level: 2,
      type: 'heading',
    },
    {
      children: [
        {
          text: 'Embed various types of content, such as videos and tweets:',
        },
      ],
      type: 'paragraph',
    },
    {
      children: [{ text: '' }],
      textAlign: 'center',
      type: 'mediaEmbed',
      url: 'https://www.youtube.com/watch?v=MyiBAziEWUA',
    },
  ],
};
