// Maritza Paredes / Yahoska, 2026-12-03: loaded workup, then
// "Remove tirzepatide auto-injector [zepbound] 20 mg and Icosapent Ethyl 500 mg.
//  Replace wiht Mounjaro and Vascepa. Also, check Humana Gold Plus H1036-054C"
// then "add Vascepa and Mounjaro. Remove all Devoted. Leave H5420-001, H1036-054C,
// H4140-022, H4140-023. Do not include any other plans".
// Replace must swap in place (brand + inherited strength). Add must always create a row.
// Never "nothing removed" when the meds actually left. Never a 2.5 mg note with no row.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const LW = require('./loadedWorkup');
const R = require('./comparisonRules');
const N = require('./doctorPlanNarrow');
const C = require('./compareJobs');
const { conversationAskText } = require('./planYear');
const { WorkupStore } = require('./workups');
const CW = require('../artifacts/client-workups.js');

const SAVED = [
  '0.5 ML tirzepatide 20 MG/ML Auto-Injector [Zepbound]',
  'icosapent ethyl 500 MG Oral Capsule',
  'atorvastatin 40 mg',
];
const MSG1 = 'Remove tirzepatide auto-injector [zepbound] 20 mg and Icosapent Ethyl 500 mg. Replace wiht Mounjaro and Vascepa. Also, check Humana Gold Plus H1036-054C';
const MSG2 = 'add Vascepa and Mounjaro. Remove all Devoted. Leave H5420-001, H1036-054C, H4140-022, H4140-023. Do not include any other plans';
const TABLE_PLANS = [
  { planId: 'H5420-001', name: 'UHC MedicareMax FL-0028' },
  { planId: 'H1290-001', name: 'Devoted CORE Miami-Dade' },
  { planId: 'H1290-013', name: 'Devoted PRIME Miami-Dade' },
  { planId: 'H1290-037', name: 'Devoted PLUS Miami-Dade' },
];
const DOCTORS = ['Jane Doe', 'John Smith'];

function workupContext() {
  return CW.compactWorkupContext({
    clientName: 'Maritza Paredes',
    zip: '33196',
    county: 'Miami-Dade',
    currentPlanIds: ['H5420-001'],
    plans: TABLE_PLANS.map((p) => ({ planId: p.planId, planName: p.name, carrier: p.name.split(' ')[0] })),
    doctors: DOCTORS.map((name) => ({ name, byPlanId: {} })),
    medications: SAVED.map((name) => ({ name, byPlanId: {} })),
  });
}

function msgsAfter(userText, extra = []) {
  return [
    { role: 'user', content: workupContext() },
    { role: 'assistant', content: '**Doctors × plans**\n\n| Doctor | UHC · H5420-001 |\n|---|---|\n| Jane Doe | ❔ unchecked |\n\n**Meds**\n\n| Drug | UHC · H5420-001 |\n|---|---|\n| Zepbound | T3 |\n' },
    { role: 'user', content: userText },
    ...extra,
  ];
}

function namesOf(list) {
  return (list || []).map((m) => String(m));
}
function hasMounjaro(list) {
  return namesOf(list).some((n) => /mounjaro/i.test(n));
}
function hasVascepa(list) {
  return namesOf(list).some((n) => /vascepa/i.test(n));
}
function hasZepbound(list) {
  return namesOf(list).some((n) => /zepbound|tirzepatide/i.test(n) && !/mounjaro/i.test(n));
}
function hasIcosapentGeneric(list) {
  return namesOf(list).some((n) => /icosapent/i.test(n) && !/vascepa/i.test(n));
}

