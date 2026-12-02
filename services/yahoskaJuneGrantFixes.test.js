// Yahoska 2026-12-02 follow-on (June Grant ZIP 33313): plan add by name+county,
// doctor "is"/possessive/NPI recheck, implant side-by-side, WellCare directory note.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const N = require('./doctorPlanNarrow');
const LW = require('./loadedWorkup');
const R = require('./comparisonRules');
const DN = require('../artifacts/doctor-name.js');

const WK = `LOADED CLIENT WORKUP (structured facts only — not a prior chat transcript).
Client: June Grant
ZIP/county: 33313 / Broward
Current plan: H1036-065C
Plans:
- Humana Gold Plus (H1036-065C)
Doctors (names only — pass exactly these names to lookup_provider_network): Sheeta Gosh; Coromoto Palermo; Linda Green; Jose Alvarez`;

const CORRECTION = 'Sheeta Gosh is Dr. Sheeta Ghosh, Jose Alvarez is Jose Ramon Alvarez, MD, FCCP (Pulmonary Disease, Plantation, FL, NPI 1346203304)';
const NPI_LINE = "Dr. Sheeta Ghosh's NPI number is 1992738660";

function wkMsgs(ask) {
  return [{ role: 'user', content: WK }, { role: 'user', content: ask }];
}

function doc(name, extra = {}) {
  return {
    requestedName: name,
    doctorName: extra.doctorName || name,
    npi: extra.npi || '',
    requestedNpi: extra.requestedNpi || extra.npi || '',
    status: extra.status || 'done',
    pending: [],
    failed: [],
    inNetworkPlans: extra.inNetworkPlans || [],
    outOfNetworkPlans: extra.outOfNetworkPlans || [],
    carriersIn: extra.carriersIn || [],
    networks: extra.networks || [],
    ...extra,
  };
}

describe('1. Plan add by name uses workup county; typed IDs keep names', () => {
  it('Health Advantage matches HealthAdvantage; Broward ZIP 33313 is H5431-012', () => {
    const r = N.planNamesInAsk('add WellCare Simple and HealthSun HealthAdvantage', 'Broward');
    assert.ok(r.ids.some((id) => id.slice(0, 9) === 'H1032-196'), r.ids.join(','));
    assert.ok(r.ids.some((id) => id.slice(0, 9) === 'H5431-012'), r.ids.join(','));
    const spaced = N.planNamesInAsk('add WellCare Simple and HealthSun Health Advantage', 'Broward');
    assert.ok(spaced.ids.some((id) => id.slice(0, 9) === 'H5431-012'), spaced.ids.join(','));
    assert.deepEqual(N.planNamesInAsk('add HealthSun HealthAdvantage', '').ambiguous.map((a) => a.name), ['healthsun healthadvantage']);
  });

  it('typed ID plus a different plan name keeps both', () => {
    const r = N.planNamesInAsk('add H1032-196 and HealthSun HealthAdvantage', 'Broward');
    assert.ok(r.ids.some((id) => id.slice(0, 9) === 'H1032-196'), r.ids.join(','));
    assert.ok(r.ids.some((id) => id.slice(0, 9) === 'H5431-012'), r.ids.join(','));
  });

  it('typed ID on the same marketing name does not pull the other-county twin', () => {
    const r = N.planNamesInAsk('add HealthSun Health Advantage Plus · H5431-018', 'Miami-Dade');
    assert.deepEqual(r.ids, ['H5431-018']);
    assert.ok(!r.ids.includes('H5431-017'));
  });

  it('June Grant workup add WellCare Simple and HealthSun HealthAdvantage adds both', () => {
    const set = LW.workupPlanAddSet('add WellCare Simple and HealthSun HealthAdvantage', wkMsgs('add WellCare Simple and HealthSun HealthAdvantage'));
    const ids = set.map((p) => p.planId.slice(0, 9));
    assert.ok(ids.includes('H1036-065'), ids.join(','));
    assert.ok(ids.includes('H1032-196'), ids.join(','));
    assert.ok(ids.includes('H5431-012'), ids.join(','));
    assert.ok(!ids.includes('H5431-001'), 'Miami-Dade HealthAdvantage must not be added');
    assert.ok(set.added.map((id) => id.slice(0, 9)).includes('H5431-012'));
    const ask = N.comparisonAskText(wkMsgs('add WellCare Simple and HealthSun HealthAdvantage'));
    assert.match(ask, /H5431-012/);
    assert.match(ask, /H1032-196/);
  });
});

