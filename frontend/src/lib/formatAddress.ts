// Tidies a client address for display in the call card:
//   "челябинская обл,454080,г.челябинск,ул.труда,д.161,кв.57"
//   "г.челябинск,ул.труда,161,57"
//     → "г. Челябинск, ул. Труда, д. 161, кв. 57"
// Postal index, country and region are dropped (the region has its own line).
// Anything that isn't recognised is kept, and an address with no street/house
// to work with is returned as it was — better raw than mangled.
// (\b doesn't work with Cyrillic, hence the explicit (^|\s) / (?=\s|$).)

const STREET_TYPES: [string, string][] = [
  ["улица|ул", "ул."],
  ["проспект|просп|пр-кт|пр-т", "пр-т"],
  ["переулок|пер", "пер."],
  ["бульвар|б-р|бул", "б-р"],
  ["шоссе|ш", "ш."],
  ["набережная|наб", "наб."],
  ["площадь|пл", "пл."],
  ["проезд|пр-д", "проезд"],
  ["микрорайон|мкр-н|мкрн|мкр", "мкр"],
  ["тракт", "тракт"],
  ["аллея", "аллея"],
  ["тупик|туп", "туп."],
  ["квартал|кв-л", "кв-л"],
];

const SETTLEMENT_TYPES: [string, string][] = [
  ["город|гор|г", "г."],
  ["пгт|рп", "пгт"],
  ["поселок|посёлок|пос|п", "п."],
  ["село|с", "с."],
  ["деревня|дер", "дер."],
  ["станица|ст-ца", "ст-ца"],
  ["хутор|х", "х."],
];

const LOWERCASE_WORDS = new Set(["лет", "им", "им.", "имени", "на", "года", "и"]);

function capitalize(name: string): string {
  return name
    .toLowerCase()
    .split(" ")
    .map((word, wi) =>
      wi > 0 && LOWERCASE_WORDS.has(word)
        ? word
        : word
            .split("-")
            .map((p, i) => (i > 0 && LOWERCASE_WORDS.has(p) ? p : p.charAt(0).toUpperCase() + p.slice(1)))
            .join("-")
    )
    .join(" ");
}

// "ул труда" / "труда ул." → canonical short type + name.
function matchTyped(part: string, types: [string, string][]): { type: string; name: string } | null {
  for (const [pattern, type] of types) {
    const before = new RegExp(`^(?:${pattern})(?:\\.\\s*|\\s+)(.+)$`, "i").exec(part);
    if (before) return { type, name: before[1].trim() };
    const after = new RegExp(`^(.+?)\\s+(?:${pattern})\\.?$`, "i").exec(part);
    if (after) return { type, name: after[1].trim() };
  }
  return null;
}

const NUM = "\\d+[а-яa-z]?(?:/\\d+[а-яa-z]?)?";

export function formatAddress(raw: string): string {
  let text = raw
    .replace(/;/g, ",")
    .replace(/(^|[\s,])\d{6}(?=[\s,]|$)/g, "$1")
    .replace(/(^|[\s,])(россия|российская федерация|рф)(?=[\s,.]|$)/gi, "$1")
    .replace(/\s+/g, " ");

  // Split "ул.труда д.161 кв.57" style runs into comma-separated parts.
  const markers =
    "ул\\.|улица |пр-кт|пр-т|проспект |пер\\.|переулок |б-р|бульвар |мкр|ш\\.|наб\\.|пл\\.|д\\.|д(?= \\d)|дом |кв\\.|кв(?= \\d)|квартира |корп\\.|корп(?= \\d)|корпус |стр\\.|г\\.|город |с\\.|пос\\.|пгт |дер\\.";
  // Only split when something follows the marker — "труда ул." stays whole.
  text = text.replace(new RegExp(` (?=(?:${markers})\\s*[^\\s,])`, "gi"), ", ");

  const parts = text
    .split(",")
    .map((p) => p.trim().replace(/^\.+|\.+$/g, "").trim())
    .filter(Boolean);

  let region = "";
  let district = "";
  let settlement: { type: string; name: string } | null = null;
  let street: { type: string; name: string } | null = null;
  let house = "";
  let corpus = "";
  let building = "";
  let flat = "";
  const rest: string[] = [];

  const takeNumber = (value: string) => {
    if (!house) house = value;
    else if (!flat) flat = value;
    else rest.push(value);
  };

  for (const part of parts) {
    let m: RegExpExecArray | null;
    if ((m = new RegExp(`^(?:квартира|кв)\\.?\\s*(${NUM})$`, "i").exec(part))) flat = m[1];
    else if ((m = new RegExp(`^(?:дом|д)\\.?\\s*(${NUM})$`, "i").exec(part))) house = m[1];
    else if ((m = new RegExp(`^(?:корпус|корп|к)\\.?\\s*(${NUM})$`, "i").exec(part))) corpus = m[1];
    else if ((m = new RegExp(`^(?:строение|стр)\\.?\\s*(${NUM})$`, "i").exec(part))) building = m[1];
    else if ((m = new RegExp(`^(${NUM})\\s*-\\s*(\\d+)$`, "i").exec(part))) {
      takeNumber(m[1]);
      takeNumber(m[2]);
    } else if (new RegExp(`^${NUM}$`, "i").test(part)) takeNumber(part);
    else if (/(^|\s)(обл|область|край|республика|респ|автономный округ|ао)(?=\.|\s|$)/i.test(part)) region = part;
    else if (/(^|\s)(р-н|район)(?=\.|\s|$)/i.test(part)) district = part;
    else {
      // Trailing bare numbers ("ул. труда 161 57") are house and flat.
      const tail = new RegExp(`^(.*?[а-яёa-z.].*?)((?:\\s+${NUM}(?:\\s*-\\s*\\d+)?){1,2})$`, "i").exec(part);
      const body = tail ? tail[1].trim() : part;
      const typedStreet = matchTyped(body, STREET_TYPES);
      if (typedStreet) {
        street = typedStreet;
        for (const n of tail ? tail[2].trim().split(/\s+|\s*-\s*/) : []) takeNumber(n);
        continue;
      }
      // "д. Ивановка" is a village, "д. 5" (handled above) is a house.
      const village = /^д\.\s*([а-яё].+)$/i.exec(part);
      const typedPlace = village ? { type: "дер.", name: village[1] } : matchTyped(part, SETTLEMENT_TYPES);
      if (typedPlace && !settlement) settlement = typedPlace;
      else rest.push(part);
    }
  }

  if (!street && !house) return raw;

  const out: string[] = [];
  const isCity = settlement?.type === "г.";
  if (!settlement && region && !street) out.push(capitalize(region));
  if (district && !isCity) out.push(district.charAt(0).toUpperCase() + district.slice(1));
  if (settlement) out.push(`${settlement.type} ${capitalize(settlement.name)}`);
  // Words with no type ("челябинск") keep their place before the street.
  out.push(...rest.map(capitalize));
  if (street) out.push(`${street.type} ${capitalize(street.name)}`);
  if (house) out.push(`д. ${house}`);
  if (corpus) out.push(`корп. ${corpus}`);
  if (building) out.push(`стр. ${building}`);
  if (flat) out.push(`кв. ${flat}`);
  return out.join(", ");
}
