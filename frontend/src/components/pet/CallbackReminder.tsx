import { formatName } from "../../lib/formatName";
import { useCallback, useEffect, useState } from "react";
import { api } from "../../api/client";
import { Contact, PetProfile } from "../../types";
import { PetSprite } from "./petShared";

const POLL_MS = 30_000;
const SNOOZE_MIN = 10;

// Reminder for "Перезвонить" contacts. Uses the pet purely as a messenger —
// it shows up only when a callback is due, even if the pet module itself is
// switched off for the branch (the profile is just the look: name + skin).
// "Открыть карточку" brings the manager straight back into that contact's
// call card; "Позже" pushes the reminder back by SNOOZE_MIN minutes.
export function CallbackReminder({
  profile,
  hidden,
  onOpen,
}: {
  profile: PetProfile;
  hidden: boolean;
  onOpen: (contactId: number) => void;
}) {
  const [callbacks, setCallbacks] = useState<Contact[]>([]);
  const [now, setNow] = useState(() => Date.now());
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api
      .get<{ contacts: Contact[] }>("/contacts/mine")
      .then((res) => setCallbacks(res.contacts.filter((c) => c.status === "CALLBACK" && c.callbackAt)))
      .catch(() => {});
  }, []);

  useEffect(() => {
    load();
    const poll = window.setInterval(load, POLL_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 15_000);
    return () => {
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, [load]);

  // Refresh right after the card closes so a just-set callback is picked up.
  useEffect(() => {
    if (!hidden) load();
  }, [hidden, load]);

  const due = callbacks
    .filter((c) => new Date(c.callbackAt!).getTime() <= now)
    .sort((a, b) => new Date(a.callbackAt!).getTime() - new Date(b.callbackAt!).getTime());
  if (hidden || due.length === 0) return null;

  const first = due[0];
  const who = first.fullName ? formatName(first.fullName) : first.phone;

  async function snooze() {
    setBusy(true);
    try {
      await api.patch(`/contacts/${first.id}/outcome`, {
        status: "CALLBACK",
        resultNote: first.resultNote,
        callbackAt: new Date(Date.now() + SNOOZE_MIN * 60_000).toISOString(),
      });
      load();
    } catch {
      // keep showing — the manager can retry
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="callback-reminder" role="alert">
      <div className="callback-reminder-pet">
        <PetSprite skin={profile.skin} emo="alert" />
      </div>
      <div className="callback-reminder-body">
        <strong>⏰ Пора перезвонить</strong>
        <span>
          {who}
          {first.fullName ? ` · ${first.phone}` : ""}
        </span>
        {first.resultNote && <span className="muted">«{first.resultNote}»</span>}
        {due.length > 1 && <span className="muted">Ещё ждут: {due.length - 1}</span>}
        <div className="callback-reminder-actions">
          <button type="button" onClick={() => onOpen(first.id)} disabled={busy}>
            Открыть карточку
          </button>
          <button type="button" className="secondary" onClick={snooze} disabled={busy}>
            Позже ({SNOOZE_MIN} мин)
          </button>
        </div>
      </div>
    </div>
  );
}
