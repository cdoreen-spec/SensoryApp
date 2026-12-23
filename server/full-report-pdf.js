/**
 * Multi-page printable PDF of the full sensory trail report.
 * Built on the server from the saved answers, using the same scoring as the app.
 */
const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const { loadEngine, practiceDetails } = require("./therapist-summary");
const { pdfSafe } = require("./therapist-summary-pdf");

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = { left: 36, right: 36, top: 52, bottom: 42 };
const COLORS = {
  forest: "#244b38",
  sage: "#365b46",
  ink: "#2a332c",
  muted: "#5c675e",
  paper: "#fffcf8",
  line: "#d7e0d4",
  card: "#ffffff",
  low: "#3f6a52",
  mid: "#3d5f84",
  high: "#8a4a42",
};

function assetFile(name) {
  const candidates = [
    path.join(__dirname, "..", "assets", name),
    path.join(__dirname, "assets", name),
    path.join(process.cwd(), "assets", name),
  ];
  return candidates.find((file) => fs.existsSync(file)) || "";
}

function contentWidth() {
  return PAGE.width - MARGIN.left - MARGIN.right;
}

function toneColor(profile) {
  if (profile === "sensitive") return COLORS.low;
  if (profile === "seeking") return COLORS.high;
  return COLORS.mid;
}

function crewId(profile) {
  if (profile === "sensitive") return "observer";
  if (profile === "seeking") return "explorer";
  return "adaptor";
}

function respondentOf(record) {
  return ["adult", "teen", "parent", "couple"].includes(record?.respondent) ? record.respondent : "adult";
}

function languageOf(record) {
  return record?.language === "af" ? "af" : "en";
}

function personName(record) {
  const summary = record?.summary || {};
  const demo = record?.demographics || {};
  return String(summary.patientName || demo.name || summary.completerName || "Patient").trim() || "Patient";
}

function formatDate(iso) {
  const date = new Date(iso || "");
  if (Number.isNaN(date.getTime())) return "";
  try {
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "long",
      year: "numeric",
      timeZone: "Africa/Johannesburg",
    }).format(date);
  } catch (_) {
    return "";
  }
}

function pathwayLabel(record, copy) {
  const respondent = respondentOf(record);
  const af = languageOf(record) === "af";
  const who =
    respondent === "teen"
      ? af
        ? "Tiener"
        : "Teen"
      : respondent === "parent"
        ? af
          ? "Ouer"
          : "Parent"
        : respondent === "couple"
          ? af
            ? "Egpaar"
            : "Couple"
          : af
            ? "Volwassene"
            : "Adult";
  const contextKey = record.lifeContext;
  const context =
    contextKey === "work"
      ? copy.contextWork || (af ? "Werk" : "Work")
      : contextKey === "home"
        ? copy.contextHome || (af ? "Huis" : "Home")
        : contextKey === "school"
          ? af
            ? "Skool"
            : "School"
          : contextKey === "homeSchool"
            ? af
              ? "Huis en skool"
              : "Home and school"
            : "";
  return [who, context].filter(Boolean).join(" · ");
}

function rosterFor(copy, respondent) {
  const parent = respondent === "parent";
  const teen = respondent === "teen";
  const pick = (base, parentKey, teenKey) => {
    if (parent) return copy[parentKey];
    if (teen && copy[teenKey] != null) return copy[teenKey];
    return copy[base];
  };
  return [
    {
      id: "observer",
      name: copy.teenCrewObserverName,
      tag: copy.teenCrewObserverTag,
      summary: pick("teenCrewObserverSummary", "teenCrewObserverSummaryParent", "teenCrewObserverSummaryTeen"),
      body: pick("teenCrewObserverBody", "teenCrewObserverBodyParent", "teenCrewObserverBodyTeen"),
      traits: pick("teenCrewObserverTraits", "teenCrewObserverTraits", "teenCrewObserverTraitsTeen") || [],
    },
    {
      id: "adaptor",
      name: copy.teenCrewAdaptorName,
      tag: copy.teenCrewAdaptorTag,
      summary: pick("teenCrewAdaptorSummary", "teenCrewAdaptorSummaryParent", "teenCrewAdaptorSummaryTeen"),
      body: pick("teenCrewAdaptorBody", "teenCrewAdaptorBodyParent", "teenCrewAdaptorBodyTeen"),
      traits: pick("teenCrewAdaptorTraits", "teenCrewAdaptorTraits", "teenCrewAdaptorTraitsTeen") || [],
    },
    {
      id: "explorer",
      name: copy.teenCrewExplorerName,
      tag: copy.teenCrewExplorerTag,
      summary: pick("teenCrewExplorerSummary", "teenCrewExplorerSummaryParent", "teenCrewExplorerSummaryTeen"),
      body: pick("teenCrewExplorerBody", "teenCrewExplorerBodyParent", "teenCrewExplorerBodyTeen"),
      traits: pick("teenCrewExplorerTraits", "teenCrewExplorerTraits", "teenCrewExplorerTraitsTeen") || [],
    },
  ];
}

