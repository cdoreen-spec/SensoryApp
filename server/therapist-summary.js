/**
 * One-page therapist summary attached to a completed-report email.
 * Built from the saved answers with the same scoring functions as the report.
 * The full report is left unchanged.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const COPY = {
  en: {
    brand: "Soulful Sensory OT",
    kicker: "Sensory summary",
    systems: "Sensory systems",
    saturday: "Best Saturday",
    saturdayEmpty: "Not filled in.",
    closer: "A closer look",
    foot: "A picture of these answers, not a diagnosis.",
    yes: "Yes",
    no: "No",
    unanswered: "Not answered",
    scaleLow: "Low",
    scaleMid: "Medium",
    scaleHigh: "High",
    trailLabel: "Overall",
    trail: {
      observer: {
        name: "Sensory Observer",
        meaning: "Notices sensory input quickly. A busy day can feel like too much.",
      },
      adaptor: {
        name: "Sensory Adaptor",
        meaning: "Sits in the middle, and shifts between wanting more input and needing less.",
      },
      explorer: {
        name: "Sensory Explorer",
        meaning: "Handles a lot of sensory input, and often looks for more to feel switched on.",
      },
    },
    crowds: "Crowds",
    respondent: { adult: "Adult", teen: "Teen", parent: "Parent", couple: "Couple" },
    context: { work: "Work", home: "Home", school: "School", homeSchool: "Home & school" },
  },
  af: {
    brand: "Soulful Sensory OT",
    kicker: "Sintuigopsomming",
    systems: "Sintuigstelsels",
    saturday: "Beste Saterdag",
    saturdayEmpty: "Nie ingevul nie.",
    closer: "Nader bekyk",
    foot: "’n Prent van hierdie antwoorde, nie ’n diagnose nie.",
    yes: "Ja",
    no: "Nee",
    unanswered: "Nie beantwoord nie",
    scaleLow: "Laag",
    scaleMid: "Medium",
    scaleHigh: "Hoog",
    trailLabel: "Algeheel",
    trail: {
      observer: {
        name: "Sensoriese Waarnemer",
        meaning: "Merk sensoriese insette vinnig op. ’n Besige dag kan te veel voel.",
      },
      adaptor: {
        name: "Sensoriese Aanpasser",
        meaning: "Sit in die middel, en skuif tussen meer insette en minder.",
      },
      explorer: {
        name: "Sensoriese Verkenner",
        meaning: "Hanteer baie sensoriese insette, en soek dikwels meer om wakker te voel.",
      },
    },
    crowds: "Skares",
    respondent: { adult: "Volwassene", teen: "Tiener", parent: "Ouer", couple: "Egpaar" },
    context: { work: "Werk", home: "Huis", school: "Skool", homeSchool: "Huis en skool" },
  },
};

const GROUP_ORDER = ["loud", "physical-touch", "thrill", "crowd"];

let engine = null;

function sourceRoot() {
  const candidates = [
    __dirname,
    path.join(__dirname, ".."),
    path.join(__dirname, "..", ".."),
    process.cwd(),
  ];
  return (
    candidates.find(
      (dir) => fs.existsSync(path.join(dir, "scoring.js")) && fs.existsSync(path.join(dir, "questions.js"))
    ) || path.join(__dirname, "..")
  );
}

function loadEngine() {
  if (engine) return engine;
  const root = sourceRoot();
  const context = {};
  vm.createContext(context);
  vm.runInContext(fs.readFileSync(path.join(root, "questions.js"), "utf8"), context);
  vm.runInContext(fs.readFileSync(path.join(root, "scoring.js"), "utf8"), context);
  engine = context;
  return engine;
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function clip(value, max) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  return text.length > max ? text.slice(0, max).trim() : text;
}

function languageOf(record) {
  return record?.language === "af" ? "af" : "en";
}

function copyFor(language) {
  return COPY[language] || COPY.en;
}

function cleanAnswers(raw) {
  const answers = {};
  if (!raw || typeof raw !== "object") return answers;
  for (const [domain, list] of Object.entries(raw)) {
    if (!/^[a-zA-Z]+$/.test(domain) || !Array.isArray(list)) continue;
    answers[domain] = list.slice(0, 40).map((value) => {
      if (value === true) return true;
      if (value === false) return false;
      return null;
    });
  }
  return answers;
}

function personName(record) {
  const summary = record?.summary || {};
  const demo = record?.demographics || {};
  return clip(summary.patientName || demo.name || summary.completerName || "Patient", 160) || "Patient";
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

function markerFor(profile) {
  if (profile === "sensitive") return 14;
  if (profile === "seeking") return 86;
  return 50;
}

function senseKey(id) {
  if (id === "smellTaste") return "smell";
  if (id === "auditory" || id === "tactile" || id === "movement" || id === "visual" || id === "everyday") {
    return id;
  }
  return "everyday";
}

function answerWord(value, copy) {
  if (value === true) return copy.yes;
  if (value === false) return copy.no;
  return copy.unanswered;
}

function cardTitle(facet, group, copy) {
  if (facet.id === "crowd") return copy.crowds;
  if (facet.id === "loud" || facet.id === "thrill") return group.title;
  return facet.title || group.title;
}

function pageFromRecord(record) {
  if (!record || typeof record !== "object") return null;
  const answers = cleanAnswers(record.answers);
  if (!Object.keys(answers).length) return null;
  const scoring = loadEngine();
  const language = languageOf(record);
  const copy = copyFor(language);
  const respondent = ["adult", "teen", "parent", "couple"].includes(record.respondent)
    ? record.respondent
    : "adult";
  const domains = scoring.getSensoryDomains(language, respondent);
  const scores = scoring.scoreAllDomains(answers, domains, language, respondent);
  const overall = scoring.scoreOverall(scores, language, respondent);
  const trailId = overall.profile === "sensitive" ? "observer" : overall.profile === "seeking" ? "explorer" : "adaptor";
  const trailCopy = copy.trail[trailId];
  const labels = scoring.getProfileLabels(language, respondent);
  const findings = scoring.getSpecificSensoryFindings(answers, language, respondent);
  const senses = Array.from(scores).map((score) => {
    const meta = labels[score.profile] || labels.neutral;
    const reading = scoring.getThresholdReading(score.id, score.profile, {
      language,
      respondent,
    });
    return {
      name: score.shortTitle || score.title || score.id,
      threshold: meta.thresholdLabel || "",
      lean: clip(reading?.implication || "", 280),
      mark: markerFor(score.profile),
      tone: score.profile === "seeking" ? "high" : score.profile === "sensitive" ? "low" : "medium",
      sense: senseKey(score.id),
    };
  });
  const facets = [];
  for (const group of findings.groups || []) {
    for (const facet of group.facets || []) {
      facets.push({ group, facet });
    }
  }
  facets.sort((a, b) => GROUP_ORDER.indexOf(a.facet.id) - GROUP_ORDER.indexOf(b.facet.id));
  const groups = facets.map(({ group, facet }) => ({
    key: facet.id,
    title: cardTitle(facet, group, copy),
    line: clip(facet.headline || "", 240),
    score: clip(facet.score || "", 80),
    items: Array.from(facet.items || []).map((item) => ({
      q: clip(item.label || "", 240),
      a: answerWord(item.value, copy),
      tone: item.value === true ? "yes" : item.value === false ? "no" : "open",
    })),
  }));
  const context = copy.context[record.lifeContext] || "";
  const pathway = [copy.respondent[respondent] || "", context].filter(Boolean).join(" · ");
  return {
    name: personName(record),
    pathway,
    date: formatDate(record.completedAt),
    saturday: clip(record.idealSaturday, 4000),
    senses,
    trail: { id: trailId, name: trailCopy.name, meaning: trailCopy.meaning },
    groups,
    language,
  };
}

function buildSummaryPages(records) {
  return (Array.isArray(records) ? records : [])
    .map((record) => {
      try {
        return pageFromRecord(record);
      } catch (err) {
        console.error("Therapist summary page skipped:", err.message);
        return null;
      }
    })
    .filter(Boolean);
}

function answerRow(item) {
  const tone = item.tone === "yes" || item.tone === "no" || item.tone === "open" ? item.tone : "open";
  return `<div class="qa"><span>${escapeHtml(item.q)}</span><strong class="ans ans--${tone}">${escapeHtml(item.a)}</strong></div>`;
}

function senseCard(sense) {
  const mark = Math.max(0, Math.min(100, Number(sense.mark) || 50));
  const tone = sense.tone === "low" || sense.tone === "high" ? sense.tone : "medium";
  const key = sense.sense || "everyday";
  return `<article class="sense sense--${key} tone-${tone}">
    <header><h3>${escapeHtml(sense.name)}</h3><b class="pill">${escapeHtml(sense.threshold)}</b></header>
    <div class="track" aria-hidden="true"><i style="left:${mark}%"></i></div>
    <p>${escapeHtml(sense.lean)}</p>
  </article>`;
}

const artUris = new Map();

function artFile(name) {
  const candidates = [
    path.join(__dirname, "summary-art", name),
    path.join(__dirname, "server", "summary-art", name),
    path.join(sourceRoot(), "server", "summary-art", name),
    path.join(process.cwd(), "server", "summary-art", name),
  ];
  return candidates.find((file) => fs.existsSync(file)) || "";
}

function artSrc(name) {
  if (artUris.has(name)) return artUris.get(name);
  const file = artFile(name);
  const mime = String(name).toLowerCase().endsWith(".png") ? "image/png" : "image/jpeg";
  const uri = file ? `data:${mime};base64,${fs.readFileSync(file).toString("base64")}` : "";
  artUris.set(name, uri);
  return uri;
}

let practiceCache = null;

function practiceDetails() {
  if (practiceCache) return practiceCache;
  const context = {};
  vm.createContext(context);
  try {
    vm.runInContext(
      `${fs.readFileSync(path.join(sourceRoot(), "config.js"), "utf8")}\nglobalThis.APP_CONFIG = APP_CONFIG;`,
      context
    );
  } catch (_) {
    /* practice details stay blank if config cannot be read */
  }
  const cfg = context.APP_CONFIG || {};
  practiceCache = {
    name: String(cfg.practiceName || "Soulful Sensory OT"),
    person: String(cfg.adminName || cfg.informationOfficer || ""),
    email: String(cfg.clinicianEmail || cfg.adminEmail || ""),
    phone: String(cfg.adminPhone || ""),
    place: String(cfg.practiceAddress || ""),
  };
  return practiceCache;
}

