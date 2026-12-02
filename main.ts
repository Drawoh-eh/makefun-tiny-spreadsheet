// Plain JavaScript; uses only Node built-ins and also runs directly on Node 22.
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const errors = Object.fromEntries(['#DIV/0!', '#VALUE!', '#REF!', '#NAME?', '#N/A', '#NUM!', '#CIRC!'].map(code => [code, Object.freeze({ error: code })]));
const err = code => errors[code];
const isError = x => x !== null && typeof x === 'object' && 'error' in x;
const finite = x => Number.isFinite(x) ? (x === 0 ? 0 : x) : err('#NUM!');
const textNumber = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?%?$/;
function number(x) {
  if (isError(x)) return x;
  if (x === null) return 0;
  if (typeof x === 'number') return x;
  if (typeof x === 'boolean') return +x;
  const s = x.trim();
  if (!textNumber.test(s)) return err('#VALUE!');
  return finite(s.endsWith('%') ? Number(s.slice(0, -1)) / 100 : Number(s));
}
function string(x) {
  if (isError(x)) return x;
  if (x === null) return '';
  if (typeof x === 'boolean') return x ? 'TRUE' : 'FALSE';
  return typeof x === 'number' ? String(Number(x.toPrecision(15))) : x;
}
function boolean(x) {
  if (isError(x)) return x;
  if (x === null) return false;
  if (typeof x === 'boolean') return x;
  if (typeof x === 'number') return x !== 0;
  if (x.toUpperCase() === 'TRUE') return true;
  if (x.toUpperCase() === 'FALSE') return false;
  return err('#VALUE!');
}
function compare(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) a = typeof b === 'number' ? 0 : typeof b === 'boolean' ? false : '';
  if (b === null) b = typeof a === 'number' ? 0 : typeof a === 'boolean' ? false : '';
  const rank = x => typeof x === 'number' ? 0 : typeof x === 'string' ? 1 : 2;
  if (rank(a) !== rank(b)) return rank(a) - rank(b);
  if (typeof a === 'string') { a = a.toLowerCase(); b = b.toLowerCase(); }
  return a < b ? -1 : a > b ? 1 : 0;
}

