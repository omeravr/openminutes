// om-audio: native helper for OpenMinutes.
//   om-audio record <outDir>      mic.wav + system.wav until SIGINT/SIGTERM; SIGUSR1 toggles pause
//   om-audio watch                JSON lines: which processes use the mic (meeting detection)
//   om-audio calendar <days>      JSON: EventKit events (all accounts in Calendar.app)
//   om-audio permissions          JSON: permission status
import AVFoundation
import AppKit
import ApplicationServices
import CoreAudio
import EventKit
import Foundation

func emit(_ obj: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: obj), let s = String(data: d, encoding: .utf8) {
        FileHandle.standardOutput.write((s + "\n").data(using: .utf8)!)
    }
}

func fail(_ msg: String) -> Never {
    FileHandle.standardError.write((msg + "\n").data(using: .utf8)!)
    exit(1)
}

// MARK: Core Audio helpers

func getProp<T>(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector, _ initial: T,
                scope: AudioObjectPropertyScope = kAudioObjectPropertyScopeGlobal) -> T? {
    var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: scope, mElement: kAudioObjectPropertyElementMain)
    var size = UInt32(MemoryLayout<T>.size)
    var value = initial
    let st = AudioObjectGetPropertyData(obj, &addr, 0, nil, &size, &value)
    return st == noErr ? value : nil
}

func getString(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector) -> String? {
    var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size = UInt32(MemoryLayout<CFString?>.size)
    var value: Unmanaged<CFString>?
    let st = AudioObjectGetPropertyData(obj, &addr, 0, nil, &size, &value)
    guard st == noErr, let v = value else { return nil }
    return v.takeRetainedValue() as String
}

func getArray(_ obj: AudioObjectID, _ sel: AudioObjectPropertySelector) -> [AudioObjectID] {
    var addr = AudioObjectPropertyAddress(mSelector: sel, mScope: kAudioObjectPropertyScopeGlobal, mElement: kAudioObjectPropertyElementMain)
    var size: UInt32 = 0
    guard AudioObjectGetPropertyDataSize(obj, &addr, 0, nil, &size) == noErr, size > 0 else { return [] }
    var ids = [AudioObjectID](repeating: 0, count: Int(size) / MemoryLayout<AudioObjectID>.size)
    guard AudioObjectGetPropertyData(obj, &addr, 0, nil, &size, &ids) == noErr else { return [] }
    return ids
}

// MARK: watch

func micProcesses() -> [[String: Any]] {
    var out: [[String: Any]] = []
    for p in getArray(AudioObjectID(kAudioObjectSystemObject), kAudioHardwarePropertyProcessObjectList) {
        let running: UInt32 = getProp(p, kAudioProcessPropertyIsRunningInput, UInt32(0)) ?? 0
        guard running != 0 else { continue }
        let pid: pid_t = getProp(p, kAudioProcessPropertyPID, pid_t(0)) ?? 0
        let bundle = getString(p, kAudioProcessPropertyBundleID) ?? ""
        out.append(["pid": Int(pid), "bundle": bundle])
    }
    return out
}

func watch() {
    var last = "\u{0}"
    while true {
        let procs = micProcesses()
        let key = procs.map { "\($0["bundle"]!)" }.sorted().joined(separator: ",")
        if key != last {
            emit(["type": "mic", "processes": procs, "ts": Date().timeIntervalSince1970])
            last = key
        }
        Thread.sleep(forTimeInterval: 2)
    }
}

// MARK: record

final class Recorder {
    let outDir: URL
    let engine = AVAudioEngine()
    var micFile: AVAudioFile?
    var sysFile: AVAudioFile?
    var tapID = AudioObjectID(kAudioObjectUnknown)
    var aggID = AudioObjectID(kAudioObjectUnknown)
    var procID: AudioDeviceIOProcID?
    let sysQueue = DispatchQueue(label: "dn.sys")
    let startHost = mach_absolute_time()
    var micWritten: Int64 = 0
    var micFmt: AVAudioFormat?
    var restartGen = 0
    var lastMic = mach_absolute_time()
    var sysWritten: Int64 = 0
    var dbg = 0

