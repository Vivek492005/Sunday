/**
 * Lanes for Git Graph. Commits come newest first (`git log --date-order`).
 * Each lane waits for one commit; a commit takes the lane that waits for it
 * (or a free one), lanes that also waited for it end there (branches
 * joining), and it hands its lane to its first parent and opens or joins a
 * lane for each other parent (a merge). Lanes never move sideways, so a row
 * draws: lanes going straight through, lanes ending at the commit's dot from
 * above, and lines from the dot down to each parent's lane.
 */

export interface LayoutCommit {
  sha: string;
  parents: string[];
}

export interface GraphRow {
  /** The commit's lane. */
  col: number;
  /** Lanes that run straight through the whole row. */
  through: number[];
  /** Lanes that come down into the dot from above (the commit's own lane among them, unless it starts here). */
  into: number[];
  /** Lanes the dot leads down to (its parents), from the middle to the bottom. */
  out: number[];
  /** Lanes in use in this row, for the row's width. */
  width: number;
}

export function layoutGraph(commits: readonly LayoutCommit[]): GraphRow[] {
  const lanes: (string | null)[] = [];
  const rows: GraphRow[] = [];
  const freeLane = (): number => {
    const i = lanes.indexOf(null);
    if (i !== -1) return i;
    lanes.push(null);
    return lanes.length - 1;
  };
  for (const c of commits) {
    const into: number[] = [];
    lanes.forEach((s, i) => {
      if (s === c.sha) into.push(i);
    });
    const col = into.length ? into[0] : freeLane();
    const through: number[] = [];
    lanes.forEach((s, i) => {
      if (s !== null && s !== c.sha) through.push(i);
    });
    for (const i of into) lanes[i] = null;
    const out: number[] = [];
    c.parents.forEach((p, k) => {
      const waiting = lanes.indexOf(p);
      if (waiting !== -1) {
        // Another branch already waits for this parent: join it.
        out.push(waiting);
        return;
      }
      const lane = k === 0 ? col : freeLane();
      lanes[lane] = p;
      out.push(lane);
    });
    let last = lanes.length - 1;
    while (last >= 0 && lanes[last] === null) last--;
    const width = Math.max(col, last, ...through, ...into, ...out, 0) + 1;
    rows.push({ col, through, into, out: [...new Set(out)], width });
    // Trailing free lanes are dropped, so the graph does not keep growing wider.
    lanes.length = last + 1;
  }
  return rows;
}

/** Colours for lanes, picked by lane number. */
export const LANE_COLORS = ['#4fa3f7', '#f5b942', '#c792ea', '#7bc98a', '#ff7a8a', '#6fd6e0', '#e08a5c', '#a8c98a'];

export function laneColor(lane: number): string {
  return LANE_COLORS[lane % LANE_COLORS.length];
}

/**
 * A commit message without its subject line: the row already shows the
 * subject, so the details show only the lines after it ('' for a one-line
 * message).
 */
export function messageBody(message: string): string {
  const nl = message.indexOf('\n');
  return nl < 0 ? '' : message.slice(nl + 1).replace(/^\s*\n/, '').replace(/\s+$/, '');
}
