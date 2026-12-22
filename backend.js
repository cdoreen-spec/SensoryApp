/**
 * Shared store + Gmail client for Soulful Sensory OT.
 * Talks to the Netlify function or the local Node API.
 */
const SSOT_BACKEND_SESSION_KEY = "ssot-backend-session-v1";
const SSOT_PUBLIC_ORIGIN_KEY = "ssot-public-origin-v1";
const SSOT_USERS_KEY = "ssot-users-v1";
const SSOT_SETTINGS_KEY = "ssot-settings-v1";
const SSOT_ASSESSMENTS_KEY = "ssot-assessments-v1";
const SSOT_COUPLE_KEY = "ssot-couple-sessions-v1";
const SSOT_PAYMENTS_KEY = "ssot-payments-v1";

const SsotBackend = (() => {
  let applying = false;
  let pushLocked = false;
  let pushTimer = null;
  let inFlight = null;
  let lastError = null;
  let live = null;

  function isLocalHost(hostname) {
    const host = String(hostname || "").toLowerCase().replace(/^\[|\]$/g, "");
    if (host === "localhost" || host === "127.0.0.1" || host === "::1" || host === "0.0.0.0") return true;
    if (/^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return true;
    return host.includes(":") && /^[0-9a-f:]+$/i.test(host);
  }

  function rememberPublicOrigin(origin) {
    const value = String(origin || "").trim().replace(/\/$/, "");
    if (!value) return;
    try {
      const host = new URL(value).hostname;
      if (isLocalHost(host)) return;
      localStorage.setItem(SSOT_PUBLIC_ORIGIN_KEY, value);
    } catch (_) {
      /* ignore */
    }
  }

  function rememberCurrentOrigin() {
    if (typeof location === "undefined") return;
    if (location.protocol !== "http:" && location.protocol !== "https:") return;
    rememberPublicOrigin(location.origin);
  }

  function publicAppUrl() {
    const cfg = typeof APP_CONFIG !== "undefined" ? APP_CONFIG : {};
    const configured = String(cfg.publicAppUrl || "").trim().replace(/\/$/, "");
    if (configured) return configured;
    try {
      const saved = localStorage.getItem(SSOT_PUBLIC_ORIGIN_KEY) || "";
      if (saved) {
        const host = new URL(saved).hostname;
        if (isLocalHost(host)) localStorage.removeItem(SSOT_PUBLIC_ORIGIN_KEY);
        else return saved.replace(/\/$/, "");
      }
    } catch (_) {
      /* ignore */
    }
    if (
      typeof location !== "undefined" &&
      (location.protocol === "http:" || location.protocol === "https:") &&
      !isLocalHost(location.hostname)
    ) {
      return location.origin;
    }
    return "";
  }

  function configuredUrl() {
    const cfg = typeof APP_CONFIG !== "undefined" ? APP_CONFIG : {};
    const value = cfg.backendUrl;
    if (value === false || value === "off") return "";
    if (typeof value === "string" && value.trim()) return value.trim().replace(/\/$/, "");
    if (typeof location === "undefined") return "";
    if (location.protocol !== "http:" && location.protocol !== "https:") return "";
    const host = location.hostname;
    const port = location.port;
    if (host.endsWith("netlify.app") || host.endsWith("netlify.com") || port === "8888") {
      return `${location.origin}/.netlify/functions/ssot`;
    }
    if (isLocalHost(host)) {
      if (port === "8787") return `${location.origin}/api/ssot`;
      if (port === "8080" || port === "5500" || port === "3000") {
        return "http://127.0.0.1:8787/api/ssot";
      }
      return "";
    }
    // Cloudflare (or any other public host) in front of the practice server.
    return `${location.origin}/api/ssot`;
  }

  function isEnabled() {
    return Boolean(configuredUrl());
  }

  const STAFF_SESSION_TTL_MS = 2 * 60 * 60 * 1000;

  function readPersistedSessionToken() {
    try {
      const raw = localStorage.getItem(SSOT_BACKEND_SESSION_KEY);
      if (!raw || raw[0] !== "{") return "";
      const parsed = JSON.parse(raw);
      const expires = Date.parse(parsed?.expiresAt || "");
      if (!parsed?.token || !Number.isFinite(expires) || expires < Date.now()) {
        localStorage.removeItem(SSOT_BACKEND_SESSION_KEY);
        return "";
      }
      return String(parsed.token);
    } catch (_) {
      return "";
    }
  }

  function getSessionToken() {
    const persisted = readPersistedSessionToken();
    if (persisted) return persisted;
    try {
      return sessionStorage.getItem(SSOT_BACKEND_SESSION_KEY) || "";
    } catch (_) {
      return "";
    }
  }

  function setSessionToken(token, options = {}) {
    const persist = options.persist === true;
    try {
      if (!token) {
        sessionStorage.removeItem(SSOT_BACKEND_SESSION_KEY);
        localStorage.removeItem(SSOT_BACKEND_SESSION_KEY);
        return;
      }
      if (persist) {
        localStorage.setItem(
          SSOT_BACKEND_SESSION_KEY,
          JSON.stringify({
            token,
            expiresAt: new Date(Date.now() + STAFF_SESSION_TTL_MS).toISOString(),
          })
        );
        sessionStorage.removeItem(SSOT_BACKEND_SESSION_KEY);
        return;
      }
      sessionStorage.setItem(SSOT_BACKEND_SESSION_KEY, token);
      localStorage.removeItem(SSOT_BACKEND_SESSION_KEY);
    } catch (_) {
      /* ignore */
    }
  }

  function clearSession() {
    setSessionToken("");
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

  function inviteTokenFromUrl() {
    try {
      return new URLSearchParams(location.search).get("patient") || "";
    } catch (_) {
      return "";
    }
  }

  function resetTokenFromUrl() {
    try {
      return new URLSearchParams(location.search).get("reset") || "";
    } catch (_) {
      return "";
    }
  }

  function localSnapshot() {
    return {
      users: readJson(SSOT_USERS_KEY, []),
      assessments: readJson(SSOT_ASSESSMENTS_KEY, { version: 1, items: [] }),
      coupleSessions: readJson(SSOT_COUPLE_KEY, { version: 1, sessions: {} }),
      payments: readJson(SSOT_PAYMENTS_KEY, { version: 1, currency: "ZAR", items: [] }),
      settings: readJson(SSOT_SETTINGS_KEY, {}),
    };
  }

  function itemTime(item) {
    return Date.parse(item?.savedAt || item?.completedAt || item?.updatedAt || item?.createdAt || 0) || 0;
  }

  function assessmentIsFinished(item) {
    return item?.status === "complete" || Boolean(item?.completedAt && item?.summary);
  }

  function mergeById(existing, incoming) {
    const map = new Map();
    for (const item of existing || []) {
      if (item?.id) map.set(item.id, item);
    }
    for (const item of incoming || []) {
      if (!item?.id) continue;
      const current = map.get(item.id);
      if (current && assessmentIsFinished(current) && !assessmentIsFinished(item)) continue;
      if (!current || itemTime(item) >= itemTime(current)) map.set(item.id, item);
    }
    return [...map.values()];
  }

  function applySnapshot(snapshot) {
    if (!snapshot || snapshot.empty) return;
    applying = true;
    try {
      if (snapshot.linkOnly) {
        writeJson(SSOT_USERS_KEY, Array.isArray(snapshot.users) ? snapshot.users : []);
        writeJson(SSOT_ASSESSMENTS_KEY, { version: 1, items: [] });
        writeJson(SSOT_COUPLE_KEY, { version: 1, sessions: {} });
        writeJson(SSOT_PAYMENTS_KEY, { version: 1, currency: "ZAR", items: [] });
        return;
      }
      const replace = snapshot.replace === true;
      if (Array.isArray(snapshot.users)) {
        if (replace) writeJson(SSOT_USERS_KEY, snapshot.users);
        else writeJson(SSOT_USERS_KEY, mergeById(readJson(SSOT_USERS_KEY, []), snapshot.users));
      }
      if (snapshot.assessments) {
        const incoming = Array.isArray(snapshot.assessments)
          ? snapshot.assessments
          : snapshot.assessments.items;
        if (Array.isArray(incoming)) {
          const current = readJson(SSOT_ASSESSMENTS_KEY, { version: 1, items: [] });
          writeJson(SSOT_ASSESSMENTS_KEY, {
            version: 1,
            items: replace ? incoming : mergeById(current.items || [], incoming),
          });
        }
      }
      if (snapshot.coupleSessions) {
        const incoming =
          snapshot.coupleSessions.sessions ||
          (snapshot.coupleSessions.version ? {} : snapshot.coupleSessions);
        if (replace) {
          writeJson(SSOT_COUPLE_KEY, { version: 1, sessions: incoming || {} });
        } else {
          const current = readJson(SSOT_COUPLE_KEY, { version: 1, sessions: {} });
          writeJson(SSOT_COUPLE_KEY, {
            version: 1,
            sessions: { ...(current.sessions || {}), ...(incoming || {}) },
          });
        }
      }
      if (snapshot.payments && replace) {
        writeJson(
          SSOT_PAYMENTS_KEY,
          Array.isArray(snapshot.payments)
            ? { version: 1, currency: "ZAR", items: snapshot.payments }
            : snapshot.payments
        );
      }
      if (snapshot.settings && typeof snapshot.settings === "object") {
        const current = readJson(SSOT_SETTINGS_KEY, {});
        const next = { ...current, ...snapshot.settings };
        if (replace && !Object.prototype.hasOwnProperty.call(snapshot.settings, "privacyRequests")) {
          delete next.privacyRequests;
        }
        writeJson(SSOT_SETTINGS_KEY, next);
      }
      if (Array.isArray(snapshot.activityLog)) {
        writeJson("ssot-activity-v1", snapshot.activityLog);
      }
      if (snapshot.token) {
        const role = snapshot.user?.role;
        setSessionToken(snapshot.token, {
          persist: role === "therapist" || role === "admin",
        });
      }
    } finally {
      applying = false;
    }
  }

  async function request(payload) {
    const url = configuredUrl();
    if (!url) throw new Error("The shared practice store is not connected.");
    const response = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify(payload),
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data) {
      const err = new Error((data && data.error) || "The practice server could not complete that request.");
      err.code = data?.code || null;
      throw err;
    }
    live = true;
    if (data.publicOrigin) rememberPublicOrigin(data.publicOrigin);
    return data;
  }

  async function hydrate() {
    rememberCurrentOrigin();
    if (!configuredUrl()) return { ok: true, skipped: true };
    try {
      const data = await request({
        action: "hydrate",
        sessionToken: getSessionToken(),
        inviteToken: inviteTokenFromUrl(),
        resetToken: resetTokenFromUrl(),
      });
      applySnapshot(data);
      lastError = null;
      live = true;
      if (getSessionToken()) {
        flush().catch((err) => {
          console.warn("Could not sync a newer local screening:", err);
        });
      }
      return data;
    } catch (err) {
      lastError = err;
      console.warn("Could not load shared patient records:", err);
      return { ok: false, error: err.message };
    }
  }

  async function loginWithInvite(inviteToken) {
    const data = await request({
      action: "loginWithInvite",
      inviteToken,
    });
    if (!data.ok) return data;
    applySnapshot(data);
    return { ok: true, user: data.user };
  }

  async function login(email, password, inviteToken) {
    const data = await request({
      action: "login",
      email,
      password,
      inviteToken: inviteToken || "",
      localSnapshot: localSnapshot(),
    });
    if (!data.ok) return data;
    applySnapshot(data);
    return { ok: true, user: data.user };
  }

  async function register(details) {
    const data = await request({
      action: "register",
      ...details,
    });
    if (!data.ok) return data;
    applySnapshot(data);
    return data;
  }

  async function doPush() {
    if (!isEnabled() || applying) return null;
    const token = getSessionToken();
    if (!token) return null;
    const snapshot = localSnapshot();
    const data = await request({
      action: "push",
      sessionToken: token,
      ...snapshot,
    });
    if (data && (data.users || data.assessments)) applySnapshot(data);
    return data;
  }

  function schedulePush() {
    if (!isEnabled() || applying || !getSessionToken()) return;
    clearTimeout(pushTimer);
    pushTimer = setTimeout(() => {
      inFlight = doPush()
        .catch((err) => {
          lastError = err;
          console.warn("Could not save shared patient records:", err);
        })
        .finally(() => {
          inFlight = null;
        });
    }, 500);
  }

  async function flush() {
    if (!isEnabled()) return;
    clearTimeout(pushTimer);
    if (inFlight) {
      try {
        await inFlight;
      } catch (_) {
        /* already logged */
      }
    }
    try {
      await doPush();
    } catch (err) {
      lastError = err;
      throw err;
    }
  }

  function noteChanged() {
    if (pushLocked) return;
    schedulePush();
  }

  function removeKeysWithPrefix(storage, prefix) {
    const keys = [];
    for (let i = 0; i < storage.length; i += 1) {
      const key = storage.key(i);
      if (key && key.startsWith(prefix)) keys.push(key);
    }
    keys.forEach((key) => storage.removeItem(key));
  }

  function clearBrowserCaches() {
    if (typeof caches !== "undefined" && caches.keys) {
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key)))).catch(() => {});
    }
    if (typeof indexedDB !== "undefined" && indexedDB.databases) {
      indexedDB.databases().then((dbs) => {
        (dbs || []).forEach((db) => {
          if (db && db.name) indexedDB.deleteDatabase(db.name);
        });
      }).catch(() => {});
    }
  }

  function clearPatientDevice(options = {}) {
    const keepToken = String(options.keepInviteToken || "").trim();
    pushLocked = true;
    clearTimeout(pushTimer);
    applying = true;
    try {
      let kept = null;
      if (keepToken) {
        const users = readJson(SSOT_USERS_KEY, []);
        const match = (Array.isArray(users) ? users : []).find(
          (user) => user && user.role === "patient" && user.inviteToken === keepToken
        );
        if (match) {
          const hospital = match.category === "hospital";
          kept = {
            id: match.id,
            role: "patient",
            status: match.status || "active",
            name: hospital ? match.clientCode || "" : match.name || "",
            firstName: hospital ? "" : match.firstName || "",
            surname: hospital ? "" : match.surname || "",
            email: hospital && match.emailKept !== true ? "" : match.email || "",
            clientCode: hospital ? match.clientCode || "" : "",
            category: match.category || "private",
            questionnaireType: match.questionnaireType || "",
            lifeContext: match.lifeContext || "",
            inviteToken: match.inviteToken || "",
            expiresAt: match.expiresAt || null,
            reportVisibility: match.reportVisibility || "",
            emailKept: match.emailKept === true,
            notes: "",
            phone: "",
          };
        }
      }
      writeJson(SSOT_USERS_KEY, kept ? [kept] : []);
      writeJson(SSOT_ASSESSMENTS_KEY, { version: 1, items: [] });
      writeJson(SSOT_COUPLE_KEY, { version: 1, sessions: {} });
      writeJson(SSOT_PAYMENTS_KEY, { version: 1, currency: "ZAR", items: [] });
      try {
        localStorage.removeItem("ssot-activity-v1");
        localStorage.removeItem("ssot-session-v1");
        removeKeysWithPrefix(localStorage, "ssot-sensory-draft");
        const settings = readJson(SSOT_SETTINGS_KEY, {});
        if (settings && Object.prototype.hasOwnProperty.call(settings, "privacyRequests")) {
          delete settings.privacyRequests;
          writeJson(SSOT_SETTINGS_KEY, settings);
        }
      } catch (_) {
        /* ignore */
      }
      clearSession();
      try {
        sessionStorage.removeItem("ssot-session-v1");
        sessionStorage.removeItem("ssot-kiosk-v1");
        sessionStorage.removeItem("soulfulPainSelected");
        sessionStorage.removeItem("ssot-clinician-unlocked");
        removeKeysWithPrefix(sessionStorage, "ssot-couple-unlock");
        removeKeysWithPrefix(sessionStorage, "ssot-sensory");
      } catch (_) {
        /* ignore */
      }
    } finally {
      applying = false;
      pushLocked = false;
    }
    clearBrowserCaches();
  }

  function wipeLocalClinical() {
    clearPatientDevice();
  }

  async function fullReportPdf({ assessmentId = "", record = null, couple = false, coupleId = "", records = null } = {}) {
    return request({
      action: "fullReportPdf",
      sessionToken: getSessionToken(),
      assessmentId,
      record,
      couple: Boolean(couple),
      coupleId,
      records,
    });
  }

  async function practiceAction(action, fields = {}) {
    if (getSessionToken()) {
      try {
        await flush();
      } catch (err) {
        console.warn("Could not save before the practice action:", err);
      }
    }
    const data = await request({
      action,
      sessionToken: getSessionToken(),
      origin: publicAppUrl() || (typeof location !== "undefined" ? location.origin : ""),
      ...fields,
    });
    if (data && (data.users || data.assessments || data.token)) applySnapshot(data);
    if (Array.isArray(data?.activityLog)) writeJson("ssot-activity-v1", data.activityLog);
    return data;
  }

  async function startInSession(patientId) {
    pushLocked = true;
    clearTimeout(pushTimer);
    try {
      const data = await request({
        action: "startInSession",
        sessionToken: getSessionToken(),
        patientId,
      });
      applying = true;
      try {
        const users = Array.isArray(data.users) ? data.users : data.user ? [data.user] : [];
        writeJson(SSOT_USERS_KEY, users);
        const items = Array.isArray(data.assessments) ? data.assessments : data.assessments?.items || [];
        writeJson(SSOT_ASSESSMENTS_KEY, { version: 1, items });
        const sessions = data.coupleSessions?.sessions || {};
        writeJson(SSOT_COUPLE_KEY, { version: 1, sessions });
        setSessionToken(data.token, { persist: false });
      } finally {
        applying = false;
      }
      return data;
    } finally {
      pushLocked = false;
    }
  }

  async function endInSession(finished) {
    const token = getSessionToken();
    if (!token) return { ok: false };
    try {
      return await request({ action: "endInSession", sessionToken: token, finished: Boolean(finished) });
    } catch (err) {
      return { ok: false, error: err.message };
    }
  }

  async function sendEmail({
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
    try {
      await flush();
    } catch (err) {
      console.warn("Saved screening could not sync before the email was sent:", err);
    }
    if ((kind || "") === "invite" && !getSessionToken()) {
      const err = new Error("Sign in again before sending the questionnaire link.");
      err.code = "server-session";
      throw err;
    }
    const data = await request({
      action: "sendEmail",
      sessionToken: getSessionToken(),
      inviteToken: inviteTokenFromUrl(),
      kind: kind || "",
      to,
      subject,
      message,
      name,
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
    });
    if (!data.ok) {
      const err = new Error(data.error || "Gmail could not send the email.");
      err.code = data.code || null;
      throw err;
    }
    return { provider: "gmail" };
  }

  async function requestPasswordReset(email) {
    return request({
      action: "requestPasswordReset",
      email,
      origin: publicAppUrl() || (typeof location !== "undefined" ? location.origin : ""),
    });
  }

  async function peekReset(token) {
    return request({ action: "peekReset", token });
  }

  async function completeReset({ token, password }) {
    return request({ action: "completeReset", token, password });
  }

  async function requestSignInLink(email) {
    return request({
      action: "requestSignInLink",
      email,
      origin: publicAppUrl() || (typeof location !== "undefined" ? location.origin : ""),
    });
  }

  async function completeSignInLink(token) {
    const data = await request({ action: "completeSignInLink", token });
    if (!data.ok) return data;
    applySnapshot(data);
    return { ok: true, user: data.user };
  }

  return {
    isEnabled,
    publicAppUrl,
    hydrate,
    login,
    loginWithInvite,
    register,
    flush,
    noteChanged,
    practiceAction,
    fullReportPdf,
    startInSession,
    endInSession,
    wipeLocalClinical,
    clearPatientDevice,
    sendEmail,
    requestPasswordReset,
    peekReset,
    completeReset,
    requestSignInLink,
    completeSignInLink,
    clearSession,
    getSessionToken,
    lastError: () => lastError,
  };
})();
