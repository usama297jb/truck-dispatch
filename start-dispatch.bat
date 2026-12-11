@echo off
REM Dispatch Desk launcher: starts the backend and frontend, then opens the browser.
cd /d "%~dp0"
start "Dispatch Desk API" /min cmd /c "cd backend && venv\Scripts\python -m uvicorn main:app --port 8000"
start "Dispatch Desk UI" /min cmd /c "cd frontend && npm run dev"
timeout /t 5 /nobreak >nul
start http://localhost:5173
