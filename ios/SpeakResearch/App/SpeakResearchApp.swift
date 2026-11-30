import SwiftUI

@main
struct SpeakResearchApp: App {
    @StateObject private var controller = SpeakController()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            ContentView(controller: controller)
                .onChange(of: scenePhase) { _, phase in
                    if phase == .background || (phase == .inactive && controller.session.isOn) {
                        controller.stop(reason: .backgrounded)
                    }
                }
        }
    }
}