    static func seconds(_ host: UInt64, since start: UInt64) -> Double {
        var tb = mach_timebase_info_data_t(); mach_timebase_info(&tb)
        guard host > start else { return 0 }
        return Double(host - start) * Double(tb.numer) / Double(tb.denom) / 1e9
    }

    // Pads silence so every channel stays aligned to wall-clock time since start.
    static func pad(_ file: AVAudioFile, _ fmt: AVAudioFormat, written: inout Int64, upTo expected: Int64) {
        var gap = expected - written
        guard gap > Int64(fmt.sampleRate * 0.05) else { return }
        while gap > 0 {
            let n = AVAudioFrameCount(min(gap, 48000))
            guard let z = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: n) else { return }
            z.frameLength = n  // freshly allocated buffers are zeroed
            try? file.write(from: z)
            written += Int64(n); gap -= Int64(n)
        }
    }

    // Paused time is written as silence so both channels stay aligned with the clock.
    static func silence(_ f: AVAudioFile, _ fmt: AVAudioFormat, _ n: AVAudioFrameCount) {
        guard let z = AVAudioPCMBuffer(pcmFormat: fmt, frameCapacity: n) else { return }
        z.frameLength = n
        try? f.write(from: z)
    }

    init(outDir: URL) { self.outDir = outDir }

    func startMic() throws {
        let fileFmt = engine.inputNode.outputFormat(forBus: 0)
        micFile = try AVAudioFile(forWriting: outDir.appendingPathComponent("mic.wav"), settings: fileFmt.settings,
                                  commonFormat: .pcmFormatFloat32, interleaved: false)
        micFmt = fileFmt
        tapMic(fileFmt)
        try engine.start()
        // Bluetooth mics (AirPods) switch mode when a call app opens them; the engine stops on that change.
        // Restart it on the new format, converting to the file's format, or the rest of the mic track is silence.
        // waits for the new device to settle; a burst of changes restarts once
        NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            guard let self else { return }
            self.restartGen += 1
            let gen = self.restartGen
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.7) { if gen == self.restartGen { self.restartMic("device changed") } }
        }
    }

    func restartMic(_ why: String) {
        guard micFile != nil, let fmt = micFmt else { return }
        lastMic = mach_absolute_time()
        engine.stop()
        engine.inputNode.removeTap(onBus: 0)
        engine.reset()
        tapMic(fmt)
        do { try engine.start() } catch { FileHandle.standardError.write("mic restart failed: \(error)\n".data(using: .utf8)!) }
        emit(["type": "warn", "message": "mic restarted (\(why)): \(engine.inputNode.outputFormat(forBus: 0))"])
    }

    func tapMic(_ fileFmt: AVAudioFormat) {
        let input = engine.inputNode
        let hw = input.inputFormat(forBus: 0)
        // no input device right now (headset switching, screen locked): installTap would throw and abort; the watchdog retries
        guard hw.sampleRate > 0, hw.channelCount > 0 else { return }
        input.removeTap(onBus: 0)
        var conv: AVAudioConverter?
        // format nil: the tap takes the device's live format. Passing a format raises an uncatchable
        // exception when a headset switch changes the device format mid-call (crashed recordings on 23/12).
        input.installTap(onBus: 0, bufferSize: 4096, format: nil) { [weak self] inBuf, when in
            guard let self, let f = self.micFile else { return }
            self.lastMic = mach_absolute_time()
            let fmt = inBuf.format
            if fmt == fileFmt { conv = nil } else if conv?.inputFormat != fmt { conv = AVAudioConverter(from: fmt, to: fileFmt) }
            var buf = inBuf
            if let conv {
                let cap = AVAudioFrameCount(Double(inBuf.frameLength) * fileFmt.sampleRate / fmt.sampleRate) + 64
                guard let out = AVAudioPCMBuffer(pcmFormat: fileFmt, frameCapacity: cap) else { return }
                var fed = false
                conv.convert(to: out, error: nil) { _, st in
                    if fed { st.pointee = .noDataNow; return nil }
                    fed = true; st.pointee = .haveData; return inBuf
                }
                buf = out
            }
            if when.isHostTimeValid {
                let exp = Int64(Recorder.seconds(when.hostTime, since: self.startHost) * fileFmt.sampleRate)
                Recorder.pad(f, fileFmt, written: &self.micWritten, upTo: exp)
            }
            if paused { Recorder.silence(f, fileFmt, buf.frameLength) } else { try? f.write(from: buf) }
            self.micWritten += Int64(buf.frameLength)
        }
    }

    func startSystem() throws {
        let desc = CATapDescription(stereoGlobalTapButExcludeProcesses: [])
        desc.uuid = UUID()
        desc.muteBehavior = .unmuted
        desc.isPrivate = true
        var st = AudioHardwareCreateProcessTap(desc, &tapID)
        guard st == noErr else { throw NSError(domain: "tap", code: Int(st)) }

        // Tap-only aggregate, clocked by the tap. Adding the output device as a sub-device made Bluetooth
        // outputs (AirPods) deliver 60 ms of audio then 60 ms of silence, which wrecked transcription.
        let agg: [String: Any] = [
            kAudioAggregateDeviceNameKey: "OpenMinutes Tap",
            kAudioAggregateDeviceUIDKey: UUID().uuidString,
            kAudioAggregateDeviceIsPrivateKey: true,
            kAudioAggregateDeviceIsStackedKey: false,
            kAudioAggregateDeviceTapAutoStartKey: true,
            kAudioAggregateDeviceTapListKey: [[kAudioSubTapDriftCompensationKey: true, kAudioSubTapUIDKey: desc.uuid.uuidString]],
        ]
        st = AudioHardwareCreateAggregateDevice(agg as CFDictionary, &aggID)
        guard st == noErr else { throw NSError(domain: "agg", code: Int(st)) }

        guard var asbd: AudioStreamBasicDescription = getProp(tapID, kAudioTapPropertyFormat, AudioStreamBasicDescription()),
              let fmt = AVAudioFormat(streamDescription: &asbd) else { throw NSError(domain: "fmt", code: 1) }
        sysFile = try AVAudioFile(forWriting: outDir.appendingPathComponent("system.wav"), settings: fmt.settings,
                                  commonFormat: .pcmFormatFloat32, interleaved: fmt.isInterleaved)
        st = AudioDeviceCreateIOProcIDWithBlock(&procID, aggID, sysQueue) { [weak self] _, inData, inTime, _, _ in
            guard let self, let f = self.sysFile,
                  let buf = AVAudioPCMBuffer(pcmFormat: fmt, bufferListNoCopy: inData, deallocator: nil) else { return }
            if ProcessInfo.processInfo.environment["OM_DEBUG"] != nil, self.dbg < 6 {
                self.dbg += 1
                let abl = UnsafeMutableAudioBufferListPointer(UnsafeMutablePointer(mutating: inData))
                let sizes = abl.map { "\($0.mNumberChannels)ch/\($0.mDataByteSize)B" }.joined(separator: ",")
                FileHandle.standardError.write("cb t=\(Recorder.seconds(inTime.pointee.mHostTime, since: self.startHost)) sampleTime=\(inTime.pointee.mSampleTime) bufs=\(sizes) frames=\(buf.frameLength) fmt=\(fmt)\n".data(using: .utf8)!)
            }
            let exp = Int64(Recorder.seconds(inTime.pointee.mHostTime, since: self.startHost) * fmt.sampleRate)
            Recorder.pad(f, fmt, written: &self.sysWritten, upTo: exp)
            if paused { Recorder.silence(f, fmt, buf.frameLength) } else { try? f.write(from: buf) }
            self.sysWritten += Int64(buf.frameLength)
        }
        guard st == noErr else { throw NSError(domain: "ioproc", code: Int(st)) }
        st = AudioDeviceStart(aggID, procID)
        guard st == noErr else { throw NSError(domain: "start", code: Int(st)) }
    }

    func stop() {
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        if let p = procID { AudioDeviceStop(aggID, p); AudioDeviceDestroyIOProcID(aggID, p) }
        if aggID != kAudioObjectUnknown { AudioHardwareDestroyAggregateDevice(aggID) }
        if tapID != kAudioObjectUnknown { AudioHardwareDestroyProcessTap(tapID) }
        // pad both channels to the same end time, then close (finalizes WAV headers)
        let end = Recorder.seconds(mach_absolute_time(), since: startHost)
        if let f = micFile { Recorder.pad(f, f.processingFormat, written: &micWritten, upTo: Int64(end * f.processingFormat.sampleRate)) }
        sysQueue.sync {
            if let f = sysFile { Recorder.pad(f, f.processingFormat, written: &sysWritten, upTo: Int64(end * f.processingFormat.sampleRate)) }
            sysFile = nil
        }
        micFile = nil
    }
}

