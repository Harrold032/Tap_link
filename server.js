require("dotenv").config();

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { promisify } = require("util");
const { createClient } = require("@supabase/supabase-js");

const root = __dirname;
const sessionDurationMs = 30 * 24 * 60 * 60 * 1000;
const scrypt = promisify(crypto.scrypt);
const defaultGeofence = { latitude: 8.4860705, longitude: 124.656805, radiusMeters: 200 };

if (!process.env.SUPABASE_URL || !process.env.SUPABASE_SECRET_KEY) {
  throw new Error("SUPABASE_URL and SUPABASE_SECRET_KEY must be configured in the server environment.");
}

// This client is server-only. Never expose SUPABASE_SECRET_KEY in browser code.
const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SECRET_KEY, {
  auth: { autoRefreshToken: false, persistSession: false }
});

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

function sendJson(response, status, value, headers = {}) {
  response.statusCode = status;
  response.setHeader("Content-Type", "application/json; charset=utf-8");
  response.setHeader("Cache-Control", "no-store");
  response.setHeader("X-Content-Type-Options", "nosniff");
  for (const [name, valueHeader] of Object.entries(headers)) response.setHeader(name, valueHeader);
  response.end(JSON.stringify(value));
}

async function readJson(request) {
  if (request.body && typeof request.body === "object") return request.body;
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
      } else chunks.push(chunk);
    });
    request.on("end", () => {
      if (tooLarge) return reject(new HttpError(413, "Request body is too large."));
      try {
        const text = Buffer.concat(chunks).toString("utf8");
        resolve(text ? JSON.parse(text) : {});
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
  let parsed;
  try { parsed = new URL(origin); } catch { throw new HttpError(403, "Invalid request origin."); }
  const requestHost = request.headers["x-forwarded-host"] || request.headers.host;
  if (parsed.host !== requestHost) throw new HttpError(403, "Cross-origin requests are not allowed.");
}

function getCookie(request, name) {
  const cookies = request.headers.cookie || "";
  const value = cookies.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name}=`));
  if (!value) return "";
  try { return decodeURIComponent(value.slice(name.length + 1)); } catch { return ""; }
}

function schoolDate(date = new Date()) {
  const parts = new Intl.DateTimeFormat("en", {
    timeZone: "Asia/Manila", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(date);
  const part = (type) => parts.find((item) => item.type === type).value;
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

async function db(query, context) {
  const { data, error } = await query;
  if (error) {
    console.error("SUPABASE DATABASE ERROR:", {
  context,
  message: error.message,
  code: error.code,
  details: error.details,
  hint: error.hint
});
    if (error.code === "23505") throw new HttpError(409, "A record with those details already exists.");
    if (error.code === "23503") throw new HttpError(400, "This record is linked to another record that does not exist.");
    throw new HttpError(500, "The database could not complete the request.");
  }
  return data;
}

async function getSessionAccount(request) {
  const token = getCookie(request, "tap_link_session");
  if (!token) return null;
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const sessions = await db(
    supabase.from("sessions").select("account_id,expires_at").eq("token_hash", tokenHash).gt("expires_at", Date.now()).limit(1),
    "get session"
  );
  if (!sessions || sessions.length === 0) return null;
  const accounts = await db(
    supabase.from("accounts").select("id,username,email,first_name,middle_name,last_name,extension,name,role").eq("id", sessions[0].account_id).limit(1),
    "get session account"
  );
  if (!accounts || accounts.length === 0) return null;
  const account = accounts[0];
  const admins = await db(supabase.from("administrators").select("account_id").eq("account_id", account.id).limit(1), "check administrator role");
  return {
    id: account.id,
    username: account.username,
    email: account.email,
    firstName: account.first_name,
    middleName: account.middle_name,
    lastName: account.last_name,
    extension: account.extension,
    name: account.name,
    role: admins && admins.length ? "administrator" : account.role
  };
}

function publicAccount(account) {
  return {
    id: account.id, username: account.username, email: account.email,
    firstName: account.firstName, middleName: account.middleName,
    lastName: account.lastName, extension: account.extension,
    name: account.name, role: account.role
  };
}

async function setSession(request, account) {
  const token = crypto.randomBytes(32).toString("base64url");
  const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
  const expiresAt = Date.now() + sessionDurationMs;
  await db(supabase.from("sessions").insert({ token_hash: tokenHash, account_id: account.id, expires_at: expiresAt }), "create session");
  await db(supabase.from("sessions").delete().lte("expires_at", Date.now()), "clean expired sessions");
  const forwardedProto = request.headers["x-forwarded-proto"];
  const secure = forwardedProto === "https" || Boolean(request.socket && request.socket.encrypted);
  const cookie = `tap_link_session=${encodeURIComponent(token)}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${Math.floor(sessionDurationMs / 1000)}${secure ? "; Secure" : ""}`;
  return { "Set-Cookie": cookie };
}

async function clearSession(request) {
  const token = getCookie(request, "tap_link_session");
  if (token) {
    const tokenHash = crypto.createHash("sha256").update(token).digest("hex");
    await db(supabase.from("sessions").delete().eq("token_hash", tokenHash), "delete session");
  }
  return { "Set-Cookie": "tap_link_session=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0" };
}

async function createPasswordHash(password) {
  const salt = crypto.randomBytes(16);
  const derived = await scrypt(password, salt, 64);
  return `scrypt$${salt.toString("hex")}$${derived.toString("hex")}`;
}

async function verifyPassword(password, storedHash) {
  if (typeof storedHash !== "string") return false;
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

function createClassCode(reserved = new Set()) {
  const alphabet = "23456789ABCDEFGHJKLMNPQRSTUVWXYZ";
  let code;
  do { code = Array.from({ length: 8 }, () => alphabet[crypto.randomInt(alphabet.length)]).join(""); }
  while (reserved.has(code));
  return code;
}

async function loadAppData(account) {
  let sections = [];
  let linkedStudents = [];
  let sectionQuery = supabase.from("sections")
    .select("id,title,class_code,teacher_id,geofence_latitude,geofence_longitude,geofence_radius_meters")
    .order("id");
  if (account.role === "teacher") {
    sections = await db(sectionQuery.eq("teacher_id", account.id), "load teacher sections");
  } else if (account.role === "student") {
    linkedStudents = await db(supabase.from("students").select("id,section_id")
      .eq("email", account.email), "find student's class");
    const linkedSectionIds = [...new Set((linkedStudents || []).map((student) => student.section_id))];
    if (linkedSectionIds.length) {
      sections = await db(sectionQuery.in("id", linkedSectionIds).not("teacher_id", "is", null), "load student's sections");
    }
  } else if (account.role === "administrator") {
    sections = await db(sectionQuery, "load all sections");
  } else {
    throw new HttpError(403, "This account cannot view class data.");
  }

  const sectionIds = (sections || []).map((section) => section.id);
  const students = sectionIds.length
    ? await db(supabase.from("students").select("id,section_id,name,email").in("section_id", sectionIds).order("id"), "load section students")
    : [];
  let subjectQuery = supabase.from("subjects").select("name").order("name");
  if (account.role === "teacher") {
    subjectQuery = subjectQuery.eq("teacher_id", account.id);
  } else if (account.role === "student") {
    const teacherIds = [...new Set((sections || []).map((section) => section.teacher_id).filter(Boolean))];
    if (!teacherIds.length) subjectQuery = null;
    else subjectQuery = subjectQuery.in("teacher_id", teacherIds);
  }
  const subjects = subjectQuery
    ? await db(subjectQuery, "load visible subjects")
    : [];
  let attendanceQuery = supabase.from("attendance_records")
    .select("student_id,subject,status").eq("attendance_date", schoolDate());
  if (account.role !== "administrator" || sectionIds.length) {
    if (!sectionIds.length) attendanceQuery = null;
    else attendanceQuery = attendanceQuery.in("section_id", sectionIds);
  }
  if (account.role === "student") {
    const studentIds = (linkedStudents || []).map((student) => student.id);
    if (!studentIds.length) attendanceQuery = null;
    else attendanceQuery = attendanceQuery.in("student_id", studentIds);
  }
  const attendanceRows = attendanceQuery
    ? await db(attendanceQuery, "load today's attendance")
    : [];
  const studentsBySection = new Map();
  for (const student of students || []) {
    if (!studentsBySection.has(student.section_id)) studentsBySection.set(student.section_id, []);
    studentsBySection.get(student.section_id).push({ id: student.id, name: student.name, email: student.email || "" });
  }
  const outputSections = (sections || []).map((section) => ({
    id: section.id,
    title: section.title,
    classCode: section.class_code,
    geofence: {
      latitude: section.geofence_latitude,
      longitude: section.geofence_longitude,
      radiusMeters: section.geofence_radius_meters
    },
    students: studentsBySection.get(section.id) || []
  }));
  const attendance = {};
  for (const row of attendanceRows || []) attendance[`${row.student_id}:${row.subject}`] = row.status;
  return { sections: outputSections, subjects: (subjects || []).map((row) => row.name), attendance };
}

function validateAppData(value) {
  const body = requireObject(value);
  if (!Array.isArray(body.sections) || body.sections.length > 500) throw new HttpError(400, "Sections must be an array with no more than 500 entries.");
  if (!Array.isArray(body.subjects) || body.subjects.length > 500) throw new HttpError(400, "Subjects must be an array with no more than 500 entries.");
  if (!body.attendance || typeof body.attendance !== "object" || Array.isArray(body.attendance)) throw new HttpError(400, "Attendance must be an object.");

  const sectionIds = new Set();
  const studentIds = new Set();
  const studentEmails = new Set();
  const sections = [];
  const students = [];
  for (const sectionValue of body.sections) {
    const section = requireObject(sectionValue);
    const id = requiredText(section.id, "Section ID", 100);
    const title = requiredText(section.title, "Section name");
    const geofence = section.geofence && typeof section.geofence === "object" ? section.geofence : {};
    const hasLatitude = geofence.latitude !== null && geofence.latitude !== undefined;
    const hasLongitude = geofence.longitude !== null && geofence.longitude !== undefined;
    if (sectionIds.has(id) || !Array.isArray(section.students) || section.students.length > 5000) throw new HttpError(400, "Sections and their student lists must be valid and unique.");
    if (hasLatitude !== hasLongitude
      || (hasLatitude && (typeof geofence.latitude !== "number" || !Number.isFinite(geofence.latitude) || geofence.latitude < -90 || geofence.latitude > 90))
      || (hasLongitude && (typeof geofence.longitude !== "number" || !Number.isFinite(geofence.longitude) || geofence.longitude < -180 || geofence.longitude > 180))) {
      throw new HttpError(400, "Section location coordinates are invalid.");
    }
    const radiusMeters = geofence.radiusMeters === undefined ? 200 : geofence.radiusMeters;
    if (!Number.isInteger(radiusMeters) || radiusMeters < 25 || radiusMeters > 5000) throw new HttpError(400, "Section radius must be between 25 and 5000 meters.");
    sectionIds.add(id);
    sections.push({
      id, title,
      geofence_latitude: hasLatitude ? geofence.latitude : null,
      geofence_longitude: hasLongitude ? geofence.longitude : null,
      geofence_radius_meters: radiusMeters
    });
    for (const studentValue of section.students) {
      const student = requireObject(studentValue);
      const studentId = requiredText(student.id, "Student ID", 100);
      const name = requiredText(student.name, "Student name");
      const email = typeof student.email === "string" ? student.email.trim().toLowerCase() : "";
      if (studentIds.has(studentId)) throw new HttpError(400, "Student IDs must be unique.");
      if (email && !email.includes("@")) throw new HttpError(400, "Student email address is invalid.");
      if (email && studentEmails.has(email)) throw new HttpError(400, "Student email addresses must be unique.");
      studentIds.add(studentId);
      if (email) studentEmails.add(email);
      students.push({ id: studentId, section_id: id, name, email });
    }
  }
  const subjectNames = new Set();
  const subjects = body.subjects.map((value) => {
    const name = requiredText(value, "Subject name");
    const key = name.toLowerCase();
    if (subjectNames.has(key)) throw new HttpError(400, "Subject names must be unique.");
    subjectNames.add(key);
    return { name };
  });
  const attendance = [];
  for (const [key, status] of Object.entries(body.attendance)) {
    const separator = key.indexOf(":");
    const studentId = key.slice(0, separator);
    const subject = key.slice(separator + 1);
    if (separator <= 0 || !studentIds.has(studentId) || !subjectNames.has(subject.toLowerCase())) continue;
    if (status !== "present" && status !== "absent") continue;
    attendance.push({ student_id: studentId, subject, status });
  }
  return { sections, students, subjects, attendance };
}

async function saveAppData(data, account) {
  const currentSections = await db(supabase.from("sections").select("id,class_code,teacher_id")
    .eq("teacher_id", account.id), "read teacher sections");
  const requestedSectionIds = data.sections.map((row) => row.id);
  if (requestedSectionIds.length) {
    const requestedSections = await db(supabase.from("sections").select("id,teacher_id")
      .in("id", requestedSectionIds), "verify submitted section ownership");
    if ((requestedSections || []).some((section) => String(section.teacher_id) !== String(account.id))) {
      throw new HttpError(403, "You cannot modify a class owned by another account.");
    }
  }
  const requestedStudentIds = data.students.map((row) => row.id);
  if (requestedStudentIds.length) {
    const existingStudents = await db(supabase.from("students").select("id,section_id")
      .in("id", requestedStudentIds), "verify submitted student ownership");
    const existingSectionIds = [...new Set((existingStudents || []).map((student) => student.section_id))];
    if (existingSectionIds.length) {
      const existingSections = await db(supabase.from("sections").select("id,teacher_id")
        .in("id", existingSectionIds), "verify existing student class ownership");
      const ownerBySection = new Map((existingSections || []).map((section) => [section.id, section.teacher_id]));
      if ((existingStudents || []).some((student) =>
        String(ownerBySection.get(student.section_id)) !== String(account.id)
      )) {
        throw new HttpError(403, "You cannot modify a student in another teacher's class.");
      }
    }
  }
  const existingCodes = new Map((currentSections || []).map((row) => [row.id, row.class_code]));
  const allCodes = await db(supabase.from("sections").select("class_code"), "read reserved class codes");
  const reserved = new Set((allCodes || []).map((row) => row.class_code).filter(Boolean));
  const sectionRows = data.sections.map((row) => {
    const code = existingCodes.get(row.id) || createClassCode(reserved);
    reserved.add(code);
    return { ...row, teacher_id: account.id, class_code: code };
  });

  if (sectionRows.length) await db(supabase.from("sections").upsert(sectionRows, { onConflict: "id" }), "save sections");
  if (data.students.length) await db(supabase.from("students").upsert(data.students, { onConflict: "id" }), "save students");

  const teacherSubjects = data.subjects.map((name) => ({ name, teacher_id: account.id }));
  if (teacherSubjects.length) {
    await db(supabase.from("subjects").upsert(teacherSubjects, { onConflict: "teacher_id,name" }), "save teacher subjects");
  }

  const desiredSectionIds = sectionRows.map((row) => row.id);
  const oldSectionIds = (currentSections || []).map((row) => row.id);
  const desiredStudentIds = new Set(data.students.map((row) => row.id));
  if (oldSectionIds.length) {
    const oldStudents = await db(supabase.from("students").select("id")
      .in("section_id", oldSectionIds), "list students for teacher cleanup");
    const removeStudentIds = (oldStudents || []).map((row) => row.id).filter((id) => !desiredStudentIds.has(id));
    if (removeStudentIds.length) {
      await db(supabase.from("students").delete().in("id", removeStudentIds), "remove teacher's deleted students");
    }
  }
  const removeSectionIds = oldSectionIds.filter((id) => !desiredSectionIds.includes(id));
  if (removeSectionIds.length) {
    await db(supabase.from("sections").delete().eq("teacher_id", account.id).in("id", removeSectionIds), "remove teacher's deleted sections");
  }

  const currentSubjects = await db(supabase.from("subjects").select("name")
    .eq("teacher_id", account.id), "list teacher subjects for cleanup");
  const desiredSubjects = new Set(data.subjects);
  const removeSubjects = (currentSubjects || []).map((row) => row.name).filter((name) => !desiredSubjects.has(name));
  if (removeSubjects.length) {
    await db(supabase.from("subjects").delete().eq("teacher_id", account.id).in("name", removeSubjects), "remove teacher's deleted subjects");
  }
  return Object.fromEntries(sectionRows.map((row) => [row.id, row.class_code]));
}

async function migrateLegacyData(value, account) {
  const body = requireObject(value);
  const existing = await db(supabase.from("app_migrations").select("name").eq("name", "browser-local-storage").limit(1), "check browser migration");
  if (existing && existing.length) return false;
  const accounts = body.accounts && typeof body.accounts === "object" && !Array.isArray(body.accounts) ? Object.values(body.accounts) : [];
  for (const item of accounts) {
    const account = requireObject(item);
    const username = requiredText(account.username || account.email, "Username", 254).toLowerCase();
    const email = requiredText(account.email || account.username, "Email", 254).toLowerCase();
    const firstName = requiredText(account.firstName || account.name, "First name");
    const lastName = typeof account.lastName === "string" ? account.lastName.trim() : firstName;
    const name = requiredText(account.name || `${firstName} ${lastName}`, "Name");
    const role = account.role === "teacher" ? "teacher" : account.role === "student" ? "student" : null;
    const legacyHash = typeof account.passwordHash === "string" && /^[a-f\d]{64}$/i.test(account.passwordHash)
      ? `legacy-sha256$${account.passwordHash.toLowerCase()}` : null;
    if (!role || !legacyHash || !email.includes("@")) continue;
    await db(supabase.from("accounts").upsert({
      username, email, first_name: firstName,
      middle_name: typeof account.middleName === "string" ? account.middleName.trim() : "",
      last_name: lastName, extension: typeof account.extension === "string" ? account.extension.trim() : "",
      name, role, password_hash: legacyHash
    }, { onConflict: "username", ignoreDuplicates: true }), "import legacy browser account");
  }
  if (Array.isArray(body.sections) && Array.isArray(body.subjects)) {
    const normalizedSections = body.sections.map((section) => ({
      ...section, geofence: section.geofence || defaultGeofence,
      students: Array.isArray(section.students) ? section.students : []
    }));
    const validated = validateAppData({
      sections: normalizedSections, subjects: body.subjects,
      attendance: body.attendance && typeof body.attendance === "object" ? body.attendance : {}
    });
    await saveAppData(validated, account);
  }
  await db(supabase.from("app_migrations").insert({ name: "browser-local-storage" }), "record browser migration");
  return true;
}

async function handleApi(request, response) {
  const url = new URL(request.url, `https://${request.headers.host || "localhost"}`);
  const pathname = url.pathname;
  const method = request.method || "GET";

  if (method === "GET" && pathname === "/api/health") return sendJson(response, 200, { ok: true });
  if (method === "GET" && pathname === "/api/me") {
    const account = await getSessionAccount(request);
    if (!account) return sendJson(response, 401, { error: "Sign in to continue." });
    return sendJson(response, 200, { account: publicAccount(account) });
  }
  if (method === "POST" || method === "PUT" || method === "DELETE") checkSameOrigin(request);

  if (method === "POST" && pathname === "/api/migrate") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "administrator") throw new HttpError(403, "Administrator access is required.");
    const migrated = await migrateLegacyData(await readJson(request), account);
    return sendJson(response, 200, { migrated });
  }

  if (method === "POST" && pathname === "/api/register") {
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
    const rows = await db(supabase.from("accounts").insert({
      username: email, email, first_name: firstName, middle_name: middleName,
      last_name: lastName, extension, name, role, password_hash: passwordHash
    }).select("id,username,email,first_name,middle_name,last_name,extension,name,role"), "register account");
    const row = rows[0];
    const account = {
      id: row.id, username: row.username, email: row.email, firstName: row.first_name,
      middleName: row.middle_name, lastName: row.last_name, extension: row.extension,
      name: row.name, role: row.role
    };
    const headers = await setSession(request, account);
    return sendJson(response, 201, { account: publicAccount(account) }, headers);
  }

  if (method === "POST" && pathname === "/api/login") {
    const body = requireObject(await readJson(request));
    const username = requiredText(body.username, "Username", 254).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    const rows = await db(supabase.from("accounts")
      .select("id,username,email,first_name,middle_name,last_name,extension,name,role,password_hash")
      .eq("username", username).limit(1), "find login account");
    const row = rows && rows[0];
    if (!row || !(await verifyPassword(password, row.password_hash))) throw new HttpError(401, "Incorrect username or password.");
    if (row.password_hash.startsWith("legacy-sha256$")) {
      const passwordHash = await createPasswordHash(password);
      await db(supabase.from("accounts").update({ password_hash: passwordHash }).eq("id", row.id), "upgrade password hash");
    }
    const admins = await db(supabase.from("administrators").select("account_id").eq("account_id", row.id).limit(1), "check login role");
    const account = {
      id: row.id, username: row.username, email: row.email, firstName: row.first_name,
      middleName: row.middle_name, lastName: row.last_name, extension: row.extension,
      name: row.name, role: admins && admins.length ? "administrator" : row.role
    };
    const headers = await setSession(request, account);
    return sendJson(response, 200, { account: publicAccount(account) }, headers);
  }

  if (method === "POST" && pathname === "/api/recover") {
    const body = requireObject(await readJson(request));
    const username = requiredText(body.username, "Username", 254).toLowerCase();
    const email = requiredText(body.email, "Email", 254).toLowerCase();
    const password = typeof body.password === "string" ? body.password : "";
    if (password.length < 6 || password.length > 200) throw new HttpError(400, "Password must be at least 6 characters.");
    const rows = await db(supabase.from("accounts").select("id").eq("username", username).eq("email", email).limit(1), "verify password recovery");
    if (!rows || !rows.length) throw new HttpError(404, "We couldn’t verify that username and email.");
    const passwordHash = await createPasswordHash(password);
    await db(supabase.from("accounts").update({ password_hash: passwordHash }).eq("id", rows[0].id), "reset password");
    return sendJson(response, 200, { message: "Password updated. Return to sign in with your new password." });
  }

  if (method === "POST" && pathname === "/api/logout") {
    const headers = await clearSession(request);
    return sendJson(response, 200, { ok: true }, headers);
  }

  if (method === "POST" && pathname === "/api/join-class") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to join a class.");
    if (account.role !== "student") throw new HttpError(403, "Only student accounts can join a class.");
    const body = requireObject(await readJson(request));
    const code = requiredText(body.code, "Class code", 20).replace(/\s+/g, "").toUpperCase();
    if (!/^[A-Z0-9]{8}$/.test(code)) throw new HttpError(400, "Enter a valid 8-character class code.");
    const sections = await db(supabase.from("sections").select("id,title,teacher_id")
      .eq("class_code", code).not("teacher_id", "is", null).limit(1), "find class code");
    if (!sections || !sections.length) throw new HttpError(404, "That class code was not found. Check it with your teacher.");
    const section = sections[0];
    const existingStudents = await db(supabase.from("students").select("id,section_id,name,email")
      .eq("email", account.email).neq("email", ""), "check existing class membership");
    const existingSectionIds = [...new Set((existingStudents || []).map((student) => student.section_id))];
    let currentSectionIds = new Set();
    if (existingSectionIds.length) {
      const currentSections = await db(supabase.from("sections").select("id")
        .in("id", existingSectionIds).not("teacher_id", "is", null), "find student's existing classes");
      currentSectionIds = new Set((currentSections || []).map((item) => item.id));
    }
    const existing = (existingStudents || []).find((student) => currentSectionIds.has(student.section_id));
    if (existing) {
      if (existing.section_id !== section.id) {
        const oldSection = await db(supabase.from("sections").select("title").eq("id", existing.section_id).limit(1), "get existing section");
        throw new HttpError(409, `This account is already linked to ${(oldSection[0] && oldSection[0].title) || "another class"}.`);
      }
      return sendJson(response, 200, { section: { id: section.id, title: section.title }, alreadyJoined: true });
    }
    const legacyStudent = (existingStudents || []).find((student) => !currentSectionIds.has(student.section_id));
    if (legacyStudent) {
      await db(supabase.from("students").update({
        section_id: section.id,
        name: account.name,
        email: account.email
      }).eq("id", legacyStudent.id), "move student from an unassigned legacy class");
      return sendJson(response, 201, { section: { id: section.id, title: section.title }, alreadyJoined: false });
    }
    await db(supabase.from("students").insert({ id: crypto.randomUUID(), section_id: section.id, name: account.name, email: account.email }), "join class");
    return sendJson(response, 201, { section: { id: section.id, title: section.title }, alreadyJoined: false });
  }

  if (method === "POST" && pathname === "/api/remove-student") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to manage the roster.");
    if (account.role !== "teacher" && account.role !== "administrator") {
      throw new HttpError(403, "Only teachers and administrators can manage the roster.");
    }
    const body = requireObject(await readJson(request));
    const studentId = requiredText(body.studentId, "Student ID", 100);
    const studentRows = await db(supabase.from("students").select("section_id")
      .eq("id", studentId).limit(1), "find roster student");
    if (!studentRows || !studentRows.length) throw new HttpError(404, "Student was not found in the roster.");
    if (account.role === "teacher") {
      const sections = await db(supabase.from("sections").select("id")
        .eq("id", studentRows[0].section_id).eq("teacher_id", account.id).limit(1), "verify roster ownership");
      if (!sections || !sections.length) throw new HttpError(404, "Student was not found in your roster.");
    }
    const rows = await db(supabase.from("students").delete().eq("id", studentId).select("id"), "remove student");
    if (!rows || !rows.length) throw new HttpError(404, "Student was not found in the roster.");
    return sendJson(response, 200, { ok: true });
  }

  if (method === "GET" && pathname === "/api/admin/accounts") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "administrator") throw new HttpError(403, "Administrator access is required.");
    const accounts = await db(supabase.from("accounts").select("id,name,email,role").order("name").order("email"), "list administrator accounts");
    const admins = await db(supabase.from("administrators").select("account_id"), "list administrators");
    const adminIds = new Set((admins || []).map((row) => String(row.account_id)));
    return sendJson(response, 200, {
      accounts: (accounts || []).map((row) => ({ id: row.id, name: row.name, email: row.email, role: adminIds.has(String(row.id)) ? "administrator" : row.role }))
    });
  }

  const accountDeleteMatch = pathname.match(/^\/api\/admin\/accounts\/([^/]+)$/);
  if (method === "DELETE" && accountDeleteMatch) {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "administrator") throw new HttpError(403, "Administrator access is required.");
    let targetAccountId;
    try { targetAccountId = decodeURIComponent(accountDeleteMatch[1]); }
    catch { throw new HttpError(400, "Account ID is invalid."); }
    if (!/^\d+$/.test(targetAccountId)) throw new HttpError(400, "Account ID is invalid.");
    const result = await db(supabase.rpc("admin_delete_account", {
      p_actor_account_id: account.id,
      p_target_account_id: targetAccountId
    }), "delete administrator-managed account");
    if (result === "not_admin") throw new HttpError(403, "Administrator access is required.");
    if (result === "cannot_delete_self") throw new HttpError(409, "You cannot delete your own account.");
    if (result === "last_admin") throw new HttpError(409, "The last administrator account cannot be deleted.");
    if (result === "not_found") throw new HttpError(404, "Account was not found.");
    if (result !== "deleted") throw new HttpError(500, "The account could not be deleted.");
    return sendJson(response, 200, { ok: true });
  }

  if (method === "GET" && pathname === "/api/data") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    const data = await loadAppData(account);
    if (account.role === "student") {
      const studentIds = new Set();
      data.sections = data.sections.map((section) => {
        const accountStudents = section.students.filter((student) =>
          student.email.toLowerCase() === account.email.toLowerCase()
        );
        const isAccountSection = accountStudents.length > 0;
        return {
          ...section,
          classCode: undefined,
          geofence: isAccountSection ? section.geofence : { latitude: null, longitude: null, radiusMeters: section.geofence.radiusMeters },
          students: accountStudents.map((student) => {
            studentIds.add(student.id);
            return student;
          })
        };
      });
      data.attendance = Object.fromEntries(Object.entries(data.attendance).filter(([key]) => studentIds.has(key.slice(0, key.indexOf(":")))));
    }
    return sendJson(response, 200, data);
  }

  if (method === "PUT" && pathname === "/api/data") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "teacher") throw new HttpError(403, "Only teachers can manage sections and subjects.");
    const data = validateAppData(await readJson(request));
    if (!data.sections.length && data.subjects.length) {
      throw new HttpError(400, "Create a class before adding subjects.");
    }
    const sectionIds = new Set(data.sections.map((row) => row.id));
    const existingStudents = sectionIds.size
      ? await db(supabase.from("students").select("id,section_id,name,email")
        .in("section_id", [...sectionIds]), "preserve linked student roster")
      : [];
    const existingEmails = [...new Set((existingStudents || []).map((row) => (row.email || "").toLowerCase()).filter(Boolean))];
    const accounts = existingEmails.length
      ? await db(supabase.from("accounts").select("email,role").eq("role", "student")
        .in("email", existingEmails), "load registered students")
      : [];
    const rosterEmails = new Set(data.students.map((row) => row.email.toLowerCase()).filter(Boolean));
    const studentIds = new Set(data.students.map((row) => row.id));
    for (const student of existingStudents || []) {
      const email = (student.email || "").toLowerCase();
      const linked = (accounts || []).some((item) => item.email.toLowerCase() === email);
      if (linked && sectionIds.has(student.section_id) && !studentIds.has(student.id) && !rosterEmails.has(email)) {
        data.students.push(student);
        studentIds.add(student.id);
        rosterEmails.add(email);
      }
    }
    const classCodes = await saveAppData(data, account);
    return sendJson(response, 200, { ok: true, classCodes });
  }

  if (method === "POST" && pathname === "/api/geofence") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "teacher" && account.role !== "administrator") {
      throw new HttpError(403, "Only teachers and administrators can set section locations.");
    }
    const body = requireObject(await readJson(request));
    const sectionId = requiredText(body.sectionId, "Section ID", 100);
    const latitude = body.latitude;
    const longitude = body.longitude;
    const radiusMeters = body.radiusMeters;
    if (typeof latitude !== "number" || !Number.isFinite(latitude) || latitude < -90 || latitude > 90
      || typeof longitude !== "number" || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) throw new HttpError(400, "Choose a valid point on the map.");
    if (!Number.isInteger(radiusMeters) || radiusMeters < 25 || radiusMeters > 5000) throw new HttpError(400, "Radius must be between 25 and 5000 meters.");
    let updateQuery = supabase.from("sections").update({
      geofence_latitude: latitude,
      geofence_longitude: longitude,
      geofence_radius_meters: radiusMeters
    }).eq("id", sectionId);
    if (account.role === "teacher") updateQuery = updateQuery.eq("teacher_id", account.id);
    const rows = await db(updateQuery.select("id"), "update geofence");
    if (!rows || !rows.length) throw new HttpError(404, "Section was not found.");
    return sendJson(response, 200, { geofence: { latitude, longitude, radiusMeters } });
  }

  if (method === "GET" && pathname === "/api/attendance") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (account.role !== "teacher" && account.role !== "administrator") {
      throw new HttpError(403, "Only teachers and administrators can view attendance sheets.");
    }
    const sectionId = requiredText(url.searchParams.get("sectionId"), "Section ID", 100);
    const subject = requiredText(url.searchParams.get("subject"), "Subject");
    let sectionQuery = supabase.from("sections").select("id,teacher_id").eq("id", sectionId).limit(1);
    if (account.role === "teacher") sectionQuery = sectionQuery.eq("teacher_id", account.id);
    const sections = await db(sectionQuery, "verify attendance section ownership");
    if (!sections || !sections.length) throw new HttpError(404, "Section was not found.");
    let subjectQuery = supabase.from("subjects").select("name").eq("name", subject).limit(1);
    if (sections[0].teacher_id === null) subjectQuery = subjectQuery.is("teacher_id", null);
    else subjectQuery = subjectQuery.eq("teacher_id", sections[0].teacher_id);
    const subjects = await db(subjectQuery, "verify attendance subject ownership");
    if (!subjects || !subjects.length) throw new HttpError(404, "Subject was not found in this class.");
    const records = await db(supabase.from("attendance_records")
      .select("attendance_date,marked_at,section_title,subject,student_id,student_name,student_email,account_id,latitude,longitude,status")
      .eq("section_id", sectionId).eq("subject", subject)
      .order("attendance_date", { ascending: false }).order("marked_at", { ascending: false }).order("student_name"), "load attendance history");
    const studentIds = [...new Set((records || []).map((row) => row.student_id))];
    const students = studentIds.length ? await db(supabase.from("students").select("id,email").in("id", studentIds), "load attendance student emails") : [];
    const emailById = new Map((students || []).map((row) => [row.id, row.email]));
    return sendJson(response, 200, {
      records: (records || []).map((row) => ({
        date: row.attendance_date, markedAt: row.marked_at, section: row.section_title,
        subject: row.subject, studentName: row.student_name,
        email: row.student_email || emailById.get(row.student_id) || "", status: row.status,
        accountId: row.account_id, latitude: row.latitude, longitude: row.longitude
      }))
    });
  }

  if (method === "POST" && pathname === "/api/attendance") {
    const account = await getSessionAccount(request);
    if (!account) throw new HttpError(401, "Sign in to continue.");
    if (!["teacher", "student", "administrator"].includes(account.role)) {
      throw new HttpError(403, "This account cannot manage attendance.");
    }
    const body = requireObject(await readJson(request));
    const studentId = requiredText(body.studentId, "Student ID", 100);
    const subject = requiredText(body.subject, "Subject");
    const status = body.status;
    if (status !== "present" && status !== "absent") throw new HttpError(400, "Attendance status is invalid.");
    if (account.role === "student" && status !== "present") throw new HttpError(403, "Students can only mark attendance as present.");
    if (account.role === "student" && body.coordinates === undefined) {
      throw new HttpError(400, "Location is required to mark attendance.");
    }
    const studentRows = await db(supabase.from("students").select("id,name,email,section_id").eq("id", studentId).limit(1), "find attendance student");
    if (!studentRows || !studentRows.length) throw new HttpError(404, "Student was not found.");
    const student = studentRows[0];
    let sectionQuery = supabase.from("sections").select("id,title,teacher_id,geofence_latitude,geofence_longitude,geofence_radius_meters")
      .eq("id", student.section_id).limit(1);
    if (account.role === "teacher") sectionQuery = sectionQuery.eq("teacher_id", account.id);
    const sectionRows = await db(sectionQuery, "load attendance section");
    if (!sectionRows || !sectionRows.length) throw new HttpError(404, "Student's section was not found.");
    const section = sectionRows[0];
    if (account.role === "student") {
      if ((student.email || "").toLowerCase() !== account.email.toLowerCase()) {
        throw new HttpError(403, "Ask your teacher to add this account’s email to the class roster.");
      }
      if (!section.teacher_id) throw new HttpError(404, "Student's class was not found.");
    }
    let subjectQuery = supabase.from("subjects").select("name").eq("name", subject).limit(1);
    if (section.teacher_id === null) subjectQuery = subjectQuery.is("teacher_id", null);
    else subjectQuery = subjectQuery.eq("teacher_id", section.teacher_id);
    const subjectRows = await db(subjectQuery, "verify attendance subject ownership");
    if (!subjectRows || !subjectRows.length) throw new HttpError(404, "Subject was not found in this class.");
    let coordinates = null;
    if (body.coordinates !== undefined) {
      const requestCoordinates = requireObject(body.coordinates);
      if (typeof requestCoordinates.latitude !== "number" || !Number.isFinite(requestCoordinates.latitude) || requestCoordinates.latitude < -90 || requestCoordinates.latitude > 90
        || typeof requestCoordinates.longitude !== "number" || !Number.isFinite(requestCoordinates.longitude) || requestCoordinates.longitude < -180 || requestCoordinates.longitude > 180) throw new HttpError(400, "Current location coordinates are invalid.");
      coordinates = { latitude: requestCoordinates.latitude, longitude: requestCoordinates.longitude };
      if ((section.geofence_latitude === null) !== (section.geofence_longitude === null)) {
        throw new HttpError(409, "This class has an incomplete check-in location.");
      }
      if (section.geofence_latitude !== null) {
        const distance = distanceInMeters(coordinates.latitude, coordinates.longitude, section.geofence_latitude, section.geofence_longitude);
        if (distance > section.geofence_radius_meters) throw new HttpError(403, "You are outside this section’s automatic check-in radius.");
      }
    }
    const markedAt = new Date();
    const previousRows = await db(supabase.from("attendance_records")
      .select("account_id,latitude,longitude")
      .eq("student_id", student.id).eq("subject", subject)
      .eq("attendance_date", schoolDate(markedAt)).limit(1), "load existing attendance details");
    const previous = previousRows && previousRows[0];
    const savedCoordinates = coordinates || (
      previous && Number.isFinite(previous.latitude) && Number.isFinite(previous.longitude)
        ? { latitude: previous.latitude, longitude: previous.longitude }
        : null
    );
    await db(supabase.from("attendance_records").upsert({
      student_id: student.id, subject, attendance_date: schoolDate(markedAt), marked_at: markedAt.toISOString(),
      section_id: student.section_id, section_title: section.title,
      student_name: student.name, student_email: student.email || "", status,
      account_id: account.role === "student" ? account.id : previous ? previous.account_id : null,
      latitude: savedCoordinates ? savedCoordinates.latitude : null,
      longitude: savedCoordinates ? savedCoordinates.longitude : null
    }, { onConflict: "student_id,subject,attendance_date" }), "save attendance");
    return sendJson(response, 200, {
      ok: true, attendanceDate: schoolDate(markedAt), markedAt: markedAt.toISOString()
    });
  }

  return sendJson(response, 404, { error: "API endpoint not found." });
}

