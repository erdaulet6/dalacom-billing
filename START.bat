@echo off
chcp 65001 >nul
title DALACOM - техучёт GPON и УТО
cd /d "%~dp0"

echo.
echo   DALACOM · Технический учёт сети и терминального оборудования
echo   -----------------------------------------------------------

rem Уже запущен? Тогда просто открываем браузер.
powershell -NoProfile -Command "if (Get-NetTCPConnection -LocalPort 4000 -State Listen -ErrorAction SilentlyContinue) { exit 1 } else { exit 0 }"
if errorlevel 1 (
  echo   Дашборд уже работает — открываю браузер.
  start "" "http://localhost:4000"
  timeout /t 3 >nul
  exit /b
)

if not exist node_modules (
  echo   Первый запуск: устанавливаю зависимости...
  call npm.cmd install || goto :fail
)
if not exist dist\index.html (
  echo   Собираю дашборд...
  call npm.cmd run build || goto :fail
)

echo   Запускаю сервер. Браузер откроется через пару секунд.
echo   Вход в левом нижнем углу: admin / admin, затем кнопка «Пульт демо» справа внизу.
echo.
echo   НЕ ЗАКРЫВАЙТЕ это окно, пока идёт показ. Закрыли окно — сервер остановлен.
echo.
start "" cmd /c "timeout /t 3 >nul & start http://localhost:4000"
node --import tsx src\api\server.ts
goto :eof

:fail
echo.
echo   Не получилось запустить. Проверьте, что установлен Node.js 22.13 или новее: https://nodejs.org
pause
