const { describe, test } = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const storePath = path.join(os.tmpdir(), `ssot-privacy-${process.pid}.json`);
process.env.SSOT_STORE_PATH = storePath;
process.env.GMAIL_APP_PASSWORD = "";
process.env.SMTP_HOST = "";
process.env.ADMIN_PASSWORD = "cayley-admin-pass";
process.env.ADMIN_EMAIL = "soulfulsensoryot@gmail.com";
process.env.ADMIN_NAME = "Cayley Alberts";
process.env.LINK_EXPIRY_DAYS = "7";

const salt = "privacy-salt";
const password = "Home-pass-1234";
const passwordHash = `scrypt:${crypto.scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 }).toString("hex")}`;

fs.writeFileSync(
  storePath,
  JSON.stringify({
    users: [
      {
        id: "private-home",
        name: "Alex Ndlovu",
        email: "alex@example.com",
        emailKept: true,
        role: "patient",
        status: "active",
        category: "private",
        phone: "0820000000",
        notes: "Clinical note that must stay on the server",
        questionnaireType: "adult",
        lifeContext: "home",
        inviteToken: "open-token",
        expiresAt: "2099-01-01T00:00:00.000Z",
        salt,
        passwordHash,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "expired-patient",
        name: "Expired Person",
        email: "expired@example.com",
        role: "patient",
        status: "active",
        category: "private",
        questionnaireType: "teen",
        lifeContext: "school",
        inviteToken: "expired-token",
        expiresAt: "2020-01-01T00:00:00.000Z",
        salt,
        passwordHash,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
      {
        id: "used-patient",
        name: "Used Person",
        email: "used@example.com",
        role: "patient",
        status: "active",
        category: "private",
        questionnaireType: "parent",
        inviteToken: "used-token",
        expiresAt: "2099-01-01T00:00:00.000Z",
        linkConsumedAt: "2026-12-02T00:00:00.000Z",
        screeningCompletedAt: "2026-12-02T00:00:00.000Z",
        salt,
        passwordHash,
        createdAt: "2026-12-01T00:00:00.000Z",
      },
    ],
    assessments: {
      version: 1,
      items: [
        {
          id: "open-assessment",
          patientUserId: "private-home",
          status: "incomplete",
          answers: { noise: "yes" },
          summary: { patientName: "Alex Ndlovu" },
        },
        {
          id: "expired-assessment",
          patientUserId: "expired-patient",
          status: "incomplete",
          answers: { secret: "expired-answer" },
        },
        {
          id: "used-assessment",
          patientUserId: "used-patient",
          status: "incomplete",
          answers: { secret: "used-answer" },
        },
      ],
    },
    coupleSessions: { version: 1, sessions: {} },
    sessions: {},
    activityLog: [],
  })
);

const { handleRequest } = require("../server/ssot-api");

function bodyHasAnswers(body) {
  return JSON.stringify(body).includes("expired-answer") || JSON.stringify(body).includes("used-answer") || JSON.stringify(body).includes('"noise"');
}

describe("questionnaire link privacy", { concurrency: 1 }, () => {
  test("an open link does not return stored answers", async () => {
    const result = await handleRequest({ action: "hydrate", inviteToken: "open-token" });
    assert.equal(result.status, 200, result.body.error);
    assert.equal(result.body.linkOnly, true);
    assert.equal(result.body.users[0].id, "private-home");
    assert.equal(result.body.users[0].questionnaireType, "adult");
    assert.equal(result.body.users[0].notes, "");
    assert.equal(result.body.users[0].phone, "");
    assert.deepEqual(result.body.assessments.items, []);
    assert.equal(bodyHasAnswers(result.body), false);
  });

  test("an expired or used link does not return the record", async () => {
    const expired = await handleRequest({ action: "hydrate", inviteToken: "expired-token" });
    assert.equal(expired.status, 403);
    assert.equal(expired.body.ok, false);
    assert.deepEqual(expired.body.users, []);
    assert.equal(JSON.stringify(expired.body).includes("expired-answer"), false);
    assert.equal(JSON.stringify(expired.body).includes("Expired Person"), false);

    const used = await handleRequest({ action: "hydrate", inviteToken: "used-token" });
    assert.notEqual(used.status, 200);
    assert.equal(used.body.ok, false);
    assert.equal(JSON.stringify(used.body).includes("used-answer"), false);
    assert.equal(JSON.stringify(used.body).includes("Used Person"), false);
  });

  test("a signed-in patient can continue an unfinished questionnaire, without other people's answers", async () => {
    const opened = await handleRequest({
      action: "login",
      email: "alex@example.com",
      password,
      inviteToken: "open-token",
    });
    assert.equal(opened.status, 200, opened.body.error);
    assert.equal(opened.body.user.id, "private-home");
    assert.equal(opened.body.user.questionnaireType, "adult");
    assert.equal(opened.body.user.notes, "");
    assert.equal(opened.body.assessments.items.length, 1);
    assert.equal(opened.body.assessments.items[0].answers.noise, "yes");
    assert.equal(JSON.stringify(opened.body).includes("expired-answer"), false);
    assert.equal(JSON.stringify(opened.body).includes("Clinical note"), false);

    const blocked = await handleRequest({
      action: "login",
      email: "expired@example.com",
      password,
      inviteToken: "expired-token",
    });
    assert.equal(blocked.status, 403);
    assert.equal(JSON.stringify(blocked.body).includes("expired-answer"), false);
  });

  test("the practice inbox cannot be emailed without a sign-in", async () => {
    const open = await handleRequest(
      {
        action: "sendEmail",
        to: "soulfulsensoryot@gmail.com",
        kind: "report",
        subject: "Spam",
        message: "Please ignore",
      },
      { clientIp: "203.0.113.10" }
    );
    assert.equal(open.status, 401);

    const trap = await handleRequest(
      {
        action: "sendEmail",
        to: "soulfulsensoryot@gmail.com",
        kind: "report",
        subject: "Spam",
        message: "Please ignore",
        company: "not-a-person",
      },
      { clientIp: "203.0.113.11" }
    );
    assert.equal(trap.status, 200);
    assert.equal(trap.body.sent, false);

    let limited = null;
    for (let i = 0; i < 13; i += 1) {
      limited = await handleRequest(
        {
          action: "sendEmail",
          to: "soulfulsensoryot@gmail.com",
          kind: "notification",
          subject: "Hello",
          message: "A real booking note",
        },
        { clientIp: "203.0.113.12" }
      );
    }
    assert.equal(limited.status, 429);
  });

  test.after(() => {
    fs.rmSync(storePath, { force: true });
  });
});
