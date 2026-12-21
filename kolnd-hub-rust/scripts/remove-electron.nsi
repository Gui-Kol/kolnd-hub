; remove-electron.nsi -- trecho NSIS incluido no instalador do Kolnd Hub Rust.
;
; Objetivo: antes de instalar o Kolnd Hub (Rust/Tauri), detectar e desinstalar
; uma instalacao existente do Kolnd Hub Electron (electron-builder/NSIS):
;   1. Procura no registro (HKCU e HKLM, incluindo Wow6432Node) entradas de
;      desinstalacao cujo nome/desinstalador contenha "Kolnd Hub";
;   2. Se achar um desinstalador valido (e que NAO seja o proprio uninstall.exe
;      do Kolnd Hub Rust), executa-o em modo silencioso com /S e aguarda;
;   3. Se nao houver desinstalador, ou se sobrarem pastas, remove as pastas
;      comuns do Electron (%LOCALAPPDATA%\Programs\Kolnd Hub,
;      %LOCALAPPDATA%\kolnd-hub, %ProgramFiles%\Kolnd Hub,
;      %ProgramFiles(x86)%\Kolnd Hub) com RMDir /r;
;   4. Mostra uma mensagem ao usuario (encontrado/removido ou nada encontrado)
;      e nunca aborta a instalacao se nada for encontrado.
;
; Uso (feito automaticamente por scripts\build-installer.ps1 no installer.nsi
; gerado pelo Tauri):
;   !include "remove-electron.nsi"
;   Function .onInit
;     !insertmacro KOLND_REMOVE_ELECTRON
;     ...
;   FunctionEnd
;
; Os dados do usuario em %APPDATA%\kolnd-hub NAO sao tocados.

!include LogicLib.nsh
!include x64.nsh

Var KolndElectronUninstaller
Var KolndElectronText
Var KolndElectronMatch
Var KolndElectronRemoved

; Verifica se $KolndElectronText contem "Kolnd Hub" (sem diferenciar maiusculas).
; Saida em $KolndElectronMatch (1 = contem, 0 = nao contem). Usa $0..$2.
Function KolndStringContainsKolndHub
  StrCpy $KolndElectronMatch 0
  StrLen $0 $KolndElectronText
  StrCpy $1 0
  ${Do}
    ${If} $1 >= $0
      ${ExitDo}
    ${EndIf}
    StrCpy $2 $KolndElectronText 9 $1
    ${If} $2 == "Kolnd Hub"
      StrCpy $KolndElectronMatch 1
      ${ExitDo}
    ${EndIf}
    IntOp $1 $1 + 1
  ${Loop}
FunctionEnd

; Extrai o caminho do executavel de UninstallString/QuietUninstallString em
; $KolndElectronText (pode vir entre aspas e/ou com argumentos, ex.: /S).
; Saida em $KolndElectronUninstaller. Usa $0..$4.
Function KolndExtractExePath
  StrCpy $KolndElectronUninstaller ""
  StrLen $0 $KolndElectronText
  ${If} $0 == 0
    Return
  ${EndIf}

  ; Pula espacos iniciais.
  StrCpy $1 0
  ${Do}
    ${If} $1 >= $0
      Return
    ${EndIf}
    StrCpy $2 $KolndElectronText 1 $1
    ${If} $2 != " "
      ${ExitDo}
    ${EndIf}
    IntOp $1 $1 + 1
  ${Loop}

  ${If} $2 == '"'
    ; Caminho entre aspas: copia ate a aspa de fechamento.
    IntOp $1 $1 + 1
    StrCpy $3 ""
    ${Do}
      ${If} $1 >= $0
        ${ExitDo}
      ${EndIf}
      StrCpy $2 $KolndElectronText 1 $1
      ${If} $2 == '"'
        ${ExitDo}
      ${EndIf}
      StrCpy $3 "$3$2"
      IntOp $1 $1 + 1
    ${Loop}
    StrCpy $KolndElectronUninstaller $3
  ${Else}
    ; Caminho sem aspas: copia ate o final de ".exe" (descarta argumentos).
    StrCpy $3 ""
    StrCpy $4 0
    ${Do}
      ${If} $1 >= $0
        ${ExitDo}
      ${EndIf}
      StrCpy $2 $KolndElectronText 1 $1
      StrCpy $3 "$3$2"
      IntOp $1 $1 + 1
      IntOp $4 $4 + 1
      ${If} $4 >= 4
        StrCpy $2 $3 4 -4
        ${If} $2 == ".exe"
          ${ExitDo}
        ${EndIf}
      ${EndIf}
    ${Loop}
    StrCpy $KolndElectronUninstaller $3
  ${EndIf}
