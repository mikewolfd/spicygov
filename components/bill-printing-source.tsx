import type { Row } from '../lib/catalog';
import { billPrintingSource } from '../lib/source-links';

export function BillPrintingSource({ row }: { row: Row }) {
  const source = billPrintingSource(row);
  switch (source.status) {
    case 'text':
      return <section className="source-reference" aria-label="Official printing">
        <strong>{typeof row.label === 'string' && row.label ? row.label : 'Official printing'}</strong>
        <p>{source.packageId}</p>
        <p><a href={source.html} target="_blank" rel="noreferrer">Open printing on GovInfo</a></p>
        <p><a href={source.pdf} target="_blank" rel="noreferrer">GovInfo PDF</a></p>
      </section>;
    case 'listing':
      return <section className="source-reference" aria-label="Official printing">
        <p>This record lists a version without a text rendition in this publication.</p>
        {source.details && <p><a href={source.details} target="_blank" rel="noreferrer">Open the GovInfo package listing</a></p>}
      </section>;
    case 'missing':
      return <p className="source-reference">This record has no GovInfo package for the selected printing.</p>;
    case 'mismatch':
      return <p className="source-reference">The recorded GovInfo package could not be verified for this bill and version.</p>;
  }
}
