@echo off
rem Chrome launches this to run the Jotkey updater (see native-host.ps1).
powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "%~dp0native-host.ps1" %*
