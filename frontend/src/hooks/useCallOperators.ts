import { useEffect, useState } from "react";
import { api } from "../api/client";

// The carriers «Звонить!» hands out, with the short names used on the rail.
// Билайн numbers are removed from the bases, so it is not offered.
export const CALL_OPERATORS: [string, string][] = [
  ["МТС", "МТС"],
  ["Tele2", "Т2"],
  ["МегаФон", "Мега"],
];

const ALL = CALL_OPERATORS.map(([id]) => id);

export function useCallOperators(enabled: boolean) {
  const [active, setActive] = useState<string[]>(ALL);

  useEffect(() => {
    if (!enabled) return;
    api
      .get<{ operators: string[] }>("/contacts/my-operators")
      .then((res) => setActive(res.operators.length ? res.operators : ALL))
      .catch(() => undefined);
  }, [enabled]);

  // Switches one on or off; the last one stays on — no carriers would mean no calls.
  async function toggle(operator: string) {
    const next = active.includes(operator) ? active.filter((o) => o !== operator) : [...active, operator];
    if (next.length === 0) return;
    setActive(next);
    try {
      await api.patch("/contacts/my-operators", { operators: next });
    } catch (err) {
      setActive(active);
      throw err;
    }
  }

  return [active, toggle] as const;
}
