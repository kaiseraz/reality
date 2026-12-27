/** The development page: lists the bundles in ../out and shows one. */
import './index.ts';
import type { ProvebenchViewerElement } from './index.ts';

const picker = document.querySelector<HTMLSelectElement>('#bundle')!;
// The 3D view is made when there is a bench to show: starting it holds the page for a while on a
// computer without a graphics card, and the list should come first.
const viewer = document.createElement('provebench-viewer') as ProvebenchViewerElement;
// The bar above it wears the same theme.
document.addEventListener('pb-theme', (e) => (document.documentElement.dataset.theme = (e as CustomEvent<string>).detail));

// The list comes from a small server that may still be starting (on a bot's computer): ask again.
const list = async (): Promise<string[]> => {
  for (let i = 0; ; i++) {
    try {
      return (await fetch('/bundles/index.json').then((r) => r.json())) as string[];
    } catch (err) {
      if (i >= 20) throw err;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
};
const names = await list();
const wanted = new URLSearchParams(location.search).get('bundle');
picker.innerHTML = names.map((n) => `<option value="${n}">${n.replace(/[_-]/g, ' ')}</option>`).join('');
const show = (name: string) => {
  picker.value = name;
  // The window's title bar says which bench it shows.
  document.title = `${name.replace(/[_-]/g, ' ')} · provebench`;
  viewer.setAttribute('src', `/bundles/${name}/`);
  if (viewer.isConnected) return;
  // One frame first, so the bench's name and 'Opening the bench…' are on screen while the view starts.
  requestAnimationFrame(() =>
    setTimeout(() => {
      document.querySelector('.bar')!.after(viewer);
      // The view says how far it is from here on.
      document.querySelector<HTMLElement>('#opening')?.setAttribute('hidden', '');
    }, 50),
  );
};
if (wanted && !names.includes(wanted) && /^[\w-]+$/.test(wanted)) {
  // Asked for by name but not there yet: a live job about to start. Wait up to a minute.
  picker.insertAdjacentHTML('afterbegin', `<option value="${wanted}">${wanted.replace(/[_-]/g, ' ')} (starting…)</option>`);
  picker.value = wanted;
  const t0 = Date.now();
  const wait = async () => {
    const now = (await fetch('/bundles/index.json').then((r) => r.json()).catch(() => [])) as string[];
    if (now.includes(wanted)) {
      picker.options[0].textContent = wanted.replace(/[_-]/g, ' ');
      show(wanted);
    } else if (Date.now() - t0 < 60000) setTimeout(wait, 1000);
    else if (names[0]) show(names[0]);
  };
  void wait();
} else {
  const first = wanted && names.includes(wanted) ? wanted : names[0];
  if (first) show(first);
  else document.querySelector<HTMLElement>('#opening')!.textContent = 'No bench here yet.';
}
picker.addEventListener('change', () => {
  history.replaceState(null, '', `?bundle=${picker.value}`);
  viewer.setAttribute('src', `/bundles/${picker.value}/`);
});

// ?record=1: the page as the video recorder sees it (tools/record.mjs).
if (new URLSearchParams(location.search).get('record')) document.body.classList.add('recording');
