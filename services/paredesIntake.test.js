// Golden: Yahoska, 2026-12-03. Exact first paste for Mr. Paredes (newlines as shown).
// Bugs: (1) intake card listed 5 doctors but a warning said "named 9, could read 6, couldn't
// read" the 3 misspelled first+last names already on the card; (2) ZIP 33126 lost to a saved
// 33156 shown as "latest"; (3) Diatalezen / Troujeo dropped instead of a "did you mean".
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const C = require('./compareJobs');
const W = require('./workups');
const CW = require('../artifacts/client-workups.js');
const D = require('./drugNames');

const PASTE = [
  'Mr. Paredes, 33126, UHC MedicareMax FL-0028 H5420-001, Dr. Sergio GarciaDr. Julio Pita',
  'Dr. Raul Mitriani',
  'Dr. Alessandro Vila',
  'Dr. Mark Dylweski, meds: metoprolol',
  'Eliquis',
  'Diatalezen',
  'Losartan',
  'Troujeo',
].join('\n');

const FIVE = ['Sergio Garcia', 'Julio Pita', 'Raul Mitriani', 'Alessandro Vila', 'Mark Dylweski'];
const MEDS = ['metoprolol', 'Eliquis', 'Diatalezen', 'Losartan', 'Troujeo'];

test('exact Paredes paste: 5 doctors, ZIP 33126, 5 meds, no unreadable warning', () => {
  const f = C.parseCompareAsk(PASTE);
  assert.equal(f.clientName, 'Mr. Paredes');
  assert.equal(f.zip, '33126');
  assert.deepEqual(f.doctors.map((d) => d.name), FIVE);
  assert.equal(f.doctorCount, 5);
  assert.deepEqual(f.unreadDoctors, []);
  assert.ok(!f.doctors.some((d) => /MedicareMax|H5420|GarciaDr/i.test(d.name)), 'plan name and glued GarciaDr are not doctors');
  assert.deepEqual(f.meds, MEDS);
  assert.deepEqual(f.plans, ['H5420-001']);

  assert.deepEqual(C.titledDoctorNames(PASTE), FIVE);
  assert.equal(C.splitGluedDoctorTitles('GarciaDr. Julio Pita'), 'Garcia Dr. Julio Pita');

  const recovered = W.withRecoveredDoctors({
    clientName: 'Mr. Paredes',
    zip: '33126',
    originalQuery: PASTE,
    doctors: FIVE.map((name) => ({ name })),
  });
  assert.deepEqual(recovered.doctors.map((d) => d.name), FIVE);
  assert.equal(recovered.expectedDoctorCount, undefined);
  const note = CW.recoveredDoctorsNote(recovered);
  assert.doesNotMatch(note, /Couldn't read/);
  assert.doesNotMatch(note, /named \d+ doctors/);
  assert.equal(CW.isFullClientRequest(PASTE), true);
});

test('warning counts come from the card list; misspelled first+last names on the card are not unreadable', () => {
  const note = CW.recoveredDoctorsNote({
    doctors: FIVE.map((name) => ({ name })),
    unreadDoctors: ['Raul Mitriani', 'Alessandro Vila', 'Mark Dylweski'],
    expectedDoctorCount: 9,
  });
  assert.equal(note, '');
});

test('newest explicit ZIP 33126 wins over a saved 33156; the card does not call 33156 latest', (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-paredes-zip-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new W.WorkupStore({ filePath: path.join(dir, 'w.json') });
  const owner = 'agent@example.com';
  const prior = store.upsert(owner, {
    clientName: 'Elena Sample',
    zip: '33156',
    originalQuery: 'Elena Sample, 33156, Dr. Kaitlin Ross, meds: metformin',
    plans: [{ planId: 'H5420-014' }],
    doctors: [{ name: 'Kaitlin Ross' }],
    medications: [{ name: 'metformin' }],
  });
  const saved = store.upsert(owner, {
    id: prior.id,
    clientName: 'Elena Sample',
    zip: '33156',
    latestQuery: PASTE,
    doctors: FIVE.map((name) => ({ name })),
    medications: MEDS.map((name) => ({ name })),
    plans: [{ planId: 'H5420-001' }],
  });
  assert.equal(saved.zip, '33126');
  const line = CW.workupZipLine(saved);
  assert.match(line, /ZIP 33126/);
  assert.doesNotMatch(line, /latest; the original request said 33126/);
  assert.match(line, /original request said 33156/);
});

test('Diatalezen and Troujeo auto-correct and replace the typed row', async () => {
  D._nameCache.clear();
  const diat = await D.resolveDrugName('Diatalezen', async () => ({ ok: true, async text() { return '{}'; } }));
  assert.equal(diat.status, 'corrected');
  assert.equal(diat.name, 'diltiazem');
  assert.equal(diat.input, 'Diatalezen');
  assert.match(String(diat.query), /diltiazem/i);
  const trou = await D.resolveDrugName('Troujeo', async () => ({ ok: true, async text() { return '{}'; } }));
  assert.equal(trou.status, 'corrected');
  assert.equal(trou.name, 'toujeo');
  const f = C.parseCompareAsk(PASTE);
  assert.ok(f.meds.includes('Diatalezen') && f.meds.includes('Troujeo'));
  assert.equal(D.agentSpellingMatch('Diatalezen', 'Diltiazem HCL'), true);
  assert.equal(D.agentSpellingMatch('Troujeo', 'Toujeo Solostar'), true);
});

const N = require('./doctorPlanNarrow');
const { selectNpiRecords, uniqueSpellingMedicalPick, lastNameClose } = require('./npiRegistry');
const { planNetworkStatus, STATUS } = require('./networkStatus');
const DE = require('./doctorEntries');
const HTML = fs.readFileSync(path.join(__dirname, '../artifacts/max-demo-FINAL-v7.html'), 'utf8');

const MAP_REPLY = 'Raul Mitriani = Dr. Raul Mitrani, MD (Internal Medicine, Clinical Cardiac Electrophysiology, Miami, NPI 1356397020), Mark Dylewski= Mark Richard Dylewski, MD (Thoracic Surgery, Pinecrest, NPI 1235136151),';

test('lead plan ID is the current plan, never a doctor row', (t) => {
  const f = C.parseCompareAsk(PASTE);
  assert.deepEqual(f.currentPlans, ['H5420-001']);
  assert.ok(!f.doctors.some((d) => /MedicareMax|H5420|Uhc /i.test(d.name)));
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-paredes-plan-doc-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const store = new W.WorkupStore({ filePath: path.join(dir, 'w.json') });
  const saved = store.upsert('agent@example.com', {
    clientName: 'Mr. Paredes',
    zip: '33126',
    doctors: [{ name: 'Uhc MedicareMax Fl-0028 H5420-001' }, { name: 'Sergio Garcia' }],
    plans: [{ planId: 'H5420-001' }],
  });
  assert.ok(!saved.doctors.some((d) => /MedicareMax|H5420/i.test(d.name)));
  assert.ok(saved.doctors.some((d) => d.name === 'Sergio Garcia'));
  const corrections = N.doctorEqualsCorrections(MAP_REPLY);
  assert.ok(corrections.some((c) => /Mitrani/i.test(c.name) && c.npi === '1356397020'));
  assert.ok(corrections.some((c) => /Dylewski/i.test(c.name) && c.npi === '1235136151'));
  assert.ok(!corrections.some((c) => /MedicareMax|H5420/i.test(c.name)));
  const msgs = [
    { role: 'user', content: PASTE },
    { role: 'assistant', content: '| Doctor | H5420-001 |\n| Sergio Garcia | ❔ |' },
    { role: 'user', content: MAP_REPLY },
  ];
  const fu = N.comparisonFollowUp(msgs);
  assert.ok(fu && fu.doctors);
  assert.ok(!fu.doctors.some((n) => /MedicareMax|H5420/i.test(n)));
  assert.equal(fu.doctors.length, 5);
  assert.ok(fu.doctors.some((n) => /Mitrani/i.test(n)));
  assert.ok(fu.doctors.some((n) => /Vila/i.test(n)));
  assert.ok(fu.npis && fu.npis[fu.doctors.find((n) => /Mitrani/i.test(n))] === '1356397020');
});

test('Alessandro Vila is not silently swapped for Raul Ivan Vila the pathologist', () => {
  const raul = {
    number: '1467535112',
    enumeration_type: 'NPI-1',
    basic: { first_name: 'RAUL', middle_name: 'IVAN', last_name: 'VILA', credential: 'M.D.' },
    taxonomies: [{ desc: 'Anatomic Pathology', primary: true, code: '207ZP0102X' }],
    addresses: [{ address_purpose: 'LOCATION', city: 'MIAMI', state: 'FL', postal_code: '331260000' }],
  };
  const sel = selectNpiRecords([raul], 'Alessandro Vila', '33126');
  assert.deepEqual(sel.pick, []);
  assert.ok(sel.ask.length >= 1);
  assert.equal(sel.ask[0].npi, '1467535112');
  assert.equal(sel.ask[0].sameName, false);
});

test('❌ is only Out when both the carrier directory and medicare.gov missed', () => {
  const uhcMiss = {
    directoryFinished: true,
    carrierHit: false,
    planListedOut: true,
    secondSourceNotRequired: false,
  };
  assert.equal(planNetworkStatus(uhcMiss), STATUS.NOT_CONFIRMED);
  assert.equal(planNetworkStatus({ ...uhcMiss, bothSourcesMiss: true }), STATUS.OUT);
  const cols = N.namedPlanColumns(
    [{ planId: 'H5420-001', name: 'UHC MedicareMax (H5420-001)' }],
    [],
    [{
      requestedName: 'Raul Mitrani',
      doctorName: 'RAUL MITRANI',
      npi: '1356397020',
      status: 'done',
      inNetworkPlans: [],
      outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'],
      networks: [{
        carrier: 'UnitedHealthcare',
        inNetwork: false,
        status: 'checked',
        outOfNetworkPlans: ['H5420-001'],
        bothSourcesMiss: false,
      }],
    }],
  );
  assert.ok(cols[0].notConfirmed.includes('Raul Mitrani') || cols[0].unknown.includes('Raul Mitrani'));
  assert.ok(!cols[0].out.includes('Raul Mitrani'));
  const outCols = N.namedPlanColumns(
    [{ planId: 'H5420-001', name: 'UHC MedicareMax (H5420-001)' }],
    [],
    [{
      requestedName: 'Raul Mitrani',
      doctorName: 'RAUL MITRANI',
      npi: '1356397020',
      status: 'done',
      inNetworkPlans: [],
      outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'],
      networks: [{
        carrier: 'UnitedHealthcare',
        inNetwork: false,
        status: 'checked',
        outOfNetworkPlans: ['H5420-001'],
        bothSourcesMiss: true,
      }],
    }],
  );
  assert.ok(outCols[0].out.includes('Raul Mitrani'));
});

test('resolved Diatalezen / Troujeo are not re-asked as did-you-mean', () => {
  const qs = N.drugSpellingQuestions([
    { drugName: 'diltiazem', inputName: 'Diatalezen', nameCorrection: { from: 'Diatalezen', to: 'diltiazem' } },
    { drugName: 'Toujeo', inputName: 'Troujeo', nameCorrection: { from: 'Troujeo', to: 'Toujeo' } },
  ], PASTE);
  assert.equal(qs.length, 0);
});

test('metoprolol 100 mg drops the strength warning', () => {
  const drugs = [{
    drugName: 'metoprolol',
    inputName: 'metoprolol',
    byPlanId: {
      'H5420-001': {
        verified: true,
        coverage: 'covered',
        strengths: [
          { verified: true, coverage: 'covered', tier: '2', costShare: '$0' },
          { verified: true, coverage: 'covered', tier: '3', costShare: '$47' },
        ],
      },
    },
  }];
  assert.ok(N.strengthNotes(drugs, ['H5420-001']).some((l) => /metoprolol/i.test(l)));
  assert.equal(N.strengthNotes(drugs, ['H5420-001'], { askText: 'metoprolol 100 mg' }).length, 0);
});

test('follow-up notes split into separate items; no Excel/PDF prompt or loaded-workup sub-line', () => {
  const blob = [
    'Could not verify 1 plan (most doctors unchecked): H5420-001.',
    'Over half the doctors are still unchecked on at least one plan.',
    '⚠️ Eliquis (an anticoagulant/antiplatelet) → possible cardiovascular condition. Possible C-SNP eligibility — agent must confirm diagnosis.',
    'Ranking left out Alessandro Vila (not confirmed yet). Confirm the doctor and I\'ll re-check every plan in the table and re-rank.',
    'Julio Pita is not in network on 3 of 3 checked plans — not "not confirmed on all of them". I can search other 2027 plans where they ARE in network — want me to?',
    'Want this comparison as Excel or PDF?',
    'Show quantity limits?',
    'Continuing from structured facts only — not the old chat. Export still works below.',
  ].join('\n');
  const items = N.splitFollowUpItems(blob);
  assert.equal(items.length, 5);
  assert.ok(items.every((it) => !/Want this comparison|Show quantity limits|Continuing from structured facts/i.test(it.text)));
  const card = CW.compareFollowUpItems({
    questions: ['Did you mean **diltiazem** for "Diatalezen"?', 'No exact match for:\n• "Alessandro Vila" — closest: Alessandro Villa (Dentist)'],
    flags: [
      'Could not verify 1 plan (most doctors unchecked): H5420-001.',
      'Ranking left out Alessandro Vila (not confirmed yet). Confirm the doctor and I\'ll re-check every plan in the table and re-rank.',
    ],
    couldNotVerify: { count: 1, plans: [{ planId: 'H5420-001' }] },
    planIds: ['H5420-001'],
  });
  assert.ok(card.length >= 3);
  assert.equal(card.filter((it) => it.type === 'question').length, 2);
  assert.doesNotMatch(HTML, /Want this comparison as Excel or PDF\?/);
  assert.doesNotMatch(HTML, /Show quantity limits\?/);
  assert.doesNotMatch(HTML, />Continuing from structured facts only/);
  assert.match(HTML, /compareFollowUpItems/);
  assert.match(HTML, /followUpChatMessages/);
});

test('inner title split does not cut on the word Doctor (Coral Eyes)', () => {
  const parts = DE.splitInnerDoctorTitles('Coral Eyes (no Doctor Named on file)');
  assert.equal(parts.length, 1);
});

// Yahoska, 2026-12-03 12:03 PM ET — labeled Paredes re-run after PR #280.
const RERUN = [
  'Mr. Paredes, 33126, current plan UHC MedicareMax FL-0028 H5420-001',
  'Doctors:',
  'Dr. Sergio Garcia (NPI 1548462740)',
  'Dr. Julio C Pita (NPI 1134157407)',
  'Dr. Raul Mitrani, MD (Internal Medicine, Clinical Cardiac Electrophysiology, Miami, NPI 1356397020)',
  'Dr. Alessandro Villa (confirm which one)',
  'Dr. Mark Richard Dylewski, MD (Thoracic Surgery, Pinecrest, NPI 1235136151)',
  'Meds:',
  'Metoprolol succinate 100 mg',
  'Eliquis',
  'Diltiazem',
  'Losartan',
  'Toujeo SoloStar',
  'Compare with: Doctors DrMax-Dade H4140-022, Solis Healthy Living H0982-022',
].join('\n');

test('labeled Paredes re-run: every doctor, NPIs kept, 3 plans, Toujeo SoloStar', () => {
  const f = C.parseCompareAsk(RERUN);
  assert.equal(f.clientName, 'Mr. Paredes');
  assert.equal(f.zip, '33126');
  assert.equal(f.doctors.length, 5);
  const byLast = (re) => f.doctors.find((d) => re.test(d.name));
  assert.equal(byLast(/Garcia/).npi, '1548462740');
  assert.equal(byLast(/Pita/).npi, '1134157407');
  assert.equal(byLast(/Mitrani/).npi, '1356397020');
  assert.equal(byLast(/Dylewski/).npi, '1235136151');
  assert.ok(byLast(/Dylewski/), 'Dylewski stays on the card');
  assert.ok(!f.doctors.some((d) => /\(\s*\)/.test(d.name)), 'no leftover empty parens');
  assert.ok(/confirm which one/i.test(byLast(/Villa/).name));
  assert.ok(f.meds.some((m) => /toujeo/i.test(m) && /solo\s*star/i.test(m)));
  assert.deepEqual(f.plans, ['H5420-001', 'H4140-022', 'H0982-022']);
  assert.deepEqual(f.currentPlans, ['H5420-001']);
  assert.equal(CW.isFullClientRequest(RERUN), true);
});

test('Toujeo SoloStar strips the device; Check Toujeo is the drug, not a carrier', async () => {
  assert.equal(D.drugNameBase('Toujeo SoloStar'), 'toujeo');
  assert.equal(D.drugNameBase('Toujeo Max'), 'toujeo');
  D._nameCache.clear();
  const r = await D.resolveDrugName('Toujeo SoloStar', async (url) => {
    if (/rxcui\.json/.test(String(url)) && /toujeo/i.test(String(url))) {
      return { ok: true, async text() { return JSON.stringify({ idGroup: { rxnormId: ['261242'] } }); } };
    }
    return { ok: true, async text() { return '{}'; } };
  });
  assert.equal(r.status, 'exact');
  assert.equal(r.name, 'toujeo');

  const R = require('./comparisonRules');
  assert.deepEqual(R.carriersUnresolved('Check Toujeo'), []);
  const LW = require('./loadedWorkup');
  assert.deepEqual(LW.medChecksIn('Check Toujeo'), ['Toujeo']);
  assert.deepEqual(
    LW.acceptedNameCheckMeds('Check Toujeo', 'Did you mean **toujeo** for "Toujeo SoloStar"?', ['Toujeo SoloStar']),
    [],
  );

  const msgs = [
    { role: 'user', content: RERUN },
    { role: 'assistant', content: 'Did you mean **toujeo** for "Toujeo SoloStar"?' },
    { role: 'user', content: 'Check Toujeo' },
  ];
  const fu = N.comparisonFollowUp(msgs);
  assert.ok(fu && fu.doctors);
  assert.equal(fu.doctors.length, 5);
  assert.ok(fu.doctors.some((n) => /Dylewski/i.test(n)));
  assert.ok(fu.npis && fu.npis[fu.doctors.find((n) => /Dylewski/i.test(n))] === '1235136151');
  assert.match(fu.reason, /toujeo/i);
  const ask = N.comparisonAskText(msgs);
  assert.doesNotMatch(ask, /Carriers not recognized/);
  assert.doesNotMatch(ask, /Couldn't match "Toujeo"/);
});

test('Villa confirm-which-one stays pending; a dentist is never auto-picked without a dental hint', () => {
  const dentist = {
    number: '1841580453',
    enumeration_type: 'NPI-1',
    basic: { first_name: 'ALESSANDRO', last_name: 'VILLA', credential: 'DDS, MPH' },
    taxonomies: [{ desc: 'Dentist', primary: true, code: '122300000X' }],
    addresses: [{ address_purpose: 'LOCATION', city: 'MIAMI', state: 'FL', postal_code: '331260000' }],
  };
  const md = {
    number: '1991991991',
    enumeration_type: 'NPI-1',
    basic: { first_name: 'ALESSANDRO', last_name: 'VILLA', credential: 'M.D.' },
    taxonomies: [{ desc: 'Internal Medicine', primary: true, code: '207R00000X' }],
    addresses: [{ address_purpose: 'LOCATION', city: 'MIAMI', state: 'FL', postal_code: '331260000' }],
  };
  const ask = selectNpiRecords([dentist], 'Alessandro Villa (confirm which one)', '33126');
  assert.deepEqual(ask.pick, []);
  assert.ok(ask.ask.length >= 1);
  assert.equal(ask.ask[0].npi, '1841580453');
  assert.match(String(ask.ask[0].specialty), /dentist/i);
  assert.match(String(ask.ask[0].city), /miami/i);
  const silent = selectNpiRecords([dentist], 'Alessandro Villa', '33126');
  assert.deepEqual(silent.pick, []);
  assert.ok(silent.ask.length >= 1);
  const vilaTypo = selectNpiRecords([dentist], 'Alessandro Vila', '33126');
  assert.deepEqual(vilaTypo.pick, []);
  assert.ok(vilaTypo.ask.length >= 1);
  assert.equal(vilaTypo.ask[0].npi, '1841580453');
  assert.match(String(vilaTypo.ask[0].specialty), /dentist/i);
  const medical = selectNpiRecords([dentist, md], 'Alessandro Villa', '33126');
  assert.equal(medical.pick.length, 1);
  assert.equal(medical.pick[0].number, '1991991991');
  const sel = N.selectComparison([{
    requestedName: 'Alessandro Villa (confirm which one)',
    doctorName: 'Alessandro Villa',
    status: 'not_found',
    suggestions: ask.ask,
  }], RERUN, { answered: true });
  const q = [sel.doctorQuestion, ...(sel.questions || [])].filter(Boolean).join('\n');
  assert.match(q, /No exact match for:/);
  assert.match(q, /Alessandro Villa/);
  assert.match(q, /Dentist/);
  assert.match(q, /Miami/);
  assert.match(q, /NPI 1841580453/);
});

test('Doctors PDF miss without medicare.gov is ❔ on H4140-022', () => {
  const pita = {
    requestedName: 'Julio C Pita',
    doctorName: 'JULIO C PITA',
    npi: '1134157407',
    status: 'done',
    inNetworkPlans: [],
    outOfNetworkPlans: [],
    carriersIn: [],
    networks: [{
      carrier: 'Doctors HealthCare Plans',
      inNetwork: false,
      status: 'checked',
      bothSourcesMiss: false,
    }],
  };
  const pending = N.namedPlanColumns(
    [{ planId: 'H4140-022', name: 'Doctors DrMax-Dade (H4140-022)' }],
    [],
    [pita],
  );
  assert.ok(pending[0].notConfirmed.includes('Julio C Pita') || pending[0].unknown.includes('Julio C Pita'));
  assert.ok(!pending[0].out.includes('Julio C Pita'));
  const dual = N.namedPlanColumns(
    [{ planId: 'H4140-022', name: 'Doctors DrMax-Dade (H4140-022)' }],
    [],
    [{ ...pita, networks: [{ ...pita.networks[0], bothSourcesMiss: true }] }],
  );
  assert.ok(dual[0].out.includes('Julio C Pita'));
});

test('Pita note drops the "not confirmed on all of them" clause', () => {
  const note = N.mustKeepCoverageNote(
    [{ requestedName: 'Julio C Pita', doctorName: 'JULIO C PITA', npi: '1134157407', status: 'done' }],
    [{ planId: 'H5420-001', in: [], out: ['Julio C Pita'], notConfirmed: [] },
      { planId: 'H4140-022', in: [], out: ['Julio C Pita'], notConfirmed: [] },
      { planId: 'H0982-022', in: [], out: ['Julio C Pita'], notConfirmed: [] }],
    [],
  );
  assert.match(note, /Julio C Pita is not in network on 3 of 3 checked plans/);
  assert.doesNotMatch(note, /not "not confirmed on all of them"/);
});

test('Toujeo cells: IRA $35 cap, no varies-by-product, unverified miss is ⚠️ confirm in Sunfire', () => {
  const EXP = require('../artifacts/comparison-export.js');
  assert.equal(EXP.isInsulinDrug('Toujeo SoloStar'), true);
  assert.equal(EXP.capInsulinCost('$47'), '$35');
  assert.equal(EXP.capInsulinCost('$0'), '$0');
  assert.equal(EXP.formatMedCell({ verified: true, coverage: 'covered', tier: '3', costShare: '$25' }, null, { drugName: 'Toujeo' }), 'T3 $25');
  assert.equal(EXP.formatMedCell({ verified: true, coverage: 'covered', tier: '3', costShare: '$0' }, null, { drugName: 'Toujeo SoloStar' }), 'T3 $0');
  assert.equal(EXP.formatMedCell({ verified: true, coverage: 'not_covered', source: 'medicare_gov' }, null, { drugName: 'Toujeo SoloStar' }), '⚠️ confirm in Sunfire');
  assert.equal(EXP.formatMedCell({ verified: true, coverage: 'not_covered', source: 'doctors_formulary_pdf' }, null, { drugName: 'Toujeo SoloStar' }), 'Not covered');
  const cell = N.drugCell(
    { verified: true, coverage: 'not_covered', source: 'medicare_gov', mixedProducts: true },
    false,
    { drugName: 'Toujeo SoloStar' },
  );
  assert.equal(cell, '⚠️ confirm in Sunfire');
  assert.equal(
    N.drugCell(
      { verified: true, coverage: 'not_covered', source: 'doctors_formulary_pdf' },
      false,
      { drugName: 'Toujeo SoloStar' },
    ),
    'Not covered',
  );
  const covered = N.drugCell(
    { verified: true, coverage: 'covered', tier: '3', costShare: '$25', mixedProducts: true, pa: false, st: false, ql: false },
    false,
    { drugName: 'Toujeo SoloStar' },
  );
  assert.equal(covered, 'T3 $25');
  assert.doesNotMatch(covered, /varies by product/);
});

test('HTML: no Export Excel/PDF/Dismiss after a comparison reply; full paste skips the stale 1-plan note', () => {
  const cmpSlice = HTML.slice(
    HTML.indexOf('Comparison card already has Export Excel / PDF'),
    HTML.indexOf('Comparison card already has Export Excel / PDF') + 420,
  );
  assert.match(cmpSlice, /nextMsgs = \[\.\.\.keepTableOffers\(newHistory\), assistantMsg\]/);
  assert.doesNotMatch(cmpSlice, /tableOffer\(/);
  assert.match(HTML, /skipStale/);
  assert.match(HTML, /isBareExportAsk\(content\)\) \{\n\s*if \(fromComposer\) clearComposer\(\);\n\s*setMessages\(prev => \[\.\.\.prev, \{ role: "user", content, time: nowLabel\(\) \}, tableOffer\(lastTable\)\]\);/);
});

// Yahoska live rerun after PR #281 — exact typo'd paste (Vila / Diatalezen / Troujeo / Mitriani / Dylweski).
const UHC = { planId: 'H5420-001', name: 'UHC MedicareMax FL-0028 (H5420-001)' };
const DRMAX = { planId: 'H4140-022', name: 'Doctors DrMax-Dade (H4140-022)' };
const SOLIS = { planId: 'H0982-022', name: 'Solis Healthy Living (H0982-022)' };
const PRICED = () => ({ verified: true, coverage: 'covered', tier: '2', costShare: '$0' });

test('typo paste: resolved Diatalezen/Troujeo replace the original ❔ rows in the table, workup, and export', () => {
  const drugs = [
    {
      drugName: 'Diltiazem HCL',
      inputName: 'Diatalezen',
      nameCorrection: { from: 'Diatalezen', to: 'diltiazem' },
      byPlanId: { 'H5420-001': PRICED(), 'H4140-022': PRICED(), 'H0982-022': PRICED() },
    },
    {
      drugName: 'Toujeo Solostar',
      inputName: 'Troujeo',
      nameCorrection: { from: 'Troujeo', to: 'toujeo' },
      byPlanId: {
        'H5420-001': { verified: true, coverage: 'covered', tier: '3', costShare: '$25' },
        'H4140-022': { verified: true, coverage: 'covered', tier: '3', costShare: '$47' },
        'H0982-022': { verified: true, coverage: 'covered', tier: '3', costShare: '$47' },
      },
    },
  ];
  const table = N.medsTable(drugs, [UHC, DRMAX, SOLIS], { knownMeds: MEDS, askText: PASTE });
  assert.match(table, /Diltiazem/i);
  assert.match(table, /Toujeo/i);
  assert.doesNotMatch(table, /\|\s*Diatalezen\s*\|/i);
  assert.doesNotMatch(table, /\|\s*Troujeo\s*\|/i);
  const rows = table.split('\n').filter((l) => /^\|/.test(l) && !/Drug|\-\-\-/.test(l));
  assert.equal(rows.filter((l) => /Diltiazem|Diatalezen/i.test(l)).length, 1);
  assert.equal(rows.filter((l) => /Toujeo|Troujeo/i.test(l)).length, 1);

  const merged = W.mergeMedications(
    [{ name: 'Diatalezen', byPlanId: {} }, { name: 'Troujeo', byPlanId: {} }, { name: 'Eliquis', byPlanId: {} }],
    [
      { name: 'Diltiazem HCL', byPlanId: { 'H5420-001': PRICED() } },
      { name: 'Toujeo Solostar', byPlanId: { 'H5420-001': { verified: true, coverage: 'covered', tier: '3', costShare: '$25' } } },
    ],
  );
  assert.equal(merged.filter((m) => /diatalezen|diltiazem/i.test(m.name)).length, 1);
  assert.equal(merged.filter((m) => /troujeo|toujeo/i.test(m.name)).length, 1);
  assert.ok(merged.some((m) => /diltiazem/i.test(m.name)));
  assert.ok(merged.some((m) => /toujeo/i.test(m.name)));

  const EXP = require('../artifacts/comparison-export.js');
  const payload = EXP.buildExportPayload(
    [UHC, DRMAX, SOLIS],
    `${PASTE}\n\n${table}`,
    { planSetFixed: true, drugs, knownMeds: MEDS },
  );
  const names = (payload.drugs || []).map((d) => d.name);
  assert.equal(names.filter((n) => /diatalezen|diltiazem/i.test(n)).length, 1);
  assert.equal(names.filter((n) => /troujeo|toujeo/i.test(n)).length, 1);
});

test('Vila (typo) never auto-picks the dentist; unique 1-typo MDs do auto-pick', () => {
  assert.equal(lastNameClose('Vila', 'Villa'), true);
  assert.equal(lastNameClose('Mitriani', 'Mitrani'), true);
  assert.equal(lastNameClose('Dylweski', 'Dylewski'), true);
  assert.equal(uniqueSpellingMedicalPick([{
    name: 'Alessandro Villa, DDS, MPH',
    npi: '1841580453',
    specialty: 'Dentist',
    spelling: true,
    isDentist: true,
  }], 'Alessandro Vila'), null);
  assert.equal(uniqueSpellingMedicalPick([{
    name: 'Raul Mitrani, MD',
    npi: '1356397020',
    specialty: 'Internal Medicine',
    spelling: true,
    isDentist: false,
  }], 'Raul Mitriani').npi, '1356397020');
  assert.equal(uniqueSpellingMedicalPick([{
    name: 'Mark Richard Dylewski, MD',
    npi: '1235136151',
    specialty: 'Thoracic Surgery',
    spelling: true,
  }], 'Mark Dylweski').npi, '1235136151');
  const dentist = {
    number: '1841580453',
    enumeration_type: 'NPI-1',
    basic: { first_name: 'ALESSANDRO', last_name: 'VILLA', credential: 'DDS, MPH' },
    taxonomies: [{ desc: 'Dentist', primary: true, code: '122300000X' }],
    addresses: [{ address_purpose: 'LOCATION', city: 'MIAMI', state: 'FL', postal_code: '331260000' }],
  };
  const sel = N.selectComparison([{
    requestedName: 'Alessandro Vila',
    doctorName: 'Alessandro Vila',
    status: 'not_found',
    suggestions: selectNpiRecords([dentist], 'Alessandro Vila', '33126').ask,
  }], PASTE, { answered: true });
  const q = [sel.doctorQuestion, ...(sel.questions || [])].filter(Boolean).join('\n');
  assert.match(q, /No exact match for:/);
  assert.match(q, /Alessandro Vila/);
  assert.match(q, /Villa/);
  assert.match(q, /Dentist|DDS/i);
  assert.doesNotMatch(q, /check dental directory/i);
});

test('must-keep is not asked when every doctor gap is ❔, only when someone is ❌', () => {
  const unknownDoc = (name) => ({
    requestedName: name,
    doctorName: name,
    status: 'timeout',
    inNetworkPlans: [],
    outOfNetworkPlans: [],
    networks: [],
  });
  const gaps = FIVE.map(unknownDoc);
  const noOut = N.selectComparison(gaps, 'ZIP 33126.', {});
  assert.ok(!(noOut.questions || []).some((q) => /No single plan has all|must-keep/i.test(q)));
  const withOut = N.selectComparison([
    { requestedName: 'Sergio Garcia', doctorName: 'SERGIO GARCIA', status: 'done', inNetworkPlans: ['UHC MedicareMax (H5420-001)'], outOfNetworkPlans: [] },
    { requestedName: 'Julio Pita', doctorName: 'JULIO PITA', status: 'done', inNetworkPlans: ['UHC MedicareMax (H5420-001)'], outOfNetworkPlans: [] },
    { requestedName: 'Raul Mitriani', doctorName: 'RAUL MITRANI', status: 'done', inNetworkPlans: [], outOfNetworkPlans: ['UHC MedicareMax (H5420-001)'] },
    { requestedName: 'Mark Dylweski', doctorName: 'MARK DYLEWSKI', status: 'done', inNetworkPlans: ['UHC MedicareMax (H5420-001)'], outOfNetworkPlans: [] },
  ], 'ZIP 33126. No Medicaid. No C-SNP.', {});
  assert.ok((withOut.questions || []).some((q) => /No single plan has all|must-keep/i.test(q)));
  const namedGaps = N.selectComparison(gaps, PASTE + '\nCompare H4140-022 and H0982-022', {});
  assert.ok(!(namedGaps.questions || []).some((q) => /No single plan has all|must-keep/i.test(q)));
  const rendered = N.renderedAnswer(gaps, PASTE + '\nCompare H4140-022 and H0982-022', { drugs: [] });
  assert.doesNotMatch(rendered, /must-keep|No single plan has all/i);
  assert.equal(N.noteFitsGrid('No single plan has all the doctors. Which doctors are must-keep?', rendered), false);
});

test('Toujeo: medicare.gov not_covered still takes the Solis book (insulin)', async () => {
  const F = require('./formularyLookup');
  D._nameCache.clear();
  const json = (body, status = 200) => ({ ok: status >= 200 && status < 300, status, text: async () => JSON.stringify(body) });
  const stub = async (url, opts = {}) => {
    const u = String(url);
    if (/\/drugs\/cost$/.test(u)) {
      const body = JSON.parse(opts.body || '{}');
      const ndcs = (body.prescriptions || []).map((x) => x.ndc);
      return json({
        plans: (body.plans || []).map((plan) => ({
          plan,
          costs: [{ drug_costs: ndcs.map((n) => ({ ndc: n, tier: null, covered: false, coverage_reason: 'NOT_IN_FORMULARY' })) }],
          restrictions: [],
          excluded_drugs: [],
        })),
      });
    }
    if (u.includes('/rxcui.json')) return json({ idGroup: { rxnormId: ['261242'] } });
    if (u.includes('/approximateTerm.json')) return json({ approximateGroup: {} });
    if (u.includes('/drugs/autocomplete')) return json({ drugs: [{ rxcui: '261242', name: 'toujeo' }] });
    if (/\/rxcui\/\d+\/related\.json/.test(u)) {
      return json({ relatedGroup: { conceptGroup: [{ tty: 'SCD', conceptProperties: [{ rxcui: '847232', name: 'insulin glargine 300 UNT/ML Pen Injector', tty: 'SCD' }] }] } });
    }
    if (/\/rxcui\/\d+\/ndcs\.json/.test(u)) return json({ ndcGroup: { ndcList: { ndc: ['00088221905'] } } });
    if (u.includes('/ndcproperties.json')) {
      return json({ ndcPropertyList: { ndcProperty: [{ propertyConceptList: { propertyConcept: [{ propName: 'LABEL_TYPE', propValue: 'HUMAN PRESCRIPTION DRUG' }] } }] } });
    }
    if (u.includes('/ndcstatus.json')) return json({ ndcStatus: { conceptName: 'insulin glargine 300 UNT/ML Pen Injector' } });
    return json({}, 404);
  };
  const r = await F.lookupFormulary({ drugName: 'Toujeo', planIds: ['H0982-022'], year: 2027 }, stub);
  const row = r.byPlanId['H0982-022'];
  assert.ok(row, 'Solis row present');
  assert.equal(row.coverage, 'covered');
  assert.equal(Number(row.tier), 3);
  assert.match(String(row.source), /Solis/i);
});

test('Toujeo on Solis is the book row (IRA $35), not ⚠️ confirm in Sunfire', () => {
  const S = require('./solisFormulary');
  const hit = S.solisFormularyLookup('toujeo', 'H0982-022', 2027);
  assert.ok(hit && hit.verified && hit.coverage === 'covered');
  assert.ok(hit.tier);
  const EXP = require('../artifacts/comparison-export.js');
  const cell = N.drugCell(
    { verified: true, coverage: 'covered', tier: hit.tier, costShare: '$47', source: hit.source, pa: hit.pa, st: hit.st, ql: hit.ql },
    false,
    { drugName: 'Toujeo Solostar' },
  );
  assert.equal(cell, EXP.formatMedCell(
    { verified: true, coverage: 'covered', tier: hit.tier, costShare: '$47', source: hit.source },
    null,
    { drugName: 'Toujeo Solostar' },
  ));
  assert.match(cell, /T\d/);
  assert.match(cell, /\$35/);
  assert.doesNotMatch(cell, /confirm in Sunfire/i);
});

test('Toujeo on Solis H0982-022 is T3 $0 from the 2027 EOC, not the IRA ceiling', () => {
  const F = require('./formularyLookup');
  const S = require('./solisFormulary');
  const hit = S.solisFormularyLookup('toujeo', 'H0982-022', 2027);
  const share = F.insulinCostShareFromPlanDocs('H0982-022', 2027, hit.tier);
  assert.equal(share.value, '$0');
  assert.equal(share.source, 'solis_eoc');
  assert.equal(share.page, 116);
  const cell = N.drugCell(
    { verified: true, coverage: 'covered', tier: hit.tier, costShare: share.value, source: hit.source, pa: hit.pa, st: hit.st, ql: hit.ql },
    false,
    { drugName: 'Toujeo Solostar' },
  );
  assert.equal(cell, 'T3 $0');
  assert.doesNotMatch(cell, /\$35/);
  assert.doesNotMatch(cell, /confirm in Sunfire/i);
});

