// Maria Beckford ZIP 33024 Broward (Yahoska approved 2026-12-05).
// Max asked "1. Which Jose Torres is it? Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines)
// or Jose Luis Torres, MD (Internal Medicine/Cardiology, Miami Beach)?". She replied
// "Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines)" — unnumbered, no "Dr.", no "yes", no "=".
// Prior ❔ not_confirmed cells must not be reused; Solis PDF lists him (Broward p.36).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const N = require('./doctorPlanNarrow');
const C = require('./compareJobs');
const S = require('./solisDirectory');

const TORRES_NPI = '1306952403';
const WHICH_Q = '1. Which Jose Torres is it? Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines) or Jose Luis Torres, MD (Internal Medicine/Cardiology, Miami Beach)?';
const REPLY = 'Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines)';
const NO_EXACT = [
  'No exact match for:',
  '• "Jose Torres" — more than one provider with this name: Jose Miguel Torres, MD (Internal Medicine, Pembroke Pines, NPI 1306952403); Jose Luis Torres, MD (Internal Medicine/Cardiology, Miami Beach, NPI 1111111111)',
  'Reply "Jose Torres = Dr. Full Name".',
].join('\n');

const WK = `LOADED CLIENT WORKUP (structured facts only — not a prior chat transcript).
Client: Maria Beckford
ZIP/county: 33024 / Broward
Plans:
- Humana Gold Plus (H1036-065C)
- Solis Healthy Living (H0982-007)
- UHC Preferred MA FL-0002 (H1045-005)
Doctors (names only — pass exactly these names to lookup_provider_network): Jose Torres; Fabienne Achilles; Lorena Lewy-Alterbaum`;

const HUMANA = 'H1036-065C';
const SOLIS = 'H0982-007';
const UHC = 'H1045-005';

function priorTable() {
  return {
    planIds: [HUMANA, SOLIS, UHC],
    header: `| Doctor | Humana Gold Plus (${HUMANA}) | Solis Healthy Living (${SOLIS}) | UHC Preferred MA FL-0002 (${UHC}) |`,
    rows: [{
      name: 'Jose Torres',
      displayName: 'Jose Torres',
      npi: '',
      cells: { [HUMANA]: 'not_confirmed', [SOLIS]: 'not_confirmed', [UHC]: 'not_confirmed' },
    }, {
      name: 'Fabienne Achilles',
      displayName: 'Fabienne Achilles',
      npi: '1222222222',
      cells: { [HUMANA]: 'in', [SOLIS]: 'in', [UHC]: 'in' },
    }],
  };
}

function torresDoc(extra = {}) {
  return {
    requestedName: extra.requestedName || 'Jose Miguel Torres',
    doctorName: extra.doctorName || 'Jose Miguel Torres',
    npi: extra.npi || TORRES_NPI,
    requestedNpi: extra.requestedNpi || extra.npi || TORRES_NPI,
    status: extra.status || 'done',
    pending: [],
    failed: [],
    inNetworkPlans: extra.inNetworkPlans || [],
    outOfNetworkPlans: extra.outOfNetworkPlans || [],
    notConfirmedPlans: extra.notConfirmedPlans || [],
    carriersIn: extra.carriersIn || [],
    networks: extra.networks || [],
    ...extra,
  };
}

function thread() {
  return [
    { role: 'user', content: WK },
    { role: 'assistant', content: NO_EXACT },
    { role: 'assistant', content: WHICH_Q },
    { role: 'user', content: REPLY },
  ];
}

