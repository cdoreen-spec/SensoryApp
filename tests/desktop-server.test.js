const { describe, it, before, after } = require("node:test");
const assert = require("node:assert/strict");
const { startDesktopServer } = require("../desktop/server");

describe("desktop server", () => {
  let started;

  before(async () => {
    started = await startDesktopServer({
      port: 0,
      practiceUrl: "https://sensoryapp.streblainnovations.com",
    });
  });

  after(async () => {
    if (started?.server) {
      await new Promise((resolve) => started.server.close(resolve));
    }
  });

  it("serves the app shell with the desktop status bar", async () => {
    const response = await fetch(`${started.url}/`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Soulful Sensory OT/);
    assert.match(html, /desktop\/status\.js/);
  });

  it("points the desktop copy at the local practice proxy", async () => {
    const response = await fetch(`${started.url}/config.js`);
    const text = await response.text();
    assert.equal(response.status, 200);
    assert.match(text, /APP_CONFIG\.backendUrl = "\/api\/ssot"/);
    assert.match(text, /APP_CONFIG\.desktopApp = true/);
    assert.match(text, /https:\/\/sensoryapp\.streblainnovations\.com/);
  });

  it("does not serve private server files", async () => {
    const response = await fetch(`${started.url}/server/ssot-api.js`);
    assert.equal(response.status, 404);
  });

  it("reports whether the live practice server is reachable", async () => {
    const response = await fetch(`${started.url}/api/desktop-status`);
    const data = await response.json();
    assert.equal(response.status, 200);
    assert.equal(typeof data.ok, "boolean");
    if (data.ok) assert.equal(data.practiceUrl, "https://sensoryapp.streblainnovations.com");
    else assert.match(String(data.error || ""), /practice server/i);
  });
});
