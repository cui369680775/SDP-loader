@echo off
setlocal

call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul

set "SDKVER=10.0.22621.0"
set "WindowsSdkDir=C:\Program Files (x86)\Windows Kits\10"
set "WindowsSDKLibVersion=%SDKVER%"
set "UCRTVersion=%SDKVER%"
set "UniversalCRTSdkDir=C:\Program Files (x86)\Windows Kits\10"
set "LIB=C:\Program Files (x86)\Windows Kits\10\Lib\%SDKVER%\um\x64;C:\Program Files (x86)\Windows Kits\10\Lib\%SDKVER%\ucrt\x64;%LIB%"
set "INCLUDE=C:\Program Files (x86)\Windows Kits\10\Include\%SDKVER%\um;C:\Program Files (x86)\Windows Kits\10\Include\%SDKVER%\ucrt;C:\Program Files (x86)\Windows Kits\10\Include\%SDKVER%\shared;%INCLUDE%"

cd /d "D:\性能脚本优化\quic-loader\gui-modern\src-tauri"
C:\Users\Administrator\.cargo\bin\cargo.exe check
if errorlevel 1 exit /b 1
C:\Users\Administrator\.cargo\bin\cargo.exe build
exit /b %errorlevel%
