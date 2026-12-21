import CryptoKit
import Foundation
import Security
import UserNotifications
import os.log

// Any failure keeps the generic server alert; never log resolved notification content.
final class NotificationService: UNNotificationServiceExtension {
  private let lock = NSLock()
  private var contentHandler: ((UNNotificationContent) -> Void)?
  private var bestAttemptContent: UNMutableNotificationContent?
  private var mailTask: URLSessionDataTask?
  private let log = OSLog(subsystem: "onl.solace.notification-service", category: "nse")

  override func didReceive(
    _ request: UNNotificationRequest,
    withContentHandler contentHandler: @escaping (UNNotificationContent) -> Void
  ) {
    guard let content = request.content.mutableCopy() as? UNMutableNotificationContent else {
      contentHandler(request.content)
      return
    }
    lock.lock()
    self.contentHandler = contentHandler
    bestAttemptContent = content
    lock.unlock()

    let userInfo = request.content.userInfo
    switch userInfo["type"] as? String {
    case "event_reminder":
      resolveEventReminder(userInfo: userInfo)
    case "new_mail":
      resolveNewMail(userInfo: userInfo)
    default:
      complete(nil)
    }
  }

  override func serviceExtensionTimeWillExpire() {
    complete(nil)
  }

  /// Applies `update` (if any) and delivers the content exactly once.
  private func complete(_ update: ((UNMutableNotificationContent) -> Void)?) {
    lock.lock()
    guard let handler = contentHandler, let content = bestAttemptContent else {
      lock.unlock()
      return
    }
    contentHandler = nil
    bestAttemptContent = nil
    let task = mailTask
    mailTask = nil
    update?(content)
    lock.unlock()
    task?.cancel()
    handler(content)
  }

  private func resolveEventReminder(userInfo: [AnyHashable: Any]) {
    guard let eventId = userInfo["eventId"] as? String else {
      complete(nil)
      return
    }
    let rawKeys = SharedKeychain.read(SharedKeychain.notificationKeys)
      .flatMap { $0.data(using: .utf8) }
      .flatMap { try? JSONSerialization.jsonObject(with: $0) as? [String] }
    let bytes = (rawKeys ?? []).prefix(2).compactMap { Base64URL.decode($0) }.filter { $0.count == SolaceCryptoPolicy.keyBytes }
    let keys = bytes.map { SymmetricKey(data: $0) }
    guard !keys.isEmpty else {
      complete(nil)
      return
    }
    let title = (userInfo["enc"] as? String).flatMap {
      NotificationTitleCipher.openWithKeys($0, aad: "notification-title:v1:\(eventId)", keys: keys)
    }
    if title == nil && userInfo["enc"] != nil {
      os_log("reminder title could not be decrypted", log: log, type: .error)
    }
    let startsAt = Self.startText(userInfo: userInfo, eventId: eventId, keys: keys)
    complete { content in
      if let title = title {
        content.title = title
      }
      if let startsAt = startsAt {
        content.body = startsAt
      }
    }
  }

  /// The start time from the reminder's due instant plus the sealed lead, so the visible push never carries it.
  private static func startText(
    userInfo: [AnyHashable: Any], eventId: String, keys: [SymmetricKey]
  ) -> String? {
    guard
      let wire = userInfo["encl"] as? String,
      let due = (userInfo["due"] as? NSNumber)?.doubleValue,
      let plain = NotificationTitleCipher.openWithKeys(
        wire, aad: "notification-lead:v1:\(eventId)", keys: keys),
      let minutes = Int(plain), minutes >= 0
    else {
      return nil
    }
    if minutes == 0 {
      return "Starting now"
    }
    let start = Date(timeIntervalSince1970: due + Double(minutes) * 60)
    // The account's zone and 12/24-hour choice, so the time reads as it does in the app; the device's otherwise.
    let format = SharedKeychain.read(SharedKeychain.reminderFormat).flatMap(ReminderFormat.init(json:))
    let zone = format?.timeZone ?? .current
    let clock = DateFormatter()
    clock.timeZone = zone
    if let template = format?.clockTemplate {
      clock.setLocalizedDateFormatFromTemplate(template)
    } else {
      clock.timeStyle = .short
    }
    var calendar = Calendar.current
    calendar.timeZone = zone
    if calendar.isDateInToday(start) {
      return "Starts at \(clock.string(from: start))"
    }
    let day = DateFormatter()
    day.timeZone = zone
    day.doesRelativeDateFormatting = true
    day.dateStyle = .medium
    return "Starts \(day.string(from: start)) at \(clock.string(from: start))"
  }

