# PlayList GitHub Sync — 实现方案（已定稿）

## 1. 当前架构分析

`play_list.js` 是一个 Tampermonkey 油猴脚本，核心数据流：

```
GM_setValue/GM_getValue  ←→  localStorage (Tampermonkey 封装)
        ↑
   storage 对象 (playlist_ 前缀)
        ↑
   initApp() 内的 lists / currentListId / currentIndex / playMode / settings
```

**存储的数据结构**（多 key 分散存储）：

| Key | 内容 |
|-----|------|
| `playlist_lists` | `[{ id, name, videos: [{id, url, title, thumb, thumbData}] }]` |
| `playlist_currentListId` | 当前选中列表 ID |
| `playlist_currentIndex` | 当前播放索引 |
| `playlist_playMode` | sequence / loop / random / single |
| `playlist_panelOpen` | 面板展开状态（本地 UI 状态，不上传） |
| `playlist_autoJump` | 自动跳转开关 |
| `playlist_settings` | `{ autoExpand, autoCollapseDelay, themeColor }` |

**关键约束**：
- 脚本通过 `@grant GM_xmlhttpRequest` 获得跨域请求能力
- 脚本通过 `@grant GM_setValue/GM_getValue` 存取数据
- 不能使用 `fetch` / `XMLHttpRequest` 跨域（浏览器 CORS 限制），必须用 `GM_xmlhttpRequest`
- `thumbData` 是 base64 缩略图数据，体积较大（每张 ~10-50KB），**不同步到 GitHub**

## 2. 认证方案：Fine-grained PAT

用户手动创建 Fine-grained Personal Access Token，粘贴到脚本设置里。

**选择理由**：个人使用场景，零外部依赖，实现最简单。

### 用户操作步骤

1. 创建一个 GitHub 仓库（任意名称，建议私有）
2. GitHub Settings → Developer settings → Personal access tokens → Fine-grained tokens
3. 创建 token：
   - Repository access: Only select repositories → 选择该仓库
   - Permissions: Contents → Read and write
4. 复制仓库的 git clone HTTP URL（如 `https://github.com/Bluedyson/play_list.git`）
5. 将 URL 和 token 填入脚本设置面板

## 3. 数据同步架构

### 3.1 存储格式

GitHub 仓库中存储单个 JSON 文件 `playlists.json`：

```json
{
  "version": 1,
  "updatedAt": "2026-05-28T10:30:00Z",
  "lists": [
    {
      "id": "default",
      "name": "默认列表",
      "videos": [
        { "id": "1234567890", "url": "https://...", "title": "视频标题", "thumb": "https://..." }
      ]
    }
  ],
  "currentListId": "default",
  "currentIndex": 0,
  "playMode": "sequence",
  "autoJump": false,
  "settings": { "autoExpand": true, "autoCollapseDelay": 500, "themeColor": "#FF6B6B" }
}
```

**不同步的字段**：
- `video.thumbData` — base64 图片过大，只保留 `thumb` URL，拉取后异步重新抓取
- `panelOpen` — 面板展开/折叠是纯本地 UI 偏好

### 3.2 仓库 URL 解析

用户填入 `https://github.com/Bluedyson/play_list.git`，脚本自动解析出 `owner` 和 `repo`：

```javascript
function parseRepoUrl(url) {
    // 支持格式:
    // https://github.com/owner/repo
    // https://github.com/owner/repo.git
    const m = url.match(/github\.com\/([^/]+)\/([^/\s.]+?)(?:\.git)?$/);
    if (!m) throw new Error('无效的 GitHub 仓库 URL');
    return { owner: m[1], repo: m[2] };
}
```

### 3.3 GitHub API 操作

用 `GM_xmlhttpRequest` 调用 GitHub REST API：

**读取文件**：
```
GET https://api.github.com/repos/{owner}/{repo}/contents/playlists.json
Headers: Authorization: Bearer {token}
         Accept: application/vnd.github.v3+json
```
返回 `{ content: base64, sha: "..." }`，需要 base64 解码得到 JSON。
文件不存在时返回 404。

