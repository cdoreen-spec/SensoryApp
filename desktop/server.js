#!/usr/bin/env node
/**
 * Desktop host for Soulful Sensory OT.
 * Serves the app from this computer and forwards practice-server requests
 * to the live site, so therapists can open a window even when a hospital
 * browser blocks the website.
 */
const http = require("http");
const fs = require("fs");
const path = require("path");

const PRACTICE_FILE = path.join(__dirname, "practice.json");
const DEFAULT_PRACTICE_URL = "https://sensoryapp.streblainnovations.com";
const DEFAULT_PORT = 8788;
const PROXY_TIMEOUT_MS = 20000;

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
  ".pdf": "application/pdf",
  ".mp3": "audio/mpeg",
  ".mpeg": "audio/mpeg",
};

const BLOCKED_ROOTS = new Set([".env", ".git", "node_modules", "data", "server", "tests"]);

function readPracticeSettings() {
  let fileSettings = {};
  try {
    fileSettings = JSON.parse(fs.readFileSync(PRACTICE_FILE, "utf8"));
  } catch (_) {
    /* optional */
  }
  const practiceUrl = String(process.env.SSOT_PRACTICE_URL || fileSettings.practiceUrl || DEFAULT_PRACTICE_URL)
    .trim()
    .replace(/\/$/, "");
  const portValue = process.env.SSOT_DESKTOP_PORT || fileSettings.port || DEFAULT_PORT;
  const port = Number.isFinite(Number(portValue)) ? Number(portValue) : DEFAULT_PORT;
  return { practiceUrl, port };
}

function resolveAppRoot() {
  if (process.env.SSOT_APP_ROOT) return path.resolve(process.env.SSOT_APP_ROOT);
  const packaged = process.resourcesPath ? path.join(process.resourcesPath, "app") : "";
  if (packaged && fs.existsSync(path.join(packaged, "index.html"))) return packaged;
  return path.resolve(__dirname, "..");
}

function send(res, status, body, headers = {}) {
  const payload = typeof body === "string" || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    "Cache-Control": "no-store",
    ...headers,
  });
  res.end(payload);
}

function isBlocked(relativePath) {
  const parts = relativePath.split(path.sep).filter(Boolean);
  if (!parts.length) return false;
  if (parts[0].startsWith(".")) return true;
  if (BLOCKED_ROOTS.has(parts[0])) return true;
  if (parts[0] === "desktop" && (parts[1] === "node_modules" || parts[1] === "dist" || parts[1] === "out")) {
    return true;
  }
  return false;
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => chunks.push(chunk));
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function blockedNetworkMessage(practiceUrl) {
  return (
    "This computer cannot reach the practice server at " +
    practiceUrl +
    ". A hospital network such as Netcare may be blocking the website. " +
    "Ask IT to allow that address, or try a phone hotspot, then open the desktop app again."
  );
}

async function probePractice(practiceUrl) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  try {
    const response = await fetch(`${practiceUrl}/api/ssot`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ action: "health" }),
      signal: controller.signal,
    });
    const data = await response.json().catch(() => null);
    if (!response.ok || !data?.ok) {
      return { ok: false, error: blockedNetworkMessage(practiceUrl) };
    }
    return {
      ok: true,
      practiceUrl,
      publicOrigin: data.publicOrigin || practiceUrl,
      gmailConfigured: Boolean(data.gmailConfigured),
    };
  } catch (_) {
    return { ok: false, practiceUrl, error: blockedNetworkMessage(practiceUrl) };
  } finally {
    clearTimeout(timer);
  }
}

async function proxyToPractice(req, res, practiceUrl, pathname, search) {
  const target = `${practiceUrl}${pathname}${search || ""}`;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), PROXY_TIMEOUT_MS);
  try {
    const method = req.method || "GET";
    const headers = { Accept: req.headers.accept || "*/*" };
    let body;
    if (method !== "GET" && method !== "HEAD" && method !== "OPTIONS") {
      body = await readBody(req);
      headers["Content-Type"] = req.headers["content-type"] || "application/json";
    }
    const response = await fetch(target, {
      method,
      headers,
      body,
      signal: controller.signal,
    });
    const buffer = Buffer.from(await response.arrayBuffer());
    const outHeaders = {
      "Content-Type": response.headers.get("content-type") || "application/octet-stream",
    };
    const cacheControl = response.headers.get("cache-control");
    if (cacheControl) outHeaders["Cache-Control"] = cacheControl;
    res.writeHead(response.status, outHeaders);
    res.end(buffer);
  } catch (_) {
    send(
      res,
      503,
      { ok: false, error: blockedNetworkMessage(practiceUrl) },
      { "Content-Type": "application/json; charset=utf-8" }
    );
  } finally {
    clearTimeout(timer);
  }
}

