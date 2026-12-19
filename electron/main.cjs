const { app, BrowserWindow, WebContentsView, View, dialog, ipcMain, shell, clipboard, safeStorage, net, session } = require("electron");
const { getWindowShellOptions } = require("./window-shell.cjs");
const path = require("path");
const fs = require("fs");
const { spawn, execFileSync } = require("child_process");
const { createCloudAccountController } = require("./cloud-account.cjs");
const { attachCloudRelayTicketIpc, attachCloudHostGrantIpc,
  attachCloudSessionStateIpc, projectCloudSessionState } = require("./cloud-relay-ticket-ipc.cjs");
const { createDesktopBrowserHost, attachDesktopBrowserIpc } = require("./browser-host.cjs");
const { attachWorkspaceFileIpc } = require("./workspace-files.cjs");
const { attachBrowserObservationIpc } = require("./browser-observation-ipc.cjs");

let mainWindow;
let backendProcess;
let cloudRelayTicketBridge = null;
let cloudHostGrantBridge = null;
let cloudSessionStateBridge = null;
let desktopBrowserHost = null;
let desktopBrowserIpc = null;
let browserObservationBridge = null;
// Until the encrypted Cloud Session restore has settled, the controller's
// default view is not proof of sign-out. Keep Direct closed during restore.
let cloudSessionRestoreSettled = false;
let devBackendLaunch = null;
let devBackendWatcher = null;

let cloudAccount;
let cloudCallbackRegistered = false;
const queuedCloudCallbacks = [];
const hasSingleInstanceLock = app.requestSingleInstanceLock();
if (!hasSingleInstanceLock) app.quit();

// DSK-018: only the native Cloud lifecycle is authority for Desktop Direct
// availability. Restored/unknown states must never be reported as signed-out.
function currentCloudSessionState() {
  if (!cloudSessionRestoreSettled || !cloudAccount) return "unknown";
  return projectCloudSessionState(cloudAccount.status());
}

function receiveCloudCallback(url) {
  if (typeof url !== "string" || !url.startsWith("mira-desktop://oauth/callback?")) return;
  if (cloudAccount) void cloudAccount.handleCallback(url);
  else if (queuedCloudCallbacks.length < 4) queuedCloudCallbacks.push(url);
}
app.on("open-url", (event, url) => {
  event.preventDefault();
  receiveCloudCallback(url);
});
app.on("second-instance", (_event, args) => {
  const candidate = args.find((arg) => arg.startsWith("mira-desktop://oauth/callback?"));
  if (candidate) receiveCloudCallback(candidate);
  if (mainWindow) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});

function cloudIpcAuth(event) {
  if (!mainWindow || event.sender !== mainWindow.webContents) {
    throw new Error("Cloud Account IPC is only available to Mira's main window");
  }
}
ipcMain.handle("cloud-account:status", (event) => {
  cloudIpcAuth(event);
  return cloudAccount?.status() ?? { status: "checking", account: null, hostId: null, scopes: [], message: "", expiresAt: null, permissionsConfigured: false };
});
// This bearer already belongs to the local renderer session; Native checks
// it against the local Backend instead of trusting a renderer-claimed user ID.
async function verifyCloudLocalOwner(token) {
  if (typeof token !== "string" || token.length < 20 ||
      token.length > 4096 || token.startsWith("mira_device_")) {
    throw new Error("请先登录 Mira 本地账户，再关联云账号");
  }
  let response;
  try {
    response = await net.fetch(getBackendUrl() + "/me", {
      method: "GET",
      headers: { authorization: "Bearer " + token, accept: "application/json" },
      signal: AbortSignal.timeout(8000),
    });
  } catch {
    throw new Error("本地 Mira 身份校验暂不可用，请检查桌面 Backend");
  }
  if (!response.ok) throw new Error("本地 Mira 登录状态已失效，请重新登录");
  const body = await response.json().catch(() => null);
  const user = body?.success === true ? body.data?.user : null;
  if (!Number.isSafeInteger(user?.id) || user.id <= 0 ||
      typeof user.username !== "string" ||
      (user.role !== "admin" && user.role !== "user")) {
    throw new Error("本地 Mira 用户身份无效，拒绝关联云账号");
  }
  return user.id;
}

async function fetchBrowserSettings(token, proxy) {
  if (typeof token !== "string" || token.length < 20 || token.length > 4096) {
    throw new Error("Mira local login required");
  }
  const response = await net.fetch(getBackendUrl() + "/account/browser-settings", {
    ...(proxy === undefined ? {} : { method: "PUT", body: JSON.stringify(proxy) }),
    headers: { authorization: "Bearer " + token, accept: "application/json", "content-type": "application/json" },
    redirect: "error",
    signal: AbortSignal.timeout(8000),
  });
  if (!response.ok) throw new Error("请重新登录 Mira 以启用浏览器会话 / Sign in to Mira again to enable Browser");
  const body = await response.json();
  const id = body?.success === true ? body.data?.profileId : null;
  if (typeof id !== "string" || !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error("Invalid local browser profile identity");
  }
  return { profileId: id, proxy: body.data.proxy };
}

