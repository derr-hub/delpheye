package com.delpheye.companion

/**
 * DelphEye's secure link for the background watch: the app's own Rust core (the same `link` crate the PC
 * runs) seals a request to the PC's key and opens the PC's answer. Keys never leave the phone.
 */
object Link {
    init {
        System.loadLibrary("companion_lib")
    }

    /** Seals a request: `{"id":…,"wire":{…}}`, or `{"error":…}`. */
    @JvmStatic external fun request(pc: String, me: String, path: String, body: String): String

    /** The PC's clock (ms), after it refused a request as too far from its own time. */
    @JvmStatic external fun clock(pcNow: Long)

    /** Opens the PC's answer to request `id`: its body, or `{"error":…}`. */
    @JvmStatic external fun answer(id: Long, wire: String): String
}
