# Yopo 桌面发布签名

0.9.0 为未签名内测版。文件摘要、平台签名和商店审核承担不同职责。下载者可以用同批次的 SHA-256 比对文件内容，确认发布者身份还需要可信渠道提供的签名或身份信息。

## 可选途径

| 平台 | 免费途径及限制 | 面向用户正式分发 |
| --- | --- | --- |
| Windows | 符合条件的开源项目可以申请 [SignPath Foundation](https://signpath.org/terms)。需要 OSI 认可的许可证、可审计构建及人工签名批准等条件。项目目前没有声明开源许可证，不能假设已符合资格。自签名只用于已建立信任的测试环境 | 现有 EXE 直接分发需要受信任的代码签名证书。若将来采用 Microsoft Store 的 MSIX 分发，可由商店免费签名，需另行验证 Native Host 注册和升级行为。[微软签名选项](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/code-signing-options) |
| macOS | [本机临时签名](https://developer.apple.com/documentation/xcode/embedding-a-helper-tool-in-a-sandboxed-app)不需要付费会员，适合开发验证 | 站外分发通常使用 [Developer ID](https://developer.apple.com/help/glossary/developer-id-certificate/) 和 [Apple 公证](https://developer.apple.com/news/?id=saqachfa)。会员通常为每年 99 美元，符合条件的非营利组织、教育机构或政府实体可以[申请减免](https://developer.apple.com/help/account/membership/fee-waivers/) |
| Linux | 可用自己管理的 GPG 密钥签署校验清单，或使用 [Sigstore/Cosign](https://docs.sigstore.dev/cosign/signing/signing_with_blobs/) 为发布归档生成验证包。提前确认签名身份与透明日志的公开范围 | 用户需验证可信密钥指纹或约定的构建身份。发行版包管理器有各自的签名要求。[AppImage 签名说明](https://docs.appimage.org/packaging-guide/optional/signatures.html) |

macOS 测试包用 `codesign --sign -` 对 Yopo.app 作临时签名，打包前和解包后都验证签名。它未使用 Developer ID，也未通过 Apple 公证。Linux 归档提供 SHA-256 校验值，尚无独立签名。Windows 的个人自签名证书也不会自动被其他机器信任。浏览器的商店签名与桌面应用签名互相独立，参见[商店发布清单](store-release.md)。

## Windows 签名顺序

1. 在独立的受控发布目录构建，保留原始的未签名产物。先对用于打包的 `release/yopo.exe` 副本使用受信任证书，核验发布者和时间戳，再以该副本制作便携包、安装器。
2. 对最终安装器单独签名并核验。签名会改变文件字节，需在签名完成后重新生成下载清单。现有 CI 的 `unsigned: true` 报告只对应原来的内测文件。
3. [sign-windows.ps1](../scripts/sign-windows.ps1) 默认只核验。显式选择 Sign 时，要求当前用户证书库中的有效代码签名证书、可访问的私钥、Windows SDK 的 SignTool 以及签发机构提供的 HTTPS RFC 3161 时间戳地址。密钥不要写入项目。以下第二条命令只演练，不签名。

```powershell
.\scripts\sign-windows.ps1 -Path $releaseCopy -Mode Verify
.\scripts\sign-windows.ps1 -Path $releaseCopy -Mode Sign -Thumbprint $thumbprint -TimestampServer $tsa -WhatIf
```

当前未生成、导入或信任任何证书，未向外部签名服务发送文件。现有构建任务没有签名或商店凭据。
