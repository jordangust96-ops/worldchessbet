import * as fundingPure from '../base44/shared/fundingProvenancePure.js';
import * as timing from '../base44/shared/depositTiming.js';
import assert from 'node:assert/strict';
import { loadBackend } from './helpers/load-backend.mjs';
import * as pure from '../base44/shared/depositReconciliationPure.js';
import * as ach from '../base44/shared/seamlessAchPure.js';
import { depositQuote } from '../base44/shared/depositPricing.js';

const clone = value => structuredClone(value);
async function harness(version = 'same-day-ach-v1', amount = 100, enablePlay = false) {
  const db = Object.fromEntries(['WalletTransaction','Wallet','LedgerEntry','LedgerJournalBatch','SystemLedgerAccount',
    'OperationsFinding','DepositSettlementEvidence','IntegrationReference','User','SeamlessStatusReconciliation','SeamlessOperation'].map(name => [name, []]));
  let serial = 0, caller = { id: 'admin', role: 'admin' }, fail = null, occupied = false;
  const provider = { success: true, check: { check_id: 'provider-1', amount: 101.01, fee: 0, status: 'processed', label: 'chessbet-deposit-tx-1' } };
  const match = (row, query) => Object.entries(query).every(([key,value]) => {
    if (value && typeof value === 'object') {
      if ('$in' in value) return Array.isArray(row[key]) ? row[key].some(x=>value.$in.includes(x)) : value.$in.includes(row[key]);
      if ('$gt' in value) return row[key]>value.$gt;
      if ('$exists' in value) return (row[key] !== undefined) === value.$exists;
    }
    return row[key] === value;
  });
  const entities = Object.fromEntries(Object.keys(db).map(name => [name, {
    filter: async (query = {}, sort, limit = 5000, skip = 0) => clone(db[name].filter(row => match(row, query)).sort((a,b)=>{const key=(sort||'').replace(/^-/, '');return (typeof a[key]==='number'?a[key]-b[key]:String(a[key]||'').localeCompare(String(b[key]||'')))*(sort?.startsWith('-')?-1:1);}).slice(skip, skip + limit)),
    get: async id => clone(db[name].find(row => row.id === id)),
    create: async fields => {
      const row = { id: name + '-' + ++serial, created_date: new Date().toISOString(), ...clone(fields) };
      db[name].push(row); return clone(row);
    },
    update: async (id, fields) => {
      if (fail?.(name, fields)) { fail = null; throw new Error('injected_write_failure'); }
      const row = db[name].find(row => row.id === id);
      if (!row) throw new Error('missing_mock_row:' + name + ':' + id);
      Object.assign(row, clone(fields)); return clone(row);
    },
    bulkCreate: async fields => Promise.all(fields.map(row => entities[name].create(row))),
  }]));
  const base44 = { auth: { me: async () => caller }, asServiceRole: { entities } };
  const events = new Map();
  const atomic = {
    acquireLedgerLock: async () => true, releaseLedgerLock: async () => {},
    refreshLedgerLock: async () => true, getUserWalletBarrier: async () => '',
    claimWebhookEvent: async key => {
      if (occupied) return { claim: 'transaction_busy' };
      if (events.get(key) === 'completed') return { claim: 'completed' };
      occupied = true; return { claim: 'owned' };
    },
    finishWebhookEvent: async (key, ref, owner, state) => { events.set(key, state); occupied = false; },
  };
  const eventModule = { recordIntegrationEvent: async () => {} };
  const { exports: pagination } = await loadBackend('base44/shared/ledgerPagination.ts', {});
  const funding = (await loadBackend('base44/shared/fundingProvenance.ts', {'./ledgerPagination.ts':pagination,'./fundingProvenancePure.js':fundingPure})).exports;
  const { exports: ledger } = await loadBackend('base44/shared/ledger.ts', {
    './fundingProvenance.ts': funding, './ledgerPagination.ts': pagination, './integrationEvents.ts': eventModule, './seamlessAtomicStore.ts': atomic,
  });
  const providerApi = { ...ach, seamlessRequest: async () => clone(provider) };
  const { exports: reconciliation } = await loadBackend('base44/shared/depositReconciliation.ts', {
    './seamlessAch.ts': providerApi, './ledger.ts': ledger, './depositReconciliationPure.js': pure,
  });
  const { exports: transitions } = await loadBackend('base44/shared/seamlessLedgerTransitions.ts', {
    './seamlessAch.ts': providerApi, './depositTiming.js': timing,
    './ledger.ts': ledger, './depositReconciliation.ts': reconciliation,
    './depositReconciliationPure.js': pure, './seamlessAtomicStore.ts': atomic,
    './queuedWithdrawalFee.ts': { settleQueuedWithdrawalFee: async () => null },
  }, { ACH_PROCESSED_PLAY_DISABLED: enablePlay ? 'false' : 'true' });
  const { handler } = await loadBackend('base44/functions/reconcileDepositSettlement/entry.ts', {
    'npm:@base44/sdk@0.8.48': { createClientFromRequest: () => base44 },
    '../../shared/seamlessAch.ts': providerApi,
    '../../shared/seamlessAtomicStore.ts': atomic,
    '../../shared/depositReconciliation.ts': reconciliation,
    '../../shared/depositReconciliationPure.js': pure,
    '../../shared/seamlessLedgerTransitions.ts': transitions,
    '../../shared/ledger.ts': ledger,
  });
  const quote = depositQuote(amount, version);
  provider.check.amount = quote.bankDebit;
  db.WalletTransaction.push({ id:'tx-1', user_id:'player', type:'deposit', amount,
    deposit_pricing_version:quote.version, deposit_processing_fee:quote.fee, deposit_bank_debit:quote.bankDebit,
    deposit_fee_accepted_at:'2026-01-01T00:00:00Z', created_date:'2026-01-01T00:00:00Z',
    status:'pending', integration_status:'submitted', launch_epoch:2 });
  db.IntegrationReference.push({ id:'ref-1', wallet_transaction_id:'tx-1',
    provider_key:ach.SEAMLESS_PROVIDER_KEY, external_reference_id:'provider-1' });
  db.Wallet.push({ id:'wallet', user_id:'player', available_balance:0, held_balance:0, total_balance:0 });
  db.User.push({ id:'player', ach_return_balance_due:0 });
  const tx = () => clone(db.WalletTransaction[0]);
  const settlement = { action:'recordSettlement', transactionId:'tx-1', bankDebit:'101.01',
    processingFee:'1.01', netReceived:'100.00', source:'seamless_statement',
    evidenceReference:'Statement 2026-01-08 line 7 provider-1', confirmedAgainstSeamless:true };
  const send = data => handler(new Request('https://example.test', { method:'POST', body:JSON.stringify(data) }));
  return { db, base44, provider, transitions, ledger, tx, settlement, send, atomic, providerApi, reconciliation, eventModule,
    setCaller:value => { caller = value; }, setFailure:value => { fail = value; },
    setOccupied:value => { occupied = value; } };
}
function balanced(db) {
  for (const batch of db.LedgerJournalBatch) assert.equal(batch.total_debit, batch.total_credit);
  const ids = db.LedgerEntry.map(row => row.ledger_group_id + ':' + row.ledger_leg_index);
  assert.equal(new Set(ids).size, ids.length, 'no duplicate ledger legs');
}