**写入文件（新建或更新）**：
```
PUT https://api.github.com/repos/{owner}/{repo}/contents/playlists.json
Headers: Authorization: Bearer {token}
Body: {
    message: "sync: update playlists",
    content: base64(json),
    sha: "{last_sha}"           // 更新时必须传，新建时不传
}
```
`sha` 参数是 Git 的乐观锁 —— 如果远程 SHA 已变，API 返回 **409 Conflict**。

### 3.4 同步时机

```
┌──────────────────────────────────────────────────────┐
│  页面加载 (initApp)                                    │
│    └→ 如果已配置 GitHub 同步:                          │
│       ├ fetchRemote() — 从 GitHub 拉取                │
│       │  ├ 远程不存在(404) → pushLocal() 推本地上去    │
│       │  └ 远程存在 → 比对，远程优先覆盖本地            │
│       └ startPeriodicSync() — 启动定时器              │
│                                                        │
│  本地修改 (每次 save() 调用后)                          │
│    └→ schedulePush() — 2 秒防抖后推送                  │
│                                                        │
│  定时对齐 (可配置间隔，默认 60s)                         │
│    └→ fetchRemote() — 拉取比对，远程优先               │
└──────────────────────────────────────────────────────┘
```

### 3.5 冲突处理（简化版）

只有自己用，冲突唯一场景：**上次 push 没成功，但远程 SHA 已经变了**。

```
pushLocal():
  1. GET 远程 → 拿到 { sha, data }
  2. 如果远程 data === 本地 data → skip（没变化）
  3. 用 sha 执行 PUT
     - 200 OK → 更新本地 lastSha，记录时间
     - 409 Conflict → 远程有本地不知道的变更
       → 用远程 data 覆盖本地 → 更新 UI → 丢弃本次本地修改

fetchRemote():
  1. GET 远程 → 拿到 { sha, data }
  2. 如果 sha === lastSha → 无事发生
  3. sha 不同 → 远程 data 覆盖本地 → 重建 UI → 更新 lastSha
```

**一句话：push 遇到 409 或 fetch 发现 sha 变了，一律远程覆盖本地。**

### 3.6 同步模块设计

```javascript
const githubSync = {
    // 配置（从 settings 读取）
    enabled: false,
    token: '',
    repoUrl: '',
    owner: '',
    repo: '',
    syncInterval: 60,        // 秒，可配置

    // 运行时状态
    lastRemoteSha: null,
    lastSyncTime: null,
    pushTimer: null,
    intervalId: null,

    // 设置页显示用
    getStatus() {
        return {
            enabled: this.enabled,
            lastSyncTime: this.lastSyncTime,
            lastSha: this.lastRemoteSha
        };
    },

    // 初始化：页面加载时调用
    async init() { ... },

    // 拉取远程，远程优先覆盖本地
    async fetchRemote() { ... },

    // 强行拉取（设置页按钮触发）
    async forcePull() { ... },

    // 防抖推送
    schedulePush() {
        clearTimeout(this.pushTimer);
        this.pushTimer = setTimeout(() => this.pushLocal(), 2000);
    },

    // 推送本地到远程
    async pushLocal() { ... },

    // 启动/停止定时同步
    startPeriodicSync() { ... },
    stopPeriodicSync() { ... },

    // 更新间隔
    setSyncInterval(seconds) { ... }
};
```

## 4. 设置面板 UI 设计

在现有设置面板（`#settings-panel`）底部增加 GitHub Sync 区块：

