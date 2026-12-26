import SwiftUI

@main
struct SpeakResearchApp: App {
    @StateObject private var controller = SpeakController()

    var body: some Scene {
        WindowGroup {
            ResearchDashboard(controller: controller)
        }
    }
}
