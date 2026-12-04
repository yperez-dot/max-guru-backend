// Yahoska clutter / named-plan fixes (2026-12-02): carrier next to typed IDs, newest-table
// add base, saved named sets, one export card, compact legends, doctor labels, notes,
// quick-answer "not sure", search-other-plans once, twins only on ranked tables, near-miss
// once, compact auto-correct, medicare.gov blocked wording, CarePlus skip ≠ Out, find-all.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const R = require('./comparisonRules');
const N = require('./doctorPlanNarrow');
const LW = require('./loadedWorkup');
const NS = require('./networkStatus');
const F = require('./formularyLookup');

const HTML = fs.readFileSync(path.join(__dirname, '../artifacts/max-demo-FINAL-v7.html'), 'utf8');

const doc = (req, extra = {}) => ({
  requestedName: req,
  doctorName: extra.doctorName || req,
  npi: extra.npi || '1000000001',
  status: extra.status || 'done',
  specialty: extra.specialty || '',
  pending: [],
  failed: [],
  inNetworkPlans: extra.inNetworkPlans || [],
  outOfNetworkPlans: extra.outOfNetworkPlans || [],
  carriersIn: extra.carriersIn || [],
  networks: extra.networks || [],
  suggestions: extra.suggestions || [],
  ...extra,
});

describe('1. Carrier word next to 2+ typed IDs is never dropped', () => {
  it('keeps the typed IDs and asks Which Devoted plan? when Devoted has more than one county core plan', () => {
    const t = 'ZIP 33177. Lets compare his current UHC MedicareMax MA FL-0028 HMO · H5420-001, Doctors DrMax-Dade · H4140-022, and Devoted';
    const extra = R.extraCarriersBesideIds(t);
    assert.ok(extra.includes('Devoted'), extra.join(','));
    const ask = N.comparisonAskText([{ role: 'user', content: t }]);
    assert.match(ask, /Named plan set:.*H5420-001/s);
    assert.match(ask, /H4140-022/);
    assert.match(ask, /^Which plan: Devoted\.$/m);
    assert.doesNotMatch(ask, /^Carriers requested: Devoted/m);
    const out = N.renderedAnswer([doc('Ana Ruiz', { inNetworkPlans: ['UHC MedicareMax MA FL-0028 (H5420-001)'] })], ask, {});
    assert.match(out, /Which Devoted plan\?/);
  });

  it('Carla "also show Solis" still does not add H0982-007 or replace the three typed IDs', () => {
    const msgs = [
      { role: 'user', content: 'Carla Nguyen, ZIP 33322. Compare HealthSun Health Advantage Plus H5431-018, UHC Preferred MA FL-0002 H1045-005, Doctors DrSelect-SFL H4140-023.' },
      { role: 'user', content: 'Compare HealthSun H5431-018, UHC H1045-005, Doctors H4140-023. Also show Solis.' },
    ];
    const ask = N.comparisonAskText(msgs);
    assert.doesNotMatch(ask, /^Carriers requested: Solis/m);
    assert.match(ask, /H5431-018/);
    assert.match(ask, /H1045-005/);
    assert.match(ask, /H4140-023/);
    assert.match(ask, /^Which plan: Solis\.$/m);
    assert.doesNotMatch(ask, /H0982-007/);
  });
});

