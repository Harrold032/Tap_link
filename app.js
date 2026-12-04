const SECTIONS = [
  { id: "10-A", title: "Grade 10 · Section A", students: [
    { id: "ava-patel", name: "Ava Patel" },
    { id: "noah-kim", name: "Noah Kim" },
    { id: "mia-chen", name: "Mia Chen" }
  ] },
  { id: "10-B", title: "Grade 10 · Section B", students: [
    { id: "leo-garcia", name: "Leo Garcia" },
    { id: "emma-wilson", name: "Emma Wilson" },
    { id: "oliver-jones", name: "Oliver Jones" }
  ] }
];
const GEOFENCE = {
  latitude: 8.4860705,
  longitude: 124.656805,
  radiusMeters: 200
};

const SUBJECTS_KEY = "tap-link-subjects";
const SECTIONS_KEY = "tap-link-sections";
const ACCOUNTS_KEY = "tap-link-accounts";
const DEFAULT_SUBJECTS = ["Mathematics", "English", "Science"];

const state = {
  accountId: null,
  role: null,
  name: "",
  email: "",
  authMode: "signin",
  administratorAccounts: [],
  subjects: [...DEFAULT_SUBJECTS],
  sections: SECTIONS.map((section) => ({
    ...section,
    students: section.students.map((student) => ({ ...student }))
  })),
  sectionId: null,
  subject: null,
  attendance: {},
  attendanceRecords: [],
  editingStudentId: null,
  editingSectionId: null,
  sectionMenuId: null
};

const databaseError = document.querySelector("#database-error");
let dataSaveQueue = Promise.resolve();
let migrationPromise;
let geofenceMap;
let geofenceMarker;
let geofenceCircle;
let geofenceMapSectionId;
let draftGeofence;
let geofenceMapHidden = false;

async function apiRequest(url, options = {}) {
  const headers = { Accept: "application/json", ...options.headers };
  if (options.body) headers["Content-Type"] = "application/json";
  const response = await fetch(url, { ...options, headers });
  const responseText = await response.text();
  let result;
  try {
    result = responseText ? JSON.parse(responseText) : {};
  } catch {
    const message = response.status === 403 || response.status === 405
      ? "The current host blocked the database request. Start Tap Link with npm start and open the URL served by that Node server, not a static preview."
      : `The server returned an unexpected response (HTTP ${response.status}).`;
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  if (!response.ok) {
    const message =
      typeof result.error === "string"
        ? result.error
        : result.error?.message ||
          JSON.stringify(result.error) ||
          "The request could not be completed.";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return result;
}

function showDatabaseError(message = "") {
  databaseError.textContent = message;
  databaseError.hidden = !message;
}

function readLegacyValue(key) {
  const raw = localStorage.getItem(key);
  if (raw === null) return undefined;
  try {
    return JSON.parse(raw);
  } catch {
    throw new Error(`Saved browser data for ${key} could not be read.`);
  }
}

async function migrateLegacyData() {
  let accounts;
  let sections;
  let subjects;
  try {
    accounts = readLegacyValue(ACCOUNTS_KEY);
    sections = readLegacyValue(SECTIONS_KEY);
    subjects = readLegacyValue(SUBJECTS_KEY);
  } catch (error) {
    showDatabaseError(`Could not import old browser data: ${error.message}`);
    return;
  }
  if (accounts === undefined && sections === undefined && subjects === undefined) return;

  const result = await apiRequest("/api/migrate", {
    method: "POST",
    body: JSON.stringify({
      accounts: accounts && typeof accounts === "object" ? accounts : {},
      sections: Array.isArray(sections) ? sections : SECTIONS,
      subjects: Array.isArray(subjects) ? subjects : DEFAULT_SUBJECTS,
      attendance: {}
    })
  });
  if (result.migrated) {
    try {
      localStorage.removeItem(ACCOUNTS_KEY);
      localStorage.removeItem(SECTIONS_KEY);
      localStorage.removeItem(SUBJECTS_KEY);
    } catch (error) {
      showDatabaseError(`Legacy data was imported, but browser copies could not be removed: ${error.message}`);
    }
  }
}

function ensureLegacyMigration() {
  if (!migrationPromise) migrationPromise = migrateLegacyData();
  return migrationPromise;
}

async function loadAppData() {
  const data = await apiRequest("/api/data");
  state.sections = data.sections;
  state.subjects = data.subjects;
  state.attendance = data.attendance;
  state.sectionId = null;
  state.subject = state.subjects[0] || null;
}

async function enterAccount(account) {
  state.accountId = account.id;
  state.role = account.role;
  state.name = account.name;
  state.email = account.email;
  accountLabel.textContent = `${state.name} · ${state.role}`;
  accountBar.hidden = false;
  showDatabaseError();
  if (state.role === "administrator") {
    showView(state.role);
    await refreshAdministratorAccounts();
    return;
  }
  await loadAppData();
  showView(state.role);
  if (state.role === "teacher") renderTeacher();
  else if (state.role === "student") renderStudent();
}

async function initializeApp() {
  try {
    const result = await apiRequest("/api/me");
    await enterAccount(result.account);
  } catch (error) {
    if (error.status !== 401) throw error;
  }
}

function setAuthError(message = "") {
  const error = document.querySelector("#auth-error");
  error.textContent = message;
  error.hidden = !message;
}

function setAuthMode(mode) {
  state.authMode = mode;
  document.querySelector("#recovery-form").hidden = true;
  document.querySelector("#login-form").hidden = false;
  document.querySelector(".auth-tabs").hidden = false;
  const creating = mode === "create";
  const username = document.querySelector("#username");
  const createFields = document.querySelector("#create-fields");
  username.hidden = creating;
  username.disabled = creating;
  username.required = !creating;
  document.querySelector("#username-label").hidden = creating;
  createFields.hidden = !creating;
  createFields.querySelectorAll("input").forEach((input) => {
    input.disabled = !creating;
  });
  document.querySelector("#first-name").required = creating;
  document.querySelector("#last-name").required = creating;
  document.querySelector("#email").required = creating;
  document.querySelector("#sign-in-tab").classList.toggle("is-active", !creating);
  document.querySelector("#create-account-tab").classList.toggle("is-active", creating);
  document.querySelector("#sign-in-tab").setAttribute("aria-selected", String(!creating));
  document.querySelector("#create-account-tab").setAttribute("aria-selected", String(creating));
  document.querySelector("#auth-title").textContent = creating ? "Create your account" : "Sign in to continue";
  document.querySelector("#auth-description").textContent = creating
    ? "Enter your details, choose a role, and set a password."
    : "Sign in with your email address and password.";
  document.querySelector("#password").autocomplete = creating ? "new-password" : "current-password";
  document.querySelector("#confirm-password").hidden = !creating;
  document.querySelector("#confirm-password-label").hidden = !creating;
  document.querySelector("#confirm-password").disabled = !creating;
  document.querySelector("#confirm-password").required = creating;
  document.querySelector("#forgot-password-button").hidden = creating;
  document.querySelector("#auth-submit").firstChild.textContent = creating ? "Create account " : "Sign in ";
  setAuthError();
}

document.querySelector("#sign-in-tab").addEventListener("click", () => setAuthMode("signin"));
document.querySelector("#create-account-tab").addEventListener("click", () => setAuthMode("create"));
document.querySelector("#forgot-password-button").addEventListener("click", () => {
  const username = document.querySelector("#username").value.trim();
  document.querySelector("#recovery-username").value = username;
  document.querySelector("#recovery-email").value = username.includes("@") ? username : "";
  document.querySelector("#login-form").hidden = true;
  document.querySelector(".auth-tabs").hidden = true;
  document.querySelector("#recovery-form").hidden = false;
  document.querySelector("#auth-title").textContent = "Reset your password";
  document.querySelector("#auth-description").textContent = "Verify your account details and choose a new password.";
  document.querySelector("#recovery-message").hidden = true;
  document.querySelector("#recovery-username").focus();
});
document.querySelector("#back-to-signin-button").addEventListener("click", () => setAuthMode("signin"));
setAuthMode("signin");

const views = {
  login: document.querySelector("#login-view"),
  teacher: document.querySelector("#teacher-view"),
  student: document.querySelector("#student-view"),
  administrator: document.querySelector("#administrator-view")
};
const accountBar = document.querySelector("#account-bar");
const accountLabel = document.querySelector("#account-label");
const sectionList = document.querySelector("#section-list");
const rosterPanel = document.querySelector("#roster-panel");
const rosterTitle = document.querySelector("#roster-title");
const teacherSubject = document.querySelector("#teacher-subject");
const studentRoster = document.querySelector("#student-roster");
const subjectList = document.querySelector("#subject-list");
const checkinPanel = document.querySelector("#checkin-panel");
const locationStatus = document.querySelector("#location-status");
const attendanceHistoryBody = document.querySelector("#attendance-history-body");
const attendanceHistoryTable = document.querySelector("#attendance-history-table");
const attendanceHistoryEmpty = document.querySelector("#attendance-history-empty");
const downloadAttendanceButton = document.querySelector("#download-attendance-csv");
const attendanceDetails = document.querySelector("#attendance-details");
const attendanceDetailMapElement = document.querySelector("#attendance-detail-map");
const administratorAccountsBody = document.querySelector("#administrator-accounts-body");
let attendanceHistoryRequestId = 0;
let attendanceDetailMap;
let attendanceDetailMarker;

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const password = String(formData.get("password"));
  const confirmPassword = String(formData.get("confirmPassword") || "");

  if (password.length < 6) {
    setAuthError("Password must be at least 6 characters.");
    return;
  }

  if (state.authMode === "create" && password !== confirmPassword) {
    setAuthError("Passwords do not match.");
    return;
  }

  try {
    let result;
    if (state.authMode === "create") {
      result = await apiRequest("/api/register", {
        method: "POST",
        body: JSON.stringify({
          firstName: String(formData.get("firstName") || "").trim(),
          middleName: String(formData.get("middleName") || "").trim(),
          lastName: String(formData.get("lastName") || "").trim(),
          extension: String(formData.get("extension") || "").trim(),
          email: String(formData.get("email") || "").trim(),
          role: String(formData.get("role") || ""),
          password
        })
      });
    } else {
      result = await apiRequest("/api/login", {
        method: "POST",
        body: JSON.stringify({
          username: String(formData.get("username") || "").trim(),
          password
        })
      });
    }
    await enterAccount(result.account);
    setAuthError();
  } catch (error) {
    setAuthError(error.message);
  }
});

