# Seminar Registration, QR Ticketing & Check-in System

A serverless event system built on Google Forms, Google Sheets, Apps Script, and GitHub Pages. Attendees register online, receive a unique QR ticket by email, and staff scan the tickets at the entrance to record attendance.

**Staff scanner (live):** https://eu1dev.github.io/Project-no.3---Seminar-Registration/

> **In plain words:** Someone fills out a form, gets an email with a QR code, and shows it at the door. Staff scan it on a phone and the system marks the person as present.

## Features

- Registration form: Full Name, Email Address, Organization, Contact Number
- Unique Ticket ID (e.g. `EVT-20261212-A1B2C3`) and secret 64-character QR token per attendee
- Automatic ticket email with the QR image attached
- Email retry queue for when the daily Gmail quota runs out
- PIN-protected staff scanner (camera scan + manual Ticket ID entry)
- Duplicate check-in protection and live attendance counts
- PIN lockout after 10 wrong attempts (10 minutes)

## How It Works

1. The attendee submits the Google Form.
2. An Apps Script trigger validates the entry, creates the ticket, stores the QR image in a private Drive folder, and adds a row to the `Attendees` sheet.
3. The script emails the QR ticket and marks the row `SENT`.
4. On event day, staff open the scanner page, enter the PIN, and scan the QR.
5. The page sends the token to the Apps Script web app, which marks the row `Checked In` (once only).

## Repository Contents

- `index.html`: the staff scanner page, hosted on GitHub Pages
- `Code.gs`: the backend (setup, ticket creation, email queue, check-in API)
- `README.md`: this file
- `Event Registration, QR Ticketing & Check-in System – Project Documentation.pdf`: the full project documentation

`Code.gs` runs inside Google Apps Script; the copy in this repo is for reference. It contains no secrets: the PIN and Google file IDs are stored in Apps Script properties, not in the code.

## Tech Stack

Google Forms · Google Sheets · Google Drive · Google Apps Script (V8) · MailApp · `html5-qrcode` · HTML/CSS/JavaScript · GitHub Pages

## Setup

### 1. Backend (Apps Script)

1. Go to https://script.google.com and create a new project.
2. Paste in `Code.gs`, then edit `CONFIG` (`EVENT_NAME`, `ORGANIZER_NAME`, `FORM_TITLE`) and save.
3. Select `setupSystem` and click **Run**. Approve the permissions.
4. Open the Execution log and note the registration form link, spreadsheet link, and staff PIN. You can show them again later by running `showSetupLinks()`.
5. Click **Deploy → New deployment → Web app**:
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the Web app URL (ends in `/exec`).

Run `setupSystem()` only once. It stops with an error if the system already exists.

### 2. Scanner page (GitHub Pages)

1. In `index.html`, set `API_URL` to your `/exec` URL.
2. Upload `index.html` to a **public** GitHub repository.
3. Go to **Settings → Pages**, set Source to **Deploy from a branch**, branch **main**, folder **/ (root)**, then save.
4. Open the Pages link on a phone. Camera access needs HTTPS, which GitHub Pages provides.

### 3. Updating later

- **Backend code changes:** save, then **Deploy → Manage deployments → Edit → New version → Deploy**. The `/exec` URL stays the same.
- **Scanner page changes:** edit `index.html` in the repo and commit. The site updates in about a minute.

## Using It on Event Day

1. Open the scanner link and enter the staff PIN.
2. Tap **Start camera** and allow permission.
3. Scan each attendee's QR code.
   - Green: checked in.
   - Orange: already checked in (the original time is kept).
   - Red: invalid ticket or error.
4. If a QR will not scan, type the Ticket ID in the manual entry box, or use a USB/Bluetooth barcode scanner.

## Testing Checklist

1. Submit the form with your own email.
2. Confirm a new row appears in `Attendees` (status `Registered`, email status `SENT`).
3. Confirm the ticket email arrives (check spam) with the QR attached.
4. Unlock the scanner and scan the QR. Confirm the row becomes `Checked In`.
5. Scan the same QR again. Confirm the "already checked in" message.
6. Test a wrong PIN, a random QR code, and manual Ticket ID entry.
7. Repeat on the actual staff phones and venue network.

## Troubleshooting

- **"Could not reach the server":** check that `API_URL` is the `/exec` URL and the deployment access is **Anyone**. Redeploy a new version after code changes.
- **Scanner shows old behavior after code edits:** redeploy with **Deploy → Manage deployments → Edit → New version → Deploy**.
- **Camera will not start:** allow camera permission for the page, open the HTTPS GitHub Pages link (not a file opened from a computer), use the rear camera, or use manual entry.
- **Scanner library did not load:** the page needs internet access to fetch `html5-qrcode`. Reload and try again, or use manual entry.
- **"Incorrect staff PIN":** run `showSetupLinks()` in Apps Script and read the Execution log.
- **"Too many wrong PIN attempts":** wait 10 minutes, then try again with the correct PIN.
- **Email stuck on `QUEUED`:** the daily quota may be used up. It retries every 15 minutes automatically.
- **Email status `ERROR`:** read the `Email Error` column, fix the cause, then run `retryFailedEmails()`.
- **GitHub Pages shows 404:** wait a couple of minutes and check the file is named `index.html` and Pages uses the `main` branch.
- **"Missing column in Attendees sheet":** a header was renamed. Restore the exact header names.

## Security & Privacy

- The QR code contains only a random token, not names, emails, or phone numbers.
- The staff PIN is checked on the server and is never stored in this repository.
- Treat the PIN as a credential: share it only with staff, and never put it in the form, the emails, or the repo.
- The repo is public, so the `/exec` URL is visible in `index.html`. The PIN and lockout are what protect check-in.
- Keep the spreadsheet, QR folder, form edit link, and Apps Script project restricted to the organizing team.
- The token is sent to the third-party QR service `api.qrserver.com` to render the image.
- Collecting personal data may fall under the Data Privacy Act of 2012 (RA 10173). Add a short privacy notice to the form.

## Limitations

- Personal Gmail allows about 100 Apps Script emails per day, so large batches may take several days to send. Check Google's current quota before the event.
- Anyone who holds a valid QR ticket can present it, so attendees should keep tickets private.
- The system depends on internet access at the entrance and on the external QR service.
- It is a starter system, not a high-assurance access-control product.

## Possible Improvements

- Google Workspace or a transactional email service for higher email volume
- Per-staff logins instead of a shared PIN
- Local QR generation to remove the third-party dependency
- Attendance report/export after the event
