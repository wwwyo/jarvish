import FluidAudio
import Foundation

let protocolVersion = 4
let sampleRate = 16_000
let checkpoints: [String: CohereAsrConfig.Model] = [
    "cohere-transcribe-2.0-nano": .transcribe2Nano,
    "cohere-transcribe-2.0": .transcribe2,
]

let messages = FileHandle(fileDescriptor: dup(STDOUT_FILENO), closeOnDealloc: true)
dup2(STDERR_FILENO, STDOUT_FILENO)

func send(_ message: [String: Any]) {
    guard var data = try? JSONSerialization.data(withJSONObject: message) else { return }
    data.append(0x0A)
    messages.write(data)
}

func failure(_ code: String, _ message: String) -> [String: Any] {
    ["code": code, "message": message]
}

func samples(_ base64: String) -> [Float]? {
    guard let bytes = Data(base64Encoded: base64) else { return nil }
    return stride(from: 0, to: bytes.count - 1, by: 2).map { i in
        let value = Int16(bitPattern: UInt16(bytes[bytes.startIndex + i]) | UInt16(bytes[bytes.startIndex + i + 1]) << 8)
        return Float(value) / 32768
    }
}

let arguments = CommandLine.arguments
guard arguments.count == 3, arguments[1] == "worker" else {
    send(["type": "fatal", "error": failure("usage", "fluid worker <model folder>")])
    exit(2)
}
let folder = URL(fileURLWithPath: arguments[2], isDirectory: true)
guard let checkpoint = checkpoints[folder.lastPathComponent] else {
    send(["type": "fatal", "error": failure("model_file", "\(folder.lastPathComponent) is not a Cohere Transcribe 2.0 model")])
    exit(1)
}

let pipeline = CoherePipeline()
let models: CoherePipeline.LoadedModels
do {
    models = try await CoherePipeline.loadModels(
        encoderDir: folder, decoderDir: folder, vocabDir: folder, model: checkpoint, wordTimestamps: false)
} catch {
    send(["type": "fatal", "error": failure("model_file", error.localizedDescription)])
    exit(1)
}

send([
    "type": "ready",
    "protocol": protocolVersion,
    "model": [
        "task": "recognition",
        "sample_rate": sampleRate,
        "languages": CohereAsrConfig.Language.allCases.map(\.rawValue),
        "options": [["name": "language"]],
    ] as [String: Any],
])

var audio: [String: [Float]] = [:]
while let line = readLine(strippingNewline: true) {
    guard let data = line.data(using: .utf8),
        let message = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
        let type = message["type"] as? String
    else { continue }
    let id = message["id"] as? String ?? ""
    switch type {
    case "chunk":
        guard let pcm = message["pcm"] as? String, let part = samples(pcm) else {
            send(["type": "error", "id": id, "error": failure("pcm", "the audio is not base64")])
            continue
        }
        audio[id, default: []].append(contentsOf: part)
    case "transcribe":
        let heard = audio.removeValue(forKey: id) ?? []
        if let rate = message["sample_rate"] as? Int, rate != sampleRate {
            send(["type": "error", "id": id, "error": failure("sample_rate", "only \(sampleRate) Hz")])
            continue
        }
        let language = (message["language"] as? String).flatMap(CohereAsrConfig.Language.init(rawValue:))
        do {
            let result = try await pipeline.transcribe(audio: heard, models: models, language: language)
            send(["type": "end", "id": id, "text": result.text, "stop": "complete"])
        } catch {
            send(["type": "error", "id": id, "error": failure("transcribe", error.localizedDescription)])
        }
    case "cancel":
        audio.removeValue(forKey: id)
        send(["type": "cancelled", "id": id])
    default:
        continue
    }
}