document.querySelector("#logout-button").addEventListener("click", async () => {
  try {
    await apiRequest("/api/logout", { method: "POST", body: "{}" });
  } catch (error) {
    showDatabaseError(`Could not sign out: ${error.message}`);
    return;
  }
  state.role = null;
  state.accountId = null;
  state.name = "";
  state.email = "";
  state.sectionId = null;
  state.subject = null;
  state.attendance = {};
  state.attendanceRecords = [];
  state.administratorAccounts = [];
  checkinPanel.hidden = true;
  rosterPanel.hidden = true;
  accountBar.hidden = true;
  document.querySelector("#username").value = "";
  document.querySelector("#password").value = "";
  document.querySelector("#confirm-password").value = "";
  document.querySelector("#login-form").reset();
  document.querySelector("#recovery-form").reset();
  document.querySelector('input[name="role"][value="student"]').checked = true;
  setAuthMode("signin");
  showView("login");
});

document.querySelector("#recovery-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const username = String(formData.get("username") || "").trim().toLowerCase();
  const email = String(formData.get("email") || "").trim().toLowerCase();
  const newPassword = String(formData.get("newPassword") || "");
  const confirmPassword = String(formData.get("confirmPassword") || "");
  const message = document.querySelector("#recovery-message");
  message.classList.remove("auth-message-success");

  if (newPassword.length < 6) {
    message.textContent = "Password must be at least 6 characters.";
    message.hidden = false;
    return;
  }
  if (newPassword !== confirmPassword) {
    message.textContent = "Passwords do not match.";
    message.hidden = false;
    return;
  }

  try {
    const result = await apiRequest("/api/recover", {
      method: "POST",
      body: JSON.stringify({ username, email, password: newPassword })
    });
    message.textContent = result.message;
    message.classList.add("auth-message-success");
    message.hidden = false;
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
});

