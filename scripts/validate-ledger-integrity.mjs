import assert from 'node:assert/strict';
import { auditLedgerSnapshot } from '../base44/shared/ledgerIntegrityPure.js';

const base = {
  entries: [
    { id: 'e1', ledger_group_id: 'g1', user_id: 'u1', ledger_account: 'user_account', debit_amount: 0, credit_amount: 100, resulting_available_balance: 100, resulting_held_balance: 0, resulting_total_balance: 100, created_date: '2026-01-01T00:00:00Z' },
    { id: 'e2', ledger_group_id: 'g1', ledger_account: 'settlement', debit_amount: 100, credit_amount: 0, resulting_total_balance: -100, created_date: '2026-01-01T00:00:00Z' },
  ],
  wallets: [{ user_id: 'u1', available_balance: 100, held_balance: 0, total_balance: 100 }],
  accounts: [{ account_name: 'settlement', balance: -100 }, { account_name: 'platform_revenue', balance: 0 }, { account_name: 'suspense', balance: 0 }],
  transactions: [{ id: 't1', status: 'completed', ledger_group_id: 'g1', idempotency_key: 'deposit:1' }],
  seamlessOperations: [],
};
const clean = auditLedgerSnapshot(base);
assert.equal(clean.unbalanced_groups.length, 0);
assert.equal(clean.projection_mismatches.length, 0);
assert.equal(clean.duplicate_operation_ids.length, 0);
assert.equal(clean.missing_source_transactions.length, 0);
assert.deepEqual(clean.negative_system_accounts, [], 'normal settlement contra balance is not a negative-account alert');
assert.equal(clean.requires_manual_review, false, 'a balanced baseline does not require manual review');
const negativeSuspense = auditLedgerSnapshot({
  ...base,
  accounts: [...base.accounts.filter((a) => a.account_name !== 'suspense'), { account_name: 'suspense', balance: -1 }],
});
assert.deepEqual(negativeSuspense.negative_system_accounts, ['suspense'], 'unexpected negative system balances still alert');

const feeDeposit = auditLedgerSnapshot({
  ...base,
  entries: [
    ...base.entries,
    { id: 'e3', ledger_group_id: 'g2', ledger_account: 'settlement', debit_amount: 1.35, credit_amount: 0 },
    { id: 'e4', ledger_group_id: 'g2', ledger_account: 'processor_fee_clearing', debit_amount: 0, credit_amount: 1.15 },
    { id: 'e5', ledger_group_id: 'g2', ledger_account: 'deposit_fee_revenue', debit_amount: 0, credit_amount: 0.20 },
  ],
  accounts: [
    ...base.accounts,
    { account_name: 'processor_fee_clearing', balance: 1.15 },
    { account_name: 'deposit_fee_revenue', balance: 0.20 },
  ],
});
assert.equal(feeDeposit.aggregate_diff, 0, 'evidenced deposit fees are included in the aggregate invariant');
assert.equal(feeDeposit.balanced, true, 'balanced fee posting does not raise a false ledger alarm');

const openChallenge = auditLedgerSnapshot({
  ...base,
  entries: [
    ...base.entries,
    { id: 'e3', ledger_group_id: 'g2', ledger_account: 'user_account', user_id: 'u1', debit_amount: 5, credit_amount: 0 },
    { id: 'e4', ledger_group_id: 'g2', ledger_account: 'contest_clearing', debit_amount: 0, credit_amount: 5 },
    { id: 'e5', ledger_group_id: 'g2', ledger_account: 'user_account', user_id: 'u1', debit_amount: 1, credit_amount: 0, resulting_available_balance: 94, resulting_held_balance: 6, resulting_total_balance: 100, created_date: '2026-01-02T00:00:00Z' },
    { id: 'e6', ledger_group_id: 'g2', ledger_account: 'suspense', debit_amount: 0, credit_amount: 1 },
  ],
  wallets: [{ user_id: 'u1', available_balance: 94, held_balance: 6, total_balance: 100 }],
  accounts: [
    ...base.accounts.filter((account) => account.account_name !== 'suspense'),
    { account_name: 'contest_clearing', balance: 5 },
    { account_name: 'suspense', balance: 1 },
  ],
});
assert.equal(openChallenge.aggregate_diff, 0, 'held challenge fees are counted once');
assert.equal(openChallenge.requires_manual_review, false, 'an open challenge does not raise a false ledger alarm');

