// 批次封袋台：多传感完成条件、代次关联与回收口核定引擎
// 纯函数、零依赖。事件形态：
//   ["seal",      bag, gen]
//   ["scan",      bag, gen, label]   // label 为 null/缺省表示标签缺位
//   ["weigh",     bag, gen, value]
//   ["collect",   bag, destination]
//   ["reworkAsk", bag]
//   ["confirmed", destination, bag]
//   ["offer",     bag]

const SITE_STATION = 'station';
const SITE_RECEIVED = 'received';
const SITE_DEPARTED = 'departed';

function fail(message) {
  throw new Error(message);
}

function isPositiveInteger(value) {
  return Number.isInteger(value) && value >= 1;
}

// ---------- 资料校验与归一化 ----------

export function validateCase(raw) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    fail('资料应为对象');
  }
  if (!isPositiveInteger(raw.beds)) fail('beds 应为正整数');
  if (!isPositiveInteger(raw.reworkSlots)) fail('reworkSlots 应为正整数');

  const requests = raw.requests;
  if (requests === null || typeof requests !== 'object' || Array.isArray(requests)) {
    fail('requests 应为对象');
  }
  const specs = new Map();
  for (const [id, spec] of Object.entries(requests)) {
    if (spec === null || typeof spec !== 'object' || Array.isArray(spec)) {
      fail('requests.' + id + ' 应为对象');
    }
    const { mass, label } = spec;
    if (!Array.isArray(mass) || mass.length !== 2 ||
      typeof mass[0] !== 'number' || typeof mass[1] !== 'number' ||
      !Number.isFinite(mass[0]) || !Number.isFinite(mass[1]) ||
      mass[0] > mass[1]) {
      fail('requests.' + id + '.mass 应为 [下限, 上限] 且下限不大于上限');
    }
    if (typeof label !== 'string' || label.length === 0) {
      fail('requests.' + id + '.label 应为非空字符串');
    }
    specs.set(id, { id, massMin: mass[0], massMax: mass[1], label });
  }
  if (specs.size === 0) fail('requests 不能为空');

  const currentSite = raw.currentSite;
  if (currentSite === null || typeof currentSite !== 'object' || Array.isArray(currentSite)) {
    fail('currentSite 应为对象');
  }
  const initialSite = new Map();
  for (const [id, site] of Object.entries(currentSite)) {
    if (!specs.has(id)) fail('currentSite 出现未登记的袋：' + id);
    if (typeof site !== 'string' || site.length === 0) {
      fail('currentSite.' + id + ' 站点非法');
    }
    initialSite.set(id, site);
  }
  for (const id of specs.keys()) {
    if (!initialSite.has(id)) fail('currentSite 缺少袋的初始位置：' + id);
  }
  let onsite = 0;
  for (const site of initialSite.values()) if (site === SITE_STATION) onsite += 1;
  if (onsite > raw.beds) fail('初始在场袋数超过 beds 容量');

  const events = raw.events;
  if (!Array.isArray(events)) fail('events 应为数组');
  events.forEach((event, index) => validateEvent(event, index, specs));

  const branches = new Map();
  if (raw.control !== undefined) {
    if (raw.control === null || typeof raw.control !== 'object' || Array.isArray(raw.control)) {
      fail('control 应为对象');
    }
    for (const [name, payload] of Object.entries(raw.control)) {
      const list = normalizeBranch(payload);
      list.forEach((event, index) => validateEvent(event, 'control.' + name + '[' + index + ']', specs));
      branches.set(name, list);
    }
  }

  return {
    beds: raw.beds,
    reworkSlots: raw.reworkSlots,
    specs,
    initialSite,
    events,
    branches,
  };
}

function normalizeBranch(payload) {
  if (!Array.isArray(payload)) fail('control 分支应为事件或事件数组');
  // 单条事件：第一个元素是字符串；多条事件：数组的数组
  if (payload.length > 0 && typeof payload[0] === 'string') return [payload];
  for (const event of payload) {
    if (!Array.isArray(event) || typeof event[0] !== 'string') {
      fail('control 分支事件形态非法');
    }
  }
  return payload;
}

