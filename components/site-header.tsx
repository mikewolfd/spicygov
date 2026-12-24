import { useEffect, useRef, useState, type MouseEvent, type ReactNode } from 'react';
import { ArrowUpRight, Menu, X } from 'lucide-react';
import { explorerHref } from '../lib/explorer-location';
import './site-header.css';

export type NavPageId = 'home' | 'search' | 'explore' | 'entities' | 'topics' | 'sources' | 'mcp';

type NavItem = {
  id: Exclude<NavPageId, 'home'>;
  label: string;
  href: string;
  hint: string;
};

const navItems: NavItem[] = [
  { id: 'search', label: 'Search', href: '/search/', hint: 'Members, bills, IDs' },
  { id: 'explore', label: 'Explore', href: explorerHref, hint: 'Data tables' },
  { id: 'entities', label: 'Entities', href: '/entities/', hint: 'Dossiers, paths & diffs' },
  { id: 'topics', label: 'Topics', href: '/topics/', hint: 'Rules & hearings' },
  { id: 'sources', label: 'Sources', href: '/sources/', hint: 'Catalog & downloads' },
  { id: 'mcp', label: 'MCP', href: '/mcp/', hint: 'Connect your AI' },
];

export function SiteHeader({
  active,
  rightSlot,
  onSamePageClick,
  fullBleed = false,
}: {
  active: NavPageId;
  rightSlot?: ReactNode;
  onSamePageClick?: (id: NavPageId) => void;
  fullBleed?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const dialogRef = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  function handleLinkClick(event: MouseEvent<HTMLAnchorElement>, id: NavPageId) {
    if (
      onSamePageClick &&
      id === active &&
      !event.metaKey &&
      !event.ctrlKey &&
      !event.shiftKey &&
      !event.altKey &&
      event.button === 0
    ) {
      event.preventDefault();
      setOpen(false);
      onSamePageClick(id);
    } else {
      setOpen(false);
    }
  }

  const shortcut =
    active === 'home'
      ? { label: 'Search', href: '/search/' }
      : active === 'explore'
        ? undefined
        : { label: 'Explore', href: explorerHref };

  return (
    <header className={`sg-header${fullBleed ? ' is-full' : ''}`}>
      <div className="sg-header-inner">
        <a
          className="sg-wordmark"
          href="/"
          onClick={e => handleLinkClick(e, 'home')}
        >
          spicygov<span className="sg-star" aria-hidden="true">✳</span>
        </a>

        <nav className="sg-nav" aria-label="Main">
          {navItems.map(item => (
            <a
              key={item.id}
              href={item.href}
              aria-current={active === item.id ? 'page' : undefined}
              onClick={e => handleLinkClick(e, item.id)}
            >
              {item.label}
            </a>
          ))}
          <a
            href="https://docs.spicygov.ai"
            target="_blank"
            rel="noopener noreferrer"
            className="sg-ext"
          >
            Docs <ArrowUpRight size={14} aria-hidden="true" />
          </a>
        </nav>

        <div className="sg-header-right">
          {rightSlot}
          {shortcut && (
            <a className="sg-mobile-shortcut" href={shortcut.href}>
              {shortcut.label}
            </a>
          )}
          <button
            type="button"
            className="sg-menu-btn"
            aria-haspopup="dialog"
            aria-expanded={open}
            aria-controls="sg-mobile-menu"
            onClick={() => setOpen(true)}
          >
            <Menu size={17} aria-hidden="true" />
            <span>Menu</span>
          </button>
        </div>
      </div>

      <dialog
        id="sg-mobile-menu"
        ref={dialogRef}
        className="sg-menu-dialog"
        aria-label="Site navigation"
        onClose={() => setOpen(false)}
        onClick={event => {
          if (event.target === dialogRef.current) setOpen(false);
        }}
      >
        <div className="sg-menu-head">
          <span className="sg-wordmark">
            spicygov<span className="sg-star" aria-hidden="true">✳</span>
          </span>
          <button
            type="button"
            className="sg-menu-close"
            aria-label="Close menu"
            onClick={() => setOpen(false)}
          >
            <X size={18} aria-hidden="true" />
            <span>Close</span>
          </button>
        </div>
        <nav className="sg-menu-links" aria-label="Mobile navigation">
          {navItems.map(item => (
            <a
              key={item.id}
              href={item.href}
              aria-current={active === item.id ? 'page' : undefined}
              onClick={e => handleLinkClick(e, item.id)}
            >
              <span className="sg-menu-label">{item.label}</span>
              <span className="sg-menu-hint">{item.hint}</span>
            </a>
          ))}
          <div className="sg-menu-sep" role="separator" />
          <a
            href="https://docs.spicygov.ai"
            target="_blank"
            rel="noopener noreferrer"
            onClick={() => setOpen(false)}
          >
            <span className="sg-menu-label">
              Data docs <ArrowUpRight size={15} aria-hidden="true" />
            </span>
            <span className="sg-menu-hint">docs.spicygov.ai</span>
          </a>
        </nav>
      </dialog>
    </header>
  );
}

export function SiteFooter({ fullBleed = false }: { fullBleed?: boolean }) {
  return (
    <footer className={`sg-footer${fullBleed ? ' is-full' : ''}`}>
      <div className="sg-footer-inner">
        <nav className="sg-footer-nav" aria-label="Footer navigation">
          {navItems.map(item => (
            <a key={item.id} href={item.href}>
              {item.label}
            </a>
          ))}
          <a href="https://docs.spicygov.ai" target="_blank" rel="noopener noreferrer">
            Data docs <ArrowUpRight size={13} aria-hidden="true" />
          </a>
          <a href="/LICENSE.txt">License</a>
          <a href="/NOTICE.txt">Notice</a>
          <a href="/third-party-licenses.md">Third-party notices</a>
          <a
            href="https://github.com/mikewolfd/spicygov/blob/main/BRAND.md"
            target="_blank"
            rel="noopener noreferrer"
          >
            Brand <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        </nav>
        <p className="sg-footer-credit">
          <span className="sg-star" aria-hidden="true">✳</span>
          <span>
            Made by{' '}
            <a href="https://www.linkedin.com/in/michael-deeb/" target="_blank" rel="noopener noreferrer">
              Michael Deeb
            </a>{' '}
            at{' '}
            <a href="https://tealwolf.consulting/" target="_blank" rel="noopener noreferrer">
              Tealwolf Consulting
            </a>
            , with support from{' '}
            <a href="https://www.civictechdc.org/" target="_blank" rel="noopener noreferrer">
              Civic Tech DC
            </a>
            .
          </span>
        </p>
      </div>
    </footer>
  );
}
