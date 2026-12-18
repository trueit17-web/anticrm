const MONTHS: Record<string, string> = {
  Jan: "01", Feb: "02", Mar: "03", Apr: "04", May: "05", Jun: "06",
  Jul: "07", Aug: "08", Sep: "09", Oct: "10", Nov: "11", Dec: "12",
};

// Excel date cells stringified by JS look like
// "Mon Nov 23 1959 00:00:00 GMT+0000 (Coordinated Universal Time)". Turns
// that into "23.11.1959"; any other value is returned unchanged. The date
// parts are taken as written (no timezone shift) — it's a calendar date.
export function normalizeJsDateString(value: string): string {
  const m = /^[A-Z][a-z]{2} ([A-Z][a-z]{2}) (\d{1,2}) (\d{4}) \d{2}:\d{2}:\d{2} GMT[+-]\d{4}/.exec(value.trim());
  if (!m || !MONTHS[m[1]]) return value;
  return `${m[2].padStart(2, "0")}.${MONTHS[m[1]]}.${m[3]}`;
}
