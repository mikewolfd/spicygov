import { federalRegisterSources } from '../lib/source-links';

export function FederalRegisterSources({ locators }: {
  locators: ReturnType<typeof federalRegisterSources>['locators'];
}) {
  return <section aria-labelledby="fr-citation-heading" className="topic-records">
    <h2 id="fr-citation-heading">Federal Register citations</h2>
    <ul className="topic-result-list">
      {locators.map(({ citation, url, scannedIssue }) => <li key={citation}>
        <a className="topic-record-title" href={url}>{citation} · Look up on GovInfo (PDF)</a>
        {scannedIssue && <p className="topic-record-reason">For digitized issues, find the printed number in the PDF if it opens at the start of the issue.</p>}
      </li>)}
    </ul>
  </section>;
}
