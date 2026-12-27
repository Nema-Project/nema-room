import { EventEmitter } from 'node:events';
import { createRequire } from 'node:module';
import path from 'node:path';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { describe, expect, it, vi } from 'vitest';

const require = createRequire(import.meta.url);
const { createDesktopLifecycle, initialWindowSize, readPackagedIdentity, releaseNotice, requestReleaseCheck, startupFailureWasShown } = require('../lifecycle.cjs');
const { createSecureWindowOptions } = require('../security.cjs');

function harness(overrides = {}) {
  const app = new EventEmitter();
  app.requestSingleInstanceLock = vi.fn(() => overrides.lock !== false);
  app.whenReady = vi.fn(() => Promise.resolve());
  app.quit = vi.fn();
  app.getVersion = vi.fn(() => overrides.appVersion ?? '');
  app.getFileIcon = vi.fn(async () => ({}));
  let openAtLogin = overrides.openAtLogin === true;
  app.getLoginItemSettings = vi.fn(() => ({ openAtLogin }));
  app.setLoginItemSettings = vi.fn((value) => { openAtLogin = value.openAtLogin === true; });
  const windows = [];
  class BrowserWindow extends EventEmitter {
    constructor(options) {
      super();
      this.options = options;
      this.url = '';
      this.destroyed = false;
      this.setMenu = vi.fn();
      this.webContents = new EventEmitter();
      this.webContents.setWindowOpenHandler = vi.fn();
      windows.push(this);
    }
    async loadURL(url) { this.url = url; this.webContents.mainFrame = { url }; return url.includes('/w/') ? overrides.loadURL?.(this, url) : undefined; }
    close() { this.closeEvent = { preventDefault: vi.fn() }; this.emit('close', this.closeEvent); }
    show = vi.fn();
    focus = vi.fn();
    isDestroyed() { return this.destroyed; }
    destroy() { this.destroyed = true; this.emit('closed'); }
  }
  const shell = { openExternal: vi.fn(async () => {}) };
  const ipcHandlers = new Map();
  const ipcMain = { handle: vi.fn((channel, handler) => ipcHandlers.set(channel, handler)), removeHandler: vi.fn((channel) => ipcHandlers.delete(channel)) };
  const dialog = { showErrorBox: vi.fn(), showMessageBox: vi.fn(async () => ({})) };
  const Menu = { setApplicationMenu: vi.fn(), buildFromTemplate: vi.fn((value) => value) };
  const trays = [];
  class Tray extends EventEmitter {
    constructor(icon) { super(); this.icon = icon; trays.push(this); }
    setToolTip(value) { this.tooltip = value; }
    setContextMenu(value) { this.menu = value; }
  }
  const nativeImage = { createFromPath: (file) => ({ file, setTemplateImage(value) { this.template = value; } }) };
  const electron = {
    app,
    BrowserWindow,
    Menu,
    Tray,
    dialog,
    shell,
    session: { defaultSession: { setPermissionRequestHandler: vi.fn(), setPermissionCheckHandler: vi.fn() } },
    ipcMain,
    nativeImage,
    nativeTheme: overrides.nativeTheme,
  };
  let launches = 0;
  const runtimeApi = {
    ensureLocalRuntime: vi.fn(async () => ({
      origin: 'http://127.0.0.1:43001',
      launchUrl: `http://127.0.0.1:43001/_nema/launch?ticket=${String(++launches).padStart(64, 'a')}`,
      instanceId: 'e7543210-bd2a-44c1-8c5c-37db1ef40123',
      installationId: 'b'.repeat(64),
      pid: 4242,
    })),
    shutdownLocalRuntime: vi.fn(overrides.shutdown ?? (async () => ({ state: 'complete' }))),
  };
  const lifecycle = createDesktopLifecycle({
    electron,
    home: 'C:/Users/Test/.nema/desktop',
    assetsDir: overrides.assetsDir ?? 'C:/Nema/resources/payload',
    loadRuntimeApi: async () => runtimeApi,
    platform: overrides.platform ?? process.platform,
    release: overrides.release,
    bench: overrides.bench,
  });
  return { app, windows, trays, shell, dialog, electron, ipcHandlers, runtimeApi, lifecycle };
}