ipcMain.handle("cloud-account:login", async (event, scopes, localAccessToken, reenroll) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  if (!cloudCallbackRegistered) {
    throw new Error("当前桌面构建无法接收 Mira Cloud OAuth 回调；请使用已安装并注册协议的 Electron 版本。");
  }
  const localOwnerUserId = await verifyCloudLocalOwner(localAccessToken);
  if (reenroll === true) {
    if (!cloudAccount.status().canReenroll) throw new Error("当前设备无法重新登记");
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: "question",
      title: "重新登记此设备",
      message: "要使用新的设备身份登录 Mira Cloud 吗？",
      detail: "你需要在系统浏览器重新授权。旧设备的会话和手机访问授权仍处于撤销状态。",
      buttons: ["取消", "重新登记"],
      defaultId: 0,
      cancelId: 0,
    });
    if (response !== 1) return cloudAccount.status();
    cloudIpcAuth(event);
    return cloudAccount.begin(scopes, await verifyCloudLocalOwner(localAccessToken), true);
  }
  return cloudAccount.begin(scopes, localOwnerUserId);
});
ipcMain.handle("cloud-account:read-host-policy", async (event, localAccessToken) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  const localOwnerUserId = await verifyCloudLocalOwner(localAccessToken);
  return cloudAccount.readHostPolicy(localOwnerUserId);
});
ipcMain.handle("cloud-account:update-host-policy", async (event, scopes, expectedRevision,
  localAccessToken) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  const localOwnerUserId = await verifyCloudLocalOwner(localAccessToken);
  return cloudAccount.updateHostPolicy(scopes, localOwnerUserId, expectedRevision,
    async (addedScopes) => {
      cloudIpcAuth(event);
      const { response } = await dialog.showMessageBox(mainWindow, {
        type: "warning",
        title: "确认扩大手机访问权限",
        message: "确认扩大本机 Host 对同账号手机的访问上限吗？",
        detail: "新增权限：" + addedScopes.join("、") +
          "\n已登录和未来登录的同账号手机可能获得上述能力，单设备限制仍然有效。",
        buttons: ["取消", "确认扩大权限"],
        defaultId: 0,
        cancelId: 0,
        noLink: true,
      });
      return response === 1;
    });
});
ipcMain.handle("cloud-account:cancel-login", (event) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  return cloudAccount.cancelAuthorization();
});
ipcMain.handle("cloud-account:retry-host", (event) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  return cloudAccount.retryHostSetup();
});
ipcMain.handle("cloud-account:reset-credentials", (event) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  return cloudAccount.resetLocalCredentials();
});
ipcMain.handle("cloud-account:logout", (event) => {
  cloudIpcAuth(event);
  if (!cloudAccount) throw new Error("Cloud Account not initialized");
  return cloudAccount.signOut();
});

const BACKEND_START_TIMEOUT_MS = 15000;
const DEV_BACKEND_START_TIMEOUT_MS = 60000;
const BACKEND_START_POLL_INTERVAL_MS = 300;

const isDev = !app.isPackaged;

function configureDevChromiumPaths() {
  if (!isDev || !hasSingleInstanceLock) return;

  // The single-instance lock is scoped to userData. Keep dev Chromium
  // session data durable under that same owner; only transient cache stays
  // process-local. A PID-scoped sessionData path defeats persistent Browser
  // partitions and Workbench localStorage across real app restarts.
  const devSessionRoot = path.join(app.getPath("userData"), "chromium-dev-session");
  const devCacheRoot = path.join(app.getPath("temp"), `uichat-mira-electron-${process.pid}`, "cache");
  fs.mkdirSync(devSessionRoot, { recursive: true });
  fs.mkdirSync(devCacheRoot, { recursive: true });
  app.setPath("cache", devCacheRoot);
  app.setPath("sessionData", devSessionRoot);
}

configureDevChromiumPaths();
const runtimeConfig = loadRuntimeConfig();

function loadRuntimeConfig() {
  const candidates = [
    path.join(__dirname, "runtime.config.cjs"),
    path.join(__dirname, "..", "runtime.config.cjs"),
  ];

  for (const candidate of candidates) {
    if (fs.existsSync(candidate)) {
      return require(candidate);
    }
  }

  throw new Error(`Unable to locate runtime config. Checked: ${candidates.join(", ")}`);
}