function letterheadHtml() {
  const practice = practiceDetails();
  const logo = artSrc("logo.png");
  const logoHtml = logo
    ? `<img class="logo" src="${logo}" alt="${escapeHtml(practice.name)}" />`
    : "";
  const who = [practice.person, practice.place].filter(Boolean).join(" · ");
  const contact = [practice.email, practice.phone].filter(Boolean).join(" · ");
  return `<header class="letterhead">
    ${logoHtml}
    <div class="practice">
      <p class="practice-name">${escapeHtml(practice.name)}</p>
      ${who ? `<p class="practice-line">${escapeHtml(who)}</p>` : ""}
      ${contact ? `<p class="practice-line">${escapeHtml(contact)}</p>` : ""}
    </div>
  </header>`;
}

function groupGlyph(key) {
  const paths = {
    loud: `<path d="M4 10v4h3.2L12 18V6L7.2 10H4z"/><path d="M15.2 9.1a3.4 3.4 0 010 5.8M17.4 7a6 6 0 010 10"/>`,
    "physical-touch": `<path d="M9 11.2V7.2a1.3 1.3 0 012.6 0v4M11.6 10.4V6.2a1.3 1.3 0 012.6 0V12M14.2 10.8V7.6a1.3 1.3 0 012.6 0v5.6c0 2.8-1.8 4.8-4.6 4.8-2.2 0-3.6-1.1-4.2-2.8L6.6 12.6a1.2 1.2 0 012.1-1.2L9 13"/>`,
    thrill: `<circle cx="14.2" cy="5.2" r="1.5"/><path d="M13.2 8l-2.4 3.4 2.2.5-1.3 4.4M14.4 8.2l2.6 2.8M10.6 11.2L8 12.6"/>`,
    crowd: `<circle cx="8.2" cy="8" r="1.6"/><circle cx="15.4" cy="8.4" r="1.4"/><path d="M4.6 16.6c.4-2.3 1.9-3.5 3.6-3.5s3.1 1.2 3.5 3.5M12.2 16.8c.4-1.9 1.6-2.9 3-2.9s2.5 1 2.9 2.9"/>`,
  };
  const draw = paths[key] || paths.loud;
  return `<span class="glyph" aria-hidden="true"><svg viewBox="0 0 24 24">${draw}</svg></span>`;
}

