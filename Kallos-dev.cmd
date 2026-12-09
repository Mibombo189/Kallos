@echo off
rem Starts Kallos in development mode (hot reload) with the portable Node.js in .tools\node
set "PATH=%~dp0.tools\node;%PATH%"
cd /d "%~dp0"
call npm run dev
