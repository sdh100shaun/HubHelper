import { isDebugMode, setDebugMode } from '../utils/debug.js';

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
});
