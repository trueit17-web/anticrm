import { ChangeEvent, Fragment, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Link } from "react-router-dom";
import { useAuth } from "../auth/AuthContext";
import { api, ApiError, getActiveBranchId } from "../api/client";
import { Branch, Contact, ContactBatch, PetConfig, RegionSummaryGroup, SocialFundOffice } from "../types";
import { parseExtraInfo } from "../lib/contactExtraInfo";
import { ContactFinder } from "../components/ContactFinder";
import { formatMoney } from "../lib/money";
import { BranchSwitcher } from "../components/BranchSwitcher";
import { IconBack, IconCheck, IconTrash, IconX } from "../components/icons";
import { InnModule } from "../components/inn/InnModule";
import { EmployeeNameButton } from "../components/EmployeeCard";
import { PetContactsAssistant } from "../components/pet/PetContactsAssistant";
import { AppShell } from "../components/shell/AppShell";

function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString("ru-RU", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
}

// ---------------------------------------------------------------------------
// Upload
// ---------------------------------------------------------------------------

function UploadSection({ onUploaded }: { onUploaded: () => void }) {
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
      const res = await api.upload<{
        batch: ContactBatch | null;
        summary: { parsed: number; added: number; duplicatesInFile: number; alreadyInBranch: number; excludedRegion: number };
      }>("/contacts/upload", formData);
      const s = res.summary;
      let msg = `Добавлено ${s.added} из ${s.parsed} номеров.`;
      const skipped: string[] = [];
      if (s.duplicatesInFile > 0) skipped.push(`дубликатов в файле — ${s.duplicatesInFile}`);
      if (s.alreadyInBranch > 0) skipped.push(`уже в базе — ${s.alreadyInBranch}`);
      if (s.excludedRegion > 0) skipped.push(`Крым, Донецк, Харьков — ${s.excludedRegion}`);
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
    <section className="admin-field-card fit-content">
      <h2>Загрузить базу</h2>
      <form className="inline-form" onSubmit={handleUpload}>
        <input type="file" accept=".csv,.xlsx,.txt" onChange={handleFileChange} />
        <button type="submit" disabled={!file || uploading}>
          {uploading ? "Загрузка..." : "Загрузить"}
        </button>
      </form>
      {result && <p className="muted">{result}</p>}
      {error && <p className="error-text">{error}</p>}
    </section>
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

  const activeBatches = batches.filter((b) => !b.archivedAt);
  const archivedBatches = batches.filter((b) => b.archivedAt);

  return (
    <section className="admin-field-card contacts-bases">
      <h2>Загруженные базы{activeBatches.length > 0 ? ` (${activeBatches.length})` : ""}</h2>
      <p className="muted">В очередь на прозвон попадают контакты активных баз (можно включить несколько — они выдаются из всех по очереди); при включённом автопереключении по региону — только пока у региона контакта открыто окно обзвона.</p>
      {activateError && <p className="error-text">{activateError}</p>}
      {deleteInfo && <p className="muted">{deleteInfo}</p>}
      {loading && <p className="muted">Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      {!loading && !error && activeBatches.length === 0 && <p className="muted">Баз пока нет.</p>}
      {!loading && !error && activeBatches.length > 0 && (
        <div className="batches-scroll">
          <ul className="admin-option-list batch-list">
            {activeBatches.map((b) => {
              const c = b.counts;
              const reached = c.REACHED ?? 0;
              const notReached = c.NOT_REACHED ?? 0;
              const declined = c.DECLINED ?? 0;
              const callback = c.CALLBACK ?? 0;
              const inProgress = c.IN_PROGRESS ?? 0;
              const remaining = c.NEW ?? 0;
              const worked = Object.entries(c).reduce((sum, [status, n]) => (status === "NEW" ? sum : sum + (n ?? 0)), 0);
              return (
                <li key={b.id} className="batch-card">
                  <span className="batch-info">
                    <span className="batch-title">
                      <strong>{b.fileName}</strong>
                      {b.isActive && <span className="batch-active-badge">● Активная</span>}
                    </span>
                    <span className="muted batch-meta">
                      {b.totalCount} шт. · {formatDateTime(b.createdAt)} ·{" "}
                      <EmployeeNameButton id={b.uploadedBy.id} fullName={b.uploadedBy.fullName} />
                    </span>
                    <span className="batch-stats">
                      {(
                        [
                          ["В очереди", remaining],
                          ["В работе", inProgress],
                          ["Передал", reached],
                          ["Недозвон", notReached],
                          ["Отказ", declined],
                          ["Перезвонить", callback],
                        ] as const
                      ).map(([label, value]) => (
                        <span key={label} className="batch-stat">
                          <span className="muted">{label}</span>
                          <strong>{value}</strong>
                        </span>
                      ))}
                    </span>
                    {branches.length > 1 && (
                      <span className="batch-branches">
                        <span className="muted">Доступна филиалам: </span>
                        {branches.map((br) => (
                          <label key={br.id}>
                            <input type="checkbox" checked={b.branchIds.includes(br.id)} onChange={() => handleToggleBranch(b, br.id)} />
                            {br.name}
                          </label>
                        ))}
                      </span>
                    )}
                    <span className="batch-branches">
                      <span className="muted">Прозванивают: </span>
                      {b.restrictedToUsers ? "только выбранные " : "все пользователи "}
                      <button type="button" className="secondary" onClick={() => handleUsers(b.id, { restricted: !b.restrictedToUsers })}>
                        {b.restrictedToUsers ? "Открыть всем" : "Убрать у всех и выбрать"}
                      </button>
                    </span>
                    {!b.restrictedToUsers && (
                      <span className="batch-branches">
                        <label>
                          <input
                            type="checkbox"
                            checked={b.includeAssigned}
                            onChange={(e) => handleUsers(b.id, { includeAssigned: e.target.checked })}
                          />
                          Выдавать и тем, у кого есть свои базы
                        </label>
                      </span>
                    )}
                    {b.restrictedToUsers && (
                      <span className="batch-branches">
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
                        {b.userIds.length === 0 && <span className="error-text">Никто не выбран — база никому не выдаётся.</span>}
                      </span>
                    )}
                    {confirmingId === b.id && deleteError && <p className="error-text">{deleteError}</p>}
                  </span>
                  {confirmingId === b.id ? (
                    <span className="admin-option-actions">
                      <span className="muted">
                        {worked > 0
                          ? `В базе «${b.fileName}» уже обработано контактов: ${worked}. Она уйдёт в архив и будет снята с обзвона, а ${remaining} контактов из очереди удалятся.`
                          : `Удалить базу «${b.fileName}» (${b.totalCount} шт.)?`}
                      </span>
                      <button className="secondary" disabled={deleting} onClick={() => handleDelete(b.id)}>
                        {deleting ? "Удаление..." : worked > 0 ? "Да, в архив" : "Да, удалить"}
                      </button>
                      <button
                        className="secondary"
                        onClick={() => {
                          setConfirmingId(null);
                          setDeleteError(null);
                        }}
                      >
                        Отмена
                      </button>
                    </span>
                  ) : (
                    <span className="admin-option-actions">
                    <button className="secondary" disabled={activatingId === b.id} onClick={() => handleActivate(b.id, !b.isActive)}>
                      {activatingId === b.id ? "..." : b.isActive ? "Снять с обзвона" : "Активировать"}
                    </button>
                    <button className="secondary" disabled={exportingId === b.id} onClick={() => handleExport(b)} title="Excel: НДЗ и не взятые в работу">
                      {exportingId === b.id ? "..." : "Выгрузить НДЗ"}
                    </button>
                    <button
                      className="delete-x"
                      title="Удалить базу"
                      aria-label="Удалить базу"
                      onClick={() => setConfirmingId(b.id)}
                    >
                      <IconTrash width={13} height={13} />
                    </button>
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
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
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState<Set<string>>(new Set());

  useEffect(() => {
    api
      .get<{ enabled: boolean; groups: RegionSummaryGroup[] }>("/contacts/region-summary")
      .then((res) => {
        setGroups(res.groups);
        setEnabled(res.enabled);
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

function SfrRow({ office, onChanged }: { office: SocialFundOffice; onChanged: () => void }) {
  const [city, setCity] = useState(office.city);
  const [address, setAddress] = useState(office.address);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmDel, setConfirmDel] = useState(false);
  const dirty = city !== office.city || address !== office.address;

  async function save() {
    if (!city.trim() || !address.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api.patch(`/contacts/social-fund-offices/${office.id}`, { city: city.trim(), address: address.trim() });
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
    } finally {
      setBusy(false);
    }
  }

  async function del() {
    setBusy(true);
    setError(null);
    try {
      await api.delete(`/contacts/social-fund-offices/${office.id}`);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось удалить");
      setBusy(false);
    }
  }

  return (
    <tr>
      <td>
        <input value={city} onChange={(e) => setCity(e.target.value)} disabled={busy} />
      </td>
      <td>
        <input value={address} onChange={(e) => setAddress(e.target.value)} disabled={busy} />
      </td>
      <td className="sfr-row-actions">
        <button className="btn-save" onClick={save} disabled={busy || !dirty} title="Сохранить" aria-label="Сохранить">
          <IconCheck width={14} height={14} />
        </button>
        {confirmDel ? (
          <>
            <button className="secondary" onClick={del} disabled={busy}>
              Да
            </button>
            <button className="secondary" onClick={() => setConfirmDel(false)} disabled={busy}>
              Нет
            </button>
          </>
        ) : (
          <button className="delete-x" onClick={() => setConfirmDel(true)} title="Удалить" aria-label="Удалить">
            <IconTrash width={13} height={13} />
          </button>
        )}
        {error && <span className="error-text">{error}</span>}
      </td>
    </tr>
  );
}

function SfrEditorModal({ onClose, onChanged }: { onClose: () => void; onChanged: () => void }) {
  const [search, setSearch] = useState("");
  const [offices, setOffices] = useState<SocialFundOffice[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [newCity, setNewCity] = useState("");
  const [newAddress, setNewAddress] = useState("");
  const [adding, setAdding] = useState(false);
  const [addError, setAddError] = useState<string | null>(null);

  const load = useCallback((q: string) => {
    setLoading(true);
    setError(null);
    api
      .get<{ offices: SocialFundOffice[]; hasMore: boolean }>(
        `/contacts/social-fund-offices/search?search=${encodeURIComponent(q)}`
      )
      .then((r) => {
        setOffices(r.offices);
        setHasMore(r.hasMore);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить"))
      .finally(() => setLoading(false));
  }, []);

  // Debounced search — a keystroke waits 300 ms before hitting the server.
  useEffect(() => {
    const t = setTimeout(() => load(search), 300);
    return () => clearTimeout(t);
  }, [search, load]);

  function refresh() {
    load(search);
    onChanged();
  }

  async function handleAdd(e: FormEvent) {
    e.preventDefault();
    if (!newCity.trim() || !newAddress.trim()) return;
    setAdding(true);
    setAddError(null);
    try {
      await api.post("/contacts/social-fund-offices", { city: newCity.trim(), address: newAddress.trim() });
      setNewCity("");
      setNewAddress("");
      refresh();
    } catch (err) {
      setAddError(err instanceof ApiError ? err.message : "Не удалось добавить");
    } finally {
      setAdding(false);
    }
  }

  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal-card modal-card-wide call-card" onClick={(e) => e.stopPropagation()}>
        <button type="button" className="call-card-close" onClick={onClose} aria-label="Закрыть">
          <IconX width={18} height={18} />
        </button>
        <h2>Адреса СФР по городам</h2>
        <p className="muted">
          Город → адрес местного соц. фонда для карточки звонка. Почтовый индекс в адресе не нужен —
          он убирается автоматически.
        </p>

        <form className="inline-form" onSubmit={handleAdd}>
          <input placeholder="Город" value={newCity} onChange={(e) => setNewCity(e.target.value)} />
          <input placeholder="Адрес СФР" value={newAddress} onChange={(e) => setNewAddress(e.target.value)} />
          <button type="submit" className="btn-save" disabled={adding}>
            <IconCheck width={15} height={15} />
            {adding ? "..." : "Добавить"}
          </button>
        </form>
        {addError && <p className="error-text">{addError}</p>}

        <input
          className="sfr-search"
          placeholder="Поиск по городу или адресу…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />

        {loading && <p className="muted">Загрузка…</p>}
        {error && <p className="error-text">{error}</p>}
        {!loading && !error && offices.length === 0 && <p className="empty-state">Ничего не найдено.</p>}
        {!loading && !error && offices.length > 0 && (
          <div className="table-scroll sfr-table-scroll">
            <table className="appeals-table table-auto">
              <thead>
                <tr>
                  <th>Город</th>
                  <th>Адрес</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                {offices.map((o) => (
                  <SfrRow key={o.id} office={o} onChanged={refresh} />
                ))}
              </tbody>
            </table>
          </div>
        )}
        {hasMore && (
          <p className="muted">Показаны первые 100 — уточните поиск, чтобы найти остальные.</p>
        )}
      </div>
    </div>
  );
}

function SocialFundOfficesSection({ count, loading, error, onChanged }: {
  count: number | null;
  loading: boolean;
  error: string | null;
  onChanged: () => void;
}) {
  const [downloading, setDownloading] = useState(false);
  const [downloadError, setDownloadError] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const importInputRef = useRef<HTMLInputElement>(null);
  const [importing, setImporting] = useState(false);
  const [importMsg, setImportMsg] = useState<string | null>(null);

  async function handleImport(e: ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    setImporting(true);
    setImportMsg(null);
    setDownloadError(null);
    try {
      const formData = new FormData();
      formData.append("file", file);
      const r = await api.upload<{ added: number; updated: number; skipped: number }>(
        "/contacts/social-fund-offices/import",
        formData
      );
      setImportMsg(`Добавлено ${r.added}, обновлено ${r.updated}, пропущено ${r.skipped}.`);
      onChanged();
    } catch (err) {
      setDownloadError(err instanceof ApiError ? err.message : "Не удалось загрузить CSV");
    } finally {
      setImporting(false);
    }
  }

  async function handleDownload() {
    setDownloading(true);
    setDownloadError(null);
    try {
      await api.download("/contacts/social-fund-offices/export", "sfr_offices.csv");
    } catch (err) {
      setDownloadError(err instanceof ApiError ? err.message : "Не удалось скачать");
    } finally {
      setDownloading(false);
    }
  }

  return (
    <section className="admin-field-card fit-content">
      <h2>Города — адреса СФР{!loading && !error ? ` (${count ?? 0})` : ""}</h2>
      {loading && <p className="muted">Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      <div className="inline-form">
        <button type="button" onClick={() => setEditing(true)}>
          Редактировать таблицу
        </button>
        <button type="button" className="secondary" onClick={handleDownload} disabled={downloading}>
          {downloading ? "Скачивание..." : "Скачать CSV"}
        </button>
        <button type="button" className="secondary" disabled={importing} onClick={() => importInputRef.current?.click()}>
          {importing ? "Загрузка..." : "Загрузить CSV"}
        </button>
        <input ref={importInputRef} type="file" accept=".csv" hidden onChange={handleImport} />
      </div>
      {importMsg && <p className="muted">{importMsg}</p>}
      {downloadError && <p className="error-text">{downloadError}</p>}
      {editing && <SfrEditorModal onClose={() => setEditing(false)} onChanged={onChanged} />}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Queue — grouped by organization ИНН, collapsible, sorted by deposit
// ---------------------------------------------------------------------------

const QUEUE_CAP = 3000;

interface QueueRow {
  contact: Contact;
  dep: number | null;
  depRaw: string | null;
}
interface InnGroup {
  key: string;
  inn: string | null;
  rows: QueueRow[];
  depSum: number;
}

function parseDeposit(raw: string | null): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[^\d.,-]/g, "").replace(",", ".");
  const n = parseFloat(cleaned);
  return Number.isFinite(n) ? n : null;
}

// Group the whole queue by organization ИНН, biggest deposits first inside
// each group, groups ordered by ИНН (contacts without one sink to a "Без ИНН"
// group at the end).
function buildInnGroups(queue: Contact[]): InnGroup[] {
  const map = new Map<string, InnGroup>();
  for (const c of queue) {
    const info = parseExtraInfo(c.extraInfo);
    const dep = parseDeposit(info.depositTotal);
    const key = info.inn ?? "__none__";
    let g = map.get(key);
    if (!g) {
      g = { key, inn: info.inn, rows: [], depSum: 0 };
      map.set(key, g);
    }
    g.rows.push({ contact: c, dep, depRaw: info.depositTotal });
    if (dep !== null) g.depSum += dep;
  }
  const groups = [...map.values()];
  for (const g of groups) {
    g.rows.sort((a, b) => (b.dep ?? -Infinity) - (a.dep ?? -Infinity));
  }
  groups.sort((a, b) => {
    if (a.inn === null) return 1;
    if (b.inn === null) return -1;
    return a.inn.localeCompare(b.inn, undefined, { numeric: true });
  });
  return groups;
}


function QueueSection({ queue, loading, error, onClaimed }: {
  queue: Contact[];
  loading: boolean;
  error: string | null;
  onClaimed: () => void;
}) {
  const [claimingId, setClaimingId] = useState<number | null>(null);
  const [claimError, setClaimError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());

  const groups = useMemo(() => buildInnGroups(queue), [queue]);

  function toggle(key: string) {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  async function handleClaim(id: number) {
    setClaimingId(id);
    setClaimError(null);
    try {
      await api.post(`/contacts/${id}/claim`);
      onClaimed();
    } catch (err) {
      setClaimError(err instanceof ApiError ? err.message : "Не удалось взять контакт");
    } finally {
      setClaimingId(null);
    }
  }

  return (
    <section className="stats-section">
      <div className="queue-head">
        <h2>Очередь</h2>
        {!loading && !error && queue.length > 0 && (
          <span className="muted">
            {queue.length} контактов · {groups.length} орг.
            {queue.length >= QUEUE_CAP ? ` (показаны первые ${QUEUE_CAP})` : ""}
          </span>
        )}
      </div>
      {loading && <p>Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      {claimError && <p className="error-text">{claimError}</p>}
      {!loading && !error && queue.length === 0 && <p className="empty-state">Очередь пуста.</p>}
      {!loading && !error && groups.length > 0 && (
        <div className="inn-groups">
          {groups.map((g) => {
            const isOpen = expanded.has(g.key);
            return (
              <div className={`inn-group${isOpen ? " open" : ""}`} key={g.key}>
                <button type="button" className="inn-group-head" onClick={() => toggle(g.key)}>
                  <span className="inn-caret">{isOpen ? "▾" : "▸"}</span>
                  <span className="inn-label">{g.inn ? `ИНН ${g.inn}` : "Без ИНН"}</span>
                  <span className="inn-meta muted">
                    {g.rows.length} чел.
                    {g.depSum > 0 ? ` · деп. ${formatMoney(g.depSum)}` : ""}
                  </span>
                </button>
                {isOpen && (
                  <div className="table-scroll">
                    <table className="appeals-table table-auto contacts-table">
                      <thead>
                        <tr>
                          <th>Телефон</th>
                          <th>Имя</th>
                          <th className="col-num">Деп.</th>
                          <th></th>
                        </tr>
                      </thead>
                      <tbody>
                        {g.rows.map(({ contact: c, depRaw }) => (
                          <tr key={c.id}>
                            <td>{c.phone}</td>
                            <td>{c.fullName || "—"}</td>
                            <td className="col-num">{depRaw ? formatMoney(depRaw) : "—"}</td>
                            <td>
                              <button onClick={() => handleClaim(c.id)} disabled={claimingId === c.id}>
                                {claimingId === c.id ? "..." : "Взять в работу"}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </section>
  );
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export function ContactsPage() {
  const { user } = useAuth();
  const isAdmin = user?.role === "ADMIN" || user?.role === "SUPERADMIN";
  const canUpload = isAdmin;

  // Defaults to enabled so the page doesn't flash a "disabled" message while
  // /branches/mine is still loading — the backend enforces the flag anyway.
  const [moduleEnabled, setModuleEnabled] = useState(true);
  const [innModuleEnabled, setInnModuleEnabled] = useState(false);
  const [myBranches, setMyBranches] = useState<Branch[]>([]);

  const [batches, setBatches] = useState<ContactBatch[]>([]);
  const [batchesLoading, setBatchesLoading] = useState(isAdmin);
  const [batchesError, setBatchesError] = useState<string | null>(null);

  const [queue, setQueue] = useState<Contact[]>([]);
  const [queueLoading, setQueueLoading] = useState(true);
  const [queueError, setQueueError] = useState<string | null>(null);

  const [officesCount, setOfficesCount] = useState<number | null>(null);
  const [officesLoading, setOfficesLoading] = useState(isAdmin);
  const [officesError, setOfficesError] = useState<string | null>(null);

  const [petConfig, setPetConfig] = useState<PetConfig | null>(null);

  function loadBatches() {
    if (!isAdmin) return;
    setBatchesLoading(true);
    setBatchesError(null);
    api
      .get<{ batches: ContactBatch[] }>("/contacts/batches")
      .then((res) => setBatches(res.batches))
      .catch((err) => setBatchesError(err instanceof ApiError ? err.message : "Не удалось загрузить"))
      .finally(() => setBatchesLoading(false));
  }

  function loadQueue() {
    setQueueLoading(true);
    setQueueError(null);
    api
      .get<{ contacts: Contact[] }>("/contacts/queue")
      .then((res) => setQueue(res.contacts))
      .catch((err) => setQueueError(err instanceof ApiError ? err.message : "Не удалось загрузить"))
      .finally(() => setQueueLoading(false));
  }

  function loadOffices() {
    if (!isAdmin) return;
    setOfficesLoading(true);
    setOfficesError(null);
    api
      .get<{ count: number }>("/contacts/social-fund-offices/count")
      .then((res) => setOfficesCount(res.count))
      .catch((err) => setOfficesError(err instanceof ApiError ? err.message : "Не удалось загрузить"))
      .finally(() => setOfficesLoading(false));
  }

  useEffect(() => {
    loadBatches();
    loadQueue();
    loadOffices();
    api
      .get<PetConfig>("/pet/config")
      .then((res) => setPetConfig(res))
      .catch(() => {});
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

  function handleClaimedOrChanged() {
    loadQueue();
    if (isAdmin) loadBatches();
  }

  if (!user) return null;

  const isNewUi = user.uiVersion === "new";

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
          {(canUpload || isAdmin) && (
            <div className="contacts-top-row">
              {canUpload && <UploadSection onUploaded={handleClaimedOrChanged} />}
              {isAdmin && (
                <SocialFundOfficesSection
                  count={officesCount}
                  loading={officesLoading}
                  error={officesError}
                  onChanged={loadOffices}
                />
              )}
            </div>
          )}
          {isAdmin && <ContactFinder />}

          {isAdmin ? (
            <>
              <BatchesSection
                batches={batches}
                branches={myBranches}
                loading={batchesLoading}
                error={batchesError}
                onDeleted={handleClaimedOrChanged}
              />
              <div className="contacts-main">
                <div className="contacts-col-bases">
                  <RegionSummarySection reloadKey={batches} onToggled={handleClaimedOrChanged} />
                </div>
                <div className="contacts-col-queue">
                  <QueueSection queue={queue} loading={queueLoading} error={queueError} onClaimed={handleClaimedOrChanged} />
                </div>
              </div>
            </>
          ) : (
            <QueueSection queue={queue} loading={queueLoading} error={queueError} onClaimed={handleClaimedOrChanged} />
          )}
          {petConfig?.enabled && <PetContactsAssistant queue={queue} config={petConfig} />}
        </>
      )}
    </div>
  );

  return isNewUi ? <AppShell active="contacts">{pageBody}</AppShell> : pageBody;
}