function showView(name) {
  for (const [viewName, element] of Object.entries(views)) {
    element.hidden = viewName !== name;
  }
}

function renderAdministratorAccounts() {
  const rows = state.administratorAccounts.map((account) => {
    const row = document.createElement("tr");
    for (const value of [account.name, account.email, account.role]) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    const actions = document.createElement("td");
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "button button-absent";
    deleteButton.textContent = "Delete";
    deleteButton.disabled = String(account.id) === String(state.accountId);
    if (deleteButton.disabled) deleteButton.title = "You cannot delete your own account.";
    deleteButton.addEventListener("click", async () => {
      if (!window.confirm(`Delete the account for ${account.name} (${account.email})?`)) return;
      const error = document.querySelector("#administrator-error");
      error.hidden = true;
      try {
        await apiRequest(`/api/admin/accounts/${encodeURIComponent(account.id)}`, { method: "DELETE" });
        await refreshAdministratorAccounts();
      } catch (requestError) {
        error.textContent = `Could not delete account: ${requestError.message}`;
        error.hidden = false;
      }
    });
    actions.append(deleteButton);
    row.append(actions);
    return row;
  });
  administratorAccountsBody.replaceChildren(...rows);
  const count = state.administratorAccounts.length;
  document.querySelector("#administrator-account-count").textContent =
    `${count} account${count === 1 ? "" : "s"}`;
  document.querySelector("#administrator-accounts-empty").hidden = count !== 0;
}

async function refreshAdministratorAccounts() {
  const error = document.querySelector("#administrator-error");
  error.hidden = true;
  try {
    const result = await apiRequest("/api/admin/accounts");
    state.administratorAccounts = result.accounts;
    renderAdministratorAccounts();
  } catch (requestError) {
    error.textContent = `Could not load accounts: ${requestError.message}`;
    error.hidden = false;
  }
}

document.querySelector("#refresh-administrator-accounts").addEventListener("click", () => {
  void refreshAdministratorAccounts();
});

function attendanceKey(studentId, subject) {
  return `${studentId}:${subject}`;
}

function getAttendance(studentId, subject) {
  return state.attendance[attendanceKey(studentId, subject)] || "unmarked";
}

function setAttendance(studentId, subject, status, coordinates = null) {
  if (!studentId || !subject) return Promise.resolve(false);
  const key = attendanceKey(studentId, subject);
  const previousStatus = state.attendance[key];
  state.attendance[key] = status;
  if (state.role === "teacher") renderTeacher();
  else renderStudent();
  const body = { studentId, subject, status };
  if (coordinates) body.coordinates = coordinates;
  return apiRequest("/api/attendance", {
    method: "POST",
    body: JSON.stringify(body)
  }).then(() => {
    showDatabaseError();
    if (state.role === "teacher") void loadAttendanceHistory();
    return true;
  }).catch((error) => {
    if (previousStatus) state.attendance[key] = previousStatus;
    else delete state.attendance[key];
    if (state.role === "teacher") renderTeacher();
    else renderStudent();
    showDatabaseError(`Could not save attendance: ${error.message}`);
    return false;
  });
}

function renderTeacher() {
  document.querySelector("#teacher-empty-state").hidden = state.sections.length !== 0;
  sectionList.replaceChildren(...state.sections.map((section) => {
    const card = document.createElement("article");
    card.className = `section-card${state.sectionId === section.id ? " is-selected" : ""}`;
    const openButton = document.createElement("button");
    openButton.type = "button";
    openButton.className = "section-open";
    openButton.setAttribute("aria-pressed", String(state.sectionId === section.id));
    const icon = document.createElement("span");
    icon.className = "card-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = "▤";
    const info = document.createElement("span");
    info.className = "card-info";
    const title = document.createElement("strong");
    title.textContent = section.title;
    const description = document.createElement("span");
    description.textContent = `${section.students.length} students · Tap to open roster`;
    info.append(title, description);
    const arrow = document.createElement("span");
    arrow.className = "card-arrow";
    arrow.setAttribute("aria-hidden", "true");
    arrow.textContent = "→";
    openButton.append(icon, info, arrow);
    openButton.addEventListener("click", () => {
      state.sectionId = section.id;
      document.querySelector("#section-name").value = section.title;
      setSectionNameError();
      state.sectionMenuId = null;
      if (!state.subject || !state.subjects.includes(state.subject)) {
        state.subject = state.subjects[0] || null;
      }
      renderTeacher();
    });

    const menuButton = document.createElement("button");
    menuButton.type = "button";
    menuButton.className = "section-menu-toggle";
    menuButton.setAttribute("aria-label", `Options for ${section.title}`);
    menuButton.setAttribute("aria-expanded", String(state.sectionMenuId === section.id));
    menuButton.textContent = "⋮";
    menuButton.addEventListener("click", () => {
      state.sectionMenuId = state.sectionMenuId === section.id ? null : section.id;
      renderTeacher();
    });

    const menu = document.createElement("div");
    menu.className = "section-menu";
    menu.hidden = state.sectionMenuId !== section.id;
    const editButton = document.createElement("button");
    editButton.type = "button";
    editButton.textContent = "Edit";
    editButton.addEventListener("click", () => {
      state.editingSectionId = section.id;
      state.sectionMenuId = null;
      renderTeacher();
      const input = sectionList.querySelector(".section-edit-input");
      if (input) {
        input.focus();
        input.select();
      }
    });
    const deleteButton = document.createElement("button");
    deleteButton.type = "button";
    deleteButton.className = "section-delete-option";
    deleteButton.textContent = "Delete";
    deleteButton.addEventListener("click", () => {
      if (!window.confirm(`Delete "${section.title}" and its ${section.students.length} students?`)) return;
      state.sections = state.sections.filter((candidate) => candidate.id !== section.id);
      if (!state.sections.length) {
        state.subjects = [];
        state.subject = null;
      }
      if (state.sectionId === section.id) {
        state.sectionId = null;
        state.editingStudentId = null;
      }
      if (state.editingSectionId === section.id) state.editingSectionId = null;
      state.sectionMenuId = null;
      saveSections();
      renderTeacher();
      renderStudent();
    });
    menu.append(editButton, deleteButton);
    card.append(openButton, menuButton, menu);

    if (state.editingSectionId === section.id) {
      const editor = document.createElement("div");
      editor.className = "section-inline-editor";
      const input = document.createElement("input");
      input.className = "text-input section-edit-input";
      input.type = "text";
      input.value = section.title;
      input.setAttribute("aria-label", `Edit ${section.title} name`);
      const error = document.createElement("span");
      error.className = "section-inline-error";
      error.setAttribute("role", "alert");
      const saveButton = document.createElement("button");
      saveButton.type = "button";
      saveButton.className = "button button-primary";
      saveButton.textContent = "Save";
      saveButton.addEventListener("click", () => {
        const title = input.value.trim();
        if (!title) {
          error.textContent = "Enter a section name.";
          return;
        }
        if (state.sections.some((candidate) =>
          candidate.id !== section.id && candidate.title.toLowerCase() === title.toLowerCase()
        )) {
          error.textContent = "A section with that name already exists.";
          return;
        }
        state.sections = state.sections.map((candidate) =>
          candidate.id === section.id ? { ...candidate, title } : candidate
        );
        state.editingSectionId = null;
        saveSections();
        renderTeacher();
      });
      const cancelButton = document.createElement("button");
      cancelButton.type = "button";
      cancelButton.className = "button button-quiet";
      cancelButton.textContent = "Cancel";
      cancelButton.addEventListener("click", () => {
        state.editingSectionId = null;
        renderTeacher();
      });
      editor.append(input, saveButton, cancelButton, error);
      card.append(editor);
    }
    return card;
  }));

  const selectedSection = state.sections.find((candidate) => candidate.id === state.sectionId);
  teacherSubject.replaceChildren(...state.subjects.map((subject) => {
    const option = document.createElement("option");
    option.value = subject;
    option.textContent = subject;
    option.selected = state.subject === subject;
    return option;
  }));
  rosterPanel.hidden = !selectedSection;
  if (!selectedSection) {
    void loadAttendanceHistory();
    return;
  }

  const section = selectedSection;
  rosterTitle.textContent = section.title;
  document.querySelector("#section-name").value = section.title;
  renderSectionClassCode(section);
  renderGeofenceEditor(section);
  studentRoster.replaceChildren(...section.students.map((student) => renderStudentRow(student)));
  void loadAttendanceHistory();
}

