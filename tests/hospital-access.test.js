const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const storePath = path.join(os.tmpdir(), `ssot-hospital-${process.pid}.json`);
process.env.SSOT_STORE_PATH = storePath;
process.env.GMAIL_APP_PASSWORD = "";
process.env.SMTP_HOST = "";
process.env.ADMIN_PASSWORD = "cayley-admin-pass";
process.env.ADMIN_EMAIL = "soulfulsensoryot@gmail.com";
process.env.ADMIN_NAME = "Cayley Alberts";
process.env.LINK_EXPIRY_DAYS = "7";

fs.writeFileSync(
  storePath,
  JSON.stringify({
    users: [
      {
        id: "other-admin",
        name: "Someone Else",
        email: "other-admin@example.com",
        role: "admin",
        status: "active",
        salt: "testsalt",
        passwordHash: "scrypt:00",
        createdAt: "2026-01-01T00:00:00.000Z",
      },
      {
        id: "legacy-patient",
        name: "Existing Patient",
        firstName: "Existing",
        surname: "Patient",
        email: "existing@example.com",
        role: "patient",
        status: "active",
        phone: "0820000000",
        age: "34",
        questionnaireType: "adult",
        lifeContext: "home",
        reasonForReferral: "Sleep",
        inviteToken: "legacy-token",
        salt: "testsalt",
        passwordHash: "scrypt:00",
        createdAt: "2026-02-01T00:00:00.000Z",
      },
    ],
    assessments: { version: 1, items: [] },
    sessions: {},
  })
);

const { handleRequest } = require("../server/ssot-api");

async function login(email, password) {
  const result = await handleRequest({ action: "login", email, password });
  assert.equal(result.status, 200, result.body.error);
  return result.body;
}

describe("hospital access", { concurrency: 1 }, () => {
test("Cayley stays the only admin and existing patients become private", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  assert.equal(admin.user.role, "admin");
  const users = admin.users;
  const cayley = users.find((user) => user.email === "soulfulsensoryot@gmail.com");
  const other = users.find((user) => user.id === "other-admin");
  const legacy = users.find((user) => user.id === "legacy-patient");
  assert.equal(cayley.role, "admin");
  assert.equal(other.role, "therapist");
  assert.equal(legacy.category, "private");
  assert.equal(legacy.emailKept, true);
  assert.equal(legacy.email, "existing@example.com");
  assert.equal(legacy.name, "Existing Patient");
  assert.ok(!users.some((user) => user.passwordHash || user.salt));
});

test("only the admin can create a therapist, with a hashed password", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const created = await handleRequest({
    action: "createTherapist",
    sessionToken: admin.token,
    name: "Thandi Nkosi",
    email: "thandi@example.com",
    password: "therapist-secret",
  });
  assert.equal(created.status, 200, created.body.error);
  assert.equal(created.body.password, "therapist-secret");
  assert.equal(created.body.user.role, "therapist");
  assert.equal(created.body.user.passwordHash, undefined);

  const signup = await handleRequest({
    action: "register",
    name: "Self Signup",
    email: "self@example.com",
    password: "therapist-secret",
    role: "therapist",
  });
  assert.equal(signup.status, 400);

  assert.equal(created.body.user.questionnaireTokens, 0);

  const therapist = await login("thandi@example.com", "therapist-secret");
  assert.equal(therapist.user.role, "therapist");
  assert.equal(therapist.user.questionnaireTokens, 0);
  const denied = await handleRequest({
    action: "createTherapist",
    sessionToken: therapist.token,
    name: "Another",
    email: "another@example.com",
    password: "therapist-secret",
  });
  assert.equal(denied.status, 403);

  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const saved = store.users.find((user) => user.email === "thandi@example.com");
  assert.match(saved.passwordHash, /^scrypt:/);
  assert.notEqual(saved.passwordHash, "therapist-secret");
});

