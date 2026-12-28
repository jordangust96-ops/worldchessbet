// Pure, side-effect-free ledger audit. It detects evidence problems but never
// changes money. Base44's admin function supplies the entity snapshots.
const round = (value) => Math.round(Number(value || 0) * 100) / 100;
const sameMoney = (a, b) => Math.abs(round(a) - round(b)) < 0.01;

export function calculateSettlementInvariant(wallets, accounts, settlementEntries) {
  const balance = (name) => Number(accounts.find((account) => account.account_name === name)?.balance || 0);
  const userTotal = wallets.reduce((sum, wallet) =>
    sum + Number(wallet.available_balance || 0) + Number(wallet.held_balance || 0), 0);
  const revenue = balance('platform_revenue');
  const suspense = balance('suspense');
  const processorFeeClearing = balance('processor_fee_clearing');
  const depositFeeRevenue = balance('deposit_fee_revenue');
  // Merchant cash introduced from the operating bank is not revenue. The
  // processor's rolling reserve is a separate debit-normal asset, unavailable
  // for player withdrawals until the processor actually releases it.
  const merchantFunding = balance('merchant_bank_funding');
  const rollingReserve = round(-balance('seamless_rolling_reserve'));
  // Pending contest fees in suspense are already in player held balances.
  // Count only the fee accounts that represent proceeds outside player wallets.
  const lhs = round(userTotal + revenue + processorFeeClearing + depositFeeRevenue + merchantFunding - rollingReserve);
  const deposits = settlementEntries.reduce((sum, entry) => sum + Number(entry.debit_amount || 0), 0);
  const withdrawals = settlementEntries.reduce((sum, entry) => sum + Number(entry.credit_amount || 0), 0);
  const rhs = round(deposits - withdrawals);
  const diff = round(lhs - rhs);
  return { userTotal, revenue, suspense, processorFeeClearing, depositFeeRevenue, merchantFunding, rollingReserve, deposits, withdrawals,
    lhs, rhs, diff, balanced: Math.abs(diff) < 0.01 };
}

