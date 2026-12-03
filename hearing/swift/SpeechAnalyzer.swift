// Apple's SpeechAnalyzer (macOS 26), for the hearing crate's `speech_analyzer` module.
//
// Built by build.rs with swiftc into a static library when the `apple-speech` feature is on and the SDK knows
// SpeechAnalyzer. Rust reaches it only through the C functions below (`hearing_sa_*`); strings it returns are
// freed with `hearing_sa_free`. Each call blocks the calling thread (never the main thread) until its work is done.
//
// Two ways in:
// - `hearing_sa_transcribe`: the words of a whole turn. The audio is written to a temporary WAV file and read with
//   `analyzeSequence(from:)`, the path that converts audio itself and that has held up on every macOS 26 release.
// - `hearing_sa_live_*`: the turn while it is spoken. Audio goes in as it comes, and the words heard so far (the
//   finished ones and the volatile guess after them) come back, to show while the owner talks.

import AVFoundation
import Foundation
import Speech

// MARK: - Small helpers

/// Where an async answer waits for the thread that asked.
private final class Box<T>: @unchecked Sendable {
    var result: Result<T, Error>?
}

/// Runs `body` and waits for it. Only ever called from a thread of Rust's, never the main thread.
private func wait<T>(_ body: @escaping @Sendable () async throws -> T) throws -> T {
    let box = Box<T>()
    let done = DispatchSemaphore(value: 0)
    Task.detached {
        do {
            box.result = .success(try await body())
        } catch {
            box.result = .failure(error)
        }
        done.signal()
    }
    done.wait()
    return try box.result!.get()
}

private struct Failure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}

private func copy(_ text: String) -> UnsafeMutablePointer<CChar>? {
    strdup(text)
}

private func report(_ error: Error, _ out: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?) {
    out?.pointee = copy(error.localizedDescription)
}

/// The audio Rust sends: 16 kHz mono 32-bit floats.
private let heardFormat = AVAudioFormat(
    commonFormat: .pcmFormatFloat32, sampleRate: 16_000, channels: 1, interleaved: false)!

private func buffer(_ samples: UnsafePointer<Float>, _ count: Int) -> AVAudioPCMBuffer? {
    guard count > 0,
        let buffer = AVAudioPCMBuffer(pcmFormat: heardFormat, frameCapacity: AVAudioFrameCount(count)),
        let channel = buffer.floatChannelData
    else { return nil }
    channel[0].update(from: samples, count: count)
    buffer.frameLength = AVAudioFrameCount(count)
    return buffer
}

/// The words of a result as plain text.
@available(macOS 26, *)
private func words(_ result: SpeechTranscriber.Result) -> String {
    String(result.text.characters)
}

// MARK: - Whether it can run here

/// 0: it can run. 1: this Mac's macOS is older than 26. 2: macOS 26, but SpeechTranscriber is not available on
/// this Mac.
@_cdecl("hearing_sa_status")
public func hearingSaStatus() -> Int32 {
    guard #available(macOS 26, *) else { return 1 }
    return SpeechTranscriber.isAvailable ? 0 : 2
}

@_cdecl("hearing_sa_free")
public func hearingSaFree(_ text: UnsafeMutablePointer<CChar>?) {
    free(text)
}

// MARK: - The engine: one language, its assets installed

@available(macOS 26, *)
private final class Engine: @unchecked Sendable {
    let locale: Locale

    init(locale: Locale) {
        self.locale = locale
    }

    func transcriber(volatile: Bool) -> SpeechTranscriber {
        SpeechTranscriber(
            locale: locale,
            transcriptionOptions: [],
            reportingOptions: volatile ? [.volatileResults] : [],
            attributeOptions: [])
    }

    /// The system's locale for a language code such as `ja` or `en`: its usual region first, then any region.
    static func locale(for language: String) async throws -> Locale {
        let supported = await SpeechTranscriber.supportedLocales
        let usual = ["en": "en-US", "ja": "ja-JP", "zh": "zh-CN", "ko": "ko-KR", "fr": "fr-FR", "de": "de-DE",
                     "es": "es-ES", "it": "it-IT", "pt": "pt-BR"][language]
        if let usual, let match = supported.first(where: { $0.identifier(.bcp47) == usual }) {
            return match
        }
        if let match = supported.first(where: { $0.language.languageCode?.identifier == language }) {
            return match
        }
        throw Failure(message: "SpeechAnalyzer does not know the language \"\(language)\"")
    }

