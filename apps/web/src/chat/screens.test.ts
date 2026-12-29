import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '@reality/schemas';
import { screenJob } from './screens.ts';

const line = (id: number, role: string, text: string) =>
  ({ id, role, text, botId: null, card: null }) as unknown as ChatMessage;

describe('the screens open by themselves', () => {
  it('when a bot first works on its computer for a job, and not for a talk or a search', () => {
    const talk = [line(1, 'user', 'Hi'), line(2, 'action', 'searches the web: “M5”')];
    expect(screenJob(talk)).toBeNull();
    expect(screenJob([...talk, line(3, 'action', 'browses the web')])).toBe(1);
    expect(screenJob([...talk, line(3, 'action', 'on its desktop: clicks “OK”')])).toBe(1);
    expect(screenJob([...talk, line(3, 'action', 'sets up a simulation')])).toBe(1);
  });

  it('once per job: more steps are the same job, a new message is a new one', () => {
    const first = [line(1, 'user', 'a'), line(2, 'action', 'works on its computer')];
    expect(screenJob([...first, line(3, 'action', 'browses the web')])).toBe(1);
    const next = [...first, line(4, 'user', 'b')];
    expect(screenJob(next)).toBeNull();
    expect(screenJob([...next, line(5, 'action', 'looks at its screen')])).toBe(4);
    // An answer to a bot's question goes on with the same job.
    const answered = [...first, line(4, 'user', 'Answer to “Which wall?”: Brick')];
    expect(screenJob(answered)).toBe(1);
    expect(screenJob([...answered, line(5, 'action', 'browses the web')])).toBe(1);
    // A person who only says that they work on something opens nothing.
    expect(screenJob([line(6, 'user', 'works on its computer')])).toBeNull();
    expect(screenJob(undefined)).toBeNull();
  });
});
