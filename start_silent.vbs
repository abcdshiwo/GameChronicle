Option Explicit

Dim WshShell, fso, baseDir, rtPyw, rtPy, rtSp, venvPyw, venvPy, venvSp, launchPy, batPath, args, i, q, cmd, envProc
Set WshShell = CreateObject("WScript.Shell")
Set fso = CreateObject("Scripting.FileSystemObject")

Function HasCoreDeps(spDir)
    HasCoreDeps = fso.FolderExists(spDir & "\fastapi") _
                  And fso.FolderExists(spDir & "\uvicorn") _
                  And fso.FolderExists(spDir & "\PIL") _
                  And fso.FolderExists(spDir & "\win32") _
                  And fso.FolderExists(spDir & "\imageio_ffmpeg") _
                  And fso.FolderExists(spDir & "\edge_tts")
End Function

q = Chr(34)
baseDir = fso.GetParentFolderName(WScript.ScriptFullName)
rtPyw = baseDir & "\runtime\pythonw.exe"
rtPy = baseDir & "\runtime\python.exe"
rtSp = baseDir & "\runtime\Lib\site-packages"
venvPyw = baseDir & "\.venv\Scripts\pythonw.exe"
venvPy = baseDir & "\.venv\Scripts\python.exe"
venvSp = baseDir & "\.venv\Lib\site-packages"
batPath = baseDir & "\start_gamechronicle.bat"

args = ""
For i = 0 To WScript.Arguments.Count - 1
    args = args & " " & q & Replace(WScript.Arguments(i), q, q & q) & q
Next

Set envProc = WshShell.Environment("PROCESS")
envProc("PYTHONUTF8") = "1"
envProc("PYTHONIOENCODING") = "utf-8"
On Error Resume Next
envProc.Remove "PYTHONHOME"
envProc.Remove "PYTHONPATH"
WshShell.CurrentDirectory = baseDir
On Error GoTo 0

launchPy = ""
' Priority 1: Bundled portable runtime (Release package — zero Python install)
If (fso.FileExists(rtPyw) Or fso.FileExists(rtPy)) And HasCoreDeps(rtSp) Then
    If fso.FileExists(rtPyw) Then
        launchPy = rtPyw
    Else
        launchPy = rtPy
    End If
' Priority 2: Local virtual environment (.venv — dev or legacy install)
ElseIf (fso.FileExists(venvPyw) Or fso.FileExists(venvPy)) And HasCoreDeps(venvSp) Then
    If fso.FileExists(venvPyw) Then
        launchPy = venvPyw
    Else
        launchPy = venvPy
    End If
End If

If launchPy <> "" Then
    cmd = q & launchPy & q & " " & q & baseDir & "\main.py" & q & args
    WshShell.Run cmd, 0, False
ElseIf fso.FileExists(batPath) Then
    cmd = "cmd.exe /c " & q & q & batPath & q & args & q
    WshShell.Run cmd, 1, False
Else
    MsgBox "GameChronicle runtime is not initialized and start_gamechronicle.bat was not found." & vbCrLf & _
           "Please re-extract the official Release archive or run start_gamechronicle.bat.", _
           vbExclamation, "GameChronicle"
End If
