# 批次封袋台的多传感完成条件与回收口核定

只用合成纸袋。压合 seal、读码 scan、质量 weigh、实物移动 collect 独立上报。reworkLeft 每袋从 1 起，回收端 confirmed 代表实物接手。 control 下的分支分别重放，onsiteA 在 collect 前应用。返工使用工位且分配新的动作代次，已转运的不能重新排回台内。

资料目录 inputs 包含 case.json。资料入口只检查文件和 JSON 外层格式。

## 本地运行

使用 Node.js 22 和 npm 安装锁定环境、检查资料并运行测试。

```sh
npm ci --ignore-scripts --no-audit --no-fund
node inspect-inputs.mjs
npm test
```

可向检查入口传入另一个资料目录。输出包含相对文件名及字节数，错误会附上文件名。
