# Lead Desk — Incident Investigation

Assessment project: fix the existing React/Express/SQLite application without rewriting it.

## Incident 1 — Missing late-night leads in the daily digest

**Reproduction:** Use a fixed 09:00 IST execution time (03:30 UTC) and leads at 00:00 IST, 23:59:59.999 IST, and the next day's 00:00 IST. The digest must include exactly the first two.

**Root cause:** `digestWindow` computed the target date in IST but parsed the starting midnight using `new Date('YYYY-MM-DDT00:00:00')`, which uses the *process* local time zone. AWS Lambda can use UTC regardless of the AWS region. The end used an explicit IST offset, making the range inconsistent.

**Fix:** Calculate IST day boundaries as UTC timestamps by subtracting 05:30 from IST midnight. Query using a half-open interval `[start, end)` to avoid rounding issues. Both boundaries are timezone-independent.

**Regression:** `test/incidents.test.js` incident 1 checks exact UTC boundaries and includes a late-night enquiry but excludes adjacent days.

## Incident 2 — Leads-today counter resets on the live site

**Reproduction:** Create leads in the database; query `/api/stats` using two independent `createApp` instances. Both must report the same number, including after a restart. Verify day boundaries in IST.

**Root cause:** A mutable `leadsToday` variable existed inside `createApp` and started at zero each time an instance was initialized. Production Lambda instances are independent and can be frozen or replaced. A server's `Date#toDateString()` also depends on its own time zone.

**Fix:** Count persisted lead rows within today's IST UTC boundaries for every stats request. Eliminate process-local counter state.

**Regression:** Incident 2 checks two independent API instances backed by one database with leads on opposite sides of IST midnight.

## Incident 3 — Lead listing slows down as lead count grows

**Reproduction:** Retrieve a list of hundreds of leads on a hosted database with about 10 ms of network latency per SQL query. The previous endpoint made one query to fetch leads and two more *per lead* (owner lookup and note count). Four hundred leads meant as many as 801 query round trips, or about 8 seconds of latency just in round trips.

**Root cause:** N+1 database query pattern: one owners query and one notes query in the JavaScript `.map` for every lead.

**Fix:** Replace the loop with one SQL query using a `LEFT JOIN` for owner names and an indexed correlated subquery for note counts. Add indexes on team/created date, team/owner/created date, and `notes.lead_id` in migration 006. One endpoint call now executes one SQL statement.

**Regression:** Incident 3 checks the owner name, note count and SQLite's chosen `idx_notes_lead_id` query-plan access. **Performance estimate is theoretical from documented 10 ms latency, not a measured benchmark.**

## Incident 4 — Sales managers can view Accounts leads

**Reproduction:** Create a Sales manager, an Accounts manager, and leads in both teams. Verify that the Sales manager cannot list, read details of, or annotate Accounts leads, while the admin and Accounts manager can access them.

**Root cause:** `leadScope` returned `1 = 1` for both admins and managers. The detail and note-write endpoints did not check `leadScope` at all.

**Fix:** Admins retain global access, managers are scoped to their team, and members remain scoped to their team's assigned/unassigned leads. Apply the same server-side scope in list, detail and note-create endpoints. Return 404 for out-of-scope resources so the API does not reveal their existence.

**Regression:** Incident 4 exercises list/read/note-write denial and authorized manager/admin access.

**Scope note:** The repository intentionally uses a demo user selector and an `x-user-id` header instead of real authentication. This assessment fixes authorization logic but does not claim production-grade identity verification.

## Incident 5 — Old lead notes are blank after migration

**Reproduction:** In a database already migrated through `003_notes_content.sql`, insert legacy notes with `body` but NULL `content`. Check that a forward migration copies the original text without overwriting existing `content`.

**Root cause:** Migration 003 used `UPDATE notes SET content = body WHERE content IS NOT NULL` immediately after adding a nullable column; existing notes always had NULL content, so the UPDATE skipped them. The detail endpoint selected only `content`.

**Fix:** Do not edit migration 003 because it has already been applied in production. Add migration 004 with `UPDATE notes SET content = body WHERE content IS NULL`; also read `COALESCE(notes.content, notes.body)` to tolerate legacy rows.

**Regression:** Incident 5 simulates notes that need backfilling, reruns the pending migration and verifies both legacy and already-rich notes.

## Incident 6 — Duplicate enquiries and thank-you emails

**Reproduction:** Send two concurrent requests with the same form-generated `submission_id`. The original endpoint emailed first, then inserted one row for each request, with no uniqueness constraint.

**Root cause:** The form generated a stable ID for a submission, but the API never enforced uniqueness, and its side effect (send mail) happened before storing the lead. Rapid repeated taps therefore generated two rows and two emails.

**Fix:** Migration 005 normalizes *historical* repeated keys by clearing `submission_id` only for later duplicates, **without deleting any lead data**, then creates a partial unique index for non-NULL submission IDs. Insert the lead *before* sending the email. For repeated keys, return the original ID with HTTP 200 and do not resend the email. Unique index enforcement is atomic and works across concurrent API instances. Genuine independent requests without keys remain allowed.

**Regression:** Incident 6 fires simultaneous HTTP requests with the same ID and verifies a 201/200 pair, identical lead IDs, one stored lead and one outbox record.

**Delivery limitation:** If the mail provider fails after an insertion, retrying the same key will not resend the email. A durable outbox/worker would address delivery guarantees but would expand the exercise beyond its requested small fixes.

## Verification

Run with Node.js 22.13+:

```bash
npm ci
TZ=UTC npm test
npm run build
```

GitHub Actions workflow `.github/workflows/ci.yml` runs those checks on branch pushes and PRs.

**Do not claim the tests pass until the CI run or a local test run confirms it.** A reproducible baseline is the untouched `main` branch. Each corresponding regression test expresses an invariant violated by the original implementation.

## Migration and deployment notes

- Preserve applied migrations `001`–`003` unchanged.
- Apply `004`, `005`, `006` in order with `npm run migrate` before starting the updated API.
- Back up the production database before migrating.
- The historical duplicate rows remain intact but only the earliest record retains the original submission ID.
- An actual hosted SQLite performance benchmark and deployment smoke test are still recommended.
