import { ChangeEvent, Fragment, FormEvent, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Link } from "react-router-dom";
import { BranchTelephonySection, MyTelephonySection } from "../components/TelephonySection";
import { useAuth } from "../auth/AuthContext";
import { api, ApiError, getActiveBranchId } from "../api/client";
import { Branch, Contact, ContactBatch, RegionSummaryGroup } from "../types";
import { parseExtraInfo } from "../lib/contactExtraInfo";
import { LiveCalls } from "../components/LiveCalls";
import { ContactFinder } from "../components/ContactFinder";
import { formatMoney } from "../lib/money";
import { BranchSwitcher } from "../components/BranchSwitcher";
import { IconBack, IconCheck, IconTrash, IconX } from "../components/icons";
import { InnModule } from "../components/inn/InnModule";
import { EmployeeNameButton } from "../components/EmployeeCard";
import { RegionWeights } from "../components/RegionWeights";
import { AppShell } from "../components/shell/AppShell";

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

function UploadSection({ onUploaded, title = "Загрузить базу", className = "", children, ownerId }: {
  onUploaded: () => void;
  // Admins: upload as this manager's personal base.
  ownerId?: number;
  title?: string;
  className?: string;
  children?: ReactNode;
}) {
  const [file, setFile] = useState<File | null>(null);
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<string | null>(null);

  function handleFileChange(e: ChangeEvent<HTMLInputElement>) {
    setFile(e.target.files?.[0] ?? null);
    setResult(null);
    setError(null);
  }

  async function handleUpload(e: FormEvent) {
    e.preventDefault();
    if (!file) return;
    setUploading(true);
    setError(null);
    setResult(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      if (ownerId !== undefined) formData.append("ownerId", String(ownerId));
      const res = await api.upload<{
        batch: ContactBatch | null;
        summary: { parsed: number; added: number; duplicatesInFile: number; alreadyInBranch: number; excludedRegion: number; excludedOperator: number };
      }>("/contacts/upload", formData);
      const s = res.summary;
      let msg = `Добавлено ${s.added} из ${s.parsed} номеров.`;
      const skipped: string[] = [];
      if (s.duplicatesInFile > 0) skipped.push(`дубликатов в файле — ${s.duplicatesInFile}`);
      if (s.alreadyInBranch > 0) skipped.push(`уже в базе — ${s.alreadyInBranch}`);
      if (s.excludedRegion > 0) skipped.push(`Крым, Донецк, Харьков — ${s.excludedRegion}`);
      if (s.excludedOperator > 0) skipped.push(`Билайн (по номеру или полю «Оператор») или только +7910 — ${s.excludedOperator}`);
      if (skipped.length > 0) msg += ` Пропущено: ${skipped.join(", ")}.`;
      setResult(msg);
      setFile(null);
      onUploaded();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось загрузить файл");
    } finally {
      setUploading(false);
    }
  }

  return (
    <section className={`admin-field-card fit-content ${className}`}>
      <h2>{title}</h2>
      <form className="inline-form" onSubmit={handleUpload}>
        <input type="file" accept=".csv,.xlsx,.txt" onChange={handleFileChange} />
        <button type="submit" disabled={!file || uploading}>
          {uploading ? "Загрузка..." : "Загрузить"}
        </button>
      </form>
      {result && <p className="muted">{result}</p>}
      {error && <p className="error-text">{error}</p>}
      {children}
    </section>
  );
}

// ---------------------------------------------------------------------------
// The deposit threshold «Звонить!» keeps to
// ---------------------------------------------------------------------------

const DEPOSIT_KINDS: [string, string][] = [
  ["expected2025", "Ожидаемый депозит 2025"],
  ["actual2025", "Фактический депозит 2025"],
  ["sum2023", "Сумма депозитов 2023"],
];

