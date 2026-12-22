const test = require("node:test");
const assert = require("node:assert/strict");
const { fullReportAttachments, renderFullReportPdf } = require("../server/full-report-pdf");

function adultAnswers() {
  const auditory = Array(12).fill(false);
  auditory[0] = true;
  auditory[2] = true;
  const tactile = Array(13).fill(false);
  tactile[3] = true;
  const movement = Array(16).fill(false);
  movement[9] = true;
  return {
    auditory,
    tactile,
    movement,
    visual: Array(10).fill(false),
    smellTaste: Array(8).fill(false),
    everyday: Array(8).fill(false),
  };
}

test("the emailed full report is a multi-page printable PDF", async () => {
  const record = {
    id: "sample",
    respondent: "adult",
    language: "en",
    lifeContext: "work",
    completedAt: "2026-11-16T12:00:00.000Z",
    idealSaturday: "Coffee on the stoep, then a quiet walk.",
    sensoryChange: "Busy shops have become harder this year.",
    answers: adultAnswers(),
    demographics: { name: "Jordan M." },
    summary: { patientName: "Jordan M." },
  };
  const pdf = await renderFullReportPdf(record);
  assert.equal(pdf.subarray(0, 4).toString(), "%PDF");
  assert.ok(pdf.length > 20000);
  const pages = pdf.toString("latin1").match(/\/Type\s*\/Page[^s]/g) || [];
  assert.ok(pages.length >= 6, `expected a multi-page report, got ${pages.length}`);

  const files = await fullReportAttachments([record]);
  assert.equal(files.length, 1);
  assert.equal(files[0].filename, "Jordan-M-sensory-report.pdf");
  assert.equal(files[0].contentType, "application/pdf");
});

test("teen and parent screenings also get a full report PDF", async () => {
  const files = await fullReportAttachments([
    {
      respondent: "teen",
      language: "af",
      lifeContext: "school",
      answers: adultAnswers(),
      demographics: { name: "Alex Botha" },
      summary: { patientName: "Alex Botha" },
    },
    {
      respondent: "parent",
      language: "en",
      lifeContext: "homeSchool",
      answers: adultAnswers(),
      demographics: { name: "Sam Parent" },
      summary: { patientName: "Sam Parent" },
    },
  ]);
  assert.deepEqual(
    files.map((file) => file.filename),
    ["Alex-Botha-sensory-report.pdf", "Sam-Parent-sensory-report.pdf"]
  );
  files.forEach((file) => {
    assert.equal(file.content.subarray(0, 4).toString(), "%PDF");
  });
});
