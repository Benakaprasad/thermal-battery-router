@echo off
setlocal enabledelayedexpansion

set "ROOT_DIR=%~dp0"
if "%ROOT_DIR:~-1%"=="\" set "ROOT_DIR=%ROOT_DIR:~0,-1%"
set "BACKEND_DIR=%ROOT_DIR%\backend"
set "FRONTEND_DIR=%ROOT_DIR%\frontend"

if not exist "%BACKEND_DIR%\.venv\Scripts\uvicorn.exe" (
    echo First-time setup: creating Python virtualenv and installing backend dependencies...
    python -m venv "%BACKEND_DIR%\.venv"
    if errorlevel 1 exit /b 1
    "%BACKEND_DIR%\.venv\Scripts\python.exe" -m pip install --upgrade pip
    "%BACKEND_DIR%\.venv\Scripts\pip.exe" install -r "%BACKEND_DIR%\requirements.txt"
    if errorlevel 1 exit /b 1
)

if not exist "%FRONTEND_DIR%\node_modules" (
    echo First-time setup: installing frontend npm packages...
    call npm install --prefix "%FRONTEND_DIR%"
    if errorlevel 1 exit /b 1
)

echo Starting FastAPI backend on port 8000...
start "ThermalRoute Backend" cmd /k ""%BACKEND_DIR%\.venv\Scripts\uvicorn.exe" main:app --app-dir "%BACKEND_DIR%" --host 0.0.0.0 --port 8000"

timeout /t 4 /nobreak >nul

echo Starting Vite frontend on port 5173...
echo Open http://127.0.0.1:5173/ in your browser.
call npm run dev --prefix "%FRONTEND_DIR%" -- --host 0.0.0.0 --port 5173
