import AVFoundation
import SpeakResearchCore

/// Native speech cancellation is wired independently from the unavailable activation path.
/// A future trusted integration requires a new reviewed implementation, not a local unlock flag.
final class GuardedSpeechOutput {
    private let synthesizer = AVSpeechSynthesizer()

    func request(session: SpeakSession) -> LiveDecision {
        session.requestLive(.speech)
    }

    func stop() {
        synthesizer.stopSpeaking(at: .immediate)
    }
}
