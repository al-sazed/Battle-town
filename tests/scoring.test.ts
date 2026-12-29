import { describe, expect, it } from 'vitest';
import { BowlingGame, isStrikeDelivery } from '../src/game/scoring';

function bowl(game: BowlingGame, rolls: number[]) {
  for (const pins of rolls) game.roll(pins);
  return game.score();
}

describe('ten-pin scoring', () => {
  it('scores a perfect game as 300', () => {
    const game = new BowlingGame();
    const view = bowl(game, Array(12).fill(10));
    expect(game.gameOver).toBe(true);
    expect(view.total).toBe(300);
    expect(view.strikes).toBe(12);
    expect(view.spares).toBe(0);
    expect(view.frames.every((f) => f.cumulative === 30 * (f.index + 1))).toBe(true);
  });

  it('scores the all-spare game as 150', () => {
    const game = new BowlingGame();
    const rolls = [...Array(9).fill([5, 5]).flat(), 5, 5, 5];
    const view = bowl(game, rolls);
    expect(view.total).toBe(150);
    expect(view.spares).toBe(10);
    expect(view.strikes).toBe(0);
  });

  it('scores the all-open 90 game', () => {
    const game = new BowlingGame();
    const view = bowl(game, Array(10).fill([9, 0]).flat());
    expect(view.total).toBe(90);
    expect(view.openFrames).toBe(10);
  });

  it('scores a gutter game as zero', () => {
    const game = new BowlingGame();
    const view = bowl(game, Array(20).fill(0));
    expect(view.total).toBe(0);
    expect(view.provisionalTotal).toBe(0);
  });

  it('handles a mixed game with pending strikes and spares', () => {
    const game = new BowlingGame();
    const rolls = [10, 3, 4, 0, 0, 10, 7, 3, 9, 0, 10, 10, 8, 1, 4, 6, 10];
    const view = bowl(game, rolls);

    expect(view.frames.map((f) => f.score)).toEqual([17, 7, 0, 20, 19, 9, 28, 19, 9, 20]);
    expect(view.frames.map((f) => f.cumulative)).toEqual([17, 24, 24, 44, 63, 72, 100, 119, 128, 148]);
    expect(view.total).toBe(148);
    expect(game.gameOver).toBe(true);
  });

  it('shows pending frames as unresolved until the bonus rolls arrive', () => {
    const game = new BowlingGame();
    game.roll(10);
    let view = game.score();
    expect(view.frames[0].score).toBeNull();
    expect(view.frames[0].cumulative).toBeNull();
    expect(view.total).toBe(0);
    expect(view.provisionalTotal).toBe(10);

    game.roll(3);
    view = game.score();
    expect(view.frames[0].score).toBeNull();
    expect(view.frames[0].cumulative).toBeNull();
    expect(view.provisionalTotal).toBe(13);

    game.roll(4);
    view = game.score();
    expect(view.frames[0].score).toBe(17);
    expect(view.frames[0].cumulative).toBe(17);
    expect(view.frames[1].cumulative).toBe(24);
    expect(view.total).toBe(24);
    expect(view.provisionalTotal).toBe(24);
  });

  it('counts a gutter-then-ten as a spare, never a strike', () => {
    const game = new BowlingGame();
    game.roll(0);
    let view = game.score();
    expect(view.provisionalTotal).toBe(0);
    game.roll(10);
    view = game.score();
    expect(view.frames[0].marks).toEqual(['-', '/']);
    expect(view.frames[0].score).toBeNull();
    // The pending spare counts its base ten in the HUD running total.
    expect(view.provisionalTotal).toBe(10);
    expect(view.strikes).toBe(0);
    expect(view.spares).toBe(1);
    game.roll(6);
    game.roll(2);
    view = game.score();
    expect(view.frames[0].score).toBe(16);
    expect(view.total).toBe(24);
    expect(view.provisionalTotal).toBe(24);
  });

  it('classifies strikes across all tenth-frame bonus situations', () => {
    // Frames 1–9: only the first ball of a fresh rack can be a strike.
    expect(isStrikeDelivery(0, [], 10)).toBe(true);
    expect(isStrikeDelivery(0, [0], 10)).toBe(false);
    expect(isStrikeDelivery(8, [4], 10)).toBe(false);
    // Tenth frame.
    expect(isStrikeDelivery(9, [], 10)).toBe(true);
    expect(isStrikeDelivery(9, [10], 10)).toBe(true);
    expect(isStrikeDelivery(9, [0], 10)).toBe(false); // 0 + 10 is a spare
    expect(isStrikeDelivery(9, [7], 10)).toBe(false);
    expect(isStrikeDelivery(9, [10, 10], 10)).toBe(true);
    expect(isStrikeDelivery(9, [10, 7], 3)).toBe(false);
    expect(isStrikeDelivery(9, [10, 0], 10)).toBe(false); // X, –, spare
    expect(isStrikeDelivery(9, [6, 4], 10)).toBe(true); // spare then bonus strike
  });

  it('handles three strikes in the tenth with proper rack resets', () => {
    const game = new BowlingGame();
    for (let f = 0; f < 9; f++) {
      game.roll(0);
      game.roll(0);
    }
    expect(game.currentFrame).toBe(9);
    game.roll(10);
    expect(game.nextRackMode).toBe('full');
    expect(game.pinsAvailable).toBe(10);
    game.roll(10);
    expect(game.gameOver).toBe(false);
    expect(game.nextRackMode).toBe('full');
    game.roll(10);
    expect(game.gameOver).toBe(true);
    expect(game.score().frames[9].score).toBe(30);
    expect(game.score().total).toBe(30);
  });

  it('keeps the rack after a tenth-frame strike followed by a non-strike', () => {
    const game = new BowlingGame();
    for (let f = 0; f < 9; f++) {
      game.roll(0);
      game.roll(0);
    }
    game.roll(10);
    game.roll(6);
    expect(game.nextRackMode).toBe('keep');
    expect(game.pinsAvailable).toBe(4);
    expect(() => game.roll(5)).toThrow();
    game.roll(4);
    expect(game.score().frames[9].marks).toEqual(['X', '6', '/']);
    expect(game.score().frames[9].score).toBe(20);
  });

  it('gives a fresh rack after a tenth-frame spare and no fourth ball', () => {
    const game = new BowlingGame();
    for (let f = 0; f < 9; f++) {
      game.roll(0);
      game.roll(0);
    }
    game.roll(4);
    game.roll(6);
    expect(game.nextRackMode).toBe('full');
    expect(game.gameOver).toBe(false);
    game.roll(10);
    expect(game.gameOver).toBe(true);
    expect(game.score().frames[9].marks).toEqual(['4', '/', 'X']);
    expect(() => game.roll(0)).toThrow();
  });

  it('ends the game on an open tenth frame', () => {
    const game = new BowlingGame();
    for (let f = 0; f < 9; f++) {
      game.roll(0);
      game.roll(0);
    }
    game.roll(3);
    expect(game.nextRackMode).toBe('keep');
    game.roll(4);
    expect(game.gameOver).toBe(true);
    expect(game.score().frames[9].rolls).toEqual([3, 4]);
    expect(game.score().frames[9].marks).toEqual(['3', '4']);
  });

  it('tracks rack mode through frames one to nine', () => {
    const game = new BowlingGame();
    expect(game.nextRackMode).toBe('full');
    game.roll(10);
    expect(game.currentFrame).toBe(1);
    expect(game.nextRackMode).toBe('full');
    game.roll(4);
    expect(game.nextRackMode).toBe('keep');
    expect(game.pinsAvailable).toBe(6);
    game.roll(6);
    expect(game.nextRackMode).toBe('full');
    expect(game.score().frames[1].marks).toEqual(['4', '/']);
  });

  it('clones cleanly', () => {
    const game = new BowlingGame();
    game.roll(10);
    const copy = game.clone();
    copy.roll(5);
    copy.roll(4);
    expect(game.currentFrameRolls).toEqual([]);
    expect(copy.score().frames[0].score).toBe(19);
  });
});
