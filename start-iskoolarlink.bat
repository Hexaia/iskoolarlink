@echo off
title IskoolarLink server
rem Starts IskoolarLink and opens it in the browser.
rem Close this window (or press Ctrl+C) to stop the system.

cd /d "%~dp0"

rem Is MySQL (XAMPP) running?
tasklist /FI "IMAGENAME eq mysqld.exe" | find /I "mysqld.exe" >nul
if errorlevel 1 (
  echo.
  echo  MySQL is not running.
  echo  Open the XAMPP Control Panel, press Start next to MySQL,
  echo  then double-click this file again.
  echo.
  pause
  exit /b
)

echo.
echo  Starting IskoolarLink... the browser opens in a few seconds.
echo  Keep this window open while you use the system.
echo.

rem Open the browser after 4 seconds, while the server starts.
start "" cmd /c "timeout /t 4 /nobreak >nul & start http://localhost:3000"

call npm start

echo.
echo  The server has stopped.
pause