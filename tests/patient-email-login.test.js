const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");

const storePath = path.join(os.tmpdir(), `ssot-email-login-${process.pid}.json`);
process.env.SSOT_STORE_PATH = storePath;
process.env.GMAIL_APP_PASSWORD = "";
process.env.ADMIN_PASSWORD = "";

function hashPassword(password, salt) {
  const hash = crypto.scryptSync(String(password), String(salt), 32, { N: 16384, r: 8, p: 1 });
  return `scrypt:${hash.toString("hex")}`;
}

const parentSalt = "parent-salt";
const teenSalt = "teen-salt";
const sharedEmail = "family@example.com";

fs.writeFileSync(
  storePath,
  JSON.stringify({
    users: [
      {
        id: "parent-1",
        name: "Alex Parent",
        email: sharedEmail,
        role: "patient",
        status: "active",
        questionnaireType: "parent",
        inviteToken: "parent-token",
        salt: parentSalt,
        passwordHash: hashPassword("parent-pass-1111", parentSalt),
        createdAt: "2026-10-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
      {
        id: "teen-1",
        name: "Sam Teen",
        email: sharedEmail,
        role: "patient",
        status: "active",
        questionnaireType: "teen",
        lifeContext: "home",
        inviteToken: "teen-token",
        salt: teenSalt,
        passwordHash: hashPassword("teen-pass-2222", teenSalt),
        createdAt: "2026-10-02T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },
    ],
    sessions: {},
    assessments: { version: 1, items: [] },
  })
);

const { handleRequest } = require("../server/ssot-api");

test("each password opens its own questionnaire when the email is shared", async () => {
  const parent = await handleRequest({
    action: "login",
    email: sharedEmail,
    password: "parent-pass-1111",
  });
  assert.equal(parent.status, 200);
  assert.equal(parent.body.user.id, "parent-1");
  assert.equal(parent.body.user.questionnaireType, "parent");

  const teen = await handleRequest({
    action: "login",
    email: sharedEmail,
    password: "teen-pass-2222",
  });
  assert.equal(teen.status, 200);
  assert.equal(teen.body.user.id, "teen-1");
  assert.equal(teen.body.user.questionnaireType, "teen");
});

test("a questionnaire link signs into that questionnaire, not the other one on the same email", async () => {
  const wrongPassword = await handleRequest({
    action: "login",
    email: sharedEmail,
    password: "parent-pass-1111",
    inviteToken: "teen-token",
  });
  assert.equal(wrongPassword.status, 401);
  assert.match(wrongPassword.body.error, /different questionnaire/);

  const teenLink = await handleRequest({
    action: "login",
    email: sharedEmail,
    password: "teen-pass-2222",
    inviteToken: "teen-token",
  });
  assert.equal(teenLink.status, 200);
  assert.equal(teenLink.body.user.id, "teen-1");
  assert.equal(teenLink.body.user.questionnaireType, "teen");
});
