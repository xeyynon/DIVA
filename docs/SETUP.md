# Setup: from a fresh clone to a running DIVA

Everything here uses sample data. The passwords and keys are public test values, so run it only on your own machine or a trusted network.

**What has been checked** is listed in [section 8](#8-what-has-been-checked).

## 1. What you need

| Tool | Needed for | Version |
|---|---|---|
| Git | getting the code | any recent |
| Docker with Compose v2 (Docker Desktop on Windows and macOS) | running DIVA | checked with Docker 29.7.2, Compose 5.3.1 |
| Node.js and npm | the `npm run` shortcuts, tests and development | 20.19 or newer, or 22.12 or newer (checked with 20.20.2) |

These ports must be free: **4000–4004, 4090 and 5173**. `npm run up` and development also use **5432** (Postgres) and **6379** (Redis).

On Windows, run the `curl` walkthrough in **Git Bash**. The other commands work in PowerShell too.

## 2. Start everything

```bash
git clone https://github.com/xeyynon/DIVA.git
cd DIVA
docker compose up --build -d
```

No configuration file is needed. The first run builds the images, so it takes longer than later ones. On first start DIVA also:

- creates its databases, one login role per service;
- generates the certificate signing key and the login secret;
- loads the demo data.

If you have Node.js, `npm run up` does the same, waits until everything is healthy, and also opens Postgres and Redis to your machine (needed for the tests).

**Check that it is up:**

```bash
docker compose ps                       # running services show "healthy"
docker compose ps -a                    # also lists "keys" and "seed", which run once and show "Exited (0)"
curl http://localhost:4004/health       # {"status":"ok","service":"verification","db":"ok","redis":"ok"}
```

Then open **http://localhost:5173**.

## 3. Demo data

**Sign-ins** (password `test-demo`):

| Username | Role |
|---|---|
| `centre.north` | training centre `C-NORTH-01`, North district |
| `officer.north.1`, `officer.north.2`, `officer.north.3` | district officers, North |
| `officer.south.1` | district officer, South |
| `state.1` | state office |

| Data | Value |
|---|---|
| Courses | `ELEC-101` (attendance at least 75%, marks at least 40) and `RETAIL-101` (70%, 50) |
| Sample sheets | `services/batch/seed/batch-75-valid.csv` (68 of 75 eligible for `ELEC-101`) and `batch-invalid-rows.csv` (errors in rows 3, 5 and 7) |
| Partners | API keys `test-partner-a`, `test-partner-b`; webhook secrets `test-webhook-secret-a`, `-b` |

**Quick check of a running stack** (needs Node.js):

```bash
npm run smoke                              # the stack on http://localhost:5173
SMOKE_URL=http://host:port npm run smoke   # somewhere else
```

It walks the whole certificate path through the web app's `/api` addresses and prints one `PASS`, `FAIL` or `SKIPPED` line per step. It stops and resets nothing, but it **adds data**: one batch of new candidates in `RETAIL-101`, its certificates and messages, and it cancels one of those certificates.

## 4. Walk through the main path

You can do this in the browser at http://localhost:5173: sign in as `centre.north` (you land on the dashboard), choose **My batches** in the sidebar, upload and submit a sheet; approve as `officer.north.1`, then `officer.north.2`, then `state.1`; open the batch to see its certificates, check one, open a holder's page, and cancel it. The same steps through the API are below. Run them from the repository folder, in bash. They need `curl` and Node.js. The endpoints are described in [API.md](API.md).

```bash
# Small helpers: read one value from a JSON reply, and sign in.
j()     { node -pe "const d = JSON.parse(require('fs').readFileSync(0, 'utf8')); $1"; }
login() { curl -s -X POST http://localhost:4000/auth/login -H 'content-type: application/json' \
            -d "{\"username\":\"$1\",\"password\":\"test-demo\"}" | j d.token; }

CENTRE=$(login centre.north); O1=$(login officer.north.1); O2=$(login officer.north.2); STATE=$(login state.1)

# 1. A bad sheet is refused with the exact rows; nothing is saved.
curl -s -X POST http://localhost:4001/batches -H "Authorization: Bearer $CENTRE" \
  -F courseId=ELEC-101 -F file=@services/batch/seed/batch-invalid-rows.csv

# 2. Upload the good sheet (a draft), then submit it.
BATCH=$(curl -s -X POST http://localhost:4001/batches -H "Authorization: Bearer $CENTRE" \
  -F courseId=ELEC-101 -F file=@services/batch/seed/batch-75-valid.csv | j d.batchId)
curl -s -X POST "http://localhost:4001/batches/$BATCH/submit" -H "Authorization: Bearer $CENTRE" | j d.status
sleep 3   # the approval service learns of the batch through an event

# 3. Two district officers, then the state office.
for T in "$O1" "$O2" "$STATE"; do
  curl -s -X POST "http://localhost:4002/batches/$BATCH/decision" -H "Authorization: Bearer $T" \
    -H 'content-type: application/json' -d '{"action":"approve"}' | j d.status
done
sleep 10  # certificates are issued, signed and sent

# 4. Pick the first certificate.
CERTS=$(curl -s "http://localhost:4003/certificates?batchId=$BATCH" -H "Authorization: Bearer $STATE")
echo "$CERTS" | j d.length                       # 68
NUMBER=$(echo "$CERTS" | j 'd[0].certificateNumber')
ID=$(echo "$CERTS" | j 'd[0].certificateId')

# 5. Anyone can check it. A partner checks it too (so it will be told about changes).
curl -s "http://localhost:4004/verify/$NUMBER"
curl -s -X POST http://localhost:4004/partner/verify -H 'x-api-key: test-partner-a' \
  -H 'content-type: application/json' -d "{\"numbers\":[\"$NUMBER\"]}"
echo "Web page: http://localhost:5173/verify/$NUMBER"

# 6. The candidate's message, with the link to their own page, as the WhatsApp/SMS simulator received it.
curl -s http://localhost:4090/sent | j "d.find((m) => m.certificateNumber === '$NUMBER').link"
```

**Outage:** stop everything except verification; checks still answer.

```bash
docker compose stop identity batch workflow issuance
curl -s "http://localhost:4004/verify/$NUMBER"      # still VALID
docker compose start identity batch workflow issuance
```

**Cancellation** (give the services a few seconds to come back first):

```bash
STATE=$(login state.1)
curl -s -X POST "http://localhost:4003/certificates/$ID/cancel" -H "Authorization: Bearer $STATE" \
  -H 'content-type: application/json' -d '{"reason":"Issued in error (demo)"}'
sleep 3
curl -s "http://localhost:4004/verify/$NUMBER"                    # CANCELLED
curl -s http://localhost:4090/partner-hooks/test-partner-a        # the signed webhook
```

To repeat the walkthrough, use `RETAIL-101` or reset the demo data ([section 7](#7-stop-reset-and-troubleshoot)): a candidate who already holds a valid certificate for a course is not given another.

## 5. Run the tests

```bash
npm ci
npm run typecheck
npm test                    # no database needed; tests that need one are skipped
```

With real Postgres and Redis:

```bash
npm run dev:infra           # not needed if you started with `npm run up`
npm run test:integration
```

- These tests use their own databases (`diva_platform`, `diva_bw`, `diva_iv`) and Redis indexes, not the demo data in `diva`. **Some of them empty tables and keys there.**
- **Run only one test run at a time** against the same Postgres and Redis: runs share those databases and interfere.
- The delivery tests were unstable earlier on 28 November; after a fix they passed twice in a row on `main`.

`npm run test:scenarios` runs tests against the running Docker stack. **It stops and kills its services**, so do not run it during a demonstration.

## 6. Develop without Docker for the services

Postgres and Redis still run in Docker. Stop the full stack first: the ports are the same.

```bash
npm ci
npm run dev:infra
npm run gen-keys            # writes .env with a signing key and login secret
npm run seed

npm run start -w @diva/identity        # one terminal each
npm run start -w @diva/batch
npm run start -w @diva/workflow
npm run start -w @diva/issuance
npm run start -w @diva/verification
npm run start -w @diva/simulators
npm run dev   -w @diva/web             # http://localhost:5173
```

Two optional settings: `PUBLIC_WEB_URL` is the address used in certificate links and QR codes (default `http://localhost:5173`), and `ISSUER_NAME` is the issuer printed on certificates (default `DIVA Skills Programme (sample issuer)`).

Docker Compose also reads `.env`. Once `.env` holds a signing key, the Docker stack uses it instead of the one it generated, and **certificates issued under the old key then show `INVALID`**. Move `.env` aside to go back.

## 7. Stop, reset and troubleshoot

```bash
docker compose down         # stop; data is kept
docker compose down -v      # stop and DELETE all data and generated keys
```

**Reset only the demo data** while the stack is running (needs Node.js), for example before a demonstration:

```bash
npm run demo:reset                 # shows what would be deleted; changes nothing
npm run demo:reset -- --confirm    # DELETES it, restarts the services and loads the demo data again
```

It deletes every row in the five services' tables of the `diva` database and everything in Redis index 0 (event streams, job queues, rate limits), and the simulators forget what they received. It keeps the containers, the volumes, the signing keys and the certificate number sequence, so a number is never used twice.

| Problem | Likely cause and fix |
|---|---|
| "port is already allocated" | Another program, or another copy of DIVA, uses the port. Stop it |
| A service stays unhealthy | `docker compose logs <service>` shows one JSON line per event |
| Login or database errors after pulling new code | The database is set up only when its volume is empty. `docker compose down -v`, then start again (deletes data) |
| Code changes do not appear | Add `--build`: `docker compose up --build -d` |
| Tests cannot connect | Postgres and Redis are not open to your machine: `npm run dev:infra` |
| Certificate links do not work on a phone | By default DIVA listens on your machine only. See the phone settings in `.env.example` (trusted networks only) |

## 8. What has been checked

All on 28 November 2026, on the author's Windows laptop. **Not checked: macOS, Linux, and a machine with no cached Docker images.**

| Step | Result |
|---|---|
| Fresh clone from GitHub, `docker compose up -d --build` (host ports changed to avoid a clash) | all services healthy after 89 s with cached images; main path run by script: 68 certificates, 68 messages, masked public check, cancel, one signed webhook |
| `npm run up` on `main`, main path by hand through the web app's `/api` addresses | passed, including checks answering with identity, batch, workflow and issuance stopped |
| The same path in a real browser on the Docker stack | passed from sign-in to the public check; the outage and the Cancel button were not part of it |
| The sample sheet counts in section 3 | computed with the repository's own parser and rules |
| Fresh local clone of `main` before phase 2: `npm ci`, `npm run typecheck`, `npm run gen-keys`, `npm test`, `docker compose config` (Windows 11, Node 20.20.2) | all succeeded; 224 tests passed, 59 that need a database were skipped |
| Fresh clone of the phase 2 code, before it was squashed into `main`: `docker compose up --build -d`, `npm run smoke`, `npm run demo:reset -- --confirm`, smoke again (about 12:00, host ports changed, cached images) | services healthy; smoke 17 of 17 both times; the reset emptied the demo tables and seeded them again |
| Phase 2 code with all bug fixes, before it was squashed into `main`: `npm run typecheck`, `npm test`, `docker compose config` | succeeded; 349 tests passed, 70 that need a database were skipped |
| The shell walkthrough in section 4, and section 6 | written from the code; **not run as written** |
