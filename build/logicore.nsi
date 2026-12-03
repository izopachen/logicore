Unicode true
!include "MUI2.nsh"

!define NAME "Logicore"
!define VERSION "0.31.3"
!define PUBLISHER "Ascent Carbon"
!define UNINST "Software\Microsoft\Windows\CurrentVersion\Uninstall\Logicore"

Name "${NAME}"
OutFile "Logicore-Setup-${VERSION}.exe"
InstallDir "$LOCALAPPDATA\Programs\${NAME}"
InstallDirRegKey HKCU "Software\${NAME}" "InstallDir"
RequestExecutionLevel user
SetCompressor /SOLID lzma
BrandingText "${NAME} ${VERSION}"

VIProductVersion "0.31.3.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "CompanyName" "${PUBLISHER}"
VIAddVersionKey "FileDescription" "${NAME} installer"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "${PUBLISHER}"

!define MUI_ABORTWARNING
!define MUI_ICON "icon\logicore.ico"
!define MUI_UNICON "icon\logicore.ico"
; the picture down the side of the first and last pages
!define MUI_WELCOMEFINISHPAGE_BITMAP "sidebar.bmp"
!define MUI_WELCOMEFINISHPAGE_BITMAP_STRETCH AspectFitHeight
!define MUI_UNWELCOMEFINISHPAGE_BITMAP "sidebar.bmp"
!define MUI_UNWELCOMEFINISHPAGE_BITMAP_STRETCH AspectFitHeight
!define MUI_WELCOMEPAGE_TEXT "Logicore sets up every Logitech mouse, keyboard, headset and webcam in one place, and with Flow moves them between your computers.$\r$\n$\r$\nClick Next to continue."
!define MUI_FINISHPAGE_RUN "$INSTDIR\Logicore.exe"
!define MUI_FINISHPAGE_RUN_TEXT "Open Logicore"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_WELCOME
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Section "Install"
  ; a running copy would hold its files open
  nsExec::Exec 'taskkill /IM Logicore.exe /F'
  Sleep 500
  RMDir /r "$INSTDIR"
  ; older versions shipped the app as a loose folder, which would win over the packed one
  RMDir /r "$INSTDIR\resources\app"
  SetOutPath "$INSTDIR"
  File /r "outw\Logicore-win32-x64\*.*"
  WriteUninstaller "$INSTDIR\Uninstall Logicore.exe"
  ; old shortcuts keep the old picture, so they are made fresh
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  CreateShortcut "$SMPROGRAMS\${NAME}.lnk" "$INSTDIR\Logicore.exe" "" "$INSTDIR\Logicore.exe" 0
  CreateShortcut "$DESKTOP\${NAME}.lnk" "$INSTDIR\Logicore.exe" "" "$INSTDIR\Logicore.exe" 0
  ; a copy pinned to the taskbar gets the same treatment
  StrCpy $0 "$APPDATA\Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar\${NAME}.lnk"
  IfFileExists "$0" 0 +3
    Delete "$0"
    CreateShortcut "$0" "$INSTDIR\Logicore.exe" "" "$INSTDIR\Logicore.exe" 0
  ; tell Windows to drop the icons it remembered
  nsExec::Exec '"$SYSDIR\ie4uinit.exe" -show'
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  WriteRegStr HKCU "Software\${NAME}" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "DisplayName" "${NAME}"
  WriteRegStr HKCU "${UNINST}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINST}" "DisplayIcon" "$INSTDIR\Logicore.exe"
  WriteRegStr HKCU "${UNINST}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST}" "UninstallString" '"$INSTDIR\Uninstall Logicore.exe"'
  WriteRegDWORD HKCU "${UNINST}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST}" "NoRepair" 1
SectionEnd

; settings stay in AppData, so a reinstall keeps them
Section "Uninstall"
  nsExec::Exec 'taskkill /IM Logicore.exe /F'
  Sleep 500
  Delete "$SMPROGRAMS\${NAME}.lnk"
  Delete "$DESKTOP\${NAME}.lnk"
  RMDir /r "$INSTDIR"
  DeleteRegKey HKCU "${UNINST}"
  DeleteRegKey HKCU "Software\${NAME}"
SectionEnd
