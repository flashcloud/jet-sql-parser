'use strict';

/**
 * MS Access SQL 子句抽取工具（jet-sql-parser）。
 * 用于从一条 SELECT 语句中抽取：
 *   1.FROM 后紧跟的数据视图（表/查询）名称；
 *   2.顶层 WHERE 的条件文本；
 *   3.顶层 ORDER BY 的排序文本。
 * 定位子句关键字时只认顶层（括号外）且不属于注释、字符串常量、带引号标识符的内容，
 * 避免把子查询或数据里的同名关键字（如 'where'、[order by]、-- 注释）误当成子句起点。
 */
//带引号标识符的结束符；单引号是字符串常量，不允许作为 FROM 的数据视图名
const IDENTIFIER_QUOTE_CLOSING = { '[': ']', '"': '"', '`': '`' };
//未加引号的标识符可包含的字符（含中文等 Unicode 字母）
const UNQUOTED_IDENTIFIER_CHAR = /^[\p{L}\p{N}_$]$/u;
//未加引号时不能作为标识符的 SQL 保留字，避免把“FROM WHERE”这类残缺语句解析成表名
const SQL_RESERVED_WORDS = new Set([
    'SELECT', 'FROM', 'WHERE', 'GROUP', 'ORDER', 'BY', 'HAVING', 'UNION',
    'JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON', 'AS',
    'WITH', 'OWNERACCESS', 'OPTION', 'DISTINCT', 'TOP', 'INSERT', 'UPDATE', 'DELETE'
]);
//顶层子句关键字：WITH OWNERACCESS OPTION 是 MS Access 特有的语句结尾子句
const TOP_LEVEL_CLAUSE_PATTERN = /\b(select|from|where|group\s+by|order\s+by|having|union|with\s+owneraccess(?:\s+option)?)\b/gi;
//WHERE 条件之后可能出现的顶层子句关键字（不含 UNION 分支里的 FROM 等）
const WHERE_BOUNDARY_KEYWORDS = [
    'GROUP BY', 'HAVING', 'ORDER BY', 'UNION', 'WITH OWNERACCESS OPTION', 'WITH OWNERACCESS'
];
//ORDER BY 之后可能出现的顶层子句关键字
const ORDER_BY_BOUNDARY_KEYWORDS = ['UNION', 'WITH OWNERACCESS OPTION', 'WITH OWNERACCESS'];
//FROM 后紧跟这些关键字说明是多表连接
const FROM_JOIN_KEYWORDS = new Set(['JOIN', 'INNER', 'LEFT', 'RIGHT', 'FULL', 'OUTER', 'CROSS', 'ON']);
//单一数据视图之后可能出现的顶层子句起始关键字
const FROM_TERMINATOR_KEYWORDS = new Set(['WHERE', 'GROUP', 'HAVING', 'ORDER', 'UNION', 'WITH', 'PIVOT', 'OPTION']);

/**
 * 生成与SQL语句等长的掩码串：注释、字符串常量、带引号的标识符内容全部替换为空格，只保留语句结构。
 * 长度与原文一一对应，便于用掩码串中关键字的位置去切割原始SQL。
 * @param {string} sqlString 待处理的SQL语句
 * @returns {string} 等长掩码串；入参不是非空字符串时返回空串
 */
function buildSQLCodeMask(sqlString) {
    if (typeof sqlString !== 'string' || sqlString === '') return '';

    const closingQuotes = { "'": "'", '"': '"', '[': ']', '`': '`' };
    const masked = sqlString.split('');

    const blankRange = (start, end) => {
        for (let i = start; i < end && i < masked.length; i++) {
            //保留换行符，避免跨行的注释、字符串把语句的其他行结构合并到一起
            if (masked[i] !== '\n' && masked[i] !== '\r') masked[i] = ' ';
        }
    };

    let i = 0;
    while (i < sqlString.length) {
        const ch = sqlString[i];

        //单行注释：-- 之后到行尾
        if (ch === '-' && sqlString[i + 1] === '-') {
            const lineEnd = sqlString.indexOf('\n', i);
            const end = lineEnd === -1 ? sqlString.length : lineEnd;
            blankRange(i, end);
            i = end;
            continue;
        }

        //多行注释：/* ... */
        if (ch === '/' && sqlString[i + 1] === '*') {
            const commentEnd = sqlString.indexOf('*/', i + 2);
            const end = commentEnd === -1 ? sqlString.length : commentEnd + 2;
            blankRange(i, end);
            i = end;
            continue;
        }

        //字符串常量或带引号的标识符：整体屏蔽，内部的括号、关键字都不参与结构判断
        if (closingQuotes[ch]) {
            const closing = closingQuotes[ch];
            let j = i + 1;
            while (j < sqlString.length) {
                if (sqlString[j] === closing) {
                    if (sqlString[j + 1] === closing) { //内部通过重复引号转义，例如 'it''s'、]]
                        j += 2;
                        continue;
                    }
                    j++;
                    break;
                }
                j++;
            }
            blankRange(i, j);
            i = j;
            continue;
        }

        i++;
    }

    return masked.join('');
}

/**
 * 查找SQL语句中顶层的子句关键字（SELECT/FROM/WHERE/GROUP BY/ORDER BY/HAVING/UNION/WITH OWNERACCESS OPTION）
 * @param {string} codeMask 与SQL语句等长的掩码串，见 buildSQLCodeMask
 * @returns {Array<{keyword: string, index: number, length: number}>} 按出现顺序排列的顶层子句，
 *          keyword 已统一为大写并以单个空格分隔，index/length 对应原始SQL中的位置
 */
