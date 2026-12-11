import { formatError, isDebugMode, setDebugMode } from '../utils/debug.js';

describe('debug mode', () => {
  const originalEnv = process.env.HUBHELPER_DEBUG;

  afterEach(() => {
    setDebugMode(false);
    if (originalEnv === undefined) delete process.env.HUBHELPER_DEBUG;
    else process.env.HUBHELPER_DEBUG = originalEnv;
  });

  it('is off by default', () => {
    delete process.env.HUBHELPER_DEBUG;
    expect(isDebugMode()).toBe(false);
  });

  it('is on when the flag is set', () => {
    delete process.env.HUBHELPER_DEBUG;
    setDebugMode(true);
    expect(isDebugMode()).toBe(true);
  });

  it.each(['1', 'true', 'TRUE', ' yes '])('is on when HUBHELPER_DEBUG is %p', (value) => {
    process.env.HUBHELPER_DEBUG = value;
    expect(isDebugMode()).toBe(true);
  });

  it.each(['', '0', 'false', 'no', 'debug'])('stays off when HUBHELPER_DEBUG is %p', (value) => {
    process.env.HUBHELPER_DEBUG = value;
    expect(isDebugMode()).toBe(false);
  });

  describe('formatError', () => {
    const error = new Error('Something failed');
    error.stack = 'Error: Something failed\n    at /install/path/file.js:1:1';

    it('gives the message only by default', () => {
      delete process.env.HUBHELPER_DEBUG;
      expect(formatError(error)).toBe('Something failed');
    });

    it('gives the stack trace in debug mode', () => {
      setDebugMode(true);
      expect(formatError(error)).toContain('/install/path/file.js');
    });

    it('falls back to the message in debug mode when there is no stack', () => {
      setDebugMode(true);
      const noStack = new Error('No stack');
      noStack.stack = undefined;
      expect(formatError(noStack)).toBe('No stack');
    });

    it('turns values that are not errors into text', () => {
      expect(formatError('plain text')).toBe('plain text');
      expect(formatError(42)).toBe('42');
    });
  });
});
