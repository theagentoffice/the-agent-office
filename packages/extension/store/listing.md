# Chrome Web Store listing

The text for the store's listing form. Publish from the product org's
developer account, not a personal Google account: the store shows the
publisher's name and email on the listing.

## Name

The Agent Office Reporter

## Summary (132 characters at most)

Report a web app bug or change with the steps that led to it. An Agent Office worker works from it and shows the fix.

## Category

Developer Tools

## Description

Found a bug, or want a change to the copy or design? Report it with everything a developer needs, without starting over.

The reporter is for The Agent Office (free, theagentoffice.app): it creates reports while the office is open and signed in on the same computer, using that sign-in, so it has no account of its own.

Turn the reporter on for the site you're testing. From then on it keeps the last 5 minutes of what happened: the pages you opened, what you clicked and typed, console errors, and the page's network calls with their bodies. When something's wrong, open the reporter and say so. Nothing to reproduce, no Record button to remember.

- Pin an element, box an area where something is missing, or leave a note on the whole page.
- Say what's wrong or what should change, and add a Figma link or design screenshot of how it should look.
- Notes can span several pages, so one report can describe a whole broken flow.
- Need more than 5 minutes? Press Record. It follows reloads, redirects and tabs the page opens, for up to 30 minutes.

Create report gives you a link and a password. Whoever has both can open the report in their browser: the timeline, every pin and note with its screenshots, the console and the network calls. Your recent reports' links and passwords stay in the toolbar menu, in this Chrome profile, until the reports expire.

Each new report goes to Pam, the office secretary, and Report ready says so. She offers to turn it into a ticket draft for your tracker, which you check and file. Or paste the link into a worker's chat or Pam's chat, and enter the password when the office asks: Pam asks which repo it is for and hires a worker there. A coding agent replays your steps against the app, works through each note, and replays again to show the change.

Private by design:
- It only runs on sites you turn it on for.
- Passwords, headers and cookies are never recorded. Secret-looking values, such as tokens, keys and signed links, are hidden in addresses, bodies and console messages.
- The report is encrypted in your browser. It opens only with both the link (its key is after the #, which never reaches our servers) and the password, which is never sent anywhere.
- Your recent reports' links and passwords stay in this Chrome profile.
- Reports are deleted after 30 days.
- Each report is tied to your Agent Office account.

## Privacy policy URL

https://theagentoffice.app/privacy#bug-reporter

## Single purpose

Record the steps that led to an issue on sites the user turns it on for, and share them as an encrypted report link and password with the user's Agent Office.

## Permission justifications

- **storage**: keeps the last 5 minutes of steps, the sites the user turned it on for, and the links and passwords of the user's recent reports until they expire, inside the extension.
- **scripting**: adds the recorder to the pages of the sites the user turned it on for, and only those.
- **tabs**: reads the tab's address and title for the steps.
- **activeTab**: lets the reporter take screenshots of the page after the user opens it from the toolbar: of what they pin, box or note, and of the page when it loads or shows an error. It asks for no access to other sites to take them.
- **webNavigation**: records page loads, reloads and redirects, and notes only the name of another site the tab goes to, such as a sign-in page.
- **debugger**: only while the user presses Record, to see every network call of the recorded tabs with its body. Chrome shows its "debugging this tab" bar the whole time. Headers are never read.
- **Host permissions (optional)**: asked for one site at a time, when the user turns the reporter on for it.
- **Host permission for http://127.0.0.1**: reaches The Agent Office desktop app on the same computer, on port 4317. Before each upload it borrows the office's signed-in session (it's never stored), and after it, hands the office the new report's link and password so Pam can offer a ticket. The office answers only this extension.

## Remote code

None. All code ships in the package.

## Data use disclosures

Collected only when the user creates a report, encrypted in the browser so we cannot read it: web history (the pages of the reported steps on that site), user activity (clicks and typing, without passwords), website content (screenshots, console messages, network bodies). Not sold, not used for anything but showing the report to whoever has its link and password, deleted after 30 days.

Personally identifiable information: the user's Agent Office account id is kept with each report, for the upload limit and usage counts, and the account's email is shown in the extension as who reports are filed as. Authentication information: the office's sign-in token is sent with each upload and never stored by the extension.

## Screenshots (1280×800)

1. The panel on a page with a pin and a box, each with a note.
2. Report ready: "Report sent to Pam.", the link and the password.
3. Recording, with the badge.
4. The report in the web viewer.