function findTopLevelSQLClauses(codeMask) {
    if (typeof codeMask !== 'string' || codeMask === '') return [];

    //depthAt[i] 表示掩码串第i个字符所处的括号层级，子查询内部的关键字层级大于0，不参与定位
    const depthAt = new Array(codeMask.length);
    let depth = 0;
    for (let i = 0; i < codeMask.length; i++) {
        depthAt[i] = depth;
        if (codeMask[i] === '(') depth++;
        else if (codeMask[i] === ')') depth = Math.max(0, depth - 1);
    }

    const clauses = [];
    const clausePattern = new RegExp(TOP_LEVEL_CLAUSE_PATTERN.source, 'gi');
    let matched;
    while ((matched = clausePattern.exec(codeMask)) !== null) {
        if (depthAt[matched.index] !== 0) continue;
        clauses.push({
            keyword: matched[1].replace(/\s+/g, ' ').toUpperCase(),
            index: matched.index,
            length: matched[0].length
        });
    }
    return clauses;
}

/**
 * 取SQL语句正文的结束位置：跳过结尾空白，并落在结尾分号之前，
 * 保证在语句结尾追加的子句不会被拼到分号之后变成第二条语句
 * @param {string} sqlString 只读查询语句
 * @returns {number} 可以插入子句或截取子句正文的结束位置（不含）
 */
function getSQLBodyEnd(sqlString) {
    if (typeof sqlString !== 'string' || sqlString === '') return 0;

    let end = sqlString.length;
    while (end > 0 && /\s/.test(sqlString[end - 1])) end--;
    if (end > 0 && sqlString[end - 1] !== ';') return end;
    //结尾分号不属于正文，结束位置要落在分号（含分号前的空白）之前
    end--;
    while (end > 0 && /\s/.test(sqlString[end - 1])) end--;
    return end;
}

// SELECT 列表前的修饰片段：DISTINCTROW / DISTINCT / ALL / TOP n [PERCENT]（可任意组合、可重复）
const SELECT_PREFIX_MODIFIER_RE = /^(?:distinctrow|distinct|all|top\s+\d+(?:\s+percent)?)\s+/i;

/**
 * 匹配 SELECT 语句开头的 SELECT 前缀（兼容 DISTINCTROW / DISTINCT / ALL / TOP n [PERCENT] 任意组合），
 * 返回 SELECT 列表（第一个输出项）的起始下标，可用于截取 SELECT 列表文本。
 * 非字符串、不以 SELECT 开头或 SELECT 后缺少空白时返回 null。
 * @param {string} sql SELECT 语句
 * @returns {number|null} SELECT 列表起始下标；无法匹配时返回 null
 */
function matchSelectPrefix(sql) {
    if (typeof sql !== 'string') return null;
    const matched = sql.match(/^\s*select\s+/i);
    if (!matched) return null;
    let index = matched[0].length;
    for (;;) {
        const token = sql.slice(index).match(SELECT_PREFIX_MODIFIER_RE);
        if (!token) break;
        index += token[0].length;
    }
    return index;
}

/**
 * 从指定下标开始向后查找顶层的 FROM 关键字位置（跳过括号内子查询、注释、字符串与带引号标识符内容）。
 * 基于掩码串定位，FROM 作为字符串、注释或带引号标识符内容出现时不会被误判。
 * @param {string} sqlString SELECT 语句
 * @param {number} [fromIndex=0] 起始下标（如 matchSelectPrefix 的返回值）
 * @returns {number} 顶层 FROM 的起始下标；找不到或入参非法时返回 -1
 */
function findTopLevelFromIndex(sqlString, fromIndex = 0) {
    if (typeof sqlString !== 'string' || sqlString === '') return -1;
    const start = typeof fromIndex === 'number' && Number.isFinite(fromIndex) ? Math.max(0, fromIndex) : 0;
    const clauses = findTopLevelSQLClauses(buildSQLCodeMask(sqlString));
    const matched = clauses.find(clause => clause.keyword === 'FROM' && clause.index >= start);
    return matched ? matched.index : -1;
}

/**
 * 在顶层（括号外、注释与带引号内容外）按逗号拆分文本，常用于拆分 SELECT 列表。
 * 引号内的逗号（含 '' 重复引号转义）、方括号/双引号/反引号标识符内的逗号、
 * 括号内（如函数参数、子查询）的逗号都不会被当作分隔符；各片段保留原始空白。
 * @param {string} text 待拆分文本
 * @returns {string[]} 拆分后的片段；非字符串或空串返回 []
 */
function splitTopLevelCommas(text) {
    if (typeof text !== 'string' || text === '') return [];
    const codeMask = buildSQLCodeMask(text);
    const parts = [];
    let depth = 0;
    let start = 0;
    for (let i = 0; i < codeMask.length; i++) {
        const ch = codeMask[i];
        if (ch === '(') { depth++; continue; }
        if (ch === ')') { depth = Math.max(0, depth - 1); continue; }
        if (ch === ',' && depth === 0) {
            parts.push(text.slice(start, i));
            start = i + 1;
        }
    }
    parts.push(text.slice(start));
    return parts;
}

/**
 * 跳过指定位置之后的空白与注释（WITH OWNERACCESS OPTION 等关键字定位后使用）
 * @param {string} sqlString 原始SQL语句
 * @param {number} startIndex 起始位置
 * @returns {number} 第一个有效字符的位置
 */
function skipWhitespaceAndComments(sqlString, startIndex) {
    let i = startIndex;
    while (i < sqlString.length) {
        if (/\s/.test(sqlString[i])) {
            i++;
            continue;
        }
        if (sqlString[i] === '-' && sqlString[i + 1] === '-') {
            const lineEnd = sqlString.indexOf('\n', i);
            i = lineEnd === -1 ? sqlString.length : lineEnd + 1;
            continue;
        }
        if (sqlString[i] === '/' && sqlString[i + 1] === '*') {
            const commentEnd = sqlString.indexOf('*/', i + 2);
            i = commentEnd === -1 ? sqlString.length : commentEnd + 2;
            continue;
        }
        break;
    }
    return i;
}

/**
 * 读取一个标识符片段（带引号标识符或未加引号的普通标识符）
 * @param {string} sqlString 原始SQL语句
 * @param {number} startIndex 起始位置
 * @returns {{end: number, quoted: boolean}|null} 片段结束位置（不含），无法识别时返回 null
 */
