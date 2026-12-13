// Short readings from the linked editions. The middle part of each passage is
// highlighted. Keep surrounding text in reading order and editorial notes separate.
export type Citation = {
  label: string;
  url: string;
  publisher: string;
  title: string;
  reference: string;
  passage: [lead: string, highlight: string, end: string];
  before?: string;
  after?: string;
  note?: string;
};

const usda = 'U.S. Department of Agriculture';
const agriculture = 'House Committee on Agriculture';
const gao = 'U.S. Government Accountability Office';
const finalRule = 'https://www.govinfo.gov/content/pkg/FR-2024-04-25/html/2024-08098.htm';

export const citations = {
  feedback: {
    label: 'credited public feedback',
    url: finalRule + '#:~:text=Additionally%2C%20based%20on%20public%20input',
    publisher: usda,
    title: 'Public input on school meals',
    reference: 'Final rule · April 25, 2024 · Federal Register, p. 32046',
    passage: [
      'Additionally, ',
      'based on public input, this final rule allows schools more time to gradually reduce sodium',
      ' and includes a commitment from USDA to conduct a study on the potential associations between sodium reduction and student participation.',
    ],
    before: 'USDA also considered respondent input on other provisions in this rulemaking. For example, based on stakeholder feedback, this rule does not finalize the proposed limit on grain-based desserts offered at breakfast.\n\n',
    after: '\n\nUSDA expects that this change from the proposed rule will make the sodium limits more achievable for schools, including small schools, as it will allow more time for menu adjustments and product reformulation.',
  },
  proposal: {
    label: 'proposed three reductions',
    url: 'https://www.govinfo.gov/content/pkg/FR-2023-02-07/html/2023-02102.htm#:~:text=would%20set%20forth%20three%20reductions',
    publisher: usda,
    title: 'Proposed school lunch sodium limits',
    reference: 'Proposed rule · February 7, 2023 · Federal Register, p. 8066',
    passage: [
      'For school lunch, ',
      'this proposed rule would set forth three reductions',
      ', to be phased in as follows and as shown in the chart below:',
    ],
    after: '\n\nSY 2025-2026: Schools will implement a 10 percent reduction from SY 2024-2025 school lunch sodium limits.\n\nSY 2027-2028: Schools will implement a 10 percent reduction from SY 2026-2027 school lunch sodium limits.\n\nSY 2029-2030: Schools will implement a 10 percent reduction from SY 2028-2029 school lunch sodium limits.',
  },
  limits: {
    label: '2024 final rule',
    url: finalRule + '#:~:text=By%20SY%202027-2028%2C%20schools%20must%20implement%20an%20approximate%2010',
    publisher: usda,
    title: 'Final school lunch sodium limits',
    reference: 'Final rule · April 25, 2024 · Federal Register, pp. 31996–97',
    before: 'For the next three school years, through SY 2026-2027, schools will maintain current sodium limits (Sodium Target 1A for lunch and Sodium Target 1 for breakfast).\n\n',
    passage: [
      'By SY 2027-2028, schools must implement an approximate 10 percent reduction for breakfast and ',
      'an approximate 15 percent reduction for lunch',
      ' from current sodium limits, depending on the age/grade group.',
    ],
    after: '\n\nThe current sodium limit and the sodium reduction finalized in this rulemaking are shown in the charts below. The current sodium limits for school lunch and breakfast will remain in place through June 30, 2027.',
  },
  vote: {
    label: 'voted 33–21',
    url: 'https://docs.house.gov/meetings/AG/AG00/20240523/117371/CRPT-118-AG00-Vote006-20240523.pdf',
    publisher: agriculture,
    title: 'The vote on H.R. 8467',
    reference: 'Record vote 06 · May 24, 2024 · Transcription',
    before: 'Measure: HR 8467 to be reported favorably to the House\nOffered by: Lucas\nAgreed To: Yes\nRecord Vote No.: 06\n\n',
    passage: ['Totals     ', 'Yea 33     Nay 21', ''],
    note: 'The roll-call sheet lists each member’s vote between the measure and the totals. The committee voted to send the bill to the House.',
  },
  markup: {
    label: 'meeting record',
    url: 'https://docs.house.gov/Committee/Calendar/ByEvent.aspx?EventID=117371',
    publisher: agriculture,
    title: 'Amendments to the farm bill',
    reference: 'H.R. 8467 · May 23, 2024 · Meeting 117371',
    before: 'Amendment #7, Offered by Mr. Van Orden, was offered and withdrawn.\n\n',
    passage: ['Amendment #8, offered by Mr. Van Orden, ', 'was agreed to by voice', '.'],
    after: '\n\nAmendment #9, Offered by Mr. Lucas, was offered and withdrawn.',
  },
  bill: {
    label: 'the original bill',
    url: 'https://www.govinfo.gov/content/pkg/BILLS-118hr8467ih/html/BILLS-118hr8467ih.htm',
    publisher: 'U.S. House of Representatives',
    title: 'H.R. 8467 as introduced',
    reference: '118th Congress · May 21, 2024 · First page',
    before: 'IN THE HOUSE OF REPRESENTATIVES\nMay 21, 2024\n\n',
    passage: [
      'Mr. Thompson of Pennsylvania ',
      'introduced the following bill; which was referred to the Committee on Agriculture',
      '',
    ],
    after: '\n\nA BILL\nTo provide for the reform and continuation of agricultural and other programs of the Department of Agriculture through fiscal year 2029, and for other purposes.',
  },
  testimony: {
    label: 'told Congress',
    url: 'https://www.gao.gov/assets/gao-23-107060.pdf#page=9',
    publisher: gao,
    title: 'How much headquarters space agencies used',
    reference: 'GAO-23-107060 · September 27, 2023 · Page 7',
    passage: ['… ', '17 of the 24 federal agencies used on average an estimated 25 percent or less', ''],
    after: ' of the capacity of their headquarters buildings.',
    note: 'GAO compared daily building entries with capacity estimated from usable floor space. Even the agencies at the high end averaged 40 to 49 percent during the sampled weeks.',
  },
  methods: {
    label: 'study methods',
    url: 'https://www.gao.gov/products/gao-24-107006',
    publisher: gao,
    title: 'When GAO measured attendance',
    reference: 'GAO-24-107006 · October 26, 2023 · Why GAO Did This Study',
    before: '… attendance data from the 24 agencies in the Federal Real Property Council for ',
    passage: ['', '1 week each in January, February, and March of 2023', '.'],
    note: 'GAO divided attendance during those weeks by each building’s estimated capacity. This sample covers three weeks in early 2023.',
  },
} satisfies Record<string, Citation>;
