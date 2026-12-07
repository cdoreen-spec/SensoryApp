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

const { buildEmailHtml, emailAttachments } = require("./email-layout");
const { therapistSummaryAttachment, coupleScoreSummaryAttachment } = require("./therapist-summary");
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
  };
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
    assessmentId: user.assessmentId || null,
    reportVisibility: user.reportVisibility || "",
    screeningCompletedAt: user.screeningCompletedAt || null,
    createdAt: user.createdAt,
    lastLoginAt: user.lastLoginAt || null,
    updatedAt: user.updatedAt || null,
  };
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
    (user) => user.role === ROLES.admin || (user.email === email && user.role !== ROLES.patient)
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
      createdAt: new Date().toISOString(),
      lastLoginAt: null,
      updatedAt: null,
    });
    return true;
  }
  existing.role = ROLES.admin;
  existing.status = STATUS.active;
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
  pruneSessions(state);
  if (passwordsChanged || state.users.length !== before) await saveState(state);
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
    if (!user || user.screeningCompletedAt) continue;
    user.screeningCompletedAt = item.completedAt || now;
    user.updatedAt = now;
  }
}

function isPatientUser(user) {
  return user?.role === ROLES.patient;
}

/**
 * Patient questionnaires may share an email. Each invite stays its own account.
 * Therapist and admin emails stay unique so practice sign-in is not overwritten.
 */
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
        const merged = { ...current, ...user, id: existingId };
        if (isPatientUser(merged) && !isPatientUser(current)) continue;
        map.set(existingId, merged);
        if (!isPatientUser(merged) && merged.email) {
          staffByEmail.set(normalizeEmail(merged.email), existingId);
        }
      }
      continue;
    }
    map.set(user.id, user);
    if (!isPatientUser(user) && email) staffByEmail.set(email, user.id);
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

function staffSnapshot(state) {
  return {
    users: state.users,
    assessments: state.assessments,
    coupleSessions: state.coupleSessions,
    payments: state.payments,
    settings: state.settings,
    replace: true,
  };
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

function therapistCredit(state, item) {
  const users = state?.users || [];
  const patient = users.find((user) => user && item?.patientUserId && user.id === item.patientUserId);
  const therapistId = patient?.createdByUserId || item?.createdByUserId || "";
  const therapist = users.find((user) => user && therapistId && user.id === therapistId);
  const name = String(therapist?.name || patient?.createdByName || item?.therapistName || "").trim();
  const email = normalizeEmail(therapist?.email || patient?.createdByEmail || "");
  if (name && email) return `${name} · ${email}`;
  return name || email;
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
    users: [withCreatorName(state, user)],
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

function issueSession(state, user) {
  pruneSessions(state);
  const token = createSessionToken();
  state.sessions[token] = {
    userId: user.id,
    role: user.role,
    createdAt: new Date().toISOString(),
    expiresAt: new Date(
      Date.now() +
        (user.role === ROLES.admin || user.role === ROLES.therapist
          ? STAFF_SESSION_TTL_MS
          : SESSION_TTL_MS)
    ).toISOString(),
  };
  return token;
}

function gmailConfigured() {
  return Boolean(
    (process.env.GMAIL_USER || clinicianEmail()) && process.env.GMAIL_APP_PASSWORD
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
      "Gmail is not connected yet. Add GMAIL_USER and GMAIL_APP_PASSWORD in the hosting environment (or .env for local testing)."
    );
    err.code = "gmail-not-configured";
    throw err;
  }
  const nodemailer = require("nodemailer");
  const fromUser = process.env.GMAIL_USER || clinicianEmail();
  const transporter = nodemailer.createTransport({
    service: "gmail",
    auth: {
      user: fromUser,
      pass: String(process.env.GMAIL_APP_PASSWORD).replace(/\s+/g, ""),
    },
  });
  let summaryFile = null;
  let coupleScoreFile = null;
  if ((kind || "") === "report") {
    try {
      coupleScoreFile = coupleScoreSummaryAttachment(summaryRecords);
      summaryFile = coupleScoreFile || therapistSummaryAttachment(summaryRecords);
    } catch (err) {
      console.error(`Therapist summary attachment failed: ${err.message}`);
    }
  }
  const summaryNote = coupleScoreFile
    ? "A one-page summary of each partner’s sensory scores is attached."
    : summaryFile
      ? "A one-page therapist summary is attached."
      : "";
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
  };
  await transporter.sendMail({
    from: `"Soulful Sensory OT" <${fromUser}>`,
    to,
    replyTo: clinicianEmail(),
    subject: String(subject || "Soulful Sensory OT"),
    text: [String(message || "").trim(), summaryNote].filter(Boolean).join("\n\n"),
    html: buildEmailHtml(template),
    attachments: [...emailAttachments(), ...(summaryFile ? [summaryFile] : [])],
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
    ? "A sensory questionnaire has been completed. Open the link in this email to view this report."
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
    summary: { ...(slot.summary || {}), patientName: name },
  };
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
    if (!session || session.combinedReportEmailedAt) continue;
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
      "Both partners have finished. A one-page summary of each partner’s sensory scores is attached. Each link opens that partner’s saved report.";
    const noticeRows = [
      ["Partner 1", nameA],
      ["Partner 2", nameB],
    ];
    if (therapist) noticeRows.push(["Therapist", therapist]);
    try {
      await sendGmail({
        to: practiceNotifyEmail(),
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
      });
      session.combinedReportEmailedAt = new Date().toISOString();
      console.log(`Combined couple report emailed for ${nameA} & ${nameB}`);
    } catch (err) {
      console.error(`Combined couple report email failed for ${id}: ${err.message}`);
    }
  }
}

