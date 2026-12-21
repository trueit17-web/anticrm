import { useEffect, useRef, useState } from "react";
import { useAuth } from "../auth/AuthContext";
import { api, ApiError, getActiveBranchId, getSelectedDate } from "../api/client";
import { formatRuDate, todayInputValue } from "../lib/dateUtils";
import { Appeal, OperatorStat, PetConfig, SelectOption } from "../types";
import { PetAssistant } from "../components/pet/PetAssistant";
import { InnModule } from "../components/inn/InnModule";
import { AppealsTable, NewAppealValues } from "../components/AppealsTable";
import { AppealFormModal, AppealFormValues } from "../components/AppealFormModal";
import { CallCardModal } from "../components/CallCardModal";
import { MyCallsModal } from "../components/MyCallsModal";
import { CALL_CARD_EVENT } from "../components/pet/GlobalCallbackReminder";
import { useBranchSwitcher } from "../hooks/useBranchSwitcher";
import {
  IconAdmin,
  IconBack,
  IconDatabase,
  IconLogout,
  IconPhone,
  IconRestore,
  IconStats,
  IconTrash,
} from "../components/icons";
import { canDeleteAppeal } from "../lib/permissions";
import { EmployeeAvatarButton } from "../components/EmployeeCard";
import { Link } from "react-router-dom";
import { AppShell } from "../components/shell/AppShell";

type TagField = "gov" | "cb" | "fsb" | "closer" | "tf";

function optionValues(options: SelectOption[], field: SelectOption["field"]): string[] {
  return options.filter((o) => o.field === field).map((o) => o.value);
}

function statusColorMap(options: SelectOption[]): Record<string, string> {
  const saturatedColors: Record<string, string> = {
    "#fee2e2": "#fecaca",
    "#ffedd5": "#fed7aa",
    "#fef9c3": "#fef08a",
    "#dcfce7": "#bbf7d0",
    "#ccfbf1": "#99f6e4",
    "#dbeafe": "#bfdbfe",
    "#e0e7ff": "#c7d2fe",
    "#ede9fe": "#ddd6fe",
    "#fce7f3": "#fbcfe8",
    "#e5e7eb": "#d1d5db",
  };
  const map: Record<string, string> = {};
  for (const o of options) {
    if (o.field === "STATUS" && o.color) map[o.value] = saturatedColors[o.color] ?? o.color;
  }
  return map;
}

function defaultStatusValue(options: SelectOption[]): string {
  const statuses = options.filter((o) => o.field === "STATUS");
  return statuses.find((o) => o.isDefault)?.value ?? statuses[0]?.value ?? "Новое";
}

function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString("ru-RU", { hour: "2-digit", minute: "2-digit" });
}

// Monday of the week containing isoDate — weeks here always run Пн–Сб.
function mondayOfWeek(isoDate: string): string {
  const d = new Date(`${isoDate}T00:00:00Z`);
  const day = d.getUTCDay(); // 0=Sun..6=Sat
  const diffToMonday = day === 0 ? -6 : 1 - day;
  d.setUTCDate(d.getUTCDate() + diffToMonday);
  return d.toISOString().slice(0, 10);
}

// Top 5 by trubki count for the current week (Пн–Сб) — shown centered in the
// header as avatars with a rank ring (gold/silver/plain for 1–3, smaller and
// lower for 4–5). Displayed 4th–2nd–1st–3rd–5th so the podium (1–3) stays
// the visual focal point in the middle, with 4th/5th flanking it.
function WeekLeaders() {
  const [leaders, setLeaders] = useState<OperatorStat[]>([]);

  useEffect(() => {
    const monday = mondayOfWeek(todayInputValue());
    const to = new Date(`${monday}T00:00:00Z`);
    to.setUTCDate(to.getUTCDate() + 6);
    api
      .get<{ byOperator: OperatorStat[] }>(`/appeals/stats?from=${monday}&to=${to.toISOString().slice(0, 10)}`)
      .then((res) => setLeaders(res.byOperator.slice(0, 5)))
      .catch(() => {});
  }, []);

  if (leaders.length === 0) return null;

  const ranked = leaders.map((l, i) => ({ ...l, rank: (i + 1) as 1 | 2 | 3 | 4 | 5 }));
  const displayOrder = [ranked[3], ranked[1], ranked[0], ranked[2], ranked[4]].filter(
    (l): l is (typeof ranked)[number] => l !== undefined
  );

  return (
    <div className="week-leaders" title="Лучшие по числу трубок за текущую неделю (Пн–Сб)">
      {displayOrder.map((l) => (
        <EmployeeAvatarButton
          key={l.operatorId}
          id={l.operatorId}
          fullName={l.fullName}
          avatarUrl={l.avatarUrl}
          count={l.count}
          rank={l.rank}
        />
      ))}
    </div>
  );
}

