# APPROVE

<img src="faculty-web/public/approve-logo.png" alt="APPROVE logo" width="96">

**AI-Powered Participation, Records, Observation & Verification Engine**

APPROVE is a role-based college attendance platform that makes check-in evidence and attendance decisions auditable. A classroom check-in combines a 15-second QR, a room Bluetooth Low Energy (BLE) anchor, and proof from an approved student device. Faculty review attempts that the server cannot verify automatically.

> **Project status:** The pilot workflows are implemented, and the API, faculty/admin portal, and student web app are deployed to staging. The admin portal covers a supervised one-section pilot with preconfigured academic data and rooms. Recorded automated coverage includes browser and PostgreSQL rehearsals; the physical two-phone QR/BLE rehearsal is still pending. This is not a claim of production readiness.

## What each role can do

| Role | Implemented workflows |
| --- | --- |
| Administrator | Preview Excel rosters; import with or without one-time activation code downloads; reissue an individual code from the student directory; provision faculty and assign teaching; approve or replace student devices; correct names, transfer or de-enroll students without rewriting historical attendance; view audit history and export semester reports. |
| Faculty | Start and close assigned classes; show a rotating QR in projector view; monitor attempts and pending-review alerts privately; review or correct attendance with a reason; export session and semester reports. |
| Student | Activate an issued account, scan a class QR, view the check-in result and personal attendance, and recover an existing result after a connection drop. A custom native build can supply BLE and approved-device proof; the browser is a QR-only fallback and does not automatically mark attendance present. |
| Room operator | Run the Android Room Anchor with a credential bound to a preconfigured room so it can advertise the active class’s BLE proof. |

The server marks an eligible student **Present** automatically only after all required evidence is accepted for that session. Incomplete attempts remain **Pending review**; a new closed session records **Absent** for frozen roster participants with no attempt. Faculty decisions and roster operations are audited. Exports reflect later corrections without exposing proof or credentials.

## Code and setup

| Component | Stack and guide |
| --- | --- |
| API and database | Python, FastAPI, SQLAlchemy, Alembic, PostgreSQL: [backend README](backend/README.md) |
| Faculty and administrator web | React, TypeScript, Vite: [portal README](faculty-web/README.md) |
| Student clients | Expo, React Native, TypeScript and native evidence module: [student README](student-app/README.md) |
| Room Anchor | Kotlin and Android BLE: [Room Anchor README](room-anchor/README.md) |

Start with the component guides. The [synthetic browser rehearsal](docs/BROWSER-DEMO.md) uses a disposable PostgreSQL database. Use a named operator to prepare the academic year, semester, branch, section, subjects, rooms, and room-anchor credentials before the pilot. Test and demonstrate with synthetic data.

Staging uses Render for the API and static web builds, and Neon for PostgreSQL. The clients call the APPROVE FastAPI service, which connects directly to PostgreSQL; Neon Data API is not required. Keep real credentials and student records out of repository files, screenshots, and demo fixtures. For an institutional rollout, agree on account recovery, data handling, backups, support ownership, and device checks before relying on the service for official attendance.

## Project notes

- [Architecture](docs/ARCHITECTURE.md) and [security baseline](docs/SECURITY.md)
- [Contribution guide](CONTRIBUTING.md)
- [Roadmap](docs/ROADMAP.md) and [Phase 1 implementation record](docs/PHASE-1-IMPLEMENTATION.md) are planning / historical references, not the current feature inventory.

APPROVE raises the cost of proxy attendance; it does not prove who is holding a phone. A BLE token is not cryptographic distance proof, and QR or BLE signals can be shared or relayed. CCTV, face recognition, uniform detection, and ESP32 room hardware are not part of this pilot.

See [LICENSE](LICENSE) for the Apache 2.0 text. Its example copyright notice still needs to be completed by the repository owner before distribution.