test("therapists see only granted hospital patients and ones they created", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const therapist = await login("thandi@example.com", "therapist-secret");
  const topped = await handleRequest({
    action: "manageTherapist",
    sessionToken: admin.token,
    userId: therapist.user.id,
    op: "addTokens",
    tokens: 20,
  });
  assert.equal(topped.status, 200, topped.body.error);

  const pushed = await handleRequest({
    action: "push",
    sessionToken: admin.token,
    users: [
      {
        id: "hospital-granted",
        name: "MHF-0142",
        clientCode: "MHF-0142",
        category: "hospital",
        role: "patient",
        status: "active",
        email: "",
        emailKept: false,
        questionnaireType: "adult",
        lifeContext: "home",
        grantedTherapistIds: [],
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-07T00:00:00.000Z",
      },
      {
        id: "private-new",
        name: "PRIV-1",
        clientCode: "PRIV-1",
        category: "private",
        role: "patient",
        status: "active",
        emailKept: false,
        questionnaireType: "teen",
        lifeContext: "school",
        createdAt: "2026-12-01T00:00:00.000Z",
        updatedAt: "2026-12-07T00:00:00.000Z",
      },
    ],
    assessments: { version: 1, items: [] },
  });
  assert.equal(pushed.status, 200, pushed.body.error);

  const access = await handleRequest({
    action: "setPatientAccess",
    sessionToken: admin.token,
    patientId: "hospital-granted",
    therapistIds: [therapist.user.id],
  });
  assert.equal(access.status, 200, access.body.error);

  const own = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "hospital-own",
        name: "MHF-0200",
        clientCode: "MHF-0200",
        category: "private",
        role: "patient",
        status: "active",
        email: "secret@example.com",
        emailKept: false,
        questionnaireType: "parent",
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      },
    ],
  });
  assert.equal(own.status, 200, own.body.error);
  const visibleIds = own.body.users.filter((user) => user.role === "patient").map((user) => user.id).sort();
  assert.deepEqual(visibleIds, ["hospital-granted", "hospital-own"]);
  const created = own.body.users.find((user) => user.id === "hospital-own");
  assert.equal(created.category, "hospital");
  assert.equal(created.email, "");
  assert.equal(own.body.users.some((user) => user.id === "legacy-patient" || user.id === "private-new"), false);

  const sneak = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "legacy-patient",
        role: "patient",
        category: "hospital",
        clientCode: "STOLEN",
        email: "existing@example.com",
        updatedAt: "2099-01-01T00:00:00.000Z",
      },
    ],
  });
  assert.equal(sneak.status, 200);
  assert.equal(sneak.body.users.some((user) => user.id === "legacy-patient"), false);
  const adminAgain = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const legacy = adminAgain.users.find((user) => user.id === "legacy-patient");
  assert.equal(legacy.category, "private");
  assert.equal(legacy.clientCode, "");
  assert.equal(legacy.email, "existing@example.com");
  const privatePatient = adminAgain.users.find((user) => user.id === "private-new");
  assert.equal(privatePatient.category, "private");
  assert.equal(privatePatient.clientCode, "");
  assert.equal(privatePatient.name, "PRIV-1");
});

