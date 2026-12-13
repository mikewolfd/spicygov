// Build-time entry for scripts/prerender-home.mjs. Not shipped to browsers.
import { renderToString } from 'react-dom/server';
import { Home } from './home-page';

export { explorerLinkParams } from '../lib/explorer-location';

export function render(): string {
  return renderToString(<Home />);
}
