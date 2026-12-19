import { useEffect, useState } from "react";
import { api } from "../api/client";

// The user's priority carrier, shared by the rail dropdown and the call card.
const EVENT = "preferred-operator";

export function usePreferredOperator(enabled: boolean) {
  const [operator, setOperator] = useState("");

  useEffect(() => {
    if (!enabled) return;
    const onChange = (e: Event) => setOperator((e as CustomEvent<string>).detail);
    window.addEventListener(EVENT, onChange);
    api
      .get<{ operator: string | null }>("/contacts/my-operator")
      .then((res) => setOperator(res.operator ?? ""))
      .catch(() => undefined);
    return () => window.removeEventListener(EVENT, onChange);
  }, [enabled]);

  async function save(next: string) {
    await api.patch("/contacts/my-operator", { operator: next || null });
    window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  }

  return [operator, save] as const;
}
