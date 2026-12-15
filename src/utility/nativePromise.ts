import { Constants } from '../constants';
import { InvalidArgumentError } from '../error/InvalidArgumentError';
import { InvalidStateError } from '../error/InvalidStateError';
import { UnexpectedNativeError } from '../error/UnexpectedNativeError';
import { UnsupportedPlatformError } from '../error/UnsupportedPlatformError';
import { constructTwilioError } from '../error/utility';

/**
 * Maps a native rejection to an SDK error class.
 *
 * Native code rejects with `reject(code, message)`. The `code` is either an
 * error code as a decimal integer string, such as `"31600"` or `"-1009"`, or
 * an SDK error name, such as `"InvalidStateError"`. A native rejection with any other
 * `code` maps to `UnexpectedNativeError`. An error without a string `code` did
 * not come from native code, so the error is returned unchanged.
 */
export function mapNativeError(error: unknown): unknown {
  if (!(error instanceof Error)) {
    return error;
  }

  const { code } = error as Error & { code?: unknown };
  if (typeof code !== 'string') {
    return error;
  }

  const { message } = error;

  if (/^-?\d+$/.test(code)) {
    return constructTwilioError(message, Number(code));
  }

  switch (code) {
    case Constants.ErrorCodeInvalidArgumentError:
      return new InvalidArgumentError(message);
    case Constants.ErrorCodeInvalidStateError:
      return new InvalidStateError(message);
    case Constants.ErrorCodeUnsupportedPlatformError:
      return new UnsupportedPlatformError(message);
    default:
      return new UnexpectedNativeError(message);
  }
}

export const settleNativePromise = async <T>(
  nativePromise: Promise<T>
): Promise<T> => {
  try {
    return await nativePromise;
  } catch (error) {
    throw mapNativeError(error);
  }
};