function DeletedAppealsPanel({ date }: { date: string }) {
  const [appeals, setAppeals] = useState<Appeal[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  function load() {
    setLoading(true);
    setError(null);
    api
      .get<{ appeals: Appeal[] }>(`/appeals/deleted?date=${date}`)
      .then((res) => setAppeals(res.appeals))
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить"))
      .finally(() => setLoading(false));
  }

  useEffect(load, [date]);

  async function handleRestore(id: number) {
    setAppeals((prev) => prev.filter((a) => a.id !== id));
    try {
      await api.post(`/appeals/${id}/restore`);
    } finally {
      load();
    }
  }

  return (
    <section>
      <h2>Удалённые трубки за {date === todayInputValue() ? "сегодня" : formatRuDate(date)}</h2>
      {loading && <p>Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      {!loading && !error && appeals.length === 0 && (
        <p className="empty-state">Удалённых трубок нет.</p>
      )}
      {!loading && !error && appeals.length > 0 && (
        <div className="table-scroll">
          <table className="appeals-table">
            <thead>
              <tr>
                <th>Дата</th>
                <th>Телефон</th>
                <th>ФИО + ДР</th>
                <th>Статус</th>
                <th>Удалено</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              {appeals.map((a) => (
                <tr key={a.id}>
                  <td>
                    {a.operator.fullName}, {formatTime(a.createdAt)}
                  </td>
                  <td>{a.phone}</td>
                  <td className="wrap-cell" title={a.clientData ?? undefined}>
                    {a.clientData || "—"}
                  </td>
                  <td>
                    <span className="status-pill">{a.status}</span>
                  </td>
                  <td className="muted">{a.deletedAt ? formatTime(a.deletedAt) : "—"}</td>
                  <td>
                    <button
                      className="icon-btn"
                      title="Восстановить"
                      aria-label="Восстановить"
                      onClick={() => handleRestore(a.id)}
                    >
                      <IconRestore width={16} height={16} />
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

export function AppealsPage() {
  const { user, logout } = useAuth();
  const [appeals, setAppeals] = useState<Appeal[]>([]);
  const [options, setOptions] = useState<SelectOption[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [editing, setEditing] = useState<Appeal | null>(null);
  const [creating, setCreating] = useState(false);
  const { loaded: branchesLoaded, current: currentBranch, needsSwitcher, canStep, target, step } = useBranchSwitcher();
  // Falls back to the account's home branch name (known immediately from
  // auth) until the branch list finishes loading, so the title doesn't
  // flash "Трубки" first.
  const branchName = currentBranch?.name ?? user?.branchName ?? "Трубки";
  // Defaults to enabled so the nav doesn't flicker while /branches/mine
  // loads — the backend enforces the flag regardless of this.
  const contactsModuleEnabled = !branchesLoaded || currentBranch === null || currentBranch.contactsEnabled;
  const innModuleEnabled = !branchesLoaded || currentBranch === null || currentBranch.innEnabled;
  // Only SUPERADMIN can browse a date other than today — picked from the
  // Админка page (see AdminPage.tsx) and persisted via getSelectedDate();
  // everyone else always works off today's trubki regardless of what's
  // stored there.
  const [selectedDate] = useState(() =>
    user?.role === "SUPERADMIN" ? getSelectedDate() ?? todayInputValue() : todayInputValue()
  );
  const [showTrash, setShowTrash] = useState(false);
  const [showCallCard, setShowCallCard] = useState(false);
  const [showMyCalls, setShowMyCalls] = useState(false);
  // Set when the card is opened from «Мои номера» rather than by «Звонить!».
  const [resumeContactId, setResumeContactId] = useState<number | undefined>(undefined);
  // Tell the global callback reminder while this card is open.
  useEffect(() => {
    window.dispatchEvent(new CustomEvent(CALL_CARD_EVENT, { detail: { open: showCallCard } }));
    return () => {
      window.dispatchEvent(new CustomEvent(CALL_CARD_EVENT, { detail: { open: false } }));
    };
  }, [showCallCard]);
  const [petConfig, setPetConfig] = useState<PetConfig | null>(null);
  const tableAreaRef = useRef<HTMLDivElement>(null);
  const isNewUi = user?.uiVersion === "new";

  // Once the page has scrolled a bit, the sticky header compacts itself:
  // the branch title fades out and the week's top-5 slide into the space
  // it freed up, so the pinned bar stays useful without wasting height on
  // a title you can already see isn't going anywhere.
  const [headerCompact, setHeaderCompact] = useState(false);
  useEffect(() => {
    // Two different thresholds (not one) for entering vs. leaving compact —
    // a single cutoff flickers rapidly once scrollY hovers near it, because
    // toggling compact itself changes the bar's height/padding, which nudges
    // layout enough to cross back over that same line on the very next
    // scroll event. Leaving a gap between the two thresholds means a small
    // jitter can no longer cross both, so the state stops bouncing.
    function onScroll() {
      setHeaderCompact((prev) => (prev ? window.scrollY > 12 : window.scrollY > 48));
    }
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  // `silent` is used for the background poll below: it refreshes the data
  // without flashing the loading state or an error banner over the table
  // the operator is currently looking at / working in.
  async function loadAppeals(opts?: { silent?: boolean }) {
    if (!opts?.silent) {
      setLoading(true);
      setError(null);
    }
    try {
      const res = await api.get<{ appeals: Appeal[] }>(`/appeals?date=${selectedDate}`);
      setAppeals(res.appeals);
    } catch (err) {
      if (!opts?.silent) {
        setError(err instanceof ApiError ? err.message : "Не удалось загрузить трубки");
      }
    } finally {
      if (!opts?.silent) setLoading(false);
    }
  }

  useEffect(() => {
    api
      .get<{ options: SelectOption[] }>("/select-options")
      .then((res) => setOptions(res.options))
      .catch(() => {});
    api
      .get<PetConfig>("/pet/config")
      .then((res) => setPetConfig(res))
      .catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    // Re-runs on mount and whenever the SUPERADMIN date picker changes.
    loadAppeals();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  useEffect(() => {
    // Keeps everyone's table in sync with what other operators are doing —
    // paused while the tab isn't visible so it doesn't poll in the background.
    // Depends on selectedDate so it keeps polling whichever date is open.
    let ticks = 0;
    const id = setInterval(() => {
      // Under an open call card the table is dimmed: redraw it less often.
      const covered = document.querySelector(".call-overlay") !== null;
      if (document.visibilityState === "visible" && (!covered || ++ticks % 6 === 0)) {
        loadAppeals({ silent: true });
      }
    }, 5000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedDate]);

  if (!user) return null;

  const branchRequired = user.role === "SUPERADMIN" && getActiveBranchId() === null;

  async function handleSubmitCreate(values: NewAppealValues) {
    await api.post("/appeals", values);
    setCreating(false);
    await loadAppeals();
  }

  async function handleUpdate(id: number, expectedVersion: number, values: AppealFormValues) {
    await api.patch(`/appeals/${id}`, { ...values, expectedVersion });
    await loadAppeals();
  }

  async function handleToggleSms(appeal: Appeal, sms: boolean) {
    // Optimistic update so the checkbox doesn't feel laggy; reconciled on reload.
    setAppeals((prev) =>
      prev.map((a) =>
        a.id === appeal.id
          ? {
              ...a,
              smsSentBy: sms ? { id: user!.id, fullName: user!.fullName } : null,
              smsSentAt: sms ? new Date().toISOString() : null,
            }
          : a
      )
    );
    try {
      await api.patch(`/appeals/${appeal.id}/sms`, { sms });
    } finally {
      await loadAppeals();
    }
  }

  async function handleToggleIntake(appeal: Appeal, intake: boolean) {
    setAppeals((prev) => prev.map((a) => (a.id === appeal.id ? { ...a, intake } : a)));
    try {
      await api.patch(`/appeals/${appeal.id}`, { intake });
    } finally {
      await loadAppeals();
    }
  }

  async function handleInlineTagChange(appeal: Appeal, field: TagField, value: string | null) {
    setAppeals((prev) => prev.map((a) => (a.id === appeal.id ? { ...a, [field]: value } : a)));
    try {
      await api.patch(`/appeals/${appeal.id}`, { [field]: value });
    } finally {
      await loadAppeals();
    }
  }

  async function handleInlineDescriptionChange(appeal: Appeal, description: string) {
    setAppeals((prev) => prev.map((a) => (a.id === appeal.id ? { ...a, description } : a)));
    try {
      await api.patch(`/appeals/${appeal.id}`, { description });
    } finally {
      await loadAppeals();
    }
  }

  async function handleInlineReportedTimeChange(appeal: Appeal, reportedTime: string) {
    setAppeals((prev) => prev.map((a) => (a.id === appeal.id ? { ...a, reportedTime } : a)));
    try {
      await api.patch(`/appeals/${appeal.id}`, { reportedTime });
    } finally {
      await loadAppeals();
    }
  }

  async function handleInlineStatusChange(appeal: Appeal, status: string) {
    setAppeals((prev) => prev.map((a) => (a.id === appeal.id ? { ...a, status } : a)));
    try {
      await api.patch(`/appeals/${appeal.id}`, { status });
    } finally {
      await loadAppeals();
    }
  }

  async function handleDeleteAppeal(appeal: Appeal) {
    setAppeals((prev) => prev.filter((a) => a.id !== appeal.id));
    try {
      await api.delete(`/appeals/${appeal.id}`);
    } finally {
      await loadAppeals();
    }
  }

  const branchTitleBlock = (
    <h1 className="branch-title">
      {needsSwitcher && (
        <button
          type="button"
          className="branch-switcher-btn"
          onClick={() => step(-1)}
          disabled={!canStep}
          aria-label={canStep && target(-1) ? `Перейти к ${target(-1)!.name}` : "Предыдущий филиал"}
          title={canStep && target(-1) ? `Перейти к ${target(-1)!.name}` : undefined}
        >
          ‹
        </button>
      )}
      <span>{branchName}</span>
      {needsSwitcher && (
        <button
          type="button"
          className="branch-switcher-btn"
          onClick={() => step(1)}
          disabled={!canStep}
          aria-label={canStep && target(1) ? `Перейти к ${target(1)!.name}` : "Следующий филиал"}
          title={canStep && target(1) ? `Перейти к ${target(1)!.name}` : undefined}
        >
          ›
        </button>
      )}
    </h1>
  );

  const headerActionsBlock = (
    <div className="header-actions-col">
      <div className="header-actions">
        {!isNewUi && (
          <>
            <Link to="/stats" className="icon-link" title="Статистика" aria-label="Статистика">
              <IconStats />
            </Link>
            {contactsModuleEnabled && user.role === "MANAGER" && (
              <Link to="/contacts" className="icon-link" title="Прозвон" aria-label="Прозвон">
                <IconPhone />
              </Link>
            )}
            {contactsModuleEnabled && (user.role === "ADMIN" || user.role === "SUPERADMIN") && (
              <Link to="/contacts" className="icon-link" title="Базы" aria-label="Базы">
                <IconDatabase />
              </Link>
            )}
            {(user.role === "ADMIN" || user.role === "SUPERADMIN") && (
              <Link to="/admin" className="icon-link" title="Админка" aria-label="Админка">
                <IconAdmin />
              </Link>
            )}
          </>
        )}
        {!isNewUi && canDeleteAppeal(user) && (
          <button
            className="icon-link"
            title={showTrash ? "К трубкам" : "Корзина"}
            aria-label={showTrash ? "К трубкам" : "Корзина"}
            onClick={() => setShowTrash((v) => !v)}
          >
            {showTrash ? <IconBack /> : <IconTrash />}
          </button>
        )}
        {!isNewUi && (
          <button className="icon-link" title="Выйти" aria-label="Выйти" onClick={logout}>
            <IconLogout />
          </button>
        )}
      </div>
      {contactsModuleEnabled && (user.role === "MANAGER" || user.role === "ADMIN" || user.role === "SUPERADMIN") && (
        <>
          <button className="secondary" onClick={() => setShowMyCalls(true)}>
            Мои номера
          </button>
          <button
            className="btn-call"
            onClick={() => {
              setResumeContactId(undefined);
              setShowCallCard(true);
            }}
          >
            Звонить!
          </button>
        </>
      )}
    </div>
  );

  const pageBody = (
    <div className="page">
      {isNewUi ? (
        // The new interface's header is split: an unstyled sticky shell
        // (this <header>) holding a self-contained glass "bar" (title +
        // week-leaders) plus header-actions-col as a separate flex sibling
        // — so Звонить! stays put and clickable while only the bar shrinks
        // on scroll (see .page-header-bar / headerCompact).
        <header className="page-header page-header-shell">
          <div className={`page-header-bar${headerCompact ? " page-header-compact" : ""}`}>
            <div>{branchTitleBlock}</div>
            <WeekLeaders />
          </div>
          {headerActionsBlock}
        </header>
      ) : (
        <header className="page-header page-header-center">
          <div>{branchTitleBlock}</div>
          <WeekLeaders />
          {headerActionsBlock}
        </header>
      )}

      {showCallCard && <CallCardModal resumeContactId={resumeContactId} sourceOptions={optionValues(options, "SOURCE")} onClose={() => setShowCallCard(false)} />}
      {showMyCalls && (
        <MyCallsModal
          onClose={() => setShowMyCalls(false)}
          onOpen={(id) => {
            setShowMyCalls(false);
            setResumeContactId(id);
            setShowCallCard(true);
          }}
        />
      )}

      {loading && <p>Загрузка...</p>}
      {error && <p className="error-text">{error}</p>}
      {branchRequired && (
        <p className="muted">Выберите филиал переключателем сверху, чтобы увидеть трубки.</p>
      )}

      {!loading && !error && !branchRequired && showTrash && <DeletedAppealsPanel date={selectedDate} />}

      {!loading && !error && !branchRequired && !showTrash && !isNewUi && innModuleEnabled && <InnModule />}

      {!loading && !error && !branchRequired && !showTrash && (
        <div className="table-with-fab" ref={tableAreaRef}>
          {petConfig?.enabled && (
            <PetAssistant containerRef={tableAreaRef} appeals={appeals} config={petConfig} currentUserId={user.id} />
          )}
          {!isNewUi && (
            <button className="fab" title="Новая трубка" onClick={() => setCreating(true)}>
              +
            </button>
          )}
          <AppealsTable
            appeals={appeals}
            currentUser={user}
            onEdit={setEditing}
            onToggleSms={handleToggleSms}
            onToggleIntake={handleToggleIntake}
            onInlineTagChange={handleInlineTagChange}
            onInlineStatusChange={handleInlineStatusChange}
            onInlineDescriptionChange={handleInlineDescriptionChange}
            onInlineReportedTimeChange={handleInlineReportedTimeChange}
            onDelete={user.role === "SUPERADMIN" ? handleDeleteAppeal : undefined}
            govOptions={optionValues(options, "GOV")}
            cbOptions={optionValues(options, "CB")}
            fsbOptions={optionValues(options, "FSB")}
            closerOptions={optionValues(options, "CLOSER")}
            tfOptions={optionValues(options, "TF")}
            sourceOptions={optionValues(options, "SOURCE")}
            statusOptions={optionValues(options, "STATUS")}
            statusColors={statusColorMap(options)}
            defaultStatus={defaultStatusValue(options)}
            listDate={selectedDate}
            creating={creating}
            onCancelCreate={() => setCreating(false)}
            onSubmitCreate={handleSubmitCreate}
            enhanced={isNewUi}
          />
        </div>
      )}

      {editing && (
        <AppealFormModal
          appeal={editing}
          sourceOptions={optionValues(options, "SOURCE")}
          onClose={() => setEditing(null)}
          onSubmit={(values) => handleUpdate(editing.id, editing.version, values)}
        />
      )}
    </div>
  );

  return isNewUi ? (
    <AppShell
      active="appeals"
      onCreateAppeal={() => setCreating(true)}
      onToggleTrash={canDeleteAppeal(user) ? () => setShowTrash((v) => !v) : undefined}
      trashActive={showTrash}
    >
      {pageBody}
    </AppShell>
  ) : (
    pageBody
  );
}