function validateEvent(event, where, specs) {
  const at = 'events[' + where + ']';
  if (!Array.isArray(event) || event.length === 0) fail(at + ' 不是合法事件');
  const [type, bag] = event;
  const knownBag = (id) => {
    if (!specs.has(id)) fail(at + ' 出现未登记的袋：' + id);
  };
  switch (type) {
    case 'seal':
      if (event.length !== 3) fail(at + ' seal 事件应为 [seal, bag, gen]');
      knownBag(bag);
      if (!isPositiveInteger(event[2])) fail(at + ' gen 应为正整数');
      break;
    case 'scan':
      if (event.length < 3 || event.length > 4) fail(at + ' scan 事件应为 [scan, bag, gen, label?]');
      knownBag(bag);
      if (!isPositiveInteger(event[2])) fail(at + ' gen 应为正整数');
      if (event.length === 4 && event[3] !== null && typeof event[3] !== 'string') {
        fail(at + ' label 应为字符串或 null');
      }
      break;
    case 'weigh':
      if (event.length !== 4) fail(at + ' weigh 事件应为 [weigh, bag, gen, value]');
      knownBag(bag);
      if (!isPositiveInteger(event[2])) fail(at + ' gen 应为正整数');
      if (typeof event[3] !== 'number' || !Number.isFinite(event[3])) {
        fail(at + ' 称重值应为有限数字');
      }
      break;
    case 'collect':
      if (event.length !== 3) fail(at + ' collect 事件应为 [collect, bag, destination]');
      knownBag(bag);
      if (typeof event[2] !== 'string' || event[2].length === 0) fail(at + ' destination 非法');
      break;
    case 'reworkAsk':
      if (event.length !== 2) fail(at + ' reworkAsk 事件应为 [reworkAsk, bag]');
      knownBag(bag);
      break;
    case 'confirmed':
      if (event.length !== 3) fail(at + ' confirmed 事件应为 [confirmed, destination, bag]');
      knownBag(event[2]);
      if (typeof bag !== 'string' || bag.length === 0) fail(at + ' destination 非法');
      break;
    case 'offer':
      if (event.length !== 2) fail(at + ' offer 事件应为 [offer, bag]');
      knownBag(bag);
      break;
    default:
      fail(at + ' 未知事件类型：' + String(type));
  }
}

// ---------- 重放 ----------

function createContext(cfg) {
  const bags = new Map();
  const onsiteBags = new Set();
  for (const [id, spec] of cfg.specs) {
    const site = cfg.initialSite.get(id);
    const bag = {
      id,
      spec,
      site,
      activeGen: null,
      reworkLeft: 1,
      generations: new Map(),
      reworkSlotHeld: false,
      reworkGen: null,
      physicalTraceRequired: false,
      departedSeq: null,
    };
    bags.set(id, bag);
    if (site === SITE_STATION) onsiteBags.add(id);
  }
  return {
    cfg,
    bags,
    onsiteBags,
    // 已安装的袋预占站内动作代次 1..N，反馈用自身安装代次认领
    stationCounter: onsiteBags.size,
    reworkOccupants: new Set(),
    // 每个目的端（接收箱/回收口）按到达顺序排队，confirmed 逐袋接手
    pendingTransfers: new Map(), // destination -> [bagId, ...]
    anomalies: [],
    reworkDecisions: [],
    offerDecisions: [],
  };
}

function generationRecord(bag, gen) {
  let record = bag.generations.get(gen);
  if (!record) {
    record = {
      gen,
      seal: null,
      scan: null,
      weigh: null,
      weightRecheck: false,
      identityRecheck: false,
    };
    bag.generations.set(gen, record);
  }
  return record;
}