function readIdentifierPart(sqlString, startIndex) {
    const ch = sqlString[startIndex];
    if (ch === undefined) return null;

    if (IDENTIFIER_QUOTE_CLOSING[ch]) {
        const closing = IDENTIFIER_QUOTE_CLOSING[ch];
        let j = startIndex + 1;
        while (j < sqlString.length) {
            if (sqlString[j] === closing) {
                if (sqlString[j + 1] === closing) { //内部通过重复引号转义，例如 ]]、""、``
                    j += 2;
                    continue;
                }
                return { end: j + 1, quoted: true };
            }
            j++;
        }
        //引号未闭合，无法安全识别标识符
        return null;
    }

    let end = startIndex;
    while (end < sqlString.length && UNQUOTED_IDENTIFIER_CHAR.test(sqlString[end])) end++;
    if (end === startIndex) return null;

    const word = sqlString.slice(startIndex, end);
    if (SQL_RESERVED_WORDS.has(word.toUpperCase())) return null;
    return { end, quoted: false };
}

/**
 * 读取 FROM 后的完整标识符，兼容 [schema].[视图名] / "视图名" / `视图名` / [a]]b] 转义
 * @param {string} sqlString 原始SQL语句
 * @param {number} startIndex 起始位置
 * @returns {{value: string, start: number, end: number}|null} 原始标识符文本（含引号/中括号），无法识别时返回 null
 */
function readIdentifierAt(sqlString, startIndex) {
    const firstPart = readIdentifierPart(sqlString, startIndex);
    if (!firstPart) return null;

    let end = firstPart.end;
    while (end < sqlString.length) {
        let cursor = end;
        while (cursor < sqlString.length && /\s/.test(sqlString[cursor])) cursor++;
        if (sqlString[cursor] !== '.') break;
        cursor++;
        while (cursor < sqlString.length && /\s/.test(sqlString[cursor])) cursor++;
        const nextPart = readIdentifierPart(sqlString, cursor);
        if (!nextPart) break;
        end = nextPart.end;
    }

    return { value: sqlString.slice(startIndex, end).trim(), start: startIndex, end };
}

/**
 * 生成顶层子句列表（入参无效时返回 null，便于各抽取函数提前返回空串）
 * @param {string} sqlString 待抽取的SQL语句
 * @returns {Array<{keyword: string, index: number, length: number}>|null}
 */
function getTopLevelClauses(sqlString) {
    if (typeof sqlString !== 'string' || sqlString.trim() === '') return null;
    return findTopLevelSQLClauses(buildSQLCodeMask(sqlString));
}

/**
 * 判断掩码串中是否存在位于括号外（顶层）的指定关键字，子查询、字符串、注释、带引号标识符中的不算
 * @param {string} codeMask 与SQL语句等长的掩码串，见 buildSQLCodeMask
 * @param {string} word 关键字（不区分大小写，可含空白，如 'GROUP BY'）
 * @returns {boolean} 顶层出现该关键字时返回true
 */
function hasTopLevelKeyword(codeMask, word) {
    if (typeof codeMask !== 'string' || codeMask === '') return false;
    if (typeof word !== 'string' || word.trim() === '') return false;

    const depthAt = new Array(codeMask.length);
    let depth = 0;
    for (let i = 0; i < codeMask.length; i++) {
        depthAt[i] = depth;
        if (codeMask[i] === '(') depth++;
        else if (codeMask[i] === ')') depth = Math.max(0, depth - 1);
    }

    const escaped = word.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
    const pattern = new RegExp(`\\b${escaped}\\b`, 'gi');
    let matched;
    while ((matched = pattern.exec(codeMask)) !== null) {
        if (depthAt[matched.index] === 0) return true;
    }
    return false;
}

/**
 * 在指定位置之后查找第一个指定类型的顶层子句位置
 * @param {Array<{keyword: string, index: number}>} clauses 顶层子句列表
 * @param {number} fromIndex 起始位置（含）
 * @param {number} endIndex 结束位置（不含）
 * @param {Array<string>} keywords 边界子句关键字列表
 * @returns {number} 边界子句的起始位置，没有时返回 endIndex
 */
function findNextClauseBoundary(clauses, fromIndex, endIndex, keywords) {
    const found = clauses.find((clause) => clause.index >= fromIndex && clause.index < endIndex
        && keywords.indexOf(clause.keyword) >= 0);
    return found ? found.index : endIndex;
}

/**
 * 在掩码串中查找与指定左括号配对的右括号位置
 * （字符串、注释、带引号标识符内的括号已被掩码屏蔽，不参与配对）
 * @param {string} codeMask 与SQL语句等长的掩码串，见 buildSQLCodeMask
 * @param {number} openIndex 左括号位置
 * @returns {number} 配对右括号位置，括号未闭合时返回 -1
 */
function findMatchingParenthesis(codeMask, openIndex) {
    let depth = 0;
    for (let i = openIndex; i < codeMask.length; i++) {
        if (codeMask[i] === '(') depth++;
        else if (codeMask[i] === ')') {
            depth--;
            if (depth === 0) return i;
        }
    }
    return -1;
}

/**
 * 抽取 FROM 后子查询的数据视图名：剥离包裹括号后递归抽取子查询自身的 FROM，
 * 兼容 FROM ((SELECT ...)) 这类多层括号包裹及嵌套子查询
 * @param {string} sqlString 原始SQL语句
 * @param {number} openIndex FROM 后第一个左括号的位置
 * @returns {string} 子查询最内层数据视图名称，无法识别时返回空串
 */
function extractSubqueryFromTarget(sqlString, openIndex) {
    const codeMask = buildSQLCodeMask(sqlString);
    let cursor = openIndex;
    while (sqlString[cursor] === '(') {
        const closeIndex = findMatchingParenthesis(codeMask, cursor);
        if (closeIndex < 0) return '';
        const innerStart = skipWhitespaceAndComments(sqlString, cursor + 1);
        //仅为括号包裹（如 FROM ((SELECT ...))）时继续向内剥离
        if (sqlString[innerStart] === '(') {
            cursor = innerStart;
            continue;
        }
        return extractFromTarget(sqlString.slice(cursor + 1, closeIndex));
    }
    return '';
}