function groupCard(group) {
  const tone =
    group.key === "physical-touch"
      ? "touch"
      : group.key === "thrill"
        ? "move"
        : group.key === "crowd"
          ? "people"
          : "sound";
  const line = group.line ? `<p class="line">${escapeHtml(group.line)}</p>` : "";
  return `<section class="group group--${tone}">
    <div class="group-top">${groupGlyph(group.key)}<div><h3>${escapeHtml(group.title)}</h3>${line}</div></div>
    <div class="answers">${group.items.map(answerRow).join("")}</div>
  </section>`;
}

function ornament(kind) {
  const stroke = "#7b9e87";
  const ink = "#365b46";
  const drawings = {
    leaves: `<svg viewBox="0 0 640 32" xmlns="http://www.w3.org/2000/svg">
      <path d="M6 18 H248" fill="none" stroke="${stroke}" stroke-width="1"/>
      <path d="M392 18 H634" fill="none" stroke="${stroke}" stroke-width="1"/>
      <path d="M286 26 C278 14 280 6 288 3 C294 8 292 16 286 26Z" fill="none" stroke="${ink}" stroke-width="1.1"/>
      <path d="M288 8 V24" fill="none" stroke="${ink}" stroke-width="0.6"/>
      <path d="M354 26 C362 14 360 6 352 3 C346 8 348 16 354 26Z" fill="none" stroke="${ink}" stroke-width="1.1"/>
      <path d="M352 8 V24" fill="none" stroke="${ink}" stroke-width="0.6"/>
    </svg>`,
    mountains: `<svg viewBox="0 0 640 30" xmlns="http://www.w3.org/2000/svg">
      <path d="M4 22h68l26-11 20 6 46-15 30 14 26-9 32 15h70l28-10 22 7 20-13 32 15h44" fill="none" stroke="${stroke}" stroke-width="1.15" stroke-linecap="round" stroke-linejoin="round"/>
      <path d="M94 22l28-14 16 8 28-13 30 14M316 22l20-14 20 11 15-9 20 12" fill="none" stroke="${ink}" stroke-width="1.25" stroke-linecap="round" stroke-linejoin="round"/>
    </svg>`,
    flower: `<svg viewBox="0 0 640 36" xmlns="http://www.w3.org/2000/svg">
      <path d="M6 20 H268" fill="none" stroke="${stroke}" stroke-width="1"/>
      <path d="M372 20 H634" fill="none" stroke="${stroke}" stroke-width="1"/>
      <g fill="none" stroke="${ink}" stroke-width="1.05" stroke-linecap="round" stroke-linejoin="round">
        <path d="M320 20 C314 10 316 4 320 2 C324 4 326 10 320 20"/>
        <path d="M320 20 C330 14 340 12 346 16 C338 18 328 19 320 20"/>
        <path d="M320 20 C330 26 336 34 330 36 C324 30 320 26 320 20"/>
        <path d="M320 20 C310 26 302 34 308 36 C314 30 318 26 320 20"/>
        <path d="M320 20 C310 14 300 12 294 16 C302 18 312 19 320 20"/>
      </g>
      <circle cx="320" cy="20" r="1.5" fill="${ink}"/>
    </svg>`,
  };
  const svg = drawings[kind];
  if (!svg) return "";
  return `<div class="ornament ornament--${kind}" aria-hidden="true">${svg}</div>`;
}

