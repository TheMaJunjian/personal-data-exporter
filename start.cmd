@echo off
setlocal DisableDelayedExpansion
call "%~dp0platforms\zhihu\start.cmd" %*
exit /b %errorlevel%
