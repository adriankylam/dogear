import SwiftUI

@main
struct DogearApp: App {
    @StateObject private var session = Session()

    var body: some Scene {
        WindowGroup {
            RootView()
                .environmentObject(session)
                .onOpenURL { session.open(url: $0) }
        }
    }
}

struct RootView: View {
    @EnvironmentObject private var session: Session

    var body: some View {
        if session.link == nil {
            PairView()
        } else {
            PagesView()
        }
    }
}