describe('Maria Beckford: Which Jose Torres is it? A or B?', () => {
  it('parses the Which-form as a candidate list even without NPIs', () => {
    const rows = N.doctorMatchCandidates(WHICH_Q);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].asked, 'Jose Torres');
    assert.deepEqual(rows[0].candidates.map((c) => c.name), ['Jose Miguel Torres', 'Jose Luis Torres']);
    assert.equal(rows[0].candidates.every((c) => !c.npi), true);
  });

  it('an unnumbered credentialed reply uniquely names one candidate (no Dr./yes/=)', () => {
    const picks = N.candidatePicks(WHICH_Q, REPLY);
    assert.equal(picks.length, 1);
    assert.equal(picks[0].asked, 'Jose Torres');
    assert.equal(picks[0].name, 'Jose Miguel Torres');
  });

  it('takes NPIs from the earlier No exact match message in the thread', () => {
    const picks = N.candidatePicks(WHICH_Q, REPLY, { extraText: NO_EXACT });
    assert.equal(picks[0].npi, TORRES_NPI);
  });

  it('identityFromUserMessage reads the credentialed line without Dr.', () => {
    assert.equal(C.titledDoctorNames(REPLY).length, 0);
    assert.deepEqual(C.credentialedDoctorNames(REPLY), ['Jose Miguel Torres']);
    const ident = N.identityFromUserMessage(REPLY);
    assert.equal(ident && ident.name, 'Jose Miguel Torres');
  });

  it('thread + comparisonAskText emit a Doctor substitution with the NPI', () => {
    const res = N.threadDoctorResolutions(thread(), 3);
    const hit = res.find((r) => /Jose Miguel Torres/i.test(r.name));
    assert.ok(hit, JSON.stringify(res));
    assert.equal(hit.npi, TORRES_NPI);
    const ask = N.comparisonAskText(thread());
    assert.match(ask, /Doctor substitution:\s*Jose Torres\s*=>\s*Jose Miguel Torres \(NPI 1306952403\)/);
  });

  it('chat and compare-card follow-up both bind the pick with NPI', () => {
    const fu = N.comparisonFollowUp(thread());
    assert.ok(fu, 'comparisonFollowUp must re-run');
    assert.ok(fu.doctors.some((n) => /Jose Miguel Torres/i.test(n)), JSON.stringify(fu.doctors));
    assert.equal(fu.npis && fu.npis['Jose Miguel Torres'], TORRES_NPI);
  });

  it('recheck list contains Jose Miguel Torres NPI 1306952403 and reuse is false', () => {
    const msgs = thread();
    const ask = N.comparisonAskText(msgs);
    const d = torresDoc();
    const recheck = N.doctorsToRecheckFromAsk([d], ask);
    assert.ok(recheck.some((n) => /Jose Miguel Torres/i.test(n)), recheck.join(','));
    assert.equal(d.npi, TORRES_NPI);
    const prior = priorTable();
    assert.equal(N.shouldReusePriorDoctor(d, prior, recheck), false);
    assert.equal(N.identityNewlyResolved(d, prior), true);
    const achilles = {
      requestedName: 'Fabienne Achilles',
      doctorName: 'Fabienne Achilles',
      npi: '1222222222',
      status: 'done',
      inNetworkPlans: [`Humana Gold Plus (${HUMANA})`],
      networks: [],
    };
    assert.equal(N.shouldReusePriorDoctor(achilles, prior, recheck), true);
  });

  it('Solis listing is found via solisCheck; warning uses Dec 1 2026 and does not claim Torres not listed', () => {
    const check = S.solisCheck({ firstName: 'JOSE', middleName: 'MIGUEL', lastName: 'TORRES', zip: '33024' });
    assert.equal(check.status, 'checked');
    assert.equal(check.inNetwork, true);
    assert.deepEqual(check.matches[0].pages, [36]);
    assert.match(check.asOf, /December 1, 2026/);
    assert.equal(S.solisIndexAsOfLabel(), 'December 1, 2026');

    const unidentified = torresDoc({
      requestedName: 'Jose Torres',
      doctorName: 'Jose Torres',
      npi: '',
      requestedNpi: '',
      identityPending: 'confirm',
      networks: [],
    });
    const unidentifiedFlag = N.solisFlag([unidentified]);
    assert.match(unidentifiedFlag, /December 1, 2026/);
    assert.match(unidentifiedFlag, /doctor not yet identified/);
    assert.doesNotMatch(unidentifiedFlag, /Jose Torres is not listed|None of the checked doctors is listed/i);
    assert.doesNotMatch(unidentifiedFlag, /no match run or county not covered/);
    assert.doesNotMatch(unidentifiedFlag, /Oct 1, 2026/);

    const listed = torresDoc({
      networks: [{
        carrier: 'Solis',
        status: 'checked',
        inNetwork: true,
        directoryMatches: check.matches,
        asOf: check.asOf,
      }],
      inNetworkPlans: [`Solis Healthy Living (${SOLIS})`],
    });
    const flag = N.solisFlag([listed]);
    assert.match(flag, /December 1, 2026/);
    assert.match(flag, /TORRES, JOSE MD \(p\. 36\)/);
    assert.doesNotMatch(flag, /not listed/i);
    assert.doesNotMatch(flag, /Oct 1, 2026/);
    assert.doesNotMatch(flag, /directory returned no plan-level result/);
  });
});
