import './style.css';
import { ProvebenchViewer } from './viewer.ts';

export { ProvebenchViewer, formatValue } from './viewer.ts';
export type { ViewerOptions } from './viewer.ts';
export type * from './types.ts';

/** <provebench-viewer src="path/to/bundle/" panel="false"></provebench-viewer> */
export class ProvebenchViewerElement extends HTMLElement {
  static observedAttributes = ['src'];
  viewer?: ProvebenchViewer;

  connectedCallback(): void {
    if (!this.style.display) this.style.display = 'block';
    this.viewer = new ProvebenchViewer(this, {
      src: this.getAttribute('src') ?? undefined,
      panel: this.getAttribute('panel') !== 'false',
    });
  }

  attributeChangedCallback(name: string, old: string | null, value: string | null): void {
    if (name === 'src' && value && old !== value && this.viewer) void this.viewer.load(value);
  }

  disconnectedCallback(): void {
    this.viewer?.dispose();
    this.viewer = undefined;
  }
}

if (typeof customElements !== 'undefined' && !customElements.get('provebench-viewer'))
  customElements.define('provebench-viewer', ProvebenchViewerElement);
