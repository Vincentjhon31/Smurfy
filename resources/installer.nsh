; Electron's sandboxed processes must be able to read the program folder. Some apps (Antigravity, Codex) add a permission
; for their own sandbox to the whole user profile. Folders made there afterwards inherit that entry without the usual
; one for "all application packages", and Electron then refuses to start: https://github.com/microsoft/vscode/issues/349767
; This gives that group the same right it has in Program Files, to read and run, for Smurfy's own program folder only.
; Nothing private is in there: conversations and settings are in another folder. Runs on every install and update.
!macro customInstall
  nsExec::ExecToLog `"$SYSDIR\icacls.exe" "$INSTDIR" /grant *S-1-15-2-1:(OI)(CI)(RX)`
  Pop $0
  ${if} $0 != 0
    DetailPrint "The permission for the sandbox could not be set ($0)."
  ${endIf}
!macroend
