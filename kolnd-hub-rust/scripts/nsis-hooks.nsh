; nsis-hooks.nsh -- hooks do instalador NSIS do Kolnd Hub (Tauri 2).
;
; Objetivo: antes de instalar o Kolnd Hub Rust, detectar uma instalacao do
; Kolnd Hub Electron (electron-builder/NSIS, per-user em
; %LOCALAPPDATA%\Programs\Kolnd Hub) e desinstala-la silenciosamente.
; A copia dos arquivos do Rust so comeca depois que o desinstalador termina.
;
; Incluido em installer.nsi via bundle.windows.nsis.installerHooks.

!ifndef KOLND_NSIS_HOOKS_INCLUDED
!define KOLND_NSIS_HOOKS_INCLUDED

!include LogicLib.nsh

!define KOLND_UNINSTALL_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall"
!define KOLND_ELECTRON_UNINSTALLER_EXE "Uninstall Kolnd Hub.exe"

; Estado da deteccao / desinstalacao
Var KolndHookFound
Var KolndHookUninstallAttempted
Var KolndHookUninstaller
Var KolndHookInstallDir
Var KolndHookMode
Var KolndHookRegMode

; Leitura do registro (chaves Uninstall)
Var KolndHookRegIndex
Var KolndHookRegKeyName
Var KolndHookRegDisplayName
Var KolndHookRegUninstallString
Var KolndHookRegQuietUninstallString
Var KolndHookRegInstallLocation

; Temporarios dedicados (nao usam $0-$9 para nao alterar o estado do instalador)
Var KolndHookTmp0
Var KolndHookTmp1
Var KolndHookTmp2
Var KolndHookTmp3
Var KolndHookTmpChar
Var KolndHookTmpIndex
Var KolndHookTmpQuoted
Var KolndHookRawCommand
Var KolndHookExtractedPath
Var KolndHookExitCode
Var KolndHookTempUninstaller
Var KolndHookKnownDir
Var KolndHookKnownMode

; Hook chamado pelo template do Tauri dentro de Section Install, depois de
; SetOutPath $INSTDIR e antes de copiar os arquivos do Kolnd Hub Rust.
!macro NSIS_HOOK_PREINSTALL
  Call KolndHookUninstallElectronIfPresent
!macroend

; Extrai o caminho do executavel de uma linha de comando (com ou sem aspas)
; em $KolndHookRawCommand. Saida em $KolndHookExtractedPath.
Function KolndHookExtractPathFromCommand
  StrCpy $KolndHookExtractedPath ""
  StrCpy $KolndHookTmpIndex 0
  StrCpy $KolndHookTmpQuoted "0"
  StrCpy $KolndHookTmpChar $KolndHookRawCommand 1
  ${If} $KolndHookTmpChar == '"'
    StrCpy $KolndHookTmpQuoted "1"
    StrCpy $KolndHookTmpIndex 1
  ${EndIf}

  KolndHookExtractLoop:
    StrCpy $KolndHookTmpChar $KolndHookRawCommand 1 $KolndHookTmpIndex
    StrCmp $KolndHookTmpChar "" KolndHookExtractDone
    ${If} $KolndHookTmpQuoted == "1"
      StrCmp $KolndHookTmpChar '"' KolndHookExtractDone
    ${Else}
      StrCmp $KolndHookTmpChar " " KolndHookExtractDone
    ${EndIf}
    StrCpy $KolndHookExtractedPath "$KolndHookExtractedPath$KolndHookTmpChar"
    IntOp $KolndHookTmpIndex $KolndHookTmpIndex + 1
    Goto KolndHookExtractLoop

  KolndHookExtractDone:
FunctionEnd

