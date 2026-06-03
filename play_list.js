// ==UserScript==
// @name         play_lister
// @namespace    http://tampermonkey.net/
// @version      2026-05-28-v2.2
// @description  视频网站播放列表管理脚本，音乐播放器范式v2.1
// @author       You
// @match        https://www.bilibili.com/*
// @match        https://bilibili.com/*
// @match        https://www.youtube.com/*
// @match        https://youtube.com/*
// @match        https://youtu.be/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setValue
// @grant        GM_getValue
// @connect      api.github.com
// @run-at       document-end
// ==/UserScript==

(function() {
    'use strict';

    console.log('[play_lister] 脚本已加载, URL:', location.href);

    // Trusted Types policy for YouTube compatibility
    const plTrustedPolicy = (() => {
        if (typeof trustedTypes === 'undefined') return null;
        try {
            return trustedTypes.createPolicy('playlister', { createHTML: (s) => s });
        } catch (e) {
            console.warn('[play_lister] createPolicy failed, retry with unique name:', e.message);
            try {
                return trustedTypes.createPolicy('playlister_' + Date.now(), { createHTML: (s) => s });
            } catch (e2) {
                console.error('[play_lister] Trusted Types unavailable:', e2.message);
                return null;
            }
        }
    })();
    const setHTML = (el, html) => {
        try {
            if (plTrustedPolicy) {
                el.innerHTML = plTrustedPolicy.createHTML(html);
            } else {
                el.innerHTML = html;
            }
        } catch (e) {
            console.error('[play_lister] setHTML failed:', e.message);
        }
    };

    // ==================== Storage ====================
    const storage = {
        get: (key, def) => { try { const v = GM_getValue('playlist_' + key); return v !== undefined ? v : def; } catch { return def; } },
        set: (key, val) => { try { GM_setValue('playlist_' + key, val); } catch {} },
        getLists: () => storage.get('lists', [{ id: 'default', name: '默认列表', videos: [] }]),
        saveLists: (lists) => storage.set('lists', lists),
        currentListId: () => storage.get('currentListId', 'default'),
        setCurrentList: (id) => storage.set('currentListId', id),
        currentIndex: () => storage.get('currentIndex', 0),
        setCurrentIndex: (idx) => storage.set('currentIndex', idx),
        playMode: () => storage.get('playMode', 'sequence'),
        setPlayMode: (mode) => storage.set('playMode', mode),
        panelOpen: () => storage.get('panelOpen', false),
        setPanelOpen: (open) => storage.set('panelOpen', open),
        autoJump: () => storage.get('autoJump', false),
        setAutoJump: (enabled) => storage.set('autoJump', enabled),
        getSettings: () => storage.get('settings', { autoExpand: true, autoCollapseDelay: 500, themeColor: '#FF6B6B' }),
        saveSettings: (settings) => storage.set('settings', settings),
        // GitHub Sync
        ghEnabled: () => storage.get('ghEnabled', false),
        setGhEnabled: (v) => storage.set('ghEnabled', v),
        ghToken: () => storage.get('ghToken', ''),
        setGhToken: (v) => storage.set('ghToken', v),
        ghRepoUrl: () => storage.get('ghRepoUrl', ''),
        setGhRepoUrl: (v) => storage.set('ghRepoUrl', v),
        ghSyncInterval: () => storage.get('ghSyncInterval', 60),
        setGhSyncInterval: (v) => storage.set('ghSyncInterval', v),
        ghLastSha: () => storage.get('ghLastSha', ''),
        setGhLastSha: (v) => storage.set('ghLastSha', v),
        ghLastSyncTime: () => storage.get('ghLastSyncTime', 0),
        setGhLastSyncTime: (v) => storage.set('ghLastSyncTime', v),
        ghDeviceName: () => storage.get('ghDeviceName', ''),
        setGhDeviceName: (v) => storage.set('ghDeviceName', v),
    };

    const MODES = {
        sequence: { icon: '▶', name: '顺序' },
        loop: { icon: '🔁', name: '循环' },
        random: { icon: '🔀', name: '随机' },
        single: { icon: '🔂', name: '单曲' }
    };

    // ==================== Utils ====================
    const $ = (sel, ctx = document) => ctx.querySelector(sel);
    const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];

    function getVideoInfo() {
        const url = location.href;
        const title = document.title.replace(/\s*-\s*(Bilibili|YouTube|bilibili).*$/i, '').trim() || '未命名';
        let thumb = '';

        if (url.includes('youtube.com/watch') || url.includes('youtu.be/')) {
            const id = url.match(/(?:v=|youtu\.be\/)([\w-]{11})/)?.[1];
            if (id) thumb = `https://img.youtube.com/vi/${id}/mqdefault.jpg`;
        } else if (url.includes('bilibili.com/video/')) {
            const meta = $('meta[property="og:image"]');
            thumb = meta?.content || '';
        }

        return { url, title, thumb };
    }

    function normalizeUrl(url) {
        try {
            const u = new URL(url);
            // YouTube: extract video ID and build canonical form
            if (u.hostname.includes('youtube.com') || u.hostname === 'youtu.be') {
                let videoId = null;
                if (u.hostname === 'youtu.be') {
                    videoId = u.pathname.slice(1).split('/')[0];
                } else if (u.pathname === '/watch') {
                    videoId = u.searchParams.get('v');
                }
                if (videoId && /^[\w-]{11}$/.test(videoId)) {
                    return 'https://www.youtube.com/watch?v=' + videoId;
                }
            }
            // Bilibili: keep the p param (分P — different p = different video)
            if (u.hostname.includes('bilibili.com') && u.pathname.includes('/video/')) {
                const p = u.searchParams.get('p');
                const base = u.origin + u.pathname.replace(/\/$/, '');
                return p ? base + '?p=' + p : base;
            }
            // Other sites: strip all params and trailing slash — video ID is in the pathname
            return u.origin + u.pathname.replace(/\/$/, '');
        } catch {
            return url;
        }
    }

    function buildBilibiliUrl(url) {
        try {
            const u = new URL(url);
            u.searchParams.set('t', '0');
            return u.toString();
        } catch {
            return url;
        }
    }

    function buildYouTubeUrl(url) {
        try {
            const u = new URL(url);
            u.searchParams.delete('t');
            u.searchParams.delete('start');
            u.searchParams.delete('time_continue');
            return u.toString();
        } catch {
            return url;
        }
    }

    function buildUrlFromStart(url) {
        if (url.includes('bilibili.com/video/')) {
            return buildBilibiliUrl(url);
        }
        if (url.includes('youtube.com/watch') || url.includes('youtu.be/')) {
            return buildYouTubeUrl(url);
        }
        return url;
    }

    function parseRepoUrl(url) {
        const m = url.match(/github\.com\/([^/]+)\/([^/\s.]+?)(?:\.git)?$/);
        if (!m) return null;
        return { owner: m[1], repo: m[2] };
    }

    // ==================== Notification System ====================
    const notify = {
        toast: (message, type = 'success') => {
            let toast = $('#pl-toast');
            if (!toast) {
                toast = document.createElement('div');
                toast.id = 'pl-toast';
                document.body.appendChild(toast);
            }

            const colors = {
                success: '#4CAF50',
                error: '#FF6B6B',
                warning: '#FFC107'
            };

            setHTML(toast, `
                <div style="
                    position: fixed;
                    right: 20px;
                    bottom: 20px;
                    background: ${colors[type] || colors.success};
                    color: white;
                    padding: 12px 20px;
                    border-radius: 8px;
                    box-shadow: 0 4px 12px rgba(0, 0, 0, 0.15);
                    z-index: 2147483647;
                    font-size: 14px;
                    display: flex;
                    align-items: center;
                    gap: 8px;
                    animation: pl-toast-in 0.22s ease;
                    cursor: pointer;
                ">${type === 'success' ? '✓' : type === 'error' ? '✗' : '⚠'} ${message}</div>
            `);

            const hide = () => {
                if (toast.firstElementChild) {
                    toast.firstElementChild.style.animation = 'pl-toast-out 0.22s ease';
                    setTimeout(() => setHTML(toast, ''), 300);
                }
            };

            toast.onclick = hide;
            setTimeout(hide, 4000);
        },

        confirm: (message, title = '确认') => {
            return new Promise(resolve => {
                let modal = $('#pl-confirm-modal');
                if (!modal) {
                    modal = document.createElement('div');
                    modal.id = 'pl-confirm-modal';
                    document.body.appendChild(modal);
                }

                setHTML(modal, `
                    <div style="
                        position: fixed;
                        top: 0;
                        left: 0;
                        width: 100%;
                        height: 100%;
                        background: rgba(0,0,0,0.5);
                        z-index: 2147483647;
                        display: flex;
                        align-items: center;
                        justify-content: center;
                    ">
                        <div style="
                            background: white;
                            padding: 24px;
                            border-radius: 12px;
                            max-width: 320px;
                            width: 90%;
                            box-shadow: 0 4px 20px rgba(0,0,0,0.15);
                        ">
                            <div style="font-size: 16px; font-weight: 600; margin-bottom: 8px; color: #222;">${title}</div>
                            <div style="font-size: 14px; color: #666; margin-bottom: 20px;">${message}</div>
                            <div style="display: flex; gap: 12px;">
                                <button id="pl-confirm-cancel" style="flex:1;padding:10px;border:1px solid #ddd;border-radius:8px;background:#fff;cursor:pointer;font-size:14px;color:#666;">取消</button>
                                <button id="pl-confirm-ok" style="flex:1;padding:10px;border:none;border-radius:8px;background:#FF6B6B;cursor:pointer;font-size:14px;color:#fff;">确定</button>
                            </div>
                        </div>
                    </div>
                `);

                const cleanup = () => { setTimeout(() => setHTML(modal, ''), 0); };

                $('#pl-confirm-ok', modal).onclick = () => {
                    cleanup();
                    resolve(true);
                };
                $('#pl-confirm-cancel', modal).onclick = () => {
                    cleanup();
                    resolve(false);
                };
                modal.onclick = (e) => {
                    if (e.target === modal.firstElementChild) {
                        cleanup();
                        resolve(false);
                    }
                };
            });
        }
    };

    // ==================== GitHub API ====================
    const githubApi = {
        request(method, url, token, body) {
            return new Promise((resolve, reject) => {
                const headers = {
                    'Authorization': 'Bearer ' + token,
                    'Accept': 'application/vnd.github.v3+json'
                };
                if (body) {
                    headers['Content-Type'] = 'application/json';
                }
                GM_xmlhttpRequest({
                    method: method,
                    url: url,
                    headers: headers,
                    data: body ? JSON.stringify(body) : undefined,
                    onload: function(resp) {
                        if (resp.status >= 200 && resp.status < 300) {
                            resolve(JSON.parse(resp.responseText));
                        } else {
                            reject({ status: resp.status, body: resp.responseText });
                        }
                    },
                    onerror: function(err) { reject(err); },
                    ontimeout: function() { reject(new Error('timeout')); }
                });
            });
        },

        fetchFile(owner, repo, token) {
            const url = 'https://api.github.com/repos/' + owner + '/' + repo + '/contents/playlists.json';
            return githubApi.request('GET', url, token).then(resp => ({
                sha: resp.sha,
                data: JSON.parse(decodeURIComponent(escape(atob(resp.content))))
            })).catch(err => {
                if (err.status === 404) return null;
                throw err;
            });
        },

        pushFile(owner, repo, token, data, sha, message) {
            const url = 'https://api.github.com/repos/' + owner + '/' + repo + '/contents/playlists.json';
            const body = {
                message: message || 'sync: update playlists',
                content: btoa(unescape(encodeURIComponent(JSON.stringify(data, null, 2))))
            };
            if (sha) body.sha = sha;
            return githubApi.request('PUT', url, token, body).then(resp => ({
                sha: resp.content.sha
            }));
        },

        // 创建仓库（不会自动初始化，用于后续 initEmptyRepo）
        ensureRepo(owner, repo, token) {
            return githubApi.request('GET', 'https://api.github.com/repos/' + owner + '/' + repo, token)
                .then(function() { return true; })
                .catch(function(err) {
                    if (err.status === 404) {
                        return githubApi.request('POST', 'https://api.github.com/user/repos', token, {
                            name: repo,
                            private: true,
                            description: 'PlayList sync data'
                        }).then(function() { return false; });
                    }
                    throw err;
                });
        },

        // 空仓库（无任何 commit）初始化：通过 Git Database API 创建初始 commit
        initEmptyRepo(owner, repo, token, syncData, message) {
            var content = JSON.stringify(syncData, null, 2);
            return githubApi.request('POST', 'https://api.github.com/repos/' + owner + '/' + repo + '/git/blobs', token, {
                content: content,
                encoding: 'utf-8'
            }).then(function(blobRes) {
                return githubApi.request('POST', 'https://api.github.com/repos/' + owner + '/' + repo + '/git/trees', token, {
                    tree: [{ path: 'playlists.json', mode: '100644', type: 'blob', sha: blobRes.sha }]
                }).then(function(treeRes) {
                    return githubApi.request('POST', 'https://api.github.com/repos/' + owner + '/' + repo + '/git/commits', token, {
                        message: message,
                        tree: treeRes.sha
                    }).then(function(commitRes) {
                        return githubApi.request('POST', 'https://api.github.com/repos/' + owner + '/' + repo + '/git/refs', token, {
                            ref: 'refs/heads/main',
                            sha: commitRes.sha
                        }).then(function() {
                            return commitRes.sha;
                        });
                    });
                });
            });
        }
    };

    // ==================== GitHub Sync Manager ====================
    const githubSync = {
        enabled: false,
        token: '',
        repoUrl: '',
        owner: '',
        repo: '',
        syncInterval: 60,
        lastRemoteSha: '',
        lastSyncTime: 0,
        pushTimer: null,
        intervalId: null,
        _onDataChanged: null,
        _lastFetchedData: null,
        _suppressPush: false,

        configure(opts) {
            this.enabled = !!opts.enabled;
            this.token = opts.token || '';
            this.repoUrl = opts.repoUrl || '';
            this.syncInterval = opts.syncInterval || 60;
            this.lastRemoteSha = opts.lastSha || '';
            this.lastSyncTime = opts.lastSyncTime || 0;

            if (this.repoUrl) {
                const parsed = parseRepoUrl(this.repoUrl);
                if (parsed) {
                    this.owner = parsed.owner;
                    this.repo = parsed.repo;
                }
            }
        },

        isConfigured() {
            return this.enabled && this.token && this.owner && this.repo;
        },

        getStatus() {
            return {
                enabled: this.enabled,
                lastSyncTime: this.lastSyncTime,
                lastSha: this.lastRemoteSha
            };
        },

        formatTime(ts) {
            if (!ts) return '从未同步';
            const d = new Date(ts);
            const pad = (n) => (n < 10 ? '0' : '') + n;
            return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) +
                ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds());
        },

        // 构建上传用的数据（去掉 thumbData）
        buildSyncData(lists, currentListId, currentIndex, playMode, autoJump, settings) {
            const strippedLists = lists.map(function(l) {
                return {
                    id: l.id,
                    name: l.name,
                    videos: l.videos.map(function(v) {
                        return { id: v.id, url: v.url, title: v.title, thumb: v.thumb || '' };
                    })
                };
            });
            return {
                version: 1,
                lists: strippedLists
            };
        },

        // 生成 commit message：只包含变更的列表名 + 设备名
        _buildCommitMsg: function(syncDataLists, remoteLists, prefix) {
            var changed = [];
            if (!remoteLists || !remoteLists.length) {
                changed = syncDataLists.map(function(l) { return l.name; });
            } else {
                var remoteById = {};
                remoteLists.forEach(function(r) { remoteById[r.id] = r; });
                syncDataLists.forEach(function(l) {
                    var r = remoteById[l.id];
                    // 比较关键字段，避免全对象序列化的边缘情况
                    var localKey = JSON.stringify({ n: l.name, v: l.videos });
                    var remoteKey = JSON.stringify({ n: r ? r.name : null, v: r ? r.videos : null });
                    if (localKey !== remoteKey) {
                        changed.push(l.name);
                    }
                });
                if (changed.length === 0) {
                    // metadata-only 变更：用通用描述
                    var deviceName = storage.ghDeviceName();
                    var msg = prefix + ' settings';
                    if (deviceName) msg += ' [' + deviceName + ']';
                    return msg;
                }
            }
            var deviceName = storage.ghDeviceName();
            var msg = prefix + ' ' + (changed.length > 5 ? changed.slice(0, 5).join(', ') + ' 等' + changed.length + '个列表' : changed.join(', '));
            if (deviceName) msg += ' [' + deviceName + ']';
            return msg;
        },

        // 供外部设置数据变更回调
        onDataChanged(fn) { this._onDataChanged = fn; },

        // 拉取远程 → 远程优先覆盖本地
        fetchRemote: function() {
            var self = this;
            if (!self.isConfigured()) return Promise.resolve(null);
            return githubApi.fetchFile(self.owner, self.repo, self.token).then(function(result) {
                if (!result) return null; // 远程无文件
                self.lastRemoteSha = result.sha;
                self.lastSyncTime = Date.now();
                self._lastFetchedData = result.data;
                storage.setGhLastSha(self.lastRemoteSha);
                storage.setGhLastSyncTime(self.lastSyncTime);
                return result.data;
            }).catch(function(err) {
                console.error('[play_lister] fetchRemote 失败:', err);
                return null;
            });
        },

        // 强制拉取（设置页按钮触发）
        forcePull: function() {
            var self = this;
            if (!self.isConfigured()) {
                notify.toast('请先配置 GitHub 同步', 'warning');
                return Promise.resolve();
            }
            return self.fetchRemote().then(function(data) {
                if (data && self._onDataChanged) {
                    self._onDataChanged(data);
                    notify.toast('已从 GitHub 拉取最新数据', 'success');
                } else if (!data) {
                    // 远程无文件，推本地上去
                    notify.toast('远程仓库无数据，请先本地修改触发推送', 'warning');
                }
            });
        },

        // 强制推送（设置页按钮触发）：本地优先，自动处理空仓库初始化
        forcePush: function(lists, currentListId, currentIndex, playMode, autoJump, settings) {
            var self = this;
            if (!self.isConfigured()) {
                notify.toast('请先配置 GitHub 同步', 'warning');
                return Promise.resolve();
            }
            var syncData = self.buildSyncData(lists, currentListId, currentIndex, playMode, autoJump, settings);
            var msg = '';
            return githubApi.ensureRepo(self.owner, self.repo, self.token).then(function() {
                return githubApi.fetchFile(self.owner, self.repo, self.token).then(function(remote) {
                    var remoteSha = remote ? remote.sha : null;
                    msg = self._buildCommitMsg(syncData.lists, remote ? remote.data.lists : null, 'push');
                    return githubApi.pushFile(self.owner, self.repo, self.token, syncData, remoteSha, msg).then(function(result) {
                        self.lastRemoteSha = result.sha;
                        self.lastSyncTime = Date.now();
                        self._lastFetchedData = syncData;
                        storage.setGhLastSha(self.lastRemoteSha);
                        storage.setGhLastSyncTime(self.lastSyncTime);
                        notify.toast('强制推送成功', 'success');
                    });
                }).catch(function(err) {
                    if (err.status === 409 && err.body && err.body.indexOf('Git Repository is empty') !== -1) {
                        // 空仓库：先初始化再推送
                        if (!msg) msg = self._buildCommitMsg(syncData.lists, null, 'init');
                        return githubApi.initEmptyRepo(self.owner, self.repo, self.token, syncData, msg).then(function() {
                            self.lastSyncTime = Date.now();
                            storage.setGhLastSyncTime(self.lastSyncTime);
                            notify.toast('仓库已初始化并推送成功', 'success');
                        });
                    }
                    throw err;
                });
            }).catch(function(err) {
                notify.toast('强制推送失败: ' + (err && err.status ? err.status : '网络错误'), 'error');
                console.error('[play_lister] forcePush 失败:', err);
            });
        },

        // 推送本地到远程
        pushLocal: function(lists, currentListId, currentIndex, playMode, autoJump, settings) {
            var self = this;
            if (!self.isConfigured()) return Promise.resolve();
            var syncData = self.buildSyncData(lists, currentListId, currentIndex, playMode, autoJump, settings);
            var msg = '';
            // 先 GET 最新 sha
            return githubApi.fetchFile(self.owner, self.repo, self.token).then(function(remote) {
                var remoteSha = remote ? remote.sha : null;
                // 如果远程存在，对比内容是否相同
                if (remote && JSON.stringify(remote.data) === JSON.stringify(syncData)) {
                    return; // 内容相同，跳过
                }
                msg = self._buildCommitMsg(syncData.lists, remote ? remote.data.lists : null, 'update');
                return githubApi.pushFile(self.owner, self.repo, self.token, syncData, remoteSha, msg).then(function(result) {
                    self.lastRemoteSha = result.sha;
                    self.lastSyncTime = Date.now();
                    self._lastFetchedData = syncData;
                    storage.setGhLastSha(self.lastRemoteSha);
                    storage.setGhLastSyncTime(self.lastSyncTime);
                    notify.toast('已同步到 GitHub', 'success');
                });
            }).catch(function(err) {
                if (err.status === 409) {
                    // 空仓库（无 commit）：用 Git Database API 创建初始 commit
                    if (err.body && err.body.indexOf('Git Repository is empty') !== -1) {
                        if (!msg) msg = self._buildCommitMsg(syncData.lists, null, 'update');
                        console.log('[play_lister] 空仓库，初始化 commit');
                        return githubApi.initEmptyRepo(self.owner, self.repo, self.token, syncData, msg).then(function() {
                            // 初始化后重新获取 sha 并推送
                            return githubApi.fetchFile(self.owner, self.repo, self.token).then(function(remote) {
                                var sha = remote ? remote.sha : null;
                                return githubApi.pushFile(self.owner, self.repo, self.token, syncData, sha, msg).then(function(result) {
                                    self.lastRemoteSha = result.sha;
                                    self.lastSyncTime = Date.now();
                                    self._lastFetchedData = syncData;
                                    storage.setGhLastSha(self.lastRemoteSha);
                                    storage.setGhLastSyncTime(self.lastSyncTime);
                                    notify.toast('已同步到 GitHub', 'success');
                                });
                            });
                        });
                    }
                    // SHA 冲突：远程优先，拉取覆盖本地
                    console.log('[play_lister] push 409 conflict, pulling remote');
                    return self.fetchRemote().then(function(data) {
                        if (data && self._onDataChanged) {
                            self._onDataChanged(data);
                        }
                    });
                }
                console.error('[play_lister] pushLocal 失败:', err);
            });
        },

        schedulePush: function(lists, currentListId, currentIndex, playMode, autoJump, settings) {
            var self = this;
            if (!self.isConfigured() || self._suppressPush) return;
            clearTimeout(self.pushTimer);
            self.pushTimer = setTimeout(function() {
                self.pushLocal(lists, currentListId, currentIndex, playMode, autoJump, settings);
            }, 2000);
        },

        startPeriodicSync: function() {
            var self = this;
            self.stopPeriodicSync();
            if (!self.isConfigured()) return;
            self.intervalId = setInterval(function() {
                self.fetchRemote().then(function(data) {
                    if (data && self._onDataChanged &&
                        JSON.stringify(data) !== JSON.stringify(self._lastFetchedData)) {
                        self._lastFetchedData = data;
                        self._onDataChanged(data);
                        notify.toast('已从 GitHub 同步最新数据', 'success');
                    }
                });
            }, self.syncInterval * 1000);
        },

        stopPeriodicSync: function() {
            if (this.intervalId) {
                clearInterval(this.intervalId);
                this.intervalId = null;
            }
        },

        setSyncInterval: function(seconds) {
            this.syncInterval = seconds;
            storage.setGhSyncInterval(seconds);
            if (this.isConfigured() && this.enabled) {
                this.startPeriodicSync();
            }
        },

        // 完整初始化
        init: function(lists, currentListId, currentIndex, playMode, autoJump, settings) {
            var self = this;
            self.configure({
                enabled: storage.ghEnabled(),
                token: storage.ghToken(),
                repoUrl: storage.ghRepoUrl(),
                syncInterval: storage.ghSyncInterval(),
                lastSha: storage.ghLastSha(),
                lastSyncTime: storage.ghLastSyncTime()
            });

            if (!self.isConfigured()) return;

            // 跨标签共享限流：距上次同步不足 syncInterval 秒则跳过
            var now = Date.now();
            var lastSync = storage.ghLastSyncTime();
            var minGap = self.syncInterval * 1000;
            if (lastSync && (now - lastSync) < minGap) {
                console.log('[play_lister] 距上次同步 ' + Math.round((now - lastSync) / 1000) + 's，跳过拉取');
                self.startPeriodicSync();
                return;
            }

            // 启动时拉取远程
            self.fetchRemote().then(function(data) {
                if (data && self._onDataChanged) {
                    // 对比本地和远程
                    var localData = self.buildSyncData(lists, currentListId, currentIndex, playMode, autoJump, settings);
                    if (JSON.stringify(data) !== JSON.stringify(localData)) {
                        console.log('[play_lister] 远程数据与本地不同，远程覆盖本地');
                        self._onDataChanged(data);
                    }
                } else if (!data) {
                    // 远程无文件，推本地
                    console.log('[play_lister] 远程无文件，推送本地数据');
                    self.pushLocal(lists, currentListId, currentIndex, playMode, autoJump, settings);
                }
                self.startPeriodicSync();
            });
        }
    };

    // ==================== Styles ====================
    const styles = `
        @keyframes pl-toast-in {
            0% { transform: translateX(100%) scale(0.9); opacity: 0; }
            60% { transform: translateX(-4px) scale(1.02); }
            100% { transform: translateX(0) scale(1); opacity: 1; }
        }
        @keyframes pl-toast-out {
            from { transform: translateX(0) scale(1); opacity: 1; }
            to { transform: translateX(100%) scale(0.9); opacity: 0; }
        }
        @keyframes pl-panel-in {
            from { opacity: 0; transform: translateY(-50%) translateX(20px); }
            to { opacity: 1; transform: translateY(-50%) translateX(0); }
        }
        @keyframes pl-settings-in {
            from { opacity: 0; transform: translateX(16px); }
            to { opacity: 1; transform: translateX(0); }
        }
        @keyframes pl-modal-in {
            from { opacity: 0; }
            to { opacity: 1; }
        }
        @keyframes pl-modal-pop {
            from { opacity: 0; transform: scale(0.92); }
            to { opacity: 1; transform: scale(1); }
        }
        @keyframes pl-pulse {
            0%, 100% { box-shadow: 0 0 4px rgba(255,107,107,0.6); }
            50% { box-shadow: 0 0 10px rgba(255,107,107,0.9); }
        }

        /* Quick Add Button - Fixed position, separate from bar */
        #playlist-quick-add {
            position: fixed;
            right: 5px;
            top: calc(70% - 80px);
            width: 28px;
            height: 28px;
            background: #FF6B6B;
            border-radius: 50%;
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            box-shadow: 0 2px 6px rgba(255,107,107,0.4);
            color: white;
            transition: all 0.15s;
            z-index: 99998;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        #playlist-quick-add svg {
            display: block;
            width: 14px;
            height: 14px;
        }
        #playlist-quick-add:hover {
            background: #FF5252;
            box-shadow: 0 3px 10px rgba(255,107,107,0.5);
            transform: scale(1.08);
        }
        #playlist-quick-add.success {
            background: #4CAF50;
            animation: pl-qadd-pop 0.28s cubic-bezier(0.22, 0.61, 0.36, 1);
        }
        #playlist-quick-add:active {
            transform: scale(0.9);
            transition: transform 0.08s;
        }
        @keyframes pl-qadd-pop {
            0% { transform: scale(1); }
            40% { transform: scale(1.2); }
            100% { transform: scale(1); }
        }

        /* Toggle Button - Fixed position */
        #playlist-toggle {
            position: fixed;
            right: 0;
            top: 70%;
            transform: translateY(-50%);
            width: 40px;
            height: 100px;
            background: #fff;
            border-radius: 8px 0 0 8px;
            box-shadow: 0 2px 8px rgba(0,0,0,0.1);
            display: flex;
            align-items: center;
            justify-content: center;
            cursor: pointer;
            font-size: 20px;
            color: #222;
            z-index: 99997;
            transition: all 0.15s;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        #playlist-toggle:hover {
            background: #f7f7f7;
            color: #FF6B6B;
        }
        #playlist-toggle .pl-icon {
            pointer-events: none;
        }

        /* Auto Jump Indicator */
        #autojump-indicator {
            position: absolute;
            top: 6px;
            right: 6px;
            width: 8px;
            height: 8px;
            border-radius: 50%;
            background: #999;
            transition: all 0.15s;
            z-index: 2;
            cursor: pointer;
        }
        #autojump-indicator.active {
            background: #FF6B6B;
            box-shadow: 0 0 8px rgba(255,107,107,0.6);
            animation: pl-pulse 1.6s ease-in-out infinite;
        }
        #autojump-indicator.disabled {
            background: #999;
            opacity: 0.5;
        }
        #autojump-indicator:hover {
            transform: scale(1.2);
        }

        /* Main Panel - Fixed position */
        #playlist-panel {
            position: fixed;
            right: 40px;
            top: 50%;
            transform: translateY(-50%);
            width: 360px;
            height: min(680px, calc(100vh - 40px));
            background: #fff;
            border-radius: 12px;
            box-shadow: 0 4px 20px rgba(0,0,0,0.15);
            display: none;
            flex-direction: column;
            overflow: hidden;
            z-index: 99996;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        #playlist-panel.expanded {
            display: flex;
            animation: pl-panel-in 0.22s cubic-bezier(0.22, 0.61, 0.36, 1);
        }

        @media (max-height: 480px) {
            #playlist-panel {
                top: 20px;
                transform: none;
                max-height: calc(100vh - 40px);
            }
        }

        /* Player Control Bar - Unified Centered Design */
        .pl-player {
            height: 150px;
            flex-shrink: 0;
            position: relative;
            overflow: hidden;
        }
        .pl-player-bg {
            position: absolute;
            inset: -15px;
            background-size: cover;
            background-position: center;
            filter: blur(12px) brightness(0.45);
            z-index: 0;
            transition: background-image 0.4s ease;
        }
        .pl-player-overlay {
            position: relative;
            z-index: 1;
            width: 100%;
            height: 100%;
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            padding: 12px 16px;
            box-sizing: border-box;
        }

        /* Main Controls - Center Play Button with Prev/Next */
        .pl-player-main-ctrls {
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 32px;
        }
        .pl-prev-btn, .pl-next-btn {
            width: 38px;
            height: 38px;
            border: none;
            background: rgba(255,255,255,0.18);
            border-radius: 50%;
            color: white;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.15s;
            padding: 0;
        }
        .pl-prev-btn:hover:not(:disabled),
        .pl-next-btn:hover:not(:disabled) {
            background: rgba(255,255,255,0.32);
            transform: scale(1.08);
        }
        .pl-prev-btn:disabled,
        .pl-next-btn:disabled {
            opacity: 0.25;
            cursor: not-allowed;
        }
        .pl-prev-btn:active:not(:disabled),
        .pl-next-btn:active:not(:disabled) {
            transform: scale(0.9);
            transition: transform 0.08s;
        }
        .pl-prev-btn svg,
        .pl-next-btn svg {
            display: block;
            width: 18px;
            height: 18px;
        }
        .pl-main-play {
            width: 58px;
            height: 58px;
            border: none;
            background: #FF6B6B;
            border-radius: 50%;
            color: white;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            transition: all 0.15s;
            box-shadow: 0 3px 12px rgba(255,107,107,0.45);
            padding: 0;
        }
        .pl-main-play:hover:not(:disabled) {
            background: #FF5252;
            transform: scale(1.08);
            box-shadow: 0 4px 16px rgba(255,107,107,0.55);
        }
        .pl-main-play:disabled {
            background: #666;
            opacity: 0.5;
            cursor: not-allowed;
        }
        .pl-main-play:active:not(:disabled) {
            transform: scale(0.94);
            transition: transform 0.08s;
        }
        .pl-main-play svg {
            display: block;
            width: 26px;
            height: 26px;
        }

        .pl-player-info {
            position: absolute;
            bottom: 24px;
            left: 12px;
            right: 12px;
            text-align: center;
        }
        .pl-player-title {
            font-size: 13px;
            font-weight: 500;
            color: #fff;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            max-width: 280px;
            margin: 3px auto 0;
        }
        .pl-player-title-marquee {
            animation: pl-marquee 9s linear infinite;
        }
        @keyframes pl-marquee {
            0%, 20% { transform: translateX(0);
 }            80%, 100% { transform: translateX(-50%);
 }        }

        .pl-player-count {
            position: absolute;
            bottom: 8px;
            right: 12px;
            font-size: 10px;
            color: rgba(255,255,255,0.5);
        }

        /* Empty player state */
        .pl-player-empty {
            height: 120px;
            background: linear-gradient(180deg, #2a2a2a 0%, #1a1a1a 100%);
            display: flex;
            flex-direction: column;
            align-items: center;
            justify-content: center;
            color: rgba(255,255,255,0.5);
            font-size: 13px;
            gap: 8px;
        }

        /* List Selector */
        .pl-list-bar {
            height: 54px;
            padding: 10px 12px;
            border-bottom: 1px solid #e5e5e5;
            display: flex;
            gap: 8px;
            align-items: center;
            background: #f7f7f7;
            flex-shrink: 0;
            box-sizing: border-box;
        }
        .pl-list-select {
            flex: 1;
            padding: 8px 10px;
            border: 1px solid #ddd;
            border-radius: 6px;
            font-size: 13px;
            background: #fff;
            cursor: pointer;
            height: 34px;
            box-sizing: border-box;
        }
        .pl-icon-btn {
            width: 34px;
            height: 34px;
            border: 1px solid #ddd;
            border-radius: 6px;
            background: #fff;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 12px;
            color: #555;
            box-sizing: border-box;
            padding: 0;
            flex-shrink: 0;
        }
        .pl-icon-btn:hover {
            background: #f0f0f0;
            border-color: #ccc;
        }
        .pl-icon-btn:active {
            transform: scale(0.94);
            transition: transform 0.08s;
        }

        /* Add Button */
        .pl-add-section {
            padding: 10px 12px;
            border-bottom: 1px solid #e5e5e5;
            flex-shrink: 0;
        }
        .pl-add-btn {
            width: 100%;
            padding: 8px;
            border: 2px dashed #FF6B6B;
            border-radius: 8px;
            background: #fff5f5;
            color: #FF6B6B;
            font-size: 13px;
            font-weight: 500;
            cursor: pointer;
            transition: all 0.15s;
            display: flex;
            align-items: center;
            justify-content: center;
            gap: 6px;
            height: 38px;
            box-sizing: border-box;
        }
        .pl-add-btn:hover {
            background: #FF6B6B;
            color: #fff;
            border-style: solid;
        }
        .pl-add-btn.success {
            background: #4caf50;
            border-color: #4caf50;
            color: #fff;
            border-style: solid;
        }
        .pl-add-btn:active {
            transform: scale(0.97);
            transition: transform 0.08s;
        }

        /* Video List */
        .pl-content {
            flex: 1;
            overflow-y: auto;
            padding: 8px;
            min-height: 0;
            scroll-behavior: smooth;
        }
        .pl-video-item {
            display: flex;
            align-items: center;
            gap: 8px;
            padding: 8px 10px;
            border-radius: 8px;
            cursor: pointer;
            position: relative;
            height: 56px;
            box-sizing: border-box;
            margin-bottom: 4px;
            transition: background 0.12s;
        }
        .pl-video-item:hover {
            background: #f7f7f7;
        }
        .pl-video-item.active {
            background: #fff0f0;
        }
        .pl-video-item.active::before {
            content: '';
            position: absolute;
            left: 0;
            top: 4px;
            bottom: 4px;
            width: 3px;
            background: #FF6B6B;
            border-radius: 0 2px 2px 0;
        }

        .pl-drag-handle {
            cursor: grab;
            padding: 2px 4px;
            color: #bbb;
            font-size: 10px;
            line-height: 1;
            user-select: none;
            display: flex;
            flex-direction: column;
            align-items: center;
            gap: 1px;
        }
        .pl-drag-handle span {
            line-height: 0.8;
        }
        .pl-drag-handle:active {
            cursor: grabbing;
        }
        .pl-video-item.active .pl-drag-handle {
            visibility: hidden;
        }

        .pl-video-index {
            width: 20px;
            text-align: center;
            font-size: 12px;
            color: #999;
        }
        .pl-video-item.active .pl-video-index {
            display: none;
        }
        .pl-playing-icon {
            width: 20px;
            text-align: center;
            color: #FF6B6B;
            font-size: 12px;
            display: none;
        }
        .pl-video-item.active .pl-playing-icon {
            display: block;
        }

        .pl-video-thumb {
            width: 56px;
            height: 40px;
            border-radius: 4px;
            object-fit: cover;
            background: #eee;
            flex-shrink: 0;
            transition: opacity 0.15s;
        }
        .pl-video-info {
            flex: 1;
            min-width: 0;
            overflow: hidden;
        }
        .pl-video-title {
            font-size: 13px;
            color: #222;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
            margin-bottom: 2px;
            transition: color 0.15s, font-weight 0.15s;
        }
        .pl-video-item.active .pl-video-title {
            font-weight: 500;
            color: #FF6B6B;
        }
        .pl-video-url {
            font-size: 11px;
            color: #717171;
            white-space: nowrap;
            overflow: hidden;
            text-overflow: ellipsis;
        }

        .pl-actions {
            display: flex;
            gap: 4px;
            opacity: 0;
            transition: opacity 0.15s;
        }
        .pl-video-item:hover .pl-actions {
            opacity: 1;
        }
        .pl-action-btn {
            padding: 4px 8px;
            font-size: 11px;
            border: none;
            border-radius: 4px;
            background: #f0f0f0;
            cursor: pointer;
            color: #666;
            height: 24px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .pl-action-btn:hover {
            background: #e0e0e0;
        }
        .pl-action-btn.delete:hover {
            background: #FF6B6B;
            color: white;
        }
        .pl-action-btn:active {
            transform: scale(0.92);
            transition: transform 0.08s;
        }

        .pl-empty {
            text-align: center;
            padding: 32px 20px;
            color: #999;
            font-size: 13px;
            line-height: 1.6;
        }

        /* Footer */
        .pl-footer {
            padding: 8px 12px;
            border-top: 1px solid #e5e5e5;
            display: flex;
            gap: 8px;
            background: #f7f7f7;
            flex-shrink: 0;
            box-sizing: border-box;
            height: 44px;
            align-items: center;
        }
        .pl-footer-btn {
            flex: 1;
            padding: 6px 8px;
            border: 1px solid #ddd;
            border-radius: 6px;
            background: #fff;
            cursor: pointer;
            font-size: 12px;
            color: #555;
            height: 28px;
            display: flex;
            align-items: center;
            justify-content: center;
        }
        .pl-footer-btn:hover {
            background: #f0f0f0;
            border-color: #ccc;
        }
        .pl-footer-btn:active {
            transform: scale(0.96);
            transition: transform 0.08s;
        }
        #btn-autojump.active {
            background: #fff0f0;
            color: #FF6B6B;
            border-color: #FF6B6B;
        }

        /* Modal */
        .pl-modal-overlay {
            position: fixed;
            top: 0;
            left: 0;
            width: 100%;
            height: 100%;
            background: rgba(0,0,0,0.4);
            z-index: 2147483647;
            display: none;
            align-items: center;
            justify-content: center;
        }
        .pl-modal-overlay.show {
            display: flex;
            animation: pl-modal-in 0.15s ease-out;
        }
        .pl-modal-overlay.show .pl-modal {
            animation: pl-modal-pop 0.2s cubic-bezier(0.22, 0.61, 0.36, 1);
        }
        .pl-modal {
            background: #fff;
            padding: 20px;
            border-radius: 12px;
            box-shadow: 0 4px 20px rgba(0,0,0,0.2);
            width: 280px;
            box-sizing: border-box;
        }
        .pl-modal-title {
            font-size: 16px;
            font-weight: 600;
            margin-bottom: 16px;
            color: #222;
        }
        .pl-modal-input {
            width: 100%;
            padding: 10px 12px;
            border: 1px solid #ddd;
            border-radius: 8px;
            margin-bottom: 16px;
            font-size: 14px;
            box-sizing: border-box;
            outline: none;
        }
        .pl-modal-input:focus {
            border-color: #FF6B6B;
        }
        .pl-modal-btns {
            display: flex;
            gap: 10px;
        }
        .pl-modal-btn {
            flex: 1;
            padding: 10px;
            border: none;
            border-radius: 8px;
            cursor: pointer;
            font-size: 14px;
            transition: all 0.15s;
        }
        .pl-modal-btn.cancel {
            background: #f0f0f0;
            color: #666;
        }
        .pl-modal-btn.cancel:hover {
            background: #e0e0e0;
        }
        .pl-modal-btn.confirm {
            background: #FF6B6B;
            color: #fff;
        }
        .pl-modal-btn.confirm:hover {
            background: #FF5252;
        }
        .pl-modal-btn:active {
            transform: scale(0.95);
            transition: transform 0.08s;
        }

        /* Settings Panel */
        .pl-settings-panel {
            position: absolute;
            top: 0;
            left: 0;
            right: 0;
            bottom: 0;
            background: #fff;
            z-index: 10;
            padding: 16px;
            display: none;
            flex-direction: column;
            box-sizing: border-box;
        }
        .pl-settings-panel.show {
            display: flex;
            animation: pl-settings-in 0.2s cubic-bezier(0.22, 0.61, 0.36, 1);
        }
        .pl-settings-header {
            display: flex;
            align-items: center;
            gap: 12px;
            padding-bottom: 12px;
            border-bottom: 1px solid #e5e5e5;
            margin-bottom: 16px;
        }
        .pl-settings-back {
            width: 32px;
            height: 32px;
            border: none;
            background: #f7f7f7;
            border-radius: 6px;
            cursor: pointer;
            display: flex;
            align-items: center;
            justify-content: center;
            font-size: 14px;
            transition: background 0.12s;
        }
        .pl-settings-back:hover {
            background: #e8e8e8;
        }
        .pl-settings-back:active {
            transform: scale(0.92);
            transition: transform 0.08s;
        }
        .pl-settings-title {
            font-size: 16px;
            font-weight: 600;
            color: #222;
        }
        .pl-settings-content {
            flex: 1;
            overflow-y: auto;
            scroll-behavior: smooth;
            padding-bottom: 48px;
        }
        .pl-setting-item {
            padding: 16px 0;
            border-bottom: 1px solid #f0f0f0;
        }
        .pl-setting-label {
            font-size: 14px;
            color: #222;
            margin-bottom: 8px;
        }
        .pl-setting-desc {
            font-size: 12px;
            color: #999;
        }
        .pl-setting-control {
            margin-top: 8px;
        }
        .pl-toggle {
            display: inline-block;
            width: 44px;
            height: 24px;
            background: #ddd;
            border-radius: 12px;
            position: relative;
            cursor: pointer;
            transition: background 0.15s;
        }
        .pl-toggle.active {
            background: #FF6B6B;
        }
        .pl-toggle::after {
            content: '';
            position: absolute;
            width: 20px;
            height: 20px;
            background: #fff;
            border-radius: 50%;
            top: 2px;
            left: 2px;
            transition: transform 0.22s cubic-bezier(0.34, 1.56, 0.64, 1);
        }
        .pl-toggle.active::after {
            transform: translateX(20px);
        }

        /* Scrollbar */
        .pl-content::-webkit-scrollbar {
            width: 5px;
        }
        .pl-content::-webkit-scrollbar-thumb {
            background: #d0d0d0;
            border-radius: 3px;
        }
        .pl-content::-webkit-scrollbar-thumb:hover {
            background: #b0b0b0;
        }
        .pl-settings-content::-webkit-scrollbar {
            width: 0;
        }

        /* GitHub Sync */
        .pl-gh-section {
            border-top: 1px solid #e5e5e5;
            margin-top: 8px;
            padding-top: 12px;
        }
        .pl-gh-section-title {
            font-size: 14px;
            font-weight: 600;
            color: #222;
            margin-bottom: 12px;
        }
        .pl-gh-status {
            background: #f7f7f7;
            border-radius: 8px;
            padding: 10px 12px;
            margin-bottom: 12px;
            font-size: 12px;
            color: #666;
            line-height: 1.7;
        }
        .pl-gh-status span {
            color: #333;
            font-family: monospace;
            font-size: 11px;
            word-break: break-all;
        }
        .pl-gh-input {
            width: 100%;
            padding: 8px 10px;
            border: 1px solid #ddd;
            border-radius: 6px;
            font-size: 12px;
            box-sizing: border-box;
            outline: none;
            margin-bottom: 10px;
            font-family: monospace;
        }
        .pl-gh-input:focus {
            border-color: #FF6B6B;
        }
        .pl-gh-row {
            display: flex;
            gap: 8px;
            margin-bottom: 10px;
        }
        .pl-gh-btn {
            flex: 1;
            padding: 8px;
            border: 1px solid #ddd;
            border-radius: 6px;
            background: #fff;
            cursor: pointer;
            font-size: 12px;
            color: #555;
            text-align: center;
            transition: all 0.15s;
        }
        .pl-gh-btn:hover {
            background: #f0f0f0;
            border-color: #ccc;
        }
        .pl-gh-btn.primary {
            background: #FF6B6B;
            color: #fff;
            border-color: #FF6B6B;
        }
        .pl-gh-btn.primary:hover {
            background: #FF5252;
        }
        .pl-gh-btn:active {
            transform: scale(0.96);
            transition: transform 0.08s;
        }
        .pl-gh-slider-row {
            display: flex;
            align-items: center;
            gap: 8px;
            margin-bottom: 10px;
        }
        .pl-gh-slider-row input[type="range"] {
            flex: 1;
        }
        .pl-gh-slider-value {
            font-size: 12px;
            color: #666;
            min-width: 40px;
            text-align: right;
        }
        .pl-gh-toggle-row {
            display: flex;
            align-items: center;
            justify-content: space-between;
            margin-top: 12px;
        }
        .pl-gh-toggle-label {
            font-size: 13px;
            color: #333;
        }

        /* Settings Footer */
        .pl-settings-footer {
            padding: 12px 0 0;
            border-top: 1px solid #e5e5e5;
            display: flex;
            justify-content: space-between;
            align-items: center;
            flex-shrink: 0;
            margin-top: auto;
        }
        .pl-settings-footer-ver {
            font-size: 11px;
            color: #bbb;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .pl-settings-footer-gh {
            font-size: 11px;
            color: #bbb;
            font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
        }
        .pl-settings-footer-gh b {
            color: #999;
            font-weight: 600;
        }
    `;

    // ==================== SVG Icons ====================
    const ICONS = {
        prev: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 6h2v12H6zm3.5 6l8.5 6V6z"/></svg>',
        next: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 18l8.5-6L6 6v12zM16 6v12h2V6h-2z"/></svg>',
        play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z"/></svg>',
        pause: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z"/></svg>',
        add: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M19 13h-6v6h-2v-6H5v-2h6V5h2v6h6v2z"/></svg>',
        check: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M9 16.17L4.83 12l-1.42 1.41L9 19 21 7l-1.41-1.41z"/></svg>'
    };

    // ==================== UI Initialization ====================
    function createUI() {
        // Create Quick Add button
        let quickAdd = $('#playlist-quick-add');
        if (!quickAdd) {
            quickAdd = document.createElement('div');
            quickAdd.id = 'playlist-quick-add';
            quickAdd.title = '快捷添加当前视频';
            setHTML(quickAdd, ICONS.add);
            document.body.appendChild(quickAdd);
        }

        // Create Toggle button
        let toggle = $('#playlist-toggle');
        if (!toggle) {
            toggle = document.createElement('div');
            toggle.id = 'playlist-toggle';
            setHTML(toggle, '<span id="autojump-indicator"></span><span class="pl-icon">▶</span>');
            document.body.appendChild(toggle);
        }

        // Create Panel
        let panel = $('#playlist-panel');
        if (!panel) {
            panel = document.createElement('div');
            panel.id = 'playlist-panel';
            setHTML(panel, `
                <!-- Player Control Bar -->
                <div class="pl-player" id="player-area">
                    <div class="pl-player-bg" id="player-bg"></div>
                    <div class="pl-player-overlay">
                        <div class="pl-player-main-ctrls">
                            <button class="pl-prev-btn" id="btn-prev-main" title="上一首" disabled>
                                ${ICONS.prev}
                            </button>
                            <button class="pl-main-play" id="btn-play-main" disabled>
                                ${ICONS.play}
                            </button>
                            <button class="pl-next-btn" id="btn-next-main" title="下一首" disabled>
                                ${ICONS.next}
                            </button>
                        </div>
                        <div class="pl-player-info">
                            <div class="pl-player-title" id="player-title">点击列表项开始播放</div>
                        </div>
                        <div class="pl-player-count" id="player-count"></div>
                    </div>
                </div>

                <!-- List Selector -->
                <div class="pl-list-bar">
                    <select class="pl-list-select" id="list-select"></select>
                    <button class="pl-icon-btn" id="btn-new-list" title="新建列表">+</button>
                    <button class="pl-icon-btn" id="btn-rename" title="重命名">✎</button>
                    <button class="pl-icon-btn" id="btn-del-list" title="删除列表">🗑</button>
                </div>

                <!-- Add Button -->
                <div class="pl-add-section">
                    <button class="pl-add-btn" id="btn-add-current">
                        <span>+</span> 添加到列表
                    </button>
                </div>

                <!-- Video List -->
                <div class="pl-content" id="video-list-container">
                    <div id="video-list"></div>
                </div>

                <!-- Footer -->
                <div class="pl-footer">
                    <button class="pl-icon-btn" id="btn-settings" title="设置">⚙</button>
                    <button class="pl-footer-btn" id="btn-autojump" title="自动跳转开关"></button>
                    <button class="pl-footer-btn" id="btn-export">导出</button>
                    <button class="pl-footer-btn" id="btn-import">导入</button>
                    <input type="file" id="import-file" accept=".json" style="display:none">
                </div>

                <!-- Settings Panel -->
                <div class="pl-settings-panel" id="settings-panel">
                    <div class="pl-settings-header">
                        <button class="pl-settings-back" id="btn-settings-back">←</button>
                        <span class="pl-settings-title">设置</span>
                    </div>
                    <div class="pl-settings-content">
                        <div class="pl-setting-item">
                            <div class="pl-setting-label">自动展开面板</div>
                            <div class="pl-setting-desc">鼠标悬停在侧边按钮上时自动展开面板</div>
                            <div class="pl-setting-control">
                                <div class="pl-toggle" id="setting-auto-expand"></div>
                            </div>
                        </div>
                        <div class="pl-setting-item">
                            <div class="pl-setting-label">自动收起延迟</div>
                            <div class="pl-setting-desc">鼠标离开后多久自动收起面板（毫秒）</div>
                            <div class="pl-setting-control">
                                <input type="range" class="pl-slider" id="setting-collapse-delay" min="0" max="2000" step="100">
                                <div style="font-size: 12px; color: #666; margin-top: 4px;"><span id="collapse-delay-value">500</span>ms</div>
                            </div>
                        </div>
                        <div class="pl-setting-item">
                            <div class="pl-setting-label">自动跳转</div>
                            <div class="pl-setting-desc">视频播放结束时自动跳转到歌单下一首</div>
                            <div class="pl-setting-control">
                                <div class="pl-toggle" id="setting-auto-jump"></div>
                            </div>
                        </div>
                        <div class="pl-setting-item">
                            <div class="pl-setting-label">播放模式</div>
                            <div class="pl-setting-desc">选择循环或随机播放模式</div>
                            <div class="pl-setting-control">
                                <select id="setting-play-mode" style="width: 100%; padding: 8px; border: 1px solid #ddd; border-radius: 6px; font-size: 13px; cursor: pointer;">
                                    <option value="sequence">顺序播放</option>
                                    <option value="loop">列表循环</option>
                                    <option value="random">随机播放</option>
                                    <option value="single">单曲循环</option>
                                </select>
                            </div>
                        </div>

                        <!-- GitHub Sync -->
                        <div class="pl-gh-section">
                            <div class="pl-gh-section-title">GitHub 同步</div>
                            <input type="text" class="pl-gh-input" id="gh-repo-url" placeholder="仓库 URL, 如 https://github.com/user/repo.git">
                            <input type="password" class="pl-gh-input" id="gh-token" placeholder="GitHub Personal Access Token">
                            <input type="text" class="pl-gh-input" id="gh-device-name" placeholder="设备名称（可选，用于 commit 标识）" style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;">
                            <div class="pl-gh-slider-row">
                                <span style="font-size:12px;color:#666;">同步间隔</span>
                                <input type="range" id="gh-sync-interval" min="30" max="600" step="10">
                                <span class="pl-gh-slider-value" id="gh-interval-value">60s</span>
                            </div>
                            <div class="pl-gh-status" id="gh-status">
                                SHA: <span id="gh-sha-display">—</span><br>
                                上次同步: <span id="gh-time-display">从未同步</span>
                            </div>
                            <div class="pl-gh-row">
                                <button class="pl-gh-btn" id="gh-test-connection">测试连接</button>
                            </div>
                            <div class="pl-gh-row">
                                <button class="pl-gh-btn primary" id="gh-force-pull">强制拉取</button>
                                <button class="pl-gh-btn primary" id="gh-force-push">强制推送</button>
                            </div>
                            <div class="pl-gh-toggle-row">
                                <span class="pl-gh-toggle-label">启用 GitHub 同步</span>
                                <div class="pl-toggle" id="gh-enabled-toggle"></div>
                            </div>
                        </div>
                    </div>
                    <div class="pl-setting-item" style="border-bottom:none; padding-bottom:0;">
                        <div class="pl-setting-label" style="font-size:12px; color:#999;">调试</div>
                        <div class="pl-setting-control" style="margin-top:6px;">
                            <button class="pl-gh-btn" id="btn-clear-thumbs" style="width:100%; font-size:11px;">清除所有视频封面缓存</button>
                        </div>
                    </div>
                    <div class="pl-settings-footer">
                        <span class="pl-settings-footer-ver">play_lister v2.2</span>
                        <span class="pl-settings-footer-gh">Powered by <b>GitHub</b></span>
                    </div>
                </div>
            `);
            document.body.appendChild(panel);
        }

        // Create Modal
        let modalOverlay = $('#pl-modal-overlay');
        if (!modalOverlay) {
            modalOverlay = document.createElement('div');
            modalOverlay.id = 'pl-modal-overlay';
            modalOverlay.className = 'pl-modal-overlay';
            setHTML(modalOverlay, `
                <div class="pl-modal">
                    <div class="pl-modal-title" id="modal-title">输入</div>
                    <input type="text" class="pl-modal-input" id="modal-input" placeholder="">
                    <div class="pl-modal-btns">
                        <button class="pl-modal-btn cancel" id="modal-cancel">取消</button>
                        <button class="pl-modal-btn confirm" id="modal-ok">确定</button>
                    </div>
                </div>
            `);
            document.body.appendChild(modalOverlay);
        }

        // Inject styles if not present
        if (!$('#playlist-styles')) {
            const style = document.createElement('style');
            style.id = 'playlist-styles';
            style.textContent = styles;
            document.head.appendChild(style);
        }

        return {
            quickAdd,
            toggle,
            panel,
            modalOverlay,
            autoJumpIndicator: $('#autojump-indicator'),
            playerTitle: $('#player-title'),
            playerCount: $('#player-count'),
            playerBg: $('#player-bg'),
            listSelect: $('#list-select'),
            videoList: $('#video-list'),
            addBtn: $('#btn-add-current'),
            settingsPanel: $('#settings-panel'),
            modalTitle: $('#modal-title'),
            modalInput: $('#modal-input'),
        };
    }

    // ==================== App Logic ====================
    function initApp() {
        console.log('[play_lister] initApp() 开始创建 UI');
        const ui = createUI();
        console.log('[play_lister] UI 创建完成');

        let lists = storage.getLists();
        let currentListId = storage.currentListId();
        let playMode = storage.playMode();
        let currentIndex = storage.currentIndex();
        let autoJump = storage.autoJump();
        let expanded = storage.panelOpen();
        let settings = storage.getSettings();
        let expandTimer = null;
        let collapseTimer = null;
        let openedByClick = false;
        const pendingThumbFetches = new Set();

        // Ensure we have a valid list
        if (lists.length === 0) {
            lists = [{ id: 'default', name: '默认列表', videos: [] }];
            currentListId = 'default';
        }

        function getCurrentList() {
            return lists.find(l => l.id === currentListId) || lists[0];
        }

        function save() {
            storage.saveLists(lists);
            storage.setCurrentList(currentListId);
            storage.setCurrentIndex(currentIndex);
            storage.setPlayMode(playMode);
            storage.saveSettings(settings);
            storage.setAutoJump(autoJump);
            if (githubSync.enabled) {
                githubSync.schedulePush(lists, currentListId, currentIndex, playMode, autoJump, settings);
            }
        }

        function savePanelState() {
            storage.setPanelOpen(expanded);
        }

        // ========== Auto JumpIndicator ==========
        function updateAutoJumpIndicator() {
            const currentNormalized = normalizeUrl(location.href);
            const inAnyList = lists.some(l =>
                l.videos.some(v => normalizeUrl(v.url) === currentNormalized)
            );

            const indicator = ui.autoJumpIndicator;
            if (!indicator) return;

            if (!inAnyList) {
                indicator.className = 'disabled';
                indicator.title = '当前视频不在播放列表中';
            } else if (autoJump) {
                indicator.className = 'active';
                indicator.title = '自动跳转已开启 (点击关闭)';
            } else {
                indicator.className = '';
                indicator.title = '自动跳转已关闭 (点击开启)';
            }

            // 同步底部按钮
            const autojumpBtn = $('#btn-autojump');
            if (autojumpBtn) {
                autojumpBtn.className = autoJump ? 'pl-footer-btn active' : 'pl-footer-btn';
                autojumpBtn.textContent = autoJump ? '开' : '关';
            }
            // 同步设置面板开关
            const settingAutoJump = $('#setting-auto-jump');
            if (settingAutoJump) {
                settingAutoJump.className = autoJump ? 'pl-toggle active' : 'pl-toggle';
            }
        }

        function toggleAutoJump(e) {
            if (e) e.stopPropagation();
            const currentNormalized = normalizeUrl(location.href);
            const inAnyList = lists.some(l =>
                l.videos.some(v => normalizeUrl(v.url) === currentNormalized)
            );

            if (!inAnyList) {
                notify.toast('当前视频不在播放列表中', 'warning');
                return;
            }

            autoJump = !autoJump;
            storage.setAutoJump(autoJump);
            updateAutoJumpIndicator();
            notify.toast(autoJump ? '自动跳转已开启' : '自动跳转已关闭', 'success');
        }

        // ========== Player Display ==========
        function updatePlayerDisplay() {
            const list = getCurrentList();
            const hasVideo = list.videos.length > 0;

            const btnPrevMain = $('#btn-prev-main');
            const btnNextMain = $('#btn-next-main');
            const btnPlayMain = $('#btn-play-main');

            if (btnPrevMain) btnPrevMain.disabled = !hasVideo;
            if (btnNextMain) btnNextMain.disabled = !hasVideo;
            if (btnPlayMain) btnPlayMain.disabled = !hasVideo;

            const video = list.videos[currentIndex];

            if (video) {
                if (video.thumb) {
                    ui.playerBg.style.backgroundImage = `url(${video.thumb})`;
                    ui.playerBg.style.backgroundColor = '';
                } else {
                    ui.playerBg.style.backgroundImage = '';
                    ui.playerBg.style.backgroundColor = '#2a2a2a';
                }

                const titleText = video.title || '未命名';
                if (titleText.length > 18) {
                    const fullText = titleText + '&nbsp;&nbsp;&nbsp;&nbsp;' + titleText + '&nbsp;&nbsp;&nbsp;&nbsp;';
                    setHTML(ui.playerTitle, fullText);
                    ui.playerTitle.classList.add('pl-player-title-marquee');
                } else {
                    ui.playerTitle.textContent = titleText;
                    ui.playerTitle.classList.remove('pl-player-title-marquee');
                }
                ui.playerCount.textContent = `${currentIndex + 1} / ${list.videos.length}`;

                // 播放按钮图标反映页面实际播放状态
                if (btnPlayMain) {
                    setHTML(btnPlayMain, isVideoPlaying() ? ICONS.pause : ICONS.play);
                }
            } else {
                ui.playerBg.style.backgroundImage = '';
                ui.playerBg.style.backgroundColor = '#2a2a2a';
                ui.playerTitle.textContent = '列表为空';
                ui.playerTitle.classList.remove('pl-player-title-marquee');
                ui.playerCount.textContent = '';
                if (btnPlayMain) {
                    setHTML(btnPlayMain, ICONS.play);
                }
            }
        }

        function isVideoMatch(pageUrl, videoUrl) {
            const normalizedPage = normalizeUrl(pageUrl);
            const normalizedVideo = normalizeUrl(videoUrl);
            if (normalizedPage === normalizedVideo) return true;
            // Fallback: compare origin+pathname for non-YouTube sites where video ID is in pathname
            try {
                const p = new URL(pageUrl);
                const v = new URL(videoUrl);
                if ((p.hostname.includes('youtube.com') || p.hostname === 'youtu.be') &&
                    (v.hostname.includes('youtube.com') || v.hostname === 'youtu.be')) {
                    return false;
                }
                if (p.origin + p.pathname === v.origin + v.pathname) return true;
            } catch {}
            return false;
        }

        function isCurrentUrl(url) {
            return isVideoMatch(location.href, url);
        }

        function findCurrentVideoIndex() {
            const list = getCurrentList();
            const normalizedPage = normalizeUrl(location.href);
            console.log('[play_lister] findCurrentVideoIndex: page=' + location.href + ' normalized=' + normalizedPage);
            return list.videos.findIndex(v => {
                const match = isVideoMatch(location.href, v.url);
                return match;
            });
        }

        // ========== Render Functions ==========
        function renderLists() {
            setHTML(ui.listSelect, lists.map(l =>
                `<option value="${l.id}" ${l.id === currentListId ? 'selected' : ''}>${l.name}</option>`
            ).join(''));
        }

        function renderVideos(skipPlayer) {
            const list = getCurrentList();
            const matchedIdx = findCurrentVideoIndex();
            console.log('[play_lister] renderVideos: 列表="' + list.name + '" 视频数=' + list.videos.length + ' 当前匹配索引=' + matchedIdx);

            if (list.videos.length === 0) {
                setHTML(ui.videoList, '<div class="pl-empty">列表为空<br>点击上方「添加到列表」按钮</div>');
                if (!skipPlayer) updatePlayerDisplay();
                return;
            }

            setHTML(ui.videoList, list.videos.map((v, i) => {
                const isActive = i === matchedIdx;
                let hostname = '';
                try {
                    hostname = new URL(v.url).hostname;
                } catch { hostname = ''; }
                const src = v.thumbData || v.thumb || '';
                return `
                    <div class="pl-video-item ${isActive ? 'active' : ''}" data-id="${v.id}" draggable="true" data-index="${i}" title="${(v.title || '未命名').replace(/"/g, '&quot;')}">
                        <span class="pl-video-index">${i + 1}</span>
                        <span class="pl-playing-icon">▶</span>
                        <div class="pl-drag-handle"><span>⋮</span><span>⋮</span></div>
                        <img class="pl-video-thumb" src="${src}" alt="" onerror="this.style.display='none'">
                        <div class="pl-video-info">
                            <div class="pl-video-title">${v.title || '未命名'}</div>
                            <div class="pl-video-url">${hostname}</div>
                        </div>
                        <div class="pl-actions">
                            <button class="pl-action-btn" data-action="edit" data-idx="${i}">编辑</button>
                            <button class="pl-action-btn delete" data-action="del" data-idx="${i}">删除</button>
                        </div>
                    </div>
                `;
            }).join(''));

            initDragEvents();
            if (!skipPlayer) {
                updatePlayerDisplay();
                updateAutoJumpIndicator();
            }

            // 异步拉取缺失的缩略图
            list.videos.forEach(v => fetchThumbAsBase64(v));
        }

        // ========== Video Operations ==========
        function fetchThumbAsBase64(video) {
            if (!video.thumb || video.thumbData) return;
            if (pendingThumbFetches.has(video.id)) return;
            pendingThumbFetches.add(video.id);

            GM_xmlhttpRequest({
                method: 'GET',
                url: video.thumb,
                responseType: 'blob',
                onload: function(resp) {
                    if (resp.status === 200 && resp.response) {
                        const reader = new FileReader();
                        reader.onloadend = function() {
                            video.thumbData = reader.result;
                            pendingThumbFetches.delete(video.id);
                            save();
                            renderVideos(true);
                        };
                        reader.readAsDataURL(resp.response);
                    } else {
                        pendingThumbFetches.delete(video.id);
                    }
                },
                onerror: function() {
                    pendingThumbFetches.delete(video.id);
                }
            });
        }

        function addCurrentPage() {
            const list = getCurrentList();
            const info = getVideoInfo();

            if (list.videos.some(v => normalizeUrl(v.url) === normalizeUrl(info.url))) {
                notify.toast('该视频已在当前列表中', 'warning');
                return false;
            }

            const newVideo = {
                id: Date.now().toString(),
                url: info.url,
                title: info.title,
                thumb: info.thumb
            };
            list.videos.push(newVideo);

            save();
            renderVideos();
            fetchThumbAsBase64(newVideo);
            notify.toast(`已添加到「${list.name}」`, 'success');
            return true;
        }

        function quickAddHandler() {
            const success = addCurrentPage();
            if (success) {
                setHTML(ui.quickAdd, ICONS.check);
                ui.quickAdd.classList.add('success');
                setTimeout(() => {
                    setHTML(ui.quickAdd, ICONS.add);
                    ui.quickAdd.classList.remove('success');
                }, 1500);
            }
        }

        function deleteVideo(idx) {
            const list = getCurrentList();
            list.videos.splice(idx, 1);
            if (currentIndex >= list.videos.length) {
                currentIndex = Math.max(0, list.videos.length - 1);
            }
            save();
            renderVideos();
            notify.toast('已删除', 'success');
        }

        function playVideo(idx) {
            const list = getCurrentList();
            if (idx < 0 || idx >= list.videos.length) return;

            const video = list.videos[idx];

            // 如果已经是当前页面，直接控制播放/暂停
            if (isCurrentUrl(video.url)) {
                currentIndex = idx;
                save();
                togglePlay();
                renderVideos();
                return;
            }

            currentIndex = idx;
            save();
            sessionStorage.setItem('playlist_just_jumped', Date.now().toString());
            // 跳转时自动切换为固定模式
            openedByClick = true;
            savePanelState();
            const jumpUrl = buildUrlFromStart(video.url);
            location.href = jumpUrl;
        }

        function playPrev() {
            const list = getCurrentList();
            if (list.videos.length === 0) return;
            let idx = currentIndex - 1;
            if (idx < 0) idx = list.videos.length - 1;
            playVideo(idx);
        }

        function playNext() {
            const list = getCurrentList();
            if (list.videos.length === 0) return;

            let idx;
            if (playMode === 'random') {
                idx = Math.floor(Math.random() * list.videos.length);
            } else if (playMode === 'single') {
                idx = currentIndex;
            } else {
                idx = currentIndex + 1;
                if (idx >= list.videos.length) {
                    if (playMode === 'loop') idx = 0;
                    else return;
                }
            }
            playVideo(idx);
        }

        function getVideoPlayer() {
            const host = location.hostname;

            if (host.includes('bilibili.com')) {
                const selectors = [
                    '.bpx-player-video-wrap video',
                    '.bilibili-player-video video',
                    '#bilibili-player video',
                    'video'
                ];
                for (const sel of selectors) {
                    const el = document.querySelector(sel);
                    if (el) return { type: 'html5', player: el };
                }
            }

            if (host.includes('youtube.com')) {
                const ytPlayer = document.querySelector('#movie_player');
                if (ytPlayer) {
                    return { type: 'youtube', player: ytPlayer };
                }
                const ytVideo = document.querySelector('#movie_player video');
                if (ytVideo) return { type: 'html5', player: ytVideo };
            }

            const videos = document.querySelectorAll('video');
            for (const v of videos) {
                if (v.duration > 0 || v.readyState > 0) {
                    return { type: 'html5', player: v };
                }
            }
            return null;
        }

        function isVideoPlaying() {
            const player = getVideoPlayer();
            if (!player) return false;

            if (player.type === 'html5') {
                const v = player.player;
                return !v.paused && !v.ended;
            }

            if (player.type === 'youtube') {
                try {
                    const p = player.player;
                    if (p && typeof p.getPlayerState === 'function') {
                        return p.getPlayerState() === 1;
                    }
                } catch (e) {}

                try {
                    const video = document.querySelector('#movie_player video');
                    if (video) return !video.paused && !video.ended;
                } catch {}
            }

            return false;
        }

        function togglePlay() {
            // 纯透传：直接控制当前页面的视频播放/暂停，永远不导航
            const playing = isVideoPlaying();
            const btnPlayMain = $('#btn-play-main');

            if (!playing) {
                const player = getVideoPlayer();
                if (player?.type === 'html5') {
                    player.player.play();
                } else if (player?.type === 'youtube') {
                    try {
                        player.player.playVideo();
                    } catch {}
                } else if (location.hostname.includes('bilibili.com')) {
                    const playBtn = document.querySelector('.bpx-player-ctrl-play, .squirtle-video-playback, .bilibili-player-video-btn-start');
                    if (playBtn) playBtn.click();
                }
            } else {
                const player = getVideoPlayer();
                if (player?.type === 'html5') {
                    player.player.pause();
                } else if (player?.type === 'youtube') {
                    try {
                        player.player.pauseVideo();
                    } catch {}
                } else if (location.hostname.includes('bilibili.com')) {
                    const pauseBtn = document.querySelector('.bpx-player-ctrl-play, .squirtle-video-playback, .bilibili-player-video-btn-start');
                    if (pauseBtn) pauseBtn.click();
                }
            }

            // 乐观更新按钮图标
            if (btnPlayMain) {
                setHTML(btnPlayMain, playing ? ICONS.play : ICONS.pause);
            }
        }

        // ========== Drag & Drop ==========
        function initDragEvents() {
            let dragSrc = null;
            $$('.pl-video-item').forEach(item => {
                item.addEventListener('dragstart', e => {
                    dragSrc = item;
                    item.style.opacity = '0.5';
                    e.dataTransfer.effectAllowed = 'move';
                });
                item.addEventListener('dragend', () => {
                    item.style.opacity = '1';
                    $$('.pl-video-item').forEach(i => {
                        i.style.borderTop = '';
                        i.style.borderBottom = '';
                    });
                });
                item.addEventListener('dragover', e => {
                    e.preventDefault();
                    if (item !== dragSrc) {
                        const rect = item.getBoundingClientRect();
                        const midY = rect.top + rect.height / 2;
                        if (e.clientY < midY) {
                            item.style.borderTop = '2px solid #FF6B6B';
                            item.style.borderBottom = '';
                        } else {
                            item.style.borderTop = '';
                            item.style.borderBottom = '2px solid #FF6B6B';
                        }
                    }
                });
                item.addEventListener('dragleave', () => {
                    item.style.borderTop = '';
                    item.style.borderBottom = '';
                });
                item.addEventListener('drop', e => {
                    e.preventDefault();
                    e.stopPropagation();
                    item.style.borderTop = '';
                    item.style.borderBottom = '';
                    if (!dragSrc || dragSrc === item) return;

                    const rect = item.getBoundingClientRect();
                    const midY = rect.top + rect.height / 2;
                    const insertAfter = e.clientY >= midY;

                    const from = +dragSrc.dataset.index;
                    const to = +item.dataset.index;
                    const list = getCurrentList();
                    const [removed] = list.videos.splice(from, 1);
                    const adjustedTo = insertAfter && to < from ? to : (insertAfter ? to + 1 : to);
                    const finalTo = Math.min(adjustedTo, list.videos.length);
                    list.videos.splice(finalTo, 0, removed);

                    if (currentIndex === from) currentIndex = finalTo;
                    else if (currentIndex > from && currentIndex <= finalTo) currentIndex--;
                    else if (currentIndex < from && currentIndex >= finalTo) currentIndex++;

                    save();
                    renderVideos();
                });
            });
        }

        // ========== Modal ==========
        function showModal(title, placeholder, value = '') {
            return new Promise(resolve => {
                ui.modalTitle.textContent = title;
                ui.modalInput.placeholder = placeholder;
                ui.modalInput.value = value;
                ui.modalOverlay.classList.add('show');
                ui.modalInput.focus();
                ui.modalInput.select();

                let resolved = false;
                const close = (val) => {
                    if (resolved) return;
                    resolved = true;
                    ui.modalOverlay.classList.remove('show');
                    resolve(val);
                };

                const handleOk = () => close(ui.modalInput.value.trim());
                const handleCancel = () => close(null);
                const handleKey = (e) => {
                    if (e.key === 'Enter') handleOk();
                    if (e.key === 'Escape') handleCancel();
                };

                $('#modal-ok', ui.modalOverlay).onclick = handleOk;
                $('#modal-cancel', ui.modalOverlay).onclick = handleCancel;
                ui.modalInput.onkeydown = handleKey;
                ui.modalOverlay.onclick = (e) => {
                    if (e.target === ui.modalOverlay) handleCancel();
                };
            });
        }

        // ========== Panel State ==========
        function expand(byClick = false) {
            clearTimeout(collapseTimer);
            if (expanded) return;
            expanded = true;
            openedByClick = byClick;
            savePanelState();

            setHTML(ui.toggle, '<span id="autojump-indicator"></span><span class="pl-icon">◀</span>');
            const newIndicator = $('#autojump-indicator');
            if (newIndicator) newIndicator.onclick = toggleAutoJump;
            ui.panel.classList.add('expanded');

            ui.autoJumpIndicator = newIndicator;
            updateAutoJumpIndicator();
        }

        function collapse() {
            clearTimeout(expandTimer);
            if (!expanded) return;
            expanded = false;
            openedByClick = false;
            savePanelState();

            setHTML(ui.toggle, '<span id="autojump-indicator"></span><span class="pl-icon">▶</span>');
            const newIndicator = $('#autojump-indicator');
            if (newIndicator) newIndicator.onclick = toggleAutoJump;
            ui.panel.classList.remove('expanded');

            ui.autoJumpIndicator = newIndicator;
            updateAutoJumpIndicator();
        }

        // ========== Settings ==========
        function openSettings() {
            const autoExpandToggle = $('#setting-auto-expand');
            const collapseDelaySlider = $('#setting-collapse-delay');
            const collapseDelayValue = $('#collapse-delay-value');
            const autoJumpToggle = $('#setting-auto-jump');

            if (autoExpandToggle) autoExpandToggle.className = settings.autoExpand ? 'pl-toggle active' : 'pl-toggle';
            if (collapseDelaySlider) collapseDelaySlider.value = settings.autoCollapseDelay;
            if (collapseDelayValue) collapseDelayValue.textContent = settings.autoCollapseDelay;
            if (autoJumpToggle) autoJumpToggle.className = autoJump ? 'pl-toggle active' : 'pl-toggle';

            ui.settingsPanel.classList.add('show');
        }

        function closeSettings() {
            ui.settingsPanel.classList.remove('show');
        }

        // ========== Event Bindings ==========
        ui.toggle.onmouseenter = () => {
            if (expanded) return;
            if (settings.autoExpand) {
                expandTimer = setTimeout(() => {
                    expand(false);
                }, 200);
            }
        };
        ui.toggle.onmouseleave = () => clearTimeout(expandTimer);
        ui.toggle.onclick = (e) => {
            if (e.target.id === 'autojump-indicator') return;
            if (expanded) {
                if (!openedByClick) {
                    openedByClick = true;
                    clearTimeout(collapseTimer);
                    savePanelState();
                } else {
                    collapse();
                }
            } else {
                expand(true);
            }
        };

        if (ui.autoJumpIndicator) ui.autoJumpIndicator.onclick = toggleAutoJump;

        ui.panel.onmouseenter = () => clearTimeout(collapseTimer);
        ui.panel.onmouseleave = () => {
            if (!openedByClick) {
                collapseTimer = setTimeout(collapse, settings.autoCollapseDelay);
            }
        };

        // 阻止面板内点击冒泡到 document，避免 innerHTML 替换导致 target 变 detached
        ui.panel.addEventListener('click', (e) => e.stopPropagation());

        document.addEventListener('click', (e) => {
            if (!expanded) return;
            if (e.target === ui.panel || ui.panel.contains(e.target)) return;
            if (e.target === ui.toggle || ui.toggle.contains(e.target)) return;
            if (e.target === ui.modalOverlay || ui.modalOverlay.contains(e.target)) return;
            const confirmModal = $('#pl-confirm-modal');
            if (confirmModal && (e.target === confirmModal || confirmModal.contains(e.target))) return;
            collapse();
        });

        ui.quickAdd.onclick = quickAddHandler;

        ui.listSelect.onchange = (e) => {
            currentListId = e.target.value;
            const newList = lists.find(l => l.id === currentListId);
            if (newList) {
                const matched = newList.videos.findIndex(v => isVideoMatch(location.href, v.url));
                currentIndex = matched >= 0 ? matched : 0;
            } else {
                currentIndex = 0;
            }
            save();
            renderVideos(true); // 只切换列表，不更新播放器
        };

        const playModeSelect = $('#setting-play-mode');
        if (playModeSelect) {
            playModeSelect.value = playMode;
            playModeSelect.onchange = (e) => {
                playMode = e.target.value;
                storage.setPlayMode(playMode);
                notify.toast(`播放模式: ${MODES[playMode].name}`, 'success');
            };
        }

        ui.addBtn.onclick = addCurrentPage;
        $('#btn-play-main').onclick = togglePlay;
        $('#btn-prev-main').onclick = playPrev;
        $('#btn-next-main').onclick = playNext;

        ui.videoList.onclick = (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) {
                const item = e.target.closest('.pl-video-item');
                if (item) {
                    e.stopPropagation();
                    playVideo(+item.dataset.index);
                }
                return;
            }
            const idx = +btn.dataset.idx;
            const action = btn.dataset.action;
            e.stopPropagation();
            if (action === 'del') deleteVideo(idx);
            if (action === 'edit') {
                openedByClick = true;
                savePanelState();
                const v = getCurrentList().videos[idx];
                showModal('编辑视频', '视频标题', v.title).then(title => {
                    if (title === null) return;
                    v.title = title.slice(0, 50);
                    save();
                    renderVideos();
                    notify.toast('修改成功', 'success');
                });
            }
        };

        $('#btn-new-list').onclick = async () => {
            openedByClick = true;
            savePanelState();
            const name = await showModal('新建列表', '列表名称');
            if (!name) return;
            const id = Date.now().toString();
            lists.push({ id, name: name.slice(0, 20), videos: [] });
            currentListId = id;
            currentIndex = 0;
            save();
            renderLists();
            renderVideos();
            notify.toast('列表创建成功', 'success');
        };

        $('#btn-rename').onclick = async () => {
            openedByClick = true;
            savePanelState();
            const list = getCurrentList();
            const name = await showModal('重命名列表', '新名称', list.name);
            if (!name) return;
            list.name = name.slice(0, 20);
            save();
            renderLists();
            notify.toast('重命名成功', 'success');
        };

        $('#btn-del-list').onclick = async () => {
            if (lists.length <= 1) {
                notify.toast('至少保留一个列表', 'warning');
                return;
            }
            openedByClick = true;
            savePanelState();
            const confirmed = await notify.confirm('确定删除当前列表吗？此操作不可撤销。', '删除列表');
            if (!confirmed) return;
            lists = lists.filter(l => l.id !== currentListId);
            currentListId = lists[0].id;
            currentIndex = 0;
            save();
            renderLists();
            renderVideos();
            notify.toast('列表已删除', 'success');
        };

        $('#btn-export').onclick = () => {
            const exportLists = lists.map(l => ({
                ...l,
                videos: l.videos.map(v => { const { thumbData, ...rest } = v; return rest; })
            }));
            const data = { lists: exportLists, currentListId, currentIndex, playMode, settings, version: '2.1' };
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `playlist-backup-${new Date().toISOString().slice(0,10)}.json`;
            a.click();
            URL.revokeObjectURL(url);
            notify.toast('导出成功', 'success');
        };

        $('#btn-import').onclick = () => $('#import-file').click();

        $('#import-file').onchange = (e) => {
            const file = e.target.files[0];
            if (!file) return;
            const reader = new FileReader();
            reader.onload = (ev) => {
                try {
                    const data = JSON.parse(ev.target.result);
                    if (data.lists && Array.isArray(data.lists)) {
                        lists = data.lists;
                        currentListId = data.currentListId || lists[0]?.id || 'default';
                        currentIndex = data.currentIndex || 0;
                        playMode = data.playMode || 'sequence';
                        settings = data.settings || settings;
                        save();
                        renderLists();
                        renderVideos();
                        notify.toast('导入成功', 'success');
                    } else {
                        notify.toast('无效的备份文件', 'error');
                    }
                } catch {
                    notify.toast('导入失败', 'error');
                }
            };
            reader.readAsText(file);
        };

        $('#btn-settings').onclick = openSettings;
        $('#btn-settings-back').onclick = closeSettings;

        $('#btn-autojump').onclick = () => {
            autoJump = !autoJump;
            storage.setAutoJump(autoJump);
            updateAutoJumpIndicator();
            if (autoJump) setupAutoPlay();
            notify.toast(autoJump ? '自动跳转已开启' : '自动跳转已关闭', 'success');
        };

        $('#setting-auto-expand').onclick = () => {
            settings.autoExpand = !settings.autoExpand;
            $('#setting-auto-expand').className = settings.autoExpand ? 'pl-toggle active' : 'pl-toggle';
            storage.saveSettings(settings);
        };

        $('#setting-collapse-delay').oninput = (e) => {
            settings.autoCollapseDelay = parseInt(e.target.value, 10);
            $('#collapse-delay-value').textContent = settings.autoCollapseDelay;
            storage.saveSettings(settings);
        };

        $('#setting-auto-jump').onclick = () => {
            autoJump = !autoJump;
            storage.setAutoJump(autoJump);
            updateAutoJumpIndicator();
            if (autoJump) setupAutoPlay();
            notify.toast(autoJump ? '自动跳转已开启' : '自动跳转已关闭', 'success');
        };

        // ========== GitHub Sync UI ==========
        function initGhSettings() {
            const repoUrlInput = $('#gh-repo-url');
            const tokenInput = $('#gh-token');
            const deviceNameInput = $('#gh-device-name');
            const intervalSlider = $('#gh-sync-interval');
            const intervalValue = $('#gh-interval-value');
            const enabledToggle = $('#gh-enabled-toggle');

            if (repoUrlInput) repoUrlInput.value = storage.ghRepoUrl();
            if (tokenInput) tokenInput.value = storage.ghToken();
            if (deviceNameInput) deviceNameInput.value = storage.ghDeviceName();
            if (intervalSlider) {
                intervalSlider.value = storage.ghSyncInterval();
                if (intervalValue) intervalValue.textContent = storage.ghSyncInterval() + 's';
            }
            if (enabledToggle) {
                enabledToggle.className = storage.ghEnabled() ? 'pl-toggle active' : 'pl-toggle';
            }
            updateGhStatus();
        }

        function updateGhStatus() {
            const shaDisplay = $('#gh-sha-display');
            const timeDisplay = $('#gh-time-display');
            if (shaDisplay) {
                const sha = storage.ghLastSha();
                shaDisplay.textContent = sha ? sha.substring(0, 8) : '—';
            }
            if (timeDisplay) {
                timeDisplay.textContent = githubSync.formatTime(storage.ghLastSyncTime());
            }
        }

        function applyRemoteData(data) {
            if (!data || !data.lists) return;
            githubSync._suppressPush = true;
            try {
                lists = data.lists;
                // 确保至少有一个列表
                if (lists.length === 0) {
                    lists = [{ id: 'default', name: '默认列表', videos: [] }];
                    currentListId = 'default';
                }
                // 确保索引不越界
                const curList = lists.find(l => l.id === currentListId);
                if (curList && currentIndex >= curList.videos.length) {
                    currentIndex = Math.max(0, curList.videos.length - 1);
                }
                if (!curList) {
                    currentListId = lists[0].id;
                    currentIndex = 0;
                }
                save();
            } finally {
                githubSync._suppressPush = false;
            }
            renderLists();
            renderVideos();
            updateAutoJumpIndicator();
            updateGhStatus();
            const modeSelect = $('#setting-play-mode');
            if (modeSelect) modeSelect.value = playMode;
        }

        // 设置 githubSync 数据变更回调
        githubSync.onDataChanged(applyRemoteData);

        // GitHub UI 事件绑定
        const ghRepoUrlInput = $('#gh-repo-url');
        const ghTokenInput = $('#gh-token');
        const ghIntervalSlider = $('#gh-sync-interval');
        const ghIntervalValue = $('#gh-interval-value');
        const ghEnabledToggle = $('#gh-enabled-toggle');

        if (ghRepoUrlInput) {
            ghRepoUrlInput.onchange = function() {
                storage.setGhRepoUrl(this.value.trim());
                githubSync.configure({
                    enabled: storage.ghEnabled(),
                    token: storage.ghToken(),
                    repoUrl: this.value.trim(),
                    syncInterval: storage.ghSyncInterval(),
                    lastSha: storage.ghLastSha(),
                    lastSyncTime: storage.ghLastSyncTime()
                });
            };
        }

        if (ghTokenInput) {
            ghTokenInput.onchange = function() {
                storage.setGhToken(this.value.trim());
                githubSync.configure({
                    enabled: storage.ghEnabled(),
                    token: this.value.trim(),
                    repoUrl: storage.ghRepoUrl(),
                    syncInterval: storage.ghSyncInterval(),
                    lastSha: storage.ghLastSha(),
                    lastSyncTime: storage.ghLastSyncTime()
                });
            };
        }

        const ghDeviceNameInput = $('#gh-device-name');
        if (ghDeviceNameInput) {
            ghDeviceNameInput.onchange = function() {
                storage.setGhDeviceName(this.value.trim());
            };
        }

        if (ghIntervalSlider) {
            ghIntervalSlider.oninput = function() {
                const val = parseInt(this.value, 10);
                if (ghIntervalValue) ghIntervalValue.textContent = val + 's';
                githubSync.setSyncInterval(val);
            };
        }

        if (ghEnabledToggle) {
            ghEnabledToggle.onclick = function() {
                const wasEnabled = storage.ghEnabled();
                const nowEnabled = !wasEnabled;
                storage.setGhEnabled(nowEnabled);
                this.className = nowEnabled ? 'pl-toggle active' : 'pl-toggle';

                githubSync.configure({
                    enabled: nowEnabled,
                    token: storage.ghToken(),
                    repoUrl: storage.ghRepoUrl(),
                    syncInterval: storage.ghSyncInterval(),
                    lastSha: storage.ghLastSha(),
                    lastSyncTime: storage.ghLastSyncTime()
                });

                if (nowEnabled) {
                    if (!githubSync.isConfigured()) {
                        notify.toast('请先填写仓库 URL 和 Token', 'warning');
                        storage.setGhEnabled(false);
                        this.className = 'pl-toggle';
                        githubSync.enabled = false;
                        return;
                    }
                    // 拉取远程并启动定时同步
                    githubSync.fetchRemote().then(function(data) {
                        if (data) {
                            applyRemoteData(data);
                            notify.toast('已连接 GitHub 同步', 'success');
                        } else {
                            // 远程无数据，推送本地
                            githubSync.pushLocal(lists, currentListId, currentIndex, playMode, autoJump, settings);
                            notify.toast('已启用 GitHub 同步（远程为空，已推送本地数据）', 'success');
                        }
                        githubSync.startPeriodicSync();
                    });
                } else {
                    githubSync.stopPeriodicSync();
                    notify.toast('已停用 GitHub 同步', 'success');
                }
            };
        }

        $('#gh-test-connection').onclick = function() {
            const token = (ghTokenInput && ghTokenInput.value.trim()) || storage.ghToken();
            const repoUrl = (ghRepoUrlInput && ghRepoUrlInput.value.trim()) || storage.ghRepoUrl();
            if (!token || !repoUrl) {
                notify.toast('请先填写仓库 URL 和 Token', 'warning');
                return;
            }
            const parsed = parseRepoUrl(repoUrl);
            if (!parsed) {
                notify.toast('无效的仓库 URL', 'error');
                return;
            }
            githubApi.fetchFile(parsed.owner, parsed.repo, token).then(function() {
                notify.toast('连接成功', 'success');
                updateGhStatus();
            }).catch(function(err) {
                if (err.status === 404) {
                    notify.toast('连接成功（仓库内暂无 playlists.json）', 'success');
                } else if (err.status === 401) {
                    notify.toast('Token 无效或无权限', 'error');
                } else {
                    notify.toast('连接失败: ' + (err.status || '网络错误'), 'error');
                }
            });
        };

        $('#gh-force-pull').onclick = function() {
            const token = (ghTokenInput && ghTokenInput.value.trim()) || storage.ghToken();
            const repoUrl = (ghRepoUrlInput && ghRepoUrlInput.value.trim()) || storage.ghRepoUrl();
            if (!token || !repoUrl) {
                notify.toast('请先填写仓库 URL 和 Token', 'warning');
                return;
            }
            const parsed = parseRepoUrl(repoUrl);
            if (!parsed) {
                notify.toast('无效的仓库 URL', 'error');
                return;
            }
            // 临时设置 token 以便 forcePull 可用
            githubSync.configure({
                enabled: true,
                token: token,
                repoUrl: repoUrl,
                syncInterval: storage.ghSyncInterval(),
                lastSha: storage.ghLastSha(),
                lastSyncTime: storage.ghLastSyncTime()
            });
            githubSync.forcePull().catch(function(err) {
                notify.toast('拉取失败: ' + (err && err.status ? err.status : '网络错误'), 'error');
            });
        };

        $('#gh-force-push').onclick = function() {
            var token = (ghTokenInput && ghTokenInput.value.trim()) || storage.ghToken();
            var repoUrl = (ghRepoUrlInput && ghRepoUrlInput.value.trim()) || storage.ghRepoUrl();
            if (!token || !repoUrl) {
                notify.toast('请先填写仓库 URL 和 Token', 'warning');
                return;
            }
            var parsed = parseRepoUrl(repoUrl);
            if (!parsed) {
                notify.toast('无效的仓库 URL', 'error');
                return;
            }
            githubSync.configure({
                enabled: true,
                token: token,
                repoUrl: repoUrl,
                syncInterval: storage.ghSyncInterval(),
                lastSha: storage.ghLastSha(),
                lastSyncTime: storage.ghLastSyncTime()
            });
            githubSync.forcePush(lists, currentListId, currentIndex, playMode, autoJump, settings).then(function() {
                updateGhStatus();
            });
        };

        $('#btn-clear-thumbs').onclick = function() {
            var count = 0;
            lists.forEach(function(l) {
                l.videos.forEach(function(v) {
                    if (v.thumbData) {
                        delete v.thumbData;
                        count++;
                    }
                });
            });
            if (count > 0) {
                save();
                renderVideos();
                notify.toast('已清除 ' + count + ' 个视频封面缓存', 'success');
            } else {
                notify.toast('没有可清除的视频封面缓存', 'warning');
            }
        };

        // 打开设置时刷新 GitHub 配置（直接更新 onclick 引用）
        const _origSettingsOnClick = $('#btn-settings').onclick;
        $('#btn-settings').onclick = function(e) {
            _origSettingsOnClick.call(this, e);
            initGhSettings();
        };

        // ========== Auto Play ==========
        let lastAutoJumpTime = 0;

        function setupAutoPlay() {
            if (!autoJump) return;

            const player = getVideoPlayer();
            if (!player) return setTimeout(setupAutoPlay, 500);

            const video = player.type === 'html5' ? player.player : null;
            if (!video) return;

            video.removeEventListener('ended', onVideoEnded);
            video.addEventListener('ended', onVideoEnded);
        }

        function onVideoEnded() {
            // 防抖：避免直接监听 + document 委托双重触发
            if (Date.now() - lastAutoJumpTime < 2000) return;
            lastAutoJumpTime = Date.now();

            if (!autoJump) return;
            if (playMode === 'single') {
                const player = getVideoPlayer();
                if (player && player.type === 'html5') {
                    player.player.currentTime = 0;
                    player.player.play();
                }
            } else {
                const list = getCurrentList();
                const currentNormalized = normalizeUrl(location.href);
                const currentInList = list.videos.some(v => normalizeUrl(v.url) === currentNormalized);
                if (currentInList) playNext();
            }
        }

        // document 级 ended 委托，防止播放器替换 video 元素导致监听丢失
        document.addEventListener('ended', function(e) {
            if (!autoJump) return;
            const video = e.target;
            if (video.tagName !== 'VIDEO') return;
            if (video.duration < 10) return; // 跳过广告/预览短视频
            onVideoEnded();
        }, true);

        function tryAutoPlay(attempt) {
            attempt = attempt || 0;
            var player = getVideoPlayer();
            if (player && player.type === 'html5') {
                var playPromise = player.player.play();
                if (playPromise) playPromise.catch(function() {});
                return;
            }
            if (player && player.type === 'youtube') {
                player.player.playVideo();
                return;
            }
            // Bilibili fallback：点击播放按钮
            if (location.hostname.includes('bilibili.com')) {
                var playBtn = document.querySelector('.bpx-player-ctrl-play, .squirtle-video-playback, .bilibili-player-video-btn-start');
                if (playBtn) {
                    playBtn.click();
                    return;
                }
            }
            // generic fallback
            var video = $('video');
            if (video) {
                var playPromise = video.play();
                if (playPromise) playPromise.catch(function() {});
                return;
            }
            if (location.hostname.includes('youtube.com')) {
                var ytPlayer = document.querySelector('#movie_player');
                if (ytPlayer && ytPlayer.playVideo) ytPlayer.playVideo();
                return;
            }
            // 播放器未就绪，重试（最多 8 次，间隔 1s）
            if (attempt < 8) {
                setTimeout(function() { tryAutoPlay(attempt + 1); }, 1000);
            }
        }

        function restoreProgress() {
            const list = getCurrentList();
            const videoIdx = list.videos.findIndex(v => isVideoMatch(location.href, v.url));
            console.log('[play_lister] restoreProgress: 当前URL匹配索引=' + videoIdx + ' 列表="' + list.name + '"');

            if (videoIdx >= 0) {
                currentIndex = videoIdx;
                storage.setCurrentIndex(currentIndex);
            }

            renderVideos();

            if (location.hostname.includes('bilibili.com')) {
                const t = new URL(location.href).searchParams.get('t');
                if (t === '0' || t === '0s') {
                    const resetTime = () => {
                        const player = getVideoPlayer();
                        if (player && player.type === 'html5') {
                            player.player.currentTime = 0;
                        }
                    };
                    setTimeout(resetTime, 100);
                    setTimeout(resetTime, 500);
                }
            }

            const justJumped = sessionStorage.getItem('playlist_just_jumped');
            if (justJumped) {
                sessionStorage.removeItem('playlist_just_jumped');
                const jumpTime = parseInt(justJumped, 10);
                if (Date.now() - jumpTime < 8000) {
                    openedByClick = true;
                    expanded = false;  // 强制重置，确保expand能执行
                    expand(true);
                    savePanelState();
                    setTimeout(tryAutoPlay, 1500);
                }
            }
        }

        // ========== Initialization ==========
        renderLists();
        renderVideos();
        setupAutoPlay();
        restoreProgress();

        // 非跳转场景：面板从收起状态开始，以 DOM 实际状态为准
        if (!ui.panel.classList.contains('expanded')) {
            expanded = false;
            openedByClick = false;
            savePanelState();
        }

        // 初始化 GitHub 同步（异步，不阻塞 UI）
        githubSync.init(lists, currentListId, currentIndex, playMode, autoJump, settings);
        initGhSettings();

        let lastUrl = location.href;
        setInterval(() => {
            if (location.href !== lastUrl) {
                lastUrl = location.href;
                restoreProgress();
                setupAutoPlay();
                updateAutoJumpIndicator();
                updatePlayerDisplay();
            }
        }, 500);

        // 定期更新播放状态 + 视频接近结尾时主动跳转（防止 B 站自动播放接管）
        setInterval(() => {
            const btnPlayMain = $('#btn-play-main');
            if (btnPlayMain) {
                const actuallyPlaying = isVideoPlaying();
                const expectedIcon = actuallyPlaying ? ICONS.pause : ICONS.play;
                if (btnPlayMain.innerHTML !== expectedIcon) {
                    setHTML(btnPlayMain, expectedIcon);
                }
            }

            // 视频接近结尾时主动跳转，在 B 站自动播放倒计时/导航之前接管
            if (!autoJump || playMode === 'single') return;
            if (Date.now() - lastAutoJumpTime < 4000) return;

            const player = getVideoPlayer();
            if (!player || player.type !== 'html5') return;
            const v = player.player;
            if (!v || !v.duration || isNaN(v.duration)) return;

            const nearEnd = v.currentTime >= v.duration - 1.5;
            if (!nearEnd) return;

            const list = getCurrentList();
            const currentNormalized = normalizeUrl(location.href);
            const currentInList = list.videos.some(vid => normalizeUrl(vid.url) === currentNormalized);
            if (currentInList) {
                lastAutoJumpTime = Date.now();
                playNext();
            }
        }, 500);

        // 页面切回时同步 storage，保持多标签页数据一致
        document.addEventListener('visibilitychange', () => {
            if (document.hidden) return;

            const freshLists = storage.getLists();
            const freshListId = storage.currentListId();
            const freshIndex = storage.currentIndex();
            const freshMode = storage.playMode();
            const freshAutoJump = storage.autoJump();

            const listsChanged = JSON.stringify(freshLists) !== JSON.stringify(lists);
            const listIdChanged = freshListId !== currentListId;
            const indexChanged = freshIndex !== currentIndex;
            const modeChanged = freshMode !== playMode;

            if (listsChanged || listIdChanged || indexChanged || modeChanged) {
                lists = freshLists;
                if (lists.length === 0) {
                    lists = [{ id: 'default', name: '默认列表', videos: [] }];
                    currentListId = 'default';
                } else if (listIdChanged) {
                    currentListId = freshListId;
                }
                currentIndex = indexChanged ? freshIndex : currentIndex;
                playMode = modeChanged ? freshMode : playMode;

                if (freshAutoJump !== autoJump) {
                    autoJump = freshAutoJump;
                }

                renderLists();
                // 切回时以 storage 的 index 为准，但仍尝试匹配当前页面
                const list = getCurrentList();
                const matched = list.videos.findIndex(v => isVideoMatch(location.href, v.url));
                if (matched >= 0) currentIndex = matched;
                else if (currentIndex >= list.videos.length) currentIndex = Math.max(0, list.videos.length - 1);

                renderVideos();
                updateAutoJumpIndicator();
            }
        });
    }

    // ========== Initialization Entry Point ==========
    function init() {
        console.log('[play_lister] init() 开始, URL:', location.href);

        if (!document.body) {
            console.log('[play_lister] body 不存在，100ms 后重试');
            setTimeout(init, 100);
            return;
        }

        if (document.getElementById('playlist-panel')) {
            console.log('[play_lister] 面板已存在，跳过初始化');
            return;
        }

        try {
            initApp();
            console.log('[play_lister] initApp() 完成');
        } catch (e) {
            console.error('[play_lister] initApp() 异常:', e);
        }
    }

    if (document.readyState === 'loading') {
        console.log('[play_lister] 等待 DOMContentLoaded');
        document.addEventListener('DOMContentLoaded', init);
    } else {
        console.log('[play_lister] DOM 已就绪，直接 init');
        init();
    }

    let lastLocation = location.href;
    setInterval(() => {
        if (location.href !== lastLocation) {
            console.log('[play_lister] URL 变化: ' + lastLocation + ' -> ' + location.href);
            lastLocation = location.href;
            setTimeout(() => {
                if (!document.getElementById('playlist-panel')) {
                    init();
                }
            }, 1000);
        }
    }, 1000);
})();
