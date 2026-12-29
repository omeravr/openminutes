// Minuty.app: owns the server process (so macOS permission prompts are attributed
// to this app), shows the UI in a native window and puts a record button in the menu bar.
import AppKit
import WebKit
import ServiceManagement

// one port per Mac user (matches server/src/config.js)
let port = ProcessInfo.processInfo.environment["OM_PORT"] ?? String(4321 + max(0, Int(getuid()) - 501))
let base = URL(string: "http://localhost:\(port)")!

final class AppDelegate: NSObject, NSApplicationDelegate, WKUIDelegate, WKNavigationDelegate, WKScriptMessageHandler {
    var window: NSWindow!
    var lastMouseDown: NSEvent?
    var web: WKWebView!
    var server: Process?
    var quitting = false
    var status: NSStatusItem!
    var recordItem: NSMenuItem!
    var timer: Timer?
    var banner: NSPanel?
    var wasRecording = false
    var lastTitle = "meeting"
    let iso: ISO8601DateFormatter = { let f = ISO8601DateFormatter(); f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]; return f }()

    func applicationDidFinishLaunching(_ n: Notification) {
        startServer()
        buildMenuBar()
        buildMainMenu()
        buildWindow()
        timer = Timer.scheduledTimer(withTimeInterval: 2, repeats: true) { [weak self] _ in self?.poll() }
    }

    func startServer() {
        let info = Bundle.main.infoDictionary ?? [:]
        // dev builds point at a checkout; the release app carries node, the server and whisper inside Resources
        let res = Bundle.main.resourceURL!
        let node = info["OMNodePath"] as? String ?? res.appendingPathComponent("bin/node").path
        let dir = info["OMServerDir"] as? String ?? res.appendingPathComponent("app/server").path
        if (try? Data(contentsOf: base.appendingPathComponent("api/status"))) != nil { return }  // already running (dev)
        let p = Process()
        p.executableURL = URL(fileURLWithPath: node)
        p.arguments = ["--use-system-ca", "src/index.js"]  // trust the Mac keychain (networks with TLS inspection)
        p.currentDirectoryURL = URL(fileURLWithPath: dir)
        var env = ProcessInfo.processInfo.environment
        env["OM_AUDIO"] = Bundle.main.bundleURL.appendingPathComponent("Contents/MacOS/om-audio").path
        env["PATH"] = "\(res.appendingPathComponent("bin").path):/opt/homebrew/bin:/usr/local/bin:\(env["HOME"] ?? "")/.local/bin:/usr/bin:/bin:/usr/sbin:/sbin"
        p.environment = env
        let logDir = FileManager.default.homeDirectoryForCurrentUser.appendingPathComponent("Library/Logs/Minuty")
        try? FileManager.default.createDirectory(at: logDir, withIntermediateDirectories: true)
        let log = logDir.appendingPathComponent("server.log")
        // keep the log small: past 10 MB the current one becomes server.log.1 (one old copy)
        if let size = (try? FileManager.default.attributesOfItem(atPath: log.path))?[.size] as? Int, size > 10_000_000 {
            let old = logDir.appendingPathComponent("server.log.1")
            try? FileManager.default.removeItem(at: old)
            try? FileManager.default.moveItem(at: log, to: old)
        }
        if !FileManager.default.fileExists(atPath: log.path) { FileManager.default.createFile(atPath: log.path, contents: nil) }
        if let h = try? FileHandle(forWritingTo: log) { h.seekToEndOfFile(); p.standardOutput = h; p.standardError = h }
        // relaunch the server if it exits (crash, or a restore asking for a restart), unless the app is quitting
        p.terminationHandler = { [weak self] _ in
            DispatchQueue.main.asyncAfter(deadline: .now() + 1) { if let self, !self.quitting { self.startServer() } }
        }
        try? p.run()
        server = p
    }

    func buildWindow() {
        let cfg = WKWebViewConfiguration()
        cfg.preferences.setValue(true, forKey: "developerExtrasEnabled")
        cfg.mediaTypesRequiringUserActionForPlayback = []
        // WKWebView ignores -webkit-app-region; the page asks us to drag/zoom instead
        cfg.userContentController.add(self, name: "window")
        NSEvent.addLocalMonitorForEvents(matching: .leftMouseDown) { [weak self] e in self?.lastMouseDown = e; return e }
        web = WKWebView(frame: .zero, configuration: cfg)
        web.uiDelegate = self
        web.navigationDelegate = self
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1320, height: 860),
                          styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                          backing: .buffered, defer: false)
        window.titlebarAppearsTransparent = true
        window.minSize = NSSize(width: 720, height: 480)
        window.titleVisibility = .hidden
        window.title = "Minuty"
        window.contentView = web
        window.isReleasedWhenClosed = false
        window.center()
        window.setFrameAutosaveName("MinutyMain")
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        loadWhenReady(attempt: 0)
    }

    func loadWhenReady(attempt: Int) {
        URLSession.shared.dataTask(with: base.appendingPathComponent("api/status")) { [weak self] data, _, _ in
            DispatchQueue.main.async {
                if data != nil { self?.web.load(URLRequest(url: base)) }
                else if attempt < 60 { DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) { self?.loadWhenReady(attempt: attempt + 1) } }
                else { self?.web.loadHTMLString("<h2 style='font-family:-apple-system;padding:40px'>Minuty server did not start. See ~/Library/Logs/Minuty/server.log</h2>", baseURL: nil) }
            }
        }.resume()
    }

    // external links (Teams/Zoom join, Jira) open in the default browser
    func webView(_ w: WKWebView, decidePolicyFor a: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let u = a.request.url, u.host != "localhost", u.scheme?.hasPrefix("http") == true, a.navigationType == .linkActivated {
            NSWorkspace.shared.open(u); decisionHandler(.cancel); return
        }
        decisionHandler(.allow)
    }
    func webView(_ w: WKWebView, createWebViewWith c: WKWebViewConfiguration, for a: WKNavigationAction, windowFeatures f: WKWindowFeatures) -> WKWebView? {
        if let u = a.request.url { NSWorkspace.shared.open(u) }
        return nil
    }

    func buildMenuBar() {
        status = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
        status.button?.image = NSImage(systemSymbolName: "waveform", accessibilityDescription: "Minuty")
        let menu = NSMenu()
        recordItem = NSMenuItem(title: "Start recording", action: #selector(toggleRecord), keyEquivalent: "")
        menu.addItem(recordItem)
        menu.addItem(.separator())
        menu.addItem(NSMenuItem(title: "Open Minuty", action: #selector(showWindow), keyEquivalent: ""))
        let login = NSMenuItem(title: "Open at Login", action: #selector(toggleLogin(_:)), keyEquivalent: "")
        login.state = SMAppService.mainApp.status == .enabled ? .on : .off
        menu.addItem(login)
        let dock = NSMenuItem(title: "Show in Dock", action: #selector(toggleDock(_:)), keyEquivalent: "")
        dock.state = UserDefaults.standard.bool(forKey: "menuBarOnly") ? .off : .on
        menu.addItem(dock)
        menu.addItem(NSMenuItem(title: "Quit", action: #selector(quit), keyEquivalent: ""))
        status.menu = menu
    }

    func buildMainMenu() {
        let main = NSMenu()
        let appItem = NSMenuItem(); main.addItem(appItem)
        let appMenu = NSMenu()
        appMenu.addItem(NSMenuItem(title: "Quit Minuty", action: #selector(quit), keyEquivalent: "q"))
        appItem.submenu = appMenu
        let editItem = NSMenuItem(); main.addItem(editItem)
        let edit = NSMenu(title: "Edit")
        edit.addItem(NSMenuItem(title: "Undo", action: Selector(("undo:")), keyEquivalent: "z"))
        edit.addItem(NSMenuItem(title: "Redo", action: Selector(("redo:")), keyEquivalent: "Z"))
        edit.addItem(.separator())
        edit.addItem(NSMenuItem(title: "Cut", action: #selector(NSText.cut(_:)), keyEquivalent: "x"))
        edit.addItem(NSMenuItem(title: "Copy", action: #selector(NSText.copy(_:)), keyEquivalent: "c"))
        edit.addItem(NSMenuItem(title: "Paste", action: #selector(NSText.paste(_:)), keyEquivalent: "v"))
        edit.addItem(NSMenuItem(title: "Select All", action: #selector(NSText.selectAll(_:)), keyEquivalent: "a"))
        editItem.submenu = edit
        let viewItem = NSMenuItem(); main.addItem(viewItem)
        let view = NSMenu(title: "View")
        view.addItem(NSMenuItem(title: "Reload", action: #selector(reload), keyEquivalent: "r"))
        viewItem.submenu = view
        NSApp.mainMenu = main
    }

    func userContentController(_ c: WKUserContentController, didReceive m: WKScriptMessage) {
        switch m.body as? String {
        case "drag": if let e = lastMouseDown { window.performDrag(with: e) }
        case "zoom": window.zoom(nil)
        default: break
        }
    }
    @objc func reload() { web.reload() }
    @objc func showWindow() { window.makeKeyAndOrderFront(nil); NSApp.activate(ignoringOtherApps: true) }
    @objc func quit() { NSApp.terminate(nil) }
    @objc func toggleLogin(_ item: NSMenuItem) {
        do {
            if SMAppService.mainApp.status == .enabled { try SMAppService.mainApp.unregister() } else { try SMAppService.mainApp.register() }
        } catch { NSLog("login item: \(error)") }
        item.state = SMAppService.mainApp.status == .enabled ? .on : .off
    }
    // menu bar only: no Dock icon, the app lives in the status item (window still opens from it)
    @objc func toggleDock(_ item: NSMenuItem) {
        let hide = item.state == .on
        UserDefaults.standard.set(hide, forKey: "menuBarOnly")
        NSApp.setActivationPolicy(hide ? .accessory : .regular)
        item.state = hide ? .off : .on
        if window.isVisible { showWindow() }
    }
    @objc func toggleRecord() {
        var r = URLRequest(url: base.appendingPathComponent("api/record/toggle")); r.httpMethod = "POST"
        URLSession.shared.dataTask(with: r) { [weak self] _, _, _ in DispatchQueue.main.async { self?.poll() } }.resume()
    }

    func poll() {
        URLSession.shared.dataTask(with: base.appendingPathComponent("api/status")) { [weak self] data, _, _ in
            guard let data, let j = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return }
            let r = j["recording"] as? [String: Any]
            let rec = r != nil
            DispatchQueue.main.async {
                guard let self else { return }
                self.recordItem.title = rec ? "Stop recording" : "Start recording"
                self.status.button?.image = NSImage(systemSymbolName: rec ? "record.circle.fill" : "waveform", accessibilityDescription: nil)
                self.status.button?.contentTintColor = rec ? .systemRed : nil
                // elapsed time next to the icon, so a running recording is obvious at a glance
                let started = (r?["startedAt"] as? String).flatMap { self.iso.date(from: $0) }
                let secs = started.map { Int(Date().timeIntervalSince($0)) } ?? 0
                self.status.button?.attributedTitle = rec
                    ? NSAttributedString(string: String(format: " %d:%02d", secs / 60, secs % 60), attributes: [.foregroundColor: NSColor.systemRed, .font: NSFont.monospacedDigitSystemFont(ofSize: 12, weight: .medium)])
                    : NSAttributedString(string: "")
                if rec && !self.wasRecording { self.showBanner("Recording", r?["title"] as? String ?? "Meeting", stop: true) }
                if !rec && self.wasRecording { self.showBanner("Recording stopped", "Transcribing \(self.lastTitle)", stop: false) }
                if let t = r?["title"] as? String { self.lastTitle = t }
                self.wasRecording = rec
            }
        }.resume()
    }

    // small panel at the top right when a recording starts (Stop button) or stops (Open button); fades after 6s
    func showBanner(_ heading: String, _ title: String, stop isStart: Bool) {
        banner?.close()
        guard let screen = NSScreen.main else { return }
        let w: CGFloat = 320, h: CGFloat = 64
        let f = screen.visibleFrame
        let p = NSPanel(contentRect: NSRect(x: f.maxX - w - 16, y: f.maxY - h - 12, width: w, height: h), styleMask: [.nonactivatingPanel, .borderless], backing: .buffered, defer: false)
        p.level = .statusBar
        p.isOpaque = false
        p.backgroundColor = .clear
        p.hasShadow = true
        p.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary]
        let bg = NSVisualEffectView(frame: NSRect(x: 0, y: 0, width: w, height: h))
        bg.material = .hudWindow
        bg.state = .active
        bg.wantsLayer = true
        bg.layer?.cornerRadius = 12
        let dot = NSImageView(frame: NSRect(x: 14, y: 22, width: 20, height: 20))
        dot.image = NSImage(systemSymbolName: isStart ? "record.circle.fill" : "checkmark.circle.fill", accessibilityDescription: heading)
        dot.contentTintColor = isStart ? .systemRed : .systemGreen
        let head = NSTextField(labelWithString: heading)
        head.font = .boldSystemFont(ofSize: 13)
        head.frame = NSRect(x: 44, y: 34, width: 190, height: 18)
        let sub = NSTextField(labelWithString: title)
        sub.font = .systemFont(ofSize: 12)
        sub.textColor = .secondaryLabelColor
        sub.lineBreakMode = .byTruncatingTail
        sub.frame = NSRect(x: 44, y: 14, width: 190, height: 18)
        let stop = NSButton(title: isStart ? "Stop" : "Open", target: self, action: isStart ? #selector(bannerStop) : #selector(bannerOpen))
        stop.bezelStyle = .rounded
        stop.frame = NSRect(x: w - 76, y: 18, width: 64, height: 28)
        [dot, head, sub, stop].forEach { bg.addSubview($0) }
        p.contentView = bg
        p.orderFrontRegardless()
        banner = p
        DispatchQueue.main.asyncAfter(deadline: .now() + 6) { [weak self, weak p] in
            guard let p, self?.banner === p else { return }
            NSAnimationContext.runAnimationGroup({ $0.duration = 0.4; p.animator().alphaValue = 0 }) { p.close() }
        }
    }
    @objc func bannerStop() { banner?.close(); toggleRecord() }
    @objc func bannerOpen() { banner?.close(); showWindow() }

    func applicationShouldHandleReopen(_ s: NSApplication, hasVisibleWindows f: Bool) -> Bool { showWindow(); return true }
    func applicationShouldTerminateAfterLastWindowClosed(_ s: NSApplication) -> Bool { false }
    func applicationWillTerminate(_ n: Notification) {
        quitting = true
        if let s = server, s.isRunning { s.interrupt(); s.waitUntilExit() }
    }
}

// Updaters from before the rename install this app as OpenMinutes.app, and the Dock shows the file name:
// move to Minuty.app on first launch and reopen from there. Runs before the server starts from the old path.
func moveToNewName() -> Bool {
    let old = Bundle.main.bundleURL, fm = FileManager.default
    guard old.lastPathComponent == "OpenMinutes.app", Bundle.main.infoDictionary?["OMServerDir"] == nil else { return false }
    let new = old.deletingLastPathComponent().appendingPathComponent("Minuty.app")
    let login = SMAppService.mainApp.status == .enabled
    // a read-only place (the DMG itself) or an existing Minuty.app: keep running as is
    guard !fm.fileExists(atPath: new.path), (try? fm.moveItem(at: old, to: new)) != nil else { return false }
    UserDefaults.standard.set(login, forKey: "restoreLoginItem")
    let p = Process()
    p.executableURL = URL(fileURLWithPath: "/bin/sh")
    // right after the exit macOS can still count the old app as running and open nothing, so try until it is up
    p.arguments = ["-c", """
        while kill -0 \(getpid()) 2>/dev/null; do sleep 0.2; done
        mkdir -p "$HOME/Library/Logs/Minuty"; exec >>"$HOME/Library/Logs/Minuty/rename.log" 2>&1
        for i in 1 2 3 4 5 6 7 8 9 10; do
          sleep 1; pgrep -f "$0/Contents/MacOS/Minuty" && exit
          echo "open $i"; open "$0"; echo "exit code $?"; sleep 2
        done
        """, new.path]
    do { try p.run() } catch { try? fm.moveItem(at: new, to: old); return false }
    return true
}
if moveToNewName() { exit(0) }
if UserDefaults.standard.bool(forKey: "restoreLoginItem") {
    UserDefaults.standard.removeObject(forKey: "restoreLoginItem")
    try? SMAppService.mainApp.unregister()
    try? SMAppService.mainApp.register()
}

let app = NSApplication.shared
let delegate = AppDelegate()
app.delegate = delegate
app.setActivationPolicy(UserDefaults.standard.bool(forKey: "menuBarOnly") ? .accessory : .regular)
app.run()
