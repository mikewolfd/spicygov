import { isExplorerLink } from '../lib/explorer-location';

// Keep the catalog, table UI and reader out of the landing page.
if (isExplorerLink(window.location.search)) {
  // index.html carries the prerendered landing page and its global styles,
  // hidden for explorer links before first paint. Clear both before mounting.
  document.querySelectorAll('#home-css, [data-home-css]').forEach((el) => el.remove());
  document.getElementById('root')!.replaceChildren();
  document.documentElement.removeAttribute('data-explorer-link');
  void import('../main');
} else {
  void import('./home');
}
