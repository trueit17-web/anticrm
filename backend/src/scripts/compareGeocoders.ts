// Checks our own geocoder against 2GIS on real client addresses before a
// branch is switched over:
//   node dist/scripts/compareGeocoders.js <branchId> [how many, default 40]
// Nothing is changed. Addresses 2GIS hasn't been asked about yet use up the
// branch's 2GIS requests.
import { prisma } from "../lib/prisma";
import { getTwogisApiKey } from "../modules/branches/branches.service";
import { splitExtraInfo } from "../modules/contacts/contacts.service";
import { nearestByDistance } from "../modules/contacts/socialFundOffices.service";
import { normalizeAddress } from "../utils/formatAddress";
import { geocodeOsm } from "../utils/nominatimGeocode";
import { geocode } from "../utils/twogisGeocode";

async function main() {
  const branchId = Number(process.argv[2]);
  const count = Number(process.argv[3] ?? 40);
  if (!branchId) throw new Error("Укажите номер филиала: node dist/scripts/compareGeocoders.js 1");
  const key = await getTwogisApiKey(branchId);
  if (!key) throw new Error("У филиала не задан ключ 2ГИС — сравнивать не с чем");

  const contacts = await prisma.contact.findMany({
    where: { branchId, extraInfo: { contains: "дрес", mode: "insensitive" } },
    orderBy: { id: "desc" },
    take: count * 3,
    select: { extraInfo: true, region: true },
  });

  const total = { checked: 0, same: 0, different: 0, onlyOsmFailed: 0, neither: 0 };
  for (const contact of contacts) {
    if (total.checked >= count) break;
    const fields = splitExtraInfo(contact.extraInfo);
    const cell = fields.find((f) => /^(адрес|адреса|адрес клиента|адреса клиента|address)$/i.test(f.label));
    if (!cell) continue;
    const district = fields.find((f) => /^район$/i.test(f.label))?.value;
    const address = normalizeAddress(cell.value, district, contact.region).main;
    if (!address) continue;

    const region = contact.region ?? undefined;
    const gis = await nearestByDistance(address, (a) => geocode(a, key), region);
    const osm = await nearestByDistance(address, geocodeOsm, region);
    if (!gis && !osm) {
      total.checked++;
      total.neither++;
      continue;
    }
    // Without a 2GIS answer there is nothing to judge by.
    if (!gis) continue;
    total.checked++;
    if (!osm) total.onlyOsmFailed++;
    else if (osm[0].address === gis[0].address) total.same++;
    else total.different++;
    if (!osm || osm[0].address !== gis[0].address) {
      console.log(`\n${address}\n  2ГИС:  ${gis[0].address} (${gis[0].km} км)`);
      console.log(`  свой:  ${osm ? `${osm[0].address} (${osm[0].km} км)` : "не нашёл"}`);
    }
  }

  console.log(`\nПроверено адресов: ${total.checked}`);
  console.log(`Ближайший СФР совпал: ${total.same}`);
  console.log(`Отличается: ${total.different}`);
  console.log(`Свой геокодер не нашёл: ${total.onlyOsmFailed}`);
  console.log(`Не нашёл никто: ${total.neither}`);
}

main()
  .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