describe('Electron shell lifecycle', () => {
  it.each(['win32', 'darwin'])('loads shipped window and tray icons on %s and reopens from the tray', async (platform) => {
    const value = harness({ platform });
    await value.lifecycle.install();
    expect(value.windows[0].options.title).toBe('Nema Room');
    expect(value.windows[0].options).toMatchObject({ width: 1180, height: 820, frame: false });
    if (platform === 'darwin') {
      expect(value.windows[0].options).toMatchObject({ titleBarStyle: 'hiddenInset', trafficLightPosition: { x: 12, y: 11 } });
    } else {
      expect(value.windows[0].options.titleBarStyle).toBeUndefined();
      expect(value.windows[0].options.trafficLightPosition).toBeUndefined();
    }
    expect(path.basename(value.windows[0].options.icon)).toBe('icon.png');
    expect(existsSync(value.windows[0].options.icon)).toBe(true);
    expect(value.trays).toHaveLength(1);
    const tray = value.trays[0];
    expect(tray.tooltip).toBe('Nema Room');
    expect(path.basename(tray.icon.file)).toBe(platform === 'darwin' ? 'trayTemplate.png' : 'tray.png');
    expect(existsSync(tray.icon.file)).toBe(true);
    if (platform === 'darwin') expect(tray.icon.template).toBe(true);
    expect(value.app.getFileIcon).not.toHaveBeenCalled();
    value.windows[0].close();
    tray.emit('click');
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.windows).toHaveLength(2);
    expect(value.runtimeApi.shutdownLocalRuntime).not.toHaveBeenCalled();
  });
  it('opens across most of the work area instead of the 1180 fallback', () => {
    expect(initialWindowSize({ getPrimaryDisplay: () => ({ workArea: { width: 1920, height: 1032 } }) })).toEqual({ width: 1766, height: 949 });
    expect(initialWindowSize(undefined)).toEqual({ width: 1180, height: 820 });
  });

  it('does not start a second application without the single-instance lock', async () => {
    const value = harness({ lock: false });
    await value.lifecycle.install();
    expect(value.app.quit).toHaveBeenCalledOnce();
    expect(value.runtimeApi.ensureLocalRuntime).not.toHaveBeenCalled();
    expect(value.windows).toHaveLength(0);
  });

  it('shows About on the macOS app menu and both trays, and links only a real release page', async () => {
    const requestCheck = vi.fn();
    let status = null;
    const release = {
      identity: { version: '0.1.3', commit: 'ABC1234DEADBEEF' },
      readStatus: () => status,
      requestCheck,
    };
    const darwin = harness({ platform: 'darwin', release });
    await darwin.lifecycle.install();
    const appMenu = darwin.electron.Menu.setApplicationMenu.mock.calls[0][0][0].submenu;
    const about = appMenu.find((item) => item.label.startsWith('About Nema Room'));
    expect(about.label).toBe('About Nema Room 0.1.3 (abc1234)');
    about.click();
    expect(darwin.dialog.showMessageBox).toHaveBeenCalledWith(expect.objectContaining({ message: 'Nema Room 0.1.3', detail: 'Build abc1234' }));
    expect(darwin.trays[0].menu.find((item) => item.label === 'About Nema Room 0.1.3 (abc1234)')).toBeTruthy();
    darwin.trays[0].menu.find((item) => item.label === 'Check for Updates').click();
    expect(requestCheck).toHaveBeenCalledOnce();

    status = { state: 'newer', version: '0.2.0', url: 'https://github.com/Nema-Project/nema-room/releases/tag/v0.2.0' };
    darwin.lifecycle.refreshReleaseMenu();
    const notice = darwin.trays[0].menu.find((item) => item.label === 'Update available: 0.2.0');
    notice.click();
    expect(darwin.shell.openExternal).toHaveBeenCalledWith('https://github.com/Nema-Project/nema-room/releases/tag/v0.2.0');

    status = { state: 'newer', version: '0.2.0', url: 'https://evil.example/releases/tag/v0.2.0' };
    darwin.lifecycle.refreshReleaseMenu();
    expect(darwin.trays[0].menu.some((item) => item.label === 'Update available: 0.2.0')).toBe(false);

    const windows = harness({ platform: 'win32', release });
    await windows.lifecycle.install();
    expect(windows.windows[0].setMenu).toHaveBeenCalledWith(null);
    expect(windows.trays[0].menu.find((item) => item.label === 'About Nema Room 0.1.3 (abc1234)')).toBeTruthy();
  });

  it('reads the packaged version and a manifest commit for About', () => {
    const assetsDir = mkdtempSync(`${tmpdir()}/nema-about-`);
    writeFileSync(`${assetsDir}/runtime-manifest.json`, JSON.stringify({ version: '9.9.9', commit: 'abcdef0123456789' }));
    expect(readPackagedIdentity({ getVersion: () => '0.1.3' }, assetsDir)).toEqual({ version: '0.1.3', commit: 'abcdef0' });
    expect(readPackagedIdentity({}, assetsDir)).toEqual({ version: '9.9.9', commit: 'abcdef0' });
    const metadataOnly = mkdtempSync(`${tmpdir()}/nema-about-meta-`);
    writeFileSync(`${metadataOnly}/runtime-manifest.json`, JSON.stringify({ version: '0.1.3' }));
    writeFileSync(`${metadataOnly}/build-metadata.json`, JSON.stringify({ build: { commit: '1234567abcdef' } }));
    expect(readPackagedIdentity({}, metadataOnly)).toEqual({ version: '0.1.3', commit: '1234567' });
    expect(readPackagedIdentity({}, `${assetsDir}-missing`)).toEqual({ version: '', commit: '' });
    expect(releaseNotice({ state: 'newer', version: '0.2.0-rc.1', url: 'https://github.com/Nema-Project/nema-room/releases/tag/v0.2.0-rc.1' })).toBeNull();
    expect(releaseNotice({ state: 'error' })).toBeNull();
  });

  it('records a manual check without rewriting the automatic-check preference', () => {
    const home = mkdtempSync(`${tmpdir()}/nema-update-request-`);
    const prefs = path.join(home, 'update-check.json');
    writeFileSync(prefs, `${JSON.stringify({ updateCheck: { enabled: false } })}\n`);
    requestReleaseCheck(home);
    expect(JSON.parse(readFileSync(prefs, 'utf8'))).toEqual({ updateCheck: { enabled: false } });
    const request = JSON.parse(readFileSync(path.join(home, 'update-check-request.json'), 'utf8'));
    expect(request.checkRequestedAt).toBeGreaterThan(Date.now() - 10_000);
    rmSync(home, { recursive: true, force: true });
  });

  it('adds the native Edit menu only to the macOS application menu, including after a refresh', async () => {
    const value = harness({ platform: 'darwin' });
    await value.lifecycle.install();
    const initialTrayMenu = value.trays[0].menu;
    value.lifecycle.refreshReleaseMenu();

    const { setApplicationMenu } = value.electron.Menu;
    expect(setApplicationMenu).toHaveBeenCalledTimes(2);
    const trayMenus = [initialTrayMenu, value.trays[0].menu];
    for (const [index, trayMenu] of trayMenus.entries()) {
      expect(setApplicationMenu.mock.calls[index][0]).toEqual([
        { label: 'Nema Room', submenu: trayMenu },
        { role: 'editMenu', submenu: [
          { role: 'undo' }, { role: 'redo' }, { type: 'separator' },
          { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' },
        ] },
      ]);
      expect(trayMenu.map((item) => item.label ?? item.type)).toEqual([
        expect.stringMatching(/^About Nema Room/), 'separator', 'Open Nema Room', 'Open in Browser',
        'separator', 'Check for Updates', 'separator', 'Quit Nema Room',
      ]);
    }
  });

  it('opens a macOS editing context menu only for selections and editable fields', async () => {
    const value = harness({ platform: 'darwin' });
    await value.lifecycle.install();
    const [main] = value.windows;
    const openChild = main.webContents.setWindowOpenHandler.mock.calls[0][0];
    openChild({ url: 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz' });
    openChild({ url: 'http://127.0.0.1:43001/api/workspaces/ws_abc/diagrams/G-1.html' });
    expect(value.windows).toHaveLength(3);

    const { buildFromTemplate } = value.electron.Menu;
    buildFromTemplate.mockClear();
    for (const window of value.windows) {
      window.webContents.emit('context-menu', {}, { isEditable: false, selectionText: '' });
    }
    expect(buildFromTemplate).not.toHaveBeenCalled();

    const popup = vi.fn();
    buildFromTemplate.mockImplementation(() => ({ popup }));
    main.webContents.emit('context-menu', {}, { isEditable: true, selectionText: '' });
    value.windows[1].webContents.emit('context-menu', {}, { isEditable: true, selectionText: 'Selected text' });
    value.windows[2].webContents.emit('context-menu', {}, { isEditable: false, selectionText: 'Selected text' });

    const editItems = [{ role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }];
    expect(buildFromTemplate.mock.calls).toEqual([[editItems], [editItems], [[{ role: 'copy' }]]]);
    expect(popup.mock.calls).toEqual(value.windows.map((window) => [{ window }]));
  });

  it.each(['win32', 'linux'])('keeps the existing window menu behavior on %s', async (platform) => {
    const value = harness({ platform });
    await value.lifecycle.install();
    const { setApplicationMenu, buildFromTemplate } = value.electron.Menu;
    expect(setApplicationMenu).toHaveBeenCalledWith([{ label: 'Nema Room', submenu: value.trays[0].menu }]);
    expect(value.windows[0].setMenu).toHaveBeenCalledWith(null);
    buildFromTemplate.mockClear();
    value.windows[0].webContents.emit('context-menu', {}, { isEditable: true, selectionText: 'Selected text' });
    expect(buildFromTemplate).not.toHaveBeenCalled();
  });

  it('coalesces simultaneous activation requests while the shared core is still resolving', async () => {
    const value = harness();
    await value.lifecycle.install();
    value.windows[0].destroy();
    let resolveRuntime;
    const pendingRuntime = new Promise((resolve) => { resolveRuntime = resolve; });
    value.runtimeApi.ensureLocalRuntime.mockImplementation(() => pendingRuntime);

    value.app.emit('activate');
    value.app.emit('second-instance');
    value.app.emit('activate');
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.runtimeApi.ensureLocalRuntime).toHaveBeenCalledTimes(2);

    resolveRuntime({
      origin: 'http://127.0.0.1:43001',
      launchUrl: `http://127.0.0.1:43001/_nema/launch?ticket=${'c'.repeat(64)}`,
      instanceId: 'e7543210-bd2a-44c1-8c5c-37db1ef40123',
      installationId: 'b'.repeat(64),
    });
    await new Promise((resolve) => setImmediate(resolve));
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.windows).toHaveLength(2);
  });

  it.each(['win32', 'linux'])('does not bind Windows window close to the explicit Quit Nema action on %s', async (platform) => {
    const value = harness({ platform });
    await value.lifecycle.install();
    const template = value.electron.Menu.setApplicationMenu.mock.calls[0][0];
    const quit = template[0].submenu.find((item) => item.label === 'Quit Nema Room');
    expect(quit.accelerator).not.toBe('Alt+F4');
    expect(quit.accelerator).toBe('Ctrl+Shift+Q');
  });

  it('keeps the core alive when its window closes and gets a fresh ticket on activation', async () => {
    const value = harness();
    await value.lifecycle.install();
    const first = value.windows[0];
    const closeEvent = { preventDefault: vi.fn() };
    first.emit('close', closeEvent);
    expect(closeEvent.preventDefault).toHaveBeenCalledOnce();
    expect(first.destroyed).toBe(true);
    expect(value.runtimeApi.shutdownLocalRuntime).not.toHaveBeenCalled();
    value.app.emit('activate');
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.windows).toHaveLength(2);
    expect(value.windows[1].url).not.toBe(first.url);
  });

  it('routes the custom close IPC through close-to-tray without authenticated Quit', async () => {
    const value = harness();
    await value.lifecycle.install();
    const window = value.windows[0];
    value.ipcHandlers.get('nema:window:close')({ sender: window.webContents, senderFrame: window.webContents.mainFrame });
    expect(window.closeEvent.preventDefault).toHaveBeenCalledOnce();
    expect(window.destroyed).toBe(true);
    expect(value.runtimeApi.shutdownLocalRuntime).not.toHaveBeenCalled();
    expect(value.app.quit).not.toHaveBeenCalled();
  });

  it('waits for authenticated runtime drain before quitting', async () => {
    let finishDrain;
    const value = harness({ shutdown: () => new Promise((resolve) => { finishDrain = resolve; }) });
    await value.lifecycle.install();
    let settled = false;
    const quitting = value.lifecycle.quitNema().then(() => { settled = true; });
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.app.quit).not.toHaveBeenCalled();
    expect(settled).toBe(false);
    finishDrain({ state: 'complete' });
    await quitting;
    expect(value.runtimeApi.shutdownLocalRuntime).toHaveBeenCalledWith(expect.objectContaining({ expectedInstanceId: expect.any(String) }));
    expect(value.app.quit).toHaveBeenCalledOnce();
  });

  it.each(['menu', 'tray', 'before-quit', 'closed window'])('quits without an error from the %s when the core has already ended', async (from) => {
    const value = harness({ shutdown: async () => ({ state: 'gone' }) });
    await value.lifecycle.install();
    const quitItem = (menu) => menu.find((item) => item.label === 'Quit Nema Room');
    if (from === 'closed window') value.windows[0].close();
    if (from === 'before-quit') value.app.emit('before-quit', { preventDefault: vi.fn() });
    else if (from === 'tray') quitItem(value.trays[0].menu).click();
    else quitItem(value.electron.Menu.setApplicationMenu.mock.calls[0][0][0].submenu).click();
    await vi.waitFor(() => expect(value.app.quit).toHaveBeenCalledOnce());
    expect(value.runtimeApi.shutdownLocalRuntime).toHaveBeenCalledWith(expect.objectContaining({ expectedPid: 4242 }));
    expect(value.dialog.showErrorBox).not.toHaveBeenCalled();
    expect(value.windows).toHaveLength(1);
  });

  it('waits for a core that is starting in place of a dead one and stops that core', async () => {
    const value = harness();
    await value.lifecycle.install();
    let finishStart;
    value.runtimeApi.ensureLocalRuntime.mockImplementationOnce(() => new Promise((resolve) => { finishStart = resolve; }));
    const opening = value.lifecycle.openBrowserMode();
    await vi.waitFor(() => expect(finishStart).toBeTypeOf('function'));
    const quitting = value.lifecycle.quitNema();
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.runtimeApi.shutdownLocalRuntime).not.toHaveBeenCalled();
    finishStart({ origin: 'http://127.0.0.1:43001', launchUrl: `http://127.0.0.1:43001/_nema/launch?ticket=${'c'.repeat(64)}`, instanceId: 'second', pid: 4343 });
    await Promise.all([opening, quitting]);
    expect(value.runtimeApi.shutdownLocalRuntime).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedInstanceId: 'second', expectedPid: 4343 }));
    expect(value.app.quit).toHaveBeenCalledOnce();
  });

  it('still waits for the earlier start when a later overlapping one fails first', async () => {
    const value = harness();
    await value.lifecycle.install();
    let finishOlder;
    let failNewer;
    value.runtimeApi.ensureLocalRuntime
      .mockImplementationOnce(() => new Promise((resolve) => { finishOlder = resolve; }))
      .mockImplementationOnce(() => new Promise((_resolve, reject) => { failNewer = reject; }));
    const older = value.lifecycle.openBrowserMode();
    const newer = value.lifecycle.openBrowserMode();
    await vi.waitFor(() => expect(failNewer).toBeTypeOf('function'));
    failNewer(new Error('start failed'));
    await expect(newer).rejects.toThrow('start failed');
    const quitting = value.lifecycle.quitNema();
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.runtimeApi.shutdownLocalRuntime).not.toHaveBeenCalled();
    finishOlder({ origin: 'http://127.0.0.1:43001', launchUrl: `http://127.0.0.1:43001/_nema/launch?ticket=${'c'.repeat(64)}`, instanceId: 'older', pid: 4343 });
    await Promise.all([older, quitting]);
    expect(value.runtimeApi.shutdownLocalRuntime).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ expectedInstanceId: 'older', expectedPid: 4343 }));
  });

  it('starts no core while Quit is running, and starts one again after Quit failed', async () => {
    let failDrain;
    const value = harness({ shutdown: () => new Promise((_resolve, reject) => { failDrain = reject; }) });
    await value.lifecycle.install();
    value.windows[0].close();
    const quitting = value.lifecycle.quitNema();
    await vi.waitFor(() => expect(failDrain).toBeTypeOf('function'));
    await value.lifecycle.openBrowserMode();
    value.app.emit('activate');
    value.app.emit('second-instance');
    value.trays[0].emit('click');
    await new Promise((resolve) => setImmediate(resolve));
    expect(value.runtimeApi.ensureLocalRuntime).toHaveBeenCalledOnce();
    expect(value.windows).toHaveLength(1);
    expect(value.shell.openExternal).not.toHaveBeenCalled();
    expect(value.dialog.showErrorBox).not.toHaveBeenCalled();
    failDrain(new Error('helper drain failed'));
    await quitting;
    await vi.waitFor(() => expect(value.windows).toHaveLength(2));
    await value.lifecycle.openBrowserMode();
    expect(value.runtimeApi.ensureLocalRuntime).toHaveBeenCalledTimes(3);
    expect(value.shell.openExternal).toHaveBeenCalledOnce();
  });

  it('keeps the browser fallback available when authenticated shutdown fails', async () => {
    const value = harness({ shutdown: async () => { throw new Error('helper drain failed'); } });
    await value.lifecycle.install();
    await value.lifecycle.quitNema();
    expect(value.app.quit).not.toHaveBeenCalled();
    expect(value.dialog.showErrorBox).toHaveBeenCalledWith('Nema Room could not finish quitting', 'helper drain failed');
    await value.lifecycle.openBrowserMode();
    expect(value.shell.openExternal).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/127\.0\.0\.1:43001\/_nema\/launch\?ticket=/));
  });

  it('opens a same-origin diagram in its own window and still denies every other popup', async () => {
    const value = harness();
    await value.lifecycle.install();
    const origin = 'http://127.0.0.1:43001';
    const diagram = `${origin}/api/workspaces/ws_abc/diagrams/G-1.html`;
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];

    expect(handler({ url: diagram })).toEqual({ action: 'deny' });
    expect(value.windows).toHaveLength(2);
    expect(value.windows[1].url).toBe(diagram);
    expect(value.windows[1].options.webPreferences).toMatchObject({
      nodeIntegration: false, contextIsolation: true, sandbox: true, webSecurity: true,
    });
    expect(value.windows[1].options.webPreferences.preload).toBeUndefined();
    expect(value.windows[1].options.frame).not.toBe(false);

    const leaveDiagram = { preventDefault: vi.fn() };
    value.windows[1].webContents.emit('will-navigate', leaveDiagram, `${origin}/`);
    expect(leaveDiagram.preventDefault).toHaveBeenCalledOnce();
    const stayOnDiagram = { preventDefault: vi.fn() };
    value.windows[1].webContents.emit('will-navigate', stayOnDiagram, diagram);
    expect(stayOnDiagram.preventDefault).not.toHaveBeenCalled();

    const mainNav = { preventDefault: vi.fn() };
    value.windows[0].webContents.emit('will-navigate', mainNav, `${origin}/`);
    expect(mainNav.preventDefault).not.toHaveBeenCalled();

    expect(handler({ url: `${origin}/` })).toEqual({ action: 'deny' });
    expect(value.windows).toHaveLength(2);
    expect(handler({ url: 'https://example.com/docs' })).toEqual({ action: 'deny' });
    expect(value.shell.openExternal).toHaveBeenCalledWith('https://example.com/docs');
  });

  it('opens a darwin thread window with native traffic lights', async () => {
    const value = harness({ platform: 'darwin' });
    await value.lifecycle.install();
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(handler({ url: 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz' })).toEqual({ action: 'deny' });
    expect(value.windows[1].options).toMatchObject({
      frame: false,
      titleBarStyle: 'hiddenInset',
      trafficLightPosition: { x: 12, y: 11 },
    });
  });

  it('opens a same-origin thread URL in its own secure window and denies query variants', async () => {
    const value = harness();
    await value.lifecycle.install();
    const origin = 'http://127.0.0.1:43001';
    const url = `${origin}/w/ws_abc/t/m_xyz`;
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    expect(handler({ url })).toEqual({ action: 'deny' });
    expect(value.windows).toHaveLength(2);
    const thread = value.windows[1];
    expect(thread.url).toBe(url);
    expect(thread.options.webPreferences.preload).toBeTruthy();
    expect(thread.options.frame).toBe(false);
    expect(thread.options.titleBarStyle).toBe(process.platform === 'darwin' ? 'hiddenInset' : undefined);
    expect(handler({ url: `${url}?bad=1` })).toEqual({ action: 'deny' });
    expect(value.windows).toHaveLength(2);
  });

  it('lets only the main frame of the app windows write to the clipboard, and grants nothing else', async () => {
    const value = harness();
    await value.lifecycle.install();
    const origin = 'http://127.0.0.1:43001';
    const popup = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    popup({ url: `${origin}/w/ws_abc/t/m_xyz` });
    popup({ url: `${origin}/api/workspaces/ws_abc/diagrams/G-1.html` });
    const [main, thread, diagram] = value.windows.map((window) => window.webContents);
    const { setPermissionRequestHandler, setPermissionCheckHandler } = value.electron.session.defaultSession;
    const [[onRequest]] = setPermissionRequestHandler.mock.calls;
    const [[onCheck]] = setPermissionCheckHandler.mock.calls;
    const write = 'clipboard-sanitized-write';
    const ask = (contents, permission, url, isMainFrame = true) => {
      const answer = vi.fn();
      onRequest(contents, permission, answer, { isMainFrame, requestingUrl: url });
      expect(answer).toHaveBeenCalledOnce();
      return [answer.mock.calls[0][0], onCheck(contents, permission, url, { isMainFrame, requestingUrl: url })];
    };
    const page = `${origin}/w/ws_abc`;
    expect(ask(main, write, page)).toEqual([true, true]);
    expect(ask(thread, write, `${page}/t/m_xyz`)).toEqual([true, true]);
    for (const permission of ['clipboard-read', 'deprecated-sync-clipboard-read', 'media', 'notifications', 'fileSystem', 'openExternal', 'unknown', undefined]) {
      expect(ask(main, permission, page), permission).toEqual([false, false]);
    }
    for (const url of ['https://example.com/', 'http://127.0.0.1:43002/', 'http://localhost:43001/', 'http://user@127.0.0.1:43001/', 'data:text/html,x', 'null', 'not a url', '', undefined]) {
      expect(ask(main, write, url), url).toEqual([false, false]);
    }
    expect(ask(main, write, page, false)).toEqual([false, false]);
    expect(ask(diagram, write, `${origin}/api/workspaces/ws_abc/diagrams/G-1.html`)).toEqual([false, false]);
    // A webview, or any other contents the shell did not open as an app window.
    expect(ask(new EventEmitter(), write, page)).toEqual([false, false]);
    expect(ask(null, write, page)).toEqual([false, false]);
    // The check gets the origin and the page address separately; both must be the app's.
    expect(onCheck(main, write, 'https://example.com', { isMainFrame: true, requestingUrl: page })).toBe(false);
    expect(onCheck(main, write, origin, { isMainFrame: true })).toBe(false);
    expect(onCheck(main, write, origin)).toBe(false);
  });

  it('forwards a valid main-message jump from a thread child to the main app window', async () => {
    const value = harness();
    await value.lifecycle.install();
    const origin = 'http://127.0.0.1:43001';
    const popup = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    popup({ url: `${origin}/w/ws_abc/t/m_thread` });
    const child = value.windows[1];
    const target = `${origin}/w/ws_abc#workspace=ws_abc&message=m_source`;
    const event = { preventDefault: vi.fn() };
    child.webContents.emit('will-navigate', event, target);
    await new Promise((resolve) => setImmediate(resolve));
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(child.url).toBe(`${origin}/w/ws_abc/t/m_thread`);
    expect(value.windows[0].url).toBe(target);
    expect(value.windows[0].show).toHaveBeenCalled();
    expect(value.windows[0].focus).toHaveBeenCalled();
  });

  it('creates the main app window when a thread child jumps to a main source after main closed', async () => {
    const value = harness();
    await value.lifecycle.install();
    const origin = 'http://127.0.0.1:43001';
    const popup = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    const main = value.windows[0];
    main.destroy();
    popup({ url: `${origin}/w/ws_abc/t/m_thread` });
    const child = value.windows[1];
    const target = `${origin}/w/ws_abc#workspace=ws_abc&message=m_source`;
    const event = { preventDefault: vi.fn() };
    child.webContents.emit('will-navigate', event, target);
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(value.windows).toHaveLength(3);
    expect(child.url).toBe(`${origin}/w/ws_abc/t/m_thread`);
    expect(value.windows[2].url).toBe(target);
    expect(value.windows[2].show).toHaveBeenCalled();
    expect(value.windows[2].focus).toHaveBeenCalled();
  });

  it('focuses and reuses a thread window when reopened with another valid focus target', async () => {
    const value = harness();
    await value.lifecycle.install();
    const origin = 'http://127.0.0.1:43001';
    const base = `${origin}/w/ws_abc/t/m_xyz`;
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    handler({ url: `${base}?messageId=m_first` });
    const thread = value.windows[1];
    const show = vi.spyOn(thread, 'show');
    const focus = vi.spyOn(thread, 'focus');
    handler({ url: `${base}?messageId=m_second` });
    expect(value.windows).toHaveLength(2);
    expect(show).toHaveBeenCalledOnce();
    expect(focus).toHaveBeenCalledOnce();
    expect(thread.url).toBe(`${base}?messageId=m_second`);
  });

  it('records desktop bench marks when a bench sink is attached', async () => {
    const marks = [];
    const value = harness({ bench: { startedAt: Date.now(), log: (line) => marks.push(JSON.parse(line)) } });
    await value.lifecycle.install();
    value.windows[0].emit('ready-to-show');
    value.windows[0].webContents.emit('did-finish-load');
    expect(marks.map((mark) => mark.mark)).toEqual(['app-ready', 'runtime-ready', 'ready-to-show', 'did-finish-load']);
    for (const mark of marks) {
      expect(mark.state).toBe('desktop-mark');
      expect(mark.ms).toBeGreaterThanOrEqual(0);
    }
    expect(value.windows[0].show).toHaveBeenCalled();
  });

  it('reveals a new thread window when its first page is ready', async () => {
    const value = harness();
    await value.lifecycle.install();
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    handler({ url: 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz' });
    const thread = value.windows[1];
    expect(thread.options.show).toBe(false);
    thread.emit('ready-to-show');
    expect(thread.show).toHaveBeenCalledOnce();
    expect(thread.destroyed).toBe(false);
  });

  it('ignores a cancelled stale load after a replacement focus target starts', async () => {
    const deferredLoads = new Map();
    const value = harness({ loadURL: (_window, url) => new Promise((resolve, reject) => deferredLoads.set(url, { resolve, reject })) });
    await value.lifecycle.install();
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    const firstUrl = 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz?messageId=m_first';
    const latestUrl = 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz?messageId=m_latest';
    handler({ url: firstUrl });
    const thread = value.windows[1];
    handler({ url: latestUrl });
    deferredLoads.get(firstUrl).reject(new Error('ERR_ABORTED'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(thread.destroyed).toBe(false);
    expect(thread.url).toBe(latestUrl);
    deferredLoads.get(latestUrl).resolve();
  });

  it('handles a failed current replacement load and destroys the unusable thread window', async () => {
    const deferredLoads = new Map();
    const value = harness({ loadURL: (_window, url) => new Promise((resolve, reject) => deferredLoads.set(url, { resolve, reject })) });
    await value.lifecycle.install();
    const handler = value.windows[0].webContents.setWindowOpenHandler.mock.calls[0][0];
    const firstUrl = 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz?messageId=m_first';
    const latestUrl = 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz?messageId=m_latest';
    handler({ url: firstUrl });
    const thread = value.windows[1];
    handler({ url: latestUrl });
    deferredLoads.get(latestUrl).reject(new Error('replacement failed'));
    await new Promise((resolve) => setImmediate(resolve));
    expect(thread.destroyed).toBe(true);
    deferredLoads.get(firstUrl).reject(new Error('ERR_ABORTED'));
    await new Promise((resolve) => setImmediate(resolve));
  });

  it('exposes open at login only to the main runtime window', async () => {
    const value = harness({ openAtLogin: true });
    await value.lifecycle.install();
    const window = value.windows[0];
    const get = value.ipcHandlers.get('nema:login-item:get');
    const set = value.ipcHandlers.get('nema:login-item:set');
    expect(get({ sender: window.webContents, senderFrame: window.webContents.mainFrame })).toEqual({ openAtLogin: true });
    expect(set({ sender: window.webContents, senderFrame: window.webContents.mainFrame }, { openAtLogin: false })).toEqual({ openAtLogin: false });
    expect(value.app.setLoginItemSettings).toHaveBeenCalledWith({ openAtLogin: false });
    expect(() => get({ sender: {}, senderFrame: window.webContents.mainFrame })).toThrow(/Untrusted login-item sender/);
  });

  it('shows the themed shell before the core is ready', async () => {
    let releaseRuntime;
    const value = harness();
    value.runtimeApi.ensureLocalRuntime.mockImplementation(() => new Promise((resolve) => { releaseRuntime = resolve; }));
    const opening = value.lifecycle.createMainWindow();
    await vi.waitFor(() => expect(releaseRuntime).toEqual(expect.any(Function)));
    expect(value.windows).toHaveLength(1);
    expect(value.windows[0].options.show).toBe(true);
    expect(value.windows[0].options.backgroundColor).toBe('#ffffff');
    expect(value.windows[0].show).toHaveBeenCalled();
    expect(value.windows[0].options.webPreferences).toEqual(createSecureWindowOptions('http://127.0.0.1:43001', process.platform).webPreferences);
    expect(decodeURIComponent(value.windows[0].url)).toContain('Starting...');
    value.runtimeApi.ensureLocalRuntime.mock.calls[0][0].onStartupPhase('db');
    value.runtimeApi.ensureLocalRuntime.mock.calls[0][0].onStartupPhase('not-a-phase');
    expect(decodeURIComponent(value.windows[0].url)).toContain('Opening the database...');
    expect(decodeURIComponent(value.windows[0].url)).not.toContain('not-a-phase');
    releaseRuntime({
      origin: 'http://127.0.0.1:43001',
      launchUrl: `http://127.0.0.1:43001/_nema/launch?ticket=${'d'.repeat(64)}`,
      instanceId: 'e7543210-bd2a-44c1-8c5c-37db1ef40123',
      installationId: 'b'.repeat(64),
    });
    await opening;
    expect(value.windows[0].url).toContain('/_nema/launch?ticket=');
  });

  it('uses the dark paper color when the native theme is dark', async () => {
    const value = harness({ nativeTheme: { shouldUseDarkColors: true } });
    await value.lifecycle.install();
    expect(value.windows[0].options.backgroundColor).toBe('#141311');
  });

  it('keeps a core startup error in the window and retries that same window', async () => {
    const value = harness();
    const failure = new Error('git <missing> & "no"');
    value.runtimeApi.ensureLocalRuntime.mockRejectedValueOnce(failure);
    await expect(value.lifecycle.install()).rejects.toBe(failure);
    expect(startupFailureWasShown(failure)).toBe(true);
    expect(value.dialog.showErrorBox).not.toHaveBeenCalled();
    expect(decodeURIComponent(value.windows[0].url)).toContain('git &lt;missing&gt; &amp; &quot;no&quot;');
    expect(decodeURIComponent(value.windows[0].url)).not.toContain('git <missing>');
    value.app.emit('activate');
    await vi.waitFor(() => {
      expect(value.windows).toHaveLength(1);
      expect(value.windows[0].url).toContain('/_nema/launch?ticket=');
    });
    expect(value.runtimeApi.ensureLocalRuntime).toHaveBeenCalledTimes(2);
  });

  it('loads a main-message jump after the launch that is still opening', async () => {
    let releaseRuntime;
    const value = harness();
    await value.lifecycle.install();
    const main = value.windows[0];
    const openThread = main.webContents.setWindowOpenHandler.mock.calls[0][0];
    openThread({ url: 'http://127.0.0.1:43001/w/ws_abc/t/m_xyz' });
    const thread = value.windows[1];
    main.webContents.emit('render-process-gone');
    expect(main.destroyed).toBe(true);
    value.runtimeApi.ensureLocalRuntime.mockImplementation(() => new Promise((resolve) => { releaseRuntime = resolve; }));
    const messageUrl = 'http://127.0.0.1:43001/w/ws_abc#workspace=ws_abc&message=m_xyz';
    const navigate = thread.webContents.listeners('will-navigate')[0];
    navigate({ preventDefault: vi.fn() }, messageUrl);
    await vi.waitFor(() => expect(value.windows.length).toBe(3));
    const reopened = value.windows[2];
    expect(reopened.url.startsWith('data:')).toBe(true);
    releaseRuntime({
      origin: 'http://127.0.0.1:43001',
      launchUrl: `http://127.0.0.1:43001/_nema/launch?ticket=${'e'.repeat(64)}`,
      instanceId: 'e7543210-bd2a-44c1-8c5c-37db1ef40123',
      installationId: 'b'.repeat(64),
    });
    await vi.waitFor(() => expect(reopened.url).toBe(messageUrl));
  });

  it('destroys a crashed renderer without stopping the shared core', async () => {
    const value = harness();
    await value.lifecycle.install();
    const first = value.windows[0];
    first.webContents.emit('render-process-gone');
    expect(first.destroyed).toBe(true);
    expect(value.runtimeApi.shutdownLocalRuntime).not.toHaveBeenCalled();
    await value.lifecycle.createMainWindow();
    expect(value.windows).toHaveLength(2);
    expect(value.runtimeApi.ensureLocalRuntime).toHaveBeenCalledTimes(2);
  });
});