function noteAnomaly(ctx, seq, event, kind, bagId, reason) {
  ctx.anomalies.push({ seq, kind, bag: bagId, reason, event });
}

// 反馈类信号必须同时满足：袋仍在场、已在该代次安装、事件代次等于当前动作代次。
function admitFeedback(ctx, seq, event) {
  const [, bagId, gen] = event;
  const bag = ctx.bags.get(bagId);
  if (bag.site !== SITE_STATION) {
    noteAnomaly(ctx, seq, event, 'rejectedFeedback', bagId, 'bagNotOnsite');
    return null;
  }
  if (bag.activeGen === null) {
    // 首次被该袋的反馈认领，建立安装代次
    if (ctx.onsiteBags.size > ctx.cfg.beds) {
      noteAnomaly(ctx, seq, event, 'rejectedFeedback', bagId, 'noFreeBed');
      return null;
    }
    bag.activeGen = gen;
    ctx.stationCounter = Math.max(ctx.stationCounter, gen);
  } else if (bag.activeGen !== gen) {
    // 迟到的上代信号或预支的后代信号：不得与任何袋的证据拼接
    noteAnomaly(ctx, seq, event, 'rejectedFeedback', bagId, 'generationMismatch');
    return null;
  }
  return { bag, record: generationRecord(bag, bag.activeGen) };
}

