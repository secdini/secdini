import Foundation

/// Hops to the main actor while preserving submission order.
///
/// The capture queue produces a strict sequence of state changes (event opened,
/// event updated, event closed). `Task { @MainActor }` does not guarantee those
/// arrive in order; `DispatchQueue.main.async` does, and `assumeIsolated` gives
/// the compiler the isolation guarantee it wants.
@inline(__always)
func onMain(_ body: @escaping @MainActor () -> Void) {
    DispatchQueue.main.async {
        MainActor.assumeIsolated(body)
    }
}