```
┌──────────────────────────────────────────┐
│  GitHub 同步                              │
│  ─────────────────────────────────────── │
│  仓库 URL:                                │
│  ┌──────────────────────────────────────┐│
│  │ https://github.com/user/repo.git    ││
│  └──────────────────────────────────────┘│
│                                           │
│  Token:                                   │
│  ┌──────────────────────────────────────┐│
│  │ github_pat_xxxxxxxxxxxxxxxxxxxxxx   ││  ← type=password
│  └──────────────────────────────────────┘│
│                                           │
│  同步间隔: [====o========] 60 秒          │  ← slider 30-600s
│                                           │
│  状态:                                    │
│  SHA: abc1234def...                       │  ← 只读展示
│  上次同步: 2026-05-28 18:30:45            │  ← 只读展示
│                                           │
│  [🔗 测试连接]  [⬇ 强制拉取]              │  ← 按钮
│                                           │
│  [========= 启用 GitHub 同步 =========]   │  ← toggle 开关
└──────────────────────────────────────────┘
```

**状态信息更新时机**：
- `SHA` — 每次 fetch/push 成功后更新
- `上次同步` — 每次 fetch/push 完成后更新
- 无连接时 SHA 显示 `—`，时间显示 `从未同步`

## 5. 实现计划

### Step 1：仓库 URL 解析 + Token 验证

新增 `parseRepoUrl(url)` 函数。设置面板增加仓库 URL 和 Token 两个输入框。

### Step 2：GitHub API 封装

封装 `GM_xmlhttpRequest` 的 Promise 包装器：

- `githubApi.fetchFile(owner, repo, token)` → `{ sha, data } | null`
- `githubApi.pushFile(owner, repo, token, data, sha?)` → `{ sha } | throws 409`

### Step 3：同步模块

实现 `githubSync` 对象，含完整的 init / fetchRemote / pushLocal / schedulePush / forcePull / startPeriodicSync 逻辑。

### Step 4：设置面板 UI

在 `#settings-panel` 的 `.pl-settings-content` 末尾增加 GitHub Sync HTML 区块，绑定事件：
- "测试连接" → 调用 `fetchRemote()` 看能否连通
- "强制拉取" → 调用 `forcePull()`
- 开关 toggle → 启用/停用同步 + 启动/停止定时器
- 保存 settings 时一同持久化 `repoUrl`、`token`、`syncInterval`

### Step 5：对接现有 save()

在 `save()` 函数末尾加一行：
```javascript
if (githubSync.enabled) githubSync.schedulePush();
```

### Step 6：启动流程整合

在 `initApp()` 末尾（`restoreProgress()` 之后）：
```javascript
githubSync.init();
```

## 6. 安全注意事项

| 风险 | 缓解措施 |
|------|----------|
| Token 存储在 GM_setValue | Fine-grained PAT，权限仅限单个仓库的 Contents R/W |
| Token 跨脚本可读 | Tampermonkey 的 GM_setValue 按脚本隔离 |
| Token 在请求头中明文传输 | GitHub API 强制 HTTPS |
| Token 过期 | Fine-grained PAT 可设有效期（建议 1 年），到期后重新生成粘贴 |
| 仓库 URL 暴露 | 用户可以自行选择私有仓库 |

## 7. 最终确认的设计决策

| 决策项 | 结论 |
|--------|------|
| 认证方式 | Fine-grained PAT，两个输入框：仓库 URL + Token |
| 仓库标识 | 用户粘贴 git clone HTTP URL，脚本自动解析 owner/repo |
| 冲突处理 | 简化版：push 遇 409 或 fetch 发现 SHA 变化 → 远程直接覆盖本地 |
| 同步间隔 | 默认 60 秒，设置页 slider 可配置（范围 30-600 秒）。一小时 60 次，远低于 5000 次限制 |
| 缩略图 | 不同步 `thumbData`，只保留 `thumb` URL，拉取后异步重新下载 |
| 初始化 | 远程空 → 推本地；本地空 + 远程有 → 远程覆盖 |
| 设置页 UI | SHA 展示、上次同步时间、测试连接按钮、强制拉取按钮、开关、间隔 slider |

---

**实现预计代码量**：~250 行（API 封装 + 同步逻辑 + 设置 UI），全部内联在 `play_list.js` 中。
