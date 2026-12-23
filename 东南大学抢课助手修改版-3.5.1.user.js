// ==UserScript==
// @name        东南大学选课助手
// @namespace   http://tampermonkey.net/
// @version     3.5.1
// @description 批量添加课程，按间隔提交，跟踪队列最终结果，支持待选课表预览与官网课表联动
// @author      july, nada
// @license     MIT
// @match       https://newxk.urp.seu.edu.cn/xsxk/elective/grablessons*
// @match       https://newxk.urp.seu.edu.cn/xsxk/web/curriculum*
// @run-at      document-idle
// @grant       none
// ==/UserScript==

(async function () {
  'use strict';
  // Pure timetable extraction, conflict detection, and grid builder (no DOM dependency).
function createTimetableCore() {
  const WEEK_DAYS = [
    { code: 1, name: '星期一' }, { code: 2, name: '星期二' }, { code: 3, name: '星期三' },
    { code: 4, name: '星期四' }, { code: 5, name: '星期五' }, { code: 6, name: '星期六' },
    { code: 7, name: '星期日' },
  ];
  const DAY_MAP = { 一: 1, 二: 2, 三: 3, 四: 4, 五: 5, 六: 6, 日: 7, 天: 7, 1: 1, 2: 2, 3: 3, 4: 4, 5: 5, 6: 6, 7: 7 };
  // 8-color rainbow palette for pending courses; avoids red/pink to prevent confusion with conflict borders.
  const PALETTES = [
    { bg: '#eff6ff', border: '#3b82f6' }, { bg: '#f0fdf4', border: '#22c55e' },
    { bg: '#fefce8', border: '#eab308' }, { bg: '#f5f3ff', border: '#8b5cf6' },
    { bg: '#ecfeff', border: '#06b6d4' }, { bg: '#fff7ed', border: '#f97316' },
    { bg: '#f0fdfa', border: '#14b8a6' }, { bg: '#eef2ff', border: '#6366f1' },
  ];

  const dayName = day => WEEK_DAYS.find(d => d.code === Number(day))?.name || `星期${day}`;
  const formatCredit = value => {
    const n = Number(value);
    return Number.isFinite(n) ? (Number.isInteger(n) ? String(n) : String(Math.round(n * 100) / 100)) : '0';
  };

  // Deterministic course color by teachingClassID / course code.
  function coursePalette(id) {
    let hash = 0;
    const str = String(id || '');
    for (let i = 0; i < str.length; i++) hash = ((hash << 5) - hash + str.charCodeAt(i)) | 0;
    return PALETTES[Math.abs(hash) % PALETTES.length];
  }

  // Convert week spec text (e.g. "1-8周(单)", "1-4,6-8周", "11周") into a '0'/'1' bitmap.
  function parseWeekSpec(spec) {
    const text = String(spec || '').trim();
    if (!text) return '';
    const weeks = [];
    const regex = /(\d+)(?:\s*[-~至]\s*(\d+))?\s*周?(?:\s*[（(]?(单|双)[）)]?)?/g;
    for (let m; (m = regex.exec(text)) !== null;) {
      const start = Number(m[1]), end = m[2] ? Number(m[2]) : start, parity = m[3] || '';
      if (!Number.isFinite(start) || !Number.isFinite(end) || start < 1 || end < start || end > 30) continue;
      for (let w = start; w <= end; w++) {
        if ((parity === '单' && w % 2 === 0) || (parity === '双' && w % 2 !== 0)) continue;
        weeks.push(w);
      }
    }
    if (!weeks.length) return '';
    const bits = Array(Math.max(16, ...weeks)).fill('0');
    for (const w of weeks) bits[w - 1] = '1';
    return bits.join('');
  }

  // Fallback parser for YPSJDD text when structured SKSJ is absent.
  function parseYpsjdd(text, meta = {}) {
    const raw = String(text || '').trim();
    if (!raw) return [];
    const segments = [];
    let weekPrefix = [];
    for (const part of raw.split(/[;；\n,，]+/).map(s => s.trim()).filter(Boolean)) {
      if (/(?:星期|周)[一二三四五六日天1-7]/.test(part) && /第?\s*\d+(?:\s*[-~至]\s*\d+)?\s*节/.test(part)) {
        segments.push(weekPrefix.length ? `${weekPrefix.join(',')},${part}` : part);
        weekPrefix = [];
      } else if (/^\d+(?:\s*[-~至]\s*\d+)?\s*周?(?:\s*[（(]?(?:单|双)[）)]?)?$/.test(part)) {
        weekPrefix.push(part);
      } else {
        weekPrefix = [];
      }
    }
    const slots = [];
    for (const seg of segments) {
      const dayMatch = seg.match(/(?:星期|周)([一二三四五六日天1-7])/);
      const periodMatch = seg.match(/第?\s*(\d+)(?:\s*[-~至]\s*(\d+))?\s*节/);
      if (!dayMatch || !periodMatch) continue;
      const skxq = DAY_MAP[dayMatch[1]], ksjc = Number(periodMatch[1]), jsjc = periodMatch[2] ? Number(periodMatch[2]) : ksjc;
      if (!skxq || !Number.isFinite(ksjc) || !Number.isFinite(jsjc) || ksjc < 1 || jsjc < ksjc) continue;
      const weekPart = seg.slice(0, dayMatch.index).trim();
      slots.push({
        teachingClassID: String(meta.teachingClassID || meta.classID || ''),
        KCH: String(meta.KCH || meta.courseCode || ''), KCM: String(meta.KCM || meta.courseName || ''),
        KXH: String(meta.KXH || meta.classSeq || ''), SKJS: String(meta.SKJS || meta.teacherName || ''),
        SKDD: seg.slice(periodMatch.index + periodMatch[0].length).trim(),
        SKXQ: skxq, KSJC: ksjc, JSJC: jsjc, SKZC: parseWeekSpec(weekPart), SKZCMC: weekPart,
        XQ: String(meta.XQ || meta.campusName || ''), sportName: String(meta.sportName || ''),
      });
    }
    return slots;
  }

  // Keep only non-sensitive display/scheduling fields from SKSJ records.
  function sanitizeSchedule(rawList, meta = {}) {
    if (!Array.isArray(rawList)) return [];
    const out = [];
    for (const item of rawList) {
      if (!item || typeof item !== 'object') continue;
      const skxq = Number(item.SKXQ), ksjc = Number(item.KSJC), jsjc = Number(item.JSJC);
      if (!Number.isFinite(skxq) || skxq < 1 || skxq > 7 || !Number.isFinite(ksjc) || !Number.isFinite(jsjc) || ksjc < 1 || jsjc < ksjc) continue;
      const skzcmc = String(item.SKZCMC ?? '').trim();
      const rawZc = String(item.SKZC ?? '').trim();
      out.push({
        teachingClassID: String(item.teachingClassID || meta.teachingClassID || meta.classID || ''),
        KCH: String(item.KCH || meta.KCH || meta.courseCode || ''), KCM: String(item.KCM || meta.KCM || meta.courseName || ''),
        KXH: String(item.KXH || meta.KXH || meta.classSeq || ''), SKJS: String(item.SKJS || meta.SKJS || meta.teacherName || ''),
        SKDD: String(item.SKDD || ''), SKXQ: skxq, KSJC: ksjc, JSJC: jsjc,
        SKZC: /^[01]+$/.test(rawZc) ? rawZc : parseWeekSpec(skzcmc), SKZCMC: skzcmc,
        XQ: String(item.XQ || meta.XQ || meta.campusName || ''), sportName: String(item.sportName || meta.sportName || ''),
      });
    }
    return out;
  }

  // Extract schedule from teacher.SKSJ first, falling back to YPSJDD text.
  function normalizeSchedule(teacher, course = {}) {
    const meta = {
      teachingClassID: teacher.JXBID ?? course.JXBID ?? '', KCH: course.KCH ?? teacher.KCH ?? '',
      KCM: course.KCM || teacher.KCM || '', KXH: teacher.KXH ?? course.KXH ?? '',
      SKJS: teacher.SKJS ?? course.SKJS ?? '', XQ: teacher.XQ || course.XQ || '',
      sportName: teacher.sportName || course.sportName || '',
    };
    const fromSksj = sanitizeSchedule(teacher.SKSJ, meta);
    return fromSksj.length ? fromSksj : parseYpsjdd(teacher.YPSJDD || course.YPSJDD || '', meta);
  }

  // Bitwise week overlap check; assumes possible overlap if either bitmap is absent.
  function weeksOverlap(zc1, zc2) {
    const a = String(zc1 || '').trim(), b = String(zc2 || '').trim();
    if (!/^[01]+$/.test(a) || !/^[01]+$/.test(b)) return true;
    for (let i = 0, len = Math.min(a.length, b.length); i < len; i++) {
      if (a[i] === '1' && b[i] === '1') return true;
    }
    return false;
  }

  // Format overlapping week indices as compact ranges (e.g. "第1-8周").
  function overlapWeeksDesc(zc1, zc2) {
    const a = String(zc1 || '').trim(), b = String(zc2 || '').trim();
    if (!/^[01]+$/.test(a) || !/^[01]+$/.test(b)) return '';
    const weeks = [];
    for (let i = 0, len = Math.min(a.length, b.length); i < len; i++) {
      if (a[i] === '1' && b[i] === '1') weeks.push(i + 1);
    }
    if (!weeks.length) return '';
    const ranges = [];
    let start = weeks[0], prev = weeks[0];
    for (let i = 1; i < weeks.length; i++) {
      if (weeks[i] === prev + 1) prev = weeks[i];
      else { ranges.push(start === prev ? `${start}` : `${start}-${prev}`); start = prev = weeks[i]; }
    }
    ranges.push(start === prev ? `${start}` : `${start}-${prev}`);
    return `第${ranges.join(',')}周`;
  }

  function matchesWeek(slot, week) {
    const w = Number(week);
    if (!Number.isFinite(w) || w <= 0) return true;
    const zc = String(slot?.SKZC || '').trim();
    return !/^[01]+$/.test(zc) || (w <= zc.length && zc[w - 1] === '1');
  }

  // Detect pairwise same-day, overlapping-period, overlapping-week conflicts.
  function detectConflicts(slots) {
    const conflicts = [], conflictSlotIds = new Set();
    for (let i = 0; i < slots.length; i++) {
      const a = slots[i];
      for (let j = i + 1; j < slots.length; j++) {
        const b = slots[j];
        if (a.teachingClassID && b.teachingClassID && String(a.teachingClassID) === String(b.teachingClassID)) continue;
        if (Number(a.SKXQ) !== Number(b.SKXQ) || Number(a.KSJC) > Number(b.JSJC) || Number(a.JSJC) < Number(b.KSJC)) continue;
        if (!weeksOverlap(a.SKZC, b.SKZC)) continue;
        if (a._uid != null) conflictSlotIds.add(a._uid);
        if (b._uid != null) conflictSlotIds.add(b._uid);
        conflicts.push({
          a, b, day: Number(a.SKXQ),
          overlapStart: Math.max(Number(a.KSJC), Number(b.KSJC)),
          overlapEnd: Math.min(Number(a.JSJC), Number(b.JSJC)),
          weeksDesc: overlapWeeksDesc(a.SKZC, b.SKZC),
          kind: a.source === b.source ? `${a.source}-${b.source}` : 'pending-selected',
        });
      }
    }
    return { conflicts, conflictSlotIds };
  }

  // Build a period x day grid with numeric sorting and transitive interval merging.
  function buildTimetableGrid(rawSlots, { week = 0, periods = 13 } = {}) {
    const filtered = (rawSlots || [])
      .filter(s => matchesWeek(s, week))
      .map((s, i) => ({ ...s, SKXQ: Number(s.SKXQ), KSJC: Number(s.KSJC), JSJC: Number(s.JSJC), _uid: s._uid ?? `slot-${i}` }))
      .filter(s => s.SKXQ >= 1 && s.SKXQ <= 7 && s.KSJC >= 1 && s.JSJC >= s.KSJC);
    const { conflicts, conflictSlotIds } = detectConflicts(filtered);
    const maxPeriod = filtered.reduce((m, s) => Math.max(m, s.JSJC), periods);

    const byDay = new Map(WEEK_DAYS.map(d => [d.code, []]));
    for (const slot of [...filtered].sort((a, b) => a.SKXQ - b.SKXQ || a.KSJC - b.KSJC || a.JSJC - b.JSJC)) {
      const list = byDay.get(slot.SKXQ), last = list[list.length - 1];
      if (last && slot.KSJC <= last.JSJC) { last.JSJC = Math.max(last.JSJC, slot.JSJC); last.items.push(slot); }
      else list.push({ SKXQ: slot.SKXQ, KSJC: slot.KSJC, JSJC: slot.JSJC, items: [slot] });
    }
    for (const list of byDay.values()) {
      for (const c of list) {
        c.rowSpan = c.JSJC - c.KSJC + 1;
        c.hasConflict = c.items.some(item => conflictSlotIds.has(item._uid));
      }
    }

    const rows = [];
    for (let p = 1; p <= maxPeriod; p++) {
      const cells = [];
      for (let d = 1; d <= 7; d++) {
        const list = byDay.get(d);
        const starting = list.find(c => c.KSJC === p);
        if (starting) cells.push(starting);
        else if (!list.some(c => p > c.KSJC && p <= c.JSJC)) cells.push({ SKXQ: d, KSJC: p, JSJC: p, rowSpan: 1, items: [], hasConflict: false });
      }
      rows.push({ period: p, cells });
    }
    return { rows, periods: maxPeriod, conflicts, conflictSlotIds };
  }

  // Flatten official /elective/select response rows (nested tcList or direct teaching classes).
  function extractSelectedEntries(rows) {
    const seen = new Set(), entries = [];
    const walk = (list, parent = {}) => {
      if (!Array.isArray(list)) return;
      for (const item of list) {
        if (!item || typeof item !== 'object') continue;
        if (Array.isArray(item.tcList) && item.tcList.length) { walk(item.tcList, item); continue; }
        const id = String(item.JXBID ?? item.teachingClassID ?? '');
        if (id && seen.has(id)) continue;
        if (id) seen.add(id);
        entries.push({
          id, KCH: String(parent.KCH ?? item.KCH ?? ''), KCM: String(parent.KCM || item.KCM || ''),
          KXH: String(item.KXH ?? parent.KXH ?? ''), SKJS: String(item.SKJS || parent.SKJS || ''),
          XF: parent.XF ?? item.XF ?? '', XS: parent.XS ?? item.XS ?? parent.hours ?? '',
          XQ: item.XQ || parent.XQ || '', XKSM: item.XKSM || '', location: item.YPSJDD || '',
          schedule: normalizeSchedule(item, parent),
        });
      }
    };
    walk(rows);
    return entries;
  }

  // Merge pending enrollDict courses and optional official selected rows into unified timetable data.
  function collectCourseTimetable(enrollDict, batch, selectedRows = []) {
    const slots = [], unarranged = [], selectedIds = new Set();
    let uid = 0, maxWeek = 16, selectedCredits = 0, pendingCount = 0, pendingCredits = 0;
    const trackWeek = zc => {
      if (/^[01]+$/.test(String(zc || ''))) maxWeek = Math.max(maxWeek, String(zc).lastIndexOf('1') + 1);
    };

    const selectedEntries = extractSelectedEntries(selectedRows);
    for (const entry of selectedEntries) {
      if (entry.id) selectedIds.add(entry.id);
      if (Number.isFinite(Number(entry.XF))) selectedCredits += Number(entry.XF);
      if (entry.schedule.length) {
        for (const s of entry.schedule) { trackWeek(s.SKZC); slots.push({ ...s, credit: entry.XF, source: 'selected', _uid: `sel-${uid++}` }); }
      } else {
        unarranged.push({ ...entry, source: 'selected' });
      }
    }

    for (const [enrollKey, course] of Object.entries(enrollDict || {})) {
      if (!course || typeof course !== 'object') continue;
      if (batch && String(course.courseBatch || '') !== String(batch)) continue;
      const cid = String(course.classID || '');
      if (cid && selectedIds.has(cid)) continue;
      pendingCount++;
      if (Number.isFinite(Number(course.credit))) pendingCredits += Number(course.credit);
      const schedule = Array.isArray(course.schedule) && course.schedule.length
        ? sanitizeSchedule(course.schedule, course)
        : parseYpsjdd(course.location || '', course);
      if (schedule.length) {
        for (const s of schedule) {
          trackWeek(s.SKZC);
          slots.push({ ...s, credit: course.credit || '', source: 'pending', status: course.status || 'ready', enrollKey, _uid: `pen-${uid++}` });
        }
      } else {
        unarranged.push({
          id: cid, KCH: course.courseCode || enrollKey, KCM: course.courseName || enrollKey,
          KXH: course.classSeq || '', SKJS: course.teacherName || '', XF: course.credit || '',
          XS: course.hours || '', XQ: course.campusName || '', XKSM: '待选队列',
          location: course.location || '', source: 'pending', status: course.status || 'ready', enrollKey,
        });
      }
    }

    const { conflicts, conflictSlotIds } = detectConflicts(slots);
    return {
      slots, unarranged, conflicts, conflictSlotIds, maxWeek,
      stats: { pendingCount, pendingCredits, selectedCount: selectedEntries.length, selectedCredits },
    };
  }

  return {
    WEEK_DAYS, dayName, formatCredit, coursePalette,
    parseWeekSpec, parseYpsjdd, sanitizeSchedule, normalizeSchedule,
    weeksOverlap, overlapWeeksDesc, matchesWeek, detectConflicts,
    buildTimetableGrid, extractSelectedEntries, collectCourseTimetable,
  };
}

  // Pure protocol/state logic. The userscript build embeds this factory unchanged.
function createSeuCore() {
  const timetable = typeof createTimetableCore === 'function' ? createTimetableCore() : require('./timetable-core.js');
  const codeOf = value => String(value ?? '');
  const terminal = state => ['success', 'failed', 'cancelled'].includes(state);
  const keyOf = course => `${course.courseBatch}:${course.classID}`;
  const pending = state => ['submitting', 'queued', 'unknown'].includes(state);

  function groupSize(value) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? Math.max(1, Math.min(Number.MAX_SAFE_INTEGER, Math.trunc(parsed))) : 3;
  }

  function intervalMs(value, grouped = false) {
    const parsed = Number(value);
    const minimum = grouped ? 1000 : 1;
    return Number.isFinite(parsed) ? Math.max(minimum, Math.min(60000, Math.trunc(parsed))) : 1000;
  }

  function parseCodes(value) {
    return [...new Set(String(value || '').toUpperCase().split(/[\s,，;；]+/).filter(Boolean))];
  }

  function findCourse(code, rows, type, batch) {
    for (const course of rows || []) {
      const classes = Array.isArray(course.tcList) ? course.tcList : [course];
      for (const teacher of classes) {
        if (`${course.KCH ?? teacher.KCH}${teacher.KXH ?? ''}`.toUpperCase() !== code) continue;
        if (!teacher.JXBID || !teacher.secretVal) return null;
        return {
          courseBatch: String(batch), classID: String(teacher.JXBID), courseType: type,
          secretVal: teacher.secretVal, courseName: course.KCM || teacher.KCM || code,
          courseCode: String(course.KCH ?? teacher.KCH ?? ''), classSeq: String(teacher.KXH ?? ''),
          teacherName: teacher.SKJS || '', department: teacher.KKDW || course.KKDW || '',
          location: teacher.YPSJDD || '', selectedCount: teacher.YXRS ?? teacher.numberOfSelected ?? '',
          totalCapacity: teacher.KRL ?? teacher.classCapacity ?? '',
          courseNature: teacher.KCXZ || course.KCXZ || '', courseCategory: teacher.KCLB || course.KCLB || '',
          credit: course.XF ?? teacher.XF ?? '', hours: course.XS ?? teacher.XS ?? course.hours ?? '',
          campusName: teacher.XQ || course.XQ || '', sportName: teacher.sportName || course.sportName || '',
          schedule: timetable.normalizeSchedule(teacher, course),
          status: 'ready', message: '',
        };
      }
    }
    return null;
  }

  function containsClass(rows, classID) {
    if (!Array.isArray(rows)) throw new Error('已选课程响应结构变化，请在官网核实结果');
    return rows.some(row => String(row.JXBID ?? '') === String(classID) ||
      (Array.isArray(row.tcList) && containsClass(row.tcList, classID)));
  }

  class Ledger {
    constructor(onChange = () => {}) { this.records = new Map(); this.onChange = onChange; }
    start(course) {
      const key = keyOf(course);
      const old = this.records.get(key);
      if (old && pending(old.state)) return null;
      const record = { course, state: 'submitting', message: '正在提交', listeners: new Set() };
      this.records.set(key, record);
      this.change(record, 'submitting', record.message);
      return record;
    }
    restore(course) {
      const record = { course, state: 'unknown', message: '上次提交结果待核实', listeners: new Set() };
      this.records.set(keyOf(course), record);
      return record;
    }
    change(record, state, message) {
      // A WebSocket result can arrive before the HTTP acknowledgement.
      if (terminal(record.state)) return;
      record.state = state;
      record.message = message || '';
      this.onChange(record);
      for (const fn of record.listeners) fn();
    }
    receive(packet, batch) {
      if (!packet || packet.code == null || packet.data === 'heart' || codeOf(packet.data?.operationType) !== '1') return false;
      const data = packet.data;
      if (data.batchId != null && String(data.batchId) !== String(batch)) return false;
      const record = this.records.get(`${batch}:${data.clazzId}`);
      if (!record || !pending(record.state)) return false;
      this.change(record, codeOf(packet.code) === '200' ? 'success' : 'failed', packet.msg || '服务器返回选课处理结果');
      return true;
    }
    wait(record, timeoutMs, signal) {
      if (terminal(record.state) || signal?.aborted) return Promise.resolve(record.state);
      return new Promise(resolve => {
        const done = () => {
          clearTimeout(timer);
          record.listeners.delete(check);
          signal?.removeEventListener('abort', done);
          resolve(record.state);
        };
        const check = () => { if (terminal(record.state)) done(); };
        const timer = setTimeout(done, timeoutMs);
        record.listeners.add(check);
        signal?.addEventListener('abort', done, { once: true });
        if (signal?.aborted) done();
      });
    }
  }

  async function attempt({ course, ledger, submit, confirm, verify, signal, timeoutMs = 20000, onResponse = () => {} }) {
    if (signal?.aborted) return 'cancelled';
    const record = ledger.start(course);
    if (!record) return 'unknown'; // Never replay an unresolved submission.
    try {
      try {
        let response = await submit({ clazzType: course.courseType, clazzId: course.classID, secretVal: course.secretVal });
        if (terminal(record.state)) return record.state;
        if (codeOf(response?.code) === '301') {
          const confirmed = signal?.aborted ? false : await untilStopped(confirm(response.msg || '此课程需要再次确认'), signal);
          if (!confirmed) {
            ledger.change(record, 'cancelled', '已取消二次确认');
            return record.state;
          }
          if (signal?.aborted) {
            ledger.change(record, 'cancelled', '已停止');
            return record.state;
          }
          response = await submit({ clazzType: course.courseType, clazzId: course.classID, secretVal: course.secretVal, isConfirm: 1 });
        }
        if (terminal(record.state)) return record.state;
        if (codeOf(response?.code) !== '200') {
          ledger.change(record, 'failed', response?.msg || '服务器拒绝提交');
          return record.state;
        }
        ledger.change(record, 'queued', '已入队，等待最终结果');
      } finally { onResponse(); }
      await ledger.wait(record, timeoutMs, signal);
      if (terminal(record.state)) return record.state;
      if (!signal?.aborted && await verify(course)) {
        ledger.change(record, 'success', '已在官方已选课程记录中确认');
        return record.state;
      }
      ledger.change(record, 'unknown', '结果待核实：停止重复提交，请查看官网已选课程');
    } catch (error) {
      // Timeout/abort/invalid JSON after POST does not prove that the server rejected it.
      if (!terminal(record.state)) ledger.change(record, error?.definitive ? 'failed' : 'unknown', error?.message || '网络中断，提交结果待核实');
    }
    return record.state;
  }

  function dispatch(options) {
    let responded;
    const response = new Promise(resolve => { responded = resolve; });
    const result = attempt({ ...options, onResponse: responded });
    // Early cancellation or an already-pending record may return before submitting.
    result.then(responded, responded);
    return { response, result };
  }

  function delay(ms, signal) {
    if (signal?.aborted) return Promise.resolve();
    return new Promise(resolve => {
      const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
      const timer = setTimeout(finish, Math.max(0, ms));
      signal?.addEventListener('abort', finish, { once: true });
      if (signal?.aborted) finish();
    });
  }

  function untilStopped(promise, signal) {
    if (signal?.aborted) return Promise.resolve(false);
    return new Promise((resolve, reject) => {
      const stop = () => { cleanup(); resolve(false); };
      const cleanup = () => signal?.removeEventListener('abort', stop);
      signal?.addEventListener('abort', stop, { once: true });
      Promise.resolve(promise).then(value => { cleanup(); resolve(value); }, error => { cleanup(); reject(error); });
      if (signal?.aborted) stop();
    });
  }

  async function run({ getCourses, send, mode, interval, signal, sleep = delay, waitForPending }) {
    const active = new Map();
    let rounds = 0;
    let failed = false, failure;
    const width = mode.isGrouped ? groupSize(mode.groupSize) : 1;
    const pauseMs = intervalMs(interval, mode.isGrouped);
    const limit = mode.isCyclic ? (mode.cycleCount > 0 ? mode.cycleCount : Infinity) : 1;
    try {
      while (!signal.aborted && !failed && rounds < limit) {
        const courses = getCourses().filter(c => !pending(c.status) && !['cancelled', 'success'].includes(c.status));
        if (!courses.length) {
          if (waitForPending && await waitForPending()) continue;
          break;
        }
        rounds++;
        for (let i = 0; i < courses.length && !signal.aborted && !failed; i += width) {
          const batch = [];
          for (const course of courses.slice(i, i + width)) {
            if (signal.aborted || failed) break;
            const key = keyOf(course);
            if (active.has(key)) continue;
            // Observe async failures immediately, even while the scheduler sleeps.
            const task = Promise.resolve().then(() => signal.aborted || failed ? undefined : send(course))
              .catch(error => { if (!failed) failure = error; failed = true; })
              .finally(() => active.delete(key));
            active.set(key, task);
            batch.push(task);
          }
          if (!mode.isAsync) await Promise.all(batch);
          if (!signal.aborted && !failed) await sleep(pauseMs, signal);
        }
        // Finish HTTP exchanges before the next cycle; queue results are tracked separately.
        await Promise.all(active.values());
      }
    } finally {
      await Promise.allSettled(active.values());
    }
    if (failed) throw failure;
  }

  function serializable(enrollDict, settings, meta = {}) {
    const cleanSettings = JSON.parse(JSON.stringify(settings));
    delete cleanSettings.token;
    const cleanCourses = {};
    for (const [key, course] of Object.entries(enrollDict)) {
      const clean = { ...course };
      delete clean.secretVal;
      delete clean.token;
      if (clean.schedule !== undefined) clean.schedule = timetable.sanitizeSchedule(clean.schedule, clean);
      clean.status = pending(clean.status) ? 'unknown' : 'ready';
      clean.message = ''; // Do not persist server messages.
      cleanCourses[key] = clean;
    }
    const out = { version: 350, enrollDict: cleanCourses, settings: cleanSettings };
    if (meta.currentBatch) out.currentBatch = String(meta.currentBatch);
    if (meta.batchName) out.batchName = String(meta.batchName);
    return out;
  }

  return { timetable, codeOf, pending, keyOf, groupSize, intervalMs, parseCodes, findCourse, containsClass, Ledger, attempt, dispatch, delay, run, serializable };
}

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

  if (location.pathname.includes('/xsxk/web/curriculum')) {
    await runCurriculumPage(createTimetableCore());
    return;
  }
  const core = createSeuCore();
  const started = Date.now();
  while (!(window.grablessonsVue?.lcParam?.currentBatch?.code && window.axios && document.getElementById('xsxkapp'))) {
    if (Date.now() - started > 30000) { console.warn('[东大选课助手] 页面未就绪，请进入课程列表后刷新'); return; }
    await core.delay(200);
  }
  if (document.getElementById('seu-helper-root')) return;
  const grablessonsVue = window.grablessonsVue;
  const tip = options => grablessonsVue.$message(options);
  const version = [3,5,1];
  let isRunning = false, shouldStop = false;
  let enrollDict = {};
  const defaultSettings = {
    savedCourseCodes: '',
    mode: {isAsync: false, isCyclic: true, isGrouped: false, groupSize: 3, cycleCount: -1, enableSearch: true},
    interval: {sync: {single: 300, group: 1000}, async: {single: 350, group: 1000}},
    search: {pageSize: 20, pageDelay: 500}, announcement: {hasRead: false}
  };
  let settings = JSON.parse(JSON.stringify(defaultSettings));
  const Components = {};
  const app = document.createElement('div');
  app.id = 'seu-helper-root';
  document.body.appendChild(app);
  // 组件生成
  ((self) => {
    // 生成组件
    self.mount = () => {
      self.createTag();
      self.createPanel();
      self.createMask();
      self.addEnrollButton();
    };

    // 生成节点
    self.createNode = ({ tagName, text, HTML, obj, ev, children }) => {
      let node = document.createElement(tagName);
      if (obj) {
        for (let key of Object.keys(obj)) {
          node.setAttribute(key, obj[key]);
        }
      }
      if (text) {
        node.textContent = String(text);
      }
      if (HTML) {
        node.innerHTML = HTML;
      }
      if (ev) {
        for (let key of Object.keys(ev)) {
          node.addEventListener(key, ev[key]);
        }
      }
      if (children) {
        children.map((x) => node.appendChild(x));
      }
      return node;
    };

    // 生成打开和关闭面板的按钮
    self.createTag = () => {
      let node = self.createNode({
        tagName: "div",
        obj: {
          class: "slideMenu",
          style: `
              position: fixed;
              top: 250px;
              left:30px;width:
              40px;z-index: 1314;
          `,
        },
        children: [
          self.createNode({
            tagName: "div",
            obj: {
              class: "centre-btn item el-icon-date",
              style: `background-color: #2b2b2b`,
            },
            ev: {
              mousedown: (e) => {
                methods.drag(e, node);
              },
            },
          }),
        ],
      });
      app.appendChild(node);
    };

    // 生成面板
    self.createPanel = () => {
      app.appendChild(
        self.createNode({
          tagName: "div",
          obj: {
            id: "seu-panel",
            style: `
              position: fixed;
              right: 0;
              top:0 ;
              z-index: 520;
              width: 350px;
              height: 100%;
              background-color: rgba(61,72,105,0.8);
              display: block;
            `,
          },
          children: [
            self.createNode({ tagName: "hr" }),
            self.createNode({
              tagName: "h1",
              text: "东大抢课脚本",
              obj: {
                style: "color: #c7e6e6; text-align: center",
              },
            }),
            self.createNode({ tagName: "hr" }),
            self.createNode({
              tagName: "input",
              obj: {
                id: "seu-input-box",
                class: "el-input__inner",
                style: `
                  width: 96%;
                  margin-left: 2%;
                  height: 30px
                `,
                placeholder: "输入课程代码(不区分大小写)，按回车确定",
              },
              ev: {
                keydown: methods.enter,
              },
            }),
            self.createNode({
              tagName: "div",
              obj: {
                id: "seu-list-wrap",
                style: `
                  overflow: auto;
                  margin: 10px;
                  border:1px solid white;
                  height: calc(100% - 235px);
                `,
              },
            }),
            self.createNode({
              tagName: "div",
              obj: {
                id: "seu-panel-actions",
                style: "position: absolute; left: 10px; right: 10px; bottom: 34px; display: flex; flex-direction: column; gap: 8px;",
              },
              children: [
                self.createNode({
                  tagName: "div",
                  obj: { style: "display: flex; justify-content: space-around; gap: 10px;" },
                  children: [
                    self.createNode({
                      tagName: "button",
                      obj: {
                        id: "seu-enroll-button",
                        type: "button",
                        class: "el-button el-button--primary el-button--small is-round",
                        style: "flex: 1; margin: 0;",
                      },
                      text: "一键抢课",
                      ev: {
                        click: async () => {
                          if (shouldStop) {
                            tip({ type: "error", message: "请稍候，正在终止上一个抢课进程", duration: 1000 });
                            return;
                          }
                          if (isRunning) return;
                          isRunning = true;
                          methods.updateUIState();
                          methods.enroll();
                        },
                      },
                    }),
                    self.createNode({
                      tagName: "button",
                      obj: {
                        id: "seu-settings-stop-button",
                        type: "button",
                        class: `el-button el-button--${isRunning ? "danger" : "info"} el-button--small is-round`,
                        style: "flex: 1; margin: 0;",
                      },
                      text: isRunning ? "停止抢课" : "扩展设置",
                      ev: {
                        click: async () => {
                          if (isRunning) {
                            await methods.stopEnrolling();
                          } else {
                            document.getElementById("seu-mask").style.display = "block";
                            self.updatePopup(settings.mode.enableSearch, settings);
                          }
                        },
                      },
                    }),
                  ],
                }),
                // Same width/height as the two action buttons above, centered underneath.
                self.createNode({
                  tagName: "div",
                  obj: { style: "display: flex; justify-content: center;" },
                  children: [
                    self.createNode({
                      tagName: "button",
                      obj: {
                        id: "seu-timetable-button",
                        type: "button",
                        class: "el-button el-button--success el-button--small is-round",
                        style: "width: calc(50% - 5px); margin: 0;",
                      },
                      text: "预览课表",
                      ev: { click: () => self.openTimetableModal?.() },
                    }),
                  ],
                }),
              ],
            }),
            self.createNode({
              tagName: "div",
              obj: {
                style: `
                      margin: 20px;
                      position: absolute;
                      right:2%;
                      bottom:1%;
                      color: white;
                      float: right
                  `,
              },
              text: "ver" + version.join("."),
            }),
          ],
        })
      );
      self.reloadList();
    };

    // 生成抢课表格
    self.reloadList = () => {
      let list_wrap = document.querySelector("#seu-panel #seu-list-wrap");
      list_wrap.innerHTML = "";
      if (JSON.stringify(enrollDict) === "{}") {
        list_wrap.innerHTML =
          "<h3 style='text-align: center;color:lightblue;margin-top: 50%'>还未选择课程</h3>";
      } else {
        list_wrap.appendChild(
          self.createNode({
            tagName: "table",
            obj: {
              width: "100%",
              border: "1",
              style: `
                background-color: rgba(0,0,0,0);
                color: lightblue
            `,
            },
            children: [
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `
                    height: 30px;
                    background-color: #255e95
                `,
                },
                HTML: `
                <th style="text-align:center;width: 55%">课程</th>
                <th style="text-align:center;width: 15%">教师</th>
                <th style="text-align:center;width: 30%">操作</th>
              `,
              }),
              ...Object.keys(enrollDict)
                .filter(
                  (key) =>
                    enrollDict[key].courseBatch ===
                    grablessonsVue.lcParam.currentBatch.code
                )
                .map((key) => {
                  return self.createNode({
                    tagName: "tr",
                    obj: {
                      style: `height: 30px`,
                    },
                    children: [
                      self.createNode({
                        tagName: "td",
                        obj: {
                          style: `text-align: center`,
                        },
                        text: methods.displayCourse(enrollDict[key]),
                      }),
                      self.createNode({
                        tagName: "td",
                        obj: {
                          style: `text-align: center`,
                        },
                        text: enrollDict[key].teacherName,
                      }),
                      self.createNode({
                        tagName: "td",
                        obj: {
                          style: `text-align: center`,
                        },
                        children: [
                          self.createNode({
                            tagName: "button",
                            text: "删除",
                            obj: {
                              class: "delete-button",
                              style: `
                                color: red;
                                background: transparent;
                                border: 1px solid red;
                                border-radius: 6px;
                                text-align: center;
                                cursor: pointer;
                                text-decoration: none;
                                margin-right: 2px
                              `,
                            },
                            ev: {
                              click: () => {
                                const course = enrollDict[key];
                                if (core.pending(course.status)) {
                                  if (!window.confirm('本课程的服务器处理结果尚未确认。删除只移除本地记录，不会取消服务器队列；重新添加后可能再次提交。请先核实官网结果，确认仍要删除本地记录吗？')) return;
                                  ledger.records.delete(core.keyOf(course));
                                }
                                delete enrollDict[key];
                                methods.saveData();
                                tip({
                                  type: "success",
                                  message: `${course.teacherName} 的 ${course.courseName} 已删除`,
                                  duration: 1000,
                                });
                                self.reloadList();
                              },
                            },
                          }),
                          self.createNode({
                            tagName: "button",
                            text: "更多",
                            obj: {
                              style: `
                                color: orange;
                                background: transparent;
                                border: 1px solid orange;
                                border-radius: 6px;
                                text-align: center;
                                cursor: pointer;
                                text-decoration: none;
                                margin-left: 2px
                              `,
                            },
                            ev: {
                              click: () => {
                                document.getElementById("seu-mask").style.display =
                                  "block";
                                self.createPopUp(
                                  "详细信息",
                                  self.showCourseDetails(enrollDict[key]),
                                  null,
                                  40,
                                  50
                                );
                              },
                            },
                          }),
                        ],
                      }),
                    ],
                  });
                }),
            ],
          })
        );
      }
      self.onListUpdated?.();
    };

    // 生成遮罩
    self.createMask = () => {
      let node = self.createNode({
        tagName: "div",
        obj: {
          id: "seu-mask",
          style: `
              position: fixed;
              left: 0;
              top: 0;
              width: 100%;
              height: 100%;
              z-index: 2002;
              background-color: rgba(66, 66, 66, 0.6);
              display: none
          `,
        },
        ev: {
          click: () => {
            node.style.display = "none";
            document.querySelectorAll(".seu-temp").forEach((el) => {
              if (el.parentNode) el.parentNode.removeChild(el);
            });
          },
        },
      });
      app.appendChild(node);
    };

    // 生成弹出窗
    self.createPopUp = (title, node, onConfirm, width, height, onExtend) => {
      const popupNode = self.createNode({
        tagName: "div",
        obj: {
          class: "seu-temp",
          style: `
            position: fixed;
            left: ${width ? 50 - 0.5 * width : 30}%;
            top: ${height ? 50 - 0.5 * height : 30}%;
            width: ${width || 40}%;
            height: ${height || 40}%;
            z-index: 2021;
            background-color: white;
            border-radius: 30px;
            overflow: auto;
          `,
        },
        children: [
          self.createNode({
            tagName: "h1",
            obj: {
              style: `
                margin: 20px 0;
                width: 100%;
                text-align: center;
              `,
            },
            text: title,
          }),
          node,
          self.createNode({
            tagName: "div",
            obj: {
              style: `
                position: absolute;
                width: 80%;
                left: 10%;
                bottom: 10%;
                display: flex;
                justify-content: space-between;
                align-items: center;
              `,
            },
            children: [
              // 左侧按钮组
              self.createNode({
                tagName: "div",
                obj: {
                  style: "display: flex; gap: 10%;",
                },
                children: [
                  ...(onExtend
                    ? [
                        self.createNode({
                          tagName: "button",
                          obj: {
                            class:
                              "el-button el-button--primary el-button--large is-round",
                          },
                          text: "更多",
                          ev: { click: onExtend },
                        }),
                      ]
                    : []),
                  // 如果存在其他temp类元素,说明当前不是第一层弹窗
                  ...(document.querySelectorAll(".seu-temp").length > 0
                    ? [
                        self.createNode({
                          tagName: "button",
                          obj: {
                            class:
                              "el-button el-button--warning el-button--large is-round",
                          },
                          text: "返回",
                          ev: {
                            click: () => {
                              // 移除当前弹窗
                              if (popupNode.parentNode) {
                                popupNode.parentNode.removeChild(popupNode);
                              }
                            },
                          },
                        }),
                      ]
                    : []),
                ],
              }),
              // 右侧确认按钮
              self.createNode({
                tagName: "button",
                obj: {
                  class:
                    "el-button el-button--default el-button--large is-round",
                },
                text: "确定",
                ev: {
                  click: () => {
                    if (onConfirm) onConfirm();
                    if (document.querySelectorAll(".seu-temp").length > 1) {
                      if (popupNode.parentNode) {
                        popupNode.parentNode.removeChild(popupNode);
                      }
                    } else {
                      // 否则清除所有弹窗
                      document.getElementById("seu-mask").style.display = "none";
                      document.querySelectorAll(".seu-temp").forEach((el) => {
                        if (el.parentNode) el.parentNode.removeChild(el);
                      });
                    }
                  },
                },
              }),
            ],
          }),
        ],
        ev: {
          // 阻止默认的表单提交行为
          submit: (e) => e.preventDefault(),
          // 阻止回车冒泡
          keydown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              e.stopPropagation();
            }
          },
        },
      });

      app.appendChild(popupNode);
      return popupNode;
    };

    self.currentPopup = null;

    // 更新弹窗
    self.updatePopup = (enableSearch, tempSettings) => {
      // 如果存在旧弹窗，先移除
      if (self.currentPopup && self.currentPopup.parentNode) {
        self.currentPopup.parentNode.removeChild(self.currentPopup);
      }

      const mainSettings = self.showSettings(tempSettings);

      // 创建新弹窗
      self.currentPopup = self.createPopUp(
        "设置",
        mainSettings.node,
        () => {
          Object.assign(settings, mainSettings.tempSettings);
          methods.saveData();
          tip({
            type: "success",
            message: "设置已保存",
            duration: 1000,
          });
        },
        30,
        45,
        () => {
              const searchSettings = self.showSearchSettings(mainSettings.tempSettings);
              self.createPopUp(
                "更多设置",
                searchSettings.node,
                () => {
                  mainSettings.tempSettings.mode.groupSize = searchSettings.tempSettings.mode.groupSize;
                  mainSettings.tempSettings.search = searchSettings.tempSettings.search;
                  Object.assign(settings, JSON.parse(JSON.stringify(mainSettings.tempSettings)));
                  methods.saveData();
                  tip({
                    type: "success",
                    message: "设置已保存",
                    duration: 1000,
                  });
                },
                30,
                45
              );
            }
      );
    };

    // 数值输入框
    self.createNumberInput = (options) => {
      const {
        value, // 初始值
        min, // 最小值
        max, // 最大值
        step, // 步进值
        style, // 样式
        onSave, // 保存回调
        updateValue, // 值更新回调(可选)
      } = options;

      let inputElement = null;
      let currentBaseValue = value;

      // 自动保存函数
      const autoSave = () => {
        if (!inputElement) return;
        const parsed = Number(inputElement.value);
        const candidate = inputElement.value.trim() && Number.isFinite(parsed) ? Math.trunc(parsed) : currentBaseValue;
        const currentValue = Math.max(Number(inputElement.min), Math.min(Number(inputElement.max), candidate));
        inputElement.value = currentValue;
        onSave(currentValue);
        currentBaseValue = currentValue;
      };

      // 创建输入框
      inputElement = self.createNode({
        tagName: "input",
        obj: {
          class: "el-input__inner",
          type: "number",
          value: value,
          min: min,
          max: max,
          step: step,
          style:
            style ||
            "width: 60%; margin-left: 2%; margin-right: 2%; height: 30px",
        },
        ev: {
          blur: autoSave, // 失去焦点时自动保存
          wheel: (e) => {
            e.preventDefault();
            const delta = e.deltaY > 0 ? -parseInt(step) : parseInt(step);
            const newValue = Math.max(
              parseInt(inputElement.min),
              Math.min(parseInt(inputElement.max), parseInt(e.target.value) + delta)
            );
            e.target.value = newValue;
            autoSave(); // 滚轮修改后立即保存
            if (updateValue) updateValue(newValue);
          },
          keydown: (e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              autoSave(); // 按回车时自动保存
              e.target.blur(); // 失去焦点
            } else if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              const delta =
                e.key === "ArrowUp" ? parseInt(step) : -parseInt(step);
              const newValue = Math.max(
                parseInt(inputElement.min),
                Math.min(parseInt(inputElement.max), parseInt(e.target.value) + delta)
              );
              e.target.value = newValue;
              autoSave(); // 方向键修改后立即保存
              if (updateValue) updateValue(newValue);
            }
          },
        },
      });

      return {
        input: inputElement,
      };
    };

    // 设置
    self.showSettings = (tempSettings) => {
      tempSettings = tempSettings
        ? JSON.parse(JSON.stringify(tempSettings))
        : JSON.parse(JSON.stringify(settings));

      const intervalInput = self.createNumberInput({
        value: methods.getCurrentInterval(tempSettings),
        min: tempSettings.mode.isGrouped ? "1000" : "1",
        max: "60000",
        step: "1",
        onSave: (value) => {
          const mode = tempSettings.mode.isAsync ? "async" : "sync";
          const type = tempSettings.mode.isGrouped ? "group" : "single";
          tempSettings.interval[mode][type] = value;
        },
      });

      intervalInput.input.id = "seu-interval";
      intervalInput.input.setAttribute("aria-label", "发送间隔（毫秒）");
      const settingsNode = self.createNode({
        tagName: "div",
        obj: {
          style: "margin-left: 10%",
        },
        children: [
          // 抢课方式选择
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-bottom: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "抢课方式：",
                obj: {
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "cycle-mode",
                  id: "single-cycle",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isCyclic = !e.target.checked;
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 单次抢课",
                obj: {
                  for: "single-cycle",
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "cycle-mode",
                  id: "multi-cycle",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isCyclic = e.target.checked;
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 循环抢课",
                obj: {
                  for: "multi-cycle",
                },
              }),
            ],
          }),
          // 发送模式选择
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-bottom: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "发送模式：",
                obj: {
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "send-mode",
                  id: "sync-mode",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isAsync = !e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 同步模式",
                obj: {
                  for: "sync-mode",
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "send-mode",
                  id: "async-mode",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isAsync = e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 异步模式",
                obj: {
                  for: "async-mode",
                },
              }),
            ],
          }),
          // 发送方式选择
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-bottom: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "发送方式：",
                obj: {
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "group-mode",
                  id: "single-send",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isGrouped = !e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 单个发送",
                obj: {
                  for: "single-send",
                  style: "margin-right: 10%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "radio",
                  name: "group-mode",
                  id: "group-send",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.isGrouped = e.target.checked;
                    const newValue = methods.getCurrentInterval(tempSettings);
                    intervalInput.input.value = newValue;
                    intervalInput.input.min = tempSettings.mode.isGrouped ? "1000" : "1";
                  },
                },
              }),
              self.createNode({
                tagName: "label",
                text: " 分组发送",
                obj: {
                  for: "group-send",
                },
              }),
            ],
          }),
          // 时间间隔设置
          self.createNode({
            tagName: "div",
            obj: {
              style: "display: flex; align-items: center",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "时间间隔(ms)：",
                obj: {
                  style: "margin-right: 10px",
                },
              }),
              intervalInput.input,
            ],
          }),
          // 搜索功能启用开关
          self.createNode({
            tagName: "div",
            obj: {
              style: "margin-top: 5%",
            },
            children: [
              self.createNode({
                tagName: "label",
                text: "启用搜索功能：",
                obj: {
                  style: "margin-right: 5%",
                },
              }),
              self.createNode({
                tagName: "input",
                obj: {
                  type: "checkbox",
                  id: "enable-search",
                },
                ev: {
                  change: (e) => {
                    tempSettings.mode.enableSearch = e.target.checked;
                    self.updatePopup(e.target.checked, tempSettings);
                  },
                },
              }),
            ],
          }),
        ],
      });

      // 创建完成后进行初始化
      setTimeout(() => {
        // 获取所有需要初始化的单选按钮
        const singleCycleInput = settingsNode.querySelector("#single-cycle");
        const multiCycleInput = settingsNode.querySelector("#multi-cycle");
        const syncModeInput = settingsNode.querySelector("#sync-mode");
        const asyncModeInput = settingsNode.querySelector("#async-mode");
        const singleSendInput = settingsNode.querySelector("#single-send");
        const groupSendInput = settingsNode.querySelector("#group-send");
        const enableSearchInput = settingsNode.querySelector("#enable-search");

        // 根据设置初始化抢课方式
        if (tempSettings.mode.isCyclic) {
          multiCycleInput.checked = true;
        } else {
          singleCycleInput.checked = true;
        }

        // 根据设置初始化发送模式
        if (tempSettings.mode.isAsync) {
          asyncModeInput.checked = true;
        } else {
          syncModeInput.checked = true;
        }

        // 根据设置初始化发送方式
        if (tempSettings.mode.isGrouped) {
          groupSendInput.checked = true;
        } else {
          singleSendInput.checked = true;
        }

        // 根据设置初始化搜索功能开关
        if (tempSettings.mode.enableSearch) {
          enableSearchInput.checked = true;
        }
      }, 0);

      return {
        node: settingsNode,
        tempSettings: tempSettings,
      };
    };

    // 搜索设置
    self.showSearchSettings = (source = settings) => {
      // 创建临时设置对象和引用变量
      const tempSettings = JSON.parse(JSON.stringify(source));

      const groupSizeInput = self.createNumberInput({
        value: tempSettings.mode.groupSize,
        min: "1", max: String(Number.MAX_SAFE_INTEGER), step: "1",
        onSave: value => { tempSettings.mode.groupSize = core.groupSize(value); },
      });
      groupSizeInput.input.id = "seu-group-size";
      const pageSizeInput = self.createNumberInput({
        value: tempSettings.search.pageSize,
        min: "10",
        max: "100",
        step: "10",
        onSave: (value) => {
          tempSettings.search.pageSize = value;
        },
      });

      const pageDelayInput = self.createNumberInput({
        value: tempSettings.search.pageDelay,
        min: "100",
        max: "60000",
        step: "100",
        onSave: (value) => {
          tempSettings.search.pageDelay = value;
        },
      });

      const settingsNode = self.createNode({
        tagName: "div",
        obj: { style: "margin: 10%" },
        children: [
          self.createNode({
            tagName: "div",
            obj: { style: "margin-bottom: 5%" },
            children: [
              self.createNode({ tagName: "label", text: "每组课程数：", obj: { for: "seu-group-size", style: "margin-right: 10%" } }),
              groupSizeInput.input,
            ],
          }),
          // 每页数量设置
          self.createNode({
            tagName: "div",
            obj: { style: "margin-bottom: 5%" },
            children: [
              self.createNode({
                tagName: "label",
                text: "每页数量：",
                obj: { style: "margin-right: 10%" },
              }),
              pageSizeInput.input,
            ],
          }),
          // 翻页延迟设置
          self.createNode({
            tagName: "div",
            obj: { style: "margin-bottom: 5%" },
            children: [
              self.createNode({
                tagName: "label",
                text: "翻页延迟：",
                obj: { style: "margin-right: 10%" },
              }),
              pageDelayInput.input,
            ],
          }),
        ],
      });

      return {
        node: settingsNode,
        tempSettings: tempSettings,
      };
    };

    // 生成课程详情信息
    self.showCourseDetails = (course) => {
      return self.createNode({
        tagName: "div",
        obj: {
          style: `margin:5%`,
        },
        children: [
          self.createNode({
            tagName: "table",
            obj: {
              width: "80%",
              border: "1",
              style: `
            background-color: rgba(0,0,0,0);
            color: black;
            margin: 0 auto;
          `,
            },
            children: [
              // 表头
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `
                height: 30px;
                background-color: #255e95;
                color: lightblue;
              `,
                },
                HTML: `
              <th style="text-align:center;width: 30%">属性</th>
              <th style="text-align:center;width: 70%">值</th>
            `,
              }),
              // 课程号和课程名
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "课程信息",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${methods.displayCourse(course)} ${course.message || ""}`,
                  }),
                ],
              }),
              // 学院和教师
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "开课单位/教师",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${course.department} ${course.teacherName}`,
                  }),
                ],
              }),
              // 授课地点
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "授课地点",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: course.location || "待定",
                  }),
                ],
              }),
              // 课程性质和类别
              self.createNode({
                tagName: "tr",
                obj: {
                  style: `height: 30px`,
                },
                children: [
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: "课程属性",
                  }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center` },
                    text: `${course.courseNature} ${course.courseCategory}`,
                  }),
                ],
              }),
              // 学分与选课人数
              self.createNode({
                tagName: "tr",
                obj: { style: `height: 30px` },
                children: [
                  self.createNode({ tagName: "td", obj: { style: `text-align: center` }, text: "学分 / 选课人数" }),
                  self.createNode({ tagName: "td", obj: { style: `text-align: center` }, text: `${course.credit || "-"} 学分 / ${course.selectedCount}/${course.totalCapacity}` }),
                ],
              }),
              // 排课时间
              self.createNode({
                tagName: "tr",
                obj: { style: `height: 30px` },
                children: [
                  self.createNode({ tagName: "td", obj: { style: `text-align: center` }, text: "排课时间" }),
                  self.createNode({
                    tagName: "td",
                    obj: { style: `text-align: center; white-space: pre-line; padding: 4px;` },
                    text: Array.isArray(course.schedule) && course.schedule.length
                      ? course.schedule.map(s => `${s.SKZCMC || "未标周次"} ${core.timetable.dayName(s.SKXQ)} ${s.KSJC}-${s.JSJC}节 ${s.SKDD || ""}`.trim()).join("\n")
                      : (course.location || "未安排时间"),
                  }),
                ],
              }),
            ],
          }),
        ],
      });
    };

    // 显示公告弹窗
    self.showAnnouncement = () => {
      // 显示弹窗时立即标记为已读
      settings.announcement.hasRead = true;
      methods.saveData();

      const announcementNode = self.createNode({
        tagName: "div",
        obj: {
          style: `
            margin: 5% 10%;
            padding: 20px;
            background-color: #fff3cd;
            border: 2px solid #ffc107;
            border-radius: 10px;
          `,
        },
        children: [
          self.createNode({
            tagName: "p",
            obj: {
              style: `
                color: #333;
                line-height: 1.8;
                text-indent: 2em;
                margin-bottom: 10px;
              `,
            },
            text: "请各位同学秉持诚信原则参与选课，严禁使用脚本、代码等任何手段(无论有意或无意)干扰、破坏选课秩序；学校将对选课数据进行后台异常监测，一经查实违规行为，将直接判定选课结果无效，并根据情节轻重依规给予相应纪律处分。",
          }),
          self.createNode({
            tagName: "p",
            obj: {
              style: `
                color: #333;
                line-height: 1.8;
                text-indent: 2em;
              `,
            },
            text: "在此提醒大家，自觉抵制各类非法课程资源交易。若发现网上存在非法售卖本校课程资源、诱导同学参与违规交易等情况，请第一时间向学院或教务处提供线索。让我们携手监督、共同行动，以实际行动维护公平、诚信、有序的选课氛围，筑牢校园学术诚信防线。",
          }),
        ],
      });

      // 关闭公告弹窗的函数（需要在使用前定义）
      const closeAnnouncement = () => {
        const mask = document.getElementById("seu-mask");
        if (mask) mask.style.display = "none";
        if (popupNode && popupNode.parentNode) {
          popupNode.parentNode.removeChild(popupNode);
        }
      };

      const popupNode = self.createNode({
        tagName: "div",
        obj: {
          class: "announcement-popup",
          style: `
            position: fixed;
            left: 25%;
            top: 20%;
            width: 50%;
            max-height: 60%;
            z-index: 2021;
            background-color: white;
            border-radius: 30px;
            overflow: auto;
            box-shadow: 0 4px 20px rgba(0,0,0,0.3);
          `,
        },
        children: [
          self.createNode({
            tagName: "h1",
            obj: {
              style: `
                margin: 20px 0;
                width: 100%;
                text-align: center;
                color: #d9534f;
              `,
            },
            text: "特别提醒（转）",
          }),
          announcementNode,
          self.createNode({
            tagName: "div",
            obj: {
              style: `
                position: relative;
                width: 80%;
                left: 10%;
                margin: 20px 0;
                display: flex;
                justify-content: space-between;
                align-items: center;
              `,
            },
            children: [
              self.createNode({
                tagName: "div",
                obj: {
                  style: "display: flex; align-items: center;",
                },
                children: [
                  self.createNode({
                    tagName: "input",
                    obj: {
                      type: "checkbox",
                      id: "dont-show-again",
                      checked: true,
                      style: "margin-right: 8px; cursor: pointer;",
                    },
                    ev: {
                      change: (e) => {
                        settings.announcement.hasRead = e.target.checked;
                        methods.saveData();
                      },
                    },
                  }),
                  self.createNode({
                    tagName: "label",
                    text: "不再弹出",
                    obj: {
                      for: "dont-show-again",
                      style: "cursor: pointer; user-select: none;",
                    },
                  }),
                ],
              }),
              self.createNode({
                tagName: "button",
                obj: {
                  class:
                    "el-button el-button--primary el-button--large is-round",
                },
                text: "我知道了",
                ev: {
                  click: closeAnnouncement,
                },
              }),
            ],
          }),
        ],
      });

      // 显示遮罩，并设置点击事件
      const mask = document.getElementById("seu-mask");
      if (mask) {
        mask.style.display = "block";
        // 为遮罩添加一次性点击事件监听器
        const maskClickHandler = (e) => {
          if (e.target === mask) {
            closeAnnouncement();
            mask.removeEventListener("click", maskClickHandler);
          }
        };
        mask.addEventListener("click", maskClickHandler);
      }

      app.appendChild(popupNode);
    };

  })(Components);

  // Embedded inside the userscript, after the retained v3 UI definitions.
  let searching = false;
  let runController = null;
  let runPromise = null;
  let attachedSocket = null;
  const controllers = new Set();
  const labels = { ready: '', submitting: '提交中', queued: '排队中', unknown: '待核实', failed: '失败', cancelled: '已取消' };
  const ledger = new core.Ledger(record => {
    const entry = Object.entries(enrollDict).find(([, course]) => core.keyOf(course) === core.keyOf(record.course));
    if (!entry) return;
    const [key, course] = entry;
    course.status = record.state;
    course.message = record.message;
    if (record.state === 'success') {
      delete enrollDict[key];
      tip({ type: 'success', message: `${course.courseName}：已确认选课成功`, duration: 3000 });
    } else if (['failed', 'unknown'].includes(record.state)) {
      tip({ type: 'warning', message: `${course.courseName}：${record.message}`, duration: 4000 });
    }
    methods.saveData();
    Components.reloadList();
    methods.updateUIState();
  });

  function batchId() { return String(grablessonsVue.lcParam.currentBatch.code); }
  function availableTypes() {
    const allowed = ['TJKC', 'FANKC', 'FAWKC', 'TYKC', 'XGKC'];
    const shown = (grablessonsVue.menuData?.menuList || []).map(item => item.teachingClassType);
    return allowed.filter(type => shown.includes(type));
  }
  function attachSocket() {
    const socket = grablessonsVue.sock;
    if (!socket || socket === attachedSocket) return;
    if (attachedSocket) attachedSocket.removeEventListener('message', onSocketMessage);
    attachedSocket = socket;
    socket.addEventListener('message', onSocketMessage);
  }
  function onSocketMessage(event) {
    try { ledger.receive(JSON.parse(event.data), batchId()); } catch { /* Ignore heartbeat/non-JSON frames. */ }
  }
  function clamp(value, min, max, fallback) {
    return Number.isFinite(Number(value)) ? Math.max(min, Math.min(max, Math.trunc(Number(value)))) : fallback;
  }
  function definitiveError(message) {
    runController?.abort();
    return Object.assign(new Error(message), { definitive: true });
  }
  function normalizeSettings() {
    for (const mode of ['sync', 'async']) {
      for (const kind of ['single', 'group']) settings.interval[mode][kind] = core.intervalMs(settings.interval[mode][kind], kind === 'group');
    }
    settings.mode.groupSize = core.groupSize(settings.mode.groupSize);
    settings.search.pageSize = clamp(settings.search.pageSize, 10, 100, 20);
    settings.search.pageDelay = clamp(settings.search.pageDelay, 100, 60000, 500);
    settings.mode.cycleCount = clamp(settings.mode.cycleCount, -1, 10000, -1) || 1;
  }
  async function post(path, data, { json = false, batch = batchId() } = {}) {
    const base = new URL(window.axios.defaults.baseURL, location.href);
    if (base.origin !== location.origin || base.pathname.replace(/\/$/, '') !== '/xsxk') throw definitiveError('官网接口地址变化，已停止提交');
    const authKey = window.axiosKey || 'Authorization';
    const auth = window.axios.defaults.headers[authKey] || window.axios.defaults.headers.common?.[authKey];
    if (!auth) throw definitiveError('请先在官网登录');
    const controller = new AbortController();
    controllers.add(controller);
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await fetch(`${base.origin}/xsxk${path}`, {
        method: 'POST', credentials: 'same-origin', signal: controller.signal,
        headers: { [authKey]: auth, batchId: batch, 'Content-Type': json ? 'application/json' : 'application/x-www-form-urlencoded' },
        body: json ? JSON.stringify(data) : new URLSearchParams(data).toString(),
      });
      if (!response.ok) {
        if ([401, 403, 429].includes(response.status)) throw definitiveError(`官网拒绝请求（HTTP ${response.status}），已停止，请检查登录状态`);
        throw new Error(`官网请求返回 HTTP ${response.status}，请检查登录和网络`);
      }
      let body;
      try { body = await response.json(); } catch { throw new Error('官网返回了非 JSON 内容，请检查 VPN 或重新登录'); }
      if (['401', '402', '403', '429'].includes(core.codeOf(body?.code))) {
        throw definitiveError('登录失效或请求受限，已停止，请回官网检查');
      }
      if (!body || body.code == null) throw new Error('官网响应结构变化，已停止');
      return body;
    } finally {
      clearTimeout(timer);
      controllers.delete(controller);
    }
  }
  async function selectedRows() {
    const result = await post('/elective/select', {});
    if (core.codeOf(result.code) !== '200' || !Array.isArray(result.data)) throw new Error('无法核对已选课程，请在官网检查');
    return result.data;
  }

  let methods = {
    async init() {
      let raw;
      try { raw = JSON.parse(localStorage.getItem('july') || 'null'); }
      catch { tip({ type: 'warning', message: '旧配置无法读取，使用默认设置', duration: 3000 }); }
      if (raw?.settings && typeof raw.settings === 'object') {
        const merge = (target, source) => {
          for (const key of Object.keys(target)) {
            if (source?.[key] === undefined) continue;
            if (target[key] && typeof target[key] === 'object') merge(target[key], source[key]);
            else if (typeof target[key] === typeof source[key]) target[key] = source[key];
          }
        };
        merge(settings, raw.settings);
      }
      normalizeSettings();
      let restoreCodes = [];
      if (raw?.enrollDict && typeof raw.enrollDict === 'object') {
        for (const [code, saved] of Object.entries(raw.enrollDict)) {
          if (!saved || typeof saved !== 'object') continue;
          const { secretVal, token, ...course } = saved;
          course.courseBatch = String(course.courseBatch || '');
          if (!/^[A-Z0-9]+$/i.test(code) || !course.classID) continue;
          course.schedule = core.timetable.sanitizeSchedule(course.schedule, course);
          course.status = core.pending(course.status) ? 'unknown' : 'ready';
          course.message = course.status === 'unknown' ? '上次提交结果待核实' : '需要重新获取当前会话课程信息';
          enrollDict[code] = course;
          if (course.status === 'unknown') ledger.restore(course);
          if (course.courseBatch === batchId()) restoreCodes.push(code);
        }
      }
      attachSocket();
      const watch = setInterval(attachSocket, 500);
      window.addEventListener('pagehide', () => {
        clearInterval(watch);
        runController?.abort();
        for (const controller of controllers) controller.abort();
        attachedSocket?.removeEventListener('message', onSocketMessage);
      }, { once: true });
      Components.reloadList();
      methods.updateUIState();
      const input = document.getElementById('seu-input-box');
      input.value = core.parseCodes([settings.savedCourseCodes || '', ...restoreCodes].join(' ')).join(' ');
      // Restored course credentials always come from the current session.
      if (input.value) await methods.resolveCodes(input.value, true);
      methods.saveData();
      if (!settings.announcement.hasRead) Components.showAnnouncement();
    },
    saveData() {
      normalizeSettings();
      try {
        localStorage.setItem('july', JSON.stringify(core.serializable(enrollDict, settings, {
          currentBatch: batchId(),
          batchName: grablessonsVue.lcParam?.currentBatch?.name || '',
        })));
      }
      catch { tip({ type: 'warning', message: '本地设置未能保存，请勿在结果未明时刷新重试', duration: 3000 }); }
    },
    togglePanel() {
      const panel = document.getElementById('seu-panel');
      const open = panel.style.display !== 'block';
      panel.style.display = open ? 'block' : 'none';
      document.getElementById('seu-helper-toggle')?.setAttribute('aria-expanded', String(open));
    },
    drag(e, node) {
      if (e.button !== 0) return;
      let moved = false;
      const x = e.pageX - node.offsetLeft, y = e.pageY - node.offsetTop;
      document.onmousemove = event => { node.style.left = `${event.pageX - x}px`; node.style.top = `${event.pageY - y}px`; moved = true; };
      document.onmouseup = () => {
        document.onmousemove = document.onmouseup = null;
        if (!moved) methods.togglePanel();
      };
    },
    updateUIState() {
      const busy = isRunning || searching || shouldStop;
      for (const node of document.querySelectorAll('#seu-input-box, #seu-enroll-button, button.delete-button, button.add-course-button')) {
        node.disabled = busy;
        node.style.opacity = busy ? '0.5' : '1';
        node.style.cursor = busy ? 'not-allowed' : 'pointer';
      }
      const stop = document.getElementById('seu-settings-stop-button');
      if (stop) {
        stop.disabled = searching;
        stop.className = `el-button el-button--${isRunning ? 'danger' : 'info'} el-button--small is-round`;
        stop.textContent = shouldStop ? '正在停止' : isRunning ? '停止抢课' : '扩展设置';
      }
    },
    async enter(event) {
      if (event.key !== 'Enter' || isRunning || searching) return;
      event.preventDefault();
      await methods.resolveCodes(document.getElementById('seu-input-box').value);
    },
    async resolveCodes(value, restoring = false) {
      searching = true;
      methods.updateUIState();
      let remaining = core.parseCodes(value);
      try {
        remaining = methods.addEnrollDict(remaining.join(' '), null, null, !restoring, restoring);
        if (remaining.length && settings.mode.enableSearch) {
          for (const type of availableTypes()) {
            let page = 1;
            const seen = new Set();
            for (let pages = 0; remaining.length && pages < 500; pages++) {
              await core.delay(settings.search.pageDelay);
              const { courseList, total } = await methods.searchCourse(type, page, settings.search.pageSize);
              if (!courseList.length) break;
              const signature = JSON.stringify(courseList.map(c => [c.KCH, c.JXBID, c.tcList?.map(t => t.JXBID)]));
              if (seen.has(signature)) throw new Error('查询重复返回同一页，已停止翻页，请在官网查找剩余课程');
              seen.add(signature);
              remaining = methods.addEnrollDict(remaining.join(' '), type, courseList, false, restoring);
              if ((page - 1) * settings.search.pageSize + courseList.length >= total) break;
              // The official client caches up to three pages per response.
              page += Math.max(1, Math.ceil(courseList.length / settings.search.pageSize));
            }
            if (!remaining.length) break;
          }
        }
      } catch (error) { tip({ type: 'warning', message: error.message, duration: 4000 }); }
      finally {
        document.getElementById('seu-input-box').value = remaining.join(' ');
        settings.savedCourseCodes = remaining.join(' ');
        searching = false;
        methods.saveData();
        Components.reloadList();
        methods.updateUIState();
      }
    },
    addEnrollDict(value, type = null, rows = null, showTip = true, restoring = false) {
      type ||= grablessonsVue.teachingClassType;
      rows ||= grablessonsVue.courseList;
      const remaining = [];
      for (const code of core.parseCodes(value)) {
        const old = enrollDict[code];
        if (old?.secretVal && old.courseBatch === batchId() && !restoring) continue;
        const found = availableTypes().includes(type) ? core.findCourse(code, rows, type, batchId()) : null;
        if (!found) { remaining.push(code); continue; }
        if (old && core.pending(old.status) && core.keyOf(old) === core.keyOf(found)) {
          Object.assign(old, found, { status: old.status, message: old.message });
        } else enrollDict[code] = found;
        if (showTip) tip({ type: 'success', message: `${found.courseName} 已添加到本地待选列表`, duration: 1500 });
      }
      methods.saveData();
      Components.reloadList();
      methods.updateUIState();
      return remaining;
    },
    addSingleCourse(code) {
      if (!isRunning && !searching) methods.addEnrollDict(code);
    },
    getCurrentInterval(value) {
      return core.intervalMs(value.interval[value.mode.isAsync ? 'async' : 'sync'][value.mode.isGrouped ? 'group' : 'single'], value.mode.isGrouped);
    },
    async enroll() {
      if (runPromise || searching) return;
      isRunning = true;
      shouldStop = false;
      runController = new AbortController();
      const signal = runController.signal;
      const originalBatch = batchId();
      const results = new Set();
      methods.updateUIState();
      runPromise = (async () => {
        const courses = Object.values(enrollDict).filter(c => c.courseBatch === originalBatch);
        const selected = courses.some(c => core.pending(c.status)) ? await selectedRows() : [];
        for (const [key, course] of Object.entries(enrollDict)) {
          if (course.courseBatch !== originalBatch) continue;
          if (core.containsClass(selected, course.classID)) {
            delete enrollDict[key];
            ledger.records.delete(core.keyOf(course));
          }
          else if (course.status === 'cancelled') course.status = 'ready';
        }
        methods.saveData();
        Components.reloadList();
        await core.run({
          signal, mode: { ...settings.mode }, interval: methods.getCurrentInterval(settings),
          waitForPending: async () => {
            if (!results.size) return false;
            await Promise.race(results);
            return true;
          },
          getCourses: () => Object.values(enrollDict).filter(c => c.courseBatch === originalBatch),
          send: async course => {
            if (signal.aborted) return;
            if (batchId() !== originalBatch) { runController.abort(); throw new Error('选课轮次已变化，请重新添加课程'); }
            if (!course.secretVal) { course.status = 'cancelled'; course.message = '请重新搜索本课程，获取当前会话信息'; return; }
            attachSocket();
            const job = core.dispatch({ course, ledger, signal,
              submit: data => post('/elective/clazz/add', data, { batch: originalBatch }),
              confirm: async message => {
                if (signal.aborted) return false;
                try { await grablessonsVue.$confirm(`${message}，确认选择这门课程吗？`, '提醒', { type: 'warning', closeOnClickModal: false }); return !signal.aborted; }
                catch { return false; }
              },
              verify: async target => core.containsClass(await selectedRows(), target.classID),
            });
            const result = job.result.catch(error => {
              runController.abort();
              tip({ type: 'warning', message: error.message || '运行中断', duration: 4000 });
            }).finally(() => results.delete(result));
            results.add(result);
            await job.response;
          },
        });
        await Promise.allSettled(results);
        const unresolved = Object.values(enrollDict).filter(c => c.courseBatch === originalBatch && core.pending(c.status));
        if (unresolved.length) tip({ type: 'warning', message: `${unresolved.length} 门课程结果待核实，已保留并暂停重复提交`, duration: 5000 });
      })();
      try { await runPromise; }
      catch (error) { tip({ type: 'warning', message: error.message || '运行中断，请检查官网', duration: 4000 }); }
      finally {
        runController.abort();
        for (const controller of controllers) controller.abort();
        await Promise.allSettled(results);
        isRunning = false; shouldStop = false; runPromise = null;
        methods.saveData(); Components.reloadList(); methods.updateUIState();
      }
    },
    async stopEnrolling() {
      shouldStop = true;
      runController?.abort();
      for (const controller of controllers) controller.abort();
      methods.updateUIState();
      // Stopping cannot undo a request already accepted by the server.
      if (runPromise) await runPromise.catch(() => {});
    },
    async searchCourse(type, pageNumber, pageSize) {
      const result = await post('/elective/clazz/list', {
        teachingClassType: type, pageNumber, pageSize, orderBy: '', campus: grablessonsVue.currentCampus.code,
      }, { json: true });
      if (core.codeOf(result.code) !== '200' || !Array.isArray(result.data?.rows) || !Number.isFinite(Number(result.data.total))) throw new Error(result.msg || '课程查询响应结构变化');
      return { courseList: result.data.rows, total: Number(result.data.total) };
    },
    displayCourse(course) { return `${course.courseName}${labels[course.status] ? ` [${labels[course.status]}]` : ''}`; },
  };

  // Keep original page handlers intact. Add one helper button per teaching-class card.
  Components.addEnrollButton = () => {
    let scheduled = false;
    const scan = () => {
      scheduled = false;
      const retained = new Set();
      const supported = availableTypes().includes(grablessonsVue.teachingClassType);
      for (const select of document.querySelectorAll('button.el-button')) {
        if (!supported || select.closest('#seu-helper-root') || select.classList.contains('add-course-button') || !/^选择$/.test(select.textContent.trim())) continue;
        const parent = select.parentElement;
        if (!parent) continue;
        const card = select.closest('.el-card__body') || select.closest('tr');
        if (!card) continue;
        const container = select.closest('.el-collapse-item') || select.closest('td.el-table__expanded-cell')?.parentElement?.previousElementSibling || card;
        const title = container.textContent || '';
        const text = card.textContent || '';
        const matches = [];
        for (const course of grablessonsVue.courseList || []) {
          if (!title.includes(course.KCH)) continue;
          for (const teacher of course.tcList || [course]) {
            const sequence = String(teacher.KXH || '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
            if (sequence && new RegExp(`\\[\\s*${sequence}\\s*\\]`).test(text)) matches.push(`${course.KCH}${teacher.KXH}`);
          }
        }
        if (matches.length !== 1) continue;
        let button = parent.querySelector('.add-course-button');
        if (!button) {
          button = document.createElement('button');
          button.type = 'button';
          button.className = 'el-button el-button--primary el-button--mini is-round add-course-button';
          button.textContent = '添加';
          button.addEventListener('click', event => { event.stopPropagation(); methods.addSingleCourse(button.dataset.seuCourseCode); });
          parent.appendChild(button);
        }
        button.dataset.seuCourseCode = matches[0];
        button.disabled = isRunning || searching;
        retained.add(button);
      }
      for (const button of document.querySelectorAll('button.add-course-button')) if (!retained.has(button)) button.remove();
    };
    const observer = new MutationObserver(() => { if (!scheduled) { scheduled = true; setTimeout(scan, 100); } });
    observer.observe(document.getElementById('xsxkapp'), { childList: true, characterData: true, subtree: true });
    scan();
    window.addEventListener('pagehide', () => observer.disconnect(), { once: true });
  };

  // The helper lives outside #xsxkapp: do not depend on host-scoped launcher CSS
  // or Element UI's icon font for the only way to reopen the panel.
  Components.createTag = () => {
    const node = document.createElement('button');
    node.id = 'seu-helper-toggle';
    node.type = 'button';
    node.title = '打开或关闭选课助手（可拖动）';
    node.setAttribute('aria-label', '打开或关闭选课助手');
    node.setAttribute('aria-controls', 'seu-panel');
    node.setAttribute('aria-expanded', 'true');
    node.style.cssText = `position:fixed;top:250px;left:30px;z-index:1314;
      display:flex;align-items:center;justify-content:center;box-sizing:border-box;
      width:40px;height:40px;min-width:40px;min-height:40px;padding:0;margin:0;
      border:0;border-radius:50%;background:#2b2b2b;color:#fff;
      cursor:pointer;user-select:none;box-shadow:0 2px 8px rgba(0,0,0,.25);`;
    node.innerHTML = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24"
      aria-hidden="true" focusable="false" fill="none" stroke="currentColor" stroke-width="1.8"
      stroke-linecap="round" stroke-linejoin="round" style="display:block;pointer-events:none;flex-shrink:0">
      <rect x="3" y="5" width="18" height="16" rx="2"/>
      <path d="M16 3v4M8 3v4M3 11h18M7 15h2M11 15h2M15 15h2M7 18h2M11 18h2"/>
    </svg>`;
    node.addEventListener('mousedown', event => methods.drag(event, node));
    // Mouse activation is handled on mouseup, preserving the original drag/click
    // distinction. Native keyboard activation has no mousedown/mouseup pair.
    node.addEventListener('click', event => { if (event.detail === 0) methods.togglePanel(); });
    app.appendChild(node);
  };

  // Wire built-in timetable preview modal into the panel before mounting.
  initTimetableUI({
    core, app, Components, enrollDict, labels, batchId, selectedRows,
    saveData: () => methods.saveData(),
    tip,
    isBusy: () => isRunning || searching || shouldStop,
    getBatchName: () => grablessonsVue.lcParam?.currentBatch?.name || '',
    removeCourse: key => {
      const course = enrollDict[key];
      if (!course) return;
      if (core.pending(course.status)) {
        if (!window.confirm('本课程的服务器处理结果尚未确认。删除只移除本地记录，不会取消服务器队列；重新添加后可能再次提交。请先核实官网结果，确认仍要删除本地记录吗？')) return;
        ledger.records.delete(core.keyOf(course));
      }
      delete enrollDict[key];
      methods.saveData();
      tip({ type: 'success', message: `${course.teacherName} 的 ${course.courseName} 已删除`, duration: 1000 });
      Components.reloadList();
    },
    openDetails: course => {
      document.getElementById('seu-mask').style.display = 'block';
      Components.createPopUp('详细信息', Components.showCourseDetails(course), null, 40, 52);
    },
  });

  Components.mount();
  methods.init().catch(error => tip({ type: 'warning', message: error.message || '助手初始化失败', duration: 5000 }));

})();