  private func resolveNewMail(userInfo: [AnyHashable: Any]) {
    guard
      let jobId = userInfo["notificationJobId"] as? String, !jobId.isEmpty,
      let rawAuth = SharedKeychain.read(SharedKeychain.mailPreviewAuth),
      let auth = MailPreviewAuth(json: rawAuth),
      let request = auth.previewRequest(notificationJobId: jobId)
    else {
      complete(nil)
      return
    }

    let configuration = URLSessionConfiguration.ephemeral
    configuration.timeoutIntervalForRequest = 8
    configuration.timeoutIntervalForResource = 8
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    configuration.urlCache = nil
    let receiver = PreviewResponse { [weak self] data in
      guard let self = self else { return }
      guard
        let data = data,
        let summary = EmailSummary(previewResponse: data)
      else {
        os_log("new mail summary unavailable", log: self.log, type: .error)
        self.complete(nil)
        return
      }
      self.complete { content in
        guard SharedKeychain.read(SharedKeychain.mailPreviewAuth) == rawAuth else { return }
        if let sender = summary.sender {
          content.title = sender
        }
        if let body = summary.subject ?? summary.preview {
          content.body = body
        }
      }
    }
    let session = URLSession(configuration: configuration, delegate: receiver, delegateQueue: nil)
    let task = session.dataTask(with: request)
    lock.lock()
    guard contentHandler != nil else {
      lock.unlock()
      session.invalidateAndCancel()
      return
    }
    mailTask = task
    task.resume()
    lock.unlock()
  }
}

final class PreviewResponse: NSObject, URLSessionDataDelegate {
  private static let limit = 64 * 1024
  private var body = Data()
  private var accepted = false
  private let completion: (Data?) -> Void

  init(completion: @escaping (Data?) -> Void) {
    self.completion = completion
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                  completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
    accepted = (response as? HTTPURLResponse)?.statusCode == 200 && response.expectedContentLength <= Int64(Self.limit)
    completionHandler(accepted ? .allow : .cancel)
  }

  func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
    guard accepted && data.count <= Self.limit - body.count else {
      accepted = false
      body.removeAll()
      dataTask.cancel()
      return
    }
    body.append(data)
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
    completion(error == nil && accepted ? body : nil)
    body.removeAll()
    session.finishTasksAndInvalidate()
  }

  func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                  newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}

/// Mirrors packages/e2ee/src/notification-title.ts: "v1."+b64url(iv12)+"."+b64url(ct||tag), AES-256-GCM, AAD naming the purpose.
enum NotificationTitleCipher {
  enum Failure: Error {
    case malformed
  }

  static func openWithKeys(_ wire: String, aad: String, keys: [SymmetricKey]) -> String? {
    for key in keys {
      if let value = try? open(wire, aad: aad, key: key) { return value }
    }
    return nil
  }

  static func open(_ wire: String, aad: String, key: SymmetricKey) throws -> String {
    let parts = wire.split(separator: ".", omittingEmptySubsequences: false)
    guard
      parts.count == 3, parts[0] == Substring(SolaceCryptoPolicy.notificationVersion),
      let iv = Base64URL.decode(String(parts[1])), iv.count == SolaceCryptoPolicy.ivBytes,
      let sealed = Base64URL.decode(String(parts[2])), sealed.count > SolaceCryptoPolicy.tagBytes
    else {
      throw Failure.malformed
    }
    let box = try AES.GCM.SealedBox(
      nonce: AES.GCM.Nonce(data: iv),
      ciphertext: Data(sealed.prefix(sealed.count - SolaceCryptoPolicy.tagBytes)),
      tag: Data(sealed.suffix(SolaceCryptoPolicy.tagBytes)))
    let plaintext = try AES.GCM.open(
      box, using: key, authenticating: Data(aad.utf8))
    guard let value = String(data: plaintext, encoding: .utf8), !value.isEmpty else {
      throw Failure.malformed
    }
    return value
  }
}

enum Base64URL {
  static func decode(_ value: String) -> Data? {
    var base64 = value
      .replacingOccurrences(of: "-", with: "+")
      .replacingOccurrences(of: "_", with: "/")
    let remainder = base64.count % 4
    if remainder > 0 {
      base64.append(String(repeating: "=", count: 4 - remainder))
    }
    return Data(base64Encoded: base64)
  }
}