function getBackendUrl() {
  return `http://${runtimeConfig.backend.host}:${runtimeConfig.backend.port}`;
}

function ensureSecretFile(secretPath, secretName) {
  if (fs.existsSync(secretPath)) {
    const secret = fs.readFileSync(secretPath, "utf8").trim();
    if (secret) {
      return secret;
    }
  }

  fs.mkdirSync(path.dirname(secretPath), { recursive: true });
  const secret = globalThis.crypto?.randomUUID
    ? globalThis.crypto.randomUUID()
    : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  fs.writeFileSync(secretPath, secret);
  console.log(`Created ${secretName} at: ${secretPath}`);
  return secret;
}

function ensureDirectory(directoryPath, label) {
  try {
    fs.mkdirSync(directoryPath, { recursive: true });
  } catch (error) {
    throw new Error(
      `Failed to create ${label} at ${directoryPath}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }

  if (!fs.statSync(directoryPath).isDirectory()) {
    throw new Error(`${label} must be a directory: ${directoryPath}`);
  }

  return directoryPath;
}

async function sleep(ms) {
  await new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

async function isBackendHealthy() {
  try {
    const response = await fetch(`${getBackendUrl()}/health`);
    return response.ok;
  } catch {
    return false;
  }
}

async function waitForBackendReady(timeoutMs = BACKEND_START_TIMEOUT_MS) {
  const startedAt = Date.now();

  while (Date.now() - startedAt < timeoutMs) {
    if (await isBackendHealthy()) {
      return true;
    }

    if (backendProcess?.exitCode != null) {
      return false;
    }

    await sleep(BACKEND_START_POLL_INTERVAL_MS);
  }

  return false;
}

function resolveRendererEntry() {
  const candidates = [
    path.join(app.getAppPath(), "desktop", "dist", "index.html"),
    path.join(app.getAppPath(), "dist", "index.html"),
    path.join(__dirname, "desktop", "dist", "index.html"),
    path.join(__dirname, "dist", "index.html"),
    path.join(process.resourcesPath, "app.asar", "desktop", "dist", "index.html"),
    path.join(process.resourcesPath, "app.asar", "dist", "index.html"),
  ];

  for (const candidate of candidates) {
    console.log("Checking renderer entry:", candidate, fs.existsSync(candidate));
    if (fs.existsSync(candidate)) {
      return candidate;
    }
  }

  throw new Error(
    `Unable to locate renderer entry. Checked: ${candidates.join(", ")}`,
  );
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1200,
    height: 800,
    show: false,
    autoHideMenuBar: true,
    ...getWindowShellOptions(process.platform),
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      sandbox: false,
      contextIsolation: true,
      nodeIntegration: false,
    },
  });

  mainWindow.once("ready-to-show", () => {
    mainWindow?.show();
    mainWindow?.focus();
  });

  mainWindow.on("closed", () => {
    desktopBrowserHost?.releaseAll();
    mainWindow = null;
  });

  mainWindow.webContents.on("render-process-gone", (_event, details) => {
    desktopBrowserHost?.releaseAll();
    console.error("Renderer process exited:", details);
  });

  mainWindow.webContents.on("did-start-navigation", (details) => {
    if (details.isMainFrame && !details.isSameDocument) {
      desktopBrowserHost?.releaseAll();
    }
  });

  mainWindow.webContents.on("unresponsive", () => {
    console.error("Renderer became unresponsive");
  });

  if (isDev) {
    // Vite binds 127.0.0.1 (runtime.config.cjs). Using `localhost` here could
    // resolve to another project's IPv6 loopback service on Windows.
    const rendererHost = "127.0.0.1";
    void mainWindow
      .loadURL(`http://${rendererHost}:${runtimeConfig.dev.desktopPort}`)
      .then(() => {
        mainWindow?.webContents.openDevTools({ mode: "detach" });
      })
      .catch((error) => {
        console.error("Failed to load dev renderer:", error);
      });
    return;
  }

  const indexPath = resolveRendererEntry();
  void mainWindow.loadFile(indexPath).catch((error) => {
    console.error("Failed to load packaged renderer:", error);
  });
}

if (hasSingleInstanceLock) attachWorkspaceFileIpc({ipcMain,getMainWindow:()=>mainWindow,getBackendUrl,net,shell,dialog,clipboard});

ipcMain.handle("desktop:open-external", async (_event, url) => {
  if (typeof url !== "string") {
    throw new Error("Invalid external URL");
  }

  const trimmedUrl = url.trim();
  if (!/^https?:\/\//i.test(trimmedUrl)) {
    throw new Error("Only http(s) external URLs are allowed");
  }

  await shell.openExternal(trimmedUrl);
  return true;
});

function getBrowserExtensionSourcePath() {
  return isDev
    ? path.join(__dirname, "..", "mira-clipper-ext", "dist", "dev", "Chujie.crx")
    : path.join(process.resourcesPath, "browser-extension", "Chujie.crx");
}

function getNativeHostSourcePath() {
  return isDev
    ? path.join(__dirname, "..", "mira-clipper-ext", "dist", "native", "MiraWebBridgeHost.exe")
    : path.join(process.resourcesPath, "browser-extension", "native", "MiraWebBridgeHost.exe");
}

const NATIVE_MESSAGING_HOST_NAME = "com.tomz.uichat.webbridge";
const NATIVE_MESSAGING_REGISTRY_KEY = `HKCU\\Software\\Google\\Chrome\\NativeMessagingHosts\\${NATIVE_MESSAGING_HOST_NAME}`;
const NATIVE_MESSAGING_ALLOWED_ORIGINS = [
  // Development unpacked extension signed by mira-clipper-dev.pem.
  "chrome-extension://omdcdmcedejkenmjmkepgpinnehhmfkj/",
  // Production CRX signed by mira-clipper-prod.pem.
  "chrome-extension://nmoaglalgogogfaednbhpfadmdlpelag/",
];

function getNativeHostManifestPath() {
  return path.join(app.getPath("userData"), "native-host", `${NATIVE_MESSAGING_HOST_NAME}.json`);
}

function isSameWindowsPath(left, right) {
  return path.resolve(left).toLowerCase() === path.resolve(right).toLowerCase();
}

function getRegisteredNativeHostManifestPath() {
  try {
    const output = execFileSync("reg.exe", ["QUERY", NATIVE_MESSAGING_REGISTRY_KEY, "/ve"], {
      windowsHide: true,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    });
    const registryLine = output.split(/\r?\n/).find((line) => line.includes("REG_SZ"));
    if (!registryLine) return "";
    return registryLine.slice(registryLine.indexOf("REG_SZ") + "REG_SZ".length).trim();
  } catch {
    return "";
  }
}

function getNativeMessagingHostStatus() {
  if (process.platform !== "win32") {
    return { status: "unsupported", installed: false, reason: "Native Messaging 当前仅支持 Windows" };
  }

  const manifestPath = getNativeHostManifestPath();
  const registeredManifestPath = getRegisteredNativeHostManifestPath();
  const manifestExists = fs.existsSync(manifestPath);

  if (!registeredManifestPath && !manifestExists) {
    return { status: "not_installed", installed: false };
  }
  if (!registeredManifestPath) {
    return { status: "repair_needed", installed: false, reason: "Chrome Native 注册项缺失" };
  }
  if (!isSameWindowsPath(registeredManifestPath, manifestPath)) {
    return { status: "repair_needed", installed: false, reason: "Chrome 注册项未指向当前 Mira" };
  }
  if (!manifestExists) {
    return { status: "repair_needed", installed: false, reason: "Native manifest 文件缺失" };
  }

  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch {
    return { status: "repair_needed", installed: false, reason: "Native manifest 无法读取" };
  }

  const hostPath = typeof manifest.path === "string" ? manifest.path : "";
  const hostScriptPath = hostPath ? path.join(path.dirname(hostPath), "host.mjs") : "";
  const allowedOrigins = Array.isArray(manifest.allowed_origins) ? manifest.allowed_origins : [];
  if (manifest.name !== NATIVE_MESSAGING_HOST_NAME || manifest.type !== "stdio" || NATIVE_MESSAGING_ALLOWED_ORIGINS.some((origin) => !allowedOrigins.includes(origin))) {
    return { status: "repair_needed", installed: false, reason: "Native manifest 配置不匹配" };
  }
  if (!hostPath || !fs.existsSync(hostPath) || !fs.existsSync(hostScriptPath)) {
    return { status: "repair_needed", installed: false, reason: "Native Host 文件缺失" };
  }
  if (!isSameWindowsPath(hostPath, getNativeHostSourcePath())) {
    return { status: "repair_needed", installed: false, reason: "Native Host 需要更新" };
  }

  return { status: "installed", installed: true };
}

function installNativeMessagingHost() {
  if (process.platform !== "win32") throw new Error("Native Messaging 当前仅支持 Windows");
  const sourcePath = getNativeHostSourcePath();
  if (!fs.existsSync(sourcePath)) throw new Error(`Native Messaging Host 未打包：${sourcePath}`);
  const hostPath = sourcePath;
  const manifestPath = getNativeHostManifestPath();
  const hostScriptPath = path.join(path.dirname(sourcePath), "host.mjs");
  if (!fs.existsSync(hostScriptPath)) throw new Error(`Native Messaging Host script 未打包：${hostScriptPath}`);
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify({
    name: NATIVE_MESSAGING_HOST_NAME,
    description: "触界 Native Messaging Host",
    path: hostPath,
    type: "stdio",
    allowed_origins: NATIVE_MESSAGING_ALLOWED_ORIGINS,
  }, null, 2));
  execFileSync("reg.exe", ["ADD", NATIVE_MESSAGING_REGISTRY_KEY, "/ve", "/t", "REG_SZ", "/d", manifestPath, "/f"], { windowsHide: true });
  return { installed: true, hostPath, manifestPath, version: "0.7.1" };
}

