import Foundation

/// The whole phone's memory pages, as `vm_statistics64` counts them.
///
/// The counts overlap: `free` already holds the speculative pages (Apple's vm_statistics.h), `external` (file-backed)
/// and `internal` (everything else) split the active, inactive and speculative pages between them, and purgeable pages
/// are internal.
struct SystemMemoryPages {
  var free: UInt64 = 0
  var active: UInt64 = 0
  var inactive: UInt64 = 0
  var speculative: UInt64 = 0
  var purgeable: UInt64 = 0
  var external: UInt64 = 0
  var `internal`: UInt64 = 0

  /// Free, inactive and purgeable. It misses file pages in active use: a model file that was just read stays there
  /// after the model has gone, so a clip was refused 1.1 GB short (iPhone 17 Pro Max, 2027-01-02).
  var withoutActiveFiles: UInt64 { free + inactive + purgeable }

  /// What iOS can hand out: it drops file-backed pages at once, and reads them again from the file when needed.
  /// Free without the speculative pages, which are file pages, so each page counts once. How many of the inactive
  /// pages are file-backed is not reported, so the larger of two counts that are each safe is used, never their sum.
  var available: UInt64 {
    max(withoutActiveFiles, free - min(free, speculative) + purgeable + external)
  }

  var counts: [String: NSNumber] {
    ["free": free, "active": active, "inactive": inactive, "speculative": speculative,
     "purgeable": purgeable, "external": external, "internal": `internal`].mapValues { NSNumber(value: $0) }
  }
}

/// Exposes the REAL per-process memory budget to JS — not a fraction-of-total-RAM
/// guess. `os_proc_available_memory()` returns how many bytes this process can
/// still allocate before jetsam kills it, and it already reflects the
/// increased-memory + extended-virtual-addressing entitlements. This is the only
/// number that means "the OS will actually give us this much".
@objc(DeviceMemoryModule)
class DeviceMemoryModule: NSObject {

  @objc
  static func requiresMainQueueSetup() -> Bool {
    return false
  }

  @objc
  func getMemoryInfo(_ resolve: @escaping RCTPromiseResolveBlock,
                     rejecter reject: @escaping RCTPromiseRejectBlock) {
    // Live headroom before this process is jetsam-killed (bytes). iOS 13+ only.
    var availableBytes = 0
    #if os(iOS)
    if #available(iOS 13.0, *) {
      availableBytes = os_proc_available_memory()
    }
    #endif

    // Current physical footprint (bytes) — useful for diagnostics / the warning UI.
    var footprintBytes: UInt64 = 0
    var info = task_vm_info_data_t()
    var count = mach_msg_type_number_t(
      MemoryLayout<task_vm_info_data_t>.size / MemoryLayout<integer_t>.size)
    let kr = withUnsafeMutablePointer(to: &info) { ptr -> kern_return_t in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(count)) { intPtr in
        task_info(mach_task_self_, task_flavor_t(TASK_VM_INFO), intPtr, &count)
      }
    }
    if kr == KERN_SUCCESS {
      footprintBytes = info.phys_footprint
    }

    // System-wide pages the phone can hand out without killing anything. os_proc_available_memory only reports this app's own limit, so it still says
    // "plenty" while the whole phone is short of pages and the OS kills the app (vm-pageshortage).
    var pages = SystemMemoryPages()
    var vmStats = vm_statistics64_data_t()
    var vmCount = mach_msg_type_number_t(
      MemoryLayout<vm_statistics64_data_t>.size / MemoryLayout<integer_t>.size)
    let vmResult = withUnsafeMutablePointer(to: &vmStats) { ptr -> kern_return_t in
      ptr.withMemoryRebound(to: integer_t.self, capacity: Int(vmCount)) { intPtr in
        host_statistics64(mach_host_self(), HOST_VM_INFO64, intPtr, &vmCount)
      }
    }
    if vmResult == KERN_SUCCESS {
      pages = SystemMemoryPages(
        free: UInt64(vmStats.free_count), active: UInt64(vmStats.active_count),
        inactive: UInt64(vmStats.inactive_count), speculative: UInt64(vmStats.speculative_count),
        purgeable: UInt64(vmStats.purgeable_count), external: UInt64(vmStats.external_page_count),
        internal: UInt64(vmStats.internal_page_count))
    }

    let pageBytes = UInt64(vm_kernel_page_size)

    resolve([
      // The real budget: what this process may still allocate right now.
      "processAvailableBytes": NSNumber(value: Double(availableBytes)),
      // What the whole phone can still hand out (0 when it could not be read).
      "systemAvailableBytes": NSNumber(value: Double(pages.available * pageBytes)),
      // The count before file pages in active use were in it, and every count behind both: for the log.
      "systemWithoutActiveFilesBytes": NSNumber(value: Double(pages.withoutActiveFiles * pageBytes)),
      "pageBytes": NSNumber(value: pageBytes),
      "pages": pages.counts,
      "footprintBytes": NSNumber(value: Double(footprintBytes)),
      // iOS has no system-wide low-memory flag here; the available number is authoritative.
      "lowMemory": false,
    ])
  }
}
