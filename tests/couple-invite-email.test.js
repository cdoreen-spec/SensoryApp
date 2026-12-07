const test = require("node:test");
const assert = require("node:assert/strict");
const { buildEmailHtml } = require("../server/email-layout");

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
});