for (const invalid of [null, undefined, '', ' ', true, -1, '1e2', '1.001', Infinity]) {
  assert.throws(() => pure.moneyCents(invalid));
}
const h = await harness();
h.setCaller({id:'player',role:'user'});
assert.equal((await h.send(h.settlement)).status,403);
h.setCaller({id:'admin',role:'admin'});
assert.equal((await h.send({...h.settlement,confirmedAgainstSeamless:false})).status,400);
await assert.rejects(h.transitions.postSeamlessSettlement(h.base44,h.tx(),100,'provider-1','test'),/deposit_reconciliation_required/);
assert.equal(h.db.LedgerEntry.length,0,'Processed and fee:0 cannot prove actual net settlement');
assert.equal(h.db.Wallet[0].available_balance,0);
h.provider.check.amount = 100;
assert.equal((await h.send(h.settlement)).status,409);
h.provider.check.amount = 101.01;
assert.equal((await h.send({...h.settlement,netReceived:'99.99'})).status,409);
assert.equal(h.db.LedgerEntry.length,0,'a one-cent mismatch cannot credit funds');
assert.equal((await h.send(h.settlement)).status,200);
assert.equal(h.db.Wallet[0].held_balance,100);
assert.equal(h.db.Wallet[0].available_balance,0);
assert.equal(h.db.Wallet[0].total_deposited,100);
assert.equal(h.db.SystemLedgerAccount.find(row => row.account_name === 'settlement').balance,-100);
assert.equal(h.db.SystemLedgerAccount.find(row => row.account_name === 'processor_fee_clearing').balance,0);
assert.ok(!h.db.LedgerEntry.some(row => row.ledger_account === 'platform_revenue'));
const count = h.db.LedgerEntry.length;
assert.equal((await h.send(h.settlement)).status,200);
assert.equal(h.db.LedgerEntry.length,count);
h.db.WalletTransaction[0].deposit_release_at = '2999-01-01T00:00:00Z';
assert.equal(await h.transitions.releaseDepositAvailability(h.base44,h.tx()),false);
h.db.WalletTransaction[0].deposit_release_at = '2026-01-01T00:00:00Z';
h.provider.check.status = 'processing';
await assert.rejects(h.transitions.releaseDepositAvailability(h.base44,h.tx()),/deposit_provider_verification_failed/);
assert.equal(h.db.Wallet[0].available_balance,0);
h.provider.check.status = 'processed';
h.setOccupied(true);
await assert.rejects(h.transitions.releaseDepositAvailability(h.base44,h.tx()),/deposit_transition_in_progress/);
h.setOccupied(false);
assert.equal(await h.transitions.releaseDepositAvailability(h.base44,h.tx()),true);
assert.equal(h.db.Wallet[0].available_balance,100);
assert.equal(h.db.Wallet[0].held_balance,0);
assert.equal(await h.transitions.releaseDepositAvailability(h.base44,h.tx()),false);
h.provider.check.status = 'failed';
await h.transitions.reverseSeamlessSettlement(h.base44,h.tx(),100,'provider-1','test_return');
assert.equal(h.db.Wallet[0].available_balance,0);
assert.equal(h.tx().status,'reversed');
assert.equal(h.tx().deposit_return_reconciliation_status,'awaiting_evidence');
const returns = { action:'recordReturn', transactionId:'tx-1', processingFeeRetained:'1.01',
  returnFee:'15.00', additionalCashDebit:'16.01', source:'seamless_statement',
  evidenceReference:'Statement 2026-01-09 return provider-1', confirmedAgainstSeamless:true };
