// Zaida Heredia / CCOS-48 (ZIP 33186). Regression for the 15-fix batch Yahoska approved.
// Typed meds (email 2026-11-25 + chat): Januvia 100, Metoprolol-100, Olmesartan medoxil 40,
// Amlodipine 5, Metformin 500 ER, Dapagliflozin-10, Ozempic .5.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');

const D = require('./drugNames');
const F = require('./formularyLookup');
const N = require('./doctorPlanNarrow');
const R = require('./comparisonRules');
const P = require('./providerNetwork');
const exp = require('../artifacts/comparison-export.js');
const DN = require('../artifacts/doctor-name.js');

const ZAIDA_MEDS = [
  'Januvia 100',
  'Metoprolol-100',
  'Olmesartan medoxil 40',
  'Amlodipine 5',
  'Metformin 500 ER',
  'Dapagliflozin-10',
  'Ozempic .5',
];
const ZAIDA_EMAIL_MEDS = [
  'Januvia-100mg',
  'Metoprolol- 100mg',
  'Olmesartan medoxil-40mg',
  'Amlodipine-5.g',
  'Metformin -500mg er',
  'Dapagliflozin-10mg',
  'Ozempic-.5 mg',
];
const ZAIDA_PLANS = ['H5420-001', 'H1036-054C', 'H4140-023', 'H4140-022', 'H1609-093'];

describe('1. hyphen before a dose is a separator', () => {
  it('strips the hyphen on Zaida\'s typed strings and the email originals', () => {
    assert.equal(D.splitDoseHyphen('Metoprolol-100mg'), 'Metoprolol 100mg');
    assert.equal(D.splitDoseHyphen('Dapagliflozin-10'), 'Dapagliflozin 10');
    assert.equal(D.splitDoseHyphen('Ozempic-.5 mg'), 'Ozempic .5 mg');
    assert.equal(D.splitDoseHyphen('Metoprolol- 100mg'), 'Metoprolol 100mg');
    assert.equal(D.splitDoseHyphen('Januvia-100mg'), 'Januvia 100mg');
    assert.equal(D.drugNameBase('Metoprolol-100'), 'metoprolol');
    assert.equal(D.drugNameBase('Dapagliflozin-10'), 'dapagliflozin');
    assert.equal(F.drugCatalogQuery('Metoprolol-100mg'), 'Metoprolol');
    assert.equal(F.drugCatalogQuery('Dapagliflozin-10'), 'Dapagliflozin');
  });
});

describe('2. single-ingredient ask never resolves to a combo', () => {
  it('Metoprolol-100 picks plain metoprolol, not metoprolol-HCTZ', () => {
    const pick = F.pickCatalogMatch([
      { name: 'Metoprolol Tartrate-Hydrochlorothiazide 100-25 MG', ndc: 'combo' },
      { name: 'Metoprolol Tartrate 100 MG Oral Tablet', ndc: 'single' },
    ], 'Metoprolol-100');
    assert.equal(pick && pick.ndc, 'single');
  });
  it('Dapagliflozin-10 picks plain dapagliflozin, not dapagliflozin-saxagliptin', () => {
    const pick = F.pickCatalogMatch([
      { name: 'Dapagliflozin-Saxagliptin 10-5 MG', ndc: 'combo' },
      { name: 'Dapagliflozin 10 MG Oral Tablet', ndc: 'single' },
    ], 'Dapagliflozin-10');
    assert.equal(pick && pick.ndc, 'single');
  });
  it('returns null when the catalog only has a combo for a single-ingredient ask', () => {
    assert.equal(F.pickCatalogMatch([{ name: 'Metoprolol-HCTZ 50-25 MG' }], 'Metoprolol-100'), null);
  });
  it('still picks a one-word combo brand (Lotrel)', () => {
    const pick = F.pickCatalogMatch(
      [{ name: 'Amlodipine 10 MG / Benazepril 40 MG Oral Capsule [Lotrel]', ndc: 'lotrel' }],
      'Lotrel'
    );
    assert.equal(pick && pick.ndc, 'lotrel');
  });
});

