// Uploaded bases often hold names in CAPS (or all lower case): shows them as
// "Иванова-Петрова Анна Сергеевна". Words already in mixed case are kept.
const LOWERCASE_PARTS = new Set(["оглы", "оглу", "кызы"]);

export function formatName(name: string): string {
  return name.replace(/[a-zа-яё]+/gi, (word) => {
    const lower = word.toLowerCase();
    if (LOWERCASE_PARTS.has(lower)) return lower;
    if (word !== lower && word !== word.toUpperCase()) return word;
    return lower.charAt(0).toUpperCase() + lower.slice(1);
  });
}
