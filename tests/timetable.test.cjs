const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { JSDOM } = require('jsdom');
const core = require('../src/seu-core.js');
const tt = require('../src/timetable-core.js');
const release = require('../package.json').version;
const scriptPath = path.join(__dirname, `../东南大学抢课助手修改版-${release}.user.js`);
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const sampleRows = [
  {
    KCH: 'B0602050', KCM: '电子器件(双语)', XF: '3', XS: '48', KKDW: '电子学院', KCXZ: '必修', KCLB: '专业主干课',
    tcList: [{
      JXBID: 'JXB_1', KXH: '02', SKJS: '张志强', XQ: '九龙湖', KRL: '81', YXRS: '10', secretVal: 'SECRET_1',
      YPSJDD: '1-12周 星期一 3-4节 教三-402,1-12周 星期四 3-4节 教三-402',
      SKSJ: [
        { teachingClassID: 'JXB_1', KCH: 'B0602050', KCM: '电子器件(双语)', KXH: '02', SKJS: '张志强', SKDD: '教三-402', SKXQ: '1', KSJC: '3', JSJC: '4', SKZC: '111111111111000000', SKZCMC: '1-12周', XQ: '九龙湖' },
        { teachingClassID: 'JXB_1', KCH: 'B0602050', KCM: '电子器件(双语)', KXH: '02', SKJS: '张志强', SKDD: '教三-402', SKXQ: '4', KSJC: '3', JSJC: '4', SKZC: '111111111111000000', SKZCMC: '1-12周', XQ: '九龙湖' },
      ],
    }],
  },
  {
    KCH: 'B0604030', KCM: 'MEMS概论', XF: '2', XS: '32',
    tcList: [{
      JXBID: 'JXB_2', KXH: '01', SKJS: '黄老师', XQ: '九龙湖', secretVal: 'SECRET_2',
      SKSJ: [{ teachingClassID: 'JXB_2', KCH: 'B0604030', KCM: 'MEMS概论', KXH: '01', SKJS: '黄老师', SKDD: '教二-102', SKXQ: '2', KSJC: '3', JSJC: '5', SKZC: '1111111100000000', SKZCMC: '1-8周' }],
    }],
  },
  {
    KCH: 'B0609999', KCM: '工艺后半程', XF: '1.5', XS: '24',
    tcList: [{
      JXBID: 'JXB_3', KXH: '01', SKJS: '李老师', XQ: '九龙湖', secretVal: 'SECRET_3',
      SKSJ: [{ teachingClassID: 'JXB_3', KCH: 'B0609999', KCM: '工艺后半程', KXH: '01', SKJS: '李老师', SKDD: '教二-102', SKXQ: '2', KSJC: '3', JSJC: '4', SKZC: '0000000011111111', SKZCMC: '9-16周' }],
    }],
  },
];

test('findCourse 与 serializable 保留排课展示信息且不持久化凭据', () => {
  const course = core.findCourse('B060205002', sampleRows, 'TJKC', 'batch-1');
  assert.equal(course.credit, '3');
  assert.equal(course.schedule.length, 2);
  assert.deepEqual(course.schedule.map(s => [s.SKXQ, s.KSJC, s.JSJC, s.SKDD]), [[1, 3, 4, '教三-402'], [4, 3, 4, '教三-402']]);
  const saved = core.serializable({ B060205002: { ...course, token: 'SECRET_TOK' } }, { token: 'SECRET_SET' }, { currentBatch: 'batch-1', batchName: '测试轮次' });
  assert.equal(saved.currentBatch, 'batch-1');
  assert.equal(saved.enrollDict.B060205002.secretVal, undefined);
  assert.equal(saved.enrollDict.B060205002.token, undefined);
  assert.equal(saved.settings.token, undefined);
  assert.equal(saved.enrollDict.B060205002.schedule.length, 2);
});

test('parseYpsjdd 兜底解析多时段、单周、单双周和逗号分隔周次', () => {
  const slots = tt.parseYpsjdd('1-4,6-8周 星期一 1-2节 教一-101,1-8周(单) 星期三 第6-7节 教二-202,11周 星期五 10-12节 教三-303', { classID: 'J1' });
  assert.equal(slots.length, 3);
  assert.equal(slots[0].SKZC.slice(0, 8), '11110111');
  assert.equal(slots[1].SKZC.slice(0, 8), '10101010');
  assert.equal(slots[2].KSJC, 10);
  assert.equal(slots[2].JSJC, 12);
  assert.equal(slots[2].SKZC[10], '1');
});

