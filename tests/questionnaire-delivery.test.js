const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const storePath = path.join(os.tmpdir(), `ssot-delivery-${process.pid}.json`);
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
    users: [],
    assessments: { version: 1, items: [] },
    sessions: {},
    activityLog: [],
  })
);

const { handleRequest } = require("../server/ssot-api");

function hashPassword(password, salt) {
  const hash = crypto.scryptSync(String(password), String(salt), 32, { N: 16384, r: 8, p: 1 });
  return `scrypt:${hash.toString("hex")}`;
}

function inviteTokenFrom(url) {
  return new URL(url).searchParams.get("patient");
}

async function login(email, password) {
  const result = await handleRequest({ action: "login", email, password });
  assert.equal(result.status, 200, result.body.error);
  return result.body;
}

describe("sending and receiving a questionnaire", { concurrency: 1 }, () => {
  test("a hospital link signs in with the client code and the password from the email", async () => {
    const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
    const pushed = await handleRequest({
      action: "push",
      sessionToken: admin.token,
      users: [
        {
          id: "hospital-ward",
          name: "MHF-0142",
          clientCode: "MHF-0142",
          category: "hospital",
          role: "patient",
          status: "active",
          email: "",
          emailKept: false,
          questionnaireType: "adult",
          lifeContext: "home",
          inviteToken: "hospital-invite-token",
          expiresAt: "2099-01-01T00:00:00.000Z",
          createdAt: "2026-12-01T00:00:00.000Z",
          updatedAt: "2026-12-01T00:00:00.000Z",
        },
      ],
    });
    assert.equal(pushed.status, 200, pushed.body.error);

    const sent = await handleRequest({
      action: "sendQuestionnaireLink",
      sessionToken: admin.token,
      patientId: "hospital-ward",
      to: "ward@example.com",
      keepEmail: false,
      origin: "http://127.0.0.1:8787",
    });
    assert.equal(sent.status, 200, sent.body.error);
    assert.equal(sent.body.emailed, false);
    assert.equal(sent.body.username, "MHF-0142");
    assert.ok(sent.body.password);
    assert.ok(sent.body.password.length >= 8);
    assert.equal(inviteTokenFrom(sent.body.inviteUrl), "hospital-invite-token");
    assert.equal(sent.body.user.email, "");

    const needsPassword = await handleRequest({
      action: "loginWithInvite",
      inviteToken: "hospital-invite-token",
    });
    assert.equal(needsPassword.status, 401);
    assert.equal(needsPassword.body.code, "password-required");

    const wrongCode = await handleRequest({
      action: "login",
      email: "ward@example.com",
      password: sent.body.password,
      inviteToken: "hospital-invite-token",
    });
    assert.equal(wrongCode.status, 401);

    const opened = await handleRequest({
      action: "login",
      email: "MHF-0142",
      password: sent.body.password,
      inviteToken: "hospital-invite-token",
    });
    assert.equal(opened.status, 200, opened.body.error);
    assert.equal(opened.body.user.id, "hospital-ward");
    assert.equal(opened.body.user.questionnaireType, "adult");
    assert.equal(opened.body.user.lifeContext, "home");
    assert.ok(opened.body.token);

    const finished = await handleRequest({
      action: "push",
      sessionToken: opened.body.token,
      assessments: [
        {
          id: "hospital-assessment",
          patientUserId: "hospital-ward",
          respondent: "adult",
          lifeContext: "home",
          status: "complete",
          completedAt: new Date().toISOString(),
          summary: { patientName: "MHF-0142", overallLabel: "Sensory Neutral" },
          answers: { noise: "yes" },
        },
      ],
    });
    assert.equal(finished.status, 200, finished.body.error);
    const finishedUser = finished.body.users.find((user) => user.id === "hospital-ward");
    assert.ok(finishedUser.screeningCompletedAt);
    assert.equal(finishedUser.inviteToken, "");

    const again = await handleRequest({
      action: "loginWithInvite",
      inviteToken: "hospital-invite-token",
    });
    assert.equal(again.status, 401);
    assert.equal(again.body.ok, false);

    const register = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
    const saved = register.assessments.items.find((item) => item.id === "hospital-assessment");
    assert.equal(saved.status, "complete");
    assert.equal(saved.summary.overallLabel, "Sensory Neutral");
    const patient = register.users.find((user) => user.id === "hospital-ward");
    assert.ok(patient.screeningCompletedAt);
    const log = register.activityLog.map((entry) => entry.action).join(" ");
    assert.match(log, /link\.sent/);
    assert.match(log, /questionnaire\.completed/);
    assert.equal(JSON.stringify(register.activityLog).includes("ward@example.com"), false);
  });

  test("a private link is received with the emailed username and password", async () => {
    const admin = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
    const createdSalt = "created-salt";
    const pushed = await handleRequest({
      action: "push",
      sessionToken: admin.token,
      users: [
        {
          id: "private-home",
          name: "Alex Ndlovu",
          firstName: "Alex",
          surname: "Ndlovu",
          category: "private",
          role: "patient",
          status: "active",
          email: "alex@example.com",
          emailKept: true,
          questionnaireType: "adult",
          lifeContext: "home",
          inviteToken: "private-invite-token",
          salt: createdSalt,
          passwordHash: hashPassword("created-pass-1111", createdSalt),
          expiresAt: "2099-01-01T00:00:00.000Z",
          createdAt: "2026-12-02T00:00:00.000Z",
          updatedAt: "2026-12-02T00:00:00.000Z",
        },
      ],
    });
    assert.equal(pushed.status, 200, pushed.body.error);

    const sent = await handleRequest({
      action: "sendQuestionnaireLink",
      sessionToken: admin.token,
      patientId: "private-home",
      to: "family@example.com",
      password: "Home-pass-1234",
      origin: "http://127.0.0.1:8787",
    });
    assert.equal(sent.status, 200, sent.body.error);
    assert.equal(sent.body.username, "family@example.com");
    assert.equal(sent.body.password, "Home-pass-1234");
    assert.equal(inviteTokenFrom(sent.body.inviteUrl), "private-invite-token");
    assert.match(sent.body.inviteUrl, /invite=1/);

    const skipped = await handleRequest({
      action: "loginWithInvite",
      inviteToken: "private-invite-token",
    });
    assert.equal(skipped.status, 401);
    assert.equal(skipped.body.code, "password-required");

    const wrong = await handleRequest({
      action: "login",
      email: "family@example.com",
      password: "created-pass-1111",
      inviteToken: "private-invite-token",
    });
    assert.equal(wrong.status, 401);

    const opened = await handleRequest({
      action: "login",
      email: "family@example.com",
      password: "Home-pass-1234",
      inviteToken: "private-invite-token",
    });
    assert.equal(opened.status, 200, opened.body.error);
    assert.equal(opened.body.user.id, "private-home");
    assert.equal(opened.body.user.questionnaireType, "adult");
    assert.equal(opened.body.user.email, "family@example.com");

    const staleSalt = "stale-salt";
    const overwritten = await handleRequest({
      action: "push",
      sessionToken: admin.token,
      users: [
        {
          id: "private-home",
          name: "Alex Ndlovu",
          role: "patient",
          status: "active",
          category: "private",
          email: "family@example.com",
          emailKept: true,
          questionnaireType: "adult",
          lifeContext: "home",
          inviteToken: "private-invite-token",
          salt: staleSalt,
          passwordHash: hashPassword("stale-password-99", staleSalt),
          updatedAt: "2099-01-01T00:00:00.000Z",
        },
      ],
    });
    assert.equal(overwritten.status, 200, overwritten.body.error);

    const stillOpens = await handleRequest({
      action: "login",
      email: "family@example.com",
      password: "Home-pass-1234",
      inviteToken: "private-invite-token",
    });
    assert.equal(stillOpens.status, 200, stillOpens.body.error);
    assert.equal(stillOpens.body.user.id, "private-home");

    const finished = await handleRequest({
      action: "push",
      sessionToken: stillOpens.body.token,
      assessments: [
        {
          id: "private-assessment",
          patientUserId: "private-home",
          respondent: "adult",
          lifeContext: "home",
          status: "complete",
          completedAt: new Date().toISOString(),
          summary: { patientName: "Alex Ndlovu", overallLabel: "Sensory Seeking" },
          answers: { noise: "no" },
        },
      ],
    });
    assert.equal(finished.status, 200, finished.body.error);
    const finishedUser = finished.body.users.find((user) => user.id === "private-home");
    assert.equal(finishedUser.inviteToken, "");

    const usedLink = await handleRequest({
      action: "login",
      email: "family@example.com",
      password: "Home-pass-1234",
      inviteToken: "private-invite-token",
    });
    assert.equal(usedLink.status, 401);

    const register = await login("soulfulsensoryot@gmail.com", "cayley-admin-pass");
    const saved = register.assessments.items.find((item) => item.id === "private-assessment");
    assert.equal(saved.summary.overallLabel, "Sensory Seeking");
    const log = JSON.stringify(register.activityLog);
    assert.equal(log.includes("Home-pass-1234"), false);
    assert.equal(log.includes("family@example.com"), false);
  });

  test.after(() => {
    fs.rmSync(storePath, { force: true });
  });
});
