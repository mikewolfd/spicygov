import { useCallback, useEffect, useState, type MouseEvent } from 'react';
import { createRoot } from 'react-dom/client';
import { FileSearch, GitCompareArrows, Network } from 'lucide-react';
import { SiteFooter, SiteHeader } from '../components/site-header';
import { EntityDossierView } from '../components/entities/EntityDossierView';
import { SixDegreesView } from '../components/entities/SixDegreesView';
import { PowerDiffView } from '../components/entities/PowerDiffView';
import {
  DEFAULT_PUBLICATION_URL,
  fetchPublicationV2,
  loadEntityDirectory,
  type DirectoryEntityItem,
  type PublicationV2Manifest,
} from '../lib/spicyentities-client';
import '../app/globals.css';
import './style.css';

type EntitiesViewMode = 'dossier' | 'paths' | 'diff';

interface EntitiesRoute {
  view: EntitiesViewMode;
  id: string;
  src: string;
  dst: string;
}

function parseRoute(search: string): EntitiesRoute {
  const params = new URLSearchParams(search);
  const rawView = (params.get('view') || '').trim().toLowerCase();
  const id = (params.get('id') || '').trim();
  const src = (params.get('src') || '').trim();
  const dst = (params.get('dst') || '').trim();

  if (rawView === 'paths') return { view: 'paths', id: '', src, dst };
  if (rawView === 'diff') return { view: 'diff', id: '', src: '', dst: '' };
  return { view: 'dossier', id, src: '', dst: '' };
}

function buildRouteHref(route: EntitiesRoute): string {
  const params = new URLSearchParams();
  if (route.view === 'paths') {
    params.set('view', 'paths');
    if (route.src) params.set('src', route.src);
    if (route.dst) params.set('dst', route.dst);
  } else if (route.view === 'diff') {
    params.set('view', 'diff');
  } else if (route.id) {
    params.set('id', route.id);
  }
  const qs = params.toString();
  return qs ? `/entities/?${qs}` : '/entities/';
}

function isPlainLeftClick(event: MouseEvent<HTMLAnchorElement>): boolean {
  return !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0;
}

const PUBLICATION_URL =
  (import.meta.env?.VITE_SPICYENTITIES_PUBLICATION_URL as string | undefined) ||
  DEFAULT_PUBLICATION_URL;

const REMOTE_WORKER_URL =
  (import.meta.env?.VITE_ENTITIES_GRAPH_WORKER_URL as string | undefined) || undefined;

const IS_COROUTE =
  (import.meta.env?.VITE_ENTITIES_COROUTE as string | undefined) === '1';