func record(_ dir: String) {
    let url = URL(fileURLWithPath: dir)
    try? FileManager.default.createDirectory(at: url, withIntermediateDirectories: true)
    let r = Recorder(outDir: url)
    var sysOK = true
    do { try r.startMic() } catch { fail("mic: \(error)") }
    do { try r.startSystem() } catch { sysOK = false; emit(["type": "warn", "message": "system audio unavailable: \(error)"]) }
    emit(["type": "recording", "mic": true, "system": sysOK])
    let stopIt: @convention(c) (Int32) -> Void = { _ in done = true }
    signal(SIGINT, stopIt)
    signal(SIGTERM, stopIt)
    signal(SIGUSR1, { _ in paused.toggle() })  // pause / resume
    let parent = getppid()
    // stop (and finalize the files) if the app dies without telling us
    while !done && getppid() == parent {
        RunLoop.current.run(until: Date().addingTimeInterval(0.2))
        // watchdog: a stalled mic (no buffers for 3s) would otherwise be padded with silence until the end
        if Recorder.seconds(mach_absolute_time(), since: r.lastMic) > 3 { r.restartMic("no audio for 3s") }
    }
    r.stop()
    emit(["type": "stopped"])
    exit(0)
}
nonisolated(unsafe) var done = false
nonisolated(unsafe) var paused = false

