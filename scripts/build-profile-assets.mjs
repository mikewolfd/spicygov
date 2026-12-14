/** Compile the UI portion of a retained Pages release with pinned R2 profiles.
 * The coverage maps and catalog come from the checked retained container.
 */
import {spawnSync} from 'node:child_process';
import selection from '../content/profile-release.json' with {type:'json'};

for (const role of ['members','tables','index','lists','facts','scorecards','summaries']) {
  if (!/^[a-f0-9]{64}$/.test(selection[role])) throw Error('Invalid profile digest for ' + role);
}
const result = spawnSync('npm', ['run', 'build:assets'], {stdio:'inherit', env:{
  ...process.env, VITE_SOURCE_CATALOG_URL:'/source-catalog/manifest.json',
  VITE_PREPARED_REMOTE:'true',
  VITE_PREPARED_PROFILES_SHA256:selection.members,
  VITE_PREPARED_TABLES_SHA256:selection.tables,
  VITE_PREPARED_INDEX_SHA256:selection.index,
  VITE_DASHBOARD_LISTS:selection.lists,
  VITE_DASHBOARD_FACTS:selection.facts,
  VITE_SCORECARD_RELEASE:selection.scorecards,
  VITE_DASHBOARD_SUMMARIES:selection.summaries,
}});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
