import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { formatName } from "../lib/formatName";
import { CONTACT_STATUS_LABELS, ContactStatus } from "../types";

interface Found {
  id: number;
  fullName: string | null;
  phone: string;
  status: ContactStatus;
  fileName: string;
  region: string | null;
  ownBase: boolean;
  branchName: string;
  canDelete: boolean;
  claims: { fullName: string; at: string }[];
}

const when = (at: string) => new Date(at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });

// Admins: find a contact in any base by name or phone, see who it was handed
// to, and delete it.
export function ContactFinder({ onDeleted }: { onDeleted: () => void }) {
  const [query, setQuery] = useState("");
  const [contacts, setContacts] = useState<Found[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);

  async function remove(id: number) {
    setDeletingId(id);
    setError(null);
    try {
      await api.delete(`/contacts/${id}`);
      setContacts((list) => list?.filter((c) => c.id !== id) ?? null);
      setConfirmingId(null);
      onDeleted();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось удалить");
    } finally {
      setDeletingId(null);
    }
  }

  useEffect(() => {
    setContacts(null);
    setError(null);
    setConfirmingId(null);
    if (query.trim().length < 3) return;
    let stale = false;
    const timer = window.setTimeout(() => {
      api
        .get<{ contacts: Found[] }>(`/contacts/holders?q=${encodeURIComponent(query.trim())}`)
        .then((res) => {
          if (!stale) setContacts(res.contacts);
        })
        .catch((err) => {
          if (!stale) setError(err instanceof ApiError ? err.message : "Не удалось найти");
        });
    }, 400);
    return () => {
      stale = true;
      window.clearTimeout(timer);
    };
  }, [query]);

  return (
    <div className="contact-finder-box">
      <input
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder="Поиск контакта по всем базам: номер или ФИО"
        aria-label="Поиск контакта по всем базам"
      />
      {error && <p className="error-text">{error}</p>}
      {contacts?.length === 0 && <p className="muted">Ничего не найдено.</p>}
      {contacts?.length === 50 && <p className="muted">Показаны первые 50 — уточните запрос.</p>}
      {contacts && contacts.length > 0 && (
        <ul className="my-calls contact-finder">
          {contacts.map((c) => (
            <li key={c.id}>
              <div>
                <strong>{c.fullName ? formatName(c.fullName) : "Без имени"}</strong> {c.phone}
                <div className="muted">
                  {CONTACT_STATUS_LABELS[c.status]} · {c.fileName}
                  {c.ownBase ? " (личная)" : ""} · {c.branchName}
                  {c.region ? ` · ${c.region}` : ""}
                </div>
                {c.claims.length === 0 ? (
                  <div className="muted">Никому не выдавался.</div>
                ) : (
                  c.claims.map((claim, i) => (
                    <div key={i}>
                      {claim.fullName} — {when(claim.at)}
                    </div>
                  ))
                )}
              </div>
              {c.canDelete &&
                (confirmingId === c.id ? (
                  <div className="contact-finder-confirm">
                    <span>
                      Удалить из базы безвозвратно?
                      {c.status !== "NEW" && " Звонки по нему пропадут из статистики."}
                    </span>
                    <button type="button" className="btn-cancel" disabled={deletingId === c.id} onClick={() => remove(c.id)}>
                      Да, удалить
                    </button>
                    <button type="button" className="secondary" onClick={() => setConfirmingId(null)}>
                      Отмена
                    </button>
                  </div>
                ) : (
                  <button type="button" className="secondary contact-finder-delete" onClick={() => setConfirmingId(c.id)}>
                    Удалить из базы
                  </button>
                ))}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
