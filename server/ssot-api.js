/**
 * Shared patient store + Gmail sending for Soulful Sensory OT.
 * Used by the Netlify function and the local Node server.
 */
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");

const ROLES = Object.freeze({
  admin: "admin",
  therapist: "therapist",
  patient: "patient",
});
const STATUS = Object.freeze({
  active: "active",
  pending: "pending",
  disabled: "disabled",
});

const { buildEmailHtml, emailAttachments, questionnaireLinkText } = require("./email-layout");
const { therapistSummaryAttachment, coupleScoreSummaryAttachment } = require("./therapist-summary");
const {
  fullReportAttachments,
  renderFullReportPdf,
  renderCombinedCoupleReportPdf,
  reportFilename,
  combinedCoupleFilename,
} = require("./full-report-pdf");
const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000;
const STAFF_SESSION_TTL_MS = 2 * 60 * 60 * 1000;
const RESET_TTL_MS = 24 * 60 * 60 * 1000;
const DATA_DIR = path.join(__dirname, "..", "data");
const FILE_STORE_PATH = process.env.SSOT_STORE_PATH || path.join(DATA_DIR, "store.json");

const PRACTICE_NOTIFY_EMAIL = "soulfulsensoryot@gmail.com";
const PRACTICE_NOTICE_RETRY_MS = 21 * 24 * 60 * 60 * 1000;

function clinicianEmail() {
  return normalizeEmail(
    process.env.CLINICIAN_EMAIL || process.env.GMAIL_USER || PRACTICE_NOTIFY_EMAIL
  );
}

function practiceNotifyEmail() {
  return PRACTICE_NOTIFY_EMAIL;
}

function normalizeEmail(email) {
  return String(email || "")
    .trim()
    .toLowerCase();
}

function createId(prefix = "id") {
  if (typeof crypto.randomUUID === "function") return crypto.randomUUID();
  return `${prefix}_${Date.now().toString(36)}_${crypto.randomBytes(6).toString("hex")}`;
}

function createSalt() {
  return crypto.randomBytes(16).toString("hex");
}

function hashPassword(password, salt) {
  const hash = crypto.scryptSync(String(password), String(salt), 32, { N: 16384, r: 8, p: 1 });
  return `scrypt:${hash.toString("hex")}`;
}

function legacySha256(password, salt) {
  return crypto.createHash("sha256").update(`${salt}:${password}`).digest("hex");
}

function passwordMatches(password, salt, stored) {
  const value = String(stored || "");
  if (value.startsWith("scrypt:")) {
    const expected = Buffer.from(value.slice(7), "hex");
    const actual = crypto.scryptSync(String(password), String(salt), 32, { N: 16384, r: 8, p: 1 });
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }
  if (value.startsWith("pbkdf2:")) {
    const expected = Buffer.from(value.slice(7), "hex");
    const actual = crypto.pbkdf2Sync(String(password), String(salt), 120000, 32, "sha256");
    if (expected.length !== actual.length) return false;
    return crypto.timingSafeEqual(expected, actual);
  }
  return legacySha256(password, salt) === value;
}

function hashResetToken(token) {
  return hashPassword(String(token || ""), "ssot-reset");
}

function hashSignInToken(token) {
  return hashPassword(String(token || ""), "ssot-signin");
}

function createSessionToken() {
  return crypto.randomBytes(24).toString("hex");
}

function emptyState() {
  return {
    users: [],
    assessments: { version: 1, items: [] },
    coupleSessions: { version: 1, sessions: {} },
    payments: { version: 1, currency: "ZAR", items: [] },
    settings: {},
    sessions: {},
    activityLog: [],
  };
}

function publicUser(user) {
  if (!user) return null;
  return {
    id: user.id,
    name: user.name,
    firstName: user.firstName || "",
    surname: user.surname || "",
    email: user.role === ROLES.patient && user.emailKept === false ? "" : user.email || "",
    alternateEmail:
      user.role === ROLES.patient && user.emailKept === false ? "" : user.alternateEmail || "",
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
    clientCode: user.clientCode || "",
    category: user.role === ROLES.patient ? patientCategory(user) : "",
    grantedTherapistIds: Array.isArray(user.grantedTherapistIds) ? user.grantedTherapistIds.slice() : [],
    emailKept: user.emailKept === true,
    ageGroup: user.ageGroup || "",
    linkConsumedAt: user.linkConsumedAt || null,
    questionnaireTokens: therapistTokenBalance(user),
    questionnaireTokensUsed: user.role === ROLES.therapist ? therapistTokensUsed(user) : null,
    tokenRequestedAt: user.role === ROLES.therapist ? user.tokenRequestedAt || null : null,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
    updatedAt: user.updatedAt || null,
  };
}

/** The signed-in patient can fill their own questionnaire. Answers stay with staff. */
function patientFacingUser(state, user) {
  const pub = publicUser(withCreatorName(state, user));
  if (!pub) return null;
  pub.notes = "";
  pub.phone = "";
  pub.grantedTherapistIds = [];
  pub.createdByEmail = "";
  return pub;
}

function patientFacingSnapshot(state, user) {
  const items = (state.assessments?.items || []).filter((item) => {
    if (!item) return false;
    const owns = item.patientUserId === user.id || item.id === user.assessmentId;
    return owns && !isCompleteAssessment(item);
  });
  const sessions = {};
  for (const [id, session] of Object.entries(state.coupleSessions?.sessions || {})) {
    if (!session) continue;
    const owns = session.patientUserId === user.id || items.some((item) => item.coupleId === id);
    if (!owns) continue;
    const partners = {};
    for (const key of ["a", "b"]) {
      const slot = session.partners?.[key];
      if (!slot) continue;
      partners[key] =
        slot.status === "complete"
          ? { status: slot.status, label: slot.label || "", completedAt: slot.completedAt || null }
          : slot;
    }
    sessions[id] = { ...session, partners };
  }
  return {
    users: [patientFacingUser(state, user)],
    assessments: { version: 1, items },
    coupleSessions: { version: 1, sessions },
    payments: { version: 1, currency: state.payments?.currency || "ZAR", items: [] },
    settings: {},
    replace: false,
  };
}

/** Enough to open the sign-in gate for this link. No record and no answers. */
function linkPreviewUser(user) {
  const hospital = patientCategory(user) === "hospital";
  return {
    id: user.id,
    name: hospital ? user.clientCode || "" : user.name || "",
    firstName: hospital ? "" : user.firstName || "",
    surname: hospital ? "" : user.surname || "",
    email: hospital && user.emailKept !== true ? "" : user.email || "",
    role: user.role,
    status: user.status,
    phone: "",
    notes: "",
    questionnaireType: user.questionnaireType || "",
    lifeContext: user.lifeContext || "",
    expiresAt: user.expiresAt || null,
    inviteToken: user.inviteToken || "",
    clientCode: hospital ? user.clientCode || "" : "",
    category: patientCategory(user),
    reportVisibility: user.reportVisibility || "",
    emailKept: user.emailKept === true,
    assessmentId: user.assessmentId || null,
    age: user.age || "",
    screeningCompletedAt: null,
    linkConsumedAt: null,
    grantedTherapistIds: [],
  };
}

function inviteLinkProblem(user) {
  if (!user || user.role !== ROLES.patient) {
    return { status: 401, error: "This questionnaire link is not valid." };
  }
  if (user.status !== STATUS.active) {
    return { status: 403, error: "This account is not active." };
  }
  if (user.screeningCompletedAt || user.linkConsumedAt) {
    return { status: 403, error: "This questionnaire link has already been used." };
  }
  const expires = Date.parse(user.expiresAt || "") || 0;
  if (expires && expires < Date.now()) {
    return { status: 403, error: "This questionnaire invitation has expired." };
  }
  return null;
}

function findUserByInviteToken(state, token) {
  const inviteToken = String(token || "").trim();
  if (!inviteToken) return null;
  return (state.users || []).find((entry) => entry.inviteToken && entry.inviteToken === inviteToken) || null;
}

function adminEmail() {
  return normalizeEmail(process.env.ADMIN_EMAIL || "soulfulsensoryot@gmail.com");
}

function linkExpiryDays(state) {
  const fromEnv = Number(process.env.LINK_EXPIRY_DAYS);
  if (Number.isFinite(fromEnv) && fromEnv >= 1 && fromEnv <= 365) return Math.round(fromEnv);
  const fromSettings = Number(state?.settings?.linkExpiryDays);
  if (Number.isFinite(fromSettings) && fromSettings >= 1 && fromSettings <= 365) {
    return Math.round(fromSettings);
  }
  return 7;
}

function patientCategory(user) {
  if (!user || user.role !== ROLES.patient) return "";
  return user.category === "hospital" ? "hospital" : "private";
}

function normaliseClientCode(value) {
  return String(value || "").trim().toUpperCase();
}

