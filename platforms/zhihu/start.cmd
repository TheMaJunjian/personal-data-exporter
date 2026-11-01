@echo off
setlocal DisableDelayedExpansion
if /i "%~1"=="--window" goto window
if not "%~1"=="" goto arguments
start "Zhihu Personal Exporter" "%ComSpec%" /d /k ""%~f0" --window"
if errorlevel 1 goto start_failed
exit /b 0
:window
title Zhihu Personal Exporter
chcp 65001 >nul
pushd "%~dp0"
if errorlevel 1 goto path_failed
if not exist "scripts\launcher.mjs" goto incomplete
if not exist "package-lock.json" goto incomplete
"%SystemRoot%\System32\where.exe" node.exe >nul 2>&1
if errorlevel 1 goto need_node
node.exe -e "if(Number(process.versions.node.split('.')[0])<24)process.exit(1)" >nul 2>&1
if errorlevel 1 goto need_node
node.exe "scripts\launcher.mjs"
echo.
echo The launcher has stopped. This window stays open so errors remain visible.
echo You may close this window, or double-click start.cmd to start again.
popd
exit /b
:arguments
pushd "%~dp0"
if errorlevel 1 exit /b 1
node.exe "scripts\launcher.mjs" %*
set "ZH_EXPORTER_EXIT=%errorlevel%"
popd
exit /b %ZH_EXPORTER_EXIT%
:incomplete
echo.
echo The program folder is incomplete, or the ZIP has not been fully extracted.
echo Close the ZIP window, choose Extract All, then open start.cmd in that folder.
popd
exit /b 3
:need_node
echo.
echo Node.js 24 or newer is required. Download it from https://nodejs.org/
echo Install Node.js, then close this window and double-click start.cmd again.
popd
exit /b 2
:path_failed
echo.
echo The program folder could not be opened. Extract all files to a local folder.
exit /b 4
:start_failed
echo.
echo A program window could not be opened. Please run start.cmd from a local folder.
pause
exit /b 5
