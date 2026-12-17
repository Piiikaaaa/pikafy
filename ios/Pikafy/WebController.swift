import UIKit
import WebKit

final class WebController: UIViewController, WKNavigationDelegate, WKUIDelegate, WKScriptMessageHandlerWithReply {
    private var web: WKWebView!
    private let retryView = UIStackView()

    override var preferredStatusBarStyle: UIStatusBarStyle { .lightContent }

    override func loadView() {
        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        cfg.mediaTypesRequiringUserActionForPlayback = []
        // Solo la página de Pikafy puede hablar con la parte nativa.
        cfg.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "native")
        web = WKWebView(frame: .zero, configuration: cfg)
        web.navigationDelegate = self
        web.uiDelegate = self
        web.isOpaque = false
        web.backgroundColor = .black
        web.scrollView.backgroundColor = .black
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.allowsBackForwardNavigationGestures = false
        view = web
        buildRetry()
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        load()
    }

    // Siempre se pregunta a la web si hay una versión nueva de la interfaz: así se actualiza sola.
    private func load() {
        retryView.isHidden = true
        web.load(URLRequest(url: APP_URL, cachePolicy: .reloadRevalidatingCacheData, timeoutInterval: 20))
    }

    private func buildRetry() {
        retryView.axis = .vertical
        retryView.alignment = .center
        retryView.spacing = 14
        retryView.isHidden = true
        let label = UILabel()
        label.text = "No se pudo abrir Pikafy.\nComprueba tu conexión a internet."
        label.numberOfLines = 0
        label.textAlignment = .center
        label.textColor = .white
        var conf = UIButton.Configuration.filled()
        conf.title = "Reintentar"
        conf.baseBackgroundColor = UIColor(red: 0.70, green: 0.40, blue: 1.0, alpha: 1)
        conf.baseForegroundColor = .black
        let button = UIButton(configuration: conf, primaryAction: UIAction { [weak self] _ in self?.load() })
        retryView.addArrangedSubview(label)
        retryView.addArrangedSubview(button)
        retryView.translatesAutoresizingMaskIntoConstraints = false
        web.addSubview(retryView)
        NSLayoutConstraint.activate([
            retryView.centerXAnchor.constraint(equalTo: web.centerXAnchor),
            retryView.centerYAnchor.constraint(equalTo: web.centerYAnchor),
            retryView.leadingAnchor.constraint(greaterThanOrEqualTo: web.leadingAnchor, constant: 24),
        ])
    }

    // MARK: Navegación: dentro solo Pikafy; lo demás se abre en Safari.
    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let url = action.request.url else { return decisionHandler(.cancel) }
        if action.targetFrame?.isMainFrame == false { return decisionHandler(.allow) } // el vídeo de YouTube va en un marco
        if url.host == APP_URL.host || url.scheme == "about" { return decisionHandler(.allow) }
        if url.scheme == "https" { UIApplication.shared.open(url) }
        decisionHandler(.cancel)
    }

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let url = navigationAction.request.url, url.scheme == "https" { UIApplication.shared.open(url) }
        return nil
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { retryView.isHidden = false }
    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) { retryView.isHidden = false }
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { load() }

    // MARK: alert / confirm / prompt de la web
    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Vale", style: .default) { _ in completionHandler() })
        present(a, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        let a = UIAlertController(title: nil, message: message, preferredStyle: .alert)
        a.addAction(UIAlertAction(title: "Cancelar", style: .cancel) { _ in completionHandler(false) })
        a.addAction(UIAlertAction(title: "Aceptar", style: .default) { _ in completionHandler(true) })
        present(a, animated: true)
    }
    func webView(_ webView: WKWebView, runJavaScriptTextInputPanelWithPrompt prompt: String, defaultText: String?, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (String?) -> Void) {
        let a = UIAlertController(title: nil, message: prompt, preferredStyle: .alert)
        a.addTextField { $0.text = defaultText }
        a.addAction(UIAlertAction(title: "Cancelar", style: .cancel) { _ in completionHandler(nil) })
        a.addAction(UIAlertAction(title: "Aceptar", style: .default) { _ in completionHandler(a.textFields?.first?.text) })
        present(a, animated: true)
    }

    // MARK: Puente con la web (letras, Deezer, portadas)
    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage, replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.isMainFrame, message.frameInfo.request.url?.host == APP_URL.host,
              let body = message.body as? [String: Any], let op = body["op"] as? String else { return replyHandler(nil, "no permitido") }
        let arg = (body["arg"] as? String) ?? ""
        Task {
            let out = await Native.run(op, arg)
            replyHandler(out ?? NSNull(), nil)
        }
    }
}
