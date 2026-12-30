'use strict';

const { expect } = require('chai');
const extractor = require('..');

describe('sqlClauseExtractor MS Access SQL 子句抽取测试', function() {
    describe('buildSQLCodeMask()', function() {
        it('生成长度与原文相同的掩码串，并保留换行', function() {
            const sql = 'SELECT *\nFROM [视图 1] -- 注释 FROM x\nWHERE a=\'from\'\'where\' /* ORDER BY */ ORDER BY a';
            const mask = extractor.buildSQLCodeMask(sql);

            expect(mask.length).to.equal(sql.length);
            expect(mask.split('\n').length).to.equal(sql.split('\n').length);
            expect(mask.startsWith('SELECT *')).to.equal(true);
            expect(mask).not.to.include('视图');
            expect(mask).not.to.include('注释');
            expect(mask).not.to.include('from');
            expect(mask).to.include('ORDER BY');
        });

        it('非字符串或空串返回空串', function() {
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                if (value === '   ') {
                    expect(extractor.buildSQLCodeMask(value).length).to.equal(3);
                    return;
                }
                expect(extractor.buildSQLCodeMask(value)).to.equal('');
            });
        });
    });

    describe('findTopLevelSQLClauses()', function() {
        it('只返回顶层子句，忽略子查询、字符串、注释与带引号标识符中的关键字', function() {
            const sql = "SELECT [where] FROM tblA WHERE id IN (SELECT id FROM tblB WHERE x=1 ORDER BY id) AND note='order by' -- group by\nGROUP BY id HAVING COUNT(*)>0 ORDER BY id DESC";
            const clauses = extractor.findTopLevelSQLClauses(extractor.buildSQLCodeMask(sql));

            expect(clauses.map((item) => item.keyword)).to.deep.equal(
                ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'HAVING', 'ORDER BY']);
            clauses.forEach((item) => {
                expect(sql.slice(item.index, item.index + item.length).replace(/\s+/g, ' ').toUpperCase()).to.equal(item.keyword);
            });
        });

        it('识别跨行关键字、UNION 与 WITH OWNERACCESS OPTION', function() {
            const sql = 'SELECT * FROM a WHERE x=1\nGROUP\nBY x UNION ALL SELECT * FROM b ORDER\nBY y WITH OWNERACCESS OPTION';
            const clauses = extractor.findTopLevelSQLClauses(extractor.buildSQLCodeMask(sql));

            expect(clauses.map((item) => item.keyword)).to.deep.equal(
                ['SELECT', 'FROM', 'WHERE', 'GROUP BY', 'UNION', 'SELECT', 'FROM', 'ORDER BY', 'WITH OWNERACCESS OPTION']);
        });

        it('空掩码返回空数组', function() {
            expect(extractor.findTopLevelSQLClauses('')).to.deep.equal([]);
            expect(extractor.findTopLevelSQLClauses(null)).to.deep.equal([]);
        });
    });

    describe('extractFromTarget()', function() {
        const cases = [
            ['基础视图名', 'SELECT a FROM Qry_View1 WHERE a=1', 'Qry_View1'],
            ['大小写保持原样', 'select a from qry_view1', 'qry_view1'],
            ['中括号标识符（含空格）', 'SELECT *\nFROM [销售 视图] AS v', '[销售 视图]'],
            ['schema 点号分隔的中括号标识符', 'SELECT * FROM [dbo].[Qry_View]', '[dbo].[Qry_View]'],
            ['未加引号且带 schema 的标识符', 'SELECT * FROM dbo.Qry_View WHERE 1=1', 'dbo.Qry_View'],
            ['双引号标识符', 'SELECT * FROM "My View"', '"My View"'],
            ['反引号标识符', 'SELECT * FROM `My View`', '`My View`'],
            ['中括号转义', 'SELECT * FROM [a]]b]', '[a]]b]'],
            ['未加引号的中文标识符', 'SELECT * FROM 视图名称', '视图名称'],
            ['FROM 与名称之间的块注释', 'SELECT * FROM /* c */ Qry_View', 'Qry_View'],
            ['FROM 与名称之间的单行注释', 'SELECT * FROM -- c\nQry_View', 'Qry_View'],
            ['带别名与连接', 'SELECT * FROM Qry_View AS v INNER JOIN otherView AS o ON o.id=v.id', 'Qry_View'],
            ['结尾分号', 'SELECT * FROM Qry_View;', 'Qry_View'],
            ['带引号的保留字标识符', 'SELECT [from] FROM Qry_View WHERE [from]=\'from\'', 'Qry_View'],
            ['SELECT 列表中的子查询', 'SELECT (SELECT code FROM innerView WHERE x=1) AS c FROM outerView', 'outerView'],
            ['忽略字符串常量中的 from', "SELECT 'from fake' FROM realView", 'realView'],
            ['忽略注释中的 from', 'SELECT * /* FROM fake */ FROM realView', 'realView'],
            ['FROM 后是子查询时取子查询的数据视图', 'SELECT * FROM (SELECT * FROM innerView) AS t', 'innerView'],
            ['FROM 后子查询带聚合、分组与排序', "SELECT IIF([效期状态]=1,'已过期',IIF([效期状态]=2,'进入效期预警期','未过期')) AS [效期状态], COUNT(*) AS [货品计数] FROM (SELECT * FROM Qry_Data_DtaQryStoPro_Exp ORDER BY 效期状态,[exp]) GROUP BY IIF([效期状态]=1,'已过期',IIF([效期状态]=2,'进入效期预警期','未过期'))", 'Qry_Data_DtaQryStoPro_Exp'],
            ['多层嵌套子查询', 'SELECT * FROM (SELECT * FROM (SELECT * FROM Qry_View) AS a) AS b', 'Qry_View'],
            ['双层括号包裹的子查询', 'SELECT * FROM ((SELECT * FROM [dbo].[Qry_View])) AS t', '[dbo].[Qry_View]'],
            ['子查询中带含有括号的字符串与注释', "SELECT * FROM (SELECT * FROM Qry_View /* ) */ WHERE note='(') AS t", 'Qry_View'],
            ['子查询中没有 FROM', 'SELECT * FROM (SELECT 1) AS t', ''],
            ['子查询括号未闭合', 'SELECT * FROM (SELECT * FROM innerView', ''],
            ['没有 FROM', 'SELECT 1', ''],
            ['FROM 后缺少名称', 'SELECT * FROM', ''],
            ['FROM 后直接跟保留字', 'SELECT * FROM WHERE x=1', ''],
            ['中括号未闭合', 'SELECT * FROM [Qry_View', '']
        ];

        cases.forEach(([name, sql, expected]) => {
            it(name, function() {
                expect(extractor.extractFromTarget(sql)).to.equal(expected);
            });
        });

        it('非字符串或空串返回空串', function() {
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.extractFromTarget(value)).to.equal('');
            });
        });
    });

    describe('extractWhereCondition()', function() {
        it('抽取 WHERE 到 ORDER BY 之间的条件', function() {
            expect(extractor.extractWhereCondition("SELECT * FROM tbl WHERE a=1 AND b='x' ORDER BY id"))
                .to.equal("a=1 AND b='x'");
        });

        it('抽取到语句结尾并去掉结尾分号', function() {
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE a=1;')).to.equal('a=1');
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE a=1 ;   ')).to.equal('a=1');
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE a=1')).to.equal('a=1');
        });

        it('在 GROUP BY/HAVING/ORDER BY 之前结束，兼容跨行关键字与大小写', function() {
            expect(extractor.extractWhereCondition('select * from tbl where a=1 GROUP BY a HAVING COUNT(*)>1 ORDER BY a'))
                .to.equal('a=1');
            expect(extractor.extractWhereCondition('SELECT * FROM tbl\nWHERE a=1\nGROUP\nBY a')).to.equal('a=1');
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE a=1\nORDER\nBY a')).to.equal('a=1');
        });

        it('子查询中的 WHERE/ORDER BY 属于条件内部，不会被截断', function() {
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE id IN (SELECT id FROM det WHERE qty>0 ORDER BY id) ORDER BY id'))
                .to.equal('id IN (SELECT id FROM det WHERE qty>0 ORDER BY id)');
        });

        it('字符串常量、带引号标识符与注释中的关键字不参与截断', function() {
            expect(extractor.extractWhereCondition("SELECT * FROM tbl WHERE note='where order by' /* order by */ AND flag=1 ORDER BY id"))
                .to.equal("note='where order by' /* order by */ AND flag=1");
            expect(extractor.extractWhereCondition("SELECT * FROM tbl WHERE note='it''s where' ORDER BY id"))
                .to.equal("note='it''s where'");
            expect(extractor.extractWhereCondition('SELECT [where] FROM tbl')).to.equal('');
            expect(extractor.extractWhereCondition('SELECT * FROM tbl -- where\nORDER BY id')).to.equal('');
        });

        it('WHERE 条件末尾的单行注释在 ORDER BY 之前被保留，且不吞掉后续子句', function() {
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE a=1 -- keep\nORDER BY b'))
                .to.equal('a=1 -- keep');
        });

        it('没有 WHERE 或 WHERE 只在子查询中时返回空串', function() {
            expect(extractor.extractWhereCondition('SELECT * FROM tbl ORDER BY id')).to.equal('');
            expect(extractor.extractWhereCondition('SELECT (SELECT x FROM d WHERE y=1) AS c FROM tbl')).to.equal('');
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE')).to.equal('');
        });

        it('UNION 分支只取第一个分支的条件', function() {
            expect(extractor.extractWhereCondition('SELECT * FROM a WHERE x=1 UNION SELECT * FROM b WHERE y=2'))
                .to.equal('x=1');
            expect(extractor.extractWhereCondition('SELECT * FROM a WHERE x=1 UNION ALL SELECT * FROM b'))
                .to.equal('x=1');
        });

        it('MS Access 的 WITH OWNERACCESS OPTION 作为语句结尾边界', function() {
            expect(extractor.extractWhereCondition('SELECT * FROM tbl WHERE a=1 WITH OWNERACCESS OPTION;'))
                .to.equal('a=1');
        });

        it('非字符串或空串返回空串', function() {
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.extractWhereCondition(value)).to.equal('');
            });
        });
    });

    describe('extractOrderBy()', function() {
        it('抽取 ORDER BY 后的排序文本', function() {
            expect(extractor.extractOrderBy('SELECT * FROM tbl WHERE a=1 ORDER BY a, b DESC'))
                .to.equal('a, b DESC');
            expect(extractor.extractOrderBy('select * from tbl order by [billID] desc'))
                .to.equal('[billID] desc');
        });

        it('兼容跨行关键字并去掉结尾分号与空白', function() {
            expect(extractor.extractOrderBy('SELECT * FROM tbl\nORDER\nBY a DESC;'))
                .to.equal('a DESC');
            expect(extractor.extractOrderBy('SELECT * FROM tbl ORDER BY a;   '))
                .to.equal('a');
        });

        it('没有 ORDER BY 或只在子查询/字符串/注释/标识符中时返回空串', function() {
            expect(extractor.extractOrderBy('SELECT * FROM tbl WHERE a=1')).to.equal('');
            expect(extractor.extractOrderBy('SELECT * FROM (SELECT * FROM d ORDER BY id) AS t')).to.equal('');
            expect(extractor.extractOrderBy("SELECT [order by] FROM tbl WHERE note='order by'")).to.equal('');
            expect(extractor.extractOrderBy('SELECT * FROM tbl /* order by x */')).to.equal('');
            expect(extractor.extractOrderBy('SELECT * FROM tbl ORDER BY')).to.equal('');
        });

        it('UNION 与 WITH OWNERACCESS OPTION 之前结束', function() {
            expect(extractor.extractOrderBy('SELECT * FROM a ORDER BY x UNION SELECT * FROM b ORDER BY y'))
                .to.equal('x');
            expect(extractor.extractOrderBy('SELECT * FROM tbl ORDER BY a DESC WITH OWNERACCESS OPTION;'))
                .to.equal('a DESC');
        });

        it('非字符串或空串返回空串', function() {
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.extractOrderBy(value)).to.equal('');
            });
        });
    });

    describe('extractSQLClauses()', function() {
        it('一次性抽取 FROM 数据视图名、WHERE 条件与 ORDER BY 排序文本', function() {
            const sql = `SELECT [客户] AS c FROM Qry_Bill AS b
                WHERE b.billDate >= #2026-01-01# AND b.remark <> 'order by'
                ORDER BY b.billID DESC;`;

            expect(extractor.extractSQLClauses(sql)).to.deep.equal({
                fromTarget: 'Qry_Bill',
                whereCondition: "b.billDate >= #2026-01-01# AND b.remark <> 'order by'",
                orderBy: 'b.billID DESC'
            });
        });

        it('各子句缺失或入参非法时返回空串', function() {
            expect(extractor.extractSQLClauses('SELECT 1')).to.deep.equal({
                fromTarget: '', whereCondition: '', orderBy: ''
            });
            [undefined, null, 123, '', '   '].forEach((value) => {
                expect(extractor.extractSQLClauses(value)).to.deep.equal({
                    fromTarget: '', whereCondition: '', orderBy: ''
                });
            });
        });
    });

    describe('hasTopLevelKeyword()', function() {
        it('识别顶层的带空格关键字，忽略子查询中的', function() {
            const sql = 'SELECT a FROM v WHERE a=1 GROUP BY a';
            const mask = extractor.buildSQLCodeMask(sql);
            expect(extractor.hasTopLevelKeyword(mask, 'GROUP BY')).to.equal(true);
            expect(extractor.hasTopLevelKeyword(mask, 'group by')).to.equal(true);
            expect(extractor.hasTopLevelKeyword(mask, 'HAVING')).to.equal(false);

            const nested = extractor.buildSQLCodeMask('SELECT (SELECT a FROM d GROUP BY a) AS c FROM v');
            expect(extractor.hasTopLevelKeyword(nested, 'GROUP BY')).to.equal(false);
        });

        it('字符串、注释与带引号标识符中的关键字不算', function() {
            const mask = extractor.buildSQLCodeMask("SELECT [PIVOT] FROM v WHERE note='TRANSFORM' -- PIVOT\n");
            expect(extractor.hasTopLevelKeyword(mask, 'TRANSFORM')).to.equal(false);
            expect(extractor.hasTopLevelKeyword(mask, 'PIVOT')).to.equal(false);
        });

        it('非字符串或空关键字返回false', function() {
            expect(extractor.hasTopLevelKeyword('', 'GROUP BY')).to.equal(false);
            expect(extractor.hasTopLevelKeyword(null, 'GROUP BY')).to.equal(false);
            expect(extractor.hasTopLevelKeyword('SELECT 1', '')).to.equal(false);
            expect(extractor.hasTopLevelKeyword('SELECT 1', null)).to.equal(false);
        });
    });

    describe('isSingleFromTarget()', function() {
        it('单一数据视图（含别名、schema、注释、结尾分号）返回true', function() {
            const cases = [
                'SELECT * FROM Qry_View',
                'SELECT * FROM [dbo].[Qry_View] AS v WHERE x=1',
                'SELECT * FROM Qry_View v ORDER BY id',
                'SELECT * FROM -- c\nQry_View /* d */ WHERE 1=1;',
                'SELECT * FROM [Qry View] AS [v] WHERE v.x=1',
                'SELECT * FROM Qry_View GROUP BY id'
            ];
            cases.forEach((sql) => {
                expect(extractor.isSingleFromTarget(sql)).to.equal(true, sql);
            });
        });

        it('多表连接、逗号多表、FROM子查询与无FROM返回false', function() {
            const cases = [
                'SELECT * FROM Qry_View AS v INNER JOIN other AS o ON o.id=v.id',
                'SELECT * FROM Qry_View LEFT JOIN other ON other.id=Qry_View.id',
                'SELECT * FROM Qry_View CROSS JOIN other',
                'SELECT * FROM Qry_View, other',
                'SELECT * FROM (SELECT * FROM innerView) AS t',
                'SELECT 1',
                undefined,
                ''
            ];
            cases.forEach((sql) => {
                expect(extractor.isSingleFromTarget(sql)).to.equal(false, String(sql));
            });
        });
    });

    describe('getSQLBodyEnd()', function() {
        it('跳过结尾空白并落在结尾分号之前', function() {
            expect(extractor.getSQLBodyEnd('SELECT * FROM tbl')).to.equal(17);
            expect(extractor.getSQLBodyEnd('SELECT * FROM tbl   ')).to.equal(17);
            expect(extractor.getSQLBodyEnd('SELECT * FROM tbl;')).to.equal(17);
            expect(extractor.getSQLBodyEnd('SELECT * FROM tbl ;  ')).to.equal(17);
            expect(extractor.getSQLBodyEnd('')).to.equal(0);
            expect(extractor.getSQLBodyEnd(null)).to.equal(0);
        });
    });

    describe('extractWhereDateRanges', () => {
        const configFields = [
            { FieldName: '购进日期', DefinedTitle: '购进日期' },
            { FieldName: '入库时间', DefinedTitle: '入库日期' },
        ];

        it('>= 与 < 组成的区间换算为闭区间文案，并按 DefinedTitle 展示', () => {
            const sql = 'SELECT [单据号] FROM [Qry_A] WHERE [购进日期]>=#2026-01-01# AND [购进日期]<#2027-01-01# ORDER BY [购进日期] DESC';
            expect(extractor.extractWhereDateRanges(sql, configFields)).to.deep.equal(['**购进日期** 2026-01-01 至 2026-12-31']);
        });

        it('支持 BETWEEN、反向比较与单引号 ISO 日期', () => {
            expect(extractor.extractWhereDateRanges('SELECT a FROM t WHERE [购进日期] BETWEEN #2026-01-01# AND #2026-01-31#', configFields))
                .to.deep.equal(['**购进日期** 2026-01-01 至 2026-01-31']);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t WHERE #2026-06-01# <= [入库时间]', configFields))
                .to.deep.equal(['**入库日期** >= 2026-06-01']);
            expect(extractor.extractWhereDateRanges("SELECT a FROM t WHERE [入库时间] >= '2026-02-01' AND [入库时间] < '2026-03-01'", configFields))
                .to.deep.equal(['**入库日期** 2026-02-01 至 2026-02-28']);
        });

        it('多个日期字段各自成条，ORDER BY/GROUP BY 不参与提取', () => {
            const sql = 'SELECT a FROM t WHERE [购进日期] >= #2026-01-01# AND [入库时间] <= #2026-06-30# GROUP BY [客户] ORDER BY [购进日期]';
            expect(extractor.extractWhereDateRanges(sql, configFields)).to.deep.equal([
                '**购进日期** >= 2026-01-01',
                '**入库日期** <= 2026-06-30',
            ]);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t GROUP BY a ORDER BY [购进日期] >= #2026-01-01#', configFields))
                .to.deep.equal([]);
        });

        it('WHERE 不含日期条件时返回空数组', () => {
            expect(extractor.extractWhereDateRanges("SELECT a FROM t WHERE [单据状态]=3 AND [仓库]='总仓'", configFields)).to.deep.equal([]);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t', configFields)).to.deep.equal([]);
            expect(extractor.extractWhereDateRanges('', configFields)).to.deep.equal([]);
        });

        it('兼容注释、双引号/反引号标识符与单引号 BETWEEN', () => {
            expect(extractor.extractWhereDateRanges('SELECT a FROM t WHERE /* order by ignore */ [购进日期] >= #2026-01-01#', configFields))
                .to.deep.equal(['**购进日期** >= 2026-01-01']);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t -- group by ignore\nWHERE [购进日期] <= #2026-12-31#', configFields))
                .to.deep.equal(['**购进日期** <= 2026-12-31']);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t /* where x=1 */ WHERE [购进日期] = #2026-05-01#', configFields))
                .to.deep.equal(['**购进日期** = 2026-05-01']);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t WHERE c."购进日期" <= \'2026-06-30\'', configFields))
                .to.deep.equal(['**购进日期** <= 2026-06-30']);
            expect(extractor.extractWhereDateRanges('SELECT a FROM t WHERE `入库时间` BETWEEN \'2026-02-01\' AND \'2026-02-28\'', configFields))
                .to.deep.equal(['**入库日期** 2026-02-01 至 2026-02-28']);
        });
    });

    describe('extractWhereDatePredicates()', () => {
        it('按 WHERE 中出现顺序逐条返回日期谓词，不合并区间、不做严格不等号换算、不去重', () => {
            const sql = 'SELECT TOP 100 [单据编号] FROM [Qry_Data_采购明细] '
                + 'WHERE [开单时间]>=#2025-05-01# AND [开单时间]<#2025-06-01# AND [单据状态]=3 '
                + 'AND [开单时间]<#2025-06-01# ORDER BY [开单时间]';
            expect(extractor.extractWhereDatePredicates(sql)).to.deep.equal([
                { field: '开单时间', op: '>=', value: '2025-05-01' },
                { field: '开单时间', op: '<', value: '2025-06-01' },
                { field: '开单时间', op: '<', value: '2025-06-01' },
            ]);
        });

        it('BETWEEN 保留为单条 between（起~止），与比较式按出现顺序混排并保留 !=', () => {
            const sql = 'SELECT a FROM t WHERE [入库时间] BETWEEN #2026-01-01# AND #2026-01-31# '
                + "AND [购进日期] = '2026-02-01' AND [入库时间] != #2026-02-02#";
            expect(extractor.extractWhereDatePredicates(sql)).to.deep.equal([
                { field: '入库时间', op: 'between', value: '2026-01-01~2026-01-31' },
                { field: '购进日期', op: '=', value: '2026-02-01' },
                { field: '入库时间', op: '!=', value: '2026-02-02' },
            ]);
        });

        it('支持表前缀、引号标识符、单引号 ISO 日期、中文日期与反向比较（操作符对调）', () => {
            const sql = 'SELECT a FROM t WHERE c."购进日期" >= \'2026-02-01\' '
                + 'AND #2026-06-01# <= [入库时间] AND `入库时间` <= #2026年12月31日# '
                + 'AND [入库时间] >= #2026-01-01 08:30#';
            expect(extractor.extractWhereDatePredicates(sql)).to.deep.equal([
                { field: '购进日期', op: '>=', value: '2026-02-01' },
                { field: '入库时间', op: '>=', value: '2026-06-01' },
                { field: '入库时间', op: '<=', value: '2026-12-31' },
                { field: '入库时间', op: '>=', value: '2026-01-01 08:30' },
            ]);
        });

        it('非法日期与非日期条件被忽略，无日期条件或入参非法时返回空数组', () => {
            expect(extractor.extractWhereDatePredicates(
                'SELECT a FROM t WHERE [购进日期] >= #2026-02-31# AND [购进日期] >= #2026-01-01#'
            )).to.deep.equal([{ field: '购进日期', op: '>=', value: '2026-01-01' }]);
            expect(extractor.extractWhereDatePredicates("SELECT a FROM t WHERE [单据状态]=3 AND [仓库]='总仓'"))
                .to.deep.equal([]);
            expect(extractor.extractWhereDatePredicates('SELECT a FROM t')).to.deep.equal([]);
            expect(extractor.extractWhereDatePredicates('SELECT a FROM t WHERE [购进日期] >= #2026-01-01# ORDER BY [购进日期]'))
                .to.deep.equal([{ field: '购进日期', op: '>=', value: '2026-01-01' }]);
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.extractWhereDatePredicates(value)).to.deep.equal([]);
            });
        });

        it('顶层 WHERE 区间内嵌套子查询中的日期条件也会被匹配（不区分括号层级）', () => {
            const sql = 'SELECT a FROM t WHERE id IN (SELECT id FROM d WHERE [购进日期]>=#2026-01-01#) '
                + 'AND [入库时间] <= #2026-06-30# ORDER BY [入库时间]';
            expect(extractor.extractWhereDatePredicates(sql)).to.deep.equal([
                { field: '购进日期', op: '>=', value: '2026-01-01' },
                { field: '入库时间', op: '<=', value: '2026-06-30' },
            ]);
        });
    });

    describe('extractWhereMatchPredicates()', () => {
        it('按出现顺序提取 [字段] LIKE/= 条件，字段 key 与 value 归一化为小写', () => {
            const sql = "SELECT * FROM [Qry_药品库存] WHERE [药品名称] LIKE '*阿莫*' AND [规格] = '0.25G' AND [数量] = 100";
            expect(extractor.extractWhereMatchPredicates(sql)).to.deep.equal([
                { field: '药品名称', key: '药品名称', op: 'like', value: '*阿莫*' },
                { field: '规格', key: '规格', op: '=', value: '0.25g' },
                { field: '数量', key: '数量', op: '=', value: '100' },
            ]);
        });

        it('支持双引号与负数字面量，field 保留原文大小写、key 转小写', () => {
            expect(extractor.extractWhereMatchPredicates('SELECT a FROM t WHERE [BillNo] = "A001" AND [Qty] = -3.5'))
                .to.deep.equal([
                    { field: 'BillNo', key: 'billno', op: '=', value: 'a001' },
                    { field: 'Qty', key: 'qty', op: '=', value: '-3.5' },
                ]);
        });

        it('日期常量、非方括号字段与非 LIKE/= 条件不被提取', () => {
            const sql = "SELECT a FROM t WHERE [生产日期] >= #2026-01-01# AND 规格 = '0.25g' "
                + "AND [数量] <> 10 AND [仓库] IN ('总仓','分仓') AND [名称] NOT LIKE '*a*'";
            expect(extractor.extractWhereMatchPredicates(sql)).to.deep.equal([]);
        });

        it('只读顶层 WHERE 区间，SELECT 与 ORDER BY 中的同名写法不参与', () => {
            expect(extractor.extractWhereMatchPredicates(
                "SELECT [a] = '1' FROM t ORDER BY [名称] = 'x'"
            )).to.deep.equal([]);
            expect(extractor.extractWhereMatchPredicates(
                "SELECT a FROM t WHERE [厂商] = '爱得' ORDER BY [厂商] = '其他'"
            )).to.deep.equal([{ field: '厂商', key: '厂商', op: '=', value: '爱得' }]);
        });

        it('顶层 WHERE 区间内嵌套子查询中的匹配条件也会被提取（与日期谓词同口径）', () => {
            const sql = "SELECT a FROM t WHERE id IN (SELECT id FROM d WHERE [状态] = 'OK') AND [仓库] = '总仓'";
            expect(extractor.extractWhereMatchPredicates(sql)).to.deep.equal([
                { field: '状态', key: '状态', op: '=', value: 'ok' },
                { field: '仓库', key: '仓库', op: '=', value: '总仓' },
            ]);
        });

        it('无 WHERE、无匹配条件或入参非法时返回空数组', () => {
            expect(extractor.extractWhereMatchPredicates('SELECT a FROM t')).to.deep.equal([]);
            expect(extractor.extractWhereMatchPredicates('SELECT a FROM t WHERE [状态] <> 3 AND [数量] BETWEEN 1 AND 2')).to.deep.equal([]);
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.extractWhereMatchPredicates(value)).to.deep.equal([]);
            });
        });
    });

    describe('hasAggregateStructure()', () => {
        it('明细查询（无分组与聚合函数）返回 false', () => {
            expect(extractor.hasAggregateStructure(
                'SELECT [药品名称], [数量] FROM Qry_库存 WHERE [数量] > 0 ORDER BY [数量] DESC'
            )).to.equal(false);
        });

        it('顶层 GROUP BY / HAVING（含跨行与大小写）返回 true', () => {
            expect(extractor.hasAggregateStructure(
                'SELECT [药品名称] FROM Qry_库存 GROUP BY [药品名称]'
            )).to.equal(true);
            expect(extractor.hasAggregateStructure(
                'SELECT [客户] FROM Qry_Bill GROUP BY [客户] HAVING COUNT(*) > 1'
            )).to.equal(true);
            expect(extractor.hasAggregateStructure(
                'select [客户] from Qry_Bill group\nby [客户] having sum([金额]) > 0'
            )).to.equal(true);
        });

        it('只有聚合函数（无 GROUP BY）也返回 true', () => {
            expect(extractor.hasAggregateStructure('SELECT COUNT(*) AS [总数] FROM Qry_库存')).to.equal(true);
            expect(extractor.hasAggregateStructure('SELECT Sum([金额]) FROM Qry_Bill')).to.equal(true);
            expect(extractor.hasAggregateStructure('SELECT AVG([单价]), MAX([数量]), MIN([数量]) FROM Qry_库存')).to.equal(true);
        });

        it('字段名、字符串常量与注释中的聚合样式文本不误判', () => {
            expect(extractor.hasAggregateStructure(
                "SELECT [sum], [count] FROM Qry_库存 WHERE [备注] = 'avg(' -- max("
            )).to.equal(false);
            expect(extractor.hasAggregateStructure(
                'SELECT [名称] FROM Qry_库存 /* GROUP BY [名称] */'
            )).to.equal(false);
        });

        it('GROUP BY 只认顶层，聚合函数不区分括号层级', () => {
            expect(extractor.hasAggregateStructure(
                'SELECT * FROM (SELECT [客户] FROM Qry_Bill GROUP BY [客户]) AS t'
            )).to.equal(false);
            expect(extractor.hasAggregateStructure(
                'SELECT [客户] FROM Qry_Bill WHERE [金额] > (SELECT AVG([金额]) FROM Qry_Bill)'
            )).to.equal(true);
            expect(extractor.hasAggregateStructure(
                'SELECT [客户] FROM Qry_Bill ORDER BY SUM([金额]) DESC'
            )).to.equal(true);
        });

        it('非字符串或空串返回 false', () => {
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.hasAggregateStructure(value)).to.equal(false);
            });
        });
    });

    describe('matchSelectPrefix()', () => {
        it('返回 SELECT 列表起始下标（含前导空白、多个空白与大小写）', () => {
            const sql = 'SELECT [a], [b] FROM t';
            expect(extractor.matchSelectPrefix(sql)).to.equal(sql.indexOf('[a]'));
            const padded = '  SeLeCt   [a] FROM t';
            expect(extractor.matchSelectPrefix(padded)).to.equal(padded.indexOf('[a]'));
            const tab = 'select\t[a] FROM t';
            expect(extractor.matchSelectPrefix(tab)).to.equal(tab.indexOf('[a]'));
        });

        it('兼容 DISTINCT / DISTINCTROW / ALL / TOP n [PERCENT] 任意组合', () => {
            const cases = [
                'SELECT DISTINCT [a] FROM t',
                'SELECT ALL [a] FROM t',
                'SELECT DISTINCTROW [a] FROM t',
                'SELECT TOP 100 [a] FROM t',
                'Select DISTINCT Top 10 Percent [a] FROM t',
                'SELECT ALL DISTINCT [a] FROM t',
                'select top 1 percent distinctrow all [a] from t'
            ];
            cases.forEach((sql) => {
                expect(extractor.matchSelectPrefix(sql)).to.equal(sql.indexOf('[a]'), sql);
            });
        });

        it('TOP 后面不是数字或缺少空白时停止匹配，返回已消耗前缀的下标', () => {
            const sql = 'SELECT TOP 10x [a] FROM t';
            expect(extractor.matchSelectPrefix(sql)).to.equal('SELECT '.length);
            expect(extractor.matchSelectPrefix('SELECT DISTINCT')).to.equal('SELECT '.length);
        });

        it('不以 SELECT 开头、SELECT 后缺空白或入参非法时返回 null', () => {
            expect(extractor.matchSelectPrefix('INSERT INTO t SELECT a FROM t')).to.equal(null);
            expect(extractor.matchSelectPrefix('WHERE a=1 SELECT b')).to.equal(null);
            expect(extractor.matchSelectPrefix('SELECT')).to.equal(null);
            expect(extractor.matchSelectPrefix('SELECT* FROM t')).to.equal(null);
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.matchSelectPrefix(value)).to.equal(null);
            });
        });
    });

    describe('findTopLevelFromIndex()', () => {
        it('返回顶层 FROM 的起始下标', () => {
            const sql = 'SELECT [a], [b] FROM [dbo].[视图]';
            expect(extractor.findTopLevelFromIndex(sql)).to.equal(sql.indexOf(' FROM ') + 1);
            expect(extractor.findTopLevelFromIndex(sql, 100)).to.equal(-1);
        });

        it('跳过字符串、注释、带引号标识符与子查询中的 FROM', () => {
            const sql = "SELECT 'FROM x' AS [from], (SELECT [a] FROM sub) AS s FROM main -- FROM tail";
            expect(extractor.findTopLevelFromIndex(sql)).to.equal(sql.lastIndexOf('FROM main'));
            const quoted = 'SELECT "from", [from] FROM t';
            expect(extractor.findTopLevelFromIndex(quoted)).to.equal(quoted.indexOf('FROM t'));
        });

        it('按 fromIndex 跳过前面的 FROM，并按关键词边界识别', () => {
            const sql = 'SELECT a FROM t1 UNION SELECT b FROM t2';
            const first = sql.indexOf('FROM t1');
            const second = sql.indexOf('FROM t2');
            expect(extractor.findTopLevelFromIndex(sql)).to.equal(first);
            expect(extractor.findTopLevelFromIndex(sql, first + 1)).to.equal(second);
            expect(extractor.findTopLevelFromIndex('SELECT from_date FROM t')).to.equal('SELECT from_date '.length);
        });

        it('无 FROM 或入参非法时返回 -1', () => {
            expect(extractor.findTopLevelFromIndex('SELECT 1')).to.equal(-1);
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.findTopLevelFromIndex(value)).to.equal(-1);
            });
        });
    });

    describe('splitTopLevelCommas()', () => {
        it('按顶层逗号拆分并保留片段原文与空白', () => {
            expect(extractor.splitTopLevelCommas('[a], [b], SUM([c])'))
                .to.deep.equal(['[a]', ' [b]', ' SUM([c])']);
            expect(extractor.splitTopLevelCommas('[a]')).to.deep.equal(['[a]']);
        });

        it('忽略括号、引号、带引号标识符与注释中的逗号', () => {
            expect(extractor.splitTopLevelCommas('IIf([a] > 1, 2, 3) AS [x], [b]'))
                .to.deep.equal(['IIf([a] > 1, 2, 3) AS [x]', ' [b]']);
            expect(extractor.splitTopLevelCommas('[a, b], "c, d", `e, f`'))
                .to.deep.equal(['[a, b]', ' "c, d"', ' `e, f`']);
            expect(extractor.splitTopLevelCommas("'it''s, ok' AS [s], [b]"))
                .to.deep.equal(["'it''s, ok' AS [s]", ' [b]']);
            expect(extractor.splitTopLevelCommas('[a], -- x, y\n[b]'))
                .to.deep.equal(['[a]', ' -- x, y\n[b]']);
        });

        it('空串与非字符串返回空数组', () => {
            [undefined, null, 123, {}, '', []].forEach((value) => {
                expect(extractor.splitTopLevelCommas(value)).to.deep.equal([]);
            });
        });
    });

    describe('sanitizeSelectSql()', () => {
        it('去掉首尾空白、Markdown 代码块围栏与结尾分号', () => {
            expect(extractor.sanitizeSelectSql('  SELECT [a] FROM t  ')).to.equal('SELECT [a] FROM t');
            expect(extractor.sanitizeSelectSql('```sql\nSELECT [a] FROM t;\n```')).to.equal('SELECT [a] FROM t');
            expect(extractor.sanitizeSelectSql('```\nselect [a] from t\n```')).to.equal('select [a] from t');
            expect(extractor.sanitizeSelectSql('SELECT [a] FROM t;;')).to.equal('SELECT [a] FROM t');
        });

        it('非 SELECT 语句或入参非法返回空串', () => {
            expect(extractor.sanitizeSelectSql('UPDATE t SET a=1')).to.equal('');
            expect(extractor.sanitizeSelectSql('WITH x AS (SELECT 1) SELECT * FROM x')).to.equal('');
            expect(extractor.sanitizeSelectSql('SELECTED FROM t')).to.equal('');
            expect(extractor.sanitizeSelectSql('')).to.equal('');
            [undefined, null, 123, {}, []].forEach((value) => {
                expect(extractor.sanitizeSelectSql(value)).to.equal('');
            });
        });

        it('多语句或含禁用关键字判为非法（禁用词按原始文本词边界匹配）', () => {
            expect(extractor.sanitizeSelectSql('SELECT [a] FROM t; DELETE FROM t')).to.equal('');
            expect(extractor.sanitizeSelectSql('select [a]; from t')).to.equal('');
            expect(extractor.sanitizeSelectSql('SELECT [a] FROM t WHERE [delete] = 1')).to.equal('');
            expect(extractor.sanitizeSelectSql('select [drop_flag] from t')).to.equal('select [drop_flag] from t');
        });

        it('UNION 等合法单条 SELECT 原样保留', () => {
            const sql = 'select * from t union all select * from t2';
            expect(extractor.sanitizeSelectSql(sql)).to.equal(sql);
        });
    });

    describe('extractSelectColumns()', () => {
        it('解析来源字段与显式/隐式别名（去引号）', () => {
            const sql = 'SELECT [t].[客户] AS [客户名称], [t].[金额] [金额别名], [备注] AS "note", [数量] AS `qty`, [t].[单据号] FROM Qry_Bill t';
            expect(extractor.extractSelectColumns(sql)).to.deep.equal([
                { field: '客户', key: '客户', alias: '客户名称', aggregate: '' },
                { field: '金额', key: '金额', alias: '金额别名', aggregate: '' },
                { field: '备注', key: '备注', alias: 'note', aggregate: '' },
                { field: '数量', key: '数量', alias: 'qty', aggregate: '' },
                { field: '单据号', key: '单据号', alias: '', aggregate: '' }
            ]);
        });

        it('解析聚合函数表达式与字段名', () => {
            const sql = 'SELECT [客户], SUM([金额]) AS [金额合计], count(orderNo), AVG([折扣]) FROM Qry_Bill GROUP BY [客户]';
            expect(extractor.extractSelectColumns(sql)).to.deep.equal([
                { field: '客户', key: '客户', alias: '', aggregate: '' },
                { field: '金额', key: '金额', alias: '金额合计', aggregate: 'SUM' },
                { field: 'orderNo', key: 'orderno', alias: '', aggregate: 'COUNT' },
                { field: '折扣', key: '折扣', alias: '', aggregate: 'AVG' }
            ]);
        });

        it('兼容 SELECT 前缀修饰符，跳过 * 与无法识别来源的表达式', () => {
            const sql = 'SELECT DISTINCT TOP 10 *, [a], 1+1 AS [常量] FROM t';
            expect(extractor.extractSelectColumns(sql)).to.deep.equal([
                { field: 'a', key: 'a', alias: '', aggregate: '' }
            ]);
        });

        it('无法确定来源的聚合表达式（如 COUNT(*)）被跳过', () => {
            const sql = 'SELECT COUNT(*) AS [总数], [a] FROM t';
            expect(extractor.extractSelectColumns(sql)).to.deep.equal([
                { field: 'a', key: 'a', alias: '', aggregate: '' }
            ]);
        });

        it('非 SELECT 语句、缺顶层 FROM、仅通配符或入参非法返回空数组', () => {
            expect(extractor.extractSelectColumns('UPDATE t SET a=1')).to.deep.equal([]);
            expect(extractor.extractSelectColumns('SELECT [a]')).to.deep.equal([]);
            expect(extractor.extractSelectColumns('SELECT * FROM t')).to.deep.equal([]);
            [undefined, null, 123, {}, '', '   '].forEach((value) => {
                expect(extractor.extractSelectColumns(value)).to.deep.equal([]);
            });
        });
    });
});
