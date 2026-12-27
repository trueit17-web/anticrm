import { FormEvent, useEffect, useState } from "react";
import { api } from "../api/client";
import { useAuth } from "../auth/AuthContext";
import {
  answerCall,
  clearSoftphoneMessage,
  connectSoftphone,
  dialNumber,
  disconnectSoftphone,
  hangUp,
  sendDigit,
  setCallerName,
  setLines,
  SoftphoneCall,
  SoftphoneLine,
  toggleMute,
  useSoftphone,
} from "../lib/softphone";
import { IconPhone } from "./icons";

// Fired after telephony settings change, so the phone signs in at once.
export const SOFTPHONE_REFRESH = "softphone:refresh";

const STAGES: Record<SoftphoneCall["stage"], string> = {
  calling: "Набираю…",
  ringing: "Гудки",
  incoming: "Входящий звонок",
  talking: "Разговор",
};

function useElapsed(since: number | null): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (since === null) return;
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [since]);
  if (since === null) return "";
  const seconds = Math.max(0, Math.floor((now - since) / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// The current call with its buttons — used in the floating panel and, so it is
// there in the detached window too, inside the call card.
export function CallControls() {
  const { call } = useSoftphone();
  const [keypad, setKeypad] = useState(false);
  const elapsed = useElapsed(call?.since ?? null);
  if (!call) return null;

  return (
    <div className="softphone-call">
      <div>
        <strong>{call.name ?? call.phone}</strong>
        {call.name && <span className="muted"> {call.phone}</span>}
      </div>
      <div className="muted">
        {STAGES[call.stage]} {elapsed}
        {call.line && ` · ${call.line}`}
      </div>
      <div className="softphone-buttons">
        {call.stage === "incoming" && (
          <button type="button" className="btn-save" onClick={answerCall}>
            Ответить
          </button>
        )}
        {call.stage === "talking" && (
          <>
            <button type="button" className="secondary" onClick={toggleMute}>
              {call.muted ? "Включить микрофон" : "Выключить микрофон"}
            </button>
            <button type="button" className="secondary" onClick={() => setKeypad((v) => !v)}>
              Цифры
            </button>
          </>
        )}
        <button type="button" className="btn-cancel" onClick={hangUp}>
          {call.stage === "incoming" ? "Отклонить" : "Сбросить"}
        </button>
      </div>
      {keypad && call.stage === "talking" && (
        <div className="softphone-keypad">
          {"123456789*0#".split("").map((d) => (
            <button key={d} type="button" className="secondary" onClick={() => sendDigit(d)}>
              {d}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// Any number, typed or pasted: through the browser phone when a telephony is
// connected, otherwise handed to the desktop one (MicroSIP).
function Dialer({ onCalled }: { onCalled: () => void }) {
  const { connected, lines } = useSoftphone();
  const [number, setNumber] = useState("");
  const ready = connected ? lines.filter((l) => l.registered) : [];
  // «8 (900) 123-45-67» and the like: only what can be dialled is kept.
  const digits = number.replace(/[^0-9*#]/g, "");

  function call(lineKey: string) {
    if (!digits) return;
    dialNumber(number.trim(), null, lineKey);
    setNumber("");
    onCalled();
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    if (ready.length) call(ready[0].key);
    else if (digits) window.location.href = `tel:${digits}`;
  }

  return (
    <form className="softphone-dialer" onSubmit={submit}>
      <input
        type="tel"
        value={number}
        onChange={(e) => setNumber(e.target.value.replace(/[^0-9+*#()\s.-]/g, ""))}
        placeholder="Номер телефона"
        aria-label="Номер телефона"
        maxLength={30}
        autoFocus
      />
      <div className="softphone-keypad">
        {"123456789*0#".split("").map((d) => (
          <button key={d} type="button" className="secondary" onClick={() => setNumber((n) => n + d)}>
            {d}
          </button>
        ))}
      </div>
      <div className="softphone-buttons">
        {ready.length === 0 && (
          <button type="submit" className="btn-save" disabled={!digits}>
            Позвонить через MicroSIP
          </button>
        )}
        {ready.map((l) => (
          <button key={l.key} type="button" className="btn-save" disabled={!digits} onClick={() => call(l.key)}>
            {ready.length > 1 ? l.name : "Позвонить"}
          </button>
        ))}
        <button type="button" className="secondary" disabled={!number} onClick={() => setNumber((n) => n.slice(0, -1))}>
          Стереть
        </button>
      </div>
    </form>
  );
}

// Signs the user's phone in wherever they are in the CRM, so incoming calls
// ring on any page.
export function Softphone() {
  const { user } = useAuth();
  const { call, message } = useSoftphone();
  const canCall = !!user && user.role !== "USER";
  // The branch has «Прозвон» switched on (otherwise the request below is refused).
  const [available, setAvailable] = useState(false);
  const [dialing, setDialing] = useState(false);

  useEffect(() => {
    if (!canCall) return;
    let alive = true;
    const refresh = () => {
      api
        .get<{ sip: { user: string; password: string } | null; lines?: SoftphoneLine[] }>("/telephony/me")
        .then((res) => {
          if (!alive) return;
          setAvailable(true);
          if (res.sip) {
            connectSoftphone(res.sip.user, res.sip.password);
            setLines(res.lines ?? []);
          } else disconnectSoftphone();
        })
        .catch(() => {});
    };
    refresh();
    const timer = window.setInterval(refresh, 20_000);
    window.addEventListener(SOFTPHONE_REFRESH, refresh);
    return () => {
      alive = false;
      setAvailable(false);
      setDialing(false);
      window.clearInterval(timer);
      window.removeEventListener(SOFTPHONE_REFRESH, refresh);
      disconnectSoftphone();
    };
  }, [canCall, user?.id]);

  const incomingPhone = call?.direction === "in" ? call.phone : null;
  useEffect(() => {
    if (!incomingPhone) return;
    api
      .get<{ fullName: string | null }>(`/telephony/lookup?phone=${encodeURIComponent(incomingPhone)}`)
      .then((res) => setCallerName(res.fullName))
      .catch(() => {});
  }, [incomingPhone]);

  if (!canCall || (!available && !call && !message)) return null;

  return (
    <>
      {(call || message || dialing) && (
        <div className="softphone-panel" role="status">
          {call ? (
            <CallControls />
          ) : (
            <>
              {message && (
                <div className="softphone-buttons">
                  <span className="error-text">{message}</span>
                  <button type="button" className="secondary" onClick={clearSoftphoneMessage}>
                    Закрыть
                  </button>
                </div>
              )}
              {dialing && <Dialer onCalled={() => setDialing(false)} />}
            </>
          )}
        </div>
      )}
      {available && (
        <button
          type="button"
          className="softphone-fab"
          onClick={() => setDialing((v) => !v)}
          title="Номеронабиратель"
          aria-label="Номеронабиратель"
          aria-expanded={dialing}
        >
          <IconPhone width={22} height={22} />
        </button>
      )}
    </>
  );
}