test("email link is not stored unless asked, and the message has no health detail", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const sent = await handleRequest({
    action: "sendQuestionnaireLink",
    sessionToken: admin.token,
    patientId: "hospital-granted",
    to: "ward@example.com",
    keepEmail: false,
    origin: "http://127.0.0.1:8787",
  });
  assert.equal(sent.status, 200, sent.body.error);
  assert.equal(sent.body.emailed, false);
  assert.match(sent.body.inviteUrl, /patient=/);
  assert.equal(sent.body.user.email, "");
  assert.equal(sent.body.user.emailKept, false);
  assert.equal(sent.body.username, "MHF-0142");
  assert.ok(sent.body.password);
  assert.ok(sent.body.password.length >= 8);
  const hospitalSignIn = await handleRequest({
    action: "login",
    email: "mhf-0142",
    password: sent.body.password,
    inviteToken: new URL(sent.body.inviteUrl).searchParams.get("patient"),
  });
  assert.equal(hospitalSignIn.status, 200, hospitalSignIn.body.error);
  assert.equal(hospitalSignIn.body.user.id, "hospital-granted");
  const rawAfterSend = fs.readFileSync(storePath, "utf8");
  assert.equal(rawAfterSend.includes(sent.body.password), false);
  assert.equal(rawAfterSend.includes("ward@example.com"), false);
  const tooShort = await handleRequest({
    action: "sendQuestionnaireLink",
    sessionToken: admin.token,
    patientId: "private-new",
    to: "family@example.com",
    password: "short",
    origin: "http://127.0.0.1:8787",
  });
  assert.equal(tooShort.status, 400);
  const kept = await handleRequest({
    action: "sendQuestionnaireLink",
    sessionToken: admin.token,
    patientId: "private-new",
    to: "family@example.com",
    password: "Home-pass-1234",
    keepEmail: true,
    origin: "http://127.0.0.1:8787",
  });
  assert.equal(kept.status, 200, kept.body.error);
  assert.equal(kept.body.user.email, "family@example.com");
  assert.equal(kept.body.user.emailKept, true);
  assert.equal(kept.body.username, "family@example.com");
  assert.equal(kept.body.password, "Home-pass-1234");
  const log = kept.body.activityLog.map((entry) => `${entry.action} ${entry.detail}`).join("\n");
  assert.match(log, /link.sent/);
  assert.equal(log.includes("family@example.com"), false);
  assert.equal(log.includes("Home-pass-1234"), false);
  assert.equal(log.includes("ward@example.com"), false);
  assert.equal(log.includes(sent.body.password), false);
  assert.equal(log.includes("Sleep"), false);
  const signedIn = await handleRequest({
    action: "login",
    email: "family@example.com",
    password: "Home-pass-1234",
    inviteToken: new URL(kept.body.inviteUrl).searchParams.get("patient"),
  });
  assert.equal(signedIn.status, 200, signedIn.body.error);
  assert.equal(signedIn.body.user.id, "private-new");
});

test("each new hospital patient receives a different client code", async () => {
  const therapist = await login("thandi@example.com", "therapist-secret");
  const created = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "hospital-auto-1",
        role: "patient",
        category: "hospital",
        emailKept: false,
        questionnaireType: "adult",
        lifeContext: "home",
      },
      {
        id: "hospital-auto-2",
        role: "patient",
        category: "hospital",
        clientCode: "MHF-0142",
        name: "MHF-0142",
        emailKept: false,
        questionnaireType: "teen",
        lifeContext: "school",
      },
    ],
    assessments: {
      version: 1,
      items: [
        {
          id: "assessment-auto-2",
          patientUserId: "hospital-auto-2",
          status: "assigned",
          respondent: "teen",
          demographics: { name: "MHF-0142", clientCode: "MHF-0142" },
          summary: { patientName: "MHF-0142", clientCode: "MHF-0142" },
        },
      ],
    },
  });
  assert.equal(created.status, 200, created.body.error);
  const again = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "hospital-auto-3",
        role: "patient",
        category: "hospital",
        clientCode: "",
        emailKept: false,
        questionnaireType: "parent",
      },
    ],
  });
  assert.equal(again.status, 200, again.body.error);

  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const adminCreated = await handleRequest({
    action: "push",
    sessionToken: admin.token,
    users: [
      {
        id: "hospital-auto-admin",
        role: "patient",
        category: "hospital",
        name: "",
        clientCode: "",
        emailKept: false,
        questionnaireType: "adult",
        lifeContext: "home",
      },
    ],
  });
  assert.equal(adminCreated.status, 200, adminCreated.body.error);

  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const codes = ["hospital-auto-1", "hospital-auto-2", "hospital-auto-3", "hospital-auto-admin"].map((id) => {
    const user = store.users.find((entry) => entry.id === id);
    assert.ok(user, id);
    assert.equal(user.category, "hospital");
    assert.match(user.clientCode, /^MHF-\d{4,}$/);
    assert.equal(user.name, user.clientCode);
    return user.clientCode;
  });
  assert.equal(new Set(codes).size, codes.length);
  assert.equal(codes.includes("MHF-0142"), false);
  assert.equal(codes.includes("MHF-0200"), false);
  const original = store.users.find((user) => user.id === "hospital-granted");
  assert.equal(original.clientCode, "MHF-0142");
  const privatePatient = store.users.find((user) => user.id === "private-new");
  assert.equal(privatePatient.clientCode, "");
  const item = store.assessments.items.find((entry) => entry.id === "assessment-auto-2");
  assert.equal(item.summary.clientCode, codes[1]);
  assert.equal(item.demographics.clientCode, codes[1]);
  assert.equal(item.summary.patientName, codes[1]);
});