test('周次位图冲突检测：错峰周次不误报，同周次精确识别并输出重叠周次', () => {
  const c2 = core.findCourse('B060403001', sampleRows, 'TJKC', 'batch-1');
  const c3 = core.findCourse('B060999901', sampleRows, 'TJKC', 'batch-1');
  assert.equal(tt.collectCourseTimetable({ B060403001: c2, B060999901: c3 }, 'batch-1', []).conflicts.length, 0);

  const selected = [{
    JXBID: 'SEL_1', KCH: 'B0603080', KCM: '可靠性理论', KXH: '01', SKJS: '樊老师', XF: '2',
    SKSJ: [{ teachingClassID: 'SEL_1', KCH: 'B0603080', KCM: '可靠性理论', KXH: '01', SKJS: '樊老师', SKDD: '教二-212', SKXQ: '2', KSJC: '4', JSJC: '5', SKZC: '1111111111111111', SKZCMC: '1-16周' }],
  }];
  const merged = tt.collectCourseTimetable({ B060403001: c2, B060999901: c3 }, 'batch-1', selected);
  assert.equal(merged.conflicts.length, 2);
  assert.equal(merged.conflicts[0].weeksDesc, '第1-8周');
  assert.equal(merged.conflicts[1].weeksDesc, '第9-16周');
});

test('buildTimetableGrid 按数值排序并正确合并传递重叠区间与按周筛选', () => {
  const slots = [
    { teachingClassID: 'A', KCM: '晚课', SKXQ: '1', KSJC: '10', JSJC: '12', SKZC: '1111111111111111', source: 'pending' },
    { teachingClassID: 'B', KCM: '早A', SKXQ: '1', KSJC: '1', JSJC: '2', SKZC: '1111111100000000', source: 'pending' },
    { teachingClassID: 'C', KCM: '早B', SKXQ: '1', KSJC: '4', JSJC: '5', SKZC: '0000000011111111', source: 'pending' },
    { teachingClassID: 'D', KCM: '桥接', SKXQ: '1', KSJC: '2', JSJC: '4', SKZC: '1111111111111111', source: 'selected' },
  ];
  const grid = tt.buildTimetableGrid(slots, { week: 0, periods: 13 });
  const cell1 = grid.rows[0].cells.find(c => c.SKXQ === 1);
  assert.equal(cell1.rowSpan, 5);
  assert.equal(cell1.items.length, 3);
  assert.equal(cell1.hasConflict, true);
  assert.equal(grid.rows[9].cells.find(c => c.SKXQ === 1).items[0].KCM, '晚课');

  const w10 = tt.buildTimetableGrid(slots, { week: 10, periods: 13 });
  assert.equal(w10.rows[0].cells.find(c => c.SKXQ === 1).items.length, 0);
  assert.equal(w10.rows[1].cells.find(c => c.SKXQ === 1).rowSpan, 4);
});

