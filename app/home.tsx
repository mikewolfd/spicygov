import { createRoot, hydrateRoot } from 'react-dom/client';
import { Home } from './home-page';

// Production index.html carries the landing page prerendered by
// scripts/prerender-home.mjs; the development server serves an empty root.
const root = document.getElementById('root')!;
if (root.hasChildNodes()) hydrateRoot(root, <Home />);
else createRoot(root).render(<Home />);
