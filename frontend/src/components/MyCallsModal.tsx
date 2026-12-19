import { formatName } from "../lib/formatName";
import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { Contact, CONTACT_STATUS_LABELS } from "../types";
import { CopyButton } from "./CopyButton";
import { IconX } from "./icons";

// «Мои номера» — search among the numbers this manager has called.
export function MyCallsModal({ onClose, onOpen }: { onClose: () => void; onOpen: (contactId: number) => void }) {
  const [query, setQuery] = useState("");
  const [contacts, setContacts] = useState<Contact[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let stale = false;
    const timer = window.setTimeout(() => {
      api
        .get<{ contacts: Contact[] }>(`/contacts/search?q=${encodeURIComponent(query)}`)
        .then((res) => {
          if (stale) return;
          setContacts(res.contacts);
          setError(null);
        })
        .catch((err) => {
          if (!stale) setError(err instanceof ApiError ? err.message : "Не удалось найти");
        });
    }, 300);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="call-card-close" onClick={onClose} title="Закрыть" aria-label="Закрыть">
          <IconX width={18} height={18} />
        </button>
        <h2>Мои номера</h2>
        <input autoFocus value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Номер или ФИО" />
        {error && <p className="error-text">{error}</p>}
        {contacts?.length === 0 && <p className="muted">Ничего не найдено.</p>}
        <ul className="my-calls">
          {contacts?.map((c) => (
            <li key={c.id}>
              <div>
                <strong>{c.fullName ? formatName(c.fullName) : "Без имени"}</strong>
                <div>
                  {c.phone}
                  <CopyButton text={c.phone} label="Скопировать номер" />
                </div>
                <div className="muted">
                  {CONTACT_STATUS_LABELS[c.status]}
                  {c.claimedAt && ` · ${new Date(c.claimedAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}`}
                  {c.resultNote && ` · «${c.resultNote}»`}
                </div>
              </div>
              {c.status !== "REACHED" && (
                <button type="button" className="secondary" onClick={() => onOpen(c.id)}>
                  Открыть
                </button>
              )}
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
