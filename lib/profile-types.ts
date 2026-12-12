import type { Collection, Dataset, Filter, Row } from './catalog';
import type { PreparedProfile } from './prepared-profiles';
import type { LookupResult } from './record-lookup';
import type { ProfileRoute } from './profile-keys';

export type NavigateProfile = (href: string) => void;
export type ProfilePageProps = {
  collection: Collection;
  route: ProfileRoute;
  table?: Dataset;
  row: Row | null;
  busy: boolean;
  error: string;
  lookup?: LookupResult;
  previews?: PreparedProfile['sections'];
  progress: number;
  onRetry: () => void;
  onContinue: () => void;
  onStop: () => void;
  onNavigate: NavigateProfile;
};
export type ProfileSection = {
  id: string;
  label: string;
  table: Dataset;
  filters: Filter[];
  unavailable?: string;
};
export type SectionPage = {
  id: string;
  status: 'loading' | 'error' | 'stopped' | 'ready';
  rows: Row[];
  done: boolean;
  error?: string;
  progress: number;
  hasPrevious: boolean;
};
export type ProfileViewProps = ProfilePageProps & {
  sections: ProfileSection[];
  page?: SectionPage;
  onSelect: (id: string) => void;
  onNext: () => void;
  onPrevious: () => void;
  onStopSection: () => void;
  onRetrySection: () => void;
};