    /// Opens `language`, downloading its assets through macOS the first time.
    static func open(_ language: String) async throws -> Engine {
        let found = try await Self.locale(for: language)
        let engine = Engine(locale: found)
        // The system keeps a few languages' assets reserved for apps; ask for this one (already reserved: nothing).
        _ = try? await AssetInventory.reserve(locale: found)
        if let request = try await AssetInventory.assetInstallationRequest(supporting: [engine.transcriber(volatile: true)]) {
            try await request.downloadAndInstall()
        }
        return engine
    }

    /// The final words of a whole turn, read from a temporary file.
    func transcribe(_ audio: AVAudioPCMBuffer) async throws -> String {
        let url = FileManager.default.temporaryDirectory
            .appendingPathComponent("hearing-\(UUID().uuidString).wav")
        defer { try? FileManager.default.removeItem(at: url) }
        do {
            let file = try AVAudioFile(
                forWriting: url, settings: heardFormat.settings, commonFormat: .pcmFormatFloat32, interleaved: false)
            try file.write(from: audio)
        }
        let file = try AVAudioFile(forReading: url)

        let transcriber = transcriber(volatile: false)
        let analyzer = SpeechAnalyzer(modules: [transcriber])
        // Read the results before the analysis starts, so none is missed.
        let collected = Task {
            var text = ""
            for try await result in transcriber.results where result.isFinal {
                text += words(result)
            }
            return text
        }
        do {
            if let end = try await analyzer.analyzeSequence(from: file) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
        } catch {
            await analyzer.cancelAndFinishNow()
            collected.cancel()
            throw error
        }
        return try await collected.value.trimmingCharacters(in: .whitespacesAndNewlines)
    }
}

@_cdecl("hearing_sa_open")
public func hearingSaOpen(
    _ language: UnsafePointer<CChar>, _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> UnsafeMutableRawPointer? {
    guard #available(macOS 26, *) else {
        error?.pointee = copy("SpeechAnalyzer needs macOS 26")
        return nil
    }
    let language = String(cString: language)
    do {
        let engine = try wait { try await Engine.open(language) }
        return Unmanaged.passRetained(engine as AnyObject).toOpaque()
    } catch let failure {
        report(failure, error)
        return nil
    }
}

@_cdecl("hearing_sa_close")
public func hearingSaClose(_ engine: UnsafeMutableRawPointer?) {
    guard let engine else { return }
    Unmanaged<AnyObject>.fromOpaque(engine).release()
}