function extractFromTargetWithClauses(sqlString, clauses) {
    const fromClause = clauses.find((clause) => clause.keyword === 'FROM');
    if (!fromClause) return '';
    const startIndex = skipWhitespaceAndComments(sqlString, fromClause.index + fromClause.length);
    //FROM 后是子查询时，取子查询自身的 FROM 数据视图名
    if (sqlString[startIndex] === '(') {
        return extractSubqueryFromTarget(sqlString, startIndex);
    }
    const identifier = readIdentifierAt(sqlString, startIndex);
    return identifier ? identifier.value : '';
}

function extractWhereConditionWithClauses(sqlString, clauses) {
    const whereClause = clauses.find((clause) => clause.keyword === 'WHERE');
    if (!whereClause) return '';
    const conditionStart = whereClause.index + whereClause.length;
    const bodyEnd = getSQLBodyEnd(sqlString);
    const conditionEnd = findNextClauseBoundary(clauses, conditionStart, bodyEnd, WHERE_BOUNDARY_KEYWORDS);
    return sqlString.slice(conditionStart, conditionEnd).trim();
}

function extractOrderByWithClauses(sqlString, clauses) {
    const orderByClause = clauses.find((clause) => clause.keyword === 'ORDER BY');
    if (!orderByClause) return '';
    const orderStart = orderByClause.index + orderByClause.length;
    const bodyEnd = getSQLBodyEnd(sqlString);
    const orderEnd = findNextClauseBoundary(clauses, orderStart, bodyEnd, ORDER_BY_BOUNDARY_KEYWORDS);
    return sqlString.slice(orderStart, orderEnd).trim();
}

/**
 * 抽取 FROM 后紧跟的数据视图名称。
 * 返回原始标识符文本（保留 []/""/`` 与 schema 前缀，如 [dbo].[视图名]）；FROM 后是子查询时
 * 递归取子查询自身的 FROM 数据视图名，无法识别标识符时返回空串。遇到 UNION 时取第一个分支的 FROM。
 * @param {string} sqlString MS Access 合法查询语句
 * @returns {string} FROM 后的数据视图名称，无法抽取时返回空串
 */
function extractFromTarget(sqlString) {
    const clauses = getTopLevelClauses(sqlString);
    if (!clauses) return '';
    return extractFromTargetWithClauses(sqlString, clauses);
}

/**
 * 读取从指定位置开始的未加引号标识符片段
 * @param {string} sqlString 原始SQL语句
 * @param {number} startIndex 起始位置
 * @returns {{text: string, upper: string, end: number}} 片段文本、大写形式及结束位置（不含）
 */
function readUnquotedWord(sqlString, startIndex) {
    let end = startIndex;
    while (end < sqlString.length && UNQUOTED_IDENTIFIER_CHAR.test(sqlString[end])) end++;
    const text = sqlString.slice(startIndex, end);
    return { text, upper: text.toUpperCase(), end };
}

/**
 * 判断SQL语句的顶层 FROM 是否只有一个数据视图（表或查询）。
 * 多表JOIN、逗号连接多表、FROM 子查询、没有 FROM 或语法无法识别时均返回 false。
 * 支持数据视图名前后带注释、带引号标识符、schema 点号以及 AS/省略 AS 的别名。
 * @param {string} sqlString MS Access 合法查询语句
 * @returns {boolean} FROM 只有一个数据视图时返回true
 */
function isSingleFromTarget(sqlString) {
    const clauses = getTopLevelClauses(sqlString);
    if (!clauses) return false;
    const fromClause = clauses.find((clause) => clause.keyword === 'FROM');
    if (!fromClause) return false;

    let cursor = skipWhitespaceAndComments(sqlString, fromClause.index + fromClause.length);
    //FROM 后直接是括号说明是子查询，无法按数据视图分页
    if (sqlString[cursor] === '(') return false;
    const identifier = readIdentifierAt(sqlString, cursor);
    if (!identifier) return false;
    cursor = skipWhitespaceAndComments(sqlString, identifier.end);

    while (cursor < sqlString.length) {
        const ch = sqlString[cursor];
        if (ch === ';') return true;
        if (ch === ',') return false; //FROM a, b 逗号连接多表

        //带引号的标识符只可能是别名
        if (IDENTIFIER_QUOTE_CLOSING[ch]) {
            const aliasPart = readIdentifierPart(sqlString, cursor);
            if (!aliasPart) return false;
            cursor = skipWhitespaceAndComments(sqlString, aliasPart.end);
            continue;
        }

        const word = readUnquotedWord(sqlString, cursor);
        if (word.text === '') return false; //出现运算符、子查询等非标识符内容，按不可分页处理
        if (FROM_JOIN_KEYWORDS.has(word.upper)) return false;
        if (FROM_TERMINATOR_KEYWORDS.has(word.upper)) return true;
        if (word.upper === 'AS') {
            cursor = skipWhitespaceAndComments(sqlString, word.end);
            const aliasIdentifier = readIdentifierPart(sqlString, cursor);
            if (!aliasIdentifier) return false;
            cursor = skipWhitespaceAndComments(sqlString, aliasIdentifier.end);
            continue;
        }
        //未加 AS 的别名（如 FROM 视图 v），继续判断别名之后的内容
        cursor = skipWhitespaceAndComments(sqlString, word.end);
    }
    return true;
}

