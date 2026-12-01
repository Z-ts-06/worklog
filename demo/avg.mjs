export function average(numbers) {
  if (!Array.isArray(numbers) || numbers.length === 0) {
    return NaN;
  }

  const sum = numbers.reduce((total, number) => total + number, 0);
  return sum / numbers.length;
}
