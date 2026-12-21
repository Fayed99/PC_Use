import Foundation
import AppKit
import ApplicationServices
import CryptoKit

// MARK: - Bounds & Constants

private let maxInputBytes = 262_144
private let maxTextLength = 1024
private let maxNameLength = 200
private let maxDepth = 12
private let maxNodesVisited = 1500
private let maxElementsReturned = 150
private let maxChildrenPerNode = 100
private let maxAppsReturned = 200
private let maxInstalledReturned = 500

private let editableRoles: Set<String> = [
    "AXTextField",
    "AXTextArea",
    "AXComboBox",
    "AXSearchField"
]

// MARK: - JSON Models

private struct RequestPayload: Decodable {
    let action: String?
    let appId: String?
    let elementId: String?
    let text: String?
}

private struct ErrorResponse: Encodable {
    let error: String
}

private struct OkResponse: Encodable {
    let ok: Bool
}

private struct AppEntry: Encodable {
    let id: String
    let name: String
    let pid: Int32
}

private struct ListResponse: Encodable {
    let apps: [AppEntry]
    let installed: [String]
}

private struct ElementEntry: Encodable {
    let id: String
    let role: String
    let name: String
    let clickable: Bool
    let editable: Bool
}

private struct InspectResponse: Encodable {
    let elements: [ElementEntry]
}

// MARK: - Helpers

private func writeJSON<T: Encodable>(_ payload: T) {
    let encoder = JSONEncoder()
    encoder.outputFormatting = [.sortedKeys]
    guard let data = try? encoder.encode(payload) else {
        let fallback = Data("{\"error\":\"Failed to encode JSON response.\"}\n".utf8)
        FileHandle.standardOutput.write(fallback)
        return
    }
    FileHandle.standardOutput.write(data)
    FileHandle.standardOutput.write(Data("\n".utf8))
}

private func fail(_ message: String) -> Never {
    writeJSON(ErrorResponse(error: message))
    exit(0)
}

private func readBoundedStdin() -> Data? {
    let handle = FileHandle.standardInput
    var buffer = Data()
    while true {
        let chunk = handle.readData(ofLength: 65_536)
        if chunk.isEmpty { break }
        if buffer.count + chunk.count > maxInputBytes {
            return nil
        }
        buffer.append(chunk)
    }
    return buffer
}

private func sha256Hex(_ input: String) -> String {
    let digest = SHA256.hash(data: Data(input.utf8))
    return digest.map { String(format: "%02x", $0) }.joined()
}

private func isValidHexId(_ value: String?) -> Bool {
    guard let s = value, s.count == 64 else { return false }
    for byte in s.utf8 {
        let isDigit = byte >= 48 && byte <= 57
        let isLowerHex = byte >= 97 && byte <= 102
        if !isDigit && !isLowerHex { return false }
    }
    return true
}

private func sanitizeLabel(_ raw: String) -> String {
    let collapsed = raw
        .components(separatedBy: .whitespacesAndNewlines)
        .filter { !$0.isEmpty }
        .joined(separator: " ")
    if collapsed.count <= maxNameLength { return collapsed }
    return String(collapsed.prefix(maxNameLength))
}

// MARK: - Application Discovery & Verification

private struct RunningTarget {
    let app: NSRunningApplication
    let id: String
    let name: String
    let pid: pid_t
}

private func computeAppId(pid: pid_t, launchDate: Date, executablePath: String) -> String {
    let launchMicros = Int64((launchDate.timeIntervalSince1970 * 1_000_000.0).rounded())
    return sha256Hex("\(pid)\u{0}\(launchMicros)\u{0}\(executablePath)")
}

