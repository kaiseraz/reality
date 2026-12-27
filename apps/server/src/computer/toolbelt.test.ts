import { execFileSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { installCommand } from '../bots/equipment.ts';
import { withTools } from './toolbelt.ts';

describe('what a bot fetched is in reach of every command', () => {
  it('leaves the command as it is, behind the places its programs live in', () => {
    const out = withTools('# say it\ncat <<X\nhello;\nX');
    const [, sent] = /printf %s (\S+) \| base64 -d\)"$/.exec(out) ?? [];
    expect(Buffer.from(sent ?? '', 'base64').toString()).toBe('# say it\ncat <<X\nhello;\nX');
    // In one line: the shell service joins several its own way.
    expect(out).not.toContain('\n');
    expect(out).toContain('NODE_PATH=/home/gem/workspace/.npm-global/lib/node_modules');
    // The computer's own programs stay first.
    expect(out).toContain('export PATH="$PATH:');
  });
  it('fetches the conda client only for a command that calls it', () => {
    expect(withTools('ls ~/anaconda; echo conda')).not.toContain('sha256sum');
    expect(withTools(installCommand('conda', 'gmsh', '4.13'))).toContain('sha256sum -c');
    expect(withTools('cd x && mamba install y')).toContain('sha256sum -c');
  });
  it('installs npm packages without sudo, which would lose the way out', () => {
    expect(installCommand('npm', 'mathjs', '13.0.0')).toBe(
      'npm install -g --no-fund --no-audit mathjs@13.0.0',
    );
  });
  it('is sound shell', () => {
    const sh = (script: string) => execFileSync('bash', ['-n'], { input: script });
    try {
      sh('true');
    } catch {
      return; // no bash here
    }
    sh(withTools('conda install -y gmsh'));
  });
});
