import { FormEvent, useEffect, useState } from "react";
import { api, ApiError } from "../api/client";
import { SOFTPHONE_REFRESH } from "./Softphone";

interface Account {
  id?: number;
  name: string;
  server: string;
  transport: string;
  login: string;
  hasPassword?: boolean;
}

interface BranchTelephony {
  installed: boolean;
  enabled: boolean;
  recordingDays: number;
  shared: Account[];
  users: { id: number; fullName: string; accounts: Account[]; lines: { name: string; effective: string; registered: boolean }[] }[];
  // ping: ms, null = no answer, "unknown" = not measured yet.
  servers: { name: string; server: string; ping: number | null | "unknown" }[];
}

interface MyTelephony {
  enabled: boolean;
  lines: { key: string; name: string; registered: boolean }[];
  accounts: Account[];
  shared: Account[];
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

const EMPTY: Account = { name: "", server: "", transport: "udp", login: "" };

const errorText = (err: unknown) => (err instanceof ApiError ? err.message : "Не удалось выполнить");

// One telephony of one person (or of everyone): its name and account.
function AccountForm({ path, account, shared, onSaved }: { path: string; account: Account; shared?: Account; onSaved: () => void }) {
  const [name, setName] = useState(account.name);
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
    run(() => api.put(path, { id: account.id, name, server, transport, login, password: password || undefined }), "Сохранено");
  }

  return (
    <form className="telephony-form" onSubmit={save}>
      <label>
        Название телефонии
        <input value={name} onChange={(e) => setName(e.target.value)} placeholder="подпись на кнопке вызова" maxLength={30} />
      </label>
      <label>
        Домен (или домен:порт)
        <input value={server} onChange={(e) => setServer(e.target.value)} placeholder={shared?.server || "pbx.example.ru"} autoComplete="off" />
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
        <input value={login} onChange={(e) => setLogin(e.target.value)} placeholder={shared?.login ?? ""} autoComplete="off" />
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
      <div className="softphone-buttons">
        <button type="submit">Сохранить</button>
        {account.id !== undefined && (
          <button type="button" className="secondary" onClick={() => run(() => api.delete(`${path}/${account.id}`), "Удалено")}>
            Удалить
          </button>
        )}
      </div>
      {status && <p className="muted">{status}</p>}
      {error && <p className="error-text">{error}</p>}
    </form>
  );
}

// All telephonies of one person: their own rows, the shared ones they can fill
// in, and a button for one more.
function AccountList({ path, accounts, shared, onSaved }: { path: string; accounts: Account[]; shared: Account[]; onSaved: () => void }) {
  const [extra, setExtra] = useState(0);
  const missing = shared.filter((s) => !accounts.some((a) => a.name === s.name)).map((s) => ({ ...EMPTY, name: s.name, transport: s.transport }));
  const rows: Account[] = [...accounts, ...missing];
  const blanks = rows.length === 0 ? Math.max(1, extra) : extra;

  return (
    <>
      <div className="telephony-list">
        {rows.map((a) => (
          <AccountForm
            key={a.id ?? `name-${a.name}`}
            path={path}
            account={a}
            shared={shared.find((s) => s.name === a.name)}
            onSaved={onSaved}
          />
        ))}
        {Array.from({ length: blanks }, (_, i) => (
          <AccountForm
            key={`new-${rows.length}-${i}`}
            path={path}
            account={EMPTY}
            onSaved={() => {
              setExtra(0);
              onSaved();
            }}
          />
        ))}
      </div>
      {rows.length > 0 && (
        <button type="button" className="secondary" onClick={() => setExtra((n) => n + 1)}>
          Добавить телефонию
        </button>
      )}
    </>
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

// A manager's own accounts and calls.
export function MyTelephonySection() {
  const [data, setData] = useState<MyTelephony | null>(null);

  function load() {
    api.get<MyTelephony>("/telephony/me").then(setData).catch(() => {});
  }

  useEffect(load, []);

  if (!data) return null;

  return (
    <>
      <section className="admin-field-card fit-content own-bases-card">
        <h2>Телефония</h2>
        {!data.enabled && <p className="muted">Звонилка в браузере сейчас выключена: звонки идут через MicroSIP.</p>}
        {data.enabled &&
          data.lines.map((l) => (
            <p key={l.key} className="muted">
              {l.name}: {l.registered ? "подключена" : "пока не подключена"}
            </p>
          ))}
        <p className="muted">Данные вашей учётной записи на АТС — те же, что в MicroSIP. Пустые поля берутся из общих настроек.</p>
        <AccountList path="/telephony/account" accounts={data.accounts} shared={data.shared} onSaved={load} />
      </section>
      <CallJournal />
    </>
  );
}

const pingText = (ping: number | null | "unknown") => (ping === "unknown" ? "измеряется…" : ping === null ? "не отвечает на пинг" : `${ping} мс`);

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
        setError(null);
      })
      .catch((err) => setError(errorText(err)));
  }

  useEffect(() => {
    load();
    const timer = window.setInterval(load, 15_000);
    return () => window.clearInterval(timer);
  }, []);

  // Only when it changes on the server, not on every refresh over the user's typing.
  useEffect(() => {
    if (data) setDays(String(data.recordingDays));
  }, [data?.recordingDays]);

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
    : [...data.users, { id: me.id, fullName: me.fullName, accounts: [], lines: [] }];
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
        {data.servers.length > 0 && (
          <div className="telephony-scroll">
            <table>
              <thead>
                <tr>
                  <th>Телефония</th>
                  <th>Сервер</th>
                  <th>Пинг</th>
                </tr>
              </thead>
              <tbody>
                {data.servers.map((s) => (
                  <tr key={s.server}>
                    <td>{s.name}</td>
                    <td>{s.server}</td>
                    <td>{data.enabled && data.installed ? pingText(s.ping) : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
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
        <p className="muted">
          {target === "0"
            ? "Обычно здесь достаточно названия, домена и транспорта. Общие логин и пароль нужны, только если все звонят с одной учётной записи."
            : "Пустые домен, логин и пароль берутся из настроек «Все менеджеры» для телефонии с тем же названием."}
        </p>
        <AccountList
          key={target}
          path={`/telephony/accounts/${target}`}
          accounts={target === "0" ? data.shared : (selected?.accounts ?? [])}
          shared={target === "0" ? [] : data.shared}
          onSaved={load}
        />
        <div className="telephony-scroll">
          <table>
            <thead>
              <tr>
                <th>Менеджер</th>
                <th>Телефонии</th>
              </tr>
            </thead>
            <tbody>
              {data.users.map((u) => (
                <tr key={u.id}>
                  <td>{u.fullName}</td>
                  <td>
                    {u.lines.length === 0
                      ? "MicroSIP"
                      : u.lines.map((l) => (
                          <div key={l.effective}>
                            {l.name}: {l.effective} — {!data.enabled ? "выключено" : l.registered ? "подключена" : "нет связи с АТС"}
                          </div>
                        ))}
                  </td>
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