private func listRunningTargets() -> [RunningTarget] {
    let selfPid = ProcessInfo.processInfo.processIdentifier
    var targets: [RunningTarget] = []

    for app in NSWorkspace.shared.runningApplications {
        let pid = app.processIdentifier
        guard pid > 0, pid != selfPid, !app.isTerminated else { continue }
        guard app.activationPolicy == .regular else { continue }
        guard let launchDate = app.launchDate else { continue }
        guard let execPath = app.executableURL?.path, !execPath.isEmpty else { continue }
        let rawName = app.localizedName ?? app.bundleURL?.deletingPathExtension().lastPathComponent ?? ""
        let name = sanitizeLabel(rawName)
        guard !name.isEmpty else { continue }

        let id = computeAppId(pid: pid, launchDate: launchDate, executablePath: execPath)
        targets.append(RunningTarget(app: app, id: id, name: name, pid: pid))
    }

    targets.sort { lhs, rhs in
        if lhs.name != rhs.name { return lhs.name.localizedCaseInsensitiveCompare(rhs.name) == .orderedAscending }
        return lhs.pid < rhs.pid
    }
    if targets.count > maxAppsReturned {
        return Array(targets.prefix(maxAppsReturned))
    }
    return targets
}

private func listInstalledApps() -> [String] {
    let fm = FileManager.default
    let homeApps = fm.homeDirectoryForCurrentUser.appendingPathComponent("Applications").path
    let dirs = ["/Applications", "/System/Applications", homeApps]
    var names = Set<String>()

    for dir in dirs {
        guard let entries = try? fm.contentsOfDirectory(atPath: dir) else { continue }
        for entry in entries where entry.hasSuffix(".app") {
            let base = String(entry.dropLast(4))
            let cleaned = sanitizeLabel(base)
            if !cleaned.isEmpty {
                names.insert(cleaned)
            }
        }
    }

    let sorted = names.sorted { $0.localizedCaseInsensitiveCompare($1) == .orderedAscending }
    if sorted.count > maxInstalledReturned {
        return Array(sorted.prefix(maxInstalledReturned))
    }
    return sorted
}

private func resolveApp(appId: String?) -> RunningTarget {
    guard isValidHexId(appId), let targetId = appId else {
        fail("Invalid appId.")
    }
    let matches = listRunningTargets().filter { $0.id == targetId }
    if matches.isEmpty {
        fail("Application not found or stale.")
    }
    if matches.count > 1 {
        fail("Ambiguous application target.")
    }
    return matches[0]
}

private func verifySameTarget(_ target: RunningTarget, element: AXUIElement) -> Bool {
    guard !target.app.isTerminated else { return false }
    guard target.app.processIdentifier == target.pid else { return false }
    guard let launchDate = target.app.launchDate, let execPath = target.app.executableURL?.path else {
        return false
    }
    guard computeAppId(pid: target.pid, launchDate: launchDate, executablePath: execPath) == target.id else {
        return false
    }
    var elementPid: pid_t = 0
    let pidErr = AXUIElementGetPid(element, &elementPid)
    return pidErr == .success && elementPid == target.pid
}

// MARK: - AXUIElement Helpers

private func axString(_ element: AXUIElement, _ attr: String) -> String? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success, let str = value as? String else { return nil }
    return str
}

private func axBool(_ element: AXUIElement, _ attr: String) -> Bool? {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success, let num = value as? NSNumber else { return nil }
    return num.boolValue
}

private func axElements(_ element: AXUIElement, _ attr: String) -> [AXUIElement] {
    var value: CFTypeRef?
    let err = AXUIElementCopyAttributeValue(element, attr as CFString, &value)
    guard err == .success, let arr = value as? [AXUIElement] else { return [] }
    if arr.count > maxChildrenPerNode {
        return Array(arr.prefix(maxChildrenPerNode))
    }
    return arr
}

private func axActionNames(_ element: AXUIElement) -> [String] {
    var names: CFArray?
    let err = AXUIElementCopyActionNames(element, &names)
    guard err == .success, let list = names as? [String] else { return [] }
    return list
}