function nextHospitalClientCode(users) {
  const used = new Set();
  let max = 0;
  for (const entry of users || []) {
    const code = normaliseClientCode(entry && entry.clientCode);
    if (!code) continue;
    used.add(code);
    const match = /^MHF-(\d+)$/.exec(code);
    if (!match) continue;
    const value = Number(match[1]);
    if (Number.isSafeInteger(value) && value > max) max = value;
  }
  let n = max + 1;
  let code = `MHF-${String(n).padStart(4, "0")}`;
  while (used.has(code) && n < max + 100000) {
    n += 1;
    code = `MHF-${String(n).padStart(4, "0")}`;
  }
  if (used.has(code)) code = `MHF-${n}-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
  return code;
}

function ensureUniqueHospitalCode(users, requested) {
  const code = normaliseClientCode(requested);
  const used = new Set();
  for (const entry of users || []) {
    const existing = normaliseClientCode(entry && entry.clientCode);
    if (existing) used.add(existing);
  }
  if (/^[A-Z0-9][A-Z0-9-]{1,31}$/.test(code) && !used.has(code)) return code;
  return nextHospitalClientCode(users);
}

function sameClientCode(user, typed) {
  const code = String(user?.clientCode || "").trim().toUpperCase();
  const value = String(typed || "").trim().toUpperCase();
  return Boolean(code) && code === value;
}

function inviteUsernameMatches(user, typed) {
  if (patientCategory(user) === "hospital" && user.clientCode) return sameClientCode(user, typed);
  return normalizeEmail(user?.email) === normalizeEmail(typed);
}

function canAccessPatient(actor, patient) {
  if (!actor || !patient || patient.role !== ROLES.patient) return false;
  if (actor.status !== STATUS.active) return false;
  if (actor.role === ROLES.admin) return true;
  if (actor.role !== ROLES.therapist) return false;
  if (patientCategory(patient) !== "hospital") return false;
  if (patient.createdByUserId && patient.createdByUserId === actor.id) return true;
  const grants = Array.isArray(patient.grantedTherapistIds) ? patient.grantedTherapistIds : [];
  return grants.includes(actor.id);
}

function enforceSingleAdmin(user) {
  if (!user || user.role !== ROLES.admin) return user;
  if (normalizeEmail(user.email) !== adminEmail()) user.role = ROLES.therapist;
  return user;
}

function appendActivity(state, entry) {
  if (!Array.isArray(state.activityLog)) state.activityLog = [];
  state.activityLog.push({
    id: createId("log"),
    at: new Date().toISOString(),
    actorUserId: entry.actorUserId || "",
    actorName: String(entry.actorName || "").slice(0, 120),
    actorRole: entry.actorRole || "",
    action: String(entry.action || "").slice(0, 60),
    patientUserId: entry.patientUserId || "",
    clientCode: String(entry.clientCode || "").slice(0, 40),
    detail: String(entry.detail || "").slice(0, 240),
  });
  if (state.activityLog.length > 2000) {
    state.activityLog.splice(0, state.activityLog.length - 2000);
  }
}

function migratePractice(state) {
  if (!Array.isArray(state.activityLog)) state.activityLog = [];
  let changed = false;
  const primary = adminEmail();
  for (const user of state.users || []) {
    if (!user) continue;
    if (user.role === ROLES.admin && normalizeEmail(user.email) !== primary) {
      user.role = ROLES.therapist;
      if (!user.status) user.status = STATUS.active;
      user.updatedAt = new Date().toISOString();
      changed = true;
    }
    if (user.role === ROLES.therapist) {
      if (user.questionnaireTokens == null || user.questionnaireTokens === "") {
        user.questionnaireTokens = 0;
        changed = true;
      }
      if (user.questionnaireTokensUsed == null || user.questionnaireTokensUsed === "") {
        user.questionnaireTokensUsed = 0;
        changed = true;
      }
    }
    if (user.role !== ROLES.patient) continue;
    if (user.category !== "private" && user.category !== "hospital") {
      user.category = "private";
      changed = true;
    }
    if (!Array.isArray(user.grantedTherapistIds)) {
      user.grantedTherapistIds = [];
      changed = true;
    }
    if (typeof user.emailKept !== "boolean") {
      user.emailKept = Boolean(normalizeEmail(user.email));
      changed = true;
    }
    if (user.category !== "hospital" && user.clientCode) {
      user.clientCode = "";
      changed = true;
    }
    if ((user.screeningCompletedAt || user.linkConsumedAt) && user.inviteToken) {
      user.linkConsumedAt = user.linkConsumedAt || user.screeningCompletedAt || new Date().toISOString();
      user.inviteToken = "";
      changed = true;
    }
  }
  if (state.settings.allowTherapistSignup !== false) {
    state.settings.allowTherapistSignup = false;
    changed = true;
  }
  if (!state.settings.linkExpiryDays) {
    state.settings.linkExpiryDays = linkExpiryDays(state);
    changed = true;
  }
  return changed;
}

function isStaff(user) {
  return Boolean(
    user &&
      user.status === STATUS.active &&
      (user.role === ROLES.admin || user.role === ROLES.therapist)
  );
}

function newer(a, b) {
  const aTime =
    Date.parse(a?.updatedAt || a?.savedAt || a?.completedAt || a?.createdAt || 0) || 0;
  const bTime =
    Date.parse(b?.updatedAt || b?.savedAt || b?.completedAt || b?.createdAt || 0) || 0;
  return aTime >= bTime;
}

function pruneSessions(state) {
  const now = Date.now();
  const sessions = state.sessions || {};
  for (const [token, session] of Object.entries(sessions)) {
    const expires = Date.parse(session?.expiresAt || "") || 0;
    if (!expires || expires < now) delete sessions[token];
  }
  state.sessions = sessions;
}

function sharedAccountPassword() {
  return String(process.env.ADMIN_PASSWORD || "").trim();
}

function applySharedPassword(user, password) {
  if (!user || user.passwordCustomized || user.role === ROLES.patient) return false;
  let changed = false;
  if (!user.salt) {
    user.salt = createSalt();
    changed = true;
  }
  const passwordHash = hashPassword(password, user.salt);
  if (user.passwordHash !== passwordHash) {
    user.passwordHash = passwordHash;
    changed = true;
  }
  if (user.role === ROLES.patient && user.temporaryPassword !== password) {
    user.temporaryPassword = password;
    changed = true;
  }
  return changed;
}

function syncSharedPasswords() {
  return false;
}

function seedAdmin(state) {
  const email = normalizeEmail(process.env.ADMIN_EMAIL || "soulfulsensoryot@gmail.com");
  const password = sharedAccountPassword();
  const name = String(process.env.ADMIN_NAME || "Cayley Alberts");
  const existing = (state.users || []).find(
    (user) => normalizeEmail(user.email) === email && user.role !== ROLES.patient
  );
  let changed = false;
  if (!existing) {
    if (password.length < 8) return changed;
    const salt = createSalt();
    state.users.push({
      id: createId("user"),
      name,
      email,
      role: ROLES.admin,
      status: STATUS.active,
      phone: process.env.ADMIN_PHONE || "068 901 4209",
      notes: "Primary practice administrator",
      salt,
      passwordHash: hashPassword(password, salt),
      passwordCustomized: true,
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      updatedAt: null,
    });
    return true;
  }
  if (existing.role !== ROLES.admin || existing.status !== STATUS.active) {
    existing.role = ROLES.admin;
    existing.status = STATUS.active;
    existing.updatedAt = new Date().toISOString();
    changed = true;
  }
  return changed;
}

function normalizeState(raw) {
  const state = emptyState();
  if (!raw || typeof raw !== "object") return state;
  state.users = Array.isArray(raw.users) ? raw.users : [];
  if (raw.assessments && Array.isArray(raw.assessments.items)) {
    state.assessments = { version: 1, items: raw.assessments.items };
  } else if (Array.isArray(raw.assessments)) {
    state.assessments = { version: 1, items: raw.assessments };
  }
  if (raw.coupleSessions && typeof raw.coupleSessions.sessions === "object") {
    state.coupleSessions = { version: 1, sessions: raw.coupleSessions.sessions || {} };
  } else if (raw.coupleSessions && typeof raw.coupleSessions === "object") {
    state.coupleSessions = { version: 1, sessions: raw.coupleSessions };
  }
  if (raw.payments && Array.isArray(raw.payments.items)) {
    state.payments = {
      version: 1,
      currency: raw.payments.currency || "ZAR",
      items: raw.payments.items,
    };
  }
  state.settings = raw.settings && typeof raw.settings === "object" ? raw.settings : {};
  state.sessions = raw.sessions && typeof raw.sessions === "object" ? raw.sessions : {};
  state.activityLog = Array.isArray(raw.activityLog) ? raw.activityLog : [];
  return state;
}

function useFileStore() {
  return Boolean(process.env.SSOT_STORE_PATH) || !process.env.NETLIFY;
}

async function loadState() {
  let state;
  if (!useFileStore()) {
    const { getStore } = require("@netlify/blobs");
    const store = getStore("ssot-practice");
    const raw = await store.get("state", { type: "json" });
    state = normalizeState(raw);
  } else {
    try {
      const raw = JSON.parse(fs.readFileSync(FILE_STORE_PATH, "utf8"));
      state = normalizeState(raw);
    } catch (_) {
      state = emptyState();
    }
  }
  const before = state.users.length;
  const passwordsChanged = seedAdmin(state);
  const migrated = migratePractice(state);
  pruneSessions(state);
  if (passwordsChanged || migrated || state.users.length !== before) await saveState(state);
  return state;
}

async function saveState(state) {
  stampCompletedScreenings(state);
  pruneSessions(state);
  if (!useFileStore()) {
    const { getStore } = require("@netlify/blobs");
    const store = getStore("ssot-practice");
    await store.setJSON("state", state);
    return;
  }
  fs.mkdirSync(path.dirname(FILE_STORE_PATH), { recursive: true });
  fs.writeFileSync(FILE_STORE_PATH, JSON.stringify(state, null, 2));
}

function mergeById(existing, incoming) {
  const map = new Map();
  for (const item of existing || []) {
    if (item?.id) map.set(item.id, item);
  }
  for (const item of incoming || []) {
    if (!item?.id) continue;
    const current = map.get(item.id);
    if (current && isCompleteAssessment(current) && !isCompleteAssessment(item)) continue;
    if (!current || newer(item, current)) map.set(item.id, { ...current, ...item });
  }
  return [...map.values()];
}

function coupleSessionBothComplete(state, coupleId) {
  const session = state.coupleSessions?.sessions?.[coupleId];
  if (!session) return false;
  return ["a", "b"].every(
    (partner) => session.partners?.[partner]?.status === "complete" && session.partners[partner].answers
  );
}

function stampCompletedScreenings(state) {
  const now = new Date().toISOString();
  for (const item of state.assessments?.items || []) {
    if (!isCompleteAssessment(item) || !item.patientUserId) continue;
    if (item.respondent === "couple" && !coupleSessionBothComplete(state, item.coupleId)) continue;
    const user = (state.users || []).find((entry) => entry.id === item.patientUserId);
    if (!user) continue;
    const alreadyLogged = Boolean(user.completionLoggedAt);
    if (!user.screeningCompletedAt) {
      user.screeningCompletedAt = item.completedAt || now;
      user.linkConsumedAt = user.linkConsumedAt || user.screeningCompletedAt;
      user.inviteToken = "";
      user.updatedAt = now;
    }
    if (alreadyLogged) continue;
    user.completionLoggedAt = user.screeningCompletedAt || now;
    appendActivity(state, {
      actorUserId: item.completedByUserId || user.createdByUserId || "",
      actorName: "Questionnaire",
      actorRole: "",
      action: "questionnaire.completed",
      patientUserId: user.id,
      clientCode: user.clientCode || "",
      detail: "Questionnaire completed",
    });
  }
}

function isPatientUser(user) {
  return user?.role === ROLES.patient;
}

/**
 * Patient questionnaires may share an email. Each invite stays its own account.
 * Therapist and admin emails stay unique so practice sign-in is not overwritten.
 */
function mergeUserFields(current, incoming, id) {
  const merged = { ...current, ...incoming, id };
  const secrets = [
    "passwordHash",
    "salt",
    "resetTokenHash",
    "resetTokenExpiresAt",
    "signInTokenHash",
    "signInTokenExpiresAt",
  ];
  for (const key of secrets) {
    if (!incoming[key] && current[key]) merged[key] = current[key];
  }
  if (isPatientUser(current) || isPatientUser(incoming)) {
    if (!incoming.category && current.category) merged.category = current.category;
    if (!Array.isArray(incoming.grantedTherapistIds) && Array.isArray(current.grantedTherapistIds)) {
      merged.grantedTherapistIds = current.grantedTherapistIds;
    }
    if (current.createdByUserId) merged.createdByUserId = current.createdByUserId;
    if (incoming.emailKept === false) {
      merged.email = "";
      merged.alternateEmail = "";
      merged.emailKept = false;
    } else if (incoming.emailKept !== true && current.emailKept === true) {
      merged.email = current.email;
      merged.emailKept = true;
    }
    if (current.screeningCompletedAt || current.linkConsumedAt) {
      merged.screeningCompletedAt = current.screeningCompletedAt || merged.screeningCompletedAt;
      merged.linkConsumedAt = current.linkConsumedAt || current.screeningCompletedAt || merged.linkConsumedAt;
      merged.inviteToken = "";
    }
    if (current.linkPasswordIssuedAt) {
      merged.passwordHash = current.passwordHash;
      merged.salt = current.salt;
      merged.linkPasswordIssuedAt = current.linkPasswordIssuedAt;
    }
    if (patientCategory(merged) !== "hospital") merged.clientCode = "";
  } else if (current.role === ROLES.therapist || incoming.role === ROLES.therapist) {
    merged.questionnaireTokens = current.questionnaireTokens;
    merged.questionnaireTokensUsed = current.questionnaireTokensUsed;
    merged.tokenRequestedAt = current.tokenRequestedAt || null;
  }
  enforceSingleAdmin(merged);
  return merged;
}

function mergeUsers(serverUsers, localUsers) {
  const map = new Map();
  const staffByEmail = new Map();
  for (const user of serverUsers || []) {
    if (!user?.id) continue;
    map.set(user.id, user);
    if (!isPatientUser(user) && user.email) staffByEmail.set(normalizeEmail(user.email), user.id);
  }
  for (const user of localUsers || []) {
    if (!user?.id) continue;
    const email = normalizeEmail(user.email);
    let existingId = map.has(user.id) ? user.id : null;
    if (!existingId && !isPatientUser(user) && email) existingId = staffByEmail.get(email) || null;
    if (existingId) {
      const current = map.get(existingId);
      if (newer(user, current)) {
        const merged = mergeUserFields(current, user, existingId);
        if (isPatientUser(merged) && !isPatientUser(current)) continue;
        map.set(existingId, merged);
        if (!isPatientUser(merged) && merged.email) {
          staffByEmail.set(normalizeEmail(merged.email), existingId);
        }
      }
      continue;
    }
    let stored = user;
    if (isPatientUser(user)) {
      stored = { ...user };
      if (stored.category !== "hospital" && stored.category !== "private") stored.category = "private";
      if (stored.category !== "hospital") stored.clientCode = "";
      if (!Array.isArray(stored.grantedTherapistIds)) stored.grantedTherapistIds = [];
      if (stored.emailKept === false) stored.email = "";
    } else {
      enforceSingleAdmin(stored);
    }
    map.set(stored.id, stored);
    if (!isPatientUser(stored) && stored.email) staffByEmail.set(normalizeEmail(stored.email), stored.id);
  }
  return [...map.values()];
}

function pickLoginAccount(authenticated) {
  if (!authenticated.length) return null;
  const staff = authenticated.filter((user) => !isPatientUser(user));
  const pool = staff.length ? staff : authenticated;
  const active = pool.filter((user) => user.status === STATUS.active);
  const ranked = (active.length ? active : pool)
    .slice()
    .sort((a, b) => String(b.createdAt || "").localeCompare(String(a.createdAt || "")));
  return ranked[0] || null;
}

function mergeCoupleSessions(existing, incoming) {
  const merged = { ...(existing || {}) };
  for (const [id, session] of Object.entries(incoming || {})) {
    if (!session || typeof session !== "object") continue;
    const current = merged[id];
    if (!current) {
      merged[id] = session;
      continue;
    }
    const partners = { ...(current.partners || {}) };
    for (const key of ["a", "b"]) {
      const cur = current.partners?.[key];
      const inc = session.partners?.[key];
      if (!inc) continue;
      if (cur?.status === "complete" && inc.status !== "complete") continue;
      partners[key] = { ...(cur || {}), ...inc };
    }
    const currentTime = Date.parse(current.updatedAt || 0) || 0;
    const incomingTime = Date.parse(session.updatedAt || 0) || 0;
    merged[id] = {
      ...current,
      ...session,
      partners,
      createdAt: current.createdAt || session.createdAt,
      updatedAt: new Date(Math.max(currentTime, incomingTime)).toISOString(),
    };
  }
  return merged;
}

function mergeSnapshot(state, snapshot) {
  if (!snapshot || typeof snapshot !== "object") return state;
  if (Array.isArray(snapshot.users)) state.users = mergeUsers(state.users, snapshot.users);
  const incomingAssessments = Array.isArray(snapshot.assessments)
    ? snapshot.assessments
    : snapshot.assessments?.items;
  if (Array.isArray(incomingAssessments)) {
    state.assessments.items = mergeById(state.assessments.items, incomingAssessments);
  }
  const incomingSessions =
    snapshot.coupleSessions?.sessions ||
    (snapshot.coupleSessions && !snapshot.coupleSessions.version ? snapshot.coupleSessions : null);
  if (incomingSessions && typeof incomingSessions === "object") {
    state.coupleSessions.sessions = mergeCoupleSessions(state.coupleSessions.sessions, incomingSessions);
  }
  const incomingPayments = Array.isArray(snapshot.payments)
    ? snapshot.payments
    : snapshot.payments?.items;
  if (Array.isArray(incomingPayments)) {
    state.payments.items = mergeById(state.payments.items, incomingPayments);
  }
  if (snapshot.settings && typeof snapshot.settings === "object") {
    state.settings = { ...state.settings, ...snapshot.settings };
  }
  return state;
}

function staffSettings(state, actor) {
  if (actor?.role === ROLES.admin) return state.settings || {};
  const settings = state.settings || {};
  return {
    practiceName: settings.practiceName || "",
    practiceAddress: settings.practiceAddress || "",
    clinicianEmail: settings.clinicianEmail || clinicianEmail(),
    showPainPathway: settings.showPainPathway === true,
    allowPatientSignup: false,
    allowTherapistSignup: false,
    requireTherapistApproval: true,
    linkExpiryDays: linkExpiryDays(state),
  };
}

function scopedSnapshot(state, actor) {
  const isAdmin = actor?.role === ROLES.admin && actor.status === STATUS.active;
  const users = (state.users || []).filter((user) => {
    if (!user) return false;
    if (isAdmin) return true;
    if (actor?.role === ROLES.therapist) {
      if (user.id === actor.id) return true;
      return user.role === ROLES.patient && canAccessPatient(actor, user);
    }
    return false;
  });
  const patientIds = new Set(users.filter((user) => user.role === ROLES.patient).map((user) => user.id));
  const items = (state.assessments?.items || []).filter((item) => {
    if (isAdmin) return true;
    return Boolean(item?.patientUserId && patientIds.has(item.patientUserId));
  });
  const sessions = {};
  for (const [id, session] of Object.entries(state.coupleSessions?.sessions || {})) {
    if (isAdmin || patientIds.has(session?.patientUserId) || items.some((item) => item?.coupleId === id)) {
      sessions[id] = session;
    }
  }
  const snapshot = {
    users: users.map((user) => publicUser(user.role === ROLES.patient ? withCreatorName(state, user) : user)),
    assessments: { version: 1, items },
    coupleSessions: { version: 1, sessions },
    payments: isAdmin ? state.payments : { version: 1, currency: state.payments?.currency || "ZAR", items: [] },
    settings: staffSettings(state, actor),
    replace: true,
  };
  if (isAdmin) snapshot.activityLog = (state.activityLog || []).slice(-500);
  return snapshot;
}

function staffSnapshot(state, actor) {
  if (actor && actor.role) return scopedSnapshot(state, actor);
  return scopedSnapshot(state, { role: ROLES.admin, status: STATUS.active });
}

function withCreatorName(state, user) {
  if (!user) return user;
  const therapist = (state.users || []).find((entry) => entry.id && entry.id === user.createdByUserId);
  if (!therapist) return user;
  return {
    ...user,
    createdByName: therapist.name || user.createdByName || "",
    createdByEmail: therapist.email || user.createdByEmail || "",
  };
}

function allocatingTherapist(state, item) {
  const users = state?.users || [];
  const patient = users.find((user) => user && item?.patientUserId && user.id === item.patientUserId);
  const therapistId = patient?.createdByUserId || item?.createdByUserId || "";
  return users.find((user) => user && therapistId && user.id === therapistId) || null;
}

function therapistCredit(state, item) {
  const users = state?.users || [];
  const patient = users.find((user) => user && item?.patientUserId && user.id === item.patientUserId);
  const therapist = allocatingTherapist(state, item);
  const name = String(therapist?.name || patient?.createdByName || item?.therapistName || "").trim();
  const email = normalizeEmail(therapist?.email || patient?.createdByEmail || "");
  if (name && email) return `${name} · ${email}`;
  return name || email;
}

function completionNoticeRecipients(state, item) {
  const practice = practiceNotifyEmail();
  const emails = [practice];
  const therapist = allocatingTherapist(state, item);
  const email = normalizeEmail(therapist?.email);
  if (therapist?.role === ROLES.therapist && email && email !== practice) emails.push(email);
  return emails;
}

function therapistTokenBalance(user) {
  if (!user || user.role !== ROLES.therapist) return null;
  const value = Number(user.questionnaireTokens);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function therapistTokensUsed(user) {
  const value = Number(user?.questionnaireTokensUsed);
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.floor(value));
}

function parseTokenCount(value) {
  if (value == null || value === "") return null;
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount < 0) return NaN;
  return amount;
}

function consumeTherapistToken(user) {
  if (!user || user.role !== ROLES.therapist) return true;
  const remaining = therapistTokenBalance(user);
  if (remaining < 1) return false;
  user.questionnaireTokens = remaining - 1;
  user.questionnaireTokensUsed = therapistTokensUsed(user) + 1;
  user.updatedAt = new Date().toISOString();
  return true;
}

function isSensoryRespondent(respondent) {
  const value = String(respondent || "");
  if (!value) return true;
  return value === "adult" || value === "teen" || value === "parent";
}

function needsPracticeCompletionNotice(previous, item, now = Date.now()) {
  if (!isCompleteAssessment(item) || !isSensoryRespondent(item?.respondent)) return false;
  if (item.respondent === "couple") return false;
  if (item.reportEmailedAt || item.practiceNotifiedAt) return false;
  if (!previous || !isCompleteAssessment(previous)) return true;
  if (previous.reportEmailedAt || previous.practiceNotifiedAt) return false;
  const completedAt = Date.parse(item.completedAt || "") || 0;
  if (!completedAt) return false;
  return now - completedAt <= PRACTICE_NOTICE_RETRY_MS;
}

function needsTherapistCompletionNotice(previous, item, now = Date.now()) {
  if (!isCompleteAssessment(item) || !isSensoryRespondent(item?.respondent)) return false;
  if (item.respondent === "couple") return false;
  if (item.therapistNotifiedAt) return false;
  if (!previous || !isCompleteAssessment(previous)) return true;
  if (previous.therapistNotifiedAt) return false;
  const completedAt = Date.parse(item.completedAt || "") || 0;
  if (!completedAt) return false;
  return now - completedAt <= PRACTICE_NOTICE_RETRY_MS;
}

function patientSnapshot(state, user) {
  const items = (state.assessments.items || []).filter(
    (item) => item.patientUserId === user.id || item.id === user.assessmentId
  );
  const sessions = {};
  for (const [id, session] of Object.entries(state.coupleSessions.sessions || {})) {
    if (session?.patientUserId === user.id || items.some((item) => item.coupleId === id)) {
      sessions[id] = session;
    }
  }
  return {
    users: [publicUser(withCreatorName(state, user))],
    assessments: { version: 1, items },
    coupleSessions: { version: 1, sessions },
    payments: { version: 1, currency: state.payments.currency, items: [] },
    settings: {},
    replace: false,
  };
}

function getSessionUser(state, token) {
  const raw = String(token || "").trim();
  if (!raw) return null;
  const session = state.sessions?.[raw];
  if (!session) return null;
  const expires = Date.parse(session.expiresAt || "") || 0;
  if (!expires || expires < Date.now()) {
    delete state.sessions[raw];
    return null;
  }
  const user = state.users.find((entry) => entry.id === session.userId);
  if (!user || user.status === STATUS.disabled) return null;
  return user;
}

function issueSession(state, user, ttl) {
  const duration =
    Number.isFinite(ttl) && ttl > 0
      ? ttl
      : user.role === ROLES.admin || user.role === ROLES.therapist
        ? STAFF_SESSION_TTL_MS
        : SESSION_TTL_MS;
  pruneSessions(state);
  const token = createSessionToken();
  state.sessions[token] = {
    userId: user.id,
    role: user.role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + duration).toISOString(),
  };
  return token;
}

function gmailConfigured() {
  if (process.env.SMTP_HOST) return true;
  return Boolean(
    (process.env.GMAIL_USER || clinicianEmail()) && process.env.GMAIL_APP_PASSWORD
  );
}

function mailFromAddress() {
  return (
    process.env.SMTP_FROM ||
    process.env.GMAIL_USER ||
    clinicianEmail()
  );
}

async function sendGmail({
  to,
  subject,
  message,
  name,
  kind,
  inviteUrl,
  partnerUrlA,
  partnerUrlB,
  resetUrl,
  questionnaireType,
  expiresAt,
  email,
  password,
  intro,
  sections,
  reportUrl,
  summaryRecords,
}) {
  if (!gmailConfigured()) {
    const err = new Error(
      "Email is not connected yet. Add GMAIL_USER and GMAIL_APP_PASSWORD, or SMTP_HOST, SMTP_PORT, SMTP_USER and SMTP_PASSWORD, in the server environment (or .env for local testing)."
    );
    err.code = "gmail-not-configured";
    throw err;
  }
  const nodemailer = require("nodemailer");
  const fromUser = mailFromAddress();
  const transporter = process.env.SMTP_HOST
    ? nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: Number(process.env.SMTP_PORT || 587),
        secure: process.env.SMTP_SECURE === "true" || Number(process.env.SMTP_PORT || 587) === 465,
        auth: process.env.SMTP_USER
          ? { user: process.env.SMTP_USER, pass: process.env.SMTP_PASSWORD || "" }
          : undefined,
      })
    : nodemailer.createTransport({
        service: "gmail",
        auth: {
          user: process.env.GMAIL_USER || clinicianEmail(),
          pass: String(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, ""),
        },
      });
  let summaryFile = null;
  let coupleScoreFile = null;
  let fullReportFiles = [];
  if ((kind || "") === "report") {
    try {
      coupleScoreFile = await coupleScoreSummaryAttachment(summaryRecords);
      summaryFile = coupleScoreFile || (await therapistSummaryAttachment(summaryRecords));
    } catch (err) {
      console.error(`Therapist summary attachment failed: ${err.message}`);
    }
    try {
      fullReportFiles = await fullReportAttachments(summaryRecords);
    } catch (err) {
      console.error(`Full report attachment failed: ${err.message}`);
    }
  }
  const summaryNote = [
    coupleScoreFile
      ? "A one-page PDF of each partner’s sensory scores is attached."
      : summaryFile
        ? "A one-page therapist summary PDF is attached."
        : "",
    fullReportFiles.length
      ? "The full multi-page sensory report PDF is attached as well."
      : "",
    summaryFile || fullReportFiles.length ? "Download the PDF files to view or print them." : "",
  ]
    .filter(Boolean)
    .join(" ");
  const template = {
    kind: kind || "",
    subject,
    message,
    name,
    inviteUrl,
    partnerUrlA,
    partnerUrlB,
    resetUrl,
    questionnaireType,
    expiresAt,
    email: email || to,
    password,
    intro,
    sections,
    reportUrl,
    summaryAttached: Boolean(summaryFile),
    fullReportAttached: fullReportFiles.length > 0,
  };
  await transporter.sendMail({
    from: `"Soulful Sensory OT" <${fromUser}>`,
    to,
    replyTo: clinicianEmail(),
    subject: String(subject || "Soulful Sensory OT"),
    text: [String(message || "").trim(), summaryNote].filter(Boolean).join("\n\n"),
    html: buildEmailHtml(template),
    attachments: [...emailAttachments(), ...(summaryFile ? [summaryFile] : []), ...fullReportFiles],
  });
  return { provider: "gmail", to, name: name || "" };
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function isNumericHost(hostname) {
  const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
  if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
  return host.includes(":") && /^[0-9a-f:]+$/i.test(host);
}

function isPublishableOrigin(value) {
  try {
    const host = new URL(String(value || "")).hostname.toLowerCase();
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "[::1]" || host === "0.0.0.0") {
      return false;
    }
    return !isNumericHost(host);
  } catch (_) {
    return false;
  }
}

function replacePrivateOrigin(value, origin) {
  const next = String(origin || process.env.APP_ORIGIN || "").trim().replace(/\/$/, "");
  const raw = String(value || "");
  if (!isPublishableOrigin(next) || !raw) return raw;
  return raw.replace(/https?:\/\/[^\s<>"']+/gi, (match) => {
    try {
      const url = new URL(match);
      if (isPublishableOrigin(url.origin)) return match;
      const rebuilt = new URL(next);
      rebuilt.pathname = url.pathname;
      rebuilt.search = url.search;
      rebuilt.hash = url.hash;
      return rebuilt.toString();
    } catch (_) {
      return match;
    }
  });
}

function json(status, body, origin) {
  const fromEnv = String(process.env.APP_ORIGIN || "").trim().replace(/\/$/, "");
  const published = fromEnv || String(origin || "").trim().replace(/\/$/, "");
  if (
    published &&
    isPublishableOrigin(published) &&
    body &&
    typeof body === "object" &&
    !Array.isArray(body) &&
    body.publicOrigin == null
  ) {
    body.publicOrigin = published;
  }
  return { status, body };
}

function canReceivePasswordReset(user) {
  return Boolean(
    user &&
      user.status === STATUS.active &&
      (user.role === ROLES.therapist || user.role === ROLES.admin)
  );
}

function buildResetUrl(token, origin) {
  const base = String(origin || process.env.APP_ORIGIN || "").replace(/\/$/, "");
  if (!base) return "";
  return `${base}/?reset=${encodeURIComponent(token)}`;
}

function buildSignInUrl(token, origin) {
  const base = String(origin || process.env.APP_ORIGIN || "").replace(/\/$/, "");
  if (!base) return "";
  return `${base}/?signin=${encodeURIComponent(token)}`;
}

function isCompleteAssessment(item) {
  if (!item) return false;
  if (item.status === "complete") return true;
  return Boolean(item.completedAt && item.summary);
}

function appBaseUrl(origin) {
  const fromEnv = String(process.env.APP_ORIGIN || "").trim().replace(/\/$/, "");
  if (fromEnv) return fromEnv;
  return String(origin || "").trim().replace(/\/$/, "");
}

function buildServerReportUrl(assessmentId, origin) {
  const base = appBaseUrl(origin);
  if (!base || !assessmentId) return "";
  return `${base}/?report=${encodeURIComponent(assessmentId)}`;
}

function rewriteReportSections(sections, origin) {
  if (!Array.isArray(sections)) return sections;
  return sections.map((section) => {
    if (!section || typeof section !== "object") return section;
    const next = { ...section };
    if (typeof next.text === "string") next.text = replacePrivateOrigin(next.text, origin);
    return next;
  });
}

function completionReport(item, origin, state) {
  const summary = item.summary || {};
  const demo = item.demographics || {};
  const name = summary.patientName || summary.completerName || demo.name || "Patient";
  const reportUrl = buildServerReportUrl(item?.id, origin);
  const therapist = therapistCredit(state, item);
  const intro = reportUrl
    ? "A sensory questionnaire has been completed. Open the link in this email to download the full multi-page report as a PDF you can print."
    : "A sensory questionnaire has been completed. This notice does not include scores. Open the patient register for the full profile.";
  const rows = [
    ["Name", name],
    ["Questionnaire", [item.respondent, item.lifeContext].filter(Boolean).join(" · ") || "Sensory screening"],
  ];
  if (therapist) rows.push(["Therapist", therapist]);
  const sections = [
    {
      heading: "Completion notice",
      rows,
    },
  ];
  if (reportUrl) {
    sections.push({ heading: "View this report", text: `View this report: ${reportUrl}` });
  }
  return {
    name,
    subject: `Completed: ${name} — Sensory screening`,
    intro,
    reportUrl,
    message: [intro, therapist ? `Therapist: ${therapist}` : "", reportUrl ? `View this report: ${reportUrl}` : ""]
      .filter(Boolean)
      .join("\n\n"),
    sections,
  };
}

function couplePartnerDisplayName(session, partner) {
  const slot = session?.partners?.[partner] || {};
  return (
    String(slot.label || slot.demographics?.name || "").trim() ||
    (partner === "b" ? "Partner 2" : "Partner 1")
  );
}

function coupleSlotRecord(session, partner) {
  const slot = session?.partners?.[partner];
  if (!slot || slot.status !== "complete" || !slot.answers) return null;
  const name = couplePartnerDisplayName(session, partner);
  return {
    id: slot.assessmentId || `${session.id}-${partner}`,
    respondent: "couple",
    language: slot.language || "en",
    lifeContext: "",
    coupleId: session.id,
    couplePartner: partner,
    completedAt: slot.completedAt || "",
    idealSaturday: slot.idealSaturday || slot.coupleWork?.rechargingSaturday || "",
    sensoryChange: slot.sensoryChange || "",
    answers: slot.answers,
    demographics: { name, ...(slot.demographics || {}) },
    coupleWork: slot.coupleWork || null,
    patientUserId: session.patientUserId || slot.patientUserId || "",
    summary: { ...(slot.summary || {}), patientName: name },
  };
}

function storedAssessmentById(state, assessmentId) {
  if (!assessmentId) return null;
  return (state.assessments?.items || []).find((item) => item && item.id === assessmentId) || null;
}

function findCoupleSessionForReport(state, { coupleId = "", assessmentId = "" } = {}) {
  const sessions = state.coupleSessions?.sessions || {};
  if (coupleId && sessions[coupleId]) return sessions[coupleId];
  if (!assessmentId) return null;
  return (
    Object.values(sessions).find((session) =>
      ["a", "b"].some((partner) => session?.partners?.[partner]?.assessmentId === assessmentId)
    ) || null
  );
}

function couplePartnerRecordsForPdf(state, session) {
  if (!session) return [];
  return ["a", "b"]
    .map((partner) => {
      const slot = session.partners?.[partner] || {};
      const stored = storedAssessmentById(state, slot.assessmentId);
      if (stored?.answers) {
        return {
          ...stored,
          respondent: "couple",
          coupleId: session.id,
          couplePartner: partner,
          coupleWork: stored.coupleWork || slot.coupleWork || null,
          patientUserId: stored.patientUserId || session.patientUserId || "",
        };
      }
      return coupleSlotRecord(session, partner);
    })
    .filter(Boolean);
}

function staffCanReadCoupleReport(state, actor, session, records) {
  if (actor.role === ROLES.admin) return true;
  if (session?.patientUserId) {
    const patient = (state.users || []).find((user) => user.id === session.patientUserId);
    if (canAccessPatient(actor, patient)) return true;
  }
  return (records || []).length > 0 && records.every((record) => staffCanReadAssessment(state, actor, record));
}

function reportUrlFor(origin, assessmentId) {
  const base = String(origin || process.env.APP_ORIGIN || "").trim().replace(/\/$/, "");
  if (!base || !assessmentId) return "";
  try {
    const url = new URL(base);
    url.search = "";
    url.hash = "";
    url.searchParams.set("report", assessmentId);
    return url.toString();
  } catch (_) {
    return "";
  }
}

async function emailCombinedCoupleReports(state, origin) {
  for (const [id, session] of Object.entries(state.coupleSessions?.sessions || {})) {
    if (!session) continue;
    const coupleRecipients = completionNoticeRecipients(state, { patientUserId: session.patientUserId });
    const coupleTherapistEmail = coupleRecipients.find((email) => email !== practiceNotifyEmail()) || "";
    if (session.combinedReportEmailedAt && (!coupleTherapistEmail || session.combinedTherapistEmailedAt)) continue;
    if (!coupleSessionBothComplete(state, id)) continue;
    const nameA = couplePartnerDisplayName(session, "a");
    const nameB = couplePartnerDisplayName(session, "b");
    const records = ["a", "b"].map((partner) => coupleSlotRecord(session, partner)).filter(Boolean);
    const links = records
      .map((record) => {
        const url = reportUrlFor(origin, record.id);
        if (!url) return "";
        const label = record.couplePartner === "b" ? "Partner 2" : "Partner 1";
        return `${label}: ${url}`;
      })
      .filter(Boolean);
    const therapist = therapistCredit(state, { patientUserId: session.patientUserId });
    const intro =
      "Both partners have finished. Each link downloads that partner’s full multi-page report as a PDF you can print. The combined couple report and each partner’s full report are also attached as PDFs.";
    const noticeRows = [
      ["Partner 1", nameA],
      ["Partner 2", nameB],
    ];
    if (therapist) noticeRows.push(["Therapist", therapist]);
    const recipients = completionNoticeRecipients(state, { patientUserId: session.patientUserId });
    const payload = {
      subject: `Completed: ${nameA} & ${nameB} — Combined couple sensory report`,
      message: [intro, therapist ? `Therapist: ${therapist}` : "", ...links].filter(Boolean).join("\n"),
      name: `${nameA} & ${nameB}`,
      kind: "report",
      intro,
      sections: [
        { heading: "Completion notice", rows: noticeRows },
        links.length ? { heading: "View these reports", text: links.join("\n") } : null,
      ].filter(Boolean),
      reportUrl: reportUrlFor(origin, records[0]?.id),
      summaryRecords: records,
    };
    let practiceSent = Boolean(session.combinedReportEmailedAt);
    let therapistSent = Boolean(session.combinedTherapistEmailedAt);
    for (const to of recipients) {
      const isPractice = to === practiceNotifyEmail();
      if (isPractice && practiceSent) continue;
      if (!isPractice && therapistSent) continue;
      try {
        await sendGmail({ ...payload, to });
        if (isPractice) {
          session.combinedReportEmailedAt = new Date().toISOString();
          practiceSent = true;
        } else {
          session.combinedTherapistEmailedAt = new Date().toISOString();
          therapistSent = true;
        }
        console.log(`Combined couple report emailed to ${to} for ${nameA} & ${nameB}`);
      } catch (err) {
        console.error(`Combined couple report email failed for ${id} to ${to}: ${err.message}`);
      }
    }
  }
}

async function emailNewlyCompleted(beforeItems, items, origin, state) {
  const before = new Map((beforeItems || []).filter((item) => item?.id).map((item) => [item.id, item]));
  for (const item of items || []) {
    const previous = before.get(item.id);
    const sendPractice = needsPracticeCompletionNotice(previous, item);
    const recipients = completionNoticeRecipients(state, item);
    const therapistEmail = recipients.find((email) => email !== practiceNotifyEmail()) || "";
    const sendTherapist = Boolean(therapistEmail) && needsTherapistCompletionNotice(previous, item);
    if (!sendPractice && !sendTherapist) continue;
    const report = completionReport(item, origin, state);
    const payload = {
      subject: report.subject,
      message: report.message,
      name: report.name,
      kind: "report",
      intro: report.intro,
      sections: report.sections,
      reportUrl: report.reportUrl,
      summaryRecords: [item],
    };
    if (sendPractice) {
      try {
        await sendGmail({ ...payload, to: practiceNotifyEmail() });
        const sentAt = new Date().toISOString();
        item.reportEmailedAt = sentAt;
        item.practiceNotifiedAt = sentAt;
        console.log(`Report emailed to ${practiceNotifyEmail()} for ${report.name}`);
      } catch (err) {
        console.error(`Report email failed for ${report.name}: ${err.message}`);
      }
    }
    if (sendTherapist) {
      try {
        await sendGmail({ ...payload, to: therapistEmail });
        item.therapistNotifiedAt = new Date().toISOString();
        console.log(`Report emailed to ${therapistEmail} for ${report.name}`);
      } catch (err) {
        console.error(`Therapist report email failed for ${report.name}: ${err.message}`);
      }
    }
  }
}

function logNewPatients(state, beforeIds, actor) {
  for (const user of state.users || []) {
    if (!user || user.role !== ROLES.patient || beforeIds.has(user.id)) continue;
    appendActivity(state, {
      actorUserId: actor?.id || user.createdByUserId || "",
      actorName: actor?.name || "",
      actorRole: actor?.role || "",
      action: "patient.created",
      patientUserId: user.id,
      clientCode: user.clientCode || "",
      detail: patientCategory(user) === "hospital" ? "Hospital patient created" : "Private patient created",
    });
  }
}

function sanitizeNewHospitalPatient(actor, incoming, users) {
  const questionnaireType = String(incoming?.questionnaireType || "").trim();
  if (!questionnaireType) return null;
  const clientCode = ensureUniqueHospitalCode(users, incoming?.clientCode);
  const keepEmail = incoming.emailKept === true;
  return {
    id: incoming.id,
    name: clientCode,
    firstName: "",
    surname: "",
    email: keepEmail ? normalizeEmail(incoming.email) : "",
    emailKept: keepEmail,
    role: ROLES.patient,
    status: STATUS.active,
    phone: "",
    age: String(incoming.age || "").trim(),
    ageGroup: String(incoming.ageGroup || questionnaireType).trim(),
    notes: "",
    clientCode,
    category: "hospital",
    grantedTherapistIds: [],
    questionnaireType,
    lifeContext: String(incoming.lifeContext || "").trim(),
    reasonForReferral: "",
    expiresAt: incoming.expiresAt || null,
    inviteToken: String(incoming.inviteToken || "").trim(),
    createdByUserId: actor.id,
    assessmentId: incoming.assessmentId || null,
    reportVisibility: String(incoming.reportVisibility || "").trim(),
    screeningCompletedAt: incoming.screeningCompletedAt || null,
    salt: incoming.salt || createSalt(),
    passwordHash: incoming.passwordHash || hashPassword(crypto.randomBytes(18).toString("hex"), incoming.salt || "patient"),
    passwordCustomized: true,
    createdAt: incoming.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function applyTherapistPatientUpdate(existing, incoming) {
  if (typeof incoming.clientCode === "string" && incoming.clientCode.trim()) {
    existing.clientCode = incoming.clientCode.trim();
    existing.name = existing.clientCode;
  }
  if (typeof incoming.questionnaireType === "string" && incoming.questionnaireType.trim()) {
    existing.questionnaireType = incoming.questionnaireType.trim();
  }
  if (typeof incoming.lifeContext === "string") existing.lifeContext = incoming.lifeContext.trim();
  if (typeof incoming.age === "string" || typeof incoming.age === "number") existing.age = String(incoming.age).trim();
  if (typeof incoming.ageGroup === "string") existing.ageGroup = incoming.ageGroup.trim();
  if (typeof incoming.assessmentId === "string") existing.assessmentId = incoming.assessmentId;
  if (typeof incoming.reportVisibility === "string") existing.reportVisibility = incoming.reportVisibility.trim();
  if (incoming.screeningCompletedAt && !existing.screeningCompletedAt) {
    existing.screeningCompletedAt = incoming.screeningCompletedAt;
    existing.linkConsumedAt = existing.linkConsumedAt || existing.screeningCompletedAt;
    existing.inviteToken = "";
  }
  if (incoming.emailKept === true && incoming.email) {
    existing.email = normalizeEmail(incoming.email);
    existing.emailKept = true;
  }
  if (incoming.emailKept === false) {
    existing.email = "";
    existing.emailKept = false;
  }
  existing.category = "hospital";
  existing.role = ROLES.patient;
  existing.updatedAt = new Date().toISOString();
}

function applyTherapistPush(state, actor, body) {
  const incomingUsers = Array.isArray(body?.users) ? body.users : [];
  const acceptedNewIds = new Set();
  for (const incoming of incomingUsers) {
    if (!incoming?.id) continue;
    const existing = (state.users || []).find((entry) => entry.id === incoming.id);
    if (!existing) {
      if (incoming.role && incoming.role !== ROLES.patient) continue;
      const created = sanitizeNewHospitalPatient(actor, incoming, state.users);
      if (!created) continue;
      if (!consumeTherapistToken(actor)) continue;
      if (!created.passwordHash.startsWith("scrypt:") && !created.passwordHash.startsWith("pbkdf2:")) {
        created.salt = createSalt();
        created.passwordHash = hashPassword(crypto.randomBytes(18).toString("hex"), created.salt);
      }
      state.users.push(created);
      acceptedNewIds.add(created.id);
      continue;
    }
    if (existing.id === actor.id && existing.role === ROLES.therapist) {
      if (typeof incoming.name === "string" && incoming.name.trim()) existing.name = incoming.name.trim();
      if (typeof incoming.phone === "string") existing.phone = incoming.phone.trim();
      existing.updatedAt = new Date().toISOString();
      continue;
    }
    if (existing.role !== ROLES.patient || !canAccessPatient(actor, existing)) continue;
    applyTherapistPatientUpdate(existing, incoming);
  }
  const incomingAssessments = Array.isArray(body?.assessments) ? body.assessments : body?.assessments?.items;
  if (Array.isArray(incomingAssessments)) {
    const allowed = incomingAssessments.filter((item) => {
      if (!item?.patientUserId) return false;
      if (acceptedNewIds.has(item.patientUserId)) return true;
      const patient = state.users.find((entry) => entry.id === item.patientUserId);
      return Boolean(patient && canAccessPatient(actor, patient));
    });
    state.assessments.items = mergeById(state.assessments.items, allowed);
  }
  const incomingSessions =
    body?.coupleSessions?.sessions ||
    (body?.coupleSessions && !body.coupleSessions.version ? body.coupleSessions : null);
  if (incomingSessions && typeof incomingSessions === "object") {
    const allowedSessions = {};
    for (const [id, session] of Object.entries(incomingSessions)) {
      const owns = acceptedNewIds.has(session?.patientUserId) ||
        state.users.some((entry) => entry.id === session?.patientUserId && canAccessPatient(actor, entry)) ||
        (state.assessments.items || []).some((item) => item?.coupleId === id && canAccessPatient(actor, state.users.find((entry) => entry.id === item.patientUserId)));
      if (owns) allowedSessions[id] = session;
    }
    state.coupleSessions.sessions = mergeCoupleSessions(state.coupleSessions.sessions, allowedSessions);
  }
}

function stampHospitalClientCodes(state) {
  const codes = new Map();
  for (const user of state.users || []) {
    if (!user || user.role !== ROLES.patient || user.category !== "hospital") continue;
    const code = normaliseClientCode(user.clientCode);
    if (code) codes.set(user.id, code);
  }
  for (const item of state.assessments?.items || []) {
    const code = codes.get(item?.patientUserId);
    if (!code) continue;
    const previous = normaliseClientCode(item.demographics?.clientCode || item.summary?.clientCode);
    if (item.demographics) {
      if (!item.demographics.name || normaliseClientCode(item.demographics.name) === previous) {
        item.demographics.name = code;
      }
      item.demographics.clientCode = code;
    }
    if (item.summary) {
      if (!item.summary.patientName || normaliseClientCode(item.summary.patientName) === previous) {
        item.summary.patientName = code;
      }
      item.summary.clientCode = code;
    }
  }
}

function alignNewHospitalCodes(state, beforeIds) {
  const taken = new Set();
  for (const user of state.users || []) {
    if (!user || user.role !== ROLES.patient || user.category !== "hospital") continue;
    if (!beforeIds.has(user.id)) continue;
    const code = normaliseClientCode(user.clientCode);
    if (code) taken.add(code);
  }
  for (const user of state.users || []) {
    if (!user || user.role !== ROLES.patient || user.category !== "hospital") continue;
    if (beforeIds.has(user.id)) continue;
    const code = normaliseClientCode(user.clientCode);
    const keep = /^[A-Z0-9][A-Z0-9-]{1,31}$/.test(code) && !taken.has(code);
    if (keep) {
      user.clientCode = code;
      if (!String(user.name || "").trim()) user.name = code;
    } else {
      user.clientCode = "";
      user.clientCode = nextHospitalClientCode(state.users);
      user.name = user.clientCode;
    }
    taken.add(user.clientCode);
  }
  stampHospitalClientCodes(state);
}

function applyStaffPush(state, actor, body) {
  const beforeIds = new Set((state.users || []).map((user) => user.id));
  if (actor.role === ROLES.admin) {
    mergeSnapshot(state, body);
    for (const entry of state.users || []) enforceSingleAdmin(entry);
  } else if (actor.role === ROLES.therapist) {
    applyTherapistPush(state, actor, body);
  }
  alignNewHospitalCodes(state, beforeIds);
  logNewPatients(state, beforeIds, actor);
}

async function handleLogin(state, body, origin) {
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  const inviteToken = String(body.inviteToken || "").trim();
  let candidates = state.users.filter((entry) => entry.email === email);
  if (!candidates.length) {
    const byCode = state.users.filter(
      (entry) => entry.role === ROLES.patient && sameClientCode(entry, body.email)
    );
    if (byCode.length) candidates = byCode;
  }
  if (inviteToken) {
    const invited = findUserByInviteToken(state, inviteToken);
    const problem = inviteLinkProblem(invited);
    if (problem) return json(problem.status, { ok: false, error: problem.error });
    if (!inviteUsernameMatches(invited, body.email)) {
      return json(401, {
        ok: false,
        error:
          patientCategory(invited) === "hospital"
            ? "Use the client code and password sent for this questionnaire."
            : "Use the email and password sent for this questionnaire.",
      });
    }
    if (!passwordMatches(password, invited.salt, invited.passwordHash)) {
      const otherMatch = state.users.some(
        (entry) =>
          entry.id !== invited.id &&
          normalizeEmail(entry.email) === invited.email &&
          passwordMatches(password, entry.salt, entry.passwordHash)
      );
      if (otherMatch) {
        return json(401, {
          ok: false,
          error:
            "That password is for a different questionnaire sent to this email. Use the password in the email for this link.",
        });
      }
      return json(401, { ok: false, error: "Incorrect email or password." });
    }
    candidates = [invited];
  }
  const authenticated = candidates.filter((entry) =>
    passwordMatches(password, entry.salt, entry.passwordHash)
  );
  const user = pickLoginAccount(authenticated);
  if (!user) {
    return json(401, { ok: false, error: "Incorrect email or password." });
  }
  if (!String(user.passwordHash || "").startsWith("scrypt:")) {
    user.passwordHash = hashPassword(password, user.salt);
  }
  if (user.status === STATUS.pending) {
    return json(403, { ok: false, error: "This therapist account is awaiting admin approval." });
  }
  if (user.status === STATUS.disabled) {
    return json(403, { ok: false, error: "This account has been disabled. Contact the admin." });
  }
  const beforeAssessments = [...(state.assessments.items || [])];
  if (isStaff(user) && body.localSnapshot) {
    applyStaffPush(state, user, body.localSnapshot);
    await emailNewlyCompleted(beforeAssessments, state.assessments.items, origin, state);
    await emailCombinedCoupleReports(state, origin);
  }
  user.lastLoginAt = new Date().toISOString();
  if (user.temporaryPassword) delete user.temporaryPassword;
  user.updatedAt = user.lastLoginAt;
  const token = issueSession(state, user);
  await saveState(state);
  const snapshot = isStaff(user) ? staffSnapshot(state, user) : patientFacingSnapshot(state, user);
  const safeUser = isStaff(user) ? publicUser(user) : patientFacingUser(state, user);
  return json(200, { ok: true, token, user: safeUser, ...snapshot });
}

async function handleLoginWithInvite(state, body) {
  const user = findUserByInviteToken(state, body.inviteToken);
  const problem = inviteLinkProblem(user);
  if (problem) return json(problem.status, { ok: false, error: problem.error });
  const hospital = patientCategory(user) === "hospital";
  if (!hospital || user.linkPasswordIssuedAt) {
    return json(401, {
      ok: false,
      code: "password-required",
      error: hospital
        ? "Sign in with the client code and password sent with this questionnaire."
        : "Sign in with the email and password sent with this questionnaire.",
    });
  }
  if (user.temporaryPassword) delete user.temporaryPassword;
  user.lastLoginAt = new Date().toISOString();
  user.updatedAt = user.lastLoginAt;
  const token = issueSession(state, user);
  await saveState(state);
  return json(200, { ok: true, token, user: patientFacingUser(state, user), ...patientFacingSnapshot(state, user) });
}

async function handleRegister(state, body) {
  const settings = { requireTherapistApproval: true, allowTherapistSignup: true, ...state.settings };
  const email = normalizeEmail(body.email);
  const name = String(body.name || "").trim();
  const password = String(body.password || "");
  const role = body.role === ROLES.therapist ? ROLES.therapist : ROLES.patient;
  if (!name) return json(400, { ok: false, error: "Please enter your name." });
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { ok: false, error: "Please enter a valid email address." });
  }
  if (password.length < 8) {
    return json(400, { ok: false, error: "Password must be at least 8 characters." });
  }
  if (role === ROLES.patient || role === ROLES.therapist) {
    return json(400, {
      ok: false,
      error:
        role === ROLES.therapist
          ? "Therapist accounts are created by the admin."
          : "Patient registration is currently closed.",
    });
  }
  if (settings.allowTherapistSignup === false) {
    return json(400, { ok: false, error: "Therapist registration is currently closed." });
  }
  if (state.users.some((entry) => entry.email === email)) {
    return json(400, { ok: false, error: "An account with this email already exists." });
  }
  const salt = createSalt();
  const needsApproval = settings.requireTherapistApproval !== false;
  const user = {
    id: createId("user"),
    name,
    email,
    role,
    status: needsApproval ? STATUS.pending : STATUS.active,
    phone: String(body.phone || "").trim(),
    notes: "",
    salt,
    passwordHash: hashPassword(password, salt),
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    updatedAt: new Date().toISOString(),
  };
  state.users.push(user);
  let token = null;
  if (user.status === STATUS.active) {
    user.lastLoginAt = user.updatedAt;
    token = issueSession(state, user);
  }
  await saveState(state);
  return json(200, {
    ok: true,
    pending: user.status === STATUS.pending,
    token,
    user: publicUser(user),
    ...(token ? staffSnapshot(state) : {}),
  });
}

async function handleHydrate(state, body) {
  const sessionUser = getSessionUser(state, body.sessionToken);
  if (sessionUser && isStaff(sessionUser)) {
    return json(200, { ok: true, ...staffSnapshot(state, sessionUser) });
  }
  if (sessionUser && sessionUser.role === ROLES.patient) {
    return json(200, { ok: true, ...patientFacingSnapshot(state, sessionUser) });
  }
  const inviteToken = String(body.inviteToken || "").trim();
  if (inviteToken) {
    const user = findUserByInviteToken(state, inviteToken);
    const problem = inviteLinkProblem(user);
    if (problem) {
      return json(problem.status, {
        ok: false,
        error: problem.error,
        users: [],
        assessments: { version: 1, items: [] },
        coupleSessions: { version: 1, sessions: {} },
        replace: false,
      });
    }
    return json(200, {
      ok: true,
      linkOnly: true,
      users: [linkPreviewUser(user)],
      assessments: { version: 1, items: [] },
      coupleSessions: { version: 1, sessions: {} },
      payments: { version: 1, currency: "ZAR", items: [] },
      settings: {},
      replace: false,
    });
  }
  const resetToken = String(body.resetToken || "").trim();
  if (resetToken) {
    const tokenHash = hashResetToken(resetToken);
    const user = state.users.find((entry) => entry.resetTokenHash && entry.resetTokenHash === tokenHash);
    if (user) {
      const expires = Date.parse(user.resetTokenExpiresAt || "") || 0;
      if (expires >= Date.now()) {
        return json(200, {
          ok: true,
          replace: false,
          users: [publicUser(user)],
          assessments: { version: 1, items: [] },
          coupleSessions: { version: 1, sessions: {} },
          payments: { version: 1, currency: "ZAR", items: [] },
          settings: {},
        });
      }
    }
  }
  return json(200, { ok: true, replace: false, users: [], empty: true });
}

async function handlePush(state, body, origin) {
  const user = getSessionUser(state, body.sessionToken);
  if (!user) return json(401, { ok: false, error: "Please sign in again." });
  const beforeAssessments = [...(state.assessments.items || [])];
  if (isStaff(user)) {
    applyStaffPush(state, user, body);
    await emailNewlyCompleted(beforeAssessments, state.assessments.items, origin, state);
    await emailCombinedCoupleReports(state, origin);
    await saveState(state);
    return json(200, { ok: true, ...staffSnapshot(state, user) });
  }
  const allowedUsers = Array.isArray(body.users)
    ? body.users.filter((entry) => entry && entry.id === user.id)
    : [];
  if (allowedUsers.length) {
    state.users = mergeUsers(state.users, allowedUsers);
  }
  const incomingAssessments = Array.isArray(body.assessments)
    ? body.assessments
    : body.assessments?.items;
  if (Array.isArray(incomingAssessments)) {
    const allowed = incomingAssessments.filter(
      (item) => item && (item.patientUserId === user.id || item.id === user.assessmentId)
    );
    state.assessments.items = mergeById(state.assessments.items, allowed);
  }
  const incomingSessions =
    body.coupleSessions?.sessions ||
    (body.coupleSessions && !body.coupleSessions.version ? body.coupleSessions : null);
  if (incomingSessions && typeof incomingSessions === "object") {
    const allowedSessions = {};
    for (const [id, session] of Object.entries(incomingSessions)) {
      if (!session || typeof session !== "object") continue;
      const ownsSession = session.patientUserId === user.id;
      const ownsAssessment = (state.assessments.items || []).some(
        (item) => item && item.coupleId === id && item.patientUserId === user.id
      );
      if (ownsSession || ownsAssessment) allowedSessions[id] = session;
    }
    state.coupleSessions.sessions = mergeCoupleSessions(state.coupleSessions.sessions, allowedSessions);
  }
  await emailNewlyCompleted(beforeAssessments, state.assessments.items, origin, state);
  await emailCombinedCoupleReports(state, origin);
  await saveState(state);
  return json(200, { ok: true, ...patientFacingSnapshot(state, user) });
}

function summaryRecordsForEmail(state, body, sessionUser) {
  const incoming = Array.isArray(body.summaryRecords) ? body.summaryRecords : [];
  return incoming.map((record) => {
    const id = String(record?.id || "").trim();
    const stored = id
      ? (state.assessments?.items || []).find((entry) => entry && entry.id === id)
      : null;
    if (!stored || !stored.answers) return record;
    if (sessionUser && sessionUser.role === ROLES.patient && stored.patientUserId !== sessionUser.id) {
      return record;
    }
    if (sessionUser && sessionUser.role === ROLES.therapist) {
      const patient = (state.users || []).find((entry) => entry.id === stored.patientUserId);
      if (!canAccessPatient(sessionUser, patient)) return record;
    }
    return stored;
  });
}

const EMAIL_KINDS = new Set([
  "",
  "invite",
  "report",
  "notification",
  "password-reset",
  "sign-in-link",
  "questionnaire-link",
  "snapshot-invite",
]);
const emailRateBuckets = new Map();

function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  const recent = (emailRateBuckets.get(key) || []).filter((at) => now - at < windowMs);
  if (recent.length >= limit) {
    emailRateBuckets.set(key, recent);
    return false;
  }
  recent.push(now);
  emailRateBuckets.set(key, recent);
  return true;
}

function honeypotTripped(body) {
  return ["company", "website", "honeypot", "_honey"].some((key) => String(body?.[key] || "").trim());
}

function clientAddress(options) {
  return String(options?.clientIp || "unknown").slice(0, 80) || "unknown";
}

async function handleSendEmail(state, body, origin, options = {}) {
  if (honeypotTripped(body)) return json(200, { ok: true, sent: false });
  const ip = clientAddress(options);
  if (!rateLimit(`email:${ip}`, 12, 15 * 60 * 1000)) {
    return json(429, { ok: false, error: "Too many emails were requested. Please wait a few minutes and try again." });
  }
  const to = normalizeEmail(body.to);
  const kind = String(body.kind || "").trim();
  if (!EMAIL_KINDS.has(kind)) return json(400, { ok: false, error: "This email could not be sent." });
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return json(400, { ok: false, error: "This email is missing a recipient." });
  }
  const subject = String(body.subject || "").trim();
  const message = String(body.message || "");
  if (!subject || subject.length > 180) {
    return json(400, { ok: false, error: "This email needs a shorter subject." });
  }
  if (message.length > 20000) {
    return json(400, { ok: false, error: "This email is too long to send." });
  }

  const clinician = clinicianEmail();
  const practice = practiceNotifyEmail();
  const sessionUser = getSessionUser(state, body.sessionToken);
  const practiceInbox = to === clinician || to === practice;

  let allowed = false;
  if (sessionUser && isStaff(sessionUser)) allowed = true;
  else if (
    sessionUser &&
    sessionUser.role === ROLES.patient &&
    practiceInbox &&
    (kind === "report" || kind === "notification" || kind === "")
  ) {
    allowed = true;
  } else if (kind === "password-reset" || kind === "sign-in-link") {
    const target =
      state.users.find((entry) => entry.email === to && entry.role !== ROLES.patient) ||
      state.users.find((entry) => entry.email === to);
    allowed = canReceivePasswordReset(target);
    if (!allowed) return json(200, { ok: true, sent: false }, origin);
    if (!rateLimit(`email-to:${to}`, 5, 60 * 60 * 1000)) {
      return json(429, { ok: false, error: "Too many emails were requested. Please wait a few minutes and try again." });
    }
  }

  if (!allowed) return json(401, { ok: false, error: "You are not allowed to send this email." }, origin);

  const result = await sendGmail({
    to,
    subject: body.subject,
    message: replacePrivateOrigin(body.message, origin),
    name: body.name,
    kind: body.kind,
    inviteUrl: replacePrivateOrigin(body.inviteUrl, origin),
    partnerUrlA: replacePrivateOrigin(body.partnerUrlA, origin),
    partnerUrlB: replacePrivateOrigin(body.partnerUrlB, origin),
    resetUrl: replacePrivateOrigin(body.resetUrl, origin),
    reportUrl: replacePrivateOrigin(body.reportUrl, origin),
    questionnaireType: body.questionnaireType,
    expiresAt: body.expiresAt,
    email: body.email || to,
    password: body.password,
    intro: body.intro,
    sections: rewriteReportSections(body.sections, origin),
    summaryRecords: summaryRecordsForEmail(state, body, sessionUser),
  });
  return json(200, { ok: true, ...result });
}

async function handleRequestPasswordReset(state, body, origin, options = {}) {
  if (honeypotTripped(body)) return json(200, { ok: true, sent: false });
  const ip = clientAddress(options);
  if (!rateLimit(`reset:${ip}`, 8, 15 * 60 * 1000)) {
    return json(429, { ok: false, error: "Too many emails were requested. Please wait a few minutes and try again." });
  }
  const email = normalizeEmail(body.email);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { ok: false, error: "Please enter a valid email address." });
  }
  const user =
    state.users.find((entry) => entry.email === email && entry.role !== ROLES.patient) ||
    state.users.find((entry) => entry.email === email);
  if (!canReceivePasswordReset(user)) {
    return json(200, { ok: true, sent: false });
  }
  if (!rateLimit(`reset-to:${email}`, 5, 60 * 60 * 1000)) {
    return json(429, { ok: false, error: "Too many emails were requested. Please wait a few minutes and try again." });
  }
  const token = crypto.randomBytes(32).toString("hex");
  user.resetTokenHash = hashResetToken(token);
  user.resetTokenExpiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString();
  user.updatedAt = new Date().toISOString();
  await saveState(state);
  const resetUrl = buildResetUrl(token, body.origin || origin);
  if (gmailConfigured() && resetUrl) {
    await sendGmail({
      to: user.email,
      subject: "Reset your Soulful Sensory OT password",
      name: user.name,
      kind: "password-reset",
      resetUrl,
      message: [
        `Hello ${user.name || "there"},`,
        "",
        "We received a request to reset the password for this Soulful Sensory OT account.",
        "",
        "Open this link, then choose a new password:",
        resetUrl,
        "",
        "This link expires in 24 hours. If you did not ask to reset your password, you can ignore this email.",
      ].join("\n"),
    });
    return json(200, { ok: true, sent: true, emailed: true, email: user.email, name: user.name });
  }
  return json(200, {
    ok: true,
    sent: true,
    emailed: false,
    token,
    email: user.email,
    name: user.name,
  });
}

async function handleCompleteReset(state, body) {
  const token = String(body.token || "").trim();
  const password = String(body.password || "");
  if (password.length < 8) {
    return json(400, { ok: false, error: "Password must be at least 8 characters." });
  }
  const tokenHash = hashResetToken(token);
  const user = state.users.find((entry) => entry.resetTokenHash && entry.resetTokenHash === tokenHash);
  if (!user) {
    return json(400, { ok: false, error: "This reset link is invalid or has already been used." });
  }
  const expires = Date.parse(user.resetTokenExpiresAt || "") || 0;
  if (!expires || expires < Date.now()) {
    return json(400, { ok: false, error: "This reset link has expired. Please request a new one." });
  }
  user.salt = createSalt();
  user.passwordHash = hashPassword(password, user.salt);
  user.resetTokenHash = null;
  user.resetTokenExpiresAt = null;
  user.passwordCustomized = true;
  user.updatedAt = new Date().toISOString();
  await saveState(state);
  return json(200, { ok: true, user: publicUser(user) });
}

async function handlePeekReset(state, body) {
  const token = String(body.token || "").trim();
  const tokenHash = hashResetToken(token);
  const user = state.users.find((entry) => entry.resetTokenHash && entry.resetTokenHash === tokenHash);
  if (!user) {
    return json(400, {
      ok: false,
      error: "This reset link is invalid or has already been used.",
    });
  }
  const expires = Date.parse(user.resetTokenExpiresAt || "") || 0;
  if (!expires || expires < Date.now()) {
    return json(400, { ok: false, error: "This reset link has expired. Please request a new one." });
  }
  return json(200, { ok: true, user: publicUser(user) });
}

async function handleRequestSignInLink(state, body, origin, options = {}) {
  if (honeypotTripped(body)) return json(200, { ok: true, sent: false });
  if (!rateLimit(`signin:${clientAddress(options)}`, 8, 15 * 60 * 1000)) {
    return json(429, { ok: false, error: "Too many emails were requested. Please wait a few minutes and try again." });
  }
  const email = normalizeEmail(body.email);
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { ok: false, error: "Please enter a valid email address." });
  }
  const user =
    state.users.find((entry) => entry.email === email && entry.role !== ROLES.patient) ||
    state.users.find((entry) => entry.email === email);
  if (!canReceivePasswordReset(user)) {
    return json(200, { ok: true, sent: false });
  }
  const token = crypto.randomBytes(32).toString("hex");
  user.signInTokenHash = hashSignInToken(token);
  user.signInTokenExpiresAt = new Date(Date.now() + RESET_TTL_MS).toISOString();
  user.updatedAt = new Date().toISOString();
  await saveState(state);
  const signInUrl = buildSignInUrl(token, body.origin || origin);
  let emailed = false;
  if (gmailConfigured() && signInUrl) {
    try {
      await sendGmail({
        to: user.email,
        subject: "Sign in to Soulful Sensory OT",
        name: user.name,
        kind: "sign-in-link",
        resetUrl: signInUrl,
        message: [
          `Hello ${user.name || "there"},`,
          "",
          "Use this link to sign in to your Soulful Sensory OT therapist account. You do not need a password.",
          "",
          signInUrl,
          "",
          "This link works once and expires in 24 hours. If you did not ask for it, you can ignore this email.",
        ].join("\n"),
      });
      emailed = true;
    } catch (err) {
      console.error(`Sign-in link email failed: ${err.message}`);
    }
  }
  const payload = {
    ok: true,
    sent: true,
    emailed,
    email: user.email,
    name: user.name,
  };
  if (!emailed || options.allowSignInPreview === true) {
    payload.token = token;
    payload.signInUrl = signInUrl;
  }
  return json(200, payload);
}

async function handleCompleteSignInLink(state, body) {
  const token = String(body.token || "").trim();
  if (!token) {
    return json(400, { ok: false, error: "This sign-in link is invalid or has already been used." });
  }
  const tokenHash = hashSignInToken(token);
  const user = state.users.find((entry) => entry.signInTokenHash && entry.signInTokenHash === tokenHash);
  if (!user || !canReceivePasswordReset(user)) {
    return json(400, { ok: false, error: "This sign-in link is invalid or has already been used." });
  }
  const expires = Date.parse(user.signInTokenExpiresAt || "") || 0;
  if (!expires || expires < Date.now()) {
    return json(400, { ok: false, error: "This sign-in link has expired. Please request a new one." });
  }
  user.signInTokenHash = null;
  user.signInTokenExpiresAt = null;
  user.lastLoginAt = new Date().toISOString();
  user.updatedAt = user.lastLoginAt;
  const sessionToken = issueSession(state, user);
  await saveState(state);
  return json(200, {
    ok: true,
    token: sessionToken,
    user: publicUser(user),
    ...staffSnapshot(state, user),
  });
}

function requireStaff(state, token) {
  const actor = getSessionUser(state, token);
  if (!actor || !isStaff(actor)) return { error: json(401, { ok: false, error: "Please sign in again." }) };
  return { actor };
}

function requireAdmin(state, token) {
  const staff = requireStaff(state, token);
  if (staff.error) return staff;
  if (staff.actor.role !== ROLES.admin) {
    return { error: json(403, { ok: false, error: "Only the admin can do that." }) };
  }
  return staff;
}

function createTemporaryPassword() {
  return crypto.randomBytes(9).toString("base64url");
}

function buildPatientLink(user, origin) {
  const base = appBaseUrl(origin);
  if (!base || !user?.inviteToken) return "";
  const url = new URL(`${base}/`);
  url.searchParams.set("invite", "1");
  url.searchParams.set("patient", user.inviteToken);
  const visibility = String(user.reportVisibility || "none");
  if (visibility === "full") url.searchParams.set("results", "full");
  else if (visibility === "short") url.searchParams.set("results", "short");
  else if (visibility === "summary") url.searchParams.set("results", "summary");
  else url.searchParams.set("results", "0");
  return url.toString();
}

function formatExpiry(iso) {
  const time = Date.parse(iso || "");
  if (!Number.isFinite(time)) return "";
  return new Date(time).toLocaleDateString("en-ZA", {
    day: "numeric",
    month: "long",
    year: "numeric",
  });
}

function ensureActiveInvite(state, user) {
  if (!user || user.screeningCompletedAt || user.linkConsumedAt) return false;
  const expires = Date.parse(user.expiresAt || "") || 0;
  if (!user.inviteToken || (expires && expires < Date.now())) {
    user.inviteToken = crypto.randomBytes(16).toString("hex");
    user.expiresAt = new Date(Date.now() + linkExpiryDays(state) * 24 * 60 * 60 * 1000).toISOString();
    user.updatedAt = new Date().toISOString();
  }
  return true;
}

function findAccessiblePatient(state, actor, patientId) {
  const patient = (state.users || []).find((entry) => entry.id === patientId && entry.role === ROLES.patient);
  if (!patient || !canAccessPatient(actor, patient)) return null;
  return patient;
}

async function handleCreateTherapist(state, body) {
  const { actor, error } = requireAdmin(state, body.sessionToken);
  if (error) return error;
  const name = String(body.name || "").trim();
  const email = normalizeEmail(body.email);
  let password = String(body.password || "");
  if (!name) return json(400, { ok: false, error: "Please enter the therapist’s name." });
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return json(400, { ok: false, error: "Please enter a valid email address." });
  }
  if (state.users.some((entry) => entry.role !== ROLES.patient && normalizeEmail(entry.email) === email)) {
    return json(400, { ok: false, error: "A staff account with this email already exists." });
  }
  if (password && password.length < 8) {
    return json(400, { ok: false, error: "Password must be at least 8 characters." });
  }
  if (!password) password = createTemporaryPassword();
  const parsedTokens = parseTokenCount(body.questionnaireTokens);
  const tokens = parsedTokens == null ? 0 : parsedTokens;
  if (Number.isNaN(tokens)) {
    return json(400, { ok: false, error: "Enter a whole number of questionnaire tokens." });
  }
  const salt = createSalt();
  const user = {
    id: createId("user"),
    name,
    email,
    role: ROLES.therapist,
    status: STATUS.active,
    phone: String(body.phone || "").trim(),
    notes: "",
    salt,
    passwordHash: hashPassword(password, salt),
    passwordCustomized: true,
    questionnaireTokens: tokens,
    questionnaireTokensUsed: 0,
    tokenRequestedAt: null,
    createdAt: new Date().toISOString(),
    lastLoginAt: null,
    updatedAt: new Date().toISOString(),
  };
  state.users.push(user);
  appendActivity(state, {
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: "therapist.created",
    detail: `Therapist account created for ${name} with ${tokens} questionnaire tokens`,
  });
  await saveState(state);
  return json(200, {
    ok: true,
    password,
    user: publicUser(user),
    ...staffSnapshot(state, actor),
  });
}

async function handleManageTherapist(state, body) {
  const { actor, error } = requireAdmin(state, body.sessionToken);
  if (error) return error;
  const target = (state.users || []).find((entry) => entry.id === body.userId);
  if (!target || target.role === ROLES.patient) {
    return json(404, { ok: false, error: "Therapist account not found." });
  }
  if (target.role === ROLES.admin) {
    return json(400, { ok: false, error: "The admin account cannot be changed here." });
  }
  const op = String(body.op || "");
  let password = "";
  if (op === "deactivate") {
    target.status = STATUS.disabled;
    target.updatedAt = new Date().toISOString();
    appendActivity(state, {
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "therapist.deactivated",
      detail: `Therapist account deactivated for ${target.name}`,
    });
  } else if (op === "activate") {
    target.status = STATUS.active;
    target.updatedAt = new Date().toISOString();
    appendActivity(state, {
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "therapist.activated",
      detail: `Therapist account activated for ${target.name}`,
    });
  } else if (op === "remove") {
    state.users = state.users.filter((entry) => entry.id !== target.id);
    for (const patient of state.users) {
      if (!Array.isArray(patient.grantedTherapistIds)) continue;
      patient.grantedTherapistIds = patient.grantedTherapistIds.filter((id) => id !== target.id);
    }
    appendActivity(state, {
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "therapist.removed",
      detail: `Therapist account removed for ${target.name}`,
    });
  } else if (op === "reset") {
    password = String(body.password || "");
    if (password && password.length < 8) {
      return json(400, { ok: false, error: "Password must be at least 8 characters." });
    }
    if (!password) password = createTemporaryPassword();
    target.salt = createSalt();
    target.passwordHash = hashPassword(password, target.salt);
    target.passwordCustomized = true;
    target.resetTokenHash = null;
    target.resetTokenExpiresAt = null;
    target.updatedAt = new Date().toISOString();
    appendActivity(state, {
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "therapist.reset",
      detail: `Password reset for ${target.name}`,
    });
  } else if (op === "addTokens" || op === "setTokens") {
    const amount = parseTokenCount(body.tokens);
    if (amount == null || Number.isNaN(amount)) {
      return json(400, { ok: false, error: "Enter a whole number of questionnaire tokens." });
    }
    if (op === "addTokens" && amount < 1) {
      return json(400, { ok: false, error: "Add at least 1 questionnaire token." });
    }
    const current = therapistTokenBalance(target);
    target.questionnaireTokens = op === "setTokens" ? amount : current + amount;
    if (target.questionnaireTokensUsed == null) target.questionnaireTokensUsed = 0;
    target.tokenRequestedAt = null;
    target.updatedAt = new Date().toISOString();
    appendActivity(state, {
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "therapist.tokens",
      detail:
        op === "setTokens"
          ? `Questionnaire tokens set to ${target.questionnaireTokens} for ${target.name}`
          : `Added ${amount} questionnaire tokens for ${target.name}`,
    });
  } else {
    return json(400, { ok: false, error: "Unknown therapist action." });
  }
  await saveState(state);
  return json(200, {
    ok: true,
    password: password || undefined,
    user: target.role ? publicUser(state.users.find((entry) => entry.id === target.id) || target) : null,
    ...staffSnapshot(state, actor),
  });
}

async function handleRequestQuestionnaireTokens(state, body) {
  const staff = requireStaff(state, body.sessionToken);
  if (staff.error) return staff.error;
  const actor = staff.actor;
  if (actor.role !== ROLES.therapist) {
    return json(403, { ok: false, error: "Only a therapist can request questionnaire tokens." });
  }
  if (actor.status !== STATUS.active) {
    return json(403, { ok: false, error: "This account cannot request questionnaire tokens." });
  }
  const remaining = therapistTokenBalance(actor);
  if (remaining > 0) {
    return json(400, { ok: false, error: "You still have questionnaire tokens left." });
  }
  if (actor.tokenRequestedAt) {
    return json(200, {
      ok: true,
      alreadyRequested: true,
      user: publicUser(actor),
      ...staffSnapshot(state, actor),
    });
  }
  actor.tokenRequestedAt = new Date().toISOString();
  actor.updatedAt = actor.tokenRequestedAt;
  appendActivity(state, {
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: "therapist.tokens.requested",
    detail: `${actor.name} requested more questionnaire tokens`,
  });
  await saveState(state);
  if (gmailConfigured()) {
    try {
      await sendGmail({
        to: practiceNotifyEmail(),
        subject: "Questionnaire tokens requested",
        message: `${actor.name} (${actor.email}) has no questionnaire tokens left and asked for more. Open the Therapists tab on the admin dashboard to add tokens.`,
        name: "Cayley",
      });
    } catch (err) {
      console.warn("Could not email the token request:", err?.message || err);
    }
  }
  return json(200, {
    ok: true,
    user: publicUser(actor),
    ...staffSnapshot(state, actor),
  });
}

async function handleSetPatientAccess(state, body) {
  const { actor, error } = requireAdmin(state, body.sessionToken);
  if (error) return error;
  const patient = (state.users || []).find((entry) => entry.id === body.patientId && entry.role === ROLES.patient);
  if (!patient) return json(404, { ok: false, error: "Patient not found." });
  if (patientCategory(patient) !== "hospital") {
    return json(400, { ok: false, error: "Private patients stay visible only to the admin." });
  }
  const requested = Array.isArray(body.therapistIds) ? body.therapistIds.map(String) : [];
  const allowed = requested.filter((id) =>
    state.users.some((entry) => entry.id === id && entry.role === ROLES.therapist && entry.status === STATUS.active)
  );
  patient.grantedTherapistIds = [...new Set(allowed)];
  patient.updatedAt = new Date().toISOString();
  appendActivity(state, {
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: "access.updated",
    patientUserId: patient.id,
    clientCode: patient.clientCode || "",
    detail: `Hospital access updated (${patient.grantedTherapistIds.length} therapist${patient.grantedTherapistIds.length === 1 ? "" : "s"})`,
  });
  await saveState(state);
  return json(200, { ok: true, user: publicUser(patient), ...staffSnapshot(state, actor) });
}

async function handlePrepareLink(state, body, origin) {
  const { actor, error } = requireStaff(state, body.sessionToken);
  if (error) return error;
  const patient = findAccessiblePatient(state, actor, body.patientId);
  if (!patient) return json(404, { ok: false, error: "Patient not found." });
  if (!ensureActiveInvite(state, patient)) {
    return json(400, { ok: false, error: "This questionnaire is already complete, so the link has expired." });
  }
  const inviteUrl = buildPatientLink(patient, body.origin || origin);
  await saveState(state);
  return json(200, {
    ok: true,
    inviteUrl,
    expiresAt: patient.expiresAt,
    clientCode: patient.clientCode || "",
    user: publicUser(patient),
  });
}

async function handleSendQuestionnaireLink(state, body, origin) {
  const { actor, error } = requireStaff(state, body.sessionToken);
  if (error) return error;
  const patient = findAccessiblePatient(state, actor, body.patientId);
  if (!patient) return json(404, { ok: false, error: "Patient not found." });
  if (!ensureActiveInvite(state, patient)) {
    return json(400, { ok: false, error: "This questionnaire is already complete, so the link has expired." });
  }
  const to = normalizeEmail(body.to);
  if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    return json(400, { ok: false, error: "Please enter the email address to send the link to." });
  }
  const privatePatient = patientCategory(patient) !== "hospital";
  let username = "";
  let password = String(body.password || "");
  if (password && (password.length < 8 || password.length > 80)) {
    return json(400, { ok: false, error: "Password must be at least 8 characters." });
  }
  if (!password) password = createTemporaryPassword();
  if (privatePatient) {
    username = to;
    patient.email = username;
    patient.emailKept = true;
  } else {
    username = String(patient.clientCode || "").trim().toUpperCase();
    if (!username) {
      return json(400, { ok: false, error: "This hospital patient needs a client code before the link can be sent." });
    }
    if (body.keepEmail === true) {
      patient.email = to;
      patient.emailKept = true;
    }
  }
  if (!patient.salt) patient.salt = createSalt();
  patient.passwordHash = hashPassword(password, patient.salt);
  patient.passwordCustomized = true;
  patient.linkPasswordIssuedAt = new Date().toISOString();
  patient.updatedAt = patient.linkPasswordIssuedAt;
  const inviteUrl = buildPatientLink(patient, body.origin || origin);
  const expiresLabel = formatExpiry(patient.expiresAt);
  const message = questionnaireLinkText({
    email: username,
    password,
    inviteUrl,
    expiresAt: expiresLabel,
  });
  appendActivity(state, {
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: "link.sent",
    patientUserId: patient.id,
    clientCode: patient.clientCode || "",
    detail: "Questionnaire link emailed",
  });
  let emailed = false;
  let mailError = "";
  try {
    await sendGmail({
      to,
      subject: "Your questionnaire from Soulful Sensory OT",
      message,
      kind: "questionnaire-link",
      inviteUrl,
      expiresAt: expiresLabel,
      email: username,
      password,
      name: "",
    });
    emailed = true;
  } catch (err) {
    mailError = err?.message || "The email could not be sent.";
    console.error(`Questionnaire link email failed: ${mailError}`);
  }
  await saveState(state);
  return json(200, {
    ok: true,
    emailed,
    error: mailedErrorSafe(mailError),
    inviteUrl,
    expiresAt: patient.expiresAt,
    emailKept: patient.emailKept === true,
    username,
    password,
    user: publicUser(patient),
    ...staffSnapshot(state, actor),
  });
}

function mailedErrorSafe(mailError) {
  return mailError || "";
}

async function handleStartInSession(state, body) {
  const { actor, error } = requireStaff(state, body.sessionToken);
  if (error) return error;
  const patient = findAccessiblePatient(state, actor, body.patientId);
  if (!patient) return json(404, { ok: false, error: "Patient not found." });
  if (patient.screeningCompletedAt || patient.linkConsumedAt) {
    return json(400, { ok: false, error: "This questionnaire is already complete." });
  }
  appendActivity(state, {
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action: "session.started",
    patientUserId: patient.id,
    clientCode: patient.clientCode || "",
    detail: "Questionnaire started in session",
  });
  const token = issueSession(state, patient, 12 * 60 * 60 * 1000);
  if (state.sessions[token]) {
    state.sessions[token].kiosk = true;
    state.sessions[token].startedBy = actor.id;
    state.sessions[token].startedByName = actor.name || "";
  }
  await saveState(state);
  return json(200, {
    ok: true,
    token,
    user: patientFacingUser(state, patient),
    ...patientFacingSnapshot(state, patient),
    replace: true,
  });
}

async function handleEndInSession(state, body) {
  const token = String(body.sessionToken || "").trim();
  const session = state.sessions?.[token];
  if (!session?.kiosk) return json(401, { ok: false, error: "This session is not in progress." });
  const patient = state.users.find((entry) => entry.id === session.userId);
  appendActivity(state, {
    actorUserId: session.startedBy || "",
    actorName: session.startedByName || "",
    actorRole: ROLES.therapist,
    action: body.finished ? "session.finished" : "session.exited",
    patientUserId: patient?.id || session.userId || "",
    clientCode: patient?.clientCode || "",
    detail: body.finished ? "In-session questionnaire finished" : "Device handed back before the questionnaire was finished",
  });
  delete state.sessions[token];
  await saveState(state);
  return json(200, { ok: true });
}

function parseAddressList(value) {
  const seen = new Set();
  const out = [];
  String(value || "")
    .split(/[\s,;]+/)
    .forEach((part) => {
      const email = normalizeEmail(part);
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || seen.has(email)) return;
      seen.add(email);
      out.push(email);
    });
  return out;
}

function snapshotPublicUrl(origin) {
  const base = appBaseUrl(origin);
  return base ? `${base}/snapshot/` : "/snapshot/";
}

async function handleSendSnapshotGroup(state, body, origin, options = {}) {
  const { actor, error } = requireStaff(state, body.sessionToken);
  if (error) return error;
  if (honeypotTripped(body)) return json(200, { ok: true, sent: 0, failed: 0, total: 0 });
  if (!rateLimit(`snapshot:${actor.id}`, 4, 15 * 60 * 1000)) {
    return json(429, { ok: false, error: "Too many emails were requested. Please wait a few minutes and try again." });
  }
  const addresses = parseAddressList(body.addresses);
  if (!addresses.length) {
    return json(400, { ok: false, error: "Enter at least one email address, separated by a comma or a new line." });
  }
  if (addresses.length > 40) {
    return json(400, { ok: false, error: "Send to 40 people or fewer at a time." });
  }
  const inviteUrl = snapshotPublicUrl(body.origin || origin);
  const message = [
    "Hello,",
    "",
    "Your occupational therapist at Soulful Sensory OT has invited you to take a short snapshot. It takes about two minutes, and nothing you enter is stored.",
    "",
    inviteUrl,
    "",
    "Kind regards,",
    "Soulful Sensory OT",
  ].join("\n");
  let sent = 0;
  let failed = 0;
  let mailError = "";
  for (const to of addresses) {
    try {
      await sendGmail({
        to,
        subject: "A short snapshot from Soulful Sensory OT",
        message,
        kind: "snapshot-invite",
        inviteUrl,
        name: "",
      });
      sent += 1;
    } catch (err) {
      failed += 1;
      if (!mailError) mailError = err?.message || "The email could not be sent.";
    }
  }
  if (sent > 0) {
    appendActivity(state, {
      actorUserId: actor.id,
      actorName: actor.name,
      actorRole: actor.role,
      action: "snapshot.group",
      detail:
        failed > 0
          ? `Snapshot link sent to ${sent} of ${addresses.length} people`
          : `Snapshot link sent to ${sent} ${sent === 1 ? "person" : "people"}`,
    });
    await saveState(state);
  }
  return json(sent > 0 || !mailError ? 200 : 400, {
    ok: sent > 0 || !mailError,
    sent,
    failed,
    total: addresses.length,
    inviteUrl,
    error: sent === addresses.length ? "" : mailError,
    ...(actor.role === ROLES.admin ? { activityLog: (state.activityLog || []).slice(-500) } : {}),
  });
}

function staffCanReadAssessment(state, actor, record) {
  if (!record) return false;
  if (actor.role === ROLES.admin) return true;
  if (!record.patientUserId) return false;
  const patient = (state.users || []).find((user) => user.id === record.patientUserId);
  return canAccessPatient(actor, patient);
}

async function handleFullReportPdf(state, body) {
  const staff = requireStaff(state, body.sessionToken);
  if (staff.error) return staff.error;

  if (body.couple) {
    const coupleId = String(body.coupleId || "").trim();
    const assessmentId = String(body.assessmentId || "").trim();
    const session = findCoupleSessionForReport(state, { coupleId, assessmentId });
    let records = couplePartnerRecordsForPdf(state, session);
    if (records.length < 2 && Array.isArray(body.records)) {
      records = body.records.filter((record) => record && record.answers).slice(0, 2);
    }
    if (records.length < 2) {
      return json(404, { ok: false, error: "That combined couple report could not be found." });
    }
    if (!staffCanReadCoupleReport(state, staff.actor, session, records)) {
      return json(403, { ok: false, error: "This report is not available for this sign-in." });
    }
    const content = await renderCombinedCoupleReportPdf(records);
    if (!content.length) {
      return json(500, { ok: false, error: "The report PDF could not be prepared." });
    }
    return json(200, {
      ok: true,
      filename: combinedCoupleFilename(records),
      contentType: "application/pdf",
      content: content.toString("base64"),
    });
  }

  const assessmentId = String(body.assessmentId || "").trim();
  let stored = storedAssessmentById(state, assessmentId);
  if (!stored && assessmentId) {
    const session = findCoupleSessionForReport(state, { assessmentId });
    stored = couplePartnerRecordsForPdf(state, session).find((record) => record.id === assessmentId) || null;
  }
  if (stored && !staffCanReadAssessment(state, staff.actor, stored) && staff.actor.role !== ROLES.admin) {
    const session = findCoupleSessionForReport(state, {
      coupleId: stored.coupleId || "",
      assessmentId,
    });
    if (!staffCanReadCoupleReport(state, staff.actor, session, [stored])) {
      return json(403, { ok: false, error: "This report is not available for this sign-in." });
    }
  }
  const record = stored || (body.record && body.record.answers ? body.record : null);
  if (!record?.answers) {
    return json(404, { ok: false, error: "That report could not be found." });
  }
  const content = await renderFullReportPdf(record);
  if (!content.length) {
    return json(500, { ok: false, error: "The report PDF could not be prepared." });
  }
  return json(200, {
    ok: true,
    filename: reportFilename(record),
    contentType: "application/pdf",
    content: content.toString("base64"),
  });
}

async function handleRecordActivity(state, body) {
  const { actor, error } = requireStaff(state, body.sessionToken);
  if (error) return error;
  const allowed = new Set([
    "report.viewed",
    "report.downloaded",
    "link.copied",
    "paper.printed",
    "paper.entered",
    "session.exited",
  ]);
  const action = String(body.activity || body.event || "");
  if (!allowed.has(action)) return json(400, { ok: false, error: "Unknown activity." });
  const patient = body.patientId ? findAccessiblePatient(state, actor, body.patientId) : null;
  if (body.patientId && !patient) return json(404, { ok: false, error: "Patient not found." });
  appendActivity(state, {
    actorUserId: actor.id,
    actorName: actor.name,
    actorRole: actor.role,
    action,
    patientUserId: patient?.id || "",
    clientCode: patient?.clientCode || "",
    detail: String(body.detail || "").slice(0, 240),
  });
  await saveState(state);
  return json(200, { ok: true, ...(actor.role === ROLES.admin ? { activityLog: state.activityLog.slice(-500) } : {}) });
}

let requestQueue = Promise.resolve();

function enqueueRequest(task) {
  const run = requestQueue.then(task, task);
  requestQueue = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

async function handleRequest(body, options) {
  return enqueueRequest(() => handleRequestUnlocked(body, options));
}

async function handleRequestUnlocked(body, { origin, allowSignInPreview, clientIp } = {}) {
  const finish = (result) => {
    const fromEnv = String(process.env.APP_ORIGIN || "").trim().replace(/\/$/, "");
    const published = fromEnv || String(origin || "").trim().replace(/\/$/, "");
    if (
      published &&
      isPublishableOrigin(published) &&
      result?.body &&
      typeof result.body === "object" &&
      !Array.isArray(result.body) &&
      result.body.publicOrigin == null
    ) {
      result.body.publicOrigin = published;
    }
    return result;
  };

  const action = String(body?.action || "").trim();
  if (action === "health") {
    return finish(
      json(200, {
        ok: true,
        gmailConfigured: gmailConfigured(),
        from: process.env.GMAIL_USER || clinicianEmail(),
      })
    );
  }

  const state = await loadState();
  try {
    if (action === "login") return finish(await handleLogin(state, body, origin));
    if (action === "createTherapist") return finish(await handleCreateTherapist(state, body));
    if (action === "manageTherapist") return finish(await handleManageTherapist(state, body));
    if (action === "requestQuestionnaireTokens") return finish(await handleRequestQuestionnaireTokens(state, body));
    if (action === "setPatientAccess") return finish(await handleSetPatientAccess(state, body));
    if (action === "prepareQuestionnaireLink") return finish(await handlePrepareLink(state, body, origin));
    if (action === "sendQuestionnaireLink") return finish(await handleSendQuestionnaireLink(state, body, origin));
    if (action === "sendSnapshotGroup") return finish(await handleSendSnapshotGroup(state, body, origin, { clientIp }));
    if (action === "startInSession") return finish(await handleStartInSession(state, body));
    if (action === "endInSession") return finish(await handleEndInSession(state, body));
    if (action === "recordActivity") return finish(await handleRecordActivity(state, body));
    if (action === "fullReportPdf") return finish(await handleFullReportPdf(state, body));
    if (action === "loginWithInvite") return finish(await handleLoginWithInvite(state, body));
    if (action === "register") return finish(await handleRegister(state, body));
    if (action === "hydrate") return finish(await handleHydrate(state, body));
    if (action === "push") return finish(await handlePush(state, body, origin));
    if (action === "sendEmail") return finish(await handleSendEmail(state, body, origin, { clientIp }));
    if (action === "requestPasswordReset") {
      return finish(await handleRequestPasswordReset(state, body, origin, { clientIp }));
    }
    if (action === "requestSignInLink") {
      return finish(await handleRequestSignInLink(state, body, origin, { allowSignInPreview, clientIp }));
    }
    if (action === "completeSignInLink") return finish(await handleCompleteSignInLink(state, body));
    if (action === "peekReset") return finish(await handlePeekReset(state, body));
    if (action === "completeReset") return finish(await handleCompleteReset(state, body));
    return finish(json(400, { ok: false, error: "Unknown request." }));
  } catch (err) {
    const message = err?.message || "The server could not complete that request.";
    const status = err?.code === "gmail-not-configured" ? 400 : 500;
    return finish(json(status, { ok: false, error: message, code: err?.code || null }));
  }
}

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "Content-Type",
  "Access-Control-Allow-Methods": "POST, OPTIONS, GET",
};

async function netlifyHandler(event) {
  if (event.httpMethod === "OPTIONS") {
    return { statusCode: 204, headers: CORS_HEADERS, body: "" };
  }
  if (event.httpMethod === "GET") {
    const result = await handleRequest({ action: "health" });
    return {
      statusCode: result.status,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify(result.body),
    };
  }
  if (event.httpMethod !== "POST") {
    return {
      statusCode: 405,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify({ ok: false, error: "POST only" }),
    };
  }
  let payload = {};
  try {
    payload = JSON.parse(event.body || "{}");
  } catch (_) {
    return {
      statusCode: 400,
      headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
      body: JSON.stringify({ ok: false, error: "Invalid JSON" }),
    };
  }
  const origin = event.headers?.origin || event.headers?.Origin || "";
  const forwarded = event.headers?.["x-nf-client-connection-ip"] || event.headers?.["client-ip"] || event.headers?.["x-forwarded-for"] || "";
  const clientIp = String(forwarded).split(",")[0].trim();
  const result = await handleRequest(payload, { origin, clientIp });
  return {
    statusCode: result.status,
    headers: { ...CORS_HEADERS, "Content-Type": "application/json" },
    body: JSON.stringify(result.body),
  };
}

function previewEmailHtml(kind = "invite") {
  const sample = {
    kind,
    name: "Alex",
    subject: "Your sensory questionnaire from Soulful Sensory OT",
    questionnaireType: "Adult · Home",
    email: "alex@example.com",
    password: "Trail-example",
    expiresAt: "23 September 2026",
    inviteUrl: "http://127.0.0.1:8787/?invite=1",
    resetUrl:
      kind === "sign-in-link"
        ? "http://127.0.0.1:8787/?signin=preview"
        : "http://127.0.0.1:8787/?reset=preview",
    message:
      "Hello Alex,\n\nYour occupational therapist has created an account for you to complete a sensory questionnaire.",
  };
  if (kind === "report") {
    sample.subject = "Completed: Alex — Sensory screening";
    sample.reportUrl = "http://127.0.0.1:8787/?report=preview";
    sample.intro =
      "A sensory questionnaire has been completed. Open the link in this email to view this report.";
    sample.sections = [
      {
        heading: "Patient details",
        rows: [
          ["Name", "Alex"],
          ["Age", "34"],
          ["Email", "alex@example.com"],
          ["Questionnaire", "Adult · Home"],
        ],
      },
      {
        heading: "Total score",
        rows: [
          ["Sensitive / avoiding", "18"],
          ["Sensory neutral", "11"],
          ["Sensory seeking", "9"],
        ],
      },
      { heading: "Overall pattern", text: "Sensory Sensitive / Avoiding" },
      { heading: "Sensory trail character", text: "Sensory Observer · Low threshold – Sensitive" },
    ];
  }
  return buildEmailHtml(sample, { publicImages: true });
}

module.exports = {
  handleRequest,
  netlifyHandler,
  previewEmailHtml,
  mergeUsers,
  practiceNotifyEmail,
  therapistCredit,
  completionNoticeRecipients,
  needsPracticeCompletionNotice,
  needsTherapistCompletionNotice,
  therapistTokenBalance,
};

