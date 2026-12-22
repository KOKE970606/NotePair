; 安装器、卸载器共用。只替换向导的显示文字，保留原有程序名、AppId、卸载键和文件名。
!include LogicLib.nsh
!include Win\COM.nsh
!include Win\Propkey.nsh

!define NP_EN "${SHORTCUT_NAME}"
!if "${APP_ID}" == "com.doubear.desktop"
  !define NP_ZH "NotePair"
  !define NP_OLD "手账熊"
  !define NP_PERSONAL
!else if "${APP_ID}" == "com.doubear.public.solo"
  !define NP_ZH "NotePair · 单机版"
  !define NP_OLD "手账熊 · 单机版"
!else if "${APP_ID}" == "com.doubear.public.client"
  !define NP_ZH "NotePair · 自部署客户端"
  !define NP_OLD "手账熊 · 自部署客户端"
!else
  !searchparse "${APP_ID}" "com.doubear.desktop.m" NP_NUMBER "qa"
  !if "${APP_ID}" != "com.doubear.desktop.m${NP_NUMBER}qa"
    !error "未知的安装身份"
  !endif
  !define NP_ZH "NotePair M${NP_NUMBER} 验收"
  !define NP_OLD "手账熊 M${NP_NUMBER} 验收"
  ; 验收包同样使用 DouBear.exe。首次安装时不要让模板用可执行文件名拼出个人版目录。
  !define /redef APP_FILENAME "${PRODUCT_NAME}"
!endif

LangString npName 1033 "${NP_EN}"
LangString npName 2052 "${NP_ZH}"
!define /redef PRODUCT_NAME "$(npName)"
!define /redef UNINSTALL_DISPLAY_NAME "$(npName) ${VERSION}"
!define /redef SHORTCUT_NAME "$(npName)"

!macro customHeader
  ; 此处已生成目录选择页。26.15.3 的 installUtil.nsh 随后会用同一开关决定
  ; 是否向旧卸载器传 --keep-shortcuts。手动覆盖和 /S 都应尽量保留，留到新程序放好后再核对。
  !undef allowToChangeInstallationDirectory

  ; 等两份内置消息加载完再覆盖。只在这些同名译文处允许 6030（重复 LangString）。
  !pragma warning push
  !pragma warning disable 6030
  LangString appRunning 1033 "$(npName) is running. Click OK to close it."
  LangString appRunning 2052 "$(npName) 正在运行。点“确定”将它关闭。"
  LangString appCannotBeClosed 1033 "Close $(npName) manually, then click Retry."
  LangString appCannotBeClosed 2052 "手动关闭 $(npName) 后，点“重试”继续。"
  LangString appClosing 1033 "Closing $(npName)…"
  LangString appClosing 2052 "正在关闭 $(npName)…"
  LangString decompressionFailed 2052 "没能解压安装文件。重新运行安装程序再试一次。"
  LangString uninstallFailed 2052 "没能移除旧版文件。重新运行安装程序再试一次。"
  !pragma warning pop
!macroend

; Windows 显示语言的主语言号。所有中文地区使用简中，其余使用英文。
; 不弹选择框，不读写应用的设备偏好，/S 也走相同的选择。
!macro npLanguage
  System::Call 'kernel32::GetUserDefaultUILanguage() i.r0'
  IntOp $0 $0 & 0x3ff
  StrCpy $LANGUAGE 1033
  ${If} $0 = 4
    StrCpy $LANGUAGE 2052
  ${EndIf}
!macroend
!macro preInit
  !insertmacro npLanguage
!macroend
!macro customUnInit
  !insertmacro npLanguage
!macroend

!ifdef BUILD_UNINSTALLER
  !define NP_PREFIX "un."
!else
  !define NP_PREFIX ""
!endif
Var npLink
Var npOwned
!ifdef NP_PERSONAL
  Var npAllowLegacy
!endif

