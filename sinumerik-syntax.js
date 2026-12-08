// 日期：2026-11-21；执行者：Codex。
// 提供 SINUMERIK 变量、表达式、地址赋值和括号调用的轻量词法层。
// 该文件只处理语法数据，不改变模态、刀具或机床运动语义。
import { Parser } from './node_modules/expr-eval-fork/dist/index.mjs';

const NUMBER = '[+-]?(?:\\d+(?:\\.\\d*)?|\\.\\d+)(?:[Ee][+-]?\\d+)?';
const NAME = '[A-Za-z_][A-Za-z0-9_]*';
// 840D 的系统变量以 $ 开头（例如 $P_TOOLNO、$TC_DP1[1,1]）。
// 这些名称只在语法层做确定性映射，不把它们误当成坐标地址。
const IDENT = `(?:${NAME}|\\$${NAME})`;
const VARIABLE = new RegExp(`^${IDENT}$`);
const FUNCTION_NAMES = new Set(['SIN', 'COS', 'TAN', 'ASIN', 'ACOS', 'ATAN', 'SQRT', 'ABS', 'ROUND', 'FIX', 'FUP']);
const SPINDLE_POSITION = /^SPOSA?$/i;

function alias(name) {
  return String(name).toUpperCase().replace(/\$/g, 'SYS_');
}

function arrayAlias(name, indexes) {
  return `${alias(name)}__${indexes.join('_')}`;
}

export function createNumericScope(seed = {}) {
  const scope = Object.create(null);
  Object.defineProperty(scope, '__types', { value: Object.create(null), enumerable: false, writable: true });
  Object.defineProperty(scope, '__arrays', { value: Object.create(null), enumerable: false, writable: true });
  Object.defineProperty(scope, '__stringLengths', { value: Object.create(null), enumerable: false, writable: true });
  for (const [key, value] of Object.entries(seed || {})) {
    if (!VARIABLE.test(String(key))) throw new Error(`变量名无效：${key}`);
    if (value !== undefined && value !== null) {
      scope[alias(key)] = typeof value === 'string' ? value : finite(value, `变量 ${key}`);
      if (typeof value === 'string') scope.__types[alias(key)] = 'STRING';
    }
  }
  return scope;
}

function finite(value, label) {
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error(`${label}必须是有限数`);
  return number;
}

function scanBalanced(text, start, opening = '[', closing = ']') {
  let depth = 0, quote = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === '"') quote = !quote;
    if (quote) continue;
    if (char === opening) depth++;
    else if (char === closing && --depth === 0) return index + 1;
  }
  throw new Error(`${opening}${closing} 表达式没有配对`);
}

export function stripNcComment(raw) {
  const text = String(raw ?? '');
  let output = '', quote = false, commentDepth = 0, squareDepth = 0;
  const callName = /(?:MSG|CYCLE\d+|TRAORI|TRAFOOF|ORIWKS|ORIAXES|ORIVECT|\bAC|\bIC)\s*$/i;
  const skipComment = start => {
    let depth = 1, quoted = false;
    for (let index = start; index < text.length; index++) {
      const char = text[index];
      if (char === '"') quoted = !quoted;
      if (quoted) continue;
      if (char === '(') depth++;
      else if (char === ')' && --depth === 0) return index + 1;
    }
    throw new Error('注释右括号没有配对');
  };
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') { quote = !quote; output += char; continue; }
    if (!quote && char === ';') break;
    if (!quote && char === '(') {
      if (callName.test(output)) { commentDepth++; output += char; continue; }
      index = skipComment(index + 1) - 1; continue;
    }
    if (!quote && char === ')') {
      if (!commentDepth) throw new Error('注释右括号没有配对');
      commentDepth--; output += char; continue;
    }
    if (!quote && char === '[') squareDepth++;
    else if (!quote && char === ']') { if (!squareDepth) throw new Error('表达式右括号没有配对'); squareDepth--; }
    output += char;
  }
  if (quote || commentDepth || squareDepth) throw new Error('注释、字符串或表达式括号没有闭合');
  return output.trim();
}

