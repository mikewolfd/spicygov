import type {ReactNode} from 'react';
import type {NavigateProfile} from '../../lib/profile-types';

export function ProfileLink({href, onNavigate, children}: {href: string; onNavigate: NavigateProfile; children: ReactNode}) {
  return <a href={href} onClick={event => {
    if (event.button || event.ctrlKey || event.shiftKey || event.altKey || event.metaKey) return;
    event.preventDefault();
    onNavigate(href);
  }}>{children}</a>;
}
