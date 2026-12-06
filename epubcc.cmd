@echo off
chcp 65001 >nul
node "%~dp0bin\epubcc.js" %*