describe('3. ER/XR stays the dosage form', () => {
  it('Metformin 500 ER matches ER, not IR', () => {
    const q = 'Metformin 500 ER';
    const hints = F.queryProductHints(q);
    assert.equal(hints.er, true);
    assert.deepEqual(hints.strengths, [{ value: '500', unit: 'mg' }]);
    assert.equal(F.conceptMatchesQuery({ name: 'metformin hydrochloride 500 MG Extended Release Oral Tablet' }, q), true);
    assert.equal(F.conceptMatchesQuery({ name: 'metformin hydrochloride 500 MG Oral Tablet' }, q), false);
    assert.equal(F.catalogMatchesHints({ name: 'METFORMIN HCL ER 500 MG TABLET' }, q), true);
    assert.equal(F.catalogMatchesHints({ name: 'METFORMIN HCL 500 MG TABLET' }, q), false);
  });
});

describe('4. .5 mg is 0.5 mg, not 5', () => {
  it('parses Ozempic .5 and the email Ozempic-.5 mg as 0.5 mg', () => {
    assert.deepEqual(F.queryProductHints('Ozempic .5').strengths, [{ value: '0.5', unit: 'mg' }]);
    assert.deepEqual(F.queryProductHints('Ozempic .5 mg').strengths, [{ value: '0.5', unit: 'mg' }]);
    assert.deepEqual(F.queryProductHints('Ozempic-.5 mg').strengths, [{ value: '0.5', unit: 'mg' }]);
    assert.equal(F.conceptMatchesQuery({ name: 'semaglutide 0.5 MG Auto-Injector [Ozempic]' }, 'Ozempic .5'), true);
    assert.equal(F.queryProductHints('Ozempic .5').strengths.some((s) => s.value === '5'), false);
  });
});

describe('5. spelling suggestions below the auto-fix cutoff', () => {
  it('auto-corrects Olmesartan medoxil via a clearly matching suggestion', async () => {
    D._nameCache.clear();
    const saved = D.AGENT_MED_SPELLINGS['olmesartan medoxil'];
    delete D.AGENT_MED_SPELLINGS['olmesartan medoxil'];
    const fakeFetch = async (url) => {
      const u = String(url);
      const json = (obj) => ({ ok: true, text: async () => JSON.stringify(obj) });
      if (/\/rxcui\.json/.test(u)) return json({ idGroup: {} });
      if (/\/approximateTerm\.json/.test(u)) {
        return json({
          approximateGroup: {
            candidate: [{ source: 'RXNORM', name: 'olmesartan', rxcui: '321064', score: 40 }],
          },
        });
      }
      if (/\/rxcui\/321064\/related\.json/.test(u)) {
        return json({ relatedGroup: { conceptGroup: [{ conceptProperties: [{ name: 'olmesartan' }] }] } });
      }
      if (/\/spellingsuggestions\.json/.test(u)) {
        return json({ suggestionGroup: { suggestionList: { suggestion: ['olmesartan medoxomil'] } } });
      }
      return json({});
    };
    try {
      const hit = await D.resolveDrugName('Olmesartan medoxil 40', fakeFetch);
      assert.equal(hit.status, 'corrected');
      assert.match(hit.name, /olmesartan medoxomil/i);
      assert.match(hit.query, /olmesartan medoxomil/i);
      assert.doesNotMatch(hit.query, /medoxil/i);
    } finally {
      if (saved) D.AGENT_MED_SPELLINGS['olmesartan medoxil'] = saved;
    }
  });
  it('local AGENT_MED_SPELLINGS maps olmesartan medoxil in one row', async () => {
    D._nameCache.clear();
    const hit = await D.resolveDrugName('Olmesartan medoxil 40', async () => ({ ok: true, text: async () => '{}' }));
    assert.equal(hit.status, 'corrected');
    assert.equal(hit.name, 'olmesartan medoxomil');
  });
});

describe('6. unresolvable typo asks once in a follow-up bubble', () => {
  it('table keeps the typed name + not confirmed; Did you mean is only the bubble', () => {
    const r = {
      drugName: 'Olmesartan medoxil 40',
      inputName: 'Olmesartan medoxil 40',
      nameCheck: { status: 'ambiguous', input: 'Olmesartan medoxil 40', suggestion: 'olmesartan medoxomil' },
      byPlanId: {},
    };
    const label = N.drugLabel(r, r.drugName);
    assert.doesNotMatch(label, /❓|did you mean/i);
    assert.match(label, /olmesartan medoxil/i);
    assert.equal(N.drugCell(null, false, r), R.NOT_CONFIRMED_CELL);
    const qs = N.drugSpellingQuestions([r], '');
    assert.equal(qs.length, 1);
    assert.match(qs[0], /Did you mean \*\*olmesartan medoxomil\*\*/);
    const table = N.medsTable([r], [{ planId: 'H5420-001', name: 'UHC' }]);
    assert.doesNotMatch(table, /❓|Did you mean/i);
    assert.doesNotMatch(table, /\bConfirm\b/);
  });
});

