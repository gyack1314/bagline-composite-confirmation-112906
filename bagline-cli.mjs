#!/usr/bin/env node
// 本地设备接入/判定/返工工具的命令行入口（零依赖）。
// 用法：
//   node bagline-cli.mjs                         重放基线与全部 control 分支
//   node bagline-cli.mjs --case <文件或目录>      指定资料（默认 inputs/case.json）
//   node bagline-cli.mjs --branch <名称>          只重放指定分支（base 为基线）
//   node bagline-cli.mjs --query <名称>           只输出查询范围
//        completed | arrived | quarantined | pendingVerify |
//        reworkable | reworkableNow | physicalTrace
import { readFile } from 'node:fs/promises';
import { basename, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { replay, replayAll, validateCase } from './bagline-engine.mjs';

const QUERY_KEYS = {
  completed: 'completed',
  arrived: 'arrivedOtherStation',
  quarantined: 'quarantined',
  pendingVerify: 'pendingVerify',
  reworkable: 'reworkable',
  reworkableNow: 'reworkableNow',
  physicalTrace: 'physicalTrace',
};

function parseArgs(argv) {
  const args = { casePath: null, branch: null, query: null };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === '--case' || flag === '--branch' || flag === '--query') {
      const value = argv[i + 1];
      if (value === undefined) throw new Error('参数 ' + flag + ' 缺少取值');
      if (flag === '--case') args.casePath = value;
      if (flag === '--branch') args.branch = value;
      if (flag === '--query') args.query = value;
      i += 1;
    } else if (flag === '--help' || flag === '-h') {
      args.help = true;
    } else {
      throw new Error('未知参数：' + flag);
    }
  }
  if (args.query && !Object.hasOwn(QUERY_KEYS, args.query)) {
    throw new Error('未知查询：' + args.query + '；可选：' + Object.keys(QUERY_KEYS).join(', '));
  }
  return args;
}

async function loadCase(casePath) {
  let path = casePath;
  if (path === null) {
    path = resolve(new URL('./inputs/case.json', import.meta.url).pathname);
  } else {
    path = resolve(path);
  }
  const text = await readFile(path, 'utf8');
  return { raw: JSON.parse(text), source: basename(path) };
}

function printReport(report, query) {
  if (query) {
    const key = QUERY_KEYS[query];
    console.log(JSON.stringify({ branch: report.branch, query, bags: report.queries[key] }, null, 2));
    return;
  }
  console.log(JSON.stringify(report, null, 2));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (args.help) {
    console.log('用法：node bagline-cli.mjs [--case <文件|目录>] [--branch <名称>] [--query <名称>]');
    return;
  }
  const { raw, source } = await loadCase(args.casePath);
  validateCase(raw);
  if (args.branch) {
    printReport(replay(raw, { branch: args.branch === 'base' ? null : args.branch }), args.query);
    return;
  }
  const reports = replayAll(raw);
  if (args.query) {
    const key = QUERY_KEYS[args.query];
    const scoped = Object.fromEntries(
      Object.entries(reports).map(([name, report]) => [name, report.queries[key]]));
    console.log(JSON.stringify({ source, query: args.query, branches: scoped }, null, 2));
    return;
  }
  console.log(JSON.stringify({ source, reports }, null, 2));
}

const invoked = process.argv[1] &&
  pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invoked) {
  try {
    await main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
