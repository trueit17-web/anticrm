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
  claims: { fullName: string; at: string }[];
}

const when = (at: string) => new Date(at).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" });

// Admins: find by name or phone who a contact was handed to.
export function ContactFinder() {
  const [query, setQuery] = useState("");
  const [contacts, setContacts] = useState<Found[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setContacts(null);
    setError(null);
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
    <section className="admin-field-card">
      <h2>Кому выдан контакт</h2>
      <input value={query} onChange={(e) => setQuery(e.target.value)} placeholder="Номер или ФИО (от 3 знаков)" />
      {error && <p className="error-text">{error}</p>}
      {contacts?.length === 0 && <p className="muted">Ничего не найдено.</p>}
      {contacts && contacts.length > 0 && (
        <ul className="my-calls contact-finder">
          {contacts.map((c) => (
            <li key={c.id}>
              <div>
                <strong>{c.fullName ? formatName(c.fullName) : "Без имени"}</strong> {c.phone}
                <div className="muted">
                  {CONTACT_STATUS_LABELS[c.status]} · {c.fileName}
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
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
