// @vitest-environment jsdom
import { cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { getChatReadables } from '../client/readables.js';
import { useChatReadable } from './readables.js';

afterEach(cleanup);

it('sends what mounted components register, current values only', () => {
  const code = renderHook(
    (value: string) => useChatReadable({ description: 'Code', value }),
    { initialProps: 'SELECT 1' },
  );
  const empty = renderHook(() =>
    useChatReadable({ description: 'Error', value: undefined }),
  );
  expect(getChatReadables()).toEqual([
    { description: 'Code', value: 'SELECT 1' },
  ]);

  code.rerender('SELECT 2');
  expect(getChatReadables()).toEqual([
    { description: 'Code', value: 'SELECT 2' },
  ]);

  code.unmount();
  empty.unmount();
  expect(getChatReadables()).toEqual([]);
});

it('sends a description registered twice once, with the latest value', () => {
  renderHook(() => useChatReadable({ description: 'Code', value: 'a' }));
  renderHook(() => useChatReadable({ description: 'Code', value: 'b' }));
  expect(getChatReadables()).toEqual([{ description: 'Code', value: 'b' }]);
});
