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

function getSavedSections() {
  try {
    const saved = JSON.parse(localStorage.getItem(SECTIONS_KEY));
    if (Array.isArray(saved)) {
      return saved.filter((candidate) => candidate && typeof candidate.id === "string").map((savedSection) => {
        const defaultSection = SECTIONS.find((section) => section.id === savedSection.id);
        return {
          id: savedSection.id,
          title: typeof savedSection.title === "string" ? savedSection.title : defaultSection ? defaultSection.title : "New section",
          students: Array.isArray(savedSection.students) ? savedSection.students : defaultSection ? defaultSection.students : []
        };
      });
    }
  } catch {
    // Use the default section names.
  }
  return SECTIONS;
}

function getSavedSubjects() {
  try {
    const saved = JSON.parse(localStorage.getItem(SUBJECTS_KEY));
    return Array.isArray(saved) ? saved : ["Mathematics", "English", "Science"];
  } catch {
    return ["Mathematics", "English", "Science"];
  }
}

const state = {
  role: null,
  name: "",
  authMode: "signin",
  subjects: getSavedSubjects(),
  sections: getSavedSections(),
  sectionId: null,
  subject: null,
  attendance: {},
  editingStudentId: null,
  editingSectionId: null,
  sectionMenuId: null
};

const ACCOUNTS_KEY = "tap-link-accounts";

function getAccounts() {
  try {
    return JSON.parse(localStorage.getItem(ACCOUNTS_KEY) || "{}");
  } catch {
    return {};
  }
}

function saveAccounts(accounts) {
  localStorage.setItem(ACCOUNTS_KEY, JSON.stringify(accounts));
}

async function hashPassword(password) {
  if (window.crypto && window.crypto.subtle) {
    const bytes = new TextEncoder().encode(password);
    const digest = await window.crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  }
  return password;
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
  student: document.querySelector("#student-view")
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

document.querySelector("#login-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const formData = new FormData(event.currentTarget);
  const password = String(formData.get("password"));
  const confirmPassword = String(formData.get("confirmPassword") || "");

  if (password.length < 6) {
    setAuthError("Password must be at least 6 characters.");
    return;
  }

  const accounts = getAccounts();
  const passwordHash = await hashPassword(password);
  let account;

  if (state.authMode === "create") {
    const firstName = String(formData.get("firstName") || "").trim();
    const middleName = String(formData.get("middleName") || "").trim();
    const lastName = String(formData.get("lastName") || "").trim();
    const extension = String(formData.get("extension") || "").trim();
    const email = String(formData.get("email") || "").trim();
    const role = String(formData.get("role") || "");
    const name = [firstName, middleName, lastName, extension].filter(Boolean).join(" ");

    if (!firstName || !lastName || !email || !["student", "teacher"].includes(role)) {
      setAuthError("Enter your first name, last name, email, and account role.");
      return;
    }
    if (password !== confirmPassword) {
      setAuthError("Passwords do not match.");
      return;
    }
    const normalizedEmail = email.toLowerCase();
    const emailExists = Object.values(accounts).some((savedAccount) =>
      String(savedAccount.email || savedAccount.username || "").trim().toLowerCase() === normalizedEmail
    );
    if (emailExists) {
      setAuthError("An account with this email already exists.");
      return;
    }
    account = { username: normalizedEmail, email, firstName, middleName, lastName, extension, name, role, passwordHash };
    accounts[`email:${normalizedEmail}`] = account;
    saveAccounts(accounts);
  } else {
    const username = String(formData.get("username") || "").trim().toLowerCase();
    const matches = Object.values(accounts).filter((savedAccount) =>
      String(savedAccount.username || savedAccount.email || savedAccount.name || "").trim().toLowerCase() === username
    );
    if (matches.length > 1) {
      setAuthError("More than one account matches. Sign in with the account’s email address.");
      return;
    }
    account = matches[0];
    if (!account || account.passwordHash !== passwordHash) {
      setAuthError("Incorrect username or password.");
      return;
    }
  }

  state.role = account.role;
  state.name = account.name;
  setAuthError();

  accountLabel.textContent = `${state.name} · ${state.role}`;
  accountBar.hidden = false;
  showView(state.role);
  if (state.role === "teacher") renderTeacher();
  else renderStudent();
});

document.querySelector("#logout-button").addEventListener("click", () => {
  state.role = null;
  state.sectionId = null;
  state.subject = null;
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

  const accounts = getAccounts();
  const matches = Object.entries(accounts).filter(([, account]) =>
    String(account.username || account.email || "").trim().toLowerCase() === username &&
    String(account.email || "").trim().toLowerCase() === email
  );
  if (matches.length !== 1) {
    message.textContent = "We couldn’t verify that username and email in this browser.";
    message.hidden = false;
    return;
  }

  const [key, account] = matches[0];
  account.passwordHash = await hashPassword(newPassword);
  accounts[key] = account;
  saveAccounts(accounts);
  message.textContent = "Password updated. Return to sign in with your new password.";
  message.classList.add("auth-message-success");
  message.hidden = false;
});

function showView(name) {
  for (const [viewName, element] of Object.entries(views)) {
    element.hidden = viewName !== name;
  }
}

function attendanceKey(studentId, subject) {
  return `${studentId}:${subject}`;
}

function getAttendance(studentId, subject) {
  return state.attendance[attendanceKey(studentId, subject)] || "unmarked";
}

