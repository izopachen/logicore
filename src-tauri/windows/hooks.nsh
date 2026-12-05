; Logicore's own touches on Tauri's installer, so it looks and behaves like the Electron one.
; Included near the top of Tauri's template, before its pages are defined.

; the first page: the same words, and the side picture kept at its own shape
!define MUI_WELCOMEPAGE_TEXT "Logicore sets up every Logitech mouse, keyboard, headset and webcam in one place, and with Flow moves them between your computers.$\r$\n$\r$\nClick Next to continue."
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH AspectFitHeight

!macro NSIS_HOOK_PREFINISHPAGE
  !define MUI_FINISHPAGE_RUN_TEXT "Open Logicore"
  ; the uninstaller opens with the same picture; its page goes in here, ahead of Tauri's confirm page
  !define MUI_UNWELCOMEFINISHPAGE_BITMAP "${SIDEBARIMAGE}"
  !define MUI_UNWELCOMEFINISHPAGE_BITMAP_STRETCH AspectFitHeight
  !undef MUI_PAGE_CUSTOMFUNCTION_PRE
  !define MUI_PAGE_CUSTOMFUNCTION_PRE un.SkipIfPassive
  !insertmacro MUI_UNPAGE_WELCOME
  !define MUI_PAGE_CUSTOMFUNCTION_PRE SkipIfPassive
!macroend

!macro NSIS_HOOK_PREINSTALL
  ; the Electron build of Logicore lived here; its settings stay where they are and are read on first start
  IfFileExists "$LOCALAPPDATA\Programs\Logicore\Logicore.exe" 0 +5
    nsExec::Exec 'taskkill /IM Logicore.exe /F'
    Sleep 500
    RMDir /r "$LOCALAPPDATA\Programs\Logicore"
    Delete "$DESKTOP\Logicore.lnk"
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ; Windows keeps the icons it saw before; ask it to look again
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
!macroend