assert.equal((await h.send({...returns,additionalCashDebit:'16.00'})).status,409);
assert.equal((await h.send(returns)).status,200);
assert.equal(h.tx().status,'reversed','fee entries cannot resurrect a returned deposit');
assert.equal(h.db.Wallet[0].total_deposited,0);
assert.equal(h.db.SystemLedgerAccount.find(row => row.account_name === 'processor_fee_expense').balance,-1.01);
assert.equal(h.db.SystemLedgerAccount.find(row => row.account_name === 'ach_return_fee_expense').balance,-15);
assert.equal(h.db.SystemLedgerAccount.find(row => row.account_name === 'settlement').balance,16.01);
const returnedCount = h.db.LedgerEntry.length;
assert.equal((await h.send(returns)).status,200);
assert.equal(h.db.LedgerEntry.length,returnedCount);
balanced(h.db);

// A crash after journal/balance writes must recover without another credit,
// release, return, or fee posting.
for (const phase of ['settlement','release','return']) {
  const s = await harness();
  if (phase === 'settlement') s.setFailure((name,fields) => name === 'WalletTransaction' && fields.deposit_hold_status === 'held');
  const first = await s.send(s.settlement);
  if (phase === 'settlement') {
    assert.equal(first.status,409);
    assert.equal(s.tx().status,'pending');
    assert.equal((await s.send(s.settlement)).status,200);
  } else assert.equal(first.status,200);
  if (phase === 'release') s.setFailure((name,fields) => name === 'WalletTransaction' && fields.deposit_hold_status === 'released');
  if (phase === 'release') await assert.rejects(s.transitions.releaseDepositAvailability(s.base44,s.tx()));
  await s.transitions.releaseDepositAvailability(s.base44,s.tx());
  assert.equal(s.db.Wallet[0].available_balance,100);
  if (phase === 'return') {
    s.setFailure((name,fields) => name === 'WalletTransaction' && fields.status === 'reversed');
    await assert.rejects(s.transitions.reverseSeamlessSettlement(s.base44,s.tx(),100,'provider-1','test_return'));
    await s.transitions.reverseSeamlessSettlement(s.base44,s.tx(),100,'provider-1','test_return');
    assert.equal(s.db.Wallet[0].available_balance,0);
    assert.equal(s.db.User[0].ach_return_balance_due,0);
  }
  balanced(s.db);
}
// Return after funds were spent: replay must preserve the original debt.
const d = await harness();
assert.equal((await d.send(d.settlement)).status,200);
await d.transitions.releaseDepositAvailability(d.base44,d.tx());
await d.ledger.postLedgerLegs(d.base44, {groupId:'spend',actor:'system',triggerEvent:'test_spend',updateTransactions:false,
  legs:[{ledgerAccount:'user_account',userId:'player',debit:100,credit:0,transactionType:'withdrawal'},
    {ledgerAccount:'settlement',debit:0,credit:100,transactionType:'withdrawal'}]});
