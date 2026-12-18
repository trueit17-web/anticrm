import { useEffect, useState } from "react";
import { useAuth } from "../../auth/AuthContext";
import { api, getActiveBranchId } from "../../api/client";
import { Branch, PetConfig, PetProfile } from "../../types";
import { CallCardModal } from "../CallCardModal";
import { CallbackReminder } from "./CallbackReminder";
import { PostponedContacts } from "../PostponedContacts";

// Look of the reminder pet until /pet/config has loaded.
const DEFAULT_REMINDER_PROFILE: PetProfile = {
  name: "Кеша",
  skin: "cat",
  chattiness: 1,
  aiEnabled: false,
  hasOpenRouterApiKey: false,
};

// Event the "Звонить!" card on the Трубки page fires while it's open, so the
// reminder doesn't pop up on top of a card the manager is already working in.
export const CALL_CARD_EVENT = "crm-call-card";

// Mounted once for the whole app: callback reminders (and the card they open)
// work on every page, not just where "Звонить!" lives.
export function GlobalCallbackReminder() {
  const { user } = useAuth();
  const canCall = user?.role === "MANAGER" || user?.role === "ADMIN" || user?.role === "SUPERADMIN";

  const [enabled, setEnabled] = useState(false);
  const [profile, setProfile] = useState<PetProfile>(DEFAULT_REMINDER_PROFILE);
  const [pageCardOpen, setPageCardOpen] = useState(false);
  const [resumeId, setResumeId] = useState<number | null>(null);

  useEffect(() => {
    if (!user || !canCall) return;
    api
      .get<{ branches: Branch[] }>("/branches/mine")
      .then((res) => {
        const activeId = getActiveBranchId();
        const current = activeId
          ? res.branches.find((b) => b.id === activeId)
          : res.branches.length === 1
            ? res.branches[0]
            : null;
        setEnabled(!!current?.contactsEnabled);
      })
      .catch(() => {});
    api
      .get<PetConfig>("/pet/config")
      .then((res) => setProfile(res.profile))
      .catch(() => {});
  }, [user?.id, canCall]);

  useEffect(() => {
    const handler = (e: Event) => setPageCardOpen(!!(e as CustomEvent<{ open: boolean }>).detail?.open);
    window.addEventListener(CALL_CARD_EVENT, handler);
    return () => window.removeEventListener(CALL_CARD_EVENT, handler);
  }, []);

  if (!user || !canCall || !enabled) return null;

  return (
    <>
      <CallbackReminder
        profile={profile}
        hidden={pageCardOpen || resumeId !== null}
        onOpen={(id) => setResumeId(id)}
      />
      <PostponedContacts hidden={pageCardOpen || resumeId !== null} onOpen={(id) => setResumeId(id)} />
      {resumeId !== null && (
        <CallCardModal key={resumeId} resumeContactId={resumeId} onClose={() => setResumeId(null)} />
      )}
    </>
  );
}
