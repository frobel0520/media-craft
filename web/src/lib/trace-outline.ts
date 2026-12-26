/** 沿著顏色的交界描線。相鄰的兩塊共用同一條線，中間才不會有縫。 */

/** 圖片外面。 */
export const OUTSIDE = 255;

/** 一條交界線：從一個路口到另一個路口，或自己繞一圈。 */
export interface Outline {
  /** x、y 輪流排；整數是像素的邊。繞一圈的不重複第一點。 */
  points: Float64Array;
  /** 順著走，左手邊與右手邊的顏色。 */
  left: number;
  right: number;
  /** 兩端的路口；繞一圈的是 -1。 */
  from: number;
  to: number;
}

const NONE = 0x7fffffff;

/**
 * `labels` 是每個像素的顏色編號。
 * `cross(p, q)` 是交界在兩個相鄰像素之間的位置，0 是 p 的中心，1 是 q 的中心，斜線才不會變成階梯。
 * `joins(p)` 決定兩種顏色交叉成 ⤫ 時，p 和右下角的要不要連在一起。
 */
export function traceOutlines(labels: Uint8Array, width: number, height: number, cross: (p: number, q: number) => number, joins: (p: number) => boolean): Outline[] {
  // 四周多一圈「外面」。
  const [wide, tall] = [width + 2, height + 2];
  const cells = new Uint8Array(wide * tall).fill(OUTSIDE);
  for (let y = 0; y < height; y++) cells.set(labels.subarray(y * width, (y + 1) * width), (y + 1) * wide + 1);
  const pixel = (i: number) => (Math.floor(i / wide) - 1) * width + (i % wide) - 1;

  // 相鄰的兩個像素顏色不同，中間就有一個交點。編號是像素 × 2，和下面那個像素之間的再加 1。
  const across = (id: number) => (id >> 1) + (id & 1 ? wide : 1);
  const place = (id: number): [number, number] => {
    const [i, next] = [id >> 1, across(id)];
    const t = cells[i] === OUTSIDE || cells[next] === OUTSIDE ? 0.5 : cross(pixel(i), pixel(next));
    return [(i % wide) - 0.5 + (id & 1 ? 0 : t), Math.floor(i / wide) - 0.5 + (id & 1 ? t : 0)];
  };
  /** 每個交點連到兩邊：0 以上是另一個交點，負的是路口。 */
  const links = new Int32Array(wide * tall * 4).fill(NONE);
  const link = (id: number, to: number) => { links[id * 2 + (links[id * 2] === NONE ? 0 : 1)] = to; };
  const connect = (a: number, b: number) => { link(a, b); link(b, a); };
  const junctions: [number, number][] = [];

  for (let y = 0; y + 1 < tall; y++) {
    for (let x = 0; x + 1 < wide; x++) {
      const i = y * wide + x;
      const [a, b, c, d] = [cells[i]!, cells[i + 1]!, cells[i + wide]!, cells[i + wide + 1]!];
      if (a === b && a === c && a === d) continue;
      const [top, left, right, bottom] = [i * 2, i * 2 + 1, i * 2 + 3, (i + wide) * 2];
      const met = [a !== b && top, b !== d && right, c !== d && bottom, a !== c && left].filter((id) => id !== false);
      const [edgeX, edgeY] = [x === 0 || x === wide - 2, y === 0 || y === tall - 2];
      if (met.length === 2 && !(edgeX && edgeY)) {
        connect(met[0]!, met[1]!);
      } else if (met.length === 4 && (a === d || b === c)) {
        const joined = a === d && b === c ? joins(pixel(i)) : a === d;
        if (joined) { connect(top, right); connect(left, bottom); } else { connect(top, left); connect(right, bottom); }
      } else {
        // 三塊以上碰在一起的路口，以及圖片的四個角。
        const spots = met.map(place);
        const middle = (axis: 0 | 1) => spots.reduce((sum, spot) => sum + spot[axis], 0) / spots.length;
        junctions.push([
          edgeX ? (x ? width : 0) : edgeY ? place(y ? top : bottom)[0] : middle(0),
          edgeY ? (y ? height : 0) : edgeX ? place(x ? left : right)[1] : middle(1),
        ]);
        for (const id of met) link(id, -junctions.length);
      }
    }
  }

  const seen = new Uint8Array(wide * tall * 2);
  const outlines: Outline[] = [];
  function follow(start: number, before: number) {
    const points: number[] = before < 0 ? [...junctions[-before - 1]!] : [];
    let [id, last, to] = [start, before, -1];
    do {
      seen[id] = 1;
      points.push(...place(id));
      const next: number = links[id * 2] === last ? links[id * 2 + 1]! : links[id * 2]!;
      if (next < 0) {
        to = -next - 1;
        points.push(...junctions[to]!);
        break;
      }
      [last, id] = [id, next];
    } while (id !== start);
    // 看第一個交點兩側的像素各在哪一邊。
    const [x, y] = place(start);
    const count = points.length / 2;
    const here = before < 0 ? 1 : 0;
    const [ahead, behind] = [((here + 1) % count) * 2, ((here - 1 + count) % count) * 2];
    const [dx, dy] = [points[ahead]! - points[behind]!, points[ahead + 1]! - points[behind + 1]!];
    const i = start >> 1;
    const turn = dx * (Math.floor(i / wide) - 0.5 - y) - dy * ((i % wide) - 0.5 - x);
    const [near, far] = [cells[i]!, cells[across(start)]!];
    outlines.push({ points: Float64Array.from(points), left: turn < 0 ? near : far, right: turn < 0 ? far : near, from: before < 0 ? -before - 1 : -1, to });
  }
  for (let id = 0; id < seen.length; id++) {
    if (!seen[id] && links[id * 2]! < 0) follow(id, links[id * 2]!);
    else if (!seen[id] && links[id * 2 + 1]! < 0) follow(id, links[id * 2 + 1]!);
  }
  for (let id = 0; id < seen.length; id++) if (!seen[id] && links[id * 2] !== NONE) follow(id, links[id * 2 + 1]!);
  return outlines;
}
