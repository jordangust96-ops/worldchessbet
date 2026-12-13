import { useEffect, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { Trash2 } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import DeleteAccountButton from "@/components/profile/DeleteAccountButton";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";

const CONFIRMATION = "DELETE MY ACCOUNT";
const timing = "We aim to complete requests within 30 days. We’ll explain any extra time needed and which transaction, identity, authorization or dispute records we must keep.";
const effects = "Your account stays accessible during review. Active games, pending transfers and holds continue through their usual checks.";

export default function AccountDeletionPanel({ compact = false, onClosed }) {
  const [request, setRequest] = useState(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirmation, setConfirmation] = useState("");
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState(false);
  const inFlight = useRef(false);

  async function load() {
    setLoading(true);
    setError("");
    setStatusError(false);
    try {
      const { data } = await base44.functions.invoke("manage-account-deletion", { action: "status" });
      setRequest(data.request);
    } catch {
      setStatusError(true);
      setError("We couldn’t check your deletion request. Try again or contact support.");
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!compact) load();
  }, [compact]);

  function changeOpen(nextOpen) {
    if (inFlight.current) return;
    setOpen(nextOpen);
    setConfirmation("");
    if (compact && nextOpen) load();
  }

  async function submit() {
    if (inFlight.current || loading || statusError || pending || confirmation !== CONFIRMATION) return;
    inFlight.current = true;
    setBusy(true);
    setError("");
    try {
      const { data } = await base44.functions.invoke("manage-account-deletion", {
        action: "request",
        confirm: confirmation,
      });
      if (!data.request?.id) throw new Error("Request not recorded");
      setRequest(data.request);
      if (!compact) setOpen(false);
      setConfirmation("");
    } catch {
      setStatusError(true);
      setError("We couldn’t confirm your request. Refresh its status before trying again.");
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const pending = Boolean(request && request.status !== "completed");
  const requestDetails = request && (
    <div role="status" className="rounded-xl border border-primary/25 p-3 text-sm text-white/70">
      <p className="font-semibold capitalize">Request {request.status.replaceAll("_", " ")}</p>
      <p className="mt-1 break-all text-xs">Reference: {request.id}</p>
      <p className="mt-2">{request.player_message}</p>
      {request.retention_summary && <p className="mt-2 text-xs">{request.retention_summary}</p>}
    </div>
  );
  const errorMessage = error && <p role="alert" className="text-sm text-red-300">{error}</p>;
  const refreshButton = (
    <Button type="button" variant="outline" disabled={loading || busy} onClick={load}>
      {loading ? "Checking…" : "Refresh request status"}
    </Button>
  );
  const help = (
    <p className="text-xs text-white/55">
      <a className="underline" href="mailto:hello@worldchessbet.com">Contact support</a>{" · "}
      <Link className="underline" to="/privacy-policy">Privacy policy</Link>
    </p>
  );
  const canSubmit = !loading && !pending && !statusError;
  const dialog = (
    <AlertDialog open={open} onOpenChange={changeOpen}>
      <AlertDialogTrigger asChild>
        {compact ? (
          <Button variant="ghost" className="h-12 w-full rounded-2xl text-white/55 hover:bg-red-500/5 hover:text-red-400">
            <Trash2 size={16} className="mr-2" /> Close account
          </Button>
        ) : (
          <Button type="button" variant="outline" disabled={!canSubmit || busy}>
            Request account deletion
          </Button>
        )}
      </AlertDialogTrigger>
      <AlertDialogContent className="max-h-[85dvh] w-[calc(100%_-_2rem)] overflow-y-auto rounded-2xl">
        <AlertDialogHeader className="text-left">
          <AlertDialogTitle>{compact ? "Close your account?" : "Request account deletion?"}</AlertDialogTitle>
          <AlertDialogDescription>
            Request deletion of your ChessBet account and personal data. Support reviews your balance, pending activity and records that must be kept before completing deletion.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <div className="space-y-2 text-sm leading-5 text-white/60">
          <p>{timing}</p>
          <p>{effects}</p>
        </div>
        {compact && requestDetails}
        {(compact && loading) && <p role="status" className="text-sm">Checking request status…</p>}
        {errorMessage}
        {compact && !loading && (request || statusError) && <div>{refreshButton}</div>}
        {canSubmit && (
          <label className="text-sm">
            Type {CONFIRMATION} to confirm
            <input autoComplete="off" value={confirmation} onChange={(event) => setConfirmation(event.target.value)}
              className="mt-2 w-full rounded-lg border border-white/20 bg-black/30 p-3 text-base text-white" disabled={busy} />
          </label>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>{pending ? "Done" : "Cancel"}</AlertDialogCancel>
          {canSubmit && (
            <AlertDialogAction disabled={busy || confirmation !== CONFIRMATION}
              onClick={(event) => { event.preventDefault(); submit(); }}>
              {busy ? "Recording…" : "Submit deletion request"}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
        {compact && (
          <div className="space-y-2 border-t border-white/10 pt-3">
            {help}
            {!busy && <DeleteAccountButton onClosed={onClosed} compact />}
          </div>
        )}
      </AlertDialogContent>
    </AlertDialog>
  );

  if (compact) return dialog;

  return (
    <section className="space-y-3 rounded-2xl border border-white/10 bg-white/[0.025] p-5">
      <h2 className="text-base font-semibold text-white">Delete account and personal data</h2>
      <p className="text-sm leading-6 text-white/60">Request deletion of your ChessBet account and personal data we are not required to keep. Support reviews financial and compliance obligations before completing deletion.</p>
      <p className="text-xs leading-5 text-white/45">We aim to complete requests within 30 days and will explain any additional time needed. Transaction, identity, authorization and dispute records may need to remain under applicable legal or processing requirements. Active games, pending transfers and holds are not cancelled or bypassed by a deletion request. Your account remains accessible while the request is reviewed.</p>
      {requestDetails}
      {errorMessage}
      <div className="flex flex-wrap gap-2">
        {refreshButton}
        {dialog}
      </div>
      {help}
    </section>
  );
}