describe('7. brand vs generic NDCs', () => {
  it('a Januvia ask matches the branded concept, not generic sitagliptin', () => {
    const q = 'Januvia 100';
    assert.equal(F.conceptMatchesQuery({ name: 'sitagliptin 100 MG Oral Tablet [Januvia]' }, q), true);
    assert.equal(F.conceptMatchesQuery({ name: 'sitagliptin 100 MG Oral Tablet' }, q), false);
  });
});

describe('8. doctor cache stores only complete results', () => {
  it('rejects timeout, partial, and pending snapshots', () => {
    assert.equal(P.lookupResultComplete({ status: 'timeout', structured: { status: 'timeout', pending: [], networks: [] } }), false);
    assert.equal(P.lookupResultComplete({ status: 'partial', structured: { status: 'partial', pending: ['Humana Find Care'], networks: [] } }), false);
    assert.equal(P.lookupResultComplete({
      status: 'done',
      structured: { status: 'done', pending: [], networks: [{ carrier: 'Humana', status: 'timeout' }] },
    }), false);
    assert.equal(P.lookupResultComplete({
      status: 'done',
      structured: { status: 'done', pending: [], networks: [{ carrier: 'Humana', status: 'checked' }] },
    }), true);
  });
});

describe('9. timeout cells say ⏱ timed out, not a silent ❔', () => {
  it('pending or timeout-status Humana/Aetna show the timed-out legend', () => {
    const d = {
      requestedName: 'Arce', doctorName: 'ROBERTO ARCE', npi: '1000000001', status: 'partial',
      pending: ['Humana Find Care', 'Aetna guest search'],
      networks: [
        { carrier: 'Humana', status: 'timeout', error: 'timeout' },
        { carrier: 'Aetna', status: 'timeout', error: 'timeout' },
      ],
    };
    assert.equal(N.unknownCell(d, 'Humana'), R.TIMED_OUT_CELL);
    assert.equal(N.unknownCell(d, 'Aetna'), R.TIMED_OUT_CELL);
    assert.match(R.TIMED_OUT_CELL, /⏱ timed out/);
  });
});

describe('10. medicare.gov no-provider-data warning is its own bubble', () => {
  it('renders a short follow-up when any doctor carries the flag', () => {
    const docs = [{
      requestedName: 'Arce', doctorName: 'ROBERTO ARCE', npi: '1', status: 'done',
      inNetworkPlans: [], outOfNetworkPlans: [], pending: [], networks: [],
      medicareGovNoProviderCoverage: true,
    }];
    const text = N.renderedAnswer(docs, 'ZIP 33186. Named plan set: H5420-001.', { named: [{ planId: 'H5420-001', name: 'UHC MedicareMax' }] });
    assert.match(text, /medicare\.gov has no provider listings for this ZIP/i);
  });
});

describe('11. unique last-name matches are not blanked', () => {
  it('Margolis / Dabus with one NPI count; multiple candidates still ask', () => {
    const unique = {
      requestedName: 'Margolis', doctorName: 'STEVEN MARGOLIS', npi: '1111111111',
      status: 'done', specialty: 'Ophthalmology', requestedSpecialty: 'ophthalmologist',
      npiCandidateCount: 1, inNetworkPlans: ['UHC (H5420-001)'], outOfNetworkPlans: [], pending: [],
    };
    assert.equal(N.identityIssue(unique), '');
    const multi = { ...unique, requestedName: 'Dabus', npiCandidateCount: 3 };
    assert.equal(N.identityIssue(multi), 'last_name');
  });
});

