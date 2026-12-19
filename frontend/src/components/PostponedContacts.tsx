import { formatName } from "../lib/formatName";
import { useCallback, useEffect, useState } from "react";
import { api } from "../api/client";
import { Contact } from "../types";

// Fired by the call card after «Отложить».
export const POSTPONED_EVENT = "crm-postponed";

// Tiles of the manager's put-aside contacts; a click reopens the call card.
export function PostponedContacts({ hidden, onOpen }: { hidden: boolean; onOpen: (contactId: number) => void }) {
  const [contacts, setContacts] = useState<Contact[]>([]);

  const load = useCallback(() => {
    api
      .get<{ contacts: Contact[] }>("/contacts/mine")
      .then((res) => setContacts(res.contacts.filter((c) => c.postponedAt)))
      .catch(() => {});
  }, []);

  // Also reloads when a card closes: its result may have cleared a tile.
  useEffect(() => {
    if (!hidden) load();
  }, [hidden, load]);

  useEffect(() => {
    window.addEventListener(POSTPONED_EVENT, load);
    const poll = window.setInterval(load, 30_000);
    return () => {
      window.removeEventListener(POSTPONED_EVENT, load);
      window.clearInterval(poll);
    };
  }, [load]);

  if (hidden || contacts.length === 0) return null;

  return (
    <div className="postponed-tiles">
      {contacts.map((c) => (
        <button key={c.id} type="button" className="postponed-tile" onClick={() => onOpen(c.id)} title="Вернуться к контакту">
          <strong>{c.fullName ? formatName(c.fullName) : c.phone}</strong>
          {c.fullName && <span>{c.phone}</span>}
        </button>
      ))}
    </div>
  );
}
