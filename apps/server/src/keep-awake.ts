import { spawn, type ChildProcess } from 'node:child_process';

/**
 * Keeps this computer from going to sleep while a mission runs through the night: a team that
 * works until morning is no use on a machine that sleeps at one. A small helper process asks
 * the system to stay awake for as long as it lives; switching off ends it, and so does the end
 * of Reality itself. The screen may still switch off.
 */
export class KeepAwake {
  private helper: ChildProcess | null = null;

  constructor(private readonly log?: { error: (obj: unknown, msg?: string) => void }) {}

  get on(): boolean {
    return this.helper !== null;
  }

  set(awake: boolean): void {
    if (awake === this.on) return;
    if (!awake) {
      this.helper?.kill();
      this.helper = null;
      return;
    }
    const command = helperCommand(process.platform);
    if (!command) return;
    try {
      const child = spawn(command[0], command[1], { stdio: 'ignore', windowsHide: true });
      child.on('error', (err) => {
        this.log?.error({ err }, 'keep awake');
        if (this.helper === child) this.helper = null;
      });
      child.on('exit', () => {
        if (this.helper === child) this.helper = null;
      });
      this.helper = child;
    } catch (err) {
      this.log?.error({ err }, 'keep awake');
    }
  }
}

/** The command that holds the system awake while it runs, or null where there is none. */
export function helperCommand(platform: NodeJS.Platform): [string, string[]] | null {
  if (platform === 'win32') {
    // ES_CONTINUOUS | ES_SYSTEM_REQUIRED, held by this process until it ends.
    const script =
      '$t = Add-Type -PassThru -Name Awake -Namespace Reality -MemberDefinition \'[DllImport("kernel32.dll")] public static extern uint SetThreadExecutionState(uint s);\'; ' +
      '[void]$t::SetThreadExecutionState(2147483649); while ($true) { Start-Sleep -Seconds 3600 }';
    return ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script]];
  }
  if (platform === 'darwin') return ['caffeinate', ['-i']];
  if (platform === 'linux') {
    return [
      'systemd-inhibit',
      ['--what=sleep', '--why=Reality mission', '--mode=block', 'sleep', 'infinity'],
    ];
  }
  return null;
}
