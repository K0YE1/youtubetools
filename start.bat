@echo off
cd /d "%~dp0"
echo Starting YouTube View Tools at http://127.0.0.1:8765 ...
start "" "http://127.0.0.1:8765"
python server.py
pause