FunctionEnd

; Procura o desinstalador do Electron em uma chave de Uninstall do registro.
; Usa $R0..$R4 e $0/$1; grava o primeiro desinstalador valido encontrado em
; $KolndElectronUninstaller (nao sobrescreve se ja houver um).
!macro KOLND_SCAN_UNINSTALL_ROOT ROOT SUBKEY LABEL
  StrCpy $R0 0
  kolnd_enum_${LABEL}_loop:
    EnumRegKey $R1 ${ROOT} "${SUBKEY}" $R0
    StrCmp $R1 "" kolnd_enum_${LABEL}_done
    IntOp $R0 $R0 + 1

    ${If} $KolndElectronUninstaller == ""
      ReadRegStr $R2 ${ROOT} "${SUBKEY}\$R1" "DisplayName"
      ReadRegStr $R3 ${ROOT} "${SUBKEY}\$R1" "UninstallString"
      ReadRegStr $R4 ${ROOT} "${SUBKEY}\$R1" "QuietUninstallString"

      StrCpy $KolndElectronMatch 0

      StrCpy $KolndElectronText $R2
      Call KolndStringContainsKolndHub
      ${If} $KolndElectronMatch == 0
        StrCpy $KolndElectronText $R3
        Call KolndStringContainsKolndHub
      ${EndIf}
      ${If} $KolndElectronMatch == 0
        StrCpy $KolndElectronText $R4
        Call KolndStringContainsKolndHub
      ${EndIf}

      ${If} $KolndElectronMatch == 1
        ; Prefere UninstallString; usa QuietUninstallString se estiver vazio.
        ${If} $R3 == ""
          StrCpy $R3 $R4
        ${EndIf}
        ${If} $R3 != ""
          StrCpy $KolndElectronText $R3
          Call KolndExtractExePath
          ${If} $KolndElectronUninstaller != ""
            ; Ignora o desinstalador do proprio Kolnd Hub Rust (uninstall.exe
            ; gerado pelo template NSIS do Tauri), para nao desinstalar o app
            ; novo durante reinstalacao/atualizacao.
            StrLen $0 $KolndElectronUninstaller
            StrCpy $1 ""
            ${If} $0 >= 14
              StrCpy $1 $KolndElectronUninstaller 14 -14
            ${EndIf}
            ${If} $1 == "\uninstall.exe"
              StrCpy $KolndElectronUninstaller ""
            ${Else}
              ${IfNot} ${FileExists} "$KolndElectronUninstaller"
                StrCpy $KolndElectronUninstaller ""
              ${EndIf}
            ${EndIf}
          ${EndIf}
        ${EndIf}
      ${EndIf}
    ${EndIf}

    Goto kolnd_enum_${LABEL}_loop
  kolnd_enum_${LABEL}_done:
!macroend

; Remove uma pasta comum do Electron, se existir. Entrada em $KolndElectronText.
Function KolndRemoveElectronFolder
  ${If} $KolndElectronText == ""
    Return
  ${EndIf}
  ; Protecao: nunca remove a pasta de instalacao do Kolnd Hub Rust.
  ${If} $KolndElectronText == "$LOCALAPPDATA\Kolnd Hub"
    Return
  ${EndIf}
  IfFileExists "$KolndElectronText\*.*" kolnd_folder_exists
  IfFileExists "$KolndElectronText" kolnd_folder_exists
  Goto kolnd_folder_done
  kolnd_folder_exists:
    StrCpy $KolndElectronRemoved 1
    DetailPrint "Removendo pasta do Kolnd Hub (Electron): $KolndElectronText"
    RMDir /r "$KolndElectronText"
  kolnd_folder_done:
