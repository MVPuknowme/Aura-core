import AVFoundation
import AVKit
import Combine
import MediaPlayer
import SwiftUI

/// Plays a single generated tone through the system-selected output on explicit request.
@MainActor
final class DashboardToneOutput: ObservableObject {
    @Published private(set) var routeName: String
    @Published private(set) var notice: String?

    private let session = AVAudioSession.sharedInstance()
    private var engine: AVAudioEngine?
    private var player: AVAudioPlayerNode?
    private var activeOutputIDs: Set<String> = []
    private var holdsSession = false
    private var observers: [NSObjectProtocol] = []
    private var playbackDeadline: DispatchWorkItem?

    init() {
        routeName = Self.describe(AVAudioSession.sharedInstance().currentRoute)
        let center = NotificationCenter.default
        observers.append(center.addObserver(forName: AVAudioSession.routeChangeNotification,
                                            object: session, queue: .main) { [weak self] event in
            let reason = (event.userInfo?[AVAudioSessionRouteChangeReasonKey] as? NSNumber)?.uintValue
            MainActor.assumeIsolated { self?.refreshRoute(reason: reason) }
        })
        observers.append(center.addObserver(forName: AVAudioSession.interruptionNotification,
                                            object: session, queue: .main) { [weak self] event in
            let type = (event.userInfo?[AVAudioSessionInterruptionTypeKey] as? NSNumber)?.uintValue
            guard type == AVAudioSession.InterruptionType.began.rawValue else { return }
            MainActor.assumeIsolated { self?.stop() }
        })
        observers.append(center.addObserver(forName: AVAudioSession.mediaServicesWereResetNotification,
                                            object: session, queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                self?.stop()
                self?.refreshRoute(reason: nil)
            }
        })
    }

    deinit {
        for observer in observers { NotificationCenter.default.removeObserver(observer) }
    }

    func play(level: Double) {
        stop()
        guard level.isFinite, (0...1).contains(level),
              let buffer = Self.makeTone(level: level) else {
            notice = "No level available for playback."
            return
        }
        do {
            try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
            try session.setActive(true)
            holdsSession = true
            let route = session.currentRoute
            activeOutputIDs = Set(route.outputs.map(\.uid))
            routeName = Self.describe(route)
            guard !activeOutputIDs.isEmpty else {
                stop()
                notice = "Choose an available audio output."
                return
            }
            let engine = AVAudioEngine()
            let node = AVAudioPlayerNode()
            self.engine = engine
            player = node
            engine.attach(node)
            engine.connect(node, to: engine.mainMixerNode, format: buffer.format)
            try engine.start()
            node.scheduleBuffer(buffer, at: nil, options: [], completionCallbackType: .dataPlayedBack) {
                [weak self, weak node] _ in
                DispatchQueue.main.async {
                    guard let self, let node, self.player === node else { return }
                    self.stop()
                }
            }
            node.play()
            // A hardware reconfiguration can drop the completion callback.
            let deadline = DispatchWorkItem { [weak self, weak node] in
                guard let self, let node, self.player === node else { return }
                self.stop()
            }
            playbackDeadline = deadline
            DispatchQueue.main.asyncAfter(deadline: .now() + 5, execute: deadline)
        } catch {
            stop()
            notice = "Audio output is unavailable. Check the selected output and try again."
        }
    }

    func stop() {
        playbackDeadline?.cancel()
        playbackDeadline = nil
        let previousPlayer = player
        player = nil
        previousPlayer?.stop()
        engine?.stop()
        engine = nil
        activeOutputIDs.removeAll()
        if holdsSession {
            try? session.setActive(false, options: .notifyOthersOnDeactivation)
            holdsSession = false
        }
        notice = nil
    }

    private func refreshRoute(reason: UInt?) {
        let route = session.currentRoute
        routeName = Self.describe(route)
        let deviceRemoved = reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue
        if player != nil, deviceRemoved || activeOutputIDs != Set(route.outputs.map(\.uid)) {
            stop()
            notice = "Audio output changed. Tap again to play on this output."
        }
    }

    private static func describe(_ route: AVAudioSessionRouteDescription) -> String {
        let names = route.outputs.map(\.portName)
        return names.isEmpty ? "System output" : names.joined(separator: ", ")
    }

    private static func makeTone(level: Double) -> AVAudioPCMBuffer? {
        let sampleRate = 44_100.0
        let duration = 0.24
        let frames = Int(sampleRate * duration)
        guard let format = AVAudioFormat(standardFormatWithSampleRate: sampleRate, channels: 1),
              let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)),
              let samples = buffer.floatChannelData?[0] else { return nil }
        buffer.frameLength = AVAudioFrameCount(frames)
        let frequency = 300 + 450 * level
        let fadeFrames = sampleRate * 0.015
        for frame in 0..<frames {
            let fade = min(1, Double(min(frame, frames - frame - 1)) / fadeFrames)
            let phase = 2 * Double.pi * frequency * Double(frame) / sampleRate
            samples[frame] = Float(0.08 * fade * sin(phase))
        }
        return buffer
    }
}

struct SystemAudioRouteControl: UIViewRepresentable {
    func makeUIView(context: Context) -> UIStackView {
        let volume = MPVolumeView(frame: .zero)
        volume.showsRouteButton = false
        let route = AVRoutePickerView(frame: .zero)
        route.prioritizesVideoDevices = false
        let stack = UIStackView(arrangedSubviews: [volume, route])
        stack.alignment = .center
        stack.spacing = 8
        NSLayoutConstraint.activate([
            volume.heightAnchor.constraint(equalToConstant: 32),
            route.widthAnchor.constraint(equalToConstant: 44),
            route.heightAnchor.constraint(equalToConstant: 44)
        ])
        return stack
    }

    func updateUIView(_ uiView: UIStackView, context: Context) {}
}
