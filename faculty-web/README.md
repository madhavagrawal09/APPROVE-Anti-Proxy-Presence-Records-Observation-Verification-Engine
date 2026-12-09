# APPROVE faculty workspace

Run the API with migrations applied and an activated synthetic faculty account. An administrator must first set up a teaching assignment and a room. From this directory, with Node.js 22.12+ or 24:

```sh
npm ci
npm run dev
```

Open the local URL printed by Vite. The development server forwards same-origin `/api` requests to `http://127.0.0.1:8000`. Set `APPROVE_DEV_API` to use a different local API. Run `npm run build` to type-check and produce static assets in `dist/`. Serving those assets requires the same origin to route `/api/v1` to the backend and HTTPS outside loopback.

Sign in, select a teaching assignment and room, enter the topic and choose **Start class**. Students scan the displayed code with the APPROVE student app. The portal encodes the API's complete `scan_payload` and refreshes it at the server's 30-second rotation boundary. **Close class** pauses the display and asks for confirmation before ending check-ins.

Tokens stay in tab memory. Reloading the page or signing out leaves an open class running. Sign back in and use **Resume** to reopen its display. The faculty-only `GET /api/v1/faculty/workspace` lists the caller's assignments and open sessions, plus the shared room directory. It returns no student records.

For the browser regression test, run `npx playwright install chromium` once and then `npm test`. Set `CHROMIUM_PATH` to use an installed Chromium executable instead. The test uses synthetic API responses to exercise a failed rotation and recovery without a running database.
