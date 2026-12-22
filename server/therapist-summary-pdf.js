/**
 * Printable A4 PDF of the one-page therapist summary.
 * Built from the same scored pages as the HTML preview.
 */
const PDFDocument = require("pdfkit");
const {
  artFile,
  copyFor,
  coupleScorePages,
  coupleScoreWord,
  practiceDetails,
} = require("./therapist-summary");

const PAGE = { width: 595.28, height: 841.89 };
const MARGIN = { left: 28, right: 28, top: 22, bottom: 22 };
const COLORS = {
  forest: "#244b38",
  sage: "#365b46",
  ink: "#2a332c",
  muted: "#5c675e",
  paper: "#fffcf8",
  line: "#d7e0d4",
  card: "#ffffff",
  cardLine: "#e1e8df",
  low: "#3f6a52",
  mid: "#3d5f84",
  high: "#8a4a42",
  lowBg: "#e5f0e8",
  midBg: "#e6eef6",
  highBg: "#f6ebe8",
  trail: "#f6f3ec",
  saturday: "#f4f7f2",
  closer: "#f3f6f1",
};

function pdfSafe(value) {
  return String(value || "")
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E]/g, '"')
    .replace(/[\u2013\u2014]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\u00A0/g, " ")
    .replace(/[^\t\n\r\x20-\x7E\xA0-\xFF]/g, "");
}

function contentWidth() {
  return PAGE.width - MARGIN.left - MARGIN.right;
}

function collectPdf(draw) {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({
      size: "A4",
      margin: 0,
      info: {
        Title: "Sensory summary",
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
      doc.end();
    } catch (err) {
      reject(err);
    }
  });
}

function toneColor(tone) {
  if (tone === "low") return COLORS.low;
  if (tone === "high") return COLORS.high;
  return COLORS.mid;
}

function toneFill(tone) {
  if (tone === "low") return COLORS.lowBg;
  if (tone === "high") return COLORS.highBg;
  return COLORS.midBg;
}

function senseAccent(sense) {
  if (sense === "tactile") return "#7b9e72";
  if (sense === "movement") return "#8faf7a";
  if (sense === "visual") return "#6d9494";
  if (sense === "smell") return "#a8926a";
  if (sense === "everyday") return "#5f8269";
  return "#6a9e8f";
}

function groupAccent(key) {
  if (key === "physical-touch") return "#7b9e72";
  if (key === "thrill") return "#c4a36a";
  if (key === "crowd") return "#6d8f9e";
  return "#6a9e8f";
}

function drawRoundRect(doc, x, y, w, h, r, fill, stroke) {
  doc.save();
  doc.roundedRect(x, y, w, h, r);
  if (fill) doc.fillColor(fill);
  if (stroke) doc.strokeColor(stroke).lineWidth(0.6);
  if (fill && stroke) doc.fillAndStroke();
  else if (fill) doc.fill();
  else doc.stroke();
  doc.restore();
}

function drawPill(doc, text, x, y, tone) {
  const label = pdfSafe(text).toUpperCase();
  doc.font("Helvetica-Bold").fontSize(7);
  const width = Math.max(42, doc.widthOfString(label) + 10);
  const height = 11;
  drawRoundRect(doc, x - width, y, width, height, 5.5, toneFill(tone));
  doc.fillColor(toneColor(tone)).text(label, x - width, y + 2.2, {
    width,
    align: "center",
    lineBreak: false,
  });
  return width;
}

function drawLetterhead(doc, y) {
  const practice = practiceDetails();
  const logo = artFile("logo.png");
  const left = MARGIN.left;
  let textX = left;
  if (logo) {
    try {
      doc.image(logo, left, y, { width: 36, height: 36 });
      textX = left + 44;
    } catch (_) {
      textX = left;
    }
  }
  doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(13);
  doc.text(pdfSafe(practice.name), textX, y + 1, { width: contentWidth() - (textX - left) });
  const who = [practice.person, practice.place].filter(Boolean).join(" · ");
  const contact = [practice.email, practice.phone].filter(Boolean).join(" · ");
  doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8);
  if (who) doc.text(pdfSafe(who), textX, y + 16, { width: contentWidth() - (textX - left) });
  if (contact) doc.text(pdfSafe(contact), textX, y + 26, { width: contentWidth() - (textX - left) });
  const lineY = y + 42;
  doc
    .moveTo(left, lineY)
    .lineTo(PAGE.width - MARGIN.right, lineY)
    .strokeColor(COLORS.line)
    .lineWidth(0.8)
    .stroke();
  return lineY + 10;
}

