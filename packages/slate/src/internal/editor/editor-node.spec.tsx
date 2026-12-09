/** @jsx jsxt */

import { jsxt } from '@platejs/test-utils';

import { createEditor } from '../../create-editor';

jsxt;

describe('when getting node by location', () => {
  const input = createEditor(
    (
      <editor>
        <hp>
          1
          <cursor />
        </hp>
      </editor>
    ) as any
  );

  it('get node at path', () => {
    const res = input.api.node([0]);

    expect(res).toEqual([{ children: [{ text: '1' }], type: 'p' }, [0]]);
  });
});

describe('when getting node with node options', () => {
  const input = createEditor(
    (
      <editor>
        <hul>
          <hli>
            <hp>one</hp>
            <hp>two</hp>
          </hli>
        </hul>
      </editor>
    ) as any
  );

  it('get ancestor at depth', () => {
    const res = input.api.node([0, 0, 1], { depth: 1 });

    expect(res![0].type).toBe('ul');
    expect(res![1]).toEqual([0]);
  });

  it('get ancestor at depth of a non-existent path', () => {
    const res = input.api.node([0, 5, 5], { depth: 1 });

    expect(res![1]).toEqual([0]);
  });

  it('get edge leaf', () => {
    expect(input.api.node([0], { edge: 'start' })).toEqual([
      { text: 'one' },
      [0, 0, 0, 0],
    ]);
    expect(input.api.node([0], { edge: 'end' })).toEqual([
      { text: 'two' },
      [0, 0, 1, 0],
    ]);
  });

  it('get common node of a range', () => {
    const res = input.api.node({
      anchor: { offset: 0, path: [0, 0, 0, 0] },
      focus: { offset: 0, path: [0, 0, 1, 0] },
    });

    expect(res![1]).toEqual([0, 0]);
  });

  it('get the editor at the root path', () => {
    const res = input.api.node([]) as any;

    expect(res[0]).toBe(input);
    expect(res[1]).toEqual([]);
  });
});

describe('when finding node by options', () => {
  const input = createEditor(
    (
      <editor>
        <hul>
          <hli>
            <hp>
              1
              <cursor />
            </hp>
          </hli>
        </hul>
      </editor>
    ) as any
  );

  it('find first paragraph', () => {
    const res = input.api.node({ match: { type: 'p' } });
    input.api.node({});

    expect(res).toEqual([{ children: [{ text: '1' }], type: 'p' }, [0, 0, 0]]);
  });

  it('find first paragraph at specific path', () => {
    const res = input.api.node({ at: [0, 0], match: { type: 'p' } });

    expect(res).toEqual([{ children: [{ text: '1' }], type: 'p' }, [0, 0, 0]]);
  });

  it('find first list', () => {
    const res = input.api.node({ match: { type: 'ul' } });

    expect(res![0]).toEqual({
      children: [
        {
          children: [{ children: [{ text: '1' }], type: 'p' }],
          type: 'li',
        },
      ],
      type: 'ul',
    });
    expect(res![1]).toEqual([0]);
  });
});

describe('when node is not found', () => {
  const input = createEditor(
    (
      <editor>
        <hp>
          1
          <cursor />
        </hp>
      </editor>
    ) as any
  );

  it('returns undefined for non-existent path', () => {
    const res = input.api.node([1]);

    expect(res).toBeUndefined();
  });

  it('returns undefined for a non-existent path without serializing the editor', () => {
    const stringify = spyOn(JSON, 'stringify');

    try {
      expect(input.api.node([1])).toBeUndefined();
      expect(input.api.node([0, 0, 0])).toBeUndefined();
      expect(input.api.node({ offset: 0, path: [1, 0] })).toBeUndefined();
      expect(
        stringify.mock.calls.filter(([value]) => value === input)
      ).toHaveLength(0);
    } finally {
      stringify.mockRestore();
    }
  });

  it('returns undefined for non-matching options', () => {
    const res = input.api.node({ match: { type: 'non-existent' } });

    expect(res).toBeUndefined();
  });
});