async function emailNewlyCompleted(beforeItems, items, origin, state) {
  const before = new Map((beforeItems || []).filter((item) => item?.id).map((item) => [item.id, item]));
  for (const item of items || []) {
    const previous = before.get(item.id);
    if (!needsPracticeCompletionNotice(previous, item)) continue;
    const report = completionReport(item, origin, state);
    try {
      await sendGmail({
        to: practiceNotifyEmail(),
        subject: report.subject,
        message: report.message,
        name: report.name,
        kind: "report",
        intro: report.intro,
        sections: report.sections,
        reportUrl: report.reportUrl,
        summaryRecords: [item],
      });
      const sentAt = new Date().toISOString();
      item.reportEmailedAt = sentAt;
      item.practiceNotifiedAt = sentAt;
      console.log(`Report emailed to ${practiceNotifyEmail()} for ${report.name}`);
    } catch (err) {
      console.error(`Report email failed for ${report.name}: ${err.message}`);
    }
  }
}

async function handleLogin(state, body, origin) {
  const email = normalizeEmail(body.email);
  const password = String(body.password || "");
  const inviteToken = String(body.inviteToken || "").trim();
  let candidates = state.users.filter((entry) => entry.email === email);
  if (inviteToken) {
    const invited = (state.users || []).find((entry) => entry.inviteToken && entry.inviteToken === inviteToken);
    if (!invited || invited.role !== ROLES.patient) {
      return json(401, { ok: false, error: "This questionnaire link is not valid." });
    }
    if (email && invited.email !== email) {
      return json(401, { ok: false, error: "Use the email and password sent for this questionnaire." });
    }
    const expires = Date.parse(invited.expiresAt || "") || 0;
    if (expires && expires < Date.now()) {
      return json(403, { ok: false, error: "This questionnaire invitation has expired." });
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
    mergeSnapshot(state, body.localSnapshot);
    await emailNewlyCompleted(beforeAssessments, state.assessments.items, origin, state);
    await emailCombinedCoupleReports(state, origin);
  }
  user.lastLoginAt = new Date().toISOString();
  if (user.temporaryPassword) delete user.temporaryPassword;
  user.updatedAt = user.lastLoginAt;
  const token = issueSession(state, user);
  await saveState(state);
  const snapshot = isStaff(user) ? staffSnapshot(state) : patientSnapshot(state, user);
  return json(200, { ok: true, token, user: publicUser(user), ...snapshot });
}

async function handleLoginWithInvite(state, body) {
  const inviteToken = String(body.inviteToken || "").trim();
  const user = (state.users || []).find((entry) => entry.inviteToken && entry.inviteToken === inviteToken);
  if (!user || user.role !== ROLES.patient) {
    return json(401, { ok: false, error: "This questionnaire link is not valid." });
  }
  if (user.status !== STATUS.active) {
    return json(403, { ok: false, error: "This account is not active." });
  }
  const expires = Date.parse(user.expiresAt || "") || 0;
  if (expires && expires < Date.now()) {
    return json(403, { ok: false, error: "This questionnaire invitation has expired." });
  }
  if (user.temporaryPassword) delete user.temporaryPassword;
  user.lastLoginAt = new Date().toISOString();
  user.updatedAt = user.lastLoginAt;
  const token = issueSession(state, user);
  await saveState(state);
  return json(200, { ok: true, token, user: publicUser(user), ...patientSnapshot(state, user) });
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
  if (role === ROLES.patient) {
    return json(400, { ok: false, error: "Patient registration is currently closed." });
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
    return json(200, { ok: true, ...staffSnapshot(state) });
  }
  if (sessionUser && sessionUser.role === ROLES.patient) {
    return json(200, { ok: true, ...patientSnapshot(state, sessionUser) });
  }
  const inviteToken = String(body.inviteToken || "").trim();
  if (inviteToken) {
    const user = state.users.find((entry) => entry.inviteToken && entry.inviteToken === inviteToken);
    if (user) return json(200, { ok: true, ...patientSnapshot(state, user) });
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
          users: [user],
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
    mergeSnapshot(state, body);
    await emailNewlyCompleted(beforeAssessments, state.assessments.items, origin, state);
    await emailCombinedCoupleReports(state, origin);
    await saveState(state);
    return json(200, { ok: true, ...staffSnapshot(state) });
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
  return json(200, { ok: true, ...patientSnapshot(state, user) });
}

function summaryRecordsForEmail(state, body) {
  const incoming = Array.isArray(body.summaryRecords) ? body.summaryRecords : [];
  return incoming.map((record) => {
    const id = String(record?.id || "").trim();
    const stored = id
      ? (state.assessments?.items || []).find((entry) => entry && entry.id === id)
      : null;
    if (stored && stored.answers) return stored;
    return record;
  });
}

async function handleSendEmail(state, body, origin) {
  const to = normalizeEmail(body.to);
  const clinician = clinicianEmail();
  const practice = practiceNotifyEmail();
  const sessionUser = getSessionUser(state, body.sessionToken);
  const inviteUser = String(body.inviteToken || "").trim()
    ? state.users.find((entry) => entry.inviteToken === String(body.inviteToken).trim())
    : null;

  let allowed = false;
  if (sessionUser && isStaff(sessionUser)) allowed = true;
  else if ((to === clinician || to === practice) && (body.kind === "report" || (sessionUser && sessionUser.role === ROLES.patient) || inviteUser)) {
    allowed = true;
  }
  else if (body.kind === "password-reset" || body.kind === "sign-in-link") {
    const target =
      state.users.find((entry) => entry.email === to && entry.role !== ROLES.patient) ||
      state.users.find((entry) => entry.email === to);
    allowed = canReceivePasswordReset(target);
    if (!allowed) return json(200, { ok: true, sent: false }, origin);
  }

  if (!allowed) return json(401, { ok: false, error: "You are not allowed to send this email." }, origin);
  if (!to) return json(400, { ok: false, error: "This email is missing a recipient." }, origin);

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
    summaryRecords: summaryRecordsForEmail(state, body),
  });
  return json(200, { ok: true, ...result });
}

async function handleRequestPasswordReset(state, body, origin) {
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
    ...staffSnapshot(state),
  });
}

async function handleRequest(body, { origin, allowSignInPreview } = {}) {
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
    if (action === "loginWithInvite") return finish(await handleLoginWithInvite(state, body));
    if (action === "register") return finish(await handleRegister(state, body));
    if (action === "hydrate") return finish(await handleHydrate(state, body));
    if (action === "push") return finish(await handlePush(state, body, origin));
    if (action === "sendEmail") return finish(await handleSendEmail(state, body, origin));
    if (action === "requestPasswordReset") {
      return finish(await handleRequestPasswordReset(state, body, origin));
    }
    if (action === "requestSignInLink") {
      return finish(await handleRequestSignInLink(state, body, origin, { allowSignInPreview }));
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
  const result = await handleRequest(payload, { origin });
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
  needsPracticeCompletionNotice,
};

