/**
 * The viewer's public surface, for apps that type-check under stricter rules than the viewer's own
 * (its source is checked by its own tsconfig). The code itself is src/index.ts.
 */
export interface ViewerOptions {
  /** URL of the bundle folder (with scene.json), or of scene.json itself. */
  src?: string;
  /** Show the side panel with checks and parts. Default true. */
  panel?: boolean;
  /** The look to start in, for a page that has its own. Default: the one picked here last, else light. */
  theme?: 'light' | 'dark';
}

export declare class ProvebenchViewer {
  constructor(container: HTMLElement, opts?: ViewerOptions);
  load(src: string, keepView?: boolean): Promise<void>;
  dispose(): void;
}
