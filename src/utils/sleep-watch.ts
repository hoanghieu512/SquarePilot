const CHECK_MS = 5_000;
const SLEEP_JUMP_MS = 30_000;

export interface SleepWatch {
  slept(): boolean;
  stop(): void;
}

export interface SleepWatchOptions {
  now?: () => number;
  checkMs?: number;
  onWake?: () => void;
}

export function watchForSleep(options: SleepWatchOptions = {}): SleepWatch {
  const { now = Date.now, checkMs = CHECK_MS, onWake } = options;
  let lastCheckAt = now();
  let slept = false;

  const check = (): void => {
    const checkedAt = now();
    const jumped = checkedAt - lastCheckAt > checkMs + SLEEP_JUMP_MS;
    lastCheckAt = checkedAt;
    if (!jumped) return;
    slept = true;
    onWake?.();
  };
  const timer = setInterval(check, checkMs);

  return {
    slept: () => {
      check();
      return slept;
    },
    stop: () => clearInterval(timer),
  };
}
