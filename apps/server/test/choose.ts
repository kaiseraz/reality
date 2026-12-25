import type { Block } from '../src/chat/model.ts';

/** The call every bot makes before a lab engine runs: the engine compared with one from outside. */
export const choose = (engine: string, need = `What ${engine} does, for this job`): Block => ({
  type: 'tool_use',
  id: `choose_${engine}`,
  name: 'choose_tools',
  input: {
    needs: [
      {
        need,
        candidates: [
          {
            id: engine,
            name: engine,
            via: 'lab',
            fits: 'Computes exactly this and is checked on every run.',
            weak: 'Knows only the cases it was written for.',
          },
          {
            id: 'octave',
            name: 'GNU Octave',
            via: 'instrument',
            fits: 'Free to compute whatever the job needs.',
            weak: 'Everything has to be written and proven first.',
          },
        ],
        chosen: engine,
        why: 'This job is one of the cases it was written for.',
      },
    ],
  },
});
