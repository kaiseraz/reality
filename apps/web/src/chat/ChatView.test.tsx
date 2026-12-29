// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { api } from '../api.ts';
import { ChatView } from './ChatView.tsx';

vi.mock('./Workbench.tsx', () => ({ Workbench: () => <div data-testid="screens" /> }));

let nextId = 1;
const line = (role: string, text: string) => ({
  id: nextId++,
  role,
  text,
  botId: null,
  card: null,
  createdAt: '2026-12-29T12:00:00Z',
});
let messages: ReturnType<typeof line>[] = [];
/** New lines in the chat, seen with the page's next look at it. */
const comes = async (...lines: ReturnType<typeof line>[]) => {
  messages = [...messages, ...lines];
  await act(() => vi.advanceTimersByTimeAsync(5000));
};
const open = () => screen.queryByTestId('screens') !== null;
const toggle = () => fireEvent.click(screen.getByLabelText('Workbench'));

beforeEach(() => {
  vi.useFakeTimers();
  Element.prototype.scrollIntoView = () => undefined;
  messages = [line('user', 'Build a bracket')];
  vi.spyOn(api, 'bots').mockResolvedValue([]);
  vi.spyOn(api, 'chat').mockImplementation(() =>
    Promise.resolve({
      id: 'c1',
      kind: 'dm',
      title: 'Bracket',
      botIds: [],
      updatedAt: '',
      last: '',
      messages,
      tasks: [],
      presence: {},
      running: true,
    } as never),
  );
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it('opens the screens when the work starts, also when they were opened and closed before it', async () => {
  render(<ChatView chatId="c1" />);
  await comes(line('action', 'asks you'));
  expect(open()).toBe(false);
  toggle();
  toggle();
  expect(open()).toBe(false);
  await comes(line('user', 'Answer to “Which wall?”: Brick'), line('action', 'browses the web'));
  expect(open()).toBe(true);
});

it('leaves screens closed by hand closed for that job, and shows those of the next', async () => {
  render(<ChatView chatId="c1" />);
  await comes(line('action', 'works on its computer'));
  expect(open()).toBe(true);
  toggle();
  await comes(line('action', 'browses the web'));
  await comes(line('user', 'Answer to “Which wall?”: Brick'), line('action', 'browses the web'));
  expect(open()).toBe(false);
  await comes(line('user', 'Now a table'), line('action', 'browses the web'));
  expect(open()).toBe(true);
});
