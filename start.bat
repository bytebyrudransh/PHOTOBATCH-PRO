@echo off
title PhotoBatch Pro Starter

echo ==================================================
echo  Stopping all running Python processes...
echo ==================================================

taskkill /F /IM python.exe /T >nul 2>&1
taskkill /F /IM python3.exe /T >nul 2>&1
taskkill /F /IM py.exe /T >nul 2>&1

timeout /t 1 /nobreak >nul

echo ==================================================
echo  Starting PhotoBatch Pro Fresh...
echo ==================================================

cd /d "%~dp0"

where python >nul 2>&1
if %ERRORLEVEL% EQU 0 (
    python app.py
    pause
    exit /b
)

where py >nul 2>&1
if %ERRORLEVEL% EQU 0 (
    py app.py
    pause
    exit /b
)

echo Error: Python was not found in your PATH.
pause
