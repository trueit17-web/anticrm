import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";

interface ActiveCall {
  id: number;
  fullName: string | null;
  phone: string;
  claimedAt: string;
  manager: string;
  fileName: string;
  ownBase: boolean;
  branchName: string;
}

const POLL_MS = 5_000;

function elapsed(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s} с`;
  if (s < 3600) return `${Math.floor(s / 60)} мин ${s % 60} с`;
  if (s < 86400) return `${Math.floor(s / 3600)} ч ${Math.floor((s % 3600) / 60)} мин`;
  return `${Math.floor(s / 86400)} дн ${Math.floor((s % 86400) / 3600)} ч`;
}

// Who is on which contact right now. Re-reads every few seconds; the timers
// tick in between, on the server's clock so a wrong one on this PC doesn't show.
export function LiveCalls() {
  const [calls, setCalls] = useState<ActiveCall[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [skew, setSkew] = useState(0);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let stopped = false;
    const load = () =>
      api
        .get<{ calls: ActiveCall[]; now: string }>("/contacts/active-calls")
        .then((res) => {
          if (stopped) return;
          setCalls(res.calls);
          setSkew(new Date(res.now).getTime() - Date.now());
          setError(null);
        })
        .catch((err) => {
          if (!stopped) setError(err instanceof ApiError ? err.message : "Не удалось загрузить");
        });
    load();
    const poll = window.setInterval(load, POLL_MS);
    const tick = window.setInterval(() => setNow(Date.now()), 1000);
    return () => {
      stopped = true;
      window.clearInterval(poll);
      window.clearInterval(tick);
    };
  }, []);

  // Only a superadmin without a chosen branch gets more than one.
  const manyBranches = new Set(calls?.map((c) => c.branchName)).size > 1;

  return (
    <section className="admin-field-card own-bases-card">
      <h2>Сейчас звонят{calls ? `: ${calls.length}` : ""}</h2>
      {error && <p className="error-text">{error}</p>}
      {calls === null ? (
        !error && <p className="muted">Загрузка...</p>
      ) : calls.length === 0 ? (
        <p className="muted">Сейчас ни у кого нет выданного контакта.</p>
      ) : (
        <div className="table-scroll">
          <table className="appeals-table table-auto">
            <thead>
              <tr>
                {manyBranches && <th>Филиал</th>}
                <th>Менеджер</th>
                <th>Контакт</th>
                <th>Телефон</th>
                <th>База</th>
                <th>Прошло с выдачи</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.id}>
                  {manyBranches && <td>{c.branchName}</td>}
                  <td>{c.manager}</td>
                  <td>{c.fullName ?? "—"}</td>
                  <td>{c.phone}</td>
                  <td>
                    {c.fileName}
                    {c.ownBase && <span className="muted"> (личная)</span>}
                  </td>
                  <td>{elapsed(now + skew - new Date(c.claimedAt).getTime())}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
