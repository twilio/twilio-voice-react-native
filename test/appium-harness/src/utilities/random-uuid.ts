/**
 * A well-formed version 4 UUID string. Hermes has no `crypto.randomUUID`, and
 * the suites only need a UUID that matches no native record, so
 * `Math.random` is enough.
 */
export const randomUuid = (): string =>
  'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (char) => {
    const nibble = Math.floor(Math.random() * 16);
    const value = char === 'x' ? nibble : (nibble & 0x3) | 0x8;
    return value.toString(16);
  });