function collectPdf(draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 0,
      bufferPages: true,
      info: {
        Title: "Sensory trail report",
        Author: "Soulful Sensory OT",
        Creator: "Soulful Sensory OT",
      },
    });
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    try {
      draw(doc);
      const range = doc.bufferedPageRange();
      for (let i = 0; i < range.count; i += 1) {
        doc.switchToPage(range.start + i);
        doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8);
        doc.text(`Page ${i + 1} of ${range.count}`, MARGIN.left, PAGE.height - 28, {
          width: contentWidth(),
          align: "right",
          lineBreak: false,
        });
      }
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function createWriter(doc, heading) {
  const state = { y: MARGIN.top };
  const bottom = PAGE.height - MARGIN.bottom;

  function paintPage() {
    doc.rect(0, 0, PAGE.width, PAGE.height).fillColor(COLORS.paper).fill();
    doc.rect(0, 0, PAGE.width, 8).fillColor(COLORS.forest).fill();
    const practice = practiceDetails();
    doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(9);
    doc.text(pdfSafe(practice.name), MARGIN.left, 18, { lineBreak: false });
    doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8);
    doc.text(pdfSafe(heading), MARGIN.left, 18, { width: contentWidth(), align: "right", lineBreak: false });
    doc
      .moveTo(MARGIN.left, 34)
      .lineTo(PAGE.width - MARGIN.right, 34)
      .strokeColor(COLORS.line)
      .lineWidth(0.7)
      .stroke();
    state.y = MARGIN.top;
  }

  function newPage() {
    doc.addPage();
    paintPage();
  }

  function ensure(height) {
    if (state.y + height > bottom) newPage();
  }

  function gap(amount = 8) {
    state.y += amount;
  }

  function kicker(text) {
    ensure(16);
    doc.fillColor(COLORS.sage).font("Helvetica-Bold").fontSize(8);
    doc.text(pdfSafe(text).toUpperCase(), MARGIN.left, state.y, { width: contentWidth() });
    state.y = doc.y + 4;
  }

  function title(text) {
    ensure(28);
    doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(18);
    doc.text(pdfSafe(text), MARGIN.left, state.y, { width: contentWidth() });
    state.y = doc.y + 6;
  }

  function body(text, options = {}) {
    const value = pdfSafe(text);
    if (!value) return;
    doc.font(options.italic ? "Times-Italic" : "Helvetica").fontSize(options.size || 10);
    const height = doc.heightOfString(value, { width: contentWidth() });
    ensure(Math.min(height, 80));
    doc.fillColor(options.color || COLORS.ink);
    doc.text(value, MARGIN.left, state.y, { width: contentWidth() });
    state.y = doc.y + (options.after ?? 8);
  }

  function bullet(text) {
    const value = pdfSafe(text);
    if (!value) return;
    doc.font("Helvetica").fontSize(10);
    const height = doc.heightOfString(value, { width: contentWidth() - 14 });
    ensure(height + 4);
    doc.fillColor(COLORS.forest).text("•", MARGIN.left, state.y, { lineBreak: false });
    doc.fillColor(COLORS.ink).text(value, MARGIN.left + 12, state.y, { width: contentWidth() - 14 });
    state.y = doc.y + 3;
  }

  function imagePage(file, caption) {
    if (!file) return;
    newPage();
    if (caption) {
      doc.fillColor(COLORS.sage).font("Helvetica-Bold").fontSize(8);
      doc.text(pdfSafe(caption).toUpperCase(), MARGIN.left, state.y, { width: contentWidth() });
      state.y = doc.y + 8;
    }
    const maxH = bottom - state.y;
    try {
      doc.image(file, MARGIN.left, state.y, {
        fit: [contentWidth(), maxH],
        align: "center",
        valign: "center",
      });
    } catch (_) {
      /* skip a missing or unreadable image */
    }
  }

  paintPage();
  return { state, ensure, gap, kicker, title, body, bullet, newPage, imagePage, bottom };
}

