import { useEffect, useState } from "react";
import { api, ApiError } from "../api/client";

interface Row {
  region: string;
  count: number;
  weight: number;
}

// "Частота регионов": a slider per region. The percentage is the region's share
// of the calls handed out with the current settings (call windows aside).
export function RegionWeights() {
  const [rows, setRows] = useState<Row[] | null>(null);
  const [defaultWeight, setDefaultWeight] = useState(10);
  const [error, setError] = useState<string | null>(null);

  function load() {
    api
      .get<{ defaultWeight: number; regions: Row[] }>("/contacts/region-weights")
      .then((res) => {
        setRows(res.regions);
        setDefaultWeight(res.defaultWeight);
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : "Не удалось загрузить"));
  }

  useEffect(load, []);

  async function save(region: string, weight: number) {
    setError(null);
    try {
      await api.patch("/contacts/region-weights", { region, weight });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сохранить");
    }
  }

  async function reset() {
    setError(null);
    try {
      await api.delete("/contacts/region-weights");
      load();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Не удалось сбросить");
    }
  }

  const total = (rows ?? []).reduce((sum, r) => sum + r.count * r.weight, 0);

  return (
    <section className="admin-field-card region-weights">
      <h2>Частота регионов</h2>
      <p className="muted">
        {defaultWeight} — обычная частота, 100 — в 10 раз чаще, 1 — в 10 раз реже. Процент показывает долю региона в
        выдаче из активных баз.
      </p>
      {error && <p className="error-text">{error}</p>}
      {rows === null && !error && <p className="muted">Загрузка...</p>}
      {rows?.length === 0 && <p className="muted">В активных базах нет контактов в очереди.</p>}
      {rows && rows.length > 0 && (
        <>
          <button type="button" className="secondary" onClick={reset}>
            Вернуть всем обычную частоту
          </button>
          <ul>
            {rows.map((r) => (
              <li key={r.region}>
                <span>
                  {r.region} <span className="muted">({r.count})</span>
                </span>
                <input
                  type="range"
                  min={1}
                  max={100}
                  value={r.weight}
                  aria-label={`Частота: ${r.region}`}
                  onChange={(e) => {
                    const weight = Number(e.target.value);
                    setRows(rows.map((x) => (x.region === r.region ? { ...x, weight } : x)));
                  }}
                  onPointerUp={(e) => save(r.region, Number(e.currentTarget.value))}
                  onKeyUp={(e) => save(r.region, Number(e.currentTarget.value))}
                />
                <strong>{r.weight}</strong>
                <span className="muted">{((r.count * r.weight * 100) / total).toFixed(1)}%</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
