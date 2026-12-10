@echo off
cd /d "%~dp0"
where npm >nul 2>nul || (echo Instala Node.js LTS desde https://nodejs.org y vuelve a abrir este archivo. & pause & exit /b 1)
call npm install || (echo Fallo al instalar. & pause & exit /b 1)
call npm run dist || (echo Fallo al crear el programa. & pause & exit /b 1)
echo.
echo Listo. Tu programa esta en la carpeta dist.
start "" dist
pause
