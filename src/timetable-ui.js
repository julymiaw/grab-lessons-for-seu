  // Timetable preview modal (grablessons) and live curriculum overlay (/xsxk/web/curriculum).
  const TIMETABLE_LEGEND = [
    { style: 'background:#fff;border:1px solid #cbd5e1;opacity:.65;', text: '无边框：官网已选课程（与官网样式一致）' },
    { style: 'background:linear-gradient(135deg,#eff6ff,#f0fdf4 50%,#fefce8);border:1.5px dashed #3b82f6;', text: '彩色虚线框：脚本待选队列（按课程彩虹配色）' },
    { style: 'background:#fff5f5;border:1.5px solid #dc2626;', text: '红色实线框：同周次时间冲突（错峰周次不标红）' },
  ];

  // Minimal DOM builder used by both the preview modal and curriculum overlay.
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v == null || v === false) continue;
        if (k.startsWith('on')) el.addEventListener(k.slice(2).toLowerCase(), v);
        else if (k === 'checked' || k === 'value' || k === 'disabled') el[k] = v;
        else el.setAttribute(k, String(v));
      }
    }
    for (const child of children.flat()) {
      if (child == null || child === false) continue;
      el.appendChild(typeof child === 'string' || typeof child === 'number' ? document.createTextNode(String(child)) : child);
    }
    return el;
  }

  function formatConflictLine(tt, c) {
    const tag = s => (s.source === 'pending' ? '待选' : '已选');
    return `[${tag(c.a)}] ${c.a.KCM}(${c.a.KXH || '-'}) 与 [${tag(c.b)}] ${c.b.KCM}(${c.b.KXH || '-'}) · ${tt.dayName(c.day)} 第${c.overlapStart}-${c.overlapEnd}节${c.weeksDesc ? ` (${c.weeksDesc})` : ''}`;
  }

  function buildLegendNodes(swatchClass) {
    return TIMETABLE_LEGEND.map(item => h('span', null, h('span', { class: swatchClass, style: item.style }), item.text));
  }

  function injectStyleOnce(id, css) {
    if (document.getElementById(id)) return;
    document.head.appendChild(h('style', { id }, css));
  }

  // Attach built-in timetable preview modal to the grablessons page.
  function initTimetableUI({ core, app, Components, enrollDict, labels, batchId, selectedRows, saveData, tip, isBusy, removeCourse, openDetails, getBatchName }) {
    const tt = core.timetable;
    let modal = null;
    const state = { week: 0, includeSelected: true, selectedCache: null, loading: false, error: '', showConflicts: false };

    const MODAL_CSS = `
      #seu-timetable-backdrop{position:fixed;inset:0;z-index:2050;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;box-sizing:border-box}
      #seu-timetable-dialog{width:94vw;max-width:1320px;height:88vh;background:#fff;border-radius:14px;box-shadow:0 20px 60px rgba(15,23,42,.35);display:flex;flex-direction:column;overflow:hidden;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI","PingFang SC","Microsoft YaHei",sans-serif;color:#1e293b}
      .seu-tt-header{display:flex;align-items:center;justify-content:space-between;padding:12px 18px;background:#1e3a8a;color:#fff;flex-shrink:0}
      .seu-tt-title{font-size:16px;font-weight:600;display:flex;align-items:center;gap:10px}
      .seu-tt-subtitle{font-size:12px;opacity:.85;font-weight:400}
      .seu-tt-close{background:rgba(255,255,255,.16);color:#fff;border:0;border-radius:6px;width:30px;height:30px;font-size:18px;cursor:pointer}
      .seu-tt-close:hover{background:rgba(255,255,255,.28)}
      .seu-tt-toolbar{display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;padding:10px 18px;background:#f8fafc;border-bottom:1px solid #e2e8f0;font-size:13px;flex-shrink:0}
      .seu-tt-group{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
      .seu-tt-select{padding:4px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#1e293b;font-size:13px}
      .seu-tt-btn{padding:5px 10px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;color:#1e293b;font-size:12px;cursor:pointer}
      .seu-tt-btn:hover{background:#eff6ff;border-color:#93c5fd}
      .seu-tt-btn-primary{background:#2563eb;color:#fff;border-color:#2563eb}
      .seu-tt-btn-primary:hover{background:#1d4ed8}
      .seu-tt-pill{padding:3px 9px;border-radius:999px;font-size:12px;font-weight:500;background:#e2e8f0;color:#334155}
      .seu-tt-pill-pending{background:#dbeafe;color:#1d4ed8}
      .seu-tt-pill-selected{background:#dcfce7;color:#15803d}
      .seu-tt-pill-conflict{background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;cursor:pointer}
      .seu-tt-conflicts{padding:8px 18px;background:#fef2f2;border-bottom:1px solid #fecaca;font-size:12px;color:#991b1b;max-height:120px;overflow:auto;flex-shrink:0}
      .seu-tt-conflicts ul{margin:4px 0 0 18px;padding:0}
      .seu-tt-body{flex:1;overflow:auto;padding:12px 16px}
      .seu-tt-table{width:100%;min-width:780px;border-collapse:collapse;table-layout:fixed;border:1px solid #dbe4f0;font-size:12px}
      .seu-tt-table th{position:sticky;top:0;z-index:2;background:#e9f1fb;color:#1e3a8a;font-weight:600;padding:7px 6px;border:1px solid #cbd5e1;text-align:center}
      .seu-tt-table th.seu-tt-period-col{width:64px}
      .seu-tt-table td{border:1px solid #dbe4f0;vertical-align:top;padding:4px;height:42px;background:#fff}
      .seu-tt-table td.seu-tt-period-cell{text-align:center;vertical-align:middle;font-weight:600;background:#f8fafc;color:#475569;font-size:11px}
      .seu-tt-table td.seu-tt-conflict-cell{background:#fffafa}
      .seu-tt-conflict-tag{display:inline-block;margin-bottom:4px;padding:1px 6px;background:#dc2626;color:#fff;border-radius:4px;font-size:10px;font-weight:600}
      .seu-tt-card{border-radius:6px;padding:5px 6px;margin-bottom:4px;line-height:1.35;word-break:break-word}
      .seu-tt-card:last-child{margin-bottom:0}
      .seu-tt-card-pending{border-style:dashed;border-width:1.5px}
      .seu-tt-card-pending:hover{box-shadow:0 2px 8px rgba(15,23,42,.14)}
      .seu-tt-card-selected{background:transparent;border:none;border-radius:0;padding:3px 2px}
      .seu-tt-card-conflict{background:#fff5f5!important;border:1.5px solid #dc2626!important;border-radius:6px;padding:5px 6px}
      .seu-tt-card-head{display:flex;align-items:flex-start;justify-content:space-between;gap:4px;margin-bottom:2px}
      .seu-tt-card-name{font-weight:600;font-size:12px;color:#0f172a}
      .seu-tt-badge{flex-shrink:0;font-size:10px;padding:1px 4px;border-radius:4px;font-weight:600}
      .seu-tt-badge-pending{background:#2563eb;color:#fff}
      .seu-tt-badge-selected{background:#16a34a;color:#fff}
      .seu-tt-card-meta{font-size:11px;color:#334155}
      .seu-tt-card-actions{margin-top:4px;display:flex;gap:6px;justify-content:flex-end}
      .seu-tt-mini{border:1px solid rgba(15,23,42,.2);background:rgba(255,255,255,.85);color:#1e293b;border-radius:4px;font-size:10px;padding:1px 5px;cursor:pointer}
      .seu-tt-mini-del{color:#b91c1c;border-color:#fca5a5}
      .seu-tt-unarranged{margin-top:16px}
      .seu-tt-unarranged h3{font-size:14px;margin:0 0 8px;color:#1e293b}
      .seu-tt-unarranged table{width:100%;border-collapse:collapse;font-size:12px;border:1px solid #dbe4f0}
      .seu-tt-unarranged th,.seu-tt-unarranged td{border:1px solid #dbe4f0;padding:6px 8px;text-align:left}
      .seu-tt-unarranged th{background:#f1f5f9;color:#334155}
      .seu-tt-legend{display:flex;flex-wrap:wrap;align-items:center;gap:14px;font-size:11px;color:#64748b;padding:8px 18px;border-top:1px solid #e2e8f0;background:#f8fafc;flex-shrink:0}
      .seu-tt-swatch{display:inline-block;width:14px;height:10px;border-radius:3px;vertical-align:middle;margin-right:4px}
    `;

    // Lazy-load official /elective/select only when the preview modal is opened.
    async function loadSelected(force = false) {
      if (state.loading || (!force && Array.isArray(state.selectedCache))) return;
      state.loading = true;
      state.error = '';
      renderModal();
      try { state.selectedCache = await selectedRows(); }
      catch (err) { state.error = err?.message || '已选加载失败'; state.selectedCache = []; }
      finally { state.loading = false; renderModal(); }
    }

    function updateBadge() {
      const btn = document.getElementById('seu-timetable-button');
      if (!btn) return;
      const { stats, conflicts } = tt.collectCourseTimetable(enrollDict, batchId(), []);
      if (!stats.pendingCount) {
        btn.textContent = '预览课表';
        btn.title = '打开待选课表预览';
        btn.className = 'el-button el-button--success el-button--small is-round';
      } else if (conflicts.length) {
        btn.textContent = `课表 (${stats.pendingCount}·冲突)`;
        btn.title = `当前待选 ${stats.pendingCount} 门，存在 ${conflicts.length} 处时间冲突`;
        btn.className = 'el-button el-button--warning el-button--small is-round';
      } else {
        btn.textContent = `预览课表 (${stats.pendingCount})`;
        btn.title = `当前待选 ${stats.pendingCount} 门，点击预览课表`;
        btn.className = 'el-button el-button--success el-button--small is-round';
      }
    }

    function closeModal() {
      if (modal?.parentNode) modal.parentNode.removeChild(modal);
      modal = null;
    }

    function safeRemove(key) {
      if (isBusy()) { tip({ type: 'warning', message: '抢课或搜索进行中，暂不可移除课程', duration: 1500 }); return; }
      removeCourse(key);
    }

    function renderSlotCard(slot, isConflict) {
      const isPending = slot.source === 'pending';
      const palette = isPending && !isConflict ? tt.coursePalette(slot.teachingClassID || slot.KCH) : null;
      const statusText = isPending && labels[slot.status] ? `·${labels[slot.status]}` : '';
      const head = h('div', { class: 'seu-tt-card-head' },
        h('span', { class: 'seu-tt-card-name' }, `${slot.KCM}${slot.KXH ? `[${slot.KXH}]` : ''}${slot.sportName ? `(${slot.sportName})` : ''}`),
        (isPending || isConflict) && h('span', { class: `seu-tt-badge ${isPending ? 'seu-tt-badge-pending' : 'seu-tt-badge-selected'}` }, isPending ? `待选${statusText}` : '已选')
      );
      const actions = isPending && slot.enrollKey && enrollDict[slot.enrollKey] && h('div', { class: 'seu-tt-card-actions' },
        h('button', { type: 'button', class: 'seu-tt-mini', onClick: e => { e.stopPropagation(); closeModal(); openDetails(enrollDict[slot.enrollKey]); } }, '详情'),
        h('button', { type: 'button', class: 'seu-tt-mini seu-tt-mini-del', onClick: e => { e.stopPropagation(); safeRemove(slot.enrollKey); } }, '移出')
      );
      return h('div', {
        class: `seu-tt-card ${isPending ? 'seu-tt-card-pending' : 'seu-tt-card-selected'}${isConflict ? ' seu-tt-card-conflict' : ''}`,
        style: palette ? `background:${palette.bg};border-color:${palette.border};` : null,
        title: `${slot.KCM} (${slot.KCH || ''}${slot.KXH || ''})\n教师：${slot.SKJS || '-'}\n周次：${slot.SKZCMC || '-'}\n节次：${tt.dayName(slot.SKXQ)} 第${slot.KSJC}-${slot.JSJC}节\n地点：${slot.SKDD || '-'}${slot.credit ? `\n学分：${slot.credit}` : ''}`,
      }, head,
        h('div', { class: 'seu-tt-card-meta' }, `${slot.SKZCMC || '未标周次'} · ${slot.KSJC}-${slot.JSJC}节`),
        h('div', { class: 'seu-tt-card-meta' }, [slot.SKDD, slot.SKJS].filter(Boolean).join(' / ') || '地点/教师待定'),
        actions
      );
    }

    function renderModal() {
      if (!modal?.isConnected) return;
      const selected = state.includeSelected && Array.isArray(state.selectedCache) ? state.selectedCache : [];
      const data = tt.collectCourseTimetable(enrollDict, batchId(), selected);
      const grid = tt.buildTimetableGrid(data.slots, { week: state.week, periods: 13 });
      const conflicts = grid.conflicts;

      const weekSelect = h('select', {
        class: 'seu-tt-select', 'aria-label': '按周次筛选',
        onChange: e => { state.week = Number(e.target.value) || 0; renderModal(); },
      }, h('option', { value: '0' }, '全部周次'),
        ...Array.from({ length: data.maxWeek }, (_, i) => h('option', { value: String(i + 1) }, `第 ${i + 1} 周`))
      );
      weekSelect.value = String(state.week);

      const includeToggle = h('label', { style: 'display:inline-flex;align-items:center;gap:4px;cursor:pointer;' },
        h('input', {
          type: 'checkbox', checked: state.includeSelected, style: 'cursor:pointer;',
          onChange: e => { state.includeSelected = e.target.checked; state.includeSelected && !Array.isArray(state.selectedCache) ? loadSelected(false) : renderModal(); },
        }), '叠加官网已选课程'
      );

      const openOfficial = () => {
        const token = sessionStorage.getItem('token') || new URLSearchParams(location.search).get('token') || '';
        const origin = new URL(window.axios.defaults.baseURL, location.href).origin;
        window.open(`${origin}/xsxk/web/curriculum${token ? `?token=${encodeURIComponent(token)}` : ''}`, '_blank');
      };

      const table = h('table', { class: 'seu-tt-table' },
        h('thead', null, h('tr', null, h('th', { class: 'seu-tt-period-col' }, '节次/星期'), ...tt.WEEK_DAYS.map(d => h('th', null, d.name)))),
        h('tbody', null, grid.rows.map(row => h('tr', null,
          h('td', { class: 'seu-tt-period-cell' }, `第${row.period}节`),
          ...row.cells.map(cell => h('td', {
            rowspan: cell.rowSpan > 1 ? cell.rowSpan : null,
            class: cell.hasConflict ? 'seu-tt-conflict-cell' : null,
          }, cell.hasConflict && h('div', { class: 'seu-tt-conflict-tag' }, '时间冲突'),
            ...cell.items.map(slot => renderSlotCard(slot, grid.conflictSlotIds.has(slot._uid)))
          ))
        )))
      );

      const unarranged = data.unarranged.length > 0 && h('div', { class: 'seu-tt-unarranged' },
        h('h3', null, `未安排时间课程（${data.unarranged.length} 门）`),
        h('table', null,
          h('thead', null, h('tr', null, ['来源', '课程', '教师', '学分', '说明', '操作'].map(t => h('th', null, t)))),
          h('tbody', null, data.unarranged.map(item => h('tr', null,
            h('td', null, item.source === 'pending' ? '待选队列' : '官方已选'),
            h('td', null, `${item.KCM}${item.KXH ? `[${item.KXH}]` : ''}`),
            h('td', null, item.SKJS || '-'), h('td', null, item.XF || '-'),
            h('td', null, item.location || item.XKSM || '未安排时间'),
            h('td', null, item.source === 'pending' && item.enrollKey && enrollDict[item.enrollKey]
              ? h('button', { type: 'button', class: 'seu-tt-mini seu-tt-mini-del', onClick: () => safeRemove(item.enrollKey) }, '移出')
              : '-')
          )))
        )
      );

      modal.innerHTML = '';
      modal.appendChild(h('div', { id: 'seu-timetable-dialog' },
        h('div', { class: 'seu-tt-header' },
          h('div', { class: 'seu-tt-title' }, '待选课表预览', h('span', { class: 'seu-tt-subtitle' }, getBatchName())),
          h('button', { type: 'button', class: 'seu-tt-close', title: '关闭 (Esc)', 'aria-label': '关闭课表预览', onClick: closeModal }, '×')
        ),
        h('div', { class: 'seu-tt-toolbar' },
          h('div', { class: 'seu-tt-group' },
            '周次：', weekSelect, includeToggle,
            h('button', { type: 'button', class: 'seu-tt-btn', onClick: () => loadSelected(true) }, '刷新已选'),
            h('button', { type: 'button', class: 'seu-tt-btn seu-tt-btn-primary', onClick: openOfficial }, '打开官网课表页')
          ),
          h('div', { class: 'seu-tt-group' },
            h('span', { class: 'seu-tt-pill seu-tt-pill-pending' }, `待选 ${data.stats.pendingCount} 门（${tt.formatCredit(data.stats.pendingCredits)} 学分）`),
            state.includeSelected && h('span', { class: 'seu-tt-pill seu-tt-pill-selected' },
              state.loading ? '已选加载中...' : state.error ? '已选加载失败' : `已选 ${data.stats.selectedCount} 门（${tt.formatCredit(data.stats.selectedCredits)} 学分）`),
            conflicts.length
              ? h('button', { type: 'button', class: 'seu-tt-pill seu-tt-pill-conflict', onClick: () => { state.showConflicts = !state.showConflicts; renderModal(); } },
                `时间冲突 ${conflicts.length} 处 ${state.showConflicts ? '▲' : '▼'}`)
              : h('span', { class: 'seu-tt-pill' }, state.week ? `第 ${state.week} 周无冲突` : '当前无时间冲突')
          )
        ),
        conflicts.length > 0 && state.showConflicts && h('div', { class: 'seu-tt-conflicts' },
          h('strong', null, `检测到 ${conflicts.length} 处时间冲突：`),
          h('ul', null, conflicts.map(c => h('li', null, formatConflictLine(tt, c))))
        ),
        h('div', { class: 'seu-tt-body' }, table, unarranged),
        h('div', { class: 'seu-tt-legend' }, buildLegendNodes('seu-tt-swatch'))
      ));
    }

    Components.openTimetableModal = () => {
      injectStyleOnce('seu-timetable-styles', MODAL_CSS);
      if (!modal) {
        modal = h('div', { id: 'seu-timetable-backdrop', role: 'dialog', 'aria-modal': 'true', 'aria-label': '待选课表预览', onClick: e => { if (e.target === modal) closeModal(); } });
        app.appendChild(modal);
      }
      saveData();
      renderModal();
      if (state.includeSelected && !Array.isArray(state.selectedCache)) loadSelected(false);
    };
    Components.closeTimetableModal = closeModal;
    Components.onListUpdated = () => { updateBadge(); renderModal(); };
    window.addEventListener('keydown', e => { if (e.key === 'Escape' && modal?.isConnected) closeModal(); });
  }

  // Live injection for the official /xsxk/web/curriculum page (shares same-origin localStorage['july']).
  async function runCurriculumPage(tt) {
    const started = Date.now();
    while (!(window.curriculumVue && Array.isArray(window.curriculumVue.jcArray) && document.querySelector('.my-course .table-container'))) {
      if (Date.now() - started > 15000) return;
      await new Promise(r => setTimeout(r, 150));
    }
    if (document.getElementById('seu-curriculum-toolbar')) return;

    const vue = window.curriculumVue;
    const baseSchedule = Array.isArray(window.scheduleList) ? JSON.parse(JSON.stringify(window.scheduleList)) : [];
    const baseUnarranged = Array.isArray(window.notArrangedList) ? JSON.parse(JSON.stringify(window.notArrangedList)) : [];
    const labels = { ready: '', submitting: '提交中', queued: '排队中', unknown: '待核实', failed: '失败', cancelled: '已取消' };
    const state = { showPending: true, week: 0, showConflicts: false };

    injectStyleOnce('seu-curriculum-style', `
      #seu-curriculum-toolbar{margin:10px 0 12px;padding:10px 14px;border-radius:8px;background:#f8fafc;border:1px solid #dbe4f0;display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:10px;font-size:13px;color:#1e293b}
      .seu-curr-group{display:flex;flex-wrap:wrap;align-items:center;gap:10px}
      .seu-curr-select{padding:3px 8px;border:1px solid #cbd5e1;border-radius:6px;background:#fff;font-size:13px;color:#1e293b}
      .seu-curr-pill{padding:2px 9px;border-radius:999px;font-size:12px;font-weight:500;background:#e2e8f0;color:#334155}
      .seu-curr-pill-pending{background:#dbeafe;color:#1d4ed8}
      .seu-curr-pill-conflict{background:#fee2e2;color:#b91c1c;border:1px solid #fca5a5;cursor:pointer}
      #seu-curriculum-conflicts{margin:-6px 0 12px;padding:8px 14px;border-radius:8px;background:#fef2f2;border:1px solid #fecaca;color:#991b1b;font-size:12px}
      #seu-curriculum-conflicts ul{margin:4px 0 0 18px;padding:0}
      .curriculum-table .sjp-item{padding:4px 5px;margin-bottom:4px;border-radius:6px;line-height:1.35}
      .curriculum-table .sjp-item:last-child{margin-bottom:0}
      .curriculum-table .sjp-item.seu-curr-selected{background:transparent;border:none;border-radius:0;padding:3px 2px}
      .curriculum-table .sjp-item.seu-curr-pending{border-style:dashed;border-width:1.5px}
      .curriculum-table td.seu-curr-conflict-cell{background:#fffafa!important}
      .curriculum-table .sjp-item.seu-curr-conflict-item{background:#fff5f5!important;border:1.5px solid #dc2626!important;border-radius:6px;padding:4px 5px}
      .seu-curr-badge{display:inline-block;margin-right:4px;padding:0 4px;border-radius:4px;font-size:10px;font-weight:600;vertical-align:1px}
      .seu-curr-badge-pending{background:#2563eb;color:#fff}
      .seu-curr-badge-selected{background:#16a34a;color:#fff}
      .seu-curr-badge-conflict{background:#dc2626;color:#fff;margin-bottom:3px}
      .seu-curr-legend{width:100%;display:flex;flex-wrap:wrap;align-items:center;gap:14px;font-size:11px;color:#64748b;padding-top:6px;border-top:1px dashed #e2e8f0}
      .seu-curr-swatch{display:inline-block;width:14px;height:10px;border-radius:3px;vertical-align:middle;margin-right:4px}
    `);

    const myCourse = document.querySelector('.my-course');
    const container = myCourse.querySelector('.table-container');
    const toolbar = h('div', { id: 'seu-curriculum-toolbar' });
    const conflictBox = h('div', { id: 'seu-curriculum-conflicts', style: 'display:none;' });
    myCourse.insertBefore(toolbar, container);
    myCourse.insertBefore(conflictBox, container);

    function render() {
      let store = {};
      try { store = JSON.parse(localStorage.getItem('july') || '{}') || {}; } catch { store = {}; }
      const selectedIds = new Set([...baseSchedule.map(s => String(s.teachingClassID || '')), ...baseUnarranged.map(u => String(u?.JXBID || ''))].filter(Boolean));
      const officialSlots = baseSchedule.map((s, i) => ({ ...s, SKXQ: Number(s.SKXQ), KSJC: Number(s.KSJC), JSJC: Number(s.JSJC), source: 'selected', _uid: `off-${i}` }));
      const pendingSlots = [], pendingUnarranged = [];
      let pendingCount = 0, pendingCredits = 0, maxWeek = 16, pIdx = 0;
      const track = zc => { if (/^[01]+$/.test(String(zc || ''))) maxWeek = Math.max(maxWeek, String(zc).lastIndexOf('1') + 1); };
      officialSlots.forEach(s => track(s.SKZC));

      if (state.showPending) {
        for (const [key, course] of Object.entries(store.enrollDict || {})) {
          if (!course || typeof course !== 'object') continue;
          if (store.currentBatch && course.courseBatch && String(course.courseBatch) !== String(store.currentBatch)) continue;
          const cid = String(course.classID || '');
          if (cid && selectedIds.has(cid)) continue;
          pendingCount++;
          if (Number.isFinite(Number(course.credit))) pendingCredits += Number(course.credit);
          const schedule = Array.isArray(course.schedule) && course.schedule.length
            ? tt.sanitizeSchedule(course.schedule, course)
            : tt.parseYpsjdd(course.location || '', course);
          if (schedule.length) {
            for (const s of schedule) { track(s.SKZC); pendingSlots.push({ ...s, source: 'pending', status: course.status || 'ready', _uid: `pen-${pIdx++}` }); }
          } else {
            pendingUnarranged.push({
              JXBID: cid || `pending-${key}`, KCH: course.courseCode || key, KCM: `[待选] ${course.courseName || key}`,
              KXH: course.classSeq || '', SKJS: course.teacherName || '', XKSM: '选课助手待选队列',
              XF: course.credit || '', XS: course.hours || '', XQ: course.campusName || '', sportName: course.sportName || '',
            });
          }
        }
      }

      const grid = tt.buildTimetableGrid([...officialSlots, ...pendingSlots], { week: state.week, periods: Math.max(13, vue.jcArray.length || 13) });
      const vueRows = grid.rows.map(row => {
        const jcName = vue.jcArray[row.period - 1]?.name || `第${row.period}节`;
        return {
          jcCode: row.period, jcName,
          list: [
            { code: row.period, name: jcName, type: 'jcTd' },
            ...row.cells.map(c => ({ JSJC: c.JSJC, KSJC: c.KSJC, SKXQ: c.SKXQ, arr: c.items, hasConflict: c.hasConflict, type: 'itemTd' })),
          ],
        };
      });
      vue.selectedCourseData = vueRows;
      vue.notArrangedList = [...baseUnarranged, ...pendingUnarranged];

      const weekSelect = h('select', { class: 'seu-curr-select', onChange: e => { state.week = Number(e.target.value) || 0; render(); } },
        h('option', { value: '0' }, '全部周次'),
        ...Array.from({ length: maxWeek }, (_, i) => h('option', { value: String(i + 1) }, `第 ${i + 1} 周`))
      );
      weekSelect.value = String(state.week);

      toolbar.innerHTML = '';
      toolbar.append(
        h('div', { class: 'seu-curr-group' },
          h('label', { style: 'display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:500;' },
            h('input', { type: 'checkbox', checked: state.showPending, onChange: e => { state.showPending = e.target.checked; render(); } }),
            '叠加选课助手待选队列'
          ),
          '周次：', weekSelect
        ),
        h('div', { class: 'seu-curr-group' },
          h('span', { class: 'seu-curr-pill seu-curr-pill-pending' }, state.showPending ? `待选 ${pendingCount} 门（${tt.formatCredit(pendingCredits)} 学分）` : '已隐藏待选课程'),
          grid.conflicts.length
            ? h('button', { type: 'button', class: 'seu-curr-pill seu-curr-pill-conflict', onClick: () => { state.showConflicts = !state.showConflicts; render(); } },
              `时间冲突 ${grid.conflicts.length} 处 ${state.showConflicts ? '▲' : '▼'}`)
            : h('span', { class: 'seu-curr-pill' }, '无时间冲突')
        ),
        h('div', { class: 'seu-curr-legend' }, buildLegendNodes('seu-curr-swatch'))
      );

      conflictBox.style.display = grid.conflicts.length && state.showConflicts ? 'block' : 'none';
      if (conflictBox.style.display === 'block') {
        conflictBox.innerHTML = '';
        conflictBox.append(h('strong', null, `检测到 ${grid.conflicts.length} 处同周次冲突：`), h('ul', null, grid.conflicts.map(c => h('li', null, formatConflictLine(tt, c)))));
      }

      // Decorate Vue-rendered cells after DOM patch without altering Vue's template.
      vue.$nextTick(() => {
        const lookup = new Map();
        for (const r of vueRows) for (const td of r.list) if (td.type === 'itemTd' && td.arr.length) lookup.set(`${td.SKXQ}:${td.KSJC}:${td.JSJC}`, td);
        document.querySelectorAll('.curriculum-table td.itemTd').forEach(tdEl => {
          tdEl.classList.remove('seu-curr-conflict-cell');
          tdEl.querySelectorAll('.seu-curr-badge').forEach(b => b.remove());
          const meta = lookup.get(`${tdEl.dataset.skxq}:${tdEl.dataset.ksjc}:${tdEl.dataset.jsjc}`);
          if (!meta) return;
          if (meta.hasConflict) {
            tdEl.classList.add('seu-curr-conflict-cell');
            tdEl.insertBefore(h('div', { class: 'seu-curr-badge seu-curr-badge-conflict' }, '时间冲突'), tdEl.firstChild);
          }
          tdEl.querySelectorAll('.sjp-item').forEach((itemEl, idx) => {
            itemEl.classList.remove('seu-curr-pending', 'seu-curr-selected', 'seu-curr-conflict-item');
            itemEl.style.background = itemEl.style.borderColor = '';
            const slot = meta.arr[idx];
            if (!slot) return;
            const isPending = slot.source === 'pending', isConflict = grid.conflictSlotIds.has(slot._uid);
            itemEl.classList.add(isPending ? 'seu-curr-pending' : 'seu-curr-selected');
            if (isConflict) itemEl.classList.add('seu-curr-conflict-item');
            else if (isPending) {
              const p = tt.coursePalette(slot.teachingClassID || slot.KCH);
              itemEl.style.background = p.bg;
              itemEl.style.borderColor = p.border;
            }
            if (itemEl.firstElementChild && (isPending || isConflict)) {
              const st = isPending && labels[slot.status] ? `·${labels[slot.status]}` : '';
              itemEl.firstElementChild.insertBefore(
                h('span', { class: `seu-curr-badge ${isPending ? 'seu-curr-badge-pending' : 'seu-curr-badge-selected'}` }, isPending ? `待选${st}` : '已选'),
                itemEl.firstElementChild.firstChild
              );
            }
          });
        });
      });
    }

    render();
    window.addEventListener('storage', e => { if (e.key === 'july' || e.key === null) render(); });
  }