function drawCover(writer, doc, record, copy, overall) {
  const logo = assetFile("logo.png");
  if (logo) {
    try {
      doc.image(logo, MARGIN.left, writer.state.y, { width: 54, height: 54 });
    } catch (_) {
      /* cover still works without the logo */
    }
  }
  writer.state.y += 66;
  writer.kicker(record.respondent === "parent" ? copy.profileTitleParent : copy.profileTitle);
  writer.title(personName(record));
  writer.body([pathwayLabel(record, copy), formatDate(record.completedAt)].filter(Boolean).join(" · "), {
    color: COLORS.muted,
  });
  const cover =
    record.respondent === "parent"
      ? assetFile("profile-parent-flowers.png")
      : record.respondent === "teen"
        ? assetFile(record.lifeContext === "home" ? "profile-teen-home.png" : "profile-teen-school.png")
        : record.lifeContext === "work"
          ? assetFile("profile-adult-work.png")
          : assetFile("profile-adult-home.png") || assetFile("front-page-sensory-trail.png");
  if (cover) {
    try {
      doc.image(cover, MARGIN.left, writer.state.y, { fit: [contentWidth(), 280], align: "center" });
      writer.state.y += 292;
    } catch (_) {
      /* keep the written cover if the photo cannot be placed */
    }
  }
  const trailName =
    overall.profile === "sensitive"
      ? copy.teenCrewObserverName
      : overall.profile === "seeking"
        ? copy.teenCrewExplorerName
        : copy.teenCrewAdaptorName;
  writer.body(record.respondent === "parent" ? copy.profileIntroParent : copy.profileIntro);
  writer.body(`${copy.overallPattern || "Overall pattern"}: ${trailName}`, { color: COLORS.forest });
  writer.body(copy.descriptiveMap || "This is a descriptive map of the answers — not a diagnosis.", {
    italic: true,
    color: COLORS.muted,
  });
}

function drawScores(writer, doc, scores, overall, copy, language, respondent, lifeContext) {
  const engine = loadEngine();
  writer.newPage();
  writer.kicker(respondent === "parent" ? copy.briefScoresKickerParent : copy.briefScoresKicker);
  writer.title(copy.briefScoresTitle || "Results at a glance");
  writer.body(respondent === "parent" ? copy.briefScoresIntroParent : copy.briefScoresIntro);
  writer.body(
    `${copy.overallScoreLabel || "Overall score"}: ${overall.meta?.label || overall.profile} · ${
      overall.meta?.thresholdFull || ""
    }`
  );
  scores.forEach((score) => {
    const reading = engine.getThresholdReading(score.id, score.profile, {
      language,
      respondent,
      lifeContext,
    });
    writer.ensure(78);
    const top = writer.state.y;
    doc.roundedRect(MARGIN.left, top, contentWidth(), 70, 6).fillColor(COLORS.card).fill();
    doc.rect(MARGIN.left, top, 4, 70).fillColor(toneColor(score.profile)).fill();
    doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(12);
    doc.text(pdfSafe(score.shortTitle || score.title), MARGIN.left + 14, top + 8, {
      width: contentWidth() - 120,
      lineBreak: false,
    });
    doc.fillColor(toneColor(score.profile)).font("Helvetica-Bold").fontSize(8);
    doc.text(pdfSafe(score.meta?.thresholdLabel || score.profile).toUpperCase(), MARGIN.left + 14, top + 8, {
      width: contentWidth() - 28,
      align: "right",
      lineBreak: false,
    });
    doc.fillColor(COLORS.ink).font("Helvetica").fontSize(9);
    doc.text(pdfSafe(reading?.implication || score.meta?.mayNotice || ""), MARGIN.left + 14, top + 26, {
      width: contentWidth() - 28,
      height: 36,
    });
    writer.state.y = top + 78;
  });
}

function drawFindings(writer, findings, copy) {
  writer.newPage();
  writer.kicker(findings.kicker);
  writer.title(findings.title);
  writer.body(findings.intro);
  (findings.groups || []).forEach((group) => {
    writer.ensure(36);
    writer.body(group.title, { color: COLORS.forest, size: 12 });
    (group.facets || []).forEach((facet) => {
      writer.body(facet.title, { color: COLORS.sage });
      writer.body(facet.headline);
      if (facet.score) writer.body(`${facet.scoreLabel || ""} ${facet.score}`.trim(), { color: COLORS.muted });
      if (facet.note) writer.body(facet.note, { italic: true, color: COLORS.muted });
      (facet.items || []).forEach((item) => {
        const answer = item.value === true ? copy.yes || "Yes" : item.value === false ? copy.no || "No" : findings.notAnswered;
        writer.bullet(`${item.label} — ${answer}`);
      });
      writer.gap(4);
    });
  });
}

