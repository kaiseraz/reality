@echo off
rem Reality starten: Doppelklick genuegt. Beenden mit Strg+C oder Fenster schliessen.
rem Keine runden Klammern in Meldungen innerhalb von if-Bloecken: sie beenden den Block.
setlocal EnableExtensions
title Reality
cd /d "%~dp0"

echo.
echo   Reality wird gestartet ...
echo.

rem --- Voraussetzungen ---------------------------------------------------------
where node >nul 2>nul
if errorlevel 1 (
  echo   [Fehler] Node.js fehlt. Bitte Node 24 installieren: https://nodejs.org
  goto fail
)
where docker >nul 2>nul
if errorlevel 1 (
  echo   [Fehler] Docker fehlt. Bitte Docker Desktop installieren: https://www.docker.com/products/docker-desktop
  goto fail
)

rem --- Docker Desktop starten, falls es nicht laeuft -----------------------------
docker info >nul 2>nul
if not errorlevel 1 goto docker_ok
echo   Docker Desktop wird gestartet, das kann eine Minute dauern ...
if exist "%ProgramFiles%\Docker\Docker\Docker Desktop.exe" (
  start "" "%ProgramFiles%\Docker\Docker\Docker Desktop.exe"
)
set /a tries=0
:wait_docker
timeout /t 3 /nobreak >nul
docker info >nul 2>nul
if not errorlevel 1 goto docker_ok
set /a tries+=1
if %tries% geq 60 (
  echo   [Fehler] Docker antwortet nach 3 Minuten nicht. Bitte Docker Desktop von Hand starten.
  goto fail
)
goto wait_docker
:docker_ok
echo   [ok] Docker laeuft.

rem --- Erster Start: Abhaengigkeiten und Einstellungen ---------------------------
if not exist "node_modules" (
  echo   Erster Start: Pakete werden installiert ...
  call npm install --no-audit --no-fund
  if errorlevel 1 goto fail
)
if not exist ".env" (
  copy /y ".env.example" ".env" >nul
  echo   [ok] Einstellungen angelegt: .env - dort ANTHROPIC_API_KEY eintragen fuer Claude
)

rem --- Datenbank ------------------------------------------------------------------
echo   Datenbank wird gestartet ...
docker compose up -d --wait postgres >nul
if errorlevel 1 (
  echo   [Fehler] Postgres konnte nicht gestartet werden.
  goto fail
)
echo   [ok] Datenbank laeuft.

rem --- Bausteine: Sandboxen, Pruefstand, Festigkeit, Computer der Bots --------------
rem Welche es sind, steht nur in images.mjs. Was da ist, bleibt unberuehrt. Fehlt etwas,
rem das nicht zwingend ist, startet Reality trotzdem und sagt, was dann nicht geht.
echo   Bausteine werden geprueft, beim ersten Start gebaut - das dauert dann laenger ...
node apps\desktop\src\images.mjs
if errorlevel 1 goto fail
echo   [ok] Bausteine geprueft.

rem --- Starten und Browser oeffnen ------------------------------------------------
echo.
echo   Reality laeuft gleich auf  http://localhost:5173
echo   Beim ersten Aufruf legst du dein Konto an (es wird Administrator).
echo   Beenden: dieses Fenster schliessen oder Strg+C.
echo.
start "" /min cmd /c "timeout /t 10 /nobreak >nul & start http://localhost:5173"
call npm run dev
goto end

:fail
echo.
echo   Start abgebrochen. Die Meldung oben nennt den Grund.
pause
exit /b 1

:end
endlocal
