import { requireOptionalNativeModule } from 'expo';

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
 */
export const KillOwnProcess =
  requireOptionalNativeModule<KillOwnProcessModule>('KillOwnProcess');
