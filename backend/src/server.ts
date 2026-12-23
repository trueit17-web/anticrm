import { app } from "./app";
import { env } from "./config/env";
import { backfillContactOperators, backfillContactTimeGroups, removeArchivedQueued, removeOperatorContacts, separateQueuedPhones, backfillContactDeposits } from "./modules/contacts/contacts.service";

app.listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port}`);
});

// Classify contacts uploaded before call windows existed (no-op afterwards).
backfillContactTimeGroups().catch((err) => console.error("Contact time-group backfill failed", err));
backfillContactOperators()
  .then(() => backfillContactDeposits())
  .then(() => separateQueuedPhones())
  .then(() => removeOperatorContacts())
  .then(() => removeArchivedQueued())
  .catch((err) => console.error("Contact operator backfill failed", err));
