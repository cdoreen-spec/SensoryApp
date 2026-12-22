const { app, BrowserWindow, dialog, shell } = require("electron");
const path = require("path");
const { startDesktopServer, probePractice } = require("./server");

let mainWindow = null;
let desktopServer = null;

function iconPath(root) {
  return path.join(root, "assets", "icons", "icon-512.png");
}

async function createWindow() {
  const started = await startDesktopServer();
  desktopServer = started.server;
  const status = await probePractice(started.practiceUrl);

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 860,
    minWidth: 960,
    minHeight: 700,
    title: "Soulful Sensory OT",
    icon: iconPath(started.root),
    autoHideMenuBar: true,
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });

  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: "deny" };
  });

  await mainWindow.loadURL(started.url);

  if (!status.ok) {
    dialog.showMessageBox(mainWindow, {
      type: "warning",
      title: "Practice server not reachable",
      message: "The desktop app is open, but this network cannot reach the shared practice records.",
      detail: status.error,
    });
  }
}

app.whenReady().then(createWindow).catch((err) => {
  dialog.showErrorBox("Soulful Sensory OT", err.message || String(err));
  app.quit();
});

app.on("window-all-closed", () => {
  if (desktopServer) desktopServer.close();
  app.quit();
});