// 聚合函数调用：sum/count/avg/max/min 后紧跟左括号（不区分大小写）
const AGGREGATE_FUNCTION_RE = /\b(sum|count|avg|max|min)\s*\(/i;

/**
 * 判断 SQL 是否包含聚合/分组结构（用于区分明细查询与汇总查询）。
 * 先对 SQL 做掩码（注释、字符串常量与带引号标识符的内容替换为空格），再按以下规则判定：
 * 顶层出现 GROUP BY 或 HAVING（子查询括号内的不算），或掩码串中出现 sum/count/avg/max/min
 * 函数调用（不区分括号层级）时返回 true；否则返回 false。
 * @param {string} sql SELECT 语句
 * @returns {boolean} 包含聚合/分组结构时返回 true；非字符串、空串返回 false
 */
function hasAggregateStructure(sql) {
    if (typeof sql !== 'string' || !sql) return false;
    const mask = buildSQLCodeMask(sql);
    if (hasTopLevelKeyword(mask, 'group by') || hasTopLevelKeyword(mask, 'having')) return true;
    return AGGREGATE_FUNCTION_RE.test(mask);
}

/**
 * 抽取顶层 WHERE 条件文本（不含 WHERE 关键字）。
 * 条件到下一个顶层子句（GROUP BY/HAVING/ORDER BY/UNION/WITH OWNERACCESS OPTION）或语句结尾为止，
 * 首尾空白与结尾分号已去除；没有顶层 WHERE 时返回空串。
 * @param {string} sqlString MS Access 合法查询语句
 * @returns {string} WHERE 条件文本
 */
function extractWhereCondition(sqlString) {
    const clauses = getTopLevelClauses(sqlString);
    if (!clauses) return '';
    return extractWhereConditionWithClauses(sqlString, clauses);
}

/**
 * 抽取顶层 ORDER BY 的排序文本（不含 ORDER BY 关键字，不含结尾分号），
 * 到顶层 UNION/WITH OWNERACCESS OPTION 或语句结尾为止；没有顶层 ORDER BY 时返回空串。
 * @param {string} sqlString MS Access 合法查询语句
 * @returns {string} ORDER BY 后的排序文本
 */
function extractOrderBy(sqlString) {
    const clauses = getTopLevelClauses(sqlString);
    if (!clauses) return '';
    return extractOrderByWithClauses(sqlString, clauses);
}

/**
 * 一次性抽取 FROM 数据视图名、WHERE 条件与 ORDER BY 排序文本
 * @param {string} sqlString MS Access 合法查询语句
 * @returns {{fromTarget: string, whereCondition: string, orderBy: string}} 抽取结果，缺失部分为空串
 */
function extractSQLClauses(sqlString) {
    const clauses = getTopLevelClauses(sqlString);
    if (!clauses) {
        return { fromTarget: '', whereCondition: '', orderBy: '' };
    }
    return {
        fromTarget: extractFromTargetWithClauses(sqlString, clauses),
        whereCondition: extractWhereConditionWithClauses(sqlString, clauses),
        orderBy: extractOrderByWithClauses(sqlString, clauses)
    };
}

// 去掉标识符外层的 []、"" 或 ``
function unquoteIdent(value) {
    if (typeof value !== 'string') return '';
    return value.trim().replace(/^[\["`]/, '').replace(/[\]"`]$/, '').trim();
}

/**
 * 清洗并校验单条 SELECT 语句：去掉 Markdown 代码块围栏与结尾分号，
 * 只允许单条 SELECT（Access 中通过 DAO/QueryDef 执行时不带结尾分号），
 * 出现多语句或 INSERT/UPDATE/DELETE/DROP/ALTER/TRUNCATE/GRANT/REVOKE/EXEC/EXECUTE 关键字时判为非法。
 * 禁用关键字按原始文本做词边界匹配（保守策略），字符串常量或标识符中出现同名单词也会判为非法。
 * @param {string} sql 待清洗的 SQL 文本
 * @returns {string} 合法的单条 SELECT 语句；入参非法或校验不通过时返回空串
 */
function sanitizeSelectSql(sql) {
    if (typeof sql !== 'string') return '';
    let text = sql.trim().replace(/^```[a-z]*\s*/i, '').replace(/```$/i, '').trim();
    text = text.replace(/;+\s*$/, '').trim();
    if (!/^select\b/i.test(text)) return '';
    if (/;\s*\S/.test(text)) return '';
    if (/\b(insert|update|delete|drop|alter|truncate|grant|revoke|exec|execute)\b/i.test(text)) return '';
    return text;
}

// 单个 SELECT 项为聚合表达式：SUM/COUNT/AVG/MAX/MIN 后跟方括号字段或 ASCII 裸标识符
const SELECT_ITEM_AGGREGATE_RE = /^(sum|count|avg|max|min)\s*\(\s*(?:\[([^\]]+)\]|([A-Za-z_][\w$]*))\s*\)$/i;
// 显式 AS 别名：支持 [方括号]、"双引号"、`反引号` 与裸标识符
const SELECT_ITEM_AS_ALIAS_RE = /\s+as\s+(\[[^\]]+\]|"[^"]+"|`[^`]+`|[\w$\u4e00-\u9fff]+)\s*$/i;
// 省略 AS 的隐式别名：[列] [别名] 或 [表].[列] [别名]
const SELECT_ITEM_IMPLICIT_ALIAS_RE = /^((?:\[[^\]]+\]\s*\.\s*)?\[[^\]]+\])\s+(\[[^\]]+\]|\S+)$/;
// SELECT 项表达式中的带引号标识符（方括号、双引号、反引号）
const SQL_QUOTED_IDENTIFIER_RE = /\[[^\]]+\]|"[^"]+"|`[^`]+`/g;
const SQL_BARE_IDENTIFIER_RE = /^[A-Za-z_][\w$]*$/;

/**
 * 解析 SELECT 列表每一项的来源字段、别名与聚合函数（按 SELECT 出现顺序返回，同一字段可多次出现）。
 * 别名兼容 `AS 别名` 与省略 AS 的隐式别名 `[列] [别名]`，去引号后返回；
 * 来源字段只取 AS 前最后一个带引号标识符（避免把 [表名].[字段] 的表名当成字段），
 * 无带引号标识符时取裸标识符；聚合项取括号内的字段并给出大写聚合函数名。
 * 通配符 * 与无法识别来源字段的表达式（如常量运算、COUNT(*)）会被跳过；
 * 非 SELECT 语句、缺少顶层 FROM 或入参非法时返回 []。
 * @param {string} sql SELECT 语句
 * @returns {Array<{field: string, key: string, alias: string, aggregate: string}>} SELECT 列信息列表
 */