d.setFailure((name,fields) => name === 'WalletTransaction' && fields.status === 'reversed');
await assert.rejects(d.transitions.reverseSeamlessSettlement(d.base44,d.tx(),100,'provider-1','test_return'));
assert.equal(d.db.User[0].ach_return_balance_due,100);
await d.transitions.reverseSeamlessSettlement(d.base44,d.tx(),100,'provider-1','test_return');
assert.equal(d.db.User[0].ach_return_balance_due,100);
balanced(d.db);

// Canonical postings, not a stale pending flag, determine how a later return
// is handled after a crash between wallet materialization and status update.
const interrupted = await harness();
interrupted.setFailure((name,fields) => name === 'WalletTransaction' && fields.deposit_hold_status === 'held');
assert.equal((await interrupted.send(interrupted.settlement)).status,409);
interrupted.provider.check.status = 'failed';
const recovered = await interrupted.transitions.recoverFeeDepositState(interrupted.base44,interrupted.tx());
assert.equal(ach.applyWebhookEvent(recovered,{status:'failed'}).action,'reverse');
await interrupted.transitions.reverseSeamlessSettlement(interrupted.base44,recovered,100,'provider-1','test_return');
assert.equal(interrupted.db.Wallet[0].held_balance,0);
assert.equal(interrupted.db.Wallet[0].available_balance,0);
balanced(interrupted.db);

const identity = await harness();
for (const patch of [{check_id:'wrong'}, {currency:'EUR'}, {label:'chessbet-deposit-other'}, {label:null}, {amount:null}]) {
  const original = clone(identity.provider.check);
  Object.assign(identity.provider.check,patch);
  assert.equal((await identity.send(identity.settlement)).status,409);
  assert.equal(identity.db.LedgerEntry.length,0);
  identity.provider.check = original;
}
identity.db.WalletTransaction[0].deposit_processing_fee = 0.5;
assert.equal((await identity.send(identity.settlement)).status,409);
assert.equal(identity.db.LedgerEntry.length,0);
const legacy = await harness();
for (const key of ['deposit_pricing_version','deposit_bank_debit','deposit_processing_fee','deposit_fee_accepted_at']) delete legacy.db.WalletTransaction[0][key];
assert.equal((await legacy.send(legacy.settlement)).status,409,'legacy deposits excluded from new review');

console.log('PASS: real handlers and ledger; amount mismatch, missing evidence, admin authorization, balanced gross/fee/net, clearing, duplicate/racing requests, return fees, and interrupted-write recovery.');

// v2 preserves the player's exact principal and records only evidenced surplus.
for(const actualFee of [1.01,1.11]) {
 const v2=await harness('same-day-ach-v2');
 v2.provider.check.amount=101.21;
 const payload={...v2.settlement,bankDebit:'101.21',processingFee:actualFee.toFixed(2),netReceived:(101.21-actualFee).toFixed(2)};
 assert.equal((await v2.send(payload)).status,200);
 assert.equal(v2.db.Wallet[0].held_balance,100);
 const retained=Math.round((1.21-actualFee)*100)/100;
 assert.equal(v2.db.SystemLedgerAccount.find(r=>r.account_name==='deposit_fee_revenue').balance,retained);
 assert.equal(v2.db.SystemLedgerAccount.find(r=>r.account_name==='settlement').balance,-(100+retained));
 const count=v2.db.LedgerEntry.length;
 assert.equal((await v2.send(payload)).status,200);
 assert.equal(v2.db.LedgerEntry.length,count);
 balanced(v2.db);
}
assert.equal(depositQuote(10,'same-day-ach-v1').bankDebit,10.55);
assert.equal(depositQuote(10,'same-day-ach-v2').bankDebit,10.75);
assert.equal(depositQuote(10,'same-day-ach-v3').bankDebit,11.16);

