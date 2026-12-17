Option Explicit
Dim sh, fso, base, ps1, logPath, cmd, rc
Set sh = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")
base = fso.GetParentFolderName(WScript.ScriptFullName)
ps1 = base & "\_internal\install.ps1"
If Not fso.FileExists(ps1) Then
  MsgBox "找不到 _internal\install.ps1。" & vbCrLf & "请先把压缩包完整解压，再到解压出来的 wb-pet-share 文件夹里双击本文件。", 16, "WorkBuddy 桌宠安装"
  WScript.Quit 1
End If
If MsgBox("即将把 WorkBuddy 桌宠安装到本机：" & vbCrLf & vbCrLf & _
  "· 程序装到 %LOCALAPPDATA%\wb-pet" & vbCrLf & _
  "· 创建桌面快捷方式「WorkBuddy桌宠」" & vbCrLf & _
  "· 开机自动启动，打开 WorkBuddy 时自动拉起桌宠" & vbCrLf & vbCrLf & _
  "是否继续？", 4 + 32, "WorkBuddy 桌宠安装") <> 6 Then
  WScript.Quit 0
End If
logPath = sh.ExpandEnvironmentStrings("%TEMP%") & "\wb-pet-install.log"
cmd = "cmd /c powershell -NoProfile -ExecutionPolicy Bypass -File """ & ps1 & """ > """ & logPath & """ 2>&1"
rc = sh.Run(cmd, 0, True)
If rc = 0 Then
  MsgBox "安装完成！" & vbCrLf & vbCrLf & "桌宠已启动，桌面也生成了「WorkBuddy桌宠」快捷方式。" & vbCrLf & "以后打开 WorkBuddy 时会自动带起桌宠。" & vbCrLf & vbCrLf & "想改功能/加看板娘，请先看同目录的 README.md。", 64, "WorkBuddy 桌宠安装"
Else
  MsgBox "安装失败（返回码 " & rc & "）。" & vbCrLf & vbCrLf & "请把下面的日志文件发给分享者：" & vbCrLf & logPath & vbCrLf & vbCrLf & "也可以双击 _internal\install.cmd 查看详细报错。", 16, "WorkBuddy 桌宠安装"
End If
