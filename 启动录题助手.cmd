@echo off
setlocal
cd /d "%~dp0"
"backend\.venv\Scripts\python.exe" start_question_bank.py --intake-preview
if errorlevel 1 pause