function DepositThreshold() {
  const [kind, setKind] = useState("");
  const [min, setMin] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api
      .get<{ kind: string | null; min: number }>("/contacts/my-deposit")
      .then((res) => {
        setKind(res.kind ?? "");
        setMin(res.min ? res.min.toLocaleString("ru-RU") : "");
      })
      .catch(() => {});
  }, []);

  async function handleSave(e: FormEvent) {
    e.preventDefault();
    setStatus(null);
    setError(null);
    const value = Number(min.replace(/\s/g, "").replace(",", ".") || 0);
    if (!Number.isFinite(value) || value < 0) {
      setError("Укажите сумму числом");
      return;
    }
    try {
      await api.patch("/contacts/my-deposit", { kind: kind || null, min: value });
      setStatus(
        kind
          ? `Выдаются только контакты, где «${DEPOSIT_KINDS.find(([k]) => k === kind)![1]}» от ${value.toLocaleString("ru-RU")} ₽.`
          : "Порог выключен: выдаются все контакты."
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
    }
  }

  return (
    <>
      <h2>Уровень депозитов для звонков</h2>
      <form className="inline-form" onSubmit={handleSave}>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Вид депозита">
          <option value="">Без порога</option>
          {DEPOSIT_KINDS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input
          inputMode="numeric"
          value={min}
          onChange={(e) => setMin(e.target.value)}
          placeholder="от суммы, ₽"
          aria-label="От какой суммы"
          disabled={!kind}
        />
        <button type="submit">Сохранить</button>
      </form>
      <p className="muted">Порог действует на все ваши звонки. Контакты без выбранного депозита при нём не выдаются.</p>
      {status && <p className="muted">{status}</p>}
      {error && <p className="error-text">{error}</p>}
    </>
  );
}

// ---------------------------------------------------------------------------
// A manager's own bases and the «Миксовать» slider
// ---------------------------------------------------------------------------

function mixLabel(mix: number): string {
  if (mix >= 100) return "только общие базы";
  if (mix <= 0) return "только свои базы";
  return `общие ${mix}% / свои ${100 - mix}%`;
}

function OwnBasesSection() {
  const [mix, setMix] = useState(100);
  const [batches, setBatches] = useState<ContactBatch[]>([]);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    api
      .get<{ batches: ContactBatch[] }>("/contacts/my-batches")
      .then((res) => setBatches(res.batches))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить"));
  }, []);

  useEffect(() => {
    load();
    api
      .get<{ mix: number }>("/contacts/my-mix")
      .then((res) => setMix(res.mix))
      .catch(() => {});
  }, [load]);

  function saveMix(value: number) {
    setError(null);
    api.patch("/contacts/my-mix", { mix: value }).catch((err) => {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
    });
  }

  async function handleToggle(b: ContactBatch, active: boolean) {
    setError(null);
    setBatches((prev) => prev.map((x) => (x.id === b.id ? { ...x, isActive: active } : x)));
    try {
      await api.patch(`/contacts/my-batches/${b.id}/active`, { active });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
      load();
    }
  }

  async function handleDelete(b: ContactBatch) {
    if (!window.confirm(`Удалить базу «${b.fileName}»? Невыданные номера будут удалены.`)) return;
    setError(null);
    try {
      await api.delete(`/contacts/my-batches/${b.id}`);
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось удалить");
    }
  }

  const waiting = (b: ContactBatch) => b.counts.NEW ?? 0;

  return (
    <>
      <div className="contacts-top-row">
      <section className="admin-field-card fit-content own-bases-card">
        <h2>Миксовать</h2>
        <div className="own-bases-mix">
          <span className="muted">Свои</span>
          <input
            type="range"
            min={0}
            max={100}
            step={5}
            value={mix}
            aria-label="Миксовать"
            onChange={(e) => setMix(Number(e.target.value))}
            onPointerUp={(e) => saveMix(Number(e.currentTarget.value))}
            onKeyUp={(e) => saveMix(Number(e.currentTarget.value))}
          />
          <span className="muted">Общие</span>
          <strong>{mix}</strong>
          <span className="muted">{mixLabel(mix)}</span>
        </div>
        <p className="muted">0 — звонки только по вашим базам, 100 — только по общим.</p>
      </section>
      <UploadSection onUploaded={load} title="Загрузить свою базу" className="own-bases-card">
        <DepositThreshold />
      </UploadSection>
      </div>

      <div className="contacts-top-row">
      <section className="admin-field-card own-bases-card">
        <h2>Мои базы</h2>
        {error && <p className="error-text">{error}</p>}
        {batches.length === 0 ? (
          <p className="muted">Своих баз пока нет. Загруженная база выдаётся только вам.</p>
        ) : (
          <table className="appeals-table table-auto">
            <thead>
              <tr>
                <th>В прозвоне</th>
                <th>Файл</th>
                <th>Загружена</th>
                <th>Всего</th>
                <th>Осталось</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {batches.map((b) => (
                <tr key={b.id} className={b.isActive ? undefined : "own-base-off"}>
                  <td>
                    {b.archivedAt ? (
                      "в архиве"
                    ) : (
                      <input
                        type="checkbox"
                        checked={b.isActive}
                        aria-label={`Выдавать в прозвон базу «${b.fileName}»`}
                        onChange={(e) => handleToggle(b, e.target.checked)}
                      />
                    )}
                  </td>
                  <td>{b.fileName}</td>
                  <td>{formatDateTime(b.createdAt)}</td>
                  <td>{b.totalCount}</td>
                  <td>{waiting(b)}</td>
                  <td>
                    <button type="button" className="delete-x" title="Удалить" aria-label="Удалить" onClick={() => handleDelete(b)}>
                      <IconTrash width={13} height={13} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </section>
      </div>
    </>
  );
}

// ---------------------------------------------------------------------------
// Uploaded bases
// ---------------------------------------------------------------------------

function BatchesSection({ batches, branches, loading, error, onDeleted }: {
  batches: ContactBatch[];
  // Branches the user can share a base with.
  branches: Branch[];
  loading: boolean;
  error: string | null;
  onDeleted: () => void;
}) {
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [exportingId, setExportingId] = useState<number | null>(null);

  async function handleExport(b: ContactBatch) {
    setExportingId(b.id);
    setActivateError(null);
    try {
      await api.download(`/contacts/batches/${b.id}/export`, `${b.fileName.replace(/\.[^.]+$/, "")}_ндз_и_не_взятые.xlsx`);
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Не удалось выгрузить");
    } finally {
      setExportingId(null);
    }
  }
  const [activateError, setActivateError] = useState<string | null>(null);

  async function handleActivate(id: number, active: boolean) {
    setActivatingId(id);
    setActivateError(null);
    try {
      await api.patch(`/contacts/batches/${id}/active`, { active });
      onDeleted();
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Не удалось активировать базу");
    } finally {
      setActivatingId(null);
    }
  }

  async function handleToggleBranch(b: ContactBatch, id: number) {
    setActivateError(null);
    const branchIds = b.branchIds.includes(id) ? b.branchIds.filter((x) => x !== id) : [...b.branchIds, id];
    try {
      await api.patch(`/contacts/batches/${b.id}/branches`, { branchIds });
      onDeleted();
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Не удалось сохранить филиалы");
    }
  }

  const [staff, setStaff] = useState<{ id: number; fullName: string; branchIds: number[] | null }[]>([]);
  useEffect(() => {
    api
      .get<{ users: { id: number; fullName: string; branchIds: number[] | null }[] }>("/contacts/batch-users")
      .then((res) => setStaff(res.users))
      .catch((err) => setActivateError(err instanceof ApiError ? err.message : "Не удалось загрузить пользователей"));
  }, []);

  async function handleUsers(
    id: number,
    change: { restricted: boolean } | { userId: number; selected: boolean } | { includeAssigned: boolean }
  ) {
    setActivateError(null);
    try {
      await api.patch(`/contacts/batches/${id}/users`, change);
      onDeleted();
    } catch (err) {
      setActivateError(err instanceof ApiError ? err.message : "Не удалось сохранить пользователей");
    }
  }

  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [deleteError, setDeleteError] = useState<string | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [deleteInfo, setDeleteInfo] = useState<string | null>(null);
  const [showArchive, setShowArchive] = useState(false);

  async function handleDelete(id: number) {
    setDeleteError(null);
    setDeleteInfo(null);
    setDeleting(true);
    try {
      const res = await api.delete<{ archived: boolean; removed: number }>(`/contacts/batches/${id}`);
      setConfirmingId(null);
      setDeleteInfo(
        res.archived
          ? `База отправлена в архив и снята с обзвона. Удалено контактов из очереди: ${res.removed}.`
          : `База удалена (контактов: ${res.removed}).`
      );
      onDeleted();
    } catch (err) {
      setDeleteError(err instanceof ApiError ? err.message : "Не удалось удалить базу");
    } finally {
      setDeleting(false);
    }
  }

  const [filter, setFilter] = useState("");
  const [openIds, setOpenIds] = useState<number[]>([]);

  const activeBatches = batches.filter((b) => !b.archivedAt);
  const archivedBatches = batches.filter((b) => b.archivedAt);
  const shownBatches = activeBatches.filter((b) => b.fileName.toLowerCase().includes(filter.trim().toLowerCase()));

  return (
    <section className="admin-field-card contacts-bases own-bases-card">
      <h2>Загруженные базы{activeBatches.length > 0 ? ` (${activeBatches.length})` : ""}</h2>
      <p className="muted">В очередь на прозвон попадают контакты активных баз (можно включить несколько — они выдаются из всех по очереди); при включённом автопереключении по региону — только пока у региона контакта открыто окно обзвона.</p>
      {activateError && <p className="error-text">{activateError}</p>}
      {deleteInfo && <p className="muted">{deleteInfo}</p>}
      {loading && <p className="muted">Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      {!loading && !error && activeBatches.length === 0 && <p className="muted">Баз пока нет.</p>}
      <div className="batch-toolbar">
        <input
          className="batch-filter"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
          placeholder="Найти базу по названию"
          aria-label="Найти базу по названию"
        />
        <ContactFinder onDeleted={onDeleted} />
      </div>
      {!loading &&
        !error &&
        activeBatches.length > 0 &&
        (
          [
            ["В обзвоне", shownBatches.filter((b) => b.isActive)],
            ["Выключены", shownBatches.filter((b) => !b.isActive)],
          ] as const
        ).map(([title, list]) => (
          <div key={title} className="batch-group">
            <h3>
              {title} ({list.length})
            </h3>
            <ul className="batch-rows">
              {list.map((b) => {
                const c = b.counts;
                const remaining = c.NEW ?? 0;
                const worked = Object.entries(c).reduce((sum, [status, n]) => (status === "NEW" ? sum : sum + (n ?? 0)), 0);
                const open = openIds.includes(b.id);
                const nobody = b.restrictedToUsers && b.userIds.length === 0;
                const access = [
                  branches.length > 1
                    ? branches
                        .filter((br) => b.branchIds.includes(br.id))
                        .map((br) => br.name)
                        .join(", ")
                    : "",
                  b.restrictedToUsers ? (nobody ? "никому не выдаётся" : `выбрано: ${b.userIds.length}`) : "все пользователи",
                ]
                  .filter(Boolean)
                  .join(" · ");
                return (
                  <li key={b.id} className={`batch-row${b.isActive ? " batch-row-active" : ""}`}>
                    <div className="batch-row-head">
                      <div className="batch-row-name">
                        <strong>{b.fileName}</strong>
                        <span className="muted">
                          {b.totalCount} шт. · {formatDateTime(b.createdAt)} ·{" "}
                          <EmployeeNameButton id={b.uploadedBy.id} fullName={b.uploadedBy.fullName} />
                        </span>
                      </div>
                      <dl className="batch-numbers">
                        {(
                          [
                            ["В очереди", remaining],
                            ["Передал", c.REACHED ?? 0],
                            ["Недозвон", c.NOT_REACHED ?? 0],
                          ] as const
                        ).map(([label, value]) => (
                          <div key={label}>
                            <dt className="muted">{label}</dt>
                            <dd>{value}</dd>
                          </div>
                        ))}
                      </dl>
                      <div className="batch-row-actions">
                        <button
                          type="button"
                          className={b.isActive ? "secondary" : ""}
                          disabled={activatingId === b.id}
                          onClick={() => handleActivate(b.id, !b.isActive)}
                        >
                          {activatingId === b.id ? "..." : b.isActive ? "Выключить" : "Включить"}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          aria-expanded={open}
                          onClick={() => setOpenIds(open ? openIds.filter((id) => id !== b.id) : [...openIds, b.id])}
                        >
                          Доступ {open ? "▴" : "▾"}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          disabled={exportingId === b.id}
                          onClick={() => handleExport(b)}
                          title="Excel: НДЗ и не взятые в работу"
                        >
                          {exportingId === b.id ? "..." : "Выгрузить НДЗ"}
                        </button>
                        <button
                          type="button"
                          className="delete-x"
                          title="Удалить базу"
                          aria-label="Удалить базу"
                          onClick={() => setConfirmingId(b.id)}
                        >
                          <IconTrash width={13} height={13} />
                        </button>
                      </div>
                    </div>
                    <div className={nobody ? "error-text batch-row-access" : "muted batch-row-access"}>{access}</div>

                    {confirmingId === b.id && (
                      <div className="batch-row-confirm">
                        <span>
                          {worked > 0
                            ? `В базе «${b.fileName}» уже обработано контактов: ${worked}. Она уйдёт в архив и будет снята с обзвона, а ${remaining} контактов из очереди удалятся.`
                            : `Удалить базу «${b.fileName}» (${b.totalCount} шт.)?`}
                        </span>
                        <button type="button" className="btn-cancel" disabled={deleting} onClick={() => handleDelete(b.id)}>
                          {deleting ? "Удаление..." : worked > 0 ? "Да, в архив" : "Да, удалить"}
                        </button>
                        <button
                          type="button"
                          className="secondary"
                          onClick={() => {
                            setConfirmingId(null);
                            setDeleteError(null);
                          }}
                        >
                          Отмена
                        </button>
                        {deleteError && <p className="error-text">{deleteError}</p>}
                      </div>
                    )}

                    {open && (
                      <div className="batch-access">
                        {branches.length > 1 && (
                          <fieldset>
                            <legend>Доступна филиалам</legend>
                            {branches.map((br) => (
                              <label key={br.id}>
                                <input type="checkbox" checked={b.branchIds.includes(br.id)} onChange={() => handleToggleBranch(b, br.id)} />
                                {br.name}
                              </label>
                            ))}
                          </fieldset>
                        )}
                        <fieldset>
                          <legend>Кому выдаётся</legend>
                          <label>
                            <input type="radio" checked={!b.restrictedToUsers} onChange={() => handleUsers(b.id, { restricted: false })} />
                            Всем пользователям
                          </label>
                          <label>
                            <input type="radio" checked={b.restrictedToUsers} onChange={() => handleUsers(b.id, { restricted: true })} />
                            Только выбранным
                          </label>
                          {!b.restrictedToUsers && (
                            <label>
                              <input
                                type="checkbox"
                                checked={b.includeAssigned}
                                onChange={(e) => handleUsers(b.id, { includeAssigned: e.target.checked })}
                              />
                              Выдавать и тем, у кого есть свои базы
                            </label>
                          )}
                        </fieldset>
                        {b.restrictedToUsers && (
                          <fieldset className="batch-access-users">
                            <legend>Кто прозванивает</legend>
                            {staff
                              .filter((u) => u.branchIds === null || u.branchIds.some((id) => b.branchIds.includes(id)))
                              .map((u) => (
                                <label key={u.id}>
                                  <input
                                    type="checkbox"
                                    checked={b.userIds.includes(u.id)}
                                    onChange={(e) => handleUsers(b.id, { userId: u.id, selected: e.target.checked })}
                                  />
                                  {u.fullName}
                                </label>
                              ))}
                          </fieldset>
                        )}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      {!loading && !error && archivedBatches.length > 0 && (
        <div>
          <button type="button" className="secondary" onClick={() => setShowArchive((v) => !v)}>
            {showArchive ? "Скрыть архив" : `Архив (${archivedBatches.length})`}
          </button>
          {showArchive && (
            <ul className="admin-option-list batch-list">
              {archivedBatches.map((b) => (
                <li key={b.id}>
                  <span>
                    {b.fileName} — {b.totalCount} шт., {formatDateTime(b.createdAt)}
                    <br />
                    <span className="muted">
                      в архиве с {formatDateTime(b.archivedAt!)}, передал: {b.counts.REACHED ?? 0}, недозвон:{" "}
                      {b.counts.NOT_REACHED ?? 0}, отказ: {b.counts.DECLINED ?? 0}
                    </span>
                  </span>
                  <button className="secondary" disabled={exportingId === b.id} onClick={() => handleExport(b)}>
                    {exportingId === b.id ? "..." : "Выгрузить НДЗ"}
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Region / call-window summary
// ---------------------------------------------------------------------------

function RegionSummarySection({ reloadKey, onToggled }: { reloadKey: unknown; onToggled: () => void }) {
  const [groups, setGroups] = useState<RegionSummaryGroup[]>([]);
  const [enabled, setEnabled] = useState(true);
  const [switching, setSwitching] = useState(false);
  const [skipNoLocation, setSkipNoLocation] = useState(false);
  const [noLocation, setNoLocation] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    api
      .get<{ enabled: boolean; skipNoLocation: boolean; noLocation: number; groups: RegionSummaryGroup[] }>("/contacts/region-summary")
      .then((res) => {
        setGroups(res.groups);
        setEnabled(res.enabled);
        setSkipNoLocation(res.skipNoLocation);
        setNoLocation(res.noLocation);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить сводку"));
  }, [reloadKey]);

  async function handleToggle(next: boolean) {
    setSwitching(true);
    setError(null);
    try {
      await api.patch("/contacts/call-windows", { enabled: next });
      setEnabled(next);
      onToggled();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось переключить");
    } finally {
      setSwitching(false);
    }
  }

  async function handleSkipNoLocation(next: boolean) {
    setSwitching(true);
    setError(null);
    try {
      await api.patch("/contacts/skip-no-location", { enabled: next });
      setSkipNoLocation(next);
      onToggled();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось переключить");
    } finally {
      setSwitching(false);
    }
  }

  function toggle(g: string) {
    setOpen((prev) => {
      const next = new Set(prev);
      if (next.has(g)) next.delete(g);
      else next.add(g);
      return next;
    });
  }

  const total = groups.reduce((sum, g) => sum + g.total, 0);
  return (
    <section className="admin-field-card fit-content">
      <h2>Контакты по регионам и времени обзвона</h2>
      <label className="region-switch">
        <input type="checkbox" checked={enabled} disabled={switching} onChange={(e) => handleToggle(e.target.checked)} />
        Автоматически включать регионы по времени
      </label>
      <label className="region-switch">
        <input
          type="checkbox"
          checked={skipNoLocation}
          disabled={switching}
          onChange={(e) => handleSkipNoLocation(e.target.checked)}
        />
        Не выдавать контакты без региона и адреса (в активных базах таких: {noLocation})
      </label>
      <p className="muted">
        {enabled
          ? "Контакт попадает в очередь, только пока у его региона открыто окно обзвона."
          : "Выключено: в очередь идут контакты активных баз в любое время, окна не учитываются."}{" "}
        Только контакты, ещё не взятые в работу. Время — киевское (как у ТФ). Всего: {total}.
      </p>
      {error && <p className="error-text">{error}</p>}
      {groups.length > 0 && (
        <table className="appeals-table table-auto region-summary">
          <thead>
            <tr>
              <th>Регион</th>
              <th className="col-num">Всего</th>
              <th className="col-num">В активных базах</th>
            </tr>
          </thead>
          <tbody>
            {groups.map((g) => (
              <Fragment key={g.group}>
                <tr className="region-summary-group" onClick={() => toggle(g.group)}>
                  <td>
                    {open.has(g.group) ? "▾" : "▸"} <strong>{g.label}</strong>
                    <br />
                    <span className="muted">
                      {g.windowText}
                      {enabled && (
                        <>
                          {" "}·{" "}
                          <span className={g.openNow ? "region-open" : "region-closed"}>
                            {g.openNow ? "окно открыто" : "окно закрыто"}
                          </span>
                        </>
                      )}
                    </span>
                  </td>
                  <td className="col-num">{g.total}</td>
                  <td className="col-num">{g.inActive}</td>
                </tr>
                {open.has(g.group) &&
                  g.regions.map((r) => (
                    <tr key={g.group + r.region}>
                      <td className="region-summary-name">{r.region}</td>
                      <td className="col-num">{r.total}</td>
                      <td className="col-num">{r.inActive}</td>
                    </tr>
                  ))}
              </Fragment>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// СФР offices — summary card + editor modal
// ---------------------------------------------------------------------------
// Personal bases an admin uploads for a manager
// ---------------------------------------------------------------------------

type PersonalBatch = ContactBatch & { ownerId: number; ownerName: string };
type Manager = { id: number; fullName: string; sharedMix: number; depositKind: string | null; depositMin: number | null };

// One manager's «Звонить!» settings, changed by an admin.
function ManagerSettings({ manager, onSaved }: { manager: Manager; onSaved: () => void }) {
  const [mix, setMix] = useState(manager.sharedMix);
  const [kind, setKind] = useState(manager.depositKind ?? "");
  const [min, setMin] = useState(manager.depositMin ? manager.depositMin.toLocaleString("ru-RU") : "");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function save(change: { mix: number } | { deposit: { kind: string | null; min: number } }) {
    setStatus(null);
    setError(null);
    try {
      await api.patch(`/contacts/managers/${manager.id}/settings`, change);
      setStatus("Сохранено. Действует со следующего звонка.");
      onSaved();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
    }
  }

  // Only a real move is saved, so a stray key press doesn't write anything.
  function saveMix(value: number) {
    if (value !== manager.sharedMix) save({ mix: value });
  }

  function saveDeposit(e: FormEvent) {
    e.preventDefault();
    const value = Number(min.replace(/\s/g, "").replace(",", ".") || 0);
    if (!Number.isFinite(value) || value < 0) {
      setStatus(null);
      setError("Укажите сумму числом");
      return;
    }
    save({ deposit: { kind: kind || null, min: value } });
  }

  return (
    <div className="manager-settings">
      <h4>Миксовать</h4>
      <div className="own-bases-mix">
        <span className="muted">Свои</span>
        <input
          type="range"
          min={0}
          max={100}
          step={5}
          value={mix}
          aria-label={`Миксовать: ${manager.fullName}`}
          onChange={(e) => setMix(Number(e.target.value))}
          onPointerUp={(e) => saveMix(Number(e.currentTarget.value))}
          onKeyUp={(e) => saveMix(Number(e.currentTarget.value))}
        />
        <span className="muted">Общие</span>
        <strong>{mix}</strong>
        <span className="muted">{mixLabel(mix)}</span>
      </div>
      <h4>Уровень депозитов для звонков</h4>
      <form className="inline-form" onSubmit={saveDeposit}>
        <select value={kind} onChange={(e) => setKind(e.target.value)} aria-label="Вид депозита">
          <option value="">Без порога</option>
          {DEPOSIT_KINDS.map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
        <input
          inputMode="numeric"
          value={min}
          onChange={(e) => setMin(e.target.value)}
          placeholder="от суммы, ₽"
          aria-label="От какой суммы"
          disabled={!kind}
        />
        <button type="submit">Сохранить</button>
      </form>
      {status && <p className="muted">{status}</p>}
      {error && <p className="error-text">{error}</p>}
    </div>
  );
}

function depositSummary(m: Manager): string {
  const label = DEPOSIT_KINDS.find(([k]) => k === m.depositKind)?.[1];
  return label ? `${label} от ${(m.depositMin ?? 0).toLocaleString("ru-RU")} ₽` : "без порога депозита";
}

function ManagerBasesSection() {
  const [managers, setManagers] = useState<Manager[]>([]);
  const [managerId, setManagerId] = useState("");
  const [batches, setBatches] = useState<PersonalBatch[]>([]);
  const [openIds, setOpenIds] = useState<number[]>([]);
  const [confirmingId, setConfirmingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  const fail = (err: unknown) => setError(err instanceof ApiError ? err.message : "Не удалось выполнить");

  function loadManagers() {
    api.get<{ managers: Manager[] }>("/contacts/managers").then((res) => setManagers(res.managers)).catch(fail);
  }

  function load() {
    api.get<{ batches: PersonalBatch[] }>("/contacts/personal-batches").then((res) => setBatches(res.batches)).catch(fail);
  }

  useEffect(() => {
    loadManagers();
    load();
  }, []);

  async function toggle(b: PersonalBatch) {
    setError(null);
    try {
      await api.patch(`/contacts/personal-batches/${b.id}/active`, { active: !b.isActive });
    } catch (err) {
      fail(err);
    }
    load();
  }

  async function remove(id: number) {
    setError(null);
    try {
      await api.delete(`/contacts/personal-batches/${id}`);
      setConfirmingId(null);
      load();
    } catch (err) {
      fail(err);
    }
  }

  const manager = managers.find((m) => String(m.id) === managerId);
  const current = batches.filter((b) => !b.archivedAt);

  // The branch's managers, then whoever else still owns a base here.
  const owners: { id: number; fullName: string; settings: Manager | null }[] = [
    ...managers.map((m) => ({ id: m.id, fullName: m.fullName, settings: m })),
    ...[...new Map(current.map((b) => [b.ownerId, b.ownerName]))]
      .filter(([id]) => !managers.some((m) => m.id === id))
      .map(([id, fullName]) => ({ id, fullName, settings: null })),
  ];

  function renderBatch(b: PersonalBatch) {
    const own = b.uploadedBy.id === b.ownerId;
    return (
      <li key={b.id} className={`batch-row${b.isActive ? " batch-row-active" : ""}`}>
        <div className="batch-row-head">
          <div className="batch-row-name">
            <strong>{b.fileName}</strong>
            <span className="muted">
              {b.totalCount} шт. · {formatDateTime(b.createdAt)} · {own ? "загрузил сам менеджер" : "загрузил админ"} ·{" "}
              {b.isActive ? "в прозвоне" : "выключена"}
            </span>
          </div>
          <dl className="batch-numbers">
            {(
              [
                ["В очереди", b.counts.NEW ?? 0],
                ["Передал", b.counts.REACHED ?? 0],
                ["Недозвон", b.counts.NOT_REACHED ?? 0],
              ] as const
            ).map(([label, value]) => (
              <div key={label}>
                <dt className="muted">{label}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
          <div className="batch-row-actions">
            <button type="button" className={b.isActive ? "secondary" : ""} onClick={() => toggle(b)}>
              {b.isActive ? "Выключить" : "Включить"}
            </button>
            {!own && (
              <button type="button" className="delete-x" title="Удалить базу" aria-label="Удалить базу" onClick={() => setConfirmingId(b.id)}>
                <IconTrash width={13} height={13} />
              </button>
            )}
          </div>
        </div>
        {confirmingId === b.id && (
          <div className="batch-row-confirm">
            <span>Удалить базу «{b.fileName}» у менеджера {b.ownerName}? Уже обработанные контакты останутся в статистике.</span>
            <button type="button" className="btn-cancel" onClick={() => remove(b.id)}>
              Да, удалить
            </button>
            <button type="button" className="secondary" onClick={() => setConfirmingId(null)}>
              Отмена
            </button>
          </div>
        )}
      </li>
    );
  }

  return (
    <section className="admin-field-card contacts-bases own-bases-card">
      <h2>Личная база для менеджера</h2>
      <p className="muted">База появится у менеджера в его личных базах и будет выдаваться только ему.</p>
      <label className="manager-base-pick">
        Менеджер
        <select value={managerId} onChange={(e) => setManagerId(e.target.value)}>
          <option value="">— выберите —</option>
          {managers.map((m) => (
            <option key={m.id} value={m.id}>
              {m.fullName}
            </option>
          ))}
        </select>
      </label>
      {managers.length === 0 && <p className="muted">В выбранном филиале нет менеджеров (или не выбран филиал).</p>}
      {manager && manager.sharedMix >= 100 && (
        <p className="error-text">
          У менеджера «Миксовать» сейчас 100% общих баз — номера из личной базы не выдаются. Сдвиньте его ползунок в сторону «Свои» ниже.
        </p>
      )}
      {manager && <UploadSection key={manager.id} title={`Файл для: ${manager.fullName}`} ownerId={manager.id} onUploaded={load} />}
      {error && <p className="error-text">{error}</p>}

      <div className="batch-group">
        <h3>Менеджеры: базы и настройки</h3>
        <ul className="batch-rows">
          {owners.map((o) => {
            const list = current.filter((b) => b.ownerId === o.id);
            const open = openIds.includes(o.id);
            const active = list.filter((b) => b.isActive).length;
            return (
              <li key={o.id} className={`batch-row${active > 0 ? " batch-row-active" : ""}`}>
                <div className="batch-row-head">
                  <div className="batch-row-name">
                    <strong>{o.fullName}</strong>
                    <span className="muted">
                      {list.length > 0 ? `баз: ${list.length}, в прозвоне: ${active}` : "личных баз нет"}
                      {o.settings ? ` · ${mixLabel(o.settings.sharedMix)} · ${depositSummary(o.settings)}` : " · не менеджер этого филиала"}
                    </span>
                  </div>
                  <div className="batch-row-actions">
                    <button
                      type="button"
                      className="secondary"
                      aria-expanded={open}
                      onClick={() => setOpenIds(open ? openIds.filter((id) => id !== o.id) : [...openIds, o.id])}
                    >
                      {open ? "Свернуть ▴" : "Настроить ▾"}
                    </button>
                  </div>
                </div>
                {open && (
                  <div className="manager-panel">
                    {o.settings && <ManagerSettings manager={o.settings} onSaved={loadManagers} />}
                    <h4>Личные базы</h4>
                    {list.length === 0 ? <p className="muted">Пока нет.</p> : <ul className="batch-rows">{list.map(renderBatch)}</ul>}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      </div>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

type ContactsTab = "bases" | "personal" | "live" | "regions" | "phone";

const CONTACTS_TABS: [ContactsTab, string][] = [
  ["bases", "Базы"],
  ["personal", "Личные базы"],
  ["live", "Сейчас звонят"],
  ["regions", "Частота регионов"],
  ["phone", "Телефония"],
];

export function ContactsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPERADMIN";

  // Defaults to enabled so the page doesn't flash a "disabled" message while
  // /branches/mine is still loading — the backend enforces the flag anyway.
  const [moduleEnabled, setModuleEnabled] = useState(true);
  const [innModuleEnabled, setInnModuleEnabled] = useState(false);
  const [myBranches, setMyBranches] = useState<Branch[]>([]);

  const [batches, setBatches] = useState<ContactBatch[]>([]);
  const [batchesLoading, setBatchesLoading] = useState(isAdmin);
  const [batchesError, setBatchesError] = useState<string | null>(null);

  const [tab, setTab] = useState<ContactsTab>(
    () => CONTACTS_TABS.find(([id]) => id === sessionStorage.getItem("contactsTab"))?.[0] ?? "bases"
  );

  function loadBatches() {
    if (!isAdmin) return;
    setBatchesError(null);
    api
      .get<{ batches: ContactBatch[] }>("/contacts/batches")
      .then((res) => setBatches(res.batches))
      .catch((err) => setBatchesError(err instanceof ApiError ? err.message : "Не удалось загрузить"))
      .finally(() => setBatchesLoading(false));
  }

  useEffect(() => {
    loadBatches();
    api
      .get<{ branches: Branch[] }>("/branches/mine")
      .then((res) => {
        setMyBranches(res.branches);
        const activeId = getActiveBranchId();
        const active = activeId
          ? res.branches.find((b) => b.id === activeId)
          : res.branches.length === 1
            ? res.branches[0]
            : null;
        if (active) {
          setModuleEnabled(active.contactsEnabled);
          setInnModuleEnabled(active.innEnabled);
        }
      })
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);


  if (!user) return null;

  const isNewUi = user.uiVersion === "new";

  function selectTab(next: ContactsTab) {
    sessionStorage.setItem("contactsTab", next);
    setTab(next);
  }

  const pageBody = (
    <div className="page">
      <header className="page-header">
        <div>
          <div className="page-title-row">
            <h1>Прозвон</h1>
            <BranchSwitcher />
          </div>
          <p className="muted">Загруженные базы клиентов и очередь на обзвон.</p>
        </div>
        {!isNewUi && (
          <div className="header-actions">
            <Link to="/" className="icon-link" title="К трубкам" aria-label="К трубкам">
              <IconBack />
            </Link>
          </div>
        )}
      </header>

      {!isNewUi && innModuleEnabled && <InnModule />}

      {!moduleEnabled ? (
        <p className="empty-state">
          Модуль «Прозвон» отключён для этого филиала — обратитесь к суперадминистратору.
        </p>
      ) : (
        <>
          {isAdmin ? (
            <>
              <div className="contacts-tabs" role="tablist">
                {CONTACTS_TABS.map(([id, label]) => (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={tab === id}
                    className={tab === id ? "" : "secondary"}
                    onClick={() => selectTab(id)}
                  >
                    {label}
                  </button>
                ))}
              </div>
              {tab === "bases" && (
                <>
                  <div className="contacts-top-row">
                    <UploadSection onUploaded={loadBatches} />
                  </div>
                  <BatchesSection
                    batches={batches}
                    branches={myBranches}
                    loading={batchesLoading}
                    error={batchesError}
                    onDeleted={loadBatches}
                  />
                </>
              )}
              {tab === "personal" && <ManagerBasesSection />}
              {tab === "live" && <LiveCalls />}
              {tab === "phone" && <BranchTelephonySection me={user} />}
              {tab === "regions" && (
                <div className="contacts-regions">
                  <RegionWeights />
                  <RegionSummarySection reloadKey={batches} onToggled={loadBatches} />
                </div>
              )}
            </>
          ) : (
            <>
              <OwnBasesSection />
              <MyTelephonySection />
              <p className="own-bases-card">Звонки выдаются по кнопке «Звонить!» на странице трубок.</p>
            </>
          )}
        </>
      )}
    </div>
  );

  return isNewUi ? <AppShell active="contacts">{pageBody}</AppShell> : pageBody;
}
