import { FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { SOFTPHONE_REFRESH } from "./Softphone";

interface Account {
  server: string;
  transport: string;
  login: string;
  hasPassword?: boolean;
}

interface BranchTelephony {
  installed: boolean;
  enabled: boolean;
  recordingDays: number;
  shared: Account;
  users: { id: number; fullName: string; account: Account; configured: boolean; registered: boolean; effective: string | null }[];
}

interface MyTelephony {
  enabled: boolean;
  registered?: boolean;
  account?: Account;
  shared?: Account;
}

interface Call {
  id: number;
  direction: "in" | "out";
  phone: string;
  startedAt: string;
  seconds: number;
  answered: boolean;
  hasRecording: boolean;
  userId: number;
  userName: string;
  contactName: string | null;
}

const EMPTY: Account = { server: "", transport: "udp", login: "" };

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Не удалось выполнить");

// Server, login and password of one PBX account.
function AccountForm({
  path,
  account,
  hint,
  onSaved,
}: {
  path: string;
  account: Account;
  hint: string;
  onSaved: () => void;
}) {
  const [server, setServer] = useState(account.server);
  const [transport, setTransport] = useState(account.transport);
  const [login, setLogin] = useState(account.login);
  const [password, setPassword] = useState("");
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run(action: () => Promise<unknown>, done: string) {
    setStatus(null);
    setError(null);
    try {
      await action();
      setPassword("");
      setStatus(done);
      window.dispatchEvent(new CustomEvent(SOFTPHONE_REFRESH));
      onSaved();
    } catch (err) {
      setError(errorText(err));
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    run(() => api.put(path, { server, transport, login, password: password || undefined }), "Сохранено");
  }

  return (
    <form className="telephony-form" onSubmit={save}>
      <label>
        Домен (или домен:порт)
        <input value={server} onChange={(e) => setServer(e.target.value)} placeholder="pbx.example.ru" autoComplete="off" />
      </label>
      <label>
        Транспорт
        <select value={transport} onChange={(e) => setTransport(e.target.value)}>
          <option value="udp">UDP</option>
          <option value="tcp">TCP</option>
        </select>
      </label>
      <label>
        Логин
        <input value={login} onChange={(e) => setLogin(e.target.value)} autoComplete="off" />
      </label>
      <label>
        Пароль
        <input
          type="password"
          value={password}
          onChange={(e) => setPassword(e.target.value)}
          placeholder={account.hasPassword ? "сохранён — оставьте пустым" : ""}
          autoComplete="new-password"
        />
      </label>
      <p className="muted">{hint}</p>
      <div className="softphone-buttons">
        <button type="submit">Сохранить</button>
        {(account.server || account.login) && (
          <button
            type="button"
            className="secondary"
            onClick={() =>
              run(async () => {
                await api.delete(path);
                setServer("");
                setLogin("");
                setTransport("udp");
              }, "Удалено")
            }
          >
            Удалить
          </button>
        )}
      </div>
      {status && <p className="muted">{status}</p>}
      {error && <p className="error-text">{error}</p>}
    </form>
  );
}

function Recording({ id }: { id: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => () => void (url && URL.revokeObjectURL(url)), [url]);

  if (url) return <audio controls autoPlay src={url} />;
  return (
    <>
      <button
        type="button"
        className="secondary"
        onClick={() =>
          api
            .blob(`/telephony/calls/${id}/recording`)
            .then((b) => setUrl(URL.createObjectURL(b)))
            .catch((err) => setError(errorText(err)))
        }
      >
        Прослушать
      </button>
      {error && <span className="error-text"> {error}</span>}
    </>
  );
}

function CallJournal({ users }: { users?: { id: number; fullName: string }[] }) {
  const [userId, setUserId] = useState("");
  const [calls, setCalls] = useState<Call[]>([]);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api
      .get<{ calls: Call[] }>(`/telephony/calls${userId ? `?userId=${userId}` : ""}`)
      .then((res) => {
        setCalls(res.calls);
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }

  useEffect(load, [userId]);

  const duration = (c: Call) =>
    c.answered ? `${Math.floor(c.seconds / 60)}:${String(c.seconds % 60).padStart(2, "0")}` : c.direction === "in" ? "пропущен" : "не дозвонились";

  return (
    <section className="admin-field-card contacts-bases own-bases-card">
      <h2>Журнал звонков</h2>
      <div className="softphone-buttons">
        {users && (
          <select value={userId} onChange={(e) => setUserId(e.target.value)} aria-label="Менеджер">
            <option value="">Все менеджеры</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>
        )}
        <button type="button" className="secondary" onClick={load}>
          Обновить
        </button>
      </div>
      {error && <p className="error-text">{error}</p>}
      {calls.length === 0 ? (
        <p className="empty-state">Звонков пока нет.</p>
      ) : (
        <div className="telephony-scroll">
          <table>
            <thead>
              <tr>
                <th>Когда</th>
                {users && <th>Менеджер</th>}
                <th>Тип</th>
                <th>Клиент</th>
                <th>Разговор</th>
                <th>Запись</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((c) => (
                <tr key={c.id}>
                  <td>{new Date(c.startedAt).toLocaleString("ru-RU", { dateStyle: "short", timeStyle: "short" })}</td>
                  {users && <td>{c.userName}</td>}
                  <td>{c.direction === "in" ? "входящий" : "исходящий"}</td>
                  <td>
                    {c.contactName && <div>{c.contactName}</div>}
                    {c.phone}
                  </td>
                  <td>{duration(c)}</td>
                  <td>{c.hasRecording ? <Recording id={c.id} /> : "—"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

// A manager's own account and calls.
export function MyTelephonySection() {
  const [data, setData] = useState<MyTelephony | null>(null);

  function load() {
    api.get<MyTelephony>("/telephony/me").then(setData).catch(() => {});
  }

  useEffect(load, []);

  if (!data?.account) return null;

  return (
    <>
      <section className="admin-field-card fit-content own-bases-card">
        <h2>Телефония</h2>
        {!data.enabled && <p className="muted">Звонилка в браузере сейчас выключена: звонки идут через MicroSIP.</p>}
        {data.enabled && <p className="muted">{data.registered ? "АТС подключена." : "АТС пока не подключена."}</p>}
        <AccountForm
          path="/telephony/account"
          account={data.account}
          hint={
            data.shared?.server
              ? `Пустые поля берутся из общих настроек (${data.shared.server}).`
              : "Данные вашей учётной записи на АТС — те же, что в MicroSIP."
          }
          onSaved={load}
        />
      </section>
      <CallJournal />
    </>
  );
}

export function BranchTelephonySection({ me }: { me: { id: number; fullName: string } }) {
  const [data, setData] = useState<BranchTelephony | null>(null);
  const [target, setTarget] = useState("0");
  const [days, setDays] = useState("30");
  const [error, setError] = useState<string | null>(null);

  function load() {
    api
      .get<BranchTelephony>("/telephony/accounts")
      .then((res) => {
        setData(res);
        setDays(String(res.recordingDays));
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  if (!data) return error ? <p className="error-text">{error}</p> : <p className="muted">Загрузка…</p>;

  function setSettings(change: { enabled?: boolean; recordingDays?: number }) {
    api
      .patch("/telephony/settings", change)
      .then(() => {
        window.dispatchEvent(new CustomEvent(SOFTPHONE_REFRESH));
        load();
      })
      .catch((err) => setError(errorText(err)));
  }

  // A SUPERADMIN isn't on the branch's list until they have an account of their own.
  const users = data.users.some((u) => u.id === me.id)
    ? data.users
    : [...data.users, { id: me.id, fullName: me.fullName, account: EMPTY, configured: false, registered: false, effective: null }];
  const selected = users.find((u) => String(u.id) === target);

  return (
    <>
      <section className="admin-field-card fit-content own-bases-card">
        <h2>Звонилка в браузере</h2>
        {!data.installed && (
          <p className="error-text">Сервер телефонии не запущен — пока звонки идут через MicroSIP.</p>
        )}
        <label className="telephony-check">
          <input type="checkbox" checked={data.enabled} onChange={(e) => setSettings({ enabled: e.target.checked })} />
          Включить для филиала
        </label>
        <form
          className="inline-form"
          onSubmit={(e) => {
            e.preventDefault();
            setSettings({ recordingDays: Number(days) });
          }}
        >
          <label>
            Хранить записи, дней
            <input type="number" min={1} max={365} value={days} onChange={(e) => setDays(e.target.value)} />
          </label>
          <button type="submit">Сохранить</button>
        </form>
        {error && <p className="error-text">{error}</p>}
      </section>

      <section className="admin-field-card fit-content own-bases-card">
        <h2>Данные АТС</h2>
        <label>
          Для кого
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value="0">Все менеджеры</option>
            {users.map((u) => (
              <option key={u.id} value={u.id}>
                {u.fullName}
              </option>
            ))}
          </select>
        </label>
        <AccountForm
          key={target}
          path={`/telephony/accounts/${target}`}
          account={target === "0" ? data.shared : (selected?.account ?? EMPTY)}
          hint={
            target === "0"
              ? "Обычно здесь достаточно домена и транспорта. Общие логин и пароль нужны, только если все звонят с одной учётной записи."
              : "Пустые домен, логин и пароль берутся из настроек «Все менеджеры»."
          }
          onSaved={load}
        />
        <div className="telephony-scroll">
          <table>
            <thead>
              <tr>
                <th>Менеджер</th>
                <th>Учётная запись</th>
                <th>Состояние</th>
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.fullName}</td>
                  <td>{u.effective ?? "—"}</td>
                  <td>{!u.configured ? "MicroSIP" : !data.enabled ? "выключено" : u.registered ? "АТС подключена" : "нет связи с АТС"}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <CallJournal users={users} />
    </>
  );
}