; Avalia uma entrada das chaves Uninstall. So considera instalacao Electron:
; - UninstallString/QuietUninstallString com "Uninstall Kolnd Hub.exe";
; - pasta com marcadores do Electron (resources\app.asar ou desinstalador);
; - pasta em um dos caminhos conhecidos do Electron.
; A instalacao NSIS do Rust (uninstall.exe em %LOCALAPPDATA%\Kolnd Hub) e ignorada.
Function KolndHookConsiderRegistryEntry
  ${If} $KolndHookFound == "1"
    Return
  ${EndIf}

  StrCpy $KolndHookTmp0 "0"

  ${If} $KolndHookRegUninstallString != ""
    ${StrCase} $KolndHookTmp1 "$KolndHookRegUninstallString" "l"
    ${StrLoc} $KolndHookTmp2 $KolndHookTmp1 "uninstall kolnd hub.exe" ">"
    ${If} $KolndHookTmp2 != ""
      StrCpy $KolndHookTmp0 "1"
    ${EndIf}
  ${EndIf}

  ${If} $KolndHookTmp0 == "0"
  ${AndIf} $KolndHookRegQuietUninstallString != ""
    ${StrCase} $KolndHookTmp1 "$KolndHookRegQuietUninstallString" "l"
    ${StrLoc} $KolndHookTmp2 $KolndHookTmp1 "uninstall kolnd hub.exe" ">"
    ${If} $KolndHookTmp2 != ""
      StrCpy $KolndHookTmp0 "1"
    ${EndIf}
  ${EndIf}

  ${If} $KolndHookTmp0 == "0"
  ${AndIf} $KolndHookRegInstallLocation != ""
    ${If} ${FileExists} "$KolndHookRegInstallLocation\resources\app.asar"
      StrCpy $KolndHookTmp0 "1"
    ${ElseIf} ${FileExists} "$KolndHookRegInstallLocation\${KOLND_ELECTRON_UNINSTALLER_EXE}"
      StrCpy $KolndHookTmp0 "1"
    ${EndIf}
  ${EndIf}

  ${If} $KolndHookTmp0 == "0"
  ${AndIf} $KolndHookRegInstallLocation != ""
    ${StrCase} $KolndHookTmp2 "$KolndHookRegInstallLocation" "l"

    ${StrCase} $KolndHookTmp3 "$LOCALAPPDATA\Programs\Kolnd Hub" "l"
    ${If} $KolndHookTmp2 == $KolndHookTmp3
      StrCpy $KolndHookTmp0 "1"
    ${Else}
      ${StrCase} $KolndHookTmp3 "$LOCALAPPDATA\kolnd-hub" "l"
      ${If} $KolndHookTmp2 == $KolndHookTmp3
        StrCpy $KolndHookTmp0 "1"
      ${Else}
        ${If} $PROGRAMFILES64 != ""
          ${StrCase} $KolndHookTmp3 "$PROGRAMFILES64\Kolnd Hub" "l"
          ${If} $KolndHookTmp2 == $KolndHookTmp3
            StrCpy $KolndHookTmp0 "1"
          ${EndIf}
        ${EndIf}
        ${If} $KolndHookTmp0 == "0"
          ${StrCase} $KolndHookTmp3 "$PROGRAMFILES\Kolnd Hub" "l"
          ${If} $KolndHookTmp2 == $KolndHookTmp3
            StrCpy $KolndHookTmp0 "1"
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}
  ${EndIf}

  ${If} $KolndHookTmp0 != "1"
    Return
  ${EndIf}

  StrCpy $KolndHookFound "1"
  StrCpy $KolndHookMode "$KolndHookRegMode"
  StrCpy $KolndHookInstallDir "$KolndHookRegInstallLocation"

  StrCpy $KolndHookRawCommand "$KolndHookRegUninstallString"
  ${If} $KolndHookRawCommand == ""
    StrCpy $KolndHookRawCommand "$KolndHookRegQuietUninstallString"
  ${EndIf}
  Call KolndHookExtractPathFromCommand
  StrCpy $KolndHookUninstaller "$KolndHookExtractedPath"

  ${If} $KolndHookUninstaller == ""
  ${AndIf} $KolndHookInstallDir != ""
    StrCpy $KolndHookUninstaller "$KolndHookInstallDir\${KOLND_ELECTRON_UNINSTALLER_EXE}"
  ${EndIf}

  ; Se o caminho extraido nao existe, tenta o nome padrao na pasta.
  ${If} $KolndHookUninstaller != ""
  ${AndIfNot} ${FileExists} "$KolndHookUninstaller"
  ${AndIf} $KolndHookInstallDir != ""
    StrCpy $KolndHookTmp1 "$KolndHookInstallDir\${KOLND_ELECTRON_UNINSTALLER_EXE}"
    ${If} ${FileExists} "$KolndHookTmp1"
      StrCpy $KolndHookUninstaller "$KolndHookTmp1"
    ${EndIf}
  ${EndIf}

  ; Deriva a pasta do instalador a partir do desinstalador, se preciso.
  ${If} $KolndHookInstallDir == ""
  ${AndIf} $KolndHookUninstaller != ""
    ${GetParent} "$KolndHookUninstaller" $KolndHookInstallDir
  ${EndIf}