function renderSectionClassCode(section) {
  const code = section.classCode || "";
  document.querySelector("#section-class-code").textContent = code || "Generating…";
  document.querySelector("#copy-class-code").disabled = !code;
  document.querySelector("#class-code-status").textContent = "";
}

document.querySelector("#copy-class-code").addEventListener("click", async () => {
  const section = state.sections.find((candidate) => candidate.id === state.sectionId);
  if (!section || !section.classCode) return;
  const status = document.querySelector("#class-code-status");
  try {
    await navigator.clipboard.writeText(section.classCode);
    status.textContent = "Code copied.";
  } catch (error) {
    status.textContent = `Could not copy the code: ${error.message}`;
  }
});

function setGeofenceEditorStatus(message = "", type = "") {
  const status = document.querySelector("#geofence-editor-status");
  status.textContent = message;
  status.className = `geofence-editor-status${type ? ` is-${type}` : ""}`;
}

function updateGeofencePreview() {
  const coordinates = document.querySelector("#geofence-coordinates");
  const radiusMeters = Number(document.querySelector("#geofence-radius").value);
  if (!draftGeofence) {
    coordinates.textContent = "No location set for this section. Click the map to choose a pin.";
    if (geofenceCircle) {
      geofenceCircle.remove();
      geofenceCircle = null;
    }
    return;
  }
  coordinates.textContent = `Pin: ${draftGeofence.latitude.toFixed(6)}, ${draftGeofence.longitude.toFixed(6)}`;
  if (geofenceCircle) geofenceCircle.remove();
  if (Number.isInteger(radiusMeters) && radiusMeters >= 25 && radiusMeters <= 5000 && geofenceMap) {
    geofenceCircle = window.L.circle([draftGeofence.latitude, draftGeofence.longitude], {
      radius: radiusMeters,
      color: "#4268e8",
      fillColor: "#4268e8",
      fillOpacity: 0.12,
      weight: 2
    }).addTo(geofenceMap);
  }
}

function setGeofencePin(latitude, longitude, panToPin = false) {
  if (!window.L || !geofenceMap) {
    setGeofenceEditorStatus("The map is unavailable. Refresh the page or contact the site administrator.", "error");
    return;
  }
  draftGeofence = { latitude, longitude };
  if (geofenceMarker) geofenceMarker.remove();
  geofenceMarker = window.L.marker([latitude, longitude], { draggable: true }).addTo(geofenceMap);
  geofenceMarker.on("dragend", () => {
    const point = geofenceMarker.getLatLng();
    setGeofencePin(point.lat, point.lng);
  });
  if (panToPin) geofenceMap.setView([latitude, longitude], Math.max(geofenceMap.getZoom(), 16));
  updateGeofencePreview();
  setGeofenceEditorStatus("Location selected. Save to apply it to this section.");
}

