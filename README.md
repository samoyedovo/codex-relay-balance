# Codex Relay Balance

在 Windows 原版 Codex 的回答下方显示本轮估算费用，并在右上角显示 CC Switch 当前中转线路的实时余额。

A Windows companion for the original Microsoft Store version of Codex Desktop. It shows your CC Switch relay balance and places estimated fees under the relevant replies.

## 功能

- 在 Codex 窗口右上角显示余额，每 **10 秒**更新一次。点一下浮窗可立即刷新。
- 每轮回答结束后额外查询一次。若扣费稍晚入账，会短暂复查。
- 费用标签按回复保存，切换对话或重新打开会话后，仍可查看已记录的费用。
- 随当前 Codex 窗口显示或隐藏。关闭窗口后暂停查询，浮窗程序可以继续在后台等候。

## 环境和兼容性

- Windows x64、从 Microsoft Store 安装的原版 Codex 桌面应用，以及 CC Switch。
- Node.js 24，且 `node.exe` 可从 `Path` 找到。
- 当前支持 `api.zyuou.com` 的 `/v1/usage` 接口。请先在 CC Switch 里为所选 Codex 线路启用用量查询。

## 从源码运行

1. 下载或克隆仓库，运行 `build.cmd`。它使用 Windows .NET Framework 自带的编译器生成 `OpenCodexWithFees.exe` 和 `CodexRelayBalance.exe`。请把生成的程序和源码留在同一目录。
2. 如果 Codex 已在运行，先在系统托盘彻底退出。双击 `OpenCodexWithFees.exe`，一次启动原版 Codex 和费用组件。可以给它创建一个名为 **Codex** 的桌面或开始菜单快捷方式，今后从该入口打开。
3. 如果只需要余额浮窗，可以单独打开 `CodexRelayBalance.exe`。要让浮窗在登录 Windows 后待命，按 Win+R 打开 `shell:startup`，再把浮窗的快捷方式放进去。

右键点击托盘图标可立即刷新或退出程序。

## 费用与本地数据

每轮费用按中转站实际累计扣费的前后差额估算。共用密钥的其他客户端也可能计入差额。检测到多轮重叠或缺少可比较的基准时，插件会标记费用未确认。启用前未采集费用的旧回复无法回填。

程序只读 CC Switch 配置和 Codex 轮次状态，用当前线路保存的密钥向适配的中转站发起 HTTPS 用量查询。费用记录保存在项目目录的 `turn-fees.sqlite`，只包含轮次 ID、回复 ID 和费用。费用标签通过启动时继承的私有管道接入聊天页面，无需打开调试端口。项目没有遥测服务，也不读取或上传对话正文。

如果启动器未能接入费用显示，可以查看同目录的 `inline-launch.log`。Codex 更新界面后可能需要更新标签定位逻辑。

## 许可证

采用 [MIT License](LICENSE)。