function applyEvent(ctx, event, seq) {
  const [type, bagId] = event;
  switch (type) {
    case 'seal': {
      const admitted = admitFeedback(ctx, seq, event);
      if (!admitted) return;
      const { bag, record } = admitted;
      record.seal = { seq, gen: bag.activeGen };
      if (bag.reworkSlotHeld && bag.reworkGen === bag.activeGen) {
        // 再次热压完成，返工位释放
        bag.reworkSlotHeld = false;
        bag.reworkGen = null;
        ctx.reworkOccupants.delete(bag.id);
      }
      return;
    }
    case 'scan': {
      const admitted = admitFeedback(ctx, seq, event);
      if (!admitted) return;
      const { bag, record } = admitted;
      const label = event.length === 4 ? event[3] : null;
      if (label === null || label === undefined) {
        record.identityRecheck = true;
        record.scan = { seq, ok: false, reason: 'labelMissing' };
      } else if (label !== bag.spec.label) {
        record.identityRecheck = true;
        record.scan = { seq, ok: false, reason: 'labelMismatch', got: label };
      } else {
        record.scan = { seq, ok: true, label };
      }
      return;
    }
    case 'weigh': {
      const admitted = admitFeedback(ctx, seq, event);
      if (!admitted) return;
      const { bag, record } = admitted;
      const value = event[3];
      const inTolerance = value >= bag.spec.massMin && value <= bag.spec.massMax;
      if (!inTolerance) record.weightRecheck = true;
      record.weigh = { seq, ok: inTolerance, inTolerance, value };
      return;
    }
    case 'collect': {
      const destination = event[2];
      const bag = ctx.bags.get(bagId);
      if (bag.site !== SITE_STATION) {
        noteAnomaly(ctx, seq, event, 'rejectedCollect', bagId, 'bagNotOnsite');
        return;
      }
      bag.site = destination;
      ctx.onsiteBags.delete(bagId);
      const queue = ctx.pendingTransfers.get(destination) ?? [];
      queue.push(bagId);
      ctx.pendingTransfers.set(destination, queue);
      if (bag.reworkSlotHeld) {
        bag.reworkSlotHeld = false;
        bag.reworkGen = null;
        ctx.reworkOccupants.delete(bagId);
      }
      return;
    }
    case 'reworkAsk': {
      const bag = ctx.bags.get(bagId);
      if (bag.site !== SITE_STATION) {
        if (ctx.pendingTransfers.has(bag.site)) bag.physicalTraceRequired = true;
        ctx.reworkDecisions.push({ seq, bag: bagId, approved: false, reason: 'bagNotOnsite' });
        return;
      }
      if (ctx.reworkOccupants.size >= ctx.cfg.reworkSlots) {
        ctx.reworkDecisions.push({ seq, bag: bagId, approved: false, reason: 'reworkSlotBusy' });
        return;
      }
      if (bag.reworkLeft <= 0) {
        ctx.reworkDecisions.push({ seq, bag: bagId, approved: false, reason: 'noReworkQuota' });
        return;
      }
      bag.reworkLeft -= 1;
      ctx.stationCounter += 1;
      bag.activeGen = ctx.stationCounter;
      bag.reworkSlotHeld = true;
      bag.reworkGen = bag.activeGen;
      ctx.reworkOccupants.add(bagId);
      generationRecord(bag, bag.activeGen);
      ctx.reworkDecisions.push({ seq, bag: bagId, approved: true, newGen: bag.activeGen });
      return;
    }
    case 'confirmed': {
      const destination = event[1];
      const confirmedBag = event[2];
      const queue = ctx.pendingTransfers.get(destination);
      if (!queue || queue[0] !== confirmedBag) {
        noteAnomaly(ctx, seq, event, 'rejectedConfirm', confirmedBag, 'noPendingTransfer');
        return;
      }
      queue.shift();
      if (queue.length === 0) ctx.pendingTransfers.delete(destination);
      ctx.bags.get(confirmedBag).site = SITE_RECEIVED;
      return;
    }
    case 'offer': {
      const bag = ctx.bags.get(bagId);
      if (bag.site !== SITE_STATION) {
        ctx.offerDecisions.push({ seq, bag: bagId, approved: false, reason: 'bagNotOnsite' });
        return;
      }
      const missing = [];
      const record = bag.activeGen === null ? null : bag.generations.get(bag.activeGen);
      if (!record || record.seal === null) missing.push('seal');
      if (!record || record.scan === null || record.scan.ok !== true) missing.push('scan');
      if (!record || record.weigh === null || record.weigh.ok !== true) missing.push('weigh');
      if (record?.weightRecheck) missing.push('weightRecheck');
      if (record?.identityRecheck) missing.push('identityRecheck');
      if (missing.length > 0) {
        ctx.offerDecisions.push({ seq, bag: bagId, approved: false, reason: 'evidenceIncomplete', missing });
        return;
      }
      bag.site = SITE_DEPARTED;
      bag.departedSeq = seq;
      ctx.onsiteBags.delete(bagId);
      if (bag.reworkSlotHeld) {
        bag.reworkSlotHeld = false;
        bag.reworkGen = null;
        ctx.reworkOccupants.delete(bagId);
      }
      ctx.offerDecisions.push({ seq, bag: bagId, approved: true });
      return;
    }
    default:
      noteAnomaly(ctx, seq, event, 'rejectedEvent', bagId, 'unknownType');
  }
}

// 分支注入：掉线窗口的迟到信号与现场动作都在实物移动（首个 collect）前应用，
// 确保信号在袋仍在场时按动作代次判定，不与后来袋的证据拼接。
function injectBranch(events, branchEvents) {
  const index = events.findIndex((event) => event[0] === 'collect');
  if (index === -1) return [...events, ...branchEvents];
  return [...events.slice(0, index), ...branchEvents, ...events.slice(index)];
}

// ---------- 判定与报告 ----------

function qualityOf(bag) {
  if (bag.activeGen === null) return 'incomplete';
  const record = bag.generations.get(bag.activeGen);
  if (!record) return 'incomplete';
  if (record.identityRecheck || record.weightRecheck) return 'quarantine';
  const complete = record.seal !== null &&
    record.scan !== null && record.scan.ok === true &&
    record.weigh !== null && record.weigh.ok === true;
  if (complete) return 'complete';
  if (record.weigh !== null && record.weigh.ok === true) return 'pendingVerify';
  return 'incomplete';
}