function drawSupport(writer, scores, record, copy) {
  const engine = loadEngine();
  const respondent = respondentOf(record);
  const language = languageOf(record);
  const sections =
    respondent === "teen"
      ? [
          { setting: "school", title: copy.senseSupportSchoolTitle || copy.senseSupportTitle },
          { setting: "home", title: copy.senseSupportHomeChapterTitle || "At home" },
        ]
      : [{ setting: null, title: respondent === "parent" ? copy.senseSupportTitleParent : copy.senseSupportTitle }];

  sections.forEach((section) => {
    writer.newPage();
    writer.kicker(copy.senseSupportKicker || "Support by sense");
    writer.title(section.title);
    writer.body(
      respondent === "parent"
        ? copy.senseSupportIntroParent
        : respondent === "teen"
          ? copy.senseSupportIntroTeen || copy.senseSupportIntro
          : record.lifeContext === "work"
            ? copy.senseSupportIntroWork || copy.senseSupportIntro
            : record.lifeContext === "home"
              ? copy.senseSupportIntroHome || copy.senseSupportIntro
              : copy.senseSupportIntro
    );

    if (respondent === "adult" && record.lifeContext === "work") {
      const guidance = engine.getWorkReportGuidance(scores, language);
      (guidance.recommendations || []).forEach((entry) => {
        writer.body(entry.title, { color: COLORS.forest, size: 12 });
        writer.body(entry.text);
        (entry.prepare || []).forEach((item) => writer.bullet(item));
        (entry.during || []).forEach((item) => writer.bullet(item));
        (entry.recover || []).forEach((item) => writer.bullet(item));
        writer.gap(6);
      });
      return;
    }

    scores.forEach((score) => {
      const tips = engine.getSenseSupportTips(score.id, score.profile, {
        language,
        respondent,
        lifeContext: record.lifeContext,
        setting: section.setting,
      });
      writer.body(`${score.shortTitle || score.title} · ${score.meta?.thresholdLabel || ""}`, {
        color: COLORS.forest,
        size: 12,
      });
      (tips || []).forEach((tip) => writer.bullet(tip));
      writer.gap(4);
    });
  });
}

function coupleWorkLines(record, copy) {
  const work = record?.coupleWork && typeof record.coupleWork === "object" ? record.coupleWork : null;
  if (!work?.employment) return [];
  const label = (value, other) => {
    if (value === "other" && String(other || "").trim()) return String(other).trim();
    const maps = {
      employment: {
        works: copy.coupleWorkEmploymentYes,
        doesNotWork: copy.coupleWorkEmploymentNo,
      },
      workLocation: {
        office: copy.coupleWorkLocationOffice,
        home: copy.coupleWorkLocationHome,
        both: copy.coupleWorkLocationBoth,
        other: copy.coupleWorkLocationOther,
      },
      workWith: {
        people: copy.coupleWorkWithPeople,
        alone: copy.coupleWorkWithAlone,
        screens: copy.coupleWorkWithScreens,
        screensAndPeople: copy.coupleWorkWithScreensPeople,
        other: copy.coupleWorkWithOther,
      },
      endOfDay: {
        getOut: copy.coupleWorkEndGetOut,
        sitRelax: copy.coupleWorkEndSitRelax,
        withPeople: copy.coupleWorkEndWithPeople,
        alone: copy.coupleWorkEndAlone,
      },
      rechargeAfterWork: {
        activeOutdoors: copy.coupleWorkRechargeActive,
        relaxHome: copy.coupleWorkRechargeHome,
        othersHome: copy.coupleWorkRechargeOthersHome,
        othersOutside: copy.coupleWorkRechargeOthersOut,
        other: copy.coupleWorkRechargeOther,
      },
      isParent: {
        yes: copy.coupleWorkParentYes,
        no: copy.coupleWorkParentNo,
      },
    };
    return maps.employment[value] || maps.workLocation[value] || maps.workWith[value] || maps.isParent[value] || value || "";
  };
  const listLabel = (values, group, other) => {
    const selected = Array.isArray(values) ? values : values ? [values] : [];
    if (!selected.length) return "";
    return selected
      .map((value) => {
        if (group === "endOfDay") {
          return {
            getOut: copy.coupleWorkEndGetOut,
            sitRelax: copy.coupleWorkEndSitRelax,
            withPeople: copy.coupleWorkEndWithPeople,
            alone: copy.coupleWorkEndAlone,
          }[value] || value;
        }
        if (value === "other" && String(other || "").trim()) return String(other).trim();
        return {
          activeOutdoors: copy.coupleWorkRechargeActive,
          relaxHome: copy.coupleWorkRechargeHome,
          othersHome: copy.coupleWorkRechargeOthersHome,
          othersOutside: copy.coupleWorkRechargeOthersOut,
          other: copy.coupleWorkRechargeOther,
        }[value] || value;
      })
      .filter(Boolean)
      .join("; ");
  };
  const lines = [`${copy.coupleWorkEmploymentLabel || ""} ${label(work.employment)}`.trim()];
  if (work.employment === "works") {
    lines.push(`${copy.coupleWorkLocationLabel || ""} ${label(work.workLocation, work.workLocationOther)}`.trim());
    lines.push(`${copy.coupleWorkWithLabel || ""} ${label(work.workWith, work.workWithOther)}`.trim());
    if (String(work.workingHours || "").trim()) {
      lines.push(`${copy.coupleWorkHoursLabel || ""} ${String(work.workingHours).trim()}`.trim());
    }
    const endOfDay = listLabel(work.endOfDay, "endOfDay");
    if (endOfDay) lines.push(`${copy.coupleWorkEndOfDayLabel || ""} ${endOfDay}`.trim());
    const recharge = listLabel(work.rechargeAfterWork, "rechargeAfterWork", work.rechargeAfterWorkOther);
    if (recharge) lines.push(`${copy.coupleWorkRechargeLabel || ""} ${recharge}`.trim());
    if (String(work.rechargingSaturday || "").trim()) {
      lines.push(`${copy.coupleWorkSaturdayLabel || ""} ${String(work.rechargingSaturday).trim()}`.trim());
    }
  }
  if (work.isParent) {
    lines.push(`${copy.coupleWorkParentLabel || ""}: ${label(work.isParent)}`.trim());
  }
  return lines.filter(Boolean);
}

