import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { test } from 'node:test';
import { injectBranch, replay, replayAll, validateCase } from './bagline-engine.mjs';
import { inspectInputs } from './inspect-inputs.mjs';

const cli = fileURLToPath(new URL('./bagline-cli.mjs', import.meta.url));

function makeCase(overrides = {}) {
  return {
    beds: 2,
    reworkSlots: 1,
    requests: {
      A: { mass: [8, 10], label: 'S' },
      B: { mass: [8, 10], label: 'T' },
    },
    events: [],
    currentSite: { A: 'station', B: 'station' },
    ...overrides,
  };
}

const completeA = [
  ['seal', 'A', 1],
  ['scan', 'A', 1, 'S'],
  ['weigh', 'A', 1, 9],
];
const completeB = [
  ['seal', 'B', 2],
  ['scan', 'B', 2, 'T'],
  ['weigh', 'B', 2, 10],
];

// ---------- 内置 case：基线与分支重放 ----------

test('内置资料基线：迟到的上代称重不与后来袋拼接，B 独立完成并送达', () => {
  const raw = {
    beds: 2,
    reworkSlots: 1,
    requests: {
      A: { mass: [8, 10], label: 'S' },
      B: { mass: [8, 10], label: 'T' },
    },
    events: [
      ['seal', 'A', 1], ['scan', 'A', 1, 'S'], ['weigh', 'A', 2, 9],
      ['seal', 'B', 2], ['scan', 'B', 2, 'T'], ['weigh', 'B', 2, 10],
      ['collect', 'A', 'recycle'], ['reworkAsk', 'A'],
      ['confirmed', 'recycle', 'A'], ['offer', 'B'],
    ],
    currentSite: { A: 'station', B: 'station' },
  };
  const report = replay(raw);

  // weigh A/2 代次不符，被拒收；B 的称重只能是自己那条
  const rejected = report.anomalies.filter((a) => a.kind === 'rejectedFeedback');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason, 'generationMismatch');
  assert.equal(report.bags.B.generations['2'].weigh.value, 10);
  assert.equal(report.bags.A.generations['1'].weigh, null);
  assert.deepEqual(Object.keys(report.bags.A.generations), ['1']);
  // confirmed 正确接手，待接收队列清空
  assert.equal(report.anomalies.some((a) => a.reason === 'noPendingTransfer'), false);
  assert.deepEqual(report.resources.pendingTransfers, {});

  // A 已 collect 但未完成；返工申请被拒并要求查物理去向
  assert.equal(report.bags.A.site, 'received');
  assert.equal(report.bags.A.evidenceComplete, false);
  assert.equal(report.bags.A.reworkable, false);
  assert.equal(report.bags.A.physicalTraceRequired, true);
  assert.deepEqual(report.reworkDecisions, [
    { seq: 7, bag: 'A', approved: false, reason: 'bagNotOnsite' },
  ]);

  // B 证据完整、offer 成功，才算到达另一站
  assert.equal(report.bags.B.qualityStatus, 'complete');
  assert.equal(report.bags.B.arrivedOtherStation, true);
  assert.deepEqual(report.queries.completed, ['B']);
  assert.deepEqual(report.queries.arrivedOtherStation, ['B']);
  assert.deepEqual(report.offerDecisions, [{ seq: 9, bag: 'B', approved: true }]);
});

test('sameLabelWrongInstall：标签字符串相同但安装代次不符，仍整条拒收且不触发误判', () => {
  const raw = makeCase({
    events: [
      ['seal', 'A', 1], ['scan', 'A', 1, 'S'], ['weigh', 'A', 1, 9],
      ['seal', 'B', 2], ['scan', 'B', 2, 'T'], ['weigh', 'B', 2, 10],
      ['offer', 'B'],
    ],
    control: { sameLabelWrongInstall: ['scan', 'A', 2, 'S'] },
  });
  const report = replay(raw, { branch: 'sameLabelWrongInstall' });

  const rejected = report.anomalies.filter((a) => a.kind === 'rejectedFeedback');
  const wrongInstall = rejected.find((a) => a.event[0] === 'scan');
  assert.ok(wrongInstall, '应拒收迟到的错装扫描');
  assert.equal(wrongInstall.reason, 'generationMismatch');
  // 不产生第二代证据，也不把它算成标签错误
  assert.deepEqual(Object.keys(report.bags.A.generations), ['1']);
  assert.equal(report.bags.A.generations['1'].identityRecheck, false);
});

