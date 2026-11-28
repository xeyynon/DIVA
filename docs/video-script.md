# DIVA video: 90 seconds

The brief asks for: the architecture, one certificate from approval to verification, and what happens when a service fails. Not a screen tour. About 215 spoken words at a normal pace. Say it in your own words; the lines below are a guide.

## Before recording
1. Reset the demo data so the sample sheet gives the full 68 certificates (the same candidates can't hold two valid certificates for one course, so a second upload of the same sheet issues almost none).
2. Browser at http://localhost:5173, signed out, zoom 110%. A second tab with the README diagram on GitHub. A terminal in the repo folder.
3. Do one dry run with a timer.

## Beats

| Time | On screen | Say |
|---|---|---|
| 0:00-0:15 | The architecture diagram in the README | "DIVA is six small services. Each one owns its own data in Postgres. They don't call each other to get work done: they publish events on Redis Streams. Every event is saved in the same database transaction as the change it describes, and every receiver records what it has handled. So nothing is lost and nothing happens twice." |
| 0:15-0:30 | Sign in as `centre.north` → choose **Electrician Basics** → upload `services/batch/seed/batch-75-valid.csv` → **Upload and check sheet** → **Submit for approval** | "A training centre uploads 75 candidates. The course's current rule version decides: 68 are eligible, and each refusal says why and under which rule." |
| 0:30-0:45 | Sign in as `officer.north.1` → open the batch → **Approve batch** ("1 of 2") → sign in as `officer.north.2` → **Approve batch** → sign in as `state.1` → **Approve batch** | "Two different district officers must agree, then the state office. One approval alone does nothing, and two at the same moment still advance the batch exactly once." |
| 0:45-0:55 | The certificate list appears on the same page → click the first certificate number | "Each eligible candidate gets exactly one signed certificate and one WhatsApp message. Anyone can check it without logging in, and sees only a masked name." |
| 0:55-1:15 | Terminal: `docker compose stop identity batch workflow issuance` → back to the verify page → **Check again** | "Now I stop four services: login, batches, approvals and issuance. Verification still answers, because it keeps its own copy built from events and checks the signature itself." |
| 1:15-1:25 | Terminal: `npm run up` → as `state.1`, **Cancel** the certificate → verify page → **Check again** shows Cancelled | "When they come back, nothing was lost. I cancel the certificate: verification shows it within seconds, and partner portals that checked it get a signed notice." |
| 1:25-1:30 | The requirements table in the README | "Ten of the brief's eleven failure cases have automated tests. Officer handover is designed but not built, and the README says so." |

## Exact inputs
- Password for every demo account: `test-demo` (clicking an account on the sign-in page fills the form).
- Stop: `docker compose stop identity batch workflow issuance`
- Start again: `npm run up`
- Partner notice, if you want to show it: http://localhost:4090/partner-hooks/test-partner-a (it lists only notices for certificates that partner has checked through the partner API).

## Checked
- 2026-11-28 11:17, through the API: the whole path, the outage and the cancel.
- 2026-11-28 11:28, in a browser at 1280 px: sign-in, upload, submit, both officers, state approval, certificate list with verify links.
- Not checked: this script timed with a stopwatch; the Cancel button in the browser; a phone scanning the QR.
