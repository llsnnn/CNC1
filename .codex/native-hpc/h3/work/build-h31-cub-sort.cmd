@echo off
setlocal
call "D:\VisualStudio\VC\Auxiliary\Build\vcvarsall.bat" x64
if errorlevel 1 exit /b 1
chcp 65001 >nul
set "TEMP=%~dp0"
set "TMP=%TEMP%"
"D:\NVIDIA GPU Computing Toolkit\bin\nvcc.exe" -std=c++20 -O3 -arch=sm_86 --fmad=false -Xcompiler=/utf-8,/fp:strict "%~dp0h31-cub-sort.cu" -o "%~dp0h31-cub-sort.exe"
exit /b %ERRORLEVEL%