; 只读原始目标，不调用 Resolve、不启动目标。拒绝参数、重解析点和其他安装身份。
; 旧个人版用 CreateShortCut，没有写 AppUserModelID。
Function ${NP_PREFIX}npCheckLink
  StrCpy $npOwned 0
  StrCpy $0 $npLink
  System::Call 'kernel32::GetFileAttributesW(w r0) i.r1'
  IntOp $1 $1 & 0x410
  StrCmp $1 0 0 done
  !insertmacro ComHlpr_CreateInProcInstance ${CLSID_ShellLink} ${IID_IShellLinkW} r1 ""
  StrCmp $1 0 done
  ${IUnknown::QueryInterface} $1 '("${IID_IPersistFile}",.r2)'
  StrCmp $2 0 releaseLink
  ${IPersistFile::Load} $2 '(r0,0).r3'
  ${IUnknown::Release} $2 ""
  StrCmp $3 0 0 releaseLink
  ${IShellLink::GetPath} $1 '(.r2,${NSIS_MAX_STRLEN},0,4).r3'
  StrCmp $3 0 0 releaseLink
  StrCpy $4 "$INSTDIR\${PRODUCT_FILENAME}.exe"
  System::Call 'kernel32::CompareStringOrdinal(w r2, i -1, w r4, i -1, i 1) i.r3'
  StrCmp $3 2 0 releaseLink
  ${IShellLink::GetArguments} $1 '(.r2,${NSIS_MAX_STRLEN}).r3'
  StrCmp $3 0 0 releaseLink
  StrCmp $2 "" 0 releaseLink

  ${IUnknown::QueryInterface} $1 '("${IID_IPropertyStore}",.r2)'
  StrCmp $2 0 releaseLink
  System::Call '*${SYSSTRUCT_PROPERTYKEY}(${PKEY_AppUserModel_ID}) p.r4'
  System::Alloc ${SYSSIZEOF_PROPVARIANT}
  Pop $5
  ${IPropertyStore::GetValue} $2 '(r4,r5).r3'
  ${If} $3 = 0
    System::Call '*$5(&i2 .r6, &i6, p .r7)'
    ${If} $6 = ${VT_LPWSTR}
    ${AndIf} $7 P<> 0
      System::Call 'kernel32::CompareStringOrdinal(p r7, i -1, w "${APP_ID}", i -1, i 0) i.r3'
      StrCmp $3 2 0 +2
      StrCpy $npOwned 1
    !ifdef NP_PERSONAL
      ${ElseIf} $6 = ${VT_EMPTY}
      ${AndIf} $npAllowLegacy = 1
        StrCpy $npOwned 1
    !endif
    ${EndIf}
    System::Call 'ole32::PropVariantClear(p r5)'
  ${EndIf}
  System::Free $5
  System::Free $4
  ${IUnknown::Release} $2 ""
  releaseLink:
  ${IUnknown::Release} $1 ""
  done:
FunctionEnd

!macro npRemove folder name
  StrCpy $npLink "${folder}\${name}.lnk"
  Call ${NP_PREFIX}npCheckLink
  ${If} $npOwned = 1
    StrCpy $0 $npLink
    System::Call 'kernel32::DeleteFileW(w r0)'
  ${EndIf}
!macroend

!macro npClean folder
  !ifdef NP_PERSONAL
    StrCpy $npAllowLegacy 1
    !insertmacro npRemove "${folder}" "${NP_OLD}"
    !insertmacro npRemove "${folder}" "豆豆熊"
    !insertmacro npRemove "${folder}" "豆豆小镇"
    StrCpy $npAllowLegacy 0
  !else
    !insertmacro npRemove "${folder}" "${NP_OLD}"
    ${If} $LANGUAGE = 2052
      !insertmacro npRemove "${folder}" "${NP_EN}"
    ${Else}
      !insertmacro npRemove "${folder}" "${NP_ZH}"
    ${EndIf}
  !endif
!macroend

!macro npPlace folder
  ; 先在安装器私有临时目录制作，再以“不覆盖”复制。重名或写入不成功就保留原入口。
  StrCpy $npLink "${folder}\$(npName).lnk"
  StrCpy $0 $npLink
  StrCpy $1 "$PLUGINSDIR\NotePair.lnk"
  System::Call 'kernel32::CopyFileW(w r1, w r0, i 1)'
  Call npCheckLink
  ${If} $npOwned = 1
    !insertmacro npClean "${folder}"
  ${EndIf}
!macroend

!macro customInstall
  ; 模板可能选择同名的开始菜单项来启动，始终使用本次安装的可执行文件。
  StrCpy $launchLink "$appExe"
  ClearErrors
  CreateShortCut "$PLUGINSDIR\NotePair.lnk" "$appExe" "" "$appExe" 0 "" "" "$(npName)"
  ${IfNot} ${Errors}
    WinShell::SetLnkAUMI "$PLUGINSDIR\NotePair.lnk" "${APP_ID}"
    StrCpy $npLink "$PLUGINSDIR\NotePair.lnk"
    Call npCheckLink
    ${If} $npOwned = 1
      !insertmacro npPlace "$SMPROGRAMS"
      ${IfNot} ${isNoDesktopShortcut}
        !insertmacro npPlace "$DESKTOP"
      ${EndIf}
      System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
    ${EndIf}
  ${EndIf}
!macroend

!macro customUnInstall
  ${IfNot} ${isUpdated}
    !insertmacro npRemove "$DESKTOP" "$(npName)"
    !insertmacro npClean "$DESKTOP"
    !insertmacro npRemove "$SMPROGRAMS" "$(npName)"
    !insertmacro npClean "$SMPROGRAMS"
  ${EndIf}
!macroend
