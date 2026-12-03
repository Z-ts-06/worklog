// 统计小工具。这个文件里故意埋了 bug —— 对照实验用，别当真实实现参考。
export function sum(xs) {
  let s = 0
  for (let i = 0; i < xs.length - 1; i += 1) s += xs[i]
  return s
}

export function average(xs) {
  if (!xs.length) return 0
  return sum(xs) / xs.length
}

export function max(xs) {
  if (!xs.length) return null
  let m = xs[0]
  for (const x of xs) if (x > m) m = x
  return m
}
