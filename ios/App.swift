import AVFAudio
import UIKit

@main
final class AppDelegate: UIResponder, UIApplicationDelegate {
    func application(_ application: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // Spoken chapters play with the ring switch off and while the screen is locked.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        return true
    }

    func application(_ application: UIApplication, configurationForConnecting session: UISceneSession, options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: "Main", sessionRole: session.role)
        c.delegateClass = SceneDelegate.self
        return c
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?
    private var reader: ReaderController? { window?.rootViewController as? ReaderController }

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: scene)
        w.rootViewController = ReaderController()
        w.makeKeyAndVisible()
        window = w
        #if SELFTEST
        if SelfTest.mode != nil, let reader { Task { await SelfTest(reader).run() } }
        #endif
    }

    func sceneWillEnterForeground(_ scene: UIScene) { reader?.wake() }
    func sceneDidEnterBackground(_ scene: UIScene) { reader?.saveBeforeSleep() }
}
