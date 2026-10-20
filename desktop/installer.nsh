; 豆豆小镇安装入口：桌面和开始菜单各放一个快捷方式。
; 不依赖安装向导里的可取消勾选；重装/更新都会重新放回。
!macro customInstall
  CreateShortCut "$DESKTOP\豆豆小镇.lnk" "$INSTDIR\DouBear.exe"
  CreateShortCut "$SMPROGRAMS\豆豆小镇.lnk" "$INSTDIR\DouBear.exe"
!macroend

; 卸载只删程序和快捷方式；%APPDATA%\DouBear 里的登录缓存、桌宠位置保留。
; 覆盖升级时旧卸载器会先跑，此时不能删快捷方式，让新安装重新创建。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    ; 清掉旧名字留下的快捷方式
  Delete "$DESKTOP\豆豆熊.lnk"
  Delete "$SMPROGRAMS\豆豆熊.lnk"
  Delete "$DESKTOP\豆豆小镇.lnk"
    Delete "$SMPROGRAMS\豆豆小镇.lnk"
  ${endIf}
!macroend
