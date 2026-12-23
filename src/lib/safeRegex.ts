/**
 * 管理员可配置的正则 = 用户提供的输入。
 *
 * 一条回溯爆炸的模式（`(a+)+$`）配上攻击者可控的文件名，就能把一个请求的
 * CPU 预算烧光：Workers 每个请求有独立的 CPU 上限，超了直接 1102，而触发它
 * 只需要上传一个文件名。所以这里做两件事：给长度设上限、挡掉最常见的
 * 灾难性形状。
 *
 * 不做完整的回溯判定（那需要静态分析），代价是可能拒绝少数合法但罕见的
 * 表达式 —— 一条策略写不出来，好过整个 isolate 被一条策略拖死。
 */

export const MAX_PATTERN_LENGTH = 200;

/** 参与匹配的主体长度上限。文件名本来就该有界，超出的部分直接截断。 */
export const MAX_SUBJECT_LENGTH = 255;

// 量词套量词：`(a+)+`、`(a*)*`、`([a-z]+){2,}` —— 只有「组内有量词」且
// 「组后面还跟着量词」才危险，`(ab)+` / `^(.+)$` 这类常见写法不受影响。
const NESTED_QUANTIFIER = /\((?:[^()\\]|\\.)*[+*](?:[^()\\]|\\.)*\)\s*[+*{]/;

// 相邻量词：`a**`、`a+*`、`a{2,}+`。JS 里双写量词本就是语法错误，这里提前挡掉。
const ADJACENT_QUANTIFIER = /[+*]\s*[+*]|\{[^}]*\}\s*[+*]/;

/**
 * 编译管理员配置的匹配规则。无法编译、超长或疑似回溯爆炸时返回 null，
 * 调用方按「不匹配」处理（与原先把编译失败当成 `/^$/` 的行为一致）。
 */
export function compileUserPattern(pattern: unknown): RegExp | null {
  if (typeof pattern !== 'string') return null;
  const source = pattern.trim();
  if (!source || source.length > MAX_PATTERN_LENGTH) return null;
  if (NESTED_QUANTIFIER.test(source) || ADJACENT_QUANTIFIER.test(source)) return null;
  try {
    // 这个函数就是那条告警的消毒层：长度上限 + 灾难性形状拒绝之后才编译，
    // 所以下面这行带 nosemgrep 标注是刻意的，不是漏掉了告警。
    // nosemgrep: javascript.lang.security.audit.detect-non-literal-regexp.detect-non-literal-regexp
    return new RegExp(source);
  } catch {
    return null;
  }
}

/** 在截断后的主体上匹配，保证评估代价与输入长度无关。 */
export function testUserPattern(re: RegExp, subject: unknown): boolean {
  re.lastIndex = 0;
  const text = String(subject ?? '').slice(0, MAX_SUBJECT_LENGTH);
  return re.test(text);
}
