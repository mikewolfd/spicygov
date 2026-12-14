import type { ScoreData } from './scorecard-results';
import type { Collection, Dataset, Filter, Row } from './catalog';
import type { PreparedProfile, PreparedTableRecord } from './prepared-profiles';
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
  preparedTable?: PreparedTableRecord;
  tableManifest?: string;
  previews?: PreparedProfile['sections'];
  progress: number;
  onRetry: () => void;
  onContinue: () => void;
  onStop: () => void;
  onNavigate: NavigateProfile;
  hideToolbar?: boolean;
};
export type ProfileSection = {
  id: string;
  label: string;
  table: Dataset;
  filters: Filter[];
  preparedIndex?: string;
  unavailable?: string;
};
export type SectionPage = {
  id: string;
  status: 'loading' | 'error' | 'stopped' | 'ready';
  rows: Row[];
  done: boolean;
  count?: number;
  offset?: number;
  linkable?: boolean[];
  dashboard?: boolean;
  fallback?: 'list' | 'page' | 'saved';
  error?: string;
  progress: number;
  hasPrevious: boolean;
  /** Results from the release that supplied this whole list. They describe exactly these rows. */
  scores?: ScoreData;
};
export type ProfileViewProps = ProfilePageProps & {
  roll?: Row;
  contextFacts?: {label:string;value:string}[];
  supplementError?: string;
  sections: ProfileSection[];
  page?: SectionPage;
  onSelect: (id: string) => void;
  onNext: () => void;
  onPrevious: () => void;
  onStopSection: () => void;
  onRetrySection: () => void;
};
