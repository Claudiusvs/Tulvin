/**
 * Builtin-globals filter.
 *
 * Per-language sets of builtin names that are NOT emitted as CALLS / IMPORTS
 * edges. Nearly every symbol uses them, so as nodes they would become hubs
 * that drown out the project's own structure.
 *
 * Usage:
 *   import { isBuiltin } from './builtins';
 *   if (isBuiltin(name, lang)) continue; // skip edge
 */

// ─── TypeScript / JavaScript builtins ────────────────────────────────────────
const TS_BUILTINS = new Set<string>([
  // Global objects
  'console', 'Array', 'Object', 'Promise', 'Error', 'Map', 'Set', 'WeakMap', 'WeakSet',
  'Math', 'JSON', 'Date', 'RegExp', 'Symbol', 'BigInt', 'Proxy', 'Reflect',
  'Number', 'String', 'Boolean', 'Function', 'Generator', 'Iterator',
  'ArrayBuffer', 'SharedArrayBuffer', 'DataView', 'Int8Array', 'Uint8Array',
  'Int16Array', 'Uint16Array', 'Int32Array', 'Uint32Array', 'Float32Array',
  'Float64Array', 'Uint8ClampedArray', 'BigInt64Array', 'BigUint64Array',
  // Global functions
  'parseInt', 'parseFloat', 'isNaN', 'isFinite', 'encodeURIComponent',
  'decodeURIComponent', 'encodeURI', 'decodeURI', 'eval', 'setTimeout',
  'clearTimeout', 'setInterval', 'clearInterval', 'queueMicrotask',
  'requestAnimationFrame', 'cancelAnimationFrame',
  // Values
  'undefined', 'null', 'true', 'false', 'NaN', 'Infinity',
  // Special TS-only helpers emitted by the compiler
  'require', 'exports', 'module', '__dirname', '__filename', 'process',
  'Buffer', 'global', 'globalThis',
  // Common utility functions
  'structuredClone', 'crypto', 'fetch', 'URL', 'URLSearchParams',
  'TextEncoder', 'TextDecoder', 'atob', 'btoa',
  // Async
  'async', 'await', 'then', 'catch', 'finally',
  // Operators that sometimes appear as call-expression names
  'new', 'typeof', 'instanceof', 'void', 'delete', 'throw',
]);

// ─── R builtins ──────────────────────────────────────────────────────────────
const R_BUILTINS = new Set<string>([
  // core language
  'c', 'library', 'require', 'print', 'function', 'if', 'else', 'for', 'while',
  'repeat', 'break', 'next', 'return', 'invisible', 'on.exit', 'missing',
  // types / constructors
  'list', 'data.frame', 'tibble', 'cbind', 'rbind', 'matrix', 'array', 'vector',
  'factor', 'ordered', 'integer', 'numeric', 'double', 'character', 'logical',
  'complex', 'raw', 'NULL', 'NA', 'TRUE', 'FALSE', 'Inf', 'NaN',
  // string
  'paste', 'paste0', 'sprintf', 'cat', 'message', 'warning', 'stop', 'format',
  'formatC', 'nchar', 'substr', 'substring', 'sub', 'gsub', 'grep', 'grepl',
  'regexpr', 'gregexpr', 'regmatches', 'strsplit', 'trimws', 'toupper', 'tolower',
  // io / files
  'read.csv', 'write.csv', 'readRDS', 'saveRDS', 'readLines', 'writeLines',
  'file.path', 'paste', 'dirname', 'basename',
  // apply family
  'lapply', 'sapply', 'vapply', 'mapply', 'tapply', 'rapply', 'Map', 'Reduce',
  'Filter', 'Find', 'Position',
  // data manipulation
  'which', 'match', 'duplicated', 'unique', 'table', 'xtabs', 'aggregate',
  'subset', 'merge', 'order', 'sort', 'rank', 'rev',
  // dimensions / names
  'length', 'nrow', 'ncol', 'dim', 'names', 'colnames', 'rownames', 'levels',
  'attributes', 'attr', 'setattr',
  // data inspection
  'head', 'tail', 'str', 'summary', 'class', 'typeof', 'inherits', 'is',
  'is.na', 'is.null', 'is.numeric', 'is.character', 'is.logical', 'is.factor',
  'is.data.frame', 'is.list', 'is.vector', 'is.function',
  'as.numeric', 'as.character', 'as.logical', 'as.integer', 'as.factor',
  'as.data.frame', 'as.list', 'as.vector', 'as.matrix',
  // math
  'mean', 'sd', 'var', 'sum', 'min', 'max', 'abs', 'sqrt', 'log', 'log2',
  'log10', 'exp', 'ceiling', 'floor', 'round', 'trunc', 'cumsum', 'cumprod',
  'cummax', 'cummin', 'diff', 'scale', 'sign', 'prod',
  // sequence / rep
  'seq', 'seq_len', 'seq_along', 'rep', 'rep_len',
  // missing / clean
  'na.omit', 'complete.cases', 'na.rm',
  // env / sys
  'Sys.time', 'Sys.sleep', 'proc.time', 'system.time', 'date', 'Sys.getenv',
  'getwd', 'setwd', 'dir', 'file.exists',
  // control / error handling
  'tryCatch', 'withCallingHandlers', 'try', 'simpleError', 'simpleWarning',
  'simpleCondition', 'conditionMessage', 'conditionCall',
  // misc
  'do.call', 'match.arg', 'match.call', 'sys.call', 'environment', 'parent.env',
  'new.env', 'ls', 'rm', 'get', 'exists', 'assign', 'source',
  'system', 'system2', 'Recall',
]);