export function splitNcArguments(raw) {
  const text = String(raw ?? ''), values = [];
  let start = 0, round = 0, square = 0, quote = false;
  for (let index = 0; index < text.length; index++) {
    const char = text[index];
    if (char === '"') quote = !quote;
    if (quote) continue;
    if (char === '(') round++;
    else if (char === ')') { if (!round--) throw new Error('调用右括号没有配对'); }
    else if (char === '[') square++;
    else if (char === ']') { if (!square--) throw new Error('表达式右括号没有配对'); }
    else if (char === ',' && round === 0 && square === 0) { values.push(text.slice(start, index).trim()); start = index + 1; }
  }
  if (quote || round || square) throw new Error('调用参数括号或引号没有闭合');
  values.push(text.slice(start).trim());
  return values;
}

function parserScope(scope) {
  const variables = Object.create(null);
  for (const [key, value] of Object.entries(scope || {})) {
    if (key.startsWith('__') || typeof value === 'string') continue;
    variables[alias(key)] = finite(value, `变量 ${key}`);
  }
  return variables;
}

function readBalanced(text, start) {
  let depth = 0, quote = false;
  for (let index = start; index < text.length; index++) {
    const char = text[index];
    if (char === '"') quote = !quote;
    if (quote) continue;
    if (char === '[') depth++;
    else if (char === ']' && --depth === 0) return { end: index + 1, body: text.slice(start + 1, index) };
  }
  throw new Error('变量下标括号没有配对');
}

function rewriteVariables(text, scope) {
  let output = '', index = 0;
  while (index < text.length) {
    const match = text.slice(index).match(/^\$?[A-Za-z_][A-Za-z0-9_]*/);
    if (!match || (index > 0 && /[A-Za-z0-9_]/.test(text[index - 1]))) {
      output += text[index++];
      continue;
    }
    const base = match[0];
    index += base.length;
    const indexes = [];
    while (text[index] === '[') {
      const part = readBalanced(text, index);
      indexes.push(...splitNcArguments(part.body).map(value => numericValue(value, scope)));
      index = part.end;
    }
    const baseName = base.toUpperCase();
    if (!indexes.length && FUNCTION_NAMES.has(baseName)) output += baseName;
    else output += indexes.length ? arrayAlias(baseName, indexes) : alias(baseName);
  }
  return output;
}

export function numericValue(raw, scope = {}) {
  const original = String(raw ?? '').trim();
  if (!original) throw new Error('数值表达式为空');
  const variables = parserScope(scope);
  let text = rewriteVariables(original.toUpperCase(), scope).replace(/\[/g, '(').replace(/\]/g, ')');
  // SINUMERIK 使用 ^ 作为幂；expr-eval 的平方运算符为 ^。
  text = text.replace(/\bMOD\b/g, '%').replace(/\bAND\b/g, '&').replace(/\bOR\b/g, '|');
  if (!/^[A-Z0-9_+\-*/%^().,\s]+$/.test(text)) throw new Error(`表达式含有不支持的字符：${original}`);
  const parser = new Parser();
  const deg = Math.PI / 180;
  Object.assign(parser.functions, {
    SIN: x => Math.sin(x * deg), COS: x => Math.cos(x * deg), TAN: x => Math.tan(x * deg),
    ASIN: x => Math.asin(x) / deg, ACOS: x => Math.acos(x) / deg, ATAN: x => Math.atan(x) / deg,
    SQRT: Math.sqrt, ABS: Math.abs, ROUND: x => Math.round(x), FIX: Math.trunc, FUP: Math.ceil,
  });
  let result;
  try { result = parser.evaluate(text, variables); }
  catch (error) { throw new Error(`无法计算表达式 ${original}：${error.message}`); }
  return finite(result, `表达式 ${original} 的结果`);
}

