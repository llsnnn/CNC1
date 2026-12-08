@echo off
setlocal
call "D:\VisualStudio\VC\Auxiliary\Build\vcvarsall.bat" x64
if errorlevel 1 exit /b 1
chcp 65001 >nul
set "PATH=D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin;D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja;%PATH%"
set "TEMP=%~dp0"
set "TMP=%TEMP%"
set "PYTHONDONTWRITEBYTECODE=1"
pushd "%~dp0..\..\..\..\native"
if errorlevel 1 exit /b 2
cmake --preset python-release -B "%~dp0h32-stock-cpu" -DPython_EXECUTABLE=E:/Python3/python.exe
if errorlevel 1 exit /b 3
cmake --build "%~dp0h32-stock-cpu" --parallel 2
if errorlevel 1 exit /b 4
ctest --test-dir "%~dp0h32-stock-cpu" --output-on-failure
exit /b %ERRORLEVEL%