function drawCoupleWork(writer, record, copy) {
  const lines = coupleWorkLines(record, copy);
  if (!lines.length) return;
  writer.newPage();
  writer.kicker(copy.coupleWorkTag || "Work & home life");
  writer.title(copy.coupleWorkResultsTitle || "Work & home life");
  lines.forEach((line) => writer.body(line));
}

function drawCoverImage(doc, file, x, y, w, h, radius = 8) {
  if (!file) return;
  try {
    doc.save();
    doc.roundedRect(x, y, w, h, radius).clip();
    doc.image(file, x, y, { cover: [w, h], align: "center", valign: "center" });
    doc.restore();
  } catch (_) {
    try {
      doc.restore();
    } catch (_) {
      /* keep going if a photo cannot be placed */
    }
  }
}

function drawFitImage(doc, file, x, y, w, h, radius = 8) {
  if (!file) return;
  try {
    doc.save();
    doc.roundedRect(x, y, w, h, radius).clip();
    doc.rect(x, y, w, h).fillColor("#c5b89a").fill();
    const image = doc.openImage(file);
    const scale = Math.min(w / image.width, h / image.height);
    const drawW = image.width * scale;
    const drawH = image.height * scale;
    doc.image(image, x + (w - drawW) / 2, y + (h - drawH) / 2, {
      width: drawW,
      height: drawH,
    });
    doc.restore();
  } catch (_) {
    try {
      doc.restore();
    } catch (_) {
      /* keep going if a photo cannot be placed */
    }
  }
}