function assignmentPairs(code) {
  const text = code.replace(/\s+/g, ' ').trim();
  const pairs = [];
  let cursor = 0;
  while (cursor < text.length) {
    const match = text.slice(cursor).match(new RegExp(`^(${IDENT}(?:\\s*\\[[^\\]]+\\])*)\\s*=`));
    if (!match) return null;
    const name = match[1].replace(/\s+/g, '').toUpperCase();
    cursor += match[0].length;
    let start = cursor, square = 0, quote = false;
    for (; cursor < text.length; cursor++) {
      const char = text[cursor];
      if (char === '"') quote = !quote;
      if (quote) continue;
      if (char === '[') square++;
      else if (char === ']') square--;
      if (!square && /\s/.test(char)) {
        const rest = text.slice(cursor).trimStart();
        if (new RegExp(`^${IDENT}\\s*=`).test(rest)) break;
      }
    }
    const expression = text.slice(start, cursor).trim();
    if (!expression) throw new Error(`变量 ${name} 缺少赋值表达式`);
    pairs.push({ name, expression });
    cursor += text.slice(cursor).length - text.slice(cursor).trimStart().length;
  }
  return pairs;
}

function declaration(code, scope) {
  const match = code.trim().match(new RegExp(`^DEF\\s+(REAL|INT|BOOL|CHAR|STRING(?:\\s*\\[\\s*\\d+\\s*\\])?)\\s+(.+)$`, 'i'));
  if (!match) return false;
  const type = match[1].replace(/\s+/g, '').toUpperCase();
  scope.__types ||= Object.create(null);
  scope.__arrays ||= Object.create(null);
  scope.__stringLengths ||= Object.create(null);
  for (const item of splitNcArguments(match[2])) {
    const name = item.trim().match(new RegExp(`^(${IDENT})(?:\\s*\\[\\s*([^\\]]+)\\s*\\])?(?:\\s*=\\s*(.+))?$`));
    if (!name) throw new Error(`变量声明无效：${item}`);
    const variable = name[1].toUpperCase();
    if (variable.startsWith('$') || SPINDLE_POSITION.test(variable) || ['AR', 'TURN'].includes(variable)) throw new Error(`不能将系统地址 ${variable} 声明为局部变量`);
    const declaredType = type.startsWith('STRING') ? 'STRING' : type;
    if (declaredType === 'STRING' && type.match(/\[(\d+)\]/)) scope.__stringLengths[alias(variable)] = Number(type.match(/\[(\d+)\]/)[1]);
    const dimensions = name[2] ? name[2].split(',').map(value => {
      const size = numericValue(value, scope);
      if (!Number.isInteger(size) || size < 1 || size > 100000) throw new Error(`数组维度无效：${value}`);
      return size;
    }) : [];
    const key = alias(variable);
    if (dimensions.length) scope.__arrays[key] = { dimensions, type: declaredType };
    scope.__types[key] = declaredType;
    if (dimensions.length) {
      // 初始化首个元素，其他元素按需写入，避免大数组声明阻塞程序编译。
      const first = dimensions.map(() => 0);
      scope[arrayAlias(variable, first)] = declaredType === 'STRING' || declaredType === 'CHAR' ? '' : 0;
    } else {
      const initial = name[3];
      scope[key] = initial === undefined ? (declaredType === 'STRING' || declaredType === 'CHAR' ? '' : 0) : castValue(initial, declaredType, scope);
    }
  }
  return true;
}

function castType(value, type) {
  if (type === 'INT') return Math.trunc(value);
  if (type === 'BOOL') return value ? 1 : 0;
  return value;
}

function castValue(raw, type, scope) {
  if (type === 'STRING' || type === 'CHAR') {
    const value = String(raw).trim();
    if (!/^"(?:[^"\\]|\\.)*"$/.test(value)) throw new Error(`${type} 变量必须使用带引号的字符串`);
    const unquoted = value.slice(1, -1).replace(/\\"/g, '"').replace(/\\\\/g, '\\');
    if (type === 'CHAR' && [...unquoted].length > 1) throw new Error('CHAR 变量只能保存一个字符');
    return unquoted;
  }
  return castType(numericValue(raw, scope), type);
}

