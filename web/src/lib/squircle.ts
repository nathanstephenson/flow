const STEPS = 16;

export function cornerPath(x: number, y: number, width: number, height: number, radius: number, exponent: number) {
  const r = Math.min(radius, width / 2, height / 2);
  const corners: [number, number, number][] = [
    [x + width - r, y + r, -Math.PI / 2],
    [x + width - r, y + height - r, 0],
    [x + r, y + height - r, Math.PI / 2],
    [x + r, y + r, Math.PI],
  ];
  const bend = (value: number) => Math.sign(value) * Math.abs(value) ** (2 / exponent);
  const round = (value: number) => Math.round(value * 100) / 100;
  const points = corners.flatMap(([cx, cy, start]) =>
    Array.from({ length: STEPS + 1 }, (_, step) => {
      const angle = start + (step / STEPS) * (Math.PI / 2);
      return `${round(cx + r * bend(Math.cos(angle)))} ${round(cy + r * bend(Math.sin(angle)))}`;
    }));
  return `M ${round(x + r)} ${round(y)} L ${points.join(" L ")} Z`;
}
