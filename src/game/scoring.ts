/**
 * Ten-pin bowling rules and scoring.
 *
 * The game keeps frames as raw roll lists. Every view (marks, cumulative
 * scores, totals, stats) is derived from those rolls, so the scorecard can
 * never drift out of sync with the game state.
 */

export interface Frame {
  rolls: number[];
}

export interface FrameView {
  /** Zero-based frame index. */
  index: number;
  /** Human frame number, 1–10. */
  number: number;
  /** Raw roll values. */
  rolls: number[];
  /** Display symbols for each roll slot: X, /, – or a pin count. */
  marks: string[];
  /** Official frame score, or null while it is still waiting on bonus rolls. */
  score: number | null;
  /** Official running total, or null while this frame is undetermined. */
  cumulative: number | null;
}

export interface ScoreView {
  frames: FrameView[];
  /** Official total of every determined frame. */
  total: number;
  /** HUD-friendly running total: pending strikes/spares count as 10. */
  provisionalTotal: number;
  /** Total rolls of 10, including tenth-frame bonus strikes. */
  strikes: number;
  /** Converted spares, including the tenth frame. */
  spares: number;
  openFrames: number;
  complete: boolean;
}

export type RackMode = 'full' | 'keep';

export class BowlingGame {
  readonly frames: Frame[] = Array.from({ length: 10 }, () => ({ rolls: [] }));
  currentFrame = 0;
  gameOver = false;

  /** Maximum pins a legal next roll may knock down. */
  get pinsAvailable(): number {
    if (this.gameOver) return 0;
    const frame = this.frames[this.currentFrame];
    if (this.currentFrame < 9) {
      if (frame.rolls.length === 0) return 10;
      return 10 - frame.rolls[0];
    }
    // Tenth frame
    const [a, b] = frame.rolls;
    if (frame.rolls.length === 0) return 10;
    if (frame.rolls.length === 1) return a === 10 ? 10 : 10 - a;
    if (frame.rolls.length === 2) {
      if (a === 10 && b === 10) return 10;
      if (a === 10) return 10 - b;
      return 10; // spare — one clean rack for the bonus ball
    }
    return 0;
  }

  /** Whether the upcoming roll should be bowled on a fresh rack. */
  get nextRackMode(): RackMode {
    if (this.gameOver) return 'full';
    const frame = this.frames[this.currentFrame];
    if (this.currentFrame < 9) {
      return frame.rolls.length === 0 ? 'full' : 'keep';
    }
    if (frame.rolls.length === 0) return 'full';
    if (frame.rolls.length === 1) return frame.rolls[0] === 10 ? 'full' : 'keep';
    // Two rolls are in the books in the tenth.
    const [a, b] = frame.rolls;
    if (a === 10 && b < 10) return 'keep';
    return 'full';
  }

  /** True when the next delivery is the first ball of a fresh rack. */
  get isFirstBallOfFrame(): boolean {
    return this.frames[this.currentFrame]?.rolls.length === 0;
  }

  get currentFrameRolls(): number[] {
    return this.frames[this.currentFrame]?.rolls ?? [];
  }

  get ballInFrame(): number {
    return this.currentFrameRolls.length + 1;
  }

  /** Register a delivery. Returns true when that delivery ended the game. */
  roll(pins: number): boolean {
    if (this.gameOver) throw new Error('The game is already over.');
    if (!Number.isInteger(pins) || pins < 0) {
      throw new Error(`Invalid pin count: ${pins}`);
    }
    const available = this.pinsAvailable;
    if (pins > available) {
      throw new Error(`Cannot knock down ${pins} pins with ${available} standing.`);
    }

    const frame = this.frames[this.currentFrame];
    frame.rolls.push(pins);

    if (this.currentFrame < 9) {
      const first = frame.rolls[0];
      const complete = first === 10 || frame.rolls.length === 2;
      if (complete) this.advanceFrame();
      return this.gameOver;
    }

    // Tenth frame
    const [a, b] = frame.rolls;
    if (frame.rolls.length === 1) {
      // A strike earns two bonus balls; an open first ball keeps the rack.
      return false;
    }
    if (frame.rolls.length === 2) {
      if (a === 10) return false; // bonus balls remain, whether b is a strike or not
      if (a + b === 10) return false; // spare — one bonus ball
      this.gameOver = true;
      return true;
    }
    // Third bonus ball ends the game.
    this.gameOver = true;
    return true;
  }

  private advanceFrame(): void {
    if (this.currentFrame === 9) {
      this.gameOver = true;
      return;
    }
    this.currentFrame += 1;
  }

