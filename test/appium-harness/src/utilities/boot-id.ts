/**
 * A random id that is new in every JavaScript runtime. The harness renders the
 * id in `text_bootId`. A driver that sees a new id after a relaunch knows that
 * the old runtime is gone.
 */
export const BOOT_ID = Math.random().toString(36).slice(2, 10);
