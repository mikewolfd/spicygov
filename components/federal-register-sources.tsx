import { useEffect, useState } from 'react';
import { loadFederalRegisterCitation } from '../lib/federal-rule-topics';
import type { FederalRegisterLocator } from '../lib/source-links';

const browse = 'https://www.govinfo.gov/app/collection/FR';

function FederalRegisterSource({ locator }: { locator: FederalRegisterLocator }) {
  const [result, setResult] = useState<Awaited<ReturnType<typeof loadFederalRegisterCitation>>>();
  useEffect(() => {
    const controller = new AbortController();
    loadFederalRegisterCitation(locator, controller.signal).then(value => {
      if (!controller.signal.aborted) setResult(value);
    });
    return () => controller.abort();
  }, [locator]);

  const { citation, url } = locator;
  return <li>
    <p className="topic-record-meta">{citation}</p>
    {!result && <p role="status">Checking the Federal Register citation…</p>}
    {result?.status === 'found' && <>
      <p>{result.title}</p>
      <p className="topic-record-reason">FR Doc. {result.documentNumber}
        {locator.page !== result.startPage && ' · Document starts at ' + locator.volume + ' FR ' + result.startPage}</p>
      <a className="topic-record-title" href={url} target="_blank" rel="noopener noreferrer">Open {citation} on GovInfo (PDF)</a>
    </>}
    {result?.status === 'missing' && <p role="status">
      The Federal Register lookup found no exact page for {citation}. Check the citation or <a href={browse} target="_blank" rel="noopener noreferrer">browse GovInfo issues</a>.
    </p>}
    {result && result.status !== 'found' && result.status !== 'missing' && <>
      <p className="topic-record-reason" role="status">
        {result.status === 'scanned'
          ? 'Digitized issues are outside this exact lookup. Find the printed number in the PDF if it opens at the start of the issue.'
          : result.status === 'ambiguous'
            ? 'The Federal Register lists multiple documents on this page.'
            : 'The Federal Register lookup could not verify this page.'}
      </p>
      <a href={url} target="_blank" rel="noopener noreferrer">{result.status === 'ambiguous' ? 'Look up the printed page' : 'Try the citation'} on GovInfo (PDF)</a>
      {' · '}<a href={browse} target="_blank" rel="noopener noreferrer">Browse GovInfo issues</a>
    </>}
  </li>;
}

export function FederalRegisterSources({ locators }: { locators: FederalRegisterLocator[] }) {
  return <section aria-labelledby="fr-citation-heading" className="topic-records">
    <h2 id="fr-citation-heading">Federal Register citations</h2>
    <ul className="topic-result-list">
      {locators.map(locator => <FederalRegisterSource key={locator.citation} locator={locator} />)}
    </ul>
  </section>;
}
