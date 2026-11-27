# Tap Link

Tap Link is a standalone browser website for classroom attendance.

## Run the app

1. Install Node.js 22.13 or newer.
2. Run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:3000` on this computer.

The map uses Leaflet, and the server uses Node's built-in SQLite support.

## Administrator access

Administrator access is assigned by the site owner and is not available in public account creation. Administrators sign in through the regular **Sign in** tab and can view account names, email addresses, and roles. Passwords are never displayed.

## Database storage

The server creates `data/tap-link.sqlite` on first run. Accounts, hashed passwords, sections, section geofences, students, subjects, and attendance are saved there and shared by browsers using this server. Keep the `data` folder backed up; it is excluded from Git.

Existing accounts, sections, and subjects in this browser's local storage are imported once when the app first connects to the database. Passwords are re-hashed with scrypt when an imported account signs in.

## Demo flow

- Demo teacher: `demo.teacher@taplink.local` / `teacher`
- Demo student: `demo.student@taplink.local` / `student`
- Create an account with a student or teacher role, then sign in using the account email as the username. Administrator accounts are provisioned by the site owner. Account details and password hashes are saved in SQLite.
- Forgot-password recovery checks the account username and email, then updates the stored password. It does not send email and is not suitable for production accounts.
- Teachers can add students with an email address or share the unique class code shown in a section roster. Students enter the code from their dashboard to join that section; their account name and email are added to its roster automatically. Student accounts can join one section.
- Students choose a subject and check their browser location. If they are inside their section's saved geofence, they are marked present automatically. They can also mark themselves present manually.
- Teachers can add sections, edit or delete them from each section’s three-dot menu, and manage attendance by section and subject. Each section and subject has a date- and time-stamped attendance sheet with student names, email addresses, and statuses. Download the sheet as CSV to open or import it in Google Sheets or another spreadsheet application.
- Attendance keeps one record per student, subject, and school date (Asia/Manila). Changing a status that day updates that row’s time and status.
- Attendance rows from the older SQLite schema did not have timestamps; they are migrated with the date and time the new schema is first started.
- Sections, their unique class codes, saved map locations and radii, student rosters, student emails, subjects, and attendance are saved in SQLite and persist across server restarts. Existing sections are assigned class codes automatically when the server starts.

## GPS setup

Teachers select a section and click the map to set its check-in pin, or use **Use my location**. The radius is adjustable from 25 to 5000 meters and starts at 200 meters. Drag the marker to refine it, then save. Use **Hide map** to collapse the map and **Show map** to reopen it. New sections have no saved location until their teacher sets one. Existing sections are migrated to the previous USTP CDO center and 200-meter radius; verify those pins before using automatic check-in.

The map displays OpenStreetMap tiles and attribution. Student coordinates are checked against the saved section radius by the server, but browser-reported location is not tamper-proof. GPS can be less accurate indoors. Browser geolocation requires HTTPS when hosted on the public internet; localhost is supported.
