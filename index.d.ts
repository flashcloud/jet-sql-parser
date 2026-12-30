export interface SQLClause {
    /** 统一为大写、以单个空格分隔的子句关键字，如 FROM、GROUP BY、ORDER BY */
    keyword: string;
    /** 子句关键字在原始 SQL 中的起始下标 */
    index: number;
    /** 子句关键字在原始 SQL 中的长度（可能包含跨行空白） */
    length: number;
}

export interface SQLClauses {
    /** FROM 后紧跟的数据视图名称（保留 []/""/`` 与 schema 前缀）；无法识别时为空串 */
    fromTarget: string;
    /** 顶层 WHERE 条件文本（不含 WHERE 关键字与结尾分号）；不存在时为空串 */
    whereCondition: string;
    /** 顶层 ORDER BY 排序文本（不含 ORDER BY 关键字与结尾分号）；不存在时为空串 */
    orderBy: string;
}

export interface QueryField {
    FieldName?: string;
    DefinedTitle?: string;
    [key: string]: unknown;
}

/**
 * 生成与 SQL 语句等长的掩码串：注释、字符串常量、带引号标识符内容替换为空格，只保留语句结构（保留换行）。
 * 入参不是非空字符串时返回空串。
 */
export function buildSQLCodeMask(sqlString: string): string;

/** 查找掩码串中顶层的子句关键字（SELECT/FROM/WHERE/GROUP BY/ORDER BY/HAVING/UNION/WITH OWNERACCESS OPTION） */
export function findTopLevelSQLClauses(codeMask: string): SQLClause[];

/** 判断掩码串中是否存在位于括号外（顶层）的指定关键字（不区分大小写，可含空白） */
export function hasTopLevelKeyword(codeMask: string, word: string): boolean;

/** 取 SQL 语句正文的结束位置：跳过结尾空白并落在结尾分号之前 */
export function getSQLBodyEnd(sqlString: string): number;

/** 抽取 FROM 后紧跟的数据视图名称；FROM 后为子查询时递归取其 FROM 数据视图名 */
export function extractFromTarget(sqlString: string): string;

/** 判断顶层 FROM 是否只有一个数据视图（多表连接、逗号多表、FROM 子查询均返回 false） */
export function isSingleFromTarget(sqlString: string): boolean;

/** 抽取顶层 WHERE 条件文本（不含 WHERE 关键字与结尾分号） */
export function extractWhereCondition(sqlString: string): string;

/** 抽取顶层 ORDER BY 排序文本（不含 ORDER BY 关键字与结尾分号） */
export function extractOrderBy(sqlString: string): string;

/** 一次性抽取 FROM 数据视图名、WHERE 条件与 ORDER BY 排序文本 */
export function extractSQLClauses(sqlString: string): SQLClauses;

/** 去掉标识符外层的 []、"" 或 `` */
export function unquoteIdent(value: string): string;

export interface WhereDatePredicate {
    /** 去掉表前缀与 []/""/`` 引号后的真实字段名，大小写保留原文 */
    field: string;
    /** 条件操作符原样保留：>= <= > < = <> !=，BETWEEN 统一为 between；反向写法的操作符已对调为等价正向操作符 */
    op: string;
    /** 归一化后的日期文本（YYYY-MM-DD 或 YYYY-MM-DD HH:MM[:SS]）；between 为 `起点~终点` */
    value: string;
}

/**
 * 提取 SQL 顶层 WHERE 条件中的日期范围文案（如 ['**购进日期** 2026-01-01 至 2026-12-31']）。
 * @param sql SELECT 语句
 * @param fields 查询配置字段，用于把 FieldName 映射为 DefinedTitle 展示
 */
export function extractWhereDateRanges(sql: string, fields?: ReadonlyArray<QueryField>): string[];

/**
 * 提取 SQL 顶层 WHERE 条件中的日期谓词（未归并的原始条件列表，按出现顺序）。
 * 不按字段聚合、不合并上下限、不做严格不等号闭区间换算、不去重；BETWEEN 保留为单条 op='between'，
 * value 为 `起点~终点`。无日期条件或入参非法时返回 []。
 */
export function extractWhereDatePredicates(sql: string): WhereDatePredicate[];

export interface WhereMatchPredicate {
    /** 方括号字段名（去掉首尾空白），大小写保留原文 */
    field: string;
    /** 小写字段名，便于分组比对 */
    key: string;
    /** 小写操作符：'like' 或 '=' */
    op: string;
    /** 去掉首尾空白并转小写的字面量文本（单/双引号字符串或数字） */
    value: string;
}

/**
 * 提取 SQL 顶层 WHERE 条件中的等值/模糊匹配谓词（未归并的原始条件列表，按出现顺序）。
 * 仅识别 `[字段] LIKE 字面量` 与 `[字段] = 字面量`（字面量支持 '...'、"..." 与数字）；
 * 日期常量 #...#、非方括号字段、IN/BETWEEN/比较运算符等写法不会被提取。
 * 无条件或入参非法时返回 []。
 */
export function extractWhereMatchPredicates(sql: string): WhereMatchPredicate[];

/**
 * 判断 SQL 是否包含聚合/分组结构（用于区分明细查询与汇总查询）。
 * 顶层出现 GROUP BY 或 HAVING（子查询括号内的不算），或掩码串中出现
 * sum/count/avg/max/min 函数调用（不区分括号层级）时返回 true。
 * 非字符串、空串返回 false。
 */
export function hasAggregateStructure(sql: string): boolean;

/**
 * 匹配 SELECT 语句开头的 SELECT 前缀（兼容 DISTINCTROW / DISTINCT / ALL / TOP n [PERCENT] 任意组合），
 * 返回 SELECT 列表（第一个输出项）的起始下标。
 * 非字符串、不以 SELECT 开头或 SELECT 后缺少空白时返回 null。
 */
export function matchSelectPrefix(sql: string): number | null;

/** 从指定下标向后查找顶层 FROM 关键字位置；找不到或入参非法返回 -1 */
export function findTopLevelFromIndex(sqlString: string, fromIndex?: number): number;

/** 在顶层（括号、注释、引号与带引号标识符之外）按逗号拆分文本；非字符串或空串返回 [] */
export function splitTopLevelCommas(text: string): string[];

/**
 * 清洗并校验单条 SELECT 语句：去掉 Markdown 代码块围栏与结尾分号，只允许单条 SELECT，
 * 出现多语句或 INSERT/UPDATE/DELETE/DROP/ALTER/TRUNCATE/GRANT/REVOKE/EXEC/EXECUTE 等关键字时返回空串。
 */
export function sanitizeSelectSql(sql: string): string;

export interface SelectColumn {
    /** 来源字段/列名（已去掉 []/""/`` 引号），大小写保留原文 */
    field: string;
    /** 小写字段名，便于大小写不敏感匹配 */
    key: string;
    /** AS 别名（已去掉引号）；无别名时为空串 */
    alias: string;
    /** 大写聚合函数名（SUM/COUNT/AVG/MAX/MIN）；非聚合列为空串 */
    aggregate: string;
}

/**
 * 解析 SELECT 列表每一项的来源字段、别名与聚合函数（按 SELECT 出现顺序，同一字段可出现多次）。
 * 通配符 * 与无法识别来源字段的表达式会被跳过；非 SELECT 语句、缺少顶层 FROM 或入参非法时返回 []。
 */
export function extractSelectColumns(sql: string): SelectColumn[];
