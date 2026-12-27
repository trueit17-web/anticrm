import { Request, Response } from "express";
import { z } from "zod";
import {
  countSocialFundOffices,
  createSocialFundOffice,
  deleteSocialFundOffice,
  DuplicateCityError,
  exportSocialFundOfficesCsv,
  importSocialFundOfficesCsv,
  listSocialFundOffices,
  lookupSocialFundAddress,
  searchSocialFundOffices,
  updateSocialFundOffice,
} from "./socialFundOffices.service";
import { resolveBranchId } from "../../utils/branchScope";
import { getGeocoder, getTwogisApiKey } from "../branches/branches.service";
import { geocodeOsm } from "../../utils/nominatimGeocode";
import { geocode } from "../../utils/twogisGeocode";

export async function listSocialFundOfficesHandler(_req: Request, res: Response) {
  const offices = await listSocialFundOffices();
  res.json({ offices });
}

// Editor modal: searchable, capped list so a multi-thousand-row table can be
// managed without loading it all at once.
const OFFICE_SEARCH_LIMIT = 100;

export async function searchSocialFundOfficesHandler(req: Request, res: Response) {
  const search = typeof req.query.search === "string" ? req.query.search.trim() : "";
  const result = await searchSocialFundOffices(search, OFFICE_SEARCH_LIMIT);
  res.json({ ...result, limit: OFFICE_SEARCH_LIMIT });
}

// The admin page only shows a count + download link — the list itself can
// be thousands of rows, too many to usefully render.
export async function countSocialFundOfficesHandler(_req: Request, res: Response) {
  const count = await countSocialFundOffices();
  res.json({ count });
}

export async function exportSocialFundOfficesHandler(_req: Request, res: Response) {
  const csv = await exportSocialFundOfficesCsv();
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="sfr_offices.csv"');
  res.send(csv);
}

const createSchema = z.object({ city: z.string().trim().min(1), address: z.string().trim().min(1) });

export async function createSocialFundOfficeHandler(req: Request, res: Response) {
  const parsed = createSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Проверьте поля формы", details: parsed.error.flatten() });
  }
  try {
    const office = await createSocialFundOffice(parsed.data.city.trim(), parsed.data.address.trim());
    res.status(201).json({ office });
  } catch (err) {
    if (err instanceof DuplicateCityError) {
      return res.status(409).json({ error: "Такой город уже есть в списке" });
    }
    throw err;
  }
}

const updateSchema = z.object({
  city: z.string().trim().min(1).optional(),
  address: z.string().trim().min(1).optional(),
});

export async function updateSocialFundOfficeHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const parsed = updateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Проверьте поля формы", details: parsed.error.flatten() });
  }
  try {
    const office = await updateSocialFundOffice(id, parsed.data);
    if (!office) return res.status(404).json({ error: "Запись не найдена" });
    res.json({ office });
  } catch (err) {
    if (err instanceof DuplicateCityError) {
      return res.status(409).json({ error: "Такой город уже есть в списке" });
    }
    throw err;
  }
}

export async function deleteSocialFundOfficeHandler(req: Request, res: Response) {
  const id = Number(req.params.id);
  const deleted = await deleteSocialFundOffice(id);
  if (!deleted) return res.status(404).json({ error: "Запись не найдена" });
  res.status(204).send();
}

// `address` may be empty when the contact only has a "Регион" field —
// lookupSocialFundAddress falls back to the region hint in that case.
const lookupSchema = z.object({
  address: z.string().optional(),
  region: z.string().optional(),
  cell: z.string().max(600).optional(),
});

async function branchGeocoder(branchId: number) {
  if ((await getGeocoder(branchId)) === "nominatim") return { by: "osm" as const, geocode: geocodeOsm };
  const key = await getTwogisApiKey(branchId);
  return key ? { by: "2gis" as const, geocode: (address: string) => geocode(address, key) } : null;
}

export async function lookupSocialFundOfficeHandler(req: Request, res: Response) {
  const parsed = lookupSchema.safeParse(req.query);
  if (!parsed.success) {
    return res.status(400).json({ error: "Укажите адрес или регион" });
  }
  const branchId = await resolveBranchId(req);
  const result = await lookupSocialFundAddress(
    parsed.data.address ?? "",
    parsed.data.region,
    parsed.data.cell,
    branchId === null ? null : await branchGeocoder(branchId)
  );
  res.json(result);
}

export async function importSocialFundOfficesHandler(req: Request, res: Response) {
  if (!req.file) return res.status(400).json({ error: "Файл не передан" });
  const result = await importSocialFundOfficesCsv(req.file.buffer.toString("utf8"));
  res.json(result);
}
