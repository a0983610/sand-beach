@echo off
chcp 65001 >nul
rem Double-click to export the playable files into dist\ ; the real work is in export-game.cjs.
rem ASCII only on purpose: cmd.exe mis-parses UTF-8 Chinese in a .cmd/.bat (it splits the line
rem and prints "is not recognized"), same lesson as block-builders. Chinese messages live in the .cjs.
rem Args pass straight through: export-game.cmd --out PATH
setlocal
where node >nul 2>nul || (echo Node.js not found. Install it from https://nodejs.org and try again. & pause & exit /b 1)
node "%~dp0export-game.cjs" %*
echo.
pause
