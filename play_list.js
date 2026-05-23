// ==UserScript==
// @name         play_lister
// @namespace    http://tampermonkey.net/
// @version      2026-05-23
// @description  视频网站播放列表管理脚本，音乐播放器范式
// @author       You
// @match        https://*/*
// @grant        none
// ==/UserScript==

(function() {
    'use strict';

    // ==================== Storage ====================
    const storage = {
        get: (key, def) => { try { return JSON.parse(localStorage.getItem('playlist_' + key)) ?? def; } catch { return def; } },
        set: (key, val) => localStorage.setItem('playlist_' + key, JSON.stringify(val)),
        getLists: () => storage.get('lists', [{ id: 'default', name: '默认列表', videos: [] }]),
        saveLists: (lists) => storage.set('lists', lists),
        currentListId: () => storage.get('currentListId', 'default'),
        setCurrentList: (id) => storage.set('currentListId', id),
        currentIndex: () => storage.get('currentIndex', 0),
        setCurrentIndex: (idx) => storage.set('currentIndex', idx),
        playMode: () => storage.get('playMode', 'sequence'),
        setPlayMode: (mode) => storage.set('playMode', mode),
    };

    const MODES = {
        sequence: { icon: '▶', name: '顺序播放' },
        loop: { icon: '🔁', name: '列表循环' },
        random: { icon: '🔀', name: '随机播放' },
        single: { icon: '🔂', name: '单曲循环' }
    };

    // ==================== Utils ====================
    const $ = (sel, ctx = document) => ctx.querySelector(sel);
    const $$ = (sel, ctx = document) => [...ctx.querySelectorAll(sel)];

    function getVideoInfo() {
        const url = location.href;
        const title = document.title.replace(/\s*-\s*(Bilibili|YouTube|bilibili).*$/i, '').trim() || '未命名';
        let thumb = '';

        // YouTube 缩略图
        if (url.includes('youtube.com/watch') || url.includes('youtu.be/')) {
            const id = url.match(/(?:v=|youtu\.be\/)([\w-]{11})/)?.[1];
            if (id) thumb = `https://img.youtube.com/vi/${id}/mqdefault.jpg`;
        }
        // Bilibili 缩略图
        else if (url.includes('bilibili.com/video/')) {
            const meta = $('meta[property="og:image"]');
            thumb = meta?.content || '';
        }

        return { url, title, thumb };
    }

    // ==================== UI ====================
    const styles = `
        #playlist-bar { position: fixed; right: 0; top: 50%; transform: translateY(-50%); z-index: 99999; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
        #playlist-toggle { width: 40px; height: 80px; background: #fff; border-radius: 8px 0 0 8px; box-shadow: 0 2px 8px rgba(0,0,0,0.1); display: flex; align-items: center; justify-content: center; cursor: pointer; font-size: 20px; color: #222; }
        #playlist-toggle:hover { background: #f7f7f7; }
        #playlist-panel { position: absolute; right: 40px; top: 50%; transform: translateY(-50%); width: 360px; background: #fff; border-radius: 12px; box-shadow: 0 4px 20px rgba(0,0,0,0.15); display: none; flex-direction: column; max-height: min(600px, calc(100vh - 40px)); overflow: hidden; }
        #playlist-panel.expanded { display: flex; }

        /* Player Control Bar */
        .pl-player { padding: 16px; background: #fff; border-bottom: 1px solid #e5e5e5; }
        .pl-now-playing { display: flex; gap: 12px; align-items: center; margin-bottom: 12px; }
        .pl-now-thumb { width: 40px; height: 40px; border-radius: 4px; object-fit: cover; background: #f0f0f0; }
        .pl-now-info { flex: 1; min-width: 0; }
        .pl-now-title { font-size: 14px; font-weight: 500; color: #222; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pl-now-source { font-size: 12px; color: #717171; }
        .pl-controls-main { display: flex; align-items: center; justify-content: center; gap: 16px; }
        .pl-control-btn { width: 36px; height: 36px; border: none; border-radius: 50%; background: #f5f5f5; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 14px; transition: all 0.2s; }
        .pl-control-btn:hover { background: #e8e8e8; }
        .pl-control-btn.play { background: #ff6b6b; color: #fff; width: 44px; height: 44px; font-size: 18px; }
        .pl-control-btn.play:hover { background: #ff5252; }
        .pl-progress { text-align: center; font-size: 12px; color: #717171; margin-top: 8px; }

        /* List Selector */
        .pl-list-bar { padding: 12px 16px; border-bottom: 1px solid #e5e5e5; display: flex; gap: 8px; align-items: center; background: #f7f7f7; }
        .pl-list-select { flex: 1; padding: 8px 10px; border: 1px solid #ddd; border-radius: 6px; font-size: 13px; background: #fff; }
        .pl-icon-btn { width: 32px; height: 32px; border: none; border-radius: 6px; background: #fff; border: 1px solid #ddd; cursor: pointer; display: flex; align-items: center; justify-content: center; font-size: 12px; }
        .pl-icon-btn:hover { background: #f0f0f0; }

        /* Add Button */
        .pl-add-section { padding: 12px 16px; border-bottom: 1px solid #e5e5e5; }
        .pl-add-btn { width: 100%; padding: 10px; border: 2px dashed #ff6b6b; border-radius: 8px; background: #fff5f5; color: #ff6b6b; font-size: 14px; font-weight: 500; cursor: pointer; transition: all 0.2s; display: flex; align-items: center; justify-content: center; gap: 6px; }
        .pl-add-btn:hover { background: #ff6b6b; color: #fff; border-style: solid; }
        .pl-add-btn.success { background: #4caf50; border-color: #4caf50; color: #fff; }

        /* Video List */
        .pl-content { flex: 1; overflow-y: auto; padding: 8px; }
        .pl-video-item { display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-radius: 8px; cursor: pointer; position: relative; height: 56px; box-sizing: border-box; margin-bottom: 4px; }
        .pl-video-item:hover { background: #f7f7f7; box-shadow: 0 2px 4px rgba(0,0,0,0.05); }
        .pl-video-item.dragging { opacity: 0.5; }
        .pl-video-item.drag-over { border: 2px dashed #ff6b6b; }
        .pl-video-item.active { background: #fff0f0; border-left: 3px solid #ff6b6b; }
        .pl-playing-icon { width: 20px; text-align: center; color: #ff6b6b; font-size: 12px; display: none; }
        .pl-video-item.active .pl-playing-icon { display: block; }
        .pl-drag-handle { cursor: grab; padding: 4px; color: #999; font-size: 10px; line-height: 1; }
        .pl-video-item.active .pl-drag-handle { display: none; }
        .pl-video-index { width: 20px; text-align: center; font-size: 12px; color: #999; }
        .pl-video-item.active .pl-video-index { display: none; }
        .pl-video-thumb { width: 60px; height: 45px; border-radius: 4px; object-fit: cover; background: #eee; }
        .pl-video-info { flex: 1; min-width: 0; }
        .pl-video-title { font-size: 13px; color: #222; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
        .pl-video-item.active .pl-video-title { font-weight: 500; }
        .pl-video-url { font-size: 11px; color: #717171; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 120px; }
        .pl-actions { display: flex; gap: 4px; opacity: 0; transition: opacity 0.2s; }
        .pl-video-item:hover .pl-actions { opacity: 1; }
        .pl-action-btn { padding: 4px 8px; font-size: 11px; border: none; border-radius: 4px; background: #f0f0f0; cursor: pointer; color: #666; }
        .pl-action-btn:hover { background: #e0e0e0; }
        .pl-empty { text-align: center; padding: 40px 20px; color: #999; font-size: 13px; }

        /* Footer */
        .pl-footer { padding: 12px 16px; border-top: 1px solid #e5e5e5; display: flex; gap: 8px; background: #f7f7f7; }
        .pl-footer-btn { flex: 1; padding: 8px; border: none; border-radius: 6px; background: #fff; border: 1px solid #ddd; cursor: pointer; font-size: 12px; color: #666; }
        .pl-footer-btn:hover { background: #f0f0f0; }

        /* Mode Selector */
        .pl-mode-bar { padding: 8px 16px; border-top: 1px solid #e5e5e5; display: flex; justify-content: center; gap: 8px; }
        .pl-mode-btn { padding: 6px 14px; border: none; border-radius: 6px; background: transparent; cursor: pointer; font-size: 13px; color: #717171; display: flex; align-items: center; gap: 4px; }
        .pl-mode-btn:hover { background: #f0f0f0; }
        .pl-mode-btn.active { background: #ff6b6b; color: #fff; }

        /* Modal */
        .pl-modal { position: fixed; top: 0; left: 0; right: 0; bottom: 0; background: rgba(0,0,0,0.5); display: none; align-items: center; justify-content: center; z-index: 100000; }
        .pl-modal.show { display: flex; }
        .pl-modal-content { background: #fff; padding: 20px; border-radius: 12px; width: 320px; max-width: 90vw; }
        .pl-modal-title { font-size: 16px; font-weight: 600; margin-bottom: 16px; color: #222; }
        .pl-modal-input { width: 100%; padding: 10px; border: 1px solid #ddd; border-radius: 6px; margin-bottom: 12px; font-size: 14px; box-sizing: border-box; }
        .pl-modal-btns { display: flex; justify-content: flex-end; gap: 8px; }
        .pl-modal-btn { padding: 8px 16px; border: none; border-radius: 6px; cursor: pointer; font-size: 13px; }
        .pl-modal-btn.cancel { background: #f0f0f0; color: #666; }
        .pl-modal-btn.confirm { background: #ff6b6b; color: #fff; }
    `;

    function initUI() {
        const bar = document.createElement('div');
        bar.id = 'playlist-bar';
        bar.innerHTML = `
            <div id="playlist-toggle">▶</div>
            <div id="playlist-panel">
                <!-- Player Control Bar -->
                <div class="pl-player">
                    <div class="pl-now-playing">
                        <img class="pl-now-thumb" id="now-thumb" src="" alt="" style="display:none">
                        <div class="pl-now-info">
                            <div class="pl-now-title" id="now-title">未在播放</div>
                            <div class="pl-now-source" id="now-source">-</div>
                        </div>
                    </div>
                    <div class="pl-controls-main">
                        <button class="pl-control-btn" id="btn-prev" title="上一首">⏮</button>
                        <button class="pl-control-btn play" id="btn-play" title="播放/暂停">▶</button>
                        <button class="pl-control-btn" id="btn-next" title="下一首">⏭</button>
                    </div>
                    <div class="pl-progress" id="pl-progress">0 / 0</div>
                </div>

                <!-- List Selector -->
                <div class="pl-list-bar">
                    <select class="pl-list-select" id="list-select"></select>
                    <button class="pl-icon-btn" id="btn-new-list" title="新建列表">+</button>
                    <button class="pl-icon-btn" id="btn-rename" title="重命名">✎</button>
                    <button class="pl-icon-btn" id="btn-del-list" title="删除列表">🗑</button>
                </div>

                <!-- Add Current Page -->
                <div class="pl-add-section">
                    <button class="pl-add-btn" id="btn-add-current">
                        <span>+</span> 添加到列表
                    </button>
                </div>

                <!-- Video List -->
                <div class="pl-content" id="video-list-container">
                    <div id="video-list"></div>
                </div>

                <!-- Mode Selector -->
                <div class="pl-mode-bar">
                    <button class="pl-mode-btn active" data-mode="sequence">▶ 顺序</button>
                    <button class="pl-mode-btn" data-mode="loop">🔁 循环</button>
                    <button class="pl-mode-btn" data-mode="random">🔀 随机</button>
                    <button class="pl-mode-btn" data-mode="single">🔂 单曲</button>
                </div>

                <!-- Footer -->
                <div class="pl-footer">
                    <button class="pl-footer-btn" id="btn-export">导出JSON</button>
                    <button class="pl-footer-btn" id="btn-import">导入JSON</button>
                    <input type="file" id="import-file" accept=".json" style="display:none">
                </div>
            </div>
            <div class="pl-modal" id="modal">
                <div class="pl-modal-content">
                    <div class="pl-modal-title" id="modal-title">输入</div>
                    <input type="text" class="pl-modal-input" id="modal-input" placeholder="">
                    <div class="pl-modal-btns">
                        <button class="pl-modal-btn cancel" id="modal-cancel">取消</button>
                        <button class="pl-modal-btn confirm" id="modal-ok">确定</button>
                    </div>
                </div>
            </div>
        `;
        document.body.appendChild(bar);

        const style = document.createElement('style');
        style.textContent = styles;
        document.head.appendChild(style);

        return {
            bar,
            toggle: $('#playlist-toggle'),
            panel: $('#playlist-panel'),
            listSelect: $('#list-select'),
            videoList: $('#video-list'),
            addBtn: $('#btn-add-current'),
            nowThumb: $('#now-thumb'),
            nowTitle: $('#now-title'),
            nowSource: $('#now-source'),
            progress: $('#pl-progress'),
            modal: $('#modal'),
            modalTitle: $('#modal-title'),
            modalInput: $('#modal-input'),
        };
    }

    // ==================== Core ====================
    function createApp() {
        const ui = initUI();
        let lists = storage.getLists();
        let currentListId = storage.currentListId();
        let playMode = storage.playMode();
        let currentIndex = storage.currentIndex();
        let expanded = false;

        function getCurrentList() {
            return lists.find(l => l.id === currentListId) || lists[0];
        }

        function save() {
            storage.saveLists(lists);
            storage.setCurrentList(currentListId);
            storage.setCurrentIndex(currentIndex);
        }

        function updatePlayerDisplay() {
            const list = getCurrentList();
            const video = list.videos[currentIndex];

            ui.progress.textContent = `${list.videos.length > 0 ? currentIndex + 1 : 0} / ${list.videos.length}`;

            if (video) {
                ui.nowTitle.textContent = video.title || '未命名';
                ui.nowSource.textContent = new URL(video.url).hostname;
                if (video.thumb) {
                    ui.nowThumb.src = video.thumb;
                    ui.nowThumb.style.display = 'block';
                } else {
                    ui.nowThumb.style.display = 'none';
                }
                $('#btn-play').textContent = isCurrentUrl(video.url) ? '⏸' : '▶';
            } else {
                ui.nowTitle.textContent = '列表为空';
                ui.nowSource.textContent = '点击上方按钮添加';
                ui.nowThumb.style.display = 'none';
                $('#btn-play').textContent = '▶';
            }
        }

        function isCurrentUrl(url) {
            return location.href.split('?')[0] === url.split('?')[0];
        }

        function renderLists() {
            ui.listSelect.innerHTML = lists.map(l =>
                `<option value="${l.id}" ${l.id === currentListId ? 'selected' : ''}>${l.name}</option>`
            ).join('');
        }

        function renderVideos() {
            const list = getCurrentList();
            const container = ui.videoList;

            if (list.videos.length === 0) {
                container.innerHTML = '<div class="pl-empty">列表为空<br>点击上方「添加到列表」按钮</div>';
                updatePlayerDisplay();
                return;
            }

            container.innerHTML = list.videos.map((v, i) => {
                const isActive = i === currentIndex;
                const hostname = new URL(v.url).hostname;
                return `
                    <div class="pl-video-item ${isActive ? 'active' : ''}" data-id="${v.id}" draggable="true" data-index="${i}">
                        <span class="pl-video-index">${i + 1}</span>
                        <span class="pl-playing-icon">▶</span>
                        <span class="pl-drag-handle">⋮<br>⋮</span>
                        <img class="pl-video-thumb" src="${v.thumb || ''}" alt="" onerror="this.style.display='none'">
                        <div class="pl-video-info">
                            <div class="pl-video-title">${v.title || '未命名'}</div>
                            <div class="pl-video-url">${hostname}</div>
                        </div>
                        <div class="pl-actions">
                            <button class="pl-action-btn" data-action="play" data-idx="${i}">播放</button>
                            <button class="pl-action-btn" data-action="edit" data-idx="${i}">编辑</button>
                            <button class="pl-action-btn" data-action="del" data-idx="${i}">删除</button>
                        </div>
                    </div>
                `;
            }).join('');

            initDragEvents();
            updatePlayerDisplay();
        }

        function addCurrentPage() {
            const list = getCurrentList();
            const info = getVideoInfo();

            // 防重复检测
            if (list.videos.some(v => v.url === info.url)) {
                alert('该视频已在当前列表中');
                return;
            }

            list.videos.push({
                id: Date.now().toString(),
                url: info.url,
                title: info.title,
                thumb: info.thumb
            });

            save();
            renderVideos();

            // 成功反馈
            ui.addBtn.classList.add('success');
            ui.addBtn.innerHTML = '<span>✓</span> 添加成功';
            setTimeout(() => {
                ui.addBtn.classList.remove('success');
                ui.addBtn.innerHTML = '<span>+</span> 添加到列表';
            }, 1000);
        }

        function deleteVideo(idx) {
            const list = getCurrentList();
            list.videos.splice(idx, 1);
            if (currentIndex >= list.videos.length) {
                currentIndex = Math.max(0, list.videos.length - 1);
            }
            save();
            renderVideos();
        }

        function playVideo(idx) {
            const list = getCurrentList();
            if (idx < 0 || idx >= list.videos.length) return;
            currentIndex = idx;
            save();
            location.href = list.videos[idx].url;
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

        function togglePlay() {
            const list = getCurrentList();
            if (list.videos.length === 0) return;

            const video = list.videos[currentIndex];
            if (!video) return;

            // 如果当前页面就是该视频，尝试控制播放
            if (isCurrentUrl(video.url)) {
                const v = $('video');
                if (v) {
                    if (v.paused) v.play();
                    else v.pause();
                }
            } else {
                playVideo(currentIndex);
            }
        }

        function initDragEvents() {
            let dragSrc = null;
            $$('.pl-video-item').forEach(item => {
                item.addEventListener('dragstart', e => {
                    dragSrc = item;
                    item.classList.add('dragging');
                    e.dataTransfer.effectAllowed = 'move';
                });
                item.addEventListener('dragend', () => {
                    item.classList.remove('dragging');
                    $$('.pl-video-item').forEach(i => i.classList.remove('drag-over'));
                });
                item.addEventListener('dragover', e => {
                    e.preventDefault();
                    if (item !== dragSrc) item.classList.add('drag-over');
                });
                item.addEventListener('dragleave', () => {
                    item.classList.remove('drag-over');
                });
                item.addEventListener('drop', e => {
                    e.preventDefault();
                    item.classList.remove('drag-over');
                    if (!dragSrc || dragSrc === item) return;
                    const from = +dragSrc.dataset.index;
                    const to = +item.dataset.index;
                    const list = getCurrentList();
                    const [removed] = list.videos.splice(from, 1);
                    list.videos.splice(to, 0, removed);
                    // 更新当前索引
                    if (currentIndex === from) currentIndex = to;
                    else if (currentIndex > from && currentIndex <= to) currentIndex--;
                    else if (currentIndex < from && currentIndex >= to) currentIndex++;
                    save();
                    renderVideos();
                });
            });
        }

        function showModal(title, placeholder, value = '') {
            return new Promise(resolve => {
                ui.modalTitle.textContent = title;
                ui.modalInput.placeholder = placeholder;
                ui.modalInput.value = value;
                ui.modal.classList.add('show');
                ui.modalInput.focus();
                const close = (val) => {
                    ui.modal.classList.remove('show');
                    resolve(val);
                };
                $('#modal-ok').onclick = () => close(ui.modalInput.value);
                $('#modal-cancel').onclick = () => close(null);
                ui.modalInput.onkeydown = (e) => {
                    if (e.key === 'Enter') close(ui.modalInput.value);
                    if (e.key === 'Escape') close(null);
                };
            });
        }

        // Event bindings
        ui.toggle.onclick = () => {
            expanded = !expanded;
            ui.toggle.textContent = expanded ? '◀' : '▶';
            ui.panel.classList.toggle('expanded', expanded);
        };

        ui.toggle.onmouseenter = () => {
            if (!expanded) ui.toggle.textContent = '◀';
        };
        ui.toggle.onmouseleave = () => {
            if (!expanded) ui.toggle.textContent = '▶';
        };

        ui.listSelect.onchange = (e) => {
            currentListId = e.target.value;
            currentIndex = 0;
            storage.setCurrentList(currentListId);
            save();
            renderVideos();
        };

        $('#btn-new-list').onclick = async () => {
            const name = await showModal('新建列表', '列表名称');
            if (!name) return;
            const id = Date.now().toString();
            lists.push({ id, name, videos: [] });
            currentListId = id;
            currentIndex = 0;
            save();
            renderLists();
            renderVideos();
        };

        $('#btn-rename').onclick = async () => {
            const list = getCurrentList();
            const name = await showModal('重命名列表', '新名称', list.name);
            if (!name) return;
            list.name = name;
            save();
            renderLists();
        };

        $('#btn-del-list').onclick = () => {
            if (lists.length <= 1) return alert('至少保留一个列表');
            if (!confirm('确定删除当前列表？')) return;
            lists = lists.filter(l => l.id !== currentListId);
            currentListId = lists[0].id;
            currentIndex = 0;
            save();
            renderLists();
            renderVideos();
        };

        $$('[data-mode]').forEach(btn => {
            btn.onclick = () => {
                playMode = btn.dataset.mode;
                storage.setPlayMode(playMode);
                $$('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === playMode));
            };
            btn.classList.toggle('active', btn.dataset.mode === playMode);
        });

        ui.addBtn.onclick = addCurrentPage;

        $('#btn-play').onclick = togglePlay;
        $('#btn-prev').onclick = playPrev;
        $('#btn-next').onclick = playNext;

        ui.videoList.onclick = (e) => {
            const btn = e.target.closest('[data-action]');
            if (!btn) {
                // 点击整行播放
                const item = e.target.closest('.pl-video-item');
                if (item) playVideo(+item.dataset.index);
                return;
            }
            const idx = +btn.dataset.idx;
            const action = btn.dataset.action;
            if (action === 'play') playVideo(idx);
            if (action === 'del') deleteVideo(idx);
            if (action === 'edit') {
                const v = getCurrentList().videos[idx];
                showModal('编辑视频', '标题', v.title).then(title => {
                    if (title === null) return;
                    v.title = title;
                    save();
                    renderVideos();
                });
            }
        };

        $('#btn-export').onclick = () => {
            const data = { lists, currentListId, currentIndex, playMode };
            const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = `playlist-backup-${Date.now()}.json`;
            a.click();
            URL.revokeObjectURL(url);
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
                        save();
                        renderLists();
                        renderVideos();
                        $$('[data-mode]').forEach(b => b.classList.toggle('active', b.dataset.mode === playMode));
                        alert('导入成功');
                    } else {
                        alert('无效的备份文件');
                    }
                } catch {
                    alert('导入失败');
                }
            };
            reader.readAsText(file);
        };

        // Auto-play detection
        function setupAutoPlay() {
            const video = $('video');
            if (!video) return setTimeout(setupAutoPlay, 500);

            video.addEventListener('ended', () => {
                if (playMode === 'single') {
                    video.currentTime = 0;
                    video.play();
                } else {
                    playNext();
                }
            });

            // YouTube specific
            if (typeof YT !== 'undefined' && YT.Player) {
                const tryYT = () => {
                    const ytPlayer = document.querySelector('#movie_player');
                    if (ytPlayer && ytPlayer.getPlayerState) {
                        const original = ytPlayer.addEventListener;
                        ytPlayer.addEventListener('onStateChange', (e) => {
                            if (e === 0) { // ENDED
                                if (playMode === 'single') {
                                    ytPlayer.seekTo(0);
                                    ytPlayer.playVideo();
                                } else {
                                    playNext();
                                }
                            }
                        });
                    }
                };
                setTimeout(tryYT, 2000);
            }
        }

        // Restore progress
        function restoreProgress() {
            const list = getCurrentList();
            const currentUrl = location.href.replace(/[?&]t=\d+/, '');
            const videoIdx = list.videos.findIndex(v => v.url.includes(currentUrl) || currentUrl.includes(v.url));
            if (videoIdx >= 0) {
                currentIndex = videoIdx;
                storage.setCurrentIndex(currentIndex);
                renderVideos();
            }
            updatePlayerDisplay();
        }

        // Init
        renderLists();
        renderVideos();
        setupAutoPlay();
        restoreProgress();

        // Monitor URL changes (SPA)
        let lastUrl = location.href;
        setInterval(() => {
            if (location.href !== lastUrl) {
                lastUrl = location.href;
                restoreProgress();
                setupAutoPlay();
            }
        }, 1000);
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', createApp);
    } else {
        createApp();
    }
})();