function drawTrailOverviewPage(writer, doc, record, copy) {
  writer.newPage();
  const isParent = respondentOf(record) === "parent";
  const title = isParent
    ? copy.teenCrewOverviewTitleParent || copy.teenCrewOverviewTitle
    : copy.teenCrewOverviewTitle;
  const lead = isParent ? copy.trailOverviewLeadParent || copy.trailOverviewLead : copy.trailOverviewLead;
  const footer = isParent
    ? copy.trailOverviewFooterParent || copy.trailOverviewFooter
    : copy.trailOverviewFooter;
  const left = MARGIN.left;
  const width = contentWidth();
  let y = writer.state.y;

  doc.rect(0, 40, PAGE.width, PAGE.height - 40).fillColor("#f6f1e6").fill();

  const logo = assetFile("logo.png");
  if (logo) {
    try {
      doc.image(logo, left, y, { width: 28, height: 28 });
    } catch (_) {
      /* title still works without the logo */
    }
  }
  const hero = assetFile("outeniqua-trail-hero.png");
  const heroW = width * 0.38;
  const heroH = 78;
  const heroX = left + width - heroW;
  const headerTextW = heroX - left - 12;
  doc.fillColor(COLORS.forest).font("Times-Bold").fontSize(17);
  doc.text(pdfSafe(title), left + 36, y + 2, { width: headerTextW - 36 });
  y = Math.max(y + 34, doc.y + 4);
  if (lead) {
    doc.fillColor(COLORS.ink).font("Helvetica").fontSize(9);
    doc.text(pdfSafe(lead), left, y, { width: headerTextW });
    y = doc.y + 8;
  }

  drawCoverImage(doc, hero, heroX, writer.state.y, heroW, heroH, 8);
  y = Math.max(y, writer.state.y + heroH + 10);

  const cards = [
    {
      name: copy.teenCrewObserverName,
      tag: copy.teenCrewObserverTag,
      summary: isParent ? copy.teenCrewObserverSummaryParent : copy.teenCrewObserverSummary,
      traits: copy.trailOverviewObserverTraits || [],
      quote: copy.trailOverviewObserverQuote,
      img: assetFile("trail-overview-observer.jpg"),
    },
    {
      name: copy.teenCrewAdaptorName,
      tag: copy.teenCrewAdaptorTag,
      summary: isParent ? copy.teenCrewAdaptorSummaryParent : copy.teenCrewAdaptorSummary,
      traits: copy.trailOverviewAdaptorTraits || [],
      quote: copy.trailOverviewAdaptorQuote,
      img: assetFile("trail-overview-adaptor.jpg"),
      fitPhoto: true,
    },
    {
      name: copy.teenCrewExplorerName,
      tag: copy.teenCrewExplorerTag,
      summary: isParent ? copy.teenCrewExplorerSummaryParent : copy.teenCrewExplorerSummary,
      traits: copy.trailOverviewExplorerTraits || [],
      quote: copy.trailOverviewExplorerQuote,
      img: assetFile("trail-overview-explorer.jpg"),
    },
  ];

  const footerH = 36;
  const available = writer.bottom - y - footerH - 8;
  const cardH = Math.max(148, Math.floor((available - 12) / 3));
  const photoW = 168;

  cards.forEach((card) => {
    doc.roundedRect(left, y, width, cardH, 8).fillColor("#fffdf8").fill();
    doc.roundedRect(left, y, width, cardH, 8).strokeColor("#d7e0d4").lineWidth(0.8).stroke();
    const photoH = cardH - 16;
    const fittedPhotoW = card.fitPhoto ? Math.round(photoH * (684 / 706)) : photoW;
    const photoX = left + width - fittedPhotoW - 8;
    const photoY = y + 8;
    if (card.fitPhoto) drawFitImage(doc, card.img, photoX, photoY, fittedPhotoW, photoH, 7);
    else drawCoverImage(doc, card.img, photoX, photoY, photoW, photoH, 7);
    if (card.quote) {
      const badgeR = card.fitPhoto ? 16 : 22;
      const cx = photoX + fittedPhotoW - badgeR - 6;
      const cy = photoY + badgeR + 6;
      doc.circle(cx, cy, badgeR).fillColor("#3f6a52").fill();
      doc.fillColor("#f7f4ea").font("Times-Italic").fontSize(card.fitPhoto ? 6 : 7);
      doc.text(pdfSafe(card.quote), cx - badgeR + 3, cy - 8, { width: badgeR * 2 - 6, align: "center" });
    }
    const textW = width - fittedPhotoW - 24;
    doc.fillColor(COLORS.forest).font("Times-Bold").fontSize(14);
    doc.text(pdfSafe(card.name), left + 10, y + 10, { width: textW });
    doc.fillColor(COLORS.sage).font("Helvetica-Bold").fontSize(8);
    doc.text(pdfSafe(card.tag).toUpperCase(), left + 10, doc.y + 1, { width: textW });
    doc.fillColor(COLORS.ink).font("Helvetica").fontSize(9.4);
    doc.text(pdfSafe(card.summary), left + 10, doc.y + 4, { width: textW });
    let traitY = doc.y + 5;
    (card.traits || []).forEach((trait) => {
      doc.fillColor("#6d8b68").circle(left + 14, traitY + 4.4, 1.6).fill();
      doc.fillColor(COLORS.ink).font("Helvetica").fontSize(8.5);
      doc.text(pdfSafe(trait), left + 20, traitY, { width: textW - 12 });
      traitY = doc.y + 2;
    });
    y += cardH + 6;
  });

  if (footer) {
    doc.roundedRect(left, y, width, footerH, 7).fillColor("#fffdf8").fill();
    doc.fillColor(COLORS.ink).font("Helvetica").fontSize(9);
    doc.text(pdfSafe(footer), left + 10, y + 9, { width: width - 20 });
  }
  writer.state.y = writer.bottom;
}

