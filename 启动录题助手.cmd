@echo off
setlocal
cd /d "%~dp0"
if exist "%LOCALAPPDATA%\TiYouJuIntakePreview\library-ai-settings.preview.json" set "QB_LIBRARY_AI_SETTINGS_FILE=%LOCALAPPDATA%\TiYouJuIntakePreview\library-ai-settings.preview.json"
"backend\.venv\Scripts\python.exe" start_question_bank.py --intake-preview
if errorlevel 1 pause