function EntitiesApp() {
  const [route, setRoute] = useState<EntitiesRoute>(() => parseRoute(window.location.search));
  const [manifest, setManifest] = useState<PublicationV2Manifest | null>(null);
  const [manifestError, setManifestError] = useState<string | null>(null);
  const [directory, setDirectory] = useState<DirectoryEntityItem[]>([]);

  useEffect(() => {
    const onPopState = () => setRoute(parseRoute(window.location.search));
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchPublicationV2(PUBLICATION_URL, { signal: controller.signal })
      .then(pub => {
        if (controller.signal.aborted) return;
        setManifest(pub);
        setManifestError(null);
        return loadEntityDirectory(pub, { signal: controller.signal })
          .then(items => {
            if (!controller.signal.aborted) setDirectory(items);
          })
          .catch(() => {
            // Directory autocomplete is an enhancement; direct ID lookups remain fully functional.
          });
      })
      .catch(err => {
        if (!controller.signal.aborted) {
          setManifestError(err instanceof Error ? err.message : String(err));
        }
      });
    return () => controller.abort();
  }, []);

  const navigate = useCallback((next: EntitiesRoute) => {
    const href = buildRouteHref(next);
    if (window.location.pathname + window.location.search !== href) {
      window.history.pushState(null, '', href);
    }
    setRoute(next);
    window.scrollTo({ top: 0, behavior: 'auto' });
  }, []);

  const navigateEntity = useCallback(
    (entityId: string) => {
      navigate({ view: 'dossier', id: entityId, src: '', dst: '' });
    },
    [navigate],
  );

  const openSixDegreesFrom = useCallback(
    (srcEntityId: string) => {
      navigate({ view: 'paths', id: '', src: srcEntityId, dst: '' });
    },
    [navigate],
  );

  const openSixDegreesPair = useCallback(
    (srcEntityId: string, dstEntityId: string) => {
      navigate({ view: 'paths', id: '', src: srcEntityId, dst: dstEntityId });
    },
    [navigate],
  );

  const updateSixDegreesQuery = useCallback(
    (src: string, dst: string) => {
      const next: EntitiesRoute = { view: 'paths', id: '', src, dst };
      const href = buildRouteHref(next);
      if (window.location.pathname + window.location.search !== href) {
        window.history.replaceState(null, '', href);
      }
      setRoute(next);
    },
    [],
  );

  const tabs: { id: EntitiesViewMode; label: string; href: string; icon: typeof FileSearch }[] = [
    { id: 'dossier', label: 'Entity Dossier', href: '/entities/', icon: FileSearch },
    { id: 'paths', label: 'Six Degrees', href: '/entities/?view=paths', icon: Network },
    { id: 'diff', label: 'Weekly Power-Diff', href: '/entities/?view=diff', icon: GitCompareArrows },
  ];

  return (
    <div className="se-page">
      <a className="skip-link" href="#entities-main">
        Skip to entities explorer
      </a>
      <SiteHeader
        active="entities"
        corouteMode={IS_COROUTE}
        onSamePageClick={() => navigate({ view: 'dossier', id: '', src: '', dst: '' })}
      />

      <main id="entities-main" className="se-shell">
        <div className="se-masthead">
          <div>
            <p className="sg-eyebrow">SpicyEntities · Publishable Public Graph</p>
            <h1 className="se-page-title">Entities</h1>
          </div>

          <nav className="se-lens-tabs" aria-label="Entities views">
            {tabs.map(tab => {
              const Icon = tab.icon;
              const isCurrent = route.view === tab.id;
              return (
                <a
                  key={tab.id}
                  href={tab.href}
                  aria-current={isCurrent ? 'page' : undefined}
                  className={`se-lens-tab${isCurrent ? ' is-active' : ''}`}
                  onClick={e => {
                    if (!isPlainLeftClick(e)) return;
                    e.preventDefault();
                    navigate({
                      view: tab.id,
                      id: tab.id === 'dossier' ? route.id : '',
                      src: tab.id === 'paths' ? route.src : '',
                      dst: tab.id === 'paths' ? route.dst : '',
                    });
                  }}
                >
                  <Icon size={15} aria-hidden="true" />
                  <span>{tab.label}</span>
                </a>
              );
            })}
          </nav>
        </div>

        {manifest && (
          <div className="se-release-bar">
            <span>
              Release <code>{manifest.releaseId}</code>
            </span>
            <span aria-hidden="true">·</span>
            <span>Published {manifest.publishedAt.slice(0, 10)}</span>
            <span aria-hidden="true">·</span>
            <span className="se-audit-pill">Privacy audit passed · publishable only</span>
          </div>
        )}

        {route.view === 'dossier' && (
          <EntityDossierView
            manifest={manifest}
            manifestError={manifestError}
            entityId={route.id}
            directory={directory}
            onNavigateEntity={navigateEntity}
            onOpenSixDegrees={openSixDegreesFrom}
            onOpenSixDegreesPair={openSixDegreesPair}
          />
        )}

        {route.view === 'paths' && (
          <SixDegreesView
            manifest={manifest}
            manifestError={manifestError}
            srcEntityId={route.src}
            dstEntityId={route.dst}
            directory={directory}
            remoteWorkerUrl={REMOTE_WORKER_URL}
            onUpdateQuery={updateSixDegreesQuery}
            onNavigateEntity={navigateEntity}
          />
        )}

        {route.view === 'diff' && (
          <PowerDiffView manifest={manifest} onNavigateEntity={navigateEntity} />
        )}
      </main>

      <SiteFooter corouteMode={IS_COROUTE} />
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<EntitiesApp />);
