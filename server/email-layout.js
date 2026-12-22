/**
 * Branded HTML email layout for Soulful Sensory OT.
 * Images are attached inline (cid:) so they display without a public URL.
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.join(__dirname, "..");
const ASSET_DIR = path.join(ROOT, "assets", "email");

const COLORS = {
  sage: "#769488",
  forest: "#244b38",
  cream: "#f7f4ec",
  paper: "#fffcf6",
  ink: "#2a332c",
  muted: "#5c675e",
  line: "#d5ddd0",
  button: "#365b46",
};

const FONTS = {
  serif: "Georgia, 'Palatino Linotype', Palatino, 'Times New Roman', Times, serif",
  sans: "'Segoe UI', Helvetica, Arial, sans-serif",
};

function assetPath(name) {
  return path.join(ASSET_DIR, name);
}

function fileIfExists(name) {
  const filePath = assetPath(name);
  return fs.existsSync(filePath) ? filePath : "";
}

function emailAttachments() {
  const files = [
    { filename: "brand.png", path: fileIfExists("brand.png"), cid: "ssot-brand" },
    { filename: "hero.jpg", path: fileIfExists("hero.jpg"), cid: "ssot-hero" },
  ];
  return files.filter((file) => file.path);
}

function escapeHtml(value) {
  return String(value || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function firstName(name) {
  return String(name || "there").trim().split(/\s+/)[0] || "there";
}

function textWithLinks(value) {
  const escaped = escapeHtml(value).replace(/\n/g, "<br>");
  return escaped.replace(/https?:\/\/[^\s<]+/g, (url) => {
    const trimmed = url.replace(/[),.;]+$/, "");
    const tail = url.slice(trimmed.length);
    return `<a href="${trimmed}" style="color:${COLORS.button};word-break:break-all;">${trimmed}</a>${tail}`;
  });
}

function paragraphHtml(text) {
  return String(text || "")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map(
      (block) =>
        `<p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">${escapeHtml(
          block
        ).replace(/\n/g, "<br>")}</p>`
    )
    .join("");
}

function headingHtml(text) {
  if (!text) return "";
  return `<p style="margin:0 0 10px;font-family:${FONTS.sans};font-size:16px;line-height:1.3;font-weight:700;color:${COLORS.forest};">${escapeHtml(
    text
  )}</p>`;
}

function parseSections(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value;
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value);
      return Array.isArray(parsed) ? parsed : [];
    } catch (_) {
      return [];
    }
  }
  return [];
}

function sectionRow(label, value) {
  if (value == null || value === "") return "";
  return `
    <tr>
      <td style="padding:8px 0;border-bottom:1px solid ${COLORS.line};font-family:${FONTS.sans};font-size:13px;color:${COLORS.muted};width:42%;">${escapeHtml(
        label
      )}</td>
      <td style="padding:8px 0;border-bottom:1px solid ${COLORS.line};font-family:${FONTS.serif};font-size:16px;color:${COLORS.forest};">${escapeHtml(
        value
      )}</td>
    </tr>`;
}

function sectionHtml(section) {
  if (!section || !section.heading) return "";
  const rows = Array.isArray(section.rows) ? section.rows : [];
  const rowHtml = rows
    .map((row) => {
      const label = Array.isArray(row) ? row[0] : row?.label;
      const value = Array.isArray(row) ? row[1] : row?.value;
      return sectionRow(label, value);
    })
    .join("");
  const text = section.text
    ? `<p style="margin:${rowHtml ? "12px 0 0" : "0"};font-family:${FONTS.serif};font-size:18px;line-height:1.4;color:${COLORS.forest};">${textWithLinks(
        section.text
      )}</p>`
    : "";
  if (!rowHtml && !text) return "";
  return `
    <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 16px;background:${COLORS.cream};border:1px solid ${COLORS.line};border-radius:14px;">
      <tr>
        <td style="padding:16px 20px;">
          ${headingHtml(section.heading)}
          ${
            rowHtml
              ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0">${rowHtml}</table>`
              : ""
          }
          ${text}
        </td>
      </tr>
    </table>`;
}

function detailRow(label, value) {
  if (!value) return "";
  return `
    <tr>
      <td style="padding:10px 0;border-bottom:1px solid ${COLORS.line};font-family:${FONTS.sans};font-size:12px;letter-spacing:0.08em;text-transform:uppercase;color:${COLORS.muted};width:38%;">${escapeHtml(
        label
      )}</td>
      <td style="padding:10px 0;border-bottom:1px solid ${COLORS.line};font-family:${FONTS.serif};font-size:16px;color:${COLORS.forest};">${escapeHtml(
        value
      )}</td>
    </tr>`;
}

function ctaButton(url, label) {
  if (!url) return "";
  const safeUrl = escapeHtml(url);
  return `
    <table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 22px;">
      <tr>
        <td align="center" bgcolor="${COLORS.button}" style="border-radius:28px;background:${COLORS.button};">
          <a href="${safeUrl}" style="display:inline-block;padding:14px 28px;font-family:${FONTS.sans};font-size:15px;font-weight:600;letter-spacing:0.02em;color:#ffffff;text-decoration:none;">${escapeHtml(
            label
          )}</a>
        </td>
      </tr>
    </table>`;
}

function inviteCopy(options) {
  const name = firstName(options.name);
  const questionnaire = String(options.questionnaireType || "").trim();
  return {
    eyebrow: "Questionnaire",
    title: questionnaire || "Your sensory questionnaire",
    hero: questionnaire
      ? `Please complete this questionnaire: ${questionnaire}`
      : "Please complete your assigned questionnaire",
    bodyHtml: `
      <p style="margin:0 0 16px;font-family:${FONTS.serif};font-size:22px;line-height:1.35;color:${COLORS.forest};">Dear ${escapeHtml(
        name
      )},</p>
      <p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        ${
          options.partnerUrlA && options.partnerUrlB
            ? "An account has been created at <strong>Soulful Sensory OT</strong> so each partner can complete a sensory questionnaire."
            : "An account has been created for you at <strong>Soulful Sensory OT</strong> so you can complete a sensory questionnaire."
        }
      </p>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        ${
          options.partnerUrlA && options.partnerUrlB
            ? "Each partner opens their own button below, then signs in with the username and password in this message. Type the username in the Email field."
            : "Open the button below, then sign in with the username and password in this message. Type the username in the Email field. This password was created only for you. It will not work for anyone else, so please do not share it."
        }
      </p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;background:${COLORS.cream};border:1px solid ${COLORS.line};border-radius:14px;">
        <tr>
          <td style="padding:18px 22px;">
            ${headingHtml(questionnaire || "Your questionnaire")}
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              ${detailRow("Questionnaire", questionnaire)}
              ${detailRow("Username", options.email)}
              ${detailRow("Password", options.password)}
              ${detailRow("Expires", options.expiresAt || "14 days from today")}
            </table>
          </td>
        </tr>
      </table>
      ${
        options.partnerUrlA && options.partnerUrlB
          ? `            <p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
              Each partner opens their own link and signs in with the username and password above. Type the username in the Email field. When both have finished, the combined report is built.
            </p>
            ${ctaButton(options.partnerUrlA, "Partner 1 — open questionnaire")}
            <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">If the button does not work, copy Partner 1’s link:</p>
            <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(options.partnerUrlA)}</p>
            ${ctaButton(options.partnerUrlB, "Partner 2 — open questionnaire")}
            <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">If the button does not work, copy Partner 2’s link:</p>
            <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(options.partnerUrlB)}</p>`
          : `${ctaButton(options.inviteUrl, "Sign in to the questionnaire")}
      <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        If the button does not work, copy this link into your browser:
      </p>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(
        options.inviteUrl || ""
      )}</p>`
      }
      <p style="margin:0;font-family:${FONTS.sans};font-size:16px;line-height:1.6;color:${COLORS.forest};">Kind regards,<br>Cayley Alberts<br>Occupational Therapist<br>Soulful Sensory OT</p>
    `,
  };
}

function resetCopy(options) {
  return {
    eyebrow: "Account",
    title: "Reset your password",
    hero: "Password reset request",
    bodyHtml: `
      <p style="margin:0 0 16px;font-family:${FONTS.serif};font-size:22px;line-height:1.35;color:${COLORS.forest};">Dear ${escapeHtml(
        firstName(options.name)
      )},</p>
      <p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        We received a request to reset the password for this Soulful Sensory OT therapist account.
      </p>
      ${ctaButton(options.resetUrl || options.inviteUrl, "Set a new password")}
      <p style="margin:0;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        This link expires in 24 hours. If you did not request a reset, you can ignore this email.
      </p>
    `,
  };
}

function reportLinkBlock(url) {
  const reportUrl = String(url || "").trim();
  if (!reportUrl) return "";
  return `
      ${ctaButton(reportUrl, "Download this report")}
      <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        If the button does not work, copy this link into your browser:
      </p>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(
        reportUrl
      )}</p>`;
}

function reportCopy(options) {
  const sections = parseSections(options.sections);
  const intro =
    options.intro ||
    "A sensory questionnaire has been completed. Use the link below to download the full multi-page report as a PDF you can print.";
  const sectionsMarkup = sections.map(sectionHtml).join("");
  const fallback = !sectionsMarkup && options.message ? paragraphHtml(options.message) : "";
  return {
    eyebrow: "Questionnaire complete",
    title: options.subject || "Completed sensory questionnaire",
    hero: "A questionnaire has been completed",
    bodyHtml: `
      ${headingHtml("Questionnaire complete")}
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">${escapeHtml(
        intro
      )}</p>
      ${
        options.summaryAttached
          ? `<p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">A one-page PDF summary is attached, with the sensory cards, Best Saturday, and the separate yes and no answers.</p>`
          : ""
      }
      ${
        options.fullReportAttached
          ? `<p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">The full multi-page sensory report is also attached as a PDF. The link below downloads that full report so you can print it.</p>`
          : options.summaryAttached
            ? `<p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">Download the PDF to view or print it.</p>`
            : ""
      }
      ${reportLinkBlock(options.reportUrl)}
      ${sectionsMarkup}
      ${fallback}
    `,
  };
}

function noticeCopy(options) {
  return {
    eyebrow: "Practice notice",
    title: options.subject || "Soulful Sensory OT",
    hero: "",
    bodyHtml: paragraphHtml(options.message),
  };
}

function signInCopy(options) {
  const url = options.resetUrl || options.inviteUrl || "";
  return {
    eyebrow: "Therapist account",
    title: "Sign in to Soulful Sensory OT",
    hero: "Your sign-in link",
    bodyHtml: `
      <p style="margin:0 0 16px;font-family:${FONTS.serif};font-size:22px;line-height:1.35;color:${COLORS.forest};">Dear ${escapeHtml(
        firstName(options.name)
      )},</p>
      <p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        Use the button below to sign in to your Soulful Sensory OT therapist account. You do not need a password.
      </p>
      ${ctaButton(url, "Sign in")}
      <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        If the button does not work, copy this link into your browser:
      </p>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(
        url
      )}</p>
      <p style="margin:0;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        This link works once and expires in 24 hours. If you did not ask for it, you can ignore this email.
      </p>
    `,
  };
}

function questionnaireLinkText(options) {
  const expires = options.expiresAt
    ? `The link expires on ${options.expiresAt}. It stops working once the questionnaire is finished.`
    : "The link stops working once the questionnaire is finished.";
  const username = String(options.email || "").trim();
  const password = String(options.password || "");
  const usernameIsCode = Boolean(username) && !username.includes("@");
  const lines = ["Hello,", ""];
  if (password) {
    lines.push(
      "Your occupational therapist at Soulful Sensory OT has invited you to complete a questionnaire at home.",
      "",
      usernameIsCode
        ? "Open the link below, then sign in with this username and password. The username is the client code. Type it in the Username field."
        : "Open the link below, then sign in with this username and password. Type the username in the Email field.",
      `Username: ${username}`,
      `Password: ${password}`,
      ""
    );
  } else {
    lines.push(
      "Your occupational therapist at Soulful Sensory OT has invited you to complete a questionnaire when you have a quiet moment.",
      ""
    );
  }
  lines.push(options.inviteUrl || "", "", expires, "", "Kind regards,", "Soulful Sensory OT");
  return lines.join("\n");
}

function questionnaireLinkCopy(options) {
  const expires = options.expiresAt ? `The link expires on ${options.expiresAt}. ` : "";
  const username = String(options.email || "").trim();
  const password = String(options.password || "");
  const usernameIsCode = Boolean(username) && !username.includes("@");
  const credentials = password
    ? `
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        Open the button below, then sign in with this username and password so you can complete the questionnaire at home. ${
          usernameIsCode
            ? "The username is the client code. Type it in the Username field."
            : "Type the username in the Email field."
        }
      </p>
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="margin:0 0 22px;background:${COLORS.cream};border:1px solid ${COLORS.line};border-radius:14px;">
        <tr>
          <td style="padding:18px 22px;">
            ${headingHtml("Your sign-in")}
            <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
              ${detailRow("Username", username)}
              ${detailRow("Password", password)}
              ${detailRow("Expires", options.expiresAt)}
            </table>
          </td>
        </tr>
      </table>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        ${escapeHtml(expires)}The link stops working once the questionnaire is finished.
      </p>`
    : `
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        ${escapeHtml(expires)}It stops working once the questionnaire is finished. There is nothing else you need to enter before you begin.
      </p>`;
  return {
    eyebrow: "Questionnaire",
    title: "Your questionnaire",
    hero: password ? "Your questionnaire is ready to complete at home" : "A questionnaire is ready when you are",
    bodyHtml: `
      <p style="margin:0 0 16px;font-family:${FONTS.serif};font-size:22px;line-height:1.35;color:${COLORS.forest};">Hello,</p>
      <p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        Your occupational therapist at <strong>Soulful Sensory OT</strong> has invited you to complete a questionnaire${
          password ? " at home" : " when you have a quiet moment"
        }.
      </p>
      ${credentials}
      ${ctaButton(options.inviteUrl, "Open the questionnaire")}
      <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        If the button does not work, copy this link into your browser:
      </p>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(
        options.inviteUrl || ""
      )}</p>
      <p style="margin:0;font-family:${FONTS.sans};font-size:16px;line-height:1.6;color:${COLORS.forest};">Kind regards,<br>Soulful Sensory OT</p>
    `,
  };
}

function snapshotInviteCopy(options) {
  return {
    eyebrow: "Snapshot",
    title: "A short snapshot for you",
    hero: "A two-minute snapshot is ready when you are",
    bodyHtml: `
      <p style="margin:0 0 16px;font-family:${FONTS.serif};font-size:22px;line-height:1.35;color:${COLORS.forest};">Hello,</p>
      <p style="margin:0 0 16px;font-family:${FONTS.sans};font-size:16px;line-height:1.65;color:${COLORS.ink};">
        Your occupational therapist at <strong>Soulful Sensory OT</strong> has invited you to take a short snapshot. It takes about two minutes, and nothing you enter is stored.
      </p>
      ${ctaButton(options.inviteUrl, "Open the snapshot")}
      <p style="margin:0 0 8px;font-family:${FONTS.sans};font-size:14px;line-height:1.6;color:${COLORS.muted};">
        If the button does not work, copy this link into your browser:
      </p>
      <p style="margin:0 0 18px;font-family:${FONTS.sans};font-size:13px;line-height:1.5;color:${COLORS.button};word-break:break-all;">${escapeHtml(
        options.inviteUrl || ""
      )}</p>
      <p style="margin:0;font-family:${FONTS.sans};font-size:16px;line-height:1.6;color:${COLORS.forest};">Kind regards,<br>Soulful Sensory OT</p>
    `,
  };
}

function contentFor(options) {
  const kind = String(options.kind || "").toLowerCase();
  if (kind === "snapshot-invite") return snapshotInviteCopy(options);
  if (kind === "questionnaire-link") return questionnaireLinkCopy(options);
  if (kind === "invite") return inviteCopy(options);
  if (kind === "password-reset") return resetCopy(options);
  if (kind === "sign-in-link") return signInCopy(options);
  if (kind === "report") return reportCopy(options);
  return noticeCopy(options);
}

function buildEmailHtml(options, { publicImages } = {}) {
  const content = contentFor(options);
  const src = {
    brand: publicImages ? "/assets/email/brand.png" : "cid:ssot-brand",
    hero: publicImages ? "/assets/email/hero.jpg?v=path-crop2" : "cid:ssot-hero",
  };
  const title = content.title || "Soulful Sensory OT";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(title)}</title>
</head>
<body style="margin:0;padding:0;background:#ffffff;">
  <div style="display:none;max-height:0;overflow:hidden;opacity:0;">${escapeHtml(
    content.hero || title
  )}</div>
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#ffffff;">
    <tr>
      <td align="center" style="padding:28px 12px 40px;">
        <table role="presentation" width="600" cellpadding="0" cellspacing="0" style="width:600px;max-width:600px;background:${COLORS.paper};border-radius:18px;overflow:hidden;box-shadow:0 18px 50px rgba(36,75,56,0.18);">
          <tr>
            <td align="center" bgcolor="${COLORS.paper}" style="padding:28px 24px 18px;background:${COLORS.paper};">
              <img src="${src.brand}" width="168" alt="Soulful Sensory OT" style="display:block;width:168px;max-width:70%;height:auto;border:0;" />
            </td>
          </tr>
          <tr>
            <td style="font-size:0;line-height:0;background:${COLORS.forest};">
              <img src="${src.hero}" width="600" alt="" style="display:block;width:100%;max-width:600px;height:300px;object-fit:cover;object-position:center 32%;border:0;" />
            </td>
          </tr>
          <tr>
            <td style="padding:28px 34px 12px;background:${COLORS.paper};">
              ${content.bodyHtml}
            </td>
          </tr>
          <tr>
            <td style="padding:8px 34px 28px;background:${COLORS.paper};">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0">
                <tr>
                  <td style="border-top:1px solid ${COLORS.line};padding-top:18px;">
                    <p style="margin:0 0 6px;font-family:${FONTS.serif};font-size:15px;color:${COLORS.forest};">Soulful Sensory OT</p>
                    <p style="margin:0;font-family:${FONTS.sans};font-size:13px;line-height:1.6;color:${COLORS.muted};">
                      Cayley Alberts · 068 901 4209<br>
                      soulfulsensoryot@gmail.com<br>
                      This screening does not constitute a diagnosis. Results are for guidance only.
                    </p>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

module.exports = {
  buildEmailHtml,
  emailAttachments,
  questionnaireLinkText,
  COLORS,
};
