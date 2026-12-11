# Faculty and student browser smoke demo

Run this from the repository root on Linux with Bash, Python 3.12 (including venv), Node 24, npm, curl, and a running local Docker engine. Initial setup needs network access for packages, Chromium and the PostgreSQL 17 image.

## Prepare a fresh checkout

```sh
python3.12 -m venv backend/.venv
backend/.venv/bin/python -m pip install -r backend/requirements.txt
npm --prefix faculty-web ci
npm --prefix student-app ci
(cd faculty-web && npx playwright install --with-deps chromium)
docker pull postgres:17
```

If Chromium and its system libraries are already installed, you can skip the Playwright browser installation and export `CHROMIUM_PATH=/usr/bin/chromium` (or your local executable path).

## Run the demo

```sh
bash scripts/browser-demo/run.sh
```

For a visible browser on a desktop, run `HEADED=1 bash scripts/browser-demo/run.sh`. Playwright drives both roles. Leave these loopback ports free before starting:

| Service | Local URL |
| --- | --- |
| Faculty workspace | http://127.0.0.1:5173 |
| Student web app | http://127.0.0.1:8081 |
| API | http://127.0.0.1:8765/api/v1 |

Each run builds the two web apps, starts a new PostgreSQL 17 container on an ephemeral loopback port, applies migrations, seeds roles and provisions synthetic accounts and a two-student roster. The script generates credentials for the run.

1. Faculty sign in and start a class. The student browser opens the scanner. Its simulated camera receives pixels captured from the QR actually displayed in the faculty browser. The student app decodes the image, submits check-in and displays **Pending review**.
2. Faculty close the class and open private review. The scanning student has verified QR evidence and a pending outcome. The second student has no attempt and is absent. Faculty change the second student to **Present** with a reason.
3. A separate PostgreSQL read checks the attempt, both outcomes and the single correction event, including the reviewer, reason, timestamp and version.

Success ends with `PASS: one QR-verified pending attempt and one audited absent-to-present correction.` An unmet assertion or failed service exits nonzero. The script stops its servers and removes its disposable database, volume and temporary builds on exit. Installed dependencies and reusable tool caches remain for subsequent runs.

This exercises Chromium and the web scanner. Optical scanning on physical phones, BLE, native device signatures and deployed infrastructure require separate rehearsals.
