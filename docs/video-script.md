# DIVA video: 90 seconds

The brief asks for: the architecture, one certificate from approval to verification, and what happens when a service fails. Not a screen tour. About 190 spoken words at a normal pace. Say it in your own words; the lines below are a guide.

## Before recording
1. Reset the demo data (`npm run demo:reset -- --confirm`; it deletes the demo data) so the sample sheet gives the full 68 certificates (the same candidates can't hold two valid certificates for one course, so a second upload of the same sheet issues almost none).
2. Browser at http://localhost:5173, signed out, zoom 110%. A second tab with the README diagram on GitHub. A terminal in the repo folder.
3. Do one dry run with a timer.

## Beats

| Time | On screen | Say |
|---|---|---|
| 0:00-0:10 | The architecture diagram in the README | "DIVA is five services, each owning its own data. They share events on Redis Streams, saved together with each change, so nothing is lost or done twice." |
| 0:10-0:25 | Sign in as `centre.north` (the dashboard opens) → sidebar **My batches** → choose **Electrician Basics** → upload `services/batch/seed/batch-75-valid.csv` → **Upload and check sheet** → **Submit for approval** | "A training centre uploads 75 candidates. The course's current rule version decides: 68 are eligible, and each refusal says why and under which rule." |
| 0:25-0:40 | Sign out, sign in as `officer.north.1` → open the batch under **Recent batches** on the dashboard → **Approve batch** ("1 of 2") → the same as `officer.north.2` → the same as `state.1` | "Two different district officers must agree, then the state office. One approval alone does nothing, and two at the same moment still advance the batch exactly once." |
| 0:40-0:45 | The certificate list appears on the same page → under the first holder's name, **Open holder's page** (new tab): point at **Download PDF** and **Add to LinkedIn** → close that tab | "Each holder gets their own page: download it, add it to LinkedIn, share it." |
| 0:45-0:55 | Back on the list, click the first certificate number | "Each eligible candidate gets exactly one signed certificate and one WhatsApp message. Anyone can check it without logging in, and sees only a masked name." |
| 0:55-1:15 | Terminal: `docker compose stop identity batch workflow issuance` → back to the verify page → **Check again** | "Now I stop four services: login, batches, approvals and issuance. Verification still answers, because it keeps its own copy built from events and checks the signature itself." |
| 1:15-1:25 | Terminal: `docker compose start --wait identity batch workflow issuance` → when the prompt returns, on the batch page as `state.1`, **Cancel**, type a reason, **Cancel this certificate** → verify page → **Check again** shows Cancelled | "When they come back, nothing was lost. I cancel the certificate: verification shows it within seconds, and partner portals that checked it get a signed notice." |
| 1:25-1:30 | The requirements table in the README | "Ten of the brief's eleven failure cases have automated tests. Officer handover is designed but not built, and the README says so." |

## Exact inputs
- Password for every demo account: `test-demo` (clicking an account on the sign-in page fills the form).
- Stop: `docker compose stop identity batch workflow issuance`
- Start again: `docker compose start --wait identity batch workflow issuance` (it only restarts the stopped services, rebuilds nothing, and returns once they are healthy)
- Partner notice, if you want to show it: http://localhost:4090/partner-hooks/test-partner-a (it lists only notices for certificates that partner has checked through the partner API).

## Checked
- 2026-11-28 11:17, through the API: the whole path, the outage and the cancel.
- 2026-11-28 11:28, in a browser at 1280 px, on the earlier layout: sign-in, upload, submit, both officers, state approval, certificate list with verify links.
- 2026-11-28 12:10, in a browser on the new layout: upload, submit, both officers, state approval, certificate list, holder's page.
- 2026-11-28 about 12:00, by script (`npm run smoke`): the path through the API, including the holder's link and a cancel.
- Not checked: this script timed with a stopwatch; confirming Cancel in the new layout; a phone scanning the QR; the beats in this order with this timing; the restart command above, which has not been rehearsed with this script.
