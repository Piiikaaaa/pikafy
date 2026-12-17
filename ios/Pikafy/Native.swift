import UIKit

// Las mismas consultas que en Windows hace la app (sin que el navegador las bloquee), con las mismas listas de direcciones permitidas.
enum Native {
    private static let genius = try! NSRegularExpression(pattern: "^https://genius\\.com/[\\w%.\\-]+$")
    private static let deezerPath = try! NSRegularExpression(pattern: "^/(search/artist\\?q=[^&\\s]{1,120}&limit=\\d{1,2}|artist/\\d{1,12}(/(related|top))?\\?limit=\\d{1,3})$")
    private static let ipv4 = try! NSRegularExpression(pattern: "^\\d+\\.\\d+\\.\\d+\\.\\d+$")

    private static func matches(_ re: NSRegularExpression, _ s: String) -> Bool {
        re.firstMatch(in: s, range: NSRange(s.startIndex..., in: s)) != nil
    }

    // Las redirecciones solo pueden ir a https y a una dirección pública con nombre.
    private final class SafeRedirect: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse, newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
            completionHandler(Native.publicHTTPS(request.url) != nil ? request : nil)
        }
    }
    private static let session = URLSession(configuration: .ephemeral, delegate: SafeRedirect(), delegateQueue: nil)

    static func publicHTTPS(_ url: URL?) -> URL? {
        guard let url, url.scheme == "https", url.user == nil, url.password == nil, url.port == nil, let host = url.host?.lowercased(),
              host.contains("."), host != "localhost", !host.hasPrefix("["), !matches(ipv4, host) else { return nil }
        return url
    }

    private static func get(_ url: URL, timeout: TimeInterval, maxBytes: Int, accept: String? = nil) async -> (Data, HTTPURLResponse)? {
        guard publicHTTPS(url) != nil else { return nil }
        var req = URLRequest(url: url, timeoutInterval: timeout)
        if let accept { req.setValue(accept, forHTTPHeaderField: "Accept") }
        guard let (data, resp) = try? await session.data(for: req), let http = resp as? HTTPURLResponse,
              (200..<300).contains(http.statusCode), data.count <= maxBytes else { return nil }
        return (data, http)
    }

    private static func encode(_ s: String) -> String {
        var allowed = CharacterSet.alphanumerics
        allowed.insert(charactersIn: "-_.~")
        return s.addingPercentEncoding(withAllowedCharacters: allowed) ?? ""
    }

    static func run(_ op: String, _ arg: String) async -> Any? {
        switch op {
        case "deezer":
            guard matches(deezerPath, arg), let url = URL(string: "https://api.deezer.com" + arg),
                  let (data, _) = await get(url, timeout: 8, maxBytes: 2_000_000),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any], json["error"] == nil else { return nil }
            return json
        case "lyricsOvh":
            guard let raw = arg.data(using: .utf8), let parts = try? JSONSerialization.jsonObject(with: raw) as? [String], parts.count == 2,
                  let url = URL(string: "https://api.lyrics.ovh/v1/\(encode(parts[0]))/\(encode(parts[1]))"),
                  let (data, _) = await get(url, timeout: 8, maxBytes: 1_000_000),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any] else { return nil }
            return json["lyrics"] as? String
        case "geniusSearch":
            guard let url = URL(string: "https://genius.com/api/search/multi?per_page=5&q=\(encode(arg))"),
                  let (data, _) = await get(url, timeout: 8, maxBytes: 2_000_000, accept: "application/json"),
                  let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
                  let sections = (json["response"] as? [String: Any])?["sections"] as? [[String: Any]] else { return [] as [[String: String]] }
            var hits: [[String: String]] = []
            for section in sections {
                for h in (section["hits"] as? [[String: Any]]) ?? [] {
                    guard h["type"] as? String == "song", let x = h["result"] as? [String: Any], let u = x["url"] as? String, matches(genius, u) else { continue }
                    let artist = ((x["primary_artist"] as? [String: Any])?["name"] as? String) ?? (x["artist_names"] as? String) ?? ""
                    hits.append(["title": (x["title"] as? String) ?? "", "artist": artist, "url": u])
                }
            }
            return Array(hits.prefix(8))
        case "geniusPage":
            guard matches(genius, arg), let url = URL(string: arg), let (data, _) = await get(url, timeout: 10, maxBytes: 6_000_000) else { return nil }
            return String(String(decoding: data, as: UTF8.self).prefix(3_000_000))
        case "artData":
            guard let url = publicHTTPS(URL(string: arg)), let (data, http) = await get(url, timeout: 6, maxBytes: 2_500_000) else { return nil }
            let type = (http.value(forHTTPHeaderField: "Content-Type") ?? "").split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
            guard ["image/jpeg", "image/png", "image/webp", "image/gif", "image/avif"].contains(type), !data.isEmpty else { return nil }
            return "data:\(type);base64,\(data.base64EncodedString())"
        case "openExternal":
            if let url = URL(string: arg), url.scheme == "https" { await MainActor.run { UIApplication.shared.open(url) } }
            return nil
        default:
            return nil
        }
    }
}
