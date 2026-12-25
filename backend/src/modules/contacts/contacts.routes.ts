import { NextFunction, Request, Response, Router } from "express";
import { Role } from "@prisma/client";
import { requireAuth, requireRole } from "../../middleware/auth";
import { asyncHandler } from "../../utils/asyncHandler";
import { contactsUpload } from "../../middleware/contactsUpload";
import { resolveBranchId } from "../../utils/branchScope";
import { isContactsEnabled } from "../branches/branches.service";
import {
  exportBatchHandler,
  regionSummaryHandler,
  setBatchActiveHandler,
  setBatchBranchesHandler,
  setBatchUsersHandler,
  listBatchUsersHandler,
  postponeContactHandler,
  searchContactsHandler,
  listRegionWeightsHandler,
  setRegionWeightHandler,
  resetRegionWeightsHandler,
  findContactHoldersHandler,
  deleteContactHandler,
  listBranchManagersHandler,
  listPersonalBatchesHandler,
  setPersonalBatchActiveHandler,
  setManagerSettingsHandler,
  deleteGivenBatchHandler,
  activeCallsHandler,
  setCallWindowsHandler,
  getMyDepositHandler,
  setMyDepositHandler,
  getMyMixHandler,
  setMyMixHandler,
  listMyBatchesHandler,
  deleteMyBatchHandler,
  setMyBatchActiveHandler,
  getMyOperatorsHandler,
  setMyOperatorsHandler,
  setSkipNoLocationHandler,
  claimContactHandler,
  cleanAddressHandler,
  claimNextHandler,
  convertToAppealHandler,
  deleteBatchHandler,
  getContactStatsHandler,
  listBatchesHandler,
  listMineHandler,
  listQueueHandler,
  lookupOrgHandler,
  releaseContactHandler,
  resumeContactHandler,
  setOutcomeHandler,
  uploadBatchHandler,
} from "./contacts.controller";
import {
  countSocialFundOfficesHandler,
  createSocialFundOfficeHandler,
  deleteSocialFundOfficeHandler,
  exportSocialFundOfficesHandler,
  importSocialFundOfficesHandler,
  listSocialFundOfficesHandler,
  lookupSocialFundOfficeHandler,
  searchSocialFundOfficesHandler,
  updateSocialFundOfficeHandler,
} from "./socialFundOffices.controller";

export const contactsRouter = Router();

contactsRouter.use(requireAuth);

// SUPERADMIN can flip the whole module off per branch (Филиалы page) — a
// disabled branch 403s every /contacts route, not just a hidden nav icon.
// branchId === null (SUPERADMIN with no branch picked) falls through; the
// individual handlers already require a branch to be selected.
contactsRouter.use(
  asyncHandler(async (req: Request, res: Response, next: NextFunction) => {
    const branchId = await resolveBranchId(req);
    if (branchId !== null && !(await isContactsEnabled(branchId))) {
      return res.status(403).json({ error: "Модуль «Прозвон» отключён для этого филиала" });
    }
    next();
  })
);

// The carriers each user has switched on for «Звонить!».
contactsRouter.get("/my-operators", asyncHandler(getMyOperatorsHandler));
contactsRouter.patch("/my-operators", asyncHandler(setMyOperatorsHandler));

// «Миксовать»: how often «Звонить!» draws from the shared bases rather than the user's own.
contactsRouter.get("/my-mix", asyncHandler(getMyMixHandler));
contactsRouter.patch("/my-mix", asyncHandler(setMyMixHandler));
// The deposit threshold «Звонить!» keeps to.
contactsRouter.get("/my-deposit", asyncHandler(getMyDepositHandler));
contactsRouter.patch("/my-deposit", asyncHandler(setMyDepositHandler));
// A manager's own bases.
contactsRouter.get("/my-batches", asyncHandler(listMyBatchesHandler));
contactsRouter.patch("/my-batches/:id/active", asyncHandler(setMyBatchActiveHandler));
contactsRouter.delete("/my-batches/:id", asyncHandler(deleteMyBatchHandler));

// Managers' personal bases and «Звонить!» settings, as the admins see them.
contactsRouter.get("/managers", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(listBranchManagersHandler));
contactsRouter.get("/personal-batches", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(listPersonalBatchesHandler));
contactsRouter.patch("/personal-batches/:id/active", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(setPersonalBatchActiveHandler));
contactsRouter.patch("/managers/:id/settings", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(setManagerSettingsHandler));
contactsRouter.delete("/personal-batches/:id", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(deleteGivenBatchHandler));

