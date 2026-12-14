import type {ReactNode} from 'react';
import type {NavigateProfile} from '../../lib/profile-types';

export function ProfileLink({href, onNavigate, className, children}: {href: string; onNavigate: NavigateProfile; className?: string; children: ReactNode}) {
  return <a href={href} className={className} onClick={event => {
    if (event.button || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    onNavigate(href);
  }}>{children}</a>;
}
