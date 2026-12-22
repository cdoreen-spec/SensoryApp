# Soulful Sensory Screening Questionnaire

A custom web app for the Soulful Sensory OT screening questionnaire, with per-system scoring for sensory sensitive/avoiding, neutral, and seeking profiles.

## Why a web app instead of Google Forms?

Google Forms is excellent for simple data collection, but it cannot:

- Calculate and **display instant sensory profile results** to the person completing it
- Apply **different scoring weights** per question (some Yes answers indicate sensitivity, others indicate seeking)
- Match your **custom brand design** without significant limitations
- Provide a polished, guided multi-step experience with visual results

This web app solves all of those.

## Run locally

For the full app, including Gmail invites, use the practice server:

```bash
npm start
# Then visit http://127.0.0.1:8787
```

Copy `.env.example` to `.env` and add the Gmail App Password. Gmail sends the questionnaire link once — patients do not need to confirm anything before it works.

You can also open `index.html` or serve the folder with `python3 -m http.server 8080` to look at the screens, but patient emails need `npm start` or a Netlify host with `GMAIL_APP_PASSWORD` set.

## Desktop app for therapists

Hospital networks such as Netcare can block the website in the browser. The desktop app opens Soulful Sensory OT in its own window on each therapist’s computer and still uses the same shared patient records.

The live practice address is `https://sensoryapp.streblainnovations.com`. If that address is blocked, the desktop window still opens, but sign-in and the patient dashboard need the practice server. Ask hospital IT to allow that address, or use a phone hotspot.

### Use it on a Windows computer

1. Unzip `Soulful-Sensory-OT-Windows.zip`.
2. Open the folder and double-click **Soulful Sensory OT**.
3. Sign in with the same therapist email and password as the website.

Give the same zip to the other therapist. Both copies share one patient register.

To build the Windows zip from this folder:

```bash
cd desktop
npm install
npm run pack:win
```

The zip is written to `desktop/dist/`.

### Try it on this computer

```bash
npm run desktop
```

That starts the desktop host at `http://127.0.0.1:8788`.

## Scoring logic

Each yes/no question is tagged as:

- **Sensitive** — Yes suggests a lower threshold / avoiding pattern
- **Sensitive if no** — the question is worded as comfort, so No suggests a lower threshold
- **Seeking** — Yes suggests a higher threshold / seeking pattern
- **Neutral** — asked, but not used in the threshold (preference questions)

Within each sensory system the app compares the share of low-threshold questions endorsed with the share of high-threshold questions endorsed. A threshold is named only when that side is endorsed on at least half of its own questions and leads the other side by 20 percentage points. The overall reading weighs every sensory system equally, using the same rule. Raw question counts no longer decide the result.

| Profile | Meaning |
|---------|---------|
| **Sensory Sensitive / Avoiding** | More sensitive indicators — may need *less* stimulation |
| **Sensory Neutral** | Mixed pattern — moderate threshold |
| **Sensory Seeking** | More seeking indicators — may need *more* stimulation |

> Review question tags in `questions.js` with your clinical judgement and adjust as needed.

## Files

- `index.html` — Page shell
- `questions.js` — All questions from your Google Form
- `scoring.js` — Scoring engine
- `app.js` — UI and step flow
- `styles.css` — Soulful Sensory theme

## Next steps (optional)

- Host on Netlify, Vercel, or your website (required for patient email delivery)
- Add a PDF export of results
- Fine-tune scoring thresholds with your OT expertise

## Results email (every completed screening)

When someone finishes an **adult**, **teenager**, **parent**, or **couple** sensory screening (from the home pathway or an invite link), a short notice is emailed to `clinicianEmail` in `config.js` (default: `soulfulsensoryot@gmail.com`). Adult home, adult work, teen home, teen school, and teen home-and-school reports are included, as is the parent report in English or Afrikaans. The link in that email opens the full multi-page report and downloads it as a PDF you can print. For a couple, each partner link downloads that partner’s full report, and the combined couple report can be saved from the couple hub. The email also includes a one-page PDF summary and the full multi-page report as PDF attachments.

Emails go out from Gmail through the practice server. Set `GMAIL_APP_PASSWORD` in `.env` (local) or Netlify. Optional: set `deliveryProvider: "web3forms"` with an access key, or `"none"` to turn emails off.

## Hospital and private patients

Cayley is the only admin. She signs in with the same email and `ADMIN_PASSWORD` as before. In **Admin → Therapists** she adds each occupational therapist with their own email and password, and a number of questionnaire tokens. Each patient a therapist adds uses one token. The therapist sees how many tokens are left. Only the admin can add tokens, deactivate, remove, or reset those accounts.

Hospital patients are stored under a **client code** (for example MHF-0142) instead of a name. Adding a hospital patient creates a new code automatically, and that code is not reused. Private patients are still added by name. A phone number stays optional.

- **Private patients** are visible only to the admin.
- **Hospital patients** are visible to the therapist who created them, and to any therapist the admin ticks under **Choose therapists**.

A therapist can start the questionnaire on the facility device (**Start in session**). The screen shows only the questionnaire. **Hand the device back** locks it until a therapist signs in again. They can also email a link (the address is not saved unless **Keep this email on the record** is ticked), copy a link with a QR code, print a paper questionnaire, or type paper answers in afterwards.

Links expire after `LINK_EXPIRY_DAYS` (default 7) and again when the questionnaire is finished. The patient register shows which therapist allocated each questionnaire. **Admin → Activity** lists who created a patient, sent a link, or opened or downloaded a report. When a questionnaire is finished, the completion notice is emailed to `soulfulsensoryot@gmail.com` and to the therapist who allocated it.

After you pull this update on the server: copy any new lines from `.env.example` (email is unchanged if Gmail is already set; optional `LINK_EXPIRY_DAYS` and SMTP settings), then restart `node server/local-api.js`. Existing patients stay on the register as private patients, and Cayley’s sign-in stays the admin. No separate migration command is required.

## Therapist patient dashboard

Completed screenings are also saved in **this browser** so you can reopen and print reports later.

1. **Sign in** as admin (seeded from `config.js`) or as an approved therapist — you land on the **Patient dashboard**.
2. Or open **Therapist dashboard** on the home page / `?dashboard=1`, and sign in as admin or therapist.
3. Each row shows the patient name, assessment date, overall pattern, and sense-by-sense chips.
4. **View results** opens the full packet; **Download report** saves the full multi-page report as a PDF you can print.

Note: the patient register on the server is the clinical record. A completion notice is emailed with a printable one-page PDF summary and the full multi-page report PDF. Resume drafts in the browser are cleared when a screening is finished.

## Send to patients (clinician invites)

1. Sign in as a therapist or admin and add the patient on the dashboard.
2. Choose their questionnaire type and report visibility when you create the account.
3. Tap **Send email**. Gmail sends one invite from soulfulsensoryot@gmail.com with sign-in details and the working questionnaire link. The patient opens that link and starts — they do not have to click a separate confirmation first.
4. You can still copy the link or send it on WhatsApp if you need a backup.

## Google Forms alternative

If you prefer to stay on Google Forms, you would need **Google Apps Script** to calculate scores — and respondents still wouldn't see their profile instantly. The form design options would remain limited.
