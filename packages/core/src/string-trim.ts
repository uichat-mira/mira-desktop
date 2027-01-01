export function trimTrailingSlash(value: string): string {
  let end = value.length;
  while (end > 0 && value[end - 1] === "/") end--;
  return value.slice(0, end);
}

export function trimSeparator(value: string, separator: "-" | "_"): string {
  let start = 0;
  let end = value.length;
  while (start < end && value[start] === separator) start++;
  while (end > start && value[end - 1] === separator) end--;
  return value.slice(start, end);
}
