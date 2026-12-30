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

/**
 * 提取 SQL 顶层 WHERE 条件中的日期范围文案（如 ['**购进日期** 2026-01-01 至 2026-12-31']）。
 * @param sql SELECT 语句
 * @param fields 查询配置字段，用于把 FieldName 映射为 DefinedTitle 展示
 */
export function extractWhereDateRanges(sql: string, fields?: ReadonlyArray<QueryField>): string[];
