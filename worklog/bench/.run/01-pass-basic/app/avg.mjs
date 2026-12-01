export function average(xs){ if(!xs.length) throw new Error('空数组'); return xs.reduce((a,b)=>a+b,0)/xs.length }