private func axIsAttributeSettable(_ element: AXUIElement, _ attr: String) -> Bool {
    var settable: DarwinBoolean = false
    let err = AXUIElementIsAttributeSettable(element, attr as CFString, &settable)
    return err == .success && settable.boolValue
}

private func isSecureElement(_ element: AXUIElement, role: String, subrole: String) -> Bool {
    if role == "AXSecureTextField" || subrole == "AXSecureTextField" {
        return true
    }
    if role.localizedCaseInsensitiveContains("Secure") || subrole.localizedCaseInsensitiveContains("Secure") {
        return true
    }
    return false
}

private func elementName(_ element: AXUIElement) -> String {
    let attrs = [
        kAXTitleAttribute,
        kAXDescriptionAttribute,
        kAXPlaceholderValueAttribute,
        kAXHelpAttribute
    ]
    for attr in attrs {
        if let raw = axString(element, attr) {
            let cleaned = sanitizeLabel(raw)
            if !cleaned.isEmpty { return cleaned }
        }
    }
    return ""
}

private func computeElementId(appId: String, identifier: String, role: String, name: String) -> String {
    return sha256Hex("el\u{0}\(appId)\u{0}\(identifier)\u{0}\(role)\u{0}\(name)")
}

private struct ScannedNode {
    let element: AXUIElement
    let id: String
    let role: String
    let name: String
    let identifier: String
    let clickable: Bool
    let editable: Bool
}

private func scanAppElements(target: RunningTarget) -> [ScannedNode] {
    let appElement = AXUIElementCreateApplication(target.pid)
    var roots = axElements(appElement, kAXWindowsAttribute)
    if roots.isEmpty {
        roots = axElements(appElement, kAXChildrenAttribute)
    }

    var visited = 0
    var results: [ScannedNode] = []
    var stack: [(AXUIElement, Int)] = roots.reversed().map { ($0, 0) }

    while let (node, depth) = stack.popLast() {
        if visited >= maxNodesVisited { break }
        visited += 1

        var nodePid: pid_t = 0
        if AXUIElementGetPid(node, &nodePid) != .success || nodePid != target.pid {
            continue
        }

        let role = axString(node, kAXRoleAttribute) ?? ""
        let subrole = axString(node, kAXSubroleAttribute) ?? ""

        // Never inspect, descend into, or interact with secure inputs.
        if isSecureElement(node, role: role, subrole: subrole) {
            continue
        }

        let identifier = sanitizeLabel(axString(node, kAXIdentifierAttribute) ?? "")
        let name = elementName(node)
        let enabled = axBool(node, kAXEnabledAttribute) ?? true

        let actions = axActionNames(node)
        let clickable = enabled && actions.contains(kAXPressAction)
        let editable = enabled && editableRoles.contains(role) && axIsAttributeSettable(node, kAXValueAttribute)

        if (clickable || editable) && !role.isEmpty && !identifier.isEmpty {
            let id = computeElementId(appId: target.id, identifier: identifier, role: role, name: name)
            results.append(ScannedNode(
                element: node,
                id: id,
                role: role,
                name: name,
                identifier: identifier,
                clickable: clickable,
                editable: editable
            ))
        }

        if depth < maxDepth {
            let children = axElements(node, kAXChildrenAttribute)
            for child in children.reversed() {
                stack.append((child, depth + 1))
            }
        }
    }

    return results
}

// MARK: - Actions

private func requireAccessibilityPermission() {
    // Check trust state only; never pass prompt options.
    if !AXIsProcessTrusted() {
        fail("Accessibility permission is required. Enable PC Use in System Settings > Privacy & Security > Accessibility.")
    }
}

private func handleList() {
    let running = listRunningTargets().map { AppEntry(id: $0.id, name: $0.name, pid: $0.pid) }
    let installed = listInstalledApps()
    writeJSON(ListResponse(apps: running, installed: installed))
}

