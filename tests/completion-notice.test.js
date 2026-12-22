const test = require("node:test");
const assert = require("node:assert/strict");
const {
  practiceNotifyEmail,
  therapistCredit,
  completionNoticeRecipients,
  needsPracticeCompletionNotice,
  needsTherapistCompletionNotice,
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
  assert.deepEqual(completionNoticeRecipients(state, item), [
    "soulfulsensoryot@gmail.com",
    "other@clinic.co.za",
  ]);
  assert.equal(needsPracticeCompletionNotice(null, item), true);
  assert.equal(needsTherapistCompletionNotice(null, item), true);
});

test("a practice notice already sent still leaves the therapist copy unsent", () => {
  const item = {
    id: "assessment-3",
    respondent: "adult",
    status: "complete",
    completedAt: new Date().toISOString(),
    reportEmailedAt: new Date().toISOString(),
    practiceNotifiedAt: new Date().toISOString(),
  };
  assert.equal(needsPracticeCompletionNotice(null, item), false);
  assert.equal(needsTherapistCompletionNotice(null, item), true);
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