FunctionEnd

!macro KOLND_HOOK_SCAN_REGISTRY ROOT PREFIX MODE
  StrCpy $KolndHookRegIndex 0
  StrCpy $KolndHookRegMode "${MODE}"
  KolndHookRegLoop_${PREFIX}:
    EnumRegKey $KolndHookRegKeyName ${ROOT} "${KOLND_UNINSTALL_KEY}" $KolndHookRegIndex
    StrCmp $KolndHookRegKeyName "" KolndHookRegDone_${PREFIX}
    IntOp $KolndHookRegIndex $KolndHookRegIndex + 1

    ReadRegStr $KolndHookRegDisplayName ${ROOT} "${KOLND_UNINSTALL_KEY}\$KolndHookRegKeyName" "DisplayName"
    ${If} $KolndHookRegDisplayName == ""
      Goto KolndHookRegLoop_${PREFIX}
    ${EndIf}

    ; electron-builder usa "Kolnd Hub <versao>" (as vezes so "Kolnd Hub").
    ${StrCase} $KolndHookTmp0 "$KolndHookRegDisplayName" "l"
    StrCpy $KolndHookTmp1 $KolndHookTmp0 9
    ${If} $KolndHookTmp1 != "kolnd hub"
      Goto KolndHookRegLoop_${PREFIX}
    ${EndIf}

    ReadRegStr $KolndHookRegUninstallString ${ROOT} "${KOLND_UNINSTALL_KEY}\$KolndHookRegKeyName" "UninstallString"
    ReadRegStr $KolndHookRegQuietUninstallString ${ROOT} "${KOLND_UNINSTALL_KEY}\$KolndHookRegKeyName" "QuietUninstallString"
    ReadRegStr $KolndHookRegInstallLocation ${ROOT} "${KOLND_UNINSTALL_KEY}\$KolndHookRegKeyName" "InstallLocation"

    Call KolndHookConsiderRegistryEntry
    ${If} $KolndHookFound == "1"
      Goto KolndHookRegDone_${PREFIX}
    ${EndIf}
    Goto KolndHookRegLoop_${PREFIX}
  KolndHookRegDone_${PREFIX}:
!macroend

Function KolndHookScanRegistryHKCU
  !insertmacro KOLND_HOOK_SCAN_REGISTRY HKCU HKCU "/currentuser"
FunctionEnd

Function KolndHookScanRegistryHKLM
  !insertmacro KOLND_HOOK_SCAN_REGISTRY HKLM HKLM "/allusers"
FunctionEnd

; Executa o desinstalador do Electron em modo silencioso e espera terminar.
; Copia o executavel para %TEMP% (como o proprio electron-builder faz) e usa
; _?=<pasta> para o NSIS nao relancar o desinstalador em segundo plano.
Function KolndHookRunElectronUninstaller
  ${If} $KolndHookUninstaller == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$KolndHookUninstaller"
    Return
  ${EndIf}

  StrCpy $KolndHookUninstallAttempted "1"
  DetailPrint "Removendo o Kolnd Hub Electron antes de instalar o Kolnd Hub..."

  StrCpy $KolndHookTempUninstaller "$TEMP\KolndHubElectronUninstaller.exe"
  Delete "$KolndHookTempUninstaller"
  ClearErrors
  CopyFiles /SILENT "$KolndHookUninstaller" "$KolndHookTempUninstaller"

  StrCpy $KolndHookExitCode "0"
  ${If} ${FileExists} "$KolndHookTempUninstaller"
    ${If} $KolndHookInstallDir != ""
      ExecWait '"$KolndHookTempUninstaller" /S $KolndHookMode _?=$KolndHookInstallDir' $KolndHookExitCode
    ${Else}
      ExecWait '"$KolndHookTempUninstaller" /S $KolndHookMode' $KolndHookExitCode
    ${EndIf}
    Delete "$KolndHookTempUninstaller"
  ${Else}
    ; Fallback: executa no lugar se a copia para %TEMP% falhar.
    ${If} $KolndHookInstallDir != ""
      ExecWait '"$KolndHookUninstaller" /S $KolndHookMode _?=$KolndHookInstallDir' $KolndHookExitCode
    ${Else}
      ExecWait '"$KolndHookUninstaller" /S $KolndHookMode' $KolndHookExitCode
    ${EndIf}
  ${EndIf}