ipcMain.handle("desktop:install-native-host", () => installNativeMessagingHost());
ipcMain.handle("desktop:get-native-host-status", () => getNativeMessagingHostStatus());

function uninstallNativeMessagingHost() {
  if (process.platform !== "win32") throw new Error("Native Messaging 当前仅支持 Windows");
  const manifestPath = getNativeHostManifestPath();
  try {
    execFileSync("reg.exe", ["DELETE", NATIVE_MESSAGING_REGISTRY_KEY, "/f"], { windowsHide: true, stdio: "ignore" });
  } catch {
    // 注册项不存在时，解除注册仍然视为成功。
  }
  if (fs.existsSync(manifestPath)) fs.rmSync(manifestPath, { force: true });
  return { uninstalled: true, manifestPath };
}

ipcMain.handle("desktop:uninstall-native-host", () => uninstallNativeMessagingHost());

function getAvailableDownloadPath() {
  const downloadsDir = app.getPath("downloads");
  const baseName = "Chujie";
  let candidate = path.join(downloadsDir, `${baseName}.crx`);
  let suffix = 1;
  while (fs.existsSync(candidate)) {
    candidate = path.join(downloadsDir, `${baseName} (${suffix}).crx`);
    suffix += 1;
  }
  return candidate;
}

ipcMain.handle("desktop:download-browser-extension", async () => {
  const sourcePath = getBrowserExtensionSourcePath();
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Browser extension package not found: ${sourcePath}`);
  }

  const destinationPath = getAvailableDownloadPath();
  fs.copyFileSync(sourcePath, destinationPath);
  return destinationPath;
});

function attachBackendProcessHandlers(child) {
  const relayBridge = attachCloudRelayTicketIpc(child, () => cloudAccount);
  const grantBridge = attachCloudHostGrantIpc(child, () => cloudAccount);
  const sessionBridge = attachCloudSessionStateIpc(child, currentCloudSessionState);
  cloudRelayTicketBridge = relayBridge;
  cloudHostGrantBridge = grantBridge;
  cloudSessionStateBridge = sessionBridge;
  const observationBridge = attachBrowserObservationIpc({ child, ipcMain, host: desktopBrowserHost, getMainWindow: () => mainWindow });
  browserObservationBridge = observationBridge;

  if (child.stdout) {
    child.stdout.on("data", (data) => {
      console.log(`Backend: ${data}`);
    });
  }

  if (child.stderr) {
    child.stderr.on("data", (data) => {
      console.error(`Backend error: ${data}`);
    });
  }

  child.on("close", (code) => {
    // Only clear the module-level bridge if it still belongs to this child.
    // A dev restart can attach a newer child before the old close event fires.
    relayBridge.dispose();
    grantBridge.dispose();
    sessionBridge.dispose();
    observationBridge.dispose();
    if (browserObservationBridge === observationBridge) browserObservationBridge = null;
    if (cloudRelayTicketBridge === relayBridge) {
      cloudRelayTicketBridge = null;
    }
    if (cloudHostGrantBridge === grantBridge) {
      cloudHostGrantBridge = null;
    }
    if (cloudSessionStateBridge === sessionBridge) {
      cloudSessionStateBridge = null;
    }
    console.log(`Backend process exited with code ${code}`);
  });

  child.on("error", (error) => {
    console.error("Failed to start backend process:", error);
  });
}

async function stopDevBackendChild() {
  const child = backendProcess;
  backendProcess = null;
  browserObservationBridge?.dispose();
  browserObservationBridge = null;
  cloudRelayTicketBridge?.dispose();
  cloudRelayTicketBridge = null;
  cloudHostGrantBridge?.dispose();
  cloudHostGrantBridge = null;
  cloudSessionStateBridge?.dispose();
  cloudSessionStateBridge = null;

  if (!child) {
    return;
  }

  // Dev-only cleanup helper; packaged builds never execute this path.
  const { terminateOwnedChild } = require("./dev-backend.cjs");
  await terminateOwnedChild(child);
}

function spawnDevBackendChild(launch) {
  const child = spawn(launch.nodeBinary, launch.args, launch.options);
  try {
    // Never continue with a Backend that cannot receive the private ticket /
    // Host Grant IPC channel: an unattached process must fail closed.
    require("./dev-backend.cjs").assertBackendIpcOwnership(child);
  } catch (error) {
    try {
      child.kill();
    } catch {
      // The failed child may already have exited.
    }
    throw error;
  }
  backendProcess = child;
  attachBackendProcessHandlers(child);
  return child;
}

async function startDevBackendChildAndWait(launch) {
  spawnDevBackendChild(launch);
  const backendReady = await waitForBackendReady(DEV_BACKEND_START_TIMEOUT_MS);
  if (!backendReady) {
    await stopDevBackendChild();
    return false;
  }
  return true;
}

async function restartOwnedDevBackend() {
  try {
    await stopDevBackendChild();
    if (!devBackendLaunch) {
      throw new Error("Dev Backend launch configuration is unavailable");
    }
    if (!(await startDevBackendChildAndWait(devBackendLaunch))) {
      console.error(
        `Dev Backend restart did not become healthy within ${DEV_BACKEND_START_TIMEOUT_MS}ms. ` +
        "Cloud Host stays unavailable until a later source change restarts it successfully.",
      );
      return;
    }
    console.log("Dev Backend restarted and reattached to Electron's private IPC channel.");
  } catch (error) {
    console.error("Dev Backend restart failed:", error);
  }
}

async function startOwnedDevBackend() {
  // Dev-only modules stay out of packaged builds.
  const {
    DEV_BACKEND_NODE_BINARY_ENV,
    assertBackendPortAvailable,
    createDevBackendWatcher,
    createRestartQueue,
    resolveDevBackendLaunch,
    resolveDevBackendSourceDir,
  } = require("./dev-backend.cjs");
  // Only electron/dev-launcher.cjs can supply the Node executable and the
  // ownership marker for the standard development path.
  const nodeBinary = process.env[DEV_BACKEND_NODE_BINARY_ENV];
  if (!nodeBinary || !path.isAbsolute(nodeBinary) || !fs.existsSync(nodeBinary)) {
    throw new Error(
      "The standard Desktop dev launch must start through electron/dev-launcher.cjs " +
      "(pnpm dev). No Electron-owned Backend was started.",
    );
  }

  const workspaceRoot = path.resolve(__dirname, "..");
  const launch = resolveDevBackendLaunch({
    workspaceRoot,
    nodeBinary,
    baseEnv: process.env,
    runtimeConfig,
  });
  for (const requiredPath of [launch.tsxCliPath, launch.serverEntryPath]) {
    if (!fs.existsSync(requiredPath)) {
      throw new Error(`Dev source Backend file is missing: ${requiredPath}`);
    }
  }

  const serverSourceDir = resolveDevBackendSourceDir(workspaceRoot);
  if (!fs.existsSync(serverSourceDir) || !fs.statSync(serverSourceDir).isDirectory()) {
    throw new Error(`Dev source Backend directory is missing: ${serverSourceDir}`);
  }

  await assertBackendPortAvailable(runtimeConfig.backend.host, runtimeConfig.backend.port);

  console.log("Dev: Electron Main is starting the source Backend with its private Cloud IPC channel.");
  if (!(await startDevBackendChildAndWait(launch))) {
    throw new Error(
      `Dev Backend did not become healthy within ${DEV_BACKEND_START_TIMEOUT_MS}ms: ${getBackendUrl()}/health. ` +
      "Check the Backend output above; an occupied port is never reused and Cloud Host stays unavailable.",
    );
  }

  devBackendLaunch = launch;
  const restartQueue = createRestartQueue(restartOwnedDevBackend);
  devBackendWatcher = createDevBackendWatcher({
    sourceDir: serverSourceDir,
    onChange: ({ path: changedPath }) => {
      console.log(`Dev Backend source changed: ${changedPath}`);
      console.log("Dev Backend: restarting to apply the change...");
      void restartQueue.request();
    },
  });

  console.log(
    "Dev Backend is healthy and attached to Electron's private IPC channel. " +
    "Vite HMR and Main-owned Backend restart are active.",
  );
  return true;
}

async function startBackend() {
  if (isDev) {
    const { DEV_BACKEND_OWNER_ENV } = require("./dev-backend.cjs");
    if (process.env[DEV_BACKEND_OWNER_ENV] === "1") {
      return startOwnedDevBackend();
    }
    // Keep direct Electron launches working for harnesses that manage their
    // own Backend. Such a Backend has no private IPC channel, so Cloud Host
    // remains unavailable instead of falling back to HTTP credentials.
    console.log(
      "Dev mode: Backend is managed outside this Electron process; " +
      "Cloud Host requires the standard pnpm dev launch.",
    );
    return true;
  }

  const backendPath = path.join(process.resourcesPath, "server", "server.cjs");
  const cwd = path.join(process.resourcesPath, "server");
  const bundledNodeBinary = process.platform === "win32" ? "node.exe" : "node";
  const bundledNodePath = path.join(
    process.resourcesPath,
    "node-runtime",
    bundledNodeBinary,
  );
  if (!fs.existsSync(bundledNodePath)) {
    throw new Error(
      `Required bundled Node runtime is missing: ${bundledNodePath}. ` +
      "Reinstall Mira; refusing to run native backend modules under Electron Node."
    );
  }
  const backendRuntime = bundledNodePath;

  console.log("Starting backend from:", backendPath);
  console.log("Working directory:", cwd);
  console.log("Backend runtime:", backendRuntime);

  const userDataDir = app.getPath("userData");
  const dataDir = path.join(userDataDir, "data");
  const logDir = path.join(userDataDir, "logs");
  const secretsDir = path.join(userDataDir, "secrets");
  const defaultWorkspaceRoot = path.join(
    app.getPath("documents"),
    "UIChat Mira",
    "Default Workspace",
  );
  ensureDirectory(dataDir, "data directory");
  ensureDirectory(logDir, "log directory");
  ensureDirectory(defaultWorkspaceRoot, "default workspace");

  const jwtSecret = ensureSecretFile(
    path.join(secretsDir, "jwt-secret.txt"),
    "JWT secret",
  );
  const settingsSecret = ensureSecretFile(
    path.join(secretsDir, "settings-secret.txt"),
    "settings secret",
  );

  backendProcess = spawn(backendRuntime, [backendPath], {
    cwd,
    env: {
      ...process.env,
      NODE_ENV: "production",
      HOST: runtimeConfig.backend.host,
      PORT: String(runtimeConfig.backend.port),
      JWT_SECRET: jwtSecret,
      SETTINGS_SECRET: settingsSecret,
      LANGUAGE_MODEL_SETTINGS_SECRET: settingsSecret,
      UI_CHAT_ALLOW_DEFAULT_BOOTSTRAP: "1",
      UI_CHAT_BACKEND_URL: getBackendUrl(),
      // Non-secret marker: only this Electron-owned Backend child can ask
      // its parent for current Cloud Host eligibility on startup.
      UI_CHAT_CLOUD_IPC_CHILD: "1",
      UI_CHAT_DESKTOP_RESOURCES_ROOT: process.resourcesPath,
      UI_CHAT_DATABASE_DIR: dataDir,
      UI_CHAT_LOG_DIR: logDir,
      UI_CHAT_WORKSPACE_ROOT: defaultWorkspaceRoot,
    },
    // Private parent/child IPC: never exposed via HTTP, preload or Renderer.
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    windowsHide: true,
  });
  attachBackendProcessHandlers(backendProcess);

  const backendReady = await waitForBackendReady();
  if (!backendReady) {
    console.error(
      `Backend did not become healthy within ${BACKEND_START_TIMEOUT_MS}ms: ${getBackendUrl()}/health`,
    );
  }

  return backendReady;
}

app.whenReady().then(async () => {
  // A secondary process must never initialize a competing Backend or OAuth owner.
  if (!hasSingleInstanceLock) return;

  // P3.2: Main exclusively owns Browser WebContentsView instances, the
  // local-account persistent profiles and opaque security leases. Renderer IPC receives no
  // partition name, WebContents object/id or arbitrary native channel access.
  desktopBrowserHost = createDesktopBrowserHost({
    WebContentsView, View,
    session,
    getApplicationUrl: () =>
      mainWindow && !mainWindow.isDestroyed()
        ? mainWindow.webContents.getURL()
        : "",
    emit: (channel, payload) => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send(channel, payload);
      }
    },
  });
  desktopBrowserIpc = attachDesktopBrowserIpc({
    ipcMain,
    host: desktopBrowserHost,
    getMainWindow: () => mainWindow,
    readSettings: token => fetchBrowserSettings(token),
    persistSettings: (token, proxy) => fetchBrowserSettings(token, proxy),
    confirmClearProfile: async (window) => {
      const { response } = await dialog.showMessageBox(window, {
        type: "warning",
        title: "清除内置浏览器数据 / Clear browser data",
        message: "关闭当前账号的全部浏览器标签页并清除网站数据？",
        detail: "All browser tabs for this local Mira account will close. Website sign-ins and stored site data will be removed.",
        buttons: ["取消 / Cancel", "清除 / Clear"],
        defaultId: 0,
        cancelId: 0,
      });
      return response === 1;
    },
    reportClearFailure: (window) => dialog.showMessageBox(window, {
      type: "error",
      message: "浏览器数据未能完全清除 / Browser data could not be fully cleared",
      detail: "请重试。Please try again.",
    }),
  });

  // Electron owns the Cloud credential, browser callback and network exchange.
  // No bearer, PKCE verifier, password, or callback code is exposed to React.
  cloudAccount = createCloudAccountController({
    app, shell, safeStorage,
    // Cloud Auth's edge resets TLS 1.3 ClientHellos that advertise only
    // classical key exchange: it requires a post-quantum hybrid group to be
    // offered. This was diagnosed under Electron 31 / Chromium 126 / Node 20;
    // do not assume those TLS capabilities apply to Electron 45 / Node 24.
    // Cloud traffic continues using Chromium net.fetch, with platform-default
    // certificate verification enabled.
    fetcher: (input, init) => net.fetch(input, init),
    notify: (snapshot) => {
      // DSK-018: Direct availability follows the native Cloud lifecycle, not
      // Relay status. Send this before availability so the Backend's own
      // admission gate never observes an older mode.
      cloudSessionStateBridge?.notifyState(currentCloudSessionState());
      // The official Cloud Host follows the authenticated native lifecycle,
      // not a renderer setting or a second manual Relay activation.
      // Non-ready states close the old account's socket before any new ticket.
      cloudRelayTicketBridge?.notifyAvailability(
        snapshot.status === "signed_in" &&
        snapshot.permissionsConfigured === true &&
        snapshot.localOwnerBound === true &&
        typeof snapshot.hostId === "string" && snapshot.hostId.length > 0,
      );
      if (snapshot.status === "rejected" || snapshot.status === "signed_out") {
        cloudRelayTicketBridge?.notifyRevoked(
          snapshot.status === "rejected" ? "reauth" : "signout",
        );
        cloudHostGrantBridge?.notifyRevoked(
          snapshot.status === "rejected" ? "reauth" : "signout",
        );
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("cloud-account:changed", snapshot);
      }
    },
  });
  // Failure to register Cloud OAuth must never prevent local Mira startup.
  // macOS dev is prepared before launch with a Mira-specific bundle id,
  // CFBundleURLTypes and LaunchServices registration; unprepared direct
  // launches fail closed because setAsDefaultProtocolClient returns false.
  try {
    if (app.isPackaged || process.platform === "darwin") {
      cloudCallbackRegistered = app.setAsDefaultProtocolClient("mira-desktop");
    } else if (process.argv[1]) {
      cloudCallbackRegistered = app.setAsDefaultProtocolClient("mira-desktop", process.execPath, [path.resolve(process.argv[1])]);
    }
  } catch {
    cloudCallbackRegistered = false;
  }
  const initialCallback = process.argv.find((arg) =>
    arg.startsWith("mira-desktop://oauth/callback?"));
  if (initialCallback) queuedCloudCallbacks.push(initialCallback);
  for (const url of queuedCloudCallbacks.splice(0)) receiveCloudCallback(url);

  console.log("App ready, isDev:", isDev);
  console.log("__dirname:", __dirname);
  console.log("app.getAppPath():", app.getAppPath());
  console.log("process.resourcesPath:", process.resourcesPath);

  if (!process.argv.includes("--no-backend")) {
    await startBackend();
  }

  createWindow();
  void cloudAccount.initialize().finally(() => {
    // Restore has settled (including failure paths that keep a retained
    // Session). Only now may a confirmed signed-out lifecycle open Direct.
    cloudSessionRestoreSettled = true;
    cloudSessionStateBridge?.notifyState(currentCloudSessionState());
  }); // never block local UI on Cloud availability

  app.on("activate", () => {
    if (BrowserWindow.getAllWindows().length === 0) {
      createWindow();
    }
  });
}).catch((error) => {
  const message = error instanceof Error ? error.message : String(error);
  console.error("Electron startup failed:", error);
  dialog.showErrorBox("UIChat Mira cannot start", message);
  app.quit();
});

app.on("window-all-closed", () => {
  if (process.platform !== "darwin") {
    app.quit();
  }
});

app.on("before-quit", () => {
  browserObservationBridge?.dispose();
  browserObservationBridge = null;
  desktopBrowserIpc?.dispose();
  desktopBrowserIpc = null;
  desktopBrowserHost?.dispose();
  desktopBrowserHost = null;
  devBackendWatcher?.close();
  devBackendWatcher = null;
  cloudRelayTicketBridge?.dispose();
  cloudRelayTicketBridge = null;
  cloudHostGrantBridge?.dispose();
  cloudHostGrantBridge = null;
  cloudSessionStateBridge?.dispose();
  cloudSessionStateBridge = null;
  if (backendProcess) {
    backendProcess.kill();
  }
});
