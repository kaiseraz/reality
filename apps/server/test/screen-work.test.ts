import { describe, expect, it } from 'vitest';
import { isScreenWork } from '@reality/schemas';
import { TOOL_PRESENCE } from '../src/chat/tools.ts';

describe('work the person can watch', () => {
  it('is every step at the computer, in the words the tools show', () => {
    const watched = Object.entries(TOOL_PRESENCE)
      .filter(([, [, text]]) => isScreenWork(text))
      .map(([tool]) => tool)
      .sort();
    expect(watched).toEqual(
      [
        'computer_run',
        'computer_read',
        'computer_write',
        'computer_browse',
        'computer_open',
        'computer_screen',
        'computer_input',
        'operate_desktop',
        'open_lab_result',
        'recheck_board',
        'run_simulation',
        'run_experiment',
      ].sort(),
    );
  });
});
