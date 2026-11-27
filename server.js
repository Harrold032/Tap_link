const http = require("http");
const fs = require("fs");
const path = require("path");
const zlib = require("zlib");
const crypto = require("crypto");
const { promisify } = require("util");
const { DatabaseSync } = require("node:sqlite");

const root = __dirname;
const dataDirectory = path.resolve(process.env.TAP_LINK_DATA_DIR || path.join(root, "data"));
const databasePath = path.join(dataDirectory, "tap-link.sqlite");
const port = Number(process.env.PORT) || 3000;
const sessionDurationMs = 30 * 24 * 60 * 60 * 1000;
const scrypt = promisify(crypto.scrypt);
const defaultGeofence = {
  latitude: 8.4860705,
  longitude: 124.656805,
  radiusMeters: 200
};

const defaultSections = [
  {
    id: "10-A",
    title: "Grade 10 · Section A",
    students: [
      { id: "ava-patel", name: "Ava Patel" },
      { id: "noah-kim", name: "Noah Kim" },
      { id: "mia-chen", name: "Mia Chen" }
    ]
  },
  {
    id: "10-B",
    title: "Grade 10 · Section B",
    students: [
      { id: "leo-garcia", name: "Leo Garcia" },
      { id: "emma-wilson", name: "Emma Wilson" },
      { id: "oliver-jones", name: "Oliver Jones" }
    ]
  }
];
const defaultSubjects = ["Mathematics", "English", "Science"];

