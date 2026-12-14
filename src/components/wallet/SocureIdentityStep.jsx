import React, { useState } from "react";
import { Loader2 } from "lucide-react";
import WalletSetupStep from "./WalletSetupStep";
import { base44 } from "@/api/base44Client";
import { isNativeShell } from "@/lib/nativeShell";

export default function SocureIdentityStep({ identity, onRefresh, locationApproved = false, hostedReturn = false }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const status = identity?.verified ? "verified" : identity?.status || "not_started";
  const canStart = locationApproved && !identity?.submitted && identity?.can_start && ["not_started", "incomplete", "expired", "failed"].includes(status);
  const titles = {
    verified: "Identity Verified",
    pending: identity?.submitted ? "Verification submitted — pending" : "Confirming verification status",
    review_required: "Verification submitted — under review",
    rejected: "Verification not approved",
    incomplete: "Continue your verification",
    support_required: "Verification needs support",
    failed: "Verification could not be completed",
    expired: "Verification expired",
    not_started: "Verify your identity",
  };
  const supportNeeded = ["rejected", "support_required"].includes(status) ||
    (status === "failed" && identity?.submitted);
  const descriptions = {
    pending: identity?.sync_unavailable ? "We’re reconnecting to check your result."
      : identity?.submitted ? "We’ll update Wallet as soon as your result is ready."
      : hostedReturn ? "You’re back in ChessBet. We’re checking your result with Socure."
      : "We’re checking your status with Socure.",
    review_required: "Your result is under review. Wallet will update when the review is complete.",
    rejected: "ChessBet couldn’t approve this verification.",
    support_required: "We need to review your existing verification before you can continue.",
    incomplete: "Return to Socure to finish your verification.",
    expired: "Your verification session ended. Start a new one to continue.",
    failed: supportNeeded ? "We need to review your result before you can continue."
      : "Try again to continue with Socure.",
    not_started: "Socure will verify your identity and age, then bring you back to ChessBet.",
  };
  const description = status === "verified" ? null
    : !locationApproved && status === "not_started" ? "First, verify your location above."
    : descriptions[status];

  const start = async () => {
    if (!canStart || busy) return;
    setBusy(true); setError("");
    try {
      const surface = isNativeShell() ? "ios_app" : /iPhone|iPad|iPod|Android/i.test(navigator.userAgent) ? "mobile_web" : "web";
      const { data } = await base44.functions.invoke("startSocureIdentityVerification", {
        consent: true, diagnostic_surface: surface,
      });
      if (!data?.redirect_uri) { await onRefresh?.(); return; }
      const url = new URL(data.redirect_uri);
      if (url.origin !== "https://riskos.socure.com" || !url.pathname.startsWith("/hosted/") || url.username || url.password)
        throw new Error("Invalid verification link");
      window.location.assign(url.href);
    } catch (e) {
      setError(typeof e?.response?.data?.error === "string" ? e.response.data.error : "Verification is temporarily unavailable.");
      await onRefresh?.();
    } finally { setBusy(false); }
  };
  return <WalletSetupStep number={2} label="Identity verification" title={titles[status] || "Identity status unavailable"} complete={status === "verified"} pending={["pending", "review_required"].includes(status)} attention={["rejected", "failed", "expired", "incomplete", "support_required"].includes(status)}
    description={description}>
    {canStart && <>
      <button type="button" onClick={start} disabled={busy} className="mt-3 flex w-full items-center justify-center gap-2 rounded-xl gold-gradient px-4 py-3 text-sm font-semibold text-black disabled:opacity-40 sm:w-auto">
        {busy && <Loader2 size={16} className="animate-spin" />}
        {busy ? "Opening Socure…" : status === "incomplete" ? "Continue with Socure" : status === "not_started" ? "Verify with Socure" : "Start a new verification"}
      </button>
    </>}
    {!identity?.enabled && canStart !== true && ["not_started","incomplete","expired","failed"].includes(status) &&
      <p className="mt-2 text-xs text-amber-300">Verification is temporarily unavailable.</p>}
    {supportNeeded && <a className="mt-2 inline-block text-xs font-semibold text-[#E5CA7A] underline underline-offset-4" href="mailto:hello@worldchessbet.com">Contact ChessBet support</a>}
    {error && <p role="alert" className="mt-3 text-sm text-red-300">{error}</p>}
  </WalletSetupStep>;
}

