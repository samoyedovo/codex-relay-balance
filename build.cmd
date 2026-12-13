@echo off
setlocal
set "balance_compiler=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
"%balance_compiler%" /nologo /codepage:65001 /target:winexe /optimize+ /r:System.dll /r:System.Core.dll /r:System.Drawing.dll /r:System.Windows.Forms.dll /r:System.Web.Extensions.dll /out:"%~dp0CodexRelayBalance.exe" "%~dp0BalanceWidget.cs"
exit /b %errorlevel%