function extractSelectColumns(sql) {
    const columns = [];
    if (typeof sql !== 'string' || sql === '') return columns;
    const start = matchSelectPrefix(sql);
    if (start === null) return columns;
    const fromIndex = findTopLevelFromIndex(sql, start);
    if (fromIndex < 0) return columns;

    splitTopLevelCommas(sql.slice(start, fromIndex)).forEach(item => {
        const trimmed = item.trim();
        if (!trimmed || trimmed === '*') return;

        let expr = trimmed;
        let alias = '';
        const asMatched = trimmed.match(SELECT_ITEM_AS_ALIAS_RE);
        if (asMatched) {
            expr = trimmed.slice(0, asMatched.index);
            alias = unquoteIdent(asMatched[1]);
        } else {
            //省略 AS 的隐式别名：[列] [别名]
            const implicit = trimmed.match(SELECT_ITEM_IMPLICIT_ALIAS_RE);
            if (implicit) {
                expr = implicit[1];
                alias = unquoteIdent(implicit[2]);
            }
        }
        expr = expr.trim();

        const aggregateMatched = expr.match(SELECT_ITEM_AGGREGATE_RE);
        const aggregate = aggregateMatched ? aggregateMatched[1].toUpperCase() : '';
        //只看 AS 之前的部分，否则取到的是别名本身；聚合表达式取括号内的字段
        const sources = expr.match(SQL_QUOTED_IDENTIFIER_RE);
        const lastQuoted = sources && sources.length > 0 ? unquoteIdent(sources[sources.length - 1]) : '';
        const bareIdent = aggregateMatched || !SQL_BARE_IDENTIFIER_RE.test(expr) ? '' : expr;
        const field = aggregateMatched
            ? unquoteIdent(aggregateMatched[2] || aggregateMatched[3] || '')
            : (lastQuoted || bareIdent);
        if (!field) return;
        columns.push({ field, key: field.toLowerCase(), alias, aggregate });
    });
    return columns;
}

// ===== WHERE 条件日期范围提取 =====
// 目标：从 AI 生成的 SQL 的顶层 WHERE 子句里取出日期条件（Access 日期常量 #yyyy-mm-dd#，
// 兼容单引号包裹的 ISO 日期），按字段聚合成易读文案（如“**购进日期** 2026-01-01 至 2026-12-31”），
// 作为回答结论的一部分展示；WHERE 中没有日期条件时返回空数组。

const DAY_MS = 24 * 60 * 60 * 1000;
// 带引号的标识符片段：Access 常用的 [方括号]，以及标准 SQL 的 "双引号" 与 `反引号`
const WHERE_QUOTED_FIELD_SOURCE = '\\[[^\\]]+\\]|"[^"]+"|`[^`]+`';
// 条件里的字段引用：可带表前缀，可为带引号标识符或裸英文标识符
const WHERE_FIELD_SOURCE = `(?:(?:${WHERE_QUOTED_FIELD_SOURCE}|[A-Za-z_][\\w$]*)\\s*\\.\\s*)?(?:${WHERE_QUOTED_FIELD_SOURCE}|[A-Za-z_][\\w$]*)`;
// 日期字面量：#...# 或 'YYYY-MM-DD[ HH:MM[:SS]]'；每处字面量固定两个捕获组（# 内文本、单引号内文本）
const WHERE_DATE_LITERAL_SOURCE = "(?:#([^#]+)#|'(\\d{4}[-/]\\d{1,2}[-/]\\d{1,2}(?:[ T]\\d{1,2}:\\d{2}(?::\\d{2})?)?)')";
const WHERE_DATE_BETWEEN_RE = new RegExp(`(${WHERE_FIELD_SOURCE})\\s+between\\s+${WHERE_DATE_LITERAL_SOURCE}\\s+and\\s+${WHERE_DATE_LITERAL_SOURCE}`, 'gi');
const WHERE_DATE_COMPARE_RE = new RegExp(`(${WHERE_FIELD_SOURCE})\\s*(>=|<=|<>|!=|<|>|=)\\s*${WHERE_DATE_LITERAL_SOURCE}`, 'gi');
const WHERE_DATE_COMPARE_REVERSE_RE = new RegExp(`${WHERE_DATE_LITERAL_SOURCE}\\s*(>=|<=|<>|!=|<|>|=)\\s*(${WHERE_FIELD_SOURCE})`, 'gi');
const WHERE_DATE_FLIP_OP = { '>': '<', '<': '>', '>=': '<=', '<=': '>=' };

/**
 * 提取 SQL 顶层 WHERE 条件中的日期范围文案（供回答结论展示）
 * @param {string} sql AI 生成的 SELECT 语句
 * @param {Array<object>} [fields] 查询配置字段（用于把 FieldName 映射为 DefinedTitle 展示）
 * @returns {string[]} 每个日期字段一条文案，如 ['**购进日期** 2026-01-01 至 2026-12-31']；无日期条件返回 []
 */
function extractWhereDateRanges(sql, fields) {
    if (typeof sql !== 'string' || !sql.trim()) return [];
    const whereText = extractWhereCondition(sql);
    if (!whereText) return [];
    const groups = _collectWhereDateConditions(whereText);
    if (groups.length === 0) return [];

    const titleMap = new Map();
    (Array.isArray(fields) ? fields : []).forEach(field => {
        if (!field || !field.FieldName) return;
        titleMap.set(String(field.FieldName).toLowerCase(), field.DefinedTitle || field.FieldName);
    });
    return groups
        .map(group => _formatWhereDateGroup(group, titleMap))
        .filter(Boolean);
}

/**
 * 提取 SQL 顶层 WHERE 条件中的日期谓词列表（未归并的原始条件）。
 * 与 extractWhereDateRanges 不同：不按字段聚合、不合并上下限、不把严格不等号换算为闭区间、不去重，
 * 按条件在 WHERE 中出现的位置逐条返回；BETWEEN 保留为单条 { op: 'between', value: '起~止' }。
 * 日期字面量归一化口径与 extractWhereDateRanges 一致，非法日期条件被忽略；
 * 反向写法（#日期# <= [字段]）会转为等价的“字段 op 日期”方向。
 * @param {string} sql SELECT 语句
 * @returns {Array<{field: string, op: string, value: string}>} 按出现顺序排列的日期谓词列表；无日期条件返回 []
 */
