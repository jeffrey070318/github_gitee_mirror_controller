# GitHub 全仓库自动同步到 Gitee

这个控制器每小时扫描一次当前 GitHub 个人账号拥有的全部仓库：

- Gitee 没有同名仓库时自动创建。
- 同步 GitHub 的全部分支、标签和提交。
- 删除 GitHub 分支或标签后，Gitee 对应内容也会删除。
- 已经一致的仓库不会重新克隆。
- 以后新建的 GitHub 仓库会在下一次扫描时自动加入。
- Gitee 不接受的仓库首尾字符会自动规范化。例如，`MSPM0G3507_BASIC-` 会创建为 `MSPM0G3507_BASIC`。

## 一、创建中央控制仓库

1. 在 GitHub 新建一个仓库，例如 `github-gitee-mirror-controller`。
2. 建议将仓库设为 **Private**。
3. 将本目录的全部文件上传到该仓库，目录结构必须保持不变。

## 二、创建 GitHub Token

打开：

<https://github.com/settings/personal-access-tokens/new>

创建 Fine-grained personal access token：

- Token name：`Gitee mirror controller`
- Resource owner：你的个人账号
- Repository access：**All repositories**
- Repository permissions / Contents：**Read-only**
- Metadata 保持系统要求的 **Read-only**

选择 **All repositories** 后，以后创建的个人仓库也会自动包含在授权范围内。

## 三、创建 Gitee Token

打开：

<https://gitee.com/profile/personal_access_tokens>

创建能够创建、读取和写入仓库的私人令牌。

## 四、配置一次 Secrets

打开中央控制仓库：

`Settings -> Secrets and variables -> Actions -> New repository secret`

添加以下四项：

| Secret | 值 |
|---|---|
| `GH_PAT` | 上面创建的 GitHub Fine-grained token |
| `GITEE_TOKEN` | Gitee 私人令牌 |
| `GITEE_USERNAME` | Gitee 登录用户名 |
| `GITEE_OWNER` | Gitee 仓库所属用户名，个人空间通常和上一项相同 |

Secret 名称必须完全一致，值不要加引号。

## 五、首次运行

进入中央控制仓库的 **Actions** 页面：

1. 选择 **Mirror all GitHub repositories to Gitee**。
2. 点击 **Run workflow**。
3. 等待任务完成并检查日志。

首次运行会处理所有已有仓库。之后工作流在每小时第 17 分钟自动执行，新建仓库最多约一小时后出现在 Gitee。GitHub 的定时任务偶尔可能排队延迟。

如需调整频率，修改 `.github/workflows/mirror.yml` 中的 cron。例如每 30 分钟运行一次：

```yaml
- cron: "17,47 * * * *"
```

私有仓库的 GitHub Actions 免费分钟数有限，不建议设置为每 5 分钟运行。

## 同步边界

同步内容包括 Git 提交、分支和标签，不包括 Issue、Pull Request、Actions、Wiki、Release 附件、仓库设置及 Git LFS 文件对象。

Gitee 是严格镜像目标。在 Gitee 单独创建的分支或标签，如果 GitHub 不存在，会在同步时被删除。请始终将 GitHub 作为源仓库。

当前版本用于“GitHub 个人账号 -> Gitee 个人空间”。如果目标是 Gitee 企业或组织空间，创建仓库所使用的 API 地址需要相应调整。

单条 Git 网络命令最长允许运行 90 分钟，API 请求最长等待 60 秒。这样既允许首次大仓库慢速上传，也避免网络连接永久挂起。
