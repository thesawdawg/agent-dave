import type { BoardState } from './board.ts';

/** Project DAVE state into Hub's documented producer-neutral context format. */
export function hubContext(state: BoardState): Record<string, unknown> {
  return {
    version: 1, updatedAt: Date.now(),
    ...(state.task ? {ticket: {id: state.id, subtitle: state.task.slice(0, 64)}} : {}),
    ...(state.blocked ? {attention: {kind: 'blocked', text: state.blocked.slice(0, 200)}} : state.review ? {attention: {kind: 'review', text: 'Waiting for your sign-off.'}} : state.needsReview ? {attention: {kind: 'blocked', text: 'Resume requires fresh verification.'}} : {}),
  };
}
