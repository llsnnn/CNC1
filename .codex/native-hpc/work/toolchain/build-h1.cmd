@echo on
setlocal
call "D:\VisualStudio\VC\Auxiliary\Build\vcvarsall.bat" x64
if errorlevel 1 exit /b 1
chcp 65001 >nul
set "PATH=D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin;D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja;%PATH%"
set "TEMP=%~dp0"
set "TMP=%~dp0"
set "PYTHONDONTWRITEBYTECODE=1"
pushd "%~dp0..\..\..\..\native"
if errorlevel 1 exit /b 2
if "%~1"=="python-debug" (set "pythonarg=-DPython_EXECUTABLE=E:/Python3/python.exe")
if "%~1"=="python-release" (set "pythonarg=-DPython_EXECUTABLE=E:/Python3/python.exe")
if "%~1"=="cuda-python-release" (set "pythonarg=-DPython_EXECUTABLE=E:/Python3/python.exe")
cmake --preset %1 %pythonarg% %2
if errorlevel 1 exit /b 3
cmake --build --preset %1 --parallel 2
if errorlevel 1 exit /b 4
ctest --preset %1
exit /b %ERRORLEVEL%