function drawTrack(doc, x, y, width, mark, tone) {
  const clamped = Math.max(0, Math.min(100, Number(mark) || 50));
  doc.save();
  doc.roundedRect(x, y, width, 3, 1.5).fillColor("#d5e0ea").fill();
  const cx = x + (width * clamped) / 100;
  doc.circle(cx, y + 1.5, 4).fillColor(toneColor(tone)).fill();
  doc.restore();
}

function drawSenseCard(doc, sense, x, y, width, height) {
  drawRoundRect(doc, x, y, width, height, 6, COLORS.card, COLORS.cardLine);
  doc.rect(x, y, width, 3).fillColor(senseAccent(sense.sense)).fill();
  doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(10);
  doc.text(pdfSafe(sense.name), x + 8, y + 8, { width: width - 78, lineBreak: false });
  drawPill(doc, sense.threshold, x + width - 8, y + 7, sense.tone);
  drawTrack(doc, x + 10, y + 24, width - 20, sense.mark, sense.tone);
  doc.fillColor("#3d4941").font("Helvetica").fontSize(8);
  doc.text(pdfSafe(sense.lean), x + 8, y + 32, {
    width: width - 16,
    height: height - 36,
  });
}

function drawGroupCard(doc, group, x, y, width, height) {
  drawRoundRect(doc, x, y, width, height, 6, COLORS.card, COLORS.cardLine);
  doc.rect(x, y, width, 3).fillColor(groupAccent(group.key)).fill();
  doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(10);
  doc.text(pdfSafe(group.title), x + 8, y + 8, { width: width - 16 });
  let cursor = y + 22;
  if (group.line) {
    doc.fillColor(COLORS.sage).font("Times-Italic").fontSize(8);
    const lineHeight = doc.heightOfString(pdfSafe(group.line), { width: width - 16 });
    doc.text(pdfSafe(group.line), x + 8, cursor, { width: width - 16, height: 22, ellipsis: true });
    cursor += Math.min(22, lineHeight) + 4;
  }
  for (const item of group.items || []) {
    doc
      .moveTo(x + 8, cursor)
      .lineTo(x + width - 8, cursor)
      .strokeColor("#eef2ec")
      .lineWidth(0.6)
      .stroke();
    const answer = pdfSafe(item.a);
    doc.font("Helvetica-Bold").fontSize(7);
    const answerWidth = Math.max(22, doc.widthOfString(answer.toUpperCase()) + 8);
    doc.fillColor("#3d4941").font("Helvetica").fontSize(8);
    doc.text(pdfSafe(item.q), x + 8, cursor + 4, {
      width: width - 20 - answerWidth,
      height: 20,
      ellipsis: true,
    });
    const tone = item.tone === "yes" ? "low" : item.tone === "no" ? "high" : "medium";
    drawRoundRect(doc, x + width - 8 - answerWidth, cursor + 3, answerWidth, 11, 5.5, toneFill(tone));
    doc.fillColor(toneColor(tone)).font("Helvetica-Bold").fontSize(7);
    doc.text(answer.toUpperCase(), x + width - 8 - answerWidth, cursor + 5, {
      width: answerWidth,
      align: "center",
      lineBreak: false,
    });
    cursor += 22;
  }
}

function groupCardHeight(doc, group, width) {
  let height = 28;
  if (group.line) {
    doc.font("Times-Italic").fontSize(8);
    height += Math.min(22, doc.heightOfString(pdfSafe(group.line), { width: width - 16 })) + 4;
  }
  height += (group.items || []).length * 22 + 6;
  return height;
}