function renderGeofenceEditor(section) {
  const geofence = section.geofence || {};
  const hasLocation = Number.isFinite(geofence.latitude) && Number.isFinite(geofence.longitude);
  const isSameSection = geofenceMapSectionId === section.id;
  const radiusInput = document.querySelector("#geofence-radius");
  radiusInput.value = String(geofence.radiusMeters || 200);
  if (!isSameSection) {
    draftGeofence = hasLocation
      ? { latitude: geofence.latitude, longitude: geofence.longitude }
      : null;
  }

  if (typeof window.L === "undefined") {
    setGeofenceEditorStatus("The map could not be loaded. Refresh the page or contact the site administrator.", "error");
    return;
  }

  const defaultCenter = [8.4860705, 124.656805];
  const sectionCenter = hasLocation
    ? [geofence.latitude, geofence.longitude]
    : defaultCenter;
  if (!geofenceMap) {
    geofenceMap = window.L.map("section-geofence-map").setView(sectionCenter, hasLocation ? 16 : 13);
    window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
      maxZoom: 19,
      attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>'
    }).addTo(geofenceMap);
    geofenceMap.on("click", (event) => setGeofencePin(event.latlng.lat, event.latlng.lng));
  } else if (geofenceMapSectionId !== section.id) {
    geofenceMap.setView(sectionCenter, hasLocation ? 16 : 13);
  }
  if (geofenceMapSectionId !== section.id) {
    if (geofenceMarker) geofenceMarker.remove();
    if (geofenceCircle) geofenceCircle.remove();
    geofenceMarker = null;
    geofenceCircle = null;
  }
  geofenceMapSectionId = section.id;
  document.querySelector("#section-geofence-map").hidden = geofenceMapHidden;
  const toggleButton = document.querySelector("#toggle-geofence-map");
  toggleButton.textContent = geofenceMapHidden ? "Show map" : "Hide map";
  toggleButton.setAttribute("aria-expanded", String(!geofenceMapHidden));
  if (!geofenceMapHidden) window.requestAnimationFrame(() => geofenceMap.invalidateSize());
  if (hasLocation && !isSameSection) {
    setGeofencePin(geofence.latitude, geofence.longitude);
    setGeofenceEditorStatus("Saved section location. Click or drag the pin to change it.");
  } else if (hasLocation) {
    updateGeofencePreview();
  } else {
    updateGeofencePreview();
    setGeofenceEditorStatus("No automatic check-in location saved for this section yet.");
  }
}

document.querySelector("#toggle-geofence-map").addEventListener("click", (event) => {
  geofenceMapHidden = !geofenceMapHidden;
  const mapElement = document.querySelector("#section-geofence-map");
  mapElement.hidden = geofenceMapHidden;
  event.currentTarget.textContent = geofenceMapHidden ? "Show map" : "Hide map";
  event.currentTarget.setAttribute("aria-expanded", String(!geofenceMapHidden));
  if (!geofenceMapHidden && geofenceMap) {
    window.requestAnimationFrame(() => geofenceMap.invalidateSize());
  }
});

document.querySelector("#geofence-radius").addEventListener("input", updateGeofencePreview);

document.querySelector("#use-current-location").addEventListener("click", () => {
  if (!navigator.geolocation) {
    setGeofenceEditorStatus("Location is not available in this browser. Click the map to set the pin.", "error");
    return;
  }
  setGeofenceEditorStatus("Finding your current location…");
  navigator.geolocation.getCurrentPosition(
    (position) => setGeofencePin(position.coords.latitude, position.coords.longitude, true),
    (error) => {
      const reason = error.code === error.PERMISSION_DENIED
        ? "Location permission was denied."
        : error.code === error.TIMEOUT
          ? "Location lookup timed out."
          : "Your location could not be determined.";
      setGeofenceEditorStatus(`${reason} Click the map to set the pin instead.`, "error");
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
});

document.querySelector("#save-geofence").addEventListener("click", async () => {
  const section = state.sections.find((candidate) => candidate.id === state.sectionId);
  const radiusMeters = Number(document.querySelector("#geofence-radius").value);
  if (!section) {
    setGeofenceEditorStatus("Select a section first.", "error");
    return;
  }
  if (!draftGeofence) {
    setGeofenceEditorStatus("Click the map or use your location to choose a pin.", "error");
    return;
  }
  if (!Number.isInteger(radiusMeters) || radiusMeters < 25 || radiusMeters > 5000) {
    setGeofenceEditorStatus("Enter a whole-number radius between 25 and 5000 meters.", "error");
    return;
  }
  const saveButton = document.querySelector("#save-geofence");
  saveButton.disabled = true;
  setGeofenceEditorStatus("Saving section location…");
  try {
    await dataSaveQueue;
    const result = await apiRequest("/api/geofence", {
      method: "POST",
      body: JSON.stringify({
        sectionId: section.id,
        latitude: draftGeofence.latitude,
        longitude: draftGeofence.longitude,
        radiusMeters
      })
    });
    section.geofence = result.geofence;
    setGeofenceEditorStatus("Location saved for this section.", "success");
    updateGeofencePreview();
  } catch (error) {
    setGeofenceEditorStatus(`Could not save location: ${error.message}`, "error");
  } finally {
    saveButton.disabled = false;
  }
});

function formatAttendanceDate(date) {
  return new Intl.DateTimeFormat("en-PH", {
    year: "numeric",
    month: "short",
    day: "numeric",
    timeZone: "Asia/Manila"
  }).format(new Date(`${date}T00:00:00+08:00`));
}

function formatAttendanceTime(timestamp) {
  return new Intl.DateTimeFormat("en-PH", {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "Asia/Manila"
  }).format(new Date(timestamp));
}

async function loadAttendanceHistory() {
  const requestId = ++attendanceHistoryRequestId;
  attendanceDetails.hidden = true;
  const section = state.sections.find((candidate) => candidate.id === state.sectionId);
  if (state.role !== "teacher" || !section || !state.subject) {
    state.attendanceRecords = [];
    renderAttendanceHistory();
    return;
  }
  const query = new URLSearchParams({ sectionId: section.id, subject: state.subject });
  try {
    await dataSaveQueue;
    const result = await apiRequest(`/api/attendance?${query}`);
    if (requestId !== attendanceHistoryRequestId) return;
    state.attendanceRecords = result.records;
    renderAttendanceHistory();
  } catch (error) {
    if (requestId === attendanceHistoryRequestId) {
      showDatabaseError(`Could not load attendance sheet: ${error.message}`);
    }
  }
}

function renderAttendanceHistory() {
  const records = state.attendanceRecords;
  attendanceHistoryTable.hidden = records.length === 0;
  attendanceHistoryEmpty.hidden = records.length !== 0 || !state.sectionId || !state.subject;
  downloadAttendanceButton.disabled = !state.sectionId || !state.subject;
  attendanceHistoryBody.replaceChildren(...records.map((record) => {
    const row = document.createElement("tr");
    row.className = "attendance-record-row";
    row.tabIndex = 0;
    row.setAttribute("role", "button");
    row.setAttribute("aria-label", `View attendance details for ${record.studentName}`);
    const showDetails = () => showAttendanceDetails(record);
    row.addEventListener("click", showDetails);
    row.addEventListener("keydown", (event) => {
      if (event.key === "Enter" || event.key === " ") {
        event.preventDefault();
        showDetails();
      }
    });
    const values = [
      formatAttendanceDate(record.date),
      formatAttendanceTime(record.markedAt),
      record.studentName,
      record.email || "—",
      record.subject
    ];
    for (const value of values) {
      const cell = document.createElement("td");
      cell.textContent = value;
      row.append(cell);
    }
    const statusCell = document.createElement("td");
    const status = document.createElement("span");
    status.className = `attendance-status is-${record.status}`;
    status.textContent = record.status === "present" ? "Present" : "Absent";
    statusCell.append(status);
    row.append(statusCell);
    return row;
  }));
}

function showAttendanceDetails(record) {
  const hasLocation = Number.isFinite(record.latitude) && Number.isFinite(record.longitude);
  document.querySelector("#attendance-detail-student").textContent = record.studentName;
  document.querySelector("#attendance-detail-account-id").textContent = record.accountId || "Not linked";
  document.querySelector("#attendance-detail-time").textContent =
    `${formatAttendanceDate(record.date)} at ${formatAttendanceTime(record.markedAt)}`;
  document.querySelector("#attendance-detail-latitude").textContent =
    hasLocation ? record.latitude.toFixed(6) : "Not recorded";
  document.querySelector("#attendance-detail-longitude").textContent =
    hasLocation ? record.longitude.toFixed(6) : "Not recorded";
  attendanceDetails.hidden = false;
  document.querySelector("#attendance-detail-no-location").hidden = hasLocation;
  attendanceDetailMapElement.hidden = !hasLocation;
  if (!hasLocation) return;
  window.requestAnimationFrame(() => {
    if (!window.L) {
      showDatabaseError("The map library is unavailable, but the recorded coordinates are shown above.");
      return;
    }
    const point = [record.latitude, record.longitude];
    if (!attendanceDetailMap) {
      attendanceDetailMap = window.L.map(attendanceDetailMapElement).setView(point, 16);
      window.L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noopener noreferrer">OpenStreetMap contributors</a>'
      }).addTo(attendanceDetailMap);
      attendanceDetailMarker = window.L.marker(point).addTo(attendanceDetailMap);
    } else {
      attendanceDetailMap.setView(point, 16);
      attendanceDetailMarker.setLatLng(point);
    }
    attendanceDetailMap.invalidateSize();
  });
}

