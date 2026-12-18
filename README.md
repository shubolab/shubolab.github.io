# shubolab.github.io

Shubo 的个人 About 与博客站点，使用接近真实 shell 的 Termux 多会话界面。

- 纯静态 HTML / CSS / JavaScript，无构建依赖。
- 首页资料来自 `shubolab/shubolab`，以 `gh repo view` 风格的纯文本展示。
- 主页与八篇文章对应 Termux Session 1–9，文章使用类似 `less` 的阅读状态栏。
- Shell Prompt 参考 Powerlevel10k，每条命令和输出都有独立边界；首页以可中断的打字机效果运行接近原版布局的 `neofetch`。
- 输入 Prompt 固定在 Termux 扩展键上方，默认聚焦，并显示跟随输入的块状闪烁光标。
- 首页终端支持 `help`、`neofetch`、`whoami`、`ls posts`、`cat about.md`、`cat contact.txt`、`gh profile`、`open 1`、`open 2`、`open 3`、`open 4`、`open 5`、`open 6`、`open 7`、`open 8` 等命令，并支持历史和 Tab 补全。
- 文章通过 `cat post.md | markdown-preview` 呈现，使用独立的 Markdown 阅读排版。
- SSH 相关文章只公开本机真实 Host alias，连接地址、用户、端口、密钥和代理配置均已脱敏。
- 推送到 `main` 后由 GitHub Actions 自动发布到 GitHub Pages。

[Go 代理库选型实验](posts/go-proxy-libraries/lab)有独立 Go 模块，参阅其中的复现命令。静态页面不依赖 Go。实验代码变更时，GitHub Actions 另行运行回环测试和 PostgreSQL 17 对照。

[pgx 取消请求的 24 组对照](posts/pgx-proxy-remoteaddr/lab)对两版 pgx 跑相同测试。请在博客首页保留 Google 和 Bing 的站点所有权验证标记，根目录的 IndexNow 文本文件供搜索引擎验证公开网址提交。

## 本地预览

```bash
python3 -m http.server 4173
```

打开 <http://localhost:4173>。