test('onsiteA：现场返工获批并分配新动作代次；新代次下的迟到信号继续拒收', () => {
  const raw = makeCase({
    events: [
      ['seal', 'A', 1], ['scan', 'A', 1, 'S'], ['weigh', 'A', 2, 9],
      ['seal', 'B', 2], ['scan', 'B', 2, 'T'], ['weigh', 'B', 2, 10],
      ['collect', 'A', 'recycle'], ['reworkAsk', 'A'],
      ['confirmed', 'recycle', 'A'], ['offer', 'B'],
    ],
    control: {
      onsiteA: [
        ['weigh', 'A', 1, 9],
        ['reworkAsk', 'A'],
      ],
    },
  });
  const report = replay(raw, { branch: 'onsiteA' });

  // 注入的称重让第一代证据完整；返工获批，新代次独立、额度归零
  const A = report.bags.A;
  assert.equal(A.generations['1'].evidenceComplete, true);
  assert.equal(A.reworkLeft, 0);
  assert.equal(A.activeGen, 3);
  assert.ok(A.generations['3']);
  assert.equal(A.generations['3'].evidenceComplete, false);
  assert.deepEqual(report.reworkDecisions, [
    { seq: 7, bag: 'A', approved: true, newGen: 3 },
    { seq: 9, bag: 'A', approved: false, reason: 'bagNotOnsite' },
  ]);

  // 原 weigh A/2 在第一代与新代次下都无家可归
  assert.deepEqual(
    report.anomalies.filter((a) => a.kind === 'rejectedFeedback').map((a) => a.reason),
    ['generationMismatch'],
  );
  // 已转运袋不能被软件排回台内
  assert.equal(A.site, 'received');
  assert.equal(A.reworkable, false);
  // B 不受影响，继续完成送达
  assert.equal(report.bags.B.arrivedOtherStation, true);
});

test('replayAll 对基线与每个 control 分支独立重放', async () => {
  const raw = JSON.parse(
    await readFileBuiltinCase(),
  );
  const reports = replayAll(raw);
  assert.deepEqual(Object.keys(reports).sort(), ['base', 'onsiteA', 'sameLabelWrongInstall']);
  for (const report of Object.values(reports)) {
    assert.equal(report.bags.B.arrivedOtherStation, true);
  }
});

async function readFileBuiltinCase() {
  const { readFile } = await import('node:fs/promises');
  return readFile(new URL('./inputs/case.json', import.meta.url), 'utf8');
}

// ---------- 三类反馈与复检判定 ----------

test('称重超出当批允许区间：重量复检并隔离，offer 被拒', () => {
  const raw = makeCase({
    events: [
      ['seal', 'A', 1], ['scan', 'A', 1, 'S'], ['weigh', 'A', 1, 12],
      ['offer', 'A'],
    ],
  });
  const report = replay(raw);
  assert.equal(report.bags.A.generations['1'].weightRecheck, true);
  assert.equal(report.bags.A.qualityStatus, 'quarantine');
  assert.deepEqual(report.queries.quarantined, ['A']);
  assert.equal(report.offerDecisions[0].approved, false);
  assert.ok(report.offerDecisions[0].missing.includes('weightRecheck'));
  assert.equal(report.bags.A.arrivedOtherStation, false);
});

test('标签缺位与标签错误：分别记录缺位/不符并要求整袋身份复核', () => {
  const missing = replay(makeCase({
    events: [['seal', 'A', 1], ['scan', 'A', 1]],
  }));
  assert.equal(missing.bags.A.generations['1'].identityRecheck, true);
  assert.deepEqual(missing.bags.A.generations['1'].scan, { seq: 1, ok: false, reason: 'labelMissing' });
  assert.equal(missing.bags.A.qualityStatus, 'quarantine');

  const wrong = replay(makeCase({
    events: [['seal', 'A', 1], ['scan', 'A', 1, 'X']],
  }));
  assert.equal(wrong.bags.A.generations['1'].identityRecheck, true);
  assert.equal(wrong.bags.A.generations['1'].scan.reason, 'labelMismatch');
});

test('质量证据足够但包装未确认：留验 pendingVerify，不得计为到达另一站', () => {
  const raw = makeCase({
    events: [['seal', 'A', 1], ['weigh', 'A', 1, 9], ['offer', 'A']],
  });
  const report = replay(raw);
  assert.equal(report.bags.A.qualityStatus, 'pendingVerify');
  assert.deepEqual(report.queries.pendingVerify, ['A']);
  assert.equal(report.bags.A.arrivedOtherStation, false);
  assert.equal(report.offerDecisions[0].approved, false);
  assert.deepEqual(report.offerDecisions[0].missing, ['scan']);
});

