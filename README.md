# 批次封袋台的多传感完成条件与回收口核定

只用合成纸袋。压合 seal、读码 scan、质量 weigh、实物移动 collect 独立上报。reworkLeft 每袋从 1 起，回收端 confirmed 代表实物接手。control 下的分支分别重放，onsiteA 在 collect 前应用。返工使用工位且分配新的动作代次，已转运的不能重新排回台内。

资料目录 inputs 包含 case.json。资料入口只检查文件和 JSON 外层格式；领域校验在引擎内完成。

## 判定模型

- **动作代次关联实际安装**：每只袋在某台设备上的安装有自己的动作代次。反馈（seal/scan/weigh）只在“袋仍在场、已在该代次安装、事件代次等于当前代次”时被采纳；代次不符的信号判为迟到/错挂并整条拒收，绝不与后来袋的同类型信号拼接——即使标签字符串相同（`sameLabelWrongInstall`）也以代次/安装为准。
- **三类证据**：
  - `seal`：包装热压确认；
  - `scan`：身份。标签缺位（labelMissing）或与当批标签不符（labelMismatch）都会置 `identityRecheck`，要求整袋身份复核；
  - `weigh`：质量。读数落在该批 `mass` 闭区间之外时置 `weightRecheck`，要求重量复检。
- **袋状态**：
  - `complete`：当前代次三类证据齐备且无复检标记；只有 `offer` 成功的完整袋才 `arrivedOtherStation`；
  - `pendingVerify`：质量证据有效但包装/身份未齐，留台待验，不计为已到另一站；
  - `quarantine`：触发重量或身份复检；
  - `incomplete`：证据不足。
- **资源**：`beds` 是装袋台可同时留袋的床位数；`reworkSlots` 是返工工位数（再次热压完成或袋离场时释放）；每个接收端（回收口/接收箱）维护待确认队列，`confirmed` 按到达顺序逐袋接手，未确认期间登记在 `physicalTrace` 并要求查物理去向。
- **返工**：只有“仍在现场 + `reworkLeft > 0` + 有空闲返工工位”的申请才批准；批准后扣额度、占用工位并分配新的动作代次。已 `collect` 的袋软件无法退回台内，其申请被拒（`bagNotOnsite`）并标记需查物理去向。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。

## 判定与返工工具

`bagline-engine.mjs` 是零依赖纯引擎：`replay(raw, { branch })` 重放单条线，`replayAll(raw)` 对基线和 `control` 下每个分支独立重放。`bagline-cli.mjs` 提供本地命令入口：

```sh
# 基线 + 全部分支的完整报告
npm run replay

# 只看一个分支（base 为基线）
node bagline-cli.mjs --branch onsiteA

# 按真实接收查询完成、隔离与仍可重做的范围
node bagline-cli.mjs --query completed       # 证据完整且已送达/已接收
node bagline-cli.mjs --query arrived         # 已 offer 到达另一站
node bagline-cli.mjs --query quarantined     # 隔离待复检
node bagline-cli.mjs --query pendingVerify   # 留台待验
node bagline-cli.mjs --query reworkable      # 仍在现场且有重做额度
node bagline-cli.mjs --query reworkableNow   # 同时有空闲返工工位
node bagline-cli.mjs --query physicalTrace   # 已移动但未确认接收，需查物理去向

# 指定另一份资料文件
node bagline-cli.mjs --case /path/to/case.json
```

报告包含每只袋的分代证据、质量状态、返工额度、资源占用（床位/返工工位/待确认队列）、异常台账以及返工与发袋的批准记录。
