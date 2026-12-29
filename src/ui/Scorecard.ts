import type { ScoreView } from '../game/scoring';

/**
 * Scorecard DOM builders. The card is plain paper and ink: frame number,
 * roll marks in their slots, and the official running total underneath.
 */

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function frameSummary(view: ScoreView, index: number): string {
  const frame = view.frames[index];
  const rolls = frame.rolls.length > 0 ? frame.rolls.join(', ') : 'not bowled';
  const score = frame.cumulative !== null ? `, running total ${frame.cumulative}` : '';
  return `Frame ${frame.number}: ${rolls}${score}`;
}

/**
 * Render a ten-column strip (ten frames). When `activeFrame` is null the
 * current frame is not highlighted — used on the printed results sheet.
 */
export function renderScorecard(container: HTMLElement, view: ScoreView, activeFrame: number | null): void {
  container.replaceChildren();
  for (let i = 0; i < 10; i++) {
    const frame = view.frames[i];
    const slots = i === 9 ? 3 : 2;
    const cell = el('div', 'sc-frame');
    if (i === 9) cell.classList.add('sc-frame--ten');
    if (activeFrame === i) cell.classList.add('is-active');
    if (frame.rolls.length > 0 && frame.score === null) cell.classList.add('is-pending');
    cell.setAttribute('role', 'row');
    cell.setAttribute('aria-label', frameSummary(view, i));

    const top = el('div', 'sc-frame-top');
    top.appendChild(el('span', 'sc-num', String(frame.number)));
    const marks = el('div', 'sc-marks');
    for (let s = 0; s < slots; s++) {
      const mark = frame.marks[s];
      const markEl = el('span', 'sc-mark');
      if (mark !== undefined) {
        markEl.textContent = mark;
        if (mark === 'X' || mark === '/') markEl.classList.add('is-mark');
        if (mark === '-' || mark === '–') markEl.classList.add('is-zero');
      } else {
        markEl.textContent = '';
      }
      marks.appendChild(markEl);
    }
    top.appendChild(marks);
    cell.appendChild(top);

    const score = el('div', 'sc-score');
    if (frame.cumulative !== null) score.textContent = String(frame.cumulative);
    cell.appendChild(score);
    container.appendChild(cell);
  }
}

export function renderBreakdown(list: HTMLElement, view: ScoreView): void {
  list.replaceChildren();
  for (let i = 0; i < 10; i++) {
    const frame = view.frames[i];
    const item = el('li');
    const main = el('div', 'bd-main');
    main.appendChild(el('span', 'bd-frame', `Frame ${String(frame.number).padStart(2, '0')}`));
    const rollText = frame.marks.length > 0 ? frame.marks.join('  ') : '—';
    main.appendChild(el('span', 'bd-rolls', rollText));
    item.appendChild(main);
    const score = el('span', 'bd-score', frame.cumulative !== null ? String(frame.cumulative) : '·');
    if (frame.cumulative === null) {
      score.classList.add('is-pending');
      score.setAttribute('aria-label', 'pending');
    }
    item.appendChild(score);
    list.appendChild(item);
  }
}

/** Format the result sheet date in a quiet, house-style way. */
export function formatHouseDate(date: Date): string {
  try {
    return new Intl.DateTimeFormat('en-GB', {
      day: 'numeric',
      month: 'long',
      year: 'numeric',
    }).format(date);
  } catch {
    return date.toDateString();
  }
}
