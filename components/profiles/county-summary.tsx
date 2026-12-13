import {surveyValue} from '../../lib/profile-details';
import type { Row } from '../../lib/catalog';
import { text } from './record-links';

export function CountySummary({row}: {row: Row}) {
  const income = row.measure === 'median_household_income' && row.unit === 'USD; inflation-adjusted to vintage';
  const population = row.measure === 'population' && row.unit === 'persons';
  const vintage = row.vintage;
  const valid = (income || population) && typeof vintage === 'number' && Number.isInteger(vintage) && vintage >= 1000 && vintage <= 9999;
  return <>
    <h1>{text(row.name) || text(row.county_geoid)}</h1>
    <p className="profile-byline">County ID {text(row.county_geoid)} · American Community Survey · Five-year estimates{valid && ' · ' + (vintage - 4) + '–' + vintage}</p>
    {valid ? <>
      <dl className="profile-facts">
        <div><dt>{income ? 'Median household income' : 'Population'}</dt>
          <dd>{surveyValue(row.estimate_raw, row.estimate_status, income)}</dd></div>
        <div><dt>90% margin of error</dt>
          <dd>{surveyValue(row.margin_raw, row.margin_status, income, true)}</dd></div>
      </dl>
      <p className="profile-muted">{income ? 'Income is in ' + vintage + ' dollars.' : 'Population is measured in people.'}
        {row.margin_status === 'controlled_estimate' && ' The Census Bureau reports no margin of error for this controlled estimate.'}</p>
    </> : <p>Open View record to check the measure, period and units.</p>}
  </>;
}
