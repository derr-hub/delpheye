; DelphEye installer hooks.
;
; The app's data (journal, quarantine, error log) lives in %APPDATA%\com.delpheye.app and
; %LOCALAPPDATA%\com.delpheye.app, which the uninstaller's "delete application data" option
; already removes. All that is left to do here is make sure the sensor helper is not running,
; so its file can be replaced or removed.

; DelphEye's watchdog starts DelphEye again when it is ended without a proper exit, and the installer
; ends it to replace its files: without the proper-exit mark the watchdog restarts it and the install stops
; ("could not close DelphEye"). The mark tells every watchdog, of any version, that this exit is wanted.
!macro DELPHEYE_CALM_WATCHDOG
  CreateDirectory "$LOCALAPPDATA\com.delpheye.app"
  FileOpen $0 "$LOCALAPPDATA\com.delpheye.app\clean-exit" w
  FileWrite $0 "1"
  FileClose $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro DELPHEYE_CALM_WATCHDOG
  nsExec::Exec 'taskkill /IM DelphEye.Sensors.exe /F'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  !insertmacro DELPHEYE_CALM_WATCHDOG
  nsExec::Exec 'taskkill /IM DelphEye.Sensors.exe /F'
  ; "Who is holding this? (DelphEye)" in Explorer's menu goes with DelphEye.
  DeleteRegKey HKCU "Software\Classes\*\shell\DelphEyeWhoHolds"
  DeleteRegKey HKCU "Software\Classes\Directory\shell\DelphEyeWhoHolds"
  DeleteRegKey HKCU "Software\Classes\Drive\shell\DelphEyeWhoHolds"
!macroend