function sheetHtml(page) {
  const copy = copyFor(page.language);
  const meta = [page.pathway, page.date].filter(Boolean).join(" · ");
  const saturday = page.saturday
    ? `<blockquote>${escapeHtml(page.saturday)}</blockquote>`
    : `<p class="empty">${escapeHtml(copy.saturdayEmpty)}</p>`;
  return `<article class="sheet">
    ${letterheadHtml()}
    <header class="top">
      <div>
        <h1>${escapeHtml(page.name)}</h1>
        <p class="meta">${escapeHtml(meta)}</p>
      </div>
      <p class="kicker">${escapeHtml(copy.kicker)}</p>
    </header>
    ${ornament("leaves")}
    <section class="block">
      <div class="block__head">
        <h2>${escapeHtml(copy.systems)}</h2>
        <p class="legend"><i class="swatch swatch--low"></i>${escapeHtml(copy.scaleLow)}<i class="swatch swatch--medium"></i>${escapeHtml(copy.scaleMid)}<i class="swatch swatch--high"></i>${escapeHtml(copy.scaleHigh)}</p>
      </div>
      <div class="senses">${page.senses.map(senseCard).join("")}</div>
      <p class="trail trail--${page.trail.id}"><em>${escapeHtml(copy.trailLabel)}</em><b>${escapeHtml(page.trail.name)}</b><span>${escapeHtml(page.trail.meaning)}</span></p>
    </section>
    ${ornament("mountains")}
    <section class="block saturday">
      <h2>${escapeHtml(copy.saturday)}</h2>
      ${saturday}
    </section>
    <section class="block closer">
      <div class="closer-head"><h2>${escapeHtml(copy.closer)}</h2></div>
      <div class="groups">${page.groups.map((group) => groupCard(group)).join("")}</div>
    </section>
    <footer class="foot">
      <p>${escapeHtml(copy.foot)}</p>
      ${practiceDetails().email ? `<p>${escapeHtml(practiceDetails().email)}</p>` : ""}
    </footer>
  </article>`;
}