async function handler(request, response) {
  try {
    await handleApi(request, response);
  } catch (error) {
    if (response.writableEnded) return;
    if (error instanceof HttpError) return sendJson(response, error.status, { error: error.message });
    console.error("API request failed:", error);
    return sendJson(response, 500, { error: "The server could not complete the request." });
  }
}

module.exports = handler;

// Local development: `npm start` serves the static site and the same API routes.
if (require.main === module) {
  const port = Number(process.env.PORT) || 3000;
  const mimeTypes = {
    ".html": "text/html; charset=utf-8", ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8", ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg", ".ico": "image/x-icon"
  };
  const cache = new Map();
  const localServer = http.createServer((request, response) => {
    const pathname = new URL(request.url, `http://${request.headers.host || "localhost"}`).pathname;
    if (pathname.startsWith("/api/")) return void handler(request, response);
    if (request.method !== "GET" && request.method !== "HEAD") {
      response.writeHead(405); response.end("Method Not Allowed"); return;
    }
    let relative;
    try { relative = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, ""); }
    catch { response.writeHead(400); response.end("Bad request"); return; }
    const filePath = path.resolve(root, relative);
    if (filePath !== root && !filePath.startsWith(`${root}${path.sep}`)) {
      response.writeHead(403); response.end("Forbidden"); return;
    }
    const stat = fs.existsSync(filePath) ? fs.statSync(filePath) : null;
    if (!stat || !stat.isFile()) { response.writeHead(404); response.end("Not found"); return; }
    let entry = cache.get(filePath);
    if (!entry) {
      const content = fs.readFileSync(filePath);
      entry = { content, etag: `"${crypto.createHash("sha1").update(content).digest("base64url")}"` };
      cache.set(filePath, entry);
    }
    const extension = path.extname(filePath).toLowerCase();
    const headers = {
      "Content-Type": mimeTypes[extension] || "application/octet-stream",
      "Cache-Control": [".html", ".css", ".js"].includes(extension) ? "no-cache" : "public, max-age=86400, immutable",
      ETag: entry.etag,
      "X-Content-Type-Options": "nosniff"
    };
    if (request.headers["if-none-match"] === entry.etag) { response.writeHead(304, headers); response.end(); return; }
    response.writeHead(200, headers);
    if (request.method === "HEAD") return response.end();
    response.end(entry.content);
  });
  localServer.listen(port, "0.0.0.0", () => console.log(`Tap Link is running at http://localhost:${port}`));
}