// v3 keeps the player's full principal and earmarks $0.50 of retained proceeds
// for the future standard same-day ACH payout instead of recognizing it as revenue.
for(const actualFee of [1.01,1.11]) {
 const v3=await harness('same-day-ach-v3');
 v3.provider.check.amount=101.61;
 const payload={...v3.settlement,bankDebit:'101.61',processingFee:actualFee.toFixed(2),netReceived:(101.61-actualFee).toFixed(2)};
 assert.equal((await v3.send(payload)).status,200);
 assert.equal(v3.db.Wallet[0].held_balance,100);
 assert.equal(v3.db.SystemLedgerAccount.find(r=>r.account_name==='processor_fee_clearing').balance,0.50);
 const expectedRevenue=Math.round((1.61-actualFee-0.50)*100)/100;
 const revenue=v3.db.SystemLedgerAccount.find(r=>r.account_name==='deposit_fee_revenue');
 assert.equal(revenue?.balance || 0,expectedRevenue);
 balanced(v3.db);
}
console.log('v3 passed: incoming costs plus future $0.50 standard payout are self-funded, principal unchanged, payout reserve is not revenue, and v1/v2 remain valid.');

// Lock the first live v3 settlement economics into the regression suite. The
// production statement showed $11.16 gross, $0.56 ACH deduction, and $10.60 net
// for $10.00 of player principal; $0.50 remains reserved for the future payout
// and $0.10 is deposit-fee revenue.
const observed = await harness('same-day-ach-v3', 10);
assert.deepEqual(depositQuote(10, 'same-day-ach-v3'), {
  version: 'same-day-ach-v3', walletAmount: 10, fee: 1.16, bankDebit: 11.16, payoutReserve: 0.50,
});
assert.deepEqual(pure.contractSettlementAmounts(observed.tx()), {
  bank_debit: 11.16, processing_fee: 0.56, net_received: 10.60,
});
await observed.transitions.postSeamlessSettlement(observed.base44, observed.tx(), 10, 'provider-1', 'observed_v3_fixture');
assert.equal(observed.db.DepositSettlementEvidence.length, 1);
assert.equal(observed.db.DepositSettlementEvidence[0].source, 'seamless_api_contract');
assert.equal(observed.db.Wallet[0].held_balance, 10);
assert.equal(observed.db.SystemLedgerAccount.find(row => row.account_name === 'processor_fee_clearing').balance, 0.50);
assert.equal(observed.db.SystemLedgerAccount.find(row => row.account_name === 'deposit_fee_revenue').balance, 0.10);
assert.equal(observed.db.SystemLedgerAccount.find(row => row.account_name === 'settlement').balance, -10.60);
balanced(observed.db);

// v2/v3 Processed lookups automatically persist contract-derived settlement
// evidence under the provider lock; replay cannot duplicate evidence or money.
const automatic = await harness('same-day-ach-v3');
automatic.provider.check.amount = 101.61;
assert.deepEqual(pure.contractSettlementAmounts(automatic.tx()), {
  bank_debit: 101.61, processing_fee: 1.01, net_received: 100.60,
});
await automatic.transitions.postSeamlessSettlement(automatic.base44, automatic.tx(), 100, 'provider-1', 'automatic_test');
assert.equal(automatic.db.DepositSettlementEvidence.length, 1);
assert.equal(automatic.db.DepositSettlementEvidence[0].source, 'seamless_api_contract');
assert.equal(automatic.db.DepositSettlementEvidence[0].processing_fee, 1.01);
assert.equal(automatic.db.DepositSettlementEvidence[0].net_received, 100.60);
assert.equal(automatic.db.Wallet[0].held_balance, 100);
const automaticLedgerCount = automatic.db.LedgerEntry.length;
await automatic.transitions.postSeamlessSettlement(automatic.base44, automatic.tx(), 100, 'provider-1', 'automatic_test_replay');
assert.equal(automatic.db.DepositSettlementEvidence.length, 1);
assert.equal(automatic.db.LedgerEntry.length, automaticLedgerCount);
balanced(automatic.db);