function extractWhereDatePredicates(sql) {
    if (typeof sql !== 'string' || !sql.trim()) return [];
    const whereText = extractWhereCondition(sql);
    if (!whereText) return [];
    return _collectWhereDatePredicateList(whereText);
}

// ===== WHERE 等值/模糊匹配谓词提取 =====
// 目标：从顶层 WHERE 中取出形如 [字段] LIKE '...' / [字段] = 值 的等值或模糊条件（日期常量 #...# 不在范围），
// 供调用方核对同一字段是否被写入多个不同条件值（如把“改成新值”误写成 AND 追加旧值）。

// 方括号字段（Access 写法）+ LIKE/= + 单引号、双引号或数字字面量
const WHERE_MATCH_PREDICATE_RE = /\[([^\]]+)\]\s*(like|=)\s*(?:'([^']*)'|"([^"]*)"|(-?\d+(?:\.\d+)?))/gi;

/**
 * 提取 SQL 顶层 WHERE 条件中的等值/模糊匹配谓词列表（未归并的原始条件，按出现顺序）。
 * 只识别 [字段] LIKE 字面量 与 [字段] = 字面量 两种写法；字面量支持单引号字符串、双引号字符串与数字；
 * field 为去掉首尾空白的方括号字段名（保留原文大小写），key 为其小写形式便于分组比对，
 * value 为去首尾空白并转小写的字面量文本。日期常量（#...#）、非方括号字段、
 * IN / BETWEEN / 比较运算符等写法不会被提取。
 * @param {string} sql SELECT 语句
 * @returns {Array<{field: string, key: string, op: string, value: string}>} 按出现顺序排列的谓词列表；无条件返回 []
 */
function extractWhereMatchPredicates(sql) {
    if (typeof sql !== 'string' || !sql.trim()) return [];
    const whereText = extractWhereCondition(sql);
    if (!whereText) return [];
    const results = [];
    let m;
    const regex = new RegExp(WHERE_MATCH_PREDICATE_RE.source, 'gi');
    while ((m = regex.exec(whereText)) !== null) {
        const field = m[1].trim();
        if (!field) continue;
        const rawValue = [m[3], m[4], m[5]].find(value => value !== undefined);
        results.push({
            field,
            key: field.toLowerCase(),
            op: m[2].toLowerCase(),
            value: String(rawValue === undefined ? '' : rawValue).trim().toLowerCase(),
        });
    }
    return results;
}

// 解析日期字面量文本：支持 yyyy-mm-dd、yyyy/m/d、yyyy年m月d日，可带时间部分；非法日期返回 null
function _parseSqlDateLiteral(raw) {
    const text = String(raw || '').trim().replace(/\s+/g, ' ');
    const matched = text.match(/^(\d{4})\s*[-/年]\s*(\d{1,2})\s*[-/月]\s*(\d{1,2})\s*日?(?:[ T](\d{1,2}):(\d{1,2})(?::(\d{1,2}))?)?$/);
    if (!matched) return null;
    const year = Number(matched[1]);
    const month = Number(matched[2]);
    const day = Number(matched[3]);
    const utc = new Date(Date.UTC(year, month - 1, day));
    if (utc.getUTCFullYear() !== year || utc.getUTCMonth() !== month - 1 || utc.getUTCDate() !== day) return null;

    const pad = value => String(value).padStart(2, '0');
    const dateText = `${year}-${pad(month)}-${pad(day)}`;
    let timeText = '';
    if (matched[4] !== undefined) {
        const hour = Number(matched[4]);
        const minute = Number(matched[5]);
        const second = matched[6] !== undefined ? Number(matched[6]) : 0;
        if (hour > 23 || minute > 59 || second > 59) return null;
        // 00:00:00 视作纯日期，便于上下界换算
        if (hour !== 0 || minute !== 0 || second !== 0) {
            timeText = ` ${pad(hour)}:${pad(minute)}${matched[6] !== undefined ? `:${pad(second)}` : ''}`;
        }
    }
    return {
        ms: utc.getTime(),
        hasTime: Boolean(timeText),
        text: `${dateText}${timeText}`,
    };
}

// 日期加减天数（纯日期场景下把严格不等号换算成闭区间）
function _shiftSqlDate(date, days) {
    const next = new Date(date.ms + days * DAY_MS);
    const pad = value => String(value).padStart(2, '0');
    const text = `${next.getUTCFullYear()}-${pad(next.getUTCMonth() + 1)}-${pad(next.getUTCDate())}`;
    return { ms: next.getTime(), hasTime: false, text };
}

// 条件中的字段引用取真实字段名：[表].[字段] / "表"."字段" → 字段；c.字段 → 字段
function _resolveConditionFieldName(raw) {
    const text = String(raw || '').trim();
    const quoted = text.match(/\[[^\]]+\]|"[^"]+"|`[^`]+`/g);
    if (quoted && quoted.length > 0) return unquoteIdent(quoted[quoted.length - 1]);
    const parts = text.split('.');
    return parts[parts.length - 1].trim();
}

// 从 WHERE 文本中收集各字段的日期条件（BETWEEN 拆成 >= 与 <=），按出现顺序返回
function _collectWhereDateConditions(whereText) {
    const groups = new Map();
    const pushOp = (fieldRaw, op, dateRaw) => {
        const fieldName = _resolveConditionFieldName(fieldRaw);
        const date = _parseSqlDateLiteral(dateRaw);
        if (!fieldName || !date) return;
        const key = fieldName.toLowerCase();
        if (!groups.has(key)) groups.set(key, { fieldName, ops: [], seen: new Set() });
        const group = groups.get(key);
        const opKey = `${op}|${date.ms}|${date.hasTime ? 1 : 0}`;
        if (group.seen.has(opKey)) return;
        group.seen.add(opKey);
        group.ops.push({ op, date });
    };

    whereText.replace(WHERE_DATE_BETWEEN_RE, (match, field, startHash, startQuote, endHash, endQuote) => {
        pushOp(field, '>=', startHash || startQuote);
        pushOp(field, '<=', endHash || endQuote);
        return match;
    });
    whereText.replace(WHERE_DATE_COMPARE_RE, (match, field, op, hashRaw, quoteRaw) => {
        pushOp(field, op, hashRaw || quoteRaw);
        return match;
    });
    // 兼容 #日期# <= [字段] 这类反向写法，操作符对调为 字段 >= 日期
    whereText.replace(WHERE_DATE_COMPARE_REVERSE_RE, (match, hashRaw, quoteRaw, op, field) => {
        pushOp(field, WHERE_DATE_FLIP_OP[op] || op, hashRaw || quoteRaw);
        return match;
    });
    return [...groups.values()];
}