test('迟到称重不能与后来袋的同一信号拼在一起', () => {
  const raw = makeCase({
    events: [
      ['seal', 'A', 1],
      ['seal', 'B', 2], ['weigh', 'B', 2, 8.5],
      ['weigh', 'A', 2, 9.9],
    ],
  });
  const report = replay(raw);
  assert.equal(report.bags.B.generations['2'].weigh.value, 8.5);
  assert.equal(report.bags.A.generations['1'].weigh, null);
  assert.deepEqual(report.anomalies.map((a) => a.reason), ['generationMismatch']);
  assert.equal(report.anomalies[0].bag, 'A');
});

// ---------- 工位与回收口资源 ----------

test('装袋台可同时留两只袋：床位占用随 collect/offer 释放', () => {
  const raw = makeCase({ events: [...completeA, ...completeB] });
  const held = replay(raw);
  assert.deepEqual(held.resources.beds.occupied.sort(), ['A', 'B']);
  assert.equal(held.resources.beds.free, 0);

  const freed = replay(makeCase({ events: [...completeA, ...completeB, ['offer', 'B']] }));
  assert.deepEqual(freed.resources.beds.occupied, ['A']);
  assert.equal(freed.resources.beds.free, 1);
});

test('回收口是占用资源：未确认前排队待查，confirmed 按到达顺序逐袋接手', () => {
  const raw = makeCase({
    events: [
      ...completeA, ...completeB,
      ['collect', 'A', 'recycle'],
      ['collect', 'B', 'recycle'],
      ['confirmed', 'recycle', 'A'],
    ],
  });
  const report = replay(raw);
  assert.deepEqual(report.resources.pendingTransfers, { recycle: ['B'] });
  assert.deepEqual(report.queries.physicalTrace, ['B']);
  assert.equal(report.bags.A.site, 'received');
  assert.equal(report.bags.B.site, 'recycle');

  // 确认顺序与到达顺序不符时拒收，队列不变
  const outOfOrder = replay(makeCase({
    events: [
      ...completeA, ...completeB,
      ['collect', 'A', 'recycle'],
      ['collect', 'B', 'recycle'],
      ['confirmed', 'recycle', 'B'],
    ],
  }));
  assert.equal(outOfOrder.anomalies[0].reason, 'noPendingTransfer');
  assert.deepEqual(outOfOrder.resources.pendingTransfers, { recycle: ['A', 'B'] });
});

test('confirmed 与待接收袋不符时拒收，不改变资源状态', () => {
  const raw = makeCase({
    events: [...completeA, ['collect', 'A', 'recycle'], ['confirmed', 'recycle', 'B']],
  });
  const report = replay(raw);
  assert.equal(report.anomalies[0].reason, 'noPendingTransfer');
  assert.deepEqual(report.resources.pendingTransfers, { recycle: ['A'] });
});

test('返工资源：只有现场且有额度的袋能再次热压，工位满与额度耗尽都被拒', () => {
  const raw = makeCase({
    beds: 1,
    requests: { A: { mass: [8, 10], label: 'S' } },
    currentSite: { A: 'station' },
    events: [
      ['reworkAsk', 'A'],              // 批准，占用返工位，新代次 2
      ['reworkAsk', 'A'],              // 工位忙
      ['seal', 'A', 2],                // 再次热压完成，释放工位
      ['reworkAsk', 'A'],              // 额度已耗尽
    ],
  });
  const report = replay(raw);
  assert.deepEqual(report.reworkDecisions, [
    { seq: 0, bag: 'A', approved: true, newGen: 2 },
    { seq: 1, bag: 'A', approved: false, reason: 'reworkSlotBusy' },
    { seq: 3, bag: 'A', approved: false, reason: 'noReworkQuota' },
  ]);
  assert.equal(report.resources.reworkSlots.free, 1);
  assert.equal(report.bags.A.reworkLeft, 0);
  assert.deepEqual(report.queries.reworkable, []);
});

test('两个返工工位时现场有额度的袋都可进入 reworkableNow', () => {
  const raw = makeCase({
    reworkSlots: 2,
    events: [['reworkAsk', 'A']],
  });
  const report = replay(raw);
  assert.deepEqual(report.queries.reworkable, ['B']);
  assert.deepEqual(report.queries.reworkableNow, ['B']);
  assert.deepEqual(report.resources.reworkSlots.occupied, ['A']);
});