// Uploading a client base — admin only; one shared queue per branch, fed by
// the branch's active batch (see contacts.service.ts's visibleQueueWhere).
contactsRouter.post(
  "/upload",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  contactsUpload.single("file"),
  asyncHandler(uploadBatchHandler)
);
contactsRouter.get("/batches", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(listBatchesHandler));
contactsRouter.patch(
  "/batches/:id/active",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(setBatchActiveHandler)
);
contactsRouter.patch(
  "/batches/:id/branches",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(setBatchBranchesHandler)
);
contactsRouter.patch(
  "/batches/:id/users",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(setBatchUsersHandler)
);
contactsRouter.get("/batch-users", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(listBatchUsersHandler));
contactsRouter.get(
  "/batches/:id/export",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(exportBatchHandler)
);
contactsRouter.patch("/call-windows", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(setCallWindowsHandler));
contactsRouter.patch("/skip-no-location", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(setSkipNoLocationHandler));
contactsRouter.get("/region-summary", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(regionSummaryHandler));
contactsRouter.delete(
  "/batches/:id",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(deleteBatchHandler)
);

// Прозвон statistics for the Статистика page. Must come before "/:id/*"
// routes so "stats" isn't parsed as a contact id.
contactsRouter.get(
  "/stats",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(getContactStatsHandler)
);

// Working the call queue — managers do the actual calling.
contactsRouter.get(
  "/queue",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(listQueueHandler)
);
contactsRouter.get(
  "/mine",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(listMineHandler)
);
contactsRouter.post(
  "/claim-next",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(claimNextHandler)
);
contactsRouter.get(
  "/:id/resume",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(resumeContactHandler)
);
contactsRouter.post(
  "/:id/claim",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(claimContactHandler)
);
contactsRouter.patch(
  "/:id/outcome",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(setOutcomeHandler)
);
contactsRouter.post(
  "/:id/clean-address",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(cleanAddressHandler)
);
contactsRouter.post(
  "/:id/postpone",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(postponeContactHandler)
);
contactsRouter.get(
  "/holders",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(findContactHoldersHandler)
);
contactsRouter.get("/active-calls", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(activeCallsHandler));
contactsRouter.get("/region-weights", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(listRegionWeightsHandler));
contactsRouter.patch("/region-weights", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(setRegionWeightHandler));
contactsRouter.delete("/region-weights", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(resetRegionWeightsHandler));
contactsRouter.get(
  "/search",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(searchContactsHandler)
);
contactsRouter.post(
  "/:id/release",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(releaseContactHandler)
);
contactsRouter.post(
  "/:id/convert",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(convertToAppealHandler)
);

// ИНН ЮЛ → название организации (DaData) for the call card's "Доп. инфа".
contactsRouter.post(
  "/lookup-org",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(lookupOrgHandler)
);

// Admin-curated "город → адрес СФР" reference list used by the call card.
contactsRouter.get(
  "/social-fund-offices",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(listSocialFundOfficesHandler)
);
contactsRouter.get(
  "/social-fund-offices/count",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(countSocialFundOfficesHandler)
);
contactsRouter.get(
  "/social-fund-offices/search",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(searchSocialFundOfficesHandler)
);
contactsRouter.get(
  "/social-fund-offices/export",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(exportSocialFundOfficesHandler)
);
contactsRouter.post(
  "/social-fund-offices/import",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  contactsUpload.single("file"),
  asyncHandler(importSocialFundOfficesHandler)
);
contactsRouter.post(
  "/social-fund-offices",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(createSocialFundOfficeHandler)
);
contactsRouter.patch(
  "/social-fund-offices/:id",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(updateSocialFundOfficeHandler)
);
contactsRouter.delete(
  "/social-fund-offices/:id",
  requireRole(Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(deleteSocialFundOfficeHandler)
);
contactsRouter.get(
  "/social-fund-offices/lookup",
  requireRole(Role.MANAGER, Role.ADMIN, Role.SUPERADMIN),
  asyncHandler(lookupSocialFundOfficeHandler)
);

// Removing a single contact from a base. Last, so no fixed path is taken for an id.
contactsRouter.delete("/:id", requireRole(Role.ADMIN, Role.SUPERADMIN), asyncHandler(deleteContactHandler));