describe('12–15. export: same doctor cells, input plan order, PA names, no Confirm', () => {
  const plans = ZAIDA_PLANS.map((planId) => ({ planId, id: planId, planName: planId, carrier: planId.startsWith('H5420') ? 'UHC' : 'x' }));

  it('plan columns follow the user\'s input order, not PREFERRED_COLUMN_IDS', () => {
    const ordered = exp.uniquePlansByContractPbp(plans, ZAIDA_PLANS);
    assert.deepEqual(ordered.map((p) => p.planId), ZAIDA_PLANS);
    const fromCited = exp.resolveExportPlans(plans, `Compare ${ZAIDA_PLANS.join(', ')} for Zaida Heredia ZIP 33186.`, {
      latestUserText: `Compare ${ZAIDA_PLANS.join(', ')}.`,
    });
    assert.deepEqual(fromCited.map((p) => exp.displayContractPbp(p)), ZAIDA_PLANS);
  });

  it('no Dr. prefix for PAs/NPs; strips Physician Assistant', () => {
    assert.equal(DN.formatDoctorExportName('Jean Goodwin PA'), 'Jean Goodwin, PA');
    assert.equal(DN.formatDoctorExportName('Jean Goodwin, Physician Assistant'), 'Jean Goodwin, PA');
    assert.equal(DN.formatDoctorExportName('Dr. Jean Goodwin ARNP'), 'Jean Goodwin, ARNP');
    assert.equal(exp.cleanProviderDisplayName('JEAN GOODWIN PA'), 'Jean Goodwin, PA');
    assert.equal(DN.formatDoctorExportName('Dr. Maria Pa Lopez'), 'Dr. Maria Pa Lopez');
    assert.equal(DN.formatDoctorExportName('Dr. Roberto Arce MD'), 'Dr. Roberto Arce');
  });

  it('export doctor cells come from the chat table', () => {
    const doctors = [{
      name: 'Roberto Arce',
      npi: '1234567890',
      statuses: ['In network', 'Not confirmed', 'Out of network', 'In network', '⏱ timed out'],
    }];
    const chatTable = {
      planIds: ZAIDA_PLANS,
      rows: [{
        name: 'Roberto Arce',
        npi: '1234567890',
        byPlan: {
          'H5420-001': '✅ In',
          'H1036-054C': '❔ not confirmed',
          'H4140-023': '❌ Not listed',
          'H4140-022': '✅ In',
          'H1609-093': '⏱ timed out',
        },
      }],
    };
    const out = exp.finalizeExportDoctors(doctors, plans, { table: chatTable });
    const row = out.find((d) => /Arce/i.test(d.name));
    assert.ok(row);
    assert.equal(row.statuses[0], exp.normalizeNetworkStatus('✅ In') || '✅ In');
  });

  it('never prints Confirm in a client-facing med cell', () => {
    assert.equal(exp.formatMedCell({ verified: false }), 'Not confirmed');
    assert.doesNotMatch(exp.formatMedCell({ verified: false }), /\bConfirm\b/);
    for (const name of ZAIDA_MEDS.concat(ZAIDA_EMAIL_MEDS)) {
      assert.equal(exp.isChatPromptDrugName(name), false);
    }
    assert.equal(exp.isChatPromptDrugName('Confirm'), true);
  });
});

describe('Zaida doctor names stay on the comparison', () => {
  it('last-name-only unique matches keep In/Out', () => {
    const docs = [
      { requestedName: 'Margolis', doctorName: 'STEVEN MARGOLIS', npi: '1', status: 'done', npiCandidateCount: 1, specialty: 'Ophthalmology', inNetworkPlans: ['UHC MedicareMax (H5420-001)'], outOfNetworkPlans: [], pending: [], networks: [] },
      { requestedName: 'Dabus', doctorName: 'GUILHERME DABUS', npi: '2', status: 'done', npiCandidateCount: 1, specialty: 'Neuroradiology', inNetworkPlans: [], outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'], pending: [], networks: [{ carrier: 'UnitedHealthcare', inNetwork: false, status: 'checked', bothSourcesMiss: true, outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'] }] },
    ];
    const sel = N.selectComparison(docs, 'ZIP 33186. Named plan set: H5420-001.', { named: [{ planId: 'H5420-001', name: 'UHC MedicareMax' }] });
    assert.ok(sel.doctors.every((d) => !d.identityPending));
    const table = N.gridTable(sel.doctors, sel.columns);
    assert.match(table, /Steven Margolis/);
    assert.match(table, /Guilherme Dabus/);
    assert.doesNotMatch(table, /⚠️ confirm match/);
  });
});
