import {
  AuthorizationErrors,
  InvalidArgumentError,
  InvalidStateError,
  TwilioError,
  UnexpectedNativeError,
  UnsupportedPlatformError,
} from '../error';
import { mapNativeError, settleNativePromise } from '../utility/nativePromise';

const createNativeRejection = (code: unknown, message: string) =>
  Object.assign(new Error(message), { code });

describe('mapNativeError', () => {
  it('maps a known Twilio error code to its error class', () => {
    const error = mapNativeError(createNativeRejection('20101', 'foobar'));
    expect(error).toBeInstanceOf(AuthorizationErrors.AccessTokenInvalid);
    expect((error as Error).message).toBe('AccessTokenInvalid (20101): foobar');
  });

  it('maps an unknown Twilio error code to TwilioError', () => {
    const error = mapNativeError(createNativeRejection('99999', 'foobar'));
    expect((error as Error).constructor).toBe(TwilioError);
    expect((error as TwilioError).code).toBe(99999);
  });

  it('maps a negative error code to TwilioError', () => {
    const error = mapNativeError(createNativeRejection('-1009', 'foobar'));
    expect((error as Error).constructor).toBe(TwilioError);
    expect((error as TwilioError).code).toBe(-1009);
  });

  it.each([
    ['InvalidArgumentError', InvalidArgumentError],
    ['InvalidStateError', InvalidStateError],
    ['UnsupportedPlatformError', UnsupportedPlatformError],
  ])('maps the %s name to its error class', (name, ErrorClass) => {
    const error = mapNativeError(createNativeRejection(name, 'foobar'));
    expect(error).toBeInstanceOf(ErrorClass);
    expect((error as Error).message).toBe('foobar');
  });

  it('maps an unknown error name to UnexpectedNativeError', () => {
    const error = mapNativeError(createNativeRejection('foo', 'bar'));
    expect(error).toBeInstanceOf(UnexpectedNativeError);
    expect((error as Error).message).toBe('bar');
  });

  it('returns an error without a code unchanged', () => {
    const original = new TypeError('foobar');
    expect(mapNativeError(original)).toBe(original);
  });

  it('returns an error with a non-string code unchanged', () => {
    const original = createNativeRejection(20101, 'foobar');
    expect(mapNativeError(original)).toBe(original);
  });

  it('returns a non-error value unchanged', () => {
    expect(mapNativeError('foobar')).toBe('foobar');
  });
});

describe('settleNativePromise', () => {
  it('resolves with the native value', async () => {
    await expect(settleNativePromise(Promise.resolve('foobar'))).resolves.toBe(
      'foobar'
    );
  });

  it('rejects with the mapped error', async () => {
    await expect(
      settleNativePromise(
        Promise.reject(createNativeRejection('InvalidStateError', 'foobar'))
      )
    ).rejects.toBeInstanceOf(InvalidStateError);
  });
});