function generationSummary(record) {
  const evidenceComplete = !record.identityRecheck && !record.weightRecheck &&
    record.seal !== null &&
    record.scan !== null && record.scan.ok === true &&
    record.weigh !== null && record.weigh.ok === true;
  return {
    gen: record.gen,
    seal: record.seal,
    scan: record.scan,
    weigh: record.weigh,
    weightRecheck: record.weightRecheck,
    identityRecheck: record.identityRecheck,
    evidenceComplete,
    hasValidMass: record.weigh !== null && record.weigh.ok === true,
  };
}

function describeBag(bag) {
  const qualityStatus = qualityOf(bag);
  const generations = {};
  for (const [gen, record] of bag.generations) {
    generations[String(gen)] = generationSummary(record);
  }
  return {
    id: bag.id,
    site: bag.site,
    activeGen: bag.activeGen,
    reworkLeft: bag.reworkLeft,
    reworkable: bag.site === SITE_STATION && bag.reworkLeft > 0,
    qualityStatus,
    evidenceComplete: qualityStatus === 'complete',
    arrivedOtherStation: bag.site === SITE_DEPARTED,
    physicalTraceRequired: bag.physicalTraceRequired,
    generations,
  };
}

function buildReport(ctx, branch, injectedCount) {
  const bags = [...ctx.bags.values()].map(describeBag);
  const slotFree = ctx.reworkOccupants.size < ctx.cfg.reworkSlots;

  const queries = {
    completed: bags
      .filter((bag) => bag.evidenceComplete &&
        (bag.site === SITE_DEPARTED || bag.site === SITE_RECEIVED))
      .map((bag) => bag.id),
    arrivedOtherStation: bags.filter((bag) => bag.arrivedOtherStation).map((bag) => bag.id),
    quarantined: bags.filter((bag) => bag.qualityStatus === 'quarantine').map((bag) => bag.id),
    pendingVerify: bags.filter((bag) => bag.qualityStatus === 'pendingVerify').map((bag) => bag.id),
    reworkable: bags.filter((bag) => bag.reworkable).map((bag) => bag.id),
    reworkableNow: bags
      .filter((bag) => bag.reworkable && slotFree)
      .map((bag) => bag.id),
    physicalTrace: [...ctx.pendingTransfers.values()].flat(),
  };

  const pendingObject = {};
  for (const [destination, queue] of ctx.pendingTransfers) pendingObject[destination] = queue;

  return {
    branch,
    injectedEvents: injectedCount,
    resources: {
      beds: {
        capacity: ctx.cfg.beds,
        occupied: [...ctx.onsiteBags],
        free: ctx.cfg.beds - ctx.onsiteBags.size,
      },
      reworkSlots: {
        capacity: ctx.cfg.reworkSlots,
        occupied: [...ctx.reworkOccupants],
        free: ctx.cfg.reworkSlots - ctx.reworkOccupants.size,
      },
      pendingTransfers: pendingObject,
    },
    bags: Object.fromEntries(bags.map((bag) => [bag.id, bag])),
    queries,
    anomalies: ctx.anomalies,
    reworkDecisions: ctx.reworkDecisions,
    offerDecisions: ctx.offerDecisions,
  };
}

export function replay(raw, options = {}) {
  const cfg = validateCase(raw);
  const branch = options.branch ?? null;
  let stream = cfg.events;
  let injectedCount = 0;
  if (branch !== null) {
    const branchEvents = cfg.branches.get(branch);
    if (!branchEvents) fail('未知 control 分支：' + branch);
    stream = injectBranch(cfg.events, branchEvents);
    injectedCount = branchEvents.length;
  }
  const ctx = createContext(cfg);
  stream.forEach((event, seq) => applyEvent(ctx, event, seq));
  return buildReport(ctx, branch ?? 'base', injectedCount);
}

export function replayAll(raw) {
  const cfg = validateCase(raw);
  const reports = { base: replay(raw) };
  for (const name of cfg.branches.keys()) {
    reports[name] = replay(raw, { branch: name });
  }
  return reports;
}

export { injectBranch, qualityOf };