function drawFullReport(doc, record) {
  const engine = loadEngine();
  const language = languageOf(record);
  const respondent = respondentOf(record);
  const copy = engine.getQuestionnaireUi(language);
  const domains = engine.getSensoryDomains(language, respondent);
  const answers = record.answers || {};
  const scores = engine.scoreAllDomains(answers, domains, language, respondent);
  const overall = engine.scoreOverall(scores, language, respondent);
  const findings = engine.getSpecificSensoryFindings(answers, language, respondent);
  const heading = `${personName(record)} · ${copy.profileTitle || "Sensory trail profile"}`;
  const writer = createWriter(doc, heading);
  const crew = rosterFor(copy, respondent).find((member) => member.id === crewId(overall.profile));

  drawCover(writer, doc, record, copy, overall);

  drawTrailOverviewPage(writer, doc, record, copy);

  writer.newPage();
  writer.kicker(copy.teenCrewKicker);
  writer.title(respondent === "parent" ? copy.teenCrewMatchTitleParent : copy.teenCrewMatchTitle);
  writer.body(respondent === "parent" ? copy.teenCrewMatchLeadParent : copy.teenCrewMatchLead);
  if (crew) {
    writer.body(respondent === "parent" ? copy.teenCrewYouAreParent : copy.teenCrewYouAre, { color: COLORS.muted });
    writer.title(crew.name);
    writer.body(crew.tag, { color: COLORS.sage });
    writer.body(crew.summary);
    writer.body(crew.body);
    writer.body(copy.teenCrewTraitsTitle, { color: COLORS.forest });
    (crew.traits || []).forEach((trait) => writer.bullet(trait));
  }

  writer.imagePage(
    assetFile(`sensory-description-${crewId(overall.profile)}.png`),
    respondent === "parent" ? copy.teenCrewDescriptionTitleParent : copy.teenCrewDescriptionTitle
  );

  drawScores(writer, doc, scores, overall, copy, language, respondent, record.lifeContext);
  drawFindings(writer, findings, copy);
  drawSupport(writer, scores, record, copy);

  const change = String(record.sensoryChange || "").trim();
  if (change) {
    writer.newPage();
    writer.kicker(copy.sensoryChangeTag || "Over time");
    writer.title(copy.sensoryChangeResultsTitle);
    writer.body(copy.sensoryChangeResultsIntro);
    writer.body(change, { italic: true });
  }

  const saturday = String(record.idealSaturday || "").trim();
  if (saturday && respondent !== "couple") {
    writer.newPage();
    writer.kicker(copy.idealSaturdayTag || "Best Saturday");
    writer.title(copy.idealSaturdayResultsTitle || "Best Saturday");
    writer.body(copy.idealSaturdayResultsIntro || "");
    writer.body(saturday, { italic: true });
  }

  if (respondent === "couple") drawCoupleWork(writer, record, copy);

  engine.getTrailSettingKeys(respondent, record.lifeContext).forEach((settingKey) => {
    const guide = engine.getTrailSettingGuide(settingKey, overall.profile, language);
    if (!guide) return;
    writer.newPage();
    writer.kicker(guide.kicker);
    writer.title(guide.title);
    writer.body(guide.lead);
    writer.body(guide.needsLabel, { color: COLORS.forest });
    writer.body(guide.needs);
    writer.body(guide.supportLabel, { color: COLORS.forest });
    (guide.support || []).forEach((item) => writer.bullet(item));
  });

  writer.gap(12);
  writer.body(copy.descriptiveMap || "This is a descriptive map of the answers — not a diagnosis.", {
    italic: true,
    color: COLORS.muted,
  });
}

