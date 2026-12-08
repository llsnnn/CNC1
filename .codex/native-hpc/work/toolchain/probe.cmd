@echo on
setlocal
call "D:\VisualStudio\VC\Auxiliary\Build\vcvarsall.bat" x64
if errorlevel 1 exit /b 1
set "TEMP=%~dp0"
set "TMP=%~dp0"
set "probe=%~dp0"
cl /nologo /utf-8 /std:c++20 /EHsc /O2 /fp:strict /Fo"%probe%cpu-probe.obj" /Fe"%probe%cpu-probe.exe" "%probe%cpu-probe.cpp"
if errorlevel 1 exit /b 2
"%probe%cpu-probe.exe"
if errorlevel 1 exit /b 3
nvcc -std=c++20 -arch=sm_86 --fmad=false -Xcompiler=/utf-8 -o "%probe%cuda-probe.exe" "%probe%cuda-probe.cu"
if errorlevel 1 exit /b 4
"%probe%cuda-probe.exe"
exit /b %ERRORLEVEL%
