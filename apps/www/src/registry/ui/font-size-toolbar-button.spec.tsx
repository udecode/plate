import * as React from 'react';

import { cleanup, fireEvent, render } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  mock,
} from 'bun:test';

import * as plateReact from 'platejs/react';

let currentFontSize = '16px';
const addMarkMock = mock();
const focusMock = mock();

mock.module('platejs/react', () => ({
  ...plateReact,
  useEditorPlugin: () => ({
    editor: {
      api: {
        block: () => [],
        marks: () => ({ fontSize: currentFontSize }),
      },
      tf: { focus: focusMock },
    },
    tf: { fontSize: { addMark: addMarkMock } },
  }),
  useEditorSelector: (selector: (editor: any) => any) =>
    selector({
      api: {
        block: () => [],
        marks: () => ({ fontSize: currentFontSize }),
      },
    }),
}));

mock.module('@/components/ui/popover', () => ({
  Popover: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  PopoverTrigger: ({ children }: { children: React.ReactNode }) => (
    <>{children}</>
  ),
}));

mock.module('./toolbar', () => ({
  ToolbarButton: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button type="button" {...props}>
      {children}
    </button>
  ),
}));

describe('FontSizeToolbarButton', () => {
  beforeEach(() => {
    currentFontSize = '16px';
    addMarkMock.mockClear();
    focusMock.mockClear();
  });

  afterEach(() => {
    cleanup();
  });

  afterAll(() => {
    mock.restore();
  });

  it('rejects decimal inputs above 100 and tiny values below 1', async () => {
    const user = userEvent.setup();
    const { FontSizeToolbarButton } = await import(
      `./font-size-toolbar-button?test=${Math.random().toString(36).slice(2)}`
    );

    const view = render(<FontSizeToolbarButton />);
    const input = view.container.querySelector('input') as HTMLInputElement;

    for (const invalid of ['100.5', '6.3rem', '0.0000001']) {
      await user.click(input);
      await user.clear(input);
      await user.type(input, `${invalid}{Enter}`);
    }

    expect(addMarkMock).not.toHaveBeenCalled();

    await user.click(input);
    await user.clear(input);
    await user.type(input, '10.5px{Enter}');

    expect(addMarkMock).toHaveBeenCalledWith('10.5px');
  });

  it('rounds decimal stepping to avoid floating-point noise', async () => {
    currentFontSize = '16.1px';

    const { FontSizeToolbarButton } = await import(
      `./font-size-toolbar-button?test=${Math.random().toString(36).slice(2)}`
    );

    const view = render(<FontSizeToolbarButton />);
    const buttons = view.container.querySelectorAll('button');
    const decreaseButton = buttons[0];

    fireEvent.click(decreaseButton);

    expect(addMarkMock).toHaveBeenCalledWith('15.1px');
  });
});