fs.mkdirSync(dataDirectory, { recursive: true });
const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS accounts (
    id INTEGER PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    email TEXT NOT NULL UNIQUE,
    first_name TEXT NOT NULL,
    middle_name TEXT NOT NULL DEFAULT '',
    last_name TEXT NOT NULL,
    extension TEXT NOT NULL DEFAULT '',
    name TEXT NOT NULL,
    role TEXT NOT NULL CHECK (role IN ('student', 'teacher')),
    password_hash TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS administrators (
    account_id INTEGER PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY,
    account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
    expires_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS sessions_expiry ON sessions(expires_at);
  CREATE TABLE IF NOT EXISTS sections (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    geofence_latitude REAL,
    geofence_longitude REAL,
    geofence_radius_meters INTEGER NOT NULL DEFAULT 200,
    class_code TEXT
  );
  CREATE TABLE IF NOT EXISTS students (
    id TEXT PRIMARY KEY,
    section_id TEXT NOT NULL REFERENCES sections(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    email TEXT NOT NULL DEFAULT ''
  );
  CREATE TABLE IF NOT EXISTS subjects (
    name TEXT PRIMARY KEY
  );
  CREATE TABLE IF NOT EXISTS attendance_records (
    student_id TEXT NOT NULL,
    subject TEXT NOT NULL,
    attendance_date TEXT NOT NULL,
    marked_at TEXT NOT NULL,
    section_id TEXT NOT NULL,
    section_title TEXT NOT NULL,
    student_name TEXT NOT NULL,
    student_email TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL CHECK (status IN ('present', 'absent')),
    PRIMARY KEY (student_id, subject, attendance_date)
  );
  CREATE INDEX IF NOT EXISTS attendance_records_section_subject
    ON attendance_records(section_id, subject, attendance_date DESC);
  CREATE TABLE IF NOT EXISTS app_migrations (
    name TEXT PRIMARY KEY
  );
`);

if (!database.prepare("PRAGMA table_info(students)").all().some((column) => column.name === "email")) {
  database.exec("ALTER TABLE students ADD COLUMN email TEXT NOT NULL DEFAULT ''");
}
const sectionColumns = database.prepare("PRAGMA table_info(sections)").all();
if (!sectionColumns.some((column) => column.name === "geofence_latitude")) {
  database.exec("ALTER TABLE sections ADD COLUMN geofence_latitude REAL");
}
if (!sectionColumns.some((column) => column.name === "geofence_longitude")) {
  database.exec("ALTER TABLE sections ADD COLUMN geofence_longitude REAL");
}
if (!sectionColumns.some((column) => column.name === "geofence_radius_meters")) {
  database.exec("ALTER TABLE sections ADD COLUMN geofence_radius_meters INTEGER NOT NULL DEFAULT 200");
}
if (!sectionColumns.some((column) => column.name === "class_code")) {
  database.exec("ALTER TABLE sections ADD COLUMN class_code TEXT");
}

function createClassCode(reservedCodes = new Set()) {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code;
  do {
    code = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join("");
  } while (reservedCodes.has(code)
    || database.prepare("SELECT 1 FROM sections WHERE class_code = ?").get(code));
  return code;
}

for (const section of database.prepare("SELECT id FROM sections WHERE class_code IS NULL OR class_code = ''").all()) {
  database.prepare("UPDATE sections SET class_code = ? WHERE id = ?").run(createClassCode(), section.id);
}
database.exec("CREATE UNIQUE INDEX IF NOT EXISTS sections_class_code ON sections(class_code)");

function schoolDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Manila",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(date);
  const part = (type) => parts.find((value) => value.type === type).value;
  return `${part("year")}-${part("month")}-${part("day")}`;
}

function distanceInMeters(latitude1, longitude1, latitude2, longitude2) {
  const toRadians = (degrees) => degrees * Math.PI / 180;
  const earthRadiusMeters = 6371000;
  const latitudeDelta = toRadians(latitude2 - latitude1);
  const longitudeDelta = toRadians(longitude2 - longitude1);
  const a = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(latitude1)) * Math.cos(toRadians(latitude2))
    * Math.sin(longitudeDelta / 2) ** 2;
  return earthRadiusMeters * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

if (!database.prepare("SELECT 1 FROM app_migrations WHERE name = 'section-geofences-v1'").get()) {
  database.prepare(`
    UPDATE sections
    SET geofence_latitude = ?, geofence_longitude = ?, geofence_radius_meters = ?
    WHERE geofence_latitude IS NULL OR geofence_longitude IS NULL
  `).run(defaultGeofence.latitude, defaultGeofence.longitude, defaultGeofence.radiusMeters);
  database.prepare("INSERT INTO app_migrations (name) VALUES ('section-geofences-v1')").run();
}

if (database.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'attendance'").get()
  && !database.prepare("SELECT 1 FROM app_migrations WHERE name = 'attendance-records-v1'").get()) {
  const legacyRows = database.prepare(`
    SELECT attendance.student_id AS studentId, attendance.subject,
      attendance.status, students.section_id AS sectionId, sections.title AS sectionTitle,
      students.name AS studentName, students.email AS studentEmail
    FROM attendance
    JOIN students ON students.id = attendance.student_id
    JOIN sections ON sections.id = students.section_id
  `).all();
  const markedAt = new Date().toISOString();
  const attendanceDate = schoolDate();
  const insertLegacy = database.prepare(`
    INSERT OR IGNORE INTO attendance_records
      (student_id, subject, attendance_date, marked_at, section_id, section_title,
       student_name, student_email, status)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const row of legacyRows) {
    insertLegacy.run(row.studentId, row.subject, attendanceDate, markedAt, row.sectionId,
      row.sectionTitle, row.studentName, row.studentEmail, row.status);
  }
  database.exec("DROP TABLE attendance");
  database.prepare("INSERT INTO app_migrations (name) VALUES ('attendance-records-v1')").run();
}

if (!database.prepare("SELECT 1 FROM app_migrations WHERE name = 'initial-seed'").get()) {
  if (database.prepare("SELECT COUNT(*) AS count FROM sections").get().count === 0) {
    const insertSection = database.prepare(`
      INSERT INTO sections
        (id, title, geofence_latitude, geofence_longitude, geofence_radius_meters, class_code)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertStudent = database.prepare("INSERT INTO students (id, section_id, name) VALUES (?, ?, ?)");
    for (const section of defaultSections) {
      insertSection.run(section.id, section.title, defaultGeofence.latitude, defaultGeofence.longitude,
        defaultGeofence.radiusMeters, createClassCode());
      for (const student of section.students) insertStudent.run(student.id, section.id, student.name);
    }
  }
  if (database.prepare("SELECT COUNT(*) AS count FROM subjects").get().count === 0) {
    const insertSubject = database.prepare("INSERT INTO subjects (name) VALUES (?)");
    for (const subject of defaultSubjects) insertSubject.run(subject);
  }
  database.prepare("INSERT INTO app_migrations (name) VALUES ('initial-seed')").run();
}

const mimeTypes = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".ico": "image/x-icon"
};
const fileCache = new Map();

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function readCachedFile(filePath) {
  const cached = fileCache.get(filePath);
  if (cached) return cached;
  if (!fs.existsSync(filePath) || !fs.statSync(filePath).isFile()) return null;
  const content = fs.readFileSync(filePath);
  const entry = {
    content,
    etag: `"${crypto.createHash("sha1").update(content).digest("base64url")}"`
  };
  fileCache.set(filePath, entry);
  return entry;
}

function sendJson(response, status, value, headers = {}) {
  response.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
    ...headers
  });
  response.end(JSON.stringify(value));
}

function readJson(request) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let length = 0;
    let tooLarge = false;
    request.on("data", (chunk) => {
      if (tooLarge) return;
      length += chunk.length;
      if (length > 2 * 1024 * 1024) {
        tooLarge = true;
        chunks.length = 0;
        return;
      }
      chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) {
        reject(new HttpError(413, "Request body is too large."));
        return;
      }
      try {
        const body = Buffer.concat(chunks).toString("utf8");
        resolve(body ? JSON.parse(body) : {});
      } catch {
        reject(new HttpError(400, "Request body must be valid JSON."));
      }
    });
    request.on("error", reject);
  });
}

function requireObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new HttpError(400, "Request body must be an object.");
  }
  return value;
}

function requiredText(value, label, maxLength = 200) {
  if (typeof value !== "string" || !value.trim() || value.trim().length > maxLength) {
    throw new HttpError(400, `${label} is required and must be at most ${maxLength} characters.`);
  }
  return value.trim();
}

function checkSameOrigin(request) {
  const origin = request.headers.origin;
  if (!origin) return;
  let originUrl;
  try {
    originUrl = new URL(origin);
  } catch {
    throw new HttpError(403, "Invalid request origin.");
  }
  if (originUrl.host !== request.headers.host) throw new HttpError(403, "Cross-origin requests are not allowed.");
}

function getCookie(request, name) {
  const cookies = request.headers.cookie || "";
  const value = cookies.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  return value ? decodeURIComponent(value.slice(name.length + 1)) : "";
}

function getSessionAccount(request) {
  const token = getCookie(request, "tap_link_session");
  if (!token) return null;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const session = database.prepare(`
    SELECT accounts.id, accounts.username, accounts.email, accounts.first_name AS firstName,
      accounts.middle_name AS middleName, accounts.last_name AS lastName,
      accounts.extension, accounts.name,
      CASE WHEN administrators.account_id IS NULL THEN accounts.role ELSE 'administrator' END AS role
    FROM sessions JOIN accounts ON accounts.id = sessions.account_id
    LEFT JOIN administrators ON administrators.account_id = accounts.id
    WHERE sessions.token_hash = ? AND sessions.expires_at > ?
  `).get(tokenHash, Date.now());
  return session || null;
}

function publicAccount(account) {
  return {
    id: account.id,
    username: account.username,
    email: account.email,
    firstName: account.firstName,
    middleName: account.middleName,
    lastName: account.lastName,
    extension: account.extension,
    name: account.name,
    role: account.role
  };
}

function setSession(response, request, account) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = Date.now() + sessionDurationMs;
  database.prepare("INSERT INTO sessions (token_hash, account_id, expires_at) VALUES (?, ?, ?)")
    .run(tokenHash, account.id, expiresAt);
  database.prepare("DELETE FROM sessions WHERE expires_at <= ?").run(Date.now());
  const isSecure = request.socket.encrypted || request.headers["x-forwarded-proto"] === "https";
  const cookie = `tap_link_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(sessionDurationMs / 1000)}${isSecure ? "; Secure" : ""}`;
  return { "Set-Cookie": cookie };
}

function clearSession(request, response) {
  const token = getCookie(request, "tap_link_session");
  if (token) {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    database.prepare("DELETE FROM sessions WHERE token_hash = ?").run(tokenHash);
  }
  response.setHeader("Set-Cookie", "tap_link_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

async function createPasswordHash(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  const [scheme, saltHex, hashHex] = storedHash.split("$");
  if (scheme === "scrypt" && saltHex && hashHex) {
    const expected = Buffer.from(hashHex, "hex");
    const actual = await scrypt(password, Buffer.from(saltHex, "hex"), expected.length);
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }
  if (scheme === "legacy-sha256" && saltHex) {
    const actual = crypto.createHash("sha256").update(password).digest();
    const expected = Buffer.from(saltHex, "hex");
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  }
  return false;
}

async function ensureDemoAccounts() {
  const demos = [
    {
      username: "demo.teacher@taplink.local",
      email: "demo.teacher@taplink.local",
      firstName: "Demo",
      middleName: "",
      lastName: "Teacher",
      extension: "",
      name: "Demo Teacher",
      role: "teacher",
      password: "teacher"
    },
    {
      username: "demo.student@taplink.local",
      email: "demo.student@taplink.local",
      firstName: "Demo",
      middleName: "",
      lastName: "Student",
      extension: "",
      name: "Demo Student",
      role: "student",
      password: "student"
    }
  ];

  for (const demo of demos) {
    const existing = database.prepare("SELECT id FROM accounts WHERE username = ?").get(demo.username);
    const passwordHash = await createPasswordHash(demo.password);
    if (existing) {
      database.prepare(`
        UPDATE accounts
        SET email = ?, first_name = ?, middle_name = ?, last_name = ?, extension = ?, name = ?, role = ?, password_hash = ?
        WHERE id = ?
      `).run(demo.email, demo.firstName, demo.middleName, demo.lastName, demo.extension,
        demo.name, demo.role, passwordHash, existing.id);
    } else {
      database.prepare(`
        INSERT INTO accounts
          (username, email, first_name, middle_name, last_name, extension, name, role, password_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(demo.username, demo.email, demo.firstName, demo.middleName, demo.lastName,
        demo.extension, demo.name, demo.role, passwordHash);
    }
  }

  database.prepare("UPDATE students SET email = ? WHERE id = ?")
    .run("demo.student@taplink.local", "ava-patel");
}

function loadAppData() {
  const sections = database.prepare(`
    SELECT id, title, class_code AS classCode, geofence_latitude, geofence_longitude,
      geofence_radius_meters
    FROM sections ORDER BY rowid
  `).all().map((section) => ({
    id: section.id,
    title: section.title,
    classCode: section.classCode,
    geofence: {
      latitude: section.geofence_latitude,
      longitude: section.geofence_longitude,
      radiusMeters: section.geofence_radius_meters
    },
    students: database.prepare("SELECT id, name, email FROM students WHERE section_id = ? ORDER BY rowid")
      .all(section.id)
  }));
  const subjects = database.prepare("SELECT name FROM subjects ORDER BY rowid").all().map((row) => row.name);
  const attendance = {};
  for (const row of database.prepare(`
    SELECT student_id, subject, status FROM attendance_records WHERE attendance_date = ?
  `).all(schoolDate())) {
    attendance[`${row.student_id}:${row.subject}`] = row.status;
  }
  return { sections, subjects, attendance };
}

function validateAppData(value) {
  const body = requireObject(value);
  if (!Array.isArray(body.sections) || body.sections.length > 500) {
    throw new HttpError(400, "Sections must be an array with no more than 500 entries.");
  }
  if (!Array.isArray(body.subjects) || body.subjects.length > 500) {
    throw new HttpError(400, "Subjects must be an array with no more than 500 entries.");
  }
  if (!body.attendance || typeof body.attendance !== "object" || Array.isArray(body.attendance)) {
    throw new HttpError(400, "Attendance must be an object.");
  }

  const sectionIds = new Set();
  const studentIds = new Set();
  const studentEmails = new Set();
  const sectionRows = [];
  const studentRows = [];
  for (const sectionValue of body.sections) {
    const section = requireObject(sectionValue);
    const id = requiredText(section.id, "Section ID", 100);
    const title = requiredText(section.title, "Section name");
    const geofence = section.geofence && typeof section.geofence === "object" ? section.geofence : {};
    const hasLatitude = geofence.latitude !== null && geofence.latitude !== undefined;
    const hasLongitude = geofence.longitude !== null && geofence.longitude !== undefined;
    if (sectionIds.has(id) || !Array.isArray(section.students) || section.students.length > 5000) {
      throw new HttpError(400, "Sections and their student lists must be valid and unique.");
    }
    if (hasLatitude !== hasLongitude
      || (hasLatitude && (typeof geofence.latitude !== "number" || !Number.isFinite(geofence.latitude)
        || geofence.latitude < -90 || geofence.latitude > 90))
      || (hasLongitude && (typeof geofence.longitude !== "number" || !Number.isFinite(geofence.longitude)
        || geofence.longitude < -180 || geofence.longitude > 180))) {
      throw new HttpError(400, "Section location coordinates are invalid.");
    }
    const radiusMeters = geofence.radiusMeters === undefined ? 200 : geofence.radiusMeters;
    if (!Number.isInteger(radiusMeters) || radiusMeters < 25 || radiusMeters > 5000) {
      throw new HttpError(400, "Section radius must be between 25 and 5000 meters.");
    }
    sectionIds.add(id);
    sectionRows.push([
      id,
      title,
      hasLatitude ? geofence.latitude : null,
      hasLongitude ? geofence.longitude : null,
      radiusMeters
    ]);
    for (const studentValue of section.students) {
      const student = requireObject(studentValue);
      const studentId = requiredText(student.id, "Student ID", 100);
      const studentName = requiredText(student.name, "Student name");
      const email = typeof student.email === "string" ? student.email.trim().toLowerCase() : "";
      if (studentIds.has(studentId)) throw new HttpError(400, "Student IDs must be unique.");
      if (email && !email.includes("@")) throw new HttpError(400, "Student email address is invalid.");
      if (email && studentEmails.has(email)) throw new HttpError(400, "Student email addresses must be unique.");
      studentIds.add(studentId);
      if (email) studentEmails.add(email);
      studentRows.push([studentId, id, studentName, email]);
    }
  }

  const subjectNames = new Set();
  const subjectRows = body.subjects.map((subject) => {
    const name = requiredText(subject, "Subject name");
    const key = name.toLowerCase();
    if (subjectNames.has(key)) throw new HttpError(400, "Subject names must be unique.");
    subjectNames.add(key);
    return [name];
  });
  const attendanceRows = [];
  for (const [key, status] of Object.entries(body.attendance)) {
    const separator = key.indexOf(":");
    const studentId = key.slice(0, separator);
    const subject = key.slice(separator + 1);
    if (separator <= 0 || !studentIds.has(studentId) || !subjectNames.has(subject.toLowerCase())) continue;
    if (status !== "present" && status !== "absent") continue;
    attendanceRows.push([studentId, subject, status]);
  }
  return { sectionRows, studentRows, subjectRows, attendanceRows };
}

function sectionRowsWithCodes(sectionRows) {
  const existingCodes = new Map(database.prepare("SELECT id, class_code FROM sections").all()
    .map((section) => [section.id, section.class_code]));
  const reservedCodes = new Set(sectionRows
    .map(([id]) => existingCodes.get(id))
    .filter(Boolean));
  return sectionRows.map((row) => {
    const code = existingCodes.get(row[0]) || createClassCode(reservedCodes);
    reservedCodes.add(code);
    return [...row, code];
  });
}

function replaceAppData(data) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const sectionIds = new Set(data.sectionRows.map(([id]) => id));
    const studentIds = new Set(data.studentRows.map(([id]) => id));
    const studentEmails = new Set(data.studentRows.map(([, , , email]) => email.toLowerCase()).filter(Boolean));
    const accountStudents = database.prepare(`
      SELECT students.id, students.section_id, students.name, students.email
      FROM students JOIN accounts ON lower(accounts.email) = lower(students.email)
      WHERE accounts.role = 'student' AND students.email <> ''
    `).all();
    for (const student of accountStudents) {
      const email = student.email.toLowerCase();
      if (sectionIds.has(student.section_id) && !studentIds.has(student.id) && !studentEmails.has(email)) {
        data.studentRows.push([student.id, student.section_id, student.name, student.email]);
        studentIds.add(student.id);
        studentEmails.add(email);
      }
    }
    const sectionRows = sectionRowsWithCodes(data.sectionRows);
    database.exec("DELETE FROM students; DELETE FROM sections; DELETE FROM subjects;");
    const insertSection = database.prepare(`
      INSERT INTO sections
        (id, title, geofence_latitude, geofence_longitude, geofence_radius_meters, class_code)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    const insertStudent = database.prepare("INSERT INTO students (id, section_id, name, email) VALUES (?, ?, ?, ?)");
    const insertSubject = database.prepare("INSERT INTO subjects (name) VALUES (?)");
    for (const row of sectionRows) insertSection.run(...row);
    for (const row of data.studentRows) insertStudent.run(...row);
    for (const row of data.subjectRows) insertSubject.run(...row);
    database.exec("COMMIT");
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

function migrateLegacyData(value) {
  const body = requireObject(value);
  if (database.prepare("SELECT 1 FROM app_migrations WHERE name = 'browser-local-storage'").get()) {
    return false;
  }
  const accounts = body.accounts && typeof body.accounts === "object" && !Array.isArray(body.accounts)
    ? Object.values(body.accounts)
    : [];
  const accountRows = [];
  for (const accountValue of accounts) {
    const account = requireObject(accountValue);
    const username = requiredText(account.username || account.email, "Username", 254).toLowerCase();
    const email = requiredText(account.email || account.username, "Email", 254).toLowerCase();
    const firstName = requiredText(account.firstName || account.name, "First name");
    const lastName = typeof account.lastName === "string" ? account.lastName.trim() : firstName;
    const name = requiredText(account.name || `${firstName} ${lastName}`, "Name");
    const role = account.role === "teacher" ? "teacher" : account.role === "student" ? "student" : null;
    const legacyHash = typeof account.passwordHash === "string" && /^[a-f\d]{64}$/i.test(account.passwordHash)
      ? `legacy-sha256$${account.passwordHash.toLowerCase()}`
      : null;
    if (!role || !legacyHash || !email.includes("@")) continue;
    accountRows.push([
      username, email, firstName,
      typeof account.middleName === "string" ? account.middleName.trim() : "",
      lastName, typeof account.extension === "string" ? account.extension.trim() : "",
      name, role, legacyHash
    ]);
  }
  let data;
  if (Array.isArray(body.sections) && Array.isArray(body.subjects)) {
    data = validateAppData({
      sections: body.sections.map((section) => ({
        ...section,
        geofence: section.geofence || defaultGeofence
      })),
      subjects: body.subjects,
      attendance: body.attendance && typeof body.attendance === "object" ? body.attendance : {}
    });
  }

  database.exec("BEGIN IMMEDIATE");
  try {
    const insertAccount = database.prepare(`
      INSERT OR IGNORE INTO accounts
        (username, email, first_name, middle_name, last_name, extension, name, role, password_hash)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    for (const row of accountRows) insertAccount.run(...row);
    if (data) {
      const sectionRows = sectionRowsWithCodes(data.sectionRows);
      database.exec("DELETE FROM students; DELETE FROM sections; DELETE FROM subjects;");
      const insertSection = database.prepare(`
        INSERT INTO sections
          (id, title, geofence_latitude, geofence_longitude, geofence_radius_meters, class_code)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      const insertStudent = database.prepare("INSERT INTO students (id, section_id, name, email) VALUES (?, ?, ?, ?)");
      const insertSubject = database.prepare("INSERT INTO subjects (name) VALUES (?)");
      const insertAttendance = database.prepare(`
        INSERT INTO attendance_records
          (student_id, subject, attendance_date, marked_at, section_id, section_title,
           student_name, student_email, status)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(student_id, subject, attendance_date)
        DO UPDATE SET marked_at = excluded.marked_at, status = excluded.status,
          section_id = excluded.section_id, section_title = excluded.section_title,
          student_name = excluded.student_name, student_email = excluded.student_email
      `);
      for (const row of sectionRows) insertSection.run(...row);
      for (const row of data.studentRows) insertStudent.run(...row);
      for (const row of data.subjectRows) insertSubject.run(...row);
      const studentsById = new Map(data.studentRows.map((row) => [row[0], row]));
      const sectionsById = new Map(data.sectionRows.map(([id, title]) => [id, title]));
      const markedAt = new Date().toISOString();
      const attendanceDate = schoolDate();
      for (const [studentId, subject, status] of data.attendanceRows) {
        const student = studentsById.get(studentId);
        insertAttendance.run(studentId, subject, attendanceDate, markedAt, student[1],
          sectionsById.get(student[1]), student[2], student[3], status);
      }
    }
    database.prepare("INSERT INTO app_migrations (name) VALUES ('browser-local-storage')").run();
    database.exec("COMMIT");
    return true;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

async function handleApi(request, response, pathname) {
  if (request.method === "GET" && pathname === "/api/me") {
    const account = getSessionAccount(request);
    if (!account) return sendJson(response, 401, { error: "Sign in to continue." });
    return sendJson(response, 200, { account: publicAccount(account) });
  }

  if (request.method === "POST" || request.method === "PUT") checkSameOrigin(request);

  if (request.method === "POST" && pathname === "/api/migrate") {
    const migrated = migrateLegacyData(await readJson(request));
    return sendJson(response, 200, { migrated });
  }

  if (request.method === "POST" && pathname === "/api/register") {
    const body = requireObject(await readJson(request));
    const firstName = requiredText(body.firstName, "First name");
    const middleName = typeof body.middleName === "string" ? body.middleName.trim().slice(0, 200) : "";
    const lastName = requiredText(body.lastName, "Last name");
    const extension = typeof body.extension === "string" ? body.extension.trim().slice(0, 40) : "";
    const email = requiredText(body.email, "Email", 254).toLowerCase();
    const role = body.role;
    const password = typeof body.password === "string" ? body.password : "";
    if (!email.includes("@")) throw new HttpError(400, "Enter a valid email address.");
    if (role !== "student" && role !== "teacher") throw new HttpError(400, "Choose a valid account role.");
    if (password.length < 6 || password.length > 200) throw new HttpError(400, "Password must be at least 6 characters.");
    const name = [firstName, middleName, lastName, extension].filter(Boolean).join(" ");
    const passwordHash = await createPasswordHash(password);
    let result;
    database.exec("BEGIN IMMEDIATE");
    try {
      result = database.prepare(`
        INSERT INTO accounts (username, email, first_name, middle_name, last_name, extension, name, role, password_hash)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(email, email, firstName, middleName, lastName, extension, name, role, passwordHash);
      database.exec("COMMIT");
    } catch (error) {
      database.exec("ROLLBACK");
      if (error.errcode === 2067) {
        throw new HttpError(409, "An account with this email already exists.");
      }
      throw error;
    }
    const account = database.prepare(`
      SELECT id, username, email, first_name AS firstName, middle_name AS middleName,
        last_name AS lastName, extension, name,
        CASE WHEN administrators.account_id IS NULL THEN accounts.role ELSE 'administrator' END AS role
      FROM accounts LEFT JOIN administrators ON administrators.account_id = accounts.id
      WHERE accounts.id = ?
    `).get(Number(result.lastInsertRowid));
    const headers = setSession(response, request, account);
    return sendJson(response, 201, { account: publicAccount(account) }, headers);
  }

  if (request.method === "POST" && pathname === "/api/login") {
    const body = requireObject(await readJson(request));
    const username = requiredText(body.username, "Username", 254).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const account = database.prepare(`
      SELECT id, username, email, first_name AS firstName, middle_name AS middleName,
        last_name AS lastName, extension, name,
        CASE WHEN administrators.account_id IS NULL THEN accounts.role ELSE 'administrator' END AS role,
        password_hash AS passwordHash
      FROM accounts LEFT JOIN administrators ON administrators.account_id = accounts.id
      WHERE username = ?
    `).get(username);
    if (!account || !(await verifyPassword(password, account.passwordHash))) {
      throw new HttpError(401, "Incorrect username or password.");
    }
    if (account.passwordHash.startsWith("legacy-sha256$")) {
      const passwordHash = await createPasswordHash(password);
      database.prepare("UPDATE accounts SET password_hash = ? WHERE id = ?").run(passwordHash, account.id);
    }
    const headers = setSession(response, request, account);
    return sendJson(response, 200, { account: publicAccount(account) }, headers);
  }

  if (request.method === "POST" && pathname === "/api/recover") {
    const body = requireObject(await readJson(request));
    const username = requiredText(body.username, "Username", 254).toLowerCase();
    const email = requiredText(body.email, "Email", 254).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 6 || password.length > 200) throw new HttpError(400, "Password must be at least 6 characters.");
    const account = database.prepare("SELECT id FROM accounts WHERE username = ? AND email = ?").get(username, email);
    if (!account) throw new HttpError(404, "We couldn’t verify that username and email.");
    const passwordHash = await createPasswordHash(password);
    database.prepare("UPDATE accounts SET password_hash = ? WHERE id = ?").run(passwordHash, account.id);
    return sendJson(response, 200, { message: "Password updated. Return to sign in with your new password." });
  }

  if (request.method === "POST" && pathname === "/api/logout") {
    clearSession(request, response);
    return sendJson(response, 200, { ok: true });
  }

  if (request.method === "POST" && pathname === "/api/join-class") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to join a class.");
    if (account.role !== "student") throw new HttpError(403, "Only student accounts can join a class.");
    const body = requireObject(await readJson(request));
    const code = requiredText(body.code, "Class code", 20).replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) throw new HttpError(400, "Enter a valid 8-character class code.");
    const section = database.prepare("SELECT id, title FROM sections WHERE class_code = ?").get(code);
    if (!section) throw new HttpError(404, "That class code was not found. Check it with your teacher.");
    const existingStudent = database.prepare(`
      SELECT students.section_id AS sectionId, sections.title AS sectionTitle
      FROM students JOIN sections ON sections.id = students.section_id
      WHERE lower(students.email) = ? AND students.email <> ''
      LIMIT 1
    `).get(account.email.toLowerCase());
    if (existingStudent) {
      if (existingStudent.sectionId !== section.id) {
        throw new HttpError(409, `This account is already linked to ${existingStudent.sectionTitle}.`);
      }
      return sendJson(response, 200, { section, alreadyJoined: true });
    }
    database.prepare(`
      INSERT INTO students (id, section_id, name, email) VALUES (?, ?, ?, ?)
    `).run(crypto.randomUUID(), section.id, account.name, account.email);
    return sendJson(response, 201, { section, alreadyJoined: false });
  }

  if (request.method === "POST" && pathname === "/api/remove-student") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to manage the roster.");
    if (account.role !== "teacher") throw new HttpError(403, "Only teachers can manage the roster.");
    const body = requireObject(await readJson(request));
    const studentId = requiredText(body.studentId, "Student ID", 100);
    const result = database.prepare("DELETE FROM students WHERE id = ?").run(studentId);
    if (result.changes === 0) throw new HttpError(404, "Student was not found in the roster.");
    return sendJson(response, 200, { ok: true });
  }

  if (request.method === "GET" && pathname === "/api/admin/accounts") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "administrator") throw new HttpError(403, "Administrator access is required.");
    const accounts = database.prepare(`
      SELECT accounts.id, accounts.name, accounts.email,
        CASE WHEN administrators.account_id IS NULL THEN accounts.role ELSE 'administrator' END AS role
      FROM accounts LEFT JOIN administrators ON administrators.account_id = accounts.id
      ORDER BY accounts.name COLLATE NOCASE, accounts.email COLLATE NOCASE
    `).all();
    return sendJson(response, 200, { accounts });
  }

  if (request.method === "GET" && pathname === "/api/data") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    const data = loadAppData();
    if (account.role === "student") {
      const studentIds = new Set();
      data.sections = data.sections.map((section) => {
        const isAccountSection = section.students.some((student) =>
          student.email.toLowerCase() === account.email.toLowerCase()
        );
        return {
          ...section,
          classCode: undefined,
          geofence: isAccountSection ? section.geofence : {
            latitude: null,
            longitude: null,
            radiusMeters: section.geofence.radiusMeters
          },
          students: section.students.map((student) => {
            const isAccountStudent = student.email.toLowerCase() === account.email.toLowerCase();
            if (isAccountStudent) studentIds.add(student.id);
            return { ...student, email: isAccountStudent ? student.email : "" };
          })
        };
      });
      data.attendance = Object.fromEntries(Object.entries(data.attendance).filter(([key]) =>
        studentIds.has(key.slice(0, key.indexOf(":")))
      ));
    }
    return sendJson(response, 200, data);
  }

  if (request.method === "PUT" && pathname === "/api/data") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "teacher") throw new HttpError(403, "Only teachers can manage sections and subjects.");
    const data = validateAppData(await readJson(request));
    replaceAppData(data);
    const classCodes = Object.fromEntries(database.prepare("SELECT id, class_code FROM sections").all()
      .map((section) => [section.id, section.class_code]));
    return sendJson(response, 200, { ok: true, classCodes });
  }

  if (request.method === "POST" && pathname === "/api/geofence") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "teacher") throw new HttpError(403, "Only teachers can set section locations.");
    const body = requireObject(await readJson(request));
    const sectionId = requiredText(body.sectionId, "Section ID", 100);
    const latitude = body.latitude;
    const longitude = body.longitude;
    const radiusMeters = body.radiusMeters;
    if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
      throw new HttpError(400, "Choose a valid point on the map.");
    }
    if (!Number.isInteger(radiusMeters) || radiusMeters < 25 || radiusMeters > 5000) {
      throw new HttpError(400, "Radius must be between 25 and 5000 meters.");
    }
    const result = database.prepare(`
      UPDATE sections
      SET geofence_latitude = ?, geofence_longitude = ?, geofence_radius_meters = ?
      WHERE id = ?
    `).run(latitude, longitude, radiusMeters, sectionId);
    if (result.changes === 0) throw new HttpError(404, "Section was not found.");
    return sendJson(response, 200, { geofence: { latitude, longitude, radiusMeters } });
  }

  if (request.method === "GET" && pathname === "/api/attendance") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "teacher") throw new HttpError(403, "Only teachers can view attendance sheets.");
    const url = new URL(request.url, "http://localhost");
    const sectionId = requiredText(url.searchParams.get("sectionId"), "Section ID", 100);
    const subject = requiredText(url.searchParams.get("subject"), "Subject");
    const section = database.prepare("SELECT 1 FROM sections WHERE id = ?").get(sectionId);
    if (!section) throw new HttpError(404, "Section was not found.");
    const records = database.prepare(`
      SELECT attendance_date AS date, marked_at AS markedAt, section_title AS section,
        subject, attendance_records.student_name AS studentName,
        COALESCE(NULLIF(attendance_records.student_email, ''), students.email, '') AS email,
        status
      FROM attendance_records
      LEFT JOIN students ON students.id = attendance_records.student_id
      WHERE attendance_records.section_id = ? AND attendance_records.subject = ?
      ORDER BY attendance_records.attendance_date DESC, attendance_records.marked_at DESC,
        attendance_records.student_name COLLATE NOCASE
    `).all(sectionId, subject);
    return sendJson(response, 200, { records });
  }

  if (request.method === "POST" && pathname === "/api/attendance") {
    const account = getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    const body = requireObject(await readJson(request));
    const studentId = requiredText(body.studentId, "Student ID", 100);
    const subject = requiredText(body.subject, "Subject");
    const status = body.status;
    if (status !== "present" && status !== "absent") throw new HttpError(400, "Attendance status is invalid.");
    if (account.role === "student" && status !== "present") {
      throw new HttpError(403, "Students can only mark attendance as present.");
    }
    const student = database.prepare(`
      SELECT students.id, students.name, students.email, students.section_id,
        sections.title AS sectionTitle, sections.geofence_latitude AS geofenceLatitude,
        sections.geofence_longitude AS geofenceLongitude,
        sections.geofence_radius_meters AS geofenceRadiusMeters
      FROM students JOIN sections ON sections.id = students.section_id
      WHERE students.id = ?
    `).get(studentId);
    const subjectExists = database.prepare("SELECT 1 FROM subjects WHERE name = ?").get(subject);
    if (!student || !subjectExists) throw new HttpError(404, "Student or subject was not found.");
    if (account.role === "student" && student.email.toLowerCase() !== account.email.toLowerCase()) {
      throw new HttpError(403, "Ask your teacher to add this account’s email to the class roster.");
    }
    if (body.coordinates !== undefined) {
      const coordinates = requireObject(body.coordinates);
      if (typeof coordinates.latitude !== "number" || !Number.isFinite(coordinates.latitude)
        || coordinates.latitude < -90 || coordinates.latitude > 90
        || typeof coordinates.longitude !== "number" || !Number.isFinite(coordinates.longitude)
        || coordinates.longitude < -180 || coordinates.longitude > 180) {
        throw new HttpError(400, "Current location coordinates are invalid.");
      }
      if (student.geofenceLatitude === null || student.geofenceLongitude === null) {
        throw new HttpError(409, "This section does not have an automatic check-in location yet.");
      }
      const distance = distanceInMeters(
        coordinates.latitude,
        coordinates.longitude,
        student.geofenceLatitude,
        student.geofenceLongitude
      );
      if (distance > student.geofenceRadiusMeters) {
        throw new HttpError(403, "You are outside this section’s automatic check-in radius.");
      }
    }
    const markedAt = new Date();
    database.prepare(`
      INSERT INTO attendance_records
        (student_id, subject, attendance_date, marked_at, section_id, section_title,
         student_name, student_email, status)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(student_id, subject, attendance_date)
      DO UPDATE SET marked_at = excluded.marked_at, section_id = excluded.section_id,
        section_title = excluded.section_title, student_name = excluded.student_name,
        student_email = excluded.student_email, status = excluded.status
    `).run(studentId, subject, schoolDate(markedAt), markedAt.toISOString(), student.section_id,
      student.sectionTitle, student.name, student.email, status);
    return sendJson(response, 200, { ok: true, attendanceDate: schoolDate(markedAt) });
  }

  return sendJson(response, 404, { error: "API endpoint not found." });
}