describe('2. Check/add X uses the newest table in this thread', () => {
  const wk = `LOADED CLIENT WORKUP (structured facts only — not a prior chat transcript).
Client: Sample
ZIP/county: 33177 / Miami-Dade
Current plan: H5420-001
Plans:
- UHC MedicareMax (H5420-001)
- Solis Healthy Living (H0982-022)
- AARP (R0759-001)
- CarePlus (H1019-006)
Doctors (names only — pass exactly these names to lookup_provider_network): Ana Ruiz`;
  const table2 = [
    '| Doctor | UHC · H5420-001 | Doctors · H4140-022 |',
    '|---|---|---|',
    '| Ana Ruiz · NPI 1000000001 | ✅ In | ✅ In |',
  ].join('\n');
  const older = [
    '| Doctor | UHC · H5420-001 | Solis · H0982-022 | AARP · R0759-001 | CarePlus · H1019-006 |',
    '|---|---|---|---|---|',
    '| Ana Ruiz · NPI 1000000001 | ✅ In | ❔ not confirmed | ❔ not confirmed | ❔ not confirmed |',
  ].join('\n');

  it('adds Devoted CORE 062 to the 2-column table, not the saved extras', () => {
    const msgs = [
      { role: 'user', content: wk },
      { role: 'assistant', content: older },
      { role: 'assistant', content: table2 },
      { role: 'user', content: 'Check Devoted CORE 062 H1290-062' },
    ];
    const set = LW.workupPlanAddSet('Check Devoted CORE 062 H1290-062', msgs);
    const ids = set.map((p) => String(p.planId).slice(0, 9));
    assert.ok(ids.includes('H5420-001'));
    assert.ok(ids.includes('H4140-022'));
    assert.ok(ids.includes('H1290-062'));
    assert.equal(ids.length, 3, ids.join(','));
    assert.ok(!ids.includes('H0982-022'));
    assert.ok(!ids.includes('R0759-001'));
    assert.ok(!ids.includes('H1019-006'));
  });

  it('Gerry stale: an older table\'s extra columns never return — only the newest table', () => {
    const shown = LW.lastTablePlanIds([
      { role: 'assistant', content: older },
      { role: 'assistant', content: table2 },
    ]);
    assert.deepEqual(shown, ['H5420-001', 'H4140-022']);
  });

  it('Gerry "No careplus" drops CarePlus from the newest table even when Devoted\'s ID is in the same sentence', () => {
    const msgs = [
      { role: 'user', content: wk },
      { role: 'assistant', content: [
        '| Doctor | UHC · H5420-001 | CarePlus · H1019-121 | Devoted · H1290-067 |',
        '|---|---|---|---|',
        '| Ana Ruiz · NPI 1000000001 | ✅ In | ❔ not confirmed | ✅ In |',
      ].join('\n') },
      { role: 'user', content: 'No careplus, I want Devoted C-SNP ENHANCED H1290-067' },
    ];
    assert.deepEqual(R.carriersRejected('No careplus, I want Devoted C-SNP ENHANCED H1290-067'), ['CarePlus']);
    const set = LW.workupPlanAddSet('No careplus, I want Devoted C-SNP ENHANCED H1290-067', msgs);
    const ids = set.map((p) => String(p.planId).slice(0, 9));
    assert.ok(ids.includes('H5420-001'));
    assert.ok(ids.includes('H1290-067'));
    assert.ok(!ids.includes('H1019-121'), ids.join(','));
    assert.ok(!ids.includes('H0982-022'));
  });

  it('with no table yet, the saved workup Plans list is still the base', () => {
    const msgs = [
      { role: 'user', content: wk },
      { role: 'user', content: 'add H1290-062' },
    ];
    const set = LW.workupPlanAddSet('add H1290-062', msgs);
    const ids = set.map((p) => String(p.planId).slice(0, 9));
    assert.ok(ids.includes('H5420-001'));
    assert.ok(ids.includes('H0982-022'));
    assert.ok(ids.includes('H1290-062'));
  });
});

describe('3. Named-set / exclusive replaces saved plans; Wants alternatives clears', () => {
  it('a later named-set message does not keep Wants alternatives', () => {
    const msgs = [
      { role: 'user', content: 'Something better than her current UHC H5420-001?' },
      { role: 'user', content: 'Compare H5420-001, H4140-022, H1290-062' },
    ];
    const ask = N.comparisonAskText(msgs);
    assert.doesNotMatch(ask, /Wants alternatives to the named plan/);
    assert.match(ask, /Named plan set:.*H5420-001/s);
    assert.match(ask, /H4140-022/);
    assert.match(ask, /H1290-062/);
  });
});

