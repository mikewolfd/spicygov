import { createRoot } from 'react-dom/client';
import Explorer from './app/page';
import './app/globals.css';
import './components/profiles/profiles.css';
createRoot(document.getElementById('root')!).render(<Explorer />);
