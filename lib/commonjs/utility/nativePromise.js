"use strict";

Object.defineProperty(exports, "__esModule", {
  value: true
});
exports.mapNativeError = mapNativeError;
exports.settleNativePromise = void 0;

var _constants = require("../constants");

var _InvalidArgumentError = require("../error/InvalidArgumentError");

var _InvalidStateError = require("../error/InvalidStateError");

var _UnexpectedNativeError = require("../error/UnexpectedNativeError");

var _UnsupportedPlatformError = require("../error/UnsupportedPlatformError");

var _utility = require("../error/utility");

/**
 * Maps a native rejection to an SDK error class.
 *
 * Native code rejects with `reject(code, message)`. The `code` is either an
 * error code as a decimal integer string, such as `"31600"` or `"-1009"`, or
 * an SDK error name, such as `"InvalidStateError"`. A native rejection with any other
 * `code` maps to `UnexpectedNativeError`. An error without a string `code` did
 * not come from native code, so the error is returned unchanged.
 */
function mapNativeError(error) {
  if (!(error instanceof Error)) {
    return error;
  }

  const {
    code
  } = error;

  if (typeof code !== 'string') {
    return error;
  }

  const {
    message
  } = error;

  if (/^-?\d+$/.test(code)) {
    return (0, _utility.constructTwilioError)(message, Number(code));
  }

  switch (code) {
    case _constants.Constants.ErrorCodeInvalidArgumentError:
      return new _InvalidArgumentError.InvalidArgumentError(message);

    case _constants.Constants.ErrorCodeInvalidStateError:
      return new _InvalidStateError.InvalidStateError(message);

    case _constants.Constants.ErrorCodeUnsupportedPlatformError:
      return new _UnsupportedPlatformError.UnsupportedPlatformError(message);

    default:
      return new _UnexpectedNativeError.UnexpectedNativeError(message);
  }
}

const settleNativePromise = async nativePromise => {
  try {
    return await nativePromise;
  } catch (error) {
    throw mapNativeError(error);
  }
};

exports.settleNativePromise = settleNativePromise;
//# sourceMappingURL=nativePromise.js.map