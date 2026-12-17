import UIKit
import AVFoundation

// La interfaz de Pikafy vive en GitHub Pages: la app solo la muestra y se actualiza sola cada vez que se abre.
// Si algún día cambia el dueño o el nombre del repositorio, hay que cambiar esta dirección y generar otro .ipa.
let APP_URL = URL(string: "https://piiikaaaa.github.io/pikafy/")!

@main
class AppDelegate: UIResponder, UIApplicationDelegate {
    var window: UIWindow?

    func applicationDidBecomeActive(_ application: UIApplication) { try? AVAudioSession.sharedInstance().setActive(true) }

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        // El sonido sale aunque el interruptor de silencio esté activado, como en las apps de música.
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default)
        try? AVAudioSession.sharedInstance().setActive(true)
        // Si una llamada o Siri interrumpen el sonido, se recupera al volver.
        NotificationCenter.default.addObserver(forName: AVAudioSession.interruptionNotification, object: nil, queue: .main) { note in
            if let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, AVAudioSession.InterruptionType(rawValue: raw) == .ended {
                try? AVAudioSession.sharedInstance().setActive(true)
            }
        }
        window = UIWindow(frame: UIScreen.main.bounds)
        window?.backgroundColor = .black
        window?.rootViewController = WebController()
        window?.makeKeyAndVisible()
        return true
    }
}
