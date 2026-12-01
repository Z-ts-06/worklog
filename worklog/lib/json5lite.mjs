/**
 * JSON5-lite 解析器：模型经常输出「单引号 + 尾逗号」的伪 JSON（看着像 JS 对象字面量），
 * JSON.parse 直接炸。这里手写一个扫描器，只接受数据字面量，绝不 eval ——
 * 因为输入来自模型，eval 等于把执行权交出去。
 *
 * 支持：单/双引号字符串、\n \t \\ \' \" \uXXXX 转义、尾逗号、无引号键、true/false/null、数字。
 */
export function parseLoose(text) {
  let i = 0
  const s = String(text)

  const ws = () => {
    while (i < s.length && /\s/.test(s[i])) i += 1
  }
  const fail = (msg) => {
    throw new Error(`parseLoose: ${msg}（位置 ${i}）`)
  }

  function parseString() {
    const quote = s[i]
    i += 1
    let out = ''
    while (i < s.length) {
      const c = s[i]
      if (c === '\\') {
        const n = s[i + 1]
        i += 2
        if (n === 'n') out += '\n'
        else if (n === 't') out += '\t'
        else if (n === 'r') out += '\r'
        else if (n === 'b') out += '\b'
        else if (n === 'f') out += '\f'
        else if (n === 'u') {
          out += String.fromCharCode(parseInt(s.slice(i, i + 4), 16))
          i += 4
        } else if (n === '\n') { /* 续行 */ }
        else out += n ?? ''
        continue
      }
      if (c === quote) {
        i += 1
        return out
      }
      out += c
      i += 1
    }
    return fail('字符串未闭合')
  }

  function parseValue() {
    ws()
    const c = s[i]
    if (c === '{') return parseObject()
    if (c === '[') return parseArray()
    if (c === '"' || c === "'") return parseString()
    if (s.startsWith('true', i)) {
      i += 4
      return true
    }
    if (s.startsWith('false', i)) {
      i += 5
      return false
    }
    if (s.startsWith('null', i)) {
      i += 4
      return null
    }
    const m = /^-?\d+(\.\d+)?([eE][+-]?\d+)?/.exec(s.slice(i))
    if (m) {
      i += m[0].length
      return Number(m[0])
    }
    return fail(`无法识别的值 "${c}"`)
  }

  function parseKey() {
    ws()
    if (s[i] === '"' || s[i] === "'") return parseString()
    const m = /^[A-Za-z_$][\w$]*/.exec(s.slice(i))
    if (!m) return fail('键不合法')
    i += m[0].length
    return m[0]
  }

  function parseObject() {
    i += 1
    const obj = {}
    for (;;) {
      ws()
      if (s[i] === ',') {
        i += 1
        continue // 尾逗号
      }
      if (s[i] === '}') {
        i += 1
        return obj
      }
      if (i >= s.length) return fail('对象未闭合')
      const key = parseKey()
      ws()
      if (s[i] !== ':') return fail('缺冒号')
      i += 1
      obj[key] = parseValue()
    }
  }

  function parseArray() {
    i += 1
    const arr = []
    for (;;) {
      ws()
      if (s[i] === ',') {
        i += 1
        continue
      }
      if (s[i] === ']') {
        i += 1
        return arr
      }
      if (i >= s.length) return fail('数组未闭合')
      arr.push(parseValue())
    }
  }

  const value = parseValue()
  return value
}

/** 从任意文本里抠出第一个完整对象/数组并解析（容忍前后废话与代码块围栏）。 */
export function extractLoose(text) {
  const s = String(text).replace(/```[a-zA-Z]*\n?/g, '').replace(/```/g, '')
  try {
    return parseLoose(s)
  } catch {
    const start = s.search(/[{[]/)
    if (start < 0) return null
    const slice = s.slice(start)
    // 逐字符扫描出配平的一段再解析
    const open = slice[0]
    const close = open === '{' ? '}' : ']'
    let depth = 0
    let inStr = null
    for (let k = 0; k < slice.length; k += 1) {
      const c = slice[k]
      if (inStr) {
        if (c === '\\') k += 1
        else if (c === inStr) inStr = null
        continue
      }
      if (c === '"' || c === "'") inStr = c
      else if (c === open) depth += 1
      else if (c === close) {
        depth -= 1
        if (depth === 0) {
          try {
            return parseLoose(slice.slice(0, k + 1))
          } catch {
            return null
          }
        }
      }
    }
    return null
  }
}
