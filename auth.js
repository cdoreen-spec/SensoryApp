/**
 * Soulful Sensory OT — client-side accounts & session
 *
 * Accounts are mirrored to the practice server when it is connected, so a
 * patient can open an emailed link on their own device.
 */

const AUTH_USERS_KEY = "ssot-users-v1";
const AUTH_SESSION_KEY = "ssot-session-v1";
const AUTH_SETTINGS_KEY = "ssot-settings-v1";

const AUTH_ROLES = Object.freeze({
  admin: "admin",
  therapist: "therapist",
  patient: "patient",
});

const AUTH_STATUS = Object.freeze({
  active: "active",
  pending: "pending",
  disabled: "disabled",
});

function authConfig() {
  return typeof APP_CONFIG !== "undefined" ? APP_CONFIG : {};
}

function createId() {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  return `user_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
}

function createSalt() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashPasswordSha256(password, salt) {
  const payload = `${salt}:${password}`;
  if (typeof crypto !== "undefined" && crypto.subtle?.digest) {
    const data = new TextEncoder().encode(payload);
    const digest = await crypto.subtle.digest("SHA-256", data);
    return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, "0")).join("");
  }
  let hash = 2166136261;
  for (let i = 0; i < payload.length; i += 1) {
    hash ^= payload.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return `fnv_${(hash >>> 0).toString(16)}`;
}

async function hashPassword(password, salt) {
  if (typeof crypto !== "undefined" && crypto.subtle?.importKey && crypto.subtle?.deriveBits) {
    const encoded = new TextEncoder();
    const key = await crypto.subtle.importKey("raw", encoded.encode(String(password)), "PBKDF2", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
      {
        name: "PBKDF2",
        salt: encoded.encode(String(salt)),
        iterations: 120000,
        hash: "SHA-256",
      },
      key,
      256
    );
    return `pbkdf2:${Array.from(new Uint8Array(bits), (b) => b.toString(16).padStart(2, "0")).join("")}`;
  }
  return hashPasswordSha256(password, salt);
}

async function passwordMatchesLocal(password, user) {
  const stored = String(user?.passwordHash || "");
  if (stored.startsWith("pbkdf2:")) return (await hashPassword(password, user.salt)) === stored;
  return (await hashPasswordSha256(password, user.salt)) === stored;
}

function normalizeEmail(email) {
  return String(email || "")
    .trim()
    .toLowerCase();
}

function defaultSettings() {
  const cfg = authConfig();
  return {
    clinicianEmail: cfg.clinicianEmail || "soulfulsensoryot@gmail.com",
    showPainPathway: cfg.showPainPathway === true,
    allowPatientSignup: cfg.allowPatientSignup !== false,
    allowTherapistSignup: cfg.allowTherapistSignup !== false,
    requireTherapistApproval: cfg.requireTherapistApproval !== false,
    practiceName: cfg.practiceName || "Soulful Sensory OT",
    practiceAddress: cfg.practiceAddress || "",
    informationOfficer: cfg.informationOfficer || cfg.adminName || "Cayley Alberts",
    informationOfficerEmail: cfg.informationOfficerEmail || cfg.clinicianEmail || "soulfulsensoryot@gmail.com",
    informationOfficerPhone: cfg.adminPhone || "068 901 4209",
    privacyRequests: [],
  };
}

function readJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw);
  } catch (_) {
    return fallback;
  }
}

function writeJson(key, value) {
  localStorage.setItem(key, JSON.stringify(value));
}

function getUsers() {
  const users = readJson(AUTH_USERS_KEY, []);
  return Array.isArray(users) ? users : [];
}

function practiceServerReady() {
  return typeof SsotBackend !== "undefined" && typeof SsotBackend.isEnabled === "function" && SsotBackend.isEnabled();
}

function saveUsers(users) {
  writeJson(AUTH_USERS_KEY, users);
  if (typeof state !== "undefined" && state.tourCapture) return;
  if (typeof SsotBackend !== "undefined" && typeof SsotBackend.noteChanged === "function") {
    SsotBackend.noteChanged();
  }
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    firstName: user.firstName || "",
    surname: user.surname || "",
    email: user.email,
    alternateEmail: user.alternateEmail || "",
    emailLabel: user.emailLabel || "",
    alternateEmailLabel: user.alternateEmailLabel || "",
    role: user.role,
    status: user.status,
    phone: user.phone || "",
    age: user.age || "",
    notes: user.notes || "",
    questionnaireType: user.questionnaireType || "",
    lifeContext: user.lifeContext || "",
    reasonForReferral: user.reasonForReferral || "",
    expiresAt: user.expiresAt || null,
    inviteToken: user.inviteToken || "",
    createdByUserId: user.createdByUserId || null,
    createdByName: user.createdByName || "",
    createdByEmail: user.createdByEmail || "",
    assessmentId: user.assessmentId || null,
    reportVisibility: user.reportVisibility || "",
    screeningCompletedAt: user.screeningCompletedAt || null,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
    updatedAt: user.updatedAt || null,
  };
}

function createInviteToken() {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

function sharedAccountPassword() {
  const cfg = authConfig();
  return String(cfg.adminPassword || "").trim();
}

function createTemporaryPassword() {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const length = 20;
  const limit = Math.floor(256 / alphabet.length) * alphabet.length;
  const chars = [];
  while (chars.length < length) {
    const bytes = new Uint8Array(length);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) {
      crypto.getRandomValues(bytes);
    } else {
      for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    for (const value of bytes) {
      if (value >= limit) continue;
      chars.push(alphabet[value % alphabet.length]);
      if (chars.length === length) break;
    }
  }
  return [0, 4, 8, 12, 16].map((start) => chars.slice(start, start + 4).join("")).join("-");
}

async function applySharedPassword(user, password) {
  if (!user || user.passwordCustomized || user.role === AUTH_ROLES.patient) return false;
  let changed = false;
  if (!user.salt) {
    user.salt = createSalt();
    changed = true;
  }
  const passwordHash = await hashPassword(password, user.salt);
  if (user.passwordHash !== passwordHash) {
    user.passwordHash = passwordHash;
    changed = true;
  }
  if (user.role === AUTH_ROLES.patient && user.temporaryPassword !== password) {
    user.temporaryPassword = password;
    changed = true;
  }
  return changed;
}

function addDaysFromNow(days) {
  const date = new Date();
  date.setTime(date.getTime() + Number(days) * 24 * 60 * 60 * 1000);
  return date.toISOString();
}

function findUserByInviteToken(token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  return getUsers().find((u) => u.inviteToken && u.inviteToken === raw) || null;
}

function isPatientAssignmentExpired(user) {
  if (!user?.expiresAt) return false;
  const expires = Date.parse(user.expiresAt);
  return Number.isFinite(expires) && expires < Date.now();
}

async function ensureAdminSeed() {
  if (practiceServerReady()) return;
  const cfg = authConfig();
  const email = normalizeEmail(cfg.adminEmail || "soulfulsensoryot@gmail.com");
  const password = sharedAccountPassword();
  const name = String(cfg.adminName || "Cayley Alberts");
  const users = getUsers();
  const existing = users.find(
    (u) => u.role === AUTH_ROLES.admin || (u.email === email && u.role !== AUTH_ROLES.patient)
  );

  let changed = false;
  if (!existing) {
    if (password.length < 8) return;
    const salt = createSalt();
    const passwordHash = await hashPassword(password, salt);
    users.push({
      id: createId(),
      name,
      email,
      role: AUTH_ROLES.admin,
      status: AUTH_STATUS.active,
      phone: cfg.adminPhone || "068 901 4209",
      notes: "Primary practice administrator",
      salt,
      passwordHash,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      updatedAt: null,
    });
    changed = true;
  } else if (existing.role !== AUTH_ROLES.admin || existing.status !== AUTH_STATUS.active) {
    existing.role = AUTH_ROLES.admin;
    existing.status = AUTH_STATUS.active;
    existing.updatedAt = new Date().toISOString();
    changed = true;
  }
  if (changed) saveUsers(users);
}

function getSettings() {
  const stored = readJson(AUTH_SETTINGS_KEY, null);
  return { ...defaultSettings(), ...(stored && typeof stored === "object" ? stored : {}) };
}

function saveSettings(partial) {
  const next = { ...getSettings(), ...partial, updatedAt: new Date().toISOString() };
  writeJson(AUTH_SETTINGS_KEY, next);
  return next;
}

const STAFF_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

function isStaffRole(role) {
  return role === AUTH_ROLES.therapist || role === AUTH_ROLES.admin;
}

function readSessionRecord(storage) {
  try {
    const raw = storage.getItem(AUTH_SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session?.userId) return null;
    if (session.expiresAt) {
      const expires = Date.parse(session.expiresAt);
      if (!Number.isFinite(expires) || expires < Date.now()) {
        storage.removeItem(AUTH_SESSION_KEY);
        return null;
      }
    }
    return session;
  } catch (_) {
    return null;
  }
}

function getSession() {
  return readSessionRecord(localStorage) || readSessionRecord(sessionStorage);
}

function setSession(userId, role) {
  const user = getUsers().find((entry) => entry.id === userId);
  const staff = isStaffRole(role || user?.role);
  const record = {
    userId,
    startedAt: new Date().toISOString(),
    expiresAt: staff ? new Date(Date.now() + STAFF_SESSION_TTL_MS).toISOString() : null,
  };
  if (staff) {
    localStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(record));
    sessionStorage.removeItem(AUTH_SESSION_KEY);
    return;
  }
  sessionStorage.setItem(AUTH_SESSION_KEY, JSON.stringify(record));
  localStorage.removeItem(AUTH_SESSION_KEY);
}

function clearSession() {
  sessionStorage.removeItem(AUTH_SESSION_KEY);
  localStorage.removeItem(AUTH_SESSION_KEY);
}

function getCurrentUser() {
  const session = getSession();
  if (!session) return null;
  const user = getUsers().find((u) => u.id === session.userId);
  if (!user || user.status === AUTH_STATUS.disabled) {
    clearSession();
    return null;
  }
  return publicUser(user);
}

function isLoggedIn() {
  return Boolean(getCurrentUser());
}

function hasRole(...roles) {
  const user = getCurrentUser();
  return Boolean(user && roles.includes(user.role));
}

function canAccessClinicianTools() {
  const user = getCurrentUser();
  return Boolean(
    user &&
      user.status === AUTH_STATUS.active &&
      (user.role === AUTH_ROLES.admin || user.role === AUTH_ROLES.therapist)
  );
}

function findUserByEmail(email) {
  const normalized = normalizeEmail(email);
  return getUsers().find((u) => u.email === normalized) || null;
}

function findStaffByEmail(email) {
  const normalized = normalizeEmail(email);
  return getUsers().find((u) => u.email === normalized && u.role !== AUTH_ROLES.patient) || null;
}

/** When several accounts share an email, the matching password chooses the questionnaire. */
function pickLoginAccount(authenticated) {
  if (!authenticated.length) return null;
  const staff = authenticated.filter((u) => u.role !== AUTH_ROLES.patient);
  const pool = staff.length ? staff : authenticated;
  const active = pool.filter((u) => u.status === AUTH_STATUS.active);
  const ranked = (active.length ? active : pool)
    .slice()
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return ranked[0] || null;
}

async function registerUser({ name, email, password, role, phone = "" }) {
  await ensureAdminSeed();
  const settings = getSettings();
  const normalizedEmail = normalizeEmail(email);
  const trimmedName = String(name || "").trim();
  const trimmedPassword = String(password || "").trim() || sharedAccountPassword();
  const requestedRole = role === AUTH_ROLES.therapist ? AUTH_ROLES.therapist : AUTH_ROLES.patient;

  if (!trimmedName) return { ok: false, error: "Please enter your name." };
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  if (trimmedPassword.length < 8) {
    return { ok: false, error: "Password must be at least 8 characters." };
  }
  if (requestedRole === AUTH_ROLES.patient && !settings.allowPatientSignup) {
    return { ok: false, error: "Patient registration is currently closed." };
  }
  if (requestedRole === AUTH_ROLES.therapist && !settings.allowTherapistSignup) {
    return { ok: false, error: "Therapist registration is currently closed." };
  }
  if (findUserByEmail(normalizedEmail)) {
    return { ok: false, error: "An account with this email already exists." };
  }

  if (practiceServerReady() && requestedRole === AUTH_ROLES.therapist) {
    try {
      const remote = await SsotBackend.register({
        name: trimmedName,
        email: normalizedEmail,
        password: trimmedPassword,
        role: requestedRole,
        phone: String(phone || "").trim(),
      });
      if (!remote?.ok || !remote.user) {
        return { ok: false, error: remote?.error || "Could not create the account." };
      }
      if (remote.user.id && remote.user.status === AUTH_STATUS.active) setSession(remote.user.id);
      return {
        ok: true,
        user: remote.user,
        pending: Boolean(remote.pending || remote.user.status === AUTH_STATUS.pending),
      };
    } catch (err) {
      return { ok: false, error: err?.message || "Could not reach the practice server." };
    }
  }

  const salt = createSalt();
  const passwordHash = await hashPassword(trimmedPassword, salt);
  const needsApproval =
    requestedRole === AUTH_ROLES.therapist && settings.requireTherapistApproval;

  const user = {
    id: createId(),
    name: trimmedName,
    email: normalizedEmail,
    role: requestedRole,
    status: needsApproval ? AUTH_STATUS.pending : AUTH_STATUS.active,
    phone: String(phone || "").trim(),
    notes: "",
    salt,
    passwordHash,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    updatedAt: null,
  };

  const users = getUsers();
  users.push(user);
  saveUsers(users);

  if (user.status === AUTH_STATUS.active) {
    setSession(user.id);
    user.lastLoginAt = new Date().toISOString();
    saveUsers(users);
  }

  return {
    ok: true,
    user: publicUser(user),
    pending: user.status === AUTH_STATUS.pending,
  };
}

async function loginWithInviteToken(token) {
  const inviteToken = String(token || "").trim();
  if (!inviteToken) return { ok: false, error: "This questionnaire link is not valid." };
  if (practiceServerReady()) {
    try {
      const remote = await SsotBackend.loginWithInvite(inviteToken);
      if (!remote?.ok || !remote.user?.id) {
        return { ok: false, error: remote?.error || "This questionnaire link is not valid." };
      }
      setSession(remote.user.id);
      return { ok: true, user: remote.user };
    } catch (err) {
      return { ok: false, error: err?.message || "Could not reach the practice server." };
    }
  }
  const user = findUserByInviteToken(inviteToken);
  if (!user || user.role !== AUTH_ROLES.patient) {
    return { ok: false, error: "This questionnaire link is not valid." };
  }
  if (isPatientAssignmentExpired(user)) {
    return { ok: false, error: "This questionnaire invitation has expired." };
  }
  if (user.status !== AUTH_STATUS.active) {
    return { ok: false, error: "This account is not active." };
  }
  setSession(user.id);
  return { ok: true, user: publicUser(user) };
}

async function loginUser({ email, password, inviteToken = "" }) {
  await ensureAdminSeed();
  const normalizedEmail = normalizeEmail(email);
  const trimmedPassword = String(password || "");
  const token = String(inviteToken || "").trim();
  if (practiceServerReady()) {
    try {
      const remote = await SsotBackend.login(normalizedEmail, trimmedPassword, token);
      if (!remote?.ok || !remote.user?.id) {
        return { ok: false, error: remote?.error || "Incorrect email or password." };
      }
      setSession(remote.user.id);
      return { ok: true, user: remote.user };
    } catch (err) {
      return { ok: false, error: err?.message || "Could not reach the practice server." };
    }
  }
  const users = getUsers();
  let candidates = users.filter((u) => u.email === normalizedEmail);
  if (token) {
    const invited = users.find((u) => u.inviteToken && u.inviteToken === token);
    if (!invited || invited.role !== AUTH_ROLES.patient) {
      return { ok: false, error: "This questionnaire link is not valid." };
    }
    if (invited.email !== normalizedEmail) {
      return { ok: false, error: "Use the email and password sent for this questionnaire." };
    }
    if (isPatientAssignmentExpired(invited)) {
      return { ok: false, error: "This questionnaire invitation has expired." };
    }
    if (!(await passwordMatchesLocal(trimmedPassword, invited))) {
      let otherMatch = false;
      for (const candidate of users) {
        if (candidate.id === invited.id || candidate.email !== normalizedEmail) continue;
        if (await passwordMatchesLocal(trimmedPassword, candidate)) {
          otherMatch = true;
          break;
        }
      }
      if (otherMatch) {
        return {
          ok: false,
          error:
            "That password is for a different questionnaire sent to this email. Use the password in the email for this link.",
        };
      }
      return { ok: false, error: "Incorrect email or password." };
    }
    candidates = [invited];
  }
  if (!candidates.length) return { ok: false, error: "Incorrect email or password." };

  const authenticated = [];
  for (const candidate of candidates) {
    if (await passwordMatchesLocal(trimmedPassword, candidate)) authenticated.push(candidate);
  }
  const user = pickLoginAccount(authenticated);
  if (!user) return { ok: false, error: "Incorrect email or password." };
  if (!String(user.passwordHash || "").startsWith("pbkdf2:")) {
    user.passwordHash = await hashPassword(trimmedPassword, user.salt);
  }
  if (user.status === AUTH_STATUS.pending) {
    return {
      ok: false,
      error: "This therapist account is awaiting admin approval.",
    };
  }
  if (user.status === AUTH_STATUS.disabled) {
    return { ok: false, error: "This account has been disabled. Contact the admin." };
  }

  user.lastLoginAt = new Date().toISOString();
  if (user.temporaryPassword) delete user.temporaryPassword;
  saveUsers(users);
  setSession(user.id);
  return { ok: true, user: publicUser(user) };
}

function resolveQuestionnaireAssignment(type, lifeContext = "") {
  const raw = String(type || "").trim();
  const context = String(lifeContext || "").trim();
  const assignments = {
    "adult-home": { questionnaireType: "adult", lifeContext: "home" },
    "adult-work": { questionnaireType: "adult", lifeContext: "work" },
    "teen-home": { questionnaireType: "teen", lifeContext: "home" },
    "teen-school": { questionnaireType: "teen", lifeContext: "school" },
    parent: { questionnaireType: "parent", lifeContext: "" },
    couple: { questionnaireType: "couple", lifeContext: "" },
    adult: {
      questionnaireType: "adult",
      lifeContext: context === "work" || context === "home" ? context : "",
    },
    teen: {
      questionnaireType: "teen",
      lifeContext: context === "school" || context === "home" ? context : "",
    },
  };
  return assignments[raw] || null;
}

/**
 * Therapist/admin creates a patient account and assigns a questionnaire.
 * The same email can be used again, including for a different questionnaire.
 * Does not sign in as the patient. All questionnaire types expire after `expiryDays`.
 */
async function createPatientAccount({
  firstName,
  surname,
  email,
  alternateEmail = "",
  phone,
  age,
  questionnaireType,
  lifeContext = "",
  reasonForReferral,
  createdByUserId = null,
  reportVisibility = "",
  expiryDays = 14,
  assessmentId = null,
}) {
  await ensureAdminSeed();
  const actor = getCurrentUser();
  if (
    !actor ||
    actor.status !== AUTH_STATUS.active ||
    (actor.role !== AUTH_ROLES.admin && actor.role !== AUTH_ROLES.therapist)
  ) {
    return { ok: false, error: "Sign in as a therapist to create a patient account." };
  }

  const trimmedFirst = String(firstName || "").trim();
  const trimmedSurname = String(surname || "").trim();
  const fullName = [trimmedFirst, trimmedSurname].filter(Boolean).join(" ");
  const isTeen = resolveQuestionnaireAssignment(String(questionnaireType || "").trim(), lifeContext)?.questionnaireType === "teen";
  let normalizedEmail = normalizeEmail(email);
  let normalizedAlternate = normalizeEmail(alternateEmail);
  const trimmedPhone = String(phone || "").trim();
  const trimmedAge = String(age || "").trim();
  const trimmedReason = String(reasonForReferral || "").trim();
  const type = String(questionnaireType || "").trim();
  const resolved = resolveQuestionnaireAssignment(type, lifeContext);
  if (!resolved) {
    return { ok: false, error: "Please choose a questionnaire type." };
  }

  if (!trimmedFirst) return { ok: false, error: "Please enter the patient’s name." };
  if (!trimmedSurname) return { ok: false, error: "Please enter the patient’s surname." };
  const emailPattern = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  if (isTeen && !normalizedEmail && normalizedAlternate) {
    normalizedEmail = normalizedAlternate;
    normalizedAlternate = "";
  }
  if (normalizedAlternate && normalizedAlternate === normalizedEmail) normalizedAlternate = "";
  if (!normalizedEmail || !emailPattern.test(normalizedEmail)) {
    return {
      ok: false,
      error: isTeen
        ? "Enter the teen’s email, the parent’s email, or both."
        : "Please enter a valid email address.",
    };
  }
  if (normalizedAlternate && !emailPattern.test(normalizedAlternate)) {
    return { ok: false, error: "Please enter a valid second email address." };
  }
  if (!trimmedPhone) return { ok: false, error: "Please enter a contact number." };
  const ageNumber = Number(trimmedAge);
  if (trimmedAge && (!Number.isFinite(ageNumber) || ageNumber < 0 || ageNumber > 120)) {
    return { ok: false, error: "Please enter a valid age, or leave it blank." };
  }
  if (!trimmedReason) return { ok: false, error: "Please enter the reason for referral." };
  if (findStaffByEmail(normalizedEmail) || (normalizedAlternate && findStaffByEmail(normalizedAlternate))) {
    return {
      ok: false,
      error: "This email is used for a therapist or admin sign-in. Use the email the questionnaire should be sent to.",
    };
  }
  const emailLabel = isTeen ? (normalizeEmail(email) ? "teen" : "parent") : "";
  const alternateEmailLabel = normalizedAlternate ? (isTeen ? "parent" : "second") : "";

  const password = createTemporaryPassword();
  const salt = createSalt();
  const passwordHash = await hashPassword(password, salt);
  const days = Math.max(1, Number(expiryDays) || 14);
  const now = new Date().toISOString();

  const user = {
    id: createId(),
    name: fullName,
    firstName: trimmedFirst,
    surname: trimmedSurname,
    email: normalizedEmail,
    alternateEmail: normalizedAlternate,
    emailLabel,
    alternateEmailLabel,
    role: AUTH_ROLES.patient,
    status: AUTH_STATUS.active,
    phone: trimmedPhone,
    age: trimmedAge ? String(Math.round(ageNumber)) : "",
    notes: "",
    questionnaireType: resolved.questionnaireType,
    lifeContext: resolved.lifeContext,
    reasonForReferral: trimmedReason,
    expiresAt: addDaysFromNow(days),
    inviteToken: createInviteToken(),
    createdByUserId: createdByUserId || actor.id,
    assessmentId: assessmentId || null,
    reportVisibility: String(reportVisibility || "").trim(),
    passwordCustomized: true,
    temporaryPassword: password,
    salt,
    passwordHash,
    createdAt: now,
    lastLoginAt: null,
    updatedAt: now,
  };

  const users = getUsers();
  users.push(user);
  saveUsers(users);

  return {
    ok: true,
    user: publicUser(user),
    password,
    expiryDays: days,
  };
}

async function setPatientDeliveryEmail(userId, email) {
  const actor = getCurrentUser();
  if (!actor || (actor.role !== AUTH_ROLES.admin && actor.role !== AUTH_ROLES.therapist)) {
    return { ok: false, error: "Sign in as a therapist to choose where this questionnaire is sent." };
  }
  const chosen = normalizeEmail(email);
  if (!chosen || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(chosen)) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  if (findStaffByEmail(chosen)) {
    return {
      ok: false,
      error: "This email is used for a therapist or admin sign-in. Use the email the questionnaire should be sent to.",
    };
  }
  const users = getUsers();
  const user = users.find((entry) => entry.id === userId);
  if (!user || user.role !== AUTH_ROLES.patient) {
    return { ok: false, error: "Patient account not found." };
  }
  if (user.email === chosen) return { ok: true, user: publicUser(user) };
  if (normalizeEmail(user.alternateEmail) !== chosen) {
    return { ok: false, error: "Choose the teen’s email or the parent’s email saved for this questionnaire." };
  }
  const previousEmail = user.email;
  const previousLabel = user.emailLabel || "";
  user.email = chosen;
  user.emailLabel = user.alternateEmailLabel || "";
  user.alternateEmail = previousEmail;
  user.alternateEmailLabel = previousLabel;
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return { ok: true, user: publicUser(user) };
}

async function resetPatientPassword(userId) {
  const actor = getCurrentUser();
  if (
    !actor ||
    (actor.role !== AUTH_ROLES.admin && actor.role !== AUTH_ROLES.therapist)
  ) {
    return { ok: false, error: "Only a therapist can reset a patient password." };
  }
  const users = getUsers();
  const user = users.find((entry) => entry.id === userId);
  if (!user || user.role !== AUTH_ROLES.patient) {
    return { ok: false, error: "Patient account not found." };
  }
  const password = createTemporaryPassword();
  const salt = createSalt();
  user.salt = salt;
  user.passwordHash = await hashPassword(password, salt);
  delete user.temporaryPassword;
  user.passwordCustomized = true;
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return { ok: true, user: publicUser(user), password };
}

function markPatientScreeningComplete(userId) {
  const users = getUsers();
  const user = users.find((entry) => entry.id === userId);
  if (!user || user.role !== AUTH_ROLES.patient) {
    return { ok: false, error: "Patient account not found." };
  }
  if (!user.screeningCompletedAt) {
    user.screeningCompletedAt = new Date().toISOString();
    user.updatedAt = user.screeningCompletedAt;
    saveUsers(users);
  }
  return { ok: true, user: publicUser(user) };
}

function setPatientAssessmentId(userId, assessmentId) {
  const users = getUsers();
  const user = users.find((entry) => entry.id === userId);
  if (!user) return { ok: false, error: "User not found." };
  user.assessmentId = assessmentId || null;
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return { ok: true, user: publicUser(user) };
}

const RESET_TOKEN_TTL_MS = 24 * 60 * 60 * 1000;

function createResetToken() {
  const bytes = new Uint8Array(32);
  if (typeof crypto !== "undefined" && crypto.getRandomValues) {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

async function hashResetToken(token) {
  return hashPassword(String(token || ""), "ssot-reset");
}

async function hashSignInToken(token) {
  return hashPassword(String(token || ""), "ssot-signin");
}

function canReceivePasswordReset(user) {
  if (!user) return false;
  if (user.status !== AUTH_STATUS.active) return false;
  return user.role === AUTH_ROLES.therapist || user.role === AUTH_ROLES.admin;
}

/**
 * Creates a one-time reset token for an active therapist/admin account.
 * Always returns ok for a valid email so the UI does not reveal whether the account exists.
 * The raw token is only included when a mailer should actually send the link.
 */
async function requestPasswordReset({ email }) {
  await ensureAdminSeed();
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { ok: false, error: "Please enter a valid email address." };
  }

  const users = getUsers();
  const user =
    users.find((entry) => entry.email === normalizedEmail && entry.role !== AUTH_ROLES.patient) ||
    users.find((entry) => entry.email === normalizedEmail);
  if (!canReceivePasswordReset(user)) {
    return { ok: true, sent: false };
  }

  const token = createResetToken();
  user.resetTokenHash = await hashResetToken(token);
  user.resetTokenExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
  user.updatedAt = new Date().toISOString();
  saveUsers(users);

  return {
    ok: true,
    sent: true,
    token,
    email: user.email,
    name: user.name,
    user: publicUser(user),
  };
}

async function findUserByResetToken(token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const tokenHash = await hashResetToken(raw);
  const users = getUsers();
  const user = users.find((entry) => entry.resetTokenHash && entry.resetTokenHash === tokenHash);
  if (!user) return null;
  const expires = Date.parse(user.resetTokenExpiresAt || "");
  if (!Number.isFinite(expires) || expires < Date.now()) {
    return { expired: true, user };
  }
  return { expired: false, user };
}

async function peekPasswordReset(token) {
  const match = await findUserByResetToken(token);
  if (!match || match.expired) {
    return {
      ok: false,
      error: match?.expired
        ? "This reset link has expired. Please request a new one."
        : "This reset link is invalid or has already been used.",
    };
  }
  return { ok: true, user: publicUser(match.user) };
}

async function completePasswordReset({ token, password }) {
  const trimmedPassword = String(password || "");
  if (trimmedPassword.length < 8) {
    return { ok: false, error: "Password must be at least 8 characters." };
  }
  const match = await findUserByResetToken(token);
  if (!match || match.expired) {
    return {
      ok: false,
      error: match?.expired
        ? "This reset link has expired. Please request a new one."
        : "This reset link is invalid or has already been used.",
    };
  }

  const users = getUsers();
  const user = users.find((entry) => entry.id === match.user.id);
  if (!user) return { ok: false, error: "This reset link is invalid or has already been used." };

  const salt = createSalt();
  user.salt = salt;
  user.passwordHash = await hashPassword(trimmedPassword, salt);
  user.resetTokenHash = null;
  user.resetTokenExpiresAt = null;
  user.passwordCustomized = true;
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  clearSession();
  return { ok: true, user: publicUser(user) };
}

/**
 * Emails a one-time sign-in link for an active therapist or admin account.
 * A matching patient account is ignored. Unknown emails still return ok.
 */
async function requestSignInLink({ email }) {
  await ensureAdminSeed();
  const normalizedEmail = normalizeEmail(email);
  if (!normalizedEmail || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalizedEmail)) {
    return { ok: false, error: "Please enter a valid email address." };
  }
  if (practiceServerReady()) {
    try {
      const remote = await SsotBackend.requestSignInLink(normalizedEmail);
      if (!remote?.ok) {
        return { ok: false, error: remote?.error || "Could not create a sign-in link." };
      }
      return remote;
    } catch (err) {
      return { ok: false, error: err?.message || "Could not reach the practice server." };
    }
  }

  const users = getUsers();
  const user =
    users.find((entry) => entry.email === normalizedEmail && entry.role !== AUTH_ROLES.patient) ||
    users.find((entry) => entry.email === normalizedEmail);
  if (!canReceivePasswordReset(user)) {
    return { ok: true, sent: false };
  }

  const token = createResetToken();
  user.signInTokenHash = await hashSignInToken(token);
  user.signInTokenExpiresAt = new Date(Date.now() + RESET_TOKEN_TTL_MS).toISOString();
  user.updatedAt = new Date().toISOString();
  saveUsers(users);
  return {
    ok: true,
    sent: true,
    emailed: false,
    token,
    email: user.email,
    name: user.name,
  };
}

async function findUserBySignInToken(token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const tokenHash = await hashSignInToken(raw);
  const users = getUsers();
  const user = users.find((entry) => entry.signInTokenHash && entry.signInTokenHash === tokenHash);
  if (!user) return null;
  const expires = Date.parse(user.signInTokenExpiresAt || "");
  if (!Number.isFinite(expires) || expires < Date.now()) {
    return { expired: true, user };
  }
  return { expired: false, user };
}

async function completeSignInLink(token) {
  const raw = String(token || "").trim();
  if (!raw) {
    return { ok: false, error: "This sign-in link is invalid or has already been used." };
  }
  if (practiceServerReady()) {
    try {
      const remote = await SsotBackend.completeSignInLink(raw);
      if (!remote?.ok || !remote.user?.id) {
        return {
          ok: false,
          error: remote?.error || "This sign-in link is invalid or has already been used.",
        };
      }
      setSession(remote.user.id, remote.user.role);
      return { ok: true, user: remote.user };
    } catch (err) {
      return { ok: false, error: err?.message || "Could not reach the practice server." };
    }
  }

  const match = await findUserBySignInToken(raw);
  if (!match || match.expired || !canReceivePasswordReset(match.user)) {
    return {
      ok: false,
      error: match?.expired
        ? "This sign-in link has expired. Please request a new one."
        : "This sign-in link is invalid or has already been used.",
    };
  }
  const users = getUsers();
  const user = users.find((entry) => entry.id === match.user.id);
  if (!user) return { ok: false, error: "This sign-in link is invalid or has already been used." };
  user.signInTokenHash = null;
  user.signInTokenExpiresAt = null;
  user.lastLoginAt = new Date().toISOString();
  user.updatedAt = user.lastLoginAt;
  saveUsers(users);
  setSession(user.id, user.role);
  return { ok: true, user: publicUser(user) };
}

function logoutUser() {
  clearSession();
  if (typeof SsotBackend !== "undefined" && typeof SsotBackend.clearSession === "function") {
    SsotBackend.clearSession();
  }
}

function patientTemporaryPassword(userId) {
  const actor = getCurrentUser();
  if (!actor || (actor.role !== AUTH_ROLES.admin && actor.role !== AUTH_ROLES.therapist)) return "";
  const user = getUsers().find((entry) => entry.id === userId);
  if (!user || user.role !== AUTH_ROLES.patient) return "";
  return String(user.temporaryPassword || "");
}

function listUsers() {
  return getUsers()
    .map(publicUser)
    .sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)));
}

function getUserStats() {
  const users = listUsers();
  return {
    total: users.length,
    patients: users.filter((u) => u.role === AUTH_ROLES.patient).length,
    therapists: users.filter((u) => u.role === AUTH_ROLES.therapist).length,
    admins: users.filter((u) => u.role === AUTH_ROLES.admin).length,
    pending: users.filter((u) => u.status === AUTH_STATUS.pending).length,
    active: users.filter((u) => u.status === AUTH_STATUS.active).length,
    disabled: users.filter((u) => u.status === AUTH_STATUS.disabled).length,
  };
}

function updateUserById(userId, patch) {
  const users = getUsers();
  const index = users.findIndex((u) => u.id === userId);
  if (index === -1) return { ok: false, error: "User not found." };

  const current = getCurrentUser();
  const target = users[index];

  if (patch.role && !Object.values(AUTH_ROLES).includes(patch.role)) {
    return { ok: false, error: "Invalid role." };
  }
  if (patch.status && !Object.values(AUTH_STATUS).includes(patch.status)) {
    return { ok: false, error: "Invalid status." };
  }

  // Keep at least one active admin.
  if (
    target.role === AUTH_ROLES.admin &&
    ((patch.role && patch.role !== AUTH_ROLES.admin) ||
      (patch.status && patch.status !== AUTH_STATUS.active))
  ) {
    const otherAdmins = users.filter(
      (u) => u.id !== userId && u.role === AUTH_ROLES.admin && u.status === AUTH_STATUS.active
    );
    if (otherAdmins.length === 0) {
      return { ok: false, error: "You must keep at least one active admin account." };
    }
  }

  if (typeof patch.name === "string") target.name = patch.name.trim() || target.name;
  if (typeof patch.firstName === "string") target.firstName = patch.firstName.trim();
  if (typeof patch.surname === "string") target.surname = patch.surname.trim();
  if (typeof patch.phone === "string") target.phone = patch.phone.trim();
  if (typeof patch.age === "string" || typeof patch.age === "number") {
    target.age = String(patch.age).trim();
  }
  if (typeof patch.notes === "string") target.notes = patch.notes.trim();
  if (typeof patch.reasonForReferral === "string") {
    target.reasonForReferral = patch.reasonForReferral.trim();
  }
  if (typeof patch.questionnaireType === "string") {
    target.questionnaireType = patch.questionnaireType.trim();
  }
  if (typeof patch.lifeContext === "string") target.lifeContext = patch.lifeContext.trim();
  if (typeof patch.expiresAt === "string") target.expiresAt = patch.expiresAt;
  if (typeof patch.reportVisibility === "string") target.reportVisibility = patch.reportVisibility.trim();
  if (typeof patch.assessmentId === "string") target.assessmentId = patch.assessmentId;
  if (patch.role) target.role = patch.role;
  if (patch.status) target.status = patch.status;
  target.updatedAt = new Date().toISOString();

  saveUsers(users);

  if (current?.id === userId && target.status === AUTH_STATUS.disabled) {
    clearSession();
  }

  return { ok: true, user: publicUser(target) };
}

function deleteUserById(userId) {
  const users = getUsers();
  const target = users.find((u) => u.id === userId);
  if (!target) return { ok: false, error: "User not found." };

  if (target.role === AUTH_ROLES.admin) {
    const otherAdmins = users.filter(
      (u) => u.id !== userId && u.role === AUTH_ROLES.admin && u.status === AUTH_STATUS.active
    );
    if (otherAdmins.length === 0) {
      return { ok: false, error: "You cannot delete the last admin account." };
    }
  }

  const next = users.filter((u) => u.id !== userId);
  saveUsers(next);

  const current = getCurrentUser();
  if (current?.id === userId) clearSession();

  return { ok: true };
}

function roleLabel(role) {
  if (role === AUTH_ROLES.admin) return "Admin";
  if (role === AUTH_ROLES.therapist) return "Therapist";
  return "Patient";
}

function statusLabel(status) {
  if (status === AUTH_STATUS.pending) return "Pending";
  if (status === AUTH_STATUS.disabled) return "Disabled";
  return "Active";
}

function formatAuthDate(iso) {
  if (!iso) return "—";
  try {
    return new Date(iso).toLocaleString(undefined, {
      year: "numeric",
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch (_) {
    return "—";
  }
}

const Auth = {
  ROLES: AUTH_ROLES,
  STATUS: AUTH_STATUS,
  ensureAdminSeed,
  getSettings,
  saveSettings,
  getCurrentUser,
  isLoggedIn,
  hasRole,
  canAccessClinicianTools,
  registerUser,
  createPatientAccount,
  setPatientDeliveryEmail,
  patientTemporaryPassword,
  resetPatientPassword,
  markPatientScreeningComplete,
  setPatientAssessmentId,
  findUserByInviteToken,
  isPatientAssignmentExpired,
  loginUser,
  loginWithInviteToken,
  logoutUser,
  requestPasswordReset,
  peekPasswordReset,
  completePasswordReset,
  requestSignInLink,
  completeSignInLink,
  listUsers,
  getUserStats,
  updateUserById,
  deleteUserById,
  roleLabel,
  statusLabel,
  formatAuthDate,
  publicUser,
};
