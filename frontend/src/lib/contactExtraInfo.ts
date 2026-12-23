import { normalizeJsDateString } from "./normalizeDate";
import { expandAbbreviations } from "./expandAbbreviations";
// Contact.extraInfo is a flattened "Label: value; Label: value" string (see
// backend/src/utils/parseContactsFile.ts). Pulls out the couple of labels
// the call card treats specially — birth date and any extra phone numbers —
// and leaves the rest as individual {label, value} fields, one per line,
// for the generic "Доп. инфа" display.
const BIRTH_DATE_LABELS = ["дата рождения", "день рождения", "др", "birth date", "birthday"];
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
const INN_LABELS = ["инн юл", "инн (юл)", "инн юр.лица", "инн юридического лица", "инн организации"];
const ADDRESS_LABELS = ["адрес", "адреса", "адрес клиента", "адреса клиента", "address"];
// Not pulled out of `rest` (still shown generically like any other field)
// — just also captured separately so the СФР lookup can fall back to the
// region's capital office when the address's city isn't in that table, and
// so the call card can show it first with the region's local time. Exported
// so the call card can drop the duplicate region line from its generic list.
export const REGION_LABELS = [
  "регион",
  "область",
  "обл",
  "обл.",
  "регионы по адресам",
  "регион по адресам",
  "регионы по адресу",
  "регион по адресу",
  "регион прописки",
  "регионы",
  "region",
];
// Deposit columns stay in `rest`; the call card shows them as money.
export const DEPOSIT_LABELS = [
  "общая сумма депозитов",
  "сумма депозитов",
  "сумма депозита",
  "депозиты",
  "депозит",
  "deposits",
  "deposit",
];

// Also with a year: "Сумма депозитов 2023", "Депозиты 2024".
export function isDepositLabel(label: string): boolean {
  const l = label.trim().toLowerCase();
  return DEPOSIT_LABELS.includes(l) || /^(?:ожидаемый|фактический)\s+депозит\S*\s+(?:19|20)\d{2}(?:\s*г\.?)?$/.test(l) || /^(?:общая\s+)?(?:сумма\s+)?депозит\S*\s+(?:за\s+)?(?:19|20)\d{2}(?:\s*г\.?)?$/.test(l);
}

export interface ExtraInfoField {
  label: string | null;
  value: string;
}

export interface ParsedExtraInfo {
  birthDate: string | null;
  extraPhones: string[];
  inn: string | null;
  address: string | null;
  region: string | null;
  district: string | null;
  depositTotal: string | null;
  rest: ExtraInfoField[];
}

export function parseExtraInfo(extraInfo: string | null | undefined): ParsedExtraInfo {
  if (!extraInfo)
    return { birthDate: null, extraPhones: [], inn: null, address: null, region: null, district: null, depositTotal: null, rest: [] };

  let birthDate: string | null = null;
  let extraPhones: string[] = [];
  let inn: string | null = null;
  let address: string | null = null;
  let region: string | null = null;
  let depositTotal: string | null = null;
  let district: string | null = null;
  const rest: ExtraInfoField[] = [];

  // An address cell is often itself a ";"-separated list of spellings, so
  // unlabelled parts right after the address belong to it.
  let inAddress = false;

  for (const part of extraInfo.split(";").map((p) => p.trim())) {
    if (!part) continue;
    const sep = part.indexOf(":");
    if (sep === -1) {
      if (inAddress) address = address ? `${address}; ${part}` : part;
      else rest.push({ label: null, value: part });
      continue;
    }
    const label = part.slice(0, sep).trim();
    const value = part.slice(sep + 1).trim();
    const labelLower = label.toLowerCase();
    inAddress = ADDRESS_LABELS.includes(labelLower);
    // Captured but NOT removed from `rest` (falls through to the else below)
    // so it still shows in the generic list; the call card just also reads
    // these off the parsed result directly.
    if (REGION_LABELS.includes(labelLower)) region = value;
    if (labelLower === "район") district = value;
    if (isDepositLabel(labelLower)) depositTotal = value;

    if (BIRTH_DATE_LABELS.includes(labelLower)) {
      birthDate = normalizeJsDateString(value);
    } else if (EXTRA_PHONE_LABELS.includes(labelLower)) {
      extraPhones = value
        .split(",")
        .map((p) => p.trim())
        .filter(Boolean);
    } else if (INN_LABELS.includes(labelLower)) {
      inn = value;
    } else if (ADDRESS_LABELS.includes(labelLower)) {
      // A file may carry both "Адрес" and "Адреса" — keep every spelling.
      address = address ? `${address}; ${value}` : value;
    } else {
      rest.push({ label, value });
    }
  }

  return {
    birthDate,
    extraPhones,
    inn,
    address: address && expandAbbreviations(address),
    region: region && expandAbbreviations(region),
    district,
    depositTotal,
    rest,
  };
}

// True if `fullName` already visibly contains the birth date (real-world
// uploads sometimes bake it into the name column itself) — used to avoid
// showing "ФИО ... 11.05.1965 — 11.05.1965" in the call card header.
export function fullNameIncludesBirthDate(fullName: string | null | undefined, birthDate: string | null): boolean {
  if (!fullName || !birthDate) return false;
  return fullName.includes(birthDate);
}
