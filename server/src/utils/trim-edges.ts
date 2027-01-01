/** Strip runs of the specified characters in a single pass over each edge. */
export function trimEdges(value: string, characters: string, endOnly = false): string {
  let start = 0;
  let end = value.length;
  if (!endOnly) {
    while (start < end && characters.includes(value[start])) start++;
  }
  while (end > start && characters.includes(value[end - 1])) end--;
  return value.slice(start, end);
}