// 从 WHERE 文本按出现顺序收集未归并的日期谓词：不去重、不合并区间，字段取真实字段名，日期取归一化文本
function _collectWhereDatePredicateList(whereText) {
    const results = [];
    const push = (index, seq, fieldRaw, op, startRaw, endRaw) => {
        const field = _resolveConditionFieldName(fieldRaw);
        const startDate = _parseSqlDateLiteral(startRaw);
        if (!field || !startDate) return;
        if (endRaw !== undefined) {
            const endDate = _parseSqlDateLiteral(endRaw);
            if (!endDate) return;
            results.push({ index, seq, field, op: 'between', value: `${startDate.text}~${endDate.text}` });
            return;
        }
        results.push({ index, seq, field, op, value: startDate.text });
    };

    let m;
    const betweenRe = new RegExp(WHERE_DATE_BETWEEN_RE.source, 'gi');
    while ((m = betweenRe.exec(whereText)) !== null) {
        push(m.index, 0, m[1], 'between', m[2] || m[3], m[4] || m[5]);
    }
    const compareRe = new RegExp(WHERE_DATE_COMPARE_RE.source, 'gi');
    while ((m = compareRe.exec(whereText)) !== null) {
        push(m.index, 1, m[1], m[2], m[3] || m[4]);
    }
    // 兼容 #日期# <= [字段] 这类反向写法，操作符对调为字段的正向比较
    const reverseRe = new RegExp(WHERE_DATE_COMPARE_REVERSE_RE.source, 'gi');
    while ((m = reverseRe.exec(whereText)) !== null) {
        push(m.index, 2, m[4], WHERE_DATE_FLIP_OP[m[3]] || m[3], m[1] || m[2]);
    }

    return results
        .sort((a, b) => a.index - b.index || a.seq - b.seq)
        .map(({ field, op, value }) => ({ field, op, value }));
}

// 单个字段的日期条件合成为易读文案：上下界优先用“起 至 止”（纯日期把 > / < 换算为闭区间）
function _formatWhereDateGroup(group, titleMap) {
    const title = titleMap.get(group.fieldName.toLowerCase()) || group.fieldName;
    let lower = null;
    let upper = null;
    const equals = [];
    const notEquals = [];

    group.ops.forEach(({ op, date }) => {
        if (op === '=') {
            equals.push(date);
        } else if (op === '<>' || op === '!=') {
            notEquals.push(date);
        } else if (op === '>=' || op === '>') {
            const candidate = { date, inclusive: op === '>=' };
            if (!lower || candidate.date.ms > lower.date.ms
                || (candidate.date.ms === lower.date.ms && candidate.inclusive && !lower.inclusive)) {
                lower = candidate;
            }
        } else if (op === '<=' || op === '<') {
            const candidate = { date, inclusive: op === '<=' };
            if (!upper || candidate.date.ms < upper.date.ms
                || (candidate.date.ms === upper.date.ms && candidate.inclusive && !upper.inclusive)) {
                upper = candidate;
            }
        }
    });

    const parts = [];
    if (equals.length > 0) {
        parts.push(`= ${equals.map(date => date.text).join('、')}`);
    }

    // 纯日期（不含时分秒）的严格不等号换算为闭区间：> #a# 等价于 >= a+1 天，< #b# 等价于 <= b-1 天
    const lowerBound = lower
        ? ((!lower.inclusive && !lower.date.hasTime)
            ? { date: _shiftSqlDate(lower.date, 1), inclusive: true }
            : lower)
        : null;
    const upperBound = upper
        ? ((!upper.inclusive && !upper.date.hasTime)
            ? { date: _shiftSqlDate(upper.date, -1), inclusive: true }
            : upper)
        : null;

    if (lowerBound && upperBound) {
        const start = lowerBound.date;
        const end = upperBound.date;
        if (lowerBound.inclusive && upperBound.inclusive && start.ms <= end.ms) {
            parts.push(start.text === end.text ? start.text : `${start.text} 至 ${end.text}`);
        } else {
            const lowerOp = lowerBound.inclusive ? '>=' : '>';
            const upperOp = upperBound.inclusive ? '<=' : '<';
            parts.push(`${lowerOp} ${start.text} 且 ${upperOp} ${end.text}`);
        }
    } else if (lowerBound) {
        parts.push(`${lowerBound.inclusive ? '>=' : '>'} ${lowerBound.date.text}`);
    } else if (upperBound) {
        parts.push(`${upperBound.inclusive ? '<=' : '<'} ${upperBound.date.text}`);
    }

    if (notEquals.length > 0) {
        parts.push(`≠ ${notEquals.map(date => date.text).join('、')}`);
    }
    if (parts.length === 0) return '';
    return `**${title}** ${parts.join('，')}`;
}

module.exports = {
    buildSQLCodeMask,
    findTopLevelSQLClauses,
    hasTopLevelKeyword,
    getSQLBodyEnd,
    extractFromTarget,
    isSingleFromTarget,
    extractWhereCondition,
    extractOrderBy,
    extractSQLClauses,
    unquoteIdent,
    extractWhereDateRanges,
    extractWhereDatePredicates,
    extractWhereMatchPredicates,
    hasAggregateStructure,
    matchSelectPrefix,
    findTopLevelFromIndex,
    splitTopLevelCommas,
    sanitizeSelectSql,
    extractSelectColumns,
};