  /** Compute every derived value for the UI and results screen. */
  score(): ScoreView {
    const frameScores: (number | null)[] = [];
    const allRolls = this.frames.flatMap((f) => f.rolls);

    // Map each frame's first roll to its position in the flat roll list.
    const starts: number[] = [];
    let cursor = 0;
    for (const frame of this.frames) {
      starts.push(cursor);
      cursor += frame.rolls.length;
    }

    for (let i = 0; i < 10; i++) {
      const rolls = this.frames[i].rolls;
      if (rolls.length === 0) {
        frameScores.push(null);
        continue;
      }
      if (i < 9) {
        if (rolls[0] === 10) {
          const bonus = allRolls.slice(starts[i] + 1, starts[i] + 3);
          frameScores.push(bonus.length === 2 ? 10 + bonus[0] + bonus[1] : null);
        } else if (rolls.length < 2) {
          frameScores.push(null);
        } else if (rolls[0] + rolls[1] === 10) {
          const next = allRolls[starts[i] + 2];
          frameScores.push(next === undefined ? null : 10 + next);
        } else {
          frameScores.push(rolls[0] + rolls[1]);
        }
      } else {
        // The tenth frame always scores exactly what was rolled in it.
        frameScores.push(rolls.reduce((sum, n) => sum + n, 0));
      }
    }

    let running = 0;
    let pending = false;
    const frames: FrameView[] = this.frames.map((frame, i) => {
      const score = frameScores[i];
      if (score === null) pending = true;
      if (!pending && score !== null) running += score;
      return {
        index: i,
        number: i + 1,
        rolls: [...frame.rolls],
        marks: marksForFrame(i, frame.rolls),
        score,
        cumulative: pending ? null : running,
      };
    });

    // Provisional HUD total. A pending strike/spare counts as its base ten
    // until the bonus rolls arrive; open frames count their pins.
    let provisionalTotal = 0;
    let strikes = 0;
    let spares = 0;
    let openFrames = 0;

    for (let i = 0; i < 10; i++) {
      const rolls = this.frames[i].rolls;
      const priorInFrame: number[] = [];
      for (const r of rolls) {
        if (isStrikeDelivery(i, priorInFrame, r)) strikes++;
        priorInFrame.push(r);
      }

      if (i < 9) {
        if (rolls.length === 0) continue;
        const complete = frameScores[i];
        if (complete === null) {
          // A pending strike or spare counts as its base ten until the bonus
          // rolls arrive; a lone open first ball counts its pins.
          if (rolls[0] === 10) provisionalTotal += 10;
          else if (rolls.length === 2 && rolls[0] + rolls[1] === 10) provisionalTotal += 10;
          else provisionalTotal += rolls[0] ?? 0;
        } else {
          provisionalTotal += complete;
        }
        if (rolls.length === 2) {
          if (rolls[0] + rolls[1] === 10 && rolls[0] < 10) spares++;
          else if (rolls[0] < 10) openFrames++;
        }
      } else {
        provisionalTotal += rolls.reduce((sum, n) => sum + n, 0);
        if (rolls.length >= 2) {
          if (rolls[0] < 10) {
            if (rolls[0] + rolls[1] === 10) spares++;
            else if (rolls.length === 2 && !this.gameOver) {
              // Still waiting on a possible bonus ball.
            } else openFrames++;
          } else if (rolls[1] === 10) {
            // Two strikes: third ball is a standalone bonus.
          } else if (rolls.length >= 3 && rolls[1] + rolls[2] === 10) {
            spares++;
          }
        }
      }
    }

    const lastCumulative = [...frames].reverse().find((f) => f.cumulative !== null)?.cumulative ?? 0;
    const total = frames.every((f) => f.cumulative !== null) ? (frames[9].cumulative ?? lastCumulative) : lastCumulative;

    return {
      frames,
      total,
      provisionalTotal,
      strikes,
      spares,
      openFrames,
      complete: this.gameOver,
    };
  }

  clone(): BowlingGame {
    const copy = new BowlingGame();
    copy.frames.forEach((frame, i) => frame.rolls.push(...this.frames[i].rolls));
    copy.currentFrame = this.currentFrame;
    copy.gameOver = this.gameOver;
    return copy;
  }
}

function markRoll(value: number, zero = '–'): string {
  if (value === 10) return 'X';
  if (value === 0) return zero;
  return String(value);
}

/**
 * Whether knocking `pins` down is a strike, given the frame index and the
 * rolls already in that frame. The only ambiguous-looking case is a full
 * rack on a second ball — a gutter followed by ten pins is a spare, while
 * ten pins after a strike (or after a tenth-frame spare) is a strike.
 */
export function isStrikeDelivery(frameIndex: number, priorRolls: number[], pins: number): boolean {
  if (pins !== 10) return false;
  if (frameIndex < 9) return priorRolls.length === 0;
  if (priorRolls.length === 0) return true;
  if (priorRolls.length === 1) return priorRolls[0] === 10;
  const [a, b] = priorRolls;
  return (a === 10 && b === 10) || (a < 10 && a + b === 10);
}

/** Convert raw rolls into compact scorecard marks. */
export function marksForFrame(index: number, rolls: number[]): string[] {
  const marks: string[] = [];
  const pad = index === 9 ? 3 : 2;

  if (index < 9) {
    const [a, b] = rolls;
    if (a === undefined) return [];
    marks.push(markRoll(a, '-'));
    if (b !== undefined) {
      if (a !== 10 && a + b === 10) marks.push('/');
      else marks.push(markRoll(b, '-'));
    }
    return marks;
  }

  const [a, b, c] = rolls;
  if (a === undefined) return [];
  marks.push(markRoll(a, '-'));

  if (b !== undefined) {
    if (a === 10) marks.push(markRoll(b, '-'));
    else if (a + b === 10) marks.push('/');
    else marks.push(markRoll(b, '-'));
  }

  if (c !== undefined) {
    if (a === 10 && b === 10) {
      marks.push(markRoll(c, '-'));
    } else if (a === 10 && b !== 10 && b + c === 10) {
      marks.push('/');
    } else if (a === 10) {
      marks.push(markRoll(c, '-'));
    } else {
      marks.push(markRoll(c, '-'));
    }
  }

  // A blank third slot is normal after an open tenth frame; keep the array
  // at roll length so the renderer knows which cells have actually been used.
  void pad;
  return marks;
}
