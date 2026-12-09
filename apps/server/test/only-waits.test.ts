import { describe, expect, it } from 'vitest';
import { onlyWaits } from '../src/chat/tools.ts';

describe('a command that only waits', () => {
  it('is a long sleep with nothing but echo, ls or date around it', () => {
    for (const c of [
      'sleep 115; echo ok',
      'sleep 60; ls -R /home/gem/projects/x 2>/dev/null | head -50',
      'sleep 45 && echo done',
      'sleep 10; sleep 10; date',
    ])
      expect(onlyWaits(c), c).toBe(true);
  });
  it('is not a short pause, nor a wait that reads or runs something', () => {
    for (const c of [
      'sleep 5; echo ok',
      'sleep 30; cat build.log',
      'python3 sim.py & sleep 60; tail out.txt',
      'kicad-cli pcb drc board.kicad_pcb',
    ])
      expect(onlyWaits(c), c).toBe(false);
  });
});