enum SharedKeychain {
  static let notificationKeys = "notification_keys_v2"
  static let mailPreviewAuth = "mail_preview_auth_v1"
  static let reminderFormat = "reminder_format"

  /// Mirrors expo-secure-store: service "<service>:no-auth", account = key bytes, access group = App Group.
  private static func itemQuery(_ key: String) -> [String: Any]? {
    guard
      let group = Bundle.main.object(forInfoDictionaryKey: "SolaceAppGroup") as? String,
      let service = Bundle.main.object(forInfoDictionaryKey: "SolaceKeychainService") as? String
    else { return nil }
    let account = Data(key.utf8)
    return [
      kSecClass as String: kSecClassGenericPassword,
      kSecAttrService as String: "\(service):no-auth",
      kSecAttrGeneric as String: account,
      kSecAttrAccount as String: account,
      kSecAttrAccessGroup as String: group,
    ]
  }

  static func read(_ key: String) -> String? {
    guard var query = itemQuery(key) else { return nil }
    query[kSecMatchLimit as String] = kSecMatchLimitOne
    query[kSecReturnData as String] = true
    var item: CFTypeRef?
    guard SecItemCopyMatching(query as CFDictionary, &item) == errSecSuccess,
      let data = item as? Data
    else {
      return nil
    }
    return String(data: data, encoding: .utf8)
  }
}

/// Mirrors writeNotificationExtensionReminderFormat in packages/native-core/src/lib/notification-extension-store.ts.
struct ReminderFormat {
  let timeZone: TimeZone?
  let clockTemplate: String?

  init?(json: String) {
    guard
      let data = json.data(using: .utf8),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      return nil
    }
    self.timeZone = (object["timeZone"] as? String).flatMap { TimeZone(identifier: $0) }
    switch object["timeFormat"] as? String {
    case "12h": self.clockTemplate = "hmma"
    case "24h": self.clockTemplate = "HHmm"
    default: self.clockTemplate = nil
    }
  }
}

struct MailPreviewAuth {
  let apiBaseUrl: String
  let token: String

  init?(json: String) {
    guard
      let data = json.data(using: .utf8),
      let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
      let apiBaseUrl = object["apiBaseUrl"] as? String,
      let origin = URLComponents(string: apiBaseUrl), origin.scheme == "https",
      let host = origin.host, !host.isEmpty,
      origin.user == nil, origin.password == nil, origin.query == nil, origin.fragment == nil,
      origin.path.isEmpty || origin.path == "/",
      let expiresAt = object["expiresAt"] as? String,
      let expiry = Self.expiry(expiresAt), expiry > Date(),
      let token = object["token"] as? String, token.hasPrefix("np1."), token.count <= 2048
    else {
      return nil
    }
    self.apiBaseUrl = apiBaseUrl
    self.token = token
  }

  private static func expiry(_ text: String) -> Date? {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let date = formatter.date(from: text) { return date }
    formatter.formatOptions = [.withInternetDateTime]
    return formatter.date(from: text)
  }

  func previewRequest(notificationJobId: String) -> URLRequest? {
    var base = apiBaseUrl
    while base.hasSuffix("/") {
      base.removeLast()
    }
    guard let url = URL(string: base + "/api/push/mail-preview") else {
      return nil
    }
    let body: [String: Any] = ["notificationJobId": notificationJobId]
    guard let httpBody = try? JSONSerialization.data(withJSONObject: body) else {
      return nil
    }
    var request = URLRequest(
      url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 8)
    request.httpMethod = "POST"
    request.httpBody = httpBody
    request.setValue("application/json", forHTTPHeaderField: "Content-Type")
    request.setValue("application/json", forHTTPHeaderField: "Accept")
    request.setValue("Bearer " + token, forHTTPHeaderField: "Authorization")
    return request
  }
}

struct EmailSummary {
  let sender: String?
  let subject: String?
  let preview: String?

  init?(previewResponse data: Data) {
    guard
      let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    else {
      return nil
    }
    sender = EmailSummary.nonEmpty(root["sender"] as? String)
    subject = EmailSummary.nonEmpty(root["subject"] as? String)
    preview = EmailSummary.nonEmpty(root["preview"] as? String)
  }

  private static func nonEmpty(_ value: String?) -> String? {
    guard let trimmed = value?.trimmingCharacters(in: .whitespacesAndNewlines), !trimmed.isEmpty
    else {
      return nil
    }
    return trimmed
  }
}
