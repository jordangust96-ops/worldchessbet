import GameReviewPanel from "@/components/disputes/GameReviewPanel";
import React, { useState, useEffect, useCallback } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, ChevronDown, Loader2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import DisputeCaseTimeline from "@/components/disputes/DisputeCaseTimeline";
import DisputeCaseActions from "@/components/disputes/DisputeCaseActions";
import FinancialResolutionPanel from "@/components/disputes/FinancialResolutionPanel";
import PlayerWalletCard from "@/components/disputes/PlayerWalletCard";
import LedgerEntriesPanel from "@/components/disputes/LedgerEntriesPanel";
import MatchReplay from "@/components/disputes/MatchReplay";
import SystemFindingsPanel from "@/components/disputes/SystemFindingsPanel";
import RelatedUserHistoryPanel from "@/components/disputes/RelatedUserHistoryPanel";
import CaseReviewStatus from "@/components/disputes/CaseReviewStatus";
import { buildSystemFindings } from "@/lib/disputeFindings";
import { CASE_STATUS_LABELS } from "@/lib/reportCategories";

function Card({ title, description = "", id = "", children }) {
  return (
    <section id={id} className="rounded-2xl bg-white/[0.03] border border-white/5 p-4 mb-4">
      <div className="mb-3">
        <h2 className="text-xs font-semibold text-white/70 uppercase tracking-wider">{title}</h2>
        {description && <p className="mt-1 text-[11px] leading-4 text-white/35">{description}</p>}
      </div>
      {children}
    </section>
  );
}

function ExpandableCard({ title, summary, children, defaultOpen = false }) {
  return (
    <details open={defaultOpen} className="group rounded-2xl bg-white/[0.03] border border-white/5 mb-4">
      <summary className="list-none cursor-pointer p-4 flex items-center justify-between gap-3">
        <div>
          <h2 className="text-xs font-semibold text-white/65 uppercase tracking-wider">{title}</h2>
          {summary && <p className="mt-1 text-[11px] text-white/30">{summary}</p>}
        </div>
        <ChevronDown size={16} className="shrink-0 text-white/30 transition-transform group-open:rotate-180" />
      </summary>
      <div className="border-t border-white/5 p-4">{children}</div>
    </details>
  );
}

