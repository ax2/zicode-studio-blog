@echo off
setlocal
pushd "%~dp0"
set "BLOG_NODE=node.exe"
where.exe node.exe >nul 2>&1
if errorlevel 1 set "BLOG_NODE=%~dp0..\..\tooling\node22\node-v22.20.0-win-x64\node.exe"
"%BLOG_NODE%" "%~dp0standalone\start.mjs" --dev %*
set "BLOG_EXIT=%ERRORLEVEL%"
popd
if not "%BLOG_EXIT%"=="0" pause
exit /b %BLOG_EXIT%
