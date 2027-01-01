import AVFoundation
import Foundation
import Speech

@main
struct LocalDictation {
    static func main() async {
        guard SpeechTranscriber.isAvailable else { exit(2) }
        let installed = await SpeechTranscriber.installedLocales
        let supported = Set(await SpeechTranscriber.supportedLocales.map(\.identifier))
        let languages = installed.map(\.identifier).filter(supported.contains).sorted()
        guard let language = CommandLine.arguments.dropFirst().first else {
            print(languages.joined(separator: "\n"))
            return
        }
        guard languages.contains(language) else { exit(2) }
        do {
            let transcriber = SpeechTranscriber(locale: Locale(identifier: language), preset: .transcription)
            let analyzer = SpeechAnalyzer(modules: [transcriber])
            guard let format = await SpeechAnalyzer.bestAvailableAudioFormat(compatibleWith: [transcriber]),
                  format.sampleRate == 16000, format.channelCount == 1, format.commonFormat == .pcmFormatInt16
            else { exit(3) }
            let audio = FileHandle.standardInput.readDataToEndOfFile()
            guard !audio.isEmpty, audio.count.isMultiple(of: 2) else { exit(3) }

            let results = Task {
                var text = ""
                for try await result in transcriber.results {
                    text += String(result.text.characters)
                }
                return text
            }
            let stream = AsyncStream<AnalyzerInput> { continuation in
                for start in stride(from: 0, to: audio.count, by: 32000) {
                    let end = min(start + 32000, audio.count)
                    let frames = AVAudioFrameCount((end - start) / 2)
                    guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: frames),
                          let samples = buffer.int16ChannelData else { exit(3) }
                    buffer.frameLength = frames
                    audio.copyBytes(to: UnsafeMutableRawBufferPointer(start: samples[0], count: end - start), from: start..<end)
                    continuation.yield(AnalyzerInput(buffer: buffer))
                }
                continuation.finish()
            }
            if let end = try await analyzer.analyzeSequence(stream) {
                try await analyzer.finalizeAndFinish(through: end)
            } else {
                await analyzer.cancelAndFinishNow()
            }
            print(try await results.value)
        } catch {
            exit(4)
        }
    }
}