test('coursePalette 彩虹配色避开冲突红且双端样式/图例一致', () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  assert.match(script, /@match\s+https:\/\/newxk\.urp\.seu\.edu\.cn\/xsxk\/web\/curriculum\*/);
  for (let i = 0; i < 30; i++) {
    const p = tt.coursePalette(`C_${i}`);
    assert.notEqual(p.border.toLowerCase(), '#dc2626');
    assert.notEqual(p.border.toLowerCase(), '#ec4899');
  }
  assert.match(script, /\.seu-tt-card-selected\{[^}]*border:none/);
  assert.match(script, /\.seu-curr-selected\{[^}]*border:none/);
  assert.match(script, /\.seu-tt-card-conflict\{[^}]*border:1\.5px solid #dc2626!important/);
  assert.match(script, /\.seu-curr-conflict-item\{[^}]*border:1\.5px solid #dc2626!important/);
});

test('选课页 jsdom：预览课表按钮位于抢课/设置下方，按需加载已选并正确渲染冲突与移出', async () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const dom = new JSDOM('<div id="xsxkapp"></div>', { url: 'https://fixture.invalid/xsxk/elective/grablessons', runScripts: 'outside-only' });
  const w = dom.window;
  let selectCalls = 0;
  w.axios = { defaults: { baseURL: 'https://fixture.invalid/xsxk', headers: { Authorization: 'tok' } } };
  w.grablessonsVue = {
    $message: () => {}, $confirm: async () => {}, sock: null,
    lcParam: { currentBatch: { code: 'batch-1', name: '测试轮次', typeCode: '02' } },
    sysParam: {}, currentCampus: { code: '1' },
    menuData: { menuList: [{ teachingClassType: 'TJKC' }] }, teachingClassType: 'TJKC',
    courseList: JSON.parse(JSON.stringify(sampleRows)),
  };
  w.fetch = async url => {
    if (url.endsWith('/elective/select')) {
      selectCalls++;
      return {
        ok: true, json: async () => ({
          code: 200, data: [{
            JXBID: 'SEL_1', KCH: 'B0603080', KCM: '已选冲突课', KXH: '01', SKJS: '樊老师', XF: '2',
            SKSJ: [{ teachingClassID: 'SEL_1', KCH: 'B0603080', KCM: '已选冲突课', KXH: '01', SKJS: '樊老师', SKDD: '教二-212', SKXQ: '2', KSJC: '4', JSJC: '5', SKZC: '1111111111111111', SKZCMC: '1-16周' }],
          }],
        }),
      };
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  w.localStorage.setItem('july', JSON.stringify({ settings: { announcement: { hasRead: true } } }));

  try {
    await w.eval(script);
    await sleep(10);
    // Button sits below enroll/settings and matches half-width size.
    const actions = w.document.getElementById('seu-panel-actions');
    const btns = [...actions.querySelectorAll('button')].map(b => b.id);
    assert.deepEqual(btns, ['seu-enroll-button', 'seu-settings-stop-button', 'seu-timetable-button']);
    assert.equal(w.document.getElementById('seu-timetable-button').style.width, 'calc(50% - 5px)');

    // Add two pending courses via input box; /elective/select must NOT be called yet.
    const input = w.document.getElementById('seu-input-box');
    input.value = 'B060205002 B060403001';
    input.dispatchEvent(new w.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    await sleep(20);
    assert.equal(selectCalls, 0);
    assert.equal(w.document.getElementById('seu-timetable-button').textContent, '预览课表 (2)');

    // Open timetable modal -> lazy-loads /elective/select and detects conflict on Tue 4-5.
    w.document.getElementById('seu-timetable-button').click();
    await sleep(30);
    assert.equal(selectCalls, 1);
    const dialog = w.document.getElementById('seu-timetable-dialog');
    assert.ok(dialog);
    assert.match(dialog.textContent, /电子器件\(双语\)/);
    assert.match(dialog.textContent, /已选冲突课/);
    assert.match(dialog.textContent, /时间冲突 1 处/);
    assert.equal(dialog.querySelectorAll('.seu-tt-card-conflict').length, 2);

    // Removing a pending course from the modal updates both modal and side panel.
    dialog.querySelector('.seu-tt-mini-del').click();
    await sleep(10);
    assert.equal(w.document.getElementById('seu-timetable-button').textContent, '预览课表 (1)');
  } finally {
    dom.window.close();
  }
});

test('官网课表页 /xsxk/web/curriculum jsdom：读取待选队列并响应 storage 跨标签页实时同步', async () => {
  const script = fs.readFileSync(scriptPath, 'utf8');
  const dom = new JSDOM(
    '<div class="my-course"><div class="table-container"><table class="curriculum-table"></table></div></div>',
    { url: 'https://fixture.invalid/xsxk/web/curriculum', runScripts: 'outside-only' }
  );
  const w = dom.window;
  w.scheduleList = [{ teachingClassID: 'OFF_1', KCH: 'B01', KCM: '官方已选', KXH: '01', SKJS: '陈老师', SKDD: '教一-101', SKXQ: '1', KSJC: '1', JSJC: '2', SKZC: '1111111111111111', SKZCMC: '1-16周' }];
  w.notArrangedList = [];
  w.curriculumVue = {
    jcArray: Array.from({ length: 13 }, (_, i) => ({ code: i + 1, name: `第${i + 1}节` })),
    selectedCourseData: [], notArrangedList: [],
    $nextTick: fn => fn(),
  };
  const c1 = core.findCourse('B060205002', sampleRows, 'TJKC', 'batch-1');
  w.localStorage.setItem('july', JSON.stringify(core.serializable({ B060205002: c1 }, {}, { currentBatch: 'batch-1' })));

  try {
    await w.eval(script);
    await sleep(20);
    assert.ok(w.document.getElementById('seu-curriculum-toolbar'));
    assert.match(w.document.getElementById('seu-curriculum-toolbar').textContent, /待选 1 门（3 学分）/);
    const day1P3 = w.curriculumVue.selectedCourseData[2].list.find(td => td.SKXQ === 1);
    assert.equal(day1P3.arr[0].KCM, '电子器件(双语)');

    // Simulate adding a second course in another tab via storage event.
    const c2 = core.findCourse('B060403001', sampleRows, 'TJKC', 'batch-1');
    w.localStorage.setItem('july', JSON.stringify(core.serializable({ B060205002: c1, B060403001: c2 }, {}, { currentBatch: 'batch-1' })));
    w.dispatchEvent(new w.StorageEvent('storage', { key: 'july' }));
    await sleep(10);
    assert.match(w.document.getElementById('seu-curriculum-toolbar').textContent, /待选 2 门（5 学分）/);
  } finally {
    dom.window.close();
  }
});
