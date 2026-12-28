import assert from 'node:assert/strict';
import { depositQuote } from '../base44/shared/depositPricing.js';
import { buildDepositBody } from '../base44/shared/seamlessAchPure.js';
import { loadBackend } from './helpers/load-backend.mjs';

for (let cents = 1000; cents <= 109340; cents++) {
  const q = depositQuote(cents / 100);
  assert.ok(q);
  const gross = Math.round(q.bankDebit * 100);
  const fee = Math.round(gross * 0.005 + 110);
  assert.equal(gross - fee, cents, 'exact net wallet credit at every supported cent');
}
assert.equal(depositQuote(10).bankDebit, 11.16);
assert.equal(depositQuote(100).bankDebit, 101.61);
assert.equal(depositQuote(1093.40).bankDebit, 1100);
for (const invalid of [0, 9.99, 1093.41, 10000, NaN, Infinity, 10.001]) assert.equal(depositQuote(invalid), null);

let operation = null, pending = null, calls = 0, submittedBody;
const user = { id: 'user-test', withdrawal_hold: false };
const bank = { source_id: 'bank-test', is_primary: true };
const api = { auth: { me: async () => user }, asServiceRole: { entities: {
  User: { get: async () => user },
  SeamlessBankAccount: { filter: async () => [bank] },
  SeamlessPaymentProfile: { filter: async () => [{provider_user_id:'provider-test'}] },
  WalletTransaction: {
    filter: async () => pending ? [pending] : [],
    create: async data => (pending = {id:'tx-test',created_date:new Date().toISOString(),...data}),
    get: async () => pending,
    update: async (id,data) => Object.assign(pending,data),
  },
  IntegrationReference: { filter: async () => [], create: async data => data },
}}};
const dependencies = {
  'npm:@base44/sdk@0.8.38': { createClientFromRequest: () => api },
  '../../shared/depositPricing.js': { depositQuote },
  '../../shared/seamlessFundingConfig.ts': { seamlessDepositsEnabled: () => true },
  '../../shared/complianceEvidence.ts': { extendComplianceEvidenceRetention: async () => ({authorization_id:'auth-test'}) },
  '../../shared/walletOnboardingLocation.ts': { walletOnboardingLocation: async () => ({allowed:true}) },
  '../../shared/identityEligibility.js': { hasVerifiedIdentity: async () => true },
  '../../shared/legalName.ts': { legalNameFromUser: () => ({fullName:'Test User'}) },
  '../../shared/seamlessAch.ts': {
    seamlessConfig: () => {}, seamlessBaseUrl: () => 'https://example.test',
    buildDepositBody, PATH_ACH_DEBIT:'/ach-debit', SEAMLESS_PROVIDER_KEY:'seamless',
    seamlessRequest: async (method,path,body) => { calls++; submittedBody = body; return {check_id:'check-test'}; },
    userSafeTransferFailureReason: () => 'Declined',
  },
  '../../shared/integrationEvents.ts': { recordIntegrationEvent: async () => {} },
  '../../shared/seamlessAtomicStore.ts': {
    acquireUserWalletLock: async () => true, releaseUserWalletLock: async () => {},
    claimDepositOperation: async (u,k,a) => operation ||= {amount:a,state:'new'},
    saveDepositOperation: async (u,k,data) => (operation=data),
  },
};
const { handler } = await loadBackend('base44/functions/submitSeamlessDeposit/entry.ts', dependencies);
const q = depositQuote(100);
const payload = {amount:100,idempotencyKey:'deposit-test-key-0001',bankSourceId:bank.source_id,depositPricingVersion:q.version,authorizedBankDebit:q.bankDebit};
const send = data => handler(new Request('https://example.test',{method:'POST',body:JSON.stringify(data)}));
assert.equal((await send({...payload,authorizedBankDebit:100})).status,409);
assert.equal(calls,0);
assert.equal((await send({...payload,depositPricingVersion:undefined})).status,409);
assert.equal(calls,0);
assert.equal((await send(payload)).status,200);
assert.equal(Number(submittedBody.amount),101.61);
assert.equal(submittedBody.sender,'provider-test');
assert.equal(pending.amount,100);
assert.equal(pending.deposit_processing_fee,1.61);
assert.equal(pending.deposit_bank_debit,101.61);
assert.equal(pending.status,'pending');
assert.equal((await send(payload)).status,200);
assert.equal(calls,1,'retries must not create a second debit');

// Settlement, fee journals, release, and returns execute the real ledger in validate-deposit-reconciliation.mjs.
console.log('PASS: 108,341 cent values, self-funding quote, authorized bank debit, fee consent/tampering, and retry deduplication.');

// An expired operation cache must not send the same authorized debit again.
operation=null;
assert.equal((await send(payload)).status,202);
assert.equal(calls,1);
for(const [outcome,expected] of [
  [{data:{check:{check_id:'nested-check'}},id:'envelope'},200],
  [{id:'envelope'},202],
  [{check_id:'left',check:{check_id:'right'}},202],
  [{success:false,check_id:'not-accepted'},202],
  [408,202],[409,202],[429,202],[503,202],['database-failure',202],
]){
  pending=null; operation=null;
  const before=calls;
  let binding='';
  api.asServiceRole.entities.IntegrationReference.create=async row=>{
    if(!row.external_reference_id.startsWith('chessbet-')){
      if(outcome==='database-failure')throw Error('simulated write timeout');
      binding=row.external_reference_id;
    }
    return row;
  };
  dependencies['../../shared/seamlessAch.ts'].seamlessRequest=async()=>{
    calls++;
    if(typeof outcome==='number')throw Object.assign(Error('provider unavailable'),{status:outcome});
    return outcome==='database-failure'?{check_id:'accepted'}:outcome;
  };
  assert.equal((await send(payload)).status,expected);
  if(expected===200)assert.equal(binding,'nested-check');
  else assert.equal(binding,'');
  await send(payload);
  operation=null;
  await send(payload);
  assert.equal(calls,before+1,'post-dispatch retry must never send a second debit');
}
console.log('Deposit submission recovery passed: cache expiration, nested and ambiguous replies, timeouts and failed ID persistence.');
