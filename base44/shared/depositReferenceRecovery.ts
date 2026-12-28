// Recovery only reads provider data. It cannot initiate a debit or post a credit.
// Both callers hold the per-check webhook lease before binding an ID. The wallet
// lock serializes the insert with the original submitter and other candidate IDs.
import { buildCheckLookupPath, seamlessRequest, SEAMLESS_PROVIDER_KEY } from './seamlessAch.ts';
import { acquireUserWalletLock, releaseUserWalletLock } from './seamlessAtomicStore.ts';
import { verifyProviderDeposit, moneyCents } from './depositReconciliationPure.js';

export function recoverableDeposit(tx) {
  return tx?.type === 'deposit' && tx.status === 'pending' && tx.launch_epoch === 2 &&
    ['uncertain', 'submitting', 'submitted'].includes(tx.integration_status) &&
    ['same-day-ach-v2', 'same-day-ach-v3'].includes(tx.deposit_pricing_version);
}

function checkId(value) {
  if (typeof value !== 'string' || !/^[a-zA-Z0-9_-]{1,255}$/.test(value) || value.startsWith('chessbet-')) {
    throw new Error('deposit_invalid_check_id');
  }
  return value;
}

function validateHint(tx, payment) {
  if (payment?.label !== 'chessbet-deposit-' + tx.id ||
      moneyCents(payment.amount) !== moneyCents(tx.deposit_bank_debit) ||
      (payment.currency != null && payment.currency !== 'USD') ||
      (payment.direction != null && payment.direction !== 'incoming')) {
    throw new Error('deposit_payment_mismatch');
  }
  return checkId(payment.check_id);
}

// No webhook at all: inspect only the original submission window, never match
// by amount, email, date or name. Reject truncated or conflicting result sets.
export async function discoverDeposit(tx) {
  if (!recoverableDeposit(tx)) throw new Error('deposit_not_recoverable');
  const start = Date.parse(tx.deposit_fee_accepted_at);
  const date = offset => new Date(start + offset * 86400000).toISOString().slice(0, 10);
  const query = '&date_start=' + date(-1) + '&date_end=' + date(2);
  let found = null, seen = 0, total = null;
  for (let page = 1; page <= 5; page++) {
    const data = await seamlessRequest('GET', '/check?limit=100&page=' + page + query);
    const list = data?.list, rows = Array.isArray(list) ? list : list?.data;
    if (data?.success !== true || !Array.isArray(rows) || rows.length > 100) break;
    if (!Array.isArray(list)) {
      if (list.current_page != null && Number(list.current_page) !== page) break;
      if (list.total == null || !Number.isSafeInteger(Number(list.total))) break;
      if (total !== null && total !== Number(list.total)) break;
      total = Number(list.total);
    }
    seen += rows.length;
    for (const row of rows) {
      if (row?.label !== 'chessbet-deposit-' + tx.id) continue;
      if (found) throw new Error('deposit_multiple_payments');
      validateHint(tx, row);
      found = row;
    }
    if (Array.isArray(list) ? rows.length < 100 : seen === total) {
      if (!found) throw new Error('deposit_payment_not_indexed');
      return found;
    }
    if (!rows.length || (total !== null && seen > total)) break;
  }
  throw new Error('deposit_payment_list_incomplete');
}

export async function bindDepositReference(base44, tx, hint, source) {
  const id = validateHint(tx, hint);
  if (!recoverableDeposit(tx) || !tx.user_id || !tx.idempotency_key || tx.currency !== 'USD' ||
      tx.direction !== 'credit' || !tx.ach_authorization_id || !tx.funding_source_id) {
    throw new Error('deposit_missing_authorization');
  }
  const data = await seamlessRequest('GET', buildCheckLookupPath(id));
  const { status } = verifyProviderDeposit(tx, id, data, false);
  const check = data?.check || data?.data?.check;
  if (!status || (check.direction ?? hint.direction) !== 'incoming') throw new Error('deposit_payment_mismatch');
  const owner = crypto.randomUUID();
  if (!await acquireUserWalletLock(tx.user_id, owner)) throw new Error('deposit_submission_busy');
  try {
    const db = base44.asServiceRole.entities;
    const [fresh, local, remote] = await Promise.all([
      db.WalletTransaction.get(tx.id),
      db.IntegrationReference.filter({wallet_transaction_id:tx.id, provider_key:SEAMLESS_PROVIDER_KEY}, '-effective_at', 3),
      db.IntegrationReference.filter({external_reference_id:id}, '-effective_at', 2),
    ]);
    if (!recoverableDeposit(fresh) || ['user_id','idempotency_key','amount','deposit_bank_debit',
        'deposit_pricing_version','ach_authorization_id','funding_source_id','currency','direction']
        .some(k => tx[k] !== fresh[k])) throw new Error('deposit_changed');
    verifyProviderDeposit(fresh, id, data, false);
    const label = 'chessbet-deposit-' + tx.id;
    const belongs = row => row.provider_key === SEAMLESS_PROVIDER_KEY && row.reference_type === 'payment' &&
      row.internal_entity_type === 'wallet_transaction' && row.internal_entity_id === tx.id &&
      row.wallet_transaction_id === tx.id && row.user_id === tx.user_id && row.idempotency_key === tx.idempotency_key;
    const anchors = local.filter(r => r.external_reference_id === label);
    if (anchors.length !== 1 || !belongs(anchors[0]) || remote.length > 1 ||
        remote.some(r => !belongs(r)) || local.length !== 1 + remote.length ||
        (remote.length && !local.some(r => r.id === remote[0].id && r.external_reference_id === id))) {
      throw new Error('deposit_reference_conflict');
    }
    if (!remote.length) {
      await db.IntegrationReference.create({
        provider_key:SEAMLESS_PROVIDER_KEY, reference_type:'payment', external_reference_id:id,
        internal_entity_type:'wallet_transaction', internal_entity_id:tx.id, wallet_transaction_id:tx.id,
        user_id:tx.user_id, correlation_id:tx.id, idempotency_key:tx.idempotency_key,
        status:'submitted', effective_at:new Date().toISOString(),
        metadata_json:JSON.stringify({provider:SEAMLESS_PROVIDER_KEY, direction:'deposit', label,
          amount:tx.amount, bank_debit:tx.deposit_bank_debit, processing_fee:tx.deposit_processing_fee,
          pricing_version:tx.deposit_pricing_version, recovered_from:source, verified_status:status}),
      });
    }
    return status;
  } finally {
    await releaseUserWalletLock(tx.user_id, owner);
  }
}
