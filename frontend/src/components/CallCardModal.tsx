import { MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { api, ApiError } from "../api/client";
import { Contact, ContactStatus } from "../types";
import { detectMobileOperator } from "../lib/mobileOperator";
import { fullNameIncludesBirthDate, isDepositLabel, parseExtraInfo, REGION_LABELS } from "../lib/contactExtraInfo";
import { regionLocalTime } from "../lib/regionTime";
import { formatMoney } from "../lib/money";
import { formatName } from "../lib/formatName";
import { normalizeAddress } from "../lib/formatAddress";
import { IconMiniplayer, IconMiniplayerExit, IconPhone, IconX } from "./icons";
import { canDetach, openDetachedWindow } from "../lib/detachedWindow";
import { CopyButton } from "./CopyButton";
import { POSTPONED_EVENT } from "./PostponedContacts";
import { dialNumber, useSoftphone } from "../lib/softphone";
import { CallControls } from "./Softphone";

// "Звонить!" — grabs the next contact off the shared queue and shows it as
// a single-contact card instead of sending the manager to the queue list.
// After either status button, it grabs the next contact automatically so
// the manager can keep working the queue without reopening the card.
//
// Only the "Закрыть" button actually closes it (calls onClose, unmounting
// the card). Clicking the overlay instead just minimizes it to a small tab
// on the right edge — the manager's place in the queue isn't lost by an
// accidental click elsewhere.
// The telephony app expects the number without the leading "+".
const telHref = (phone: string) => `tel:${phone.replace(/^\+/, "")}`;

export function CallCardModal({
  onClose,
  resumeContactId,
  sourceOptions = [],
}: {
  onClose: () => void;
  resumeContactId?: number;
  // "Чья база" values from the admin settings.
  sourceOptions?: string[];
}) {
  const [contact, setContact] = useState<Contact | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [dep, setDep] = useState("");
  // "код в:" — persisted onto the created trubka's reportedTime ("Время кода").
  const [codeIn, setCodeIn] = useState("");
  const [description, setDescription] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // "Чья база" — chosen anew for every transfer, as a confirmation.
  const [source, setSource] = useState("");
  // "Перезвонить" picker + whether this contact was reopened from a reminder
  // (closing such a card must not hand the contact back to the shared queue).
  const [showCallback, setShowCallback] = useState(false);
  const [callbackCustom, setCallbackCustom] = useState("");
  const [resumed, setResumed] = useState(false);
  const [minimized, setMinimized] = useState(false);
  // «Открепить»: the card lives in an always-on-top window while this is set.
  const [floating, setFloating] = useState<Window | null>(null);
  const floatingRef = useRef<Window | null>(null);
  // Leaving the card (or the page it's on) takes the window with it.
  useEffect(() => () => floatingRef.current?.close(), []);

  // With the browser phone signed in the number is dialled right here;
  // otherwise the tel: link goes to the desktop phone (MicroSIP).
  const softphone = useSoftphone();
  const lines = softphone.connected ? softphone.lines : [];
  const readyLine = lines.find((l) => l.registered);

  // A link followed inside the floating window closes that window, a tel: one
  // included — so from there the call is started by the CRM tab instead.
  function dial(e: MouseEvent<HTMLAnchorElement>, phone: string) {
    setCalledPhone(phone);
    if (readyLine) {
      e.preventDefault();
      callThrough(phone, readyLine.key);
      return;
    }
    if (!floating) return;
    e.preventDefault();
    const link = document.createElement("a");
    link.href = telHref(phone);
    link.click();
  }

  function callThrough(phone: string, lineKey: string) {
    setCalledPhone(phone);
    dialNumber(phone, contact?.fullName ? formatName(contact.fullName) : null, lineKey);
  }

  // With several telephonies the manager picks which one to call from.
  const lineButtons = (phone: string) =>
    lines.length > 1 && (
      <span className="call-card-lines">
        {lines.map((l) => (
          <button
            key={l.key}
            type="button"
            className="btn-save"
            disabled={!l.registered || !!softphone.call}
            title={l.registered ? `Позвонить через «${l.name}»` : "Нет связи с этой телефонией"}
            onClick={() => callThrough(phone, l.key)}
          >
            <IconPhone width={14} height={14} /> {l.name}
          </button>
        ))}
      </span>
    );

  async function detach() {
    try {
      // Closing the window by its own ✕ puts the card back on the page.
      const win = await openDetachedWindow(() => {
        floatingRef.current = null;
        setFloating(null);
        setMinimized(false);
      });
      floatingRef.current = win;
      setFloating(win);
    } catch {
      setError("Не удалось открепить окно");
    }
  }
  // Which tel: link was actually tapped — defaults to the main number, but
  // switches if the manager calls one of the "Доп. номера" links instead.
  const [calledPhone, setCalledPhone] = useState<string | null>(null);
  // Auto-lookups triggered off the new contact's "ИНН ЮЛ"/"Адрес" fields —
  // null just means "nothing found yet / no source data", distinguished
  // from "still searching" by the *Loading flags below.
  const [orgName, setOrgName] = useState<string | null>(null);
  const [orgManagerName, setOrgManagerName] = useState<string | null>(null);
  const [orgLoading, setOrgLoading] = useState(false);
  const [sfrAddress, setSfrAddress] = useState<string | null>(null);
  // Further offices in the same town / district, and how the match was made.
  const [sfrOthers, setSfrOthers] = useState<string[]>([]);
  const [sfrBy, setSfrBy] = useState<"city" | "district" | "2gis" | "osm" | null>(null);
  // Distances, when 2GIS picked the offices.
  const [sfrNearest, setSfrNearest] = useState<{ address: string; km: number }[]>([]);
  const [cleanedAddress, setCleanedAddress] = useState<string | null>(null);
  const [sfrLoading, setSfrLoading] = useState(false);

  // Bumped on every loadNext() call — org/SFR lookups (and the claim-next
  // response itself) check their own captured generation against this
  // before applying anything, so a slow response for the *previous*
  // contact can't land on top of whatever's on screen now. Without this,
  // switching contacts quickly (e.g. "Отпустить" right after opening) could
  // let contact A's lookup resolve after contact B is already showing and
  // silently overwrite B's org/address fields with A's data.
  const requestGeneration = useRef(0);
  const abortControllers = useRef<AbortController[]>([]);

  function lookupOrg(inn: string, generation: number) {
    setOrgLoading(true);
    const controller = new AbortController();
    abortControllers.current.push(controller);
    api
      .post<{ name: string | null; managerName: string | null }>(
        "/contacts/lookup-org",
        { inn },
        { signal: controller.signal }
      )
      .then((res) => {
        if (generation !== requestGeneration.current) return;
        setOrgName(res.name);
        setOrgManagerName(res.managerName);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (generation !== requestGeneration.current) return;
        setOrgName(null);
        setOrgManagerName(null);
      })
      .finally(() => {
        if (generation === requestGeneration.current) setOrgLoading(false);
      });
  }

  function lookupSfr(address: string, region: string | null, cell: string | null, generation: number) {
    setSfrLoading(true);
    const controller = new AbortController();
    abortControllers.current.push(controller);
    const regionParam = region ? `&region=${encodeURIComponent(region)}` : "";
    const cellParam = cell ? `&cell=${encodeURIComponent(cell.slice(0, 600))}` : "";
    api
      .get<{
        address: string | null;
        others?: string[];
        by?: "city" | "district" | "2gis" | "osm";
        nearest?: { address: string; km: number }[];
      }>(
        `/contacts/social-fund-offices/lookup?address=${encodeURIComponent(address)}${regionParam}${cellParam}`,
        { signal: controller.signal }
      )
      .then((res) => {
        if (generation !== requestGeneration.current) return;
        setSfrAddress(res.address);
        setSfrOthers(res.others ?? []);
        setSfrBy(res.by ?? null);
        setSfrNearest(res.nearest ?? []);
      })
      .catch((err) => {
        if (err instanceof DOMException && err.name === "AbortError") return;
        if (generation !== requestGeneration.current) return;
        setSfrAddress(null);
      })
      .finally(() => {
        if (generation === requestGeneration.current) setSfrLoading(false);
      });
  }

  function loadNext(resumeId?: number) {
    const generation = ++requestGeneration.current;
    // Anything still in flight for the previous contact is now stale —
    // stop it outright rather than just ignoring its result.
    for (const controller of abortControllers.current) controller.abort();
    abortControllers.current = [];

    setLoading(true);
    setError(null);
    setDep("");
    setCodeIn("");
    setDescription("");
    setOrgName(null);
    setOrgManagerName(null);
    setOrgLoading(false);
    setSfrAddress(null);
    setSfrOthers([]);
    setSfrBy(null);
    setSfrNearest([]);
    setSfrLoading(false);
    setCleanedAddress(null);
    setShowCallback(false);
    setCallbackCustom("");
    setResumed(resumeId !== undefined);
    setSource("");
    (resumeId !== undefined
      ? api.get<{ contact: Contact | null }>(`/contacts/${resumeId}/resume`)
      : api.post<{ contact: Contact | null }>("/contacts/claim-next")
    )
      .then((res) => {
        if (generation !== requestGeneration.current) return;
        setContact(res.contact);
        setCalledPhone(res.contact?.phone ?? null);
        if (res.contact?.resultNote) setDescription(res.contact.resultNote);
        if (res.contact) {
          const { inn, address, region, district } = parseExtraInfo(res.contact.extraInfo);
          if (inn) lookupOrg(inn, generation);
          // The stored region is judged by the main address; the column may
          // say "Несколько регионов".
          const sfrRegion = res.contact.region ?? region;
          const normalized = address ? normalizeAddress(address, district, region) : null;
          if (address && normalized?.unclear) {
            // Region and district give DaData the context the address lacks.
            const query = [region, district, address.split(";")[0]].filter(Boolean).join(", ").slice(0, 300);
            api
              .post<{ address: string | null }>(`/contacts/${res.contact.id}/clean-address`, { query })
              .then((cleaned) => {
                if (generation !== requestGeneration.current) return;
                setCleanedAddress(cleaned.address);
                lookupSfr(cleaned.address ?? normalized.main, sfrRegion, address, generation);
              })
              .catch(() => {
                if (generation === requestGeneration.current) lookupSfr(normalized.main, sfrRegion, address, generation);
              });
          } else if (address || region) lookupSfr(normalized?.main ?? "", sfrRegion, address, generation);
        }
      })
      .catch((err) => {
        if (generation !== requestGeneration.current) return;
        setError(err instanceof ApiError ? err.message : "Не удалось получить контакт");
      })
      .finally(() => {
        if (generation === requestGeneration.current) setLoading(false);
      });
  }

  useEffect(() => {
    loadNext(resumeContactId);
    return () => {
      // Unmounting (card closed) — stop treating any in-flight response as
      // current so it can't call setState after the component is gone.
      requestGeneration.current++;
      for (const controller of abortControllers.current) controller.abort();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function handleToTrubki() {
    if (!contact) return;
    if (!source) {
      setError("Выберите, чья база");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.post(`/contacts/${contact.id}/convert`, {
        source,
        dep: dep.trim() || undefined,
        reportedTime: codeIn.trim() || undefined,
        phone: calledPhone || mainPhone || contact.phone,
        description: description.trim() || undefined,
        orgName: orgName ?? undefined,
        managerName: orgManagerName ?? undefined,
      });
      loadNext();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось создать трубку");
    } finally {
      setSubmitting(false);
    }
  }

  // НДЗ / АО / Недожал / Скип на коде — records the disposition and moves on
  // to the next queued contact. Each is a distinct status counted separately
  // in the Прозвон statistics.
  async function handleOutcome(status: ContactStatus) {
    if (!contact) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.patch(`/contacts/${contact.id}/outcome`, { status });
      loadNext();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить результат");
    } finally {
      setSubmitting(false);
    }
  }

  // "Перезвонить" — parks the contact with a reminder time; it stays claimed by
  // this manager and the pet reminds them when it's due.
  async function handleCallback(at: Date) {
    if (!contact) return;
    if (Number.isNaN(at.getTime()) || at.getTime() <= Date.now()) {
      setError("Укажите время в будущем");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await api.patch(`/contacts/${contact.id}/outcome`, {
        status: "CALLBACK",
        resultNote: description.trim() || null,
        callbackAt: at.toISOString(),
      });
      loadNext();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить перезвон");
    } finally {
      setSubmitting(false);
    }
  }

  // «Отложить»: the card folds into a tile on the side (PostponedContacts) and
  // «Звонить!» moves on to other numbers meanwhile.
  async function handlePostpone() {
    if (!contact) return;
    setSubmitting(true);
    setError(null);
    try {
      await api.post(`/contacts/${contact.id}/postpone`);
      window.dispatchEvent(new CustomEvent(POSTPONED_EVENT));
      onClose();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось отложить");
      setSubmitting(false);
    }
  }

  // The ✕ in the corner closes the card and, if a contact is on screen,
  // returns it to the shared queue (the former "Отпустить" action) so it
  // isn't left claimed under this manager indefinitely. Closing still works
  // even if the release call fails — the contact just stays claimed and
  // resurfaces on reopen, same as before.
  async function handleCloseWithRelease() {
    if (contact && !resumed) {
      try {
        await api.post(`/contacts/${contact.id}/release`);
      } catch {
        // Ignore — closing is the primary intent; a still-claimed contact
        // reappears next time the card is opened.
      }
    }
    onClose();
  }

  // Parsed once per contact: it is heavy enough to make typing lag on weak PCs
  // if redone on every render.
  const info = useMemo(() => {
    const parsed = parseExtraInfo(contact?.extraInfo);
    return { ...parsed, clientAddress: parsed.address ? normalizeAddress(parsed.address, parsed.district, parsed.region) : null };
  }, [contact]);

  // The number of the preferred carrier goes first, the rest are additional.
  // The base's main number stays the main one, whatever carrier is preferred.
  const mainPhone = contact?.phone ?? "";
  const otherPhones = info.extraPhones.filter((p) => p !== mainPhone);

  if (minimized && !floating) {
    return (
      <button type="button" className="call-card-tab" onClick={() => setMinimized(false)}>
        <IconPhone width={16} height={16} />
        Звонок
      </button>
    );
  }

  const { birthDate, extraPhones, inn, address, region, rest, clientAddress } = info;
  // Region is shown on its own line first (with the local time), so drop the
  // duplicate region entry from the generic list below.
  const restNoRegion = rest.filter((f) => !(f.label && REGION_LABELS.includes(f.label.toLowerCase())));
  const regionTime = regionLocalTime(region);
  const showBirthDateSeparately = birthDate && !fullNameIncludesBirthDate(contact?.fullName, birthDate);
  const title = contact
    ? [contact.fullName ? formatName(contact.fullName) : "Без имени", showBirthDateSeparately ? birthDate : null].filter(Boolean).join(" ")
    : "Звонок";

  const card = (
      <div className="modal-card call-card" onClick={(e) => e.stopPropagation()}>
        {canDetach() && (
          <button
            type="button"
            className="call-card-detach"
            onClick={() => (floating ? floating.close() : detach())}
            title={floating ? "Вернуть в CRM" : "Открепить поверх всех окон"}
            aria-label={floating ? "Вернуть в CRM" : "Открепить"}
          >
            {floating ? <IconMiniplayerExit width={20} height={20} /> : <IconMiniplayer width={20} height={20} />}
          </button>
        )}
        <button
          type="button"
          className="call-card-close"
          onClick={handleCloseWithRelease}
          disabled={submitting}
          title="Закрыть и отпустить контакт в очередь"
          aria-label="Закрыть"
        >
          <IconX width={18} height={18} />
        </button>
        <h2>
          {title}
          {contact && <CopyButton text={title} label="Скопировать ФИО и дату рождения" />}
        </h2>

        {loading && <p className="muted">Ищем контакт...</p>}
        {!loading && error && !contact && <p className="error-text">{error}</p>}
        {!loading && !error && !contact && <p className="empty-state">Очередь пуста.</p>}

        {contact && (
          <>
            <div className="call-card-phone">
              <span className="call-card-phone-value">{mainPhone}</span>
              {lines.length < 2 && (
                <a
                  className="call-icon"
                  href={telHref(mainPhone)}
                  title="Позвонить"
                  aria-label="Позвонить"
                  onClick={(e) => dial(e, mainPhone)}
                >
                  <IconPhone />
                </a>
              )}
              <CopyButton text={mainPhone} label="Скопировать номер" />
              {lineButtons(mainPhone)}
            </div>
            {otherPhones.length > 0 && (
              <div className="call-card-extra-phones">
                {otherPhones.map((p) => (
                  <span key={p}>
                    <a href={telHref(p)} onClick={(e) => dial(e, p)}>
                      {p}
                    </a>
                    <CopyButton text={p} label="Скопировать номер" />
                    {lineButtons(p)}
                  </span>
                ))}
              </div>
            )}
            <p className="muted call-card-operator">{detectMobileOperator(mainPhone)}</p>
            <CallControls />
            {softphone.message && <p className="error-text">{softphone.message}</p>}

            <div className="form-grid">
              <label className="span-2">
                Доп. инфа
                <div className="call-card-extra-info">
                  {restNoRegion.length === 0 && !inn && !address && !region ? (
                    <span className="muted">—</span>
                  ) : (
                    <>
                      {region && (
                        <div>
                          <strong>Регион: </strong>
                          {region}
                          {regionTime && ` (${regionTime})`}
                        </div>
                      )}
                      {address && (
                        <div>
                          <strong>Адрес клиента: </strong>
                          <strong className="call-card-address" title={address}>
                            {cleanedAddress ?? clientAddress?.main}
                          </strong>
                          <CopyButton text={cleanedAddress ?? clientAddress?.main ?? address} label="Скопировать адрес" />
                          {cleanedAddress && <span className="muted"> (уточнён DaData)</span>}
                          {clientAddress && clientAddress.others.length > 0 && (
                            <details className="call-card-other-addresses">
                              <summary>Другие адреса: {clientAddress.others.length}</summary>
                              {clientAddress.others.map((other, i) => (
                                <div key={i}>{other}</div>
                              ))}
                            </details>
                          )}
                        </div>
                      )}
                      {address && (
                        <>
                          <div className="call-card-extra-gap" aria-hidden="true">
                            &nbsp;
                          </div>
                          <div>
                            <strong>Соц. фонд (СФР): </strong>
                            {sfrLoading ? "Поиск..." : sfrAddress || "Не найден"}
                            {!sfrLoading && sfrAddress && (
                              <>
                                <CopyButton text={sfrAddress} label="Скопировать адрес СФР" />
                                <span className="muted">
                                  {sfrBy === "2gis" || sfrBy === "osm"
                                    ? `${sfrBy === "2gis" ? " (2ГИС)" : ""} — ${sfrNearest[0]?.km.toLocaleString("ru-RU")} км`
                                    : sfrBy === "city"
                                      ? ""
                                      : sfrBy === "district"
                                        ? " (по району)"
                                        : " (областное)"}
                                </span>
                              </>
                            )}
                            {!sfrLoading && sfrNearest.length > 1 && (
                              <details className="call-card-other-addresses">
                                <summary>Другие отделения: {sfrNearest.length - 1}</summary>
                                {sfrNearest.slice(1).map((o) => (
                                  <div key={o.address}>
                                    {o.address}
                                    {sfrBy === "2gis" ? " (2ГИС)" : ""} — {o.km.toLocaleString("ru-RU")} км
                                  </div>
                                ))}
                              </details>
                            )}
                            {!sfrLoading && sfrOthers.length > 0 && (
                              <details className="call-card-other-addresses">
                                <summary>Другие отделения {sfrBy === "district" ? "района" : "в городе"}: {sfrOthers.length}</summary>
                                {sfrOthers.map((other) => (
                                  <div key={other}>{other}</div>
                                ))}
                              </details>
                            )}
                          </div>
                        </>
                      )}
                      {inn && (
                        <div>
                          <strong>ИНН ЮЛ: </strong>
                          {inn}
                          {orgLoading ? " (поиск...)" : orgName ? ` — ${orgName}` : " (не найдено)"}
                        </div>
                      )}
                      {inn && !orgLoading && orgManagerName && (
                        <div>
                          <strong>Руководитель: </strong>
                          {orgManagerName}
                        </div>
                      )}
                      {restNoRegion.map((f, i) => (
                        <div key={i}>
                          {f.label && <strong>{f.label}: </strong>}
                          {f.label && isDepositLabel(f.label) ? formatMoney(f.value) : f.value}
                        </div>
                      ))}
                    </>
                  )}
                </div>
              </label>

              <label className="no-caption">
                <span className="money-field">
                  <input
                    value={dep}
                    onChange={(e) => setDep(e.target.value)}
                    placeholder="Деп."
                    disabled={submitting}
                  />
                  <span className="money-suffix">₽</span>
                </span>
              </label>

              <label className="no-caption">
                <input
                  value={codeIn}
                  onChange={(e) => setCodeIn(e.target.value)}
                  placeholder="код в:"
                  disabled={submitting}
                />
              </label>

              <label className="span-2">
                Описание
                <textarea
                  value={description}
                  onChange={(e) => setDescription(e.target.value)}
                  placeholder="Описание"
                  disabled={submitting}
                  rows={3}
                />
              </label>
            </div>

            {error && <p className="error-text">{error}</p>}

            {showCallback && (
              <div className="callback-picker">
                <span className="muted">Перезвонить через:</span>
                {[15, 30, 60, 120].map((m) => (
                  <button
                    key={m}
                    type="button"
                    className="secondary"
                    disabled={submitting}
                    onClick={() => handleCallback(new Date(Date.now() + m * 60_000))}
                  >
                    {m < 60 ? `${m} мин` : `${m / 60} ч`}
                  </button>
                ))}
                <input
                  type="datetime-local"
                  value={callbackCustom}
                  onChange={(e) => setCallbackCustom(e.target.value)}
                  disabled={submitting}
                />
                <button
                  type="button"
                  disabled={submitting || !callbackCustom}
                  onClick={() => handleCallback(new Date(callbackCustom))}
                >
                  Ок
                </button>
              </div>
            )}

            <div className="modal-actions call-card-actions">
              <div className="call-card-outcomes">
                <button type="button" className="secondary" onClick={() => handleOutcome("NOT_REACHED")} disabled={submitting}>
                  НДЗ
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("ANSWERING_MACHINE")} disabled={submitting}>
                  АО
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("NOT_PUSHED")} disabled={submitting}>
                  Недожал
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("SKIP_ON_CODE")} disabled={submitting}>
                  Скип на коде
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("LEP")} disabled={submitting}>
                  ЛЭП
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("SKIP_IMMEDIATE")} disabled={submitting}>
                  Скип сразу
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("OPER")} disabled={submitting}>
                  Опер
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("WRONG_PERSON")} disabled={submitting}>
                  Не тот человек
                </button>
                <button type="button" className="secondary" onClick={() => handleOutcome("REGION")} disabled={submitting}>
                  Регион
                </button>
                <button type="button" className="secondary" onClick={() => setShowCallback((v) => !v)} disabled={submitting}>
                  Перезвонить
                </button>
                {(contact.status === "IN_PROGRESS" || contact.status === "CALLBACK") && (
                  <button type="button" className="secondary" onClick={handlePostpone} disabled={submitting}>
                    Отложить
                  </button>
                )}
              </div>
              <select
                className={`call-card-source${source ? "" : " select-placeholder"}`}
                value={source}
                onChange={(e) => setSource(e.target.value)}
                disabled={submitting}
                aria-label="Чья база"
              >
                <option value="">Чья база</option>
                {sourceOptions.map((o) => (
                  <option key={o} value={o}>
                    {o}
                  </option>
                ))}
              </select>
              <button type="button" className="btn-save call-card-transfer" onClick={handleToTrubki} disabled={submitting}>
                {submitting ? "..." : "Передать"}
              </button>
            </div>
            {contact.batch && <p className="muted call-card-batch">База: {contact.batch.fileName}</p>}
          </>
        )}
      </div>
  );

  if (floating) return createPortal(card, floating.document.body);

  return (
    <div className="modal-overlay call-overlay" onClick={() => setMinimized(true)}>
      {card}
    </div>
  );
}
