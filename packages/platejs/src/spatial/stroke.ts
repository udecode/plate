// Pressure simulation adapted from perfect-freehand (MIT). See THIRD_PARTY_NOTICES.md.

type Point = readonly [number, number, number];
type Pen = { size: number; streamline: number; thinning: number };

export function simulatedPressure(
  previous: number,
  distance: number,
  size: number
) {
  const speed = Math.min(1, distance / size);
  return Math.min(1, previous + (1 - speed - previous) * speed * 0.275);
}

const Samples =
  typeof Float16Array === 'undefined' ? Float32Array : Float16Array;
// Feed back decoded deltas so rounding never accumulates.
export class PenTrack {
  private data = new Samples(96);
  private first?: Point;
  private escapes?: Map<number, Point>;
  private count = 0;
  last?: Point;

  // A shift-drag replaces only the straight run after this sample.
  mark() {
    return { count: this.count, last: this.last };
  }

  rewind({ count, last }: { count: number; last?: Point }) {
    for (const i of this.escapes?.keys() ?? []) {
      if (i >= count) this.escapes?.delete(i);
    }
    this.count = count;
    this.last = last;
  }

  push(point: Point) {
    const i = this.count;
    if (!this.last) {
      this.first = point;
      this.last = point;
      return;
    }
    if (i === this.data.length) {
      const next = new Samples(2 * i);
      next.set(this.data);
      this.data = next;
    }
    const [x, y, p] = point;
    this.data[i] = x - this.last[0];
    this.data[i + 1] = y - this.last[1];
    this.data[i + 2] = p;
    const decoded = this.read(i, this.last);
    if (Math.abs(x - decoded[0]) > 0.02 || Math.abs(y - decoded[1]) > 0.02) {
      (this.escapes ??= new Map()).set(i, point);
      this.last = point;
    } else this.last = decoded;
    this.count += 3;
  }

  private read(i: number, [x, y]: Point): Point {
    return (
      this.escapes?.get(i) ?? [
        x + this.data[i],
        y + this.data[i + 1],
        this.data[i + 2],
      ]
    );
  }

  points() {
    if (!this.first) return [];
    const result = [this.first];
    for (let i = 0; i < this.count; i += 3) {
      result.push(this.read(i, result.at(-1) ?? this.first));
    }
    return result;
  }
}

const centi = (v: number) => Math.round(v * 100);

export function strokeOutline(
  getStroke: (
    samples: Array<{ x: number; y: number; pressure: number }>,
    options: Pen & {
      last: boolean;
      simulatePressure: boolean;
      smoothing: number;
    }
  ) => number[][],
  points: readonly Point[],
  pen: Pen,
  last: boolean
) {
  const outline = getStroke(
    points.map(([x, y, pressure]) => ({
      x,
      y,
      pressure,
    })),
    {
      ...pen,
      last,
      simulatePressure: false,
      smoothing: 0.5,
    }
  );
  if (!outline.length) return '';
  let x = centi(outline[0][0]);
  let y = centi(outline[0][1]);
  let path = `M${x / 100} ${y / 100}Q${x / 100} ${y / 100} `;
  for (let i = 0; i < outline.length; i += 1) {
    const a = outline[i];
    const b = outline[(i + 1) % outline.length];
    const u = centi((a[0] + b[0]) / 2);
    const v = centi((a[1] + b[1]) / 2);
    path += i ? `t${(u - x) / 100} ${(v - y) / 100}` : `${u / 100} ${v / 100}`;
    x = u;
    y = v;
  }
  return `${path}Z`;
}
