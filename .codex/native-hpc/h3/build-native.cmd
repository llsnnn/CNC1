@echo on
setlocal
call "D:\VisualStudio\VC\Auxiliary\Build\vcvarsall.bat" x64
if errorlevel 1 exit /b 1
chcp 65001 >nul
set "PATH=D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\CMake\bin;D:\VisualStudio\Common7\IDE\CommonExtensions\Microsoft\CMake\Ninja;%PATH%"
set "TEMP=%~dp0work"
set "TMP=%TEMP%"
set "PYTHONDONTWRITEBYTECODE=1"
if not exist "%TEMP%" mkdir "%TEMP%"
pushd "%~dp0..\..\..\native"
if errorlevel 1 exit /b 2
set "extra="
if "%~1"=="python-debug" set "extra=-DPython_EXECUTABLE=E:/Python3/python.exe"
if "%~1"=="python-release" set "extra=-DPython_EXECUTABLE=E:/Python3/python.exe"
if "%~1"=="cuda-release" set extra="-DCMAKE_CUDA_COMPILER=D:/NVIDIA GPU Computing Toolkit/bin/nvcc.exe" -DBO_CUDA_RESOURCE_REPORT=ON
if "%~1"=="cuda-python-release" set extra="-DCMAKE_CUDA_COMPILER=D:/NVIDIA GPU Computing Toolkit/bin/nvcc.exe" -DBO_CUDA_RESOURCE_REPORT=ON -DPython_EXECUTABLE=E:/Python3/python.exe
cmake --preset "%~1" -B "%~dp0build\%~1" %extra%
if errorlevel 1 exit /b 3
cmake --build "%~dp0build\%~1" --parallel 2
if errorlevel 1 exit /b 4
if "%~2"=="--test" ctest --test-dir "%~dp0build\%~1" --output-on-failure
exit /b %ERRORLEVEL%