const unbalanced = auditLedgerSnapshot({ ...base, entries: base.entries.slice(0, 1) });
assert.equal(unbalanced.unbalanced_groups.length, 1, 'unbalanced group is detected');

const drift = auditLedgerSnapshot({ ...base, wallets: [{ ...base.wallets[0], available_balance: 87, total_balance: 87 }] });
assert.equal(drift.projection_mismatches.length, 1, 'stored wallet projection drift is detected');

const duplicate = auditLedgerSnapshot({ ...base, transactions: [...base.transactions, { id: 't2', status: 'completed', ledger_group_id: 'g1', idempotency_key: 'deposit:1' }] });
assert.equal(duplicate.duplicate_operation_ids.length, 1, 'duplicate completed logical operation is detected');

const missing = auditLedgerSnapshot({ ...base, transactions: [{ id: 't3', status: 'completed', ledger_group_id: 'missing', idempotency_key: 'missing:1' }] });
assert.deepEqual(missing.missing_source_transactions, ['t3'], 'completed transaction without ledger evidence is detected');

const seamless = auditLedgerSnapshot({ ...base, seamlessOperations: [{ id: 's1', operation_type: 'withdrawal', status: 'uncertain', wallet_transaction_id: 't1' }] });
assert.equal(seamless.incomplete_seamless_operations.length, 1, 'incomplete Seamless operation is reported');

console.log('Ledger integrity validation passed.');
// Available merchant cash excludes restricted reserve and incoming payments.
// Bank funding is never revenue or a player balance.
const merchantCase = {
  wallets:[{user_id:'owner',available_balance:34,held_balance:6,total_balance:40}],
  accounts:Object.entries({settlement:-48.40,processor_fee_clearing:2.60,deposit_fee_revenue:0.60,
    platform_revenue:6,seamless_rolling_reserve:-3.45,merchant_bank_funding:2.65})
    .map(([account_name,balance])=>({account_name,balance})),
  entries:[
    ['opening','settlement',49.75,0],['opening','user_account',0,40],['opening','platform_revenue',0,6],
    ['opening','processor_fee_clearing',0,3.15],['opening','deposit_fee_revenue',0,0.60],
    ['cash','processor_fee_clearing',0.55,0],['cash','settlement',0,0.55],
    ['cash','seamless_rolling_reserve',3.45,0],['cash','settlement',0,1],
    ['cash','merchant_bank_funding',0,2.45],['cash','merchant_bank_funding',0,0.20],['cash','settlement',0.20,0],
  ].map(([ledger_group_id,ledger_account,debit_amount,credit_amount],i)=>({id:String(i),ledger_group_id,ledger_account,debit_amount,credit_amount})),
};
const merchantAudit=auditLedgerSnapshot(merchantCase);
assert.equal(merchantAudit.balanced,true);
assert.equal(merchantAudit.requires_manual_review,false);
assert.equal(merchantAudit.aggregate_diff,0);
const wrong=structuredClone(merchantCase);
wrong.accounts.find(a=>a.account_name==='seamless_rolling_reserve').balance=-3.44;
assert.equal(auditLedgerSnapshot(wrong).requires_manual_review,true);
assert.equal(auditLedgerSnapshot(wrong).balanced,false);
assert.deepEqual(auditLedgerSnapshot(wrong).merchant_account_errors,['seamless_rolling_reserve']);
console.log('Merchant reserve, bank funding and one-cent drift checks passed.');
