@echo off
setlocal
set "balance_compiler=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
"%balance_compiler%" /nologo /codepage:65001 /target:winexe /optimize+ /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /out:"%~dp0CodexRelayBalance.exe" "%~dp0BalanceWidget.cs"
if errorlevel 1 exit /b 1
"%balance_compiler%" /nologo /codepage:65001 /target:winexe /optimize+ /r:System.dll /r:System.Windows.Forms.dll /out:"%~dp0OpenCodexWithFees.exe" "%~dp0LaunchWithFees.cs"
exit /b %errorlevel%