describe('4. One export card; no Excel/PDF prompt (buttons already exist)', () => {
  it('older tables keep a small Export link; the recheck path does not push a duplicate card', () => {
    assert.match(HTML, /offer-export-link/);
    assert.doesNotMatch(HTML, /Want this comparison as Excel or PDF\?/);
    assert.doesNotMatch(HTML, /if \(lastTable && \(lastTable\.plans \|\| \[\]\)\.length\) more\.push\(tableOffer\(lastTable\)\)/);
    assert.doesNotMatch(HTML, /data-testid="show-quantity-limits"/);
    assert.doesNotMatch(HTML, /data-testid="ql-offer"/);
    // Comparison replies must not append Export Excel / Export PDF / Dismiss — the card already has buttons
    // (Yahoska / Mr. Paredes, 2026-12-03). Explicit "export" still uses tableOffer(payload / lastTable).
    const cmpSlice = HTML.slice(
      HTML.indexOf('Comparison card already has Export Excel / PDF'),
      HTML.indexOf('Comparison card already has Export Excel / PDF') + 420,
    );
    assert.match(cmpSlice, /nextMsgs = \[\.\.\.keepTableOffers\(newHistory\), assistantMsg\]/);
    assert.doesNotMatch(cmpSlice, /tableOffer\(/);
    assert.match(HTML, /skipStale/);
  });
});

describe('5. Compact legend on the first table only', () => {
  it('first table uses the one-line key; a later table has no legend', () => {
    const d = doc('Ana Ruiz', { inNetworkPlans: ['UHC MedicareMax MA FL-0028 (H5420-001)', 'Doctors DrMax-Dade (H4140-022)'] });
    const ask = 'ZIP 33177. Compare H5420-001 and H4140-022.';
    const first = N.renderedAnswer([d], ask, {});
    assert.match(first, /✅ In · ❌ Not listed · ❔ unchecked\/not confirmed \(not Out\) · T = tier/);
    assert.doesNotMatch(first, /unchecked = never checked/);
    const later = N.renderedAnswer([d], ask, {
      messages: [{ role: 'assistant', content: first }],
    });
    const laterLegend = later.split('\n').filter((l) => /✅ In/.test(l)).join('\n');
    assert.doesNotMatch(laterLegend, /✅ In · ❌ Not listed/);
    assert.doesNotMatch(laterLegend, /unchecked = never checked/);
  });
});

describe('6. Doctor rows are name + NPI unless identity is in doubt', () => {
  it('omits specialty by default and adds a short specialty on a confirm-match flag', () => {
    const plain = N.doctorLabel(doc('Ian Del Conde', { doctorName: 'IAN DEL CONDE', npi: '1000000001', specialty: 'Cardiology' }));
    assert.match(plain, /Ian Del Conde · NPI 1000000001/);
    assert.doesNotMatch(plain, /Cardiology/);
    const flagged = N.doctorLabel(doc('Yavagal', { doctorName: 'DILEEP R YAVAGAL', npi: '1000000005', specialty: 'Interventional Cardiology', npiCandidateCount: 3 }));
    assert.match(flagged, /⚠️ confirm match/);
    assert.match(flagged, /Interventional/);
  });
});

describe('7. Model notes are capped and do not restate cells or offer export', () => {
  it('drops the export/benefits question and a ❔ restatement, and keeps at most 2 notes', () => {
    const rendered = [
      '**Doctors × plans**', '',
      '| Doctor | UHC · H5420-001 | CarePlus · H1019-148 |',
      '|---|---|---|',
      '| Ana Ruiz · NPI 1000000001 | ✅ In | ❔ not confirmed |',
      '', R.LEGEND,
    ].join('\n');
    const model = [
      rendered,
      'CarePlus is not confirmed for Ana Ruiz — don\'t read as out of network.',
      'June Defas is removed, so only Ana Ruiz is on the table.',
      'Do you want the benefits or the Excel/PDF export?',
      'Retry the CarePlus directory?',
      'Does the client have Medicaid or a Medicare Savings Program?',
    ].join('\n');
    const out = N.enforceRenderedTable(model, rendered);
    assert.doesNotMatch(out, /Excel\/PDF export/);
    assert.doesNotMatch(out, /don't read as out of network/);
    assert.doesNotMatch(out, /June Defas is removed/);
    const follow = N.splitFollowUp(out).followUp.split('\n').filter(Boolean);
    assert.ok(follow.length <= 2, follow.join(' | '));
  });
});

describe('8. Not sure yet counts as answered; never re-ask', () => {
  it('reads Medicaid: not sure yet. / C-SNP: not sure yet. as unsure and does not re-ask', () => {
    const e = R.eligibilityFromAsk('Medicaid: not sure yet. C-SNP: not sure yet.');
    assert.equal(e.medicaid, 'unsure');
    assert.equal(e.csnp, 'unsure');
    const sel = N.selectComparison([doc('Ana Ruiz')], 'ZIP 33177. Medicaid: not sure yet. C-SNP: not sure yet.', {});
    assert.ok(!(sel.questions || []).some((q) => /Medicaid or a Medicare Savings Program|C-SNP qualifying/.test(q)), (sel.questions || []).join(' | '));
    assert.ok((sel.flags || []).some((f) => /D-SNP\/C-SNP plans left out until confirmed/.test(f)), (sel.flags || []).join('\n'));
  });

  it('the quick-answer card records not sure and waits for Submit', () => {
    assert.match(HTML, /"Not sure yet", "Medicaid: not sure yet\."/);
    assert.match(HTML, /"Not sure yet", "C-SNP: not sure yet\."/);
    assert.match(HTML, /data-testid="ws-must-confirm"/);
    assert.match(HTML, />Submit</);
    assert.doesNotMatch(HTML, /Confirm must-haves/);
    assert.doesNotMatch(HTML, /starts by itself/);
  });

  it('COMPARISON_TABLE_RULES and SYSTEM_PROMPT forbid re-asking eligibility including not sure', () => {
    assert.match(R.COMPARISON_TABLE_RULES, /NEVER RE-ASK ELIGIBILITY/);
    const { SYSTEM_PROMPT } = require('./claude');
    assert.match(SYSTEM_PROMPT, /NEVER RE-ASK MEDICAID/);
  });

  it('toggling must-doctors does not start the comparison; Submit does, with every picked doctor', () => {
    const toggle = HTML.slice(HTML.indexOf('const wsToggleMust ='), HTML.indexOf('const wsConfirmAnswers'));
    assert.match(toggle, /mustPick: nextPick/);
    assert.doesNotMatch(toggle, /wsRun/);
    const answer = HTML.slice(HTML.indexOf('const wsAnswer ='), HTML.indexOf('const wsToggleMust'));
    assert.doesNotMatch(answer, /wsRun/);
    const confirm = HTML.slice(HTML.indexOf('const wsConfirmAnswers ='), HTML.indexOf('const wsFinish'));
    assert.match(confirm, /a\.must = a\.mustPick\.slice\(\)/);
    assert.match(confirm, /void wsRun\(id, a\)/);
    assert.match(HTML, /onConfirm=\{\(\) => wsConfirmAnswers\(m\.wsId\)\}/);
  });

  it('C-SNP conditions are multi-select; No qualifying condition and Not sure yet stay exclusive', () => {
    const src = HTML.slice(HTML.indexOf('const WS_CSNP_EXCLUSIVE'), HTML.indexOf('function wsQuestionsReady'));
    const api = new Function(`${src}; return { WS_CSNP_EXCLUSIVE, wsToggleExclusiveMulti };`)();
    assert.deepEqual(api.WS_CSNP_EXCLUSIVE, [0, 5]);
    assert.deepEqual(api.wsToggleExclusiveMulti([], 1, api.WS_CSNP_EXCLUSIVE), [1]);
    assert.deepEqual(api.wsToggleExclusiveMulti([1], 2, api.WS_CSNP_EXCLUSIVE), [1, 2]);
    assert.deepEqual(api.wsToggleExclusiveMulti([1, 2], 1, api.WS_CSNP_EXCLUSIVE), [2]);
    assert.deepEqual(api.wsToggleExclusiveMulti([1, 2], 0, api.WS_CSNP_EXCLUSIVE), [0]);
    assert.deepEqual(api.wsToggleExclusiveMulti([0], 5, api.WS_CSNP_EXCLUSIVE), [5]);
    assert.deepEqual(api.wsToggleExclusiveMulti([5], 1, api.WS_CSNP_EXCLUSIVE), [1]);
    assert.match(HTML, /key === "csnp"/);
    assert.match(HTML, /wsToggleExclusiveMulti\(prev\.csnp, idx, WS_CSNP_EXCLUSIVE\)/);
  });

  it('a workup reload restores answers on the card and never auto-runs', () => {
    const open = HTML.slice(HTML.indexOf('const restored = window.MaxClientWorkups.restoreWorkspaceFromWorkup'), HTML.indexOf('if (recoveredNote) next.push'));
    assert.match(open, /restored\.answers/);
    assert.doesNotMatch(open, /wsRun/);
    assert.doesNotMatch(open, /wsConfirmAnswers/);
    assert.match(HTML, /conditions: conds/);
  });
});

describe('9. Search other plans for Dr. X is offered once', () => {
  it('skips the offer after it was already asked or declined', () => {
    const offer = 'I can search other 2027 plans where they ARE in network — want me to?';
    assert.equal(N.inNetworkSearchOfferConsumed([{ role: 'assistant', content: offer }]), true);
    assert.equal(N.inNetworkSearchOfferConsumed([
      { role: 'assistant', content: offer },
      { role: 'user', content: 'no thanks' },
    ]), true);
    const note = N.mustKeepCoverageNote(
      [doc('Ana Ruiz', { inNetworkPlans: [] })],
      [{ planId: 'H5420-001', in: [], out: ['Ana Ruiz'], notConfirmed: [] }],
      [{ role: 'assistant', content: offer }]
    );
    assert.equal(note, '');
  });
});

describe('10. Twin doctor-result note is ranking-only', () => {
  it('does not print Also checked on a named plan set', () => {
    const ask = 'ZIP 33177. Named plan set: Doctors DrMax-Dade (H4140-022); Doctors DrSelect-SFL (H4140-023).';
    const d = doc('Ana Ruiz', {
      inNetworkPlans: ['Doctors DrMax-Dade (H4140-022)', 'Doctors DrSelect-SFL (H4140-023)'],
      carriersIn: ['Doctors HealthCare'],
    });
    const out = N.renderedAnswer([d], ask, {});
    assert.doesNotMatch(out, /Also checked:/);
  });
});

describe('11. Near-miss doctor: one candidate, asked once', () => {
  it('shows one closest line and does not ask again after the thread already asked', () => {
    const missing = doc('Yekutil Sandman', {
      status: 'not_found',
      suggestions: [
        { name: 'Yekutiel Sandman, MD', specialty: 'Urology', city: 'Miami', npi: '1013111491' },
        { name: 'Other Sandman', specialty: 'Urology', city: 'Tampa', npi: '1999999999' },
      ],
    });
    const sel = N.selectComparison([missing], 'ZIP 33186. No Medicaid. Compare H7617-107, H7617-110.', {});
    assert.match(sel.doctorQuestion || '', /Yekutiel Sandman/);
    assert.doesNotMatch(sel.doctorQuestion || '', /Other Sandman/);
    const again = N.selectComparison([missing], 'ZIP 33186. No Medicaid. Compare H7617-107, H7617-110.', {
      messages: [{ role: 'assistant', content: sel.doctorQuestion }],
    });
    assert.equal(again.doctorQuestion || '', '');
  });
});

describe('12. Compact auto-correct mark', () => {
  it('prints metoprolol succinate (from \'metropolol\')', () => {
    const label = N.drugLabel({ nameCorrection: { from: 'metropolol', to: 'metoprolol succinate' } }, 'metoprolol succinate');
    assert.equal(label, "metoprolol succinate (from 'metropolol')");
    assert.doesNotMatch(label, /auto-corrected, verify/);
  });
});

describe('13. medicare.gov blocked is not plain not confirmed', () => {
  it('drugCell says medicare.gov blocked, retry in a few min', () => {
    const cell = N.drugCell({ verified: false, reason: 'medicare_gov_blocked' }, false, {});
    assert.equal(cell, 'medicare.gov blocked, retry in a few min');
  });

  it('a 403 is retried with backoff and returns medicare_gov_blocked, never a invented tier', async () => {
    process.env.MEDICARE_GOV_BACKOFF_MS = '1';
    process.env.MEDICARE_GOV_RETRY_DELAY_MS = '1';
    const fetchImpl = async () => ({
      ok: false,
      status: 403,
      json: async () => ({}),
      text: async () => '',
      error: 'forbidden',
    });
    const hit = await F.lookupMedicareGov({ drugName: 'Eliquis 5 mg', planId: 'H5420-001', year: 2027, ndc: '00003089421' }, fetchImpl);
    assert.equal(hit.verified, false);
    assert.ok(!hit.tier);
    assert.ok(/blocked|no_ndc|http_403|forbidden/i.test(String(hit.reason || '')), String(hit.reason));
  });
});

describe('14. CarePlus skip / no directory is ❔, never ❌', () => {
  it('a skipped CarePlus check is not a finished miss', () => {
    const skipped = {
      carrier: 'CarePlus',
      inNetwork: false,
      status: 'skipped',
      partialList: true,
      source: 'skipped',
      plans: [],
      outOfNetworkPlans: [],
    };
    const d = doc('Ana Ruiz', { networks: [skipped] });
    const cols = N.namedPlanColumns([{ planId: 'H1019-148', name: 'CarePlus CareOne Plus H1019-148' }], N.coverageMatrix([d]), [d]);
    assert.ok(!cols[0].out.includes('Ana Ruiz'), JSON.stringify(cols[0]));
    const status = NS.planNetworkStatus({
      directoryFinished: false,
      partialDirectory: true,
      planListedOut: false,
      carrierHit: false,
    });
    assert.equal(status, NS.STATUS.NOT_CONFIRMED);
  });
});

describe('15. Find all plans which include Dr. X searches every county MA plan', () => {
  it('comparisonAskText treats find-all as every core plan, not one per carrier', () => {
    const t = 'Find all plans which include Dr. Michael A Diamond. ZIP 33177. No Medicaid.';
    assert.equal(N.FIND_ALL_PLANS_RE.test(t), true);
    const ask = N.comparisonAskText([{ role: 'user', content: t }]);
    assert.match(ask, /Rank all eligible plans/);
    assert.match(ask, /Core plans: every regular \(non-SNP\) plan/);
    const { guestPlanIdsFor } = require('./providerNetwork');
    assert.deepEqual(guestPlanIdsFor(['H5420-001'], ask), []);
    const pn = fs.readFileSync(path.join(__dirname, 'providerNetwork.js'), 'utf8');
    assert.match(pn, /FIND_ALL_PLANS_RE\.test\(latestText\)/);
  });

  it('coreAllAnswer reports how many plans and carriers were searched', () => {
    const d = doc('Michael A Diamond', {
      npi: '1174697569',
      inNetworkPlans: ['UHC MedicareMax MA FL-0028 (H5420-001)'],
      carriersIn: ['UnitedHealthcare'],
    });
    const out = N.coreAllAnswer([d], 'ZIP 33177 Miami-Dade. Find all plans which include Dr. Michael A Diamond.\n' + N.CORE_ALL_LINE);
    assert.match(out, /Searched \d+ regular MA plans across \d+ carriers in Miami-Dade/);
    assert.match(out, /H5420-001/);
    assert.match(out, /other plans:.*not listed|not confirmed/i);
  });
});