function renderTherapistSummaryHtml(pages) {
  const list = Array.isArray(pages) ? pages.filter(Boolean) : [];
  if (!list.length) return "";
  const lang = list[0].language === "af" ? "af" : "en";
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(list.map((page) => page.name).join(" · "))} — ${escapeHtml(copyFor(lang).kicker)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&family=Source+Sans+3:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; }
    body {
      background: #e4ece3;
      color: #2a332c;
      font-family: "Source Sans 3", "Segoe UI", Helvetica, Arial, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .sheet {
      width: 210mm;
      height: 297mm;
      margin: 0 auto;
      padding: 8mm 11mm 7mm;
      background: #fffcf8;
      border-top: 6px solid #244b38;
      overflow: hidden;
      page-break-after: avoid;
      break-after: avoid;
    }
    .letterhead {
      display: flex;
      align-items: center;
      gap: 10px;
      padding-bottom: 7px;
      margin-bottom: 7px;
      border-bottom: 1px solid #d7e0d4;
    }
    .logo {
      width: 16mm;
      height: 16mm;
      object-fit: cover;
      border-radius: 2px;
      flex: none;
    }
    .practice-name {
      margin: 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 15px;
      line-height: 1.2;
      color: #244b38;
    }
    .practice-line { margin: 1px 0 0; color: #5c675e; font-size: 11px; line-height: 1.35; }
    .top {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      padding-bottom: 2px;
    }
    h1 {
      margin: 2px 0 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 22px;
      font-weight: 400;
      line-height: 1.15;
      color: #244b38;
    }
    .meta { margin: 5px 0 0; color: #5c675e; font-size: 13px; }
    .kicker {
      margin: 4px 0 0;
      padding: 6px 11px;
      border: 1px solid #c9d7c8;
      border-radius: 999px;
      color: #365b46;
      background: #f3f7f2;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.08em;
      text-transform: uppercase;
      white-space: nowrap;
    }
    .block { margin-top: 6px; }
    .ornament { margin: 5px 0 0; line-height: 0; }
    .ornament svg { display: block; width: 100%; height: 8mm; }
    .ornament--flower svg { height: 9mm; }
    .block__head { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; }
    h2 {
      margin: 0 0 8px;
      color: #365b46;
      font-size: 11px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
    }
    .legend {
      display: flex;
      align-items: center;
      gap: 5px;
      margin: 0 0 8px;
      color: #5c675e;
      font-size: 11px;
      font-weight: 600;
    }
    .swatch { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
    .swatch--low { background: #3f6a52; margin-left: 8px; }
    .swatch--medium { background: #3d5f84; margin-left: 8px; }
    .swatch--high { background: #8a4a42; margin-left: 8px; }
    .legend .swatch:first-child { margin-left: 0; }
    .senses, .groups { display: grid; gap: 6px 8px; }
    .senses { grid-template-columns: 1fr 1fr; }
    .trail {
      display: flex;
      align-items: baseline;
      gap: 10px;
      margin: 8px 0 0;
      padding: 6px 10px;
      background: #f6f3ec;
      border-radius: 8px;
      border-left: 3px solid #7b9e72;
    }
    .trail--observer { border-left-color: #6d8f9e; }
    .trail--explorer { border-left-color: #c4a36a; }
    .trail em {
      flex: none;
      font-style: normal;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.12em;
      text-transform: uppercase;
      color: #5c675e;
    }
    .trail b {
      flex: none;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 13px;
      font-weight: 400;
      color: #244b38;
    }
    .trail span {
      color: #3d4a40;
      font-size: 12px;
      line-height: 1.35;
    }
    .groups { grid-template-columns: 1fr 1fr; gap: 22px 26px; }
    .sense, .group { break-inside: avoid; }
    .sense {
      padding: 5px 8px 6px;
      background: #fff;
      border: 1px solid #e1e8df;
      border-top: 3px solid #6a9e8f;
      border-radius: 10px;
    }
    .sense--tactile { border-top-color: #7b9e72; }
    .sense--movement { border-top-color: #8faf7a; }
    .sense--visual { border-top-color: #6d9494; }
    .sense--smell { border-top-color: #a8926a; }
    .sense--everyday { border-top-color: #5f8269; }
    .sense header, .group header, .qa { display: flex; justify-content: space-between; gap: 8px; align-items: flex-start; }
    .sense h3, .group h3 {
      margin: 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 13px;
      font-weight: 400;
      line-height: 1.25;
      color: #244b38;
    }
    .pill {
      flex: none;
      padding: 2px 7px;
      border-radius: 999px;
      font-family: "Source Sans 3", "Segoe UI", Helvetica, Arial, sans-serif;
      font-size: 10px;
      font-weight: 700;
      letter-spacing: 0.06em;
      text-transform: uppercase;
    }
    .tone-low .pill { color: #3f6a52; background: #e5f0e8; }
    .tone-medium .pill { color: #3d5f84; background: #e6eef6; }
    .tone-high .pill { color: #8a4a42; background: #f6ebe8; }
    .track { position: relative; height: 3px; margin: 5px 2px 4px; border-radius: 999px; background: linear-gradient(90deg, #c5d9cb, #d5e0ea 50%, #edd9d4); }
    .track i {
      position: absolute;
      top: -3px;
      width: 10px;
      height: 10px;
      margin-left: -5px;
      border: 2px solid #fff;
      border-radius: 50%;
      background: #244b38;
      box-shadow: 0 0 0 1px #244b38;
    }
    .tone-low .track i { background: #3f6a52; box-shadow: 0 0 0 1px #3f6a52; }
    .tone-medium .track i { background: #3d5f84; box-shadow: 0 0 0 1px #3d5f84; }
    .tone-high .track i { background: #8a4a42; box-shadow: 0 0 0 1px #8a4a42; }
    .sense p { margin: 0; font-size: 11px; line-height: 1.32; color: #3d4941; }
    .saturday {
      padding: 8px 12px 9px;
      background: #f4f7f2;
      border-radius: 10px;
    }
    .saturday h2 { margin-bottom: 6px; }
    .saturday blockquote {
      margin: 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 13.5px;
      font-style: italic;
      font-weight: 400;
      line-height: 1.4;
      color: #244b38;
    }
    .closer {
      margin-top: 8px;
      padding: 9px 8px 8px;
      background:
        linear-gradient(180deg, rgba(255, 252, 248, 0.2), rgba(255, 252, 248, 0.2)),
        #f3f6f1;
      border-radius: 12px;
    }
    .closer-head { display: flex; align-items: center; gap: 10px; margin: 0 2px 8px; }
    .closer-head h2 { margin: 0; }
    .closer-head::after { content: ""; flex: 1; height: 1px; background: #d5ddd0; }
    .group {
      padding: 8px 10px 7px;
      background: #fff;
      border: 1px solid #e3ebe2;
      border-top: 3px solid #6a9e8f;
      border-radius: 8px;
    }
    .group--touch { border-top-color: #7b9e72; }
    .group--move { border-top-color: #c4a36a; }
    .group--people { border-top-color: #6d8f9e; }
    .group-top { display: flex; gap: 8px; align-items: flex-start; }
    .glyph {
      flex: none;
      display: grid;
      place-items: center;
      width: 22px;
      height: 22px;
      margin-top: 1px;
      border-radius: 6px;
      background: #e7f1ea;
      color: #365b46;
    }
    .group--touch .glyph { background: #eaf3e6; color: #3f6a52; }
    .group--move .glyph { background: #f6f0e4; color: #8a6a3b; }
    .group--people .glyph { background: #e7eef2; color: #3d5f72; }
    .glyph svg {
      width: 14px;
      height: 14px;
      display: block;
      fill: none;
      stroke: currentColor;
      stroke-width: 1.5;
      stroke-linecap: round;
      stroke-linejoin: round;
    }
    .group h3 {
      margin: 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 13px;
      font-weight: 400;
      line-height: 1.2;
      color: #244b38;
    }
    .line {
      margin: 2px 0 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 12px;
      font-style: italic;
      line-height: 1.35;
      color: #365b46;
    }
    .answers { margin-top: 6px; }
    .qa {
      margin: 0;
      padding: 3px 0;
      align-items: center;
      border-top: 1px solid #eef2ec;
    }
    .qa span { flex: 1; font-size: 11px; line-height: 1.3; color: #3d4941; }
    .ans {
      flex: none;
      min-width: 28px;
      margin-left: 8px;
      padding: 1px 6px;
      border-radius: 999px;
      font-size: 9px;
      font-weight: 700;
      letter-spacing: 0.05em;
      text-align: center;
      text-transform: uppercase;
    }
    .ans--yes { color: #244b38; background: #e5f0e8; }
    .ans--no { color: #8a4a42; background: #f6eee9; }
    .ans--open { color: #5c675e; background: #eef1ee; }
    .empty { margin: 0; font-size: 12px; line-height: 1.4; color: #5c675e; }
    .foot {
      display: flex;
      justify-content: space-between;
      gap: 16px;
      margin: 8px 2px 0;
      font-family: "Libre Baskerville", Georgia, "Times New Roman", serif;
      font-size: 11px;
      font-style: italic;
      line-height: 1.4;
      color: #5c675e;
    }
    .foot p { margin: 0; }
    @media screen {
      body { padding: 28px 16px 48px; }
      .sheet {
        box-shadow: 0 18px 50px rgba(36, 75, 56, 0.14);
      }
    }
    @media screen and (max-width: 760px) {
      .sheet { width: auto; height: auto; overflow: visible; padding: 22px 16px 18px; }
      .groups { grid-template-columns: 1fr; }
      .block__head { display: block; }
      h1 { font-size: 24px; }
    }
    @media print {
      html, body { width: 210mm; height: 297mm; margin: 0; padding: 0; background: #fff; overflow: hidden; }
      .sheet {
        box-shadow: none;
        width: 210mm;
        height: 297mm;
        margin: 0;
        overflow: hidden;
      }
    }
  </style>
</head>
<body>
${list.map(sheetHtml).join("\n")}
</body>
</html>`;
}

function summaryFilename(pages) {
  const slug = pages
    .map((page) => page.name)
    .filter(Boolean)
    .slice(0, 2)
    .join("-and-")
    .replace(/[^\w]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return `${slug || "patient"}-therapist-summary.pdf`;
}

async function therapistSummaryAttachment(records) {
  const pages = buildSummaryPages(records);
  if (!pages.length) return null;
  const { renderTherapistSummaryPdf } = require("./therapist-summary-pdf");
  const content = await renderTherapistSummaryPdf(pages);
  if (!content.length) return null;
  return {
    filename: summaryFilename(pages),
    content,
    contentType: "application/pdf",
  };
}

function coupleScoreWord(sense, language) {
  if (sense?.tone === "low") return language === "af" ? "Sensitief" : "Sensitive";
  if (sense?.tone === "high") return language === "af" ? "Soekend" : "Seeking";
  return language === "af" ? "Neutraal" : "Neutral";
}

function coupleScorePages(records) {
  const couple = (Array.isArray(records) ? records : []).filter(
    (record) => record && record.respondent === "couple" && record.answers
  );
  couple.sort((a, b) => {
    const order = { a: 0, b: 1 };
    return (order[a.couplePartner] ?? 2) - (order[b.couplePartner] ?? 2);
  });
  if (couple.length < 2) return [];
  return buildSummaryPages(couple.slice(0, 2));
}

function coupleSenseRow(sense, language) {
  const mark = Math.max(0, Math.min(100, Number(sense.mark) || 50));
  const tone = sense.tone === "low" || sense.tone === "high" ? sense.tone : "medium";
  const key = sense.sense || "everyday";
  return `<li class="sense sense--${key} tone-${tone}">
    <div class="sense-top"><span>${escapeHtml(sense.name)}</span><b class="score score--${tone}">${escapeHtml(
      coupleScoreWord(sense, language)
    )}</b></div>
    <div class="track" aria-hidden="true"><i style="left:${mark}%"></i></div>
  </li>`;
}

function couplePartnerCard(page, index, language, copy) {
  const side = index === 0 ? "a" : "b";
  const who = language === "af" ? `Vennoot ${index + 1}` : `Partner ${index + 1}`;
  const initial = escapeHtml(String(page.name || "").trim().charAt(0) || "•");
  const rows = page.senses.map((sense) => coupleSenseRow(sense, language)).join("");
  return `<section class="partner partner--${side}">
    <div class="who">
      <span class="monogram" aria-hidden="true">${initial}</span>
      <div>
        <p class="role">${escapeHtml(who)}</p>
        <h2>${escapeHtml(page.name)}</h2>
      </div>
    </div>
    <p class="trail trail--${escapeHtml(page.trail.id)}">
      <em>${escapeHtml(copy.trailLabel)}</em>
      <b>${escapeHtml(page.trail.name)}</b>
      <span>${escapeHtml(page.trail.meaning)}</span>
    </p>
    <ul>${rows}</ul>
  </section>`;
}

function renderCoupleScoreSummaryHtml(records) {
  const pages = coupleScorePages(records);
  if (pages.length < 2) return "";
  const lang = pages[0].language === "af" ? "af" : "en";
  const copy = copyFor(lang);
  const title = pages.map((page) => page.name).join(" & ");
  const low = coupleScoreWord({ tone: "low" }, lang);
  const mid = coupleScoreWord({ tone: "medium" }, lang);
  const high = coupleScoreWord({ tone: "high" }, lang);
  const columns = pages.map((page, index) => couplePartnerCard(page, index, lang, copy)).join("");
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)} — ${escapeHtml(copy.kicker)}</title>
  <link rel="preconnect" href="https://fonts.googleapis.com" />
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin />
  <link href="https://fonts.googleapis.com/css2?family=Libre+Baskerville:ital,wght@0,400;0,700;1,400&family=Source+Sans+3:wght@400;600;700&display=swap" rel="stylesheet" />
  <style>
    @page { size: A4 portrait; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; }
    body {
      background: #e4ece3;
      color: #2a332c;
      font-family: "Source Sans 3", "Segoe UI", Helvetica, Arial, sans-serif;
      -webkit-print-color-adjust: exact;
      print-color-adjust: exact;
    }
    .a4 { width: 210mm; height: 297mm; margin: 0 auto; overflow: hidden; }
    .sheet {
      display: flex;
      flex-direction: column;
      width: 210mm;
      height: 297mm;
      margin: 0 auto;
      padding: 9mm 11mm 8mm;
      background:
        radial-gradient(circle at 100% 0%, rgba(123, 158, 135, 0.16), transparent 28%),
        #fffcf8;
      border-top: 6px solid #244b38;
      overflow: hidden;
      page-break-after: avoid;
      break-after: avoid-page;
    }
    .letterhead { display: flex; align-items: center; gap: 10px; padding-bottom: 8px; margin-bottom: 8px; border-bottom: 1px solid #d7e0d4; }
    .logo { width: 16mm; height: 16mm; object-fit: cover; border-radius: 2px; flex: none; }
    .practice-name { margin: 0; font-family: "Libre Baskerville", Georgia, "Times New Roman", serif; font-size: 15px; line-height: 1.2; color: #244b38; }
    .practice-line { margin: 1px 0 0; color: #5c675e; font-size: 11px; line-height: 1.35; }
    .top { display: flex; justify-content: space-between; align-items: flex-end; gap: 16px; }
    h1 { margin: 0; font-family: "Libre Baskerville", Georgia, "Times New Roman", serif; font-size: 24px; font-weight: 400; line-height: 1.15; color: #244b38; }
    .meta { margin: 5px 0 0; color: #5c675e; font-size: 13px; }
    .kicker { margin: 0; padding: 6px 11px; border: 1px solid #c9d7c8; border-radius: 999px; color: #365b46; background: #f3f7f2; font-size: 11px; font-weight: 700; letter-spacing: 0.08em; text-transform: uppercase; white-space: nowrap; }
    .ornament { margin: 2px 0 0; line-height: 0; }
    .ornament svg { display: block; width: 100%; height: 6.5mm; }
    .legend { display: flex; align-items: center; gap: 6px; margin: 4px 0 0; color: #5c675e; font-size: 11px; font-weight: 600; }
    .swatch { width: 8px; height: 8px; border-radius: 50%; display: inline-block; }
    .swatch--low { background: #3f6a52; }
    .swatch--medium { background: #3d5f84; margin-left: 8px; }
    .swatch--high { background: #8a4a42; margin-left: 8px; }
    .partners { display: grid; grid-template-columns: 1fr 1fr; gap: 14px; margin-top: 10px; align-items: start; }
    .partner { padding: 12px 14px 6px; background: #fff; border: 1px solid #e1e8df; border-top: 4px solid #244b38; border-radius: 12px; }
    .partner--b { border-top-color: #8a6a3b; background: #fffdf9; }
    .who { display: flex; align-items: center; gap: 10px; }
    .monogram { flex: none; display: grid; place-items: center; width: 34px; height: 34px; border-radius: 50%; background: #244b38; color: #fffcf8; font-family: "Libre Baskerville", Georgia, serif; font-size: 16px; }
    .partner--b .monogram { background: #8a6a3b; }
    .role { margin: 0; color: #6b756c; font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; }
    .partner h2 { margin: 1px 0 0; font-family: "Libre Baskerville", Georgia, "Times New Roman", serif; font-size: 17px; font-weight: 400; line-height: 1.2; color: #244b38; }
    .trail { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 8px; margin: 8px 0 2px; padding: 6px 8px; background: #f6f3ec; border-radius: 8px; border-left: 3px solid #7b9e72; }
    .trail--observer { border-left-color: #6d8f9e; background: #f3f6f8; }
    .trail--explorer { border-left-color: #c4a36a; background: #f8f4ec; }
    .trail em { flex: none; font-style: normal; font-size: 10px; font-weight: 700; letter-spacing: 0.12em; text-transform: uppercase; color: #5c675e; }
    .trail b { flex: none; font-family: "Libre Baskerville", Georgia, serif; font-size: 13px; font-weight: 400; color: #244b38; }
    .trail span { flex-basis: 100%; color: #3d4a40; font-size: 12px; line-height: 1.35; }
    ul { list-style: none; margin: 8px 0 0; padding: 0; }
    .sense { padding: 7px 0 8px; border-top: 1px solid #e7eee6; }
    .sense-top { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .sense-top span { font-size: 13px; color: #244b38; }
    .sense-top span::before { content: ""; display: inline-block; width: 7px; height: 7px; margin-right: 7px; border-radius: 50%; background: #6a9e8f; vertical-align: 1px; }
    .sense--tactile .sense-top span::before { background: #7b9e72; }
    .sense--movement .sense-top span::before { background: #8faf7a; }
    .sense--visual .sense-top span::before { background: #6d9494; }
    .sense--smell .sense-top span::before { background: #a8926a; }
    .sense--everyday .sense-top span::before { background: #5f8269; }
    .score { flex: none; min-width: 76px; text-align: center; padding: 2px 8px; border-radius: 999px; font-size: 10px; font-weight: 700; letter-spacing: 0.05em; text-transform: uppercase; }
    .score--low { color: #3f6a52; background: #e5f0e8; }
    .score--medium { color: #3d5f84; background: #e7eef6; }
    .score--high { color: #8a4a42; background: #f6eee9; }
    .track { position: relative; height: 3px; margin: 4px 2px 0; border-radius: 999px; background: linear-gradient(90deg, #c5d9cb, #d5e0ea 50%, #edd9d4); }
    .track i { position: absolute; top: -3px; width: 9px; height: 9px; margin-left: -5px; border: 2px solid #fff; border-radius: 50%; background: #3d5f84; box-shadow: 0 0 0 1px #3d5f84; }
    .tone-low .track i { background: #3f6a52; box-shadow: 0 0 0 1px #3f6a52; }
    .tone-high .track i { background: #8a4a42; box-shadow: 0 0 0 1px #8a4a42; }
    .closing { margin-top: 14px; }
    .foot { display: flex; justify-content: space-between; gap: 16px; margin: 0 2px; font-family: "Libre Baskerville", Georgia, serif; font-size: 11px; font-style: italic; line-height: 1.4; color: #5c675e; }
    .foot p { margin: 0; }
    @media screen {
      html, body { height: 100%; }
      body { display: flex; align-items: flex-start; justify-content: center; padding: 12px; overflow: hidden; }
      .sheet { box-shadow: 0 18px 50px rgba(36, 75, 56, 0.14); }
    }
    @media print {
      html, body { width: 210mm; height: 297mm; margin: 0; padding: 0; overflow: hidden; background: #fff; display: block; }
      .a4 { width: 210mm; height: 297mm; margin: 0; overflow: hidden; }
      .sheet { zoom: 1; box-shadow: none; width: 210mm; height: 297mm; overflow: hidden; }
    }
  </style>
</head>
<body>
  <div class="a4">
  <article class="sheet">
    ${letterheadHtml()}
    <header class="top">
      <div>
        <h1>${escapeHtml(title)}</h1>
        <p class="meta">${escapeHtml(copy.respondent.couple)} · ${escapeHtml(copy.systems)}</p>
      </div>
      <p class="kicker">${escapeHtml(copy.kicker)}</p>
    </header>
    ${ornament("flower")}
    <p class="legend"><i class="swatch swatch--low"></i>${escapeHtml(low)}<i class="swatch swatch--medium"></i>${escapeHtml(mid)}<i class="swatch swatch--high"></i>${escapeHtml(high)}</p>
    <div class="partners">${columns}</div>
    <div class="closing">
      ${ornament("leaves")}
      <footer class="foot">
        <p>${escapeHtml(copy.foot)}</p>
        ${practiceDetails().email ? `<p>${escapeHtml(practiceDetails().email)}</p>` : ""}
      </footer>
    </div>
  </article>
  </div>
  <script>
    (function () {
      var frame = document.querySelector(".a4");
      var sheet = document.querySelector(".sheet");
      function fit() {
        if (window.matchMedia("print").matches) {
          sheet.style.zoom = "1";
          frame.style.width = "";
          frame.style.height = "";
          return;
        }
        sheet.style.zoom = "1";
        var naturalW = sheet.offsetWidth;
        var naturalH = sheet.offsetHeight;
        var scale = Math.min(1, (window.innerWidth - 28) / naturalW, (window.innerHeight - 28) / naturalH);
        if (!isFinite(scale) || scale <= 0) scale = 1;
        sheet.style.zoom = String(scale);
        frame.style.width = Math.ceil(naturalW * scale) + "px";
        frame.style.height = Math.ceil(naturalH * scale) + "px";
      }
      window.addEventListener("resize", fit);
      window.addEventListener("beforeprint", function () {
        sheet.style.zoom = "1";
        frame.style.width = "";
        frame.style.height = "";
      });
      window.addEventListener("afterprint", fit);
      if (document.fonts && document.fonts.ready) document.fonts.ready.then(fit);
      fit();
    })();
  </script>
</body>
</html>`;
}

async function coupleScoreSummaryAttachment(records) {
  const pages = coupleScorePages(records);
  if (pages.length < 2) return null;
  const { renderCoupleScoreSummaryPdf } = require("./therapist-summary-pdf");
  const content = await renderCoupleScoreSummaryPdf(records);
  if (!content.length) return null;
  const slug = pages
    .map((page) => page.name)
    .join("-and-")
    .replace(/[^\w]+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  return {
    filename: `${slug || "couple"}-sensory-scores.pdf`,
    content,
    contentType: "application/pdf",
  };
}

module.exports = {
  artFile,
  buildSummaryPages,
  copyFor,
  coupleScorePages,
  coupleScoreWord,
  loadEngine,
  practiceDetails,
  renderTherapistSummaryHtml,
  renderCoupleScoreSummaryHtml,
  therapistSummaryAttachment,
  coupleScoreSummaryAttachment,
};
