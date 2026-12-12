import { createRoot } from 'react-dom/client';
import Explorer from './app/page';
import { readPreparedProfile, readPreparedTable } from './lib/prepared-profiles';
import './app/globals.css';
import './components/profiles/profiles.css';
const manifest = import.meta.env.VITE_PREPARED_PROFILES_SHA256;
const tableManifest = import.meta.env.VITE_PREPARED_TABLES_SHA256;
const indexManifest = import.meta.env.VITE_PREPARED_INDEX_SHA256;
createRoot(document.getElementById('root')!).render(
  <Explorer
    readProfile={manifest ? (collection, table, filters, signal) =>
      readPreparedProfile(collection, table, filters, manifest, signal) : undefined}
    indexManifest={indexManifest}
    readIndex={indexManifest ? async (collection, table, filters, signal) => {
      const {readProfileIndex} = await import('./lib/profile-index');
      return readProfileIndex(collection, table, filters, indexManifest, signal);
    } : undefined}
    tableManifest={tableManifest}
    readTable={tableManifest ? (collection, table, filters, signal) =>
      readPreparedTable(collection, table, filters, tableManifest, signal) : undefined}
  />
);
