const test = require("node:test");
const assert = require("node:assert/strict");
const { buildEmailHtml, questionnaireLinkText } = require("../server/email-layout");

test("a couple invite email gives each partner their own link", () => {
  const html = buildEmailHtml({
    kind: "invite",
    name: "Alex Ndlovu",
    questionnaireType: "Couple",
    email: "alex@example.com",
    password: "Trail-example",
    expiresAt: "21 December 2026",
    partnerUrlA: "https://example.com/?invite=1&partner=a",
    partnerUrlB: "https://example.com/?invite=1&partner=b",
  });
  assert.match(html, /Partner 1 — open questionnaire/);
  assert.match(html, /Partner 2 — open questionnaire/);
  assert.match(html, /partner=a/);
  assert.match(html, /partner=b/);
  assert.match(html, /combined report is built/);
  assert.doesNotMatch(html, /Sign in to the questionnaire/);
  assert.match(html, /Username/);
  assert.match(html, /alex@example.com/);
  assert.match(html, /Trail-example/);
});

test("a private questionnaire link email inserts the username and password", () => {
  const html = buildEmailHtml({
    kind: "questionnaire-link",
    email: "family@example.com",
    password: "Home-pass-1234",
    expiresAt: "21 December 2026",
    inviteUrl: "https://example.com/?invite=1&patient=abc",
  });
  assert.match(html, /Username/);
  assert.match(html, /family@example.com/);
  assert.match(html, /Home-pass-1234/);
  assert.match(html, /Email field/);
  const text = questionnaireLinkText({
    email: "family@example.com",
    password: "Home-pass-1234",
    expiresAt: "21 December 2026",
    inviteUrl: "https://example.com/?invite=1&patient=abc",
  });
  assert.match(text, /Username: family@example.com/);
  assert.match(text, /Password: Home-pass-1234/);
});

test("a hospital questionnaire link email does not add a username or password", () => {
  const html = buildEmailHtml({
    kind: "questionnaire-link",
    inviteUrl: "https://example.com/?invite=1&patient=abc",
    expiresAt: "21 December 2026",
  });
  assert.match(html, /nothing else you need to enter/);
  assert.doesNotMatch(html, /Username/);
  const text = questionnaireLinkText({
    inviteUrl: "https://example.com/?invite=1&patient=abc",
    expiresAt: "21 December 2026",
  });
  assert.doesNotMatch(text, /Username:/);
  assert.doesNotMatch(text, /Password:/);
});