function desktopConfigAppend(practiceUrl) {
  return (
    "\n;(() => {\n" +
    "  if (typeof APP_CONFIG === \"undefined\") return;\n" +
    "  APP_CONFIG.backendUrl = \"/api/ssot\";\n" +
    "  APP_CONFIG.desktopApp = true;\n" +
    "  if (!String(APP_CONFIG.publicAppUrl || \"\").trim()) {\n" +
    `    APP_CONFIG.publicAppUrl = ${JSON.stringify(practiceUrl)};\n` +
    "  }\n" +
    "})();\n"
  );
}

function injectDesktopShell(html) {
  const tags =
    '\n  <link rel="stylesheet" href="desktop/status.css" />\n' +
    '  <script src="desktop/status.js" defer></script>\n';
  if (html.includes("desktop/status.js")) return html;
  return html.replace("</body>", `${tags}</body>`);
}

function serveStatic(req, res, url, root, practiceUrl) {
  let relative = decodeURIComponent(url.pathname || "/");
  if (relative === "/" || relative === "/tour" || relative === "/tour/") relative = "/index.html";
  if (relative === "/snapshot" || relative === "/snapshot/") relative = "/snapshot/index.html";
  const filePath = path.resolve(root, `.${relative}`);
  if (!filePath.startsWith(root + path.sep) && filePath !== root) {
    send(res, 403, "Forbidden");
    return;
  }
  const relFromRoot = path.relative(root, filePath);
  if (isBlocked(relFromRoot)) {
    send(res, 404, "Not found");
    return;
  }
  fs.readFile(filePath, (err, data) => {
    if (err) {
      send(res, 404, "Not found");
      return;
    }
    const ext = path.extname(filePath).toLowerCase();
    let payload = data;
    if (relFromRoot === "index.html" || relFromRoot === path.join("snapshot", "index.html")) {
      payload = Buffer.from(injectDesktopShell(data.toString("utf8")), "utf8");
    } else if (relFromRoot === "config.js") {
      payload = Buffer.concat([data, Buffer.from(desktopConfigAppend(practiceUrl), "utf8")]);
    }
    send(res, 200, payload, { "Content-Type": MIME[ext] || "application/octet-stream" });
  });
}

function createDesktopServer(options = {}) {
  const settings = { ...readPracticeSettings(), ...options };
  const root = options.root || resolveAppRoot();
  const practiceUrl = String(settings.practiceUrl || DEFAULT_PRACTICE_URL).replace(/\/$/, "");
  const host = options.host || "127.0.0.1";
  const port = Number.isFinite(Number(settings.port)) ? Number(settings.port) : DEFAULT_PORT;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url || "/", `http://${host}:${port}`);
    try {
      if (url.pathname === "/api/desktop-status") {
        const status = await probePractice(practiceUrl);
        send(res, 200, status, { "Content-Type": "application/json; charset=utf-8" });
        return;
      }
      if (url.pathname === "/api/ssot" || url.pathname === "/.netlify/functions/ssot") {
        await proxyToPractice(req, res, practiceUrl, "/api/ssot", url.search);
        return;
      }
      if (url.pathname === "/api/tour-audio") {
        await proxyToPractice(req, res, practiceUrl, "/api/tour-audio", url.search);
        return;
      }
      if (req.method !== "GET" && req.method !== "HEAD") {
        send(res, 405, "Method not allowed");
        return;
      }
      serveStatic(req, res, url, root, practiceUrl);
    } catch (err) {
      send(res, 500, { ok: false, error: err.message || "Desktop server error" }, { "Content-Type": "application/json; charset=utf-8" });
    }
  });

  return { server, root, practiceUrl, host, port };
}

function startDesktopServer(options = {}) {
  const created = createDesktopServer(options);
  return new Promise((resolve, reject) => {
    created.server.once("error", reject);
    created.server.listen(created.port, created.host, () => {
      const address = created.server.address();
      const boundPort = address && typeof address === "object" ? address.port : created.port;
      resolve({
        ...created,
        port: boundPort,
        url: `http://${created.host}:${boundPort}`,
      });
    });
  });
}

module.exports = {
  createDesktopServer,
  startDesktopServer,
  probePractice,
  readPracticeSettings,
  resolveAppRoot,
  blockedNetworkMessage,
};

if (require.main === module) {
  startDesktopServer()
    .then(async (started) => {
      const status = await probePractice(started.practiceUrl);
      console.log(`Soulful Sensory OT desktop: ${started.url}`);
      console.log(status.ok ? `Practice server connected: ${started.practiceUrl}` : status.error);
    })
    .catch((err) => {
      console.error(err.message || err);
      process.exit(1);
    });
}