// MARK: calendar

func calendar(_ days: Int) {
    let store = EKEventStore()
    let sem = DispatchSemaphore(value: 0)
    var granted = false
    store.requestFullAccessToEvents { ok, _ in granted = ok; sem.signal() }
    sem.wait()
    guard granted else { emit(["type": "calendar", "granted": false, "events": []]); return }
    let start = Calendar.current.date(byAdding: .day, value: -1, to: Date())!
    let end = Calendar.current.date(byAdding: .day, value: days, to: Date())!
    let pred = store.predicateForEvents(withStart: start, end: end, calendars: nil)
    let iso = ISO8601DateFormatter()
    // built step by step: one big literal times out the type checker on older Xcode
    let events: [[String: Any]] = store.events(matching: pred).map { (e: EKEvent) -> [String: Any] in
        let attendees: [[String: Any]] = (e.attendees ?? []).map { (a: EKParticipant) -> [String: Any] in
            let email: String = a.url.absoluteString.replacingOccurrences(of: "mailto:", with: "")
            return ["name": a.name ?? "", "email": email, "status": a.participantStatus.rawValue, "type": a.participantType.rawValue]
        }
        var d: [String: Any] = [:]
        d["id"] = e.calendarItemExternalIdentifier ?? e.eventIdentifier ?? UUID().uuidString
        d["title"] = e.title ?? ""
        d["start"] = iso.string(from: e.startDate)
        d["end"] = iso.string(from: e.endDate)
        d["allDay"] = e.isAllDay
        d["location"] = e.location ?? ""
        d["notes"] = String((e.notes ?? "").prefix(4000))
        d["url"] = e.url?.absoluteString ?? ""
        d["calendar"] = e.calendar.title
        d["account"] = e.calendar.source.title
        d["organizer"] = e.organizer?.name ?? ""
        d["attendees"] = attendees
        return d
    }
    emit(["type": "calendar", "granted": true, "events": events])
}

// System Audio Recording has no public status API: ask TCC directly. 0 granted, 1 denied, 2 not asked yet, -1 unknown.
func systemAudioStatus() -> Int {
    guard let h = dlopen("/System/Library/PrivateFrameworks/TCC.framework/TCC", RTLD_NOW),
          let f = dlsym(h, "TCCAccessPreflight") else { return -1 }
    typealias Preflight = @convention(c) (CFString, CFDictionary?) -> Int
    return unsafeBitCast(f, to: Preflight.self)("kTCCServiceAudioCapture" as CFString, nil)
}

