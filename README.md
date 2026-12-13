# Codex Relay Balance

一个 Windows 浮窗，在 Codex 桌面版右上角显示 CC Switch 当前中转线路的余额和最近一轮的估算费用。

A Windows companion widget that shows the selected CC Switch relay balance and the latest estimated reply cost next to Codex Desktop.

## 功能

- 在 Codex 窗口右上角显示余额，每 **10 秒**更新一次。点一下浮窗可立即刷新。
- 每轮回答结束后额外查询一次。若扣费稍晚入账，会短暂复查。
- 随当前 Codex 窗口显示或隐藏。关闭窗口后暂停查询，浮窗程序可以继续在后台等候。

## 环境和兼容性

- Windows x64、原版 Codex 桌面应用和 CC Switch。
- Node.js 24，且 `node.exe` 可从 `Path` 找到。
- 当前支持 `api.zyuou.com` 的 `/v1/usage` 接口。请先在 CC Switch 里为所选 Codex 线路启用用量查询。

## 从源码运行

1. 把仓库下载或克隆到本地，双击 `build.cmd`。它使用 Windows .NET Framework 自带的编译器生成 `CodexRelayBalance.exe`。
2. 双击生成的程序，再回到 Codex 桌面窗口。请将可执行文件、`balance.mjs` 和 `turn-watch.mjs` 放在同一目录。
3. 如需登录 Windows 时自动运行，按 Win+R 打开 `shell:startup`，把可执行文件的快捷方式放进去。移除快捷方式即可取消自动启动。

右键点击托盘图标可立即刷新或退出程序。

## 费用与本地数据

每轮费用按中转站实际累计扣费的前后差额估算。共用密钥的其他客户端也可能计入差额。检测到不同轮次重叠、线路改变或缺少可比较的基准时，浮窗会标记费用未确认。

程序只读 CC Switch 和 Codex 的本地数据库，用当前线路保存的密钥向适配的中转站发起 HTTPS 用量查询。项目没有遥测服务，程序也不读取或上传对话正文。

## 许可证

采用 [MIT License](LICENSE)。
