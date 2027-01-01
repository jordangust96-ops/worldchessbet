// A business withdrawal decision uses whole cents and requires current evidence.
export const WITHDRAWAL_REVIEW_MAX_AGE_MS = 2 * 60 * 60 * 1000;
export const WITHDRAWAL_REVIEW_EVENT = 'financial.business_withdrawal_review';

export function withdrawalReviewCents(value) {
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (!/^\d{1,9}(?:\.\d{1,2})?$/.test(String(value))) return null;
  return Math.round(Number(value) * 100);
}

// Bind the review to the underlying ledger values; a changed balance invalidates it.
export function ledgerEconomicsSignature(ledger) {
  return JSON.stringify(['userTotal', 'rhs', 'rollingReserve', 'processorFeeClearing', 'revenue', 'depositFeeRevenue', 'merchantFunding'].map(key => Number.isFinite(ledger?.[key]) ? Math.round(ledger[key] * 100) : null));
}

export function businessWithdrawalOverview({ snapshot, review, checkedAt, ledger, issues }) {
  const providerCash = withdrawalReviewCents(snapshot?.available_balance);
  const liability = Number.isFinite(ledger?.userTotal) ? Math.round(ledger.userTotal * 100) : null;
  const journalCash = withdrawalReviewCents(ledger?.rhs);
  const reserve = withdrawalReviewCents(ledger?.rollingReserve);
  const reviewCash = withdrawalReviewCents(review?.available_cash);
  const observedReserve = withdrawalReviewCents(review?.rolling_reserve);
  const pendingOutgoing = withdrawalReviewCents(review?.pending_outgoing);
  const buffer = withdrawalReviewCents(review?.operating_buffer);
  const fee = withdrawalReviewCents(review?.transfer_fee);
  const clearing = withdrawalReviewCents(ledger?.processorFeeClearing);
  const platformRevenue = withdrawalReviewCents(ledger?.revenue);
  const depositFeeRevenue = withdrawalReviewCents(ledger?.depositFeeRevenue);
  const uncoveredCosts = withdrawalReviewCents(review?.uncovered_payment_costs);
  const distributable = withdrawalReviewCents(review?.net_distributable_earnings);
  const grossRevenue = platformRevenue != null && depositFeeRevenue != null ? platformRevenue + depositFeeRevenue : null;
  const fresh = (date) => {
    const age = Date.parse(checkedAt) - Date.parse(date);
    return age >= 0 && age <= WITHDRAWAL_REVIEW_MAX_AGE_MS;
  };
  const blockers = [...issues];

  if (providerCash == null || !fresh(snapshot?.as_of)) {
    blockers.push('The latest Seamless cash check is missing or older than two hours.');
  } else if (journalCash == null || providerCash !== journalCash) {
    blockers.push('Seamless available cash differs from the settlement journal.');
  }

  if (liability == null || liability < 0) blockers.push('Player wallet liabilities could not be verified.');

  if (providerCash != null && liability != null && providerCash < liability) {
    blockers.push('Seamless available cash is below player wallet liabilities.');
  }

  if (!review || !fresh(review.checked_at)) {
    blockers.push('Record a current Seamless balance review and confirm the fees and operating buffer.');
  } else {
    if (reviewCash == null || reviewCash !== journalCash || reviewCash !== providerCash) {
      blockers.push('The reviewed available cash differs from the hourly balance or settlement journal.');
    }
    if (observedReserve == null || observedReserve !== reserve) {
      blockers.push('The reviewed Seamless rolling reserve differs from the ledger.');
    }
    if (pendingOutgoing == null || pendingOutgoing > 0) {
      blockers.push('Confirm that Seamless has no unresolved outgoing payments or refunds.');
    }
    if (buffer == null || fee == null) blockers.push('Confirm the operating buffer and transfer fee.');
    if (review.economics_review_version !== 1 || review.billing_reconciled !== true || uncoveredCosts == null || distributable == null) {
      blockers.push('Reconcile separately billed Seamless costs and confirm net distributable earnings before withdrawing.');
    }
    if (review.ledger_signature !== ledgerEconomicsSignature(ledger)) {
      blockers.push('Ledger obligations changed since the funds review; record a new review.');
    }
  }
  if (clearing == null || grossRevenue == null) {
    blockers.push('Payment-fee clearing or earned revenue could not be verified.');
  }

  const safeAmount = blockers.length === 0 && providerCash != null && liability != null
    ? Math.max(0, Math.min(providerCash - liability - clearing - uncoveredCosts - buffer - fee, distributable - fee, grossRevenue - fee)) / 100
    : null;

  return {
    available_cash: providerCash == null ? null : providerCash / 100,
    pending_cash: withdrawalReviewCents(snapshot?.pending_balance) == null ? null : withdrawalReviewCents(snapshot.pending_balance) / 100,
    player_liability: liability == null ? null : liability / 100,
    coverage_margin: providerCash == null || liability == null ? null : (providerCash - liability) / 100,
    ledger_reserve: reserve == null ? null : reserve / 100,
    processor_fee_clearing: clearing == null ? null : clearing / 100,
    gross_platform_revenue: platformRevenue == null ? null : platformRevenue / 100,
    deposit_fee_revenue: depositFeeRevenue == null ? null : depositFeeRevenue / 100,
    merchant_bank_funding: ledger?.merchantFunding ?? null,
    safe_amount: safeAmount,
    checked_at: snapshot?.as_of || null,
    valid_until: safeAmount == null ? null : new Date(
      Math.min(Date.parse(snapshot.as_of), Date.parse(review.checked_at)) + WITHDRAWAL_REVIEW_MAX_AGE_MS
    ).toISOString(),
    review: review || null,
    blockers,
  };
}
