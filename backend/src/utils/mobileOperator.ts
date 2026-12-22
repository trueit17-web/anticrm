// Copy of frontend/src/lib/mobileOperator.ts — change both.
import { normalizePhone } from "./normalizePhone";
// Best-effort lookup of a Russian mobile carrier from a phone number's DEF-code
// (the 3 digits after +7/8). This is NOT authoritative: numbers get ported
// between operators (MNP), and this table only covers common ranges for the
// big four. Treat the result as a hint for statistics, not a verified fact —
// extend CODE_MAP below if you spot a wrong/missing code.
const CODE_MAP: Record<string, string> = {
  // МТС
  "910": "МТС", "911": "МТС", "912": "МТС", "913": "МТС", "914": "МТС",
  "915": "МТС", "916": "МТС", "917": "МТС", "918": "МТС", "919": "МТС",
  "980": "МТС", "981": "МТС", "982": "МТС", "983": "МТС", "984": "МТС",
  "985": "МТС", "986": "МТС", "987": "МТС", "988": "МТС", "989": "МТС",

  // Билайн
  "903": "Билайн", "905": "Билайн", "906": "Билайн", "909": "Билайн",
  "960": "Билайн", "961": "Билайн", "962": "Билайн", "963": "Билайн",
  "964": "Билайн", "965": "Билайн", "966": "Билайн", "967": "Билайн",
  "968": "Билайн", "969": "Билайн", "996": "Билайн", "999": "Билайн",

  // МегаФон
  "920": "МегаФон", "921": "МегаФон", "922": "МегаФон", "923": "МегаФон",
  "924": "МегаФон", "925": "МегаФон", "926": "МегаФон", "927": "МегаФон",
  "928": "МегаФон", "929": "МегаФон", "936": "МегаФон", "937": "МегаФон",
  "938": "МегаФон", "939": "МегаФон",

  // Tele2
  "900": "Tele2", "901": "Tele2", "902": "Tele2", "904": "Tele2",
  "908": "Tele2", "950": "Tele2", "951": "Tele2", "952": "Tele2",
  "953": "Tele2", "958": "Tele2", "977": "Tele2", "993": "Tele2",
  "995": "Tele2",
};

// The carriers this table can identify — offered as pet-rule targets.
export const MOBILE_OPERATORS = ["МТС", "Билайн", "МегаФон", "Tele2"] as const;

export function detectMobileOperator(rawPhone: string): string {
  const digits = rawPhone.replace(/\D/g, "");
  const local = digits.length > 10 ? digits.slice(-10) : digits;
  if (local.length < 10) return "—";
  const code = local.slice(0, 3);
  return CODE_MAP[code] ?? "Неизвестно";
}

// Same labels as EXTRA_PHONE_LABELS in frontend/src/lib/contactExtraInfo.ts.
const EXTRA_PHONE_LABELS = [
  "доп номера",
  "доп. номера",
  "дополнительные номера",
  "доп телефон",
  "доп. телефон",
  "другие номера",
  "дополнительные телефоны",
  "дополнительный телефон",
  "доп телефоны",
  "доп. телефоны",
  "additional phone",
  "additional phones",
];

// Carriers of every number the contact has (main and "Доп. номера"). Never
// empty, which is how the backfill tells computed rows apart.
export function contactOperators(phone: string, extraInfo: string | null | undefined): string[] {
  return [...new Set(contactNumbers(phone, extraInfo).map(detectMobileOperator))];
}

function contactNumbers(phone: string, extraInfo: string | null | undefined): string[] {
  const numbers = [phone];
  for (const part of (extraInfo ?? "").split(";")) {
    const sep = part.indexOf(":");
    if (sep !== -1 && EXTRA_PHONE_LABELS.includes(part.slice(0, sep).trim().toLowerCase())) {
      numbers.push(...part.slice(sep + 1).split(",").filter((p) => p.trim()));
    }
  }
  return numbers;
}

// Numbers of this carrier, and of these +7 codes, are removed from the bases,
// not called.
export const REMOVED_OPERATOR = "Билайн";
export const REMOVED_CODES = ["910"];
const isRemoved = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  return detectMobileOperator(phone) === REMOVED_OPERATOR || (digits.length >= 10 && REMOVED_CODES.includes(digits.slice(-10, -7)));
};

export function hasRemovedNumber(phone: string, extraInfo: string | null | undefined): boolean {
  return contactNumbers(phone, extraInfo).some(isRemoved);
}

// The contact without its removed numbers: another of its numbers
// takes over as the main one. null = it has no other number.
export function stripRemovedOperator(
  phone: string,
  extraInfo: string | null | undefined
): { phone: string; extraInfo: string | null } | null {
  let main = isRemoved(phone) ? null : phone;
  const parts = (extraInfo ?? "").split(";").map((part) => {
    const sep = part.indexOf(":");
    if (sep === -1 || !EXTRA_PHONE_LABELS.includes(part.slice(0, sep).trim().toLowerCase())) return part;
    const numbers = part.slice(sep + 1).split(",").map((n) => n.trim()).filter((n) => n && !isRemoved(n));
    if (!main && numbers.length) main = normalizePhone(numbers.shift()!);
    return `${part.slice(0, sep)}: ${numbers.join(", ")}`;
  });
  return main ? { phone: main, extraInfo: extraInfo ? parts.join(";") : null } : null;
}
