import { isExplorerLink } from '../lib/explorer-location';

// Keep the catalog, table UI and reader out of the landing page.
if (isExplorerLink(window.location.search)) {
  void import('../main');
} else {
  void import('./home');
}
