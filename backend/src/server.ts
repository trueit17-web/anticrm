import { app } from "./app";
import { env } from "./config/env";
import { backfillContactOperators, backfillContactTimeGroups, removeArchivedQueued, removeOperatorContacts, separateQueuedPhones, backfillContactDeposits, releaseUnresolvedContacts, lastMidnight } from "./modules/contacts/contacts.service";
import { syncAsterisk } from "./modules/telephony/telephony.service";
import { ingestCalls, removeOldRecordings } from "./modules/telephony/telephony.calls";

app.listen(env.port, () => {
  console.log(`API listening on http://localhost:${env.port}`);
});

// Classify contacts uploaded before call windows existed (no-op afterwards).
backfillContactTimeGroups().catch((err) => console.error("Contact time-group backfill failed", err));
backfillContactOperators()
  .then(() => backfillContactDeposits())
  .then(() => separateQueuedPhones())
  // Before the clean-up below, so returned contacts go through it too.
  .then(() => releaseUnresolvedContacts())
  .then(() => removeOperatorContacts())
  .then(() => removeArchivedQueued())
  .catch((err) => console.error("Contact operator backfill failed", err));

// Again at every 00:00 Moscow time; a second past it, so the timer can't fire early.
function scheduleMidnightRelease() {
  const next = lastMidnight().getTime() + 24 * 60 * 60 * 1000;
  setTimeout(() => {
    releaseUnresolvedContacts().catch((err) => console.error("Midnight release failed", err));
    scheduleMidnightRelease();
  }, next - Date.now() + 1000);
}
scheduleMidnightRelease();

// Telephony: keep Asterisk's settings current (users come and go), collect the
// finished calls, drop old recordings. No-ops without the Asterisk container.
function repeat(name: string, job: () => Promise<void>, ms: number) {
  const run = () =>
    job()
      .catch((err) => console.error(`${name} failed`, err))
      .finally(() => setTimeout(run, ms));
  run();
}
repeat("Telephony sync", syncAsterisk, 60_000);
repeat("Call log ingest", ingestCalls, 10_000);
repeat("Recording clean-up", removeOldRecordings, 60 * 60_000);
