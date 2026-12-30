# jet-sql-parser

[![npm version](https://img.shields.io/npm/v/jet-sql-parser.svg)](https://www.npmjs.com/package/jet-sql-parser)
[![npm downloads](https://img.shields.io/npm/dm/jet-sql-parser.svg)](https://www.npmjs.com/package/jet-sql-parser)
[![license](https://img.shields.io/npm/l/jet-sql-parser.svg)](./LICENSE)
[![node](https://img.shields.io/node/v/jet-sql-parser.svg)](./package.json)

> 从一条 `SELECT` 语句中稳健地切出 `FROM` / `WHERE` / `ORDER BY`，专治 MS Access 风格 SQL。

**jet-sql-parser** 是一个零依赖、不构建 AST 的轻量 SQL 子句抽取工具。它不校验语法、不重写 SQL，只负责把一条查询里你会用到的片段原样切出来，并且保证**不会被子查询、字符串常量、注释、带引号的标识符误导**。

```js
const { extractSQLClauses } = require('jet-sql-parser');

extractSQLClauses(`
  SELECT [客户] AS c FROM Qry_Bill AS b
  WHERE b.billDate >= #2026-01-01# AND b.remark <> 'order by'
  ORDER BY b.billID DESC;
`);
// {
//   fromTarget: 'Qry_Bill',
//   whereCondition: "b.billDate >= #2026-01-01# AND b.remark <> 'order by'",
//   orderBy: 'b.billID DESC'
// }
```

## 特性

- **只认顶层关键字**：括号内的子查询、`-- 注释`、`/* 注释 */`、`'字符串'`、`[方括号]`、`"双引号"`、`` `反引号` `` 里的同名关键字（如 `'where'`、`[order by]`）不会被误判成子句起点。
- **MS Access 友好**：支持 `[dbo].[视图名]`、`[a]]b]`、`#yyyy-mm-dd#` 日期常量、`WITH OWNERACCESS OPTION` 结尾子句、`TOP n` 等 Access 写法。
- **子查询递归解包**：`FROM (SELECT ... FROM 内层视图) AS t` 会递归取到最内层数据视图名，支持多层嵌套与 `FROM ((SELECT ...))`。
- **日期范围语义化**：`extractWhereDateRanges()` 把 `WHERE` 里的日期条件聚合成可直接展示的文案，如 `**购进日期** 2026-01-01 至 2026-12-31`。
- **日期谓词结构化**：`extractWhereDatePredicates()` 按出现顺序逐条返回 `WHERE` 中未归并的日期谓词 `{ field, op, value }`，不聚合、不换算、不去重，适合逐条比对与校验。
- **等值/模糊谓词结构化**：`extractWhereMatchPredicates()` 按出现顺序逐条返回 `WHERE` 中 `[字段] LIKE /= 字面量` 的匹配谓词 `{ field, key, op, value }`，适合校验同一字段是否被写入多个不同条件值。
- **聚合结构判定**：`hasAggregateStructure()` 判断 SQL 是否含顶层 `GROUP BY` / `HAVING` 或聚合函数（`SUM` / `COUNT` / `AVG` / `MAX` / `MIN`），用于区分明细查询与汇总查询。
- **SELECT 前缀定位**：`matchSelectPrefix()` 兼容 `DISTINCT` / `DISTINCTROW` / `ALL` / `TOP n [PERCENT]` 任意组合，返回 SELECT 列表（第一个输出项）的起始下标。
- **顶层扫描辅助**：`findTopLevelFromIndex()` 定位顶层 `FROM` 起始下标，`splitTopLevelCommas()` 在顶层按逗号拆分文本（如拆分 SELECT 列表），均跳过括号、注释、引号与带引号标识符内容。
- **单条 SELECT 清洗校验**：`sanitizeSelectSql()` 去掉 Markdown 代码块围栏与结尾分号，拦截非 SELECT、多语句与 `INSERT/UPDATE/DELETE/...` 等关键字。
- **SELECT 列解析**：`extractSelectColumns()` 按项返回 SELECT 列表的来源字段、别名与聚合函数 `{ field, key, alias, aggregate }`。
- **不会抛异常**：任何非法入参（`undefined` / `null` / 非字符串 / 空串）统一返回空值。
- **零运行时依赖**，自带 TypeScript 类型声明，CommonJS 与 ESM 均可用。

## 为什么不用完整 SQL 解析器

像 `node-sql-parser`、`sql-parser-cst` 这类解析器功能强大，但没有 MS Access 方言，面对 `[方括号标识符]`、`#日期#`、`IIf()`、`Nz()`、`DLookup()` 等 Access 特有语法时容易整条解析失败——而一旦抛错，连 `FROM` 里的表名都拿不到。jet-sql-parser 基于**等长掩码 + 顶层扫描**实现，对残缺语句、非常规写法的容忍度更高，适合"日志要表名、分页要判断是否单表、展示要 WHERE 摘要"这类只需要局部结构信息的场景。

## 安装

```bash
npm install jet-sql-parser
```

支持 Node.js `>= 14`，CommonJS 场景直接 `require`：

```js
const parser = require('jet-sql-parser');
const { extractSQLClauses, extractFromTarget } = parser;
```

ESM 场景可命名导入（`index.d.ts` 随包提供）：

```ts
import { extractSQLClauses, type SQLClauses } from 'jet-sql-parser';
```

## 目录

- [快速上手](#快速上手)
- [API 参考](#api-参考)
- [日期范围文案规则](#日期范围文案规则)
- [日期谓词列表](#日期谓词列表)
- [等值与模糊谓词列表](#等值与模糊谓词列表)
- [聚合结构判定](#聚合结构判定)
- [SELECT 列解析与清洗](#select-列解析与清洗)
- [抽取语义与边界](#抽取语义与边界)
- [容错约定](#容错约定)
- [本地开发与发布](#本地开发与发布)

## 快速上手

```js
const {
  extractSQLClauses,
  extractFromTarget,
  extractWhereCondition,
  extractOrderBy,
  isSingleFromTarget,
  extractWhereDateRanges,
  extractWhereDatePredicates,
  extractWhereMatchPredicates,
  hasAggregateStructure,
  matchSelectPrefix,
  findTopLevelFromIndex,
  splitTopLevelCommas,
  sanitizeSelectSql,
  extractSelectColumns,
} = require('jet-sql-parser');

// 1. 一次拿全三项子句
extractSQLClauses('SELECT a FROM Qry_View WHERE a=1 GROUP BY a ORDER BY a;');
// { fromTarget: 'Qry_View', whereCondition: 'a=1', orderBy: 'a' }

// 2. 只要表名（FROM 后是子查询会递归取到最内层视图）
extractFromTarget('SELECT * FROM (SELECT * FROM [dbo].[Qry_View]) AS t');
// '[dbo].[Qry_View]'

// 3. 子查询里的 WHERE / ORDER BY 不会截断外层条件
extractWhereCondition('SELECT * FROM tbl WHERE id IN (SELECT id FROM det WHERE qty>0 ORDER BY id) ORDER BY id');
// 'id IN (SELECT id FROM det WHERE qty>0 ORDER BY id)'

// 4. 排序文本（去掉结尾分号）
extractOrderBy('SELECT * FROM tbl WHERE a=1 ORDER BY a, b DESC;');
// 'a, b DESC'

// 5. 判断顶层 FROM 是否只有一个数据视图（可用于判断能否按源表分页）
isSingleFromTarget('SELECT * FROM [dbo].[Qry_View] AS v WHERE v.x=1');              // true
isSingleFromTarget('SELECT * FROM Qry_View v INNER JOIN other o ON o.id=v.id');    // false

// 6. WHERE 中的日期条件 → 易读文案（可用于回答结论）
extractWhereDateRanges(
  'SELECT a FROM t WHERE [购进日期]>=#2026-01-01# AND [购进日期]<#2027-01-01#',
  [{ FieldName: '购进日期', DefinedTitle: '购进日期' }]
);
// ['**购进日期** 2026-01-01 至 2026-12-31']

// 7. WHERE 中的日期条件 → 未归并的原始谓词列表（可用于逐条比对/校验）
extractWhereDatePredicates(
  'SELECT a FROM t WHERE [开单时间]>=#2025-05-01# AND [开单时间]<#2025-06-01# AND [单据状态]=3'
);
// [
//   { field: '开单时间', op: '>=', value: '2025-05-01' },
//   { field: '开单时间', op: '<',  value: '2025-06-01' }
// ]

// 8. WHERE 中的等值/模糊条件 → 未归并的原始谓词列表（可用于校验同字段是否被写入多个不同值）
extractWhereMatchPredicates(
  "SELECT a FROM t WHERE [药品名称] LIKE '*阿莫*' AND [规格] = '0.25G' AND [数量] = 100 AND [生产日期] >= #2026-01-01#"
);
// [
//   { field: '药品名称', key: '药品名称', op: 'like', value: '*阿莫*' },
//   { field: '规格',     key: '规格',     op: '=',    value: '0.25g' },
//   { field: '数量',     key: '数量',     op: '=',    value: '100' }
// ]

// 9. 判断 SQL 是否含聚合/分组结构（区分明细查询与汇总查询）
hasAggregateStructure('SELECT [药品名称], SUM([数量]) AS [总数] FROM Qry_库存 GROUP BY [药品名称]'); // true
hasAggregateStructure('SELECT [药品名称], [数量] FROM Qry_库存 WHERE [数量] > 0');                     // false

// 10. 定位 SELECT 列表起始下标（兼容 DISTINCT / ALL / TOP n [PERCENT] 等修饰）
const sql = 'SELECT TOP 100 [单据号], [金额] FROM Qry_Bill';
sql.slice(matchSelectPrefix(sql), sql.indexOf(' FROM'));
// '[单据号], [金额]'

// 11. 顶层 FROM 下标与顶层逗号拆分
findTopLevelFromIndex('SELECT [a] FROM t'); // 11
splitTopLevelCommas('[a], IIf([b] > 1, 2, 3), [c]');
// ['[a]', ' IIf([b] > 1, 2, 3)', ' [c]']

// 12. 清洗并校验单条 SELECT（去围栏与结尾分号，拦截多语句/写操作关键字）
sanitizeSelectSql('```sql\nSELECT [a] FROM t;\n```'); // 'SELECT [a] FROM t'
sanitizeSelectSql('SELECT [a] FROM t; DELETE FROM t');       // ''

// 13. 解析 SELECT 列表每一项的来源字段、别名与聚合函数
extractSelectColumns('SELECT [客户], SUM([金额]) AS [金额合计] FROM Qry_Bill GROUP BY [客户]');
// [
//   { field: '客户', key: '客户', alias: '',         aggregate: ''    },
//   { field: '金额', key: '金额', alias: '金额合计', aggregate: 'SUM' }
// ]
```

## API 参考

### 面向业务：直接传入原始 SQL

| 函数 | 签名 | 返回 | 说明 |
| --- | --- | --- | --- |
| `extractSQLClauses` | `(sql: string) => { fromTarget, whereCondition, orderBy }` | `SQLClauses` | 一次性抽取三项子句，缺失部分为空串 |
| `extractFromTarget` | `(sql: string) => string` | `string` | `FROM` 后紧跟着的数据视图名称；保留 `[]` / `""` / `` ` `` 与 schema 前缀（如 `[dbo].[Qry_View]`）；`FROM` 后是子查询时递归取其 `FROM`；`UNION` 取第一个分支 |
| `extractWhereCondition` | `(sql: string) => string` | `string` | 顶层 `WHERE` 条件文本（不含 `WHERE` 关键字与结尾分号），到下一个顶层子句或语句结尾为止 |
| `extractOrderBy` | `(sql: string) => string` | `string` | 顶层 `ORDER BY` 排序文本（不含 `ORDER BY` 关键字与结尾分号），到顶层 `UNION` / `WITH OWNERACCESS OPTION` 或语句结尾为止 |
| `isSingleFromTarget` | `(sql: string) => boolean` | `boolean` | 顶层 `FROM` 是否只有一个数据视图；多表 `JOIN`、逗号连接多表、`FROM` 子查询、无 `FROM` 时返回 `false` |
| `extractWhereDateRanges` | `(sql: string, fields?: QueryField[]) => string[]` | `string[]` | 提取顶层 `WHERE` 中的日期条件，按字段聚合为易读文案；无日期条件返回 `[]` |
| `extractWhereDatePredicates` | `(sql: string) => WhereDatePredicate[]` | `WhereDatePredicate[]` | 提取顶层 `WHERE` 中的日期条件，按出现顺序逐条返回未归并的原始谓词 `{ field, op, value }`；无日期条件返回 `[]` |
| `extractWhereMatchPredicates` | `(sql: string) => WhereMatchPredicate[]` | `WhereMatchPredicate[]` | 提取顶层 `WHERE` 中 `[字段] LIKE 字面量` / `[字段] = 字面量` 的等值或模糊条件，按出现顺序返回 `{ field, key, op, value }`；无匹配条件返回 `[]` |
| `hasAggregateStructure` | `(sql: string) => boolean` | `boolean` | 判断 SQL 是否包含聚合/分组结构：顶层 `GROUP BY` / `HAVING` 或（任意括号层级）`sum`/`count`/`avg`/`max`/`min` 函数调用，命中返回 `true` |
| `matchSelectPrefix` | `(sql: string) => number \| null` | `number \| null` | 匹配开头的 `SELECT` 前缀（兼容 `DISTINCT` / `DISTINCTROW` / `ALL` / `TOP n [PERCENT]` 任意组合），返回 SELECT 列表起始下标；非 SELECT 语句或缺少空白返回 `null` |
| `findTopLevelFromIndex` | `(sql: string, fromIndex?: number) => number` | `number` | 顶层 `FROM` 的起始下标（跳过括号、注释、引号与带引号标识符内容）；找不到或入参非法返回 `-1` |
| `splitTopLevelCommas` | `(text: string) => string[]` | `string[]` | 在顶层（括号、注释、引号与带引号标识符之外）按逗号拆分文本，保留片段原始空白；非字符串或空串返回 `[]` |
| `sanitizeSelectSql` | `(sql: string) => string` | `string` | 清洗并校验单条 SELECT：去掉 Markdown 代码块围栏与结尾分号；非 SELECT、多语句或含 `INSERT` / `UPDATE` / `DELETE` / `DROP` / `ALTER` / `TRUNCATE` / `GRANT` / `REVOKE` / `EXEC` / `EXECUTE` 关键字时返回 `''` |
| `extractSelectColumns` | `(sql: string) => SelectColumn[]` | `SelectColumn[]` | 解析 SELECT 列表每一项的来源字段、别名与聚合函数 `{ field, key, alias, aggregate }`；`*` 与无法识别来源的表达式被跳过 |
| `unquoteIdent` | `(value: string) => string` | `string` | 去掉标识符首尾各一个 `[` `]` / `"` / `` ` ``（仅最外层，不拆点号分段，如 `'[dbo].[销售 视图]'` → `'dbo].[销售 视图'`） |

### 面向底层：掩码串与子句定位

以下函数接收的是**掩码串**（由 `buildSQLCodeMask` 生成），便于在已屏蔽噪声的文本上做多次定位：

```js
const mask = buildSQLCodeMask("SELECT [where] FROM t WHERE note='order by'");
// "SELECT         FROM t WHERE note=          "

hasTopLevelKeyword(mask, 'ORDER BY');   // false（在字符串里）
hasTopLevelKeyword(mask, 'WHERE');      // true
findTopLevelSQLClauses(mask);
// [
//   { keyword: 'SELECT', index: 0,  length: 6 },
//   { keyword: 'FROM',   index: 15, length: 4 },
//   { keyword: 'WHERE',  index: 22, length: 5 }
// ]
```

| 函数 | 签名 | 返回 | 说明 |
| --- | --- | --- | --- |
| `buildSQLCodeMask` | `(sql: string) => string` | `string` | 生成与原文**等长**的掩码串：注释、字符串常量、带引号标识符的内容替换为空格，仅保留换行与语句结构，便于用下标回切原文 |
| `findTopLevelSQLClauses` | `(codeMask: string) => SQLClause[]` | `SQLClause[]` | 顶层子句的位置列表；`keyword` 统一大写、空白归一化为单个空格（如 `GROUP BY`），`index` / `length` 对应原始 SQL |
| `hasTopLevelKeyword` | `(codeMask: string, word: string) => boolean` | `boolean` | 顶层是否存在指定关键字；大小写不敏感，支持带空格关键字（如 `'GROUP BY'`） |
| `getSQLBodyEnd` | `(sql: string) => number` | `number` | SQL 正文结束下标：跳过结尾空白并落在结尾分号**之前**，用于安全追加子句（见下例） |

```js
const sql = 'SELECT * FROM tbl ;  ';
sql.slice(0, getSQLBodyEnd(sql)) + ' ORDER BY id'; // 'SELECT * FROM tbl ORDER BY id'
```

### 顶层子句关键字

`findTopLevelSQLClauses` 能识别：`SELECT`、`FROM`、`WHERE`、`GROUP BY`、`ORDER BY`、`HAVING`、`UNION`、`WITH OWNERACCESS`、`WITH OWNERACCESS OPTION`。关键字允许跨行（如 `GROUP\nBY`）。

`WHERE` 的结束边界：`GROUP BY` / `HAVING` / `ORDER BY` / `UNION` / `WITH OWNERACCESS( OPTION)`。
`ORDER BY` 的结束边界：`UNION` / `WITH OWNERACCESS( OPTION)`。

## 日期范围文案规则

`extractWhereDateRanges(sql, fields?)` 只读取**顶层 `WHERE`** 文本，然后从三类写法中提取日期条件：

| 写法 | 示例 |
| --- | --- |
| `BETWEEN ... AND ...` | `[购进日期] BETWEEN #2026-01-01# AND #2026-01-31#` |
| 正向比较 | `[购进日期] >= #2026-01-01#`、`c."购进日期" <= '2026-06-30'`、`` `入库时间` <> #2026-05-01# `` |
| 反向比较（自动对调操作符） | `#2026-06-01# <= [入库时间]` → 视作 `[入库时间] >= 2026-06-01` |

- **日期常量**：Access 风格 `#...#`，内部支持 `yyyy-mm-dd`、`yyyy/m/d`、`yyyy年m月d日`，可带时间（`#2026-01-01 08:30#`）；单引号形式仅识别 ISO 日期 `'YYYY-MM-DD[ HH:MM[:SS]]'`。非法日期（如 `#2026-02-31#`）会被忽略。
- **字段名解析**：`[表].[字段]`、`"表"."字段"`、`c.字段` 均取最后一段的真实字段名；再通过 `fields` 参数把 `FieldName` 映射为 `DefinedTitle` 展示（大小写不敏感），映射不到时直接显示字段原名。
- **文案格式**：字段标题加粗前缀（`**标题** `），同一字段的多个运算符逗号连接（`，`）。

| 条件 | 输出 |
| --- | --- |
| `[购进日期]>=#2026-01-01# AND [购进日期]<#2027-01-01#` | `**购进日期** 2026-01-01 至 2026-12-31` |
| `[购进日期] BETWEEN #2026-01-01# AND #2026-01-31#` | `**购进日期** 2026-01-01 至 2026-01-31` |
| `[购进日期] > #2026-01-01# AND [购进日期] <= #2026-03-31#` | `**购进日期** 2026-01-02 至 2026-03-31` |
| `[入库时间] > #2026-01-01 08:30# AND [入库时间] < #2026-01-02 18:00#` | `**入库日期** > 2026-01-01 08:30 且 < 2026-01-02 18:00` |
| `[购进日期] = #2026-05-01#` | `**购进日期** = 2026-05-01` |
| `[购进日期] <> #2026-05-01#` | `**购进日期** ≠ 2026-05-01` |
| `#2026-06-01# <= [入库时间]` | `**入库日期** >= 2026-06-01` |
| `[购进日期] >= #2026-01-01# AND [入库时间] <= #2026-06-30#` | `['**购进日期** >= 2026-01-01', '**入库日期** <= 2026-06-30']` |

- **纯日期严格不等号换算为闭区间**：`> #a#` 等价于 `>= a+1 天`，`< #b#` 等价于 `<= b-1 天`（Access 日期列不含时间时的常见写法）。日期带时间部分（且非 `00:00:00`）时不做换算，直接输出 `> 2026-01-01 08:30 且 < 2026-01-02 18:00` 这类精确比较；`00:00:00` 视作纯日期。
- 同一字段多次出现时：区间取最紧的上下界（`>=` 与 `>` 同值时优先闭区间），`=` 与 `<>` 值去重后并列展示。

## 日期谓词列表

`extractWhereDatePredicates(sql)` 与 `extractWhereDateRanges` 读取同一段**顶层 `WHERE`** 文本、使用同一套日期字面量与字段名解析规则，但返回的是**未归并的原始谓词列表**：每条日期条件按其在 `WHERE` 中出现的顺序单独成条，不做按字段聚合、不合并上下限、不把严格不等号换算为闭区间、不去重。适合“上一轮日期条件是否被保留”“新旧条件是否冲突”这类逐条比对场景。

```js
const { extractWhereDatePredicates } = require('jet-sql-parser');

extractWhereDatePredicates(`
  SELECT [单据编号], [开单时间] FROM [Qry_Data_采购明细]
  WHERE [开单时间] >= #2025-05-01# AND [开单时间] < #2025-06-01#
    AND [单据状态] = 3 ORDER BY [开单时间]
`);
// [
//   { field: '开单时间', op: '>=', value: '2025-05-01' },
//   { field: '开单时间', op: '<',  value: '2025-06-01' }
// ]

extractWhereDatePredicates(
  'SELECT a FROM t WHERE [入库时间] BETWEEN #2026-01-01# AND #2026-01-31# AND [购进日期] = #2026-02-01#'
);
// [
//   { field: '入库时间', op: 'between', value: '2026-01-01~2026-01-31' },
//   { field: '购进日期', op: '=',       value: '2026-02-01' }
// ]
```

| 字段 | 说明 |
| --- | --- |
| `field` | 去掉表前缀与 `[]` / `""` / `` ` `` 引号后的真实字段名，大小写保留原文（比对时建议统一转小写） |
| `op` | 条件操作符原样保留：`>=`、`<=`、`>`、`<`、`=`、`<>`、`!=`（`!=` 不转 `<>`）；`BETWEEN` 统一为 `between`；反向比较的操作符对调（`#2026-06-01# <= [入库时间]` → `{ op: '>=' }`） |
| `value` | 归一化后的日期文本：`YYYY-MM-DD` 或 `YYYY-MM-DD HH:MM[:SS]`（`00:00:00` 视作纯日期）；`between` 为 `起点~终点` |

与 `extractWhereDateRanges` 的差异：

| 场景 | `extractWhereDateRanges` | `extractWhereDatePredicates` |
| --- | --- | --- |
| `[购进日期]>=#2026-01-01# AND [购进日期]<#2027-01-01#` | `['**购进日期** 2026-01-01 至 2026-12-31']`（合并区间，`<` 换算为 `<=`） | 两条：`>= 2026-01-01`、`< 2027-01-01`（不换算、不合并） |
| 同字段同一条件重复出现两次 | 去重后只出现一次 | 返回两条 |
| `BETWEEN #a# AND #b#` | 拆成上下界后合并为文案 | 单条 `{ op: 'between', value: 'a~b' }` |
| 返回值 | 展示用文案 `string[]` | 结构化 `{ field, op, value }[]` |

使用边界：

- **只读顶层 `WHERE` 区间**：从 `WHERE` 到下一个顶层子句（`GROUP BY` / `HAVING` / `ORDER BY` / `UNION` / `WITH OWNERACCESS OPTION`）或语句结尾为止；`SELECT` 列表、`ORDER BY`、注释、字符串常量中的日期样式文本不会被提取。
- **不区分括号层级**：`WHERE` 区间内嵌套子查询（如 `WHERE id IN (SELECT ... WHERE [日期] >= #...#)`）中的日期条件也会被匹配到，与 `extractWhereDateRanges` 同口径。
- **只识别两种写法**：`<字段引用> <op> <日期字面量>`（含反向 `<日期字面量> <op> <字段引用>`）与 `<字段引用> BETWEEN <日期字面量> AND <日期字面量>`。字段被函数包裹（如 `DateAdd('d',1,[日期])`）、字段参与运算（`[日期]+1 >= #...#`）、`IN (...)`、日期与日期直接比较等表达式不会被提取。
- **日期字面量**：`#...#` 内支持 `yyyy-mm-dd`、`yyyy/m/d`、`yyyy年m月d日`，可带时间；单引号形式仅识别 ISO 风格日期 `'YYYY-MM-DD[ HH:MM[:SS]]'`。非法日期（如 `#2026-02-31#`）所在的整条谓词被忽略。
- **不做等价归一化**：`>` 与 `>=`、`BETWEEN a AND b` 与 `>= a AND <= b` 仍是不同谓词；比对时请按 `field`（忽略大小写）+ `op` + `value` 精确匹配。
- **容错**：非字符串、空串、无 `WHERE` 或无日期条件时返回 `[]`，不抛异常。

## 等值与模糊谓词列表

`extractWhereMatchPredicates(sql)` 读取同一段**顶层 `WHERE`** 文本，提取形如 `[字段] LIKE 字面量` 与 `[字段] = 字面量` 的等值或模糊匹配条件，按出现顺序逐条返回，不做合并与去重。适合“同一字段是否被写入多个不同值”“新旧条件是否冲突”这类逐条比对场景。

```js
const { extractWhereMatchPredicates } = require('jet-sql-parser');

extractWhereMatchPredicates(
  "SELECT * FROM [Qry_药品库存] WHERE [药品名称] LIKE '*阿莫*' AND [规格] = '0.25G' AND [数量] = 100 AND [生产日期] >= #2026-01-01#"
);
// [
//   { field: '药品名称', key: '药品名称', op: 'like', value: '*阿莫*' },
//   { field: '规格',     key: '规格',     op: '=',    value: '0.25g' },
//   { field: '数量',     key: '数量',     op: '=',    value: '100' }
// ]
```

| 字段 | 说明 |
| --- | --- |
| `field` | 方括号字段名（去掉首尾空白），大小写保留原文 |
| `key` | `field` 的小写形式，便于按字段分组比对 |
| `op` | 小写操作符：`like` 或 `=` |
| `value` | 去首尾空白并转小写的字面量文本（单引号字符串、双引号字符串或整数/小数） |

使用边界：

- **只读顶层 `WHERE` 区间**：`SELECT` 列表、`ORDER BY` 中形如 `[字段] = 'x'` 的写法不会被提取；`WHERE` 区间内嵌套子查询中的匹配条件会被提取（与日期谓词同口径）。
- **只识别两种写法**：`[字段] LIKE 字面量` 与 `[字段] = 字面量`。日期常量 `#...#`、非方括号字段（如 `规格 = '0.25g'`）、`<>` / `!=` / 比较运算符 / `IN` / `BETWEEN` / `NOT LIKE` 均不会被提取。
- **字面量形态**：单引号字符串 `'...'`、双引号字符串 `"..."`、整数或小数 `-?\d+(\.\d+)?`。
- **容错**：非字符串、空串、无 `WHERE` 或无匹配条件时返回 `[]`，不抛异常。

## 聚合结构判定

`hasAggregateStructure(sql)` 先对 SQL 做掩码（注释、字符串常量与带引号标识符的内容替换为空格），再按以下规则判断查询是否包含聚合/分组结构，用于区分明细查询与汇总查询：

1. 顶层出现 `GROUP BY` 或 `HAVING`（子查询括号内的不算）→ `true`；
2. 掩码串中出现 `sum(` / `count(` / `avg(` / `max(` / `min(`（不区分大小写，不区分括号层级）→ `true`；
3. 以上都不满足 → `false`。

```js
const { hasAggregateStructure } = require('jet-sql-parser');

hasAggregateStructure('SELECT [药品名称], [数量] FROM Qry_库存 WHERE [数量] > 0 ORDER BY [数量] DESC');
// false

hasAggregateStructure('SELECT [药品名称], SUM([数量]) AS [总数] FROM Qry_库存 GROUP BY [药品名称]');
// true

hasAggregateStructure('SELECT COUNT(*) AS [总数] FROM Qry_库存');
// true（只用了聚合函数、没有 GROUP BY 也算）

hasAggregateStructure("SELECT [sum], [count] FROM Qry_库存 WHERE [备注] = 'avg('");
// false（[sum]、[count] 是字段名、'avg(' 是字符串常量，掩码后不参与匹配）
```

使用边界：

- **顶层关键字与聚合函数口径不同**：`GROUP BY` / `HAVING` 只认顶层，子查询内的不算；聚合函数对整个掩码串匹配，`SELECT [客户] FROM Qry_Bill WHERE [金额] > (SELECT AVG([金额]) FROM Qry_Bill)` 这类子查询聚合也返回 `true`，`ORDER BY SUM([金额])` 同样算聚合。
- **不会误判字段名与字符串常量**：掩码阶段会抹掉 `[方括号]` / `"双引号"` / ``反引号`` 标识符内容、`'字符串'` 与注释，`[count]`、`'sum('` 不会命中。
- **容错**：非字符串、空串返回 `false`，不抛异常。

## SELECT 列解析与清洗

`extractSelectColumns(sql)` 先定位 SELECT 列表区间（`matchSelectPrefix` → `findTopLevelFromIndex`），再用 `splitTopLevelCommas` 逐项拆分，返回：

| 字段 | 说明 |
| --- | --- |
| `field` | 来源字段名（去掉 `[]` / `""` / 反引号 引号），大小写保留原文；带表前缀时只取最后一段（`[t].[客户]` → `客户`） |
| `key` | `field` 的小写形式 |
| `alias` | AS 别名或省略 AS 的隐式别名（去引号）；无别名为空串 |
| `aggregate` | 大写聚合函数名 `SUM` / `COUNT` / `AVG` / `MAX` / `MIN`；非聚合列为空串 |

```js
extractSelectColumns('SELECT DISTINCT [t].[客户] AS [客户名称], SUM([金额]) AS [金额合计], count(orderNo), 1+1 AS [常量] FROM Qry_Bill t');
// [
//   { field: '客户',    key: '客户',    alias: '客户名称', aggregate: ''      },
//   { field: '金额',    key: '金额',    alias: '金额合计', aggregate: 'SUM'   },
//   { field: 'orderNo', key: 'orderno', alias: '',         aggregate: 'COUNT' }
// ]
```

使用边界：

- **只识别标准列引用与单字段聚合**：通配符 `*`、`COUNT(*)`、`1+1` 这类无法确定来源字段的表达式会被跳过。
- **聚合括号内为 `[方括号]` 字段或 ASCII 裸标识符**：`SUM([金额])`、`count(orderNo)` 可识别；`SUM([a] * [b])` 这类复合表达式不识别。
- **`splitTopLevelCommas` 不裁剪空白**：片段保留原始空白，需要干净文本请自行 `trim()`。
- **`sanitizeSelectSql` 的禁用词按原始文本词边界匹配**（保守策略）：字符串常量或标识符中出现 `delete`、`drop` 等完整单词时也会判为非法（如 `WHERE [delete] = 1` 返回 `''`），`[drop_flag]` 这类包含关系不会误判。

## 抽取语义与边界

- **顶层判定**：`findTopLevelSQLClauses` 依据括号层级过滤，子查询内的关键字不参与定位；`FROM` 后是括号时由 `extractSubqueryFromTarget` 剥离括号递归抽取。
- **引号转义**：`'it''s'`、`[a]]b]`、`"a""b"` 这类重复引号转义可正确闭合；引号未闭合视为无法识别，相关抽取返回空串。
- **保留字防呆**：未加引号时 `SELECT` / `FROM` / `WHERE` / `JOIN` 等保留字不会被当成数据视图名，`SELECT * FROM WHERE x=1` 返回 `''`；带引号的 `[from]` 则是合法标识符。
- **注释与别名**：数据视图名前后可带 `-- ...`、`/* ... */` 注释；支持 `AS` 与省略 `AS` 的别名、schema 点号分隔（`dbo.Qry_View`、`[dbo].[Qry_View]`）。
- **`UNION`**：`FROM`、`WHERE`、`ORDER BY` 均只取第一个分支。
- **不支持 / 返回空串的场景**：`FROM` 后是子查询但没有 `FROM`、括号或引号未闭合、缺少表名、`FROM` 后直接是多表 `JOIN`（`extractFromTarget` 仍返回第一个表名，但 `isSingleFromTarget` 返回 `false`）。本库不做语法校验，不保证对任意方言成立。

## 容错约定

以下规则适用于全部 API，**任何入参都不会让库抛异常**：

| 入参 | 行为 |
| --- | --- |
| `undefined` / `null` / 数字 / 对象 / `''` / 纯空白 | `extract*` 返回 `''`、`extractWhereDateRanges` / `extractWhereDatePredicates` / `extractWhereMatchPredicates` / `extractSelectColumns` / `splitTopLevelCommas` 返回 `[]`、`extractSQLClauses` 返回三项均空的对象、`isSingleFromTarget` / `hasTopLevelKeyword` / `hasAggregateStructure` 返回 `false`、`sanitizeSelectSql` 返回 `''`、`getSQLBodyEnd` 返回 `0`、`matchSelectPrefix` 返回 `null`、`findTopLevelFromIndex` 返回 `-1` |
| `buildSQLCodeMask` 收到纯空白串 | 返回等长的空白串（不是 `''`） |
| `findTopLevelSQLClauses` 收到 `''` / `null` | 返回 `[]` |
| `extractWhereDateRanges` 的 `fields` 为空或非数组 | 直接以 SQL 中的字段原名展示 |
| `extractWhereDatePredicates` 的入参为空或 SQL 中无日期条件 | 返回 `[]` |
| `extractWhereMatchPredicates` 的入参为空或 SQL 中无匹配条件 | 返回 `[]` |
| `extractSelectColumns` 非 SELECT、缺顶层 FROM 或仅 `*` | 返回 `[]` |
| `sanitizeSelectSql` 收到非 SELECT、多语句或禁用关键字 | 返回 `''` |
| `findTopLevelFromIndex` 找不到顶层 FROM | 返回 `-1` |
| `unquoteIdent` 收到非字符串 | 返回 `''` |

## 本地开发与发布

```bash
npm install          # 安装 mocha + chai（仅开发期依赖）
npm test             # 运行 99 个单元用例
npm run pack:check   # 预览将发布到 npm 的文件清单（files 白名单）
```

发布到 npmjs.org：

```bash
npm login                      # 登录 npm 账号
npm whoami                     # 确认当前身份
npm publish                    # prepublishOnly 会先执行 npm test
npm version patch && npm publish   # 后续发版
```

补充信息（首次发布后可选）：

```bash
npm view jet-sql-parser        # 检查包名是否已被占用 / 查看已发布版本
```

## License

[MIT](./LICENSE) © sungole.inc
