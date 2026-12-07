const test = require("node:test");
const assert = require("node:assert/strict");
const {
  practiceNotifyEmail,
  therapistCredit,
  needsPracticeCompletionNotice,
} = require("../server/ssot-api");

test("completion notices always go to the practice inbox", () => {
  assert.equal(practiceNotifyEmail(), "soulfulsensoryot@gmail.com");
});

test("a questionnaire created by another therapist still names that therapist", () => {
  const state = {
    users: [
      { id: "therapist-b", name: "Other Therapist", email: "other@clinic.co.za", role: "therapist" },
      {
        id: "patient-1",
        name: "Alex Patient",
        role: "patient",
        createdByUserId: "therapist-b",
      },
    ],
  };
  const item = {
    id: "assessment-1",
    respondent: "adult",
    patientUserId: "patient-1",
    status: "complete",
    completedAt: new Date().toISOString(),
    summary: { patientName: "Alex Patient" },
  };
  assert.equal(therapistCredit(state, item), "Other Therapist · other@clinic.co.za");
  assert.equal(needsPracticeCompletionNotice(null, item), true);
});

test("a notice already sent is not sent again", () => {
  const item = {
    id: "assessment-2",
    respondent: "teen",
    status: "complete",
    completedAt: new Date().toISOString(),
    reportEmailedAt: new Date().toISOString(),
  };
  assert.equal(needsPracticeCompletionNotice(null, item), false);
});