test("links expire after completion and therapists can be reset", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const prepared = await handleRequest({
    action: "prepareQuestionnaireLink",
    sessionToken: admin.token,
    patientId: "hospital-granted",
    origin: "http://127.0.0.1:8787",
  });
  const token = new URL(prepared.body.inviteUrl).searchParams.get("patient");
  const store = JSON.parse(fs.readFileSync(storePath, "utf8"));
  const patient = store.users.find((user) => user.id === "hospital-granted");
  patient.screeningCompletedAt = new Date().toISOString();
  fs.writeFileSync(storePath, JSON.stringify(store));

  const used = await handleRequest({ action: "loginWithInvite", inviteToken: token });
  assert.notEqual(used.status, 200);
  assert.equal(used.body.ok, false);

  const therapist = await login("thandi@example.com", "therapist-secret");
  const reset = await handleRequest({
    action: "manageTherapist",
    sessionToken: admin.token,
    userId: therapist.user.id,
    op: "reset",
    password: "new-therapist-pass",
  });
  assert.equal(reset.status, 200, reset.body.error);
  const again = await login("thandi@example.com", "new-therapist-pass");
  assert.equal(again.user.email, "thandi@example.com");

  const off = await handleRequest({
    action: "manageTherapist",
    sessionToken: admin.token,
    userId: therapist.user.id,
    op: "deactivate",
  });
  assert.equal(off.status, 200, off.body.error);
  const blocked = await handleRequest({
    action: "login",
    email: "thandi@example.com",
    password: "new-therapist-pass",
  });
  assert.equal(blocked.status, 403);
});

test("a therapist with no tokens cannot allocate a questionnaire and can request more", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const created = await handleRequest({
    action: "createTherapist",
    sessionToken: admin.token,
    name: "Waiting Therapist",
    email: "waiting@example.com",
    password: "waiting-secret",
  });
  assert.equal(created.status, 200, created.body.error);
  assert.equal(created.body.user.questionnaireTokens, 0);

  const therapist = await login("waiting@example.com", "waiting-secret");
  const blocked = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "waiting-patient-1",
        role: "patient",
        category: "hospital",
        questionnaireType: "adult",
        lifeContext: "home",
      },
    ],
  });
  assert.equal(blocked.status, 200, blocked.body.error);
  assert.equal(blocked.body.users.some((user) => user.id === "waiting-patient-1"), false);

  const requested = await handleRequest({
    action: "requestQuestionnaireTokens",
    sessionToken: therapist.token,
  });
  assert.equal(requested.status, 200, requested.body.error);
  assert.ok(requested.body.user.tokenRequestedAt);

  const adminView = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const waiting = adminView.users.find((user) => user.email === "waiting@example.com");
  assert.ok(waiting.tokenRequestedAt);

  const topped = await handleRequest({
    action: "manageTherapist",
    sessionToken: admin.token,
    userId: therapist.user.id,
    op: "addTokens",
    tokens: 5,
  });
  assert.equal(topped.status, 200, topped.body.error);
  assert.equal(topped.body.user.questionnaireTokens, 5);
  assert.equal(topped.body.user.tokenRequestedAt, null);

  const allowed = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "waiting-patient-1",
        role: "patient",
        category: "hospital",
        questionnaireType: "adult",
        lifeContext: "home",
      },
    ],
  });
  assert.equal(allowed.status, 200, allowed.body.error);
  assert.equal(allowed.body.users.some((user) => user.id === "waiting-patient-1"), true);
  const after = allowed.body.users.find((user) => user.email === "waiting@example.com");
  assert.equal(after.questionnaireTokens, 4);
  assert.equal(after.questionnaireTokensUsed, 1);
});

