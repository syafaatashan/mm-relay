@echo off
rem Peluncur mm-relay (durable). Task Scheduler 'MM-Relay' (logon + tiap 3 menit).
setlocal
set DIR=%~dp0
set NODE=C:\Program Files\nodejs\node.exe
if not exist "%NODE%" set NODE=node

for /f "tokens=5" %%P in ('netstat -ano ^| findstr ":8787" ^| findstr "LISTENING"') do (
  echo relay sudah jalan di pid %%P
  exit /b 0
)

if not exist "%DIR%data" mkdir "%DIR%data"
set MM_VAULT_PASSPHRASE_FILE=E:\Deeseek-Harness\keys\seed_pass.txt
set MM_VAULT_FILE=%DIR%data\vault.enc
set MM_REFRESH_LOCK=%DIR%data\refresh.lock
set MM_CRED_FILE=C:\Users\M SYAFA'AT ASHAN\Desktop\.env
set PORT=8787
if exist "%DIR%data\relay-key.txt" set /p MM_RELAY_KEY=<"%DIR%data\relay-key.txt"
set MM_RELAY_KEYS_FILE=%DIR%data\relay-keys.txt

rem --- mode web asli agent.minimax.io ---
set MM_WEB_MODE=1
set MM_MAIN_EMAIL=
set MM_MAIN_PASSWORD=

rem --- laptop hanya cadangan: refresher TUNGGAL milik cloud (MM_REFRESH=0) ---
set MM_REFRESH=0
set MM_STATE_PUSH=0

echo start mm-relay %DATE% %TIME%
"%NODE%" "%DIR%src\server.mjs" >> "%DIR%data\relay.log" 2>> "%DIR%data\relay.err"
endlocal
