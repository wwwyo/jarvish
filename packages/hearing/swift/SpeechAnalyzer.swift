import AVFoundation
import Foundation
import Speech

private final class Box<T>: @unchecked Sendable {
    var result: Result<T, Error>?
}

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

@available(macOS 26, *)
private func words(_ result: SpeechTranscriber.Result) -> String {
    String(result.text.characters)
}

@_cdecl("hearing_sa_status")
public func hearingSaStatus() -> Int32 {
    guard #available(macOS 26, *) else { return 1 }
    return SpeechTranscriber.isAvailable ? 0 : 2
}

@_cdecl("hearing_sa_free")
public func hearingSaFree(_ text: UnsafeMutablePointer<CChar>?) {
    free(text)
}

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

@_cdecl("hearing_sa_live_close")
public func hearingSaLiveClose(_ live: UnsafeMutableRawPointer?) {
    guard let live else { return }
    let object = Unmanaged<AnyObject>.fromOpaque(live)
    if #available(macOS 26, *), let live = object.takeUnretainedValue() as? Live {
        live.close()
    }
    object.release()
}
