# DSH QQ 受限预设

给 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的 [QQbot 插件](https://github.com/tencent-connect/dsh-qqbot) 提供独立预设。QQ 会话的模型工具限于列目录、读写指定工作区内的 UTF-8 文本文件，以及网页搜索。日常回复可按换行发成两条 QQ 消息，代码块和引用会整段发送。

| 项目 | 已验证版本 |
| --- | --- |
| 操作系统 | Windows |
| DeepSeek Harness | `0.3.0-alpha.1` |
| `@tencent-connect/dsh-qqbot` | `0.5.6` |
| Python | `3.13` |

## 安装

建议使用专用 QQ profile。安装前先关闭该 profile，避免在配置完成前连接已绑定的机器人。先装 QQbot，再安装 Releases 中的 `local-dsh-qq-restricted-preset-0.1.1.tgz`。DSH 按 bundle 顺序应用配置。

```powershell
dsh plugin --profile qqbot add @tencent-connect/dsh-qqbot@0.5.6
dsh plugin --profile qqbot add 'C:\Downloads\local-dsh-qq-restricted-preset-0.1.1.tgz'
```

使用桌面插件管理器时，在同一 profile 中按同样顺序操作。将下载地址换成归档在本机的绝对路径。从旧版升级时，备份配置后可在同一 profile 中安装新归档，替换同名包。

## 配置

1. 在该 profile 的 `cordis.patch.yml` 中找到 QQbot 的 `im-qqbot` 覆盖行。把下面字段合并到现有条目中，保留原来的 `config` 字段，例如账号和模型设置。DSH 的 `config` 覆盖会替换整块配置。将示例目录换成你的工作区。

   ```yaml
   - id: im-qqbot
     name: '@tencent-connect/dsh-qqbot'
     isolate:
       agents: qq-restricted-channel
       agentPresets: qq-restricted-channel
     config:
       preset: qq-restricted
       cwd: 'C:\QQWorkspace'
   ```

   保留 profile 里的这两项隔离绑定。配套 bundle 未加载时，它们仍会让当前版本的 QQbot 等待隔离服务。

2. 打开刚配置的 profile，在「设置」左侧选择「QQ 受限预设」。插件详情里 `qq-restricted-settings` 的「配置」也通往同一份设置。填写工作区和 Python 两个绝对路径并保存。用 `(Get-Command python.exe).Source` 可查看 Python 路径。工作目录需要与 QQbot 的 `cwd` 一致。

   | 配置项 | 作用 |
   | --- | --- |
   | `root` | QQ 允许读写的工作区 |
   | `python` | 运行文件工具的 Python 可执行文件 |
   | `reasoningEffort` | QQ 会话的推理强度，默认跟随当前模型 |
   | `splitChatMessages` | 开关分条发送，默认启用 |
   | `bridgeInboundImages` | 开关图片附件桥接，默认关闭 |

   无界面部署可以在启动 DSH 的进程中设置 `DSH_QQ_RESTRICTED_ROOT` 和 `DSH_QQ_RESTRICTED_PYTHON`。表单里填写的值优先，保存时 DSH 将修改写入该 profile，下次 QQ 操作读取新值。更换工作区时先让两个设置中的路径一致，再开始新 QQ 会话。

3. 按 QQbot 的绑定流程连接你的机器人。在新 QQ 会话里试一次工作区读写和网页搜索。

群聊默认沿用 QQbot 的触发设置。想让模型自行判断是否接话，可在 QQbot 配置中关掉 `requireMention`，并在 `groupPrompt` 中加入这段指令：

> 先看群聊语境。只有被点名、能接续正在讨论的话题，或有具体信息能帮上忙时才回复。普通群聊没必要插话时，只输出 `[[QQ_SILENT]]`。

配套插件会拦截单独出现的沉默标记。没有固定的发言间隔。图片桥接默认关闭，需要支持图片输入的模型和匹配的 QQbot 配置，可在表单中开启 `bridgeInboundImages`。

## 隔离和升级

`0.1.1` 采用 DSH 0.3 的工具注册表。网页搜索仅在所选模型路由可用时出现，工作区内的三个文件工具仍需全部就绪。使用 DSH `0.2.2-rc.5` 时请使用插件 `0.1.0`。

本插件限制 QQ 模型可见和可调用的工具。工作区文件通过 Windows 文件句柄相对打开，拒绝越界路径、重解析点和多硬链接文件。DSH 宿主、QQ 网关及其账号数据继续由各自的插件管理。

QQbot 的会话索引和消息发送适配依赖当前版本的内部接口。升级前在隔离 profile 中验收 QQ 声明、工具限制和真实发送路径。保留用户层的隔离绑定，避免 bundle 缺失时回到普通代理。如果新版 QQbot 改了声明 ID 或启动接口，应先更新绑定和适配器，再接入生产账号。

## 从源码打包

```powershell
$env:DSH_TEST_PYTHON = (Get-Command python.exe).Source
npm ci
npm test
New-Item -ItemType Directory -Force dist | Out-Null
pnpm pack --pack-destination dist
```

归档包含运行时所需文件和 MIT 许可证。安装与发布流程见 [DSH bundle 发布指南](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/user/develop/basic/publish.md)。
