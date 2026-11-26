; 手账熊安装入口：桌面和开始菜单各放一个快捷方式。
; 不依赖安装向导里的可取消勾选；重装/更新都会重新放回。
; 先清掉旧名字（豆豆熊、豆豆小镇）的快捷方式：覆盖升级时旧卸载器不删快捷方式，不清就会两个并排。
!macro customInstall
  Delete "$DESKTOP\豆豆熊.lnk"
  Delete "$SMPROGRAMS\豆豆熊.lnk"
  Delete "$DESKTOP\豆豆小镇.lnk"
  Delete "$SMPROGRAMS\豆豆小镇.lnk"
  CreateShortCut "$DESKTOP\手账熊.lnk" "$INSTDIR\DouBear.exe" "" "$INSTDIR\DouBear.exe" 0
  CreateShortCut "$SMPROGRAMS\手账熊.lnk" "$INSTDIR\DouBear.exe" "" "$INSTDIR\DouBear.exe" 0
  ; 通知资源管理器：图标、名字换了，桌面立刻刷新（不然要等它自己刷，看着像白纸图标、没装上，用户 0.4.0 遇到过）
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, i 0, i 0)'
!macroend

; 卸载只删程序和快捷方式；%APPDATA%\DouBear 里的登录缓存、桌宠位置保留。
; 覆盖升级时旧卸载器会先跑，此时不能删快捷方式，让新安装重新创建。
!macro customUnInstall
  ${ifNot} ${isUpdated}
    Delete "$DESKTOP\手账熊.lnk"
    Delete "$SMPROGRAMS\手账熊.lnk"
    ; 清掉旧名字留下的快捷方式
    Delete "$DESKTOP\豆豆熊.lnk"
    Delete "$SMPROGRAMS\豆豆熊.lnk"
    Delete "$DESKTOP\豆豆小镇.lnk"
    Delete "$SMPROGRAMS\豆豆小镇.lnk"
  ${endIf}
!macroend