function targetInfo(raw, scope) {
  const match = String(raw).match(new RegExp(`^(${IDENT})(?:\\[([^\\]]+)\\])*$`));
  if (!match) throw new Error(`变量目标无效：${raw}`);
  const base = alias(match[1]);
  // 定位主轴及系统数据写入会影响机床，不能落入普通变量赋值。
  if (SPINDLE_POSITION.test(match[1])) throw new Error(`${match[1]} 主轴角度定位尚未实现，无法回放此段`);
  if (match[1].startsWith('$')) throw new Error(`仿真未实现系统变量 ${match[1]} 的写入`);
  if (!/^R\d+$/.test(base) && !Object.hasOwn(scope, base) && !Object.hasOwn(scope.__types || {}, base)) {
    throw new Error(`${match[1]} 未声明或为未实现的指令地址；普通变量请先使用 DEF 声明`);
  }
  const values = [];
  let cursor = match[1].length;
  while (raw[cursor] === '[') {
    const part = readBalanced(raw, cursor);
    const parts = splitNcArguments(part.body).map(value => numericValue(value, scope));
    if (parts.some(value => !Number.isInteger(value))) throw new Error(`数组下标必须是整数：${part.body}`);
    values.push(...parts); cursor = part.end;
  }
  const array = scope.__arrays?.[base];
  if (values.length && !array) throw new Error(`变量 ${base} 不是数组`);
  if (array && values.length !== array.dimensions.length) throw new Error(`数组 ${base} 需要 ${array.dimensions.length} 个下标`);
  if (array && values.some((value, index) => value < 0 || value >= array.dimensions[index])) throw new Error(`数组 ${base} 下标越界`);
  return { base, values, key: values.length ? arrayAlias(base, values) : base, type: scope.__types?.[base] || 'REAL' };
}

export function takeStatement(raw, scope) {
  if (!scope || typeof scope !== 'object') throw new Error('需要变量作用域');
  const code = stripNcComment(raw).replace(/^N\d+\s*/i, '').trim();
  if (!code) return false;
  if (declaration(code, scope)) return true;
  const coordinateAssignment = code.match(/^([XYZABC](?:3)?|CR|AR|TURN|[DFGMIJKST])\s*=/i);
  if (coordinateAssignment && !scope.__types?.[alias(coordinateAssignment[1])]) return false;
  const pairs = assignmentPairs(code);
  if (!pairs) return false;
  // 同段内后续赋值可引用前项的新值；先在局部副本求值，全段成功后再写回。
  const draft = { ...scope, __types: scope.__types, __arrays: scope.__arrays };
  const keys = [];
  for (const pair of pairs) {
    const target = targetInfo(pair.name, draft);
    draft[target.key] = castValue(pair.expression, target.type, draft);
    keys.push(target.key);
  }
  for (const key of keys) scope[key] = draft[key];
  return true;
}

export function expandNumericAddresses(raw, scope) {
  const code = stripNcComment(raw);
  let output = '', index = 0, quote = false;
  while (index < code.length) {
    const char = code[index];
    if (char === '"') { quote = !quote; output += char; index++; continue; }
    if (!quote) {
      const match = (index === 0 || !/[A-Z0-9_]/i.test(code[index - 1])) && code.slice(index).match(/^((?:ADISPOS|ADIS)|[ABC]3|CR|AR|TURN|[XYZABCIJKFSDT])\s*=\s*(?!["\s])/i);
      if (match) {
        let end = index + match[0].length;
        const centerMode = /^[IJK]$/i.test(match[1]) && code.slice(end).match(/^(AC|IC)\s*\(/i);
        if (centerMode) {
          const open = end + centerMode[0].length - 1;
          end = scanBalanced(code, open, '(', ')');
          const value = numericValue(code.slice(open + 1, end - 1), scope);
          output += `${match[1].toUpperCase()}=${centerMode[1].toUpperCase()}(${value})`;
          index = end;
          continue;
        }
        if (code[end] === '[') end = scanBalanced(code, end, '[', ']');
        else {
          while (end < code.length && !/\s/.test(code[end])) {
            if (code[end] === '"') break;
            end++;
          }
        }
        const expression = code.slice(index + match[0].length, end);
        output += `${match[1].toUpperCase()}${match[1].length > 1 ? '=' : ''}${numericValue(expression, scope)}`;
        index = end;
        continue;
      }
    }
    output += char; index++;
  }
  return output;
}