// Recursive descent: each binary level folds left, including exponentiation.
class Parser {
  constructor(source) {
    this.tokens = source.match(/"(?:[^"]|"")*"|\d+(?:\.\d+)?|\$?[A-Za-z_][A-Za-z_0-9.$]*|<>|<=|>=|[^\s]/g) ?? [];
    this.i = 0;
  }
  peek() { return this.tokens[this.i]; }
  take() { return this.tokens[this.i++]; }
  expression(level = 0) {
    const levels = [['=', '<>', '<', '>', '<=', '>='], ['&'], ['+', '-'], ['*', '/'], ['^']];
    if (level === levels.length) {
      let node = this.sign();
      while (this.peek() === '%') { this.take(); node = { kind: 'unary', op: '%', child: node }; }
      return node;
    }
    let node = this.expression(level + 1);
    while (levels[level].includes(this.peek())) {
      const op = this.take();
      node = { kind: 'binary', op, left: node, right: this.expression(level + 1) };
    }
    return node;
  }
  sign() {
    if (this.peek() === '+' || this.peek() === '-') return { kind: 'unary', op: this.take(), child: this.sign() };
    return this.primary();
  }
  primary() {
    const t = this.take();
    if (t === '(') { const node = this.expression(); this.take(); return node; }
    if (t.startsWith('"')) return { kind: 'literal', value: t.slice(1, -1).replaceAll('""', '"') };
    if (/^\d/.test(t)) return { kind: 'literal', value: Number(t) };
    if (this.peek() === '(') {
      this.take();
      const args = [];
      if (this.peek() !== ')') {
        do { args.push(this.expression()); if (this.peek() !== ',') break; this.take(); } while (true);
      }
      this.take();
      return { kind: 'call', name: t.toUpperCase(), args };
    }
    if (/^\$?[A-Za-z]\$?\d+$/.test(t)) {
      const ref = t.replaceAll('$', '').toUpperCase();
      if (this.peek() !== ':') return { kind: 'ref', ref };
      this.take();
      return { kind: 'range', from: ref, to: this.take().replaceAll('$', '').toUpperCase() };
    }
    return { kind: 'literal', value: /^TRUE$/i.test(t) ? true : /^FALSE$/i.test(t) ? false : err('#NAME?') };
  }
}
function rectangle(node) {
  const a = node.kind === 'ref' ? node.ref : node.from;
  const b = node.kind === 'ref' ? node.ref : node.to;
  return { c: Math.min(a.charCodeAt(0), b.charCodeAt(0)), r: Math.min(+a.slice(1), +b.slice(1)),
    width: Math.abs(a.charCodeAt(0) - b.charCodeAt(0)) + 1, height: Math.abs(+a.slice(1) - +b.slice(1)) + 1 };
}
function* references(node) {
  const rect = rectangle(node);
  for (let row = rect.r; row < rect.r + rect.height; row++)
    for (let col = rect.c; col < rect.c + rect.width; col++) yield String.fromCharCode(col) + row;
}
const isReference = node => node.kind === 'ref' || node.kind === 'range';
function dependencies(root, formulas) {
  const found = new Set(), stack = [root];
  while (stack.length) {
    const node = stack.pop();
    if (isReference(node)) { for (const ref of references(node)) if (formulas.has(ref)) found.add(ref); }
    else if (node.kind === 'binary') stack.push(node.left, node.right);
    else if (node.kind === 'unary') stack.push(node.child);
    else if (node.kind === 'call') stack.push(...node.args);
  }
  return [...found];
}
// Iterative Kosaraju avoids recursion limits during cycle detection.
function cycleCells(formulas) {
  const graph = new Map(), reverse = new Map([...formulas.keys()].map(ref => [ref, []]));
  for (const [ref, node] of formulas) {
    const deps = dependencies(node, formulas);
    graph.set(ref, deps);
    for (const dep of deps) reverse.get(dep).push(ref);
  }
  const visited = new Set(), order = [];
  for (const ref of formulas.keys()) {
    if (visited.has(ref)) continue;
    visited.add(ref);
    const stack = [[ref, 0]];
    while (stack.length) {
      const frame = stack[stack.length - 1], deps = graph.get(frame[0]);
      if (frame[1] === deps.length) { order.push(frame[0]); stack.pop(); }
      else {
        const dep = deps[frame[1]++];
        if (!visited.has(dep)) { visited.add(dep); stack.push([dep, 0]); }
      }
    }
  }
  const assigned = new Set(), cycles = new Set();
  for (const ref of [...order].reverse()) {
    if (assigned.has(ref)) continue;
    const component = [], stack = [ref];
    assigned.add(ref);
    while (stack.length) {
      const cell = stack.pop(); component.push(cell);
      for (const dep of reverse.get(cell)) if (!assigned.has(dep)) { assigned.add(dep); stack.push(dep); }
    }
    if (component.length > 1 || graph.get(ref).includes(ref)) for (const cell of component) cycles.add(cell);
  }
  return { cycles, order };
}

const arities = { SUM: [1, Infinity], AVERAGE: [1, Infinity], MIN: [1, Infinity], MAX: [1, Infinity], COUNT: [1, Infinity],
  IF: [2, 3], VLOOKUP: [3, 4], INDEX: [2, 3], MATCH: [2, 3], CONCAT: [1, Infinity], LEFT: [1, 2], RIGHT: [1, 2],
  LEN: [1, 1], DATE: [3, 3], YEAR: [1, 1], MONTH: [1, 1], DAY: [1, 1] };