test("a therapist uses one token per allocated questionnaire", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const created = await handleRequest({
    action: "createTherapist",
    sessionToken: admin.token,
    name: "Token Therapist",
    email: "tokens@example.com",
    password: "token-secret",
    questionnaireTokens: 1,
  });
  assert.equal(created.status, 200, created.body.error);
  assert.equal(created.body.user.questionnaireTokens, 1);

  const therapist = await login("tokens@example.com", "token-secret");
  assert.equal(therapist.user.questionnaireTokens, 1);

  const first = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "token-patient-1",
        role: "patient",
        category: "hospital",
        questionnaireType: "adult",
        lifeContext: "home",
      },
    ],
  });
  assert.equal(first.status, 200, first.body.error);
  assert.equal(first.body.users.some((user) => user.id === "token-patient-1"), true);
  const afterFirst = first.body.users.find((user) => user.email === "tokens@example.com");
  assert.equal(afterFirst.questionnaireTokens, 0);
  assert.equal(afterFirst.questionnaireTokensUsed, 1);

  const blocked = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "token-patient-2",
        role: "patient",
        category: "hospital",
        questionnaireType: "teen",
        lifeContext: "school",
      },
    ],
  });
  assert.equal(blocked.status, 200, blocked.body.error);
  assert.equal(blocked.body.users.some((user) => user.id === "token-patient-2"), false);

  const topped = await handleRequest({
    action: "manageTherapist",
    sessionToken: admin.token,
    userId: therapist.user.id,
    op: "addTokens",
    tokens: 3,
  });
  assert.equal(topped.status, 200, topped.body.error);
  assert.equal(topped.body.user.questionnaireTokens, 3);

  const second = await handleRequest({
    action: "push",
    sessionToken: therapist.token,
    users: [
      {
        id: "token-patient-2",
        role: "patient",
        category: "hospital",
        questionnaireType: "teen",
        lifeContext: "school",
      },
    ],
  });
  assert.equal(second.status, 200, second.body.error);
  assert.equal(second.body.users.some((user) => user.id === "token-patient-2"), true);
  const afterSecond = second.body.users.find((user) => user.email === "tokens@example.com");
  assert.equal(afterSecond.questionnaireTokens, 2);
  assert.equal(afterSecond.questionnaireTokensUsed, 2);

  const adminAgain = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const patient = adminAgain.users.find((user) => user.id === "token-patient-1");
  assert.equal(patient.createdByUserId, therapist.user.id);
  assert.equal(patient.createdByName, "Token Therapist");
});

test("a group snapshot send does not store the addresses", async () => {
  const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
  const sent = await handleRequest({
    action: "sendSnapshotGroup",
    sessionToken: admin.token,
    addresses: "one@example.com, two@example.com\nthree@example.com, two@example.com",
    origin: "http://127.0.0.1:8787",
  });
  assert.equal(sent.body.total, 3);
  assert.equal(sent.body.sent, 0);
  const raw = fs.readFileSync(storePath, "utf8");
  assert.equal(raw.includes("one@example.com"), false);
  assert.equal(raw.includes("two@example.com"), false);
  assert.equal(raw.includes("three@example.com"), false);
  const empty = await handleRequest({
    action: "sendSnapshotGroup",
    sessionToken: admin.token,
    addresses: "not-an-email",
  });
  assert.equal(empty.status, 400);
});

test.after(() => {
  fs.rmSync(storePath, { force: true });
});
});
