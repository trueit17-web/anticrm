import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { AdminChangeLogEntry } from "../types";

function formatChangedAt(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", {
    day: "2-digit",
    month: "2-digit",
    year: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

type EntityType = AdminChangeLogEntry["entityType"];

// Entry label, filter button.
const ENTITY_TYPES: [EntityType, string, string][] = [
  ["batch", "База", "Базы"],
  ["region", "Частота регионов", "Частота регионов"],
  ["queue", "Выдача номеров", "Настройки выдачи"],
  ["personal", "Настройки звонков", "Настройки менеджеров"],
  ["user", "Пользователь", "Пользователи"],
  ["branch", "Филиал", "Филиалы"],
];
const ENTITY_LABELS = Object.fromEntries(ENTITY_TYPES.map(([type, label]) => [type, label])) as Record<EntityType, string>;

// Flat, read-only audit trail: Пользователи, Филиалы and everything in Прозвон
// that changes which numbers are handed out. Трубки and ИНН already have their
// own per-record "История изменений", so it doesn't duplicate those.
export function AdminChangeLogManager() {
  const [filter, setFilter] = useState<EntityType | "all">("all");
  const [entries, setEntries] = useState<AdminChangeLogEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setError(null);
    const query = filter === "all" ? "" : `?entityType=${filter}`;
    api
      .get<{ entries: AdminChangeLogEntry[] }>(`/admin-log${query}`)
      .then((res) => setEntries(res.entries))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить журнал"))
      .finally(() => setLoading(false));
  }, [filter]);

  return (
    <div className="own-bases-card">
      <p className="muted">
        Кто и что менял: пользователи, филиалы и всё, что влияет на выдачу номеров в прозвоне, — базы, частота
        регионов, настройки выдачи и личные настройки менеджеров.
      </p>

      <div className="admin-tabs">
        {([["all", "", "Всё"], ...ENTITY_TYPES] as [EntityType | "all", string, string][]).map(([type, , title]) => (
          <button
            key={type}
            type="button"
            className={`admin-tab${filter === type ? " admin-tab-active" : ""}`}
            onClick={() => setFilter(type)}
          >
            {title}
          </button>
        ))}
      </div>

      {loading && <p className="muted">Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      {!loading && !error && entries.length === 0 && <p className="muted">Записей пока нет.</p>}
      {!loading && !error && entries.length > 0 && (
        <ul className="history-list">
          {entries.map((e) => (
            <li key={e.id}>
              <span className="muted">{formatChangedAt(e.changedAt)}</span> — <b>{e.changedBy.fullName}</b>
              {": "}
              [{ENTITY_LABELS[e.entityType]} «{e.entityLabel}»] {e.fieldLabel}: «{e.oldValue ?? "—"}» → «
              {e.newValue ?? "—"}»
              {/* Region and queue entries are already named by their branch. */}
              {e.branchName && e.branchName !== e.entityLabel && <span className="muted"> · {e.branchName}</span>}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
