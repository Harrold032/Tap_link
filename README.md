# Tap Link

Tap Link is a standalone browser website for classroom attendance.

## Run the app

1. Install Node.js.
2. Run `npm start`.
3. Open `http://localhost:3000` on this computer.

No npm dependencies or build step are required.

## Demo flow

- Create an account with a student or teacher role, then sign in using the account email as the username. Demo accounts are stored in browser local storage.
- Forgot-password recovery checks the username and email saved on the current browser and updates the local demo account. It does not send email and is not suitable for production accounts.
- Students choose a subject and check their browser location. If they are inside the geofence, they are marked present automatically. They can also mark themselves present manually.
- Teachers can add sections, edit or delete them from each section’s three-dot menu, and manage attendance by section and subject.
- Attendance is held in browser memory. Subjects, section names, and student rosters are stored in local storage.

## GPS setup

The `GEOFENCE` in `app.js` is set to the USTP CDO main-campus map point (latitude `8.4860705`, longitude `124.656805`, 200 m radius). The point was resolved from [OpenStreetMap contributors](https://www.openstreetmap.org/?mlat=8.4860705&mlon=124.656805#map=18/8.4860705/124.656805); verify the pin and test the boundary on site before relying on attendance records. GPS can be less accurate indoors.

Browser geolocation requires HTTPS when hosted on the public internet. Localhost and a typical local-network HTTP page may vary by browser.
