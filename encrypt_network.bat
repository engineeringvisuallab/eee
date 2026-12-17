@echo off
cd /d "%~dp0"
set /p AFIL_PASS=Game password: 
node tools\secure\encrypt_network.mjs
pause
