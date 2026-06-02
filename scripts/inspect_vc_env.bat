@echo off
call "C:\Program Files (x86)\Microsoft Visual Studio\2022\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul
if not exist C:\temp mkdir C:\temp
set > C:\temp\inspect_vc_env.out.txt
echo DONE
