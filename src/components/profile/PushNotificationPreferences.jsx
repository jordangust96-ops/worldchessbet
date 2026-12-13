import { useRef, useState } from "react";
import { Bell } from "lucide-react";
import { Switch } from "@/components/ui/switch";
import { base44 } from "@/api/base44Client";

const preferences = [
  { field: "match_push_enabled", label: "Match alerts", detail: "When someone accepts your challenge." },
  { field: "wallet_push_enabled", label: "Wallet alerts", detail: "When a deposit is ready." },
];

export default function PushNotificationPreferences({ user }) {
  const [values, setValues] = useState(() => Object.fromEntries(
    preferences.map(({ field }) => [field, user[field] !== false]),
  ));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const inFlight = useRef(false);

  async function change(field, checked) {
    if (inFlight.current) return;
    inFlight.current = true;
    setSaving(true);
    setError("");
    try {
      await base44.auth.updateMe({ [field]: checked });
      const saved = await base44.auth.me();
      if (saved[field] !== checked) throw new Error("Preference not saved");
      setValues((current) => ({ ...current, [field]: checked }));
    } catch {
      setError("Couldn’t confirm the change. Reopen Profile or try again.");
    } finally {
      inFlight.current = false;
      setSaving(false);
    }
  }

  return (
    <div className="rounded-2xl border border-white/5 bg-white/[0.03] px-4">
      {preferences.map(({ field, label, detail }) => (
        <div key={field} className="flex items-center justify-between gap-4 border-b border-white/5 py-3.5 last:border-b-0">
          <label htmlFor={field} className="flex min-w-0 items-center gap-3">
            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-primary/10 text-primary">
              <Bell size={17} aria-hidden="true" />
            </span>
            <span>
              <span className="block text-sm font-semibold text-white">{label}</span>
              <span className="block text-xs leading-5 text-white/45">{detail}</span>
            </span>
          </label>
          <Switch id={field} aria-label={label} checked={values[field]} disabled={saving}
            onCheckedChange={(checked) => change(field, checked)} />
        </div>
      ))}
      {error && <p role="alert" className="pb-3 text-xs text-red-300">{error}</p>}
    </div>
  );
}
