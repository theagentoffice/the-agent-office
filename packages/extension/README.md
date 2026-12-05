# The Agent Office Reporter (Chrome extension)

Issues #607 and #687. A Manifest V3 extension that records the steps that led
to an issue (a bug, or a copy or design change) on sites the tester turns it
on for, and shares them as an encrypted link
(`https://theagentoffice.app/r/<id>#<key>`) and a password. A worker in the
office works from it with `read_bug_report` and `replay_steps`. Tickets are
made from a report in the office, not here.

- `src/background.ts`: the service worker. Each tab's steps live in
  `chrome.storage.session`, so they survive reloads: the last 5 minutes, or
  everything since Record (30 minutes or 5 MB). Record attaches the debugger
  for complete network capture, ported from `packages/desktop/src/network.ts`.
- `src/page-hooks.ts`: in the page's own world, wraps fetch, XHR and the
  console. Headers are never read.
- `src/content.ts`: records clicks, typing (password fields masked) and keys,
  and shows the panel: pins, boxes and page notes, each with a Note (the
  desktop Preview's picker, extended), Record, and the finished link and
  password.
- `src/popup.ts`: turns the extension on for a site (asks Chrome for that
  site only), opens the panel, and lists Recent reports: each link and
  password, kept in `chrome.storage.local` until the report expires.
- The report format, encryption and timeline are shared with the office and
  the site: `packages/server/src/bug-report-format.ts`. Each report is locked
  with a key made from both the link's key and a generated password (PBKDF2
  then HKDF), so neither opens it alone.
- Uploads go to The Agent Office's bug-report service, and
  need an Agent Office sign-in (issue #699). The extension has none of its
  own: `src/lib/office.ts` asks the office on this computer
  (a POST to `http://127.0.0.1:4317/reporter/session`) for its signed-in access token
  just before each upload, never stores it, and afterwards hands the office
  the link and password (`/reporter/reports`) so Pam can offer a ticket. The
  office answers only this extension's id, pinned by the `key` in
  `static/manifest.json`; `REPORTER_EXTENSION_ID` in
  `packages/server/src/reporter.ts` must match it.

## Build and load

```bash
npm run build --workspace @agent-office/extension
```

Then load `packages/extension/dist` in `chrome://extensions` (Developer mode,
Load unpacked). `BUG_REPORT_API=<url>` at build time sends uploads elsewhere,
such as a local Supabase. A test build (`BUG_REPORT_TEST_HOSTS` set) also
takes `BUG_REPORT_OFFICE=<url>`, such as the practice office on
`http://127.0.0.1:4318`; any other build reaches only the desktop app's 4317.

Chrome takes a screenshot of a page only after a click on the toolbar button
(activeTab), unless the extension may read every site. So open the reporter
from the toolbar before pinning, for the pins to have their screenshots.

## Tests

```bash
npm test --workspace @agent-office/extension        # unit tests, with a fake chrome.*
npm run test:e2e --workspace @agent-office/extension
```

The end-to-end test loads the built extension in Playwright's Chromium and
reports issues in the seeded shop in `e2e/shop` (checkout answers 500 and the
cart comes back empty; `shop.json` `"fixed": true` fixes it). It borrows a
sign-in from a stand-in office, which also covers the office being closed and
nobody signed in. It uploads to an in-memory stand-in, or to `BUG_REPORT_API`
when set; `SITE_URL` also opens
the link in the site's viewer, and `SHOTS=<folder>` saves screenshots.

## Publishing

`store/listing.md` has the Chrome Web Store text and permission
justifications. Publish from the product org's developer account. Zip the
contents of `dist/` from a build without `BUG_REPORT_API` or
`BUG_REPORT_TEST_HOSTS`.

The store item must keep the id the office answers. On the first upload,
remove `key` from the zipped `manifest.json` and put the private key that
matches it in the zip's root as `key.pem`, so the store adopts that key. If
the private key is lost, create the store item first and copy its public key
(Package → View public key) into the manifest's `key`, then set
`REPORTER_EXTENSION_ID` to the new id.
