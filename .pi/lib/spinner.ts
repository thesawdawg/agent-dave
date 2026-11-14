// The guard's spinner: one clock for every spinner on screen, so they all turn together.

export const SPINNER = ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"];
export const FRAME_MS = 80;
/** The spinner frame for this moment. */
export const spinnerFrame = (now = Date.now()) => SPINNER[Math.floor(now / FRAME_MS) % SPINNER.length];
/** "4s" since `since`. */
export const elapsed = (since: number, now = Date.now()) => `${Math.floor((now - since) / 1000)}s`;