export default function AdminDisputeCase() {
  const { caseId } = useParams();
  const [admin, setAdmin] = useState(null);
  const [isAdmin, setIsAdmin] = useState(false);
  const [loading, setLoading] = useState(true);
  const [disputeCase, setDisputeCase] = useState(null);
  const [notes, setNotes] = useState([]);
  const [priorReports, setPriorReports] = useState([]);
  const [financials, setFinancials] = useState(null);
  const [decisionGuidance, setDecisionGuidance] = useState(null);
  const [loadError, setLoadError] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setLoadError(false);
    try {
      const me = await base44.auth.me();
      if (me?.role !== "admin") {
        setLoading(false);
        return;
      }
      setAdmin(me);
      setIsAdmin(true);

      const [caseRecord, caseNotes] = await Promise.all([
        base44.entities.DisputeCase.get(caseId),
        base44.entities.DisputeCaseNote.filter({ case_id: caseId }, "created_date"),
      ]);
      setDisputeCase(caseRecord);
      setNotes(caseNotes);

      const [byReporter, byReported, overviewRes, actionCenterRes] = await Promise.all([
        base44.entities.DisputeCase.filter({ reporting_user_id: caseRecord.reporting_user_id }),
        caseRecord.reported_user_id
          ? base44.entities.DisputeCase.filter({ reported_user_id: caseRecord.reported_user_id })
          : Promise.resolve([]),
        base44.functions.invoke("getCaseFinancialOverview", { caseId }),
        base44.functions.invoke("getAdminActionCenter", {}).catch(() => ({ data: { items: [] } })),
      ]);
      const priorMap = new Map();
      [...byReporter, ...byReported].forEach((c) => {
        if (c.id !== caseId) priorMap.set(c.id, c);
      });
      setPriorReports(Array.from(priorMap.values()));
      setFinancials(overviewRes.data);
      setDecisionGuidance(
        actionCenterRes.data?.items?.find((item) => item.type === "dispute" && item.record_id === caseId) || null
      );
    } catch (err) {
      setLoadError(true);
    } finally {
      setLoading(false);
    }
  }, [caseId]);

  useEffect(() => {
    load();
  }, [load]);

  if (loading) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0A0A0A]">
        <Loader2 className="animate-spin text-[#C9A84C]" size={28} />
      </div>
    );
  }

  if (!isAdmin || !disputeCase || loadError) {
    return (
      <div className="min-h-screen flex flex-col items-center justify-center bg-[#0A0A0A] px-5 text-center">
        <p className="text-white font-semibold mb-2">
          {!isAdmin ? "Access Restricted" : loadError ? "Something went wrong loading this case" : "Case Not Found"}
        </p>
        {loadError && (
          <button onClick={load} className="text-xs text-[#C9A84C] hover:underline mb-3">
            Try Again
          </button>
        )}
        <Link to="/admin/disputes" className="text-xs text-[#C9A84C] hover:underline">
          Back to Dispute Cases
        </Link>
      </div>
    );
  }

  const { facts, recommendedAction: fallbackRecommendedAction } = buildSystemFindings({
    disputeCase,
    match: financials?.match,
    game: financials?.game,
    contestRecord: financials?.contestRecord,
  });

  const findingFacts = decisionGuidance?.facts || facts;
  const recommendedAction = decisionGuidance?.recommendation || fallbackRecommendedAction;

  const fundsRecoverable = financials?.contestRecord
    ? !(financials.reportingPlayer?.withdrawalsAfterSettlement || financials.reportedPlayer?.withdrawalsAfterSettlement)
    : true;

  return (
    <div className="min-h-screen bg-[#0A0A0A] px-5 pt-8 pb-16 max-w-3xl mx-auto">
      <Link to="/admin/disputes" className="inline-flex items-center gap-1.5 text-xs text-white/40 hover:text-white/70 mb-4">
        <ArrowLeft size={14} /> Back to Dispute Cases
      </Link>

      <h1 className="text-xl font-extrabold text-white">Case #{disputeCase.case_number}</h1>
      <p className="text-xs text-white/40 mb-6">
        {disputeCase.report_category?.replace("_", " ")}
        {disputeCase.report_subcategory ? ` · ${disputeCase.report_subcategory}` : ""} · Priority: {disputeCase.priority}
      </p>

      <CaseReviewStatus disputeCase={disputeCase} adminId={admin?.id} />

      <Card title="Player Report">
        <p className="text-sm text-white/80 whitespace-pre-wrap">{disputeCase.report_description}</p>
      </Card>

      <Card title="Contest Summary">
        <div className="grid grid-cols-2 gap-3 text-xs">
          <div>
            <p className="text-white/30">Reporting User</p>
            <p className="text-white/80 font-semibold">{disputeCase.reporting_user_username}</p>
          </div>
          <div>
            <p className="text-white/30">Reported User</p>
            <p className="text-white/80 font-semibold">{disputeCase.reported_user_username || "—"}</p>
          </div>
          <div>
            <p className="text-white/30">Time Control</p>
            <p className="text-white/80 font-semibold">{disputeCase.display_name || disputeCase.time_control}</p>
          </div>
          <div>
            <p className="text-white/30">Entry Amount</p>
            <p className="text-white/80 font-semibold">${(disputeCase.entry_amount || 0).toFixed(2)}</p>
          </div>
          <div>
            <p className="text-white/30">Outcome</p>
            <p className="text-white/80 font-semibold">{disputeCase.outcome_type || "In progress"}</p>
          </div>
          <div>
            <p className="text-white/30">Match ID</p>
            <p className="text-white/80 font-mono text-[11px]">{disputeCase.match_id}</p>
          </div>

        </div>
      </Card>

      <Card
        title="Financial Snapshot"
        description="Read-only authoritative contest and wallet context. No control in this section changes funds."
      >
        <FinancialResolutionPanel
          match={financials?.match}
          contestRecord={financials?.contestRecord}
          contestClearingNet={financials?.contestClearingNet || 0}
          fundsRecoverable={fundsRecoverable}
        />
      </Card>

      <Card
        title="Decision Evidence"
        description="System-derived facts are investigative aids, not automatic findings or proof of a violation."
      >
        <SystemFindingsPanel facts={findingFacts} />
      </Card>

      <Card title="Gameplay and player decisions" description="Server records in Detroit time. A failed check alone does not establish a disconnect or justify reimbursement.">
        <GameReviewPanel key={disputeCase.id} game={financials?.game} matchId={disputeCase.match_id} />
      </Card>

      <Card
        id="case-actions"
        title="Case Decision & Administrative Actions"
        description="Actions are ordered by workflow and explain their exact effect before submission."
      >
        <DisputeCaseActions
          disputeCase={disputeCase}
          onChanged={load}
          recommendedAction={recommendedAction}
          recommendationRationale={decisionGuidance?.rationale}
        />
      </Card>

      <Card title="Player Account Context" description="Current wallet and account state for each participant.">
        <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
          <PlayerWalletCard label="Reporting User" player={financials?.reportingPlayer} />
          <PlayerWalletCard label="Reported User" player={financials?.reportedPlayer} />
        </div>
      </Card>

      <ExpandableCard
        title="Match Replay"
        summary={`${financials?.game?.move_log?.length || 0} recorded moves · Open to inspect board history`}
      >
        <MatchReplay moveLog={financials?.game?.move_log} finalFen={disputeCase.final_fen} />
      </ExpandableCard>

      <ExpandableCard
        title="Ledger Activity"
        summary={`${financials?.ledgerEntries?.length || 0} related entries · Read-only financial evidence`}
      >
        <LedgerEntriesPanel entries={financials?.ledgerEntries} />
      </ExpandableCard>

      <ExpandableCard
        title="Related User History"
        summary="Prior account, contest, and report context for both participants"
      >
        <RelatedUserHistoryPanel reportingPlayer={financials?.reportingPlayer} reportedPlayer={financials?.reportedPlayer} />
      </ExpandableCard>

      {priorReports.length > 0 && (
        <ExpandableCard
          title="Previous Reports"
          summary={`${priorReports.length} prior case${priorReports.length === 1 ? "" : "s"} involving either player`}
        >
          <div className="space-y-1.5">
            {priorReports.map((p) => (
              <Link key={p.id} to={`/admin/disputes/${p.id}`} className="flex justify-between gap-3 text-xs hover:text-white">
                <span className="text-white/60">Case #{p.case_number} — {p.report_category?.replace("_", " ")}</span>
                <span className="text-white/30 shrink-0">{CASE_STATUS_LABELS[p.status]}</span>
              </Link>
            ))}
          </div>
        </ExpandableCard>
      )}

      <ExpandableCard
        title="Case Timeline"
        summary={`${notes.length} timestamped audit event${notes.length === 1 ? "" : "s"}`}
        defaultOpen={notes.length <= 3}
      >
        <DisputeCaseTimeline notes={notes} />
      </ExpandableCard>
    </div>
  );
}