const DAY_MS = 86400000, EPOCH = Date.UTC(1899, 11, 30);
// Gregorian civil date calculation permits month/day overflow before bounds checks.
function dateSerial(year, month, day) {
  year += Math.floor((month - 1) / 12);
  month = ((month - 1) % 12 + 12) % 12 + 1;
  year -= month <= 2 ? 1 : 0;
  const era = Math.floor(year / 400), y = year - era * 400;
  const doy = Math.floor((153 * (month + (month > 2 ? -3 : 9)) + 2) / 5) + day - 1;
  const days = era * 146097 + y * 365 + Math.floor(y / 4) - Math.floor(y / 100) + doy - 719468;
  return days - EPOCH / DAY_MS;
}
function evaluateWorkbook(source) {
  const cells = new Map(), formulas = new Map();
  for (const line of source.split('\n')) {
    if (!line) continue;
    const tab = line.indexOf('\t'), ref = line.slice(0, tab), content = line.slice(tab + 1).replace(/\r$/, '');
    if (content.startsWith('=')) formulas.set(ref, new Parser(content.slice(1)).expression());
    else cells.set(ref, content.startsWith("'") ? content.slice(1) : content === 'TRUE' ? true : content === 'FALSE' ? false : /^-?\d+(?:\.\d+)?$/.test(content) ? Number(content) : content);
  }
  const { cycles, order } = cycleCells(formulas);
  for (const ref of cycles) cells.set(ref, err('#CIRC!'));
  function cell(ref) {
    if (!cells.has(ref) && formulas.has(ref)) cells.set(ref, evaluate(formulas.get(ref)));
    return cells.has(ref) ? cells.get(ref) : null;
  }
  function* argument(node) {
    if (isReference(node)) { for (const ref of references(node)) yield cell(ref); }
    else yield evaluate(node);
  }
  function lookup(value, list, type) {
    let found = -1;
    for (let i = 0; i < list.length; i++) {
      const candidate = cell(list[i]);
      if (candidate === null || isError(candidate) || typeof candidate !== typeof value) continue;
      const cmp = compare(candidate, value);
      if (type === 0) { if (cmp === 0) return i; }
      else {
        if (type > 0 ? cmp > 0 : cmp < 0) break;
        found = i;
      }
    }
    return found;
  }
  function evaluate(node) {
    if (node.kind === 'literal') return node.value;
    if (node.kind === 'ref') return cell(node.ref);
    if (node.kind === 'range') return err('#VALUE!');
    if (node.kind === 'unary') {
      const value = evaluate(node.child);
      if (node.op === '+' || isError(value)) return value;
      const n = number(value);
      return isError(n) ? n : finite(node.op === '-' ? -n : n / 100);
    }
    if (node.kind === 'binary') {
      const { op } = node;
      const arithmetic = ['+', '-', '*', '/', '^'].includes(op);
      // Coerce each operand before moving to the next operand.
      const convert = arithmetic ? number : op === '&' ? string : x => x;
      const a = convert(evaluate(node.left));
      if (isError(a)) return a;
      const b = convert(evaluate(node.right));
      if (isError(b)) return b;
      if (op === '&') return a + b;
      if (!arithmetic) {
        const c = compare(a, b);
        return op === '=' ? c === 0 : op === '<>' ? c !== 0 : op === '<' ? c < 0 : op === '>' ? c > 0 : op === '<=' ? c <= 0 : c >= 0;
      }
      if (op === '/' && b === 0 || op === '^' && a === 0 && b < 0) return err('#DIV/0!');
      if (op === '^' && a === 0 && b === 0) return err('#NUM!');
      return finite(op === '+' ? a + b : op === '-' ? a - b : op === '*' ? a * b : op === '/' ? a / b : Math.pow(a, b));
    }
    return call(node);
  }
  function call({ name, args }) {
    if (!Object.hasOwn(arities, name)) return err('#NAME?');
    const [min, max] = arities[name];
    if (args.length < min || args.length > max) return err('#VALUE!');
    const value = (i, convert = x => x) => convert(evaluate(args[i]));
    const integer = i => { const n = value(i, number); return isError(n) ? n : Math.trunc(n); };
    if (['SUM', 'AVERAGE', 'MIN', 'MAX', 'COUNT', 'CONCAT'].includes(name)) {
      let sum = 0, count = 0, low = Infinity, high = -Infinity, text = '';
      for (const arg of args) {
        for (const v of argument(arg)) {
          if (name === 'COUNT') {
            if (isReference(arg) ? typeof v === 'number' : v !== null && !isError(number(v))) count++;
            continue;
          }
          if (isError(v)) return v;
          if (name === 'CONCAT') { text += string(v); continue; }
          if (isReference(arg) && typeof v !== 'number') continue;
          const n = number(v);
          if (isError(n)) return n;
          count++; low = Math.min(low, n); high = Math.max(high, n);
          if (name === 'SUM' || name === 'AVERAGE') {
            sum += n;
            if (!Number.isFinite(sum)) return err('#NUM!');
          }
        }
      }
      return name === 'COUNT' ? count : name === 'CONCAT' ? text : name === 'SUM' ? sum : name === 'AVERAGE' ? count ? finite(sum / count) : err('#DIV/0!') : count ? name === 'MIN' ? low : high : 0;
    }
    if (name === 'IF') {
      const condition = value(0, boolean);
      return isError(condition) ? condition : condition ? value(1) : args.length === 3 ? value(2) : false;
    }
    if (name === 'VLOOKUP' || name === 'MATCH') {
      const key = value(0);
      if (isError(key)) return key;
      if (key === null) return err('#N/A');
      if (!isReference(args[1])) return err('#VALUE!');
      const rect = rectangle(args[1]);
      let column = 1, type = 1;
      if (name === 'VLOOKUP') {
        column = integer(2); if (isError(column)) return column;
        const approx = args.length === 4 ? value(3, boolean) : true;
        if (isError(approx)) return approx;
        type = approx ? 1 : 0;
        if (column < 1) return err('#VALUE!');
        if (column > rect.width) return err('#REF!');
      } else {
        if (args.length === 3) { type = integer(2); if (isError(type)) return type; type = Math.sign(type); }
        if (rect.width > 1 && rect.height > 1) return err('#N/A');
      }
      const list = name === 'MATCH' ? [...references(args[1])] : Array.from({ length: rect.height }, (_, i) => String.fromCharCode(rect.c) + (rect.r + i));
      const index = lookup(key, list, type);
      if (index < 0) return err('#N/A');
      return name === 'MATCH' ? index + 1 : cell(String.fromCharCode(rect.c + column - 1) + (rect.r + index));
    }
    if (name === 'INDEX') {
      if (!isReference(args[0])) return err('#VALUE!');
      const rect = rectangle(args[0]);
      let row = integer(1); if (isError(row)) return row;
      let column = 1;
      if (args.length === 3) { column = integer(2); if (isError(column)) return column; }
      else if (rect.height === 1 && rect.width > 1) { column = row; row = 1; }
      if (row < 1 || column < 1) return err('#VALUE!');
      if (row > rect.height || column > rect.width) return err('#REF!');
      return cell(String.fromCharCode(rect.c + column - 1) + (rect.r + row - 1));
    }
    if (['LEFT', 'RIGHT', 'LEN'].includes(name)) {
      const text = value(0, string); if (isError(text)) return text;
      if (name === 'LEN') return text.length;
      const n = args.length === 2 ? integer(1) : 1;
      if (isError(n)) return n;
      if (n < 0) return err('#VALUE!');
      return name === 'LEFT' ? text.slice(0, n) : text.slice(Math.max(0, text.length - n));
    }
    if (name === 'DATE') {
      const y = integer(0); if (isError(y)) return y;
      const m = integer(1); if (isError(m)) return m;
      const d = integer(2); if (isError(d)) return d;
      if (y < 1900 || y > 9999) return err('#NUM!');
      const serial = dateSerial(y, m, d);
      return serial >= 61 && serial <= 2958465 ? serial : err('#NUM!');
    }
    const n = value(0, number); if (isError(n)) return n;
    const serial = Math.floor(n);
    if (serial < 61 || serial > 2958465) return err('#NUM!');
    const date = new Date(EPOCH + serial * DAY_MS);
    return name === 'YEAR' ? date.getUTCFullYear() : name === 'MONTH' ? date.getUTCMonth() + 1 : date.getUTCDate();
  }
  // All cells need an answer. Dependency order keeps even long chains off the
  // JavaScript call stack; errors from unused branches still stay in their cells.
  for (const ref of order) cell(ref);
  return [...formulas.keys()].map(ref => [ref, cell(ref)]);
}
function format(value) {
  if (isError(value)) return value.error;
  if (value === null) return '0';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  return String(value === 0 ? 0 : value);
}
const input = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const output = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const entry of readdirSync(input, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
  if (!entry.isDirectory()) continue;
  const results = evaluateWorkbook(readFileSync(join(input, entry.name, 'workbook.txt'), 'utf8'));
  const text = results.map(([ref, value]) => ref + '\t' + format(value) + '\n').join('');
  if (Buffer.byteLength(text, 'utf8') > 65536) throw new Error(`Output exceeds 65536 bytes: ${entry.name}`);
  mkdirSync(join(output, entry.name), { recursive: true });
  writeFileSync(join(output, entry.name, 'values.txt'), text, 'utf8');
}