// ─── Python builtins ─────────────────────────────────────────────────────────
const PY_BUILTINS = new Set<string>([
  // built-in functions
  'print', 'len', 'range', 'list', 'dict', 'set', 'tuple', 'str', 'int',
  'float', 'bool', 'type', 'isinstance', 'issubclass', 'hasattr', 'getattr',
  'setattr', 'delattr', 'open', 'zip', 'map', 'filter', 'enumerate', 'sorted',
  'reversed', 'any', 'all', 'sum', 'min', 'max', 'abs', 'round', 'pow',
  'divmod', 'hex', 'oct', 'bin', 'ord', 'chr', 'repr', 'vars', 'dir',
  'help', 'id', 'hash', 'callable', 'iter', 'next', 'input', 'object',
  'super', 'property', 'staticmethod', 'classmethod', 'format',
  'bytearray', 'bytes', 'memoryview', 'complex', 'frozenset',
  'globals', 'locals', 'compile', 'exec', 'eval', 'breakpoint',
  // exceptions
  'Exception', 'ValueError', 'TypeError', 'KeyError', 'IndexError',
  'AttributeError', 'RuntimeError', 'StopIteration', 'NotImplementedError',
  'OSError', 'IOError', 'FileNotFoundError', 'PermissionError',
  'ImportError', 'ModuleNotFoundError', 'NameError', 'UnboundLocalError',
  'ZeroDivisionError', 'OverflowError', 'MemoryError', 'RecursionError',
  'SystemExit', 'KeyboardInterrupt', 'GeneratorExit', 'AssertionError',
  'Warning', 'UserWarning', 'DeprecationWarning', 'FutureWarning',
  // constants
  'None', 'True', 'False', 'NotImplemented', 'Ellipsis', '__name__',
  '__file__', '__doc__', '__package__', '__spec__', '__loader__',
  '__builtins__', '__debug__',
  // common decorators
  'dataclass', 'abstractmethod', 'override',
]);

/**
 * Return true if `name` is a known builtin for `lang` and should NOT be
 * emitted as a CALLS or IMPORTS edge target.
 *
 * Covers: ts / tsx / js / jsx → TS_BUILTINS
 *         r / rmd              → R_BUILTINS
 *         py / qmd (python)    → PY_BUILTINS
 */
export function isBuiltin(name: string, lang: string): boolean {
  const l = lang.toLowerCase();
  if (l === 'ts' || l === 'tsx' || l === 'js' || l === 'jsx') {
    return TS_BUILTINS.has(name);
  }
  if (l === 'r' || l === 'rmd') {
    return R_BUILTINS.has(name);
  }
  if (l === 'py') {
    return PY_BUILTINS.has(name);
  }
  return false;
}

// Export sets for testing
export { TS_BUILTINS, R_BUILTINS, PY_BUILTINS };