export function auditLedgerSnapshot({ entries = [], wallets = [], accounts = [], transactions = [], seamlessOperations = [] }) {
  const groups = new Map();
  const userEntries = new Map();
  for (const entry of entries) {
    const groupId = entry.ledger_group_id || `ungrouped:${entry.id}`;
    const group = groups.get(groupId) || { id: groupId, debits: 0, credits: 0, entries: [] };
    group.debits += Number(entry.debit_amount || 0);
    group.credits += Number(entry.credit_amount || 0);
    group.entries.push(entry);
    groups.set(groupId, group);
    if (entry.user_id) {
      const rows = userEntries.get(entry.user_id) || [];
      rows.push(entry);
      userEntries.set(entry.user_id, rows);
    }
  }

  const unbalanced_groups = [...groups.values()]
    .filter((group) => !sameMoney(group.debits, group.credits))
    .map((group) => ({ ledger_group_id: group.id, debits: round(group.debits), credits: round(group.credits) }));

  const walletByUser = new Map(wallets.map((wallet) => [wallet.user_id, wallet]));
  const missing_wallet_projections = [...userEntries.keys()].filter((userId) => !walletByUser.has(userId));
  const negative_wallets = wallets.filter((wallet) =>
    Number(wallet.available_balance || 0) < -0.001 ||
    Number(wallet.held_balance || 0) < -0.001 ||
    Number(wallet.total_balance || 0) < -0.001
  ).map((wallet) => wallet.user_id);

  const projection_mismatches = [];
  for (const [userId, rows] of userEntries) {
    const wallet = walletByUser.get(userId);
    const last = [...rows].sort((a, b) =>
      String(a.created_date || '').localeCompare(String(b.created_date || '')) ||
      String(a.id || '').localeCompare(String(b.id || ''))
    ).at(-1);
    if (!wallet || !last || last.resulting_available_balance == null || last.resulting_held_balance == null) continue;
    if (
      !sameMoney(wallet.available_balance, last.resulting_available_balance) ||
      !sameMoney(wallet.held_balance, last.resulting_held_balance) ||
      !sameMoney(wallet.total_balance, last.resulting_total_balance)
    ) {
      projection_mismatches.push({
        user_id: userId,
        wallet: { available: round(wallet.available_balance), held: round(wallet.held_balance), total: round(wallet.total_balance) },
        last_ledger: { available: round(last.resulting_available_balance), held: round(last.resulting_held_balance), total: round(last.resulting_total_balance) },
      });
    }
  }

  // Settlement is a contra account: incoming cash is recorded as a debit,
  // so its normal posted balance is negative in the account projection.
  const negative_system_accounts = accounts.filter((account) =>
    !['settlement', 'seamless_rolling_reserve'].includes(account.account_name) && Number(account.balance || 0) < -0.001
  ).map((account) => account.account_name);
  const reserve = accounts.find(a => a.account_name === 'seamless_rolling_reserve');
  const reserveNet = round(entries.filter(e => e.ledger_account === 'seamless_rolling_reserve')
    .reduce((sum,e) => sum + Number(e.credit_amount || 0) - Number(e.debit_amount || 0), 0));
  const merchantNet = round(entries.filter(e => e.ledger_account === 'merchant_bank_funding')
    .reduce((sum,e) => sum + Number(e.credit_amount || 0) - Number(e.debit_amount || 0), 0));
  const merchant = accounts.find(a => a.account_name === 'merchant_bank_funding');
  const merchant_account_errors = [];
  if (reserveNet > 0 || round(reserve?.balance) !== reserveNet) merchant_account_errors.push('seamless_rolling_reserve');
  if (round(merchant?.balance) !== merchantNet) merchant_account_errors.push('merchant_bank_funding');
  const missing_source_transactions = transactions
    .filter((transaction) => transaction.status === 'completed' && (!transaction.ledger_group_id || !groups.has(transaction.ledger_group_id)))
    .map((transaction) => transaction.id);

  const duplicate_operation_ids = [];
  const operationBuckets = new Map();
  for (const transaction of transactions) {
    if (!transaction.idempotency_key) continue;
    const bucket = operationBuckets.get(transaction.idempotency_key) || [];
    bucket.push(transaction);
    operationBuckets.set(transaction.idempotency_key, bucket);
  }
  for (const [idempotency_key, rows] of operationBuckets) {
    const completed = rows.filter((row) => row.status === 'completed');
    if (completed.length > 1) duplicate_operation_ids.push({ idempotency_key, transaction_ids: completed.map((row) => row.id) });
  }

  const incomplete_seamless_operations = seamlessOperations
    .filter((operation) => ['reserved', 'submitting', 'uncertain', 'processing', 'retryable'].includes(operation.status))
    .map((operation) => ({ id: operation.id, operation_type: operation.operation_type, wallet_transaction_id: operation.wallet_transaction_id || '', status: operation.status }));

  const settlementEntries = entries.filter((entry) => entry.ledger_account === 'settlement');
  const { diff: aggregate_diff } = calculateSettlementInvariant(wallets, accounts, settlementEntries);

  return {
    checked: { entries: entries.length, wallets: wallets.length, accounts: accounts.length, transactions: transactions.length },
    unbalanced_groups, missing_wallet_projections, negative_wallets, negative_system_accounts,
    projection_mismatches, duplicate_operation_ids, missing_source_transactions, incomplete_seamless_operations,
    merchant_account_errors, aggregate_diff, balanced: unbalanced_groups.length === 0 && !merchant_account_errors.length && Math.abs(aggregate_diff) < 0.01,
    requires_manual_review: [
      ...merchant_account_errors, ...unbalanced_groups, ...missing_wallet_projections, ...negative_wallets, ...negative_system_accounts,
      ...projection_mismatches, ...duplicate_operation_ids, ...missing_source_transactions, ...incomplete_seamless_operations,
    ].length > 0 || Math.abs(aggregate_diff) >= 0.01,
  };
}