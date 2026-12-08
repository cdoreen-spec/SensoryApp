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

test("a hospital questionnaire link email uses the client code as the username", () => {
  const html = buildEmailHtml({
    kind: "questionnaire-link",
    email: "MHF-0142",
    password: "Ward-pass-1234",
    inviteUrl: "https://example.com/?invite=1&patient=abc",
    expiresAt: "21 December 2026",
  });
  assert.match(html, /Username/);
  assert.match(html, /MHF-0142/);
  assert.match(html, /Ward-pass-1234/);
  assert.match(html, /client code/);
  const text = questionnaireLinkText({
    email: "MHF-0142",
    password: "Ward-pass-1234",
    inviteUrl: "https://example.com/?invite=1&patient=abc",
    expiresAt: "21 December 2026",
  });
  assert.match(text, /Username: MHF-0142/);
  assert.match(text, /Password: Ward-pass-1234/);
  assert.match(text, /client code/);
});
