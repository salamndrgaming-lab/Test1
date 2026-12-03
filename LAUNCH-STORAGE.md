# Turning on durable accuracy tracking

The prediction log is written to a **Vercel Blob** store. Everything below is
already deployed; it stays dormant until the token exists, and the Model
Accuracy panel says which state it is in.

## The one manual step

My deploy token is not allowed to create storage (403 on
`POST /storage/stores/blob`), so this part has to come from an account with
owner rights:

1. Vercel dashboard → the **test1** project → **Storage** → **Create** →
   **Blob**.
2. Name it anything; connect it to the **test1** project.
3. Vercel writes `BLOB_READ_WRITE_TOKEN` into the project's environment
   variables itself. Nothing needs pasting.
4. Redeploy (or wait for the next push) so the functions pick the variable up.

That is the whole setup. The free tier covers this comfortably: the log is a
single JSON document, a few hundred kilobytes across a season.

## What switches on

- **`POST /api/predictions`** — every pick the SGP tab shows is written to the
  shared log, from any device.
- **`GET /api/predictions`** — the report card reads one record, merged across
  devices, rather than whatever this browser happens to hold.
- **`GET /api/cron/grade`** — runs daily at 11:17 UTC (see `vercel.json`) and
  settles finished games and closing lines **with nobody watching**. This is
  the half that storage alone does not buy: the log used to advance only while
  a reader had the page open.

Set `CRON_SECRET` in the project if you want the cron route closed to the
public; Vercel then signs its scheduled calls and the route rejects anything
else. Without it the route stays open, which is harmless — it only reads
public scores and writes our own log — but setting it is tidier.

## Verifying it took

After redeploying, open **Model Accuracy**. The banner at the top reads
"Kept in a shared log on the server" with a count, instead of the amber "No
durable store is connected".

To check the scheduled pass by hand:

    curl https://<your-domain>/api/cron/grade

It answers with how many games it checked, how many it graded and how many it
priced.

## Local development

`PREDICTION_LOG_DIR=/some/dir npm run start` uses a filesystem driver instead,
which is what `npm test` exercises. It is not a production path — a serverless
filesystem is per-instance and ephemeral — so it only activates when that
variable is set explicitly.

## If it ever outgrows a JSON document

The seam is `Driver` in `lib/predictionStore.ts`: `read()` and `write()`, and
nothing above it knows what is underneath. Concurrency today is handled by
making lost writes harmless rather than impossible — the merge is additive and
idempotent, so a lost append is re-sent on the next visit and a lost grade is
re-graded on the next nightly pass, and no write ever deletes a record or
un-grades one. A busy multi-writer version would want real transactions, and
that is the point to swap the driver for Postgres.