const automaticMismatch = await harness('same-day-ach-v3');
automaticMismatch.provider.check.amount = 101.60;
await assert.rejects(
  automaticMismatch.transitions.postSeamlessSettlement(automaticMismatch.base44, automaticMismatch.tx(), 100, 'provider-1', 'automatic_mismatch_test'),
  /deposit_reconciliation_required/
);
assert.equal(automaticMismatch.db.DepositSettlementEvidence.length, 0);
assert.equal(automaticMismatch.db.LedgerEntry.length, 0);
console.log('automatic v2/v3 settlement evidence passed: fresh provider identity and amount checks, immutable contract evidence, replay idempotency, and mismatch fail-closed behavior.');

// Reproduce an accepted ACH debit whose response never reached the submitter.
// Run the real webhook, scheduled recovery, ledger and release code offline.
async function lostResponse() {
  const h = await harness('same-day-ach-v3', 10, true);
  const { db, base44, provider, providerApi, atomic, transitions, reconciliation, eventModule } = h;
  const tx = db.WalletTransaction[0], check = provider.check;
  const when = new Date(Date.now()-3600000).toISOString();
  Object.assign(tx, {created_date:when, deposit_fee_accepted_at:when, direction:'credit', currency:'USD',
    idempotency_key:'original-request', integration_status:'uncertain', funding_source_id:'source', ach_authorization_id:'auth'});
  Object.assign(check, {direction:'incoming',currency:'USD'});
  Object.assign(db.IntegrationReference[0], {external_reference_id:check.label, internal_entity_id:tx.id,
    internal_entity_type:'wallet_transaction', reference_type:'payment', user_id:tx.user_id, idempotency_key:tx.idempotency_key});
  const tracker = {id:'tracker',wallet_transaction_id:tx.id,state:'manual_review',last_error_code:'missing_check_id'};
  db.SeamlessStatusReconciliation.push(tracker);
  base44.asServiceRole.entities.SeamlessStatusReconciliation.list = async () => clone(db.SeamlessStatusReconciliation);
  h.list = [clone(check)];
  h.calls = [];
  Object.assign(providerApi, {
    seamlessConfig:()=>({}), verifySeamlessWebhookAuth:value=>value==='test-only',
    seamlessRequest:async (method,path)=>{
      h.calls.push([method,path]);
      assert.equal(method,'GET');
      if(path.startsWith('/check?')) return {success:true,list:clone(h.list)};
      assert.equal(path,ach.buildCheckLookupPath('provider-1'));
      if(h.offline) throw Object.assign(Error('unavailable'),{status:503});
      return clone(provider);
    }
  });
  Object.assign(atomic, {acquireUserWalletLock:async()=>!h.locked,releaseUserWalletLock:async()=>{}});
  const recovery = (await loadBackend('base44/shared/depositReferenceRecovery.ts',{
    './seamlessAch.ts':providerApi,'./seamlessAtomicStore.ts':atomic,'./depositReconciliationPure.js':pure,
  })).exports;
  const deps = {
    'npm:@base44/sdk@0.8.38':{createClientFromRequest:()=>base44},
    '../../shared/seamlessAch.ts':providerApi,'../../shared/seamlessAtomicStore.ts':atomic,
    '../../shared/seamlessLedgerTransitions.ts':transitions,'../../shared/depositReconciliation.ts':reconciliation,
    '../../shared/integrationEvents.ts':eventModule,'../../shared/depositReferenceRecovery.ts':recovery,
  };
  const webhook = (await loadBackend('base44/functions/seamlessAchWebhook/entry.ts',deps)).handler;
  const sweep = (await loadBackend('base44/functions/reconcile-seamless-ach-statuses/entry.ts',deps)).handler;
  h.notify = (event_id,patch={},auth='test-only')=>webhook(new Request('https://offline.invalid',{
    method:'POST',headers:{authorization:auth},body:JSON.stringify({event:'transaction.status',event_id,
      check:{...h.list[0],...patch}})}));
  h.poll = ()=>sweep(new Request('https://offline.invalid',{method:'POST'}));
  h.tracker = tracker;
  return h;
}
function creditedOnce(h) {
  const {db}=h;
  assert.equal(db.IntegrationReference.length,2);
  assert.equal(db.DepositSettlementEvidence.length,1);
  assert.equal(db.Wallet[0].available_balance,10);
  assert.equal(db.Wallet[0].held_balance,0);
  assert.equal(db.Wallet[0].total_deposited,10);
  assert.equal(h.tx().deposit_withdrawal_status,'held');
  assert.equal(h.tx().deposit_release_at,timing.bankWithdrawalAt(h.tx().created_date));
  assert.equal(h.tx().status,'completed');
  assert.equal(h.tx().deposit_reconciliation_status,'matched');
  assert.equal(db.SystemLedgerAccount.find(r=>r.account_name==='settlement').balance,-10.60);
  assert.equal(db.SystemLedgerAccount.find(r=>r.account_name==='processor_fee_clearing').balance,0.50);
  assert.equal(db.SystemLedgerAccount.find(r=>r.account_name==='deposit_fee_revenue').balance,0.10);
  assert.ok(h.calls.every(([method])=>method==='GET'));
  balanced(db);
}
{
  const h=await lostResponse();
  assert.equal((await h.notify('event',{},'invalid')).status,401);
  assert.equal(h.calls.length,0);
  h.locked=true;
  assert.equal((await h.notify('event')).status,500);
  assert.equal(h.db.IntegrationReference.length,1);
  h.locked=false;
  assert.equal((await h.notify('event')).status,200);
  creditedOnce(h);
  const legs=h.db.LedgerEntry.length;
  for(const [id,status] of [['event','processed'],['copy','processed'],['late','pending']]){
    assert.equal((await h.notify(id,{status})).status,200);
    assert.equal(h.db.LedgerEntry.length,legs);
    assert.equal(h.tracker.state,'settled');
    assert.equal(h.tx().provider_last_status.toLowerCase(),'processed');
  }
  creditedOnce(h);
}
{
  const h=await lostResponse();
  h.provider.check.status='pending';
  assert.equal((await h.notify('early',{status:'pending'})).status,200);
  assert.equal(h.db.LedgerEntry.length,0);
  assert.equal(h.db.IntegrationReference.length,2);
  h.provider.check.status='processed';
  assert.equal((await h.poll()).status,200);
  creditedOnce(h);
}
{
  const h=await lostResponse();
  h.list={data:h.list,current_page:1,total:1};
  assert.equal((await h.poll()).status,200);
  creditedOnce(h);
  assert.equal((await h.poll()).status,200);
  creditedOnce(h);
}
for(const patch of [{label:'another'},{check_id:'different'},{amount:11.15},{direction:'outgoing'},{currency:'EUR'}]){
  const h=await lostResponse();
  Object.assign(h.provider.check,patch);
  assert.equal((await h.notify('bad')).status,500);
  assert.equal(h.db.IntegrationReference.length,1);
  assert.equal(h.db.LedgerEntry.length,0);
}
for(const scenario of ['duplicate','missing','partial','timeout','conflict','authorization','wrong-owner']){
  const h=await lostResponse();
  if(scenario==='duplicate')h.list.push({...h.list[0],check_id:'another'});
  if(scenario==='missing')h.list=[];
  if(scenario==='partial')h.list={data:h.list,total:3,current_page:1};
  if(scenario==='timeout')h.offline=true;
  if(scenario==='conflict')h.db.IntegrationReference.push({external_reference_id:'provider-1',wallet_transaction_id:'other'});
  if(scenario==='authorization')h.db.WalletTransaction[0].ach_authorization_id='';
  if(scenario==='wrong-owner')h.db.IntegrationReference[0].user_id='other';
  const before=h.db.IntegrationReference.length;
  assert.equal((await h.poll()).status,200);
  assert.equal(h.db.LedgerEntry.length,0,scenario);
  assert.equal(h.db.IntegrationReference.length,before,scenario);
  assert.equal(h.tracker.state,'retryable_error');
  assert.equal(h.db.OperationsFinding[0].priority,'critical');
  const count=h.calls.length;
  await h.poll();
  assert.equal(h.calls.length,count);
  if(scenario==='timeout'){
    h.offline=false;
    h.tracker.next_check_at='';
    await h.poll();
    creditedOnce(h);
    assert.equal(h.db.OperationsFinding[0].status,'resolved');
  }
}
console.log('Lost response recovery passed: webhook and scheduled repair, exact balances, locked submission, redelivery, no duplicate ACH, mismatches, outages and retry.');
