@echo off
setlocal
cd /d "%~dp0"

where node >nul 2>nul
if errorlevel 1 goto nonode

if not exist "node_modules" goto install

:run
start "FLETCHER dev server" cmd /k "npm run dev"
echo Waiting for the dev server to start...
ping -n 6 127.0.0.1 >nul
start "" http://localhost:5173/
echo.
echo FLETCHER is running at http://localhost:5173/
echo Close the "FLETCHER dev server" window to stop it.
pause
exit /b 0

:install
echo.
echo First run: installing dependencies. This can take a minute...
call npm install --no-fund --no-audit
if errorlevel 1 goto fail
goto run

:nonode
echo.
echo Node.js is required but was not found on this computer.
echo Install the current LTS from https://nodejs.org/ and run this file again.
echo.
pause
exit /b 1

:fail
echo.
echo Dependency installation failed. Read the messages above, then run this file again.
echo.
pause
exit /b 1
