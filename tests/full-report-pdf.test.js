const test = require("node:test");
const assert = require("node:assert/strict");
const {
  combinedCoupleFilename,
  fullReportAttachments,
  renderCombinedCoupleReportPdf,
  renderFullReportPdf,
} = require("../server/full-report-pdf");
const { loadEngine } = require("../server/therapist-summary");

function answersFor(respondent) {
  const domains = loadEngine().getSensoryDomains("en", respondent);
  const answers = {};
  domains.forEach((domain) => {
    answers[domain.id] = domain.questions.map((_, index) => index % 3 === 0);
  });
  return answers;
}

function pageCount(pdf) {
  return (pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || []).length;
}

function recordFor(overrides) {
  const respondent = overrides.respondent || "adult";
  return {
    language: "en",
    completedAt: "2026-12-10T08:00:00.000Z",
    idealSaturday: "A quiet morning at home.",
    sensoryChange: "Busy shops have become harder this year.",
    answers: answersFor(respondent),
    demographics: { name: overrides.name || "Jordan M." },
    summary: { patientName: overrides.name || "Jordan M." },
    ...overrides,
  };
}

async function assertFullReport(record) {
  const pdf = await renderFullReportPdf(record);
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  assert.ok(pdf.length > 20000, `${record.respondent} report was too small`);
  assert.ok(pageCount(pdf) >= 6, `${record.respondent} ${record.lifeContext || ""} report was not multi-page`);
  return pdf;
}

test("the emailed full report is a multi-page printable PDF", async () => {
  const record = recordFor({
    id: "sample",
    respondent: "adult",
    lifeContext: "work",
    name: "Jordan M.",
  });
  await assertFullReport(record);

  const files = await fullReportAttachments([record]);
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, "Jordan-M-sensory-report.pdf");
  assert.equal(files[0].contentType, "application/pdf");
});

test("every questionnaire option gets a full multi-page report PDF", async () => {
  const options = [
    recordFor({ respondent: "adult", lifeContext: "home", name: "Adult Home" }),
    recordFor({ respondent: "adult", lifeContext: "work", language: "af", name: "Adult Werk" }),
    recordFor({ respondent: "teen", lifeContext: "home", name: "Teen Home" }),
    recordFor({ respondent: "teen", lifeContext: "school", language: "af", name: "Teen School" }),
    recordFor({ respondent: "teen", lifeContext: "homeSchool", name: "Teen Both" }),
    recordFor({ respondent: "parent", lifeContext: "", name: "Parent Child" }),
    recordFor({ respondent: "parent", lifeContext: "homeSchool", language: "af", name: "Ouer Kind" }),
    recordFor({
      respondent: "couple",
      lifeContext: "",
      name: "Taylor Ndlovu",
      couplePartner: "a",
      coupleWork: {
        employment: "works",
        workLocation: "home",
        workWith: "screens",
        workingHours: "8:00-16:30",
        endOfDay: ["alone"],
        rechargeAfterWork: ["relaxHome"],
        rechargingSaturday: "A slow breakfast, then a walk.",
        isParent: "no",
      },
    }),
    recordFor({
      respondent: "couple",
      language: "af",
      lifeContext: "",
      name: "Jordan Ndlovu",
      couplePartner: "b",
      coupleWork: {
        employment: "doesNotWork",
        isParent: "yes",
      },
    }),
  ];

  for (const record of options) {
    await assertFullReport(record);
  }
});

test("teen and parent screenings also get a full report PDF", async () => {
  const files = await fullReportAttachments([
    recordFor({ respondent: "teen", language: "af", lifeContext: "school", name: "Alex Botha" }),
    recordFor({ respondent: "parent", language: "en", lifeContext: "homeSchool", name: "Sam Parent" }),
  ]);
  assert.deepEqual(
    files.map((file) => file.filename),
    ["Alex-Botha-sensory-report.pdf", "Sam-Parent-sensory-report.pdf"]
  );
  files.forEach((file) => {
    assert.equal(file.content.subarray(0, 4).toString(), "%PDF");
  });
});

test("a finished couple gets both partner reports and a combined printable PDF", async () => {
  const partnerA = recordFor({
    respondent: "couple",
    name: "Taylor Ndlovu",
    couplePartner: "a",
    coupleWork: { employment: "works", workLocation: "office", workWith: "people", isParent: "no" },
  });
  const partnerB = recordFor({
    respondent: "couple",
    language: "af",
    name: "Jordan Ndlovu",
    couplePartner: "b",
    coupleWork: { employment: "doesNotWork", isParent: "yes" },
  });

  const combined = await renderCombinedCoupleReportPdf([partnerA, partnerB]);
  assert.equal(combined.subarray(0, 4).toString(), "%PDF");
  assert.ok(pageCount(combined) >= 12, "combined couple report should include both full partner reports");
  assert.equal(combinedCoupleFilename([partnerA, partnerB]), "Taylor-Ndlovu-and-Jordan-Ndlovu-couple-report.pdf");

  const files = await fullReportAttachments([partnerA, partnerB]);
  assert.deepEqual(
    files.map((file) => file.filename),
    [
      "Taylor-Ndlovu-and-Jordan-Ndlovu-couple-report.pdf",
      "Taylor-Ndlovu-sensory-report.pdf",
      "Jordan-Ndlovu-sensory-report.pdf",
    ]
  );
  files.forEach((file) => {
    assert.equal(file.content.subarray(0, 4).toString(), "%PDF");
    assert.ok(pageCount(file.content) >= 6);
  });
});