func permissions() {
    let mic = AVCaptureDevice.authorizationStatus(for: .audio).rawValue
    let cal = EKEventStore.authorizationStatus(for: .event).rawValue
    emit(["type": "permissions", "microphone": mic, "calendar": cal, "systemAudio": systemAudioStatus(), "accessibility": AXIsProcessTrusted()])
}

// Ask macOS for one permission (shows the system prompt the first time), then report the result.
func request(_ kind: String) {
    let sem = DispatchSemaphore(value: 0)
    var ok = false
    switch kind {
    case "mic":
        AVCaptureDevice.requestAccess(for: .audio) { g in ok = g; sem.signal() }
        sem.wait()
    case "calendar":
        EKEventStore().requestFullAccessToEvents { g, _ in ok = g; sem.signal() }
        sem.wait()
    case "system":
        // capturing for a moment is what triggers the "System Audio Recording" prompt
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("om-perm-\(getpid())")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let r = Recorder(outDir: dir)
        do { try r.startSystem(); RunLoop.current.run(until: Date().addingTimeInterval(1.5)); r.stop(); ok = systemAudioStatus() == 0 || (systemAudioStatus() == -1 && r.sysWritten > 0) } catch { ok = false }
        try? FileManager.default.removeItem(at: dir)
    case "accessibility":
        // shows the macOS prompt that leads to System Settings > Privacy > Accessibility
        ok = AXIsProcessTrustedWithOptions([kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary)
    default: fail("unknown permission \(kind)")
    }
    emit(["type": "permission", "kind": kind, "granted": ok])
}

// MARK: call context (who is on the call): window titles + visible text of the call app, via Accessibility

func axStrings(_ el: AXUIElement, _ depth: Int, _ out: inout [String]) {
    if depth > 30 || out.count > 400 { return }
    for attr in [kAXTitleAttribute, kAXValueAttribute, kAXDescriptionAttribute] {
        var v: CFTypeRef?
        if AXUIElementCopyAttributeValue(el, attr as CFString, &v) == .success, let s = v as? String {
            let t = s.trimmingCharacters(in: .whitespacesAndNewlines)
            if t.count >= 2 && t.count <= 80 && !out.contains(t) { out.append(t) }
        }
    }
    var kids: CFTypeRef?
    if AXUIElementCopyAttributeValue(el, kAXChildrenAttribute as CFString, &kids) == .success, let list = kids as? [AXUIElement] {
        for k in list { axStrings(k, depth + 1, &out) }
    }
}

func context(_ prefix: String) {
    guard AXIsProcessTrusted() else { emit(["type": "context", "trusted": false]); return }
    var titles: [String] = [], text: [String] = []
    for app in NSWorkspace.shared.runningApplications where (app.bundleIdentifier ?? "").hasPrefix(prefix) {
        let ax = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(ax, 2)
        AXUIElementSetAttributeValue(ax, "AXManualAccessibility" as CFString, kCFBooleanTrue)  // Electron apps (Slack, Teams) expose their UI only when asked
        var v: CFTypeRef?
        guard AXUIElementCopyAttributeValue(ax, kAXWindowsAttribute as CFString, &v) == .success, let wins = v as? [AXUIElement] else { continue }
        for w in wins {
            var t: CFTypeRef?
            let title = AXUIElementCopyAttributeValue(w, kAXTitleAttribute as CFString, &t) == .success ? (t as? String ?? "") : ""
            if !title.isEmpty { titles.append(title) }
            // only call windows are read in full: huddle / meeting / call / participants
            if title.range(of: "huddle|meeting|call|participants|zoom|teams|הודל|פגישה", options: [.regularExpression, .caseInsensitive]) != nil || wins.count == 1 {
                axStrings(w, 0, &text)
            }
        }
    }
    emit(["type": "context", "trusted": true, "titles": titles, "text": Array(text.prefix(300))])
}

let args = CommandLine.arguments
switch args.count > 1 ? args[1] : "" {
case "record": record(args.count > 2 ? args[2] : FileManager.default.currentDirectoryPath)
case "watch": watch()
case "calendar": calendar(args.count > 2 ? Int(args[2]) ?? 14 : 14)
case "permissions": permissions()
case "request": request(args.count > 2 ? args[2] : "")
case "context": context(args.count > 2 ? args[2] : "")
default: fail("usage: om-audio record <dir> | watch | calendar [days] | permissions | request mic|calendar|system")
}
