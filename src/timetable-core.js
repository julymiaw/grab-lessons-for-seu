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
if (typeof module !== 'undefined' && module.exports) module.exports = createTimetableCore();