describe('2. Doctor "is" pairs, possessives, NPI recheck', () => {
  it('splits comma-separated "X is Dr. Y" / "X is Y" pairs and keeps the NPI', () => {
    const got = N.doctorEqualsCorrections(CORRECTION);
    assert.equal(got.length, 2, JSON.stringify(got));
    assert.equal(got[0].said, 'Sheeta Gosh');
    assert.equal(got[0].name, 'Sheeta Ghosh');
    assert.equal(got[1].said, 'Jose Alvarez');
    assert.equal(got[1].name, 'Jose Ramon Alvarez');
    assert.equal(got[1].npi, '1346203304');
  });

  it('threadDoctorResolutions still applies "is" corrections when another doctor was a candidate pick', () => {
    const msgs = [
      { role: 'user', content: WK },
      { role: 'assistant', content: 'No exact match for:\n• "Linda Green" — closest: Linda M Green, MD (Family Medicine, Plantation, NPI 1111111111)' },
      { role: 'user', content: `Linda M Green, MD\n${CORRECTION}` },
    ];
    const res = N.threadDoctorResolutions(msgs, 2);
    assert.ok(res.some((r) => /Sheeta Ghosh/i.test(r.name)), JSON.stringify(res));
    assert.ok(res.some((r) => /Jose Ramon Alvarez/i.test(r.name) && r.npi === '1346203304'), JSON.stringify(res));
  });

  it('strips possessives from cleanAskedDoctorName / parseName / identity', () => {
    assert.equal(LW.cleanAskedDoctorName("Sheeta Ghosh's"), 'Sheeta Ghosh');
    assert.equal(DN.cleanDoctorQuery("Dr. Sheeta Ghosh's"), 'Sheeta Ghosh');
    assert.deepEqual(DN.parseName("Sheeta Ghosh's"), { firstName: 'Sheeta', middleName: '', lastName: 'Ghosh' });
    const ident = N.identityFromUserMessage(NPI_LINE);
    assert.equal(ident.npi, '1992738660');
    assert.match(ident.name, /^Sheeta Ghosh$/);
  });

  it('an NPI for Ghosh re-runs directory checks and writes Humana Out, not leftover ❔', () => {
    const prior = {
      planIds: ['H1036-065C'],
      header: '| Doctor | Humana Gold Plus (H1036-065C) |',
      rows: [{
        name: 'Sheeta Ghosh',
        displayName: 'Sheeta Ghosh',
        npi: '',
        cells: { 'H1036-065C': 'not_confirmed' },
      }],
    };
    const ghosh = doc('Sheeta Ghosh', {
      npi: '1992738660',
      inNetworkPlans: [],
      outOfNetworkPlans: ['Humana Gold Plus (H1036-065C)'],
      carriersIn: [],
      networks: [{
        carrier: 'Humana',
        inNetwork: false,
        status: 'checked',
        plans: [],
        outOfNetworkPlans: ['H1036-065C'],
        locationOon: true,
      }],
    });
    const ask = `ZIP 33313 Broward.\nNamed plan set: Humana Gold Plus (H1036-065C).\n${NPI_LINE}`;
    const recheck = N.doctorsToRecheckFromAsk([ghosh], ask);
    assert.ok(recheck.some((n) => /ghosh/i.test(n)), recheck.join(','));
    const docs = N.applyPriorDoctorResults([ghosh], prior, { recheckDoctors: recheck });
    assert.equal(docs[0].priorCells, undefined);
    const cols = N.namedPlanColumns(
      [{ planId: 'H1036-065C', name: 'Humana Gold Plus (H1036-065C)' }],
      [],
      docs,
    );
    assert.ok(cols[0].out.some((n) => /ghosh/i.test(n)), JSON.stringify(cols[0]));
    assert.equal(cols[0].notConfirmed.length, 0);
    const table = N.gridTable(docs, cols);
    assert.match(table, /❌/);
    assert.doesNotMatch(table.split('\n').find((l) => /Ghosh/i.test(l)) || '', /❔/);
  });
});

describe('3. Implant answers: compared plans + county coverage, no auto-add', () => {
  it('treats "2" and "2 / year" as covered', () => {
    assert.equal(N.implantValueCovered('2'), true);
    assert.equal(N.implantValueCovered('2 / year'), true);
    assert.equal(N.implantValueCovered('Yes (auth* — see Dental Guide limits)'), true);
    assert.equal(N.implantValueCovered('No'), false);
    assert.equal(N.implantValueCovered('Not listed'), false);
  });

  it('side-by-side of compared plans plus Broward others, without adding them', () => {
    const msgs = [
      { role: 'user', content: WK },
      {
        role: 'assistant',
        content: [
          '| Doctor | Humana Gold Plus (H1036-065C) | Aetna Medicare Select (H1609-018) | Solis Healthy Living (H0982-007) |',
          '|---|---|---|---|',
          '| Ana Ruiz · NPI 1000000001 | ✅ In | ✅ In | ✅ In |',
        ].join('\n'),
      },
      { role: 'user', content: 'does any of these cover implants?' },
    ];
    const t = N.implantCoverageAnswer(msgs);
    assert.match(t, /Humana Gold Plus \(H1036-065C\): No/);
    assert.match(t, /Aetna Medicare Select \(H1609-018\): No/);
    assert.match(t, /Solis Healthy Living \(H0982-007\): Yes/);
    assert.match(t, /H5431-012/);
    assert.match(t, /H1032-196/);
    assert.match(t, /not added/i);
    const enforced = N.enforceImplantAnswer('Only Solis lists them.', t);
    assert.match(enforced, /H5431-012/);
    assert.doesNotMatch(enforced, /Only Solis lists them/);
  });
});

describe('4. WellCare cell is not a bare ❔ completed check', () => {
  it('shows the Sunfire directory note on a Wellcare not-confirmed cell', () => {
    const ana = doc('Ana Ruiz', { npi: '1000000001', networks: [{ carrier: 'Wellcare', inNetwork: false, status: 'checked' }] });
    const col = {
      planId: 'H1032-196',
      name: 'WellCare Simple',
      carrier: 'Wellcare',
      in: [],
      inCarrier: [],
      out: [],
      unknown: ['Ana Ruiz'],
      notConfirmed: ['Ana Ruiz'],
    };
    const table = N.gridTable([ana], [col]);
    assert.match(table, /no 2027 WellCare directory — Sunfire check needed/);
    assert.match(N.wellcareFlag(), /no 2027 WellCare directory — Sunfire check needed/);
    const sel = N.selectComparison([ana], 'ZIP 33313 Broward. Named plan set: WellCare Simple (H1032-196). Exclusive named plan set.', {});
    assert.ok(sel.flags.some((f) => /no 2027 WellCare directory/i.test(f)), sel.flags.join('\n'));
  });
});
