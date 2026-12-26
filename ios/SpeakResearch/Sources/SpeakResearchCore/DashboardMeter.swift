import Foundation

public enum DashboardMeter {
    /// A generated eight-second cycle for exercising the controls without hardware.
    public static func demoLevel(elapsed: TimeInterval) -> Double {
        guard elapsed.isFinite, elapsed >= 0 else { return 0 }
        let phase = elapsed.truncatingRemainder(dividingBy: 8) * .pi / 4
        return 0.4 + 0.25 * sin(phase)
    }

    /// Map radio strength onto a display scale, with -100 dBm at zero and -40 dBm at full scale.
    public static func radioLevel(rssi: Int?) -> Double? {
        guard let rssi, (-127...20).contains(rssi) else { return nil }
        return min(1, max(0, (Double(rssi) + 100) / 60))
    }

    public static func displayLevel(input: Double, gain: Double) -> Double {
        guard input.isFinite, gain.isFinite else { return 0 }
        let boundedGain = min(4, max(0.5, gain))
        return min(1, max(0, input) * boundedGain)
    }
}
