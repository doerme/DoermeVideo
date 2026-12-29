@echo off
chcp 65001 >nul
cd /d "%~dp0"
set "update="
if not exist node_modules\@embedded-postgres\windows-x64\native\bin\postgres.exe set "update=1"
if not exist node_modules\pinyin-pro\package.json set "update=1"
if not exist node_modules\opencc-js\package.json set "update=1"
if defined update (
  call npm.cmd ci --no-audit --no-fund
  if errorlevel 1 goto failed
)
if not exist dist\index.html set "update=1"
if defined update (
  call npm.cmd run build
  if errorlevel 1 goto failed
)
node server.js --open
if errorlevel 1 goto failed
exit /b 0
:failed
pause
exit /b 1