private func handleInspect(appId: String?) {
    requireAccessibilityPermission()
    let target = resolveApp(appId: appId)
    let scanned = scanAppElements(target: target)

    var counts: [String: Int] = [:]
    for node in scanned {
        counts[node.id, default: 0] += 1
    }

    // Only expose uniquely addressable elements (fail closed on ambiguous duplicates).
    var elements: [ElementEntry] = []
    for node in scanned where counts[node.id] == 1 {
        elements.append(ElementEntry(
            id: node.id,
            role: node.role,
            name: node.name,
            clickable: node.clickable,
            editable: node.editable
        ))
        if elements.count >= maxElementsReturned { break }
    }

    writeJSON(InspectResponse(elements: elements))
}

private func resolveUniqueElement(target: RunningTarget, elementId: String?) -> ScannedNode {
    guard isValidHexId(elementId), let wantedId = elementId else {
        fail("Invalid elementId.")
    }
    let matches = scanAppElements(target: target).filter { $0.id == wantedId }
    if matches.isEmpty {
        fail("Element not found or stale.")
    }
    if matches.count > 1 {
        fail("Ambiguous element target.")
    }
    return matches[0]
}

private func handleClick(appId: String?, elementId: String?) {
    requireAccessibilityPermission()
    let target = resolveApp(appId: appId)
    let match = resolveUniqueElement(target: target, elementId: elementId)

    let role = axString(match.element, kAXRoleAttribute) ?? ""
    let subrole = axString(match.element, kAXSubroleAttribute) ?? ""
    if isSecureElement(match.element, role: role, subrole: subrole) {
        fail("Secure input elements are excluded.")
    }
    guard match.clickable else {
        fail("Target element is not clickable.")
    }
    guard verifySameTarget(target, element: match.element) else {
        fail("Target process changed or terminated before action.")
    }

    let err = AXUIElementPerformAction(match.element, kAXPressAction as CFString)
    guard err == .success else {
        fail("AXPress action failed with code \(err.rawValue).")
    }
    writeJSON(OkResponse(ok: true))
}

private func handleType(appId: String?, elementId: String?, text: String?) {
    requireAccessibilityPermission()
    guard let value = text else {
        fail("Provide text for type action.")
    }
    if value.count > maxTextLength {
        fail("Text exceeds maximum length of \(maxTextLength) characters.")
    }

    let target = resolveApp(appId: appId)
    let match = resolveUniqueElement(target: target, elementId: elementId)

    let role = axString(match.element, kAXRoleAttribute) ?? ""
    let subrole = axString(match.element, kAXSubroleAttribute) ?? ""
    if isSecureElement(match.element, role: role, subrole: subrole) {
        fail("Secure input elements are excluded.")
    }
    guard match.editable && axIsAttributeSettable(match.element, kAXValueAttribute) else {
        fail("Target element is not editable.")
    }
    guard verifySameTarget(target, element: match.element) else {
        fail("Target process changed or terminated before action.")
    }

    let err = AXUIElementSetAttributeValue(match.element, kAXValueAttribute as CFString, value as CFTypeRef)
    guard err == .success else {
        fail("AXValue update failed with code \(err.rawValue).")
    }
    writeJSON(OkResponse(ok: true))
}

// MARK: - Entry Point

private func runMain() {
    guard let inputData = readBoundedStdin(), !inputData.isEmpty else {
        fail("Provide a single UTF-8 JSON request on stdin (max 256 KiB).")
    }

    let req: RequestPayload
    do {
        req = try JSONDecoder().decode(RequestPayload.self, from: inputData)
    } catch {
        fail("Invalid JSON request.")
    }

    switch req.action {
    case "list":
        handleList()
    case "inspect":
        handleInspect(appId: req.appId)
    case "click":
        handleClick(appId: req.appId, elementId: req.elementId)
    case "type":
        handleType(appId: req.appId, elementId: req.elementId, text: req.text)
    default:
        fail("Unsupported action. Expected list, inspect, click, or type.")
    }
}

runMain()