function reportFilename(record) {
  const slug = personName(record)
    .replace(/[^\w]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${slug || "patient"}-sensory-report.pdf`;
}

function combinedCoupleFilename(records) {
  const names = (Array.isArray(records) ? records : [])
    .map((record) =>
      personName(record)
        .replace(/[^\w]+/g, "-")
        .replace(/^-|-$/g, "")
        .slice(0, 40)
    )
    .filter(Boolean);
  return `${names.join("-and-") || "couple"}-couple-report.pdf`;
}

function partnerScorePack(record) {
  const engine = loadEngine();
  const language = languageOf(record);
  const respondent = respondentOf(record);
  const domains = engine.getSensoryDomains(language, respondent);
  const scores = engine.scoreAllDomains(record.answers || {}, domains, language, respondent);
  const overall = engine.scoreOverall(scores, language, respondent);
  return { scores, overall, language };
}

function drawCombinedCoupleReport(doc, records) {
  const partners = (Array.isArray(records) ? records : []).filter((record) => record && record.answers).slice(0, 2);
  if (partners.length < 2) return;
  const language = languageOf(partners[0]);
  const copy = loadEngine().getQuestionnaireUi(language);
  const names = partners.map((record) => personName(record));
  const heading = `${names.join(" & ")} · ${copy.coupleMergeTitle || "Combined couple report"}`;
  const writer = createWriter(doc, heading);
  const packs = partners.map((record) => partnerScorePack(record));
  const logo = assetFile("logo.png");
  if (logo) {
    try {
      doc.image(logo, MARGIN.left, writer.state.y, { width: 54, height: 54 });
    } catch (_) {
      /* cover still works without the logo */
    }
  }
  writer.state.y += 66;

  writer.kicker(copy.coupleHubTag || "Couples trail");
  writer.title(copy.coupleMergeTitle || "Your combined sensory profiles");
  writer.body(names.join(" · "));
  writer.body(copy.coupleCompareTitle || "How your sensory preferences meet");
  writer.body(copy.descriptiveMap || "This is a descriptive map of the answers — not a diagnosis.", {
    italic: true,
    color: COLORS.muted,
  });

  writer.newPage();
  writer.kicker(copy.briefScoresTitle || "Sensory scores");
  writer.title(copy.coupleCompareTitle || "How your sensory preferences meet");
  writer.body(
    `${names[0]} · ${packs[0].overall?.meta?.label || packs[0].overall?.label || ""}`.trim(),
    { color: COLORS.forest }
  );
  writer.body(
    `${names[1]} · ${packs[1].overall?.meta?.label || packs[1].overall?.label || ""}`.trim(),
    { color: COLORS.forest }
  );
  const domainIds = [];
  packs.forEach((pack) => {
    pack.scores.forEach((score) => {
      if (score?.id && !domainIds.includes(score.id)) domainIds.push(score.id);
    });
  });
  domainIds.forEach((id) => {
    const left = packs[0].scores.find((score) => score.id === id) || {};
    const right = packs[1].scores.find((score) => score.id === id) || {};
    const title = left.shortTitle || left.title || right.shortTitle || right.title || id;
    writer.body(title, { color: COLORS.forest, size: 12 });
    writer.body(`${names[0]}: ${left.meta?.thresholdLabel || left.meta?.label || "—"}`);
    writer.body(`${names[1]}: ${right.meta?.thresholdLabel || right.meta?.label || "—"}`);
  });

  partners.forEach((record) => {
    const lines = coupleWorkLines(record, copy);
    if (!lines.length) return;
    writer.newPage();
    writer.kicker(copy.coupleWorkTag || "Work & home life");
    writer.title(`${personName(record)} · ${copy.coupleWorkResultsTitle || "Work & home life"}`);
    lines.forEach((line) => writer.body(line));
  });

  partners.forEach((record) => {
    doc.addPage();
    drawFullReport(doc, record);
  });
}

async function renderFullReportPdf(record) {
  if (!record || !record.answers) return Buffer.alloc(0);
  return collectPdf((doc) => drawFullReport(doc, record));
}

async function renderCombinedCoupleReportPdf(records) {
  const partners = (Array.isArray(records) ? records : []).filter((record) => record && record.answers);
  if (partners.length < 2) return Buffer.alloc(0);
  return collectPdf((doc) => drawCombinedCoupleReport(doc, partners));
}

async function fullReportAttachments(records) {
  const list = (Array.isArray(records) ? records : []).filter(
    (record) => record && record.answers && respondentOf(record) !== "couple"
  );
  const files = [];
  for (const record of list) {
    const content = await renderFullReportPdf(record);
    if (!content.length) continue;
    files.push({
      filename: reportFilename(record),
      content,
      contentType: "application/pdf",
    });
  }
  if (files.length) return files;
  const couple = (Array.isArray(records) ? records : []).filter(
    (record) => record && record.answers && record.respondent === "couple"
  );
  if (couple.length >= 2) {
    const combined = await renderCombinedCoupleReportPdf(couple);
    if (combined.length) {
      files.push({
        filename: combinedCoupleFilename(couple),
        content: combined,
        contentType: "application/pdf",
      });
    }
  }
  for (const record of couple) {
    const content = await renderFullReportPdf(record);
    if (!content.length) continue;
    files.push({
      filename: reportFilename(record),
      content,
      contentType: "application/pdf",
    });
  }
  return files;
}

module.exports = {
  renderFullReportPdf,
  renderCombinedCoupleReportPdf,
  fullReportAttachments,
  reportFilename,
  combinedCoupleFilename,
};