function drawTherapistPage(doc, page) {
  const copy = copyFor(page.language);
  doc.rect(0, 0, PAGE.width, PAGE.height).fillColor(COLORS.paper).fill();
  doc.rect(0, 0, PAGE.width, 6).fillColor(COLORS.forest).fill();

  let y = drawLetterhead(doc, MARGIN.top);
  const left = MARGIN.left;
  const width = contentWidth();

  doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(18);
  doc.text(pdfSafe(page.name), left, y, { width: width - 130 });
  const kicker = pdfSafe(copy.kicker).toUpperCase();
  doc.font("Helvetica-Bold").fontSize(8);
  const kickerWidth = doc.widthOfString(kicker) + 16;
  drawRoundRect(doc, left + width - kickerWidth, y + 2, kickerWidth, 14, 7, "#f3f7f2", "#c9d7c8");
  doc.fillColor(COLORS.sage).text(kicker, left + width - kickerWidth, y + 5, {
    width: kickerWidth,
    align: "center",
    lineBreak: false,
  });
  y += 22;
  const meta = [page.pathway, page.date].filter(Boolean).join(" · ");
  doc.fillColor(COLORS.muted).font("Helvetica").fontSize(9);
  doc.text(pdfSafe(meta), left, y, { width });
  y += 16;

  doc.fillColor(COLORS.sage).font("Helvetica-Bold").fontSize(8);
  doc.text(pdfSafe(copy.systems).toUpperCase(), left, y, { width: 180, lineBreak: false });
  const legend = [
    [copy.scaleLow, COLORS.low],
    [copy.scaleMid, COLORS.mid],
    [copy.scaleHigh, COLORS.high],
  ];
  let legendX = left + width;
  for (let i = legend.length - 1; i >= 0; i -= 1) {
    const [label, color] = legend[i];
    doc.font("Helvetica-Bold").fontSize(8);
    const labelWidth = doc.widthOfString(pdfSafe(label));
    legendX -= labelWidth;
    doc.fillColor(COLORS.muted).text(pdfSafe(label), legendX, y, { lineBreak: false });
    legendX -= 12;
    doc.circle(legendX + 4, y + 4, 3).fillColor(color).fill();
    legendX -= 8;
  }
  y += 14;

  const gap = 8;
  const cardW = (width - gap) / 2;
  const cardH = 64;
  page.senses.forEach((sense, index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    drawSenseCard(doc, sense, left + col * (cardW + gap), y + row * (cardH + 6), cardW, cardH);
  });
  y += Math.ceil(page.senses.length / 2) * (cardH + 6) + 4;

  drawRoundRect(doc, left, y, width, 28, 6, COLORS.trail);
  const trailColor =
    page.trail.id === "observer" ? "#6d8f9e" : page.trail.id === "explorer" ? "#c4a36a" : "#7b9e72";
  doc.rect(left, y, 3, 28).fillColor(trailColor).fill();
  doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(7);
  doc.text(pdfSafe(copy.trailLabel).toUpperCase(), left + 10, y + 5, { lineBreak: false });
  doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(10);
  doc.text(pdfSafe(page.trail.name), left + 62, y + 4, { lineBreak: false });
  doc.fillColor("#3d4a40").font("Helvetica").fontSize(8);
  doc.text(pdfSafe(page.trail.meaning), left + 10, y + 16, { width: width - 20, lineBreak: false });
  y += 36;

  const saturday = pdfSafe(page.saturday) || pdfSafe(copy.saturdayEmpty);
  doc.font(page.saturday ? "Times-Italic" : "Helvetica").fontSize(page.saturday ? 10 : 8);
  const saturdayHeight = Math.min(42, doc.heightOfString(saturday, { width: width - 20 }));
  const saturdayBox = 18 + saturdayHeight + 8;
  drawRoundRect(doc, left, y, width, saturdayBox, 6, COLORS.saturday);
  doc.fillColor(COLORS.sage).font("Helvetica-Bold").fontSize(8);
  doc.text(pdfSafe(copy.saturday).toUpperCase(), left + 10, y + 6, { lineBreak: false });
  doc.fillColor(page.saturday ? COLORS.forest : COLORS.muted);
  doc.font(page.saturday ? "Times-Italic" : "Helvetica").fontSize(page.saturday ? 10 : 8);
  doc.text(saturday, left + 10, y + 18, { width: width - 20, height: saturdayHeight, ellipsis: true });
  y += saturdayBox + 8;

  const closerTop = y;
  const footerY = PAGE.height - MARGIN.bottom - 16;
  const closerHeight = footerY - closerTop - 8;
  drawRoundRect(doc, left, closerTop, width, closerHeight, 8, COLORS.closer);
  doc.fillColor(COLORS.sage).font("Helvetica-Bold").fontSize(8);
  doc.text(pdfSafe(copy.closer).toUpperCase(), left + 10, closerTop + 8, { lineBreak: false });

  const groupGapX = 10;
  const groupGapY = 8;
  const groupW = (width - 20 - groupGapX) / 2;
  const groups = page.groups || [];
  const groupHeights = groups.map((group) => groupCardHeight(doc, group, groupW));
  const rowHeights = [
    Math.max(groupHeights[0] || 0, groupHeights[1] || 0),
    Math.max(groupHeights[2] || 0, groupHeights[3] || 0),
  ];
  let groupY = closerTop + 22;
  groups.forEach((group, index) => {
    const col = index % 2;
    const row = Math.floor(index / 2);
    const x = left + 10 + col * (groupW + groupGapX);
    const gy = groupY + (row === 0 ? 0 : rowHeights[0] + groupGapY);
    drawGroupCard(doc, group, x, gy, groupW, rowHeights[row] || 70);
  });

  doc.fillColor(COLORS.muted).font("Times-Italic").fontSize(8);
  doc.text(pdfSafe(copy.foot), left, footerY, { width: width * 0.7 });
  const email = practiceDetails().email;
  if (email) {
    doc.text(pdfSafe(email), left, footerY, { width, align: "right" });
  }
}

