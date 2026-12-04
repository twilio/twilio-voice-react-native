/**
 * Maps a native rejection to an SDK error class.
 *
 * Native code rejects with `reject(code, message)`. The `code` is either an
 * error code as a decimal integer string, such as `"31600"` or `"-1009"`, or
 * an SDK error name, such as `"InvalidStateError"`. A native rejection with any other
 * `code` maps to `UnexpectedNativeError`. An error without a string `code` did
 * not come from native code, so the error is returned unchanged.
 */
export declare function mapNativeError(error: unknown): unknown;
export declare const settleNativePromise: <T>(nativePromise: Promise<T>) => Promise<T>;
