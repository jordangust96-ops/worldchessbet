import React, { useRef, useState } from "react";
import { Check } from "lucide-react";
import { base44 } from "@/api/base44Client";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import {
  Select,
  SelectTrigger,
  SelectContent,
  SelectItem,
  SelectValue,
} from "@/components/ui/select";
import {
  ISO_COUNTRIES,
  US_REGIONS,
  getCountryName,
  getRegionName,
} from "@/lib/jurisdictionRegions";

const saveErrors = {
  sign_in_required: "Please sign in again to save your notification preference.",
  account_email_missing: "Add an email to your ChessBet account before signing up.",
  invalid_location: "Please select a valid location.",
  location_already_available: "Paid contests are already available in that location.",
  notification_processing: "Your previous notification is being processed. Please try again shortly.",
};

const saveError = "We couldn't save your notification preference. Please try again.";

export default function JurisdictionWaitlistOptIn({ userEmail, initialCountry = "", initialRegion = "" }) {
  const [country, setCountry] = useState(ISO_COUNTRIES.some(option => option.code === initialCountry) ? initialCountry : "");
  const [region, setRegion] = useState(initialCountry === "US" && US_REGIONS.some(option => option.code === initialRegion) ? initialRegion : "");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [savedLocation, setSavedLocation] = useState("");
  const submitting = useRef(false);
  const isUnitedStates = country === "US";
  const cardClass = "w-full rounded-2xl border border-border bg-card/60 p-4 text-left";

  async function handleSubmit(event) {
    event.preventDefault();
    if (submitting.current) return;
    if (!country || (isUnitedStates && !region)) {
      setError(country ? "Select your U.S. state." : "Select your country.");
      return;
    }

    submitting.current = true;
    setSaving(true);
    setError("");
    try {
      const response = await base44.functions.invoke("upsertJurisdictionInterest", {
        selectedCountryCode: country,
        selectedRegionCode: isUnitedStates ? region : "",
      });
      const data = response?.data ?? response;
      if (data?.ok !== true) {
        setError(saveErrors[data?.error] || saveError);
        return;
      }
      setSavedLocation(isUnitedStates ? getRegionName(region) : getCountryName(country));
    } catch (requestError) {
      setError(saveErrors[requestError?.response?.data?.error] || saveError);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  if (savedLocation) {
    return (
      <div className={cardClass} role="status">
        <div className="mb-2 flex items-center gap-2 text-primary">
          <Check className="h-4 w-4" aria-hidden="true" />
          <span className="text-sm font-semibold text-foreground">You’re on the list</span>
        </div>
        <p className="text-sm text-muted-foreground">
          We’ll email you if paid contests become available in {savedLocation}.
        </p>
      </div>
    );
  }

  return (
    <form className={cardClass} aria-labelledby="jurisdiction-notification-title" onSubmit={handleSubmit}>
      <p id="jurisdiction-notification-title" className="font-semibold text-foreground">
        Get notified when ChessBet becomes available
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-2">
        <div className="space-y-2">
          <Label htmlFor="ji-country">Country</Label>
          <Select
            value={country}
            disabled={saving}
            onValueChange={(value) => {
              setCountry(value);
              setRegion("");
              setError("");
            }}
          >
            <SelectTrigger id="ji-country">
              <SelectValue placeholder="Select your country" />
            </SelectTrigger>
            <SelectContent>
              {ISO_COUNTRIES.map(({ code, name }) => (
                <SelectItem key={code} value={code}>{name}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        {isUnitedStates && (
          <div className="space-y-2">
            <Label htmlFor="ji-region">U.S. state</Label>
            <Select
              value={region}
              disabled={saving}
              onValueChange={(value) => {
                setRegion(value);
                setError("");
              }}
            >
              <SelectTrigger id="ji-region">
                <SelectValue placeholder="Select your state" />
              </SelectTrigger>
              <SelectContent>
                {US_REGIONS.map(({ code, name }) => (
                  <SelectItem key={code} value={code}>{name}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        )}
      </div>
      <p className="mt-3 break-words text-sm text-muted-foreground">
        We’ll email <span className="text-foreground">{userEmail || "your account address"}</span> if paid contests open in the location you select.
      </p>
      {error && <p className="mt-2 text-sm text-red-300" role="alert">{error}</p>}
      <Button type="submit" size="sm" className="mt-3" disabled={saving}>
        {saving ? "Saving…" : "Notify me"}
      </Button>
    </form>
  );
}