/// The words of `count` samples, or nil with `error` set.
@_cdecl("hearing_sa_transcribe")
public func hearingSaTranscribe(
    _ engine: UnsafeMutableRawPointer, _ samples: UnsafePointer<Float>, _ count: Int,
    _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> UnsafeMutablePointer<CChar>? {
    guard #available(macOS 26, *),
        let engine = Unmanaged<AnyObject>.fromOpaque(engine).takeUnretainedValue() as? Engine
    else {
        error?.pointee = copy("SpeechAnalyzer needs macOS 26")
        return nil
    }
    guard let audio = buffer(samples, count) else { return copy("") }
    do {
        return copy(try wait { try await engine.transcribe(audio) })
    } catch let failure {
        report(failure, error)
        return nil
    }
}

// MARK: - Live: the turn while it is spoken

@available(macOS 26, *)
private final class Live: @unchecked Sendable {
    private let lock = NSLock()
    private var finished = ""
    private var volatile = ""
    private var failure: String?

    private let input: AsyncStream<AnalyzerInput>.Continuation
    private let analyzer: SpeechAnalyzer
    private let converter: AVAudioConverter?
    private let format: AVAudioFormat
    private var tasks: [Task<Void, Never>] = []

    init(engine: Engine) async throws {
        let transcriber = engine.transcriber(volatile: true)
        analyzer = SpeechAnalyzer(modules: [transcriber])
        format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]) ?? heardFormat
        converter = format == heardFormat ? nil : AVAudioConverter(from: heardFormat, to: format)
        let (stream, input) = AsyncStream.makeStream(of: AnalyzerInput.self)
        self.input = input
        let analyzer = analyzer
        // Results first, then the analysis, so none is missed.
        tasks.append(Task { [weak self] in
            do {
                for try await result in transcriber.results {
                    self?.take(result)
                }
            } catch {
                self?.fail(error)
            }
        })
        tasks.append(Task { [weak self] in
            do {
                _ = try await analyzer.analyzeSequence(stream)
            } catch {
                self?.fail(error)
            }
        })
    }

    private func take(_ result: SpeechTranscriber.Result) {
        lock.lock()
        defer { lock.unlock() }
        if result.isFinal {
            finished += words(result)
            volatile = ""
        } else {
            volatile = words(result)
        }
    }

    private func fail(_ error: Error) {
        lock.lock()
        defer { lock.unlock() }
        if failure == nil { failure = error.localizedDescription }
    }

    /// The words so far, or the failure that stopped it.
    func text() -> Result<String, Failure> {
        lock.lock()
        defer { lock.unlock() }
        if let failure { return .failure(Failure(message: failure)) }
        return .success((finished + volatile).trimmingCharacters(in: .whitespacesAndNewlines))
    }

    func feed(_ audio: AVAudioPCMBuffer) {
        guard let converter else {
            input.yield(AnalyzerInput(buffer: audio))
            return
        }
        let ratio = format.sampleRate / heardFormat.sampleRate
        let capacity = AVAudioFrameCount(Double(audio.frameLength) * ratio) + 1024
        guard let converted = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return }
        var given = false
        var error: NSError?
        converter.convert(to: converted, error: &error) { _, status in
            if given {
                status.pointee = .noDataNow
                return nil
            }
            given = true
            status.pointee = .haveData
            return audio
        }
        if let error {
            fail(error)
            return
        }
        if converted.frameLength > 0 {
            input.yield(AnalyzerInput(buffer: converted))
        }
    }

    func close() {
        input.finish()
        let analyzer = analyzer
        let tasks = tasks
        Task {
            await analyzer.cancelAndFinishNow()
            tasks.forEach { $0.cancel() }
        }
    }
}

/// Starts hearing a turn as it is spoken, or nil with `error` set.
@_cdecl("hearing_sa_live_start")
public func hearingSaLiveStart(
    _ engine: UnsafeMutableRawPointer, _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> UnsafeMutableRawPointer? {
    guard #available(macOS 26, *),
        let engine = Unmanaged<AnyObject>.fromOpaque(engine).takeUnretainedValue() as? Engine
    else {
        error?.pointee = copy("SpeechAnalyzer needs macOS 26")
        return nil
    }
    do {
        let live = try wait { try await Live(engine: engine) }
        return Unmanaged.passRetained(live as AnyObject).toOpaque()
    } catch let failure {
        report(failure, error)
        return nil
    }
}

/// Feeds `count` samples and returns the words heard so far in the turn, or nil with `error` set when the live
/// analysis has stopped.
@_cdecl("hearing_sa_live_feed")
public func hearingSaLiveFeed(
    _ live: UnsafeMutableRawPointer, _ samples: UnsafePointer<Float>, _ count: Int,
    _ error: UnsafeMutablePointer<UnsafeMutablePointer<CChar>?>?
) -> UnsafeMutablePointer<CChar>? {
    guard #available(macOS 26, *),
        let live = Unmanaged<AnyObject>.fromOpaque(live).takeUnretainedValue() as? Live
    else {
        error?.pointee = copy("SpeechAnalyzer needs macOS 26")
        return nil
    }
    if let audio = buffer(samples, count) {
        live.feed(audio)
    }
    switch live.text() {
    case .success(let text):
        return copy(text)
    case .failure(let failure):
        report(failure, error)
        return nil
    }
}

/// Ends a live turn and frees it.
@_cdecl("hearing_sa_live_close")
public func hearingSaLiveClose(_ live: UnsafeMutableRawPointer?) {
    guard let live else { return }
    let object = Unmanaged<AnyObject>.fromOpaque(live)
    if #available(macOS 26, *), let live = object.takeUnretainedValue() as? Live {
        live.close()
    }
    object.release()
}