FunctionEnd

; Executa a deteccao + desinstalacao do Electron. Deve ser chamada no inicio
; de Function .onInit do instalador (antes de qualquer instalacao).
Function KolndRemoveElectron
  StrCpy $KolndElectronUninstaller ""
  StrCpy $KolndElectronRemoved 0

  ; Le as duas visoes do registro em Windows 64 bits (HKLM\Software e
  ; HKLM\Software\Wow6432Node); o template do Tauri restaura a visao correta
  ; logo em seguida em SetContext.
  ${If} ${RunningX64}
    SetRegView 64
  ${Else}
    SetRegView 32
  ${EndIf}

  !insertmacro KOLND_SCAN_UNINSTALL_ROOT HKCU "Software\Microsoft\Windows\CurrentVersion\Uninstall" hkcu
  !insertmacro KOLND_SCAN_UNINSTALL_ROOT HKCU "Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall" hkcuwow
  !insertmacro KOLND_SCAN_UNINSTALL_ROOT HKLM "Software\Microsoft\Windows\CurrentVersion\Uninstall" hklm
  !insertmacro KOLND_SCAN_UNINSTALL_ROOT HKLM "Software\Wow6432Node\Microsoft\Windows\CurrentVersion\Uninstall" hklmwow

  SetRegView 32

  ${If} $KolndElectronUninstaller != ""
    DetailPrint "Desinstalando Kolnd Hub (Electron): $KolndElectronUninstaller"
    ExecWait '"$KolndElectronUninstaller" /S' $0
    StrCpy $KolndElectronRemoved 1

    ; O desinstalador NSIS se copia para %TEMP% e retorna antes de terminar;
    ; espera (ate 30 s) o executavel original deixar de existir.
    StrCpy $1 0
    ${Do}
      ${If} $1 >= 60
        ${ExitDo}
      ${EndIf}
      ${IfNot} ${FileExists} "$KolndElectronUninstaller"
        ${ExitDo}
      ${EndIf}
      Sleep 500
      IntOp $1 $1 + 1
    ${Loop}
  ${EndIf}

  ; Remove pastas comuns remanescentes (ou instalacao sem desinstalador).
  StrCpy $KolndElectronText "$LOCALAPPDATA\Programs\Kolnd Hub"
  Call KolndRemoveElectronFolder
  StrCpy $KolndElectronText "$LOCALAPPDATA\kolnd-hub"
  Call KolndRemoveElectronFolder
  StrCpy $KolndElectronText "$PROGRAMFILES64\Kolnd Hub"
  Call KolndRemoveElectronFolder
  StrCpy $KolndElectronText "$PROGRAMFILES32\Kolnd Hub"
  Call KolndRemoveElectronFolder

  ${If} $KolndElectronRemoved == 1
    DetailPrint "Kolnd Hub (Electron) encontrado e removido."
    MessageBox MB_OK|MB_ICONINFORMATION "O Kolnd Hub (versao Electron) foi encontrado e removido.$\r$\n$\r$\nA instalacao do Kolnd Hub continuara agora."
  ${Else}
    DetailPrint "Nenhuma instalacao anterior do Kolnd Hub (Electron) encontrada."
    MessageBox MB_OK|MB_ICONINFORMATION "Nenhuma instalacao anterior do Kolnd Hub (versao Electron) foi encontrada.$\r$\n$\r$\nA instalacao do Kolnd Hub continuara normalmente."
  ${EndIf}
FunctionEnd

; Macro para inserir dentro de Function .onInit.
!macro KOLND_REMOVE_ELECTRON
  Call KolndRemoveElectron
!macroend
