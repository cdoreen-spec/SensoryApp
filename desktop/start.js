#!/usr/bin/env node
/**
 * Start the desktop host and open it in the default browser.
 * Used when the packaged Electron window is not available.
 */
const { spawn } = require("child_process");
const { startDesktopServer, probePractice } = require("./server");

function openWindow(url) {
  const platform = process.platform;
  if (platform === "win32") {
    spawn("cmd", ["/c", "start", "", url], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  if (platform === "darwin") {
    spawn("open", [url], { detached: true, stdio: "ignore" }).unref();
    return;
  }
  spawn("xdg-open", [url], { detached: true, stdio: "ignore" }).unref();
}

startDesktopServer()
  .then(async (started) => {
    const status = await probePractice(started.practiceUrl);
    console.log(`Soulful Sensory OT desktop: ${started.url}`);
    if (status.ok) console.log(`Practice server connected: ${started.practiceUrl}`);
    else console.log(status.error);
    if (process.env.SSOT_DESKTOP_NO_OPEN !== "1") openWindow(started.url);
  })
  .catch((err) => {
    console.error(err.message || err);
    process.exit(1);
  });