test('已投入回收未确认时返工申请被拒并登记物理去向，确认后仍不可软件重做', () => {
  const raw = makeCase({
    events: [...completeA, ['collect', 'A', 'recycle'], ['reworkAsk', 'A']],
  });
  const report = replay(raw);
  assert.equal(report.reworkDecisions[0].approved, false);
  assert.equal(report.bags.A.physicalTraceRequired, true);
  assert.deepEqual(report.queries.physicalTrace, ['A']);
});

test('独立且证据完整的袋不受邻袋异常影响，可继续送达', () => {
  const raw = makeCase({
    events: [
      ['seal', 'A', 1], ['scan', 'A', 1], // A 标签缺位被隔离
      ...completeB,
      ['offer', 'B'],
    ],
  });
  const report = replay(raw);
  assert.deepEqual(report.queries.quarantined, ['A']);
  assert.equal(report.bags.B.arrivedOtherStation, true);
  assert.deepEqual(report.queries.completed, ['B']);
});

test('证据完整的袋经回收口确认接收后进入 completed，但不算到达另一站', () => {
  const raw = makeCase({
    events: [...completeA, ['collect', 'A', 'recycle'], ['confirmed', 'recycle', 'A']],
  });
  const report = replay(raw);
  assert.equal(report.bags.A.site, 'received');
  assert.deepEqual(report.queries.completed, ['A']);
  assert.deepEqual(report.queries.arrivedOtherStation, []);
  assert.deepEqual(report.queries.physicalTrace, []);
});

// ---------- 分支注入策略与校验 ----------

test('注入策略：control 分支事件统一插到首个 collect（实物移动）之前', () => {
  const base = [['seal', 'A', 1], ['collect', 'A', 'recycle']];
  assert.deepEqual(
    injectBranch(base, [['weigh', 'A', 1, 9]]),
    [['seal', 'A', 1], ['weigh', 'A', 1, 9], ['collect', 'A', 'recycle']],
  );
  assert.deepEqual(
    injectBranch(base, [['weigh', 'A', 1, 9], ['reworkAsk', 'A']]),
    [
      ['seal', 'A', 1],
      ['weigh', 'A', 1, 9], ['reworkAsk', 'A'],
      ['collect', 'A', 'recycle'],
    ],
  );
  // 没有实物移动事件时追加到末尾
  assert.deepEqual(
    injectBranch([['seal', 'A', 1]], [['weigh', 'A', 1, 9]]),
    [['seal', 'A', 1], ['weigh', 'A', 1, 9]],
  );
});

test('资料校验覆盖容量、区间、未知袋与未知事件', () => {
  assert.throws(() => validateCase(makeCase({ beds: 0 })), /beds/);
  assert.throws(() => validateCase(makeCase({
    requests: { A: { mass: [10, 8], label: 'S' }, B: { mass: [8, 10], label: 'T' } },
  })), /mass/);
  assert.throws(() => validateCase(makeCase({
    events: [['seal', 'C', 1]],
  })), /未登记/);
  assert.throws(() => validateCase(makeCase({
    events: [['teleport', 'A']],
  })), /未知事件类型/);
  assert.throws(() => validateCase(makeCase({
    currentSite: { A: 'station' },
  })), /currentSite 缺少/);
  assert.throws(() => validateCase(makeCase({
    beds: 1,
  })), /超过 beds/);
});

test('内置 case.json 可通过完整校验', async () => {
  const raw = JSON.parse(await readFileBuiltinCase());
  assert.doesNotThrow(() => validateCase(raw));
  const files = await inspectInputs();
  assert.deepEqual(files.map((file) => file.name), ['case.json']);
});

// ---------- CLI 冒烟 ----------

test('CLI：默认全量重放、分支与查询参数、非法参数退出码', () => {
  const all = spawnSync(process.execPath, [cli], { encoding: 'utf8' });
  assert.equal(all.status, 0, all.stderr);
  const payload = JSON.parse(all.stdout);
  assert.deepEqual(Object.keys(payload.reports).sort(), ['base', 'onsiteA', 'sameLabelWrongInstall']);

  const branch = spawnSync(process.execPath, [cli, '--branch', 'base'], { encoding: 'utf8' });
  assert.equal(branch.status, 0, branch.stderr);
  assert.equal(JSON.parse(branch.stdout).branch, 'base');

  const query = spawnSync(process.execPath, [cli, '--query', 'reworkable'], { encoding: 'utf8' });
  assert.equal(query.status, 0, query.stderr);
  assert.ok('branches' in JSON.parse(query.stdout));

  const bad = spawnSync(process.execPath, [cli, '--query', 'nope'], { encoding: 'utf8' });
  assert.equal(bad.status, 1);
  assert.match(bad.stderr, /未知查询/);
});
