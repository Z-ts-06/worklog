// 被 index.mjs 间接调用：计算平均值（分母为元素个数）
export function mean(values) {
  let total = 0
  for (const v of values) total += v
  return total / values.length
}