const server = http.createServer((request, response) => {
  const pathname = new URL(request.url, "http://localhost").pathname;
  if (pathname.startsWith("/api/")) {
    void handleApi(request, response, pathname).catch((error) => {
      if (error instanceof HttpError) {
        sendJson(response, error.status, { error: error.message });
        return;
      }
      console.error("API request failed:", error);
      sendJson(response, 500, { error: "The server could not complete the request." });
    });
    return;
  }
  if (request.method !== "GET" && request.method !== "HEAD") {
    response.writeHead(405);
    response.end("Method Not Allowed");
    return;
  }

  let relativePath;
  try {
    relativePath = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  } catch {
    response.writeHead(400);
    response.end("Bad request");
    return;
  }
  const filePath = path.resolve(root, relativePath);

  if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
    response.writeHead(403);
    response.end("Forbidden");
    return;
  }
  if ((filePath === dataDirectory || filePath.startsWith(`${dataDirectory}${path.sep}`))
    && (dataDirectory === root || dataDirectory.startsWith(`${root}${path.sep}`))) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const entry = readCachedFile(filePath);
  if (!entry) {
    response.writeHead(404);
    response.end("Not found");
    return;
  }

  const extension = path.extname(filePath).toLowerCase();
  const isReloadableAsset = extension === ".html" || extension === ".css" || extension === ".js";
  const headers = {
    "Content-Type": mimeTypes[extension] || "application/octet-stream",
    "Cache-Control": isReloadableAsset ? "no-cache" : "public, max-age=86400, immutable",
    "ETag": entry.etag,
    "X-Content-Type-Options": "nosniff"
  };

  if (request.headers["if-none-match"] === entry.etag) {
    response.writeHead(304, headers);
    response.end();
    return;
  }

  const acceptsGzip = (request.headers["accept-encoding"] || "").includes("gzip");
  if (acceptsGzip) {
    headers["Content-Encoding"] = "gzip";
    headers["Vary"] = "Accept-Encoding";
  }

  response.writeHead(200, headers);
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  response.end(acceptsGzip ? zlib.gzipSync(entry.content) : entry.content);
});

void ensureDemoAccounts()
  .then(() => {
    server.listen(port, "0.0.0.0", () => {
      console.log(`Tap Link is running at http://localhost:${port}`);
      console.log(`SQLite database: ${databasePath}`);
      console.log("Demo accounts: demo.teacher@taplink.local / teacher and demo.student@taplink.local / student");
    });
  })
  .catch((error) => {
    console.error("Could not create demo accounts:", error);
    process.exitCode = 1;
  });