function drawCouplePage(doc, pages) {
  const lang = pages[0].language === "af" ? "af" : "en";
  const copy = copyFor(lang);
  const title = pages.map((page) => page.name).join(" & ");
  doc.rect(0, 0, PAGE.width, PAGE.height).fillColor(COLORS.paper).fill();
  doc.rect(0, 0, PAGE.width, 6).fillColor(COLORS.forest).fill();

  let y = drawLetterhead(doc, MARGIN.top);
  const left = MARGIN.left;
  const width = contentWidth();

  doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(18);
  doc.text(pdfSafe(title), left, y, { width: width - 130 });
  const kicker = pdfSafe(copy.kicker).toUpperCase();
  doc.font("Helvetica-Bold").fontSize(8);
  const kickerWidth = doc.widthOfString(kicker) + 16;
  drawRoundRect(doc, left + width - kickerWidth, y + 2, kickerWidth, 14, 7, "#f3f7f2", "#c9d7c8");
  doc.fillColor(COLORS.sage).text(kicker, left + width - kickerWidth, y + 5, {
    width: kickerWidth,
    align: "center",
    lineBreak: false,
  });
  y += 22;
  doc.fillColor(COLORS.muted).font("Helvetica").fontSize(9);
  doc.text(pdfSafe(`${copy.respondent.couple} · ${copy.systems}`), left, y, { width });
  y += 18;

  const legend = [
    [coupleScoreWord({ tone: "low" }, lang), COLORS.low],
    [coupleScoreWord({ tone: "medium" }, lang), COLORS.mid],
    [coupleScoreWord({ tone: "high" }, lang), COLORS.high],
  ];
  let legendX = left;
  legend.forEach(([label, color]) => {
    doc.circle(legendX + 4, y + 4, 3).fillColor(color).fill();
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(8);
    doc.text(pdfSafe(label), legendX + 12, y, { lineBreak: false });
    legendX += 12 + doc.widthOfString(pdfSafe(label)) + 14;
  });
  y += 16;

  const gap = 12;
  const colW = (width - gap) / 2;
  pages.forEach((page, index) => {
    const x = left + index * (colW + gap);
    const top = y;
    const boxH = 46 + 50 + page.senses.length * 36 + 12;
    drawRoundRect(doc, x, top, colW, boxH, 8, index === 1 ? "#fffdf9" : COLORS.card, COLORS.cardLine);
    doc.rect(x, top, colW, 4).fillColor(index === 1 ? "#8a6a3b" : COLORS.forest).fill();
    const initial = pdfSafe(page.name).trim().charAt(0).toUpperCase() || "?";
    doc.circle(x + 20, top + 24, 12).fillColor(index === 1 ? "#8a6a3b" : COLORS.forest).fill();
    doc.fillColor(COLORS.paper).font("Times-Roman").fontSize(12);
    doc.text(initial, x + 8, top + 18, { width: 24, align: "center", lineBreak: false });
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(7);
    const who =
      lang === "af"
        ? index === 0
          ? "MAAT 1"
          : "MAAT 2"
        : index === 0
          ? "PARTNER 1"
          : "PARTNER 2";
    doc.text(who, x + 38, top + 14, { lineBreak: false });
    doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(12);
    doc.text(pdfSafe(page.name), x + 38, top + 24, { width: colW - 50 });

    let rowY = top + 46;
    drawRoundRect(doc, x + 10, rowY, colW - 20, 42, 5, COLORS.trail);
    doc.fillColor(COLORS.muted).font("Helvetica-Bold").fontSize(7);
    doc.text(pdfSafe(copy.trailLabel).toUpperCase(), x + 16, rowY + 4, { lineBreak: false });
    doc.fillColor(COLORS.forest).font("Times-Roman").fontSize(9);
    doc.text(pdfSafe(page.trail.name), x + 58, rowY + 3, { width: colW - 78, lineBreak: false });
    doc.fillColor("#3d4a40").font("Helvetica").fontSize(7.5);
    doc.text(pdfSafe(page.trail.meaning), x + 16, rowY + 16, { width: colW - 32, height: 22 });
    rowY += 50;

    page.senses.forEach((sense) => {
      doc
        .moveTo(x + 10, rowY)
        .lineTo(x + colW - 10, rowY)
        .strokeColor("#e7eee6")
        .lineWidth(0.6)
        .stroke();
      doc.fillColor(COLORS.forest).font("Helvetica").fontSize(9);
      doc.text(pdfSafe(sense.name), x + 12, rowY + 8, { width: colW - 90, lineBreak: false });
      const word = coupleScoreWord(sense, lang);
      drawPill(doc, word, x + colW - 12, rowY + 7, sense.tone);
      drawTrack(doc, x + 14, rowY + 24, colW - 28, sense.mark, sense.tone);
      rowY += 36;
    });
  });

  const footerY = PAGE.height - MARGIN.bottom - 12;
  doc.fillColor(COLORS.muted).font("Times-Italic").fontSize(8);
  doc.text(pdfSafe(copy.foot), left, footerY, { width: width * 0.7 });
  const email = practiceDetails().email;
  if (email) doc.text(pdfSafe(email), left, footerY, { width, align: "right" });
}

async function renderTherapistSummaryPdf(pages) {
  const list = Array.isArray(pages) ? pages.filter(Boolean) : [];
  if (!list.length) return Buffer.alloc(0);
  return collectPdf((doc) => {
    list.forEach((page, index) => {
      if (index) doc.addPage();
      drawTherapistPage(doc, page);
    });
  });
}

async function renderCoupleScoreSummaryPdf(records) {
  const pages = coupleScorePages(records);
  if (pages.length < 2) return Buffer.alloc(0);
  return collectPdf((doc) => {
    drawCouplePage(doc, pages);
  });
}

module.exports = {
  pdfSafe,
  renderTherapistSummaryPdf,
  renderCoupleScoreSummaryPdf,
};