document.querySelector("#close-attendance-details").addEventListener("click", () => {
  attendanceDetails.hidden = true;
});

function escapeCsv(value) {
  let text = String(value == null ? "" : value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

downloadAttendanceButton.addEventListener("click", () => {
  const section = state.sections.find((candidate) => candidate.id === state.sectionId);
  if (!section || !state.subject) return;
  const rows = [
    ["Date", "Time", "Section", "Subject", "Student name", "Email", "Status"],
    ...state.attendanceRecords.map((record) => [
      formatAttendanceDate(record.date),
      formatAttendanceTime(record.markedAt),
      record.section,
      record.subject,
      record.studentName,
      record.email,
      record.status === "present" ? "Present" : "Absent"
    ])
  ];
  const csv = `\uFEFF${rows.map((row) => row.map(escapeCsv).join(",")).join("\r\n")}`;
  const blobUrl = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const link = document.createElement("a");
  link.href = blobUrl;
  link.download = `${section.title}-${state.subject}-attendance.csv`
    .replace(/[<>:"/\\|?*\u0000-\u001f]/g, "-");
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(blobUrl), 1000);
});

function renderStudentRow(student) {
  const row = document.createElement("div");
  row.className = "student-row";
  const avatar = document.createElement("span");
  avatar.className = "avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = student.name.split(" ").map((part) => part[0]).join("");
  const details = document.createElement("div");
  details.className = "student-details";
  if (state.editingStudentId === student.id) {
    const editFields = document.createElement("div");
    editFields.className = "student-edit-fields";
    const nameInput = document.createElement("input");
    nameInput.className = "text-input student-edit-input student-edit-name-input";
    nameInput.type = "text";
    nameInput.value = student.name;
    nameInput.setAttribute("aria-label", "Student name");
    const emailInput = document.createElement("input");
    emailInput.className = "text-input student-edit-input student-edit-email-input";
    emailInput.type = "email";
    emailInput.value = student.email || "";
    emailInput.placeholder = "Student email";
    emailInput.setAttribute("aria-label", "Student email");
    editFields.append(nameInput, emailInput);
    details.append(editFields);
  } else {
    const name = document.createElement("span");
    name.className = "student-name";
    name.textContent = student.name;
    const email = document.createElement("span");
    email.className = "student-email";
    email.textContent = student.email || "Email not added";
    details.append(name, email);
  }
  const actions = document.createElement("div");
  actions.className = "student-buttons";

  for (const [status, label, className] of [
    ["present", "Present", "button-present"],
    ["absent", "Absent", "button-absent"]
  ]) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `button ${className}${getAttendance(student.id, state.subject) === status ? " is-active" : ""}`;
    button.setAttribute("aria-pressed", String(getAttendance(student.id, state.subject) === status));
    button.textContent = label;
    button.addEventListener("click", () => setAttendance(student.id, state.subject, status));
    actions.append(button);
  }

  const editButton = document.createElement("button");
  editButton.type = "button";
  editButton.className = "button button-secondary";
  editButton.textContent = state.editingStudentId === student.id ? "Save" : "Edit";
  editButton.addEventListener("click", () => {
    if (state.editingStudentId !== student.id) {
      state.editingStudentId = student.id;
      setStudentError();
      renderTeacher();
      const input = studentRoster.querySelector(".student-edit-input");
      if (input) {
        input.focus();
        input.select();
      }
      return;
    }
    const nameInput = row.querySelector(".student-edit-name-input");
    const emailInput = row.querySelector(".student-edit-email-input");
    const newName = nameInput ? nameInput.value.trim() : "";
    const newEmail = emailInput ? emailInput.value.trim().toLowerCase() : "";
    if (!newName) {
      setStudentError("Enter a student name.");
      return;
    }
    if (newEmail && !newEmail.includes("@")) {
      setStudentError("Enter a valid student email.");
      return;
    }
    const section = state.sections.find((candidate) => candidate.id === state.sectionId);
    if (section.students.some((candidate) =>
      candidate.id !== student.id &&
      candidate.name.toLowerCase() === newName.toLowerCase()
    )) {
      setStudentError("That student is already in this section.");
      return;
    }
    if (newEmail && state.sections.some((candidateSection) =>
      candidateSection.students.some((candidate) =>
        candidate.id !== student.id && String(candidate.email || "").toLowerCase() === newEmail
      )
    )) {
      setStudentError("That email is already assigned to another student.");
      return;
    }
    section.students = section.students.map((candidate) =>
      candidate.id === student.id ? { ...candidate, name: newName, email: newEmail } : candidate
    );
    state.editingStudentId = null;
    setStudentError();
    saveSections();
    renderTeacher();
  });
  actions.append(editButton);

  const deleteButton = document.createElement("button");
  deleteButton.type = "button";
  deleteButton.className = "button button-absent";
  deleteButton.textContent = "Delete";
  deleteButton.addEventListener("click", async () => {
    if (!window.confirm(`Delete ${student.name} from this section?`)) return;
    await dataSaveQueue;
    try {
      await apiRequest("/api/remove-student", {
        method: "POST",
        body: JSON.stringify({ studentId: student.id })
      });
    } catch (error) {
      setStudentError(`Could not delete the student: ${error.message}`);
      return;
    }
    const section = state.sections.find((candidate) => candidate.id === state.sectionId);
    section.students = section.students.filter((candidate) => candidate.id !== student.id);
    if (state.editingStudentId === student.id) state.editingStudentId = null;
    saveSections();
    setStudentError();
    renderTeacher();
  });
  actions.append(deleteButton);

  row.append(avatar, details, actions);
  return row;
}

teacherSubject.addEventListener("change", (event) => {
  state.subject = event.target.value;
  renderTeacher();
});

function setSectionNameError(message = "") {
  const error = document.querySelector("#section-error");
  error.textContent = message;
  error.hidden = !message;
}

function setSectionListError(message = "") {
  const error = document.querySelector("#section-list-error");
  error.textContent = message;
  error.hidden = !message;
}

function createSectionId() {
  let id;
  do {
    id = `section-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  } while (state.sections.some((section) => section.id === id));
  return id;
}

document.querySelector("#add-section-button").addEventListener("click", () => {
  const input = document.querySelector("#new-section");
  const title = input.value.trim();
  if (!title) {
    setSectionListError("Enter a section name.");
    return;
  }
  if (state.sections.some((section) => section.title.toLowerCase() === title.toLowerCase())) {
    setSectionListError("A section with that name already exists.");
    return;
  }
  const section = {
    id: createSectionId(),
    title,
    geofence: { latitude: null, longitude: null, radiusMeters: 200 },
    students: []
  };
  state.sections.push(section);
  state.sectionId = section.id;
  state.subject = state.subjects[0] || null;
  state.editingStudentId = null;
  state.editingSectionId = null;
  state.sectionMenuId = null;
  input.value = "";
  setSectionListError();
  saveSections();
  renderTeacher();
  renderStudent();
});

document.querySelector("#save-section-name").addEventListener("click", () => {
  if (!state.sectionId) {
    setSectionNameError("Select a section first.");
    return;
  }
  const name = document.querySelector("#section-name").value.trim();
  if (!name) {
    setSectionNameError("Enter a section name.");
    return;
  }
  state.sections = state.sections.map((section) =>
    section.id === state.sectionId ? { ...section, title: name } : section
  );
  saveSections();
  setSectionNameError();
  renderTeacher();
});

function saveSubjects() {
  queueAppDataSave();
}

function setSubjectError(message = "") {
  const error = document.querySelector("#subject-error");
  error.textContent = message;
  error.hidden = !message;
}

document.querySelector("#add-subject-button").addEventListener("click", () => {
  const input = document.querySelector("#new-subject");
  const name = input.value.trim();
  if (!name) {
    setSubjectError("Enter a subject name.");
    return;
  }
  if (state.subjects.some((subject) => subject.toLowerCase() === name.toLowerCase())) {
    setSubjectError("That subject already exists.");
    return;
  }
  state.subjects.push(name);
  state.subject = name;
  input.value = "";
  setSubjectError();
  saveSubjects();
  renderTeacher();
  renderStudent();
});

document.querySelector("#delete-subject-button").addEventListener("click", () => {
  if (!state.subject) {
    setSubjectError("No subject is selected.");
    return;
  }
  state.subjects = state.subjects.filter((subject) => subject !== state.subject);
  state.subject = state.subjects[0] || null;
  setSubjectError();
  saveSubjects();
  renderTeacher();
  renderStudent();
});

function saveSections() {
  queueAppDataSave();
}

function queueAppDataSave() {
  const body = JSON.stringify({
    sections: state.sections,
    subjects: state.subjects,
    attendance: state.attendance
  });
  dataSaveQueue = dataSaveQueue.then(() => apiRequest("/api/data", {
    method: "PUT",
    body
  })).then((result) => {
    state.sections = state.sections.map((section) => ({
      ...section,
      classCode: result.classCodes[section.id] || section.classCode
    }));
    showDatabaseError();
    const selectedSection = state.sections.find((section) => section.id === state.sectionId);
    if (selectedSection) renderSectionClassCode(selectedSection);
    if (state.role === "teacher") void loadAttendanceHistory();
  }).catch((error) => {
    showDatabaseError(`Could not save app data: ${error.message}`);
  });
}

function setStudentError(message = "") {
  const error = document.querySelector("#student-error");
  error.textContent = message;
  error.hidden = !message;
}

function createStudentId(name) {
  const base = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "") || "student";
  return `${base}-${Date.now().toString(36)}`;
}

document.querySelector("#add-student-button").addEventListener("click", () => {
  if (!state.sectionId) {
    setStudentError("Select a section first.");
    return;
  }
  const input = document.querySelector("#new-student");
  const emailInput = document.querySelector("#new-student-email");
  const name = input.value.trim();
  const email = emailInput.value.trim().toLowerCase();
  if (!name) {
    setStudentError("Enter a student name.");
    return;
  }
  if (email && !email.includes("@")) {
    setStudentError("Enter a valid student email.");
    return;
  }
  if (email && state.sections.some((candidateSection) =>
    candidateSection.students.some((student) => String(student.email || "").toLowerCase() === email)
  )) {
    setStudentError("That email is already assigned to another student.");
    return;
  }
  const section = state.sections.find((candidate) => candidate.id === state.sectionId);
  if (section.students.some((student) => student.name.toLowerCase() === name.toLowerCase())) {
    setStudentError("That student is already in this section.");
    return;
  }
  section.students.push({ id: createStudentId(name), name, email });
  input.value = "";
  emailInput.value = "";
  state.editingStudentId = null;
  setStudentError();
  saveSections();
  renderTeacher();
});

function renderStudent() {
  const linkedStudent = getStudentForAccount();
  const linkedSection = linkedStudent
    ? state.sections.find((section) => section.students.some((student) => student.id === linkedStudent.id))
    : null;
  document.querySelector("#student-section-label").textContent = linkedSection
    ? linkedSection.title
    : "No class linked";
  const linkWarning = document.querySelector("#student-link-warning");
  linkWarning.textContent = "Join your teacher’s class with the code they shared before checking in.";
  linkWarning.hidden = Boolean(linkedStudent);
  document.querySelector("#class-join-panel").hidden = Boolean(linkedStudent);
  subjectList.replaceChildren(...state.subjects.map((subject, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "subject-card";
    card.disabled = !linkedStudent;
    card.setAttribute("aria-pressed", String(state.subject === subject));
    const icon = document.createElement("span");
    icon.className = "card-icon";
    icon.setAttribute("aria-hidden", "true");
    icon.textContent = ["∑", "Aa", "⚛"][index];
    const info = document.createElement("span");
    info.className = "card-info";
    const title = document.createElement("strong");
    title.textContent = subject;
    const description = document.createElement("span");
    description.textContent = linkedSection ? linkedSection.title : "No matching class roster";
    info.append(title, description);
    const status = document.createElement("span");
    const attendance = linkedStudent ? getAttendance(linkedStudent.id, subject) : "unmarked";
    status.className = `subject-state${attendance === "unmarked" ? "" : ` ${attendance}`}`;
    status.textContent = attendance === "unmarked" ? "Not marked" : attendance[0].toUpperCase() + attendance.slice(1);
    card.append(icon, info, status);
    card.addEventListener("click", () => {
      if (!linkedStudent) return;
      state.subject = subject;
      checkinPanel.hidden = false;
      document.querySelector("#checkin-title").textContent = subject;
      setLocationMessage("Checking your location…", "neutral");
      renderStudent();
      checkLocationAndCheckIn();
    });
    return card;
  }));
}

document.querySelector("#class-join-code").addEventListener("input", (event) => {
  event.currentTarget.value = event.currentTarget.value.replace(/\s+/g, "").toUpperCase();
});

document.querySelector("#class-join-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const input = document.querySelector("#class-join-code");
  const message = document.querySelector("#class-join-message");
  message.hidden = true;
  try {
    await apiRequest("/api/join-class", {
      method: "POST",
      body: JSON.stringify({ code: input.value.trim().toUpperCase() })
    });
    input.value = "";
    await loadAppData();
    renderStudent();
  } catch (error) {
    message.textContent = error.message;
    message.hidden = false;
  }
});

function getStudentForAccount() {
  const email = String(state.email || "").trim().toLowerCase();
  if (!email) return null;
  for (const section of state.sections) {
    const student = section.students.find((candidate) =>
      String(candidate.email || "").trim().toLowerCase() === email
    );
    if (student) return student;
  }
  return null;
}

function setLocationMessage(message, type) {
  locationStatus.className = `location-status${type === "success" ? " is-success" : type === "error" ? " is-error" : ""}`;
  locationStatus.querySelector("span:last-child").textContent = message;
}

async function markStudentPresent(source, coordinates = null) {
  const student = getStudentForAccount();
  if (!student) {
    setLocationMessage("Ask your teacher to add this account’s email to a class roster.", "error");
    return;
  }
  if (await setAttendance(student.id, state.subject, "present", coordinates)) {
    setLocationMessage(source, "success");
  } else {
    setLocationMessage("Attendance could not be saved. Please try again.", "error");
  }
}

function checkLocationAndCheckIn() {
  const student = getStudentForAccount();
  if (!student) {
    setLocationMessage("Ask your teacher to add this account’s email to a class roster.", "error");
    return;
  }
  const section = student && state.sections.find((candidate) =>
    candidate.students.some((rosterStudent) => rosterStudent.id === student.id)
  );
  const geofence = section && section.geofence;
  if (!navigator.geolocation) {
    setLocationMessage("Location is required to mark attendance, but it is unavailable in this browser.", "error");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const coordinates = {
        latitude: position.coords.latitude,
        longitude: position.coords.longitude
      };
      if (geofence && Number.isFinite(geofence.latitude) && Number.isFinite(geofence.longitude)) {
        const distance = distanceInMeters(
          coordinates.latitude,
          coordinates.longitude,
          geofence.latitude,
          geofence.longitude
        );
        if (distance > geofence.radiusMeters) {
          setLocationMessage(`You’re about ${Math.round(distance)} m from your section’s check-in point. Attendance was not marked.`, "error");
          return;
        }
        markStudentPresent("You’re inside your section’s check-in area. Marked present.", coordinates);
      } else {
        markStudentPresent("GPS location recorded. Your teacher has not set a check-in area.", coordinates);
      }
    },
    (error) => {
      const reason = error.code === error.PERMISSION_DENIED
        ? "Location permission was denied."
        : error.code === error.TIMEOUT
          ? "Location check timed out."
          : "Your location couldn’t be determined.";
      setLocationMessage(`${reason} Location is required to mark attendance.`, "error");
    },
    { enableHighAccuracy: true, timeout: 10000, maximumAge: 0 }
  );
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

document.querySelector("#location-button").addEventListener("click", () => {
  setLocationMessage("Checking your location…", "neutral");
  checkLocationAndCheckIn();
});

void initializeApp().catch((error) => {
  showDatabaseError(
    `Could not connect to the database: ${
      error?.message || JSON.stringify(error)
    }`
  );
});