function setAttendance(studentId, subject, status) {
  state.attendance[attendanceKey(studentId, subject)] = status;
  renderTeacher();
  renderStudent();
}

function renderTeacher() {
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
  if (!selectedSection) return;

  const section = selectedSection;
  rosterTitle.textContent = section.title;
  document.querySelector("#section-name").value = section.title;
  studentRoster.replaceChildren(...section.students.map((student) => renderStudentRow(student)));
}

function renderStudentRow(student) {
  const row = document.createElement("div");
  row.className = "student-row";
  const avatar = document.createElement("span");
  avatar.className = "avatar";
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent = student.name.split(" ").map((part) => part[0]).join("");
  const name = document.createElement("span");
  name.className = "student-name";
  name.textContent = student.name;
  const actions = document.createElement("div");
  actions.className = "student-buttons";

  if (state.editingStudentId === student.id) {
    name.className = "student-name student-edit-name";
    const editInput = document.createElement("input");
    editInput.className = "text-input student-edit-input";
    editInput.type = "text";
    editInput.value = student.name;
    editInput.setAttribute("aria-label", "Student name");
    name.replaceChildren(editInput);
  } else {
    name.textContent = student.name;
  }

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
    const input = row.querySelector(".student-edit-input");
    const newName = input ? input.value.trim() : "";
    if (!newName) {
      setStudentError("Enter a student name.");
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
    section.students = section.students.map((candidate) =>
      candidate.id === student.id ? { ...candidate, name: newName } : candidate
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
  deleteButton.addEventListener("click", () => {
    if (!window.confirm(`Delete ${student.name} from this section?`)) return;
    const section = state.sections.find((candidate) => candidate.id === state.sectionId);
    section.students = section.students.filter((candidate) => candidate.id !== student.id);
    if (state.editingStudentId === student.id) state.editingStudentId = null;
    saveSections();
    setStudentError();
    renderTeacher();
  });
  actions.append(deleteButton);

  row.append(avatar, name, actions);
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
  const section = { id: createSectionId(), title, students: [] };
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
  localStorage.setItem(SUBJECTS_KEY, JSON.stringify(state.subjects));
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
  localStorage.setItem(SECTIONS_KEY, JSON.stringify(state.sections));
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
  const name = input.value.trim();
  if (!name) {
    setStudentError("Enter a student name.");
    return;
  }
  const section = state.sections.find((candidate) => candidate.id === state.sectionId);
  if (section.students.some((student) => student.name.toLowerCase() === name.toLowerCase())) {
    setStudentError("That student is already in this section.");
    return;
  }
  section.students.push({ id: createStudentId(name), name });
  input.value = "";
  state.editingStudentId = null;
  setStudentError();
  saveSections();
  renderTeacher();
});

function renderStudent() {
  const demoSection = state.sections.find((section) => section.students.length);
  const demoStudent = demoSection ? demoSection.students[0] : null;
  const studentId = demoStudent ? demoStudent.id : state.name || "unassigned-student";
  subjectList.replaceChildren(...state.subjects.map((subject, index) => {
    const card = document.createElement("button");
    card.type = "button";
    card.className = "subject-card";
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
    description.textContent = demoSection ? demoSection.title : "No class roster is available";
    info.append(title, description);
    const status = document.createElement("span");
    const attendance = getAttendance(studentId, subject);
    status.className = `subject-state${attendance === "unmarked" ? "" : ` ${attendance}`}`;
    status.textContent = attendance === "unmarked" ? "Not marked" : attendance[0].toUpperCase() + attendance.slice(1);
    card.append(icon, info, status);
    card.addEventListener("click", () => {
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

function setLocationMessage(message, type) {
  locationStatus.className = `location-status${type === "success" ? " is-success" : type === "error" ? " is-error" : ""}`;
  locationStatus.querySelector("span:last-child").textContent = message;
}

function markStudentPresent(source) {
  const demoSection = state.sections.find((section) => section.students.length);
  const demoStudent = demoSection ? demoSection.students[0] : null;
  const studentId = demoStudent ? demoStudent.id : state.name || "unassigned-student";
  state.attendance[attendanceKey(studentId, state.subject)] = "present";
  setLocationMessage(source, "success");
  renderStudent();
}

function checkLocationAndCheckIn() {
  if (!navigator.geolocation) {
    setLocationMessage("Location isn’t available in this browser. You can still check in manually.", "error");
    return;
  }

  navigator.geolocation.getCurrentPosition(
    (position) => {
      const distance = distanceInMeters(
        position.coords.latitude,
        position.coords.longitude,
        GEOFENCE.latitude,
        GEOFENCE.longitude
      );
      if (distance <= GEOFENCE.radiusMeters) {
        markStudentPresent("You’re inside the demo zone. Marked present automatically.");
      } else {
        setLocationMessage(`You’re about ${Math.round(distance)} m from the demo zone. You can still check in manually.`, "error");
      }
    },
    (error) => {
      const reason = error.code === error.PERMISSION_DENIED
        ? "Location permission was denied."
        : error.code === error.TIMEOUT
          ? "Location check timed out."
          : "Your location couldn’t be determined.";
      setLocationMessage(`${reason} You can still check in manually.`, "error");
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

document.querySelector("#manual-present-button").addEventListener("click", () => {
  markStudentPresent("Marked present manually.");
});