describe('Maritza Paredes: replace Zepbound/icosapent with Mounjaro/Vascepa', () => {
  it('parses "Replace wiht Mounjaro and Vascepa" as in-place swaps with inherited strength', () => {
    const gone = LW.medRemovalsIn(MSG1, SAVED);
    assert.equal(gone.length, 2, String(gone));
    const subs = LW.medSubstitutionsIn(MSG1, SAVED);
    assert.equal(subs.length, 2, JSON.stringify(subs));
    const mounjaro = subs.find(([, to]) => /mounjaro/i.test(to));
    const vascepa = subs.find(([, to]) => /vascepa/i.test(to));
    assert.ok(mounjaro, JSON.stringify(subs));
    assert.ok(vascepa, JSON.stringify(subs));
    assert.match(mounjaro[0], /tirzepatide|zepbound/i);
    assert.match(vascepa[0], /icosapent/i);
    assert.match(mounjaro[1], /10\s*mg\/0\.5\s*mL/i);
    assert.match(vascepa[1], /500\s*mg/i);
  });

  it('workupMedSet swaps the two rows and keeps the other saved med', () => {
    const next = LW.workupMedSet(SAVED, MSG1);
    assert.ok(hasMounjaro(next), String(next));
    assert.ok(hasVascepa(next), String(next));
    assert.ok(!hasZepbound(next), String(next));
    assert.ok(!hasIcosapentGeneric(next), String(next));
    assert.ok(next.some((n) => /atorvastatin/i.test(n)), String(next));
    assert.equal(next.filter((n) => /mounjaro|tirzepatide|zepbound/i.test(n)).length, 1, String(next));
    assert.equal(next.filter((n) => /vascepa|icosapent/i.test(n)).length, 1, String(next));
  });

  it('does not emit "nothing removed" when those names were meds, not plans', () => {
    const skip = [...DOCTORS, ...SAVED].map((x) => String(x).toLowerCase().split(/\s+[-–—(]/)[0].trim()).filter((x) => x.length >= 4);
    const rm = LW.planRemovals(MSG1, TABLE_PLANS, ['H5420-001'], { skip });
    assert.deepEqual(rm.remove, []);
    assert.deepEqual(rm.unmatched, []);
    assert.deepEqual(LW.planRemovalLines(rm, TABLE_PLANS), []);
    const bare = LW.planRemovals(MSG1, TABLE_PLANS, ['H5420-001']);
    const line = LW.planRemovalLines(bare, TABLE_PLANS).join(' ');
    assert.doesNotMatch(line, /nothing removed/i);
    assert.doesNotMatch(line, /Couldn't find/i);
  });

  it('loaded workup + the exact replace message keeps Mounjaro/Vascepa in medsFromAsk', () => {
    const msgs = msgsAfter(MSG1);
    const ask = N.comparisonAskText(msgs, conversationAskText(msgs));
    const meds = R.medsFromAsk(ask);
    assert.ok(hasMounjaro(meds), String(meds));
    assert.ok(hasVascepa(meds), String(meds));
    assert.ok(!hasZepbound(meds), String(meds));
    assert.ok(!hasIcosapentGeneric(meds), String(meds));
    assert.match(meds.find((n) => /mounjaro/i.test(n)), /10\s*mg\/0\.5\s*mL/i);
  });

  it('comparisonFollowUp re-runs the saved table on that replace', () => {
    const fu = N.comparisonFollowUp(msgsAfter(MSG1));
    assert.ok(fu, 'server must re-run so the table is rebuilt');
    assert.match(fu.reason, /med/i);
    assert.ok(fu.doctors.includes('Jane Doe'));
  });
});

describe('Maritza Paredes: add Vascepa and Mounjaro always creates rows', () => {
  it('parses "add Vascepa and Mounjaro" as med adds, not plans', () => {
    const adds = LW.medAddsIn(MSG2);
    assert.ok(adds.some((n) => /vascepa/i.test(n)), String(adds));
    assert.ok(adds.some((n) => /mounjaro/i.test(n)), String(adds));
    assert.ok(!adds.some((n) => /devoted|H5420|H1036|H4140/i.test(n)), String(adds));
  });

  it('add after a successful replace still has both brand rows', () => {
    const afterReplace = LW.workupMedSet(SAVED, MSG1);
    const afterAdd = LW.workupMedSet(afterReplace, MSG2);
    assert.ok(hasMounjaro(afterAdd), String(afterAdd));
    assert.ok(hasVascepa(afterAdd), String(afterAdd));
  });

  it('add on the original saved list replaces the matching generic in place', () => {
    const next = LW.workupMedSet(SAVED, MSG2);
    assert.ok(hasMounjaro(next), String(next));
    assert.ok(hasVascepa(next), String(next));
    assert.equal(next.filter((n) => /mounjaro|tirzepatide|zepbound/i.test(n)).length, 1, String(next));
    assert.equal(next.filter((n) => /vascepa|icosapent/i.test(n)).length, 1, String(next));
    assert.match(next.find((n) => /mounjaro/i.test(n)), /10\s*mg\/0\.5\s*mL/i);
    assert.match(next.find((n) => /vascepa/i.test(n)), /500\s*mg/i);
  });

  it('loaded workup + add message puts both brands in the ask even when Zepbound was already dropped', () => {
    const msgs = msgsAfter(MSG1, [
      { role: 'assistant', content: 'Zepbound is removed.' },
      { role: 'user', content: MSG2 },
    ]);
    const meds = R.medsFromAsk(N.comparisonAskText(msgs, conversationAskText(msgs)));
    assert.ok(hasMounjaro(meds), String(meds));
    assert.ok(hasVascepa(meds), String(meds));
  });

  it('comparisonFollowUp re-runs on the add (does not shop alternatives from "any other plans")', () => {
    const fu = N.comparisonFollowUp(msgsAfter(MSG2));
    assert.ok(fu);
    assert.doesNotMatch(fu.reason, /alternatives to her saved plan/i);
    assert.ok(/med/i.test(fu.reason) || /plan/i.test(fu.reason), fu.reason);
  });
});

describe('Maritza Paredes: table, notes, lookup strength, saved workup', () => {
  it('medsTable shows Mounjaro and Vascepa rows even with no lookup (❔, never omitted)', () => {
    const known = LW.workupMedSet(SAVED, MSG1);
    const table = N.medsTable([], TABLE_PLANS.slice(0, 2), known, { askText: MSG1 });
    assert.match(table, /mounjaro/i);
    assert.match(table, /vascepa/i);
    assert.doesNotMatch(table, /zepbound/i);
    assert.match(table, /❔/);
    const drugRows = table.split('\n').filter((l) => /^\|/.test(l) && !/^\| Drug \|/.test(l) && !/^\|---/.test(l));
    assert.equal(drugRows.filter((l) => /mounjaro|tirzepatide|zepbound/i.test(l)).length, 1, table);
    assert.equal(drugRows.filter((l) => /vascepa|icosapent/i.test(l)).length, 1, table);
  });

  it('drops a 2.5 mg Mounjaro note when that strength is not on the table', () => {
    const grid = [
      '**Doctors × plans**',
      '',
      '| Doctor | UHC MedicareMax · H5420-001 |',
      '|---|---|',
      '| Jane Doe | ❔ unchecked |',
      '',
      '**Meds**',
      '',
      '| Drug | UHC MedicareMax · H5420-001 |',
      '|---|---|',
      '| Atorvastatin 40 mg | ❔ unchecked |',
    ].join('\n');
    assert.equal(N.noteFitsGrid('Note: the Mounjaro result came back on the 2.5 mg strength', grid), false);
    const withRow = `${grid}\n| Mounjaro 10 mg/0.5 mL | ❔ unchecked |`;
    assert.equal(N.noteFitsGrid('Note: the Mounjaro result came back on the 2.5 mg strength', withRow), false);
  });

  it('does not assume Mounjaro 2.5 mg when the inherited strength is already on the name', () => {
    assert.deepEqual(C.startingStrengthsFor('Mounjaro 10 mg/0.5 mL'), []);
    assert.ok(C.startingStrengthsFor('Mounjaro').includes('2.5 mg/0.5 mL'));
  });

  it('saving the replace persists Mounjaro/Vascepa and a reload does not restore Zepbound', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-maritza-meds-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = new WorkupStore({ filePath: path.join(dir, 'w.json') });
    const owner = 'yperez@healthexps.com';
    const first = store.upsert(owner, {
      clientName: 'Maritza Paredes',
      zip: '33196',
      plans: TABLE_PLANS.map((p) => ({ planId: p.planId, planName: p.name })),
      currentPlanIds: ['H5420-001'],
      doctors: DOCTORS.map((name) => ({ name, byPlanId: {} })),
      medications: SAVED.map((name) => ({ name, byPlanId: { 'H5420-001': { verified: true, tier: 3, coverage: 'covered' } } })),
    });
    const saved = store.upsert(owner, {
      id: first.id,
      clientName: 'Maritza Paredes',
      zip: '33196',
      latestQuery: MSG1,
    });
    const names = saved.medications.map((m) => m.name);
    assert.ok(hasMounjaro(names), String(names));
    assert.ok(hasVascepa(names), String(names));
    assert.ok(!hasZepbound(names), String(names));
    const mounjaro = saved.medications.find((m) => /mounjaro/i.test(m.name));
    assert.deepEqual(mounjaro.byPlanId, {}, 'Zepbound cells do not ride onto the Mounjaro row');
    const ctx = CW.compactWorkupContext(saved);
    assert.match(ctx, /Mounjaro/i);
    assert.match(ctx, /Vascepa/i);
    assert.doesNotMatch(ctx, /Zepbound/i);
    const reloaded = R.medsFromAsk(N.comparisonAskText([{ role: 'user', content: ctx }]));
    assert.ok(hasMounjaro(reloaded), String(reloaded));
    assert.ok(hasVascepa(reloaded), String(reloaded));
    assert.ok(!hasZepbound(reloaded), String(reloaded));
  });

  it('a later add on a workup that already dropped the rows still inserts them', (t) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'max-maritza-add-'));
    t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
    const store = new WorkupStore({ filePath: path.join(dir, 'w.json') });
    const owner = 'yperez@healthexps.com';
    const first = store.upsert(owner, {
      clientName: 'Maritza Paredes',
      zip: '33196',
      medications: [{ name: 'atorvastatin 40 mg', byPlanId: {} }],
    });
    const saved = store.upsert(owner, {
      id: first.id,
      clientName: 'Maritza Paredes',
      zip: '33196',
      latestQuery: MSG2,
    });
    const names = saved.medications.map((m) => m.name);
    assert.ok(hasMounjaro(names), String(names));
    assert.ok(hasVascepa(names), String(names));
    assert.ok(names.some((n) => /atorvastatin/i.test(n)), String(names));
  });
});
