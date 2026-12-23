// The three kinds of deposit a base may carry, read out of the flattened
// "Header: value; …" extraInfo so the queue can be filtered by a threshold.

export const DEPOSIT_KINDS = ["expected2025", "actual2025", "sum2023"] as const;
export type DepositKind = (typeof DEPOSIT_KINDS)[number];

export const DEPOSIT_COLUMNS: Record<DepositKind, "depExpected2025" | "depActual2025" | "depSum2023"> = {
  expected2025: "depExpected2025",
  actual2025: "depActual2025",
  sum2023: "depSum2023",
};

// Raise to have every contact's deposits read again at server start.
export const DEPOSIT_RULE_VERSION = 1;

function kindOfLabel(label: string): DepositKind | null {
  const l = label.toLowerCase().replace(/ё/g, "е");
  if (!l.includes("депозит")) return null;
  if (l.includes("2025")) {
    if (l.includes("ожида")) return "expected2025";
    return l.includes("фактич") ? "actual2025" : null;
  }
  return l.includes("2023") ? "sum2023" : null;
}

// "2 322 233,50 руб.", "2,322,233", "2322233.5" → number; anything else → null.
export function parseAmount(raw: string): number | null {
  let s = raw.replace(/\s|₽|rub|руб\.?|р\.?$/gi, "");
  if (!/^\d[\d.,]*$/.test(s)) return null;
  s = s.replace(/[.,]+$/, "");
  const commas = (s.match(/,/g) || []).length;
  const dots = (s.match(/\./g) || []).length;
  if (commas && dots) {
    s = s.lastIndexOf(",") > s.lastIndexOf(".") ? s.replace(/\./g, "").replace(",", ".") : s.replace(/,/g, "");
  } else if (commas > 1) {
    s = s.replace(/,/g, "");
  } else if (dots > 1) {
    s = s.replace(/\./g, "");
  } else if (commas === 1 || dots === 1) {
    // Exactly three digits after a lone separator group thousands.
    const at = Math.max(s.indexOf(","), s.indexOf("."));
    s = s.length - at - 1 === 3 ? s.slice(0, at) + s.slice(at + 1) : s.replace(",", ".");
  }
  const n = parseFloat(s);
  return Number.isFinite(n) ? n : null;
}

export function contactDeposits(extraInfo: string | null | undefined) {
  const found = { depExpected2025: null as number | null, depActual2025: null as number | null, depSum2023: null as number | null };
  for (const part of (extraInfo ?? "").split(";")) {
    const sep = part.indexOf(":");
    if (sep === -1) continue;
    const kind = kindOfLabel(part.slice(0, sep).trim());
    if (!kind) continue;
    const amount = parseAmount(part.slice(sep + 1));
    if (amount !== null) found[DEPOSIT_COLUMNS[kind]] = amount;
  }
  return found;
}
