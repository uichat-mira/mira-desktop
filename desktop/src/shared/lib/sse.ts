export const readSseFrames = (buffer: string) => {
  const normalized = buffer.replace(/\r\n/g, "\n");
  const segments = normalized.split("\n\n");
  if (segments.length === 1) {
    return {
      frames: [] as string[],
      rest: normalized,
    };
  }

  const rest = segments.pop() ?? "";
  const frames = segments
    .map((segment) =>
      segment
        .split("\n")
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice(5).trimStart())
        .join("\n"),
    )
    .filter(Boolean);

  return {
    frames,
    rest,
  };
};
