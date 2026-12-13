import { citations, type Citation } from './example-citations';

export const briefingPrompt = 'I’m briefing my team on H.R. 4495 in the 119th Congress. Who sponsored it and which committee received it? Cite the records and flag any gaps.';
export const originalBill = 'https://www.govinfo.gov/content/pkg/BILLS-119hr4495ih/html/BILLS-119hr4495ih.htm';

// Each link sits alongside the claim it supports, both on the page and in chat.
type Example = {
  question: string;
  answer: (string | Citation)[];
  followUp: string;
  sourceNotes: string;
};

export const examples: Example[] = [
  {
    question: 'Why did schools get more time to cut salt in lunches?',
    answer: [
      'The U.S. Department of Agriculture ',
      citations.feedback,
      ' for the extra time. In 2023, it ',
      citations.proposal,
      ' in sodium limits. Its ',
      citations.limits,
      ' set one reduction of about 15% for the 2027–28 school year.',
    ],
    followUp: 'What concerns did schools raise, and how did the department respond?',
    sourceNotes: 'Compare Federal Register documents 2023-02102 and 2024-08098 for rule 0584-AE88. See pages 31996–97 and 32046 of the final rule.',
  },
  {
    question: 'What did the 33–21 farm bill vote decide?',
    answer: [
      'The House Agriculture Committee ',
      citations.vote,
      ' to advance the 2024 farm bill. The ',
      citations.markup,
      ' shows how the committee amended ',
      citations.bill,
      '. The measure still needed approval from the full House.',
    ],
    followUp: 'Which changes did the committee adopt?',
    sourceNotes: 'Check H.R. 8467 in the 118th Congress against House Agriculture meeting 117371 and roll call 6.',
  },
  {
    question: 'How full were federal headquarters in 2023?',
    answer: [
      'The Government Accountability Office ',
      citations.testimony,
      ' that 17 of 24 agencies used a quarter or less of their headquarters capacity on average. Its ',
      citations.methods,
      ' put that figure in context. Researchers sampled one week each in January, February, and March.',
    ],
    followUp: 'How did the investigators measure capacity, and what can the sample tell us about the rest of the year?',
    sourceNotes: 'Compare GAO-23-107060 with GAO-24-107006.',
  },
];

export function examplePrompt(example: Example) {
  const sources: string[] = [];
  const answer = example.answer.map(part => {
    if (typeof part === 'string') return part;
    const { label, url } = part;
    sources.push('[' + (sources.length + 1) + '] ' + url);
    return label + ' [' + sources.length + ']';
  }).join('');
  return [
    example.question, '', 'SpicyGov summary', answer, '', ...sources, '',
    example.followUp + ' ' + example.sourceNotes,
    'Cite the passages you can verify. If you cannot open a source, say so and distinguish the summary from what you checked.',
  ].join('\n');
}
