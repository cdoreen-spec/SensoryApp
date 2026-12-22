/**
 * Hospital and private-patient tools for Soulful Sensory OT.
 * Access rules are enforced on the practice server. This file draws the screens.
 */
const Hospital = (() => {
  const KIOSK_KEY = "ssot-kiosk-v1";
  const ACTIVITY_KEY = "ssot-activity-v1";

  const ACTION_LABELS = {
    "patient.created": "Patient created",
    "report.viewed": "Report viewed",
    "report.downloaded": "Report downloaded",
    "link.sent": "Link emailed",
    "link.copied": "Link copied",
    "session.started": "Started in session",
    "session.finished": "In-session questionnaire finished",
    "session.exited": "Device handed back",
    "snapshot.group": "Snapshot sent to a group",
    "paper.printed": "Paper questionnaire printed",
    "paper.entered": "Paper answers entered",
    "questionnaire.completed": "Questionnaire completed",
    "access.updated": "Hospital access updated",
    "therapist.created": "Therapist added",
    "therapist.deactivated": "Therapist deactivated",
    "therapist.activated": "Therapist activated",
    "therapist.removed": "Therapist removed",
    "therapist.reset": "Therapist password reset",
    "therapist.tokens": "Therapist tokens updated",
    "therapist.tokens.requested": "Therapist requested tokens",
  };

  function actor() {
    return typeof currentAuthUser === "function" ? currentAuthUser() : null;
  }

  function isAdminView() {
    const user = actor();
    if (!user || user.role !== "admin") return false;
    if (typeof adminPreviewMode === "function" && adminPreviewMode() === "therapist") return false;
    return true;
  }

  function linkDays() {
    if (typeof Auth !== "undefined" && Auth.linkExpiryDays) return Auth.linkExpiryDays();
    return 7;
  }

  function canSeePatient(patient) {
    if (!patient || patient.role !== "patient") return false;
    const user = actor();
    if (!user) return false;
    if (isAdminView()) return true;
    if (patient.category !== "hospital") return false;
    if (patient.createdByUserId && patient.createdByUserId === user.id) return true;
    return Array.isArray(patient.grantedTherapistIds) && patient.grantedTherapistIds.includes(user.id);
  }

  function patientForItem(item) {
    if (typeof patientAccountForAssessment !== "function") return null;
    return patientAccountForAssessment(item);
  }

  function itemCategory(item) {
    const patient = patientForItem(item);
    if (patient?.category === "hospital") return "hospital";
    return "private";
  }

  function visibleItems(items) {
    const list = Array.isArray(items) ? items : [];
    return list.filter((item) => {
      const patient = patientForItem(item);
      if (patient && !canSeePatient(patient)) return false;
      if (!patient && !isAdminView()) return false;
      if (!isAdminView()) return itemCategory(item) === "hospital";
      const tab = state.patientCategoryTab === "hospital" ? "hospital" : "private";
      return itemCategory(item) === tab;
    });
  }

  function isHospitalPatient(patient, item) {
    if (patient?.category === "hospital") return true;
    if (patient) return false;
    return item?.category === "hospital";
  }

  function displayCode(patient, item) {
    if (!isHospitalPatient(patient, item)) return "";
    return (
      patient?.clientCode ||
      item?.summary?.clientCode ||
      item?.demographics?.clientCode ||
      ""
    );
  }

  function patientIdentity(patient) {
    if (patient?.category === "hospital" && patient.clientCode) {
      return { hospital: true, label: `Client code ${patient.clientCode}`, short: patient.clientCode };
    }
    const name =
      [patient?.firstName, patient?.surname].filter(Boolean).join(" ").trim() ||
      String(patient?.name || "").trim();
    return { hospital: false, label: name || "Patient", short: name || "Patient" };
  }

  function rememberPatient(user) {
    if (!user?.id || typeof Auth === "undefined" || !Auth.updateUserById) return;
    Auth.updateUserById(user.id, {
      inviteToken: user.inviteToken || "",
      expiresAt: user.expiresAt || "",
      email: user.email || "",
      emailKept: user.emailKept === true,
      clientCode: user.clientCode || "",
      category: user.category === "hospital" ? "hospital" : "private",
      grantedTherapistIds: user.grantedTherapistIds || [],
    });
  }

  async function recordActivity(action, patient, detail) {
    const entry = {
      activity: action,
      patientId: patient?.id || "",
      detail: detail || ACTION_LABELS[action] || action,
    };
    if (typeof SsotBackend !== "undefined" && SsotBackend.isEnabled() && SsotBackend.practiceAction) {
      try {
        await SsotBackend.practiceAction("recordActivity", entry);
        return;
      } catch (err) {
        console.warn("Could not record activity:", err);
      }
    }
    try {
      const items = JSON.parse(localStorage.getItem(ACTIVITY_KEY) || "[]");
      const user = actor();
      items.push({
        id: `log_${Date.now().toString(36)}`,
        at: new Date().toISOString(),
        actorUserId: user?.id || "",
        actorName: user?.name || "",
        actorRole: user?.role || "",
        action,
        patientUserId: patient?.id || "",
        clientCode: patient?.clientCode || "",
        detail: entry.detail,
      });
      localStorage.setItem(ACTIVITY_KEY, JSON.stringify(items.slice(-500)));
    } catch (_) {
      /* ignore */
    }
  }

  function readActivity() {
    try {
      const items = JSON.parse(localStorage.getItem(ACTIVITY_KEY) || "[]");
      return Array.isArray(items) ? items.slice().reverse() : [];
    } catch (_) {
      return [];
    }
  }

  function isKiosk() {
    return Boolean(state.kiosk || sessionStorage.getItem(KIOSK_KEY));
  }

  function syncChrome() {
    const active = Boolean(state.kiosk);
    document.body.classList.toggle("is-kiosk", active);
    const bar = document.getElementById("kiosk-bar");
    if (bar) {
      bar.hidden = !active;
      const code = bar.querySelector("[data-kiosk-code]");
      if (code) code.textContent = state.kioskLabel || (state.kioskCode ? `Client code ${state.kioskCode}` : "Questionnaire");
    }
    if (!active) return;
    const away =
      state.view === "home" ||
      state.view === "sensory" ||
      state.view === "dashboard" ||
      state.view === "settings" ||
      state.view === "account" ||
      state.view === "clinician";
    if (away && !state.kioskFinishing) {
      state.kioskFinishing = true;
      queueMicrotask(() => endKiosk(false));
    }
  }

  function kioskResultsPending() {
    if (!state.kiosk) return false;
    if (state.view !== "questionnaire") return false;
    return typeof STEPS !== "undefined" && STEPS[state.step]?.type === "results";
  }

  function renderKioskSaving() {
    return `
      <section class="kiosk-saving" role="status">
        <h1>Saving the questionnaire</h1>
        <p>Please hand the device back. A therapist will need to sign in.</p>
      </section>
    `;
  }

  async function finishKiosk() {
    if (state.kioskFinishing) return;
    state.kioskFinishing = true;
    try {
      if (typeof ensureAssessmentArchived === "function") ensureAssessmentArchived();
      if (typeof SsotBackend !== "undefined" && SsotBackend.flush) {
        try {
          await SsotBackend.flush();
        } catch (err) {
          console.warn("Could not save the in-session questionnaire:", err);
        }
      }
    } finally {
      await endKiosk(true);
    }
  }

  async function endKiosk(finished) {
    const snapshot = state.kioskMode === "snapshot";
    state.kiosk = false;
    state.kioskFinishing = false;
    state.kioskMode = "";
    state.kioskCode = "";
    state.kioskPatientId = null;
    try {
      sessionStorage.removeItem(KIOSK_KEY);
    } catch (_) {
      /* ignore */
    }
    if (!snapshot && typeof SsotBackend !== "undefined" && SsotBackend.endInSession) {
      try {
        await SsotBackend.endInSession(Boolean(finished));
      } catch (_) {
        /* ignore */
      }
    }
    if (typeof SsotBackend !== "undefined" && SsotBackend.wipeLocalClinical) SsotBackend.wipeLocalClinical();
    if (typeof clearScreeningMemory === "function") clearScreeningMemory();
    if (typeof Auth !== "undefined" && Auth.logoutUser) Auth.logoutUser();
    state.view = "login";
    state.step = 0;
    state.showIntroModal = false;
    state.inviteMode = false;
    state.pendingInviteToken = null;
    state.assignedRespondent = null;
    state.assignedLifeContext = null;
    state.authError = null;
    state.authNotice = snapshot
      ? "This device is locked. The snapshot was not added to any patient record. A therapist must sign in."
      : finished
        ? "The questionnaire is saved and this device is locked. A therapist must sign in to continue."
        : "This device is locked. Please hand it back. A therapist must sign in before anything else can be opened.";
    if (typeof render === "function") render({ scrollToTop: true });
  }

  async function beginInSession(patientId) {
    const patient = Auth.listUsers().find((user) => user.id === patientId);
    if (!patient || !canSeePatient(patient)) {
      state.dashboardNotice = "That patient is not available on this sign-in.";
      render();
      return;
    }
    if (patient.screeningCompletedAt || patient.linkConsumedAt) {
      state.dashboardNotice = "This questionnaire is already complete.";
      render();
      return;
    }
    try {
      if (typeof SsotBackend !== "undefined" && SsotBackend.isEnabled() && SsotBackend.startInSession) {
        if (SsotBackend.flush) {
          try {
            await SsotBackend.flush();
          } catch (err) {
            console.warn("Could not save before starting in session:", err);
          }
        }
        const data = await SsotBackend.startInSession(patientId);
        if (!data?.ok || !data.user?.id) throw new Error(data?.error || "Could not start the questionnaire.");
        Auth.setSession(data.user.id, "patient");
      } else if (Auth.isolatePatientSession) {
        const isolated = Auth.isolatePatientSession(patientId);
        if (!isolated.ok) throw new Error(isolated.error || "Could not start the questionnaire.");
        const items = readAssessments().filter((item) => item.patientUserId === patientId);
        writeAssessments(items);
      }
    } catch (err) {
      state.dashboardNotice = err?.message || "Could not start the questionnaire on this device.";
      render();
      return;
    }
    const sessionUser = Auth.getCurrentUser();
    state.kiosk = true;
    state.kioskMode = "questionnaire";
    state.kioskFinishing = false;
    state.kioskPatientId = patientId;
    const identity = patientIdentity(sessionUser || patient);
    state.kioskCode = identity.hospital ? identity.short : "";
    state.kioskLabel = identity.label;
    try {
      sessionStorage.setItem(
        KIOSK_KEY,
        JSON.stringify({ patientId, clientCode: state.kioskCode, label: state.kioskLabel })
      );
    } catch (_) {
      /* ignore */
    }
    if (typeof applyPatientAssignment === "function") applyPatientAssignment(sessionUser);
    if (typeof startAssignedQuestionnaire === "function") startAssignedQuestionnaire();
    render({ scrollToTop: true });
  }

  function resumeKiosk() {
    let saved = null;
    try {
      saved = JSON.parse(sessionStorage.getItem(KIOSK_KEY) || "null");
    } catch (_) {
      saved = null;
    }
    if (saved?.mode === "snapshot") {
      const user = actor();
      if (!user || (user.role !== "admin" && user.role !== "therapist")) {
        sessionStorage.removeItem(KIOSK_KEY);
        return;
      }
      state.kiosk = true;
      state.kioskMode = "snapshot";
      state.kioskLabel = saved.label || "Quick Snapshot";
      state.view = "snapshot-kiosk";
      return;
    }
    if (!saved?.patientId) return;
    const user = actor();
    if (!user || user.role !== "patient" || user.id !== saved.patientId) {
      sessionStorage.removeItem(KIOSK_KEY);
      return;
    }
    state.kiosk = true;
    state.kioskPatientId = saved.patientId;
    state.kioskCode = saved.clientCode || "";
    state.kioskLabel = saved.label || (state.kioskCode ? `Client code ${state.kioskCode}` : patientIdentity(user).label);
    if (state.view === "home" || state.view === "dashboard" || state.view === "login") {
      if (typeof applyPatientAssignment === "function") applyPatientAssignment(user);
      if (typeof startAssignedQuestionnaire === "function") startAssignedQuestionnaire();
    }
  }

  function assignmentOptions(selected) {
    return QUESTIONNAIRE_ASSIGNMENTS.map(
      (option) =>
        `<option value="${escapeHtml(option.id)}" ${selected === option.id ? "selected" : ""}>${escapeHtml(option.title)}</option>`
    ).join("");
  }

  function renderCreateForm() {
    const form = state.patientForm || {};
    const admin = isAdminView();
    const category = admin && form.category !== "hospital" ? "private" : "hospital";
    const type = form.questionnaireType || "adult-home";
    const assignment = parseQuestionnaireAssignment(type);
    const staff = actor();
    const remaining =
      staff?.role === "therapist" && typeof Auth !== "undefined" && Auth.therapistTokenBalance
        ? Auth.therapistTokenBalance(staff)
        : null;
    const requested = Boolean(staff?.tokenRequestedAt);
    const tokenNote =
      remaining == null
        ? ""
        : remaining === 0
          ? `<div class="token-empty" role="alert">
              <p class="error-banner">No questionnaire tokens left. Request more from the admin before allocating another questionnaire.</p>
              ${
                requested
                  ? `<p class="prefs-hint">Your request for more tokens has been sent to the admin.</p>`
                  : `<button type="button" class="btn btn-secondary" data-action="request-tokens">Request more tokens</button>`
              }
            </div>`
          : `<p class="prefs-hint">${remaining} questionnaire ${remaining === 1 ? "token" : "tokens"} left. Adding this patient uses 1 token.</p>`;
    return `
      <section class="dashboard__panel patient-create" aria-labelledby="create-patient-heading">
        <h2 id="create-patient-heading" class="dashboard__panel-title">Add a patient</h2>
        <p class="prefs-lead">
          ${
            admin
              ? `Private patients are added by name. Each hospital patient is given a new client code, such as MHF-0142, instead of a name. A link expires after ${linkDays()} days, and it also expires once the questionnaire is finished.`
              : `Choose the questionnaire this patient should complete. A new client code is created for them. A link expires after ${linkDays()} days, and it also expires once the questionnaire is finished.`
          }
        </p>
        ${tokenNote}
        ${state.patientFormError ? `<p class="error-banner" role="alert">${escapeHtml(state.patientFormError)}</p>` : ""}
        <form class="patient-create__form" data-patient-form>
          <div class="patient-create__grid">
            <label class="auth__field">
              <span>Questionnaire</span>
              <select name="patient-questionnaire-type" required>
                ${assignmentOptions(type)}
              </select>
            </label>
          </div>
          <p class="prefs-hint">${escapeHtml(assignment?.hint || "The patient completes this questionnaire. They cannot change it.")}</p>
          <p class="prefs-hint" data-hospital-fields ${category === "hospital" ? "" : "hidden"}>A new client code is created for this patient. That code is not used again.</p>
          ${
            admin
              ? `<fieldset class="prefs-section">
                  <legend>Where is this patient seen?</legend>
                  <label class="prefs-choice">
                    <input type="radio" name="patient-category" value="private" ${category === "private" ? "checked" : ""} />
                    <span><strong>Private patients</strong><em>Your own practice. Only you can see this record.</em></span>
                  </label>
                  <label class="prefs-choice">
                    <input type="radio" name="patient-category" value="hospital" ${category === "hospital" ? "checked" : ""} />
                    <span><strong>Hospital patients</strong><em>You choose which therapists can open this record.</em></span>
                  </label>
                </fieldset>
                <div class="patient-create__grid" data-private-fields ${category === "private" ? "" : "hidden"}>
                  <label class="auth__field">
                    <span>Name</span>
                    <input type="text" name="firstName" autocomplete="off" value="${escapeHtml(form.firstName || "")}" ${category === "private" ? "required" : "disabled"} />
                  </label>
                  <label class="auth__field">
                    <span>Surname (optional)</span>
                    <input type="text" name="surname" autocomplete="off" value="${escapeHtml(form.surname || "")}" ${category === "private" ? "" : "disabled"} />
                  </label>
                  <label class="auth__field">
                    <span>Phone (optional)</span>
                    <input type="tel" name="phone" autocomplete="off" value="${escapeHtml(form.phone || "")}" ${category === "private" ? "" : "disabled"} />
                  </label>
                  <label class="auth__field">
                    <span>Age (optional)</span>
                    <input type="text" name="age" inputmode="numeric" maxlength="3" value="${escapeHtml(form.age || "")}" ${category === "private" ? "" : "disabled"} />
                  </label>
                </div>
                <label class="auth__field" data-private-fields ${category === "private" ? "" : "hidden"}>
                  <span>Reason for referral (optional)</span>
                  <textarea name="reasonForReferral" rows="3" ${category === "private" ? "" : "disabled"}>${escapeHtml(form.reasonForReferral || "")}</textarea>
                </label>`
              : `<input type="hidden" name="patient-category" value="hospital" />
                <p class="prefs-hint">Name and phone are not collected for a hospital patient.</p>`
          }
          <div class="clinician__actions">
            <button type="submit" class="btn btn-primary" ${state.patientFormBusy || (remaining != null && remaining < 1) ? "disabled" : ""}>
              ${state.patientFormBusy ? "Adding…" : "Add patient"}
            </button>
            <button type="button" class="btn btn-secondary" data-action="dashboard-tab" data-tab="register">Cancel</button>
          </div>
        </form>
      </section>
    `;
  }

  function renderCreated(details) {
    const hospital = details.category === "hospital";
    const label = hospital ? details.clientCode || "Patient" : details.name || "Patient";
    return `
      <section class="dashboard__panel patient-create" aria-labelledby="patient-created-heading">
        <h2 id="patient-created-heading" class="dashboard__panel-title">Patient added</h2>
        <p class="prefs-lead">
          ${escapeHtml(label)} is ready. Start the questionnaire on this device, email a link, or show a QR code. The link expires after ${linkDays()} days.
        </p>
        <dl class="patient-create__details">
          <div><dt>${hospital ? "Client code" : "Name"}</dt><dd>${escapeHtml(label)}</dd></div>
          <div><dt>Questionnaire</dt><dd>${escapeHtml(details.questionnaireType || "—")}</dd></div>
          <div><dt>Seen at</dt><dd>${details.category === "hospital" ? "Hospital" : "Private practice"}</dd></div>
        </dl>
        <div class="clinician__actions">
          <button type="button" class="btn btn-primary" data-action="start-in-session" data-user-id="${escapeHtml(details.userId || "")}">Start in session</button>
          <button type="button" class="btn btn-secondary" data-action="email-questionnaire-link" data-user-id="${escapeHtml(details.userId || "")}">Email a link</button>
          <button type="button" class="btn btn-secondary" data-action="show-link-qr" data-user-id="${escapeHtml(details.userId || "")}">Link and QR code</button>
          <button type="button" class="btn btn-secondary" data-action="print-paper" data-user-id="${escapeHtml(details.userId || "")}">Print paper questionnaire</button>
          <button type="button" class="btn btn-secondary" data-action="create-another-patient">Add another</button>
          <button type="button" class="btn btn-secondary" data-action="dashboard-tab" data-tab="register">Back to the register</button>
        </div>
        ${renderLinkPanel()}
      </section>
    `;
  }

  function renderCategoryTabs() {
    if (!isAdminView()) {
      return `<p class="dashboard__section-note">Hospital patients you created, and hospital patients the admin has shared with you.</p>`;
    }
    const tab = state.patientCategoryTab === "hospital" ? "hospital" : "private";
    return `
      <div class="dashboard-tabs dashboard-tabs--section" role="tablist" aria-label="Patient lists">
        <button type="button" class="dashboard-tab ${tab === "private" ? "is-active" : ""}" data-action="patient-category" data-category="private" aria-selected="${tab === "private"}">Private patients</button>
        <button type="button" class="dashboard-tab ${tab === "hospital" ? "is-active" : ""}" data-action="patient-category" data-category="hospital" aria-selected="${tab === "hospital"}">Hospital patients</button>
      </div>
    `;
  }

  function rowActions(item) {
    const patient = patientForItem(item);
    const status = typeof assessmentStatus === "function" ? assessmentStatus(item) : item.status;
    const open = status === "assigned" || status === "incomplete";
    const actions = [];
    if (patient && open) {
      actions.push(
        { value: "start-in-session", label: "Start in session" },
        { value: "email-questionnaire-link", label: "Email a link" },
        { value: "show-link-qr", label: "Link and QR code" },
        { value: "print-paper", label: "Print paper questionnaire" },
        { value: "enter-paper", label: "Enter paper answers" }
      );
    }
    if (patient && isAdminView() && patient.category === "hospital") {
      actions.push({ value: "grant-access", label: "Choose therapists" });
    }
    return actions;
  }

  function createLinkPassword() {
    const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
    const length = 12;
    const bytes = new Uint8Array(length);
    if (typeof crypto !== "undefined" && crypto.getRandomValues) crypto.getRandomValues(bytes);
    else {
      for (let i = 0; i < length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
    }
    return Array.from(bytes, (value) => alphabet[value % alphabet.length]).join("");
  }

  function renderLinkPanel() {
    const panel = state.linkPanel;
    if (!panel) return "";
    if (panel.mode === "email") {
      const withCredentials = panel.includeCredentials === true;
      const hospital = panel.hospital === true;
      return `
        <form class="link-panel" data-link-form>
          <h3 class="dashboard__panel-title">Email a link</h3>
          <p class="prefs-hint">${
            hospital
              ? "The email includes a username and password. The username is the client code. They type it in the Username field. The address below is only where the message is sent."
              : withCredentials
                ? "The email includes a username and password so they can sign in and complete the questionnaire at home. The email address is their username. They type it in the Email field."
                : "The message is a short invitation and the link. It does not include health details. The address is not saved unless you tick the box."
          }</p>
          ${panel.error ? `<p class="error-banner" role="alert">${escapeHtml(panel.error)}</p>` : ""}
          ${panel.notice ? `<p class="auth__notice" role="status">${escapeHtml(panel.notice)}</p>` : ""}
          ${
            hospital
              ? `<label class="auth__field">
                  <span>Username</span>
                  <input type="text" readonly value="${escapeHtml(panel.username || "")}" aria-label="Username" />
                </label>`
              : ""
          }
          <label class="auth__field">
            <span>${!hospital && withCredentials ? "Email address (username)" : "Email address"}</span>
            <input type="email" name="to" required autocomplete="off" value="${escapeHtml(panel.to || "")}" />
          </label>
          ${
            withCredentials
              ? `<label class="auth__field">
                  <span>Password</span>
                  <input type="text" name="password" required minlength="8" autocomplete="off" spellcheck="false" value="${escapeHtml(panel.password || "")}" />
                </label>
                <p class="prefs-hint">${
                  hospital
                    ? "The client code and this password are inserted into the email."
                    : "These details are inserted into the email. The address is kept as their username so they can sign in again."
                }</p>
                ${
                  hospital
                    ? `<label class="prefs-choice">
                        <input type="checkbox" name="keepEmail" ${panel.keepEmail ? "checked" : ""} />
                        <span><strong>Keep this email on the record</strong><em>Leave this unticked and the address is used only to send the message.</em></span>
                      </label>`
                    : ""
                }`
              : `<label class="prefs-choice">
                  <input type="checkbox" name="keepEmail" ${panel.keepEmail ? "checked" : ""} />
                  <span><strong>Keep this email on the record</strong><em>Leave this unticked and the address is used only to send the message.</em></span>
                </label>`
          }
          <div class="clinician__actions">
            <button type="submit" class="btn btn-primary" ${panel.busy ? "disabled" : ""}>${panel.busy ? "Sending…" : "Send link"}</button>
            <button type="button" class="btn btn-secondary" data-action="close-link-panel">Close</button>
          </div>
        </form>
      `;
    }
    const svg = panel.inviteUrl ? qrMarkup(panel.inviteUrl) : "";
    return `
      <section class="link-panel" aria-labelledby="qr-heading">
        <h3 id="qr-heading" class="dashboard__panel-title">Link and QR code</h3>
        <p class="prefs-hint">Show or print this for the patient. It expires after ${linkDays()} days, and once the questionnaire is finished.</p>
        ${panel.error ? `<p class="error-banner" role="alert">${escapeHtml(panel.error)}</p>` : ""}
        ${panel.notice ? `<p class="auth__notice" role="status">${escapeHtml(panel.notice)}</p>` : ""}
        <label class="auth__field">
          <span>Questionnaire link</span>
          <input type="text" readonly value="${escapeHtml(panel.inviteUrl || "")}" />
        </label>
        <div class="qr-card">${svg || "<p>The QR code will appear when the link is ready.</p>"}</div>
        <div class="clinician__actions">
          <button type="button" class="btn btn-primary" data-action="copy-qr-link">Copy link</button>
          <button type="button" class="btn btn-secondary" data-action="print-qr">Print QR code</button>
          <button type="button" class="btn btn-secondary" data-action="close-link-panel">Close</button>
        </div>
      </section>
    `;
  }

  function qrMarkup(url) {
    if (!url || typeof qrcode !== "function") return "";
    try {
      const qr = qrcode(0, "M");
      qr.addData(url);
      qr.make();
      return qr.createSvgTag(4, 2);
    } catch (err) {
      console.warn("Could not draw the QR code:", err);
      return "";
    }
  }

  function renderAccessPanel() {
    if (!state.accessPanelPatientId || !isAdminView()) return "";
    const patient = Auth.listUsers().find((user) => user.id === state.accessPanelPatientId);
    if (!patient) return "";
    const therapists = Auth.listUsers().filter((user) => user.role === "therapist" && user.status === "active");
    const granted = new Set(patient.grantedTherapistIds || []);
    const boxes = therapists.length
      ? therapists
          .map(
            (user) => `
          <label class="prefs-choice">
            <input type="checkbox" name="therapistId" value="${escapeHtml(user.id)}" ${granted.has(user.id) ? "checked" : ""} />
            <span><strong>${escapeHtml(user.name)}</strong><em>${escapeHtml(user.email || "")}</em></span>
          </label>`
          )
          .join("")
      : `<p class="prefs-hint">Add a therapist in Admin before you can share this patient.</p>`;
    return `
      <form class="link-panel" data-access-form data-patient-id="${escapeHtml(patient.id)}">
        <h3 class="dashboard__panel-title">Who can open ${escapeHtml(patient.clientCode || patient.name)}</h3>
        <p class="prefs-hint">Hospital patients are also visible to the therapist who created them. Private patients are never shown here.</p>
        ${boxes}
        <div class="clinician__actions">
          <button type="submit" class="btn btn-primary">Save access</button>
          <button type="button" class="btn btn-secondary" data-action="close-access-panel">Close</button>
        </div>
      </form>
    `;
  }

  async function prepareLink(patientId) {
    if (typeof SsotBackend !== "undefined" && SsotBackend.isEnabled() && SsotBackend.practiceAction) {
      const data = await SsotBackend.practiceAction("prepareQuestionnaireLink", { patientId });
      if (data?.user) rememberPatient(data.user);
      return data;
    }
    const patient = Auth.listUsers().find((user) => user.id === patientId);
    if (!patient) return { ok: false, error: "Patient not found." };
    if (patient.screeningCompletedAt || patient.linkConsumedAt) {
      return { ok: false, error: "This questionnaire is already complete, so the link has expired." };
    }
    return { ok: true, inviteUrl: buildAssignedPatientInviteUrl(patient), expiresAt: patient.expiresAt };
  }

  function patientFromTrigger(btn) {
    const userId = btn?.getAttribute?.("data-user-id") || state.linkPanel?.patientId || "";
    if (userId) return Auth.listUsers().find((user) => user.id === userId) || null;
    const assessmentId = btn?.getAttribute?.("data-assessment-id") || "";
    if (!assessmentId || typeof getAssessmentById !== "function") return null;
    return patientForItem(getAssessmentById(assessmentId));
  }

  async function openEmail(patient) {
    const hospital = patient.category === "hospital";
    state.linkPanel = {
      mode: "email",
      patientId: patient.id,
      to: !hospital && patient.emailKept ? patient.email || "" : "",
      keepEmail: false,
      includeCredentials: true,
      hospital,
      username: hospital ? patient.clientCode || "" : "",
      password: createLinkPassword(),
      error: null,
      notice: null,
    };
    state.dashboardNotice = null;
    render({ scrollToTop: true });
  }

  async function openQr(patient) {
    state.linkPanel = { mode: "qr", patientId: patient.id, inviteUrl: "", error: null, notice: "Preparing the link…", busy: true };
    render();
    try {
      const data = await prepareLink(patient.id);
      if (!data?.ok) throw new Error(data?.error || "Could not prepare the link.");
      state.linkPanel = { mode: "qr", patientId: patient.id, inviteUrl: data.inviteUrl, error: null, notice: null };
    } catch (err) {
      state.linkPanel = { mode: "qr", patientId: patient.id, inviteUrl: "", error: err.message, notice: null };
    }
    render();
  }

  function domainsFor(patient) {
    const assignment = parseQuestionnaireAssignment(patient.questionnaireType, patient.lifeContext);
    const respondent = assignment?.respondent || patient.questionnaireType || "adult";
    return {
      respondent: RESPONDENT_TYPES.includes(respondent) ? respondent : "adult",
      lifeContext: assignment?.lifeContext || "",
      title: assignment?.title || questionnaireTypeLabel(patient.questionnaireType, patient.lifeContext),
      domains: getSensoryDomains("en", RESPONDENT_TYPES.includes(respondent) ? respondent : "adult"),
    };
  }

  function printHtmlDocument(title, body) {
    const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
      <style>
        body { font-family: "Source Sans 3", "Segoe UI", sans-serif; color: #243028; margin: 24px; }
        h1 { font-family: Georgia, serif; font-size: 22px; color: #244b38; margin: 0 0 4px; }
        h2 { font-size: 16px; margin: 22px 0 8px; color: #244b38; }
        p { font-size: 14px; line-height: 1.45; }
        ol { padding-left: 1.2rem; }
        li { margin: 0 0 10px; }
        .choice { display: inline-block; min-width: 52px; margin-right: 12px; }
        .box { display: inline-block; width: 14px; height: 14px; border: 1.5px solid #244b38; margin-right: 4px; vertical-align: -2px; }
        .meta { margin: 0 0 12px; color: #4a554c; }
        .qr { margin-top: 12px; }
      </style></head><body>${body}</body></html>`;
    const frame = document.createElement("iframe");
    frame.setAttribute("aria-hidden", "true");
    frame.style.position = "fixed";
    frame.style.width = "0";
    frame.style.height = "0";
    frame.style.border = "0";
    document.body.appendChild(frame);
    const doc = frame.contentDocument;
    doc.open();
    doc.write(html);
    doc.close();
    const win = frame.contentWindow;
    const cleanup = () => setTimeout(() => frame.remove(), 500);
    win.focus();
    win.print();
    cleanup();
  }

  function printPaper(patient) {
    const pack = domainsFor(patient);
    const blocks = pack.domains
      .map((domain) => {
        const items = domain.questions
          .map(
            (question, index) =>
              `<li>${escapeHtml(question.text)}<div><span class="choice"><span class="box"></span>Yes</span><span class="choice"><span class="box"></span>No</span></div></li>`
          )
          .join("");
        return `<h2>${escapeHtml(domain.title)}</h2><ol>${items}</ol>`;
      })
      .join("");
    printHtmlDocument(
      "Questionnaire",
      `<h1>Soulful Sensory OT</h1>
       <p class="meta"><strong>${escapeHtml(patientIdentity(patient).label)}</strong> · ${escapeHtml(pack.title)}</p>
       <p>Answer yes or no. There are no right or wrong answers. This questionnaire does not make a diagnosis.</p>
       ${blocks}`
    );
    recordActivity("paper.printed", patient, "Paper questionnaire printed");
  }

  function renderPaperEntry() {
    const patient = Auth.listUsers().find((user) => user.id === state.paperPatientId);
    if (!patient) {
      return `<section class="dashboard__panel"><p>That patient could not be found.</p></section>`;
    }
    const pack = domainsFor(patient);
    const sections = pack.domains
      .map((domain) => {
        const rows = domain.questions
          .map(
            (question, index) => `
            <fieldset class="paper-q">
              <legend>${escapeHtml(question.text)}</legend>
              <label><input type="radio" name="paper-${escapeHtml(domain.id)}-${index}" value="yes" required /> Yes</label>
              <label><input type="radio" name="paper-${escapeHtml(domain.id)}-${index}" value="no" /> No</label>
            </fieldset>`
          )
          .join("");
        return `<h3>${escapeHtml(domain.title)}</h3>${rows}`;
      })
      .join("");
    return `
      <section class="dashboard__panel paper-entry" aria-labelledby="paper-entry-heading">
        <h2 id="paper-entry-heading" class="dashboard__panel-title">Enter paper answers</h2>
        <p class="prefs-lead">${escapeHtml(patientIdentity(patient).label)}. ${escapeHtml(pack.title)}. These answers are scored in the same way as the on-screen questionnaire.</p>
        ${state.paperError ? `<p class="error-banner" role="alert">${escapeHtml(state.paperError)}</p>` : ""}
        <form data-paper-form data-patient-id="${escapeHtml(patient.id)}">
          ${sections}
          <div class="clinician__actions">
            <button type="submit" class="btn btn-primary">Score answers</button>
            <button type="button" class="btn btn-secondary" data-action="dashboard-tab" data-tab="register">Cancel</button>
          </div>
        </form>
      </section>
    `;
  }

  async function submitPaper(form, patientId) {
    const patient = Auth.listUsers().find((user) => user.id === patientId);
    if (!patient) return;
    const pack = domainsFor(patient);
    const answers = emptyAnswers();
    for (const domain of pack.domains) {
      answers[domain.id] = domain.questions.map((_, index) => {
        const selected = form.querySelector(`input[name="paper-${domain.id}-${index}"]:checked`);
        return selected ? selected.value === "yes" : null;
      });
      if (answers[domain.id].some((value) => value == null)) {
        state.paperError = "Please answer every question before scoring.";
        render({ scrollToTop: true });
        return;
      }
    }
    applyPatientAssignment(patient);
    state.respondent = pack.respondent;
    state.lifeContext = pack.lifeContext || null;
    state.assignedRespondent = pack.respondent;
    state.answers = answers;
    state.language = "en";
    state.completedAt = new Date().toISOString();
    state.archiveReadOnly = false;
    state.viewingArchivedId = null;
    state.sampleReportPreview = false;
    const existing = readAssessments().find((item) => item.patientUserId === patient.id);
    state.inProgressAssessmentId = existing?.id || patient.assessmentId || null;
    state.demographics = {
      ...(state.demographics || {}),
      name: patientIdentity(patient).short || patient.name || "",
      age: patient.age || "",
      email: patient.emailKept ? patient.email || "" : "",
    };
    ensureAssessmentArchived();
    const savedId = state.viewingArchivedId;
    const items = readAssessments();
    const saved = items.find((item) => item.id === savedId);
    if (saved) {
      saved.patientUserId = patient.id;
      saved.summary = saved.summary || {};
      const identity = patientIdentity(patient);
      saved.summary.clientCode = identity.hospital ? patient.clientCode : "";
      saved.summary.patientName = identity.short || saved.summary.patientName;
      saved.demographics = saved.demographics || {};
      saved.demographics.name = identity.short || saved.demographics.name;
      saved.demographics.clientCode = identity.hospital ? patient.clientCode : "";
      writeAssessments(items);
      if (Auth.setPatientAssessmentId) Auth.setPatientAssessmentId(patient.id, saved.id);
      if (Auth.markPatientScreeningComplete) Auth.markPatientScreeningComplete(patient.id);
    }
    await recordActivity("paper.entered", patient, "Paper answers entered");
    state.paperPatientId = null;
    state.paperError = null;
    state.view = "dashboard";
    state.dashboardTab = "register";
    state.dashboardNotice = `${patientIdentity(patient).short} has been scored from the paper answers.`;
    if (saved && typeof applyAssessmentRecord === "function") {
      applyAssessmentRecord(saved, { reportLength: REPORT_LENGTH.full });
    }
    render({ scrollToTop: true });
  }

  function renderTherapistTools() {
    const therapists = Auth.listUsers().filter((user) => user.role === "therapist");
    const rows = therapists
      .map((user) => {
        const status = user.status === "disabled" ? "Deactivated" : user.status === "pending" ? "Pending" : "Active";
        const remaining = Auth.therapistTokenBalance ? Auth.therapistTokenBalance(user) : 0;
        const used = Math.max(0, Math.floor(Number(user.questionnaireTokensUsed) || 0));
        const tokenLabel = `${remaining} left · ${used} used`;
        const requested = Boolean(user.tokenRequestedAt);
        return `
          <article class="therapist-card">
            <div class="therapist-card__head">
              <div>
                <strong>${escapeHtml(user.name)}</strong>
                <div class="settings-user__email">${escapeHtml(user.email)}</div>
              </div>
              <span class="therapist-card__status">${escapeHtml(status)}</span>
            </div>
            <p class="therapist-card__meta">${escapeHtml(tokenLabel)} · Last sign-in ${escapeHtml(Auth.formatAuthDate(user.lastLoginAt))}</p>
            ${requested ? `<p class="settings-token-request">Requested more tokens</p>` : ""}
            <form class="therapist-token-form" data-therapist-tokens-form data-user-id="${escapeHtml(user.id)}" data-op="addTokens">
              <label class="visually-hidden" for="tokens-${escapeHtml(user.id)}">Tokens to add</label>
              <input id="tokens-${escapeHtml(user.id)}" type="number" name="tokens" min="1" step="1" inputmode="numeric" placeholder="Add" />
              <button type="submit" class="btn btn-secondary btn--compact">Add tokens</button>
            </form>
            <div class="settings-row-actions">
              <button type="button" class="btn btn-secondary btn--compact" data-action="reset-therapist" data-user-id="${escapeHtml(user.id)}">Reset password</button>
              ${
                user.status === "disabled"
                  ? `<button type="button" class="btn btn-secondary btn--compact" data-action="activate-therapist" data-user-id="${escapeHtml(user.id)}">Activate</button>`
                  : `<button type="button" class="btn btn-secondary btn--compact" data-action="deactivate-therapist" data-user-id="${escapeHtml(user.id)}">Deactivate</button>`
              }
              <button type="button" class="btn btn-secondary btn--compact" data-action="remove-therapist" data-user-id="${escapeHtml(user.id)}">Remove</button>
            </div>
          </article>`;
      })
      .join("");
    return `
      <section class="settings-app" aria-labelledby="therapist-admin-heading">
        <h2 id="therapist-admin-heading" class="settings__title">Therapists</h2>
        <p class="prefs-lead">Only you can add, deactivate, remove or reset a therapist. Each person has their own password. Give each therapist a number of questionnaire tokens. One allocated questionnaire uses one token. A therapist with no tokens cannot allocate a questionnaire until you add some.</p>
        ${
          therapists.some((user) => user.tokenRequestedAt)
            ? `<p class="auth__notice" role="status">${therapists
                .filter((user) => user.tokenRequestedAt)
                .map((user) => escapeHtml(user.name))
                .join(", ")} requested more questionnaire tokens.</p>`
            : ""
        }
        ${state.therapistNotice ? `<p class="auth__notice" role="status">${escapeHtml(state.therapistNotice)}</p>` : ""}
        ${state.therapistError ? `<p class="error-banner" role="alert">${escapeHtml(state.therapistError)}</p>` : ""}
        <form class="patient-create__form" data-therapist-form>
          <div class="patient-create__grid">
            <label class="auth__field"><span>Name</span><input type="text" name="name" required /></label>
            <label class="auth__field"><span>Email</span><input type="email" name="email" required autocomplete="off" /></label>
            <label class="auth__field"><span>Password</span><input type="text" name="password" minlength="8" autocomplete="new-password" placeholder="Leave blank to create one" /></label>
            <label class="auth__field"><span>Questionnaire tokens</span><input type="number" name="questionnaireTokens" min="0" step="1" inputmode="numeric" value="0" /></label>
          </div>
          <div class="clinician__actions">
            <button type="submit" class="btn btn-primary">Add therapist</button>
          </div>
        </form>
        <div class="therapist-card-list">
          ${rows || `<p class="settings-empty">No therapists yet.</p>`}
        </div>
      </section>
    `;
  }

  function renderActivity() {
    const items = readActivity();
    const rows = items
      .map((item) => {
        const label = ACTION_LABELS[item.action] || item.action || "Activity";
        return `<tr>
          <td>${escapeHtml(Auth.formatAuthDate(item.at))}</td>
          <td>${escapeHtml(item.actorName || "—")}</td>
          <td>${escapeHtml(label)}</td>
          <td>${escapeHtml(item.clientCode || "—")}</td>
          <td>${escapeHtml(item.detail || "")}</td>
        </tr>`;
      })
      .join("");
    return `
      <section aria-labelledby="activity-heading">
        <h2 id="activity-heading" class="settings__title">Activity</h2>
        <p class="prefs-lead">Who created a patient, opened or downloaded a report, sent a link, or started a questionnaire or snapshot.</p>
        <div class="settings-table-wrap">
          <table class="settings-table">
            <thead><tr><th>When</th><th>Who</th><th>What</th><th>Client code</th><th>Note</th></tr></thead>
            <tbody>${rows || `<tr><td colspan="5" class="settings-empty">No activity yet.</td></tr>`}</tbody>
          </table>
        </div>
      </section>
    `;
  }

  function snapshotUrl() {
    const base = typeof getClinicianBaseUrl === "function" ? getClinicianBaseUrl() : window.location.origin;
    return `${String(base).replace(/\/$/, "")}/snapshot/`;
  }

  function largeQr(url) {
    const svg = qrMarkup(url);
    return svg.replace(/<svg\b/, '<svg class="snapshot-qr__svg"');
  }

  function renderSnapshotTools() {
    const url = snapshotUrl();
    const sending = state.snapshotSendStatus === "sending";
    return `
      <section class="snapshot-tools" aria-labelledby="snapshot-tools-heading">
        <h2 id="snapshot-tools-heading" class="dashboard__panel-title">Quick Snapshot</h2>
        <div class="snapshot-qr" aria-label="QR code for the snapshot">
          ${largeQr(url) || "<p>The code will appear here.</p>"}
        </div>
        <div class="clinician__actions snapshot-tools__actions">
          <button type="button" class="btn btn-secondary" data-action="print-snapshot-qr">Print the code</button>
        </div>
        <form class="snapshot-tools__group" data-snapshot-group-form>
          <label class="auth__field">
            <span>Send the code</span>
            <textarea name="addresses" rows="3" placeholder="one@example.com, another@example.com" required>${escapeHtml(state.snapshotAddresses || "")}</textarea>
          </label>
          <p class="prefs-hint">Separate addresses with a comma or a new line. Each person gets their own email. The addresses are not saved.</p>
          ${state.snapshotSendError ? `<p class="error-banner" role="alert">${escapeHtml(state.snapshotSendError)}</p>` : ""}
          ${state.snapshotSendNotice ? `<p class="auth__notice" role="status">${escapeHtml(state.snapshotSendNotice)}</p>` : ""}
          <button type="submit" class="btn btn-secondary" ${sending ? "disabled" : ""}>${sending ? "Sending…" : "Send the code"}</button>
        </form>
      </section>
    `;
  }

  function renderSnapshotKiosk() {
    return `
      <div class="snapshot-kiosk">
        <iframe class="snapshot-kiosk__frame" title="Sensory Snapshot" src="snapshot/?facility=1"></iframe>
      </div>
    `;
  }

  function beginSnapshotKiosk() {
    state.kiosk = true;
    state.kioskMode = "snapshot";
    state.kioskFinishing = false;
    state.kioskPatientId = null;
    state.kioskCode = "";
    state.kioskLabel = "Quick Snapshot";
    state.view = "snapshot-kiosk";
    state.showIntroModal = false;
    try {
      sessionStorage.setItem(KIOSK_KEY, JSON.stringify({ mode: "snapshot", label: "Quick Snapshot" }));
    } catch (_) {
      /* ignore */
    }
    render({ scrollToTop: true });
  }

  function printSnapshotCard() {
    const url = snapshotUrl();
    printHtmlDocument(
      "Snapshot",
      `<h1>Soulful Sensory OT</h1>
       <p>Scan this code with your phone to take a short snapshot. It takes about two minutes, and nothing is stored.</p>
       <div class="qr">${qrMarkup(url)}</div>
       <p>${escapeHtml(url)}</p>`
    );
  }

  async function submitSnapshotGroup(form) {
    const addresses = String(new FormData(form).get("addresses") || "");
    state.snapshotAddresses = addresses;
    state.snapshotSendStatus = "sending";
    state.snapshotSendError = null;
    state.snapshotSendNotice = null;
    render();
    try {
      if (typeof SsotBackend === "undefined" || !SsotBackend.isEnabled() || !SsotBackend.practiceAction) {
        throw new Error("Email is sent by the practice server. Start it with npm start.");
      }
      const result = await SsotBackend.practiceAction("sendSnapshotGroup", { addresses });
      const sent = Number(result?.sent || 0);
      const total = Number(result?.total || 0);
      if (!sent) throw new Error(result?.error || "The emails could not be sent.");
      state.snapshotAddresses = "";
      state.snapshotSendNotice =
        sent === total
          ? `Snapshot sent to ${sent} ${sent === 1 ? "person" : "people"}. The addresses were not saved.`
          : `Snapshot sent to ${sent} of ${total} people. The addresses were not saved.`;
      state.snapshotSendError = result?.error || null;
    } catch (err) {
      state.snapshotSendError = err?.message || "The emails could not be sent.";
    }
    state.snapshotSendStatus = null;
    render();
  }

  function wantsAction(action) {
    return [
      "start-in-session",
      "email-questionnaire-link",
      "show-link-qr",
      "print-paper",
      "enter-paper",
      "grant-access",
      "close-link-panel",
      "close-access-panel",
      "copy-qr-link",
      "print-qr",
      "patient-category",
      "reset-therapist",
      "deactivate-therapist",
      "activate-therapist",
      "remove-therapist",
      "request-tokens",
      "end-kiosk",
      "start-snapshot",
      "copy-snapshot-link",
      "print-snapshot-qr",
    ].includes(action);
  }

  async function handleAction(action, btn) {
    if (action === "patient-category") {
      state.patientCategoryTab = btn.getAttribute("data-category") === "hospital" ? "hospital" : "private";
      state.accessPanelPatientId = null;
      state.linkPanel = null;
      render();
      return;
    }
    if (action === "close-link-panel") {
      state.linkPanel = null;
      render();
      return;
    }
    if (action === "close-access-panel") {
      state.accessPanelPatientId = null;
      render();
      return;
    }
    if (action === "end-kiosk") {
      await endKiosk(false);
      return;
    }
    if (action === "start-snapshot") {
      beginSnapshotKiosk();
      return;
    }
    if (action === "copy-snapshot-link") {
      const url = snapshotUrl();
      try {
        await navigator.clipboard.writeText(url);
      } catch (_) {
        /* the link stays on screen */
      }
      state.snapshotSendNotice = "Snapshot link copied.";
      state.snapshotSendError = null;
      render();
      return;
    }
    if (action === "print-snapshot-qr") {
      printSnapshotCard();
      return;
    }
    if (action === "copy-qr-link") {
      const url = state.linkPanel?.inviteUrl || "";
      if (!url) return;
      const patient = Auth.listUsers().find((user) => user.id === state.linkPanel.patientId);
      try {
        await navigator.clipboard.writeText(url);
      } catch (_) {
        /* still record the attempt */
      }
      state.linkPanel.notice = "Link copied.";
      await recordActivity("link.copied", patient, "Questionnaire link copied");
      render();
      return;
    }
    if (action === "request-tokens") {
      await submitTokenRequest();
      return;
    }
    if (action === "print-qr") {
      const url = state.linkPanel?.inviteUrl || "";
      const patient = Auth.listUsers().find((user) => user.id === state.linkPanel?.patientId);
      printHtmlDocument(
        "Questionnaire link",
        `<h1>Soulful Sensory OT</h1>
         <p class="meta"><strong>${escapeHtml(patient ? patientIdentity(patient).label : "")}</strong></p>
         <p>Scan this code, or type the link, to open the questionnaire.</p>
         <div class="qr">${qrMarkup(url)}</div>
         <p>${escapeHtml(url)}</p>`
      );
      return;
    }
    const patient = patientFromTrigger(btn);
    if (!patient) {
      state.dashboardNotice = "That patient is not on this sign-in.";
      render();
      return;
    }
    if (!canSeePatient(patient) && actor()?.role !== "admin") {
      state.dashboardNotice = "That patient is not available on this sign-in.";
      render();
      return;
    }
    if (action === "start-in-session") return beginInSession(patient.id);
    if (action === "email-questionnaire-link") return openEmail(patient);
    if (action === "show-link-qr") return openQr(patient);
    if (action === "print-paper") return printPaper(patient);
    if (action === "enter-paper") {
      state.paperPatientId = patient.id;
      state.paperError = null;
      state.view = "paper-entry";
      render({ scrollToTop: true });
      return;
    }
    if (action === "grant-access") {
      state.accessPanelPatientId = patient.id;
      state.patientCategoryTab = "hospital";
      state.dashboardTab = "register";
      state.view = "dashboard";
      render({ scrollToTop: true });
      return;
    }
    if (action === "reset-therapist" || action === "deactivate-therapist" || action === "activate-therapist" || action === "remove-therapist") {
      const op = action.replace("-therapist", "").replace("deactivate", "deactivate");
      const mapped = action === "reset-therapist" ? "reset" : action === "deactivate-therapist" ? "deactivate" : action === "activate-therapist" ? "activate" : "remove";
      if (mapped === "remove" && !window.confirm(`Remove ${patient.name || "this therapist"}? They will no longer be able to sign in.`)) return;
      const result = await Auth.manageTherapistAccount({ userId: patient.id, op: mapped });
      if (!result.ok) {
        state.therapistError = result.error;
        state.therapistNotice = null;
      } else if (mapped === "reset" && result.password) {
        state.therapistError = null;
        state.therapistNotice = `New password for ${result.user?.name || "the therapist"}: ${result.password}. Copy it now. It will not be shown again.`;
      } else {
        state.therapistError = null;
        state.therapistNotice = mapped === "remove" ? "Therapist removed." : "Therapist updated.";
      }
      render();
    }
  }

  async function submitTokenRequest() {
    if (typeof Auth === "undefined" || !Auth.requestQuestionnaireTokens) return;
    const result = await Auth.requestQuestionnaireTokens();
    if (!result.ok) {
      state.dashboardNotice = result.error;
      state.patientFormError = result.error;
    } else {
      state.dashboardNotice = "Your request for more tokens has been sent to the admin.";
      state.patientFormError = null;
    }
    render();
  }

  async function submitLinkForm(form) {
    const panel = state.linkPanel;
    if (!panel?.patientId) return;
    const data = new FormData(form);
    const to = String(data.get("to") || "").trim();
    const includeCredentials = panel.includeCredentials === true;
    const hospital = panel.hospital === true;
    const keepEmail = hospital ? data.get("keepEmail") === "on" : includeCredentials || data.get("keepEmail") === "on";
    const password = includeCredentials ? String(data.get("password") || "") : "";
    if (includeCredentials && password.length < 8) {
      panel.to = to;
      panel.password = password;
      panel.error = "Password must be at least 8 characters.";
      panel.notice = null;
      render();
      return;
    }
    panel.busy = true;
    panel.error = null;
    panel.to = to;
    panel.keepEmail = keepEmail;
    panel.password = password;
    render();
    try {
      let result;
      if (typeof SsotBackend !== "undefined" && SsotBackend.isEnabled() && SsotBackend.practiceAction) {
        result = await SsotBackend.practiceAction("sendQuestionnaireLink", {
          patientId: panel.patientId,
          to,
          keepEmail,
          password,
        });
      } else {
        result = { ok: false, error: "Email is sent by the practice server. Start it with npm start." };
      }
      if (result?.user) rememberPatient(result.user);
      if (includeCredentials && result?.password && typeof Auth !== "undefined" && Auth.applyIssuedPatientPassword) {
        await Auth.applyIssuedPatientPassword(panel.patientId, result.password);
      }
      if (!result?.ok && result?.error && !result?.inviteUrl) throw new Error(result.error);
      const issuedPassword = result?.password || password;
      const username = result?.username || panel.username || (hospital ? "" : to);
      state.linkPanel = {
        ...panel,
        busy: false,
        to,
        username,
        password: includeCredentials ? issuedPassword : "",
        notice: includeCredentials
          ? result.emailed
            ? hospital
              ? `Link sent. Username ${username} and the password below are in the email.`
              : "Link sent. The username and password below are in the email, so they can sign in at home."
            : hospital
              ? `The email was not sent. Username ${username} and the password below are ready to pass on.`
              : "The email was not sent. The username and password below are ready if you need to give them another way."
          : result.emailed
            ? keepEmail
              ? "Link sent. The email address has been kept on this record."
              : "Link sent. The email address was not saved."
            : null,
        error: result.emailed ? null : result.error || "The link is ready, but the email was not sent.",
        inviteUrl: result.inviteUrl || "",
      };
      if (!includeCredentials && !result.emailed && result.inviteUrl) state.linkPanel.mode = "qr";
    } catch (err) {
      state.linkPanel = { ...panel, busy: false, error: err.message || "Could not send the email." };
    }
    render();
  }

  async function submitAccessForm(form) {
    const patientId = form.getAttribute("data-patient-id");
    const ids = [...form.querySelectorAll('input[name="therapistId"]:checked')].map((input) => input.value);
    const result = await Auth.setPatientAccess(patientId, ids);
    if (!result.ok) {
      state.dashboardNotice = result.error;
    } else {
      state.dashboardNotice = "Hospital access updated.";
      state.accessPanelPatientId = null;
    }
    render();
  }

  async function submitTherapistForm(form) {
    const data = new FormData(form);
    state.therapistError = null;
    state.therapistNotice = null;
    const result = await Auth.createTherapistAccount({
      name: String(data.get("name") || ""),
      email: String(data.get("email") || ""),
      password: String(data.get("password") || ""),
      questionnaireTokens: String(data.get("questionnaireTokens") || "").trim(),
    });
    if (!result.ok) {
      state.therapistError = result.error;
    } else {
      const remaining = Auth.therapistTokenBalance ? Auth.therapistTokenBalance(result.user) : 0;
      const tokenBit = ` Tokens: ${remaining}.`;
      state.therapistNotice = `Therapist added. Password: ${result.password}.${tokenBit} Copy the password now and give it to them. It will not be shown again.`;
      form.reset();
    }
    render();
  }

  async function submitTherapistTokensForm(form) {
    const userId = form.getAttribute("data-user-id");
    const op = "addTokens";
    const tokens = String(new FormData(form).get("tokens") || "").trim();
    state.therapistError = null;
    state.therapistNotice = null;
    const result = await Auth.manageTherapistAccount({ userId, op, tokens });
    if (!result.ok) {
      state.therapistError = result.error;
    } else {
      const remaining = Auth.therapistTokenBalance ? Auth.therapistTokenBalance(result.user) : 0;
      state.therapistNotice = `${result.user?.name || "Therapist"} now has ${remaining} questionnaire ${remaining === 1 ? "token" : "tokens"} left.`;
      form.reset();
    }
    render();
  }

  document.addEventListener("click", (event) => {
    const button = event.target.closest("#kiosk-bar [data-action='end-kiosk']");
    if (!button) return;
    event.preventDefault();
    endKiosk(false);
  });

  document.addEventListener("change", (event) => {
    if (!event.target.matches('input[name="patient-category"]')) return;
    const hospital = event.target.value === "hospital";
    document.querySelectorAll("[data-private-fields]").forEach((el) => {
      el.hidden = hospital;
      el.querySelectorAll("input, textarea").forEach((input) => {
        input.disabled = hospital;
        if (input.name === "firstName") input.required = !hospital;
      });
    });
    document.querySelectorAll("[data-hospital-fields]").forEach((el) => {
      el.hidden = !hospital;
      el.querySelectorAll("input").forEach((input) => {
        input.disabled = !hospital;
        input.required = hospital;
      });
    });
  });

  return {
    visibleItems,
    displayCode,
    renderCreateForm,
    renderCreated,
    renderCategoryTabs,
    renderLinkPanel,
    renderAccessPanel,
    renderPaperEntry,
    renderTherapistTools,
    renderActivity,
    renderSnapshotTools,
    renderSnapshotKiosk,
    submitSnapshotGroup,
    rowActions,
    wantsAction,
    handleAction,
    submitLinkForm,
    submitAccessForm,
    submitTherapistForm,
    submitTherapistTokensForm,
    submitTokenRequest,
    submitPaper,
    isKiosk,
    syncChrome,
    kioskResultsPending,
    renderKioskSaving,
    finishKiosk,
    resumeKiosk,
    recordActivity,
    canSeePatient,
  };
})();