FunctionEnd

; Trata uma pasta candidata do Electron. Se houver desinstalador e ainda nao
; rodamos nenhum, executa em silencio; caso contrario (ou se sobrar resto),
; remove a pasta.
Function KolndHookHandleKnownDir
  ${If} $KolndHookKnownDir == ""
    Return
  ${EndIf}
  ${IfNot} ${FileExists} "$KolndHookKnownDir\*.*"
    Return
  ${EndIf}

  StrCpy $KolndHookFound "1"

  ${If} $KolndHookUninstallAttempted != "1"
    StrCpy $KolndHookUninstaller "$KolndHookKnownDir\${KOLND_ELECTRON_UNINSTALLER_EXE}"
    ${If} ${FileExists} "$KolndHookUninstaller"
      StrCpy $KolndHookInstallDir "$KolndHookKnownDir"
      StrCpy $KolndHookMode "$KolndHookKnownMode"
      Call KolndHookRunElectronUninstaller
    ${EndIf}
  ${EndIf}

  ${If} ${FileExists} "$KolndHookKnownDir\*.*"
    RMDir /r "$KolndHookKnownDir"
  ${EndIf}
FunctionEnd

Function KolndHookUninstallElectronIfPresent
  StrCpy $KolndHookFound "0"
  StrCpy $KolndHookUninstallAttempted "0"
  StrCpy $KolndHookUninstaller ""
  StrCpy $KolndHookInstallDir ""
  StrCpy $KolndHookMode "/currentuser"
  StrCpy $KolndHookKnownDir ""
  StrCpy $KolndHookKnownMode "/currentuser"

  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}

  ; 1) Registro: HKCU (per-user) e depois HKLM (per-machine).
  Call KolndHookScanRegistryHKCU
  ${If} $KolndHookFound != "1"
    Call KolndHookScanRegistryHKLM
  ${EndIf}

  ${If} $KolndHookFound == "1"
    Call KolndHookRunElectronUninstaller
  ${EndIf}

  ; 2) Caminhos comuns (tambem cobre instalacao sem chave de registro).
  StrCpy $KolndHookKnownDir "$LOCALAPPDATA\Programs\Kolnd Hub"
  StrCpy $KolndHookKnownMode "/currentuser"
  Call KolndHookHandleKnownDir

  StrCpy $KolndHookKnownDir "$LOCALAPPDATA\kolnd-hub"
  StrCpy $KolndHookKnownMode "/currentuser"
  Call KolndHookHandleKnownDir

  ${If} $PROGRAMFILES64 != ""
    StrCpy $KolndHookKnownDir "$PROGRAMFILES64\Kolnd Hub"
    StrCpy $KolndHookKnownMode "/allusers"
    Call KolndHookHandleKnownDir
  ${EndIf}

  StrCpy $KolndHookKnownDir "$PROGRAMFILES\Kolnd Hub"
  StrCpy $KolndHookKnownMode "/allusers"
  Call KolndHookHandleKnownDir

  ; 3) Remove restos da pasta registrada, se o desinstalador nao apagou tudo.
  ${If} $KolndHookInstallDir != ""
  ${AndIf} ${FileExists} "$KolndHookInstallDir\*.*"
    RMDir /r "$KolndHookInstallDir"
  ${EndIf}

  Return
FunctionEnd

!endif ; KOLND_NSIS_HOOKS_INCLUDED
