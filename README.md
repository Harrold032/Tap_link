# Tap Link

Tap Link is a standalone browser website for classroom attendance.

## Run the app

1. Install Node.js 22.13 or newer.
2. Run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:3000` on this computer.

The map uses Leaflet. The server stores application data in Supabase.

## Administrator access

Administrator access is assigned by the site owner and is not available in public account creation. Administrators sign in through the regular **Sign in** tab and can view account names, email addresses, and roles. Passwords are never displayed.

## Database storage

The server stores accounts, sessions, classes, subjects, geofences, and attendance in Supabase. Configure `SUPABASE_URL` and `SUPABASE_SECRET_KEY` in the server environment; the secret key is server-only and must never be exposed to browser code.

Before deploying schema-dependent changes, run the SQL migration in `supabase/migrations` in the Supabase SQL editor. Existing sections and subjects are deliberately left without an owner because the old data has no reliable teacher mapping; teachers will not see those rows, while administrator API access remains global. Assign legacy rows only after verifying their correct teacher.

Passwords are hashed with scrypt before storage.

## Demo flow

- Demo teacher: `demo.teacher@taplink.local` / `teacher`
- Demo student: `demo.student@taplink.local` / `student`
- Create an account with a student or teacher role, then sign in using the account email as the username. Administrator accounts are provisioned by the site owner. Account details and password hashes are saved in Supabase.
- Forgot-password recovery checks the account username and email, then updates the stored password. It does not send email and is not suitable for production accounts.
- Teachers can add students with an email address or share the unique class code shown in a section roster. Students enter the code from their dashboard to join that section; their account name and email are added to its roster automatically. Student accounts can join one section.
- Each teacher starts with no classes or subjects and can create private classes, sections, and subjects. Teachers can access only their own classes and attendance.
- Students must grant GPS permission to mark attendance. Coordinates, timestamp, student account, name, subject, and section are stored with the attendance record. When a class geofence is configured, the server also checks that the student is inside it. Browser-reported coordinates can be spoofed.
- Teachers can open an attendance row to see its recorded coordinates and map. Administrators can delete accounts subject to self-deletion and last-administrator protections.
- Teachers can add sections, edit or delete them from each section’s three-dot menu, and manage attendance by section and subject. Each section and subject has a date- and time-stamped attendance sheet with student names, email addresses, and statuses. Download the sheet as CSV to open or import it in Google Sheets or another spreadsheet application.
- Attendance keeps one record per student, subject, and school date (Asia/Manila). Changing a status that day updates that row’s time and status.
- Sections, their unique class codes, saved map locations and radii, student rosters, student emails, subjects, and attendance persist in Supabase. Existing sections are assigned class codes automatically when saved.

## GPS setup

Teachers select a section and click the map to set its check-in pin, or use **Use my location**. The radius is adjustable from 25 to 5000 meters and starts at 200 meters. Drag the marker to refine it, then save. Use **Hide map** to collapse the map and **Show map** to reopen it. New sections have no saved location until their teacher sets one. Existing sections are migrated to the previous USTP CDO center and 200-meter radius; verify those pins before using automatic check-in.

The map displays OpenStreetMap tiles and attribution. Student coordinates are checked against the saved section radius by the server, but browser-reported location is not tamper-proof. GPS can be less accurate indoors. Browser geolocation requires HTTPS when hosted on the public internet; localhost is supported.
