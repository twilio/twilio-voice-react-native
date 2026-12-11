type KillOwnProcessModule = {
  /**
   * Kills the harness process `graceMs` milliseconds after the app enters the
   * background. Returns at once.
   */
  armKillOnBackground(graceMs: number): void;
  /**
   * Whether `armKillOnBackground` ran in an earlier process, which means this
   * launch follows a kill of the app process. Clears the flag. Always
   * `false` on Android.
   */
  consumeKillArmedFlag(): boolean;
};

/**
 * `null` when the app does not link the native module.
 *
 * Read from the `expo.modules` global instead of through `expo`'s
 * `requireOptionalNativeModule`. The bare test app bundles the harness and has
 * no `expo` package, so an import from `expo` breaks the bare bundle. The bare
 * test app has no `expo` global either, so `KillOwnProcess` is `null` there.
 */
export const KillOwnProcess: KillOwnProcessModule | null =
  (globalThis as { expo?: { modules?: Record<string, unknown> } }).expo
    ?.modules?.KillOwnProcess as KillOwnProcessModule | undefined ?? null;
