@echo off
title Test Nexus - Local Playwright Runner
echo Starting Test Nexus local server on http://localhost:5000 ...
echo Keep this window open while running Playwright tests from Automation Studio.
echo.
cd /d "%~dp0"
node server/index.js
pause
